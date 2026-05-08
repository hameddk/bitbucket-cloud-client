/**
 * @hameddk/bitbucket-cloud-client — pure REST API client for Bitbucket Cloud.
 *
 * Zero deps. Caller supplies the access token.
 * No DB, no filesystem, no business logic.
 */

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

export class BitbucketError extends Error {
  constructor(message, { cause } = {}) {
    super(message);
    this.name = 'BitbucketError';
    if (cause) this.cause = cause;
  }
}

export class BitbucketConfigError extends BitbucketError {
  constructor(message, opts) {
    super(message, opts);
    this.name = 'BitbucketConfigError';
  }
}

export class BitbucketAuthError extends BitbucketError {
  constructor(message, { status, body, cause } = {}) {
    super(message, { cause });
    this.name = 'BitbucketAuthError';
    this.status = status;
    this.body = body;
  }
}

export class BitbucketNotFoundError extends BitbucketError {
  constructor(message, { resource, body, cause } = {}) {
    super(message, { cause });
    this.name = 'BitbucketNotFoundError';
    this.resource = resource;
    this.body = body;
  }
}

export class BitbucketRateLimitError extends BitbucketError {
  constructor(message, { retryAfter, body, cause } = {}) {
    super(message, { cause });
    this.name = 'BitbucketRateLimitError';
    this.retryAfter = retryAfter;
    this.body = body;
  }
}

export class BitbucketApiError extends BitbucketError {
  constructor(message, { status, body, cause } = {}) {
    super(message, { cause });
    this.name = 'BitbucketApiError';
    this.status = status;
    this.body = body;
  }
}

// ---------------------------------------------------------------------------
// Helpers (internal)
// ---------------------------------------------------------------------------

function normalizeRetryConfig(opt) {
  if (opt === false) return { maxRetries: 0, maxDelayMs: 0 };
  if (opt === true || opt == null) return { maxRetries: 2, maxDelayMs: 30_000 };
  if (typeof opt === 'object') {
    return {
      maxRetries: Number.isInteger(opt.maxRetries) && opt.maxRetries >= 0 ? opt.maxRetries : 2,
      maxDelayMs:
        Number.isFinite(opt.maxDelayMs) && opt.maxDelayMs >= 0 ? opt.maxDelayMs : 30_000,
    };
  }
  throw new BitbucketConfigError('autoRetryRateLimit must be boolean or { maxRetries, maxDelayMs }');
}

function defaultSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseRetryAfter(headerValue) {
  if (!headerValue) return null;
  const s = String(headerValue).trim();
  if (/^\d+$/.test(s)) return parseInt(s, 10);
  const t = Date.parse(s);
  if (!Number.isFinite(t)) return null;
  const diff = Math.ceil((t - Date.now()) / 1000);
  return diff > 0 ? diff : 0;
}

async function safeReadText(res) {
  try {
    return await res.text();
  } catch {
    return '';
  }
}

/**
 * Verify nextUrl host matches the configured baseUrl host. Prevents
 * accidental leak of the bearer token to a tampered URL.
 */
function assertSameHost(nextUrl, baseUrl) {
  let next, base;
  try {
    next = new URL(nextUrl);
  } catch {
    throw new BitbucketConfigError(`nextUrl is not a valid URL: ${nextUrl}`);
  }
  try {
    base = new URL(baseUrl);
  } catch {
    throw new BitbucketConfigError(`baseUrl is not a valid URL: ${baseUrl}`);
  }
  if (next.host !== base.host) {
    throw new BitbucketConfigError(
      `nextUrl host (${next.host}) does not match baseUrl host (${base.host})`
    );
  }
}

// ---------------------------------------------------------------------------
// Factory
// ---------------------------------------------------------------------------

/**
 * Create a Bitbucket Cloud REST API client.
 *
 * @param {object} opts
 * @param {() => Promise<string|null>} opts.getAccessToken
 * @param {object} [opts.options]
 * @param {string} [opts.options.baseUrl='https://api.bitbucket.org/2.0']
 * @param {number} [opts.options.pageSize=50]
 * @param {boolean|{maxRetries?:number, maxDelayMs?:number}} [opts.options.autoRetryRateLimit]
 * @param {(retryAfterSec: number, attempt: number) => void} [opts.options.onRateLimit]
 * @param {typeof fetch} [opts.options.fetch]
 * @param {(ms: number) => Promise<void>} [opts.options.sleep]
 */
