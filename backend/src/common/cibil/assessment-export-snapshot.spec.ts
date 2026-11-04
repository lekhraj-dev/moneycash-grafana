import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import {
  areAssessmentExportSnapshotPersistsDisabled,
  buildAssessmentExportSnapshot,
  cellsFromAssessmentExportSnapshot,
  disableAssessmentExportSnapshotPersists,
  isAssessmentExportSnapshot,
  isDatabaseCapacityError,
  persistAssessmentExportSnapshots,
  resetAssessmentExportSnapshotPersistGateForTests,
  serializeAssessmentExportCells,
} from './assessment-export-snapshot';
import { CIBIL_ASSESSMENT_EXPORT_HEADERS } from './cibil-assessment-export';

describe('assessment-export-snapshot', () => {
  afterEach(() => {
    resetAssessmentExportSnapshotPersistGateForTests();
  });

  it('round-trips cells with user_id overwritten at read time', () => {
    const snapshot = {
      v: 1 as const,
      cells: serializeAssessmentExportCells(
        CIBIL_ASSESSMENT_EXPORT_HEADERS.map((_, i) => (i === 0 ? 0 : i === 1 ? 720 : null)),
      ),
    };
    assert.equal(isAssessmentExportSnapshot(snapshot), true);
    const cells = cellsFromAssessmentExportSnapshot(snapshot, 42);
    assert.ok(cells);
    assert.equal(cells[0], 42);
    assert.equal(cells[1], 720);
    assert.equal(cells.length, CIBIL_ASSESSMENT_EXPORT_HEADERS.length);
  });

  it('rejects malformed snapshots', () => {
    assert.equal(isAssessmentExportSnapshot(null), false);
    assert.equal(isAssessmentExportSnapshot({ v: 1, cells: [] }), false);
    assert.equal(cellsFromAssessmentExportSnapshot({ v: 2, cells: [] }, 1), null);
  });

  it('builds a snapshot from an empty-ish payload without throwing shape errors', () => {
    const snapshot = buildAssessmentExportSnapshot({ data: {} }, 650);
    assert.equal(snapshot.v, 1);
    assert.equal(snapshot.cells.length, CIBIL_ASSESSMENT_EXPORT_HEADERS.length);
    assert.equal(snapshot.cells[0], 0);
  });

  it('detects MySQL table-full / disk-full capacity errors', () => {
    assert.equal(
      isDatabaseCapacityError(
        new Error("Invalid `prisma.bureauReport.update()` invocation:\nDatabase error. Code: `1114`. Message: `The table 'bureau_report' is full`"),
      ),
      true,
    );
    assert.equal(isDatabaseCapacityError(new Error('P2002 unique constraint')), false);
  });

  it('trips the persist gate on table-full and skips later writes', async () => {
    let transactions = 0;
    const db = {
      $transaction: async () => {
        transactions += 1;
        throw new Error("Database error. Code: `1114`. Message: `The table 'bureau_report' is full`");
      },
      bureauReport: {
        update: () => ({}),
      },
    };

    await assert.rejects(() =>
      persistAssessmentExportSnapshots(db as never, [
        { id: 1n, snapshot: buildAssessmentExportSnapshot({}, 1) },
      ]),
    );
    assert.equal(areAssessmentExportSnapshotPersistsDisabled(), true);
    assert.equal(transactions, 1);

    await persistAssessmentExportSnapshots(db as never, [
      { id: 2n, snapshot: buildAssessmentExportSnapshot({}, 2) },
    ]);
    assert.equal(transactions, 1);
  });

  it('disableAssessmentExportSnapshotPersists is idempotent', () => {
    disableAssessmentExportSnapshotPersists('first');
    disableAssessmentExportSnapshotPersists('second');
    assert.equal(areAssessmentExportSnapshotPersistsDisabled(), true);
  });
});
