import fs from 'node:fs/promises';
import path from 'node:path';
import {
  deduplicateUsageRecords,
  mergePricingCatalog,
  summarizeUsage,
  validatePricingConfig,
  validateSourcesConfig,
  type CustomSourceConfig,
  type IngestionDiagnostic,
  type PricingCatalog,
  type PricingConfigFile,
  type StructuredError,
  type UnifiedConfigFile,
  type UsageRecord,
} from '@tokenuse/core';
import {
  CoreConfigError,
  expandAndResolvePath,
  ingestInputs,
  ingestSource,
  loadPricingConfig,
  loadSourcesConfig,
} from '@tokenuse/core/node';
import type { LoadedContext, ParsedCliArgs } from './types.js';

export class CliConfigExitError extends Error {
  readonly exitCode: 1 | 2;
  readonly code: string;

  constructor(exitCode: 1 | 2, code: string, message: string) {
    super(message);
    this.name = 'CliConfigExitError';
    this.exitCode = exitCode;
    this.code = code;
  }
}

function resolveMaybePath(rawPath: string, baseDir: string): string {
  const expanded = expandAndResolvePath(rawPath, { baseDir });
  if (expanded.error || !expanded.path) {
    throw new CliConfigExitError(
      2,
      expanded.error?.code ?? 'ERR_INVALID_CONFIG',
      expanded.error?.message ?? `Invalid config path "${rawPath}"`,
    );
  }
  return expanded.path;
}

