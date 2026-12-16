import fs from 'node:fs';
import type { BreakdownBy } from '@tokenuse/core';
import type {
  CliCommand,
  OutputFormat,
  ParsedCliArgs,
  PricingSubcommand,
  SourcesSubcommand,
} from './types.js';

const VALID_COMMANDS = new Set<CliCommand>([
  'summary',
  'breakdown',
  'ingest',
  'sources',
  'pricing',
  'init',
  'serve',
  'ui',
]);

const VALID_FORMATS = new Set<OutputFormat>(['table', 'json', 'csv']);

const VALID_BREAKDOWN_BY = new Set<BreakdownBy>([
  'model',
  'source',
  'provider',
  'day',
  'week',
  'month',
  'account',
  'project',
]);

export class CliArgError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CliArgError';
  }
}

function splitCommaValues(raw: string): string[] {
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

function splitInputValues(raw: string): string[] {
  if (!raw.includes(',')) {
    const trimmed = raw.trim();
    return trimmed ? [trimmed] : [];
  }
  // If the literal path exists on disk (rare filename with comma), keep it intact
  if (fs.existsSync(raw.trim())) {
    return [raw.trim()];
  }
  return splitCommaValues(raw);
}

function takeValue(
  argv: string[],
  index: number,
  flag: string,
  inlineValue?: string,
): { value: string; nextIndex: number } {
  if (inlineValue !== undefined) {
    if (inlineValue.length === 0) {
      throw new CliArgError(`Flag ${flag} requires a non-empty value`);
    }
    return { value: inlineValue, nextIndex: index };
  }
  const next = argv[index + 1];
  if (next === undefined || next.startsWith('-')) {
    throw new CliArgError(`Flag ${flag} requires a value`);
  }
  return { value: next, nextIndex: index + 1 };
}

export function parseCliArgs(argv: string[]): ParsedCliArgs {
  const parsed: ParsedCliArgs = {
    inputs: [],
    format: 'table',
    by: 'model',
    strict: false,
    help: false,
    version: false,
    filter: {},
    allowRemoteConfig: false,
    open: false,
    force: false,
  };

  const positionals: string[] = [];

  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];

    if (token === '--') {
      for (let j = i + 1; j < argv.length; j++) {
        positionals.push(argv[j]);
      }
      break;
    }

    if (token === '--help' || token === '-h') {
      parsed.help = true;
      continue;
    }

    if (token === '--version' || token === '-v') {
      parsed.version = true;
      continue;
    }

    if (token === '--strict') {
      parsed.strict = true;
      continue;
    }

    if (token === '--allow-remote-config') {
      parsed.allowRemoteConfig = true;
      continue;
    }

    if (token === '--open') {
      parsed.open = true;
      continue;
    }

    if (token === '--watch') {
      parsed.watch = true;
      continue;
    }

    if (token === '--no-watch') {
      parsed.watch = false;
      continue;
    }

    if (token === '--force') {
      parsed.force = true;
      continue;
    }

    if (!token.startsWith('-')) {
      positionals.push(token);
      continue;
    }

    const eqIdx = token.indexOf('=');
    const flag = eqIdx === -1 ? token : token.slice(0, eqIdx);
    const inlineValue = eqIdx === -1 ? undefined : token.slice(eqIdx + 1);

    switch (flag) {
      case '--config': {
        const res = takeValue(argv, i, flag, inlineValue);
        parsed.configPath = res.value;
        i = res.nextIndex;
        break;
      }
      case '--sources': {
        const res = takeValue(argv, i, flag, inlineValue);
        parsed.sourcesPath = res.value;
        i = res.nextIndex;
        break;
      }
      case '--pricing': {
        const res = takeValue(argv, i, flag, inlineValue);
        parsed.pricingPath = res.value;
        i = res.nextIndex;
        break;
      }
      case '--input': {
        const res = takeValue(argv, i, flag, inlineValue);
        parsed.inputs.push(...splitInputValues(res.value));
        i = res.nextIndex;
        break;
      }
      case '--from': {
        const res = takeValue(argv, i, flag, inlineValue);
        parsed.filter.from = res.value;
        i = res.nextIndex;
        break;
      }
      case '--to': {
        const res = takeValue(argv, i, flag, inlineValue);
        parsed.filter.to = res.value;
        i = res.nextIndex;
        break;
      }
      case '--source': {
        const res = takeValue(argv, i, flag, inlineValue);
        parsed.filter.sources = [
          ...(parsed.filter.sources ?? []),
          ...splitCommaValues(res.value),
        ];
        i = res.nextIndex;
        break;
      }
      case '--provider': {
        const res = takeValue(argv, i, flag, inlineValue);
        parsed.filter.providers = [
          ...(parsed.filter.providers ?? []),
          ...splitCommaValues(res.value),
        ];
        i = res.nextIndex;
        break;
      }
      case '--model': {
        const res = takeValue(argv, i, flag, inlineValue);
        parsed.filter.models = [
          ...(parsed.filter.models ?? []),
          ...splitCommaValues(res.value),
        ];
        i = res.nextIndex;
        break;
      }
      case '--search': {
        const res = takeValue(argv, i, flag, inlineValue);
        parsed.filter.search = res.value;
        i = res.nextIndex;
        break;
      }
      case '--format': {
        const res = takeValue(argv, i, flag, inlineValue);
        if (!VALID_FORMATS.has(res.value as OutputFormat)) {
          throw new CliArgError(
            `Invalid --format "${res.value}". Expected one of: table, json, csv`,
          );
        }
        parsed.format = res.value as OutputFormat;
        i = res.nextIndex;
        break;
      }
      case '--by': {
        const res = takeValue(argv, i, flag, inlineValue);
        if (!VALID_BREAKDOWN_BY.has(res.value as BreakdownBy)) {
          throw new CliArgError(
            `Invalid --by "${res.value}". Expected one of: model, source, provider, day, week, month, account, project`,
          );
        }
        parsed.by = res.value as BreakdownBy;
        i = res.nextIndex;
        break;
      }
      case '--out': {
        const res = takeValue(argv, i, flag, inlineValue);
        parsed.outPath = res.value;
        i = res.nextIndex;
        break;
      }
      case '--port': {
        const res = takeValue(argv, i, flag, inlineValue);
        if (!/^\d+$/.test(res.value)) {
          throw new CliArgError(`Invalid --port "${res.value}". Expected integer 0-65535`);
        }
        const portNum = Number(res.value);
        if (!Number.isInteger(portNum) || portNum < 0 || portNum > 65535) {
          throw new CliArgError(`Invalid --port "${res.value}". Expected integer 0-65535`);
        }
        parsed.port = portNum;
        i = res.nextIndex;
        break;
      }
      case '--host': {
        const res = takeValue(argv, i, flag, inlineValue);
        parsed.host = res.value;
        i = res.nextIndex;
        break;
      }
      case '--web-dir': {
        const res = takeValue(argv, i, flag, inlineValue);
        parsed.webDir = res.value;
        i = res.nextIndex;
        break;
      }
      case '--api-token': {
        const res = takeValue(argv, i, flag, inlineValue);
        parsed.apiToken = res.value;
        i = res.nextIndex;
        break;
      }
      case '--max-cost': {
        const res = takeValue(argv, i, flag, inlineValue);
        const val = Number(res.value);
        if (!Number.isFinite(val) || val < 0) {
          throw new CliArgError(
            `Invalid --max-cost "${res.value}". Expected a non-negative finite number`,
          );
        }
        parsed.maxCost = val;
        i = res.nextIndex;
        break;
      }
      case '--max-tokens': {
        const res = takeValue(argv, i, flag, inlineValue);
        if (!/^\d+$/.test(res.value)) {
          throw new CliArgError(
            `Invalid --max-tokens "${res.value}". Expected a non-negative integer`,
          );
        }
        const val = Number(res.value);
        if (!Number.isSafeInteger(val) || val < 0) {
          throw new CliArgError(
            `Invalid --max-tokens "${res.value}". Expected a non-negative integer`,
          );
        }
        parsed.maxTokens = val;
        i = res.nextIndex;
        break;
      }
      default:
        throw new CliArgError(`Unknown flag: ${flag}`);
    }
  }

  if (parsed.help || parsed.version) {
    if (positionals.length > 0 && VALID_COMMANDS.has(positionals[0] as CliCommand)) {
      parsed.command = positionals[0] as CliCommand;
    }
    return parsed;
  }

  if (positionals.length === 0) {
    return parsed;
  }

  const cmd = positionals[0];
  if (!VALID_COMMANDS.has(cmd as CliCommand)) {
    throw new CliArgError(`Unknown command: ${cmd}`);
  }
  parsed.command = cmd as CliCommand;
  const rest = positionals.slice(1);

  if (cmd === 'sources') {
    if (rest.length === 0) {
      parsed.sourcesSubcommand = 'list';
    } else if (
      rest.length === 1 &&
      (rest[0] === 'list' || rest[0] === 'validate' || rest[0] === 'discover')
    ) {
      parsed.sourcesSubcommand = rest[0] as SourcesSubcommand;
    } else {
      throw new CliArgError(
        `Invalid arguments for "sources": ${rest.join(' ')}. Expected "list", "validate", or "discover".`,
      );
    }
  } else if (cmd === 'pricing') {
    if (rest.length === 0) {
      parsed.pricingSubcommand = 'list';
    } else if (rest[0] === 'list' && rest.length === 1) {
      parsed.pricingSubcommand = 'list';
    } else if (rest[0] === 'resolve') {
      if (rest.length !== 2 || !rest[1].trim()) {
        throw new CliArgError('Command "pricing resolve" requires <model> argument.');
      }
      parsed.pricingSubcommand = 'resolve';
      parsed.pricingModel = rest[1].trim();
    } else {
      throw new CliArgError(
        `Invalid arguments for "pricing": ${rest.join(' ')}. Expected "list" or "resolve <model>".`,
      );
    }
  } else if (rest.length > 0) {
    throw new CliArgError(
      `Unexpected positional argument(s) for "${cmd}": ${rest.join(' ')}`,
    );
  }

  return parsed;
}

