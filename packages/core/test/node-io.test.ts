import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import {
  mergePricingCatalog,
  summarizeUsage,
  type CustomSourceConfig,
} from '../src/index.js';
import {
  buildDiscoveredSourcesConfig,
  discoverLocalSources,
  ingestApiSource,
  ingestInputs,
  ingestSource,
  loadPricingConfig,
  loadSourcesConfig,
  savePricingConfig,
  saveSourcesConfig,
} from '../src/node/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const fixturesDir = path.resolve(__dirname, '../../../fixtures');

const activeServers: http.Server[] = [];
const tempDirs: string[] = [];

async function startTestServer(
  handler: http.RequestListener,
): Promise<{ baseUrl: string; server: http.Server }> {
  const server = http.createServer(handler);
  activeServers.push(server);
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = server.address();
  if (!addr || typeof addr === 'string') {
    throw new Error('Unexpected server address');
  }
  return { baseUrl: `http://127.0.0.1:${addr.port}`, server };
}

afterEach(async () => {
  while (activeServers.length > 0) {
    const srv = activeServers.pop()!;
    await new Promise<void>((resolve) => srv.close(() => resolve()));
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true });
  }
});

describe('@tokenuse/core/node filesystem & config I/O', () => {
  it('loads fixtures/sources.config.json and ingests all enabled sources including custom format', async () => {
    const sourcesCfg = await loadSourcesConfig(
      path.join(fixturesDir, 'sources.config.json'),
    );
    const pricingCfg = await loadPricingConfig(
      path.join(fixturesDir, 'pricing.config.json'),
    );
    const catalog = mergePricingCatalog(pricingCfg);

    const allRecords = [];
    for (const src of sourcesCfg.sources) {
      const res = await ingestSource(src, { baseDir: fixturesDir });
      expect(res.diagnostics.errors).toHaveLength(0);
      allRecords.push(...res.records);
    }

    // 3 Antigravity + 2 Claude + 4 Codex + 2 Acme custom = 11 records (openai-org-api is disabled)
    expect(allRecords).toHaveLength(11);
    const summary = summarizeUsage(allRecords, catalog);
    expect(summary.distinctSources).toEqual([
      'acme-gateway',
      'antigravity-local',
      'claude-local',
      'codex-local',
    ]);
    // Pricing override for gpt-4o (5/15/2.5) and custom acme-llm-v1 + explicit costOverrideUsd on acme-1
    expect(summary.overrideCount).toBe(1);
    expect(summary.unpricedCount).toBe(0);
  });

  it('saves and reloads sources & pricing configs cleanly', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'tokenuse-cfg-'));
    tempDirs.push(tmpDir);

    const srcPath = path.join(tmpDir, 'nested/sources.config.json');
    const prcPath = path.join(tmpDir, 'nested/pricing.config.json');

    await saveSourcesConfig(srcPath, {
      version: 1,
      sources: [
        {
          id: 'my-csv',
          name: 'My CSV',
          input: { kind: 'file', path: './data.csv', format: 'csv' },
          mapping: { timestamp: 'date', model: 'model', inputTokens: 'in', outputTokens: 'out' },
        },
      ],
    });
    await savePricingConfig(prcPath, {
      version: 1,
      replaceDefaults: false,
      models: [{ id: 'custom-m', inputPer1M: 1, outputPer1M: 2 }],
    });

    const loadedSrc = await loadSourcesConfig(srcPath);
    const loadedPrc = await loadPricingConfig(prcPath);
    expect(loadedSrc.sources[0].id).toBe('my-csv');
    expect(loadedPrc.models[0].id).toBe('custom-m');
  });

  it('ingests explicit paths and reports missing input errors cleanly', async () => {
    const ok = await ingestInputs([
      path.join(fixturesDir, 'import-usage.csv'),
      path.join(fixturesDir, 'import-usage.json'),
    ]);
    expect(ok.diagnostics.errors).toHaveLength(0);
    expect(ok.records).toHaveLength(5);

    const missing = await ingestInputs([
      path.join(fixturesDir, 'does-not-exist.jsonl'),
    ]);
    expect(missing.diagnostics.errors).toHaveLength(1);
    expect(missing.diagnostics.errors[0].code).toBe('ERR_INPUT_NOT_FOUND');
  });
});

