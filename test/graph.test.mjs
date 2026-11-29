import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { createGraphClient, graphError, GraphError, planCalls } from '../lib/graph.mjs';
import { normalizePost } from '../lib/post.mjs';
import { fakeClient, FAKE_IG, tempDir, videoFile } from './helpers.mjs';

const dir = tempDir();
const clip = videoFile(dir, 'clip.mp4', 1234);
const posts = (fake) => fake.calls.filter((c) => c.method === 'POST');

describe('publish', () => {
  it('reel from a local file: resumable container, upload, wait, publish, permalink', async () => {
    const { fake, client } = fakeClient();
    const r = await client.publish(normalizePost({ type: 'reel', media: [clip], caption: 'Hello' }));
    assert.deepEqual(r, { id: 'M1', permalink: 'https://instagram.example/p/M1/' });
    const steps = fake.calls.map((c) => `${c.method} ${c.host} ${c.path}`);
    assert.deepEqual(steps, [
      `GET graph.invalid /v24.0/${FAKE_IG}/content_publishing_limit`,
      `POST graph.invalid /v24.0/${FAKE_IG}/media`,
      'POST upload.invalid /v24.0/C1',
      'GET graph.invalid /v24.0/C1',
      'GET graph.invalid /v24.0/C1',
      `POST graph.invalid /v24.0/${FAKE_IG}/media_publish`,
      'GET graph.invalid /v24.0/M1',
    ]);
    assert.deepEqual(fake.calls[1].params, { media_type: 'REELS', caption: 'Hello', upload_type: 'resumable' });
    assert.equal(fake.calls[2].bytes, 1234);
    assert.equal(fake.calls[2].headers.file_size, '1234');
    assert.equal(fake.calls[5].params.creation_id, 'C1');
  });

  it('reel from a URL with a cover: video_url and cover_url, no upload', async () => {
    const { fake, client } = fakeClient();
    await client.publish(normalizePost({ type: 'reel', media: ['https://cdn.example/v.mp4'], caption: 'Hi', cover: 'https://cdn.example/c.jpg' }));
    assert.deepEqual(posts(fake)[0].params, { media_type: 'REELS', caption: 'Hi', cover_url: 'https://cdn.example/c.jpg', video_url: 'https://cdn.example/v.mp4' });
    assert.equal(fake.calls.some((c) => c.host === 'upload.invalid'), false);
  });

  it('image: one container with image_url', async () => {
    const { fake, client } = fakeClient();
    await client.publish(normalizePost({ type: 'image', media: ['https://cdn.example/a.jpg'], caption: 'Pic' }));
    assert.deepEqual(posts(fake)[0].params, { image_url: 'https://cdn.example/a.jpg', caption: 'Pic' });
    assert.equal(posts(fake).length, 2);
  });

  it('carousel: one item per media (videos as VIDEO), then the CAROUSEL container', async () => {
    const { fake, client } = fakeClient();
    await client.publish(normalizePost({ type: 'carousel', media: ['https://cdn.example/1.jpg', 'https://cdn.example/2.png', 'https://cdn.example/3.mp4'], caption: 'Three' }));
    const p = posts(fake).map((c) => c.params);
    assert.deepEqual(p[0], { image_url: 'https://cdn.example/1.jpg', is_carousel_item: 'true' });
    assert.deepEqual(p[2], { media_type: 'VIDEO', video_url: 'https://cdn.example/3.mp4', is_carousel_item: 'true' });
    assert.deepEqual(p[3], { media_type: 'CAROUSEL', children: 'C1,C2,C3', caption: 'Three' });
    assert.deepEqual(p[4], { creation_id: 'C4' });
  });

  it('stops before creating anything when the 24 h limit is used up', async () => {
    const { fake, client } = fakeClient({ quota: [100, 100] });
    await assert.rejects(client.publish(normalizePost({ type: 'image', media: ['https://cdn.example/a.jpg'], caption: 'x' })), (e) => e.code === 'publishing_limit' && e.retryable === true);
    assert.equal(posts(fake).length, 0);
  });

  it('a bad token is not retryable', async () => {
    const { client } = fakeClient({}, { token: 'wrong' });
    await assert.rejects(client.publish(normalizePost({ type: 'image', media: ['https://cdn.example/a.jpg'], caption: 'x' })), (e) => e.code === 'invalid_token' && e.retryable === false);
  });

  it('a container in ERROR fails without publishing', async () => {
    const { fake } = fakeClient();
    const client = createGraphClient({ token: 'fake-token', igUserId: FAKE_IG, graphUrl: 'http://graph.invalid', uploadUrl: 'http://upload.invalid', wait: async () => {},
      fetch: async (url, init) => (url.includes('/C1?') ? new Response(JSON.stringify({ status_code: 'ERROR', status: 'bad codec' }), { status: 200 }) : fake.fetch(url, init)) });
    await assert.rejects(client.publish(normalizePost({ type: 'image', media: ['https://cdn.example/a.jpg'], caption: 'x' })), (e) => e.code === 'container_error' && /bad codec/.test(e.message));
    assert.equal(fake.calls.some((c) => c.path.endsWith('/media_publish')), false);
  });

  it('gives up waiting after the poll timeout, as a retryable error', async () => {
    const { client } = fakeClient({ pollsBeforeFinished: 1000 }, { pollIntervalMs: 10, pollTimeoutMs: 30 });
    await assert.rejects(client.publish(normalizePost({ type: 'image', media: ['https://cdn.example/a.jpg'], caption: 'x' })), (e) => e.code === 'container_timeout' && e.retryable);
  });
});

describe('errors and setup', () => {
  it('maps Graph errors to stable codes', () => {
    assert.equal(graphError(500, null).code, 'transient');
    assert.equal(graphError(400, { error: { code: 4 } }).retryable, true);
    assert.equal(graphError(400, { error: { code: 100, error_subcode: 2207027 } }).code, 'transient');
    assert.equal(graphError(403, { error: { code: 10 } }).code, 'permission');
    assert.equal(graphError(400, { error: { code: 200 } }).code, 'permission');
    assert.equal(graphError(400, { error: { code: 100, message: 'bad' } }).code, 'api_error');
    assert.match(graphError(400, { error: { code: 100, message: 'bad' } }).message, /bad \(code 100\)/);
  });

  it('refuses to start without credentials', () => {
    assert.throws(() => createGraphClient({ token: '', igUserId: '1' }), (e) => e instanceof GraphError && e.code === 'missing_credentials');
  });

  it('the test guard blocks the real Meta hosts', async () => {
    const client = createGraphClient({ token: 't', igUserId: '1', wait: async () => {} });
    await assert.rejects(client.account(), (e) => e.code === 'network' && /test guard: blocked a request to graph\.facebook\.com/.test(e.message));
  });

  it('planCalls describes the calls without any network', () => {
    const calls = planCalls(normalizePost({ type: 'reel', media: [clip], caption: 'Hello' }), '42');
    assert.equal(calls[0], 'POST /42/media media_type=REELS upload_type=resumable caption="Hello"');
    assert.equal(calls.at(-1), 'POST /42/media_publish creation_id={container}');
  });
});
