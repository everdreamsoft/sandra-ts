/** CSV import/export (PHP: Import/CsvImporter + Export/CsvExporter). */
import type { EntityFactory, RefInput } from '../entity/factory.js';

export interface CsvExportOptions {
  delimiter?: string;
  fields?: string[];
  includeIds?: boolean;
}

export interface CsvImportOptions {
  delimiter?: string;
  /** Upsert key: when set, rows update the entity matching this ref. */
  uniqueRef?: string;
  /** Skip rows that fail validation instead of aborting. */
  skipInvalid?: boolean;
}

export interface CsvImportResult {
  created: number;
  updated: number;
  skipped: number;
  errors: Array<{ line: number; message: string }>;
}

function escapeCsv(value: string, delimiter: string): string {
  if (value.includes(delimiter) || value.includes('"') || value.includes('\n') || value.includes('\r')) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

/** RFC-4180-ish CSV line parser (handles quoted fields with embedded delimiters). */
export function parseCsvLine(line: string, delimiter: string): string[] {
  const out: string[] = [];
  let field = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    if (inQuotes) {
      if (c === '"') {
        if (line[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += c;
      }
    } else if (c === '"') {
      inQuotes = true;
    } else if (c === delimiter) {
      out.push(field);
      field = '';
    } else {
      field += c;
    }
  }
  out.push(field);
  return out;
}

export async function exportCsv(factory: EntityFactory, opts?: CsvExportOptions): Promise<string> {
  const delimiter = opts?.delimiter ?? ',';

  // discover columns from the data unless projected
  let fields = opts?.fields;
  const rows: Array<{ id: number; conceptId: number; refs: Record<string, string> }> = [];
  for await (const entity of factory.stream()) {
    rows.push({ id: entity.id, conceptId: entity.conceptId, refs: { ...entity.refs() } });
  }
  if (!fields) {
    const set = new Set<string>();
    for (const row of rows) for (const key of Object.keys(row.refs)) set.add(key);
    fields = [...set].sort();
  }

  const header = [...(opts?.includeIds ? ['__id', '__conceptId'] : []), ...fields];
  const lines = [header.map((h) => escapeCsv(h, delimiter)).join(delimiter)];
  for (const row of rows) {
    const cells = [
      ...(opts?.includeIds ? [String(row.id), String(row.conceptId)] : []),
      ...fields.map((f) => escapeCsv(row.refs[f] ?? '', delimiter)),
    ];
    lines.push(cells.join(delimiter));
  }
  return lines.join('\n');
}

export async function importCsv(
  factory: EntityFactory,
  csv: string,
  opts?: CsvImportOptions,
): Promise<CsvImportResult> {
  const delimiter = opts?.delimiter ?? ',';
  const result: CsvImportResult = { created: 0, updated: 0, skipped: 0, errors: [] };

  const lines = csv.split(/\r?\n/).filter((l) => l.length > 0);
  if (lines.length < 2) return result;
  const header = parseCsvLine(lines[0]!, delimiter).map((h) => h.trim());

  for (let i = 1; i < lines.length; i++) {
    const cells = parseCsvLine(lines[i]!, delimiter);
    const refs: RefInput = {};
    header.forEach((name, col) => {
      if (name.startsWith('__')) return;
      const value = cells[col];
      if (value !== undefined && value !== '') refs[name] = value;
    });
    try {
      if (opts?.uniqueRef && refs[opts.uniqueRef] !== undefined) {
        const keyValue = refs[opts.uniqueRef]!;
        const existing = await factory.first(opts.uniqueRef, keyValue);
        if (existing) {
          await factory.update(existing, refs);
          result.updated++;
          continue;
        }
      }
      await factory.createNew(refs);
      result.created++;
    } catch (err) {
      if (opts?.skipInvalid) {
        result.skipped++;
        result.errors.push({ line: i + 1, message: (err as Error).message });
      } else {
        throw err;
      }
    }
  }
  return result;
}
