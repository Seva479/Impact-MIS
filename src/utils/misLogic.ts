import * as XLSX from 'xlsx';
import type { AggregationType, FieldType, FormField } from '../types/mis.ts';

export interface HierarchyNode {
  id: string;
  reportingToId: string | null;
}

/**
 * Prevents circular reporting chains (e.g., A -> B -> A).
 */
export function wouldCreateHierarchyCycle(
  nodes: HierarchyNode[],
  userId: string,
  proposedManagerId: string | null
): boolean {
  if (!proposedManagerId) return false;
  if (proposedManagerId === userId) return true;

  const byId = new Map(nodes.map((n) => [n.id, n.reportingToId]));
  const visited = new Set<string>([userId]);
  let current: string | null = proposedManagerId;

  while (current) {
    if (visited.has(current)) return true;
    visited.add(current);
    current = byId.get(current) ?? null;
  }

  return false;
}

/**
 * Collects all direct and indirect subordinate IDs reporting up to managerId.
 */
export function getSubordinateIds(
  nodes: HierarchyNode[],
  managerId: string
): string[] {
  const result = new Set<string>();
  const queue: string[] = [managerId];

  while (queue.length > 0) {
    const current = queue.shift()!;
    for (const node of nodes) {
      if (node.reportingToId === current && !result.has(node.id)) {
        result.add(node.id);
        queue.push(node.id);
      }
    }
  }

  return Array.from(result);
}

/**
 * Computes attainment percentage safely (0-999%).
 */
export function computeTargetAttainment(actual: number, target: number): number {
  if (!Number.isFinite(target) || target <= 0) return actual > 0 ? 100 : 0;
  return Math.round((actual / target) * 100);
}

/**
 * Evaluates a dynamic DashboardWidget metric from submission JSON payloads.
 */
export function evaluateWidgetValue(
  submissions: { dataJson: Record<string, unknown> }[],
  metricFieldKey: string,
  aggregation: AggregationType
): number {
  if (submissions.length === 0) return 0;
  if (metricFieldKey === '_count' || aggregation === 'COUNT') {
    if (metricFieldKey === '_count') return submissions.length;
    return submissions.filter((s) => {
      const v = s.dataJson[metricFieldKey];
      return v !== null && v !== undefined && String(v).trim() !== '';
    }).length;
  }

  const numbers = submissions
    .map((s) => Number(s.dataJson[metricFieldKey]))
    .filter((n) => Number.isFinite(n));

  if (numbers.length === 0) return 0;

  switch (aggregation) {
    case 'SUM':
      return Math.round(numbers.reduce((acc, n) => acc + n, 0) * 100) / 100;
    case 'AVG':
      return (
        Math.round((numbers.reduce((acc, n) => acc + n, 0) / numbers.length) * 100) /
        100
      );
    case 'MIN':
      return Math.min(...numbers);
    case 'MAX':
      return Math.max(...numbers);
    default:
      return 0;
  }
}

/**
 * Groups submission metrics by a fieldKey or villageName for Donut / Bar charts.
 */
export function groupWidgetValues(
  submissions: { villageName?: string | null; dataJson: Record<string, unknown> }[],
  metricFieldKey: string,
  groupByFieldKey: string | null | undefined,
  aggregation: AggregationType
): { name: string; value: number }[] {
  const buckets = new Map<string, { dataJson: Record<string, unknown> }[]>();

  for (const sub of submissions) {
    const rawGroup =
      !groupByFieldKey || groupByFieldKey === 'village'
        ? sub.villageName || 'Unassigned'
        : String(sub.dataJson[groupByFieldKey] ?? 'Other');
    const key = rawGroup.trim() || 'Other';
    const existing = buckets.get(key) ?? [];
    existing.push(sub);
    buckets.set(key, existing);
  }

  return Array.from(buckets.entries())
    .map(([name, groupSubs]) => ({
      name,
      value: evaluateWidgetValue(groupSubs, metricFieldKey, aggregation),
    }))
    .sort((a, b) => b.value - a.value);
}

