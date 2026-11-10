import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import type * as tf from '@tensorflow/tfjs-node';
import path from 'node:path';
import {
  computeFaceGeometry,
  evaluateFaceMatchConsistency,
  extraFaceMatchChecksPassed,
  geometryInputFromLandmarks,
  type FaceAgeEstimate,
  type FaceGeometryMetrics,
} from './kyc-face-match-consistency.util';
import {
  computeDetectionUpscaleSize,
  emptyFaceMatchInspection,
  evaluateFaceMatch,
  isKycFaceMatchDisabled,
  KYC_FACE_MATCH_MAX_DISTANCE,
  KYC_FACE_MATCH_MIN_DETECTION_SCORE,
  resolveEffectiveMaxDistance,
  type KycFaceMatchInspection,
  type KycFaceMatchSideResult,
} from './kyc-face-match.util';
import { KYC_HEAD_MOVEMENT_MIN_FRAME_FACE_CONFIDENCE } from './kyc-head-movement.util';
import { getFaceApi, getTfNode, isKycMlAvailable, isNonProductionNodeEnv } from './kyc-ml-runtime';
import {
  KYC_SELFIE_MIN_FACE_CONFIDENCE,
  KYC_SELFIE_SECONDARY_FACE_MIN_AREA_RATIO,
  type SelfieFaceDetectionInput,
} from './kyc-selfie-face-validation.util';

type FaceApiLandmarks = {
  getLeftEye(): Array<{ x: number; y: number }>;
  getRightEye(): Array<{ x: number; y: number }>;
  getNose(): Array<{ x: number; y: number }>;
  getMouth(): Array<{ x: number; y: number }>;
};

type FaceApiDetectionWithDescriptor = {
  detection: {
    score: number;
    box: { x: number; y: number; width: number; height: number };
  };
  descriptor: Float32Array;
  landmarks?: FaceApiLandmarks;
  age?: number;
  gender?: string;
  genderProbability?: number;
};

type FaceSideDetection = {
  best: FaceApiDetectionWithDescriptor | null;
  /** Faces at/above {@link KYC_SELFIE_MIN_FACE_CONFIDENCE} (dual-face gate). */
  confidentFaceCount: number;
  geometry: FaceGeometryMetrics | null;
  ageEstimate: FaceAgeEstimate | null;
};

/** One face described for liveness pose and for matching against the stored selfie. */
export type KycJpegFaceDescription = {
  descriptor: Float32Array;
  landmarks: SelfieFaceDetectionInput['landmarks'];
  detectionScore: number;
  /**
   * Faces at or above the head-movement confidence floor that are large enough to be
   * another person, rather than a tiny photo in the background.
   */
  foregroundFaceCount: number;
};

@Injectable()
export class KycFaceMatchService implements OnModuleDestroy {
  private readonly logger = new Logger(KycFaceMatchService.name);
  private modelsReady: Promise<void> | null = null;
  private ageGenderReady = false;

  onModuleDestroy(): void {
    this.modelsReady = null;
    this.ageGenderReady = false;
  }

