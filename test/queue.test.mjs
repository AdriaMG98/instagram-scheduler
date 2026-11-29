import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';

import { openQueue, QueueError } from '../lib/queue.mjs';
import { fakeClient, tempDir } from './helpers.mjs';

const T0 = Date.parse('2026-12-01T09:00:00Z');
const MIN = 60_000;
const img = (caption = 'Morning post') => ({ type: 'image', media: ['https://cdn.example/a.jpg'], caption });
let n = 0;
const fresh = () => openQueue(join(tempDir(), `q${(n += 1)}`, 'queue.json'));
const mediaPosts = (fake) => fake.calls.filter((c) => c.method === 'POST' && c.path.endsWith('/media')).length;

describe('queue', () => {
  it('stores posts in the JSON file and lists them by date', () => {
    const q = fresh();
    q.add(img('later'), '2026-12-01T12:00Z', { now: T0 });
    const a = q.add(img('sooner'), '2026-12-01T10:00Z', { now: T0 });
    assert.deepEqual(q.list().map((i) => i.caption), ['sooner', 'later']);
    assert.equal(JSON.parse(readFileSync(q.path, 'utf8')).items.length, 2);
    assert.equal(a.status, 'queued');
  });

  it('dry run lists what is due and changes nothing', async () => {
    const q = fresh();
    q.add(img(), '2026-12-01T10:00Z', { now: T0 });
    const before = readFileSync(q.path, 'utf8');
    const r = await q.run({ now: T0 + 61 * MIN });
    assert.equal(r.dryRun, true);
    assert.equal(r.due.length, 1);
    assert.equal(readFileSync(q.path, 'utf8'), before);
  });

  it('publishes only what is due', async () => {
    const q = fresh();
    const { fake, client } = fakeClient();
    const due = q.add(img('due'), '2026-12-01T10:00Z', { now: T0 });
    const later = q.add(img('later'), '2026-12-02T10:00Z', { now: T0 });
    const r = await q.run({ client, publish: true, now: T0 + 61 * MIN });
    assert.equal(r.published, 1);
    const byId = Object.fromEntries(q.list().map((i) => [i.id, i]));
    assert.equal(byId[due.id].status, 'published');
    assert.equal(byId[due.id].permalink, 'https://instagram.example/p/M1/');
    assert.equal(byId[later.id].status, 'queued');
    assert.equal(fake.media.length, 1);
  });

  it('retries transient errors with backoff, then publishes', async () => {
    const q = fresh();
    const { client } = fakeClient({ failures: [{ when: (c) => c.path.endsWith('/media_publish'), status: 500 }] });
    const item = q.add(img(), '2026-12-01T10:00Z', { now: T0 });
    const t = T0 + 61 * MIN;
    const r1 = await q.run({ client, publish: true, now: t });
    assert.equal(r1.retrying, 1);
    let it1 = q.list()[0];
    assert.equal(it1.status, 'retry');
    assert.equal(it1.nextAttempt, new Date(t + MIN).toISOString());
    assert.equal((await q.run({ client, publish: true, now: t + 30_000 })).published, 0);
    assert.equal((await q.run({ client, publish: true, now: t + MIN })).published, 1);
    it1 = q.list()[0];
    assert.equal(it1.id, item.id);
    assert.equal(it1.status, 'published');
    assert.equal(it1.attempts, 2);
  });

  it('fails at once on a non-retryable error, and retry() requeues it', async () => {
    const q = fresh();
    const { client } = fakeClient({ failures: [{ when: (c) => c.path.endsWith('/media'), status: 400, error: { message: 'Unsupported format', code: 9004 } }] });
    const item = q.add(img(), '2026-12-01T10:00Z', { now: T0 });
    const r = await q.run({ client, publish: true, now: T0 + 61 * MIN });
    assert.equal(r.failed, 1);
    assert.match(q.list()[0].error, /Unsupported format/);
    q.retry(item.id, { now: T0 + 62 * MIN });
    assert.equal((await q.run({ client, publish: true, now: T0 + 62 * MIN })).published, 1);
  });

  it('gives up after 5 transient failures in a round', async () => {
    const q = fresh();
    const always = Array.from({ length: 5 }, () => ({ when: (c) => c.path.endsWith('/media_publish'), status: 503 }));
    const { client } = fakeClient({ failures: always });
    q.add(img(), '2026-12-01T10:00Z', { now: T0 });
    let t = T0 + 61 * MIN;
    for (let i = 0; i < 5; i += 1) {
      await q.run({ client, publish: true, now: t });
      t += 30 * MIN;
    }
    const item = q.list()[0];
    assert.equal(item.status, 'failed');
    assert.match(item.error, /gave up after 5 attempts/);
  });

  it('does not publish twice when the same caption is already on the account', async () => {
    const q = fresh();
    const { fake, client } = fakeClient();
    fake.media.push({ id: 'M9', caption: 'Morning   post', timestamp: new Date(T0 + 59 * MIN).toISOString(), permalink: 'https://instagram.example/p/M9/' });
    q.add(img('Morning post'), '2026-12-01T10:00Z', { now: T0 });
    const r = await q.run({ client, publish: true, now: T0 + 61 * MIN });
    assert.equal(r.published, 1);
    assert.equal(q.list()[0].mediaId, 'M9');
    assert.equal(mediaPosts(fake), 0);
  });

  it('recovers a post left "publishing" by a crash: requeues it if it never went out', async () => {
    const q = fresh();
    const { fake, client } = fakeClient();
    q.add(img(), '2026-12-01T10:00Z', { now: T0 });
    const data = JSON.parse(readFileSync(q.path, 'utf8'));
    data.items[0].status = 'publishing';
    writeFileSync(q.path, JSON.stringify(data));
    const logs = [];
    const r = await q.run({ client, publish: true, now: T0 + 61 * MIN, log: (m) => logs.push(m) });
    assert.match(logs[0], /requeued/);
    assert.equal(r.published, 1);
    assert.equal(mediaPosts(fake), 1);
  });

  it('recovers a post left "publishing" by a crash: marks it published if it already went out', async () => {
    const q = fresh();
    const { fake, client } = fakeClient();
    q.add(img('Crash test'), '2026-12-01T10:00Z', { now: T0 });
    const data = JSON.parse(readFileSync(q.path, 'utf8'));
    data.items[0].status = 'publishing';
    writeFileSync(q.path, JSON.stringify(data));
    fake.media.push({ id: 'M7', caption: 'Crash test', timestamp: new Date(T0 + 60 * MIN).toISOString(), permalink: 'https://instagram.example/p/M7/' });
    const r = await q.run({ client, publish: true, now: T0 + 61 * MIN });
    assert.equal(r.published, 0);
    assert.equal(q.list()[0].status, 'published');
    assert.equal(q.list()[0].mediaId, 'M7');
    assert.equal(mediaPosts(fake), 0);
  });

  it('cancels queued posts and refuses to cancel published ones', async () => {
    const q = fresh();
    const { client } = fakeClient();
    const a = q.add(img('a'), '2026-12-01T10:00Z', { now: T0 });
    const b = q.add(img('b'), '2026-12-01T10:00Z', { now: T0 });
    q.cancel(b.id);
    await q.run({ client, publish: true, now: T0 + 61 * MIN });
    assert.equal(q.list().find((i) => i.id === b.id).status, 'cancelled');
    assert.throws(() => q.cancel(a.id), (e) => e instanceof QueueError && /published/.test(e.message));
  });

  it('refuses to run while another run holds the lock', () => {
    const q = fresh();
    q.add(img(), '2026-12-01T10:00Z', { now: T0 });
    writeFileSync(`${q.path}.lock`, '');
    assert.throws(() => q.add(img(), '2026-12-01T10:00Z', { now: T0 }), /queue is busy/);
  });
});
