#!/usr/bin/env node
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  breakdownUsage,
  filterUsageRecords,
  priceRecord,
  redactSourceConfig,
  resolveModelPricing,
  summarizeUsage,
  validateSourcesConfig,
  type StructuredError,
} from '@tokenuse/core';
import {
  buildDiscoveredSourcesConfig,
  discoverLocalSources,
  expandAndResolvePath,
  interpolateEnvString,
  saveSourcesConfig,
} from '@tokenuse/core/node';
import { CliArgError, formatHelpText, parseCliArgs } from './args.js';
import {
  formatBreakdownOutput,
  formatIngestOutput,
  formatInitOutput,
  formatPricingListOutput,
  formatPricingResolveOutput,
  formatSourcesDiscoverOutput,
  formatSourcesListOutput,
  formatSourcesValidateOutput,
  formatSummaryOutput,
} from './format.js';
import { CliConfigExitError, loadCliContext } from './loader.js';
import { openBrowserUrl } from './openBrowser.js';
import { createServer, isLoopbackHost, startServer } from './server.js';
import type { CliIo } from './types.js';

export {
  CliArgError,
  CliConfigExitError,
  createServer,
  formatHelpText,
  isLoopbackHost,
  parseCliArgs,
  startServer,
};
export type * from './types.js';

function readCliVersion(): string {
  try {
    const here = path.dirname(fileURLToPath(import.meta.url));
    for (const rel of ['../package.json', '../../package.json']) {
      const p = path.resolve(here, rel);
      if (fsSync.existsSync(p)) {
        const parsed = JSON.parse(fsSync.readFileSync(p, 'utf8')) as {
          version?: string;
        };
        if (parsed.version) return parsed.version;
      }
    }
  } catch {
    // ignore
  }
  return '0.1.0';
}

function validateStrictSourceRuntime(
  sources: Awaited<ReturnType<typeof loadCliContext>>['sources'],
  baseDir: string,
): Promise<StructuredError[]> {
  return (async () => {
    const errors: StructuredError[] = [];
    for (const src of sources) {
      if (src.enabled === false) continue;
      if (src.input.kind === 'file' || src.input.kind === 'directory') {
        const resolved = expandAndResolvePath(src.input.path, { baseDir });
        if (resolved.error || !resolved.path) {
          errors.push(
            resolved.error ?? {
              code: 'ERR_SOURCE_INPUT_NOT_FOUND',
              params: { sourceId: src.id },
              message: `Invalid input path for source "${src.id}"`,
            },
          );
          continue;
        }
        try {
          await fs.stat(resolved.path);
        } catch {
          errors.push({
            code: 'ERR_SOURCE_INPUT_NOT_FOUND',
            params: { sourceId: src.id, path: resolved.path },
            message: `Source "${src.id}" input path does not exist: ${resolved.path}`,
          });
        }
      } else if (src.input.kind === 'api') {
        const stringsToCheck: string[] = [src.input.url];
        if (src.input.headers) {
          stringsToCheck.push(...Object.values(src.input.headers));
        }
        if (src.input.queryParams) {
          stringsToCheck.push(...Object.values(src.input.queryParams));
        }
        if (src.input.auth && src.input.auth.mode !== 'none') {
          stringsToCheck.push(src.input.auth.token);
        }
        for (const str of stringsToCheck) {
          const interp = interpolateEnvString(str, true);
          if (interp.error) {
            errors.push(interp.error);
          }
        }
      }
    }
    return errors;
  })();
}