export function formatHelpText(): string {
  return [
    'TokenUse CLI — Vendor-agnostic token usage & approximate cost inspector',
    '',
    'Usage:',
    '  tokenuse <command> [options]',
    '',
    'Commands:',
    '  summary                  Print overall KPI summary',
    '  breakdown                Print grouped usage & cost breakdown',
    '  ingest                   Parse and validate inputs/sources and report diagnostics',
    '  sources [list|validate|discover]  List, validate, or discover local AI sources',
    '  pricing [list|resolve]            List effective pricing catalog or resolve a model',
    '  init                     Discover local sources and scaffold config files',
    '  serve (alias: ui)        Start HTTP API and standalone Web UI server',
    '',
    'Options:',
    '  --config <path>          Unified tokenuse.config.json path',
    '  --sources <path>         Custom sources.config.json path',
    '  --pricing <path>         Custom pricing.config.json path',
    '  --input <path>           File or directory to ingest (repeatable or comma-separated)',
    '  --from <date>            Filter start date/timestamp (inclusive, UTC)',
    '  --to <date>              Filter end date/timestamp (inclusive, UTC)',
    '  --source <id[,id]>       Filter by sourceId (repeatable or comma-separated)',
    '  --provider <name[,name]> Filter by provider (repeatable or comma-separated)',
    '  --model <name[,name]>    Filter by model or glob (repeatable or comma-separated)',
    '  --search <text>          Case-insensitive substring search across record fields',
    '  --by <dimension>         Breakdown by: model|source|provider|day|week|month|account|project',
    '  --format <fmt>           Output format: table|json|csv (default: table)',
    '  --out <file>             Write output file or target directory (for init)',
    '  --strict                 Fail on skipped/malformed records or missing source paths/env',
    '  --max-cost <usd>         Exit with code 3 if total cost exceeds threshold (summary/breakdown)',
    '  --max-tokens <num>       Exit with code 3 if total tokens exceed threshold (summary/breakdown)',
    '  --force                  Overwrite existing config files in "init"',
    '  --port <num>             Server listen port (default: PORT || 4173)',
    '  --host <addr>            Server bind host (default: HOST || 127.0.0.1)',
    '  --web-dir <path>         Override static web bundle directory',
    '  --open                   Open the Web UI in your default browser on serve/ui',
    '  --watch / --no-watch     Watch local sources for live UI updates (default on for "ui")',
    '  --api-token <token>      Require Bearer token for mutating API routes',
    '  --allow-remote-config    Allow local/env source configs on non-loopback hosts',
    '  -h, --help               Show this help message',
    '  -v, --version            Print version',
  ].join('\n');
}
