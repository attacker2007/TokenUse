import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  REDACTED_VALUE,
  compareCodeUnits,
  getByPath,
  matchGlob,
  mergePricingCatalog,
  parseCsv,
  parseUsageContent,
  redactSourceConfig,
  resolveModelPricing,
  type CustomSourceConfig,
} from '../src/index.js';
import {
  expandAndResolvePath,
  ingestApiSource,
  ingestInputs,
  isPrivateOrReservedIp,
} from '../src/node/index.js';

const tempDirs: string[] = [];

async function makeTempDir(prefix = 'tokenuse-sec-core-'): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true });
  }
});

describe('Security & Cross-OS Portability (@tokenuse/core)', () => {
  it('evaluates matchGlob in linear/polynomial time without ReDoS backtracking', () => {
    const evilPattern = '*a*a*a*a*a*a*a*a*a*a*a*a*a*a*a*b';
    const evilInput = 'a'.repeat(100) + 'c';
    const start = performance.now();
    const matched = matchGlob(evilPattern, evilInput);
    const elapsedMs = performance.now() - start;

    expect(matched).toBe(false);
    expect(elapsedMs).toBeLessThan(100);
    expect(matchGlob('claude-*-4*', 'CLAUDE-SONNET-4-20250514')).toBe(true);
    expect(matchGlob('gpt-4?', 'gpt-4o')).toBe(true);
    expect(matchGlob('gpt-4?', 'gpt-4o-mini')).toBe(false);
  });

  it('blocks prototype pollution and prototype chain traversal in getByPath and parseCsv', () => {
    const obj = { nested: { model: 'gpt-4o' } };
    expect(getByPath(obj, '__proto__')).toBeUndefined();
    expect(getByPath(obj, 'constructor.prototype')).toBeUndefined();
    expect(getByPath(obj, 'nested.toString')).toBeUndefined();
    expect(getByPath(obj, 'nested.model')).toBe('gpt-4o');

    const csv = parseCsv(
      'timestamp,__proto__,constructor,prototype,model,input_tokens\n2026-03-01T00:00:00Z,evil,evil2,evil3,gpt-4o,10',
    );
    expect(csv.error).toBeUndefined();
    expect(csv.rows).toHaveLength(1);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(Object.prototype.hasOwnProperty.call(csv.rows[0], '__proto__')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(csv.rows[0], 'constructor')).toBe(false);
    expect(csv.rows[0].model).toBe('gpt-4o');
  });

  it('redacts sensitive headers, query params, URL credentials, and body fields while keeping ${ENV_VAR}', () => {
    const src: CustomSourceConfig = {
      id: 'sec-api',
      name: 'Sec API',
      input: {
        kind: 'api',
        url: 'https://alice:raw-pw@api.example.com/v1/usage?x_api_key=raw-q&keep=${API_Q}',
        method: 'POST',
        headers: {
          'x-goog-api-key': 'raw-google-key',
          'x-anthropic-api-key': 'raw-ant-key',
          'x-custom-auth': 'Bearer raw-bearer-val',
          'x-env-hdr': '${MY_ENV_KEY}',
          'x-trace-id': 'trace-123',
        },
        queryParams: {
          access_token: 'raw-access',
          limit: '50',
        },
        body: {
          project: 'demo',
          client_secret: 'raw-body-secret',
          nested: {
            password: 'raw-body-password',
            envSecret: '${BODY_ENV_SECRET}',
          },
        },
      },
      mapping: { timestamp: 'ts' },
    };

    const redacted = redactSourceConfig(src);
    const serialized = JSON.stringify(redacted);

    expect(serialized).not.toContain('raw-pw');
    expect(serialized).not.toContain('raw-q');
    expect(serialized).not.toContain('raw-google-key');
    expect(serialized).not.toContain('raw-ant-key');
    expect(serialized).not.toContain('raw-bearer-val');
    expect(serialized).not.toContain('raw-access');
    expect(serialized).not.toContain('raw-body-secret');
    expect(serialized).not.toContain('raw-body-password');

    expect(serialized).toContain(REDACTED_VALUE);
    expect(serialized).toContain('${API_Q}');
    expect(serialized).toContain('${MY_ENV_KEY}');
    expect(serialized).toContain('${BODY_ENV_SECRET}');
    expect(serialized).toContain('trace-123');
    expect(serialized).toContain('limit');
  });

  it('validates private/reserved IP detection and blocks SSRF schemes & private networks', async () => {
    expect(isPrivateOrReservedIp('127.0.0.1')).toBe(true);
    expect(isPrivateOrReservedIp('127.42.0.1')).toBe(true);
    expect(isPrivateOrReservedIp('10.0.0.5')).toBe(true);
    expect(isPrivateOrReservedIp('172.16.0.1')).toBe(true);
    expect(isPrivateOrReservedIp('192.168.1.1')).toBe(true);
    expect(isPrivateOrReservedIp('169.254.169.254')).toBe(true);
    expect(isPrivateOrReservedIp('100.64.0.1')).toBe(true);
    expect(isPrivateOrReservedIp('::1')).toBe(true);
    expect(isPrivateOrReservedIp('::ffff:127.0.0.1')).toBe(true);
    expect(isPrivateOrReservedIp('fe80::1')).toBe(true);
    expect(isPrivateOrReservedIp('fc00::1')).toBe(true);
    expect(isPrivateOrReservedIp('8.8.8.8')).toBe(false);

    // Block file:// scheme
    const fileScheme = await ingestApiSource({
      id: 'bad-scheme',
      name: 'Bad Scheme',
      input: { kind: 'api', url: 'file:///etc/passwd' },
      mapping: { timestamp: 'ts' },
    });
    expect(fileScheme.diagnostics.errors[0]?.code).toBe('ERR_UNSAFE_URL');

    // Block private IP when allowPrivateNetworks: false
    const metadataRes = await ingestApiSource(
      {
        id: 'meta-ssrf',
        name: 'Metadata SSRF',
        input: { kind: 'api', url: 'http://169.254.169.254/latest/meta-data/' },
        mapping: { timestamp: 'ts' },
      },
      { allowPrivateNetworks: false },
    );
    expect(metadataRes.diagnostics.errors[0]?.code).toBe('ERR_REMOTE_SOURCE_FORBIDDEN');

    // Block cross-origin next-url pagination
    const mockFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          records: [{ ts: '2026-03-01T00:00:00Z', model: 'gpt-4o', input_tokens: 10, output_tokens: 5 }],
          next: 'https://attacker.example/steal?token=1',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );

    const nextUrlBlocked = await ingestApiSource(
      {
        id: 'next-url-ssrf',
        name: 'Next URL SSRF',
        input: {
          kind: 'api',
          url: 'https://api.example.com/usage',
          pagination: { mode: 'next-url', nextUrlPath: 'next', maxPages: 5 },
        },
        extract: { recordsPath: 'records' },
        mapping: {
          timestamp: 'ts',
          model: 'model',
          inputTokens: 'input_tokens',
          outputTokens: 'output_tokens',
        },
      },
      { fetchImpl: mockFetch },
    );
    expect(nextUrlBlocked.diagnostics.errors[0]?.code).toBe('ERR_UNSAFE_URL');
  });

  it('handles UTF-8 BOM, CRLF/LF line endings, deterministic sorting, and symlink cycles safely', async () => {
    const crlfCsv =
      '\uFEFFtimestamp,model,input_tokens,output_tokens\r\n2026-03-01T00:00:00Z,gpt-4o,100,20\r\n';
    const lfCsv =
      'timestamp,model,input_tokens,output_tokens\n2026-03-01T00:00:00Z,gpt-4o,100,20\n';

    const r1 = parseUsageContent(crlfCsv, { format: 'csv' });
    const r2 = parseUsageContent(lfCsv, { format: 'csv' });
    expect(r1.records).toEqual(r2.records);

    // Deterministic code-unit sorting
    const items = ['b', 'A', 'a', 'B'].sort(compareCodeUnits);
    expect(items).toEqual(['A', 'B', 'a', 'b']);

    // Cross-OS relative path resolution
    const base = await makeTempDir();
    const res = expandAndResolvePath('~/sub/file.json');
    expect(res.path).toBe(path.join(os.homedir(), 'sub', 'file.json'));

    // Symlink cycle guard in ingestInputs (gracefully skipped if OS forbids unprivileged symlinks)
    const dirA = path.join(base, 'dirA');
    await fs.mkdir(dirA, { recursive: true });
    await fs.writeFile(
      path.join(dirA, 'ok.json'),
      JSON.stringify([
        { timestamp: '2026-03-01T00:00:00Z', model: 'gpt-4o', input_tokens: 50, output_tokens: 10 },
      ]),
      'utf8',
    );
    try {
      await fs.symlink(dirA, path.join(dirA, 'loop'), 'dir');
    } catch {
      // Unprivileged Windows without Developer Mode may return EPERM; still verify dirA ingestion
    }
    const ingested = await ingestInputs([dirA]);
    expect(ingested.records).toHaveLength(1);
    expect(ingested.diagnostics.errors).toHaveLength(0);
  });

  it('supports openrouter-usage & litellm-usage API presets and expanded default pricing/providers', async () => {
    const openRouterRes = await ingestApiSource(
      {
        id: 'openrouter',
        name: 'OpenRouter',
        input: {
          kind: 'api',
          url: 'https://openrouter.ai/api/v1/generation',
          preset: 'openrouter-usage',
        },
        mapping: { timestamp: 'created_at' },
      },
      {
        fetchImpl: async () =>
          new Response(
            JSON.stringify({
              data: [
                {
                  id: 'gen-1',
                  created_at: '2026-03-01T10:00:00Z',
                  model: 'deepseek/deepseek-chat',
                  native_tokens_prompt: 1000,
                  native_tokens_completion: 500,
                  native_tokens_cached: 200,
                  total_cost: 0.0025,
                },
              ],
            }),
            { status: 200 },
          ),
      },
    );
    expect(openRouterRes.diagnostics.errors).toHaveLength(0);
    expect(openRouterRes.records).toHaveLength(1);
    expect(openRouterRes.records[0]).toMatchObject({
      model: 'deepseek/deepseek-chat',
      provider: 'openrouter',
      costOverrideUsd: 0.0025,
      tokens: { input: 1000, output: 500, cacheRead: 200 },
    });

    const litellmRes = await ingestApiSource(
      {
        id: 'litellm',
        name: 'LiteLLM',
        input: {
          kind: 'api',
          url: 'https://litellm.example.com/spend/logs',
          preset: 'litellm-usage',
        },
        mapping: { timestamp: 'startTime' },
      },
      {
        fetchImpl: async () =>
          new Response(
            JSON.stringify([
              {
                request_id: 'req-1',
                startTime: '2026-03-02T12:00:00Z',
                model: 'deepseek-reasoner',
                custom_llm_provider: 'deepseek',
                prompt_tokens: 2000,
                completion_tokens: 400,
                spend: 0.01,
              },
            ]),
            { status: 200 },
          ),
      },
    );
    expect(litellmRes.diagnostics.errors).toHaveLength(0);
    expect(litellmRes.records[0]).toMatchObject({
      model: 'deepseek-reasoner',
      provider: 'deepseek',
      costOverrideUsd: 0.01,
    });

    const catalog = mergePricingCatalog();
    expect(resolveModelPricing('deepseek-chat', catalog)?.id).toBe('deepseek-chat*');
    expect(resolveModelPricing('claude-haiku-4-5', catalog)?.id).toBe('claude-haiku-4*');
  });
});