export async function runCli(
  argv: string[],
  io: CliIo = {
    stdout: (text) => process.stdout.write(`${text}\n`),
    stderr: (text) => process.stderr.write(`${text}\n`),
    cwd: process.cwd(),
  },
): Promise<number> {
  const cwd = io.cwd ?? process.cwd();

  let args;
  try {
    args = parseCliArgs(argv);
  } catch (err) {
    if (err instanceof CliArgError) {
      io.stderr(`Error: ${err.message}`);
      return 2;
    }
    throw err;
  }

  if (args.help) {
    io.stdout(formatHelpText());
    return 0;
  }

  if (args.version) {
    io.stdout(readCliVersion());
    return 0;
  }

  if (!args.command) {
    io.stdout(formatHelpText());
    return 0;
  }

  try {
    if (args.command === 'init') {
      const targetDir = args.outPath ? path.resolve(cwd, args.outPath) : cwd;
      const sourcesPath = path.join(targetDir, 'sources.config.json');
      const configPath = path.join(targetDir, 'tokenuse.config.json');

      if (!args.force) {
        const existing: string[] = [];
        for (const candidate of [sourcesPath, configPath]) {
          try {
            await fs.access(candidate);
            existing.push(candidate);
          } catch {
            // does not exist
          }
        }
        if (existing.length > 0) {
          io.stderr(
            `Error [ERR_CONFIG_EXISTS]: Configuration already exists (${existing.join(', ')}). Pass --force to overwrite.`,
          );
          return 1;
        }
      }

      const discovered = await discoverLocalSources();
      await saveSourcesConfig(sourcesPath, buildDiscoveredSourcesConfig(discovered));
      await fs.mkdir(targetDir, { recursive: true });
      await fs.writeFile(
        configPath,
        `${JSON.stringify({ version: 1, sourcesConfigPath: './sources.config.json' }, null, 2)}\n`,
        { encoding: 'utf8', mode: 0o600 },
      );
      if (process.platform !== 'win32') {
        await fs.chmod(configPath, 0o600).catch(() => {});
      }

      io.stdout(
        formatInitOutput({
          sourcesPath,
          configPath,
          discovered,
          format: args.format,
        }),
      );
      return 0;
    }

    if (args.command === 'sources') {
      if (args.sourcesSubcommand === 'discover') {
        const discovered = await discoverLocalSources();
        let resolvedOutPath: string | undefined;
        if (args.outPath) {
          resolvedOutPath = path.resolve(cwd, args.outPath);
          await saveSourcesConfig(
            resolvedOutPath,
            buildDiscoveredSourcesConfig(discovered),
          );
        }
        io.stdout(
          formatSourcesDiscoverOutput(discovered, args.format, resolvedOutPath),
        );
        return 0;
      }

      const ctx = await loadCliContext(args, { cwd, skipIngestion: true });
      const redacted = ctx.sources.map(redactSourceConfig);

      if (args.sourcesSubcommand === 'validate') {
        const validation = validateSourcesConfig({
          version: 1,
          sources: ctx.sources,
        });
        const errors: StructuredError[] = [...validation.errors];
        if (args.strict && errors.length === 0) {
          const strictErrors = await validateStrictSourceRuntime(
            ctx.sources,
            ctx.sourcesBaseDir,
          );
          errors.push(...strictErrors);
        }
        io.stdout(
          formatSourcesValidateOutput(
            errors.length === 0,
            redacted,
            errors,
            args.format,
          ),
        );
        return errors.length === 0 ? 0 : 1;
      }

      io.stdout(
        formatSourcesListOutput(redacted, ctx.activeInputs, args.format),
      );
      return 0;
    }

    if (args.command === 'pricing') {
      const ctx = await loadCliContext(args, { cwd, skipIngestion: true });
      if (args.pricingSubcommand === 'resolve') {
        const rule = resolveModelPricing(args.pricingModel!, ctx.catalog);
        io.stdout(
          formatPricingResolveOutput(args.pricingModel!, rule, args.format),
        );
        return 0;
      }
      io.stdout(formatPricingListOutput(ctx.catalog, args.format));
      return 0;
    }

    const ctx = await loadCliContext(args, { cwd });

    const hasStrictFailure =
      args.strict &&
      (ctx.diagnostics.warnings.length > 0 || ctx.diagnostics.skippedCount > 0);

    if (args.command === 'ingest') {
      const matched = filterUsageRecords(ctx.records, args.filter);
      const summary = summarizeUsage(matched, ctx.catalog);

      let resolvedOutPath: string | undefined;
      if (args.outPath) {
        resolvedOutPath = path.resolve(cwd, args.outPath);
        const priced = matched.map((r) => priceRecord(r, ctx.catalog));
        await fs.mkdir(path.dirname(resolvedOutPath), { recursive: true });
        await fs.writeFile(
          resolvedOutPath,
          `${JSON.stringify(priced, null, 2)}\n`,
          'utf8',
        );
      }

      io.stdout(
        formatIngestOutput(
          ctx.diagnostics,
          summary,
          args.format,
          resolvedOutPath,
        ),
      );

      if (ctx.diagnostics.errors.length > 0 || hasStrictFailure) {
        return 1;
      }
      return 0;
    }

    if (ctx.diagnostics.errors.length > 0) {
      for (const err of ctx.diagnostics.errors) {
        io.stderr(`[${err.code}] ${err.message}`);
      }
      return 1;
    }
    if (hasStrictFailure) {
      io.stderr(
        `Strict mode failed: ${ctx.diagnostics.skippedCount} skipped record(s), ${ctx.diagnostics.warnings.length} warning(s)`,
      );
      return 1;
    }

    if (args.command === 'summary') {
      const summary = summarizeUsage(ctx.records, ctx.catalog, args.filter);
      io.stdout(formatSummaryOutput(summary, args.format));
      if (
        (args.maxCost !== undefined && summary.totalCostUsd > args.maxCost) ||
        (args.maxTokens !== undefined && summary.tokens.total > args.maxTokens)
      ) {
        if (args.maxCost !== undefined && summary.totalCostUsd > args.maxCost) {
          io.stderr(
            `Budget exceeded: total cost $${summary.totalCostUsd.toFixed(6)} exceeds --max-cost $${args.maxCost.toFixed(6)}`,
          );
        }
        if (args.maxTokens !== undefined && summary.tokens.total > args.maxTokens) {
          io.stderr(
            `Token budget exceeded: total tokens ${summary.tokens.total} exceeds --max-tokens ${args.maxTokens}`,
          );
        }
        return 3;
      }
      return 0;
    }

    if (args.command === 'breakdown') {
      const items = breakdownUsage(
        ctx.records,
        ctx.catalog,
        args.by,
        args.filter,
      );
      const summary = summarizeUsage(ctx.records, ctx.catalog, args.filter);
      io.stdout(formatBreakdownOutput(args.by, items, summary, args.format));
      if (
        (args.maxCost !== undefined && summary.totalCostUsd > args.maxCost) ||
        (args.maxTokens !== undefined && summary.tokens.total > args.maxTokens)
      ) {
        if (args.maxCost !== undefined && summary.totalCostUsd > args.maxCost) {
          io.stderr(
            `Budget exceeded: total cost $${summary.totalCostUsd.toFixed(6)} exceeds --max-cost $${args.maxCost.toFixed(6)}`,
          );
        }
        if (args.maxTokens !== undefined && summary.tokens.total > args.maxTokens) {
          io.stderr(
            `Token budget exceeded: total tokens ${summary.tokens.total} exceeds --max-tokens ${args.maxTokens}`,
          );
        }
        return 3;
      }
      return 0;
    }

    if (args.command === 'serve' || args.command === 'ui') {
      const watch = args.watch ?? (args.command === 'ui');
      const srv = await startServer({
        port: args.port,
        host: args.host,
        webDir: args.webDir,
        apiToken: args.apiToken,
        allowRemoteConfig: args.allowRemoteConfig,
        watch,
        sourcesConfigPath: ctx.sourcesConfigPath,
        sourcesBaseDir: ctx.sourcesBaseDir,
        pricingConfigPath: ctx.pricingConfigPath,
        sources: ctx.sources,
        pricingConfig: ctx.pricingConfig,
        activeInputs: ctx.activeInputs,
        inputRecords: ctx.inputRecords,
        initialRecords: ctx.records,
        version: readCliVersion(),
      });

      io.stdout(
        `TokenUse server listening on ${srv.baseUrl} (records: ${ctx.records.length}, webUi: ${srv.webUiAvailable ? 'enabled' : 'api-only'}, watch: ${watch ? 'on' : 'off'})`,
      );
      if (args.open) {
        openBrowserUrl(srv.baseUrl);
      }

      await new Promise<void>((resolve) => {
        const shutdown = (): void => {
          process.off('SIGINT', shutdown);
          process.off('SIGTERM', shutdown);
          process.off('SIGBREAK', shutdown);
          void srv.close().finally(() => resolve());
        };
        process.on('SIGINT', shutdown);
        process.on('SIGTERM', shutdown);
        if (process.platform === 'win32') {
          process.on('SIGBREAK', shutdown);
        }
      });
      return 0;
    }

    return 2;
  } catch (err) {
    if (err instanceof CliConfigExitError) {
      io.stderr(`Error [${err.code}]: ${err.message}`);
      return err.exitCode;
    }
    const message = err instanceof Error ? err.message : String(err);
    io.stderr(`Error: ${message}`);
    return 1;
  }
}

function isMainModule(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    const selfPath = fsSync.realpathSync(fileURLToPath(import.meta.url));
    const argPath = fsSync.realpathSync(path.resolve(entry));
    return process.platform === 'win32'
      ? selfPath.toLowerCase() === argPath.toLowerCase()
      : selfPath === argPath;
  } catch {
    const selfResolved = path.resolve(fileURLToPath(import.meta.url));
    const argResolved = path.resolve(entry);
    return process.platform === 'win32'
      ? selfResolved.toLowerCase() === argResolved.toLowerCase()
      : selfResolved === argResolved;
  }
}

if (isMainModule()) {
  process.stdout.on('error', (err: NodeJS.ErrnoException) => {
    if (err.code === 'EPIPE') {
      process.exit(0);
    }
  });
  void runCli(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
