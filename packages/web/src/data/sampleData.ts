import {
  deduplicateUsageRecords,
  parseUsageContent,
  parseWithSourceConfig,
  type CustomSourceConfig,
  type PricingConfigFile,
  type UsageRecord,
} from '@tokenuse/core';

const SAMPLE_ANTIGRAVITY = JSON.stringify({
  sessions: [
    {
      sessionId: 'ag-sess-001',
      workspace: 'tokenuse-core',
      model: 'gemini-2.5-pro',
      events: [
        {
          eventId: 'ag-evt-1',
          timestamp: '2026-03-01T09:15:00.000Z',
          usageMetadata: {
            promptTokenCount: 12000,
            candidatesTokenCount: 1500,
            cachedContentTokenCount: 4000,
            thoughtsTokenCount: 500,
            totalTokenCount: 14000,
          },
        },
        {
          eventId: 'ag-evt-2',
          timestamp: '2026-03-01T09:20:00.000Z',
          model: 'gemini-2.5-flash',
          usageMetadata: {
            promptTokenCount: 8000,
            candidatesTokenCount: 1000,
            cachedContentTokenCount: 2000,
            thoughtsTokenCount: 0,
            totalTokenCount: 9000,
          },
        },
      ],
    },
    {
      sessionId: 'ag-sess-002',
      workspace: 'web-dashboard',
      model: 'gemini-2.5-pro',
      timestamp: '2026-03-02T14:30:00.000Z',
      usageMetadata: {
        promptTokenCount: 5000,
        candidatesTokenCount: 800,
        cachedContentTokenCount: 0,
        thoughtsTokenCount: 200,
        totalTokenCount: 6000,
      },
    },
  ],
});

const SAMPLE_CLAUDE = [
  '{"type":"assistant","uuid":"cl-msg-1","timestamp":"2026-03-01T10:01:15.000Z","sessionId":"cl-sess-101","cwd":"tokenuse","message":{"id":"msg_01","model":"claude-sonnet-4-20250514","role":"assistant","usage":{"input_tokens":3500,"cache_creation_input_tokens":2000,"cache_read_input_tokens":10000,"output_tokens":1200}}}',
  '{"type":"assistant","uuid":"cl-msg-2","timestamp":"2026-03-02T11:05:30.000Z","sessionId":"cl-sess-101","cwd":"tokenuse","message":{"id":"msg_02","model":"claude-3-5-haiku-20241022","role":"assistant","usage":{"input_tokens":4000,"cache_creation_input_tokens":0,"cache_read_input_tokens":6000,"output_tokens":900,"thinking_tokens":300}}}',
].join('\n');

const SAMPLE_CODEX = [
  '{"type":"session_meta","timestamp":"2026-03-01T12:00:00.000Z","payload":{"id":"cx-sess-201","cwd":"tokenuse","model":"gpt-5"}}',
  '{"type":"event_msg","id":"cx-evt-1","timestamp":"2026-03-01T12:01:00.000Z","payload":{"type":"token_count","info":{"last_token_usage":{"input_tokens":6000,"input_tokens_details":{"cached_tokens":2000},"output_tokens":1400,"output_tokens_details":{"reasoning_tokens":400},"total_tokens":7400}}}}',
  '{"type":"response.completed","id":"cx-resp-1","timestamp":"2026-03-03T08:30:00.000Z","session_id":"cx-sess-202","cwd":"tokenuse","response":{"model":"o4-mini","usage":{"input_tokens":3000,"input_tokens_details":{"cached_tokens":1000},"output_tokens":900,"output_tokens_details":{"reasoning_tokens":300},"total_tokens":3900}}}',
].join('\n');

const SAMPLE_ACME_JSONL = [
  '{"evt":"acme-1","ts_epoch":1772539200,"model_slug":"acme-llm-v1","org_team":"platform","metrics":{"prompt":10000,"completion":2500,"cached":2000},"billing":{"usd_total":0.045}}',
  '{"evt":"acme-2","ts_epoch":1772625600,"model_slug":"gpt-4o","org_team":"platform","metrics":{"prompt":4000,"completion":1000,"cached":1000}}',
].join('\n');

export const SAMPLE_CUSTOM_SOURCES: CustomSourceConfig[] = [
  {
    id: 'antigravity-local',
    name: 'Antigravity Sessions',
    enabled: true,
    sourceType: 'antigravity',
    provider: 'google',
    input: { kind: 'file', path: 'antigravity-sessions.json', format: 'auto' },
    mapping: { timestamp: 'timestamp' },
  },
  {
    id: 'claude-local',
    name: 'Claude Code Logs',
    enabled: true,
    sourceType: 'claude',
    provider: 'anthropic',
    input: { kind: 'file', path: 'claude-session.jsonl', format: 'jsonl' },
    mapping: { timestamp: 'timestamp' },
  },
  {
    id: 'codex-local',
    name: 'Codex CLI Logs',
    enabled: true,
    sourceType: 'codex',
    provider: 'openai',
    input: { kind: 'file', path: 'codex-session.jsonl', format: 'jsonl' },
    mapping: { timestamp: 'timestamp' },
  },
  {
    id: 'acme-gateway',
    name: 'Acme Custom LLM Gateway',
    enabled: true,
    sourceType: 'custom',
    provider: 'acme',
    input: { kind: 'file', path: 'custom-acme-billing.jsonl', format: 'jsonl' },
    mapping: {
      recordId: 'evt',
      timestamp: 'ts_epoch',
      timestampFormat: 'unix-s',
      model: 'model_slug',
      project: 'org_team',
      inputTokens: 'metrics.prompt',
      outputTokens: 'metrics.completion',
      cacheReadTokens: 'metrics.cached',
      costUsd: 'billing.usd_total',
      inputIncludesCacheRead: true,
    },
  },
];

export const SAMPLE_PRICING_CONFIG: PricingConfigFile = {
  version: 1,
  replaceDefaults: false,
  models: [
    {
      id: 'acme-llm-v1',
      provider: 'acme',
      inputPer1M: 2,
      outputPer1M: 8,
      cacheReadPer1M: 0.5,
      notes: 'Internal Acme custom model rate',
    },
  ],
};

export function createSampleDataset(): {
  records: UsageRecord[];
  sources: CustomSourceConfig[];
  pricing: PricingConfigFile;
} {
  const ag = parseUsageContent(SAMPLE_ANTIGRAVITY, {
    format: 'antigravity',
    sourceId: 'antigravity-local',
  });
  const cl = parseUsageContent(SAMPLE_CLAUDE, {
    format: 'claude',
    sourceId: 'claude-local',
  });
  const cx = parseUsageContent(SAMPLE_CODEX, {
    format: 'codex',
    sourceId: 'codex-local',
  });
  const acme = parseWithSourceConfig(SAMPLE_ACME_JSONL, SAMPLE_CUSTOM_SOURCES[3]);

  const deduped = deduplicateUsageRecords([
    ...ag.records,
    ...cl.records,
    ...cx.records,
    ...acme.records,
  ]);

  return {
    records: deduped.records,
    sources: SAMPLE_CUSTOM_SOURCES,
    pricing: SAMPLE_PRICING_CONFIG,
  };
}
