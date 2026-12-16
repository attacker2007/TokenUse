import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import { REDACTED_VALUE } from '@tokenuse/core';
import { isLoopbackHost, startServer, type TokenUseServer } from '../src/index.js';

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const cliBin = path.resolve(__dirname, '../bin/tokenuse.js');
const cliEntry = path.resolve(__dirname, '../dist/index.js');

const activeServers: TokenUseServer[] = [];
const tempDirs: string[] = [];

async function makeTempDir(prefix = 'tokenuse-cli-sec-'): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (activeServers.length > 0) {
    const srv = activeServers.pop()!;
    await srv.close();
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true });
  }
});

describe('Security & Cross-OS Hardening (@tokenuse/cli)', () => {
  it('enforces LF line endings on CLI bin shebang for POSIX/macOS/Linux compatibility', async () => {
    const rawBin = await fs.readFile(cliBin);
    expect(rawBin.includes(Buffer.from('\r\n'))).toBe(false);
    expect(rawBin.toString('utf8').startsWith('#!/usr/bin/env node\n')).toBe(true);
  });

  it('recognizes all standard IPv4/IPv6 loopback forms in isLoopbackHost', () => {
    expect(isLoopbackHost('127.0.0.1')).toBe(true);
    expect(isLoopbackHost('127.0.1.1')).toBe(true);
    expect(isLoopbackHost('localhost')).toBe(true);
    expect(isLoopbackHost('::1')).toBe(true);
    expect(isLoopbackHost('[::1]')).toBe(true);
    expect(isLoopbackHost('::ffff:127.0.0.1')).toBe(true);
    expect(isLoopbackHost('0.0.0.0')).toBe(false);
    expect(isLoopbackHost('192.168.1.50')).toBe(false);
  });

  it('sends strict security headers + CSP and guards static assets against traversal, null bytes, and symlinks', async () => {
    const rootDir = await makeTempDir();
    const webDir = path.join(rootDir, 'web');
    const outsideDir = path.join(rootDir, 'outside');
    await fs.mkdir(path.join(webDir, 'assets'), { recursive: true });
    await fs.mkdir(outsideDir, { recursive: true });
    await fs.writeFile(path.join(webDir, 'index.html'), '<!doctype html><html><body>OK</body></html>', 'utf8');
    await fs.writeFile(path.join(webDir, 'assets/app.js'), 'console.log(1);', 'utf8');
    await fs.writeFile(path.join(outsideDir, 'secret.txt'), 'TOP_SECRET_FILE', 'utf8');

    let symlinkCreated = false;
    try {
      await fs.symlink(
        path.join(outsideDir, 'secret.txt'),
        path.join(webDir, 'assets/escape.txt'),
        'file',
      );
      symlinkCreated = true;
    } catch {
      // Unprivileged Windows may forbid symlinks
    }

    const srv = await startServer({ port: 0, host: '127.0.0.1', webDir });
    activeServers.push(srv);

    const htmlRes = await fetch(`${srv.baseUrl}/`);
    expect(htmlRes.status).toBe(200);
    expect(htmlRes.headers.get('x-content-type-options')).toBe('nosniff');
    expect(htmlRes.headers.get('x-frame-options')).toBe('DENY');
    expect(htmlRes.headers.get('referrer-policy')).toBe('no-referrer');
    expect(htmlRes.headers.get('content-security-policy')).toContain("default-src 'self'");

    const apiRes = await fetch(`${srv.baseUrl}/api/health`);
    expect(apiRes.headers.get('x-content-type-options')).toBe('nosniff');
    expect(apiRes.headers.get('x-frame-options')).toBe('DENY');

    for (const maliciousPath of [
      '/%2e%2e/outside/secret.txt',
      '/..%5coutside%5csecret.txt',
      '/assets/app.js%00.png',
    ]) {
      const res = await fetch(`${srv.baseUrl}${maliciousPath}`);
      const text = await res.text();
      expect(text).not.toContain('TOP_SECRET_FILE');
    }

    if (symlinkCreated) {
      const symRes = await fetch(`${srv.baseUrl}/assets/escape.txt`);
      const symText = await symRes.text();
      expect(symText).not.toContain('TOP_SECRET_FILE');
      expect(symText).toContain('OK'); // falls back to SPA index.html
    }
  });

  it('blocks DNS rebinding Host headers, cross-origin CSRF mutating requests, and non-JSON Content-Type', async () => {
    const srv = await startServer({ port: 0, host: '127.0.0.1' });
    activeServers.push(srv);

    // 1. DNS rebinding via Host header
    const hostAttack = await new Promise<{ status: number; body: string }>((resolve, reject) => {
      const req = http.request(
        `http://127.0.0.1:${srv.port}/api/health`,
        {
          method: 'GET',
          headers: { Host: 'evil-rebinding.example:4173' },
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (c: Buffer) => chunks.push(c));
          res.on('end', () =>
            resolve({
              status: res.statusCode ?? 0,
              body: Buffer.concat(chunks).toString('utf8'),
            }),
          );
        },
      );
      req.on('error', reject);
      req.end();
    });
    expect(hostAttack.status).toBe(403);
    expect(JSON.parse(hostAttack.body).error.code).toBe('ERR_FORBIDDEN_HOST');

    // 2. Cross-origin CSRF on mutating route
    const csrfRes = await fetch(`${srv.baseUrl}/api/pricing`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://attacker.example',
      },
      body: JSON.stringify({ version: 1, models: [] }),
    });
    expect(csrfRes.status).toBe(403);
    expect(((await csrfRes.json()) as { error: { code: string } }).error.code).toBe(
      'ERR_FORBIDDEN_ORIGIN',
    );

    const nullOriginRes = await fetch(`${srv.baseUrl}/api/pricing`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'null',
      },
      body: JSON.stringify({ version: 1, models: [] }),
    });
    expect(nullOriginRes.status).toBe(403);

    // 3. Non-JSON Content-Type rejected with 415
    const plainRes = await fetch(`${srv.baseUrl}/api/usage/ingest`, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain' },
      body: JSON.stringify({ format: 'json', content: '[]' }),
    });
    expect(plainRes.status).toBe(415);
    expect(((await plainRes.json()) as { error: { code: string } }).error.code).toBe(
      'ERR_UNSUPPORTED_MEDIA_TYPE',
    );
  });

  it('blocks enabled SSRF API sources in remote-restricted mode and preserves existing redacted secrets on PUT /api/sources', async () => {
    const remoteSrv = await startServer({ port: 0, host: '0.0.0.0', allowRemoteConfig: false });
    activeServers.push(remoteSrv);

    const ssrfRes = await fetch(`http://127.0.0.1:${remoteSrv.port}/api/sources`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        version: 1,
        sources: [
          {
            id: 'cloud-meta',
            name: 'Cloud Metadata',
            enabled: true,
            input: { kind: 'api', url: 'http://169.254.169.254/latest/meta-data/' },
            mapping: { timestamp: 'ts' },
          },
        ],
      }),
    });
    expect(ssrfRes.status).toBe(403);
    expect(((await ssrfRes.json()) as { error: { code: string } }).error.code).toBe(
      'ERR_REMOTE_SOURCE_FORBIDDEN',
    );

    // Secret preservation on PUT /api/sources when UI sends back ***REDACTED***
    const tmpDir = await makeTempDir();
    const sourcesFile = path.join(tmpDir, 'sources.config.json');
    const localSrv = await startServer({
      port: 0,
      host: '127.0.0.1',
      sourcesConfigPath: sourcesFile,
      sources: [
        {
          id: 'my-api',
          name: 'My API',
          enabled: false,
          input: {
            kind: 'api',
            url: 'https://api.example.com/usage?api_key=real-q-secret',
            auth: { mode: 'bearer', token: 'real-bearer-secret' },
          },
          mapping: { timestamp: 'ts' },
        },
      ],
    });
    activeServers.push(localSrv);

    const getRes = await fetch(`${localSrv.baseUrl}/api/sources`);
    const getJson = (await getRes.json()) as {
      sources: Array<{ input: { url: string; auth?: { token: string } } }>;
    };
    expect(getJson.sources[0].input.auth?.token).toBe(REDACTED_VALUE);

    // Update name while sending back the redacted source object
    const updatedSources = structuredClone(getJson.sources) as Array<
      Record<string, unknown>
    >;
    updatedSources[0].name = 'My API Renamed';
    const putRes = await fetch(`${localSrv.baseUrl}/api/sources`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ version: 1, sources: updatedSources }),
    });
    expect(putRes.status).toBe(200);

    const persisted = JSON.parse(await fs.readFile(sourcesFile, 'utf8')) as {
      sources: Array<{ name: string; input: { url: string; auth: { token: string } } }>;
    };
    expect(persisted.sources[0].name).toBe('My API Renamed');
    expect(persisted.sources[0].input.auth.token).toBe('real-bearer-secret');
    expect(persisted.sources[0].input.url).toContain('real-q-secret');
  });

  it('honors sourceId and filePath hints in POST /api/usage/ingest and neutralizes CSV formula injection in CLI output', async () => {
    const srv = await startServer({ port: 0, host: '127.0.0.1' });
    activeServers.push(srv);

    const ingestRes = await fetch(`${srv.baseUrl}/api/usage/ingest`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        format: 'auto',
        sourceId: 'custom-ui-source',
        filePath: 'C:\\fakepath\\usage.csv',
        content: 'timestamp,model,input_tokens,output_tokens\n2026-03-01T00:00:00Z,gpt-4o,100,50',
      }),
    });
    expect(ingestRes.status).toBe(200);
    const ingestJson = (await ingestRes.json()) as {
      summary: { distinctSources: string[]; recordCount: number };
    };
    expect(ingestJson.summary.recordCount).toBe(1);
    expect(ingestJson.summary.distinctSources).toEqual(['custom-ui-source']);

    // CLI CSV formula injection mitigation
    const tmpDir = await makeTempDir();
    const maliciousCsv = path.join(tmpDir, 'formula.csv');
    await fs.writeFile(
      maliciousCsv,
      'timestamp,source,model,input_tokens,output_tokens\n2026-03-01T00:00:00Z,=CMD|calc!A0,+malicious,100,50\n',
      'utf8',
    );
    const { stdout } = await execFileAsync(
      process.execPath,
      [cliEntry, 'breakdown', '--input', maliciousCsv, '--by', 'model', '--format', 'csv'],
      { encoding: 'utf8' },
    );
    expect(stdout).toContain("'+malicious");
  });
});
