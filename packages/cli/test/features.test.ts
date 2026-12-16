import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import { startServer, type TokenUseServer } from '../src/index.js';

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../../..');
const cliEntry = path.resolve(__dirname, '../dist/index.js');
const fixturesConfig = path.resolve(repoRoot, 'fixtures/tokenuse.config.json');

const activeServers: TokenUseServer[] = [];
const tempDirs: string[] = [];

async function makeTempDir(prefix = 'tokenuse-feat-'): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

async function runCliProc(
  args: string[],
  options: { cwd?: string; env?: NodeJS.ProcessEnv } = {},
): Promise<{ code: number; stdout: string; stderr: string }> {
  try {
    const res = await execFileAsync(process.execPath, [cliEntry, ...args], {
      cwd: options.cwd ?? repoRoot,
      env: { ...process.env, ...options.env },
      encoding: 'utf8',
    });
    return { code: 0, stdout: res.stdout, stderr: res.stderr };
  } catch (err) {
    const e = err as { code?: number; stdout?: string; stderr?: string };
    return {
      code: typeof e.code === 'number' ? e.code : 1,
      stdout: e.stdout ?? '',
      stderr: e.stderr ?? '',
    };
  }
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

describe('CLI & Server Features (init, budget gates, refresh, SSE, watch)', () => {
  it('scaffolds config files via tokenuse init and blocks overwrite without --force', async () => {
    const tmpHome = await makeTempDir();
    const outDir = await makeTempDir();

    const first = await runCliProc(['init', '--out', outDir, '--format', 'json'], {
      env: { HOME: tmpHome, USERPROFILE: tmpHome },
    });
    expect(first.code).toBe(0);
    const json = JSON.parse(first.stdout) as {
      ok: boolean;
      configPath: string;
      sourcesPath: string;
    };
    expect(json.ok).toBe(true);
    expect(json.configPath).toBe(path.join(outDir, 'tokenuse.config.json'));
    expect(json.sourcesPath).toBe(path.join(outDir, 'sources.config.json'));

    const second = await runCliProc(['init', '--out', outDir], {
      env: { HOME: tmpHome, USERPROFILE: tmpHome },
    });
    expect(second.code).toBe(1);
    expect(second.stderr).toContain('ERR_CONFIG_EXISTS');

    const forced = await runCliProc(['init', '--out', outDir, '--force'], {
      env: { HOME: tmpHome, USERPROFILE: tmpHome },
    });
    expect(forced.code).toBe(0);
  }, 20_000);

  it('enforces --max-cost and --max-tokens budget gates with exit code 3', async () => {
    const [okRes, costFail, tokFail] = await Promise.all([
      runCliProc(['summary', '--config', fixturesConfig, '--max-cost', '10', '--max-tokens', '1000000']),
      runCliProc(['summary', '--config', fixturesConfig, '--max-cost', '0.01']),
      runCliProc(['breakdown', '--config', fixturesConfig, '--by', 'model', '--max-tokens', '100']),
    ]);

    expect(okRes.code).toBe(0);
    expect(costFail.code).toBe(3);
    expect(costFail.stderr).toContain('Budget exceeded');
    expect(tokFail.code).toBe(3);
    expect(tokFail.stderr).toContain('Token budget exceeded');
  }, 20_000);

  it('serves /api/meta, POST /api/refresh, SSE /api/events, and --watch live reloads', async () => {
    const tmpDir = await makeTempDir();
    const logFile = path.join(tmpDir, 'live.jsonl');
    await fs.writeFile(
      logFile,
      `${JSON.stringify({ timestamp: '2026-03-01T00:00:00Z', model: 'gpt-4o', input_tokens: 100, output_tokens: 50 })}\n`,
      'utf8',
    );

    const srv = await startServer({
      port: 0,
      host: '127.0.0.1',
      watch: true,
      activeInputs: [logFile],
      sourcesBaseDir: tmpDir,
    });
    activeServers.push(srv);

    // Initial refresh to populate from activeInputs
    await srv.refresh();
    const metaRes = await fetch(`${srv.baseUrl}/api/meta`);
    expect(metaRes.status).toBe(200);
    const metaJson = (await metaRes.json()) as {
      watchEnabled: boolean;
      authRequired: boolean;
      hasConfiguredSources: boolean;
    };
    expect(metaJson.watchEnabled).toBe(true);
    expect(metaJson.authRequired).toBe(false);
    expect(metaJson.hasConfiguredSources).toBe(true);

    // Subscribe to SSE /api/events and trigger POST /api/refresh after appending a new record
    const eventsReceived: string[] = [];
    const ssePromise = new Promise<void>((resolve, reject) => {
      const req = http.get(`${srv.baseUrl}/api/events`, (res) => {
        res.setEncoding('utf8');
        res.on('data', (chunk: string) => {
          eventsReceived.push(chunk);
          if (eventsReceived.join('').includes('event: usage-updated')) {
            req.destroy();
            resolve();
          }
        });
      });
      req.on('error', (err) => {
        if (!eventsReceived.join('').includes('event: usage-updated')) {
          reject(err);
        }
      });
    });

    await new Promise((r) => setTimeout(r, 150));
    await fs.appendFile(
      logFile,
      `${JSON.stringify({ timestamp: '2026-03-02T00:00:00Z', model: 'gpt-4o', input_tokens: 200, output_tokens: 100 })}\n`,
      'utf8',
    );

    const refreshRes = await fetch(`${srv.baseUrl}/api/refresh`, { method: 'POST' });
    expect(refreshRes.status).toBe(200);
    const refreshJson = (await refreshRes.json()) as {
      ok: boolean;
      summary: { recordCount: number };
    };
    expect(refreshJson.ok).toBe(true);
    expect(refreshJson.summary.recordCount).toBe(2);

    await ssePromise;
    expect(eventsReceived.join('')).toContain('event: usage-updated');
  }, 20_000);
});
