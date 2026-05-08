import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { createBitbucketCloudClient, BitbucketRateLimitError } from '../src/index.js';
import { makeScriptedFetch, makeFakeSleep } from './_helpers.js';

function build({ fetchScript, retry = true } = {}) {
  const { fetch, calls } = makeScriptedFetch(fetchScript);
  const { sleep, delays } = makeFakeSleep();
  const c = createBitbucketCloudClient({
    getAccessToken: async () => 'tok',
    options: { fetch, sleep, autoRetryRateLimit: retry },
  });
  return { client: c, calls, delays };
}

describe('rate-limit auto-retry', () => {
  it('retries on 429 respecting Retry-After (default true)', async () => {
    const { client, calls, delays } = build({
      fetchScript: [
        { status: 429, headers: { 'Retry-After': '2' }, body: '' },
        { status: 200, body: { account_id: 'a:1' } },
      ],
    });
    const u = await client.getCurrentUser();
    assert.equal(u.account_id, 'a:1');
    assert.equal(calls.length, 2);
    assert.deepEqual(delays, [2000]);
  });

  it('autoRetryRateLimit:false throws first 429 immediately', async () => {
    const { client, calls, delays } = build({
      fetchScript: [{ status: 429, headers: { 'Retry-After': '5' }, body: '' }],
      retry: false,
    });
    await assert.rejects(() => client.getCurrentUser(), BitbucketRateLimitError);
    assert.equal(calls.length, 1);
    assert.deepEqual(delays, []);
  });

  it('throws after maxRetries exhausted', async () => {
    const { client, calls } = build({
      fetchScript: [
        { status: 429, headers: { 'Retry-After': '1' }, body: '' },
        { status: 429, headers: { 'Retry-After': '1' }, body: '' },
        { status: 429, headers: { 'Retry-After': '1' }, body: '' },
      ],
      retry: { maxRetries: 2, maxDelayMs: 30_000 },
    });
    await assert.rejects(() => client.getCurrentUser(), BitbucketRateLimitError);
    assert.equal(calls.length, 3);
  });

  it('throws when Retry-After exceeds maxDelayMs', async () => {
    const { client, calls } = build({
      fetchScript: [{ status: 429, headers: { 'Retry-After': '120' }, body: '' }],
      retry: { maxRetries: 5, maxDelayMs: 30_000 },
    });
    try {
      await client.getCurrentUser();
      assert.fail('should have thrown');
    } catch (err) {
      assert.ok(err instanceof BitbucketRateLimitError);
      assert.equal(err.retryAfter, 120);
      assert.match(err.message, /exceeds maxDelayMs/);
    }
    assert.equal(calls.length, 1);
  });

  it('falls back to 1s when Retry-After missing', async () => {
    const { client, delays } = build({
      fetchScript: [
        { status: 429, body: '' },
        { status: 200, body: { account_id: 'a' } },
      ],
    });
    await client.getCurrentUser();
    assert.deepEqual(delays, [1000]);
  });

  it('fires onRateLimit callback', async () => {
    const seen = [];
    const { fetch } = makeScriptedFetch([
      { status: 429, headers: { 'Retry-After': '2' }, body: '' },
      { status: 200, body: { account_id: 'a' } },
    ]);
    const { sleep } = makeFakeSleep();
    const c = createBitbucketCloudClient({
      getAccessToken: async () => 'tok',
      options: {
        fetch,
        sleep,
        onRateLimit: (sec, attempt) => seen.push({ sec, attempt }),
      },
    });
    await c.getCurrentUser();
    assert.deepEqual(seen, [{ sec: 2, attempt: 1 }]);
  });
});