export function toSnakeKey(raw: string, usedKeys: Set<string>): string {
  const base =
    raw
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '') || 'field';

  let candidate = base;
  let n = 2;
  while (usedKeys.has(candidate)) {
    candidate = `${base}_${n++}`;
  }
  usedKeys.add(candidate);
  return candidate;
}

function isLikelyDate(val: unknown): boolean {
  if (val instanceof Date && !Number.isNaN(val.getTime())) return true;
  if (typeof val === 'string') {
    const t = val.trim();
    return /^\d{4}-\d{2}-\d{2}/.test(t) || /^\d{1,2}[/-]\d{1,2}[/-]\d{2,4}$/.test(t);
  }
  return false;
}

/**
 * Parses an Excel or CSV buffer to infer FormField definitions automatically.
 */
export function parseExcelBufferToFields(buffer: ArrayBuffer): {
  suggestedTitle: string;
  fields: FormField[];
  sampleRowCount: number;
} {
  const workbook = XLSX.read(buffer, { type: 'array', cellDates: true });
  const sheetName = workbook.SheetNames[0];
  if (!sheetName) throw new Error('Workbook contains no sheets');

  const sheet = workbook.Sheets[sheetName];
  const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, { defval: null });
  const matrix = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1 });
  const headers = (matrix[0] ?? [])
    .map((h) => String(h ?? '').trim())
    .filter((h) => h.length > 0);

  if (headers.length === 0) throw new Error('First row must contain column headers');

  const reserved = new Set(['village', 'village_name', 'collected_at', 'date_of_collection']);
  const usedKeys = new Set<string>();
  const fields: FormField[] = [];

  for (const header of headers) {
    const norm = header.toLowerCase().replace(/[^a-z0-9]+/g, '_');
    if (reserved.has(norm)) continue;

    const samples = rows
      .map((r) => r[header])
      .filter((v) => v !== null && v !== undefined && String(v).trim() !== '');

    let fieldType: FieldType = 'TEXT';
    let optionsJson: string[] | null = null;

    if (samples.length > 0) {
      const allNums = samples.every(
        (v) => typeof v === 'number' || (!Number.isNaN(Number(v)) && String(v).trim() !== '')
      );
      const allDates = samples.every((v) => isLikelyDate(v));
      const allBools = samples.every((v) =>
        ['true', 'false', 'yes', 'no'].includes(String(v).trim().toLowerCase())
      );

      if (allBools) {
        fieldType = 'CHECKBOX';
      } else if (allDates) {
        fieldType = 'DATE';
      } else if (allNums) {
        const hasDecimal = samples.some((v) => !Number.isInteger(Number(v)));
        fieldType = hasDecimal ? 'DECIMAL' : 'NUMBER';
      } else {
        const uniq = Array.from(new Set(samples.map((v) => String(v).trim())));
        const maxLen = Math.max(...uniq.map((s) => s.length));
        if (samples.length >= 3 && uniq.length >= 2 && uniq.length <= 8 && maxLen <= 40) {
          fieldType = 'SELECT';
          optionsJson = uniq;
        } else if (maxLen > 100) {
          fieldType = 'TEXTAREA';
        }
      }
    }

    fields.push({
      fieldKey: toSnakeKey(header, usedKeys),
      label: header,
      fieldType,
      isRequired: false,
      orderIndex: fields.length,
      optionsJson,
      placeholder: `Enter ${header}`,
      helpText: '',
      sectionTitle: '',
    });
  }

  if (fields.length === 0) {
    throw new Error('No form columns found after excluding metadata columns');
  }

  return {
    suggestedTitle: sheetName === 'Sheet1' ? 'Imported MIS Form' : sheetName,
    fields,
    sampleRowCount: rows.length,
  };
}

