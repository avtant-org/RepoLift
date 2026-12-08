import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Transform } from 'node:stream';
import zlib from 'node:zlib';
import * as tar from 'tar';

export const DEFAULT_MAX_ENTRIES = 100_000;
const ALLOWED_ENTRY_TYPES = new Set(['File', 'Directory']);

function validateEntryPath(rawPath, linkPath) {
  if (typeof rawPath !== 'string' || rawPath.length === 0) {
    throw new Error('Extraction security violation: archive contains an entry with an empty path.');
  }
  if (rawPath.includes('\0') || (linkPath && linkPath.includes('\0'))) {
    throw new Error('Extraction security violation: archive entry path contains null bytes.');
  }
  if (rawPath.includes('\\')) {
    throw new Error(`Extraction security violation: archive entry "${rawPath}" contains backslashes.`);
  }
  if (rawPath.startsWith('/') || /^[A-Za-z]:/.test(rawPath)) {
    throw new Error(`Extraction security violation: absolute path "${rawPath}" is not permitted.`);
  }

  const trimmed = rawPath.replace(/\/+$/, '');
  const segments = trimmed.split('/').filter((seg) => seg.length > 0);
  if (segments.some((seg) => seg === '..')) {
    throw new Error(`Extraction security violation: path traversal detected in "${rawPath}".`);
  }

  // Normalize optional leading "./"
  const cleanSegments = segments[0] === '.' ? segments.slice(1) : segments;
  return cleanSegments;
}

/**
 * Inspect and validate all entries in a .tar.gz archive before writing anything to disk.
 * Ensures no symlinks, hardlinks, path traversals, or excessive uncompressed sizes exist,
 * and determines whether a GitHub top-level wrapper directory should be stripped.
 */
async function inspectArchive({ archivePath, destinationDir, maxExtractedBytes, maxEntries }) {
  let entryCount = 0;
  let totalDeclaredBytes = 0;
  let totalDecompressedBytes = 0;
  const topLevelNames = new Set();
  let topLevelDirectoryCount = 0;
  let topLevelFileCount = 0;
  let hasNestedEntries = false;

  await new Promise((resolve, reject) => {
    let settled = false;
    const rs = fs.createReadStream(archivePath);
    const gunzip = zlib.createGunzip();
    const parser = new tar.Parser({ strict: true });

    const sizeMonitor = new Transform({
      transform(chunk, _encoding, callback) {
        totalDecompressedBytes += chunk.length;
        // Include tar header overhead allowance (512 bytes per entry + padding)
        if (totalDecompressedBytes > maxExtractedBytes + entryCount * 1024 + 65_536) {
          callback(
            new Error(
              `Extraction aborted: decompressed archive stream exceeds limit of ${maxExtractedBytes} bytes.`
            )
          );
          return;
        }
        callback(null, chunk);
      },
    });

    const fail = (err) => {
      if (settled) return;
      settled = true;
      rs.destroy();
      gunzip.destroy();
      sizeMonitor.destroy();
      parser.abort(err);
      reject(err);
    };

    parser.on('entry', (entry) => {
      try {
        entryCount += 1;
        if (entryCount > maxEntries) {
          throw new Error(`Extraction security violation: archive exceeds maximum entry limit (${maxEntries}).`);
        }

        if (!ALLOWED_ENTRY_TYPES.has(entry.type)) {
          throw new Error(
            `Extraction security violation: unsupported or unsafe entry type "${entry.type}" for "${entry.path}".`
          );
        }

        const segments = validateEntryPath(entry.path, entry.linkpath);
        if (segments.length === 0) {
          entry.resume();
          return;
        }

        const top = segments[0];
        topLevelNames.add(top);
        if (segments.length === 1) {
          if (entry.type === 'Directory') {
            topLevelDirectoryCount += 1;
          } else {
            topLevelFileCount += 1;
          }
        } else {
          hasNestedEntries = true;
        }

        const entrySize = Number.isFinite(entry.size) ? entry.size : 0;
        if (entrySize < 0) {
          throw new Error(`Invalid negative entry size for "${entry.path}".`);
        }
        totalDeclaredBytes += entrySize;
        if (totalDeclaredBytes > maxExtractedBytes) {
          throw new Error(
            `Extraction aborted: archive uncompressed size exceeds limit of ${maxExtractedBytes} bytes.`
          );
        }

        entry.resume();
      } catch (err) {
        fail(err);
      }
    });

    rs.on('error', (err) => fail(new Error(`Failed to read archive file: ${err.message}`)));
    gunzip.on('error', (err) => fail(new Error(`Corrupt or invalid gzip archive: ${err.message}`)));
    sizeMonitor.on('error', fail);
    parser.on('error', (err) => {
      const msg = err.message.startsWith('Extraction ') ? err.message : `Corrupt or invalid tar archive: ${err.message}`;
      fail(new Error(msg));
    });
    parser.on('end', () => {
      if (settled) return;
      settled = true;
      resolve();
    });

    rs.pipe(gunzip).pipe(sizeMonitor).pipe(parser);
  });

  if (entryCount === 0 || topLevelNames.size === 0) {
    throw new Error('Archive is empty or contains no extractable entries.');
  }

  // Strip the GitHub-generated top-level wrapper directory (e.g. OWNER-REPO-SHA/)
  const singleTopLevel = topLevelNames.size === 1;
  const shouldStripTopDir =
    singleTopLevel && topLevelFileCount === 0 && (topLevelDirectoryCount > 0 || hasNestedEntries);
  const stripCount = shouldStripTopDir ? 1 : 0;
  const strippedTopDirectory = shouldStripTopDir ? [...topLevelNames][0] : null;

  // Verify destination containment for stripped paths as a second line of defense.
  const resolvedDest = path.resolve(destinationDir);
  if (stripCount === 0 && topLevelNames.size > 0) {
    for (const top of topLevelNames) {
      const target = path.resolve(resolvedDest, top);
      if (target !== resolvedDest && !target.startsWith(resolvedDest + path.sep)) {
        throw new Error(`Extraction security violation: entry "${top}" escapes destination directory.`);
      }
    }
  }

  return {
    entryCount,
    extractedBytes: totalDeclaredBytes,
    stripCount,
    strippedTopDirectory,
  };
}

