import { spawn } from 'node:child_process';

const server = spawn(process.execPath, ['node_modules/vite/bin/vite.js', 'preview', '--port', '4173', '--strictPort'], {
  stdio: 'pipe',
});

async function waitForServer(url, timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error('Preview server did not start in time.');
}

let exitCode = 1;
try {
  await waitForServer('http://localhost:4173/');
  exitCode = await new Promise((resolve) => {
    const child = spawn(
      process.execPath,
      ['node_modules/@playwright/test/cli.js', 'test', ...process.argv.slice(2)],
      {
        stdio: 'inherit',
        env: { ...process.env, PLAYWRIGHT_NO_WEBSERVER: '1' },
      },
    );
    child.on('exit', (code) => resolve(code ?? 1));
  });
} finally {
  server.kill('SIGKILL');
}
process.exit(exitCode);
