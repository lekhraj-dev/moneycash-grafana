/**
 * Minimal runner for lead-attribution decision tests (no Jest in this repo).
 * Usage: node scripts/run-lead-attribution-unit-tests.mjs
 * Requires: prisma generate already run.
 */
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import { register } from 'node:module';

// Load TS via ts-node/transpile if available; else dynamic import of compiled — use jiti-like approach:
// Compile with typescript transpileModule.
import ts from 'typescript';
import fs from 'node:fs';

const require = createRequire(import.meta.url);
const { LeadAttributionChannel } = require('@prisma/client');

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const utilPath = path.join(root, 'src/common/lead/lead-attribution.util.ts');
const source = fs.readFileSync(utilPath, 'utf8');
const { outputText } = ts.transpileModule(source, {
  compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2020,
    esModuleInterop: true,
  },
  fileName: utilPath,
});

const module = { exports: {} };
const wrapper = new Function('exports', 'require', 'module', '__filename', '__dirname', outputText);
wrapper(module.exports, require, module, utilPath, path.dirname(utilPath));
const {
  decideLoginAttribution,
  filterOwnerForReopen,
  hasActiveOwner,
  ownerSourceLabel,
  attributionOwnerSourceLabel,
  pickLeadSourceIdForTouch,
} = module.exports;

const DAY_MS = 24 * 60 * 60 * 1000;
let passed = 0;
let failed = 0;

function owner(partial = {}) {
  return {
    channel: LeadAttributionChannel.MARKETING,
    utmId: 1n,
    utmSource: 'facebook',
    assignedAt: new Date('2026-01-01T00:00:00.000Z'),
    lockedUntil: new Date('2026-01-31T00:00:00.000Z'),
    ...partial,
  };
}

function assertEqual(actual, expected, name) {
  const ok = Object.is(actual, expected) || JSON.stringify(actual) === JSON.stringify(expected);
  if (ok) {
    passed += 1;
    console.log(`  ok  ${name}`);
  } else {
    failed += 1;
    console.error(`  FAIL ${name}\n    expected ${JSON.stringify(expected)}\n    actual   ${JSON.stringify(actual)}`);
  }
}

const now = new Date('2026-02-15T12:00:00.000Z');
const repeatReopenDays = 180;

console.log('decideLoginAttribution');
assertEqual(
  decideLoginAttribution({
    lastDisbursedAt: null,
    owner: owner({ channel: null, utmId: null, utmSource: null, assignedAt: null, lockedUntil: null }),
    hasTouch: true,
    now,
    repeatReopenDays,
  }),
  'ASSIGN_UTM',
  'no owner + UTM',
);
assertEqual(
  decideLoginAttribution({
    lastDisbursedAt: null,
    owner: owner({ channel: null, utmId: null, utmSource: null, assignedAt: null, lockedUntil: null }),
    hasTouch: false,
    now,
    repeatReopenDays,
  }),
  'ASSIGN_ORGANIC',
  'no owner + no UTM',
);
assertEqual(
  decideLoginAttribution({
    lastDisbursedAt: null,
    owner: owner({ lockedUntil: new Date(now.getTime() + DAY_MS) }),
    hasTouch: true,
    now,
    repeatReopenDays,
  }),
  'KEEP',
  'inside lock',
);
assertEqual(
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
  'KEEP',
  'ORGANIC lock blocks UTM',
);
assertEqual(
  decideLoginAttribution({
    lastDisbursedAt: null,
    owner: owner({ lockedUntil: new Date(now.getTime() - DAY_MS) }),
    hasTouch: false,
    now,
    repeatReopenDays,
  }),
  'KEEP',
  'expired + no UTM keeps owner',
);
assertEqual(
  decideLoginAttribution({
    lastDisbursedAt: null,
    owner: owner({ lockedUntil: new Date(now.getTime() - DAY_MS) }),
    hasTouch: true,
    now,
    repeatReopenDays,
  }),
  'ASSIGN_UTM',
  'expired + UTM replaces',
);
assertEqual(
  decideLoginAttribution({
    lastDisbursedAt: new Date(now.getTime() - 30 * DAY_MS),
    owner: owner(),
    hasTouch: true,
    now,
    repeatReopenDays,
  }),
  'REPEAT',
  'within 180 days of disbursal',
);

const lastDisbursedAt = new Date(now.getTime() - 200 * DAY_MS);
assertEqual(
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
  'ASSIGN_UTM',
  'reopen + pre-disbursal owner + UTM',
);
assertEqual(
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
  'ASSIGN_ORGANIC',
  'reopen + pre-disbursal owner + no UTM',
);
assertEqual(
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
  'KEEP',
  'reopen + post-disbursal locked owner',
);

console.log('filterOwnerForReopen / labels');
const filtered = filterOwnerForReopen({
  lastDisbursedAt,
  owner: owner({
    channel: LeadAttributionChannel.MARKETING,
    utmSource: 'google',
    assignedAt: new Date(lastDisbursedAt.getTime() - DAY_MS),
  }),
  now,
  repeatReopenDays: 180,
});
assertEqual(hasActiveOwner(filtered.owner), false, 'ignored owner inactive');
assertEqual(filtered.ignoredPreviousSource, 'google', 'ignored previous source');
assertEqual(
  ownerSourceLabel({ channel: LeadAttributionChannel.ORGANIC, utmSource: null }),
  'organic',
  'organic previous label',
);
assertEqual(attributionOwnerSourceLabel(LeadAttributionChannel.REPEAT, 'fb', 'Partner'), 'Repeat', 'display Repeat');
assertEqual(attributionOwnerSourceLabel(LeadAttributionChannel.ORGANIC, null, 'Partner'), 'Organic', 'display Organic');

console.log('pickLeadSourceIdForTouch');
assertEqual(
  pickLeadSourceIdForTouch(
    [
      { leadSourceId: 1, utmSource: 'fb', utmMedium: null, utmCampaign: null, utmTerm: null, utmContent: null },
      { leadSourceId: 2, utmSource: 'fb', utmMedium: 'cpc', utmCampaign: null, utmTerm: null, utmContent: null },
    ],
    { utmSource: 'fb', utmMedium: 'cpc', utmCampaign: 'spring', utmTerm: null, utmContent: null },
  ),
  2,
  'most specific match',
);

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
