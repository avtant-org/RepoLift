import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { prepareApplication } from '../lib/validator.js';

describe('validator (application preparation)', () => {
  const originalCwd = process.cwd();
  const tempDirs = [];

  async function makeTempDir() {
    const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'repolift-val-'));
    tempDirs.push(dir);
    return dir;
  }

  afterEach(async () => {
    process.chdir(originalCwd);
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      await fs.promises.rm(dir, { recursive: true, force: true });
    }
  });

  it('prepares root application directory and changes working directory', async () => {
    const appDir = await makeTempDir();
    await fs.promises.writeFile(path.join(appDir, 'main.py'), 'print("hi")');

    const result = await prepareApplication({ appDirectoryPath: appDir });
    const realAppDir = await fs.promises.realpath(appDir);

    assert.equal(result.applicationDir, appDir);
    assert.equal(process.cwd(), realAppDir);
  });

  it('resolves SOURCE_SUBDIRECTORY and changes working directory into it', async () => {
    const appDir = await makeTempDir();
    const subDir = path.join(appDir, 'packages', 'backend');
    await fs.promises.mkdir(subDir, { recursive: true });
    await fs.promises.writeFile(path.join(subDir, 'go.mod'), 'module example.com/app');

    const result = await prepareApplication({
      appDirectoryPath: appDir,
      subdirectory: 'packages/backend',
    });

    assert.equal(result.applicationDir, subDir);
    assert.equal(process.cwd(), await fs.promises.realpath(subDir));
  });

  it('fails clearly when SOURCE_SUBDIRECTORY is missing or not a directory', async () => {
    const appDir = await makeTempDir();
    await fs.promises.writeFile(path.join(appDir, 'README.md'), '# hello');

    await assert.rejects(
      () => prepareApplication({ appDirectoryPath: appDir, subdirectory: 'missing/dir' }),
      /was not found/
    );

    await assert.rejects(
      () => prepareApplication({ appDirectoryPath: appDir, subdirectory: 'README.md' }),
      /is not a directory/
    );
  });

  it('fails when application directory has no files', async () => {
    const appDir = await makeTempDir();
    await fs.promises.mkdir(path.join(appDir, 'empty-nested'));

    await assert.rejects(
      () => prepareApplication({ appDirectoryPath: appDir }),
      /contains no application files/
    );
  });
});

