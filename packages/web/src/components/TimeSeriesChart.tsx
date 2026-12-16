import { useEffect, useMemo, useRef, useState } from 'react';
import type { BreakdownRow, UsageSummary } from '@tokenuse/core';
import { useI18n } from '../i18n/I18nContext.js';
import type { TimeGranularity } from '../data/useTokenUseStore.js';

export type SeriesMetric = 'cost' | 'tokens';

function emptyBucket(key: string): BreakdownRow {
  return {
    key,
    label: key,
    recordCount: 0,
    tokens: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      reasoning: 0,
      total: 0,
    },
    totalCostUsd: 0,
    costPicoUsd: '0',
    pricedCount: 0,
    unpricedCount: 0,
    overrideCount: 0,
    sharePct: 0,
  };
}

function isoWeekKeyToMondayMs(key: string): number | null {
  const m = /^(\d{4})-W(\d{2})$/.exec(key);
  if (!m) return null;
  const year = Number(m[1]);
  const week = Number(m[2]);
  const jan4 = new Date(Date.UTC(year, 0, 4));
  const jan4Day = jan4.getUTCDay() || 7;
  const week1MondayMs = jan4.getTime() - (jan4Day - 1) * 86_400_000;
  return week1MondayMs + (week - 1) * 7 * 86_400_000;
}

function mondayMsToIsoWeekKey(ms: number): string {
  const target = new Date(ms);
  const dayNum = target.getUTCDay() || 7;
  target.setUTCDate(target.getUTCDate() + 4 - dayNum);
  const isoYear = target.getUTCFullYear();
  const yearStart = Date.UTC(isoYear, 0, 1);
  const weekNo = Math.ceil(((target.getTime() - yearStart) / 86_400_000 + 1) / 7);
  return `${isoYear}-W${String(weekNo).padStart(2, '0')}`;
}

export function fillTimeSeriesGaps(
  data: BreakdownRow[],
  granularity: TimeGranularity,
): BreakdownRow[] {
  if (data.length <= 1) return data;
  const map = new Map(data.map((row) => [row.key, row]));
  const firstKey = data[0].key;
  const lastKey = data[data.length - 1].key;

  if (granularity === 'day') {
    const startMs = Date.parse(`${firstKey}T00:00:00.000Z`);
    const endMs = Date.parse(`${lastKey}T00:00:00.000Z`);
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs < startMs) {
      return data;
    }
    const daySpan = Math.round((endMs - startMs) / 86_400_000) + 1;
    if (daySpan > 366) return data;
    const filled: BreakdownRow[] = [];
    for (let i = 0; i < daySpan; i++) {
      const d = new Date(startMs + i * 86_400_000);
      const k = d.toISOString().slice(0, 10);
      filled.push(map.get(k) ?? emptyBucket(k));
    }
    return filled;
  }

  if (granularity === 'week') {
    const startMs = isoWeekKeyToMondayMs(firstKey);
    const endMs = isoWeekKeyToMondayMs(lastKey);
    if (startMs === null || endMs === null || endMs < startMs) {
      return data;
    }
    const weekSpan = Math.round((endMs - startMs) / (7 * 86_400_000)) + 1;
    if (weekSpan > 156) return data;
    const filled: BreakdownRow[] = [];
    for (let i = 0; i < weekSpan; i++) {
      const k = mondayMsToIsoWeekKey(startMs + i * 7 * 86_400_000);
      filled.push(map.get(k) ?? emptyBucket(k));
    }
    return filled;
  }

  const m1 = /^(\d{4})-(\d{2})$/.exec(firstKey);
  const m2 = /^(\d{4})-(\d{2})$/.exec(lastKey);
  if (!m1 || !m2) return data;
  let y = Number(m1[1]);
  let m = Number(m1[2]);
  const endY = Number(m2[1]);
  const endM = Number(m2[2]);
  const monthSpan = (endY - y) * 12 + (endM - m) + 1;
  if (monthSpan < 1 || monthSpan > 120) return data;
  const filled: BreakdownRow[] = [];
  for (let i = 0; i < monthSpan; i++) {
    const k = `${y}-${String(m).padStart(2, '0')}`;
    filled.push(map.get(k) ?? emptyBucket(k));
    m++;
    if (m > 12) {
      m = 1;
      y++;
    }
  }
  return filled;
}

