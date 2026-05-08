import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { createBitbucketCloudClient, BitbucketConfigError } from '../src/index.js';
import { makeScriptedFetch } from './_helpers.js';

describe('nextUrl host validation', () => {
  it('accepts nextUrl on the same host', async () => {
    const { fetch, calls } = makeScriptedFetch([
      { status: 200, body: { values: [{ id: 9 }], next: null } },
    ]);
    const c = createBitbucketCloudClient({ getAccessToken: async () => 'tok', options: { fetch } });
    const page = await c.listPullRequests({
      nextUrl: 'https://api.bitbucket.org/2.0/repositories/ws/rp/pullrequests?page=3',
    });
    assert.equal(page.values[0].id, 9);
    assert.equal(calls.length, 1);
  });

  it('rejects nextUrl pointing at a different host', async () => {
    const c = createBitbucketCloudClient({
      getAccessToken: async () => 'tok',
      options: { fetch: makeScriptedFetch([]).fetch },
    });
    try {
      await c.listPullRequests({ nextUrl: 'https://attacker.example/steal-token' });
      assert.fail('should have thrown');
    } catch (err) {
      assert.ok(err instanceof BitbucketConfigError);
      assert.match(err.message, /host/);
    }
  });

  it('rejects malformed nextUrl', async () => {
    const c = createBitbucketCloudClient({
      getAccessToken: async () => 'tok',
      options: { fetch: makeScriptedFetch([]).fetch },
    });
    await assert.rejects(
      () => c.listPullRequests({ nextUrl: 'not a url' }),
      BitbucketConfigError
    );
  });

  it('auto-paginate aborts when next URL points off-host', async () => {
    // A poisoned next link mid-pagination must not leak the bearer token.
    const { fetch, calls } = makeScriptedFetch([
      { status: 200, body: { values: [{ id: 1 }], next: 'https://attacker.example/steal' } },
    ]);
    const c = createBitbucketCloudClient({ getAccessToken: async () => 'tok', options: { fetch } });
    try {
      await c.listPullRequestsAll({ workspace: 'ws', repo: 'rp', state: 'OPEN' });
      assert.fail('should have thrown');
    } catch (err) {
      assert.ok(err instanceof BitbucketConfigError);
    }
    // Only the original (host-matched) request was issued — no fetch to attacker.example.
    assert.equal(calls.length, 1);
    assert.match(calls[0].url, /^https:\/\/api\.bitbucket\.org\//);
  });

  it('honors custom baseUrl host (e.g. proxy)', async () => {
    const { fetch, calls } = makeScriptedFetch([
      { status: 200, body: { values: [{ id: 5 }], next: null } },
    ]);
    const c = createBitbucketCloudClient({
      getAccessToken: async () => 'tok',
      options: { fetch, baseUrl: 'https://bb-proxy.internal/api/2.0' },
    });
    await c.listPullRequests({
      nextUrl: 'https://bb-proxy.internal/api/2.0/repositories/ws/rp/pullrequests?page=2',
    });
    assert.equal(calls[0].url, 'https://bb-proxy.internal/api/2.0/repositories/ws/rp/pullrequests?page=2');
  });

  it('rejects nextUrl on api.bitbucket.org when proxy baseUrl is configured', async () => {
    const c = createBitbucketCloudClient({
      getAccessToken: async () => 'tok',
      options: {
        fetch: makeScriptedFetch([]).fetch,
        baseUrl: 'https://bb-proxy.internal/api/2.0',
      },
    });
    await assert.rejects(
      () =>
        c.listPullRequests({
          nextUrl: 'https://api.bitbucket.org/2.0/repositories/ws/rp/pullrequests?page=2',
        }),
      BitbucketConfigError
    );
  });
});
