import { extractAadhaarIdentityFromVendor } from '../../kyc/aadhaar-lead-identity-match.util';
import { extractAadhaarPhotoString, isTenacioVendorBusinessSuccess } from '../../kyc/aadhaar-vendor-parse.util';
import {
  credostackDigilockerToVendorEnvelope,
  mapCredostackDigilockerDetailsToFormEnvelope,
  mapCredostackDigilockerInitToSessionFields,
} from './credostack-digilocker-response.util';

describe('credostack-digilocker-response.util', () => {
  it('maps generate-url to transactionId + login url', () => {
    const vendor = credostackDigilockerToVendorEnvelope(200, {
      status: true,
      requestId: 'r1',
      data: { transactionId: '280049944826928235', url: 'https://smler.in/DIGTAP/x', kycUrl: 'https://k.example' },
      error: null,
    });
    expect(mapCredostackDigilockerInitToSessionFields(vendor)).toEqual({
      transactionId: '280049944826928235',
      url: 'https://smler.in/DIGTAP/x',
    });
  });

  it('reshapes details so the shared Aadhaar parsers read identity and photo', () => {
    const vendor = mapCredostackDigilockerDetailsToFormEnvelope(
      credostackDigilockerToVendorEnvelope(200, {
        status: true,
        requestId: 'r2',
        data: {
          name: 'Atul Jain',
          gender: 'M',
          dob: '04-08-1988',
          address: { house: 'H1', dist: 'Gwalior', pc: '474006' },
          image: 'A'.repeat(400),
          xmlResponse: '<xml/>',
          digilockerFiles: [{ docLink: 'https://s3.example/x' }],
        },
        error: null,
      }),
    ) as { data: Record<string, unknown> };

    expect(isTenacioVendorBusinessSuccess(vendor)).toBe(true);
    const identity = extractAadhaarIdentityFromVendor(vendor);
    expect(identity.fullName).toBe('Atul Jain');
    expect(identity.gender).toBe('M');
    expect(identity.dateOfBirth?.toISOString().slice(0, 10)).toBe('1988-08-04');
    expect(extractAadhaarPhotoString(vendor)).not.toBeNull();
    expect(vendor.data.xmlResponse).toBeUndefined();
    expect(vendor.data.digilockerFiles).toBeUndefined();
    expect(vendor.data.full_address).toBe('H1, Gwalior, 474006');
  });

  it('turns a Credostack failure into a non-success envelope', () => {
    const vendor = credostackDigilockerToVendorEnvelope(502, {
      status: false,
      requestId: 'r3',
      data: null,
      error: { code: 'DG1001', message: 'consent denied' },
    });
    expect(isTenacioVendorBusinessSuccess(vendor)).toBe(false);
    expect(vendor).toMatchObject({ status: 'error', serviceError: { code: 'DG1001', message: 'consent denied' } });
  });
});
