# Changelog

All notable changes to **RepoLift** are documented in this file.

## [1.1.0] - 2026-12-09

### Changed
- Replaced the external `tar` dependency in `lib/extractor.js` with a zero-dependency pure Node.js streaming TAR/PAX/GNU-LongLink extractor (`node:zlib`), allowing `node deploy.js` to run directly without `npm install` or `node_modules`.
- Updated `deploy.js` and `package.json` with `#!/usr/bin/env node`, symlink-safe CLI detection, and `"bin": { "repolift": "./deploy.js" }` for `npx repolift` compatibility.
- Updated `README.md` with badges, one-click Render deployment button, updated GitHub fine-grained PAT UI instructions (`Permissions → Add permissions → Contents → Read-only`), and multi-platform examples.

### Added
- `render.yaml` Render Blueprint for one-click deployments.
- `.github/workflows/ci.yml` testing across Node.js 18, 20, and 22.
- `SECURITY.md`, `CONTRIBUTING.md`, `CHANGELOG.md`, and GitHub issue/PR templates.
- Extended extractor tests covering PAX extended headers, `ustar` path prefixes, GNU `@LongLink`, zero-byte files, and checksum validation.

## [1.0.0] - 2026-12-08

### Added
- Initial release of RepoLift universal private GitHub repository deployment loader (`config`, `github`, `downloader`, `extractor`, `validator`, `builder`, `deploy.js`, and 33 automated tests).

