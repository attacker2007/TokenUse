import { useMemo, useState } from 'react';
import type { BreakdownRow } from '@tokenuse/core';
import { useI18n } from '../i18n/I18nContext.js';

type SortField = 'model' | 'tokens' | 'cost' | 'share';

export function deriveModelStatus(
  row: BreakdownRow,
): 'priced' | 'override' | 'unpriced' {
  if (row.unpricedCount > 0 && row.pricedCount === 0 && row.overrideCount === 0) {
    return 'unpriced';
  }
  if (row.overrideCount > 0 && row.pricedCount === 0 && row.unpricedCount === 0) {
    return 'override';
  }
  if (row.unpricedCount > 0) {
    return 'unpriced';
  }
  if (row.overrideCount > 0) {
    return 'override';
  }
  return 'priced';
}

export function ModelBreakdownPanel({
  rows,
  modelProviders,
}: {
  rows: BreakdownRow[];
  modelProviders: Record<string, string>;
}) {
  const { t, formatNumber, formatUsd, formatPct } = useI18n();
  const [sortField, setSortField] = useState<SortField>('cost');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');

  const toggleSort = (field: SortField) => {
    if (sortField === field) {
      setSortDir((prev) => (prev === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortField(field);
      setSortDir(field === 'model' ? 'asc' : 'desc');
    }
  };

  const sortedRows = useMemo(() => {
    const copy = [...rows];
    copy.sort((a, b) => {
      let cmp = 0;
      if (sortField === 'model') {
        cmp = a.key.localeCompare(b.key);
      } else if (sortField === 'tokens') {
        cmp = a.tokens.total - b.tokens.total;
      } else if (sortField === 'share') {
        cmp = a.sharePct - b.sharePct;
      } else {
        const aPico = BigInt(a.costPicoUsd);
        const bPico = BigInt(b.costPicoUsd);
        cmp = aPico === bPico ? 0 : aPico > bPico ? 1 : -1;
      }
      return sortDir === 'asc' ? cmp : -cmp;
    });
    return copy;
  }, [rows, sortField, sortDir]);

  const topRows = rows.slice(0, 6);
  const maxBarValue = Math.max(
    ...topRows.map((r) => (r.totalCostUsd > 0 ? r.totalCostUsd : r.tokens.total)),
    1,
  );
  const usingCostScale = topRows.some((r) => r.totalCostUsd > 0);
  const barChartHeight = Math.max(40, topRows.length * 32 + 12);

  return (
    <section className="card panel-stack" data-testid="model-breakdown-panel">
      <div>
        <h2 className="card-title">{t('charts.modelTitle')}</h2>
        <p className="card-subtitle">{t('charts.modelSubtitle')}</p>
      </div>

      {topRows.length > 0 && (
        <div className="chart-wrapper" dir="ltr">
          <svg
            className="chart-svg"
            viewBox={`0 0 480 ${barChartHeight}`}
            role="img"
            aria-label={t('charts.modelTitle')}
          >
            {topRows.map((row, idx) => {
              const y = idx * 32 + 6;
              const rawVal = usingCostScale
                ? row.totalCostUsd
                : row.tokens.total;
              const barW = Math.max(4, (rawVal / maxBarValue) * 210);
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
                    fill={`var(--chart-${(idx % 5) + 1})`}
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
              <th>
                <button
                  type="button"
                  className="sort-btn"
                  onClick={() => toggleSort('model')}
                >
                  {t('tables.model')}
                  {sortField === 'model' && (
                    <span aria-hidden="true">{sortDir === 'asc' ? ' ↑' : ' ↓'}</span>
                  )}
                </button>
              </th>
              <th>{t('tables.provider')}</th>
              <th className="num-cell">
                <button
                  type="button"
                  className="sort-btn"
                  onClick={() => toggleSort('tokens')}
                >
                  {t('tables.tokens')}
                  {sortField === 'tokens' && (
                    <span aria-hidden="true">{sortDir === 'asc' ? ' ↑' : ' ↓'}</span>
                  )}
                </button>
              </th>
              <th className="num-cell">
                <button
                  type="button"
                  className="sort-btn"
                  onClick={() => toggleSort('cost')}
                >
                  {t('tables.approxCost')}
                  {sortField === 'cost' && (
                    <span aria-hidden="true">{sortDir === 'asc' ? ' ↑' : ' ↓'}</span>
                  )}
                </button>
              </th>
              <th className="num-cell">
                <button
                  type="button"
                  className="sort-btn"
                  onClick={() => toggleSort('share')}
                >
                  {t('tables.sharePct')}
                  {sortField === 'share' && (
                    <span aria-hidden="true">{sortDir === 'asc' ? ' ↑' : ' ↓'}</span>
                  )}
                </button>
              </th>
              <th>{t('tables.status')}</th>
            </tr>
          </thead>
          <tbody>
            {sortedRows.map((row) => {
              const status = deriveModelStatus(row);
              return (
                <tr key={row.key}>
                  <td className="mono">{row.label}</td>
                  <td>{modelProviders[row.key] ?? '—'}</td>
                  <td className="num-cell">{formatNumber(row.tokens.total)}</td>
                  <td className="num-cell">{formatUsd(row.totalCostUsd)}</td>
                  <td className="num-cell">{formatPct(row.sharePct)}</td>
                  <td>
                    <span className={`badge badge-${status}`}>
                      {t(`status.${status}`)}
                    </span>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}