  async compareJpegBuffers(reference: Buffer, probe: Buffer): Promise<KycFaceMatchInspection> {
    if (isKycFaceMatchDisabled() || (!isKycMlAvailable() && isNonProductionNodeEnv())) {
      if (!isKycMlAvailable() && !isKycFaceMatchDisabled()) {
        this.logger.warn('KYC face match skipped: native TensorFlow bindings are unavailable.');
      }
      return {
        ok: true,
        matchPassed: true,
        matchScore: null,
        distance: null,
        maxDistanceThreshold: KYC_FACE_MATCH_MAX_DISTANCE,
        reference: {
          faceDetected: true,
          detectionScore: null,
          imageWidth: 0,
          imageHeight: 0,
          faceCount: 1,
          dualFaceDetected: false,
        },
        probe: {
          faceDetected: true,
          detectionScore: null,
          imageWidth: 0,
          imageHeight: 0,
          faceCount: 1,
          dualFaceDetected: false,
        },
        productionValidationDisabled: true,
      };
    }

    if (!isKycMlAvailable()) {
      return emptyFaceMatchInspection(
        'Face match is unavailable on this server (TensorFlow native bindings failed to load).',
      );
    }

    if (!reference.length || !probe.length) {
      return emptyFaceMatchInspection('Both images must be non-empty JPEGs.');
    }

    await this.ensureModelsLoaded();

    const tf = getTfNode();
    const faceapi = getFaceApi();
    let referenceTensor: tf.Tensor3D | null = null;
    let probeTensor: tf.Tensor3D | null = null;
    let referenceDetectTensor: tf.Tensor3D | null = null;
    let probeDetectTensor: tf.Tensor3D | null = null;

    try {
      referenceTensor = tf.node.decodeImage(reference, 3) as tf.Tensor3D;
      probeTensor = tf.node.decodeImage(probe, 3) as tf.Tensor3D;

      const [referenceOutcome, probeOutcome] = await Promise.all([
        this.detectFacesWithUpscaleFallback(referenceTensor),
        this.detectFacesWithUpscaleFallback(probeTensor),
      ]);
      const referenceFaces = referenceOutcome.result;
      const probeFaces = probeOutcome.result;
      referenceDetectTensor = referenceOutcome.upscaledTensor;
      probeDetectTensor = probeOutcome.upscaledTensor;

      const referenceSide = toSideResult(referenceFaces, referenceTensor);
      const probeSide = toSideResult(probeFaces, probeTensor);

      // Aadhaar / government IDs often include a hologram or ghost portrait. Dual-face on
      // the reference must not skip matching — use the highest-scoring face instead.
      if (probeSide.dualFaceDetected) {
        return {
          ...emptyFaceMatchInspection('Only one person should appear in the probe image.'),
          reference: referenceSide,
          probe: probeSide,
        };
      }

      if (!referenceFaces.best) {
        return {
          ...emptyFaceMatchInspection('No face detected in the reference image.'),
          reference: referenceSide,
          probe: probeSide,
        };
      }
      if (!probeFaces.best) {
        return {
          ...emptyFaceMatchInspection('No face detected in the probe image.'),
          reference: referenceSide,
          probe: probeSide,
        };
      }

      const distance = faceapi.euclideanDistance(
        referenceFaces.best.descriptor,
        probeFaces.best.descriptor,
      );
      const effectiveMaxDistance = resolveEffectiveMaxDistance(referenceFaces.best.detection.score);
      const { matchScore } = evaluateFaceMatch(distance, effectiveMaxDistance);
      const checks = evaluateFaceMatchConsistency({
        distance,
        maxDistance: effectiveMaxDistance,
        referenceGeometry: referenceFaces.geometry,
        probeGeometry: probeFaces.geometry,
        referenceAge: referenceFaces.ageEstimate,
        probeAge: probeFaces.ageEstimate,
      });
      const matchPassed = extraFaceMatchChecksPassed(checks);

      return {
        ok: matchPassed,
        matchPassed,
        matchScore,
        distance,
        maxDistanceThreshold: effectiveMaxDistance,
        reference: referenceSide,
        probe: probeSide,
        checks,
        reason: matchPassed
          ? undefined
          : 'The selfie does not match the Aadhaar photo. Retake a well-lit selfie with your full face visible.',
        productionValidationDisabled: false,
      };
    } catch (err) {
      this.logger.warn(
        `KYC face match inspection failed: ${err instanceof Error ? err.message : String(err)}`,
      );
      return emptyFaceMatchInspection(
        'We could not compare the faces. Please use clear, front-facing JPEG photos.',
      );
    } finally {
      referenceTensor?.dispose();
      probeTensor?.dispose();
      referenceDetectTensor?.dispose();
      probeDetectTensor?.dispose();
    }
  }

  /**
   * Best face in one JPEG, with the recognition descriptor used to bind a liveness frame
   * to the stored selfie. Returns null when no face clears the head-movement confidence floor.
   */
  async describeJpeg(jpeg: Buffer): Promise<KycJpegFaceDescription | null> {
    if (!jpeg.length || !isKycMlAvailable()) return null;

    await this.ensureModelsLoaded();

    const tf = getTfNode();
    let tensor: tf.Tensor3D | null = null;
    let upscaledTensor: tf.Tensor3D | null = null;
    try {
      tensor = tf.node.decodeImage(jpeg, 3) as tf.Tensor3D;
      const detected = await this.detectFacesForDescription(tensor);
      upscaledTensor = detected.upscaledTensor;
      return detected.description;
    } catch (err) {
      this.logger.warn(
        `KYC face description failed: ${err instanceof Error ? err.message : String(err)}`,
      );
      return null;
    } finally {
      tensor?.dispose();
      upscaledTensor?.dispose();
    }
  }

