import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { extractArchive } from '../lib/extractor.js';

function createTarHeader(name, size, typeflag, linkname = '', prefix = '') {
  const buf = Buffer.alloc(512);
  buf.write(name, 0, 100, 'utf8');
  buf.write(typeflag === '5' ? '0000755\0' : '0000644\0', 100, 8, 'ascii');
  buf.write('0000000\0', 108, 8, 'ascii');
  buf.write('0000000\0', 116, 8, 'ascii');
  buf.write(size.toString(8).padStart(11, '0') + '\0', 124, 12, 'ascii');
  buf.write('00000000000\0', 136, 12, 'ascii');
  buf.write('        ', 148, 8, 'ascii');
  buf.write(typeflag, 156, 1, 'ascii');
  if (linkname) {
    buf.write(linkname, 157, 100, 'utf8');
  }
  buf.write('ustar\0', 257, 6, 'ascii');
  buf.write('00', 263, 2, 'ascii');
  if (prefix) {
    buf.write(prefix, 345, 155, 'utf8');
  }

  let checksum = 0;
  for (let i = 0; i < 512; i += 1) {
    checksum += buf[i];
  }
  buf.write(checksum.toString(8).padStart(6, '0') + '\0 ', 148, 8, 'ascii');
  return buf;
}

function buildPaxRecord(key, value) {
  const body = `${key}=${value}\n`;
  let len = Buffer.byteLength(body) + 2;
  while (true) {
    const line = `${len} ${body}`;
    const byteLen = Buffer.byteLength(line);
    if (byteLen === len) {
      return line;
    }
    len = byteLen;
  }
}

function buildTarGz(entries) {
  const chunks = [];
  for (const entry of entries) {
    const content = entry.content !== undefined ? Buffer.from(entry.content) : Buffer.alloc(0);
    chunks.push(
      createTarHeader(entry.name, content.length, entry.typeflag, entry.linkname, entry.prefix)
    );
    if (content.length > 0) {
      chunks.push(content);
      const remainder = content.length % 512;
      if (remainder !== 0) {
        chunks.push(Buffer.alloc(512 - remainder));
      }
    }
  }
  chunks.push(Buffer.alloc(1024));
  return zlib.gzipSync(Buffer.concat(chunks));
}

