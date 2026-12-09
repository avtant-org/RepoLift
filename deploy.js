#!/usr/bin/env node
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig, redactSecrets } from './lib/config.js';
import { buildArchiveUrl } from './lib/github.js';
import { downloadArchive } from './lib/downloader.js';
import { extractArchive } from './lib/extractor.js';
import { prepareApplication } from './lib/validator.js';
import { runBuild } from './lib/builder.js';

/**
 * Run the complete RepoLift deployment pipeline.
 *
 * @param {object} [options]
 * @param {Record<string, string | undefined>} [options.env]
 * @param {string} [options.cwd]
 * @param {string} [options.apiBaseUrl]
 * @param {typeof globalThis.fetch} [options.fetchImpl]
 * @param {boolean} [options.allowInsecureHttp]
 * @param {boolean} [options.changeDirectory]
 * @param {Pick<Console, 'log' | 'error'>} [options.logger]
 * @returns {Promise<{ config: object, archiveUrl: string, bytesDownloaded: number, extraction: object, applicationDir: string, build: object }>}
 */
export async function deploy({
  env = process.env,
  cwd = process.cwd(),
  apiBaseUrl,
  fetchImpl = globalThis.fetch,
  allowInsecureHttp = false,
  changeDirectory = true,
  logger = console,
} = {}) {
  const config = loadConfig(env, cwd);
  const archiveUrl = buildArchiveUrl(config.owner, config.repo, config.ref, apiBaseUrl);
  const tempArchivePath = path.join(
    os.tmpdir(),
    `repolift-${process.pid}-${crypto.randomUUID()}.tar.gz`
  );

  logger.log(`[RepoLift] Preparing deployment for ${config.owner}/${config.repo} (ref: ${config.ref})`);
  logger.log(`[RepoLift] Downloading repository archive from ${archiveUrl}`);

  try {
    const downloadResult = await downloadArchive({
      archiveUrl,
      token: config.token,
      destinationPath: tempArchivePath,
      maxDownloadBytes: config.maxDownloadBytes,
      timeoutMs: config.downloadTimeoutMs,
      fetchImpl,
      allowInsecureHttp,
    });

    logger.log(`[RepoLift] Downloaded ${downloadResult.bytesDownloaded} bytes.`);
    logger.log(`[RepoLift] Extracting archive into ${config.appDirectoryPath}`);

    const extraction = await extractArchive({
      archivePath: tempArchivePath,
      destinationDir: config.appDirectoryPath,
      maxExtractedBytes: config.maxExtractedBytes,
      removeArchive: true,
    });

    logger.log(
      `[RepoLift] Extracted ${extraction.entryCount} entries` +
        (extraction.strippedTopDirectory ? ` (normalized top directory "${extraction.strippedTopDirectory}")` : '') +
        '.'
    );

    const { applicationDir } = await prepareApplication({
      appDirectoryPath: extraction.destinationDir,
      subdirectory: config.subdirectory,
      changeDirectory,
    });

    logger.log(`[RepoLift] Application ready at ${applicationDir}`);

    const build = await runBuild({
      buildCommand: config.buildCommand,
      workingDirectory: applicationDir,
      env,
      logger,
      secretToRedact: config.token,
    });

    return {
      config,
      archiveUrl,
      bytesDownloaded: downloadResult.bytesDownloaded,
      extraction,
      applicationDir,
      build,
    };
  } finally {
    await fs.promises.rm(tempArchivePath, { force: true }).catch(() => {});
  }
}

let isMainModule = false;
if (process.argv[1]) {
  try {
    isMainModule =
      fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    isMainModule = path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
  }
}

if (isMainModule) {
  deploy().catch((err) => {
    const safeMessage = redactSecrets(err?.message || String(err), [process.env.SOURCE_TOKEN]);
    console.error(`[RepoLift] Error: ${safeMessage}`);
    const exitCode = Number.isInteger(err?.exitCode) && err.exitCode > 0 ? err.exitCode : 1;
    process.exit(exitCode);
  });
}
