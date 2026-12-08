import fs from 'node:fs';
import path from 'node:path';
import { validateSubdirectory } from './config.js';

async function containsRegularFile(dirPath) {
  const entries = await fs.promises.readdir(dirPath, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.isFile()) {
      return true;
    }
    if (entry.isDirectory()) {
      const nestedFound = await containsRegularFile(path.join(dirPath, entry.name));
      if (nestedFound) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Resolve the target application directory (applying SOURCE_SUBDIRECTORY if provided),
 * verify it exists and contains actual files, and switch the working directory to it.
 *
 * @param {object} options
 * @param {string} options.appDirectoryPath
 * @param {string | null} [options.subdirectory]
 * @param {boolean} [options.changeDirectory]
 * @returns {Promise<{ applicationDir: string }>}
 */
export async function prepareApplication({
  appDirectoryPath,
  subdirectory = null,
  changeDirectory = true,
}) {
  const resolvedAppDir = path.resolve(appDirectoryPath);

  let appStat;
  try {
    appStat = await fs.promises.stat(resolvedAppDir);
  } catch {
    throw new Error(`Extracted application directory does not exist: ${resolvedAppDir}`);
  }

  if (!appStat.isDirectory()) {
    throw new Error(`Expected application directory at "${resolvedAppDir}", but found a non-directory.`);
  }

  let targetDir = resolvedAppDir;
  if (subdirectory && subdirectory.trim().length > 0) {
    const cleanSubdir = validateSubdirectory(subdirectory.trim());
    if (cleanSubdir.length > 0) {
      targetDir = path.resolve(resolvedAppDir, cleanSubdir);
      if (targetDir !== resolvedAppDir && !targetDir.startsWith(resolvedAppDir + path.sep)) {
        throw new Error(
          `Invalid SOURCE_SUBDIRECTORY "${subdirectory}": resolved path escapes the application directory.`
        );
      }

      let subStat;
      try {
        subStat = await fs.promises.stat(targetDir);
      } catch {
        throw new Error(
          `Configured SOURCE_SUBDIRECTORY "${cleanSubdir}" was not found inside the downloaded repository.`
        );
      }

      if (!subStat.isDirectory()) {
        throw new Error(
          `Configured SOURCE_SUBDIRECTORY "${cleanSubdir}" exists but is not a directory.`
        );
      }

      const realAppDir = await fs.promises.realpath(resolvedAppDir);
      const realTargetDir = await fs.promises.realpath(targetDir);
      if (realTargetDir !== realAppDir && !realTargetDir.startsWith(realAppDir + path.sep)) {
        throw new Error(
          `Invalid SOURCE_SUBDIRECTORY "${cleanSubdir}": real path escapes the application directory.`
        );
      }
    }
  }

  const hasFiles = await containsRegularFile(targetDir);
  if (!hasFiles) {
    throw new Error(
      `Application directory "${targetDir}" contains no application files.`
    );
  }

  if (changeDirectory) {
    process.chdir(targetDir);
  }

  return { applicationDir: targetDir };
}

