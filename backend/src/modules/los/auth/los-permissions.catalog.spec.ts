import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { LOS_PERMISSION_CATALOG, LOS_PERMISSIONS } from './los-permissions.catalog';

const LOS_DIR = join(__dirname, '..');
const MIGRATIONS_DIR = join(__dirname, '../../../../prisma/migrations');
const RBAC_MIGRATION = join(
  MIGRATIONS_DIR,
  '20261021120000_los_rbac_permissions/migration.sql',
);

/** Routes intentionally open to any signed-in LOS user (no permission key). */
const AUTH_ONLY_ROUTES = new Set([
  "los-data.controller.ts @Get('masters')",
  "los-masters.controller.ts @Get('eligibility-criteria')",
  "los-masters.controller.ts @Get('credit-limit-tiers')",
  "los-masters.controller.ts @Get('settings')",
  "los-masters.controller.ts @Get('sms-templates')",
  "los-masters.controller.ts @Get('vendor-api-configs')",
]);

function quotedKeysAfter(sql: string, marker: string): string[] {
  const start = sql.indexOf(marker);
  assert.ok(start >= 0, `migration is missing "${marker}"`);
  const block = sql.slice(start, sql.indexOf(');', start));
  return [...block.matchAll(/'([a-z_]+\.[a-z_]+)'/g)].map((m) => m[1]);
}

describe('LOS permission catalog', () => {
  it('has unique keys and every LOS_PERMISSIONS key is catalogued', () => {
    const keys = LOS_PERMISSION_CATALOG.map((p) => p.key);
    assert.equal(new Set(keys).size, keys.length);
    assert.deepEqual([...keys].sort(), [...Object.values(LOS_PERMISSIONS)].sort());
  });

  it('migration backfill grants each default level exactly the catalogued keys', () => {
    const rbacSql = readFileSync(RBAC_MIGRATION, 'utf8');
    const allMigrationSql = readdirSync(MIGRATIONS_DIR)
      .filter((name) => !name.startsWith('.'))
      .map((name) => {
        try {
          return readFileSync(join(MIGRATIONS_DIR, name, 'migration.sql'), 'utf8');
        } catch {
          return '';
        }
      })
      .join('\n');
    const grantKeys = (grant: string) =>
      LOS_PERMISSION_CATALOG.filter((p) => p.defaultGrant === grant).map((p) => p.key).sort();
    // Baseline RBAC migration seeds the original agent / team_lead / admin sets.
    assert.deepEqual(
      quotedKeysAfter(rbacSql, '-- "agent" grants').sort(),
      grantKeys('agent'),
    );
    assert.deepEqual(
      quotedKeysAfter(rbacSql, '-- "team_lead" grants').sort(),
      grantKeys('team_lead'),
    );
    const adminFromRbac = quotedKeysAfter(rbacSql, '-- "admin" grants');
    const adminFromLater = [
      ...allMigrationSql.matchAll(/p\.`key`\s*=\s*'([a-z_]+\.[a-z_]+)'/g),
    ].map((m) => m[1]);
    const adminGranted = [...new Set([...adminFromRbac, ...adminFromLater])].sort();
    assert.deepEqual(adminGranted, grantKeys('admin'));
    for (const p of LOS_PERMISSION_CATALOG) {
      assert.ok(
        allMigrationSql.includes(`('${p.key}', `) || allMigrationSql.includes(`'${p.key}'`),
        `migration catalog insert is missing ${p.key}`,
      );
    }
  });

  it('every LOS route requires a permission unless explicitly auth-only', () => {
    const controllers = readdirSync(LOS_DIR).filter(
      (f) => f.endsWith('.controller.ts') && f !== 'los-auth.controller.ts',
    );
    const unguarded: string[] = [];
    for (const file of controllers) {
      const lines = readFileSync(join(LOS_DIR, file), 'utf8').split('\n');
      const controllerIdx = lines.findIndex((l) => l.startsWith('@Controller('));
      const classIdx = lines.findIndex((l, i) => i > controllerIdx && l.startsWith('export class'));
      const header = lines.slice(controllerIdx, classIdx).join('\n');
      assert.ok(header.includes('LosPermissionGuard'), `${file} must use LosPermissionGuard`);
      const classLevel = /^@Require(Any)?LosPermission\(/m.test(header);
      lines.forEach((line, i) => {
        if (i < classIdx) return;
        const route = line.trim();
        if (!/^@(Get|Post|Put|Patch|Delete)\(/.test(route)) return;
        let guarded = classLevel;
        // Decorators (and their multi-line arguments) run until the 2-space-indented method signature.
        for (let j = i + 1; j < lines.length && !/^ {2}(async\s+)?\w+\(/.test(lines[j]); j++) {
          if (/@Require(Any)?LosPermission\(/.test(lines[j])) guarded = true;
        }
        const id = `${file} ${route}`;
        if (!guarded && !AUTH_ONLY_ROUTES.has(id)) unguarded.push(id);
      });
    }
    assert.deepEqual(unguarded, []);
  });
});
