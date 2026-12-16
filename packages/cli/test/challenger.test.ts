import http from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { startServer, type TokenUseServer } from '../src/index.js';

const activeServers: TokenUseServer[] = [];
const activeMockServers: http.Server[] = [];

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

afterEach(async () => {
  while (activeServers.length > 0) {
    const srv = activeServers.pop()!;
    await srv.close();
  }
  while (activeMockServers.length > 0) {
    const srv = activeMockServers.pop()!;
    await new Promise<void>((resolve) => srv.close(() => resolve()));
  }
});

describe('Challenger: HTTP server security, limits, redaction & concurrency', () => {
  it('enforces non-loopback 0.0.0.0 PUT /api/sources trust boundary and redacts URL credentials', async () => {
    const mockApi = await startMockApi((_req, res) => {
      res.setHeader('Content-Type', 'application/json');
      res.end(
        JSON.stringify({
          records: [
            { ts: '2026-03-01T00:00:00Z', m: 'gpt-4o', in: 1000, out: 500 },
          ],
        }),
      );
    });

    const srv = await startServer({
      port: 0,
      host: '0.0.0.0',
      allowRemoteConfig: false,
    });
    activeServers.push(srv);
    const baseUrl = `http://127.0.0.1:${srv.port}`;

    // 1. Blocks directory source
    const dirRes = await fetch(`${baseUrl}/api/sources`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        version: 1,
        sources: [
          {
            id: 'dir-src',
            name: 'Dir Src',
            input: { kind: 'directory', path: '.' },
            mapping: { timestamp: 'ts' },
          },
        ],
      }),
    });
    expect(dirRes.status).toBe(403);
    expect(((await dirRes.json()) as { error: { code: string } }).error.code).toBe(
      'ERR_REMOTE_SOURCE_FORBIDDEN',
    );

    // 2. Blocks ${ENV_VAR} in headers, queryParams, and body
    for (const badInput of [
      {
        kind: 'api',
        url: `${mockApi.baseUrl}/usage`,
        headers: { 'X-Api-Key': '${SECRET_HDR}' },
      },
      {
        kind: 'api',
        url: `${mockApi.baseUrl}/usage`,
        queryParams: { key: 'prefix-${SECRET_QP}' },
      },
      {
        kind: 'api',
        url: `${mockApi.baseUrl}/usage`,
        method: 'POST',
        body: { nested: { token: '${SECRET_BODY}' } },
      },
    ]) {
      const res = await fetch(`${baseUrl}/api/sources`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          version: 1,
          sources: [
            {
              id: 'env-leak',
              name: 'Env Leak',
              input: badInput,
              mapping: { timestamp: 'ts' },
            },
          ],
        }),
      });
      expect(res.status).toBe(403);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe(
        'ERR_REMOTE_SOURCE_FORBIDDEN',
      );
    }

    // 3. Allows clean API source and redacts userinfo + query api_key in URL
    const mockPort = new URL(mockApi.baseUrl).port;
    const okRes = await fetch(`${baseUrl}/api/sources`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        version: 1,
        sources: [
          {
            id: 'clean-api',
            name: 'Clean API',
            enabled: false,
            input: {
              kind: 'api',
              url: `http://user:secret@127.0.0.1:${mockPort}/usage?api_key=xyz&limit=50`,
            },
            mapping: { timestamp: 'ts' },
          },
        ],
      }),
    });
    expect(okRes.status).toBe(200);
    const okText = await okRes.text();
    expect(okText).not.toContain('secret');
    expect(okText).not.toContain('xyz');
    expect(okText).toContain('user:***REDACTED***@');
    expect(okText).toContain('api_key=***REDACTED***');

    const getRes = await fetch(`${baseUrl}/api/sources`);
    const getText = await getRes.text();
    expect(getText).not.toContain('secret');
    expect(getText).not.toContain('xyz');
    expect(getText).toContain('user:***REDACTED***@');
    expect(getText).toContain('api_key=***REDACTED***');
  });

  it('returns 400 ERR_INVALID_JSON on malformed JSON and 413 ERR_PAYLOAD_TOO_LARGE on >5 MiB bodies', async () => {
    const srv = await startServer({ port: 0, host: '127.0.0.1' });
    activeServers.push(srv);

    // Malformed JSON across all mutating endpoints
    for (const [method, endpoint] of [
      ['POST', '/api/usage/ingest'],
      ['PUT', '/api/sources'],
      ['PUT', '/api/pricing'],
    ] as const) {
      const res = await fetch(`${srv.baseUrl}${endpoint}`, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: '{ malformed json',
      });
      expect(res.status).toBe(400);
      const body = (await res.json()) as {
        error: { code: string; message: string };
      };
      expect(body.error.code).toBe('ERR_INVALID_JSON');
      expect(typeof body.error.message).toBe('string');
      expect(body.error.message.length).toBeGreaterThan(0);
    }

    // 413 on > 5 MiB without Content-Length (chunked streaming request)
    const oversizedChunk = Buffer.alloc(5 * 1024 * 1024 + 2048, 'a');
    const chunked413 = await new Promise<{ status: number; body: string }>(
      (resolve, reject) => {
        const req = http.request(
          `${srv.baseUrl}/api/pricing`,
          {
            method: 'PUT',
            headers: {
              'Content-Type': 'application/json',
              'Transfer-Encoding': 'chunked',
            },
          },
          (res) => {
            const chunks: Buffer[] = [];
            res.on('data', (c: Buffer) => chunks.push(c));
            res.on('end', () => {
              resolve({
                status: res.statusCode ?? 0,
                body: Buffer.concat(chunks).toString('utf8'),
              });
            });
          },
        );
        req.on('error', reject);
        req.write('{"version":1,"models":[],"pad":"');
        req.write(oversizedChunk);
        req.end('"}');
      },
    );
    expect(chunked413.status).toBe(413);
    expect(
      (JSON.parse(chunked413.body) as { error: { code: string } }).error.code,
    ).toBe('ERR_PAYLOAD_TOO_LARGE');

    // Query parameter bounds on /api/usage/records
    for (const badQuery of ['limit=0', 'limit=1001', 'offset=-1']) {
      const res = await fetch(`${srv.baseUrl}/api/usage/records?${badQuery}`);
      expect(res.status).toBe(400);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe(
        'ERR_INVALID_QUERY',
      );
    }
  });

  it('handles concurrent POST /api/usage/ingest calls deterministically with deduplication', async () => {
    const srv = await startServer({ port: 0, host: '127.0.0.1' });
    activeServers.push(srv);

    const requests = Array.from({ length: 10 }, (_, idx) => {
      const payload = [
        // Shared record across all 10 requests (must deduplicate to 1)
        {
          id: 'shared-evt',
          timestamp: '2026-03-01T12:00:00.000Z',
          model: 'gpt-4o',
          input_tokens: 1000,
          output_tokens: 500,
        },
        // Unique record per request
        {
          id: `unique-evt-${idx}`,
          timestamp: `2026-03-0${(idx % 9) + 1}T12:00:00.000Z`,
          model: 'gpt-4o-mini',
          input_tokens: 2000,
          output_tokens: 1000,
        },
      ];

      return fetch(`${srv.baseUrl}/api/usage/ingest`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ format: 'json', content: JSON.stringify(payload) }),
      });
    });

    const responses = await Promise.all(requests);
    for (const res of responses) {
      expect(res.status).toBe(200);
    }

    const summaryRes = await fetch(`${srv.baseUrl}/api/usage/summary`);
    expect(summaryRes.status).toBe(200);
    const summary = (await summaryRes.json()) as {
      recordCount: number;
      tokens: { input: number; output: number; total: number };
      costPicoUsd: string;
    };
    // 1 shared + 10 unique = 11 records
    expect(summary.recordCount).toBe(11);
    expect(summary.tokens.input).toBe(1000 + 10 * 2000);
    expect(summary.tokens.output).toBe(500 + 10 * 1000);
    expect(summary.tokens.total).toBe(31500);

    // Verify breakdown parity across UTC day buckets
    const bdRes = await fetch(`${srv.baseUrl}/api/usage/breakdown?by=day`);
    expect(bdRes.status).toBe(200);
    const bd = (await bdRes.json()) as {
      items: Array<{ costPicoUsd: string }>;
      summary: { costPicoUsd: string };
    };
    const sumPico = bd.items.reduce((a, b) => a + BigInt(b.costPicoUsd), 0n);
    expect(sumPico.toString()).toBe(summary.costPicoUsd);
    expect(bd.summary.costPicoUsd).toBe(summary.costPicoUsd);
  });
});
