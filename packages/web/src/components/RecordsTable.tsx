import type { PricedUsageRecord, StructuredError } from '@tokenuse/core';
import { toStructuredError } from '../data/useTokenUseStore.js';
import { useI18n } from '../i18n/I18nContext.js';

function triggerDownload(filename: string, mimeType: string, content: string) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

const CSV_FORMULA_PREFIX_RE = /^[=+\-@\t\r]/;

function escapeCsvCell(value: string | number | undefined): string {
  if (value === undefined) return '';
  let str = String(value);
  if (typeof value === 'string' && CSV_FORMULA_PREFIX_RE.test(str.trimStart())) {
    str = `'${str}`;
  }
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function RecordsTable({
  records,
  total,
  page,
  pageSize,
  onPageChange,
  onExportAll,
  onError,
  disabled,
}: {
  records: PricedUsageRecord[];
  total: number;
  page: number;
  pageSize: number;
  onPageChange: (nextPage: number) => void;
  onExportAll: () => Promise<PricedUsageRecord[]>;
  onError?: (err: StructuredError) => void;
  disabled?: boolean;
}) {
  const { t, formatNumber, formatUsd } = useI18n();
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const startIdx = total === 0 ? 0 : (page - 1) * pageSize + 1;
  const endIdx = Math.min(total, page * pageSize);

  const handleExportCsv = async () => {
    try {
      const all = await onExportAll();
      const header = [
        'id',
        'timestamp',
        'sourceId',
        'sourceType',
        'provider',
        'model',
        'accountLabel',
        'project',
        'input',
        'output',
        'cacheRead',
        'cacheWrite',
        'reasoning',
        'total',
        'costUsd',
        'pricingStatus',
      ].join(',');
      const lines = all.map((r) =>
        [
          r.id,
          r.timestamp,
          r.sourceId,
          r.sourceType,
          r.provider,
          r.model,
          r.accountLabel ?? '',
          r.project ?? '',
          r.tokens.input,
          r.tokens.output,
          r.tokens.cacheRead,
          r.tokens.cacheWrite,
          r.tokens.reasoning,
          r.tokens.total,
          r.costUsd,
          r.pricingStatus,
        ]
          .map(escapeCsvCell)
          .join(','),
      );
      triggerDownload(
        'tokenuse-records.csv',
        'text/csv;charset=utf-8',
        [header, ...lines].join('\n'),
      );
    } catch (err) {
      onError?.(toStructuredError(err));
    }
  };

  const handleExportJson = async () => {
    try {
      const all = await onExportAll();
      triggerDownload(
        'tokenuse-records.json',
        'application/json;charset=utf-8',
        JSON.stringify(all, null, 2),
      );
    } catch (err) {
      onError?.(toStructuredError(err));
    }
  };

  return (
    <section className="card panel-stack" data-testid="records-panel">
      <div className="card-header">
        <div>
          <h2 className="card-title">{t('records.title')}</h2>
          <p className="card-subtitle">
            {t('records.subtitle', {
              start: formatNumber(startIdx),
              end: formatNumber(endIdx),
              total: formatNumber(total),
            })}
          </p>
        </div>

        <div className="inline-actions">
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => void handleExportCsv()}
            disabled={disabled || total === 0}
          >
            {t('records.exportCsv')}
          </button>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => void handleExportJson()}
            disabled={disabled || total === 0}
          >
            {t('records.exportJson')}
          </button>
        </div>
      </div>

      <div className="table-scroll">
        <table className="data-table">
          <thead>
            <tr>
              <th>{t('tables.timestamp')}</th>
              <th>{t('tables.source')}</th>
              <th>{t('tables.provider')}</th>
              <th>{t('tables.model')}</th>
              <th>{t('tables.project')}</th>
              <th className="num-cell">{t('tables.input')}</th>
              <th className="num-cell">{t('tables.output')}</th>
              <th className="num-cell">{t('tables.cacheRead')}</th>
              <th className="num-cell">{t('tables.cacheWrite')}</th>
              <th className="num-cell">{t('tables.reasoning')}</th>
              <th className="num-cell">{t('tables.total')}</th>
              <th className="num-cell">{t('tables.approxCost')}</th>
              <th>{t('tables.status')}</th>
            </tr>
          </thead>
          <tbody>
            {records.map((rec) => (
              <tr key={rec.id}>
                <td className="mono">{rec.timestamp}</td>
                <td className="mono">{rec.sourceId}</td>
                <td>{rec.provider}</td>
                <td className="mono">{rec.model}</td>
                <td>{rec.project ?? rec.accountLabel ?? '—'}</td>
                <td className="num-cell">{formatNumber(rec.tokens.input)}</td>
                <td className="num-cell">{formatNumber(rec.tokens.output)}</td>
                <td className="num-cell">{formatNumber(rec.tokens.cacheRead)}</td>
                <td className="num-cell">{formatNumber(rec.tokens.cacheWrite)}</td>
                <td className="num-cell">{formatNumber(rec.tokens.reasoning)}</td>
                <td className="num-cell">{formatNumber(rec.tokens.total)}</td>
                <td className="num-cell">{formatUsd(rec.costUsd)}</td>
                <td>
                  <span className={`badge badge-${rec.pricingStatus}`}>
                    {t(`status.${rec.pricingStatus}`)}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="pagination">
        <span className="card-subtitle">
          {t('records.pageInfo', {
            page: formatNumber(page),
            pages: formatNumber(totalPages),
          })}
        </span>
        <div className="inline-actions">
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => onPageChange(page - 1)}
            disabled={disabled || page <= 1}
          >
            {t('records.prevPage')}
          </button>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => onPageChange(page + 1)}
            disabled={disabled || page >= totalPages}
          >
            {t('records.nextPage')}
          </button>
        </div>
      </div>
    </section>
  );
}
