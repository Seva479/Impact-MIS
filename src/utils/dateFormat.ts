/**
 * Centralized DD/MM/YYYY date formatting & flexible parsing utilities.
 * Storage & SQLite queries continue using ISO YYYY-MM-DD internally for
 * lexicographical sorting and HTML <input type="date"> compatibility,
 * while all UI displays and Excel templates use DD/MM/YYYY (and accept DDMMYYYY).
 */

function isValidYmd(year: number, month: number, day: number): boolean {
  if (year < 1900 || year > 2199 || month < 1 || month > 12 || day < 1 || day > 31) {
    return false;
  }
  const dt = new Date(Date.UTC(year, month - 1, day));
  return (
    dt.getUTCFullYear() === year &&
    dt.getUTCMonth() === month - 1 &&
    dt.getUTCDate() === day
  );
}

/**
 * Parses DDMMYYYY (e.g. 01042026), DD/MM/YYYY, DD-MM-YYYY, DD.MM.YYYY,
 * Excel serial numbers, or ISO YYYY-MM-DD into canonical YYYY-MM-DD.
 */
export function parseFlexibleDateToISO(raw: unknown, fallback = ''): string {
  if (raw === undefined || raw === null || raw === '') return fallback;

  if (typeof raw === 'number' && Number.isFinite(raw)) {
    // Handle numeric 8-digit DDMMYYYY (e.g., 15042026) vs 7-digit DMMYYYY vs Excel serial
    const intVal = Math.trunc(raw);
    if (intVal >= 1011900 && intVal <= 31122199 && Number.isInteger(raw)) {
      const padded = String(intVal).padStart(8, '0');
      const dd = Number(padded.slice(0, 2));
      const mm = Number(padded.slice(2, 4));
      const yyyy = Number(padded.slice(4, 8));
      if (isValidYmd(yyyy, mm, dd)) {
        return `${String(yyyy).padStart(4, '0')}-${String(mm).padStart(2, '0')}-${String(dd).padStart(2, '0')}`;
      }
    }
    if (raw > 20000 && raw < 80000) {
      const utcMs = Date.UTC(1899, 11, 30) + Math.round(raw) * 86400000;
      return new Date(utcMs).toISOString().slice(0, 10);
    }
  }

  if (raw instanceof Date && !Number.isNaN(raw.getTime())) {
    return raw.toISOString().slice(0, 10);
  }

  const s = String(raw).trim();
  if (!s) return fallback;

  // Bare 8-digit DDMMYYYY (e.g. "01042026")
  const compactDmy = s.match(/^(\d{2})(\d{2})(\d{4})$/);
  if (compactDmy) {
    const dd = Number(compactDmy[1]);
    const mm = Number(compactDmy[2]);
    const yyyy = Number(compactDmy[3]);
    if (isValidYmd(yyyy, mm, dd)) {
      return `${compactDmy[3]}-${compactDmy[2]}-${compactDmy[1]}`;
    }
  }

  // Separated DD/MM/YYYY, DD-MM-YYYY, or DD.MM.YYYY
  const sepDmy = s.match(/^(\d{1,2})[/.\-](\d{1,2})[/.\-](\d{4})$/);
  if (sepDmy) {
    const dd = Number(sepDmy[1]);
    const mm = Number(sepDmy[2]);
    const yyyy = Number(sepDmy[3]);
    if (isValidYmd(yyyy, mm, dd)) {
      return `${sepDmy[3]}-${String(mm).padStart(2, '0')}-${String(dd).padStart(2, '0')}`;
    }
  }

  // ISO YYYY-MM-DD (with optional time suffix)
  const iso = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (iso) {
    const yyyy = Number(iso[1]);
    const mm = Number(iso[2]);
    const dd = Number(iso[3]);
    if (isValidYmd(yyyy, mm, dd)) {
      return `${iso[1]}-${iso[2]}-${iso[3]}`;
    }
  }

  const parsed = Date.parse(s);
  if (!Number.isNaN(parsed)) {
    return new Date(parsed).toISOString().slice(0, 10);
  }

  return fallback;
}

/**
 * Formats an ISO date, timestamp, Date object, or DDMMYYYY string as DD/MM/YYYY.
 */
export function formatDateDDMMYYYY(
  raw: string | Date | null | undefined,
  emptyFallback = '—'
): string {
  if (raw === undefined || raw === null || raw === '') return emptyFallback;
  const iso = parseFlexibleDateToISO(raw, '');
  if (!iso || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) {
    return typeof raw === 'string' && raw.trim() ? raw : emptyFallback;
  }
  const [yyyy, mm, dd] = iso.split('-');
  return `${dd}/${mm}/${yyyy}`;
}

/**
 * Formats an ISO timestamp as DD/MM/YYYY HH:MM.
 */
export function formatDateTimeDDMMYYYY(
  raw: string | Date | null | undefined,
  emptyFallback = '—'
): string {
  if (raw === undefined || raw === null || raw === '') return emptyFallback;
  const datePart = formatDateDDMMYYYY(raw, '');
  if (!datePart) return emptyFallback;
  const s = raw instanceof Date ? raw.toISOString() : String(raw);
  const timeMatch = s.match(/T(\d{2}:\d{2})/);
  return timeMatch ? `${datePart} ${timeMatch[1]}` : datePart;
}
