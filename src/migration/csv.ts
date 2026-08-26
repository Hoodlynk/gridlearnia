/**
 * A small, dependency-free RFC 4180 CSV reader.
 *
 * School exports are not clean: they arrive with a UTF-8 BOM from Excel, CRLF
 * line endings, quoted fields containing commas and newlines, and a trailing
 * blank line. All of that is handled here so the importers only ever see
 * `Record<string, string>` keyed by header.
 */

export interface ParsedCsv {
  /** Header cells in source order, trimmed. */
  columns: string[];
  /** One entry per data row, keyed by header. */
  rows: Record<string, string>[];
}

export class CsvParseError extends Error {}

/** Split one CSV document into a grid of raw cells. */
const toGrid = (input: string): string[][] => {
  const text = input.replace(/^﻿/, '');
  const grid: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  let i = 0;

  const endField = () => {
    row.push(field);
    field = '';
  };
  const endRow = () => {
    endField();
    grid.push(row);
    row = [];
  };

  while (i < text.length) {
    const char = text[i];

    if (quoted) {
      if (char === '"') {
        // "" inside a quoted field is a literal quote.
        if (text[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        quoted = false;
        i += 1;
        continue;
      }
      field += char;
      i += 1;
      continue;
    }

    if (char === '"' && field === '') {
      quoted = true;
      i += 1;
      continue;
    }
    if (char === ',') {
      endField();
      i += 1;
      continue;
    }
    if (char === '\r') {
      // Swallow CR; the following LF (or its absence) ends the row.
      if (text[i + 1] === '\n') i += 1;
      endRow();
      i += 1;
      continue;
    }
    if (char === '\n') {
      endRow();
      i += 1;
      continue;
    }

    field += char;
    i += 1;
  }

  if (quoted) {
    throw new CsvParseError('Unterminated quoted field — check for a stray "');
  }
  // Flush the last row unless the file ended on a newline.
  if (field !== '' || row.length > 0) endRow();

  return grid;
};

/** Normalize a header cell so "Admission No." and "admission_no" both match. */
export const normalizeHeader = (header: string): string =>
  header
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, '')
    .replace(/[^a-z0-9]/g, '');

export const parseCsv = (input: string): ParsedCsv => {
  const grid = toGrid(input).filter(
    // Drop rows that are entirely empty — a trailing newline, or the blank
    // separator row Excel likes to leave between blocks.
    (row) => row.some((cell) => cell.trim() !== ''),
  );

  if (grid.length === 0) throw new CsvParseError('The file is empty');

  const columns = grid[0].map((cell) => cell.trim());
  if (columns.every((c) => c === '')) {
    throw new CsvParseError('The first row must be a header row');
  }

  const rows = grid.slice(1).map((cells) => {
    const row: Record<string, string> = {};
    columns.forEach((column, index) => {
      if (!column) return;
      row[column] = (cells[index] ?? '').trim();
    });
    return row;
  });

  return { columns, rows };
};

/**
 * Read a value from a parsed row by any of its accepted header spellings.
 * Matching is on the normalized header, so "Adm No", "adm_no" and "ADMNO" all
 * find the same column.
 */
export const cell = (
  row: Record<string, string>,
  aliases: string[],
): string | undefined => {
  const wanted = new Set(aliases.map(normalizeHeader));
  for (const [key, value] of Object.entries(row)) {
    if (wanted.has(normalizeHeader(key))) {
      const trimmed = value?.trim();
      if (trimmed) return trimmed;
    }
  }
  return undefined;
};

/** Render rows back to CSV — used for the downloadable templates. */
export const toCsv = (columns: string[], rows: string[][] = []): string => {
  const escape = (value: string): string =>
    /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
  return [columns, ...rows].map((row) => row.map(escape).join(',')).join('\r\n');
};
