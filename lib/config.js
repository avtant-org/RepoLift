import path from 'node:path';
import { parseGitHubRepoUrl, validateGitRef } from './github.js';

export const DEFAULT_REF = 'main';
export const DEFAULT_APP_DIRECTORY = 'app';
export const DEFAULT_MAX_DOWNLOAD_BYTES = 500 * 1024 * 1024; // 500 MiB
export const DEFAULT_MAX_EXTRACTED_BYTES = 1024 * 1024 * 1024; // 1 GiB
export const DEFAULT_DOWNLOAD_TIMEOUT_MS = 120_000; // 2 minutes

/**
 * Redact sensitive strings (e.g. SOURCE_TOKEN) from logs or error messages.
 *
 * @param {string} message
 * @param {Array<string | undefined | null>} secrets
 * @returns {string}
 */
export function redactSecrets(message, secrets = []) {
  let output = String(message ?? '');
  for (const secret of secrets) {
    if (typeof secret === 'string' && secret.length > 0) {
      output = output.split(secret).join('[REDACTED]');
    }
  }
  return output;
}

/**
 * Validate a relative subdirectory path so it cannot escape its parent directory.
 *
 * @param {string} rawSubdir
 * @returns {string}
 */
export function validateSubdirectory(rawSubdir) {
  if (rawSubdir.includes('\0')) {
    throw new Error('Invalid SOURCE_SUBDIRECTORY: path must not contain null bytes.');
  }
  if (rawSubdir.includes('\\')) {
    throw new Error('Invalid SOURCE_SUBDIRECTORY: use forward slashes "/" instead of backslashes "\\".');
  }
  if (path.posix.isAbsolute(rawSubdir) || path.win32.isAbsolute(rawSubdir)) {
    throw new Error('Invalid SOURCE_SUBDIRECTORY: path must be relative to the repository root.');
  }

  const segments = rawSubdir.split('/').filter((seg) => seg.length > 0);
  if (segments.some((seg) => seg === '..')) {
    throw new Error('Invalid SOURCE_SUBDIRECTORY: path must not contain ".." traversal segments.');
  }

  const normalized = path.posix.normalize(rawSubdir).replace(/^\/+|\/+$/g, '');
  if (normalized === '..' || normalized.startsWith('../')) {
    throw new Error('Invalid SOURCE_SUBDIRECTORY: path escapes the repository root.');
  }
  return normalized === '.' ? '' : normalized;
}

function parsePositiveIntEnv(env, name, defaultValue) {
  const raw = env[name];
  if (raw === undefined || String(raw).trim() === '') {
    return defaultValue;
  }
  const trimmed = String(raw).trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new Error(`Invalid ${name}: expected a positive integer, received "${trimmed}".`);
  }
  const value = Number.parseInt(trimmed, 10);
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`Invalid ${name}: value must be a positive safe integer.`);
  }
  return value;
}

/**
 * Load and validate RepoLift configuration exclusively from environment variables.
 *
 * @param {Record<string, string | undefined>} [env]
 * @param {string} [cwd]
 * @returns {object}
 */
export function loadConfig(env = process.env, cwd = process.cwd()) {
  const errors = [];

  const rawSourceUrl = env.SOURCE_URL?.trim() ?? '';
  const rawToken = env.SOURCE_TOKEN?.trim() ?? '';
  const rawRef = env.SOURCE_REF?.trim() || DEFAULT_REF;
  const rawSubdirectory = env.SOURCE_SUBDIRECTORY?.trim() || '';
  const rawBuildCommand = env.BUILD_COMMAND?.trim() || '';
  const rawAppDirectory = env.APP_DIRECTORY?.trim() || DEFAULT_APP_DIRECTORY;

  if (!rawSourceUrl) {
    errors.push('Missing required environment variable: SOURCE_URL.');
  }
  if (!rawToken) {
    errors.push('Missing required environment variable: SOURCE_TOKEN.');
  } else if (/[\s\x00-\x1f\x7f]/.test(rawToken)) {
    errors.push('Invalid SOURCE_TOKEN: token must not contain whitespace or control characters.');
  }

  let repoInfo = null;
  if (rawSourceUrl) {
    try {
      repoInfo = parseGitHubRepoUrl(rawSourceUrl);
    } catch (err) {
      errors.push(err.message);
    }
  }

  let ref = DEFAULT_REF;
  try {
    ref = validateGitRef(rawRef);
  } catch (err) {
    errors.push(err.message);
  }

  let subdirectory = null;
  if (rawSubdirectory) {
    try {
      const normalized = validateSubdirectory(rawSubdirectory);
      subdirectory = normalized.length > 0 ? normalized : null;
    } catch (err) {
      errors.push(err.message);
    }
  }

  let appDirectoryPath = '';
  const resolvedCwd = path.resolve(cwd);
  if (rawAppDirectory.includes('\0')) {
    errors.push('Invalid APP_DIRECTORY: path must not contain null bytes.');
  } else {
    appDirectoryPath = path.resolve(resolvedCwd, rawAppDirectory);
    const root = path.parse(appDirectoryPath).root;
    if (appDirectoryPath === root) {
      errors.push('Invalid APP_DIRECTORY: cannot extract directly into filesystem root.');
    } else if (appDirectoryPath === resolvedCwd) {
      errors.push(
        'Invalid APP_DIRECTORY: cannot extract directly into the RepoLift working directory (use a subdirectory such as "app").'
      );
    }
  }

  let maxDownloadBytes = DEFAULT_MAX_DOWNLOAD_BYTES;
  let maxExtractedBytes = DEFAULT_MAX_EXTRACTED_BYTES;
  let downloadTimeoutMs = DEFAULT_DOWNLOAD_TIMEOUT_MS;

  try {
    maxDownloadBytes = parsePositiveIntEnv(env, 'MAX_DOWNLOAD_BYTES', DEFAULT_MAX_DOWNLOAD_BYTES);
  } catch (err) {
    errors.push(err.message);
  }
  try {
    maxExtractedBytes = parsePositiveIntEnv(env, 'MAX_EXTRACTED_BYTES', DEFAULT_MAX_EXTRACTED_BYTES);
  } catch (err) {
    errors.push(err.message);
  }
  try {
    downloadTimeoutMs = parsePositiveIntEnv(env, 'DOWNLOAD_TIMEOUT_MS', DEFAULT_DOWNLOAD_TIMEOUT_MS);
  } catch (err) {
    errors.push(err.message);
  }

  if (errors.length > 0) {
    throw new Error(`Configuration error:\n- ${errors.join('\n- ')}`);
  }

  return {
    sourceUrl: repoInfo.repositoryUrl,
    owner: repoInfo.owner,
    repo: repoInfo.repo,
    token: rawToken,
    ref,
    subdirectory,
    buildCommand: rawBuildCommand || null,
    appDirectory: rawAppDirectory,
    appDirectoryPath,
    maxDownloadBytes,
    maxExtractedBytes,
    downloadTimeoutMs,
  };
}

