import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

export const DEFAULT_MAX_ENTRIES = 100_000;
const TAR_BLOCK_SIZE = 512;
const MAX_DECOMPRESSION_RATIO = 1000;
const RATIO_CHECK_MIN_BYTES = 64 * 1024;

const TYPE_MAP = new Map([
  ['0', 'File'],
  ['\0', 'File'],
  ['', 'File'],
  ['7', 'File'], // Contiguous file
  ['1', 'Link'], // Hard link
  ['2', 'SymbolicLink'],
  ['3', 'CharacterDevice'],
  ['4', 'BlockDevice'],
  ['5', 'Directory'],
  ['6', 'FIFO'],
]);

function readCString(buf, start, end) {
  const slice = buf.subarray(start, end);
  const zeroIdx = slice.indexOf(0);
  return (zeroIdx === -1 ? slice : slice.subarray(0, zeroIdx)).toString('utf8');
}

function parseOctal(buf, start, end) {
  const raw = readCString(buf, start, end).trim();
  if (!raw) {
    return 0;
  }
  if (!/^[0-7]+$/.test(raw)) {
    throw new Error(`Corrupt or invalid tar archive: invalid octal field "${raw}".`);
  }
  return Number.parseInt(raw, 8);
}

function parseTarSize(buf, start, end) {
  const firstByte = buf[start];
  // GNU/POSIX base-256 binary encoding (high bit set on first byte)
  if ((firstByte & 0x80) !== 0) {
    if ((firstByte & 0x40) !== 0) {
      throw new Error('Corrupt or invalid tar archive: negative entry size is not allowed.');
    }
    let size = BigInt(firstByte & 0x7f);
    for (let i = start + 1; i < end; i += 1) {
      size = (size << 8n) | BigInt(buf[i]);
    }
    if (size > BigInt(Number.MAX_SAFE_INTEGER)) {
      throw new Error('Archive entry size exceeds JavaScript safe integer range.');
    }
    return Number(size);
  }
  return parseOctal(buf, start, end);
}

function isZeroBlock(block) {
  for (let i = 0; i < block.length; i += 1) {
    if (block[i] !== 0) {
      return false;
    }
  }
  return true;
}

function verifyHeaderChecksum(header) {
  const expected = parseOctal(header, 148, 156);
  let unsignedSum = 0;
  for (let i = 0; i < TAR_BLOCK_SIZE; i += 1) {
    unsignedSum += i >= 148 && i < 156 ? 32 : header[i];
  }
  if (unsignedSum !== expected) {
    throw new Error('Corrupt or invalid tar archive: header checksum mismatch.');
  }
}

function parsePaxRecords(buffer) {
  const records = {};
  let offset = 0;
  while (offset < buffer.length) {
    const spaceIdx = buffer.indexOf(0x20, offset);
    if (spaceIdx === -1) {
      break;
    }
    const lenStr = buffer.subarray(offset, spaceIdx).toString('ascii');
    const recordLen = Number.parseInt(lenStr, 10);
    if (!Number.isFinite(recordLen) || recordLen <= 0 || offset + recordLen > buffer.length) {
      throw new Error('Corrupt or invalid tar archive: malformed PAX extended header.');
    }
    const recordBuf = buffer.subarray(spaceIdx + 1, offset + recordLen);
    // Strip trailing '\n'
    const lineBuf =
      recordBuf.length > 0 && recordBuf[recordBuf.length - 1] === 0x0a
        ? recordBuf.subarray(0, recordBuf.length - 1)
        : recordBuf;
    const eqIdx = lineBuf.indexOf(0x3d);
    if (eqIdx !== -1) {
      const key = lineBuf.subarray(0, eqIdx).toString('utf8');
      const value = lineBuf.subarray(eqIdx + 1).toString('utf8');
      records[key] = value;
    }
    offset += recordLen;
  }
  return records;
}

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

  return segments[0] === '.' ? segments.slice(1) : segments;
}

