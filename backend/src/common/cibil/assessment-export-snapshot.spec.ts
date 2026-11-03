import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildAssessmentExportSnapshot,
  cellsFromAssessmentExportSnapshot,
  isAssessmentExportSnapshot,
  serializeAssessmentExportCells,
} from './assessment-export-snapshot';
import { CIBIL_ASSESSMENT_EXPORT_HEADERS } from './cibil-assessment-export';

describe('assessment-export-snapshot', () => {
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
});
