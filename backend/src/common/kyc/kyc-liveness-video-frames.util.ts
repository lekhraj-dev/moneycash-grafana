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
  | { status: 'failed'; detail?: string };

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

/** EBML (WebM/Matroska) or ISO BMFF (`ftyp`), ignoring a misleading browser MIME type. */
export function sniffVideoExtension(video: Buffer): 'webm' | 'mp4' | null {
  if (video.length >= 4 && video[0] === 0x1a && video[1] === 0x45 && video[2] === 0xdf && video[3] === 0xa3) {
    return 'webm';
  }
  if (video.length >= 12 && video.subarray(4, 8).toString('ascii') === 'ftyp') return 'mp4';
  return null;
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

    // Safari's WebM muxer often leaves Duration as N/A and makes ffmpeg exit non-zero
    // after it has already written the stills. A second pass samples decoded frames
    // directly, which does not need a duration.
    const attempts: string[][] = [
      ['-fflags', '+genpts', '-i', inputPath, '-an', '-vf', 'fps=2,scale=480:-2'],
      [
        '-fflags',
        '+genpts',
        '-i',
        inputPath,
        '-an',
        '-vf',
        "select='not(mod(n,8))',scale=480:-2",
        '-vsync',
        'vfr',
      ],
    ];

    let unavailable = false;
    let detail = '';
    for (const attempt of attempts) {
      const ran = await runFfmpeg([
        '-hide_banner',
        '-loglevel',
        'error',
        '-y',
        ...attempt,
        '-frames:v',
        String(EXTRACT_FRAME_COUNT),
        '-q:v',
        '3',
        pattern,
      ]);
      if (ran.status === 'unavailable') unavailable = true;
      if (ran.detail) detail = ran.detail;
      const frames = await readFrameFiles(dir);
      await clearFrameFiles(dir);
      if (frames.length >= KYC_LIVENESS_VIDEO_MIN_FRAMES) {
        return { status: 'ok', frames };
      }
    }

    if (unavailable) return { status: 'unavailable' };
    return { status: 'failed', detail: detail || undefined };
  } catch {
    return { status: 'failed' };
  } finally {
    if (dir) await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

async function readFrameFiles(dir: string): Promise<Buffer[]> {
  const names = (await readdir(dir))
    .filter((name) => name.startsWith('frame-') && name.endsWith('.jpg'))
    .sort();
  const frames: Buffer[] = [];
  for (const name of names) {
    const bytes = await readFile(path.join(dir, name));
    if (bytes.length) frames.push(bytes);
  }
  return frames;
}

async function clearFrameFiles(dir: string): Promise<void> {
  const names = (await readdir(dir)).filter((name) => name.startsWith('frame-') && name.endsWith('.jpg'));
  await Promise.all(names.map((name) => rm(path.join(dir, name), { force: true }).catch(() => undefined)));
}

function runFfmpeg(args: string[]): Promise<{ status: 'ok' | 'unavailable' | 'failed'; detail: string }> {
  const bin = (process.env.FFMPEG_PATH ?? '').trim() || 'ffmpeg';
  return new Promise((resolve) => {
    let settled = false;
    let timer: NodeJS.Timeout;
    let stderr = '';
    const finish = (status: 'ok' | 'unavailable' | 'failed') => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ status, detail: stderr.trim().slice(0, 500) });
    };

    const child = spawn(bin, args, { stdio: ['ignore', 'ignore', 'pipe'] });
    child.stderr?.on('data', (chunk: Buffer) => {
      if (stderr.length < 2000) stderr += chunk.toString('utf8');
    });
    timer = setTimeout(() => {
      child.kill('SIGKILL');
      finish('failed');
    }, EXTRACT_TIMEOUT_MS);
    child.on('error', (err: NodeJS.ErrnoException) => {
      stderr = err.message;
      finish(err.code === 'ENOENT' ? 'unavailable' : 'failed');
    });
    child.on('close', (code) => {
      finish(code === 0 ? 'ok' : 'failed');
    });
  });
}