async function loadUnifiedConfig(
  filePath: string,
  cwd: string,
): Promise<{ config: UnifiedConfigFile; resolvedPath: string }> {
  const resolvedPath = resolveMaybePath(filePath, cwd);
  let rawText: string;
  try {
    rawText = await fs.readFile(resolvedPath, 'utf8');
  } catch (err) {
    throw new CliConfigExitError(
      1,
      'ERR_CONFIG_NOT_FOUND',
      `Failed to read config "${resolvedPath}": ${(err as Error).message}`,
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new CliConfigExitError(
      2,
      'ERR_INVALID_CONFIG',
      `Invalid JSON in config "${resolvedPath}"`,
    );
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new CliConfigExitError(
      2,
      'ERR_INVALID_CONFIG',
      `Config "${resolvedPath}" must be a JSON object`,
    );
  }

  const obj = parsed as Record<string, unknown>;
  if (obj.version !== undefined && obj.version !== 1) {
    throw new CliConfigExitError(
      2,
      'ERR_INVALID_CONFIG',
      `Config "${resolvedPath}" version must be 1`,
    );
  }

  if (obj.sources !== undefined) {
    const v = validateSourcesConfig({ version: 1, sources: obj.sources });
    if (!v.valid) {
      throw new CliConfigExitError(
        2,
        'ERR_INVALID_SOURCES_CONFIG',
        v.errors.map((e) => e.message).join('; '),
      );
    }
  }

  if (obj.pricing !== undefined) {
    const v = validatePricingConfig(obj.pricing);
    if (!v.valid) {
      throw new CliConfigExitError(
        2,
        'ERR_INVALID_PRICING_CONFIG',
        v.errors.map((e) => e.message).join('; '),
      );
    }
  }

  if (
    obj.inputs !== undefined &&
    (!Array.isArray(obj.inputs) || !obj.inputs.every((x) => typeof x === 'string'))
  ) {
    throw new CliConfigExitError(
      2,
      'ERR_INVALID_CONFIG',
      `Config "${resolvedPath}" field "inputs" must be an array of strings`,
    );
  }

  return { config: obj as UnifiedConfigFile, resolvedPath };
}

function mapCoreConfigError(err: CoreConfigError): CliConfigExitError {
  if (err.code === 'ERR_CONFIG_NOT_FOUND') {
    return new CliConfigExitError(1, err.code, err.message);
  }
  return new CliConfigExitError(2, err.code, err.message);
}

export function mergeIngestionResults(
  parts: Array<{ records: UsageRecord[]; diagnostics: IngestionDiagnostic }>,
  catalog: PricingCatalog,
): { records: UsageRecord[]; diagnostics: IngestionDiagnostic } {
  const combined: UsageRecord[] = [];
  let skippedCount = 0;
  let duplicateCount = 0;
  const errors: StructuredError[] = [];
  const warnings: StructuredError[] = [];

  for (const part of parts) {
    combined.push(...part.records);
    skippedCount += part.diagnostics.skippedCount;
    duplicateCount += part.diagnostics.duplicateCount;
    errors.push(...part.diagnostics.errors);
    warnings.push(...part.diagnostics.warnings);
  }

  const deduped = deduplicateUsageRecords(combined);
  duplicateCount += deduped.duplicateCount;

  const summary = summarizeUsage(deduped.records, catalog);

  return {
    records: deduped.records,
    diagnostics: {
      parsedCount: deduped.records.length,
      skippedCount,
      duplicateCount,
      errors,
      warnings,
      unpricedModels: summary.unpricedModels,
    },
  };
}

export async function loadCliContext(
  args: ParsedCliArgs,
  options: { cwd?: string; skipIngestion?: boolean } = {},
): Promise<LoadedContext> {
  const cwd = options.cwd ?? process.cwd();

  let unified: UnifiedConfigFile | undefined;
  let unifiedDir = cwd;

  if (args.configPath) {
    const loaded = await loadUnifiedConfig(args.configPath, cwd);
    unified = loaded.config;
    unifiedDir = path.dirname(loaded.resolvedPath);
  }

  let sourcesConfigPath: string | undefined;
  let sourcesBaseDir = unifiedDir;
  let sources: CustomSourceConfig[] = [];

  if (args.sourcesPath) {
    sourcesConfigPath = resolveMaybePath(args.sourcesPath, cwd);
    sourcesBaseDir = path.dirname(sourcesConfigPath);
    try {
      const cfg = await loadSourcesConfig(sourcesConfigPath);
      sources = cfg.sources;
    } catch (err) {
      if (err instanceof CoreConfigError) {
        throw mapCoreConfigError(err);
      }
      throw err;
    }
  } else if (unified?.sourcesConfigPath) {
    sourcesConfigPath = resolveMaybePath(unified.sourcesConfigPath, unifiedDir);
    sourcesBaseDir = path.dirname(sourcesConfigPath);
    try {
      const cfg = await loadSourcesConfig(sourcesConfigPath);
      sources = cfg.sources;
    } catch (err) {
      if (err instanceof CoreConfigError) {
        throw mapCoreConfigError(err);
      }
      throw err;
    }
  } else if (unified?.sources) {
    sources = unified.sources;
    sourcesBaseDir = unifiedDir;
  }

  let pricingConfigPath: string | undefined;
  let pricingConfig: PricingConfigFile | undefined;

  if (args.pricingPath) {
    pricingConfigPath = resolveMaybePath(args.pricingPath, cwd);
    try {
      pricingConfig = await loadPricingConfig(pricingConfigPath);
    } catch (err) {
      if (err instanceof CoreConfigError) {
        throw mapCoreConfigError(err);
      }
      throw err;
    }
  } else if (unified?.pricingConfigPath) {
    pricingConfigPath = resolveMaybePath(unified.pricingConfigPath, unifiedDir);
    try {
      pricingConfig = await loadPricingConfig(pricingConfigPath);
    } catch (err) {
      if (err instanceof CoreConfigError) {
        throw mapCoreConfigError(err);
      }
      throw err;
    }
  } else if (unified?.pricing) {
    pricingConfig = unified.pricing;
  }

  const catalog = mergePricingCatalog(pricingConfig);

  const cliInputs = args.inputs.map((inp) => resolveMaybePath(inp, cwd));
  const unifiedInputs = (unified?.inputs ?? []).map((inp) =>
    resolveMaybePath(inp, unifiedDir),
  );
  const activeInputs = [...unifiedInputs, ...cliInputs];

  if (options.skipIngestion) {
    return {
      sourcesConfigPath,
      sourcesBaseDir,
      pricingConfigPath,
      sources,
      pricingConfig,
      catalog,
      activeInputs,
      inputRecords: [],
      records: [],
      diagnostics: {
        parsedCount: 0,
        skippedCount: 0,
        duplicateCount: 0,
        errors: [],
        warnings: [],
        unpricedModels: [],
      },
    };
  }

  const parts: Array<{ records: UsageRecord[]; diagnostics: IngestionDiagnostic }> = [];
  let inputRecords: UsageRecord[] = [];

  if (activeInputs.length > 0) {
    const inputRes = await ingestInputs(activeInputs, { baseDir: cwd });
    inputRecords = inputRes.records;
    parts.push(inputRes);
  }

  const enabledSources = sources.filter((src) => src.enabled !== false);
  const sourceResults = await Promise.all(
    enabledSources.map((src) => ingestSource(src, { baseDir: sourcesBaseDir })),
  );
  parts.push(...sourceResults);

  const merged = mergeIngestionResults(parts, catalog);

  return {
    sourcesConfigPath,
    sourcesBaseDir,
    pricingConfigPath,
    sources,
    pricingConfig,
    catalog,
    activeInputs,
    inputRecords,
    records: merged.records,
    diagnostics: merged.diagnostics,
  };
}