export function buildExcelTemplate(formTitle: string, fields: FormField[]): Uint8Array {
  const headers = ['village_name', 'collected_at', ...fields.map((f) => f.fieldKey)];
  const sample: Record<string, string | number> = {
    village_name: 'Velhe',
    collected_at: new Date().toISOString().slice(0, 10),
  };

  for (const f of fields) {
    if (f.fieldType === 'NUMBER' || f.fieldType === 'DECIMAL') sample[f.fieldKey] = 0;
    else if (f.fieldType === 'DATE') sample[f.fieldKey] = new Date().toISOString().slice(0, 10);
    else if (f.fieldType === 'CHECKBOX') sample[f.fieldKey] = 'yes';
    else if (f.optionsJson && f.optionsJson.length > 0) sample[f.fieldKey] = f.optionsJson[0];
    else sample[f.fieldKey] = f.label;
  }

  const ws = XLSX.utils.json_to_sheet([sample], { header: headers });
  const wb = XLSX.utils.book_new();
  const safeName = formTitle.replace(/[:\\/?*\[\]]/g, '').slice(0, 28) || 'Template';
  XLSX.utils.book_append_sheet(wb, ws, safeName);
  return new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer);
}

export function validateBulkRows(
  buffer: ArrayBuffer,
  fields: FormField[]
): {
  totalRows: number;
  validRows: {
    rowNumber: number;
    villageName: string | null;
    collectedAt: string;
    dataJson: Record<string, unknown>;
  }[];
  errors: { rowNumber: number; message: string }[];
} {
  const wb = XLSX.read(buffer, { type: 'array', cellDates: true });
  const sheetName = wb.SheetNames[0];
  if (!sheetName) throw new Error('Spreadsheet contains no sheets');

  const rawRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(wb.Sheets[sheetName], {
    defval: null,
  });

  const validRows: {
    rowNumber: number;
    villageName: string | null;
    collectedAt: string;
    dataJson: Record<string, unknown>;
  }[] = [];
  const errors: { rowNumber: number; message: string }[] = [];

  rawRows.forEach((raw, idx) => {
    const rowNumber = idx + 2;
    const normMap = new Map<string, unknown>();
    Object.entries(raw).forEach(([k, v]) => normMap.set(k.trim().toLowerCase(), v));

    const vRaw = normMap.get('village_name') ?? normMap.get('village') ?? null;
    const villageName = vRaw ? String(vRaw).trim() : null;

    const cRaw = normMap.get('collected_at') ?? normMap.get('date_of_collection');
    let collectedAt = new Date().toISOString();
    if (cRaw instanceof Date && !Number.isNaN(cRaw.getTime())) {
      collectedAt = cRaw.toISOString();
    } else if (typeof cRaw === 'string' && cRaw.trim()) {
      const d = new Date(cRaw.trim());
      if (!Number.isNaN(d.getTime())) collectedAt = d.toISOString();
    }

    const dataJson: Record<string, unknown> = {};
    const issues: string[] = [];

    for (const field of fields) {
      const val =
        normMap.get(field.fieldKey.toLowerCase()) ??
        normMap.get(field.label.toLowerCase()) ??
        null;
      const isEmpty = val === null || val === undefined || String(val).trim() === '';

      if (field.isRequired && isEmpty) {
        issues.push(`Missing required "${field.label}"`);
        continue;
      }
      if (isEmpty) {
        dataJson[field.fieldKey] = null;
        continue;
      }

      if (field.fieldType === 'NUMBER' || field.fieldType === 'DECIMAL') {
        const num = Number(val);
        if (Number.isNaN(num)) issues.push(`"${field.label}" must be numeric`);
        else dataJson[field.fieldKey] = field.fieldType === 'NUMBER' ? Math.trunc(num) : num;
      } else if (field.fieldType === 'CHECKBOX') {
        dataJson[field.fieldKey] = ['true', 'yes', '1', 'y'].includes(
          String(val).trim().toLowerCase()
        );
      } else if (field.fieldType === 'DATE') {
        const d = val instanceof Date ? val : new Date(String(val));
        if (Number.isNaN(d.getTime())) issues.push(`"${field.label}" invalid date`);
        else dataJson[field.fieldKey] = d.toISOString().slice(0, 10);
      } else if (
        (field.fieldType === 'SELECT' || field.fieldType === 'RADIO') &&
        Array.isArray(field.optionsJson) &&
        field.optionsJson.length > 0
      ) {
        const str = String(val).trim();
        const match = field.optionsJson.find((o) => o.toLowerCase() === str.toLowerCase());
        if (!match) {
          issues.push(`"${field.label}" value "${str}" not in (${field.optionsJson.join(', ')})`);
        } else {
          dataJson[field.fieldKey] = match;
        }
      } else {
        dataJson[field.fieldKey] = String(val).trim();
      }
    }

    if (issues.length > 0) errors.push({ rowNumber, message: issues.join('; ') });
    else validRows.push({ rowNumber, villageName, collectedAt, dataJson });
  });

  return { totalRows: rawRows.length, validRows, errors };
}

