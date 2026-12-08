import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import { deploy } from '../deploy.js';

const REPOLIFT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function createTarHeader(name, size, typeflag) {
  const buf = Buffer.alloc(512);
  buf.write(name, 0, 100, 'utf8');
  buf.write(typeflag === '5' ? '0000755\0' : '0000644\0', 100, 8, 'ascii');
  buf.write('0000000\0', 108, 8, 'ascii');
  buf.write('0000000\0', 116, 8, 'ascii');
  buf.write(size.toString(8).padStart(11, '0') + '\0', 124, 12, 'ascii');
  buf.write('00000000000\0', 136, 12, 'ascii');
  buf.write('        ', 148, 8, 'ascii');
  buf.write(typeflag, 156, 1, 'ascii');
  buf.write('ustar\0', 257, 6, 'ascii');
  buf.write('00', 263, 2, 'ascii');

  let checksum = 0;
  for (let i = 0; i < 512; i += 1) checksum += buf[i];
  buf.write(checksum.toString(8).padStart(6, '0') + '\0 ', 148, 8, 'ascii');
  return buf;
}

function buildRepoTarGz(entries) {
  const chunks = [];
  for (const entry of entries) {
    const content = entry.content ? Buffer.from(entry.content) : Buffer.alloc(0);
    chunks.push(createTarHeader(entry.name, content.length, entry.typeflag));
    if (content.length > 0) {
      chunks.push(content);
      const rem = content.length % 512;
      if (rem !== 0) chunks.push(Buffer.alloc(512 - rem));
    }
  }
  chunks.push(Buffer.alloc(1024));
  return zlib.gzipSync(Buffer.concat(chunks));
}

function startServer(handler) {
  return new Promise((resolve, reject) => {
    const server = http.createServer(handler);
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        url: `http://127.0.0.1:${addr.port}`,
        close: () =>
          new Promise((res) => {
            server.closeAllConnections?.();
            server.close(res);
          }),
      });
    });
  });
}

describe('end-to-end deploy pipeline', () => {
  const originalCwd = process.cwd();
  const cleanups = [];

  afterEach(async () => {
    process.chdir(originalCwd);
    while (cleanups.length > 0) {
      const fn = cleanups.pop();
      await fn();
    }
  });

  it('downloads via mocked GitHub API redirect, normalizes directory, selects subdirectory, and runs BUILD_COMMAND', async () => {
    const token = 'github_pat_e2e_secret_001';
    const archiveBuffer = buildRepoTarGz([
      { name: 'acme-monorepo-9999999/', typeflag: '5' },
      { name: 'acme-monorepo-9999999/README.md', typeflag: '0', content: '# Monorepo' },
      { name: 'acme-monorepo-9999999/services/', typeflag: '5' },
      { name: 'acme-monorepo-9999999/services/web/', typeflag: '5' },
      { name: 'acme-monorepo-9999999/services/web/app.txt', typeflag: '0', content: 'hello-world' },
    ]);

    const codeload = await startServer((req, res) => {
      assert.equal(req.headers.authorization, undefined);
      res.writeHead(200, {
        'Content-Type': 'application/x-gzip',
        'Content-Length': String(archiveBuffer.length),
      });
      res.end(archiveBuffer);
    });
    cleanups.push(codeload.close);

    const githubApi = await startServer((req, res) => {
      assert.equal(req.url, '/repos/acme/monorepo/tarball/v1.2.3');
      assert.equal(req.headers.authorization, `Bearer ${token}`);
      res.writeHead(302, { Location: `${codeload.url}/download/tarball` });
      res.end();
    });
    cleanups.push(githubApi.close);

    const workspace = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'repolift-e2e-'));
    cleanups.push(() => fs.promises.rm(workspace, { recursive: true, force: true }));

    const logs = [];
    const result = await deploy({
      env: {
        SOURCE_URL: 'https://github.com/acme/monorepo',
        SOURCE_TOKEN: token,
        SOURCE_REF: 'v1.2.3',
        SOURCE_SUBDIRECTORY: 'services/web',
        APP_DIRECTORY: 'deployed-app',
        BUILD_COMMAND: 'node -e "const fs=require(\'fs\'); fs.writeFileSync(\'built.txt\', fs.readFileSync(\'app.txt\', \'utf8\').toUpperCase())"',
      },
      cwd: workspace,
      apiBaseUrl: githubApi.url,
      allowInsecureHttp: true,
      logger: { log: (msg) => logs.push(msg), error: () => {} },
    });

    const expectedSubdir = path.join(workspace, 'deployed-app', 'services', 'web');
    assert.equal(result.applicationDir, expectedSubdir);
    assert.equal(process.cwd(), await fs.promises.realpath(expectedSubdir));
    assert.equal(
      await fs.promises.readFile(path.join(expectedSubdir, 'built.txt'), 'utf8'),
      'HELLO-WORLD'
    );
    assert.equal(logs.join('\n').includes(token), false);
  });

  it('skips build when BUILD_COMMAND is unset and propagates build failure exit code', async () => {
    const token = 'github_pat_e2e_secret_002';
    const archiveBuffer = buildRepoTarGz([
      { name: 'acme-app-111/', typeflag: '5' },
      { name: 'acme-app-111/index.txt', typeflag: '0', content: 'ok' },
    ]);

    const githubApi = await startServer((_req, res) => {
      res.writeHead(200, { 'Content-Length': String(archiveBuffer.length) });
      res.end(archiveBuffer);
    });
    cleanups.push(githubApi.close);

    const workspace = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'repolift-e2e-'));
    cleanups.push(() => fs.promises.rm(workspace, { recursive: true, force: true }));

    const silentLogger = { log: () => {}, error: () => {} };

    const skipped = await deploy({
      env: {
        SOURCE_URL: 'https://github.com/acme/app',
        SOURCE_TOKEN: token,
      },
      cwd: workspace,
      apiBaseUrl: githubApi.url,
      allowInsecureHttp: true,
      logger: silentLogger,
    });
    assert.equal(skipped.build.skipped, true);

    await assert.rejects(
      () =>
        deploy({
          env: {
            SOURCE_URL: 'https://github.com/acme/app',
            SOURCE_TOKEN: token,
            BUILD_COMMAND: 'node -e "process.exit(17)"',
          },
          cwd: workspace,
          apiBaseUrl: githubApi.url,
          allowInsecureHttp: true,
          logger: silentLogger,
        }),
      (err) => {
        assert.equal(err.exitCode, 17);
        return true;
      }
    );
  });

  it('CLI entrypoint exits non-zero on missing configuration without leaking secrets', () => {
    const token = 'github_pat_cli_secret_never_print';
    const proc = spawnSync(process.execPath, [path.join(REPOLIFT_ROOT, 'deploy.js')], {
      cwd: REPOLIFT_ROOT,
      env: {
        ...process.env,
        SOURCE_URL: '',
        SOURCE_TOKEN: token,
      },
      encoding: 'utf8',
    });

    assert.equal(proc.status, 1);
    assert.match(proc.stderr, /SOURCE_URL/);
    assert.equal(proc.stderr.includes(token), false);
    assert.equal(proc.stdout.includes(token), false);
  });
});
