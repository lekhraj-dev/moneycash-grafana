import { LeadAttributionChannel } from '@prisma/client';
import {
  attributionOwnerSourceLabel,
  decideLoginAttribution,
  filterOwnerForReopen,
  hasActiveOwner,
  ownerSourceLabel,
  pickLeadSourceIdForTouch,
  type AttributionOwnerState,
} from './lead-attribution.util';

const DAY_MS = 24 * 60 * 60 * 1000;

function owner(partial: Partial<AttributionOwnerState> = {}): AttributionOwnerState {
  return {
    channel: LeadAttributionChannel.MARKETING,
    utmId: 1n,
    utmSource: 'facebook',
    assignedAt: new Date('2026-01-01T00:00:00.000Z'),
    lockedUntil: new Date('2026-01-31T00:00:00.000Z'),
    ...partial,
  };
}

describe('decideLoginAttribution', () => {
  const now = new Date('2026-02-15T12:00:00.000Z');
  const repeatReopenDays = 180;

  it('no owner with UTM → ASSIGN_UTM', () => {
    expect(
      decideLoginAttribution({
        lastDisbursedAt: null,
        owner: owner({ channel: null, utmId: null, utmSource: null, assignedAt: null, lockedUntil: null }),
        hasTouch: true,
        now,
        repeatReopenDays,
      }),
    ).toBe('ASSIGN_UTM');
  });

  it('no owner without UTM → ASSIGN_ORGANIC', () => {
    expect(
      decideLoginAttribution({
        lastDisbursedAt: null,
        owner: owner({ channel: null, utmId: null, utmSource: null, assignedAt: null, lockedUntil: null }),
        hasTouch: false,
        now,
        repeatReopenDays,
      }),
    ).toBe('ASSIGN_ORGANIC');
  });

  it('UTM inside lock → KEEP', () => {
    expect(
      decideLoginAttribution({
        lastDisbursedAt: null,
        owner: owner({ lockedUntil: new Date(now.getTime() + DAY_MS) }),
        hasTouch: true,
        now,
        repeatReopenDays,
      }),
    ).toBe('KEEP');
  });

  it('ORGANIC inside lock with UTM → KEEP', () => {
    expect(
      decideLoginAttribution({
        lastDisbursedAt: null,
        owner: owner({
          channel: LeadAttributionChannel.ORGANIC,
          utmId: null,
          utmSource: null,
          lockedUntil: new Date(now.getTime() + DAY_MS),
        }),
        hasTouch: true,
        now,
        repeatReopenDays,
      }),
    ).toBe('KEEP');
  });

  it('lock expired without UTM → KEEP', () => {
    expect(
      decideLoginAttribution({
        lastDisbursedAt: null,
        owner: owner({ lockedUntil: new Date(now.getTime() - DAY_MS) }),
        hasTouch: false,
        now,
        repeatReopenDays,
      }),
    ).toBe('KEEP');
  });

  it('lock expired with UTM → ASSIGN_UTM (replace)', () => {
    expect(
      decideLoginAttribution({
        lastDisbursedAt: null,
        owner: owner({ lockedUntil: new Date(now.getTime() - DAY_MS) }),
        hasTouch: true,
        now,
        repeatReopenDays,
      }),
    ).toBe('ASSIGN_UTM');
  });

  it('repeat customer within 180 days → REPEAT', () => {
    expect(
      decideLoginAttribution({
        lastDisbursedAt: new Date(now.getTime() - 30 * DAY_MS),
        owner: owner(),
        hasTouch: true,
        now,
        repeatReopenDays,
      }),
    ).toBe('REPEAT');
  });

  it('repeat customer past 180 days with pre-disbursal owner + UTM → ASSIGN_UTM', () => {
    const lastDisbursedAt = new Date(now.getTime() - 200 * DAY_MS);
    expect(
      decideLoginAttribution({
        lastDisbursedAt,
        owner: owner({
          assignedAt: new Date(lastDisbursedAt.getTime() - DAY_MS),
          lockedUntil: new Date(now.getTime() + DAY_MS),
        }),
        hasTouch: true,
        now,
        repeatReopenDays,
      }),
    ).toBe('ASSIGN_UTM');
  });

  it('repeat customer past 180 days with pre-disbursal owner + no UTM → ASSIGN_ORGANIC', () => {
    const lastDisbursedAt = new Date(now.getTime() - 200 * DAY_MS);
    expect(
      decideLoginAttribution({
        lastDisbursedAt,
        owner: owner({
          assignedAt: new Date(lastDisbursedAt.getTime() - DAY_MS),
          lockedUntil: new Date(now.getTime() + DAY_MS),
        }),
        hasTouch: false,
        now,
        repeatReopenDays,
      }),
    ).toBe('ASSIGN_ORGANIC');
  });

  it('repeat customer past 180 days with post-disbursal owner still locked → KEEP', () => {
    const lastDisbursedAt = new Date(now.getTime() - 200 * DAY_MS);
    expect(
      decideLoginAttribution({
        lastDisbursedAt,
        owner: owner({
          assignedAt: new Date(lastDisbursedAt.getTime() + DAY_MS),
          lockedUntil: new Date(now.getTime() + DAY_MS),
        }),
        hasTouch: true,
        now,
        repeatReopenDays,
      }),
    ).toBe('KEEP');
  });
});

describe('filterOwnerForReopen', () => {
  const now = new Date('2026-02-15T12:00:00.000Z');

  it('exposes ignored previous source for pre-disbursal owner after reopen', () => {
    const lastDisbursedAt = new Date(now.getTime() - 200 * DAY_MS);
    const result = filterOwnerForReopen({
      lastDisbursedAt,
      owner: owner({
        channel: LeadAttributionChannel.MARKETING,
        utmSource: 'google',
        assignedAt: new Date(lastDisbursedAt.getTime() - DAY_MS),
      }),
      now,
      repeatReopenDays: 180,
    });
    expect(hasActiveOwner(result.owner)).toBe(false);
    expect(result.ignoredPreviousSource).toBe('google');
  });

  it('labels organic previous owner as organic', () => {
    expect(
      ownerSourceLabel({ channel: LeadAttributionChannel.ORGANIC, utmSource: null }),
    ).toBe('organic');
  });

  it('formats LOS owner source display labels', () => {
    expect(attributionOwnerSourceLabel(LeadAttributionChannel.REPEAT, 'fb', 'Partner')).toBe('Repeat');
    expect(attributionOwnerSourceLabel(LeadAttributionChannel.ORGANIC, null, 'Partner')).toBe('Organic');
    expect(attributionOwnerSourceLabel(LeadAttributionChannel.MARKETING, 'facebook', 'Partner')).toBe(
      'facebook',
    );
    expect(attributionOwnerSourceLabel(LeadAttributionChannel.MARKETING, null, 'Partner')).toBe('Partner');
  });
});

describe('pickLeadSourceIdForTouch', () => {
  it('picks the most specific matching source_utm row', () => {
    const id = pickLeadSourceIdForTouch(
      [
        {
          leadSourceId: 1,
          utmSource: 'fb',
          utmMedium: null,
          utmCampaign: null,
          utmTerm: null,
          utmContent: null,
        },
        {
          leadSourceId: 2,
          utmSource: 'fb',
          utmMedium: 'cpc',
          utmCampaign: null,
          utmTerm: null,
          utmContent: null,
        },
      ],
      {
        utmSource: 'fb',
        utmMedium: 'cpc',
        utmCampaign: 'spring',
        utmTerm: null,
        utmContent: null,
      },
    );
    expect(id).toBe(2);
  });
});