describe('extractor', () => {
  const tempDirs = [];

  async function makeTempDir() {
    const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'repolift-ext-'));
    tempDirs.push(dir);
    return dir;
  }

  afterEach(async () => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      await fs.promises.rm(dir, { recursive: true, force: true });
    }
  });

  it('extracts GitHub archive directly into APP_DIRECTORY, strips wrapper folder, and removes temp archive', async () => {
    const base = await makeTempDir();
    const archivePath = path.join(base, 'repo.tar.gz');
    const appDir = path.join(base, 'app');

    // Pre-populate stale file to verify clean replacement
    await fs.promises.mkdir(appDir, { recursive: true });
    await fs.promises.writeFile(path.join(appDir, 'stale.txt'), 'old');

    const tgz = buildTarGz([
      { name: 'pax_global_header', typeflag: 'g', content: '52 comment=deadbeef\n' },
      { name: 'acme-app-1a2b3c4/', typeflag: '5' },
      { name: 'acme-app-1a2b3c4/package.json', typeflag: '0', content: '{"name":"demo"}' },
      { name: 'acme-app-1a2b3c4/src/', typeflag: '5' },
      { name: 'acme-app-1a2b3c4/src/index.js', typeflag: '0', content: 'console.log("ok");' },
    ]);
    await fs.promises.writeFile(archivePath, tgz);

    const result = await extractArchive({
      archivePath,
      destinationDir: appDir,
    });

    assert.equal(result.strippedTopDirectory, 'acme-app-1a2b3c4');
    assert.equal(fs.existsSync(archivePath), false);
    assert.equal(fs.existsSync(path.join(appDir, 'stale.txt')), false);
    assert.equal(fs.existsSync(path.join(appDir, 'acme-app-1a2b3c4')), false);
    assert.equal(await fs.promises.readFile(path.join(appDir, 'package.json'), 'utf8'), '{"name":"demo"}');
    assert.equal(
      await fs.promises.readFile(path.join(appDir, 'src', 'index.js'), 'utf8'),
      'console.log("ok");'
    );
  });

  it('rejects path traversal, absolute paths, backslashes, symlinks, hardlinks, and FIFOs', async () => {
    const base = await makeTempDir();
    const maliciousCases = [
      {
        label: 'path traversal',
        entries: [
          { name: 'acme-app-sha/', typeflag: '5' },
          { name: 'acme-app-sha/../../escaped.txt', typeflag: '0', content: 'pwn' },
        ],
        pattern: /path traversal/,
      },
      {
        label: 'absolute path',
        entries: [{ name: '/etc/evil.txt', typeflag: '0', content: 'pwn' }],
        pattern: /absolute path/,
      },
      {
        label: 'backslash path',
        entries: [{ name: 'acme-app-sha\\evil.txt', typeflag: '0', content: 'pwn' }],
        pattern: /backslashes/,
      },
      {
        label: 'symbolic link',
        entries: [
          { name: 'acme-app-sha/', typeflag: '5' },
          { name: 'acme-app-sha/link', typeflag: '2', linkname: '/etc/passwd' },
        ],
        pattern: /SymbolicLink/,
      },
      {
        label: 'hard link',
        entries: [
          { name: 'acme-app-sha/', typeflag: '5' },
          { name: 'acme-app-sha/hardlink', typeflag: '1', linkname: '/etc/passwd' },
        ],
        pattern: /Link/,
      },
      {
        label: 'FIFO special file',
        entries: [
          { name: 'acme-app-sha/', typeflag: '5' },
          { name: 'acme-app-sha/pipe', typeflag: '6' },
        ],
        pattern: /FIFO/,
      },
    ];

    for (const testCase of maliciousCases) {
      const archivePath = path.join(base, `${testCase.label.replace(/\s+/g, '-')}.tar.gz`);
      const appDir = path.join(base, `app-${testCase.label.replace(/\s+/g, '-')}`);
      await fs.promises.writeFile(archivePath, buildTarGz(testCase.entries));

      await assert.rejects(
        () =>
          extractArchive({
            archivePath,
            destinationDir: appDir,
          }),
        testCase.pattern,
        `Expected ${testCase.label} to be rejected`
      );
      assert.equal(fs.existsSync(appDir), false);
    }
  });

  it('enforces maxExtractedBytes limit', async () => {
    const base = await makeTempDir();
    const archivePath = path.join(base, 'large.tar.gz');
    const appDir = path.join(base, 'app');

    await fs.promises.writeFile(
      archivePath,
      buildTarGz([
        { name: 'acme-app-sha/', typeflag: '5' },
        { name: 'acme-app-sha/big.bin', typeflag: '0', content: 'x'.repeat(2048) },
      ])
    );

    await assert.rejects(
      () =>
        extractArchive({
          archivePath,
          destinationDir: appDir,
          maxExtractedBytes: 1024,
        }),
      /exceeds limit/
    );
  });

  it('fails gracefully on corrupt or invalid archives', async () => {
    const base = await makeTempDir();
    const archivePath = path.join(base, 'corrupt.tar.gz');
    const appDir = path.join(base, 'app');

    await fs.promises.writeFile(archivePath, 'this is not a gzip archive');

    await assert.rejects(
      () =>
        extractArchive({
          archivePath,
          destinationDir: appDir,
        }),
      /Corrupt or invalid/
    );

    const badTarPath = path.join(base, 'bad-checksum.tar.gz');
    await fs.promises.writeFile(badTarPath, zlib.gzipSync(Buffer.alloc(512, 0x41)));
    await assert.rejects(
      () =>
        extractArchive({
          archivePath: badTarPath,
          destinationDir: appDir,
        }),
      /Corrupt or invalid tar archive/
    );
  });

  it('supports PAX extended headers, ustar prefix, GNU LongLink, and zero-byte files', async () => {
    const base = await makeTempDir();
    const archivePath = path.join(base, 'extended.tar.gz');
    const appDir = path.join(base, 'app');

    const longRelPath =
      'acme-app-sha/very/deeply/nested/directory/structure/with/over/one/hundred/characters/in/total/long-file-name.txt';
    const gnuLongPath =
      'acme-app-sha/gnu/long/path/' + 'segment/'.repeat(12) + 'gnu-file.txt';

    const tgz = buildTarGz([
      { name: 'acme-app-sha/', typeflag: '5' },
      { name: 'acme-app-sha/.gitkeep', typeflag: '0', content: '' },
      { name: 'prefixed.txt', prefix: 'acme-app-sha/sub', typeflag: '0', content: 'from-prefix' },
      {
        name: 'PaxHeader/long',
        typeflag: 'x',
        content: buildPaxRecord('path', longRelPath),
      },
      { name: 'truncated-name', typeflag: '0', content: 'from-pax' },
      { name: '././@LongLink', typeflag: 'L', content: `${gnuLongPath}\0` },
      { name: 'truncated-gnu', typeflag: '0', content: 'from-gnu' },
    ]);
    await fs.promises.writeFile(archivePath, tgz);

    await extractArchive({
      archivePath,
      destinationDir: appDir,
    });

    assert.equal(await fs.promises.readFile(path.join(appDir, '.gitkeep'), 'utf8'), '');
    assert.equal(
      await fs.promises.readFile(path.join(appDir, 'sub', 'prefixed.txt'), 'utf8'),
      'from-prefix'
    );
    assert.equal(
      await fs.promises.readFile(
        path.join(
          appDir,
          'very/deeply/nested/directory/structure/with/over/one/hundred/characters/in/total/long-file-name.txt'
        ),
        'utf8'
      ),
      'from-pax'
    );
    assert.equal(
      await fs.promises.readFile(
        path.join(appDir, 'gnu/long/path/' + 'segment/'.repeat(12) + 'gnu-file.txt'),
        'utf8'
      ),
      'from-gnu'
    );
  });
});