/**
 * Safely extract a GitHub .tar.gz archive into destinationDir, normalizing away
 * GitHub's auto-generated top-level directory and removing the temporary archive.
 *
 * @param {object} options
 * @param {string} options.archivePath
 * @param {string} options.destinationDir
 * @param {number} [options.maxExtractedBytes]
 * @param {number} [options.maxEntries]
 * @param {boolean} [options.removeArchive]
 * @returns {Promise<{ destinationDir: string, entryCount: number, extractedBytes: number, strippedTopDirectory: string | null }>}
 */
export async function extractArchive({
  archivePath,
  destinationDir,
  maxExtractedBytes = 1024 * 1024 * 1024,
  maxEntries = DEFAULT_MAX_ENTRIES,
  removeArchive = true,
}) {
  let stat;
  try {
    stat = await fs.promises.stat(archivePath);
  } catch {
    throw new Error(`Archive file not found: ${archivePath}`);
  }
  if (!stat.isFile() || stat.size === 0) {
    throw new Error(`Archive file is invalid or empty: ${archivePath}`);
  }

  const resolvedDest = path.resolve(destinationDir);
  const parentDir = path.dirname(resolvedDest);
  await fs.promises.mkdir(parentDir, { recursive: true });

  const inspection = await inspectArchive({
    archivePath,
    destinationDir: resolvedDest,
    maxExtractedBytes,
    maxEntries,
  });

  const stagingDir = path.join(parentDir, `.repolift-extract-${crypto.randomUUID()}`);
  await fs.promises.mkdir(stagingDir, { recursive: true });

  try {
    await tar.extract({
      file: archivePath,
      cwd: stagingDir,
      gzip: true,
      strict: true,
      preservePaths: false,
      unlink: true,
      strip: inspection.stripCount,
      maxDecompressionRatio: 1000,
      filter: (_entryPath, entry) => ALLOWED_ENTRY_TYPES.has(entry.type),
    });

    await fs.promises.rm(resolvedDest, { recursive: true, force: true });
    await fs.promises.rename(stagingDir, resolvedDest);
  } catch (err) {
    await fs.promises.rm(stagingDir, { recursive: true, force: true }).catch(() => {});
    throw new Error(`Archive extraction failed: ${err.message}`);
  }

  if (removeArchive) {
    await fs.promises.rm(archivePath, { force: true }).catch(() => {});
  }

  return {
    destinationDir: resolvedDest,
    entryCount: inspection.entryCount,
    extractedBytes: inspection.extractedBytes,
    strippedTopDirectory: inspection.strippedTopDirectory,
  };
}

