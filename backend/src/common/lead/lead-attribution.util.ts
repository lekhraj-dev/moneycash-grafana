import { LeadAttributionChannel, type Prisma } from '@prisma/client';

const DAY_MS = 24 * 60 * 60 * 1000;
export const ORGANIC_OWNER_SOURCE = 'organic';

export type UtmTouch = {
  utmSource: string | null;
  utmMedium: string | null;
  utmCampaign: string | null;
  utmTerm: string | null;
  utmContent: string | null;
};

export type UtmAttributionWindow = {
  lockDays: number;
  repeatReopenDays: number;
};

export type AttributionOwnerState = {
  channel: LeadAttributionChannel | null;
  utmId: bigint | null;
  utmSource: string | null;
  assignedAt: Date | null;
  lockedUntil: Date | null;
};

/**
 * REPEAT: last disbursal within reopen window — lead channel only.
 * KEEP: current owner stays (inside lock, or lock expired with no UTM).
 * ASSIGN_UTM: this login's UTM becomes the owner with a fresh lock.
 * ASSIGN_ORGANIC: no owner + no UTM → ORGANIC owner with a fresh lock.
 */
export type AttributionDecision = 'REPEAT' | 'KEEP' | 'ASSIGN_UTM' | 'ASSIGN_ORGANIC';

export function normalizeUtmTouch(
  raw: Partial<Record<keyof UtmTouch, string | null | undefined>>,
): UtmTouch | null {
  const pick = (v: string | null | undefined) => v?.trim() || null;
  const touch: UtmTouch = {
    utmSource: pick(raw.utmSource),
    utmMedium: pick(raw.utmMedium),
    utmCampaign: pick(raw.utmCampaign),
    utmTerm: pick(raw.utmTerm),
    utmContent: pick(raw.utmContent),
  };
  return Object.values(touch).some(Boolean) ? touch : null;
}

export function ownerSourceLabel(owner: Pick<AttributionOwnerState, 'channel' | 'utmSource'>): string | null {
  if (owner.channel === LeadAttributionChannel.ORGANIC) return ORGANIC_OWNER_SOURCE;
  if (owner.channel === LeadAttributionChannel.MARKETING) {
    return owner.utmSource?.trim() || null;
  }
  return null;
}

/** LOS list/report/details display label for the credited owner source. */
export function attributionOwnerSourceLabel(
  channel: LeadAttributionChannel | null | undefined,
  attributionUtmSource: string | null | undefined,
  sourceName?: string | null,
): string | null {
  if (channel === LeadAttributionChannel.REPEAT) return 'Repeat';
  if (channel === LeadAttributionChannel.ORGANIC) return 'Organic';
  return attributionUtmSource?.trim() || sourceName?.trim() || null;
}

export function hasActiveOwner(owner: AttributionOwnerState): boolean {
  return (
    owner.channel === LeadAttributionChannel.MARKETING ||
    owner.channel === LeadAttributionChannel.ORGANIC
  );
}

/**
 * When past the reopen window, owners assigned before the last disbursal are ignored
 * (treated as no owner). Returns the filtered owner and the ignored previous source (if any).
 */
export function filterOwnerForReopen(input: {
  lastDisbursedAt: Date | null;
  owner: AttributionOwnerState;
  now: Date;
  repeatReopenDays: number;
}): { owner: AttributionOwnerState; ignoredPreviousSource: string | null } {
  const { lastDisbursedAt, owner, now, repeatReopenDays } = input;
  if (!lastDisbursedAt) {
    return { owner, ignoredPreviousSource: null };
  }
  const reopenAt = lastDisbursedAt.getTime() + repeatReopenDays * DAY_MS;
  if (now.getTime() < reopenAt) {
    return { owner, ignoredPreviousSource: null };
  }
  if (
    hasActiveOwner(owner) &&
    owner.assignedAt &&
    owner.assignedAt.getTime() < lastDisbursedAt.getTime()
  ) {
    return {
      owner: {
        channel: null,
        utmId: null,
        utmSource: null,
        assignedAt: null,
        lockedUntil: null,
      },
      ignoredPreviousSource: ownerSourceLabel(owner),
    };
  }
  return { owner, ignoredPreviousSource: null };
}

export function decideLoginAttribution(input: {
  lastDisbursedAt: Date | null;
  owner: AttributionOwnerState;
  hasTouch: boolean;
  now: Date;
  repeatReopenDays: number;
}): AttributionDecision {
  const { lastDisbursedAt, hasTouch, now, repeatReopenDays } = input;

  if (lastDisbursedAt) {
    const reopenAt = lastDisbursedAt.getTime() + repeatReopenDays * DAY_MS;
    if (now.getTime() < reopenAt) return 'REPEAT';
  }

  const { owner } = filterOwnerForReopen({
    lastDisbursedAt,
    owner: input.owner,
    now,
    repeatReopenDays,
  });

  if (!hasActiveOwner(owner)) {
    return hasTouch ? 'ASSIGN_UTM' : 'ASSIGN_ORGANIC';
  }

  if (owner.lockedUntil && now.getTime() < owner.lockedUntil.getTime()) {
    return 'KEEP';
  }

  // Lock expired: new UTM replaces; no UTM keeps current owner.
  return hasTouch ? 'ASSIGN_UTM' : 'KEEP';
}