  /**
   * DigiLocker Aadhaar photos are frequently tiny already-cropped faces (~160x200px) where SSD
   * MobileNetv1 detection confidence is low or absent. Upscaling every input unconditionally
   * measurably hurts descriptors that were already detected cleanly (interpolation adds no real
   * detail, only noise), so this only retries at a larger size when the original detection is
   * weak or missing, and keeps whichever result has the higher detection confidence.
   */
  private async detectFacesWithUpscaleFallback(
    tensor: tf.Tensor3D,
  ): Promise<{ result: FaceSideDetection; upscaledTensor: tf.Tensor3D | null }> {
    const original = await this.detectFaces(tensor);
    const originalScore = original.best?.detection.score ?? -1;
    if (originalScore >= KYC_SELFIE_MIN_FACE_CONFIDENCE) {
      return { result: original, upscaledTensor: null };
    }

    const [height, width] = tensor.shape;
    const target = computeDetectionUpscaleSize(height, width);
    if (!target) {
      return { result: original, upscaledTensor: null };
    }

    const tf = getTfNode();
    const upscaled = tf.image.resizeBilinear(tensor, target) as tf.Tensor3D;
    const upscaledResult = await this.detectFaces(upscaled);
    const upscaledScore = upscaledResult.best?.detection.score ?? -1;

    if (upscaledScore > originalScore) {
      return { result: upscaledResult, upscaledTensor: upscaled };
    }
    upscaled.dispose();
    return { result: original, upscaledTensor: null };
  }

  /**
   * Same upscale retry as Aadhaar matching, but the face we keep is the one used for
   * liveness pose and identity. A turned head often detects below the selfie confidence
   * floor, so the retry is what makes a profile frame describable.
   */
  private async detectFacesForDescription(tensor: tf.Tensor3D): Promise<{
    description: KycJpegFaceDescription | null;
    upscaledTensor: tf.Tensor3D | null;
  }> {
    const original = descriptionFromDetections(await this.detectAllWithDescriptors(tensor));
    const originalScore = original?.detectionScore ?? -1;
    if (originalScore >= KYC_SELFIE_MIN_FACE_CONFIDENCE) {
      return { description: original, upscaledTensor: null };
    }

    const [height, width] = tensor.shape;
    const target = computeDetectionUpscaleSize(height, width);
    if (!target) {
      return { description: original, upscaledTensor: null };
    }

    const tf = getTfNode();
    const upscaled = tf.image.resizeBilinear(tensor, target) as tf.Tensor3D;
    const upscaledDescription = descriptionFromDetections(
      await this.detectAllWithDescriptors(upscaled),
    );
    const upscaledScore = upscaledDescription?.detectionScore ?? -1;
    if (upscaledScore > originalScore) {
      return { description: upscaledDescription, upscaledTensor: upscaled };
    }
    upscaled.dispose();
    return { description: original, upscaledTensor: null };
  }

  private async detectFaces(tensor: tf.Tensor3D): Promise<FaceSideDetection> {
    const detections = await this.detectAllWithDescriptors(tensor, { withAgeAndGender: true });

    if (!detections.length) {
      return { best: null, confidentFaceCount: 0, geometry: null, ageEstimate: null };
    }

    const confident = detections.filter(
      (d) => d.detection.score >= KYC_SELFIE_MIN_FACE_CONFIDENCE,
    );
    const pool = confident.length > 0 ? confident : detections;
    const best = pool.reduce((top, current) =>
      current.detection.score > top.detection.score ? current : top,
    );

    return {
      best,
      confidentFaceCount: countForegroundFaces(confident),
      geometry: geometryFromDetection(best),
      ageEstimate: ageEstimateFromDetection(best),
    };
  }

  private async detectAllWithDescriptors(
    tensor: tf.Tensor3D,
    options?: { withAgeAndGender?: boolean },
  ): Promise<FaceApiDetectionWithDescriptor[]> {
    const faceapi = getFaceApi();
    const opts = new faceapi.SsdMobilenetv1Options({
      minConfidence: KYC_FACE_MATCH_MIN_DETECTION_SCORE,
      maxResults: 5,
    });
    const withDescriptors = faceapi
      .detectAllFaces(tensor, opts)
      .withFaceLandmarks()
      .withFaceDescriptors();
    const detections = (options?.withAgeAndGender && this.ageGenderReady
      ? await (
          withDescriptors as unknown as {
            withAgeAndGender: () => PromiseLike<FaceApiDetectionWithDescriptor[]>;
          }
        ).withAgeAndGender()
      : await withDescriptors) as FaceApiDetectionWithDescriptor[];
    return detections;
  }

  private async ensureModelsLoaded(): Promise<void> {
    if (!this.modelsReady) {
      this.modelsReady = this.loadModels();
    }
    await this.modelsReady;
  }

  private async loadModels(): Promise<void> {
    const faceapi = getFaceApi();
    const modelDir = path.join(path.dirname(require.resolve('@vladmandic/face-api')), '..', 'model');
    await faceapi.nets.ssdMobilenetv1.loadFromDisk(modelDir);
    await faceapi.nets.faceLandmark68Net.loadFromDisk(modelDir);
    await faceapi.nets.faceRecognitionNet.loadFromDisk(modelDir);
    try {
      const ageNet = (
        faceapi.nets as { ageGenderNet?: { loadFromDisk: (dir: string) => Promise<unknown> } }
      ).ageGenderNet;
      if (!ageNet) throw new Error('ageGenderNet is not available');
      await ageNet.loadFromDisk(modelDir);
      this.ageGenderReady = true;
    } catch (err) {
      this.ageGenderReady = false;
      this.logger.warn(
        `KYC age/gender net not loaded; age-band check skipped (${err instanceof Error ? err.message : String(err)}).`,
      );
    }
    this.logger.log(`KYC face match models loaded from ${modelDir}`);
  }
}

