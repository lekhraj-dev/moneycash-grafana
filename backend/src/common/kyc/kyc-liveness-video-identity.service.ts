import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { APPLICATION_KYC_STATUS } from '../constants/application.constants';
import { PrismaService } from '../../prisma/prisma.service';
import {
  KycFaceMatchService,
  type KycJpegFaceDescription,
} from './kyc-face-match.service';
import { KycFilesService } from './kyc-files.service';
import {
  evaluateHeadMovementIdentity,
  finalizeHeadMovement,
  livenessIdentityUnavailable,
  type HeadMovementIdentityFrame,
  type ScoredHeadMovement,
} from './kyc-head-movement-identity.util';
import {
  computeHeadPoseSample,
  extractActiveLivenessBlock,
  scoreHeadMovement,
  toPersistedHeadMovement,
  type HeadPoseSample,
} from './kyc-head-movement.util';
import {
  extractLivenessVideoFrames,
  KYC_LIVENESS_VIDEO_MIN_FRAMES,
} from './kyc-liveness-video-frames.util';
import { isKycFaceMatchDisabled } from './kyc-face-match.util';
import { getFaceApi, isKycMlAvailable } from './kyc-ml-runtime';

const inFlight = new Set<string>();

/**
 * Older clips were accepted from browser stills, so the saved video can be a different person.
 * The first time such a passed clip is opened, compare the video itself to the selfie and
 * reopen the face step when they do not match.
 */
@Injectable()
export class KycLivenessVideoIdentityService {
  private readonly logger = new Logger(KycLivenessVideoIdentityService.name);

  constructor(
    private readonly files: KycFilesService,
    private readonly faceMatch: KycFaceMatchService,
    private readonly prisma: PrismaService,
  ) {}

  async recheckPassedClipIfNeeded(applicationId: bigint): Promise<boolean> {
    const key = applicationId.toString();
    if (inFlight.has(key)) return false;
    if (!isKycMlAvailable() || isKycFaceMatchDisabled()) return false;

    inFlight.add(key);
    try {
      return await this.recheck(applicationId);
    } catch (err) {
      this.logger.warn(
        `Liveness video identity recheck failed for application ${key}: ${err instanceof Error ? err.message : String(err)}`,
      );
      return false;
    } finally {
      inFlight.delete(key);
    }
  }

  private async recheck(applicationId: bigint): Promise<boolean> {
    const row = await this.prisma.client.applicationKyc.findUnique({
      where: { applicationId },
      select: {
        livenessPassed: true,
        livenessSelfiePath: true,
        livenessVideoPath: true,
        livenessVendorJson: true,
      },
    });
    if (!row?.livenessPassed) return false;

    const block = extractActiveLivenessBlock(row.livenessVendorJson);
    if (block?.identitySource === 'video') return false;

    const selfiePath = row.livenessSelfiePath?.trim() ?? '';
    const videoPath = row.livenessVideoPath?.trim() ?? '';
    const ext = videoExtension(videoPath);
    if (!selfiePath || !ext) return false;

    const [selfie, video] = await Promise.all([
      this.files.readBytes(selfiePath),
      this.files.readBytes(videoPath),
    ]);
    const extraction = await extractLivenessVideoFrames(video, ext);
    if (extraction.status !== 'ok' || extraction.frames.length < KYC_LIVENESS_VIDEO_MIN_FRAMES) {
      this.logger.warn(
        `Could not decode the stored liveness video for application ${applicationId.toString()} (${extraction.status}).`,
      );
      return false;
    }

    const scored = await this.scoreAgainstSelfie(selfie, extraction.frames);
    if (scored.identityMatchPassed !== true && scored.identityMatchPassed !== false) return false;

    const identityFailed = scored.identityMatchPassed === false;
    const activeLiveness = {
      ...toPersistedHeadMovement(
        identityFailed ? scored : { ...scored, passed: true, reason: null },
        videoPath,
      ),
      identitySource: 'video',
    };
    const vendor = asJsonObject(row.livenessVendorJson);

    await this.prisma.client.applicationKyc.update({
      where: { applicationId },
      data: {
        livenessVendorJson: { ...vendor, activeLiveness } as Prisma.InputJsonObject,
        ...(identityFailed
          ? {
              livenessPassed: false,
              kycStatus: APPLICATION_KYC_STATUS.NOT_DONE,
              kycCompletedAt: null,
            }
          : {}),
      },
    });

    if (identityFailed) {
      this.logger.warn(
        `Liveness video does not match the selfie for application ${applicationId.toString()}. Face step reopened.`,
      );
    }
    return true;
  }

  private async scoreAgainstSelfie(selfie: Buffer, frames: Buffer[]): Promise<ScoredHeadMovement> {
    const poses: Array<HeadPoseSample | null> = [];
    const described: Array<KycJpegFaceDescription | null> = [];
    for (const frame of frames) {
      const face = frame.length ? await this.faceMatch.describeJpeg(frame) : null;
      described.push(face);
      poses.push(face ? computeHeadPoseSample(face.landmarks) : null);
    }
    const movement = scoreHeadMovement({ poses, framesAnalyzed: frames.length });
    const reference = selfie.length ? await this.faceMatch.describeJpeg(selfie) : null;
    if (!reference) return finalizeHeadMovement(movement, livenessIdentityUnavailable());

    const faceapi = getFaceApi();
    const identityFrames: HeadMovementIdentityFrame[] = described.map((face, index) => {
      if (!face) {
        return { yaw: poses[index]?.yaw ?? null, distance: null, foregroundFaceCount: 0 };
      }
      return {
        yaw: poses[index]?.yaw ?? null,
        distance: faceapi.euclideanDistance(reference.descriptor, face.descriptor),
        foregroundFaceCount: face.foregroundFaceCount,
      };
    });
    return finalizeHeadMovement(movement, evaluateHeadMovementIdentity({ frames: identityFrames }));
  }
}

function videoExtension(path: string): 'webm' | 'mp4' | null {
  const lower = path.toLowerCase();
  if (lower.endsWith('.webm')) return 'webm';
  if (lower.endsWith('.mp4')) return 'mp4';
  return null;
}

function asJsonObject(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return { ...(value as Record<string, unknown>) };
}
