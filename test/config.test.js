import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {
  DEFAULT_APP_DIRECTORY,
  DEFAULT_DOWNLOAD_TIMEOUT_MS,
  DEFAULT_MAX_DOWNLOAD_BYTES,
  DEFAULT_MAX_EXTRACTED_BYTES,
  DEFAULT_REF,
  loadConfig,
  redactSecrets,
} from '../lib/config.js';

describe('config', () => {
  const validEnv = {
    SOURCE_URL: 'https://github.com/acme/private-app',
    SOURCE_TOKEN: 'github_pat_secret_token_12345',
  };

  it('loads required configuration with defaults', () => {
    const cwd = '/tmp/repolift-workspace';
    const config = loadConfig(validEnv, cwd);

    assert.equal(config.owner, 'acme');
    assert.equal(config.repo, 'private-app');
    assert.equal(config.sourceUrl, 'https://github.com/acme/private-app');
    assert.equal(config.token, 'github_pat_secret_token_12345');
    assert.equal(config.ref, DEFAULT_REF);
    assert.equal(config.subdirectory, null);
    assert.equal(config.buildCommand, null);
    assert.equal(config.appDirectory, DEFAULT_APP_DIRECTORY);
    assert.equal(config.appDirectoryPath, path.resolve(cwd, 'app'));
    assert.equal(config.maxDownloadBytes, DEFAULT_MAX_DOWNLOAD_BYTES);
    assert.equal(config.maxExtractedBytes, DEFAULT_MAX_EXTRACTED_BYTES);
    assert.equal(config.downloadTimeoutMs, DEFAULT_DOWNLOAD_TIMEOUT_MS);
  });

  it('accepts optional overrides', () => {
    const cwd = '/tmp/repolift-workspace';
    const config = loadConfig(
      {
        ...validEnv,
        SOURCE_REF: 'release/v2',
        SOURCE_SUBDIRECTORY: 'services/api/',
        BUILD_COMMAND: 'npm ci && npm run build',
        APP_DIRECTORY: 'custom-app',
        MAX_DOWNLOAD_BYTES: '1048576',
        MAX_EXTRACTED_BYTES: '2097152',
        DOWNLOAD_TIMEOUT_MS: '5000',
      },
      cwd
    );

    assert.equal(config.ref, 'release/v2');
    assert.equal(config.subdirectory, 'services/api');
    assert.equal(config.buildCommand, 'npm ci && npm run build');
    assert.equal(config.appDirectory, 'custom-app');
    assert.equal(config.appDirectoryPath, path.resolve(cwd, 'custom-app'));
    assert.equal(config.maxDownloadBytes, 1048576);
    assert.equal(config.maxExtractedBytes, 2097152);
    assert.equal(config.downloadTimeoutMs, 5000);
  });

  it('fails when required environment variables are missing', () => {
    assert.throws(
      () => loadConfig({}, '/tmp/repolift-workspace'),
      (err) => {
        assert.match(err.message, /SOURCE_URL/);
        assert.match(err.message, /SOURCE_TOKEN/);
        return true;
      }
    );
  });

  it('rejects whitespace inside SOURCE_TOKEN without exposing token', () => {
    const badToken = 'token with spaces';
    assert.throws(
      () =>
        loadConfig(
          { SOURCE_URL: validEnv.SOURCE_URL, SOURCE_TOKEN: badToken },
          '/tmp/repolift-workspace'
        ),
      (err) => {
        assert.match(err.message, /Invalid SOURCE_TOKEN/);
        assert.equal(err.message.includes(badToken), false);
        return true;
      }
    );
  });

  it('rejects unsafe SOURCE_SUBDIRECTORY traversal or absolute paths', () => {
    for (const badSubdir of ['../outside', '/etc/passwd', 'apps\\web', 'a/../../b']) {
      assert.throws(
        () =>
          loadConfig(
            { ...validEnv, SOURCE_SUBDIRECTORY: badSubdir },
            '/tmp/repolift-workspace'
          ),
        /Invalid SOURCE_SUBDIRECTORY/
      );
    }
  });

  it('rejects APP_DIRECTORY targeting cwd or filesystem root', () => {
    assert.throws(
      () => loadConfig({ ...validEnv, APP_DIRECTORY: '.' }, '/tmp/repolift-workspace'),
      /Invalid APP_DIRECTORY/
    );
    assert.throws(
      () => loadConfig({ ...validEnv, APP_DIRECTORY: '/' }, '/tmp/repolift-workspace'),
      /Invalid APP_DIRECTORY/
    );
  });

  it('rejects invalid numeric limit overrides', () => {
    assert.throws(
      () => loadConfig({ ...validEnv, MAX_DOWNLOAD_BYTES: '-10' }, '/tmp/repolift-workspace'),
      /Invalid MAX_DOWNLOAD_BYTES/
    );
    assert.throws(
      () => loadConfig({ ...validEnv, DOWNLOAD_TIMEOUT_MS: 'abc' }, '/tmp/repolift-workspace'),
      /Invalid DOWNLOAD_TIMEOUT_MS/
    );
  });

  it('redacts secrets from messages', () => {
    const secret = 'ghp_super_secret_value';
    assert.equal(
      redactSecrets(`Failed with token ${secret} in header`, [secret]),
      'Failed with token [REDACTED] in header'
    );
  });
});

