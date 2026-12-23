import {
  ResponsiveContainer,
  AreaChart,
  Area,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
} from 'recharts';
import type { DailyRevenue } from '@/hooks/useAnalytics';
import { TrendingUp } from 'lucide-react';
import { istDateLabel, istShortDayLabel } from '@/utils/istDay';

interface RevenueChartProps {
  data: DailyRevenue[];
}

/**
 * W6-R3-F7 — `DailyRevenue.date` is an IST day key (`yyyy-MM-dd` from
 * `istDayKey`). Formatting it with a device-local Date + locale formatter
 * reads the date-only string as UTC midnight and then renders it in the
 * DEVICE timezone, so on a device west of UTC the axis showed the previous
 * day. Both helpers format in Asia/Kolkata and are device-independent.
 */
export function revenueAxisDayLabel(value: string): string {
  return istShortDayLabel(value) ?? value;
}

export function revenueTooltipDayLabel(value: string): string {
  return istDateLabel(value) ?? value;
}

export function RevenueChart({ data }: RevenueChartProps) {
  // W8-R3-F10: the SVG had no accessible name and no data mirror, unlike
  // DashboardCharts. Both are built from the same `data` the chart draws.
  const totalRevenue = data.reduce((sum, row) => sum + Number(row.revenue || 0), 0);
  const summary =
    data.length === 0
      ? "Revenue and sales trend chart: no revenue recorded for this timeframe."
      : `Revenue and sales trend chart. ${data.length} day${data.length === 1 ? "" : "s"} from ${revenueTooltipDayLabel(data[0].date)} to ${revenueTooltipDayLabel(data[data.length - 1].date)}, net revenue ₹${totalRevenue.toLocaleString("en-IN")}.`;
  return (
    <div className="bg-surface rounded-2xl border border-border p-6 shadow-xl space-y-4">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2.5">
          <div className="p-2 rounded-xl bg-surface-hover text-accent-light border border-border">
            <TrendingUp className="w-5 h-5" />
          </div>
          <div>
            <h3 className="font-bold text-white text-base tracking-wide">Revenue & Sales Trend</h3>
            <p className="text-xs text-zinc-400">Net revenue after refunds and courier fee, across all fulfillment channels</p>
          </div>
        </div>

        <div className="flex items-center gap-1.5 px-3 py-1 rounded-xl bg-bg border border-border text-xs font-mono text-accent-light font-bold">
          <span className="w-2 h-2 rounded-full bg-accent animate-pulse"></span>
          <span>INR (₹)</span>
        </div>
      </div>

      <div className="h-72" role="img" aria-label={summary}>
        {data.length === 0 ? (
          <div className="h-full flex items-center justify-center text-zinc-500 text-xs">
            No revenue recorded for this timeframe
          </div>
        ) : (
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={data} margin={{ top: 10, right: 10, left: -15, bottom: 0 }}>
              <defs>
                <linearGradient id="colorRevenueBurgonomics" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor="#D95D0F" stopOpacity={0.4} />
                  <stop offset="95%" stopColor="#D95D0F" stopOpacity={0.0} />
                </linearGradient>
              </defs>
              <CartesianGrid strokeDasharray="3 3" stroke="#234B2A" opacity={0.6} />
              <XAxis
                dataKey="date"
                stroke="#6B7280"
                tick={{ fontSize: 11, fill: '#9CA3AF' }}
                tickFormatter={(value) => revenueAxisDayLabel(String(value))}
              />
              <YAxis
                stroke="#6B7280"
                tick={{ fontSize: 11, fill: '#9CA3AF' }}
                tickFormatter={(val) => `₹${val >= 1000 ? `${(val / 1000).toFixed(0)}k` : val}`}
              />
              <Tooltip
                formatter={(value: any) => [`₹${Number(value || 0).toLocaleString()}`, 'Gross Sales']}
                labelFormatter={(label: any) => revenueTooltipDayLabel(String(label))}
                contentStyle={{
                  backgroundColor: '#0D0F0D',
                  borderRadius: '12px',
                  border: '1px solid #234B2A',
                  fontSize: '12px',
                  color: '#FFFFFF',
                  boxShadow: '0 10px 25px -5px rgba(0, 0, 0, 0.7)',
                }}
                itemStyle={{ color: '#D95D0F', fontWeight: 'bold' }}
              />
              <Area
                type="monotone"
                dataKey="revenue"
                stroke="#D95D0F"
                strokeWidth={3}
                fill="url(#colorRevenueBurgonomics)"
              />
            </AreaChart>
          </ResponsiveContainer>
        )}
      </div>

      {/* Text alternative mirroring the drawn values, for screen readers. */}
      <p className="sr-only">{summary}</p>
      {data.length > 0 && (
        <table className="sr-only">
          <caption>Revenue and sales by IST day</caption>
          <thead>
            <tr>
              <th scope="col">Day</th>
              <th scope="col">Net revenue (INR)</th>
              <th scope="col">Orders</th>
            </tr>
          </thead>
          <tbody>
            {data.map((row) => (
              <tr key={row.date}>
                <th scope="row">{revenueTooltipDayLabel(row.date)}</th>
                <td>₹{Number(row.revenue || 0).toLocaleString("en-IN")}</td>
                <td>{row.orders}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

export default RevenueChart;
