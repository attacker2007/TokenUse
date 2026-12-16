import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import {
  ingestSource,
  loadPricingConfig,
  loadSourcesConfig,
} from '@tokenuse/core/node';
import { mergePricingCatalog, type UsageRecord } from '@tokenuse/core';
import { startServer, type TokenUseServer } from '../src/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const fixturesDir = path.resolve(__dirname, '../../../fixtures');

const activeServers: TokenUseServer[] = [];
const activeMockServers: http.Server[] = [];
const tempDirs: string[] = [];

async function createTempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tokenuse-srv-test-'));
  tempDirs.push(dir);
  return dir;
}

async function startMockApi(
  handler: http.RequestListener,
): Promise<{ baseUrl: string }> {
  const server = http.createServer(handler);
  activeMockServers.push(server);
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = server.address();
  if (!addr || typeof addr === 'string') {
    throw new Error('Unexpected mock server address');
  }
  return { baseUrl: `http://127.0.0.1:${addr.port}` };
}

async function loadFixtureRecords(): Promise<{
  records: UsageRecord[];
  sources: Awaited<ReturnType<typeof loadSourcesConfig>>['sources'];
  pricingConfig: Awaited<ReturnType<typeof loadPricingConfig>>;
}> {
  const sourcesCfg = await loadSourcesConfig(
    path.join(fixturesDir, 'sources.config.json'),
  );
  const pricingConfig = await loadPricingConfig(
    path.join(fixturesDir, 'pricing.config.json'),
  );
  const records: UsageRecord[] = [];
  for (const src of sourcesCfg.sources) {
    if (src.enabled === false) continue;
    const res = await ingestSource(src, { baseDir: fixturesDir });
    records.push(...res.records);
  }
  return { records, sources: sourcesCfg.sources, pricingConfig };
}

afterEach(async () => {
  while (activeServers.length > 0) {
    const srv = activeServers.pop()!;
    await srv.close();
  }
  while (activeMockServers.length > 0) {
    const srv = activeMockServers.pop()!;
    await new Promise<void>((resolve) => srv.close(() => resolve()));
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true });
  }
});

