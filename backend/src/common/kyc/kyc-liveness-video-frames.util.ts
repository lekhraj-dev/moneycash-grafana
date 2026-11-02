import { spawn } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

/**
 * Pulls JPEG stills out of the head-movement file LOS plays back.
 *
 * The browser also uploads its own stills, but those can be a different person from the
 * video. Identity and movement are scored on these decoded frames whenever ffmpeg can
 * read the file. Production images install ffmpeg for this.
 */

/** Frames required before a decoded clip is trusted. Below this, the file is unreadable. */
export const KYC_LIVENESS_VIDEO_MIN_FRAMES = 4;

const EXTRACT_TIMEOUT_MS = 20_000;
const EXTRACT_FRAME_COUNT = 12;

export type LivenessVideoExtraction =
  | { status: 'ok'; frames: Buffer[] }
  | { status: 'unavailable' }
  | { status: 'failed' };

export type LivenessEvidence =
  | { source: 'video'; frames: Buffer[] }
  | { source: 'client'; frames: Buffer[] }
  | { source: 'reject-unreadable' };

/**
 * Prefer frames decoded from the video. A file ffmpeg cannot read is rejected when identity
 * is required, so a clip of someone else cannot pass on a separate set of stills.
 * Uploaded stills may stand in for the video only on a local dev machine.
 */
export function allowsLivenessClientFrameFallback(): boolean {
  const env = (process.env.NODE_ENV ?? '').trim().toLowerCase();
  return env === 'development' || env === 'dev' || env === 'test' || env === 'local';
}

export function selectLivenessEvidence(params: {
  identityRequired: boolean;
  extraction: LivenessVideoExtraction;
  clientFrames: Buffer[];
  /** When false, a missing ffmpeg binary rejects the clip instead of using the uploaded stills. */
  allowMissingDecoder: boolean;
}): LivenessEvidence {
  if (
    params.extraction.status === 'ok' &&
    params.extraction.frames.length >= KYC_LIVENESS_VIDEO_MIN_FRAMES
  ) {
    return { source: 'video', frames: params.extraction.frames };
  }

  if (!params.identityRequired) {
    return { source: 'client', frames: params.clientFrames };
  }

  if (params.extraction.status === 'unavailable' && params.allowMissingDecoder) {
    return { source: 'client', frames: params.clientFrames };
  }

  return { source: 'reject-unreadable' };
}

export async function extractLivenessVideoFrames(
  video: Buffer,
  ext: 'webm' | 'mp4',
): Promise<LivenessVideoExtraction> {
  if (!video.length) return { status: 'failed' };

  let dir: string | null = null;
  try {
    dir = await mkdtemp(path.join(tmpdir(), 'kyc-liveness-'));
    const inputPath = path.join(dir, `clip.${ext}`);
    await writeFile(inputPath, video);
    const pattern = path.join(dir, 'frame-%02d.jpg');
    const ran = await runFfmpeg([
      '-hide_banner',
      '-loglevel',
      'error',
      '-y',
      '-i',
      inputPath,
      '-an',
      '-vf',
      'fps=2,scale=480:-2',
      '-frames:v',
      String(EXTRACT_FRAME_COUNT),
      '-q:v',
      '3',
      pattern,
    ]);
    if (ran !== 'ok') return { status: ran };

    const names = (await readdir(dir))
      .filter((name) => name.startsWith('frame-') && name.endsWith('.jpg'))
      .sort();
    const frames: Buffer[] = [];
    for (const name of names) {
      const bytes = await readFile(path.join(dir, name));
      if (bytes.length) frames.push(bytes);
    }
    return frames.length ? { status: 'ok', frames } : { status: 'failed' };
  } catch {
    return { status: 'failed' };
  } finally {
    if (dir) await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

function runFfmpeg(args: string[]): Promise<'ok' | 'unavailable' | 'failed'> {
  const bin = (process.env.FFMPEG_PATH ?? '').trim() || 'ffmpeg';
  return new Promise((resolve) => {
    let settled = false;
    let timer: NodeJS.Timeout;
    const finish = (status: 'ok' | 'unavailable' | 'failed') => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(status);
    };

    const child = spawn(bin, args, { stdio: ['ignore', 'ignore', 'ignore'] });
    timer = setTimeout(() => {
      child.kill('SIGKILL');
      finish('failed');
    }, EXTRACT_TIMEOUT_MS);
    child.on('error', (err: NodeJS.ErrnoException) => {
      finish(err.code === 'ENOENT' ? 'unavailable' : 'failed');
    });
    child.on('close', (code) => {
      finish(code === 0 ? 'ok' : 'failed');
    });
  });
}
