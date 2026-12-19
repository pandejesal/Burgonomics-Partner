/**
 * Utility for exporting structured data to CSV files with UTF-8 BOM support.
 */
import { toast } from "sonner";
import { istDayKey } from "./analyticsMath";

export interface CsvColumn<T> {
  header: string;
  accessor: (item: T) => string | number | boolean | null | undefined;
}

// Leading whitespace/BOM must not hide a trigger: spreadsheet parsers trim
// them before evaluating, so "  =cmd" is as dangerous as "=cmd".
export const FORMULA_INJECTION_TRIGGER =
  /^(?:[\s\uFEFF]*[=+\-@|%]|[\t\r\n\f\v])/;

/**
 * Prefix a leading spreadsheet formula trigger (including LF/FF/VT, which
 * some parsers trim before evaluating the cell) with an apostrophe so the
 * cell is treated as text. Shared by the CSV and XLS export branches.
 */
export function neutralizeFormulaInjection(raw: string): string {
  return FORMULA_INJECTION_TRIGGER.test(raw) ? `'${raw}` : raw;
}

export function escapeCsvValue(
  val: string | number | boolean | null | undefined,
): string {
  if (val === null || val === undefined) return '""';
  const raw = String(val);
  // Neutralize spreadsheet formula injection: Excel/Sheets evaluate cells
  // starting with =, +, -, @, tab, CR, LF, FF, or VT as formulas. A leading
  // apostrophe forces text interpretation; before quoting/quote-escaping.
  //
  // A finite REAL NUMBER is never a formula: prefixing negatives turned
  // -450.00 into text, so SUM silently ignored refund rows. Only strings
  // (and booleans) take the apostrophe.
  const isNumber = typeof val === "number" && Number.isFinite(val);
  const safe = isNumber ? raw : neutralizeFormulaInjection(raw);
  return `"${safe.replace(/"/g, '""')}"`;
}

/**
 * Trigger a CSV download for already-built content.
 *
 * The anchor is appended, clicked and removed, and the blob URL is revoked on
 * a LATER task: browsers start reading the blob URL asynchronously, and
 * revoking in the same tick can abort the download silently in some engines.
 */
export function downloadCsv(filename: string, csvContent: string): void {
  const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.setAttribute("href", url);
  link.setAttribute("download", filename);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * Download name for a CSV export. The date is the ASIA/KOLKATA business day:
 * `toISOString()` is UTC, so an export taken between 00:00 and 05:29 IST was
 * stamped with yesterday's date (and a whole non-IST device shifts it too).
 */
export function csvExportFileName(filename: string, now: Date = new Date()): string {
  const day = istDayKey(now);
  return day ? `${filename}_${day}.csv` : `${filename}.csv`;
}

export function exportToCsv<T>(
  filename: string,
  data: T[],
  columns: CsvColumn<T>[],
): void {
  if (!data || data.length === 0) {
    toast.error("No data available to export.");
    return;
  }

  // Header row
  const headerRow = columns.map((col) => escapeCsvValue(col.header)).join(",");

  // Data rows
  const rows = data.map((item) =>
    columns.map((col) => escapeCsvValue(col.accessor(item))).join(","),
  );

  const csvContent = "\uFEFF" + [headerRow, ...rows].join("\r\n");
  downloadCsv(csvExportFileName(filename), csvContent);
}
