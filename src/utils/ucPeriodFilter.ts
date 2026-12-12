/**
 * Pure date parsing, validation, formatting, query-building, and filtering utilities
 * for the Utilization Certificate (UC) Grant Period duration filter.
 *
 * Supported display format: DD/MM/YYYY (e.g. Grant Period: 01/04/2025 to 31/03/2026)
 * API query param format:   ?grant_period_from=DD-MM-YYYY&grant_period_to=DD-MM-YYYY
 */

export interface UcPeriodValidationResult {
  valid: boolean;
  error: string | null;
  fromIso: string;
  toIso: string;
}

export interface UcQueryParamsInput {
  grantId?: string | null;
  fromIso?: string | null;
  toIso?: string | null;
  search?: string | null;
  page?: number;
  limit?: number;
}

function isValidCalendarDate(year: number, month: number, day: number): boolean {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) {
    return false;
  }
  if (year < 1900 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) {
    return false;
  }
  const dt = new Date(Date.UTC(year, month - 1, day));
  return (
    dt.getUTCFullYear() === year &&
    dt.getUTCMonth() === month - 1 &&
    dt.getUTCDate() === day
  );
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

/**
 * Parses DD/MM/YYYY, DD-MM-YYYY, or YYYY-MM-DD (including ISO timestamps) into
 * canonical YYYY-MM-DD. Returns null if invalid or not a real calendar date.
 */
export function parseUcDateParam(raw: unknown): string | null {
  if (raw === null || raw === undefined) return null;
  const s = String(raw).trim();
  if (!s) return null;

  // Canonical ISO YYYY-MM-DD (with optional timestamp suffix)
  const isoMatch = /^(\d{4})-(\d{2})-(\d{2})(?:[T\s].*)?$/.exec(s);
  if (isoMatch) {
    const year = Number(isoMatch[1]);
    const month = Number(isoMatch[2]);
    const day = Number(isoMatch[3]);
    if (!isValidCalendarDate(year, month, day)) return null;
    return `${year}-${pad2(month)}-${pad2(day)}`;
  }

  // Indian / UC format DD/MM/YYYY or DD-MM-YYYY
  const dmyMatch = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/.exec(s);
  if (dmyMatch) {
    const day = Number(dmyMatch[1]);
    const month = Number(dmyMatch[2]);
    const year = Number(dmyMatch[3]);
    if (!isValidCalendarDate(year, month, day)) return null;
    return `${year}-${pad2(month)}-${pad2(day)}`;
  }

  return null;
}

/**
 * Formats canonical YYYY-MM-DD (or flexible input) into DD-MM-YYYY for API query params.
 */
export function formatIsoToQueryDDMMYYYY(raw: string | null | undefined): string {
  const iso = parseUcDateParam(raw);
  if (!iso) return '';
  const [y, m, d] = iso.split('-');
  return `${d}-${m}-${y}`;
}

export type UcDateDisplayFormat =
  | 'DD/MM/YYYY'
  | 'MM/DD/YYYY'
  | 'YYYY-MM-DD'
  | 'DD MMM YYYY';

export const UC_DATE_FORMAT_OPTIONS: Array<{
  value: UcDateDisplayFormat;
  label: string;
}> = [
  { value: 'DD/MM/YYYY', label: 'DD/MM/YYYY' },
  { value: 'MM/DD/YYYY', label: 'MM/DD/YYYY' },
  { value: 'YYYY-MM-DD', label: 'YYYY-MM-DD' },
  { value: 'DD MMM YYYY', label: 'DD MMM YYYY' },
];

const SHORT_MONTHS = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
];

/**
 * Formats canonical YYYY-MM-DD (or flexible input) into any supported UC display format.
 */
export function formatIsoWithDisplayFormat(
  raw: string | null | undefined,
  format: UcDateDisplayFormat = 'DD/MM/YYYY',
  fallback = '—'
): string {
  const iso = parseUcDateParam(raw);
  if (!iso) return fallback;
  const [y, m, d] = iso.split('-');
  switch (format) {
    case 'MM/DD/YYYY':
      return `${m}/${d}/${y}`;
    case 'YYYY-MM-DD':
      return `${y}-${m}-${d}`;
    case 'DD MMM YYYY': {
      const monthName = SHORT_MONTHS[Number(m) - 1] || m;
      return `${d} ${monthName} ${y}`;
    }
    case 'DD/MM/YYYY':
    default:
      return `${d}/${m}/${y}`;
  }
}