async function writeChunkToStream(stream, chunk) {
  if (!stream.write(chunk)) {
    await new Promise((resolve, reject) => {
      const onDrain = () => {
        cleanup();
        resolve();
      };
      const onError = (err) => {
        cleanup();
        reject(err);
      };
      const cleanup = () => {
        stream.off('drain', onDrain);
        stream.off('error', onError);
      };
      stream.on('drain', onDrain);
      stream.on('error', onError);
    });
  }
}

async function closeWriteStream(stream) {
  await new Promise((resolve, reject) => {
    stream.on('error', reject);
    stream.end(resolve);
  });
}

/**
 * Create an async chunk iterator over a .tar.gz file while checking gzip validity
 * and decompression ratio against zip-bomb attacks.
 */
async function* streamGunzippedTar(archivePath, maxDecompressedBytes) {
  const fileStream = fs.createReadStream(archivePath);
  const gunzip = zlib.createGunzip();

  let compressedBytes = 0;
  let decompressedBytes = 0;

  fileStream.on('data', (chunk) => {
    compressedBytes += chunk.length;
  });

  fileStream.on('error', (err) => {
    gunzip.destroy(new Error(`Failed to read archive file: ${err.message}`));
  });

  fileStream.pipe(gunzip);

  try {
    for await (const chunk of gunzip) {
      decompressedBytes += chunk.length;
      if (
        decompressedBytes > RATIO_CHECK_MIN_BYTES &&
        compressedBytes > 0 &&
        decompressedBytes / compressedBytes > MAX_DECOMPRESSION_RATIO
      ) {
        throw new Error('Extraction aborted: archive exceeded maximum gzip decompression ratio.');
      }
      if (decompressedBytes > maxDecompressedBytes) {
        throw new Error(
          `Extraction aborted: decompressed archive stream exceeds limit of ${maxDecompressedBytes} bytes.`
        );
      }
      yield chunk;
    }
  } catch (err) {
    fileStream.destroy();
    gunzip.destroy();
    if (err.message.startsWith('Extraction ') || err.message.startsWith('Failed to read')) {
      throw err;
    }
    throw new Error(`Corrupt or invalid gzip archive: ${err.message}`);
  }
}

