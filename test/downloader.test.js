import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { downloadArchive } from '../lib/downloader.js';

function startServer(handler) {
  return new Promise((resolve, reject) => {
    const server = http.createServer(handler);
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        server,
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

describe('downloader', () => {
  const cleanups = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop();
      await fn();
    }
  });

  it('streams archive and strips Authorization header on cross-origin redirects', async () => {
    const payload = Buffer.from('mock-tar-gz-binary-payload');
    const token = 'ghp_secret_download_token';
    let apiHeaders = null;
    let codeloadHeaders = null;

    const codeloadServer = await startServer((req, res) => {
      codeloadHeaders = req.headers;
      res.writeHead(200, {
        'Content-Type': 'application/x-gzip',
        'Content-Length': String(payload.length),
      });
      res.end(payload);
    });
    cleanups.push(codeloadServer.close);

    const apiServer = await startServer((req, res) => {
      if (req.url === '/repos/acme/app/tarball/main') {
        apiHeaders = req.headers;
        res.writeHead(302, {
          Location: `${codeloadServer.url}/acme/app/legacy.tar.gz/main?token=signed_temp`,
        });
        res.end();
        return;
      }
      res.writeHead(404).end();
    });
    cleanups.push(apiServer.close);

    const tempDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'repolift-dl-'));
    cleanups.push(() => fs.promises.rm(tempDir, { recursive: true, force: true }));
    const dest = path.join(tempDir, 'archive.tar.gz');

    const result = await downloadArchive({
      archiveUrl: `${apiServer.url}/repos/acme/app/tarball/main`,
      token,
      destinationPath: dest,
      allowInsecureHttp: true,
    });

    assert.equal(result.bytesDownloaded, payload.length);
    assert.deepEqual(await fs.promises.readFile(dest), payload);
    assert.equal(apiHeaders.authorization, `Bearer ${token}`);
    assert.equal(apiHeaders.accept, 'application/vnd.github+json');
    assert.equal(apiHeaders['x-github-api-version'], '2022-11-28');
    assert.equal(codeloadHeaders.authorization, undefined);
  });

  it('preserves Authorization on same-origin redirects before final download', async () => {
    const payload = Buffer.from('same-origin-tar-gz');
    const token = 'ghp_same_origin_token';
    const authHeadersSeen = [];

    const apiServer = await startServer((req, res) => {
      authHeadersSeen.push(req.headers.authorization);
      if (req.url === '/repos/old/app/tarball/main') {
        res.writeHead(301, { Location: '/repos/new/app/tarball/main' });
        res.end();
        return;
      }
      res.writeHead(200, { 'Content-Length': String(payload.length) });
      res.end(payload);
    });
    cleanups.push(apiServer.close);

    const tempDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'repolift-dl-'));
    cleanups.push(() => fs.promises.rm(tempDir, { recursive: true, force: true }));
    const dest = path.join(tempDir, 'archive.tar.gz');

    const result = await downloadArchive({
      archiveUrl: `${apiServer.url}/repos/old/app/tarball/main`,
      token,
      destinationPath: dest,
      allowInsecureHttp: true,
    });

    assert.equal(result.bytesDownloaded, payload.length);
    assert.deepEqual(authHeadersSeen, [`Bearer ${token}`, `Bearer ${token}`]);
  });

  it('reports clear authentication, permission, and not-found errors without leaking token', async () => {
    const token = 'ghp_never_expose_me_999';

    for (const [status, headers, expectedPattern] of [
      [401, {}, /HTTP 401/],
      [403, { 'x-ratelimit-remaining': '0' }, /rate limit exceeded/],
      [403, {}, /access denied \(HTTP 403\)/],
      [404, {}, /not found \(HTTP 404\)/],
      [502, {}, /HTTP 502/],
    ]) {
      const server = await startServer((_req, res) => {
        res.writeHead(status, headers);
        res.end(JSON.stringify({ message: 'error' }));
      });
      cleanups.push(server.close);

      const tempDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'repolift-dl-'));
      cleanups.push(() => fs.promises.rm(tempDir, { recursive: true, force: true }));
      const dest = path.join(tempDir, 'archive.tar.gz');

      await assert.rejects(
        () =>
          downloadArchive({
            archiveUrl: `${server.url}/repos/acme/app/tarball/main`,
            token,
            destinationPath: dest,
            allowInsecureHttp: true,
          }),
        (err) => {
          assert.match(err.message, expectedPattern);
          assert.equal(err.message.includes(token), false);
          return true;
        }
      );
    }
  });

  it('rejects excessive redirects and insecure http redirects by default', async () => {
    const token = 'ghp_redirect_token';
    let count = 0;

    const loopServer = await startServer((_req, res) => {
      count += 1;
      res.writeHead(302, { Location: `/step-${count}` });
      res.end();
    });
    cleanups.push(loopServer.close);

    const tempDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'repolift-dl-'));
    cleanups.push(() => fs.promises.rm(tempDir, { recursive: true, force: true }));

    await assert.rejects(
      () =>
        downloadArchive({
          archiveUrl: `${loopServer.url}/start`,
          token,
          destinationPath: path.join(tempDir, 'loop.tar.gz'),
          allowInsecureHttp: true,
        }),
      /Too many HTTP redirects/
    );

    const mockFetch = async () =>
      new Response(null, {
        status: 302,
        headers: { Location: 'http://insecure.example.com/archive.tar.gz' },
      });

    await assert.rejects(
      () =>
        downloadArchive({
          archiveUrl: 'https://api.github.com/repos/acme/app/tarball/main',
          token,
          destinationPath: path.join(tempDir, 'insecure.tar.gz'),
          fetchImpl: mockFetch,
          allowInsecureHttp: false,
        }),
      /Unsafe redirect protocol/
    );
  });

  it('enforces maxDownloadBytes on streaming responses and cleans up partial files', async () => {
    const server = await startServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/x-gzip' }); // No Content-Length
      res.write(Buffer.alloc(600, 0x61));
      res.end(Buffer.alloc(600, 0x62));
    });
    cleanups.push(server.close);

    const tempDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'repolift-dl-'));
    cleanups.push(() => fs.promises.rm(tempDir, { recursive: true, force: true }));
    const dest = path.join(tempDir, 'oversize.tar.gz');

    await assert.rejects(
      () =>
        downloadArchive({
          archiveUrl: `${server.url}/repos/acme/app/tarball/main`,
          token: 'ghp_tok',
          destinationPath: dest,
          maxDownloadBytes: 512,
          allowInsecureHttp: true,
        }),
      /exceeded maximum limit of 512 bytes/
    );

    assert.equal(fs.existsSync(dest), false);
  });

  it('enforces timeoutMs and redacts token on network errors', async () => {
    const slowServer = await startServer((_req, _res) => {
      // Intentionally never respond
    });
    cleanups.push(slowServer.close);

    const tempDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'repolift-dl-'));
    cleanups.push(() => fs.promises.rm(tempDir, { recursive: true, force: true }));

    await assert.rejects(
      () =>
        downloadArchive({
          archiveUrl: `${slowServer.url}/repos/acme/app/tarball/main`,
          token: 'ghp_timeout_token',
          destinationPath: path.join(tempDir, 'timeout.tar.gz'),
          timeoutMs: 100,
          allowInsecureHttp: true,
        }),
      /Download timed out/
    );

    const token = 'ghp_network_err_token';
    await assert.rejects(
      () =>
        downloadArchive({
          archiveUrl: 'https://api.github.com/repos/acme/app/tarball/main',
          token,
          destinationPath: path.join(tempDir, 'neterr.tar.gz'),
          fetchImpl: async () => {
            throw new Error(`connect ECONNREFUSED using ${token}`);
          },
        }),
      (err) => {
        assert.match(err.message, /Network error/);
        assert.equal(err.message.includes(token), false);
        return true;
      }
    );
  });
});
