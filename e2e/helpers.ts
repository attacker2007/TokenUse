import { execFile, spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(__dirname, '..');
export const CLI_ENTRY = path.join(
  REPO_ROOT,
  'packages',
  'cli',
  'dist',
  'index.js',
);
export const FIXTURES_DIR = path.join(REPO_ROOT, 'fixtures');
export const FIXTURES_CONFIG = path.join(FIXTURES_DIR, 'tokenuse.config.json');

export interface CliSummaryJson {
  recordCount: number;
  tokens: {
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
    reasoning: number;
    total: number;
  };
  totalCostUsd: number;
  calculatedCostUsd: number;
  overrideCostUsd: number;
  costPicoUsd: string;
  pricedCount: number;
  unpricedCount: number;
  overrideCount: number;
  unpricedTokens: number;
  unpricedModels: string[];
  distinctModels: string[];
  distinctSources: string[];
  distinctProviders: string[];
}

export interface CliBreakdownRowJson {
  key: string;
  label: string;
  recordCount: number;
  tokens: {
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
    reasoning: number;
    total: number;
  };
  totalCostUsd: number;
  costPicoUsd: string;
  pricedCount: number;
  unpricedCount: number;
  overrideCount: number;
  sharePct: number;
}

export interface CliBreakdownJson {
  by: string;
  items: CliBreakdownRowJson[];
  summary: CliSummaryJson;
}

export async function runCliJson<T>(args: string[]): Promise<T> {
  const { stdout } = await execFileAsync(process.execPath, [CLI_ENTRY, ...args], {
    cwd: REPO_ROOT,
    maxBuffer: 5 * 1024 * 1024,
  });
  return JSON.parse(stdout) as T;
}

export function formatNumberUi(value: number, locale = 'en'): string {
  return new Intl.NumberFormat(locale).format(value);
}

export function formatUsdUi(value: number, locale = 'en'): string {
  const abs = Math.abs(value);
  const maxDigits = abs > 0 && abs < 0.01 ? 6 : abs > 0 && abs < 1 ? 4 : 2;
  const minDigits = 2;
  return new Intl.NumberFormat(locale, {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: minDigits,
    maximumFractionDigits: Math.max(minDigits, maxDigits),
  }).format(value);
}

export function formatPctUi(value: number, locale = 'en'): string {
  return `${new Intl.NumberFormat(locale, {
    minimumFractionDigits: 1,
    maximumFractionDigits: 2,
  }).format(value)}%`;
}

async function getFreePort(): Promise<number> {
  return await new Promise<number>((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (!addr || typeof addr === 'string') {
        srv.close(() => reject(new Error('Failed to allocate port')));
        return;
      }
      const { port } = addr;
      srv.close((err) => {
        if (err) reject(err);
        else resolve(port);
      });
    });
  });
}

export interface IsolatedServerHandle {
  baseUrl: string;
  port: number;
  tempDir: string;
  close: () => Promise<void>;
}

export async function startIsolatedServer(options?: {
  empty?: boolean;
}): Promise<IsolatedServerHandle> {
  const empty = options?.empty ?? false;
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tokenuse-e2e-'));
  const port = await getFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;

  const cliArgs: string[] = [
    CLI_ENTRY,
    'serve',
    '--host',
    '127.0.0.1',
    '--port',
    String(port),
  ];

  if (!empty) {
    fs.cpSync(FIXTURES_DIR, tempDir, { recursive: true });
    cliArgs.push('--config', path.join(tempDir, 'tokenuse.config.json'));
  }

  const logs: string[] = [];
  const child: ChildProcess = spawn(process.execPath, cliArgs, {
    cwd: REPO_ROOT,
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  child.stdout?.on('data', (chunk: Buffer) => {
    logs.push(chunk.toString('utf8'));
  });
  child.stderr?.on('data', (chunk: Buffer) => {
    logs.push(chunk.toString('utf8'));
  });

  const deadline = Date.now() + 15_000;
  let ready = false;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(
        `Isolated server exited early (${child.exitCode}): ${logs.join('')}`,
      );
    }
    try {
      const res = await fetch(`${baseUrl}/api/health`);
      if (res.ok) {
        ready = true;
        break;
      }
    } catch {
      // Wait for server bind
    }
    await new Promise((r) => setTimeout(r, 100));
  }

  if (!ready) {
    child.kill();
    fs.rmSync(tempDir, { recursive: true, force: true });
    throw new Error(`Timed out waiting for isolated server: ${logs.join('')}`);
  }

  return {
    baseUrl,
    port,
    tempDir,
    close: async () => {
      if (child.exitCode === null) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(() => {
            try {
              child.kill('SIGKILL');
            } catch {
              // ignore
            }
            resolve();
          }, 3_000);
          child.once('exit', () => {
            clearTimeout(timer);
            resolve();
          });
          child.kill('SIGTERM');
        });
      }
      fs.rmSync(tempDir, { recursive: true, force: true });
    },
  };
}