export function createBitbucketCloudClient(opts) {
  if (!opts || typeof opts !== 'object') {
    throw new BitbucketConfigError('createBitbucketCloudClient: options object is required');
  }
  if (typeof opts.getAccessToken !== 'function') {
    throw new BitbucketConfigError('getAccessToken function is required');
  }

  const userOptions = opts.options ?? {};
  const cfg = {
    baseUrl: (userOptions.baseUrl || 'https://api.bitbucket.org/2.0').replace(/\/$/, ''),
    pageSize:
      Number.isInteger(userOptions.pageSize) && userOptions.pageSize > 0 ? userOptions.pageSize : 50,
    retry: normalizeRetryConfig(userOptions.autoRetryRateLimit),
    onRateLimit: typeof userOptions.onRateLimit === 'function' ? userOptions.onRateLimit : null,
    fetch: userOptions.fetch || globalThis.fetch,
    sleep: userOptions.sleep || defaultSleep,
  };

  if (typeof cfg.fetch !== 'function') {
    throw new BitbucketConfigError(
      'options.fetch is not a function (and globalThis.fetch is unavailable)'
    );
  }

  async function resolveToken() {
    const tok = await opts.getAccessToken();
    if (!tok) throw new BitbucketAuthError('Not authenticated (getAccessToken returned null)');
    return tok;
  }

  /**
   * Issue a GET request to a Bitbucket REST URL. Handles auth, JSON parsing,
   * error mapping, and rate-limit auto-retry.
   *
   * @param {string} url   Absolute URL.
   * @param {{ resourceName?: string }} [reqOpts]
   */
  async function getJson(url, reqOpts = {}) {
    const token = await resolveToken();
    const headers = {
      Authorization: `Bearer ${token}`,
      Accept: 'application/json',
    };

    let attempt = 0;
    for (;;) {
      let res;
      try {
        res = await cfg.fetch(url, { method: 'GET', headers });
      } catch (cause) {
        throw new BitbucketApiError(`Network error calling Bitbucket: ${cause.message}`, { cause });
      }

      if (res.status === 429 && attempt < cfg.retry.maxRetries) {
        const retryAfterSec = parseRetryAfter(res.headers?.get?.('Retry-After')) ?? 1;
        const delayMs = retryAfterSec * 1000;
        if (delayMs > cfg.retry.maxDelayMs) {
          const text = await safeReadText(res);
          throw new BitbucketRateLimitError(
            `Rate limited; Retry-After ${retryAfterSec}s exceeds maxDelayMs ${cfg.retry.maxDelayMs}ms`,
            { retryAfter: retryAfterSec, body: text }
          );
        }
        attempt++;
        if (cfg.onRateLimit) {
          try {
            cfg.onRateLimit(retryAfterSec, attempt);
          } catch {
            // Caller's onRateLimit must not break the request loop.
          }
        }
        await cfg.sleep(delayMs);
        continue;
      }

      const text = await safeReadText(res);

      if (res.status === 401 || res.status === 403) {
        throw new BitbucketAuthError(`Auth failed (${res.status}) calling GET ${url}`, {
          status: res.status,
          body: text,
        });
      }
      if (res.status === 404) {
        throw new BitbucketNotFoundError(`Bitbucket resource not found (GET ${url})`, {
          resource: reqOpts.resourceName ?? url,
          body: text,
        });
      }
      if (res.status === 429) {
        const retryAfterSec = parseRetryAfter(res.headers?.get?.('Retry-After')) ?? null;
        throw new BitbucketRateLimitError(
          `Rate limited; auto-retry exhausted after ${attempt} attempt(s)`,
          { retryAfter: retryAfterSec, body: text }
        );
      }
      if (!res.ok) {
        throw new BitbucketApiError(`Bitbucket API error ${res.status} calling GET ${url}`, {
          status: res.status,
          body: text,
        });
      }

      if (res.status === 204 || !text) return null;
      const ct = res.headers?.get?.('content-type') || '';
      if (!ct.includes('application/json')) return null;
      try {
        return JSON.parse(text);
      } catch (cause) {
        throw new BitbucketApiError(`Bitbucket returned non-JSON success body for ${url}`, {
          status: res.status,
          body: text,
          cause,
        });
      }
    }
  }

  /** Build a Bitbucket REST URL from a relative path + query params. */
  function buildUrl(path, params) {
    const base = `${cfg.baseUrl}${path.startsWith('/') ? path : `/${path}`}`;
    if (!params || !Object.keys(params).length) return base;
    const search = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== null && v !== '') search.set(k, String(v));
    }
    const qs = search.toString();
    return qs ? `${base}?${qs}` : base;
  }

  /** Fetch one page; if nextUrl provided, validate host then GET it directly. */
  async function fetchPage(url, resourceName) {
    if (url !== buildUrl('') && !url.startsWith(`${cfg.baseUrl}/`) && !url.startsWith(cfg.baseUrl)) {
      // Defensive: only validate URLs caller constructed via nextUrl. We compare hosts only.
      assertSameHost(url, cfg.baseUrl);
    }
    const data = (await getJson(url, { resourceName })) || {};
    return {
      values: Array.isArray(data.values) ? data.values : [],
      next: data.next || null,
    };
  }

  /** Drive an auto-paginate loop, capped at maxTotal. */
  async function paginateAll(firstUrl, resourceName, maxTotal) {
    const cap = Number.isInteger(maxTotal) && maxTotal > 0 ? maxTotal : Infinity;
    const all = [];
    let url = firstUrl;
    while (url) {
      const page = await fetchPage(url, resourceName);
      all.push(...page.values);
      if (all.length >= cap) return all.slice(0, cap);
      if (!page.next || page.values.length === 0) break;
      assertSameHost(page.next, cfg.baseUrl);
      url = page.next;
    }
    return all;
  }

  // -----------------------------------------------------------------------
  // Public API
  // -----------------------------------------------------------------------

  async function listPullRequests({ workspace, repo, state, pageLen, nextUrl } = {}) {
    if (nextUrl) {
      assertSameHost(nextUrl, cfg.baseUrl);
      return fetchPage(nextUrl, `repositories/${workspace}/${repo}/pullrequests`);
    }
    if (!workspace) throw new BitbucketConfigError('listPullRequests: workspace is required');
    if (!repo) throw new BitbucketConfigError('listPullRequests: repo is required');
    if (!state) throw new BitbucketConfigError('listPullRequests: state is required');
    const url = buildUrl(`/repositories/${encodeURIComponent(workspace)}/${encodeURIComponent(repo)}/pullrequests`, {
      state,
      pagelen: pageLen ?? cfg.pageSize,
    });
    return fetchPage(url, `repositories/${workspace}/${repo}/pullrequests`);
  }

  async function listPullRequestsAll({ workspace, repo, state, pageLen, maxTotal } = {}) {
    if (!workspace) throw new BitbucketConfigError('listPullRequestsAll: workspace is required');
    if (!repo) throw new BitbucketConfigError('listPullRequestsAll: repo is required');
    if (!state) throw new BitbucketConfigError('listPullRequestsAll: state is required');
    const url = buildUrl(`/repositories/${encodeURIComponent(workspace)}/${encodeURIComponent(repo)}/pullrequests`, {
      state,
      pagelen: pageLen ?? cfg.pageSize,
    });
    return paginateAll(url, `repositories/${workspace}/${repo}/pullrequests`, maxTotal);
  }

  async function listTags({ workspace, repo, pageLen, nextUrl } = {}) {
    if (nextUrl) {
      assertSameHost(nextUrl, cfg.baseUrl);
      return fetchPage(nextUrl, `repositories/${workspace}/${repo}/refs/tags`);
    }
    if (!workspace) throw new BitbucketConfigError('listTags: workspace is required');
    if (!repo) throw new BitbucketConfigError('listTags: repo is required');
    const url = buildUrl(`/repositories/${encodeURIComponent(workspace)}/${encodeURIComponent(repo)}/refs/tags`, {
      pagelen: pageLen ?? 100,
    });
    return fetchPage(url, `repositories/${workspace}/${repo}/refs/tags`);
  }

  async function listTagsAll({ workspace, repo, pageLen, maxTotal } = {}) {
    if (!workspace) throw new BitbucketConfigError('listTagsAll: workspace is required');
    if (!repo) throw new BitbucketConfigError('listTagsAll: repo is required');
    const url = buildUrl(`/repositories/${encodeURIComponent(workspace)}/${encodeURIComponent(repo)}/refs/tags`, {
      pagelen: pageLen ?? 100,
    });
    return paginateAll(url, `repositories/${workspace}/${repo}/refs/tags`, maxTotal);
  }

  async function listWorkspaces({ role, pageLen, nextUrl } = {}) {
    if (nextUrl) {
      assertSameHost(nextUrl, cfg.baseUrl);
      return fetchPage(nextUrl, 'workspaces');
    }
    const url = buildUrl('/workspaces', {
      role: role || undefined,
      pagelen: pageLen ?? cfg.pageSize,
    });
    return fetchPage(url, 'workspaces');
  }

  async function listWorkspacesAll({ role, pageLen, maxTotal } = {}) {
    const url = buildUrl('/workspaces', {
      role: role || undefined,
      pagelen: pageLen ?? cfg.pageSize,
    });
    return paginateAll(url, 'workspaces', maxTotal);
  }

  async function listRepositories(workspace, { pageLen, nextUrl } = {}) {
    if (nextUrl) {
      assertSameHost(nextUrl, cfg.baseUrl);
      return fetchPage(nextUrl, `repositories/${workspace}`);
    }
    if (!workspace) throw new BitbucketConfigError('listRepositories: workspace is required');
    const url = buildUrl(`/repositories/${encodeURIComponent(workspace)}`, {
      pagelen: pageLen ?? cfg.pageSize,
    });
    return fetchPage(url, `repositories/${workspace}`);
  }

  async function listRepositoriesAll(workspace, { pageLen, maxTotal } = {}) {
    if (!workspace) throw new BitbucketConfigError('listRepositoriesAll: workspace is required');
    const url = buildUrl(`/repositories/${encodeURIComponent(workspace)}`, {
      pagelen: pageLen ?? cfg.pageSize,
    });
    return paginateAll(url, `repositories/${workspace}`, maxTotal);
  }

  async function getCurrentUser() {
    return getJson(buildUrl('/user'), { resourceName: 'user' });
  }

  return {
    listPullRequests,
    listPullRequestsAll,
    listTags,
    listTagsAll,
    listWorkspaces,
    listWorkspacesAll,
    listRepositories,
    listRepositoriesAll,
    getCurrentUser,
  };
}
