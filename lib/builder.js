import { spawn } from 'node:child_process';
import { redactSecrets } from './config.js';

/**
 * Execute the configured BUILD_COMMAND inside the prepared application directory.
 * Streams stdout/stderr directly to the parent process by default and propagates exit codes.
 *
 * @param {object} options
 * @param {string | null | undefined} options.buildCommand
 * @param {string} options.workingDirectory
 * @param {Record<string, string | undefined>} [options.env]
 * @param {import('node:child_process').StdioOptions} [options.stdio]
 * @param {Pick<Console, 'log' | 'error'>} [options.logger]
 * @param {string} [options.secretToRedact]
 * @returns {Promise<{ executed: boolean, skipped: boolean, exitCode: number }>}
 */
export async function runBuild({
  buildCommand,
  workingDirectory,
  env = process.env,
  stdio = 'inherit',
  logger = console,
  secretToRedact = '',
}) {
  const trimmed = typeof buildCommand === 'string' ? buildCommand.trim() : '';
  if (!trimmed) {
    logger.log('[RepoLift] No BUILD_COMMAND configured; skipping build execution.');
    return { executed: false, skipped: true, exitCode: 0 };
  }

  const safeCommandForLog = redactSecrets(trimmed, [secretToRedact]);
  logger.log(`[RepoLift] Running BUILD_COMMAND in ${workingDirectory}: ${safeCommandForLog}`);

  const exitCode = await new Promise((resolve, reject) => {
    const child = spawn(trimmed, {
      cwd: workingDirectory,
      env,
      shell: true,
      stdio,
    });

    child.on('error', (err) => {
      const error = new Error(`Failed to start BUILD_COMMAND: ${redactSecrets(err.message, [secretToRedact])}`);
      error.exitCode = 1;
      reject(error);
    });

    child.on('close', (code, signal) => {
      if (signal) {
        const error = new Error(`BUILD_COMMAND terminated by signal ${signal}.`);
        error.exitCode = 1;
        reject(error);
        return;
      }

      if (code !== 0) {
        const error = new Error(`BUILD_COMMAND failed with exit code ${code}.`);
        error.exitCode = typeof code === 'number' && code > 0 ? code : 1;
        reject(error);
        return;
      }

      resolve(0);
    });
  });

  logger.log('[RepoLift] BUILD_COMMAND completed successfully.');
  return { executed: true, skipped: false, exitCode };
}

