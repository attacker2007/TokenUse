import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';

const execFileAsync = promisify(execFile);

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../../..');
const cliEntry = path.resolve(__dirname, '../dist/index.js');
const fixturesDir = path.resolve(repoRoot, 'fixtures');

const tempDirs: string[] = [];

async function makeTempDir(prefix = 'tokenuse-cli-test-'): Promise<string> {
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
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true });
  }
});

describe('@tokenuse/cli E2E commands', () => {
  it('runs --help and --version cleanly with exit code 0', async () => {
    const [help, ver] = await Promise.all([
      runCliProc(['--help']),
      runCliProc(['--version']),
    ]);
    expect(help.code).toBe(0);
    expect(help.stdout).toContain('TokenUse CLI');
    expect(help.stdout).toContain('summary');
    expect(help.stdout).toContain('breakdown');

    expect(ver.code).toBe(0);
    expect(ver.stdout.trim()).toMatch(/^\d+\.\d+\.\d+/);
  }, 20_000);

  it('exits 0 with empty summary when no inputs are provided (does not scan home dir)', async () => {
    const [res, tableRes] = await Promise.all([
      runCliProc(['summary', '--format', 'json']),
      runCliProc(['summary']),
    ]);
    expect(res.code).toBe(0);
    const data = JSON.parse(res.stdout) as {
      recordCount: number;
      totalCostUsd: number;
      tokens: { total: number };
    };
    expect(data.recordCount).toBe(0);
    expect(data.totalCostUsd).toBe(0);
    expect(data.tokens.total).toBe(0);

    expect(tableRes.code).toBe(0);
    expect(tableRes.stdout).toContain('No usage records loaded or matched');
  }, 20_000);

  it('computes summary across fixture sources with custom source and pricing overrides', async () => {
    const cfgPath = path.join(fixturesDir, 'tokenuse.config.json');
    const [jsonRes, noOverrideRes, csvRes, tableRes] = await Promise.all([
      runCliProc(['summary', '--config', cfgPath, '--format', 'json']),
      runCliProc([
        'summary',
        '--sources',
        path.join(fixturesDir, 'sources.config.json'),
        '--format',
        'json',
      ]),
      runCliProc(['summary', '--config', cfgPath, '--format', 'csv']),
      runCliProc(['summary', '--config', cfgPath, '--format', 'table']),
    ]);

    expect(jsonRes.code).toBe(0);
    const summary = JSON.parse(jsonRes.stdout) as {
      recordCount: number;
      overrideCount: number;
      unpricedCount: number;
      distinctSources: string[];
      totalCostUsd: number;
      costPicoUsd: string;
      tokens: { total: number };
    };

    // 3 Antigravity + 2 Claude + 4 Codex + 2 Acme = 11
    expect(summary.recordCount).toBe(11);
    expect(summary.overrideCount).toBe(1);
    expect(summary.unpricedCount).toBe(0);
    expect(summary.distinctSources).toEqual([
      'acme-gateway',
      'antigravity-local',
      'claude-local',
      'codex-local',
    ]);
    expect(summary.totalCostUsd).toBeGreaterThan(0);

    // Compare without pricing overrides: acme-2 (gpt-4o) falls back to default gpt-4o (2.5/10/1.25) vs override (5/15/2.5)
    expect(noOverrideRes.code).toBe(0);
    const noOverride = JSON.parse(noOverrideRes.stdout) as {
      unpricedCount: number;
      totalCostUsd: number;
      costPicoUsd: string;
    };
    expect(noOverride.totalCostUsd).toBeLessThan(summary.totalCostUsd);
    expect(BigInt(noOverride.costPicoUsd)).toBeLessThan(BigInt(summary.costPicoUsd));

    // Verify table and csv outputs
    expect(csvRes.code).toBe(0);
    const csvLines = csvRes.stdout.trim().split(/\r?\n/);
    expect(csvLines).toHaveLength(2);
    expect(csvLines[0]).toContain('recordCount,inputTokens');
    expect(csvLines[1]).toContain(String(summary.costPicoUsd));

    expect(tableRes.code).toBe(0);
    expect(tableRes.stdout).toContain('Total Approx Cost (USD)');
    expect(tableRes.stdout).toContain('11');
  }, 20_000);

  it('computes breakdown across dimensions and maintains exact costPicoUsd parity with summary', async () => {
    const cfgPath = path.join(fixturesDir, 'tokenuse.config.json');
    const summaryRes = await runCliProc(['summary', '--config', cfgPath, '--format', 'json']);
    const summary = JSON.parse(summaryRes.stdout) as { costPicoUsd: string; tokens: { total: number } };

    const dimensions = ['model', 'source', 'provider', 'day', 'week', 'month', 'project'] as const;
    const dimResults = await Promise.all(
      dimensions.map((by) =>
        runCliProc([
          'breakdown',
          '--config',
          cfgPath,
          '--by',
          by,
          '--format',
          'json',
        ]).then((res) => ({ by, res })),
      ),
    );

    for (const { by, res } of dimResults) {
      expect(res.code).toBe(0);
      const parsed = JSON.parse(res.stdout) as {
        by: string;
        items: Array<{ costPicoUsd: string; tokens: { total: number } }>;
        summary: { costPicoUsd: string };
      };
      expect(parsed.by).toBe(by);
      expect(parsed.summary.costPicoUsd).toBe(summary.costPicoUsd);
      const sumPico = parsed.items.reduce((acc, row) => acc + BigInt(row.costPicoUsd), 0n);
      const sumTokens = parsed.items.reduce((acc, row) => acc + row.tokens.total, 0);
      expect(sumPico.toString()).toBe(summary.costPicoUsd);
      expect(sumTokens).toBe(summary.tokens.total);
    }

    const csvRes = await runCliProc([
      'breakdown',
      '--config',
      cfgPath,
      '--by',
      'model',
      '--format',
      'csv',
    ]);
    expect(csvRes.code).toBe(0);
    expect(csvRes.stdout).toContain('key,label,recordCount');
  }, 20_000);

  it('supports --input (repeatable and comma-separated) and query filters', async () => {
    const csvFile = path.join(fixturesDir, 'import-usage.csv');
    const jsonFile = path.join(fixturesDir, 'import-usage.json');

    const commaRes = await runCliProc([
      'summary',
      '--input',
      `${csvFile},${jsonFile}`,
      '--format',
      'json',
    ]);
    expect(commaRes.code).toBe(0);
    const commaSummary = JSON.parse(commaRes.stdout) as { recordCount: number };
    expect(commaSummary.recordCount).toBe(5);

    const repeatRes = await runCliProc([
      'summary',
      '--input',
      csvFile,
      '--input',
      jsonFile,
      '--provider',
      'openai',
      '--from',
      '2026-03-02',
      '--to',
      '2026-03-03',
      '--format',
      'json',
    ]);
    expect(repeatRes.code).toBe(0);
    const filtered = JSON.parse(repeatRes.stdout) as {
      recordCount: number;
      distinctModels: string[];
    };
    expect(filtered.recordCount).toBe(2);
    expect(filtered.distinctModels).toEqual(['gpt-4.1-mini', 'gpt-4o-mini']);
  }, 20_000);

  it('runs ingest with diagnostics, --out canonical JSON array, and --strict mode', async () => {
    const tmpDir = await makeTempDir();
    const outPath = path.join(tmpDir, 'out/records.json');
    const cfgPath = path.join(fixturesDir, 'tokenuse.config.json');

    const res = await runCliProc([
      'ingest',
      '--config',
      cfgPath,
      '--out',
      outPath,
      '--format',
      'json',
    ]);
    expect(res.code).toBe(0);
    const payload = JSON.parse(res.stdout) as {
      records: number;
      skipped: number;
      duplicates: number;
      errors: unknown[];
      unpricedModels: string[];
    };
    expect(payload.records).toBe(11);
    expect(payload.errors).toHaveLength(0);
    expect(payload.unpricedModels).toEqual([]);

    const outRecords = JSON.parse(await fs.readFile(outPath, 'utf8')) as Array<{
      id: string;
      costPicoUsd: string;
    }>;
    expect(Array.isArray(outRecords)).toBe(true);
    expect(outRecords).toHaveLength(11);
    expect(outRecords[0].costPicoUsd).toBeDefined();

    // --strict fails when skipped lines exist (claude-session.jsonl has non-usage lines)
    const strictFail = await runCliProc([
      'ingest',
      '--input',
      path.join(fixturesDir, 'claude-session.jsonl'),
      '--strict',
    ]);
    expect(strictFail.code).toBe(1);
  }, 20_000);

  it('redacts inline credentials in sources list while preserving ${ENV_VAR} placeholders', async () => {
    const tmpDir = await makeTempDir();
    const srcFile = path.join(tmpDir, 'sources.json');
    await fs.writeFile(
      srcFile,
      JSON.stringify({
        version: 1,
        sources: [
          {
            id: 'secret-api',
            name: 'Secret API',
            input: {
              kind: 'api',
              url: 'https://user:my-url-pass@api.example.com/usage?api_key=raw-query-secret&env_key=${QUERY_ENV}',
              headers: {
                Authorization: 'Bearer raw-header-secret',
                'X-Custom': 'public-val',
              },
              auth: {
                mode: 'bearer',
                token: 'raw-bearer-token',
              },
              queryParams: {
                token: 'raw-param-secret',
              },
            },
            mapping: { timestamp: 'ts' },
          },
          {
            id: 'env-api',
            name: 'Env API',
            input: {
              kind: 'api',
              url: 'https://api.example.com/usage',
              auth: {
                mode: 'bearer',
                token: '${OPENAI_ADMIN_KEY}',
              },
            },
            mapping: { timestamp: 'ts' },
          },
        ],
      }),
      'utf8',
    );

    const [listRes, valRes] = await Promise.all([
      runCliProc([
        'sources',
        'list',
        '--sources',
        srcFile,
        '--format',
        'json',
      ]),
      runCliProc([
        'sources',
        'validate',
        '--sources',
        path.join(fixturesDir, 'sources.config.json'),
        '--format',
        'json',
      ]),
    ]);
    expect(listRes.code).toBe(0);
    expect(listRes.stdout).not.toContain('my-url-pass');
    expect(listRes.stdout).not.toContain('raw-query-secret');
    expect(listRes.stdout).not.toContain('raw-header-secret');
    expect(listRes.stdout).not.toContain('raw-bearer-token');
    expect(listRes.stdout).not.toContain('raw-param-secret');
    expect(listRes.stdout).toContain('***REDACTED***');
    expect(listRes.stdout).toContain('${OPENAI_ADMIN_KEY}');
    expect(listRes.stdout).toContain('${QUERY_ENV}');

    expect(valRes.code).toBe(0);
    const valJson = JSON.parse(valRes.stdout) as { valid: boolean; sourceCount: number };
    expect(valJson.valid).toBe(true);
    expect(valJson.sourceCount).toBe(5);
  }, 20_000);

  it('supports pricing list and pricing resolve commands', async () => {
    const [listRes, resolveRes, unmappedRes] = await Promise.all([
      runCliProc([
        'pricing',
        'list',
        '--pricing',
        path.join(fixturesDir, 'pricing.config.json'),
        '--format',
        'json',
      ]),
      runCliProc([
        'pricing',
        'resolve',
        'gpt-4o',
        '--pricing',
        path.join(fixturesDir, 'pricing.config.json'),
        '--format',
        'json',
      ]),
      runCliProc([
        'pricing',
        'resolve',
        'totally-unknown-model',
        '--format',
        'json',
      ]),
    ]);
    expect(listRes.code).toBe(0);
    const listJson = JSON.parse(listRes.stdout) as {
      overrides: Array<{ id: string }>;
      effective: Array<{ id: string }>;
    };
    expect(listJson.overrides.map((m) => m.id)).toContain('gpt-4o');
    expect(listJson.overrides.map((m) => m.id)).toContain('acme-llm-v1');

    expect(resolveRes.code).toBe(0);
    const resolved = JSON.parse(resolveRes.stdout) as {
      matched: boolean;
      rule: { id: string; inputPer1M: number };
    };
    expect(resolved.matched).toBe(true);
    expect(resolved.rule.id).toBe('gpt-4o');
    expect(resolved.rule.inputPer1M).toBe(5);

    expect(unmappedRes.code).toBe(0);
    expect(JSON.parse(unmappedRes.stdout).matched).toBe(false);
  }, 20_000);

  it('returns exit codes 1 and 2 for runtime/I/O vs CLI/config schema errors', async () => {
    const tmpDir = await makeTempDir();
    const badJsonFile = path.join(tmpDir, 'bad-sources.json');
    await fs.writeFile(badJsonFile, '{ invalid json', 'utf8');

    const badSchemaFile = path.join(tmpDir, 'bad-schema-pricing.json');
    await fs.writeFile(badSchemaFile, JSON.stringify({ version: 99, models: [] }), 'utf8');

    // Exit 2: unknown command, unknown flag, invalid arg, invalid JSON/schema config
    const exit2Runs = await Promise.all([
      runCliProc(['not-a-command']),
      runCliProc(['summary', '--unknown-flag']),
      runCliProc(['summary', '--format', 'xml']),
      runCliProc(['breakdown', '--by', 'invalid']),
      runCliProc(['serve', '--port', '99999']),
      runCliProc(['sources', 'list', '--sources', badJsonFile]),
      runCliProc(['pricing', 'list', '--pricing', badSchemaFile]),
    ]);
    for (const r of exit2Runs) {
      expect(r.code).toBe(2);
    }

    // Exit 1: missing explicitly passed --input or config file
    const exit1Runs = await Promise.all([
      runCliProc(['summary', '--input', path.join(tmpDir, 'missing.jsonl')]),
      runCliProc(['summary', '--sources', path.join(tmpDir, 'missing-sources.json')]),
    ]);
    for (const r of exit1Runs) {
      expect(r.code).toBe(1);
    }
  }, 20_000);

  it('executes cleanly via the bin/tokenuse.js shim and linked workspace .bin shim', async () => {
    const binShim = path.resolve(__dirname, '../bin/tokenuse.js');
    const [helpRes, verRes] = await Promise.all([
      execFileAsync(process.execPath, [binShim, '--help'], {
        cwd: repoRoot,
        encoding: 'utf8',
      }),
      execFileAsync(process.execPath, [binShim, '--version'], {
        cwd: repoRoot,
        encoding: 'utf8',
      }),
    ]);
    expect(helpRes.stdout).toContain('TokenUse CLI');
    expect(verRes.stdout.trim()).toMatch(/^\d+\.\d+\.\d+/);

    const workspaceBin = path.join(
      repoRoot,
      'node_modules/.bin',
      process.platform === 'win32' ? 'tokenuse.cmd' : 'tokenuse',
    );
    let binExists = false;
    try {
      await fs.access(workspaceBin);
      binExists = true;
    } catch {
      binExists = false;
    }

    if (binExists) {
      const shimRes =
        process.platform === 'win32'
          ? await execFileAsync(
              process.env.ComSpec ?? 'cmd.exe',
              ['/d', '/s', '/c', workspaceBin, '--help'],
              { cwd: repoRoot, encoding: 'utf8' },
            )
          : await execFileAsync(workspaceBin, ['--help'], {
              cwd: repoRoot,
              encoding: 'utf8',
            });
      expect(shimRes.stdout).toContain('TokenUse CLI');
    }
  }, 20_000);

  it('runs sources discover --format json and --out, producing a valid sources config', async () => {
    const tmpHome = await makeTempDir('tokenuse-cli-home-');
    const agLogsDir = path.join(
      tmpHome,
      '.gemini',
      'antigravity',
      'brain',
      'conv-1',
      '.system_generated',
      'logs',
    );
    await fs.mkdir(agLogsDir, { recursive: true });
    await fs.writeFile(
      path.join(agLogsDir, 'transcript.jsonl'),
      JSON.stringify({
        step_index: 1,
        type: 'PLANNER_RESPONSE',
        created_at: '2026-12-15T12:00:00Z',
        model: 'gemini-4-neon-high',
        input_tokens: 100,
        output_tokens: 20,
      }),
      'utf8',
    );

    const outConfig = path.join(tmpHome, 'discovered-sources.json');
    const discoverRes = await runCliProc(
      ['sources', 'discover', '--format', 'json', '--out', outConfig],
      { env: { HOME: tmpHome, USERPROFILE: tmpHome } },
    );
    expect(discoverRes.code).toBe(0);

    const parsed = JSON.parse(discoverRes.stdout) as {
      version: number;
      sources: Array<{ id: string }>;
      discovered: Array<{ id: string; fileCount: number }>;
    };
    expect(parsed.version).toBe(1);
    expect(parsed.sources.map((s) => s.id)).toContain('antigravity-app');
    expect(parsed.discovered.find((d) => d.id === 'antigravity-app')?.fileCount).toBe(1);

    const validateRes = await runCliProc([
      'sources',
      'validate',
      '--sources',
      outConfig,
      '--format',
      'json',
    ]);
    expect(validateRes.code).toBe(0);
    expect(JSON.parse(validateRes.stdout).valid).toBe(true);

    const breakdownRes = await runCliProc(
      ['breakdown', '--by', 'model', '--sources', outConfig, '--format', 'json'],
      { env: { HOME: tmpHome, USERPROFILE: tmpHome } },
    );
    expect(breakdownRes.code).toBe(0);
    const breakdownJson = JSON.parse(breakdownRes.stdout) as {
      items: Array<{ key: string; tokens: { total: number } }>;
    };
    expect(breakdownJson.items).toHaveLength(1);
    expect(breakdownJson.items[0].key).toBe('gemini-4-neon-high');
    expect(breakdownJson.items[0].tokens.total).toBe(120);
  }, 20_000);
});
