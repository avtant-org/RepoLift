import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildArchiveUrl,
  buildGitHubHeaders,
  parseGitHubRepoUrl,
  validateGitRef,
} from '../lib/github.js';

describe('github URL parsing and archive API helpers', () => {
  it('parses standard GitHub HTTPS repository URLs', () => {
    assert.deepEqual(parseGitHubRepoUrl('https://github.com/octocat/Hello-World'), {
      owner: 'octocat',
      repo: 'Hello-World',
      repositoryUrl: 'https://github.com/octocat/Hello-World',
    });

    assert.deepEqual(parseGitHubRepoUrl('https://github.com/my-org/my.service_1.git/'), {
      owner: 'my-org',
      repo: 'my.service_1',
      repositoryUrl: 'https://github.com/my-org/my.service_1',
    });
  });

  it('rejects non-HTTPS, non-GitHub, and malformed repository URLs', () => {
    assert.throws(() => parseGitHubRepoUrl(''), /Invalid SOURCE_URL/);
    assert.throws(() => parseGitHubRepoUrl('not-a-url'), /Invalid SOURCE_URL/);
    assert.throws(() => parseGitHubRepoUrl('http://github.com/org/repo'), /unsupported protocol/);
    assert.throws(() => parseGitHubRepoUrl('https://gitlab.com/org/repo'), /unsupported host/);
    assert.throws(
      () => parseGitHubRepoUrl('https://user:pass@github.com/org/repo'),
      /credentials must not be embedded/
    );
    assert.throws(
      () => parseGitHubRepoUrl('https://github.com/org/repo/tree/main'),
      /expected URL path \/OWNER\/REPOSITORY/
    );
    assert.throws(
      () => parseGitHubRepoUrl('https://github.com/org/repo?foo=bar'),
      /query parameters/
    );
  });

  it('validates repository owner and name rules', () => {
    assert.throws(() => parseGitHubRepoUrl('https://github.com/-bad/repo'), /Invalid repository owner/);
    assert.throws(() => parseGitHubRepoUrl('https://github.com/bad-/repo'), /Invalid repository owner/);
    assert.throws(() => parseGitHubRepoUrl('https://github.com/bad_owner/repo'), /Invalid repository owner/);
    assert.throws(() => parseGitHubRepoUrl('https://github.com/org/bad!repo'), /Invalid repository name/);
    assert.throws(() => parseGitHubRepoUrl('https://github.com/org/.git'), /Invalid repository name/);
  });

  it('builds GitHub archive tarball URLs and headers', () => {
    assert.equal(
      buildArchiveUrl('acme', 'app', 'main'),
      'https://api.github.com/repos/acme/app/tarball/main'
    );
    assert.equal(
      buildArchiveUrl('acme', 'app', 'feature/api-v2'),
      'https://api.github.com/repos/acme/app/tarball/feature/api-v2'
    );
    assert.deepEqual(buildGitHubHeaders('secret-token'), {
      Authorization: 'Bearer secret-token',
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'RepoLift/1.0',
    });
  });

  it('rejects invalid Git refs', () => {
    assert.throws(() => validateGitRef(''), /Invalid SOURCE_REF/);
    assert.throws(() => validateGitRef('../main'), /Invalid SOURCE_REF/);
    assert.throws(() => validateGitRef('/main'), /Invalid SOURCE_REF/);
    assert.throws(() => validateGitRef('main branch'), /Invalid SOURCE_REF/);
  });
});
