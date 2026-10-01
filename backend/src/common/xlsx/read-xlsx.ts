import { inflateRawSync } from 'node:zlib';

export type XlsxCellValue = string | number | boolean | null;

/** Caps each inflated part so a crafted upload can't zip-bomb the process. */
const MAX_PART_BYTES = 50 * 1024 * 1024;

export class XlsxReadError extends Error {}

type ZipEntry = {
  method: number;
  compressedSize: number;
  uncompressedSize: number;
  localOffset: number;
};

function readZipEntries(buf: Buffer): Map<string, ZipEntry> {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 0xffff); i -= 1) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new XlsxReadError('File is not a valid .xlsx workbook.');

  const count = buf.readUInt16LE(eocd + 10);
  let offset = buf.readUInt32LE(eocd + 16);
  const entries = new Map<string, ZipEntry>();
  for (let i = 0; i < count; i += 1) {
    if (buf.readUInt32LE(offset) !== 0x02014b50) {
      throw new XlsxReadError('File is not a valid .xlsx workbook.');
    }
    const nameLength = buf.readUInt16LE(offset + 28);
    const extraLength = buf.readUInt16LE(offset + 30);
    const commentLength = buf.readUInt16LE(offset + 32);
    entries.set(buf.toString('utf8', offset + 46, offset + 46 + nameLength), {
      method: buf.readUInt16LE(offset + 10),
      compressedSize: buf.readUInt32LE(offset + 20),
      uncompressedSize: buf.readUInt32LE(offset + 24),
      localOffset: buf.readUInt32LE(offset + 42),
    });
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

function readZipText(buf: Buffer, entry: ZipEntry): string {
  if (entry.uncompressedSize > MAX_PART_BYTES) {
    throw new XlsxReadError('Workbook is too large.');
  }
  const header = entry.localOffset;
  if (buf.readUInt32LE(header) !== 0x04034b50) {
    throw new XlsxReadError('File is not a valid .xlsx workbook.');
  }
  const start = header + 30 + buf.readUInt16LE(header + 26) + buf.readUInt16LE(header + 28);
  const data = buf.subarray(start, start + entry.compressedSize);
  if (entry.method === 0) return data.toString('utf8');
  if (entry.method === 8) return inflateRawSync(data, { maxOutputLength: MAX_PART_BYTES }).toString('utf8');
  throw new XlsxReadError('Workbook uses an unsupported compression method.');
}

function decodeXml(text: string): string {
  return text.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|amp|lt|gt|quot|apos);/g, (_, entity: string) => {
    if (entity === 'amp') return '&';
    if (entity === 'lt') return '<';
    if (entity === 'gt') return '>';
    if (entity === 'quot') return '"';
    if (entity === 'apos') return "'";
    const code = entity.startsWith('#x') ? parseInt(entity.slice(2), 16) : parseInt(entity.slice(1), 10);
    return Number.isFinite(code) ? String.fromCodePoint(code) : '';
  });
}

function attr(tagAttrs: string, name: string): string | null {
  const match = new RegExp(`(?:^|\\s)${name}="([^"]*)"`).exec(tagAttrs);
  return match ? decodeXml(match[1]!) : null;
}

/** Concatenates every `<t>` run (rich text included), ignoring phonetic `<rPh>` hints. */
function textRuns(xml: string): string {
  const withoutPhonetic = xml.replace(/<rPh\b[\s\S]*?<\/rPh>/g, '');
  let out = '';
  for (const match of withoutPhonetic.matchAll(/<t\b[^>]*?(?:\/>|>([\s\S]*?)<\/t>)/g)) {
    out += decodeXml(match[1] ?? '');
  }
  return out;
}

function columnIndex(cellRef: string): number | null {
  const letters = /^([A-Z]+)/i.exec(cellRef)?.[1]?.toUpperCase();
  if (!letters) return null;
  let index = 0;
  for (const ch of letters) index = index * 26 + (ch.charCodeAt(0) - 64);
  return index - 1;
}

