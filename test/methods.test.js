import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  createBitbucketCloudClient,
  BitbucketAuthError,
  BitbucketNotFoundError,
  BitbucketApiError,
  BitbucketConfigError,
} from '../src/index.js';
import { makeScriptedFetch } from './_helpers.js';

function build({ fetchScript = [], getAccessToken = async () => 'tok' } = {}) {
  const { fetch, calls } = makeScriptedFetch(fetchScript);
  const c = createBitbucketCloudClient({ getAccessToken, options: { fetch } });
  return { client: c, calls };
}

describe('listPullRequests', () => {
  it('GETs pullrequests with state + pagelen', async () => {
    const { client, calls } = build({
      fetchScript: [{ status: 200, body: { values: [{ id: 1 }], next: null } }],
    });
    const page = await client.listPullRequests({ workspace: 'ws', repo: 'rp', state: 'OPEN' });
    assert.deepEqual(page.values, [{ id: 1 }]);
    assert.equal(page.next, null);
    assert.match(
      calls[0].url,
      /^https:\/\/api\.bitbucket\.org\/2\.0\/repositories\/ws\/rp\/pullrequests\?state=OPEN&pagelen=50$/
    );
    assert.equal(calls[0].options.headers.Authorization, 'Bearer tok');
  });
  it('throws on missing workspace/repo/state', async () => {
    const { client } = build();
    await assert.rejects(() => client.listPullRequests({}), BitbucketConfigError);
    await assert.rejects(
      () => client.listPullRequests({ workspace: 'w' }),
      BitbucketConfigError
    );
    await assert.rejects(
      () => client.listPullRequests({ workspace: 'w', repo: 'r' }),
      BitbucketConfigError
    );
  });
  it('uses nextUrl when provided (single-page follow)', async () => {
    const { client, calls } = build({
      fetchScript: [{ status: 200, body: { values: [{ id: 2 }], next: null } }],
    });
    const page = await client.listPullRequests({
      nextUrl: 'https://api.bitbucket.org/2.0/repositories/ws/rp/pullrequests?state=OPEN&page=2',
    });
    assert.equal(page.values[0].id, 2);
    assert.match(calls[0].url, /page=2/);
  });
});

describe('listPullRequestsAll', () => {
  it('auto-paginates via next URL', async () => {
    const { client, calls } = build({
      fetchScript: [
        {
          status: 200,
          body: {
            values: [{ id: 1 }, { id: 2 }],
            next: 'https://api.bitbucket.org/2.0/repositories/ws/rp/pullrequests?state=OPEN&page=2',
          },
        },
        { status: 200, body: { values: [{ id: 3 }], next: null } },
      ],
    });
    const all = await client.listPullRequestsAll({ workspace: 'ws', repo: 'rp', state: 'OPEN' });
    assert.deepEqual(all.map((p) => p.id), [1, 2, 3]);
    assert.equal(calls.length, 2);
  });
  it('respects maxTotal cap', async () => {
    const { client } = build({
      fetchScript: [
        {
          status: 200,
          body: {
            values: [{ id: 1 }, { id: 2 }, { id: 3 }],
            next: 'https://api.bitbucket.org/2.0/repositories/ws/rp/pullrequests?page=2',
          },
        },
      ],
    });
    const all = await client.listPullRequestsAll({
      workspace: 'ws',
      repo: 'rp',
      state: 'OPEN',
      maxTotal: 2,
    });
    assert.deepEqual(all.map((p) => p.id), [1, 2]);
  });
});

describe('listTags / listTagsAll', () => {
  it('listTags single page with default pagelen 100', async () => {
    const { client, calls } = build({
      fetchScript: [{ status: 200, body: { values: [{ name: 'v1' }], next: null } }],
    });
    const page = await client.listTags({ workspace: 'ws', repo: 'rp' });
    assert.equal(page.values[0].name, 'v1');
    assert.match(calls[0].url, /\/refs\/tags\?pagelen=100$/);
  });
  it('listTagsAll auto-paginates', async () => {
    const { client } = build({
      fetchScript: [
        {
          status: 200,
          body: {
            values: [{ name: 'v1' }],
            next: 'https://api.bitbucket.org/2.0/repositories/ws/rp/refs/tags?page=2',
          },
        },
        { status: 200, body: { values: [{ name: 'v2' }], next: null } },
      ],
    });
    const all = await client.listTagsAll({ workspace: 'ws', repo: 'rp' });
    assert.deepEqual(all.map((t) => t.name), ['v1', 'v2']);
  });
});

