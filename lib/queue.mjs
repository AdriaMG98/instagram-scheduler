// Local publishing queue in a JSON file. The Instagram API has no scheduling, so posts wait here
// and `run --publish` (from cron, a systemd timer or the agent) publishes the ones that are due.

import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync, openSync, closeSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

import { normalizeCaption, normalizePost, parseWhen } from './post.mjs';

export const BACKOFF_MINUTES = [1, 2, 5, 10, 20];
export const MAX_ATTEMPTS = 5;
const MIN = 60_000;
/** A post with the same caption published up to 10 min before its time counts as ours (no duplicates after a crash). */
const DUPLICATE_WINDOW_MS = 10 * MIN;
const STALE_LOCK_MS = 15 * MIN;
const PENDING = ['queued', 'retry'];

export function defaultQueuePath(env = process.env) {
  return env.IGS_QUEUE?.trim() || join(homedir(), '.instagram-scheduler', 'queue.json');
}

export class QueueError extends Error {
  constructor(message) {
    super(message);
    this.name = 'QueueError';
  }
}

export function openQueue(path = defaultQueuePath()) {
  const lockPath = `${path}.lock`;

  function load() {
    let text;
    try {
      text = readFileSync(path, 'utf8');
    } catch (e) {
      if (e.code === 'ENOENT') return { version: 1, items: [] };
      throw e;
    }
    const data = JSON.parse(text);
    if (!Array.isArray(data?.items)) throw new QueueError(`${path} is not a queue file.`);
    return data;
  }

  function save(data) {
    mkdirSync(dirname(path), { recursive: true });
    const tmp = `${path}.${process.pid}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`);
    renameSync(tmp, path);
  }

  /** Exclusive lock with a file created by O_EXCL; a lock older than 15 min is considered abandoned. */
  function withLock(fn) {
    mkdirSync(dirname(path), { recursive: true });
    let fd;
    try {
      fd = openSync(lockPath, 'wx');
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      let age = 0;
      try {
        age = Date.now() - statSync(lockPath).mtimeMs;
      } catch {
        age = STALE_LOCK_MS;
      }
      if (age < STALE_LOCK_MS) throw new QueueError(`The queue is busy (another run holds ${lockPath}).`);
      rmSync(lockPath, { force: true });
      fd = openSync(lockPath, 'wx');
    }
    closeSync(fd);
    const release = () => rmSync(lockPath, { force: true });
    let result;
    try {
      result = fn();
    } catch (e) {
      release();
      throw e;
    }
    if (result && typeof result.then === 'function') return result.finally(release);
    release();
    return result;
  }

  function find(data, id) {
    const item = data.items.find((i) => i.id === id);
    if (item === undefined) throw new QueueError(`No post with id ${id}.`);
    return item;
  }

  function add(input, at, { now = Date.now(), cwd } = {}) {
    const post = normalizePost(input, { cwd });
    const publishAt = parseWhen(at, now);
    return withLock(() => {
      const data = load();
      const stamp = new Date(now).toISOString();
      const item = { id: randomBytes(4).toString('hex'), ...post, publishAt, status: 'queued', attempts: 0, roundAttempts: 0, nextAttempt: null, error: null, mediaId: null, permalink: null, createdAt: stamp, updatedAt: stamp };
      data.items.push(item);
      save(data);
      return item;
    });
  }

  function list() {
    return [...load().items].sort((a, b) => a.publishAt.localeCompare(b.publishAt));
  }

  function cancel(id, { now = Date.now() } = {}) {
    return withLock(() => {
      const data = load();
      const item = find(data, id);
      if (!PENDING.includes(item.status)) throw new QueueError(`Post ${id} is ${item.status}; only queued posts can be cancelled.`);
      Object.assign(item, { status: 'cancelled', nextAttempt: null, updatedAt: new Date(now).toISOString() });
      save(data);
      return item;
    });
  }

  function retry(id, { now = Date.now() } = {}) {
    return withLock(() => {
      const data = load();
      const item = find(data, id);
      if (item.status !== 'failed' && item.status !== 'cancelled') throw new QueueError(`Post ${id} is ${item.status}; only failed or cancelled posts can be retried.`);
      const stamp = new Date(now).toISOString();
      Object.assign(item, { status: 'queued', roundAttempts: 0, error: null, nextAttempt: stamp, updatedAt: stamp });
      save(data);
      return item;
    });
  }

  const dueAt = (item) => Date.parse(item.nextAttempt ?? item.publishAt);

  /**
   * Publishes the due posts. Without `publish: true` it only reports what it would do and changes nothing.
   * With it, every post is marked `publishing` (and saved) before the API call, so a crash never
   * publishes twice: the next run checks the account's recent media before trying again.
   */
  async function run({ client = null, publish = false, now = Date.now(), log = () => {} } = {}) {
    if (!publish) {
      const due = list().filter((i) => PENDING.includes(i.status) && dueAt(i) <= now);
      const stuck = list().filter((i) => i.status === 'publishing');
      return { dryRun: true, due, stuck, published: 0, retrying: 0, failed: 0 };
    }
    if (client === null) throw new QueueError('Publishing needs an API client (IG_ACCESS_TOKEN and IG_USER_ID).');
    return withLock(async () => {
      const data = load();
      const stamp = () => new Date(now).toISOString();
      let recent = null;
      const recentMedia = async () => (recent ??= await client.recentMedia(25));
      const alreadyOut = async (item) => {
        const caption = normalizeCaption(item.caption);
        const from = Date.parse(item.publishAt) - DUPLICATE_WINDOW_MS;
        return (await recentMedia()).find((r) => normalizeCaption(r.caption) === caption && r.timestamp !== null && Date.parse(r.timestamp) >= from) ?? null;
      };
      const markPublished = (item, id, permalink) => Object.assign(item, { status: 'published', mediaId: id, permalink, error: null, nextAttempt: null, updatedAt: stamp() });

      // 1. Posts left in `publishing` by a run that died: published if they are on the account, requeued if not.
      for (const item of data.items.filter((i) => i.status === 'publishing')) {
        let out = null;
        try {
          out = await alreadyOut(item);
        } catch {
          out = null;
        }
        if (out !== null) {
          markPublished(item, out.id, out.permalink);
          log(`recovered ${item.id}: it was already on the account (${out.permalink ?? out.id})`);
        } else {
          Object.assign(item, { status: 'queued', nextAttempt: stamp(), updatedAt: stamp() });
          log(`requeued ${item.id}: an earlier run was interrupted`);
        }
      }
      save(data);

      // 2. Due posts, oldest first.
      let published = 0;
      let retrying = 0;
      let failed = 0;
      const due = data.items.filter((i) => PENDING.includes(i.status) && dueAt(i) <= now).sort((a, b) => dueAt(a) - dueAt(b));
      for (const item of due) {
        Object.assign(item, { status: 'publishing', attempts: item.attempts + 1, roundAttempts: item.roundAttempts + 1, updatedAt: stamp() });
        save(data);
        try {
          const out = await alreadyOut(item);
          const result = out !== null ? { id: out.id, permalink: out.permalink } : await client.publish(item);
          markPublished(item, result.id, result.permalink);
          recent = null;
          published += 1;
          log(`published ${item.id} -> ${result.permalink ?? result.id}`);
        } catch (e) {
          const retryable = e?.retryable === true;
          const message = e instanceof Error ? e.message : String(e);
          if (retryable && item.roundAttempts < MAX_ATTEMPTS) {
            const minutes = BACKOFF_MINUTES[Math.min(item.roundAttempts, BACKOFF_MINUTES.length) - 1];
            Object.assign(item, { status: 'retry', error: message, nextAttempt: new Date(now + minutes * MIN).toISOString(), updatedAt: stamp() });
            retrying += 1;
            log(`retry ${item.id} in ${minutes} min: ${message}`);
          } else {
            const reason = retryable ? `${message} (gave up after ${MAX_ATTEMPTS} attempts)` : message;
            Object.assign(item, { status: 'failed', error: reason, nextAttempt: null, updatedAt: stamp() });
            failed += 1;
            log(`failed ${item.id}: ${reason}`);
          }
        }
        save(data);
      }
      return { dryRun: false, due, stuck: [], published, retrying, failed };
    });
  }

  return { path, add, list, cancel, retry, run };
}
