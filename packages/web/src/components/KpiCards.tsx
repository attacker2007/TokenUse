import { useState } from 'react';
import type { UsageSummary } from '@tokenuse/core';
import { useI18n } from '../i18n/I18nContext.js';
import { InfoTip } from './InfoTip.js';

export function KpiCards({
  summary,
  budgetUsd,
  onSetBudgetUsd,
}: {
  summary: UsageSummary;
  budgetUsd?: number | null;
  onSetBudgetUsd?: (next: number | null) => void;
}) {
  const { t, formatNumber, formatUsd } = useI18n();
  const [editingBudget, setEditingBudget] = useState(false);
  const [budgetDraft, setBudgetDraft] = useState(
    budgetUsd ? String(budgetUsd) : '',
  );

  const avgTokens =
    summary.recordCount > 0
      ? Math.round(summary.tokens.total / summary.recordCount)
      : 0;

  const ioTotal = summary.tokens.input + summary.tokens.output;
  const cacheTotal = summary.tokens.cacheRead + summary.tokens.cacheWrite;
  const budgetPct =
    budgetUsd && budgetUsd > 0 ? (summary.totalCostUsd / budgetUsd) * 100 : 0;

  return (
    <section
      className="kpi-grid"
      aria-label={t('nav.dashboard')}
      data-testid="kpi-grid"
    >
      <article className="card kpi-card" data-testid="kpi-total-cost">
        <span className="kpi-label">{t('kpi.totalCost')}</span>
        <span className="kpi-value mono">{formatUsd(summary.totalCostUsd)}</span>
        <div className="kpi-meta">
          <span>
            {t('kpi.calculatedCost')}: {formatUsd(summary.calculatedCostUsd)}
          </span>
          {summary.overrideCount > 0 && (
            <span>
              · {t('kpi.overrideCost')}: {formatUsd(summary.overrideCostUsd)}
            </span>
          )}
          {onSetBudgetUsd && !editingBudget && (
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              style={{ paddingBlock: '0.1rem', paddingInline: '0.35rem', fontSize: '0.72rem' }}
              onClick={() => {
                setBudgetDraft(budgetUsd ? String(budgetUsd) : '');
                setEditingBudget(true);
              }}
              data-testid="budget-edit-btn"
            >
              {t('kpi.setBudget')}
            </button>
          )}
        </div>
        {budgetUsd && budgetUsd > 0 && (
          <div className="budget-block" data-testid="budget-bar">
            <div className="budget-header">
              <span>{t('kpi.budgetLabel', { limit: formatUsd(budgetUsd) })}</span>
              <span>{t('kpi.budgetUsage', { pct: Math.round(budgetPct) })}</span>
            </div>
            <div className="budget-track">
              <div
                className={`budget-fill ${
                  budgetPct >= 100
                    ? 'budget-danger'
                    : budgetPct >= 80
                      ? 'budget-warn'
                      : 'budget-ok'
                }`}
                style={{ width: `${Math.min(100, Math.max(0, budgetPct))}%` }}
              />
            </div>
          </div>
        )}
        {editingBudget && onSetBudgetUsd && (
          <form
            className="inline-actions"
            onSubmit={(e) => {
              e.preventDefault();
              const val = Number(budgetDraft);
              onSetBudgetUsd(Number.isFinite(val) && val > 0 ? val : null);
              setEditingBudget(false);
            }}
          >
            <input
              type="number"
              step="any"
              min="0"
              className="input"
              style={{ maxWidth: '105px', paddingBlock: '0.2rem', fontSize: '0.78rem' }}
              placeholder={t('kpi.budgetPlaceholder')}
              aria-label={t('kpi.budgetPlaceholder')}
              value={budgetDraft}
              onChange={(e) => setBudgetDraft(e.target.value)}
              data-testid="budget-input"
            />
            <button type="submit" className="btn btn-sm btn-primary" data-testid="budget-save-btn">
              {t('kpi.budgetSave')}
            </button>
            {budgetUsd && (
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                onClick={() => {
                  onSetBudgetUsd(null);
                  setEditingBudget(false);
                }}
              >
                {t('kpi.budgetClear')}
              </button>
            )}
          </form>
        )}
        {summary.unpricedCount > 0 && (
          <div className="unpriced-notice" data-testid="unpriced-notice">
            {t('kpi.unpricedNotice', {
              count: summary.unpricedCount,
              models: summary.unpricedModels.join(', '),
            })}
          </div>
        )}
      </article>

      <article className="card kpi-card" data-testid="kpi-total-tokens">
        <span className="kpi-label">{t('kpi.totalTokens')}</span>
        <span className="kpi-value mono">
          {formatNumber(summary.tokens.total)}
        </span>
        <div className="kpi-meta">
          <span>
            {t('kpi.avgPerRecord')}: {formatNumber(avgTokens)}
          </span>
        </div>
      </article>

      <article className="card kpi-card" data-testid="kpi-token-split">
        <div className="field-label-row">
          <span className="kpi-label">{t('kpi.tokenSplit')}</span>
          <InfoTip text={t('tips.cacheTokensExplain')} />
        </div>
        <span className="kpi-value mono">{formatNumber(ioTotal)}</span>
        <div className="kpi-meta">
          <span>
            {t('kpi.inputOutput', {
              input: formatNumber(summary.tokens.input),
              output: formatNumber(summary.tokens.output),
            })}
          </span>
          <span>
            {t('kpi.cacheReasoning', {
              cache: formatNumber(cacheTotal),
              reasoning: formatNumber(summary.tokens.reasoning),
            })}
          </span>
        </div>
      </article>

      <article className="card kpi-card" data-testid="kpi-activity">
        <span className="kpi-label">{t('kpi.activity')}</span>
        <span className="kpi-value mono">
          {t('kpi.recordsCount', { count: formatNumber(summary.recordCount) })}
        </span>
        <div className="kpi-meta">
          <span>
            {t('kpi.modelsSources', {
              models: summary.distinctModels.length,
              sources: summary.distinctSources.length,
            })}
          </span>
        </div>
      </article>
    </section>
  );
}
