# RepoLift

[![CI](https://github.com/avtant-org/RepoLift/actions/workflows/ci.yml/badge.svg)](https://github.com/avtant-org/RepoLift/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-emerald.svg)](./LICENSE)
[![Node.js >=18](https://img.shields.io/badge/Node.js-%3E%3D18.0.0-339933.svg)](https://nodejs.org/)
[![Dependencies](https://img.shields.io/badge/Dependencies-Zero-0ea5e9.svg)](#architecture)

**Deploy private GitHub repositories on Render, Railway, Fly.io, Docker, or any Node.js host—without connecting your GitHub account, installing GitHub Apps, or requiring `git`.**

[![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy?repo=https://github.com/avtant-org/RepoLift)

---

## Why RepoLift?

Many hosting platforms require connecting your personal or organization GitHub account via OAuth or installing a GitHub App across repositories just to deploy one private repo. That creates friction when:

- You don't want to grant a hosting provider broad GitHub OAuth access.
- Your private repository belongs to another GitHub organization or client account.
- You want a single-repository, revocable, read-only token scoped strictly to one repo.

**RepoLift** solves this cleanly. Point your hosting platform at this public repository (`https://github.com/avtant-org/RepoLift`, or your fork of it) and pass `SOURCE_URL` + `SOURCE_TOKEN` as environment variables. During the build step, RepoLift streams your private repository archive from GitHub's REST API, extracts it safely, and runs your build command.

## Features

- **Zero runtime dependencies:** Pure Node.js (`>=18`)—runs directly via `node deploy.js` with no `npm install` needed for RepoLift itself.
- **Language-agnostic:** Works with Node.js, Python, Go, Rust, Ruby, static sites, or custom toolchains.
- **Monorepo support:** Target any nested service directory via `SOURCE_SUBDIRECTORY`.
- **Flexible refs:** Deploy any branch, tag, or commit SHA via `SOURCE_REF`.
- **Security-hardened:** Streams tarballs directly to disk, strips `Authorization` headers on cross-origin redirects, redacts secrets from logs/errors, and blocks path traversal (`..`), symlinks, hardlinks, and zip bombs.

## Architecture

```text
Hosting Platform Build Step (node deploy.js)
  │
  ├── 1. lib/config.js      Validate env vars, limits, and safe relative paths
  ├── 2. lib/github.js      Parse HTTPS GitHub URL and construct archive API URL
  ├── 3. lib/downloader.js  Stream tarball via native fetch(), follow redirects safely
  ├── 4. lib/extractor.js   Pure-Node streaming TAR/PAX extractor, strip top-level dir
  ├── 5. lib/validator.js   Resolve SOURCE_SUBDIRECTORY, verify files, chdir into app
  └── 6. lib/builder.js     Execute BUILD_COMMAND via child process, stream logs
```

### Security Highlights

- **No token leakage:** `SOURCE_TOKEN` is sent only to `api.github.com` (stripped automatically on cross-origin redirects to `codeload.github.com`), never embedded in URLs, and redacted from error output.
- **No Git binary required:** Uses GitHub's REST archive API directly via Node.js native `fetch()`.
- **Archive hardening:** Pure-Node streaming TAR/PAX parser rejects path traversal (`..`), absolute paths, backslashes, symbolic links, hard links, device files, FIFOs, and excessive archive sizes or decompression ratios before committing to `APP_DIRECTORY`.

## Creating a Fine-Grained GitHub Personal Access Token

1. Go to **GitHub → Settings → Developer settings → Personal access tokens → Fine-grained tokens**.
2. Click **Generate new token**.
3. Enter a token name (e.g., `repolift-render-deploy`) and choose an expiration.
   - *(If the private repo belongs to a GitHub Organization, set **Resource owner** to that organization.)*
4. Under **Repository access**, select **Only select repositories** and choose your target private repository.
5. Under **Permissions**, click **Add permissions** (Repository) → search/select **`Contents`** → set access to **`Read-only`** *(GitHub automatically includes `Metadata: Read-only`)*.
6. Confirm **Permissions** lists **`Contents` (Read-only)** (not 0 permissions), then click **Generate token**.

> [!NOTE]
> - If `SOURCE_TOKEN` lacks `Contents: Read-only` permission for a private repository, GitHub's API returns `404 Not Found` rather than `403 Forbidden`.
> - If you are a collaborator on a private repository owned by *another personal user account* (not an Organization), GitHub fine-grained PATs cannot access it—use a **Classic PAT (`repo` scope)** or have the repository owner generate the fine-grained PAT.

## Configuration

RepoLift is configured exclusively through environment variables.

### Required Environment Variables

| Variable | Description | Example |
| --- | --- | --- |
| `SOURCE_URL` | HTTPS URL of the private GitHub repository | `https://github.com/acme/private-app` |
| `SOURCE_TOKEN` | GitHub Personal Access Token (`Contents: Read-only`) | `github_pat_...` |

### Optional Environment Variables

| Variable | Default | Description |
| --- | --- | --- |
| `SOURCE_REF` | `main` | Branch name, tag, or full/short commit SHA |
| `SOURCE_SUBDIRECTORY` | *(repo root)* | Relative subdirectory inside the repo (for monorepos) |
| `BUILD_COMMAND` | *(skipped)* | Shell command executed inside the prepared app directory |
| `APP_DIRECTORY` | `app` | Local directory where the repository is extracted |
| `MAX_DOWNLOAD_BYTES` | `524288000` (500 MiB) | Maximum allowed compressed download size in bytes |
| `MAX_EXTRACTED_BYTES` | `1073741824` (1 GiB) | Maximum allowed uncompressed archive size in bytes |
| `DOWNLOAD_TIMEOUT_MS` | `120000` (2 min) | Network + stream download timeout in milliseconds |

### Deploying Branches, Tags, and Commits

Set `SOURCE_REF` to target any Git reference:

- **Branch:** `SOURCE_REF=develop` or `SOURCE_REF=release/v2`
- **Tag:** `SOURCE_REF=v1.4.0`
- **Commit SHA:** `SOURCE_REF=a1b2c3d4e5f6`

### Custom Build Commands

RepoLift does not hardcode `npm install` or assume Node.js. Set `BUILD_COMMAND` to whatever your application requires:

- **Node.js:** `npm ci && npm run build`
- **Python:** `pip install -r requirements.txt`
- **Go:** `go build -o server ./...`
- **Monorepo service (with `SOURCE_SUBDIRECTORY=apps/api`):** `npm ci && npm run build`

If `BUILD_COMMAND` is omitted, RepoLift skips build execution and reports that clearly.

## Hosting Platform Examples

### Render (Recommended)

Use the one-click button above (powered by [render.yaml](./render.yaml)), or configure manually:

1. Create a new **Web Service** (or **Background Worker** / **Static Site**) on Render connected to `https://github.com/avtant-org/RepoLift` (or your fork).
2. Set **Runtime** to **Node** (Node.js 18+ required).
3. Set **Build Command**:

   ```bash
   node deploy.js
   ```

   *(Or `npm run deploy` — no `npm install` needed because RepoLift has zero runtime dependencies.)*

4. Set **Start Command** pointing into `APP_DIRECTORY` (default `app`):

   - Node.js app at repo root: `cd app && npm start`
   - Node.js monorepo app (`SOURCE_SUBDIRECTORY=services/api`): `cd app/services/api && npm start`
   - Go binary (`BUILD_COMMAND="go build -o server ./cmd/server"`): `./app/server`

5. Add **Environment Variables** in the Render dashboard (`SOURCE_URL`, `SOURCE_TOKEN`, and optionally `SOURCE_REF`, `SOURCE_SUBDIRECTORY`, `BUILD_COMMAND`, `APP_DIRECTORY`). Mark `SOURCE_TOKEN` as a secret.

### Railway / Fly.io / Docker / VPS

Because RepoLift requires only Node.js `>=18` and environment variables, it works identically in any build environment:

```dockerfile
FROM node:22-slim
WORKDIR /srv/repolift
COPY . .
# Run during container build or entrypoint with SOURCE_URL / SOURCE_TOKEN / BUILD_COMMAND
```

Or run directly in any shell:

```bash
SOURCE_URL=https://github.com/your-org/your-private-repo \
SOURCE_TOKEN=github_pat_... \
SOURCE_REF=main \
BUILD_COMMAND="npm ci && npm run build" \
node deploy.js
```

## Project Structure

```text
repolift/
├── .github/
│   ├── ISSUE_TEMPLATE/
│   ├── workflows/ci.yml
│   └── PULL_REQUEST_TEMPLATE.md
├── lib/
│   ├── builder.js
│   ├── config.js
│   ├── downloader.js
│   ├── extractor.js
│   ├── github.js
│   └── validator.js
├── test/
│   ├── builder.test.js
│   ├── config.test.js
│   ├── deploy.test.js
│   ├── downloader.test.js
│   ├── extractor.test.js
│   ├── github.test.js
│   └── validator.test.js
├── deploy.js
├── package.json
├── render.yaml
├── SECURITY.md
├── CONTRIBUTING.md
├── CHANGELOG.md
└── README.md
```

## Testing

Run the automated test suite (uses mocked local HTTP servers and synthetic `.tar.gz` archives—no real GitHub token or private repository required):

```bash
npm test
```

## Known Limitations

- **No Git history:** GitHub's tarball API exports a snapshot of the target ref without a `.git` directory. Build scripts running `git rev-parse` or reading commit history will not find Git metadata.
- **Git submodules are not included:** GitHub repository archive downloads leave submodule directories empty; fetch or vendor submodules separately if needed.
- **Git LFS pointers:** GitHub tarballs include Git LFS pointer files rather than large binary objects stored in LFS.
- **Private GitHub repositories only:** Initial version targets `https://github.com/OWNER/REPOSITORY` with `SOURCE_TOKEN` authentication.

## Security & Contributing

- Read [SECURITY.md](./SECURITY.md) for the security model and responsible disclosure instructions.
- Read [CONTRIBUTING.md](./CONTRIBUTING.md) to contribute improvements or bug fixes.

## License

[MIT](./LICENSE) © 2026 AVTANT Org