/**
 * Safely extract a GitHub .tar.gz archive into destinationDir, normalizing away
 * GitHub's auto-generated top-level directory and removing the temporary archive.
 * Pure Node.js implementation with zero external dependencies.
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

  const stagingDir = path.join(parentDir, `.repolift-extract-${crypto.randomUUID()}`);
  await fs.promises.mkdir(stagingDir, { recursive: true });

  let entryCount = 0;
  let totalDeclaredBytes = 0;
  const topLevelNames = new Set();
  let topLevelDirectoryCount = 0;
  let topLevelFileCount = 0;
  let hasNestedEntries = false;

  const maxDecompressedStreamBytes = maxExtractedBytes + maxEntries * TAR_BLOCK_SIZE + 65_536;

  try {
    let buffer = Buffer.alloc(0);
    let state = 'header'; // 'header' | 'meta' | 'file' | 'pad' | 'eof'
    let metaType = null;
    let metaChunks = [];
    let metaRemaining = 0;
    let fileRemaining = 0;
    let padRemaining = 0;
    let currentWriteStream = null;
    let nextPaxHeaders = null;
    let nextGnuLongName = null;
    let nextGnuLongLink = null;

    const finalizeActiveStream = async () => {
      if (currentWriteStream) {
        const ws = currentWriteStream;
        currentWriteStream = null;
        await closeWriteStream(ws);
      }
    };

    try {
      for await (const chunk of streamGunzippedTar(archivePath, maxDecompressedStreamBytes)) {
        buffer = buffer.length > 0 ? Buffer.concat([buffer, chunk]) : chunk;

        while (buffer.length > 0 && state !== 'eof') {
          if (state === 'header') {
            if (buffer.length < TAR_BLOCK_SIZE) {
              break;
            }
            const header = buffer.subarray(0, TAR_BLOCK_SIZE);
            buffer = buffer.subarray(TAR_BLOCK_SIZE);

            if (isZeroBlock(header)) {
              state = 'eof';
              break;
            }

            verifyHeaderChecksum(header);

            const rawTypeFlag = String.fromCharCode(header[156]);
            const rawName = readCString(header, 0, 100);
            const rawPrefix = readCString(header, 345, 500);
            const rawLinkName = readCString(header, 157, 257);
            let entrySize = parseTarSize(header, 124, 136);
            const entryMode = parseOctal(header, 100, 108);

            // Handle PAX and GNU extended metadata headers
            if (
              rawTypeFlag === 'g' ||
              rawTypeFlag === 'x' ||
              rawTypeFlag === 'X' ||
              rawTypeFlag === 'L' ||
              rawTypeFlag === 'K'
            ) {
              if (entrySize > 1024 * 1024) {
                throw new Error('Extraction security violation: archive metadata header exceeds 1 MiB.');
              }
              metaType = rawTypeFlag;
              metaRemaining = entrySize;
              metaChunks = [];
              padRemaining = (TAR_BLOCK_SIZE - (entrySize % TAR_BLOCK_SIZE)) % TAR_BLOCK_SIZE;
              state = metaRemaining > 0 ? 'meta' : padRemaining > 0 ? 'pad' : 'header';
              continue;
            }

            let fullPath = rawPrefix ? `${rawPrefix}/${rawName}` : rawName;
            let linkPath = rawLinkName;

            if (nextGnuLongName !== null) {
              fullPath = nextGnuLongName;
              nextGnuLongName = null;
            }
            if (nextGnuLongLink !== null) {
              linkPath = nextGnuLongLink;
              nextGnuLongLink = null;
            }
            if (nextPaxHeaders) {
              if (typeof nextPaxHeaders.path === 'string') {
                fullPath = nextPaxHeaders.path;
              }
              if (typeof nextPaxHeaders.linkpath === 'string') {
                linkPath = nextPaxHeaders.linkpath;
              }
              if (typeof nextPaxHeaders.size === 'string' && /^\d+$/.test(nextPaxHeaders.size)) {
                entrySize = Number.parseInt(nextPaxHeaders.size, 10);
              }
              nextPaxHeaders = null;
            }

            entryCount += 1;
            if (entryCount > maxEntries) {
              throw new Error(
                `Extraction security violation: archive exceeds maximum entry limit (${maxEntries}).`
              );
            }

            const entryType = TYPE_MAP.get(rawTypeFlag);
            if (!entryType || (entryType !== 'File' && entryType !== 'Directory')) {
              const label = entryType ?? `Unknown(${rawTypeFlag})`;
              throw new Error(
                `Extraction security violation: unsupported or unsafe entry type "${label}" for "${fullPath}".`
              );
            }

            const segments = validateEntryPath(fullPath, linkPath);
            if (segments.length === 0) {
              padRemaining = (TAR_BLOCK_SIZE - (entrySize % TAR_BLOCK_SIZE)) % TAR_BLOCK_SIZE;
              fileRemaining = entrySize;
              state = fileRemaining > 0 ? 'file' : padRemaining > 0 ? 'pad' : 'header';
              continue;
            }

            const top = segments[0];
            topLevelNames.add(top);
            if (segments.length === 1) {
              if (entryType === 'Directory') {
                topLevelDirectoryCount += 1;
              } else {
                topLevelFileCount += 1;
              }
            } else {
              hasNestedEntries = true;
            }

            totalDeclaredBytes += entrySize;
            if (totalDeclaredBytes > maxExtractedBytes) {
              throw new Error(
                `Extraction aborted: archive uncompressed size exceeds limit of ${maxExtractedBytes} bytes.`
              );
            }

            const relativeEntryPath = segments.join(path.sep);
            const targetPath = path.resolve(stagingDir, relativeEntryPath);
            if (targetPath !== stagingDir && !targetPath.startsWith(stagingDir + path.sep)) {
              throw new Error(
                `Extraction security violation: entry "${fullPath}" escapes extraction directory.`
              );
            }

            if (entryType === 'Directory') {
              await fs.promises.mkdir(targetPath, { recursive: true });
              padRemaining = (TAR_BLOCK_SIZE - (entrySize % TAR_BLOCK_SIZE)) % TAR_BLOCK_SIZE;
              state = padRemaining > 0 ? 'pad' : 'header';
              continue;
            }

            await fs.promises.mkdir(path.dirname(targetPath), { recursive: true });
            const safeMode = (entryMode & 0o777) | 0o600;
            padRemaining = (TAR_BLOCK_SIZE - (entrySize % TAR_BLOCK_SIZE)) % TAR_BLOCK_SIZE;

            if (entrySize === 0) {
              const fh = await fs.promises.open(targetPath, 'w', safeMode);
              await fh.close();
              state = padRemaining > 0 ? 'pad' : 'header';
            } else {
              currentWriteStream = fs.createWriteStream(targetPath, { flags: 'w', mode: safeMode });
              fileRemaining = entrySize;
              state = 'file';
            }
          } else if (state === 'meta') {
            const take = Math.min(metaRemaining, buffer.length);
            metaChunks.push(buffer.subarray(0, take));
            buffer = buffer.subarray(take);
            metaRemaining -= take;

            if (metaRemaining === 0) {
              const metaBuf = Buffer.concat(metaChunks);
              metaChunks = [];
              if (metaType === 'x' || metaType === 'X') {
                nextPaxHeaders = { ...(nextPaxHeaders || {}), ...parsePaxRecords(metaBuf) };
              } else if (metaType === 'L') {
                nextGnuLongName = metaBuf.toString('utf8').replace(/\0+$/, '');
              } else if (metaType === 'K') {
                nextGnuLongLink = metaBuf.toString('utf8').replace(/\0+$/, '');
              }
              // 'g' (pax_global_header) is ignored intentionally
              metaType = null;
              state = padRemaining > 0 ? 'pad' : 'header';
            }
          } else if (state === 'file') {
            const take = Math.min(fileRemaining, buffer.length);
            const slice = buffer.subarray(0, take);
            buffer = buffer.subarray(take);
            fileRemaining -= take;

            if (currentWriteStream) {
              await writeChunkToStream(currentWriteStream, slice);
            }

            if (fileRemaining === 0) {
              await finalizeActiveStream();
              state = padRemaining > 0 ? 'pad' : 'header';
            }
          } else if (state === 'pad') {
            const take = Math.min(padRemaining, buffer.length);
            buffer = buffer.subarray(take);
            padRemaining -= take;
            if (padRemaining === 0) {
              state = 'header';
            }
          }
        }
      }
    } catch (err) {
      currentWriteStream?.destroy();
      currentWriteStream = null;
      throw err;
    }

    if (state !== 'eof' && (state !== 'header' || buffer.length > 0)) {
      throw new Error('Corrupt or invalid tar archive: unexpected end of archive stream.');
    }

    if (entryCount === 0 || topLevelNames.size === 0) {
      throw new Error('Archive is empty or contains no extractable entries.');
    }

    const singleTopLevel = topLevelNames.size === 1;
    const shouldStripTopDir =
      singleTopLevel && topLevelFileCount === 0 && (topLevelDirectoryCount > 0 || hasNestedEntries);
    const strippedTopDirectory = shouldStripTopDir ? [...topLevelNames][0] : null;
    const promotionSource = strippedTopDirectory
      ? path.join(stagingDir, strippedTopDirectory)
      : stagingDir;

    await fs.promises.rm(resolvedDest, { recursive: true, force: true });
    await fs.promises.rename(promotionSource, resolvedDest);
  } catch (err) {
    throw new Error(`Archive extraction failed: ${err.message}`);
  } finally {
    await fs.promises.rm(stagingDir, { recursive: true, force: true }).catch(() => {});
  }

  if (removeArchive) {
    await fs.promises.rm(archivePath, { force: true }).catch(() => {});
  }

  return {
    destinationDir: resolvedDest,
    entryCount,
    extractedBytes: totalDeclaredBytes,
    strippedTopDirectory: topLevelNames.size === 1 && topLevelFileCount === 0 && (topLevelDirectoryCount > 0 || hasNestedEntries)
      ? [...topLevelNames][0]
      : null,
  };
}
