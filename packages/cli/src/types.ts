import type http from 'node:http';
import type {
  BreakdownBy,
  BuiltinFormat,
  CustomSourceConfig,
  IngestionDiagnostic,
  PricingCatalog,
  PricingConfigFile,
  SourcesConfigFile,
  UsageFilter,
  UsageRecord,
  UsageSummary,
} from '@tokenuse/core';

export type CliCommand =
  | 'summary'
  | 'breakdown'
  | 'ingest'
  | 'sources'
  | 'pricing'
  | 'init'
  | 'serve'
  | 'ui';

export type OutputFormat = 'table' | 'json' | 'csv';

export type SourcesSubcommand = 'list' | 'validate' | 'discover';
export type PricingSubcommand = 'list' | 'resolve';

export interface ParsedCliArgs {
  command?: CliCommand;
  sourcesSubcommand?: SourcesSubcommand;
  pricingSubcommand?: PricingSubcommand;
  pricingModel?: string;
  configPath?: string;
  sourcesPath?: string;
  pricingPath?: string;
  inputs: string[];
  format: OutputFormat;
  by: BreakdownBy;
  outPath?: string;
  strict: boolean;
  help: boolean;
  version: boolean;
  filter: UsageFilter;
  port?: number;
  host?: string;
  webDir?: string;
  apiToken?: string;
  allowRemoteConfig: boolean;
  open: boolean;
  watch?: boolean;
  force: boolean;
  maxCost?: number;
  maxTokens?: number;
}

export interface CliIo {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
  cwd?: string;
}

export interface LoadedContext {
  sourcesConfigPath?: string;
  sourcesBaseDir: string;
  pricingConfigPath?: string;
  sources: CustomSourceConfig[];
  pricingConfig?: PricingConfigFile;
  catalog: PricingCatalog;
  activeInputs: string[];
  inputRecords: UsageRecord[];
  records: UsageRecord[];
  diagnostics: IngestionDiagnostic;
}

export interface ServerOptions {
  port?: number;
  host?: string;
  webDir?: string;
  apiToken?: string;
  allowRemoteConfig?: boolean;
  watch?: boolean;
  sourcesConfigPath?: string;
  sourcesBaseDir?: string;
  pricingConfigPath?: string;
  sources?: CustomSourceConfig[];
  pricingConfig?: PricingConfigFile;
  activeInputs?: string[];
  inputRecords?: UsageRecord[];
  initialRecords?: UsageRecord[];
  version?: string;
  fetchImpl?: typeof fetch;
}

export interface TokenUseServer {
  server: http.Server;
  host: string;
  port: number;
  baseUrl: string;
  webUiAvailable: boolean;
  webDistDir?: string;
  close: () => Promise<void>;
  refresh: () => Promise<{
    refreshedAt: string;
    summary: UsageSummary;
    diagnostics: IngestionDiagnostic;
  }>;
  getState: () => {
    recordCount: number;
    sources: CustomSourceConfig[];
    pricingConfig?: PricingConfigFile;
    sourcesConfigPath?: string;
    pricingConfigPath?: string;
    activeInputs: string[];
  };
}

export interface IngestApiRequestBody {
  format?: BuiltinFormat;
  content?: unknown;
  sourceId?: string;
  filePath?: string;
  sourceConfig?: CustomSourceConfig;
  replace?: boolean;
}

export type ValidatedSourcesConfig = SourcesConfigFile;
