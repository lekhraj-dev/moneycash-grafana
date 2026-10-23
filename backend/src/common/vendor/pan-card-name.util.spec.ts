import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { extractPanCardName } from './pan-card-name.util';

describe('extractPanCardName', () => {
  it('prefers the NSDL registered name over the submitted name', () => {
    assert.equal(
      extractPanCardName({
        responsePayload: { data: { fullName: 'Registered Name' } },
        requestPayload: { input: { name: 'Submitted Name' } },
        fallback: 'Entered Name',
      }),
      'REGISTERED NAME',
    );
  });

  it('uses the submitted name when the response has none', () => {
    assert.equal(
      extractPanCardName({
        responsePayload: { data: { panStatus: 'valid' } },
        requestPayload: { input: { name: 'Submitted Name' } },
        fallback: 'Entered Name',
      }),
      'SUBMITTED NAME',
    );
  });

  it('falls back to the entered name', () => {
    assert.equal(extractPanCardName({ fallback: 'Entered Name' }), 'ENTERED NAME');
  });

  it('returns null when nothing yields a name', () => {
    assert.equal(extractPanCardName({ responsePayload: { data: {} } }), null);
  });

  it('caps the stored name at 100 characters', () => {
    assert.equal(extractPanCardName({ fallback: 'A'.repeat(120) })?.length, 100);
  });
});