export type MarkdownBlock =
  | { type: 'heading'; level: 2 | 3; text: string }
  | { type: 'paragraph'; text: string }
  | { type: 'list'; items: string[] }
  | { type: 'table'; headers: string[]; rows: string[][] }
  | { type: 'hr' };

function splitPipeRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  return trimmed.split('|').map((cell) => cell.trim());
}

function isPipeSeparator(line: string): boolean {
  const cells = splitPipeRow(line);
  return cells.length >= 2 && cells.every((c) => /^:?-{2,}:?$/.test(c));
}

/**
 * Parses GFM Markdown (headings, paragraphs, bullet/numbered lists, horizontal rules, and pipe tables)
 * into clean structured blocks for rich executive report rendering.
 */
export function parseMarkdownToStructuredBlocks(markdown: string): MarkdownBlock[] {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  const blocks: MarkdownBlock[] = [];
  let i = 0;

  while (i < lines.length) {
    const raw = lines[i];
    const trimmed = raw.trim();

    if (!trimmed) {
      i++;
      continue;
    }

    if (/^-{3,}$/.test(trimmed)) {
      blocks.push({ type: 'hr' });
      i++;
      continue;
    }

    // Markdown pipe table: header row + separator row + 0..N body rows
    if (
      trimmed.includes('|') &&
      i + 1 < lines.length &&
      lines[i + 1].includes('|') &&
      isPipeSeparator(lines[i + 1])
    ) {
      const headers = splitPipeRow(trimmed);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length) {
        const rowLine = lines[i].trim();
        if (!rowLine || !rowLine.includes('|')) break;
        const cells = splitPipeRow(rowLine);
        if (cells.length > 0) rows.push(cells);
        i++;
      }
      blocks.push({ type: 'table', headers, rows });
      continue;
    }

    if (/^#{3,6}\s+/.test(trimmed)) {
      blocks.push({
        type: 'heading',
        level: 3,
        text: trimmed.replace(/^#{3,6}\s+/, '').trim(),
      });
      i++;
      continue;
    }

    if (/^#{1,2}\s+/.test(trimmed)) {
      blocks.push({
        type: 'heading',
        level: 2,
        text: trimmed.replace(/^#{1,2}\s+/, '').trim(),
      });
      i++;
      continue;
    }

    if (/^([-*+]|\d+\.)\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length) {
        const li = lines[i].trim();
        if (!/^([-*+]|\d+\.)\s+/.test(li)) break;
        items.push(li.replace(/^([-*+]|\d+\.)\s+/, '').trim());
        i++;
      }
      blocks.push({ type: 'list', items });
      continue;
    }

    blocks.push({ type: 'paragraph', text: trimmed });
    i++;
  }

  return blocks;
}

