import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runBuild } from '../lib/builder.js';

describe('builder', () => {
  const tempDirs = [];

  async function makeTempDir() {
    const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'repolift-bld-'));
    tempDirs.push(dir);
    return dir;
  }

  afterEach(async () => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      await fs.promises.rm(dir, { recursive: true, force: true });
    }
  });

  it('skips build execution and logs clearly when BUILD_COMMAND is omitted', async () => {
    const dir = await makeTempDir();
    const logs = [];

    const result = await runBuild({
      buildCommand: null,
      workingDirectory: dir,
      logger: { log: (msg) => logs.push(msg), error: () => {} },
    });

    assert.deepEqual(result, { executed: false, skipped: true, exitCode: 0 });
    assert.match(logs.join('\n'), /skipping build execution/i);
  });

  it('executes chained BUILD_COMMAND in the application directory', async () => {
    const dir = await makeTempDir();
    const logs = [];

    const result = await runBuild({
      buildCommand: 'node -e "require(\'fs\').writeFileSync(\'step1.txt\', \'one\')" && node -e "require(\'fs\').writeFileSync(\'step2.txt\', \'two\')"',
      workingDirectory: dir,
      stdio: 'pipe',
      logger: { log: (msg) => logs.push(msg), error: () => {} },
    });

    assert.deepEqual(result, { executed: true, skipped: false, exitCode: 0 });
    assert.equal(await fs.promises.readFile(path.join(dir, 'step1.txt'), 'utf8'), 'one');
    assert.equal(await fs.promises.readFile(path.join(dir, 'step2.txt'), 'utf8'), 'two');
  });

  it('propagates the actual exit code when BUILD_COMMAND fails', async () => {
    const dir = await makeTempDir();

    await assert.rejects(
      () =>
        runBuild({
          buildCommand: 'node -e "process.exit(42)"',
          workingDirectory: dir,
          stdio: 'pipe',
          logger: { log: () => {}, error: () => {} },
        }),
      (err) => {
        assert.equal(err.exitCode, 42);
        assert.match(err.message, /exit code 42/);
        return true;
      }
    );
  });
});

