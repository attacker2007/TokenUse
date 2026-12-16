import type {
  BreakdownBy,
  BreakdownRow,
  CustomSourceConfig,
  IngestionDiagnostic,
  ModelPricingRate,
  PricingCatalog,
  StructuredError,
  UsageSummary,
} from '@tokenuse/core';
import type { DiscoveredLocalSource } from '@tokenuse/core/node';
import type { OutputFormat } from './types.js';

const CSV_FORMULA_PREFIX_RE = /^[=+\-@\t\r]/;

function csvCell(value: string | number | boolean | undefined | null): string {
  if (value === undefined || value === null) return '';
  let str = String(value);
  if (typeof value === 'string' && CSV_FORMULA_PREFIX_RE.test(str.trimStart())) {
    str = `'${str}`;
  }
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function toCsv(headers: string[], rows: Array<Array<string | number | boolean | undefined | null>>): string {
  const lines = [headers.map(csvCell).join(',')];
  for (const row of rows) {
    lines.push(row.map(csvCell).join(','));
  }
  return `${lines.join('\n')}\n`;
}

function formatTable(headers: string[], rows: string[][], rightAlignCols = new Set<number>()): string {
  const widths = headers.map((h, colIdx) => {
    let maxW = h.length;
    for (const row of rows) {
      const len = (row[colIdx] ?? '').length;
      if (len > maxW) maxW = len;
    }
    return maxW;
  });

  const formatRow = (cells: string[]): string =>
    cells
      .map((cell, idx) => {
        const w = widths[idx];
        return rightAlignCols.has(idx) ? cell.padStart(w) : cell.padEnd(w);
      })
      .join('  ');

  const sep = widths.map((w) => '-'.repeat(w)).join('  ');
  return [formatRow(headers), sep, ...rows.map(formatRow)].join('\n');
}

function formatInt(n: number): string {
  return n.toLocaleString('en-US');
}

function formatUsd(n: number): string {
  return `$${n.toFixed(6)}`;
}

export function formatSummaryOutput(
  summary: UsageSummary,
  format: OutputFormat,
): string {
  if (format === 'json') {
    return JSON.stringify(summary, null, 2);
  }
  if (format === 'csv') {
    return toCsv(
      [
        'recordCount',
        'inputTokens',
        'outputTokens',
        'cacheReadTokens',
        'cacheWriteTokens',
        'reasoningTokens',
        'totalTokens',
        'totalCostUsd',
        'calculatedCostUsd',
        'overrideCostUsd',
        'costPicoUsd',
        'pricedCount',
        'unpricedCount',
        'overrideCount',
        'unpricedTokens',
        'minTimestamp',
        'maxTimestamp',
      ],
      [
        [
          summary.recordCount,
          summary.tokens.input,
          summary.tokens.output,
          summary.tokens.cacheRead,
          summary.tokens.cacheWrite,
          summary.tokens.reasoning,
          summary.tokens.total,
          summary.totalCostUsd,
          summary.calculatedCostUsd,
          summary.overrideCostUsd,
          summary.costPicoUsd,
          summary.pricedCount,
          summary.unpricedCount,
          summary.overrideCount,
          summary.unpricedTokens,
          summary.dateRange.min ?? '',
          summary.dateRange.max ?? '',
        ],
      ],
    ).trimEnd();
  }

  const rows: string[][] = [
    ['Records', formatInt(summary.recordCount)],
    ['Total Approx Cost (USD)', formatUsd(summary.totalCostUsd)],
    ['Calculated Cost (USD)', formatUsd(summary.calculatedCostUsd)],
    ['Override Cost (USD)', formatUsd(summary.overrideCostUsd)],
    ['Input Tokens', formatInt(summary.tokens.input)],
    ['Output Tokens', formatInt(summary.tokens.output)],
    ['Cache Read Tokens', formatInt(summary.tokens.cacheRead)],
    ['Cache Write Tokens', formatInt(summary.tokens.cacheWrite)],
    ['Reasoning Tokens', formatInt(summary.tokens.reasoning)],
    ['Total Tokens', formatInt(summary.tokens.total)],
    ['Priced / Override / Unpriced', `${summary.pricedCount} / ${summary.overrideCount} / ${summary.unpricedCount}`],
    ['Distinct Models', summary.distinctModels.join(', ') || '-'],
    ['Distinct Sources', summary.distinctSources.join(', ') || '-'],
    ['Distinct Providers', summary.distinctProviders.join(', ') || '-'],
    [
      'Date Range (UTC)',
      summary.dateRange.min && summary.dateRange.max
        ? `${summary.dateRange.min} .. ${summary.dateRange.max}`
        : '-',
    ],
  ];
  if (summary.unpricedModels.length > 0) {
    rows.push(['Unpriced Models', summary.unpricedModels.join(', ')]);
  }
  const table = formatTable(['Metric', 'Value'], rows);
  if (summary.recordCount === 0) {
    return `${table}\n\nNo usage records loaded or matched. Pass --input, --sources, or --config to inspect data.`;
  }
  return table;
}

export function formatBreakdownOutput(
  by: BreakdownBy,
  items: BreakdownRow[],
  summary: UsageSummary,
  format: OutputFormat,
): string {
  if (format === 'json') {
    return JSON.stringify({ by, items, summary }, null, 2);
  }
  if (format === 'csv') {
    return toCsv(
      [
        'key',
        'label',
        'recordCount',
        'inputTokens',
        'outputTokens',
        'cacheReadTokens',
        'cacheWriteTokens',
        'reasoningTokens',
        'totalTokens',
        'totalCostUsd',
        'costPicoUsd',
        'pricedCount',
        'unpricedCount',
        'overrideCount',
        'sharePct',
      ],
      items.map((r) => [
        r.key,
        r.label,
        r.recordCount,
        r.tokens.input,
        r.tokens.output,
        r.tokens.cacheRead,
        r.tokens.cacheWrite,
        r.tokens.reasoning,
        r.tokens.total,
        r.totalCostUsd,
        r.costPicoUsd,
        r.pricedCount,
        r.unpricedCount,
        r.overrideCount,
        r.sharePct,
      ]),
    ).trimEnd();
  }

  if (items.length === 0) {
    return `Breakdown by ${by}: no matching records.`;
  }

  const rows = items.map((r) => [
    r.label,
    formatInt(r.recordCount),
    formatInt(r.tokens.input),
    formatInt(r.tokens.output),
    formatInt(r.tokens.cacheRead + r.tokens.cacheWrite),
    formatInt(r.tokens.reasoning),
    formatInt(r.tokens.total),
    formatUsd(r.totalCostUsd),
    `${r.sharePct.toFixed(2)}%`,
  ]);

  const table = formatTable(
    ['Key', 'Records', 'Input', 'Output', 'Cache', 'Reasoning', 'Total', 'Cost (USD)', 'Share'],
    rows,
    new Set([1, 2, 3, 4, 5, 6, 7, 8]),
  );

  return `${table}\n\nTotal (${summary.recordCount} records): ${formatInt(summary.tokens.total)} tokens | ${formatUsd(summary.totalCostUsd)}`;
}

export function formatIngestOutput(
  diagnostics: IngestionDiagnostic,
  summary: UsageSummary,
  format: OutputFormat,
  outPath?: string,
): string {
  const payload = {
    records: diagnostics.parsedCount,
    skipped: diagnostics.skippedCount,
    duplicates: diagnostics.duplicateCount,
    errors: diagnostics.errors,
    warnings: diagnostics.warnings,
    unpricedModels: diagnostics.unpricedModels,
    diagnostics,
    summary,
    ...(outPath ? { outPath } : {}),
  };

  if (format === 'json') {
    return JSON.stringify(payload, null, 2);
  }
  if (format === 'csv') {
    return toCsv(
      ['records', 'skipped', 'duplicates', 'errors', 'warnings', 'unpricedModels', 'totalCostUsd'],
      [
        [
          diagnostics.parsedCount,
          diagnostics.skippedCount,
          diagnostics.duplicateCount,
          diagnostics.errors.length,
          diagnostics.warnings.length,
          diagnostics.unpricedModels.join(';'),
          summary.totalCostUsd,
        ],
      ],
    ).trimEnd();
  }

  const rows: string[][] = [
    ['Records Parsed', formatInt(diagnostics.parsedCount)],
    ['Skipped', formatInt(diagnostics.skippedCount)],
    ['Duplicates Removed', formatInt(diagnostics.duplicateCount)],
    ['Errors', formatInt(diagnostics.errors.length)],
    ['Warnings', formatInt(diagnostics.warnings.length)],
    ['Total Approx Cost (USD)', formatUsd(summary.totalCostUsd)],
    ['Unpriced Models', diagnostics.unpricedModels.join(', ') || '-'],
  ];
  if (outPath) {
    rows.push(['Output Written', outPath]);
  }
  const lines = [formatTable(['Diagnostics', 'Value'], rows)];
  if (diagnostics.errors.length > 0) {
    lines.push('', 'Errors:');
    for (const err of diagnostics.errors) {
      lines.push(`  [${err.code}] ${err.message}`);
    }
  }
  if (diagnostics.warnings.length > 0) {
    lines.push('', 'Warnings:');
    for (const warn of diagnostics.warnings) {
      lines.push(`  [${warn.code}] ${warn.message}`);
    }
  }
  return lines.join('\n');
}

function sourceTarget(src: CustomSourceConfig): string {
  if (src.input.kind === 'api') return src.input.url;
  return src.input.path;
}

export function formatSourcesListOutput(
  sources: CustomSourceConfig[],
  activeInputs: string[],
  format: OutputFormat,
): string {
  if (format === 'json') {
    return JSON.stringify({ sources, activeInputs }, null, 2);
  }
  if (format === 'csv') {
    return toCsv(
      ['id', 'name', 'enabled', 'sourceType', 'provider', 'kind', 'target'],
      sources.map((s) => [
        s.id,
        s.name,
        s.enabled !== false,
        s.sourceType ?? 'custom',
        s.provider ?? '',
        s.input.kind,
        sourceTarget(s),
      ]),
    ).trimEnd();
  }

  if (sources.length === 0 && activeInputs.length === 0) {
    return 'No sources configured.';
  }

  const parts: string[] = [];
  if (sources.length > 0) {
    parts.push(
      formatTable(
        ['ID', 'Name', 'Enabled', 'Type', 'Provider', 'Kind', 'Target'],
        sources.map((s) => [
          s.id,
          s.name,
          s.enabled !== false ? 'yes' : 'no',
          s.sourceType ?? 'custom',
          s.provider ?? '-',
          s.input.kind,
          sourceTarget(s),
        ]),
      ),
    );
  }
  if (activeInputs.length > 0) {
    parts.push(`Active Inputs: ${activeInputs.join(', ')}`);
  }
  return parts.join('\n\n');
}

export function formatSourcesValidateOutput(
  valid: boolean,
  sources: CustomSourceConfig[],
  errors: StructuredError[],
  format: OutputFormat,
): string {
  if (format === 'json') {
    return JSON.stringify({ valid, sourceCount: sources.length, sources, errors }, null, 2);
  }
  if (format === 'csv') {
    return toCsv(
      ['valid', 'sourceCount', 'errorCount', 'errors'],
      [[valid, sources.length, errors.length, errors.map((e) => `${e.code}: ${e.message}`).join('; ')]],
    ).trimEnd();
  }

  if (valid) {
    return `Sources configuration valid (${sources.length} source(s)).`;
  }
  const lines = [`Sources configuration invalid (${errors.length} error(s)):`];
  for (const err of errors) {
    lines.push(`  [${err.code}] ${err.message}`);
  }
  return lines.join('\n');
}

export function formatSourcesDiscoverOutput(
  discovered: DiscoveredLocalSource[],
  format: OutputFormat,
  outPath?: string,
): string {
  const existing = discovered.filter((d) => d.exists);
  if (format === 'json') {
    return JSON.stringify(
      {
        version: 1,
        sources: existing.map((d) => d.source),
        discovered: discovered.map((d) => ({
          id: d.source.id,
          name: d.source.name,
          sourceType: d.source.sourceType,
          path: d.source.input.kind !== 'api' ? d.source.input.path : '',
          resolvedPath: d.resolvedPath,
          exists: d.exists,
          fileCount: d.fileCount,
        })),
        ...(outPath ? { outPath } : {}),
      },
      null,
      2,
    );
  }

  if (format === 'csv') {
    return toCsv(
      ['id', 'name', 'sourceType', 'path', 'fileCount'],
      existing.map((d) => [
        d.source.id,
        d.source.name,
        d.source.sourceType ?? 'custom',
        d.source.input.kind !== 'api' ? d.source.input.path : '',
        d.fileCount,
      ]),
    ).trimEnd();
  }

  if (existing.length === 0) {
    return [
      'No local AI tool log directories were found.',
      'Checked standard locations for Antigravity, Claude Code, and Codex CLI.',
      ...(outPath ? [`Wrote empty sources config to: ${outPath}`] : []),
    ].join('\n');
  }

  const table = formatTable(
    ['ID', 'Name', 'Type', 'Files', 'Path'],
    existing.map((d) => [
      d.source.id,
      d.source.name,
      d.source.sourceType ?? 'custom',
      formatInt(d.fileCount),
      d.source.input.kind !== 'api' ? d.source.input.path : '',
    ]),
    new Set([3]),
  );

  return outPath ? `${table}\n\nWrote sources config to: ${outPath}` : table;
}

export function formatPricingListOutput(
  catalog: PricingCatalog,
  format: OutputFormat,
): string {
  if (format === 'json') {
    return JSON.stringify(
      {
        defaults: catalog.defaults,
        overrides: catalog.overrides,
        effective: catalog.effective,
        replaceDefaults: catalog.replaceDefaults,
      },
      null,
      2,
    );
  }

  const overrideIds = new Set(catalog.overrides.map((m) => m.id.toLowerCase()));

  if (format === 'csv') {
    return toCsv(
      [
        'id',
        'provider',
        'inputPer1M',
        'outputPer1M',
        'cacheReadPer1M',
        'cacheWritePer1M',
        'reasoningPer1M',
        'tier',
        'notes',
      ],
      catalog.effective.map((m) => [
        m.id,
        m.provider ?? '',
        m.inputPer1M,
        m.outputPer1M,
        m.cacheReadPer1M ?? '',
        m.cacheWritePer1M ?? '',
        m.reasoningPer1M ?? '',
        overrideIds.has(m.id.toLowerCase()) ? 'override' : 'default',
        m.notes ?? '',
      ]),
    ).trimEnd();
  }

  if (catalog.effective.length === 0) {
    return 'No pricing rules in effective catalog.';
  }

  return formatTable(
    ['ID', 'Provider', 'Input/1M', 'Output/1M', 'CacheRead/1M', 'CacheWrite/1M', 'Tier'],
    catalog.effective.map((m) => [
      m.id,
      m.provider ?? '-',
      String(m.inputPer1M),
      String(m.outputPer1M),
      m.cacheReadPer1M !== undefined ? String(m.cacheReadPer1M) : '-',
      m.cacheWritePer1M !== undefined ? String(m.cacheWritePer1M) : '-',
      overrideIds.has(m.id.toLowerCase()) ? 'override' : 'default',
    ]),
    new Set([2, 3, 4, 5]),
  );
}

export function formatPricingResolveOutput(
  model: string,
  rule: ModelPricingRate | undefined,
  format: OutputFormat,
): string {
  if (format === 'json') {
    return JSON.stringify({ model, matched: Boolean(rule), rule: rule ?? null }, null, 2);
  }
  if (format === 'csv') {
    return toCsv(
      [
        'model',
        'matched',
        'ruleId',
        'provider',
        'inputPer1M',
        'outputPer1M',
        'cacheReadPer1M',
        'cacheWritePer1M',
        'reasoningPer1M',
      ],
      [
        [
          model,
          Boolean(rule),
          rule?.id ?? '',
          rule?.provider ?? '',
          rule?.inputPer1M ?? '',
          rule?.outputPer1M ?? '',
          rule?.cacheReadPer1M ?? '',
          rule?.cacheWritePer1M ?? '',
          rule?.reasoningPer1M ?? '',
        ],
      ],
    ).trimEnd();
  }

  if (!rule) {
    return `No pricing rule matched model "${model}".`;
  }

  return formatTable(
    ['Field', 'Value'],
    [
      ['Query Model', model],
      ['Matched Rule', rule.id],
      ['Provider', rule.provider ?? '-'],
      ['Input / 1M', `$${rule.inputPer1M}`],
      ['Output / 1M', `$${rule.outputPer1M}`],
      ['Cache Read / 1M', rule.cacheReadPer1M !== undefined ? `$${rule.cacheReadPer1M}` : '-'],
      ['Cache Write / 1M', rule.cacheWritePer1M !== undefined ? `$${rule.cacheWritePer1M}` : '-'],
      [
        'Reasoning / 1M',
        rule.reasoningPer1M !== undefined ? `$${rule.reasoningPer1M}` : `$${rule.outputPer1M} (output rate)`,
      ],
      ['Notes', rule.notes ?? '-'],
    ],
  );
}

export function formatInitOutput(options: {
  sourcesPath: string;
  configPath: string;
  discovered: DiscoveredLocalSource[];
  format: OutputFormat;
}): string {
  const existing = options.discovered.filter((d) => d.exists);
  if (options.format === 'json') {
    return JSON.stringify(
      {
        ok: true,
        configPath: options.configPath,
        sourcesPath: options.sourcesPath,
        discoveredCount: existing.length,
        sources: existing.map((d) => ({
          id: d.source.id,
          name: d.source.name,
          path: d.source.input.kind !== 'api' ? d.source.input.path : '',
          fileCount: d.fileCount,
        })),
      },
      null,
      2,
    );
  }
  if (options.format === 'csv') {
    return toCsv(
      ['configPath', 'sourcesPath', 'discoveredCount'],
      [[options.configPath, options.sourcesPath, existing.length]],
    ).trimEnd();
  }

  const lines = [
    `Initialized TokenUse configuration (${existing.length} local source(s) discovered):`,
    `  Config:  ${options.configPath}`,
    `  Sources: ${options.sourcesPath}`,
    '',
    'Next steps:',
    `  tokenuse summary --config "${options.configPath}"`,
    `  tokenuse ui --config "${options.configPath}" --open`,
  ];
  return lines.join('\n');
}
