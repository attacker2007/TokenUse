import { spawn } from 'node:child_process';

export function openBrowserUrl(rawUrl: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return false;
  }

  const safeUrl = parsed.toString();
  try {
    let command: string;
    let args: string[];

    if (process.platform === 'win32') {
      command = 'rundll32.exe';
      args = ['url.dll,FileProtocolHandler', safeUrl];
    } else if (process.platform === 'darwin') {
      command = 'open';
      args = [safeUrl];
    } else {
      command = 'xdg-open';
      args = [safeUrl];
    }

    const child = spawn(command, args, {
      detached: true,
      stdio: 'ignore',
      shell: false,
    });
    child.on('error', () => {
      // Ignore launcher failures on headless environments
    });
    child.unref();
    return true;
  } catch {
    return false;
  }
}
