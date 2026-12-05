import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

const BOM = '﻿';
const LINE_ENDING = '\r\n';

export function escapeCsvField(value: string): string {
  if (/[",\r\n]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

// 行の型ごとに列順が違う（解析結果の Row と取り込み用の CsvRow）ため、列は呼び出し側が渡す。
export function rowsToCsv<T>(rows: T[], columns: readonly (keyof T)[]): string {
  const header = columns.map(String).join(',');
  const lines = rows.map((row) =>
    columns
      .map((col) => {
        const value = row[col];
        return escapeCsvField(typeof value === 'string' ? value : '');
      })
      .join(',')
  );
  return [header, ...lines].join(LINE_ENDING) + LINE_ENDING;
}

export function writeCsvFile<T>(filePath: string, rows: T[], columns: readonly (keyof T)[]): void {
  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(filePath, BOM + rowsToCsv(rows, columns), 'utf8');
}

// RFC 4180 形式（引用符で囲まれたカンマ・改行・"" を含む）を読む。BOM は読み飛ばす。
export function parseCsv(text: string): string[][] {
  const src = text.startsWith(BOM) ? text.slice(1) : text;
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  const endRow = () => {
    row.push(field);
    rows.push(row);
    row = [];
    field = '';
  };

  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    if (inQuotes) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\r' && src[i + 1] === '\n') {
      endRow();
      i += 1;
    } else if (ch === '\n') {
      endRow();
    } else {
      field += ch;
    }
  }
  if (field !== '' || row.length > 0) endRow();
  return rows;
}
