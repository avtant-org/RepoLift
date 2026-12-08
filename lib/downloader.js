import fs from 'node:fs';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { buildGitHubHeaders } from './github.js';
import { redactSecrets } from './config.js';

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const MAX_REDIRECTS = 5;

function sanitizeUrlForLogs(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return '[URL]';
  }
}

function buildHttpError(status, statusText, response) {
  if (status === 401) {
    return new Error(
      'GitHub authentication failed (HTTP 401): SOURCE_TOKEN is invalid, expired, or revoked.'
    );
  }
  if (status === 403) {
    const remaining = response.headers?.get?.('x-ratelimit-remaining');
    if (remaining === '0') {
      return new Error(
        'GitHub API rate limit exceeded (HTTP 403): please wait before retrying or check token rate limits.'
      );
    }
    return new Error(
      'GitHub access denied (HTTP 403): SOURCE_TOKEN lacks permission to access this repository.'
    );
  }
  if (status === 404) {
    return new Error(
      'Repository or reference not found (HTTP 404): verify SOURCE_URL, SOURCE_REF, and ensure SOURCE_TOKEN has "Contents: Read-only" access to this private repository.'
    );
  }
  const safeStatusText = statusText ? ` ${statusText}` : '';
  return new Error(`GitHub archive download failed with HTTP ${status}${safeStatusText}.`);
}

function toNodeReadable(body) {
  if (!body) {
    return null;
  }
  if (typeof body.getReader === 'function') {
    return Readable.fromWeb(body);
  }
  return body;
}

/**
 * Download a repository tarball from GitHub as a stream, following redirects safely
 * without leaking Authorization headers or secrets.
 *
 * @param {object} options
 * @param {string} options.archiveUrl
 * @param {string} options.token
 * @param {string} options.destinationPath
 * @param {number} [options.maxDownloadBytes]
 * @param {number} [options.timeoutMs]
 * @param {typeof globalThis.fetch} [options.fetchImpl]
 * @param {boolean} [options.allowInsecureHttp]
 * @returns {Promise<{ filePath: string, bytesDownloaded: number }>}
 */
export async function downloadArchive({
  archiveUrl,
  token,
  destinationPath,
  maxDownloadBytes = 500 * 1024 * 1024,
  timeoutMs = 120_000,
  fetchImpl = globalThis.fetch,
  allowInsecureHttp = false,
}) {
  if (typeof fetchImpl !== 'function') {
    throw new Error('Native fetch() is unavailable in this Node.js runtime. Node.js 18+ is required.');
  }

  const initialOrigin = new URL(archiveUrl).origin;
  const controller = new AbortController();
  let timedOut = false;

  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort(new Error(`Download timed out after ${timeoutMs}ms.`));
  }, timeoutMs);
  timer.unref?.();

  let currentUrl = archiveUrl;
  let finalResponse = null;

  try {
    for (let redirectCount = 0; redirectCount <= MAX_REDIRECTS; redirectCount += 1) {
      const parsedCurrent = new URL(currentUrl);
      if (parsedCurrent.protocol !== 'https:' && !(allowInsecureHttp && parsedCurrent.protocol === 'http:')) {
        throw new Error(`Unsafe redirect protocol "${parsedCurrent.protocol}" while downloading archive.`);
      }

      // Only send Authorization to the initial GitHub API origin; never leak it across cross-origin redirects.
      const isInitialOrigin = parsedCurrent.origin === initialOrigin;
      const headers = isInitialOrigin
        ? buildGitHubHeaders(token)
        : {
            Accept: 'application/octet-stream, application/gzip, */*',
            'User-Agent': 'RepoLift/1.0',
          };

      let response;
      try {
        response = await fetchImpl(currentUrl, {
          method: 'GET',
          headers,
          redirect: 'manual',
          signal: controller.signal,
        });
      } catch (err) {
        if (timedOut) {
          throw new Error(`Download timed out after ${timeoutMs}ms.`);
        }
        throw new Error(
          `Network error while contacting ${sanitizeUrlForLogs(currentUrl)}: ${redactSecrets(err.message, [token])}`
        );
      }

      if (REDIRECT_STATUSES.has(response.status)) {
        await response.body?.cancel?.().catch(() => {});
        const location = response.headers?.get?.('location');
        if (!location) {
          throw new Error(`Received HTTP ${response.status} redirect without a Location header.`);
        }
        if (redirectCount === MAX_REDIRECTS) {
          throw new Error(`Too many HTTP redirects (more than ${MAX_REDIRECTS}) while downloading archive.`);
        }
        try {
          currentUrl = new URL(location, currentUrl).toString();
        } catch {
          throw new Error('Received malformed redirect Location URL from GitHub.');
        }
        continue;
      }

      if (!response.ok) {
        await response.body?.cancel?.().catch(() => {});
        throw buildHttpError(response.status, response.statusText, response);
      }

      finalResponse = response;
      break;
    }

    if (!finalResponse) {
      throw new Error('Failed to obtain archive response from GitHub.');
    }

    const contentLengthHeader = finalResponse.headers?.get?.('content-length');
    if (contentLengthHeader) {
      const contentLength = Number.parseInt(contentLengthHeader, 10);
      if (Number.isFinite(contentLength) && contentLength > maxDownloadBytes) {
        await finalResponse.body?.cancel?.().catch(() => {});
        throw new Error(
          `Archive download aborted: Content-Length (${contentLength} bytes) exceeds maximum limit of ${maxDownloadBytes} bytes.`
        );
      }
    }

    const readable = toNodeReadable(finalResponse.body);
    if (!readable) {
      throw new Error('GitHub archive response did not contain a readable body stream.');
    }

    await fs.promises.mkdir(path.dirname(destinationPath), { recursive: true });

    let bytesDownloaded = 0;
    const sizeGuard = new Transform({
      transform(chunk, _encoding, callback) {
        bytesDownloaded += chunk.length;
        if (bytesDownloaded > maxDownloadBytes) {
          callback(
            new Error(
              `Archive download aborted: stream size exceeded maximum limit of ${maxDownloadBytes} bytes.`
            )
          );
          return;
        }
        callback(null, chunk);
      },
    });

    const fileStream = fs.createWriteStream(destinationPath, { flags: 'w' });

    try {
      await pipeline(readable, sizeGuard, fileStream, { signal: controller.signal });
    } catch (err) {
      await fs.promises.rm(destinationPath, { force: true }).catch(() => {});
      if (timedOut) {
        throw new Error(`Download timed out after ${timeoutMs}ms.`);
      }
      throw new Error(redactSecrets(err.message, [token]));
    }

    if (bytesDownloaded === 0) {
      await fs.promises.rm(destinationPath, { force: true }).catch(() => {});
      throw new Error('Downloaded archive is empty (0 bytes).');
    }

    return {
      filePath: destinationPath,
      bytesDownloaded,
    };
  } catch (err) {
    await fs.promises.rm(destinationPath, { force: true }).catch(() => {});
    throw new Error(redactSecrets(err.message, [token]));
  } finally {
    clearTimeout(timer);
  }
}