export function TimeSeriesChart({
  data,
  granularity,
  onGranularityChange,
  summary,
  budgetUsd,
}: {
  data: BreakdownRow[];
  granularity: TimeGranularity;
  onGranularityChange: (g: TimeGranularity) => void;
  summary?: UsageSummary;
  budgetUsd?: number | null;
}) {
  const { t, formatCompactNumber, formatNumber, formatUsd } = useI18n();
  const userPickedMetricRef = useRef(false);
  const shouldDefaultTokens = Boolean(
    summary &&
      summary.recordCount > 0 &&
      (summary.totalCostUsd === 0 || summary.unpricedCount > summary.pricedCount),
  );

  const [metric, setMetric] = useState<SeriesMetric>(() =>
    shouldDefaultTokens ? 'tokens' : 'cost',
  );
  const [activeIdx, setActiveIdx] = useState<number | null>(null);
  const [pinnedIdx, setPinnedIdx] = useState<number | null>(null);

  useEffect(() => {
    if (userPickedMetricRef.current || !summary || summary.recordCount === 0) {
      return;
    }
    setMetric(
      summary.totalCostUsd === 0 || summary.unpricedCount > summary.pricedCount
        ? 'tokens'
        : 'cost',
    );
  }, [summary]);

  const seriesData = useMemo(
    () => fillTimeSeriesGaps(data, granularity),
    [data, granularity],
  );

  const width = 720;
  const height = 220;
  const padLeft = 68;
  const padRight = 18;
  const padTop = 16;
  const padBottom = 34;
  const innerWidth = width - padLeft - padRight;
  const innerHeight = height - padTop - padBottom;

  const values = seriesData.map((row) =>
    metric === 'cost' ? row.totalCostUsd : row.tokens.total,
  );
  const maxVal = Math.max(...values, 0);
  const safeMax = maxVal > 0 ? maxVal : 1;

  const displayIdx = pinnedIdx ?? activeIdx;
  const activeRow =
    displayIdx !== null && displayIdx >= 0 && displayIdx < seriesData.length
      ? seriesData[displayIdx]
      : seriesData.length > 0
        ? seriesData[seriesData.length - 1]
        : null;

  const step = seriesData.length > 0 ? innerWidth / seriesData.length : innerWidth;
  const barWidth = Math.max(4, Math.min(44, step * 0.62));

  const polylinePoints = seriesData
    .map((row, idx) => {
      const val = metric === 'cost' ? row.totalCostUsd : row.tokens.total;
      const x = padLeft + idx * step + step / 2;
      const y = padTop + innerHeight - (val / safeMax) * innerHeight;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');

  const budgetLineY =
    metric === 'cost' &&
    budgetUsd !== null &&
    budgetUsd !== undefined &&
    budgetUsd > 0 &&
    budgetUsd <= safeMax
      ? padTop + innerHeight - (budgetUsd / safeMax) * innerHeight
      : null;

  return (
    <section className="card" data-testid="time-series-card">
      <div className="card-header">
        <div>
          <h2 className="card-title">{t('charts.trendTitle')}</h2>
          <p className="card-subtitle">{t('charts.trendSubtitle')}</p>
        </div>

        <div className="inline-actions">
          <div className="segmented" role="group" aria-label={t('charts.trendTitle')}>
            {(
              [
                ['day', 'charts.granularityDay'],
                ['week', 'charts.granularityWeek'],
                ['month', 'charts.granularityMonth'],
              ] as const
            ).map(([g, labelKey]) => (
              <button
                key={g}
                type="button"
                className="segmented-btn"
                aria-pressed={granularity === g}
                onClick={() => {
                  setPinnedIdx(null);
                  setActiveIdx(null);
                  onGranularityChange(g);
                }}
                data-testid={`granularity-${g}`}
              >
                {t(labelKey)}
              </button>
            ))}
          </div>

          <div className="segmented" role="group" aria-label={t('charts.metricCost')}>
            <button
              type="button"
              className="segmented-btn"
              aria-pressed={metric === 'cost'}
              onClick={() => {
                userPickedMetricRef.current = true;
                setMetric('cost');
              }}
              data-testid="metric-cost"
            >
              {t('charts.metricCost')}
            </button>
            <button
              type="button"
              className="segmented-btn"
              aria-pressed={metric === 'tokens'}
              onClick={() => {
                userPickedMetricRef.current = true;
                setMetric('tokens');
              }}
              data-testid="metric-tokens"
            >
              {t('charts.metricTokens')}
            </button>
          </div>
        </div>
      </div>

      {shouldDefaultTokens && (
        <p className="card-subtitle" style={{ marginBottom: '0.5rem' }}>
          {t('charts.unpricedCostHint')}
        </p>
      )}

      {seriesData.length === 0 ? (
        <p className="card-subtitle">{t('charts.noSeriesData')}</p>
      ) : (
        <div className="chart-wrapper">
          <svg
            className="chart-svg"
            viewBox={`0 0 ${width} ${height}`}
            role="img"
            aria-label={t('charts.trendTitle')}
            style={{ direction: 'ltr' }}
          >
            {[0, 0.5, 1].map((ratio) => {
              const y = padTop + innerHeight - ratio * innerHeight;
              const tickVal = safeMax * ratio;
              const label =
                metric === 'cost'
                  ? formatUsd(tickVal)
                  : formatCompactNumber(Math.round(tickVal));
              return (
                <g key={ratio}>
                  <line
                    x1={padLeft}
                    y1={y}
                    x2={width - padRight}
                    y2={y}
                    stroke="var(--chart-grid)"
                    strokeDasharray="3 3"
                  />
                  <text
                    x={padLeft - 8}
                    y={y + 4}
                    textAnchor="end"
                    fontSize="10"
                    fill="var(--chart-axis)"
                  >
                    {label}
                  </text>
                </g>
              );
            })}

            {budgetLineY !== null && budgetUsd && (
              <g>
                <line
                  x1={padLeft}
                  y1={budgetLineY}
                  x2={width - padRight}
                  y2={budgetLineY}
                  stroke="var(--status-warning)"
                  strokeWidth="1.5"
                  strokeDasharray="5 4"
                />
                <text
                  x={width - padRight}
                  y={Math.max(padTop + 10, budgetLineY - 4)}
                  textAnchor="end"
                  fontSize="10"
                  fill="var(--status-warning)"
                >
                  {t('charts.budgetLineLabel')}: {formatUsd(budgetUsd)}
                </text>
              </g>
            )}

            {seriesData.map((row, idx) => {
              const val =
                metric === 'cost' ? row.totalCostUsd : row.tokens.total;
              const isEmptyGap = row.recordCount === 0;
              const barHeight = isEmptyGap ? 1 : Math.max(2, (val / safeMax) * innerHeight);
              const xCenter = padLeft + idx * step + step / 2;
              const x = xCenter - barWidth / 2;
              const y = padTop + innerHeight - barHeight;
              const isSelected = displayIdx === idx;
              const showLabel =
                seriesData.length <= 10 ||
                idx === 0 ||
                idx === seriesData.length - 1 ||
                idx % Math.ceil(seriesData.length / 8) === 0;

              return (
                <g
                  key={row.key}
                  tabIndex={0}
                  role="button"
                  style={{ cursor: 'pointer' }}
                  aria-label={t('charts.tooltipPoint', {
                    label: row.label,
                    cost: formatUsd(row.totalCostUsd),
                    tokens: formatNumber(row.tokens.total),
                    records: row.recordCount,
                  })}
                  onMouseEnter={() => setActiveIdx(idx)}
                  onFocus={() => setActiveIdx(idx)}
                  onMouseLeave={() => setActiveIdx(null)}
                  onClick={() =>
                    setPinnedIdx((prev) => (prev === idx ? null : idx))
                  }
                >
                  <rect
                    x={x}
                    y={y}
                    width={barWidth}
                    height={barHeight}
                    rx={isEmptyGap ? 0 : 3}
                    fill={
                      isEmptyGap
                        ? 'var(--border-subtle)'
                        : isSelected
                          ? 'var(--chart-2)'
                          : 'var(--chart-1)'
                    }
                    opacity={isEmptyGap ? 0.45 : isSelected ? 1 : 0.8}
                  />
                  {showLabel && (
                    <text
                      x={xCenter}
                      y={height - 10}
                      textAnchor="middle"
                      fontSize="10"
                      fill="var(--chart-axis)"
                    >
                      {row.label}
                    </text>
                  )}
                </g>
              );
            })}

            {seriesData.length > 1 && (
              <polyline
                fill="none"
                stroke="var(--chart-4)"
                strokeWidth="2"
                points={polylinePoints}
                pointerEvents="none"
              />
            )}
          </svg>

          {activeRow && (
            <div className="chart-tooltip" data-testid="chart-tooltip">
              <span>
                {t('charts.tooltipPoint', {
                  label: activeRow.label,
                  cost: formatUsd(activeRow.totalCostUsd),
                  tokens: formatNumber(activeRow.tokens.total),
                  records: formatNumber(activeRow.recordCount),
                })}
              </span>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