describe('listWorkspaces / listWorkspacesAll', () => {
  it('listWorkspaces with role filter', async () => {
    const { client, calls } = build({
      fetchScript: [{ status: 200, body: { values: [{ slug: 'wsA' }], next: null } }],
    });
    await client.listWorkspaces({ role: 'member' });
    assert.match(calls[0].url, /\/workspaces\?role=member&pagelen=50$/);
  });
  it('listWorkspaces without role', async () => {
    const { client, calls } = build({
      fetchScript: [{ status: 200, body: { values: [], next: null } }],
    });
    await client.listWorkspaces();
    assert.match(calls[0].url, /\/workspaces\?pagelen=50$/);
  });
});

describe('listRepositories / listRepositoriesAll', () => {
  it('listRepositories single page', async () => {
    const { client, calls } = build({
      fetchScript: [{ status: 200, body: { values: [{ slug: 'rA' }], next: null } }],
    });
    const page = await client.listRepositories('wsA');
    assert.equal(page.values[0].slug, 'rA');
    assert.match(calls[0].url, /\/repositories\/wsA\?pagelen=50$/);
  });
  it('listRepositoriesAll caps at maxTotal', async () => {
    const { client } = build({
      fetchScript: [
        {
          status: 200,
          body: {
            values: [{ slug: '1' }, { slug: '2' }, { slug: '3' }],
            next: 'https://api.bitbucket.org/2.0/repositories/wsA?page=2',
          },
        },
      ],
    });
    const all = await client.listRepositoriesAll('wsA', { maxTotal: 2 });
    assert.equal(all.length, 2);
  });
  it('throws on missing workspace', async () => {
    const { client } = build();
    await assert.rejects(() => client.listRepositories(''), BitbucketConfigError);
    await assert.rejects(() => client.listRepositoriesAll(''), BitbucketConfigError);
  });
});

describe('getCurrentUser', () => {
  it('GETs /user', async () => {
    const { client, calls } = build({
      fetchScript: [{ status: 200, body: { account_id: 'a:1', display_name: 'A' } }],
    });
    const u = await client.getCurrentUser();
    assert.equal(u.account_id, 'a:1');
    assert.match(calls[0].url, /\/user$/);
  });
});

describe('error mapping', () => {
  it('throws BitbucketAuthError on 401', async () => {
    const { client } = build({ fetchScript: [{ status: 401, body: { error: 'unauthorized' } }] });
    await assert.rejects(
      () => client.listPullRequests({ workspace: 'w', repo: 'r', state: 'OPEN' }),
      BitbucketAuthError
    );
  });
  it('throws BitbucketAuthError on 403', async () => {
    const { client } = build({ fetchScript: [{ status: 403, body: { error: 'forbidden' } }] });
    await assert.rejects(() => client.getCurrentUser(), BitbucketAuthError);
  });
  it('throws BitbucketAuthError when getAccessToken returns null', async () => {
    const { client } = build({ getAccessToken: async () => null, fetchScript: [] });
    await assert.rejects(() => client.getCurrentUser(), BitbucketAuthError);
  });
  it('throws BitbucketNotFoundError on 404', async () => {
    const { client } = build({ fetchScript: [{ status: 404, body: { error: 'not found' } }] });
    try {
      await client.listTags({ workspace: 'w', repo: 'gone' });
      assert.fail('should have thrown');
    } catch (err) {
      assert.ok(err instanceof BitbucketNotFoundError);
      assert.match(err.resource, /refs\/tags/);
    }
  });
  it('throws BitbucketApiError on 500', async () => {
    const { client } = build({ fetchScript: [{ status: 500, body: { error: 'server' } }] });
    await assert.rejects(() => client.getCurrentUser(), BitbucketApiError);
  });
  it('preserves cause on network error', async () => {
    const cause = new Error('ECONNREFUSED');
    const { client } = build({ fetchScript: [{ throws: cause }] });
    try {
      await client.getCurrentUser();
      assert.fail('should have thrown');
    } catch (err) {
      assert.ok(err instanceof BitbucketApiError);
      assert.equal(err.cause, cause);
    }
  });
});
