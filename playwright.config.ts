import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium, defineConfig, devices } from '@playwright/test';

function resolveLocalChromiumExecutable(): string | undefined {
  const candidates: string[] = [];

  if (process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH) {
    candidates.push(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH);
  }

  try {
    const pwDefault = chromium.executablePath();
    if (pwDefault) {
      candidates.push(pwDefault);
    }
  } catch {
    // Ignore if default Playwright browser cache is absent
  }

  if (process.platform === 'win32') {
    const localAppData = process.env.LOCALAPPDATA ?? '';
    const programFiles = process.env.ProgramFiles ?? 'C:\\Program Files';
    const programFilesX86 =
      process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)';

    if (localAppData) {
      const msPlaywrightDir = path.join(localAppData, 'ms-playwright');
      if (fs.existsSync(msPlaywrightDir)) {
        for (const entry of fs.readdirSync(msPlaywrightDir)) {
          if (entry.startsWith('chromium-')) {
            candidates.push(
              path.join(msPlaywrightDir, entry, 'chrome-win64', 'chrome.exe'),
            );
          } else if (entry.startsWith('chromium_headless_shell-')) {
            candidates.push(
              path.join(
                msPlaywrightDir,
                entry,
                'chrome-headless-shell-win64',
                'chrome-headless-shell.exe',
              ),
            );
          }
        }
      }
    }

    candidates.push(
      path.join(programFiles, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.join(programFilesX86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.join(
        programFilesX86,
        'Microsoft',
        'Edge',
        'Application',
        'msedge.exe',
      ),
      path.join(programFiles, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    );
  } else if (process.platform === 'darwin') {
    const msPlaywrightDir = path.join(
      os.homedir(),
      'Library',
      'Caches',
      'ms-playwright',
    );
    if (fs.existsSync(msPlaywrightDir)) {
      for (const entry of fs.readdirSync(msPlaywrightDir)) {
        if (entry.startsWith('chromium-')) {
          candidates.push(
            path.join(
              msPlaywrightDir,
              entry,
              'chrome-mac-arm64',
              'Google Chrome for Testing.app',
              'Contents',
              'MacOS',
              'Google Chrome for Testing',
            ),
            path.join(
              msPlaywrightDir,
              entry,
              'chrome-mac',
              'Chromium.app',
              'Contents',
              'MacOS',
              'Chromium',
            ),
          );
        }
      }
    }
    candidates.push(
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    );
  } else {
    const msPlaywrightDir = path.join(os.homedir(), '.cache', 'ms-playwright');
    if (fs.existsSync(msPlaywrightDir)) {
      for (const entry of fs.readdirSync(msPlaywrightDir)) {
        if (entry.startsWith('chromium-')) {
          candidates.push(
            path.join(msPlaywrightDir, entry, 'chrome-linux', 'chrome'),
            path.join(msPlaywrightDir, entry, 'chrome-linux64', 'chrome'),
          );
        }
      }
    }
    candidates.push(
      '/usr/bin/chromium',
      '/usr/bin/chromium-browser',
      '/usr/bin/google-chrome',
    );
  }

  for (const candidate of candidates) {
    if (candidate && fs.existsSync(candidate)) {
      return candidate;
    }
  }

  return undefined;
}

const executablePath = resolveLocalChromiumExecutable();

export default defineConfig({
  testDir: './e2e',
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  timeout: 45_000,
  expect: {
    timeout: 10_000,
  },
  reporter: [['list']],
  use: {
    baseURL: 'http://127.0.0.1:4179',
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
  },
  projects: [
    {
      name: 'chromium',
      use: {
        ...devices['Desktop Chrome'],
        launchOptions: {
          ...(executablePath ? { executablePath } : {}),
          headless: true,
        },
      },
    },
  ],
  webServer: {
    command:
      'node packages/cli/dist/index.js serve --config fixtures/tokenuse.config.json --host 127.0.0.1 --port 4179',
    url: 'http://127.0.0.1:4179/api/health',
    reuseExistingServer: !process.env.CI,
    timeout: 30_000,
  },
});
