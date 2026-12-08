export const GITHUB_API_BASE_URL = 'https://api.github.com';
export const GITHUB_API_VERSION = '2022-11-28';

const OWNER_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/;
const REPO_PATTERN = /^[A-Za-z0-9._-]+$/;

/**
 * Parse and validate an HTTPS GitHub repository URL.
 * Accepts URLs like `https://github.com/OWNER/REPOSITORY` (with optional `.git` suffix or trailing `/`).
 *
 * @param {string} rawUrl
 * @returns {{ owner: string, repo: string, repositoryUrl: string }}
 */
export function parseGitHubRepoUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || rawUrl.trim().length === 0) {
    throw new Error('Invalid SOURCE_URL: repository URL must be a non-empty string.');
  }

  const trimmed = rawUrl.trim();
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(
      'Invalid SOURCE_URL: expected an HTTPS GitHub repository URL in the format https://github.com/OWNER/REPOSITORY.'
    );
  }

  if (parsed.protocol !== 'https:') {
    throw new Error(
      `Invalid SOURCE_URL: unsupported protocol "${parsed.protocol}". Only https:// GitHub repository URLs are supported.`
    );
  }

  if (parsed.username || parsed.password) {
    throw new Error(
      'Invalid SOURCE_URL: credentials must not be embedded in the repository URL. Provide credentials via SOURCE_TOKEN instead.'
    );
  }

  if (parsed.hostname.toLowerCase() !== 'github.com') {
    throw new Error(
      `Invalid SOURCE_URL: unsupported host "${parsed.hostname}". Expected github.com.`
    );
  }

  if (parsed.port) {
    throw new Error('Invalid SOURCE_URL: custom ports are not supported for github.com.');
  }

  if (parsed.search || parsed.hash) {
    throw new Error(
      'Invalid SOURCE_URL: query parameters and fragments are not allowed in the repository URL.'
    );
  }

  const normalizedPath = parsed.pathname.replace(/\/+$/, '');
  const segments = normalizedPath.split('/').filter(Boolean);

  if (segments.length !== 2) {
    throw new Error(
      'Invalid SOURCE_URL: expected URL path /OWNER/REPOSITORY (e.g. https://github.com/OWNER/REPOSITORY).'
    );
  }

  const [owner, rawRepo] = segments;
  const repo = rawRepo.endsWith('.git') ? rawRepo.slice(0, -4) : rawRepo;

  if (!OWNER_PATTERN.test(owner)) {
    throw new Error(
      `Invalid repository owner "${owner}": GitHub owner names must be 1-39 alphanumeric or hyphen characters and cannot start or end with a hyphen.`
    );
  }

  if (!repo || repo === '.' || repo === '..' || repo.length > 100 || !REPO_PATTERN.test(repo)) {
    throw new Error(
      `Invalid repository name "${repo}": GitHub repository names may only contain letters, numbers, ".", "_", and "-".`
    );
  }

  return {
    owner,
    repo,
    repositoryUrl: `https://github.com/${owner}/${repo}`,
  };
}

/**
 * Validate a Git ref (branch name, tag, or commit SHA) for use in GitHub's tarball API.
 *
 * @param {string} ref
 * @returns {string}
 */
export function validateGitRef(ref) {
  if (typeof ref !== 'string' || ref.trim().length === 0) {
    throw new Error('Invalid SOURCE_REF: reference must be a non-empty string.');
  }

  const trimmed = ref.trim();
  if (/[\x00-\x1f\x7f\s\\]/.test(trimmed)) {
    throw new Error('Invalid SOURCE_REF: reference cannot contain whitespace, backslashes, or control characters.');
  }

  if (trimmed.startsWith('/') || trimmed.endsWith('/') || trimmed.includes('//')) {
    throw new Error('Invalid SOURCE_REF: reference cannot start/end with "/" or contain "//".');
  }

  const segments = trimmed.split('/');
  if (segments.some((seg) => seg === '.' || seg === '..' || seg.includes('..'))) {
    throw new Error('Invalid SOURCE_REF: reference cannot contain ".." or "." path segments.');
  }

  return trimmed;
}

/**
 * Construct the GitHub REST API tarball endpoint URL.
 *
 * @param {string} owner
 * @param {string} repo
 * @param {string} ref
 * @param {string} [apiBaseUrl]
 * @returns {string}
 */
export function buildArchiveUrl(owner, repo, ref, apiBaseUrl = GITHUB_API_BASE_URL) {
  const validRef = validateGitRef(ref);
  const encodedRef = validRef.split('/').map(encodeURIComponent).join('/');
  const base = apiBaseUrl.replace(/\/+$/, '');
  return `${base}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/tarball/${encodedRef}`;
}

/**
 * Build standard headers for GitHub REST API requests.
 *
 * @param {string} token
 * @returns {Record<string, string>}
 */
export function buildGitHubHeaders(token) {
  return {
    Authorization: `Bearer ${token}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': GITHUB_API_VERSION,
    'User-Agent': 'RepoLift/1.0',
  };
}