type SourceUtmCandidate = {
  leadSourceId: number;
  utmSource: string | null;
  utmMedium: string | null;
  utmCampaign: string | null;
  utmTerm: string | null;
  utmContent: string | null;
};

const SOURCE_UTM_FIELDS = ['utmSource', 'utmMedium', 'utmCampaign', 'utmTerm', 'utmContent'] as const;

/**
 * A `source_utm` row matches when every value it defines equals the touch (case-insensitive).
 * The row defining the most values wins.
 */
export function pickLeadSourceIdForTouch(rows: SourceUtmCandidate[], touch: UtmTouch): number | null {
  let best: { leadSourceId: number; score: number } | null = null;
  for (const row of rows) {
    let score = 0;
    let matches = true;
    for (const field of SOURCE_UTM_FIELDS) {
      const expected = row[field]?.trim().toLowerCase();
      if (!expected) continue;
      if (touch[field]?.toLowerCase() !== expected) {
        matches = false;
        break;
      }
      score += 1;
    }
    if (matches && score > 0 && (!best || score > best.score)) {
      best = { leadSourceId: row.leadSourceId, score };
    }
  }
  return best?.leadSourceId ?? null;
}

async function resolveLeadSourceId(tx: Prisma.TransactionClient, touch: UtmTouch | null): Promise<number | null> {
  if (!touch?.utmSource) return null;
  const rows = await tx.sourceUtm.findMany({
    where: { isActive: true, utmSource: touch.utmSource, leadSource: { isActive: true } },
    select: {
      leadSourceId: true,
      utmSource: true,
      utmMedium: true,
      utmCampaign: true,
      utmTerm: true,
      utmContent: true,
    },
  });
  return pickLeadSourceIdForTouch(rows, touch);
}

const UTM_TOUCH_SELECT = {
  utmSource: true,
  utmMedium: true,
  utmCampaign: true,
  utmTerm: true,
  utmContent: true,
} as const;

function lockUntil(now: Date, lockDays: number): Date {
  return new Date(now.getTime() + lockDays * DAY_MS);
}

async function leadAlreadyHasLoan(tx: Prisma.TransactionClient, leadId: bigint): Promise<boolean> {
  const applications = await tx.application.findMany({
    where: { leadId },
    select: { id: true },
  });
  if (applications.length === 0) return false;
  const loan = await tx.loanAccount.findFirst({
    where: { applicationId: { in: applications.map((application) => application.id) } },
    select: { id: true },
  });
  return loan != null;
}

type LeadSnapshot = {
  attributionChannel: LeadAttributionChannel;
  attributionUtmId: bigint | null;
  sourceId: number | null;
  latestSource: string | null;
  latestMedium: string | null;
  latestCampaign: string | null;
  latestUtmAt: Date | null;
  previousOwnerSource: string | null;
  ownerChangedAt: Date | null;
};

/**
 * Runs on every mobile OTP login, inside the login transaction.
 * Logs the UTM (if any), updates customer latest_*, then applies owner rules and
 * snapshots onto the active lead (unless that lead already has a loan).
 */
