import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const runtime = path.join(repo, '.runtime');
const artifacts = path.join(repo, '.test-artifacts');
const dataDir = path.join(artifacts, 'data');
const ytDlpBin = process.env.YTDLP_BIN ?? path.join(runtime, 'yt-dlp');
const denoBin = process.env.DENO_BIN ?? path.join(runtime, 'deno');
const serverPort = 3100;
const baseOrigin = `http://localhost:${serverPort}`;

function log(message) {
  console.log(`[e2e] ${message}`);
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForServer() {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${baseOrigin}/api/health`);
      if (res.ok) return;
    } catch {
      // retry
    }
    await wait(300);
  }
  throw new Error('ReelGate test server did not start');
}

async function run() {
  if (!fs.existsSync(ytDlpBin)) {
    throw new Error(`yt-dlp binary not found at ${ytDlpBin}. Set YTDLP_BIN or place it in .runtime/yt-dlp.`);
  }
  if (!fs.existsSync(denoBin)) {
    throw new Error(`Deno binary not found at ${denoBin}. Set DENO_BIN or place it in .runtime/deno.`);
  }
  fs.mkdirSync(artifacts, { recursive: true });
  fs.mkdirSync(runtime, { recursive: true });
  fs.rmSync(dataDir, { recursive: true, force: true });
  fs.mkdirSync(dataDir, { recursive: true });

  let server = null;
  let exitCode = 1;

  try {
    const serverLog = fs.openSync(path.join(artifacts, 'server.log'), 'w');
    server = spawn(process.execPath, [path.join(repo, 'dist/server.mjs')], {
      cwd: repo,
      env: {
        ...process.env,
        NODE_ENV: 'test',
        PORT: String(serverPort),
        HOST: '127.0.0.1',
        PUBLIC_ORIGIN: baseOrigin,
        RP_ID: 'localhost',
        DATA_DIR: dataDir,
        STATIC_DIR: path.join(repo, 'dist/public'),
        YTDLP_PATH: ytDlpBin,
        DENO_PATH: denoBin,
        LINK_ENCRYPTION_KEY: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
        INSTAGRAM_DOWNLOAD_TIMEOUT_MS: '80000',
        SETUP_CODE: 'TEST-SETUP-CODE',
      },
      stdio: ['ignore', serverLog, serverLog],
    });
    await waitForServer();
    log('ReelGate test server is ready.');

    const playwright = spawn(
      process.execPath,
      [path.join(repo, 'node_modules/@playwright/test/cli.js'), 'test'],
      {
        cwd: repo,
        env: {
          ...process.env,
          TEST_BASE_URL: baseOrigin,
          REELGATE_TEST_DB: path.join(dataDir, 'reelgate.db'),
        },
        stdio: 'inherit',
      },
    );
    exitCode = await new Promise((resolve) => {
      playwright.on('exit', (code) => resolve(code ?? 1));
      playwright.on('error', () => resolve(1));
    });
  } finally {
    if (server) {
      server.kill('SIGTERM');
      await wait(400);
      if (!server.killed) server.kill('SIGKILL');
    }
    process.exit(exitCode);
  }
}

run().catch((err) => {
  console.error(`[e2e] ${err instanceof Error ? err.message : err}`);
  process.exit(1);
});
