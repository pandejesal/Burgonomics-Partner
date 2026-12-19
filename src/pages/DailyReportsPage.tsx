import React, { useId, useMemo, useState } from 'react';
import { useAnalytics, type DailyRevenue } from '@/hooks/useAnalytics';
import { exportToCsv } from '@/utils/exportCsv';
import { istDayKey } from '@/utils/analyticsMath';

/** Local YYYY-MM-DD for a Date (never UTC-shifted by toISOString). */
export function toLocalISODate(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/**
 * Default report range: the last seven IST calendar days, inclusive of today.
 *
 * `analytics.dailyRevenue` rows are IST day keys (Asia/Kolkata), so the default
 * range must be built on the same anchor. Deriving it from the DEVICE date put
 * "today" on the wrong day for any admin outside IST (and for a UTC machine
 * before 05:30 IST): the current IST day was silently excluded by default.
 * `now` is injectable so the anchor is provable in a test.
 */
export function defaultReportRange(now: Date = new Date()): { from: string; to: string } {
  const sevenDaysBack = new Date(now.getTime() - 6 * 86400000);
  return { from: istDayKey(sevenDaysBack), to: istDayKey(now) };
}

export type ReportRangeError = 'missing-from' | 'missing-to' | 'inverted';

export function validateReportRange(from: string, to: string): ReportRangeError | null {
  if (!from) return 'missing-from';
  if (!to) return 'missing-to';
  if (from > to) return 'inverted';
  return null;
}

export const RANGE_ERROR_MESSAGES: Record<ReportRangeError, string> = {
  'missing-from': 'Choose a start date.',
  'missing-to': 'Choose an end date.',
  inverted: 'Start date must be on or before the end date.',
};

export function filterDailyRows(rows: readonly DailyRevenue[], from: string, to: string): DailyRevenue[] {
  if (validateReportRange(from, to)) return [];
  return rows.filter((row) => {
    const day = row.date?.slice(0, 10) ?? '';
    return /^\d{4}-\d{2}-\d{2}$/.test(day) && day >= from && day <= to;
  });
}

export interface DailyReportsPageProps {
  initialFrom?: string;
  initialTo?: string;
}

export function DailyReportsPage({ initialFrom, initialTo }: DailyReportsPageProps = {}) {
  const today = useMemo(() => new Date(), []);
  const defaults = useMemo(() => defaultReportRange(today), [today]);
  const [from, setFrom] = useState(initialFrom ?? defaults.from);
  const [to, setTo] = useState(initialTo ?? defaults.to);
  const { data: analytics, isLoading, isError, refetch } = useAnalytics('year');
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const fromId = `daily-report-from-${uid}`;
  const toId = `daily-report-to-${uid}`;
  const errorId = `daily-report-range-error-${uid}`;
  const hintId = `daily-report-export-hint-${uid}`;

  const rangeError = validateReportRange(from, to);
  const rows = useMemo(
    () => (analytics ? filterDailyRows(analytics.dailyRevenue, from, to) : []),
    [analytics, from, to],
  );
  const exportBlockedReason = rangeError
    ? 'Export is unavailable until the date range is valid.'
    : isLoading
      ? 'Export is unavailable while the report is loading.'
      : isError || !analytics
        ? 'Export is unavailable because the report could not be loaded.'
        : rows.length === 0
          ? 'Export is unavailable because there are no daily rows in this range.'
          : null;

  const handleExport = () => {
    if (exportBlockedReason || !analytics) return;
    const warnings = [
      ...(analytics.warnings ?? []),
      ...(analytics.windowCapped ? ['Window capped: figures may be incomplete.'] : []),
    ].join('; ');
    exportToCsv(
      `Burgonomics_Daily_Report_${from}_to_${to}`,
      rows.map((row) => ({ ...row, fromDate: from, toDate: to, warnings, windowCapped: analytics.windowCapped ?? false })),
      [
        { header: 'Date', accessor: (r) => r.date },
        { header: 'Revenue (INR)', accessor: (r) => r.revenue },
        { header: 'Orders', accessor: (r) => r.orders },
        { header: 'From Date', accessor: (r) => r.fromDate },
        { header: 'To Date', accessor: (r) => r.toDate },
        { header: 'Window Capped', accessor: (r) => r.windowCapped },
        { header: 'Data Warnings', accessor: (r) => r.warnings },
      ],
    );
  };

  return (
    <section aria-labelledby={`daily-reports-title-${uid}`} className="space-y-6">
      <div>
        <h1 id={`daily-reports-title-${uid}`} className="text-2xl font-black text-white">Daily Reports</h1>
        <p className="text-sm text-zinc-400">Daily revenue and order counts for the selected range. Rows outside the loaded source window are not shown.</p>
      </div>

      <form onSubmit={(e) => e.preventDefault()} className="flex flex-wrap items-end gap-4">
        <div>
          <label htmlFor={fromId} className="block text-sm font-bold text-zinc-200">Start date</label>
          <input
            id={fromId} type="date" value={from}
            aria-invalid={rangeError ? true : undefined}
            aria-describedby={rangeError ? errorId : undefined}
            onChange={(e) => setFrom(e.target.value)}
            className="min-h-11 rounded-xl border border-border bg-surface px-3 py-2 text-white"
          />
        </div>
        <div>
          <label htmlFor={toId} className="block text-sm font-bold text-zinc-200">End date</label>
          <input
            id={toId} type="date" value={to}
            aria-invalid={rangeError ? true : undefined}
            aria-describedby={rangeError ? errorId : undefined}
            onChange={(e) => setTo(e.target.value)}
            className="min-h-11 rounded-xl border border-border bg-surface px-3 py-2 text-white"
          />
        </div>
        <button
          type="button" onClick={handleExport} disabled={exportBlockedReason !== null}
          aria-describedby={exportBlockedReason ? hintId : undefined}
          className="min-h-11 rounded-xl bg-accent px-4 py-2 font-bold text-white disabled:cursor-not-allowed disabled:opacity-50"
        >
          Export daily report (.csv)
        </button>
      </form>

      {exportBlockedReason ? <p id={hintId} className="text-sm text-zinc-400">{exportBlockedReason}</p> : null}
      {rangeError ? (
        <p id={errorId} role="alert" className="text-sm font-bold text-red-300">{RANGE_ERROR_MESSAGES[rangeError]}</p>
      ) : null}

      {isLoading ? (
        <p role="status" className="text-sm text-zinc-300">Loading daily report…</p>
      ) : isError || !analytics ? (
        <div role="alert" className="space-y-3 rounded-2xl border border-border bg-surface p-6">
          <h2 className="font-bold text-white">Daily report unavailable</h2>
          <p className="text-sm text-zinc-400">We could not load the daily report. No figures are shown for this range.</p>
          <button type="button" onClick={() => void refetch()} className="min-h-11 rounded-xl bg-accent px-4 py-2 font-bold text-white">
            Retry
          </button>
        </div>
      ) : rangeError ? null : rows.length === 0 ? (
        <p role="status" className="rounded-2xl border border-border bg-surface p-6 text-sm text-zinc-300">
          No daily rows in this date range. Widen the range or check the source window before exporting.
        </p>
      ) : (
        <>
          {analytics.warnings?.length ? (
            <div role="status" className="rounded-2xl border border-border bg-surface p-4 text-sm text-zinc-300">
              <h2 className="font-bold text-white">Data warnings</h2>
              <ul className="list-disc pl-5">{analytics.warnings.map((w) => <li key={w}>{w}</li>)}</ul>
              {analytics.windowCapped ? <p>Window capped: figures may be incomplete.</p> : null}
            </div>
          ) : null}
          <table className="w-full text-left text-sm">
            <caption className="py-2 text-left font-bold text-zinc-200">
              Daily revenue from {from} to {to} ({rows.length} day{rows.length === 1 ? '' : 's'})
            </caption>
            <thead>
              <tr>
                <th scope="col" className="py-2">Date</th>
                <th scope="col" className="py-2">Revenue (INR)</th>
                <th scope="col" className="py-2">Orders</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.date}>
                  <td className="py-2">{row.date.slice(0, 10)}</td>
                  <td className="py-2">₹{row.revenue.toLocaleString()}</td>
                  <td className="py-2">{row.orders}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </section>
  );
}

export default DailyReportsPage;
