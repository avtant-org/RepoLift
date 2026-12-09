# Security Policy

## Security Model

RepoLift is designed to handle private repository credentials safely during hosting-platform builds:

- **Zero runtime dependencies:** RepoLift runs strictly on built-in Node.js modules (`node:fs`, `node:zlib`, `node:stream`, `node:child_process`, native `fetch`), eliminating third-party supply-chain risk.
- **Token isolation:** `SOURCE_TOKEN` is sent only to the initial GitHub API origin (`api.github.com`) and is stripped on cross-origin redirects (`codeload.github.com`). It is never placed in URLs and is scrubbed from error messages.
- **Archive hardening:** Every `.tar.gz` archive is streamed and validated before committing to `APP_DIRECTORY`, rejecting path traversal (`..`), absolute paths, backslashes, symbolic links, hard links, device files, FIFOs, and excessive archive sizes/decompression ratios.
- **No external services:** RepoLift runs entirely inside your hosting provider's build container with no telemetry, external APIs, or databases.

## Reporting a Vulnerability

If you discover a security issue in RepoLift, please **do not** open a public GitHub issue with exploit details.

Instead, report it privately via GitHub Security Advisories (`Security` → `Advisories` → `Report a vulnerability` on [avtant-org/RepoLift](https://github.com/avtant-org/RepoLift)) or contact the maintainers directly at `avtant.org@gmail.com`.

Please include:
- A clear description of the vulnerability and its potential impact.
- Minimal reproduction steps or proof-of-concept.
- Affected Node.js version and environment details.