export async function applyLoginAttribution(
  tx: Prisma.TransactionClient,
  params: {
    customerId: bigint;
    leadId: bigint;
    touch: UtmTouch | null;
    now: Date;
    window: UtmAttributionWindow;
  },
): Promise<AttributionDecision | null> {
  const { customerId, leadId, touch, now, window } = params;

  const utmRow = touch
    ? await tx.leadUtm.create({ data: { leadId, ...touch }, select: { id: true, ...UTM_TOUCH_SELECT } })
    : null;

  if (touch) {
    await tx.customer.update({
      where: { id: customerId },
      data: {
        latestSource: touch.utmSource,
        latestMedium: touch.utmMedium,
        latestCampaign: touch.utmCampaign,
        latestUtmAt: now,
      },
    });
  }

  // A nested `application: { leadId }` filter compiles to a subquery Prisma runs with
  // `LIMIT ?`. MySQL will not use `application.lead_id` for that shape and can scan
  // `loan_account` until the 5s login transaction expires. Look up the lead's
  // applications by index, then the unique loan row.
  if (await leadAlreadyHasLoan(tx, leadId)) return null;

  const [lastDisbursal, customer] = await Promise.all([
    tx.loanAccount.aggregate({
      where: { customerId },
      _max: { disbursedAt: true },
    }),
    tx.customer.findUnique({
      where: { id: customerId },
      select: {
        attributionUtmId: true,
        attributionChannel: true,
        attributionAssignedAt: true,
        attributionLockedUntil: true,
        previousOwnerSource: true,
        ownerChangedAt: true,
        latestSource: true,
        latestMedium: true,
        latestCampaign: true,
        latestUtmAt: true,
        attributionUtm: { select: UTM_TOUCH_SELECT },
      },
    }),
  ]);

  const lastDisbursedAt = lastDisbursal._max.disbursedAt ?? null;
  const owner: AttributionOwnerState = {
    channel: customer?.attributionChannel ?? null,
    utmId: customer?.attributionUtmId ?? null,
    utmSource: customer?.attributionUtm?.utmSource ?? null,
    assignedAt: customer?.attributionAssignedAt ?? null,
    lockedUntil: customer?.attributionLockedUntil ?? null,
  };

  const { owner: effectiveOwner, ignoredPreviousSource } = filterOwnerForReopen({
    lastDisbursedAt,
    owner,
    now,
    repeatReopenDays: window.repeatReopenDays,
  });

  const decision = decideLoginAttribution({
    lastDisbursedAt,
    owner,
    hasTouch: Boolean(utmRow),
    now,
    repeatReopenDays: window.repeatReopenDays,
  });

  const latestSource = touch ? touch.utmSource : (customer?.latestSource ?? null);
  const latestMedium = touch ? touch.utmMedium : (customer?.latestMedium ?? null);
  const latestCampaign = touch ? touch.utmCampaign : (customer?.latestCampaign ?? null);
  const latestUtmAt = touch ? now : (customer?.latestUtmAt ?? null);

  if (decision === 'REPEAT') {
    await tx.lead.update({
      where: { id: leadId },
      data: {
        attributionChannel: LeadAttributionChannel.REPEAT,
        attributionUtmId: null,
        sourceId: null,
        latestSource,
        latestMedium,
        latestCampaign,
        latestUtmAt,
        previousOwnerSource: customer?.previousOwnerSource ?? null,
        ownerChangedAt: customer?.ownerChangedAt ?? null,
      },
    });
    return decision;
  }

  let previousOwnerSource = customer?.previousOwnerSource ?? null;
  let ownerChangedAt = customer?.ownerChangedAt ?? null;
  let attributionUtmId = customer?.attributionUtmId ?? null;
  let attributionChannel: LeadAttributionChannel | null = customer?.attributionChannel ?? null;
  let ownerTouch: UtmTouch | null = customer?.attributionUtm
    ? {
        utmSource: customer.attributionUtm.utmSource,
        utmMedium: customer.attributionUtm.utmMedium,
        utmCampaign: customer.attributionUtm.utmCampaign,
        utmTerm: customer.attributionUtm.utmTerm,
        utmContent: customer.attributionUtm.utmContent,
      }
    : null;

  if (decision === 'ASSIGN_UTM') {
    const displaced =
      ignoredPreviousSource ??
      (hasActiveOwner(effectiveOwner) ? ownerSourceLabel(effectiveOwner) : null);
    if (displaced) {
      previousOwnerSource = displaced;
      ownerChangedAt = now;
    }
    attributionUtmId = utmRow!.id;
    attributionChannel = LeadAttributionChannel.MARKETING;
    ownerTouch = touch;
    await tx.customer.update({
      where: { id: customerId },
      data: {
        attributionUtmId,
        attributionLeadId: leadId,
        attributionChannel,
        attributionAssignedAt: now,
        attributionLockedUntil: lockUntil(now, window.lockDays),
        previousOwnerSource,
        ownerChangedAt,
      },
    });
  } else if (decision === 'ASSIGN_ORGANIC') {
    if (ignoredPreviousSource) {
      previousOwnerSource = ignoredPreviousSource;
      ownerChangedAt = now;
    }
    attributionUtmId = null;
    attributionChannel = LeadAttributionChannel.ORGANIC;
    ownerTouch = null;
    await tx.customer.update({
      where: { id: customerId },
      data: {
        attributionUtmId: null,
        attributionLeadId: leadId,
        attributionChannel,
        attributionAssignedAt: now,
        attributionLockedUntil: lockUntil(now, window.lockDays),
        previousOwnerSource,
        ownerChangedAt,
      },
    });
  }

  const snapshotChannel =
    attributionChannel === LeadAttributionChannel.ORGANIC
      ? LeadAttributionChannel.ORGANIC
      : LeadAttributionChannel.MARKETING;

  const snapshot: LeadSnapshot = {
    attributionChannel: snapshotChannel,
    attributionUtmId: snapshotChannel === LeadAttributionChannel.MARKETING ? attributionUtmId : null,
    sourceId:
      snapshotChannel === LeadAttributionChannel.MARKETING
        ? await resolveLeadSourceId(tx, ownerTouch)
        : null,
    latestSource,
    latestMedium,
    latestCampaign,
    latestUtmAt,
    previousOwnerSource,
    ownerChangedAt,
  };

  await tx.lead.update({ where: { id: leadId }, data: snapshot });
  return decision;
}