function descriptionFromDetections(
  detections: FaceApiDetectionWithDescriptor[],
): KycJpegFaceDescription | null {
  const usable = detections.filter(
    (detection) =>
      detection.detection.score >= KYC_HEAD_MOVEMENT_MIN_FRAME_FACE_CONFIDENCE &&
      detection.landmarks &&
      detection.descriptor?.length,
  );
  if (!usable.length) return null;

  const best = usable.reduce((top, current) =>
    current.detection.score > top.detection.score ? current : top,
  );
  const landmarks = best.landmarks ? poseLandmarksFromFaceApi(best.landmarks) : null;
  if (!landmarks) return null;

  return {
    descriptor: Float32Array.from(best.descriptor),
    landmarks,
    detectionScore: best.detection.score,
    foregroundFaceCount: countForegroundFaces(usable),
  };
}

function poseLandmarksFromFaceApi(
  landmarks: FaceApiLandmarks,
): SelfieFaceDetectionInput['landmarks'] | null {
  const leftEye = landmarks.getLeftEye();
  const rightEye = landmarks.getRightEye();
  const nose = landmarks.getNose();
  const mouth = landmarks.getMouth();
  if (!leftEye.length || !rightEye.length || !nose.length || !mouth.length) return null;

  const noseTip = nose[Math.min(3, nose.length - 1)]!;
  return {
    leftEye: centerPoint(leftEye),
    rightEye: centerPoint(rightEye),
    noseTip: { x: noseTip.x, y: noseTip.y },
    mouthCenter: centerPoint(mouth),
  };
}

function centerPoint(points: Array<{ x: number; y: number }>): { x: number; y: number } {
  const x = points.reduce((sum, point) => sum + point.x, 0) / points.length;
  const y = points.reduce((sum, point) => sum + point.y, 0) / points.length;
  return { x, y };
}

/**
 * A second confident detection only counts as another person in frame when it's a meaningful
 * fraction of the largest face's area — otherwise a framed photo or screen visible in the
 * background (a real, confidently-detected face image, just tiny in the shot) would trip the
 * "only one person" dual-face gate. Mirrors {@link KYC_SELFIE_SECONDARY_FACE_MIN_AREA_RATIO}.
 */
function countForegroundFaces(detections: FaceApiDetectionWithDescriptor[]): number {
  if (detections.length <= 1) return detections.length;
  const areaOf = (d: FaceApiDetectionWithDescriptor) => d.detection.box.width * d.detection.box.height;
  const maxArea = Math.max(...detections.map(areaOf));
  if (!Number.isFinite(maxArea) || maxArea <= 0) return detections.length;
  return detections.filter((d) => areaOf(d) / maxArea >= KYC_SELFIE_SECONDARY_FACE_MIN_AREA_RATIO)
    .length;
}

function toSideResult(faces: FaceSideDetection, tensor: tf.Tensor3D): KycFaceMatchSideResult {
  const [imageHeight, imageWidth] = tensor.shape;
  const faceCount = faces.confidentFaceCount;
  return {
    faceDetected: Boolean(faces.best),
    detectionScore: faces.best?.detection.score ?? null,
    imageWidth,
    imageHeight,
    faceCount,
    dualFaceDetected: faceCount > 1,
    childLikeness: faces.geometry?.childLikeness ?? null,
    ageBand: faces.geometry?.ageBand ?? null,
    estimatedAge: faces.ageEstimate?.age ?? null,
    gender: faces.ageEstimate?.gender ?? null,
  };
}

function geometryFromDetection(face: FaceApiDetectionWithDescriptor): FaceGeometryMetrics | null {
  if (!face.landmarks) return null;
  const input = geometryInputFromLandmarks({
    box: face.detection.box,
    leftEye: face.landmarks.getLeftEye(),
    rightEye: face.landmarks.getRightEye(),
    nose: face.landmarks.getNose(),
    mouth: face.landmarks.getMouth(),
  });
  return input ? computeFaceGeometry(input) : null;
}

function ageEstimateFromDetection(face: FaceApiDetectionWithDescriptor): FaceAgeEstimate | null {
  if (typeof face.age !== 'number' || !Number.isFinite(face.age)) return null;
  const gender = face.gender === 'male' || face.gender === 'female' ? face.gender : null;
  return {
    age: face.age,
    gender,
    genderProbability: typeof face.genderProbability === 'number' ? face.genderProbability : null,
  };
}