function firstSheetPath(entries: Map<string, ZipEntry>, buf: Buffer): string {
  const fallback = 'xl/worksheets/sheet1.xml';
  const workbook = entries.get('xl/workbook.xml');
  const rels = entries.get('xl/_rels/workbook.xml.rels');
  if (!workbook || !rels) return fallback;
  const sheetTag = /<sheet\b([^>]*)\/?>/.exec(readZipText(buf, workbook))?.[1];
  const relId = sheetTag ? attr(sheetTag, 'r:id') : null;
  if (!relId) return fallback;
  for (const match of readZipText(buf, rels).matchAll(/<Relationship\b([^>]*)\/?>/g)) {
    if (attr(match[1]!, 'Id') !== relId) continue;
    const target = attr(match[1]!, 'Target');
    if (!target) break;
    return target.startsWith('/') ? target.slice(1) : `xl/${target.replace(/^\.\//, '')}`;
  }
  return fallback;
}

/**
 * Reads the first worksheet of an .xlsx into rows of cell values (row/column positions preserved,
 * missing cells are `null`). Covers shared, inline and formula-cached strings, numbers and booleans;
 * dates come back as their Excel serial number.
 */
export function readFirstSheetRows(file: Buffer): XlsxCellValue[][] {
  try {
    const entries = readZipEntries(file);
    const sheetEntry = entries.get(firstSheetPath(entries, file));
    if (!sheetEntry) throw new XlsxReadError('Workbook has no worksheet.');

    const sharedEntry = entries.get('xl/sharedStrings.xml');
    const sharedStrings = sharedEntry
      ? [...readZipText(file, sharedEntry).matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)].map((m) => textRuns(m[1]!))
      : [];

    const sheetXml = readZipText(file, sheetEntry);
    const sheetData = /<sheetData\b[^>]*>([\s\S]*?)<\/sheetData>/.exec(sheetXml)?.[1] ?? '';
    const rows: XlsxCellValue[][] = [];
    let nextRow = 0;
    for (const rowMatch of sheetData.matchAll(/<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g)) {
      const rowNumber = Number(attr(rowMatch[1]!, 'r'));
      const rowIndex = Number.isInteger(rowNumber) && rowNumber > 0 ? rowNumber - 1 : nextRow;
      nextRow = rowIndex + 1;
      const cells: XlsxCellValue[] = [];
      let nextCol = 0;
      for (const cellMatch of (rowMatch[2] ?? '').matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const attrs = cellMatch[1]!;
        const body = cellMatch[2] ?? '';
        const ref = attr(attrs, 'r');
        const col = (ref ? columnIndex(ref) : null) ?? nextCol;
        nextCol = col + 1;
        const type = attr(attrs, 't');
        const raw = /<v\b[^>]*>([\s\S]*?)<\/v>/.exec(body)?.[1];
        let value: XlsxCellValue = null;
        if (type === 'inlineStr') value = textRuns(/<is\b[^>]*>([\s\S]*?)<\/is>/.exec(body)?.[1] ?? '');
        else if (raw == null) value = null;
        else if (type === 's') value = sharedStrings[Number(raw)] ?? null;
        else if (type === 'str') value = decodeXml(raw);
        else if (type === 'b') value = raw.trim() === '1';
        else if (type === 'e') value = null;
        else {
          const n = Number(raw);
          value = Number.isFinite(n) ? n : decodeXml(raw);
        }
        while (cells.length < col) cells.push(null);
        cells[col] = value;
      }
      while (rows.length < rowIndex) rows.push([]);
      rows[rowIndex] = cells;
    }
    return rows;
  } catch (error) {
    if (error instanceof XlsxReadError) throw error;
    throw new XlsxReadError('Could not read the workbook. Upload a valid .xlsx file.');
  }
}
