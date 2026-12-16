import type { BreakdownRow } from '@tokenuse/core';
import { useI18n } from '../i18n/I18nContext.js';

export function SourceBreakdownPanel({
  rows,
  sourceTypes,
}: {
  rows: BreakdownRow[];
  sourceTypes: Record<string, string>;
}) {
  const { t, formatNumber, formatUsd } = useI18n();

  const topRows = rows.slice(0, 6);
  const maxVal = Math.max(
    ...topRows.map((r) => (r.totalCostUsd > 0 ? r.totalCostUsd : r.tokens.total)),
    1,
  );
  const usingCostScale = topRows.some((r) => r.totalCostUsd > 0);
  const barChartHeight = Math.max(40, topRows.length * 32 + 12);

  return (
    <section className="card panel-stack" data-testid="source-breakdown-panel">
      <div>
        <h2 className="card-title">{t('charts.sourceTitle')}</h2>
        <p className="card-subtitle">{t('charts.sourceSubtitle')}</p>
      </div>

      {topRows.length > 0 && (
        <div className="chart-wrapper" dir="ltr">
          <svg
            className="chart-svg"
            viewBox={`0 0 480 ${barChartHeight}`}
            role="img"
            aria-label={t('charts.sourceTitle')}
          >
            {topRows.map((row, idx) => {
              const y = idx * 32 + 6;
              const rawVal = usingCostScale
                ? row.totalCostUsd
                : row.tokens.total;
              const barW = Math.max(4, (rawVal / maxVal) * 210);
              const displayValue = usingCostScale
                ? formatUsd(row.totalCostUsd)
                : formatNumber(row.tokens.total);

              return (
                <g
                  key={row.key}
                  aria-label={t('charts.barAria', {
                    label: row.label,
                    value: displayValue,
                  })}
                >
                  <text
                    x={4}
                    y={y + 15}
                    fontSize="11"
                    fill="var(--text-secondary)"
                  >
                    {row.label.length > 22
                      ? `${row.label.slice(0, 21)}…`
                      : row.label}
                  </text>
                  <rect
                    x={175}
                    y={y + 3}
                    width={barW}
                    height={16}
                    rx={4}
                    fill={`var(--chart-${((idx + 1) % 5) + 1})`}
                  />
                  <text
                    x={175 + barW + 8}
                    y={y + 15}
                    fontSize="11"
                    fill="var(--text-primary)"
                  >
                    {displayValue}
                  </text>
                </g>
              );
            })}
          </svg>
        </div>
      )}

      <div className="table-scroll">
        <table className="data-table">
          <thead>
            <tr>
              <th>{t('tables.source')}</th>
              <th>{t('tables.type')}</th>
              <th className="num-cell">{t('tables.records')}</th>
              <th className="num-cell">{t('tables.tokens')}</th>
              <th className="num-cell">{t('tables.approxCost')}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.key}>
                <td className="mono">{row.label}</td>
                <td>
                  <span className="badge badge-neutral">
                    {sourceTypes[row.key] ?? '—'}
                  </span>
                </td>
                <td className="num-cell">{formatNumber(row.recordCount)}</td>
                <td className="num-cell">{formatNumber(row.tokens.total)}</td>
                <td className="num-cell">{formatUsd(row.totalCostUsd)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