/**
 * Formats canonical YYYY-MM-DD (or flexible input) into DD/MM/YYYY for UI display.
 */
export function formatIsoToDisplayDDMMYYYY(
  raw: string | null | undefined,
  fallback = '—'
): string {
  return formatIsoWithDisplayFormat(raw, 'DD/MM/YYYY', fallback);
}

/**
 * Formats the Grant Period display label in the user's selected format:
 * e.g. "01/04/2025 to 31/03/2026", "04/01/2025 to 03/31/2026", or "2025-04-01 to 2026-03-31".
 */
export function formatGrantPeriodLabel(
  fromRaw: string | null | undefined,
  toRaw: string | null | undefined,
  format: UcDateDisplayFormat = 'DD/MM/YYYY'
): string {
  const fromDisplay = formatIsoWithDisplayFormat(fromRaw, format, format);
  const toDisplay = formatIsoWithDisplayFormat(toRaw, format, format);
  return `${fromDisplay} to ${toDisplay}`;
}

/**
 * Validates that From Date <= To Date (when both are supplied) and that any supplied
 * dates are valid calendar dates.
 */
export function validateGrantPeriodRange(
  fromRaw: string | null | undefined,
  toRaw: string | null | undefined
): UcPeriodValidationResult {
  const rawFrom = String(fromRaw ?? '').trim();
  const rawTo = String(toRaw ?? '').trim();

  const fromIso = rawFrom ? parseUcDateParam(rawFrom) : '';
  const toIso = rawTo ? parseUcDateParam(rawTo) : '';

  if (rawFrom && !fromIso) {
    return {
      valid: false,
      error: 'Enter a valid From Date in DD/MM/YYYY format.',
      fromIso: '',
      toIso: toIso ?? '',
    };
  }
  if (rawTo && !toIso) {
    return {
      valid: false,
      error: 'Enter a valid To Date in DD/MM/YYYY format.',
      fromIso: fromIso ?? '',
      toIso: '',
    };
  }
  if (fromIso && toIso && fromIso > toIso) {
    return {
      valid: false,
      error: 'From Date must be on or before To Date.',
      fromIso,
      toIso,
    };
  }

  return {
    valid: true,
    error: null,
    fromIso: fromIso ?? '',
    toIso: toIso ?? '',
  };
}

/**
 * Builds the backend UC API URL with DD-MM-YYYY date query parameters,
 * optional grantId, search query, and pagination params.
 */
export function buildUcApiUrl(params: UcQueryParamsInput): string {
  const qs = new URLSearchParams();
  if (params.grantId) {
    qs.set('grantId', String(params.grantId).trim());
  }
  const fromParam = formatIsoToQueryDDMMYYYY(params.fromIso);
  const toParam = formatIsoToQueryDDMMYYYY(params.toIso);
  if (fromParam) {
    qs.set('grant_period_from', fromParam);
  }
  if (toParam) {
    qs.set('grant_period_to', toParam);
  }
  const cleanSearch = String(params.search ?? '').trim();
  if (cleanSearch) {
    qs.set('search', cleanSearch);
  }
  if (params.page && params.page > 0) {
    qs.set('page', String(Math.floor(params.page)));
  }
  if (params.limit && params.limit > 0) {
    qs.set('limit', String(Math.floor(params.limit)));
  }
  const queryStr = qs.toString();
  return queryStr ? `/api/finance/uc?${queryStr}` : '/api/finance/uc';
}

/**
 * Pure client-side / shared filter for UC transactions falling within [fromIso, toIso] inclusive.
 */
export function filterTransactionsByGrantPeriod<T extends { transactionDate?: string | null }>(
  items: T[],
  fromRaw?: string | null,
  toRaw?: string | null
): T[] {
  const fromIso = parseUcDateParam(fromRaw);
  const toIso = parseUcDateParam(toRaw);
  if (!fromIso && !toIso) return items;

  return items.filter((item) => {
    const txIso = parseUcDateParam(item.transactionDate);
    if (!txIso) return false;
    if (fromIso && txIso < fromIso) return false;
    if (toIso && txIso > toIso) return false;
    return true;
  });
}
