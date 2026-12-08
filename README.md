# RepoLift

**RepoLift** is a lightweight, universal Node.js deployment loader for deploying private GitHub repositories on hosting platforms (such as Render) without connecting your GitHub account or installing GitHub Apps on the hosting platform.

## Overview

Use this public **RepoLift** repository (`https://github.com/avtant-org/RepoLift`) directly—or fork it—and point your hosting provider at it. During the platform's build step, RepoLift:

1. Validates configuration exclusively from environment variables.
2. Streams your private repository archive from GitHub's REST API (`/repos/OWNER/REPOSITORY/tarball/REF`) using a fine-grained Personal Access Token.
3. Validates and extracts the `.tar.gz` archive securely into `APP_DIRECTORY`, stripping GitHub's generated top-level directory so your files sit directly inside `APP_DIRECTORY`.
4. Resolves an optional `SOURCE_SUBDIRECTORY` for monorepos and verifies application files exist.
5. Changes into the application directory and runs your configured `BUILD_COMMAND`, streaming logs and propagating exit codes.

RepoLift makes **zero assumptions** about your application's language or framework—it works equally well for Node.js, Python, Go, Ruby, Rust, or static sites.

## Architecture

```text
Hosting Platform Build Step (npm install && npm run deploy)
  │
  ├── 1. lib/config.js      Validate env vars, limits, and safe relative paths
  ├── 2. lib/github.js      Parse HTTPS GitHub URL and construct archive API URL
  ├── 3. lib/downloader.js  Stream tarball via native fetch(), follow redirects safely
  ├── 4. lib/extractor.js   Pre-scan & extract .tar.gz safely, strip top-level dir
  ├── 5. lib/validator.js   Resolve SOURCE_SUBDIRECTORY, verify files, chdir into app
  └── 6. lib/builder.js     Execute BUILD_COMMAND via child process, stream logs
```

### Security Highlights

- **No token leakage:** `SOURCE_TOKEN` is sent only to `api.github.com` (stripped on cross-origin redirects to `codeload.github.com`), never embedded in URLs, and automatically redacted from error messages.
- **No Git binary required:** Uses GitHub's REST archive API directly via Node.js native `fetch()`.
- **Archive hardening:** Pre-scans every archive entry before extraction to block path traversal (`..`), absolute paths, backslashes, symbolic links, hard links, device files, FIFOs, and excessive archive sizes.

## Project Structure

```text
repolift/
├── package.json
├── deploy.js
├── lib/
│   ├── config.js
│   ├── github.js
│   ├── downloader.js
│   ├── extractor.js
│   ├── validator.js
│   └── builder.js
├── test/
│   ├── builder.test.js
│   ├── config.test.js
│   ├── deploy.test.js
│   ├── downloader.test.js
│   ├── extractor.test.js
│   ├── github.test.js
│   └── validator.test.js
├── .gitignore
└── README.md
```

## Creating a Fine-Grained GitHub Personal Access Token

1. Go to **GitHub → Settings → Developer settings → Personal access tokens → Fine-grained tokens**.
2. Click **Generate new token**.
3. Give the token a descriptive name (e.g., `repolift-render-deploy`) and choose an expiration.
4. Under **Repository access**, select **Only select repositories** and choose your target private repository.
5. Under **Permissions → Repository permissions**, set:
   - **Contents**: **Read-only** (required)
   - Leave all other permissions as **No access**.
6. Click **Generate token** and copy the token value for `SOURCE_TOKEN`.

> [!NOTE]
> If `SOURCE_TOKEN` is missing `Contents: Read-only` access for a private repository, GitHub's API returns `404 Not Found` rather than `403 Forbidden`.

## Configuration

RepoLift is configured exclusively through environment variables.

### Required Environment Variables

| Variable | Description | Example |
| --- | --- | --- |
| `SOURCE_URL` | HTTPS URL of the private GitHub repository | `https://github.com/acme/private-app` |
| `SOURCE_TOKEN` | Fine-grained GitHub Personal Access Token | `github_pat_...` |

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

## Render Configuration Example

1. Create a new **Web Service** (or **Background Worker** / **Static Site**) on Render connected to the public **RepoLift** repository (`https://github.com/avtant-org/RepoLift`, or your fork of it) — no personal GitHub OAuth connection is required for your private repository.
2. Set the **Runtime** to **Node** (Node.js 18+ required; Node 20 or 22 recommended).
3. Configure **Build Command**:

   ```bash
   npm ci && npm run deploy
   ```

4. Configure **Start Command** pointing into `APP_DIRECTORY` (default `app`):

   - Node.js app at repo root:
     ```bash
     cd app && npm start
     ```
   - Node.js monorepo app with `SOURCE_SUBDIRECTORY=services/api`:
     ```bash
     cd app/services/api && npm start
     ```
   - Go binary built with `BUILD_COMMAND="go build -o server ./cmd/server"`:
     ```bash
     ./app/server
     ```

5. Add **Environment Variables** in the Render dashboard:

   ```text
   SOURCE_URL=https://github.com/your-org/your-private-repo
   SOURCE_TOKEN=github_pat_xxxxxxxxxxxxxxxxxxxx
   SOURCE_REF=main
   BUILD_COMMAND=npm ci && npm run build
   APP_DIRECTORY=app
   ```

   *(Mark `SOURCE_TOKEN` as a secret / restricted environment variable in your hosting platform.)*

## Local Execution & Testing

Install dependencies and run the deployment loader:

```bash
npm install
SOURCE_URL=https://github.com/your-org/your-private-repo \
SOURCE_TOKEN=github_pat_... \
BUILD_COMMAND="npm ci && npm run build" \
npm run deploy
```

Or run directly with Node.js:

```bash
node deploy.js
```

Run the automated test suite (uses mocked local HTTP servers and synthetic archives; no real GitHub token or private repository required):

```bash
npm test
```

## Known Limitations

- **No Git history:** GitHub's tarball API exports a snapshot of the target ref without a `.git` directory. Tools or build scripts that run `git rev-parse`, `git describe`, or read commit logs will not find Git metadata unless passed via environment variables (such as `SOURCE_REF`).
- **Git submodules are not included:** GitHub repository archive downloads leave submodule directories empty. Submodules must be fetched or vendored separately if your build depends on them.
- **Git LFS pointers:** GitHub tarballs include Git LFS pointer files rather than large binary objects stored in LFS. If your application relies on LFS assets, fetch them separately or store them outside LFS.
- **Private GitHub repositories only:** Initial version targets `https://github.com/OWNER/REPOSITORY` with `SOURCE_TOKEN` authentication.

## License

[MIT](./LICENSE) © 2026 AVTANT Org