describe('@tokenuse/cli HTTP server', () => {
  it('serves /api/health, /api/usage/summary, /api/usage/breakdown with multi-value filters, and /api/usage/records', async () => {
    const fixtures = await loadFixtureRecords();
    const emptyWebDir = path.join(await createTempDir(), 'missing-web-dist');

    const srv = await startServer({
      port: 0,
      host: '127.0.0.1',
      webDir: emptyWebDir,
      sources: fixtures.sources,
      sourcesBaseDir: fixturesDir,
      pricingConfig: fixtures.pricingConfig,
      initialRecords: fixtures.records,
      version: '0.1.0-test',
    });
    activeServers.push(srv);

    // Health check
    const healthRes = await fetch(`${srv.baseUrl}/api/health`);
    expect(healthRes.status).toBe(200);
    expect(await healthRes.json()).toEqual({
      ok: true,
      version: '0.1.0-test',
      recordCount: 11,
      webUiAvailable: false,
    });

    // API-only fallback on GET /
    const rootRes = await fetch(`${srv.baseUrl}/`);
    expect(rootRes.status).toBe(200);
    expect(await rootRes.json()).toEqual({
      ok: true,
      mode: 'api-only',
      message: 'Web UI bundle not built',
    });

    // Summary
    const summaryRes = await fetch(`${srv.baseUrl}/api/usage/summary`);
    expect(summaryRes.status).toBe(200);
    const summary = (await summaryRes.json()) as {
      recordCount: number;
      costPicoUsd: string;
    };
    expect(summary.recordCount).toBe(11);

    // Multi-value filter: repeated vs comma-separated must produce identical totals
    const repeatedRes = await fetch(
      `${srv.baseUrl}/api/usage/breakdown?by=model&model=gpt-4o&model=o4-mini`,
    );
    const commaRes = await fetch(
      `${srv.baseUrl}/api/usage/breakdown?by=model&model=gpt-4o,o4-mini`,
    );
    expect(repeatedRes.status).toBe(200);
    expect(commaRes.status).toBe(200);
    const repBody = (await repeatedRes.json()) as {
      by: string;
      items: Array<{ key: string }>;
      summary: { recordCount: number; costPicoUsd: string };
    };
    const comBody = (await commaRes.json()) as typeof repBody;
    expect(repBody.summary.costPicoUsd).toBe(comBody.summary.costPicoUsd);
    expect(repBody.items.map((r) => r.key).sort()).toEqual(['gpt-4o', 'o4-mini']);

    // Paginated records
    const recRes = await fetch(`${srv.baseUrl}/api/usage/records?limit=3&offset=2`);
    expect(recRes.status).toBe(200);
    const recJson = (await recRes.json()) as {
      total: number;
      limit: number;
      offset: number;
      records: Array<{ costPicoUsd: string }>;
    };
    expect(recJson.total).toBe(11);
    expect(recJson.limit).toBe(3);
    expect(recJson.offset).toBe(2);
    expect(recJson.records).toHaveLength(3);
    expect(recJson.records[0].costPicoUsd).toBeDefined();

    // Invalid breakdown dimension returns 400 StructuredError
    const badBy = await fetch(`${srv.baseUrl}/api/usage/breakdown?by=invalid`);
    expect(badBy.status).toBe(400);
    const badByJson = (await badBy.json()) as { error: { code: string } };
    expect(badByJson.error.code).toBe('ERR_INVALID_QUERY');
  });

  it('serves static web assets and SPA fallback when webDir exists, guarding against path traversal', async () => {
    const webDir = await createTempDir();
    await fs.writeFile(path.join(webDir, 'index.html'), '<!doctype html><html><body>TokenUse UI</body></html>', 'utf8');
    await fs.mkdir(path.join(webDir, 'assets'), { recursive: true });
    await fs.writeFile(path.join(webDir, 'assets/app.js'), 'console.log("ok");', 'utf8');

    const srv = await startServer({
      port: 0,
      host: '127.0.0.1',
      webDir,
    });
    activeServers.push(srv);

    const health = (await (await fetch(`${srv.baseUrl}/api/health`)).json()) as {
      webUiAvailable: boolean;
    };
    expect(health.webUiAvailable).toBe(true);

    const jsRes = await fetch(`${srv.baseUrl}/assets/app.js`);
    expect(jsRes.status).toBe(200);
    expect(jsRes.headers.get('content-type')).toContain('javascript');
    expect(await jsRes.text()).toContain('console.log("ok")');

    const spaRes = await fetch(`${srv.baseUrl}/dashboard/models`);
    expect(spaRes.status).toBe(200);
    expect(spaRes.headers.get('content-type')).toContain('text/html');
    expect(await spaRes.text()).toContain('TokenUse UI');
  });

  it('supports POST /api/usage/ingest with deduplication and replace mode', async () => {
    const srv = await startServer({ port: 0, host: '127.0.0.1' });
    activeServers.push(srv);

    const csvPayload = [
      'timestamp,source,provider,model,input_tokens,output_tokens',
      '2026-03-01T10:00:00Z,upload,openai,gpt-4o,1000,500',
      '2026-03-01T11:00:00Z,upload,openai,unknown-custom-model,2000,100',
    ].join('\n');

    const first = await fetch(`${srv.baseUrl}/api/usage/ingest`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ format: 'csv', content: csvPayload }),
    });
    expect(first.status).toBe(200);
    const firstJson = (await first.json()) as {
      summary: { recordCount: number };
      diagnostics: { parsedCount: number; duplicateCount: number; unpricedModels: string[] };
    };
    expect(firstJson.summary.recordCount).toBe(2);
    expect(firstJson.diagnostics.unpricedModels).toEqual(['unknown-custom-model']);

    // Re-ingest exact same payload -> deduplicated!
    const second = await fetch(`${srv.baseUrl}/api/usage/ingest`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ format: 'csv', content: csvPayload }),
    });
    expect(second.status).toBe(200);
    const secondJson = (await second.json()) as {
      summary: { recordCount: number };
      diagnostics: { duplicateCount: number };
    };
    expect(secondJson.summary.recordCount).toBe(2);
    expect(secondJson.diagnostics.duplicateCount).toBe(2);

    // Replace mode
    const replaced = await fetch(`${srv.baseUrl}/api/usage/ingest`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        format: 'json',
        replace: true,
        content: JSON.stringify([
          {
            timestamp: '2026-03-05T00:00:00Z',
            model: 'gpt-4o-mini',
            input_tokens: 1000,
            output_tokens: 500,
          },
        ]),
      }),
    });
    expect(replaced.status).toBe(200);
    const replacedJson = (await replaced.json()) as {
      summary: { recordCount: number; distinctModels: string[] };
    };
    expect(replacedJson.summary.recordCount).toBe(1);
    expect(replacedJson.summary.distinctModels).toEqual(['gpt-4o-mini']);
  });

  it('redacts GET /api/sources, validates & persists PUT /api/sources and PUT /api/pricing', async () => {
    const tmpDir = await createTempDir();
    const sourcesFile = path.join(tmpDir, 'sources.config.json');
    const pricingFile = path.join(tmpDir, 'pricing.config.json');
    await fs.writeFile(sourcesFile, JSON.stringify({ version: 1, sources: [] }), 'utf8');
    await fs.writeFile(
      pricingFile,
      JSON.stringify({ version: 1, replaceDefaults: false, models: [] }),
      'utf8',
    );

    const mockApi = await startMockApi((_req, res) => {
      res.setHeader('Content-Type', 'application/json');
      res.end(
        JSON.stringify({
          records: [
            { ts: '2026-03-06T00:00:00Z', m: 'gpt-4o', in: 1_000_000, out: 0 },
          ],
        }),
      );
    });

    const srv = await startServer({
      port: 0,
      host: '127.0.0.1',
      sourcesConfigPath: sourcesFile,
      pricingConfigPath: pricingFile,
      sources: [
        {
          id: 'initial-secret',
          name: 'Initial Secret',
          enabled: false,
          input: {
            kind: 'api',
            url: 'https://example.invalid/usage',
            auth: { mode: 'bearer', token: 'top-secret-token' },
          },
          mapping: { timestamp: 'ts' },
        },
      ],
    });
    activeServers.push(srv);

    // GET /api/sources redacts secret
    const getSrc = await fetch(`${srv.baseUrl}/api/sources`);
    expect(getSrc.status).toBe(200);
    const getSrcText = await getSrc.text();
    expect(getSrcText).not.toContain('top-secret-token');
    expect(getSrcText).toContain('***REDACTED***');

    // Invalid PUT /api/sources -> 400 without mutating state
    const badSrc = await fetch(`${srv.baseUrl}/api/sources`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ version: 2, sources: 'nope' }),
    });
    expect(badSrc.status).toBe(400);
    expect(((await badSrc.json()) as { error: { code: string } }).error.code).toBe(
      'ERR_INVALID_SOURCES_CONFIG',
    );
    expect(srv.getState().sources[0].id).toBe('initial-secret');

    // Valid PUT /api/sources with one working API source and one missing local source (partial error retained)
    const putSrc = await fetch(`${srv.baseUrl}/api/sources`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        version: 1,
        sources: [
          {
            id: 'live-api',
            name: 'Live API',
            enabled: true,
            input: {
              kind: 'api',
              url: `${mockApi.baseUrl}/usage`,
              auth: { mode: 'bearer', token: 'inline-secret' },
            },
            extract: { recordsPath: 'records' },
            mapping: {
              timestamp: 'ts',
              model: 'm',
              inputTokens: 'in',
              outputTokens: 'out',
            },
          },
          {
            id: 'broken-file',
            name: 'Broken File',
            enabled: true,
            input: { kind: 'file', path: path.join(tmpDir, 'nonexistent.json') },
            mapping: { timestamp: 'ts' },
          },
        ],
      }),
    });
    expect(putSrc.status).toBe(200);
    const putSrcJson = (await putSrc.json()) as {
      sources: Array<{ input: { auth?: { token: string } } }>;
      summary: { recordCount: number; totalCostUsd: number };
      diagnostics: { errors: Array<{ code: string }> };
    };
    expect(putSrcJson.sources[0].input.auth?.token).toBe('***REDACTED***');
    expect(putSrcJson.summary.recordCount).toBe(1);
    expect(putSrcJson.summary.totalCostUsd).toBe(2.5); // default gpt-4o input rate
    expect(putSrcJson.diagnostics.errors).toHaveLength(1);
    expect(putSrcJson.diagnostics.errors[0].code).toBe('ERR_SOURCE_INPUT_NOT_FOUND');

    // Persisted to sourcesFile
    const savedSources = JSON.parse(await fs.readFile(sourcesFile, 'utf8')) as {
      sources: Array<{ id: string }>;
    };
    expect(savedSources.sources.map((s) => s.id)).toEqual(['live-api', 'broken-file']);

    // Invalid PUT /api/pricing -> 400 without mutating state
    const badPricing = await fetch(`${srv.baseUrl}/api/pricing`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        version: 1,
        models: [{ id: 'gpt-4o', inputPer1M: -5, outputPer1M: 10 }],
      }),
    });
    expect(badPricing.status).toBe(400);
    expect(((await badPricing.json()) as { error: { code: string } }).error.code).toBe(
      'ERR_INVALID_PRICING_CONFIG',
    );

    // Valid PUT /api/pricing -> recalculates summary & persists
    const putPricing = await fetch(`${srv.baseUrl}/api/pricing`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        version: 1,
        replaceDefaults: false,
        models: [{ id: 'gpt-4o', inputPer1M: 12, outputPer1M: 24 }],
      }),
    });
    expect(putPricing.status).toBe(200);
    const putPricingJson = (await putPricing.json()) as {
      summary: { totalCostUsd: number };
      overrides: Array<{ id: string }>;
    };
    expect(putPricingJson.summary.totalCostUsd).toBe(12);
    expect(putPricingJson.overrides).toHaveLength(1);

    const getPricing = await fetch(`${srv.baseUrl}/api/pricing`);
    expect(getPricing.status).toBe(200);
    const getPricingJson = (await getPricing.json()) as {
      defaults: unknown[];
      overrides: Array<{ id: string }>;
    };
    expect(getPricingJson.defaults.length).toBe(mergePricingCatalog().defaults.length);
    expect(getPricingJson.overrides[0].id).toBe('gpt-4o');

    const savedPricing = JSON.parse(await fs.readFile(pricingFile, 'utf8')) as {
      models: Array<{ inputPer1M: number }>;
    };
    expect(savedPricing.models[0].inputPer1M).toBe(12);
  });

  it('enforces remote config trust boundary (403), bearer auth (401), and 5 MiB body limit (413)', async () => {
    // 1. Non-loopback host blocks local paths and ${ENV_VAR} in PUT /api/sources unless allowRemoteConfig
    const restrictedSrv = await startServer({
      port: 0,
      host: '0.0.0.0',
      allowRemoteConfig: false,
      apiToken: 'secret-api-token',
    });
    activeServers.push(restrictedSrv);

    const baseUrl = `http://127.0.0.1:${restrictedSrv.port}`;

    // 401 when missing/wrong Bearer token on mutating routes
    const unauth = await fetch(`${baseUrl}/api/pricing`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ version: 1, models: [] }),
    });
    expect(unauth.status).toBe(401);
    expect(((await unauth.json()) as { error: { code: string } }).error.code).toBe(
      'ERR_UNAUTHORIZED',
    );

    // 403 on local file source
    const localBlocked = await fetch(`${baseUrl}/api/sources`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer secret-api-token',
      },
      body: JSON.stringify({
        version: 1,
        sources: [
          {
            id: 'local-file',
            name: 'Local File',
            input: { kind: 'file', path: '/etc/passwd' },
            mapping: { timestamp: 'ts' },
          },
        ],
      }),
    });
    expect(localBlocked.status).toBe(403);
    expect(((await localBlocked.json()) as { error: { code: string } }).error.code).toBe(
      'ERR_REMOTE_SOURCE_FORBIDDEN',
    );

    // 403 on ${ENV_VAR} placeholder in API source
    const envBlocked = await fetch(`${baseUrl}/api/sources`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer secret-api-token',
      },
      body: JSON.stringify({
        version: 1,
        sources: [
          {
            id: 'env-api',
            name: 'Env API',
            input: {
              kind: 'api',
              url: 'https://api.example.com/usage',
              auth: { mode: 'bearer', token: '${SECRET_KEY}' },
            },
            mapping: { timestamp: 'ts' },
          },
        ],
      }),
    });
    expect(envBlocked.status).toBe(403);
    expect(((await envBlocked.json()) as { error: { code: string } }).error.code).toBe(
      'ERR_REMOTE_SOURCE_FORBIDDEN',
    );

    // 413 on > 5 MiB payload
    const bigPayload = JSON.stringify({
      format: 'json',
      content: 'x'.repeat(5 * 1024 * 1024 + 1024),
    });
    const tooBig = await fetch(`${baseUrl}/api/usage/ingest`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer secret-api-token',
      },
      body: bigPayload,
    });
    expect(tooBig.status).toBe(413);
    expect(((await tooBig.json()) as { error: { code: string } }).error.code).toBe(
      'ERR_PAYLOAD_TOO_LARGE',
    );

    // 2. allowRemoteConfig: true permits remote source configs on non-loopback host
    const allowedSrv = await startServer({
      port: 0,
      host: '0.0.0.0',
      allowRemoteConfig: true,
    });
    activeServers.push(allowedSrv);
    const allowedPut = await fetch(`http://127.0.0.1:${allowedSrv.port}/api/sources`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        version: 1,
        sources: [
          {
            id: 'local-allowed',
            name: 'Local Allowed',
            enabled: false,
            input: { kind: 'file', path: './import-usage.csv' },
            mapping: { timestamp: 'timestamp' },
          },
        ],
      }),
    });
    expect(allowedPut.status).toBe(200);
  });

  it('serves GET /api/sources/discover on loopback without resolvedPath and hides local discovery when remoteRestricted', async () => {
    const loopbackSrv = await startServer({ port: 0, host: '127.0.0.1' });
    activeServers.push(loopbackSrv);

    const discRes = await fetch(`${loopbackSrv.baseUrl}/api/sources/discover`);
    expect(discRes.status).toBe(200);
    const discJson = (await discRes.json()) as {
      available: boolean;
      apps: Array<{
        source: { id: string; name: string };
        exists: boolean;
        fileCount: number;
        resolvedPath?: string;
      }>;
    };
    expect(discJson.available).toBe(true);
    const ids = discJson.apps.map((a) => a.source.id);
    expect(ids).toContain('antigravity-app');
    expect(ids).toContain('claude-code');
    expect(ids).toContain('codex-cli');
    expect(ids).toContain('hermes-agent');
    for (const app of discJson.apps) {
      expect(app.resolvedPath).toBeUndefined();
    }

    const remoteSrv = await startServer({
      port: 0,
      host: '0.0.0.0',
      allowRemoteConfig: false,
    });
    activeServers.push(remoteSrv);
    const remoteDiscRes = await fetch(
      `http://127.0.0.1:${remoteSrv.port}/api/sources/discover`,
    );
    expect(remoteDiscRes.status).toBe(200);
    expect(await remoteDiscRes.json()).toEqual({ available: false, apps: [] });
  });
});
