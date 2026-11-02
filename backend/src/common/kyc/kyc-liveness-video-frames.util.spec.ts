import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  extractLivenessVideoFrames,
  selectLivenessEvidence,
  sniffVideoExtension,
  type LivenessVideoExtraction,
} from './kyc-liveness-video-frames.util';

const clientFrames = [Buffer.from('client-a'), Buffer.from('client-b')];
const videoFrames = [1, 2, 3, 4].map((n) => Buffer.from(`video-${n}`));

describe('selectLivenessEvidence', () => {
  it('scores the video when it decodes, even if the uploaded stills are someone else', () => {
    const evidence = selectLivenessEvidence({
      identityRequired: true,
      extraction: { status: 'ok', frames: videoFrames },
      clientFrames,
      allowMissingDecoder: false,
    });

    assert.equal(evidence.source, 'video');
    if (evidence.source === 'video') {
      assert.deepEqual(evidence.frames, videoFrames);
    }
  });

  it('scores the uploaded stills when ffmpeg cannot read the video', () => {
    const failed: LivenessVideoExtraction = { status: 'failed' };
    const evidence = selectLivenessEvidence({
      identityRequired: true,
      extraction: failed,
      clientFrames,
      allowMissingDecoder: false,
    });

    assert.equal(evidence.source, 'client');
    if (evidence.source === 'client') {
      assert.deepEqual(evidence.frames, clientFrames);
    }
  });

  it('scores the uploaded stills when the decoded clip is too short', () => {
    const evidence = selectLivenessEvidence({
      identityRequired: true,
      extraction: { status: 'ok', frames: videoFrames.slice(0, 2) },
      clientFrames,
      allowMissingDecoder: false,
    });

    assert.equal(evidence.source, 'client');
  });

  it('uses the uploaded stills outside production when ffmpeg is not installed', () => {
    const evidence = selectLivenessEvidence({
      identityRequired: true,
      extraction: { status: 'unavailable' },
      clientFrames,
      allowMissingDecoder: true,
    });

    assert.equal(evidence.source, 'client');
    if (evidence.source === 'client') {
      assert.deepEqual(evidence.frames, clientFrames);
    }
  });

  it('uses the uploaded stills in production when ffmpeg is not installed', () => {
    const evidence = selectLivenessEvidence({
      identityRequired: true,
      extraction: { status: 'unavailable' },
      clientFrames,
      allowMissingDecoder: false,
    });

    assert.equal(evidence.source, 'client');
    if (evidence.source === 'client') {
      assert.deepEqual(evidence.frames, clientFrames);
    }
  });
});

describe('sniffVideoExtension', () => {
  it('recognises a WebM file even when the browser label is wrong', () => {
    const webm = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x00]);
    assert.equal(sniffVideoExtension(webm), 'webm');
  });
});

describe('extractLivenessVideoFrames', () => {
  it('reports the decoder missing when FFMPEG_PATH does not exist', async () => {
    const previous = process.env.FFMPEG_PATH;
    process.env.FFMPEG_PATH = '/nonexistent/ffmpeg-kyc-test';
    try {
      const result = await extractLivenessVideoFrames(Buffer.from('not-a-video'), 'webm');
      assert.equal(result.status, 'unavailable');
    } finally {
      if (previous === undefined) delete process.env.FFMPEG_PATH;
      else process.env.FFMPEG_PATH = previous;
    }
  });
});
