import type { BuiltinFormat, CustomSourceConfig, SourceType } from './types.js';

export interface AgenticAppPreset {
  id: string;
  name: string;
  sourceType: SourceType;
  provider?: string;
  relSegments: string[];
  portablePath: string;
  pattern: string;
  format: BuiltinFormat;
  timestampField: string;
  source: CustomSourceConfig;
}

interface PresetSeed {
  id: string;
  name: string;
  sourceType: SourceType;
  provider?: string;
  relSegments: string[];
  portablePath: string;
  pattern: string;
  format: BuiltinFormat;
  timestampField: string;
}

const PRESET_SEEDS: PresetSeed[] = [
  {
    id: 'antigravity-app',
    name: 'Antigravity App',
    sourceType: 'antigravity',
    relSegments: ['.gemini', 'antigravity', 'brain'],
    portablePath: '~/.gemini/antigravity/brain',
    pattern: '*/.system_generated/logs/transcript.jsonl',
    format: 'antigravity',
    timestampField: 'created_at',
  },
  {
    id: 'antigravity-ide',
    name: 'Antigravity IDE',
    sourceType: 'antigravity',
    relSegments: ['.gemini', 'antigravity-ide', 'brain'],
    portablePath: '~/.gemini/antigravity-ide/brain',
    pattern: '*/.system_generated/logs/transcript.jsonl',
    format: 'antigravity',
    timestampField: 'created_at',
  },
  {
    id: 'antigravity-cli',
    name: 'Antigravity CLI',
    sourceType: 'antigravity',
    relSegments: ['.gemini', 'antigravity-cli', 'brain'],
    portablePath: '~/.gemini/antigravity-cli/brain',
    pattern: '*/.system_generated/logs/transcript.jsonl',
    format: 'antigravity',
    timestampField: 'created_at',
  },
  {
    id: 'claude-code',
    name: 'Claude Code',
    sourceType: 'claude',
    relSegments: ['.claude', 'projects'],
    portablePath: '~/.claude/projects',
    pattern: '**/*.jsonl',
    format: 'claude',
    timestampField: 'timestamp',
  },
  {
    id: 'codex-cli',
    name: 'Codex CLI',
    sourceType: 'codex',
    provider: 'openai',
    relSegments: ['.codex', 'sessions'],
    portablePath: '~/.codex/sessions',
    pattern: '**/*.jsonl',
    format: 'codex',
    timestampField: 'timestamp',
  },
  {
    id: 'hermes-agent',
    name: 'Hermes Agent',
    sourceType: 'hermes',
    relSegments: ['.hermes', 'sessions'],
    portablePath: '~/.hermes/sessions',
    pattern: '**/*.json*',
    format: 'hermes',
    timestampField: 'timestamp',
  },
  {
    id: 'gemini-cli',
    name: 'Gemini CLI',
    sourceType: 'custom',
    provider: 'google',
    relSegments: ['.gemini', 'tmp'],
    portablePath: '~/.gemini/tmp',
    pattern: '**/chats/*.json',
    format: 'json',
    timestampField: 'timestamp',
  },
];

export const BUILTIN_AGENTIC_APPS: readonly AgenticAppPreset[] = PRESET_SEEDS.map(
  (seed) => ({
    ...seed,
    source: {
      id: seed.id,
      name: seed.name,
      enabled: true,
      sourceType: seed.sourceType,
      ...(seed.provider ? { provider: seed.provider } : {}),
      input: {
        kind: 'directory',
        path: seed.portablePath,
        pattern: seed.pattern,
        recursive: true,
        format: seed.format,
      },
      mapping: {
        timestamp: seed.timestampField,
      },
    },
  }),
);