describe('@tokenuse/core/node HTTP API ingestion', () => {
  it('supports openai-usage preset with nested bucket flattening, bearer ${ENV_VAR} auth, and cursor pagination', async () => {
    process.env.TEST_OPENAI_TOKEN = 'secret-oa-token';
    const seenAuth: string[] = [];

    const { baseUrl } = await startTestServer((req, res) => {
      seenAuth.push(req.headers.authorization ?? '');
      const u = new URL(req.url ?? '/', 'http://127.0.0.1');
      const cursor = u.searchParams.get('page');

      res.setHeader('Content-Type', 'application/json');
      if (!cursor) {
        res.end(
          JSON.stringify({
            has_more: true,
            next_page: 'cur-2',
            data: [
              {
                start_time: 1772539200,
                project_id: 'proj-1',
                results: [
                  {
                    model: 'gpt-4.1',
                    input_tokens: 2000,
                    output_tokens: 500,
                    input_cached_tokens: 400,
                  },
                ],
              },
            ],
          }),
        );
      } else {
        res.end(
          JSON.stringify({
            has_more: false,
            next_page: null,
            data: [
              {
                start_time: 1772625600,
                project_id: 'proj-2',
                results: [
                  {
                    model: 'o3',
                    input_tokens: 3000,
                    output_tokens: 1000,
                    input_cached_tokens: 0,
                  },
                ],
              },
            ],
          }),
        );
      }
    });

    const cfg: CustomSourceConfig = {
      id: 'oa-api',
      name: 'OpenAI Org API',
      input: {
        kind: 'api',
        url: `${baseUrl}/v1/organization/usage/completions`,
        preset: 'openai-usage',
        auth: { mode: 'bearer', token: '${TEST_OPENAI_TOKEN}' },
        pagination: {
          mode: 'cursor',
          cursorParam: 'page',
          cursorPath: 'next_page',
          hasMorePath: 'has_more',
          maxPages: 10,
        },
      },
      mapping: {
        timestamp: ['start_time', '$parent.start_time'],
      },
    };

    const result = await ingestApiSource(cfg);
    delete process.env.TEST_OPENAI_TOKEN;

    expect(result.diagnostics.errors).toHaveLength(0);
    expect(seenAuth).toEqual([
      'Bearer secret-oa-token',
      'Bearer secret-oa-token',
    ]);
    expect(result.records).toHaveLength(2);
    expect(result.records[0]).toMatchObject({
      model: 'gpt-4.1',
      provider: 'openai',
      project: 'proj-1',
      tokens: {
        input: 2000,
        output: 500,
        cacheRead: 400,
        cacheWrite: 0,
        reasoning: 0,
        total: 2900,
      },
    });
    expect(result.records[1].model).toBe('o3');
  });

  it('supports header auth + next-url pagination, page pagination, and offset pagination with maxPages guard', async () => {
    // 1. next-url + header auth
    const srv1 = await startTestServer((req, res) => {
      if (req.headers['x-api-key'] !== 'hdr-key') {
        res.statusCode = 401;
        res.end('unauthorized');
        return;
      }
      const u = new URL(req.url ?? '/', 'http://127.0.0.1');
      const p = u.searchParams.get('p');
      res.setHeader('Content-Type', 'application/json');
      if (!p) {
        res.end(
          JSON.stringify({
            items: [{ ts: '2026-03-01T00:00:00Z', m: 'gpt-4o', in: 10, out: 5 }],
            links: { next: '/usage?p=2' },
          }),
        );
      } else {
        res.end(
          JSON.stringify({
            items: [{ ts: '2026-03-01T01:00:00Z', m: 'gpt-4o', in: 20, out: 10 }],
            links: { next: null },
          }),
        );
      }
    });

    const nextUrlRes = await ingestApiSource({
      id: 'next-url-src',
      name: 'Next URL Source',
      input: {
        kind: 'api',
        url: `${srv1.baseUrl}/usage`,
        auth: { mode: 'header', headerName: 'X-Api-Key', token: 'hdr-key' },
        pagination: { mode: 'next-url', nextUrlPath: 'links.next', maxPages: 5 },
      },
      extract: { recordsPath: 'items' },
      mapping: {
        timestamp: 'ts',
        model: 'm',
        inputTokens: 'in',
        outputTokens: 'out',
      },
    });
    expect(nextUrlRes.diagnostics.errors).toHaveLength(0);
    expect(nextUrlRes.records).toHaveLength(2);

    // 2. query auth + page pagination + maxPages cap
    const srv2 = await startTestServer((req, res) => {
      const u = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (u.searchParams.get('api_key') !== 'q-secret') {
        res.statusCode = 403;
        res.end('forbidden');
        return;
      }
      const page = Number(u.searchParams.get('page') ?? '1');
      res.setHeader('Content-Type', 'application/json');
      res.end(
        JSON.stringify({
          records: [
            {
              ts: `2026-03-0${page}T00:00:00Z`,
              m: 'gpt-4o-mini',
              in: page * 100,
              out: 10,
            },
          ],
          has_more: true, // Always true -> bounded by maxPages: 3!
        }),
      );
    });

    const pageRes = await ingestApiSource({
      id: 'page-src',
      name: 'Page Source',
      input: {
        kind: 'api',
        url: `${srv2.baseUrl}/records`,
        auth: { mode: 'query', paramName: 'api_key', token: 'q-secret' },
        pagination: {
          mode: 'page',
          pageParam: 'page',
          limitParam: 'limit',
          limit: 1,
          hasMorePath: 'has_more',
          maxPages: 3,
        },
      },
      extract: { recordsPath: 'records' },
      mapping: {
        timestamp: 'ts',
        model: 'm',
        inputTokens: 'in',
        outputTokens: 'out',
      },
    });
    expect(pageRes.records).toHaveLength(3);

    // 3. offset pagination
    const srv3 = await startTestServer((req, res) => {
      const u = new URL(req.url ?? '/', 'http://127.0.0.1');
      const offset = Number(u.searchParams.get('offset') ?? '0');
      const all = [
        { ts: '2026-03-01T00:00:00Z', m: 'gpt-4o', in: 10, out: 1 },
        { ts: '2026-03-02T00:00:00Z', m: 'gpt-4o', in: 20, out: 2 },
        { ts: '2026-03-03T00:00:00Z', m: 'gpt-4o', in: 30, out: 3 },
      ];
      const slice = all.slice(offset, offset + 2);
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ data: slice, total: 3 }));
    });

    const offsetRes = await ingestApiSource({
      id: 'offset-src',
      name: 'Offset Source',
      input: {
        kind: 'api',
        url: `${srv3.baseUrl}/offset`,
        pagination: {
          mode: 'offset',
          offsetParam: 'offset',
          limitParam: 'limit',
          limit: 2,
          totalPath: 'total',
        },
      },
      extract: { recordsPath: 'data' },
      mapping: {
        timestamp: 'ts',
        model: 'm',
        inputTokens: 'in',
        outputTokens: 'out',
      },
    });
    expect(offsetRes.records).toHaveLength(3);
  });

  it('fails clearly with ERR_MISSING_ENV_VAR when required env var is unset', async () => {
    delete process.env.UNSET_API_KEY_FOR_TEST;
    const res = await ingestApiSource({
      id: 'missing-env',
      name: 'Missing Env',
      input: {
        kind: 'api',
        url: 'https://example.invalid/usage',
        auth: { mode: 'bearer', token: '${UNSET_API_KEY_FOR_TEST}' },
      },
      mapping: { timestamp: 'ts' },
    });
    expect(res.diagnostics.errors).toHaveLength(1);
    expect(res.diagnostics.errors[0].code).toBe('ERR_MISSING_ENV_VAR');
  });

  it('prunes directory glob walks for Antigravity transcripts and discovers local AI sources', async () => {
    const homeDir = await fs.mkdtemp(path.join(os.tmpdir(), 'tokenuse-discover-'));
    tempDirs.push(homeDir);

    const agConvDir = path.join(
      homeDir,
      '.gemini',
      'antigravity',
      'brain',
      '11111111-2222-3333-4444-555555555555',
    );
    const agLogsDir = path.join(agConvDir, '.system_generated', 'logs');
    const agScratchDir = path.join(agConvDir, 'scratch', 'nested');
    await fs.mkdir(agLogsDir, { recursive: true });
    await fs.mkdir(agScratchDir, { recursive: true });

    await fs.writeFile(
      path.join(agLogsDir, 'transcript.jsonl'),
      [
        JSON.stringify({
          step_index: 0,
          type: 'USER_INPUT',
          created_at: '2026-12-15T12:00:00Z',
          content: 'hi',
        }),
        JSON.stringify({
          step_index: 1,
          type: 'PLANNER_RESPONSE',
          created_at: '2026-12-15T12:00:02Z',
          model: 'gemini-4-neon-high',
          input_tokens: 1200,
          output_tokens: 300,
          cache_read_tokens: 400,
        }),
      ].join('\n'),
      'utf8',
    );
    // Should be ignored by pattern */.system_generated/logs/transcript.jsonl
    await fs.writeFile(
      path.join(agLogsDir, 'transcript_full.jsonl'),
      '{"step_index":99,"type":"PLANNER_RESPONSE","created_at":"2026-12-15T12:00:02Z","model":"ignored","input_tokens":1,"output_tokens":1}\n',
      'utf8',
    );
    await fs.writeFile(
      path.join(agScratchDir, 'transcript.jsonl'),
      '{"step_index":88,"type":"PLANNER_RESPONSE","created_at":"2026-12-15T12:00:02Z","model":"ignored-scratch","input_tokens":1,"output_tokens":1}\n',
      'utf8',
    );

    const ideLogsDir = path.join(
      homeDir,
      '.gemini',
      'antigravity-ide',
      'brain',
      'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
      '.system_generated',
      'logs',
    );
    await fs.mkdir(ideLogsDir, { recursive: true });
    await fs.writeFile(
      path.join(ideLogsDir, 'transcript.jsonl'),
      JSON.stringify({
        step_index: 1,
        type: 'PLANNER_RESPONSE',
        created_at: '2026-12-15T12:01:00Z',
        model: 'gemini-4-hydrogen-high',
        input_tokens: 500,
        output_tokens: 50,
      }),
      'utf8',
    );

    const claudeDir = path.join(homeDir, '.claude', 'projects', 'demo');
    await fs.mkdir(claudeDir, { recursive: true });
    await fs.writeFile(
      path.join(claudeDir, 'sess-1.jsonl'),
      JSON.stringify({
        type: 'assistant',
        timestamp: '2026-12-15T12:02:00Z',
        message: {
          id: 'msg-1',
          model: 'claude-sonnet-4-20250514',
          usage: { input_tokens: 100, output_tokens: 25 },
        },
      }),
      'utf8',
    );

    const codexDir = path.join(homeDir, '.codex', 'sessions', '2026', '12');
    await fs.mkdir(codexDir, { recursive: true });
    await fs.writeFile(
      path.join(codexDir, 'rollout-1.jsonl'),
      JSON.stringify({
        type: 'event_msg',
        timestamp: '2026-12-15T12:03:00Z',
        payload: {
          type: 'token_count',
          model: 'gpt-5',
          info: {
            last_token_usage: { input_tokens: 80, output_tokens: 20, total_tokens: 100 },
          },
        },
      }),
      'utf8',
    );

    const discovered = await discoverLocalSources({ homeDir });
    const ids = discovered.map((d) => d.source.id);
    expect(ids).toEqual(['antigravity-app', 'antigravity-ide', 'claude-code', 'codex-cli']);
    expect(discovered.every((d) => d.exists && d.fileCount === 1)).toBe(true);

    const agSource = discovered.find((d) => d.source.id === 'antigravity-app')!.source;
    // Resolve using explicit homeDir path for ingestSource test
    const agIngestRes = await ingestSource({
      ...agSource,
      input: {
        ...agSource.input,
        kind: 'directory',
        path: path.join(homeDir, '.gemini', 'antigravity', 'brain'),
        pattern: '*/.system_generated/logs/transcript.jsonl',
        recursive: true,
        format: 'antigravity',
      },
    });
    expect(agIngestRes.diagnostics.errors).toHaveLength(0);
    expect(agIngestRes.diagnostics.warnings).toHaveLength(0);
    expect(agIngestRes.records).toHaveLength(1);
    expect(agIngestRes.records[0].model).toBe('gemini-4-neon-high');
    expect(agIngestRes.records[0].sessionId).toBe(
      '11111111-2222-3333-4444-555555555555',
    );

    const cfg = buildDiscoveredSourcesConfig(discovered);
    expect(cfg.version).toBe(1);
    expect(cfg.sources).toHaveLength(4);

    // Hermes Agent discovery & includeMissing: true
    const hermesDir = path.join(homeDir, '.hermes', 'sessions');
    await fs.mkdir(hermesDir, { recursive: true });
    await fs.writeFile(
      path.join(hermesDir, 'sess-1.jsonl'),
      JSON.stringify({
        timestamp: '2026-12-15T12:04:00Z',
        model: 'gpt-4o',
        usage: { prompt_tokens: 200, completion_tokens: 50 },
      }),
      'utf8',
    );

    const withHermes = await discoverLocalSources({ homeDir, includeMissing: true });
    const hermesEntry = withHermes.find((d) => d.source.id === 'hermes-agent');
    expect(hermesEntry).toBeDefined();
    expect(hermesEntry?.exists).toBe(true);
    expect(hermesEntry?.fileCount).toBe(1);
    expect(withHermes.some((d) => d.source.id === 'gemini-cli' && !d.exists)).toBe(true);
  });
});
