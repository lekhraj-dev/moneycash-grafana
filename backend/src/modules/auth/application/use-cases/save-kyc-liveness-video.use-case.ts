import { BadRequestException, Injectable, Logger, UnauthorizedException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { Request } from 'express';
import type { UploadedFileLike } from '../../../../common/types/uploaded-file';
import {
  assertApplicationFaceStepNotComplete,
  assertApplicationKycNotFailed,
} from '../../../../common/kyc/application-kyc-guard.util';
import {
  KycFaceMatchService,
  type KycJpegFaceDescription,
} from '../../../../common/kyc/kyc-face-match.service';
import {
  evaluateHeadMovementIdentity,
  finalizeHeadMovement,
  isLivenessIdentityGateSkipped,
  KYC_LIVENESS_IDENTITY_VIDEO_UNREADABLE_REASON,
  livenessIdentityUnavailable,
  type HeadMovementIdentityFrame,
  type ScoredHeadMovement,
} from '../../../../common/kyc/kyc-head-movement-identity.util';
import {
  computeHeadPoseSample,
  extractActiveLivenessBlock,
  readHeadMovementSnapshot,
  scoreHeadMovement,
  toPersistedHeadMovement,
  type HeadPoseSample,
} from '../../../../common/kyc/kyc-head-movement.util';
import { isKycHeadMovementRequired } from '../../../../common/kyc/kyc-liveness-env.util';
import {
  allowsLivenessClientFrameFallback,
  extractLivenessVideoFrames,
  selectLivenessEvidence,
  sniffVideoExtension,
} from '../../../../common/kyc/kyc-liveness-video-frames.util';
import { KycFilesService } from '../../../../common/kyc/kyc-files.service';
import { getFaceApi } from '../../../../common/kyc/kyc-ml-runtime';
import { assertActiveApplicationLoanDocumentsAccepted } from '../../../../common/loan-documents/application-loan-documents-guard.util';
import { fetchLatestApplicationKycSnapshot } from '../../../../prisma/application-kyc-snapshot.query';
import { PrismaService } from '../../../../prisma/prisma.service';
import { CustomerRepository } from '../../infrastructure/repositories/customer.repository';
import { LeadRepository } from '../../infrastructure/repositories/lead.repository';
import { ApplicationRepository } from '../../infrastructure/repositories/application.repository';

const VIDEO_FIELD = 'video';
const FRAME_FIELD = 'frames';
const MAX_VIDEO_BYTES = 12 * 1024 * 1024;
const MAX_FRAME_BYTES = 1024 * 1024;
const MAX_FRAMES = 24;

export type SaveKycLivenessVideoResult = {
  success: true;
  passed: boolean;
  /** 0–1 head-movement strength persisted alongside the recording. */
  score: number;
  minScoreRequired: number;
  framesAnalyzed: number;
  framesWithFace: number;
  directions: string[];
  reason: string | null;
  livenessVideoPath: string | null;
};

/**
 * Active liveness: stores the short head-movement recording and scores it.
 *
 * Head movement is scored from the stills captured during the recording, as before.
 * When ffmpeg can open the video, those decoded frames are used instead so the face in
 * the file is the one that is checked.
 */
@Injectable()
export class SaveKycLivenessVideoUseCase {
  private readonly logger = new Logger(SaveKycLivenessVideoUseCase.name);

  constructor(
    private readonly customers: CustomerRepository,
    private readonly leads: LeadRepository,
    private readonly applications: ApplicationRepository,
    private readonly kycFiles: KycFilesService,
    private readonly faceMatch: KycFaceMatchService,
    private readonly prisma: PrismaService,
  ) {}

  async execute(
    req: Request,
    files: Array<UploadedFileLike>,
  ): Promise<SaveKycLivenessVideoResult> {
    const session = req.customerSession;
    if (!session) {
      throw new UnauthorizedException('Sign in with mobile OTP before continuing.');
    }

    const video = files.find((f) => f.fieldname === VIDEO_FIELD);
    const frames = files.filter((f) => f.fieldname === FRAME_FIELD && f.buffer?.length);

    const videoExt = (video?.buffer?.length ? sniffVideoExtension(video.buffer) : null) ?? resolveVideoExtension(video);
    if (!video?.buffer?.length || !videoExt) {
      throw new BadRequestException('Record the head-movement video before submitting.');
    }
    if (video.size > MAX_VIDEO_BYTES) {
      throw new BadRequestException('Head-movement recording must be 12MB or smaller.');
    }
    if (!frames.length) {
      throw new BadRequestException('Head-movement frames are missing. Record again.');
    }
    if (frames.length > MAX_FRAMES) {
      throw new BadRequestException('Too many head-movement frames were uploaded.');
    }
    if (frames.some((f) => f.size > MAX_FRAME_BYTES)) {
      throw new BadRequestException('Head-movement frames are too large. Record again.');
    }

    const customer = await this.customers.findByUuid(undefined, session.sub);
    if (!customer) {
      throw new UnauthorizedException('Customer not found.');
    }
    const lead = await this.leads.findActiveByCustomerId(customer.id);
    if (!lead) {
      throw new BadRequestException('No active loan application was found for your account.');
    }
    await assertActiveApplicationLoanDocumentsAccepted(this.prisma.client, {
      leadId: lead.id,
      customerId: customer.id,
    });

    const application = await fetchLatestApplicationKycSnapshot(this.prisma.client, {
      leadId: lead.id,
      customerId: customer.id,
    });
    if (!application) {
      throw new BadRequestException('No application found for this lead.');
    }

    /**
     * When head movement is a required check, a recording is still accepted after the rest of
     * the face step finished — otherwise the step is unreachable for applications that passed
     * liveness before this check existed.
     */
    const headMovementOutstanding =
      isKycHeadMovementRequired() &&
      !readHeadMovementSnapshot(extractActiveLivenessBlock(application.livenessVendorJson)).passed;

    if (headMovementOutstanding) {
      assertApplicationKycNotFailed(application.kycStatus);
    } else {
      assertApplicationFaceStepNotComplete({
        kycStatus: application.kycStatus,
        selfieRelativePath: application.selfieRelativePath,
        livenessPassed: application.livenessPassed,
        digilockerAadhaarFormJson: application.digilockerAadhaarFormJson,
      });
    }

    const selfieRelativePath = application.selfieRelativePath?.trim();
    if (!selfieRelativePath) {
      throw new BadRequestException('Capture your selfie before the head-movement check.');
    }

    const skipIdentity = isLivenessIdentityGateSkipped();
    let selfieBytes: Buffer | null = null;
    if (!skipIdentity) {
      try {
        selfieBytes = await this.kycFiles.readBytes(selfieRelativePath);
      } catch (err) {
        this.logger.warn(
          `Could not read the stored selfie for liveness identity: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    const extraction = skipIdentity
      ? ({ status: 'unavailable' } as const)
      : await extractLivenessVideoFrames(video.buffer, videoExt);
    const allowMissingDecoder = allowsLivenessClientFrameFallback();
    if (!skipIdentity && extraction.status === 'unavailable') {
      this.logger.warn(
        allowMissingDecoder
          ? 'ffmpeg is not installed; head-movement identity is using the uploaded stills instead of the video.'
          : 'ffmpeg is not installed; head-movement identity cannot verify the video.',
      );
    }

    const clientFrames = frames.flatMap((frame) => (frame.buffer?.length ? [frame.buffer] : []));
    const evidence = selectLivenessEvidence({
      identityRequired: !skipIdentity,
      extraction,
      clientFrames,
      allowMissingDecoder,
    });

    if (evidence.source === 'reject-unreadable') {
      const detail = extraction.status === 'failed' ? extraction.detail : undefined;
      this.logger.warn(
        `Head-movement video could not be decoded (${extraction.status}${detail ? `: ${detail}` : ''}).`,
      );
    }

    const inspection =
      evidence.source === 'reject-unreadable'
        ? finalizeHeadMovement(
            scoreHeadMovement({ poses: [], framesAnalyzed: frames.length }),
            livenessIdentityUnavailable(KYC_LIVENESS_IDENTITY_VIDEO_UNREADABLE_REASON),
          )
        : await this.scoreClip(selfieBytes, evidence.frames, skipIdentity);

    const relativePath = this.kycFiles.livenessVideoRelativePath(
      customer.uuid,
      application.uuid,
      videoExt,
    );

    // The recording is an audit artifact: keep it even when the score fails, so a reviewer
    // can see what the customer actually did.
    let storedPath: string | null = null;
    try {
      await this.kycFiles.writeBytes(relativePath, video.buffer);
      storedPath = relativePath;
    } catch (err) {
      this.logger.warn(
        `Head-movement video upload failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    await this.applications.updateActiveLivenessBlock({
      applicationId: application.id,
      activeLiveness: {
        ...toPersistedHeadMovement(inspection, storedPath),
        identitySource:
          evidence.source === 'video'
            ? 'video'
            : evidence.source === 'client'
              ? 'uploaded-frames'
              : 'unreadable-video',
      } as Prisma.InputJsonObject,
      ...(storedPath ? { livenessVideoPath: storedPath } : {}),
    });

    return {
      success: true,
      passed: inspection.passed,
      score: inspection.score,
      minScoreRequired: inspection.minScoreRequired,
      framesAnalyzed: inspection.framesAnalyzed,
      framesWithFace: inspection.framesWithFace,
      directions: inspection.directions,
      reason: inspection.reason,
      livenessVideoPath: storedPath,
    };
  }

  /**
   * Pose and identity run on the same frames. Those frames come from the video when it can
   * be decoded, so the face in the recording has to be the selfie already matched to Aadhaar.
   */
  private async scoreClip(
    selfieBytes: Buffer | null,
    frameBuffers: Buffer[],
    skipIdentity: boolean,
  ): Promise<ScoredHeadMovement> {
    const poses: Array<HeadPoseSample | null> = [];
    const described: Array<KycJpegFaceDescription | null> = [];
    for (const frameBuffer of frameBuffers) {
      const face = frameBuffer.length ? await this.faceMatch.describeJpeg(frameBuffer) : null;
      described.push(face);
      poses.push(face ? computeHeadPoseSample(face.landmarks) : null);
    }
    const movement = scoreHeadMovement({ poses, framesAnalyzed: frameBuffers.length });

    if (skipIdentity) {
      return finalizeHeadMovement(movement, null);
    }

    const reference = selfieBytes?.length ? await this.faceMatch.describeJpeg(selfieBytes) : null;
    if (!reference) {
      return finalizeHeadMovement(movement, livenessIdentityUnavailable());
    }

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

function resolveVideoExtension(file: UploadedFileLike | undefined): 'webm' | 'mp4' | null {
  const mime = (file?.mimetype ?? '').toLowerCase();
  if (mime.includes('webm')) return 'webm';
  if (mime.includes('mp4') || mime.includes('quicktime')) return 'mp4';
  return null;
}
