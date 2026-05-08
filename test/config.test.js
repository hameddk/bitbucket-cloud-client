import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { createBitbucketCloudClient, BitbucketConfigError } from '../src/index.js';
import { makeScriptedFetch } from './_helpers.js';

const baseOpts = () => ({
  getAccessToken: async () => 'tok',
  options: { fetch: makeScriptedFetch([]).fetch },
});

describe('createBitbucketCloudClient — config validation', () => {
  it('throws on missing options', () => {
    assert.throws(() => createBitbucketCloudClient(), BitbucketConfigError);
  });
  it('throws on missing getAccessToken', () => {
    const o = baseOpts();
    delete o.getAccessToken;
    assert.throws(() => createBitbucketCloudClient(o), BitbucketConfigError);
  });
  it('throws on invalid autoRetryRateLimit', () => {
    const o = baseOpts();
    o.options.autoRetryRateLimit = 'sometimes';
    assert.throws(() => createBitbucketCloudClient(o), BitbucketConfigError);
  });
  it('builds client with all 9 methods', () => {
    const c = createBitbucketCloudClient(baseOpts());
    for (const m of [
      'listPullRequests',
      'listPullRequestsAll',
      'listTags',
      'listTagsAll',
      'listWorkspaces',
      'listWorkspacesAll',
      'listRepositories',
      'listRepositoriesAll',
      'getCurrentUser',
    ]) {
      assert.equal(typeof c[m], 'function', `${m} should be a function`);
    }
  });
});
