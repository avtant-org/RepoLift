# Contributing to RepoLift

Thank you for your interest in contributing to **RepoLift**!

## Guiding Principles

- **Zero runtime dependencies:** RepoLift uses only built-in Node.js (`>=18`) APIs so `node deploy.js` works anywhere without `npm install`.
- **Language-agnostic:** Never introduce application-specific assumptions (e.g., hardcoding `npm`, Python, or Go commands).
- **Security first:** Treat downloaded archives and environment variables cautiously. Never expose `SOURCE_TOKEN` in logs or errors.

## Local Development

1. Clone the repository:
   ```bash
   git clone https://github.com/avtant-org/RepoLift.git
   cd RepoLift
   ```
2. Ensure you are running Node.js 18 or newer:
   ```bash
   node -v
   ```
3. Run the automated test suite:
   ```bash
   npm test
   ```
   All tests use local mocked HTTP servers and synthetic `.tar.gz` buffers—no real GitHub token or private repository is required.

## Submitting Changes

1. Create a focused feature or bugfix branch from `main`.
2. Add or update unit/integration tests under `test/`.
3. Update `README.md` if configuration or behavior changes.
4. Ensure `npm test` passes completely before opening a Pull Request.

