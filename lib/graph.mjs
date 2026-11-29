// Minimal client for the official Instagram Graph API (content publishing).
// Flow: create a media container -> (upload the video) -> wait until FINISHED -> media_publish.

import { readFile, stat } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';

import { isUrl, isVideo } from './post.mjs';

export const DEFAULT_VERSION = 'v24.0';
export const DEFAULT_GRAPH_URL = 'https://graph.facebook.com';
export const DEFAULT_UPLOAD_URL = 'https://rupload.facebook.com/ig-api-upload';
const TRANSIENT_CODES = new Set([1, 2, 4, 17, 32, 341, 613]);

export class GraphError extends Error {
  constructor(code, message, retryable = false) {
    super(message);
    this.name = 'GraphError';
    this.code = code;
    this.retryable = retryable;
  }
}

const obj = (v) => (typeof v === 'object' && v !== null && !Array.isArray(v) ? v : null);
const str = (v) => (typeof v === 'string' && v !== '' ? v : null);
const numOrNull = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const list = (v) => (Array.isArray(v) ? v.map(obj).filter(Boolean) : []);

/** Turns a Graph API error response into a GraphError with a stable code and a retry hint. */
export function graphError(status, body) {
  const e = obj(obj(body)?.error);
  const code = typeof e?.code === 'number' ? e.code : null;
  const sub = typeof e?.error_subcode === 'number' ? e.error_subcode : null;
  const msg = str(e?.message) ?? `HTTP ${status}`;
  const detail = `Instagram API: ${msg}${code === null ? '' : ` (code ${code}${sub === null ? '' : `/${sub}`})`}`;
  if (code === 190) return new GraphError('invalid_token', detail, false);
  if (status >= 500 || status === 429 || e?.is_transient === true || (code !== null && TRANSIENT_CODES.has(code)) || sub === 2207027) {
    return new GraphError('transient', detail, true);
  }
  if (code === 10 || (code !== null && code >= 200 && code <= 299)) return new GraphError('permission', detail, false);
  return new GraphError('api_error', detail, false);
}

/** Readable list of the calls `publish` would make. Used by every dry run; it touches no network. */
export function planCalls(post, igUserId = '{ig-user-id}') {
  const calls = [];
  const cap = `caption=${JSON.stringify(post.caption.length > 40 ? `${post.caption.slice(0, 40)}…` : post.caption)}`;
  if (post.type === 'reel') {
    const m = post.media[0];
    const cover = post.cover === null ? '' : ' cover_url=<cover>';
    if (isUrl(m)) {
      calls.push(`POST /${igUserId}/media media_type=REELS video_url=${m}${cover} ${cap}`);
    } else {
      calls.push(`POST /${igUserId}/media media_type=REELS upload_type=resumable${cover} ${cap}`);
      calls.push(`POST <upload>/{container}  (uploads ${m})`);
    }
    calls.push('GET  /{container}?fields=status_code  (every 3 s until FINISHED)');
  } else if (post.type === 'image') {
    calls.push(`POST /${igUserId}/media image_url=${post.media[0]} ${cap}`);
    calls.push('GET  /{container}?fields=status_code  (until FINISHED)');
  } else {
    post.media.forEach((m, i) => calls.push(`POST /${igUserId}/media is_carousel_item=true ${isVideo(m) ? 'media_type=VIDEO video_url' : 'image_url'}=${m}  (item ${i + 1})`));
    calls.push('GET  /{item}?fields=status_code  (each item, until FINISHED)');
    calls.push(`POST /${igUserId}/media media_type=CAROUSEL children=<items> ${cap}`);
    calls.push('GET  /{container}?fields=status_code  (until FINISHED)');
  }
  calls.push(`POST /${igUserId}/media_publish creation_id={container}`);
  return calls;
}

export function createGraphClient(options) {
  const token = options.token;
  const ig = options.igUserId;
  if (!token || !ig) throw new GraphError('missing_credentials', 'Set IG_ACCESS_TOKEN and IG_USER_ID (your Instagram professional account id).');
  const f = options.fetch ?? globalThis.fetch;
  const version = options.version ?? DEFAULT_VERSION;
  const graph = `${(options.graphUrl ?? DEFAULT_GRAPH_URL).replace(/\/$/, '')}/${version}`;
  const upload = `${(options.uploadUrl ?? DEFAULT_UPLOAD_URL).replace(/\/$/, '')}/${version}`;
  const wait = options.wait ?? sleep;
  const warn = options.warn ?? ((m) => process.stderr.write(`warning: ${m}\n`));
  const pollMs = options.pollIntervalMs ?? 3000;
  const pollLimitMs = options.pollTimeoutMs ?? 5 * 60 * 1000;
  const auth = { authorization: `OAuth ${token}` };

  async function call(url, init) {
    let res;
    try {
      res = await f(url, { method: init.method, headers: { ...auth, ...init.headers }, ...(init.body === undefined ? {} : { body: init.body }) });
    } catch (e) {
      throw new GraphError('network', `Could not reach the Instagram API: ${e instanceof Error ? e.message : String(e)}`, true);
    }
    const text = await res.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
    if (!res.ok || obj(json)?.error !== undefined) throw graphError(res.status, json);
    return obj(json) ?? {};
  }

  const get = (path, params = {}) => {
    const q = new URLSearchParams(params).toString();
    return call(`${graph}/${path}${q === '' ? '' : `?${q}`}`, { method: 'GET' });
  };
  const post = (path, params) => call(`${graph}/${path}`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(params).toString() });

  async function createContainer(params) {
    const id = str((await post(`${ig}/media`, params)).id);
    if (id === null) throw new GraphError('bad_response', 'The API did not return a container id.');
    return id;
  }

  async function containerStatus(id) {
    const r = await get(id, { fields: 'status_code,status' });
    return { id, statusCode: str(r.status_code), status: str(r.status) };
  }

  async function waitForContainer(id) {
    const tries = Math.max(1, Math.ceil(pollLimitMs / pollMs));
    for (let i = 0; i < tries; i += 1) {
      const s = await containerStatus(id);
      if (s.statusCode === 'FINISHED') return;
      if (s.statusCode === 'ERROR' || s.statusCode === 'EXPIRED') {
        throw new GraphError(s.statusCode === 'ERROR' ? 'container_error' : 'container_expired', `Instagram could not process the media (${s.statusCode}${s.status === null ? '' : `: ${s.status}`}).`, false);
      }
      await wait(pollMs);
    }
    throw new GraphError('container_timeout', `Container ${id} was not ready in time.`, true);
  }

  async function uploadVideo(container, path) {
    const size = (await stat(path)).size;
    const body = new Uint8Array(await readFile(path));
    const r = await call(`${upload}/${container}`, { method: 'POST', headers: { offset: '0', file_size: String(size) }, body });
    if (r.success !== true) throw new GraphError('upload_failed', 'The API did not confirm the video upload.', true);
  }

  async function publishingLimit() {
    const d = list((await get(`${ig}/content_publishing_limit`, { fields: 'quota_usage,config' })).data)[0];
    return { used: numOrNull(d?.quota_usage), total: numOrNull(obj(d?.config)?.quota_total) };
  }

  async function checkLimit() {
    let l;
    try {
      l = await publishingLimit();
    } catch (e) {
      if (e instanceof GraphError && e.code === 'invalid_token') throw e;
      warn(`could not read the publishing limit: ${e.message}`);
      return;
    }
    if (l.used !== null && l.total !== null && l.used >= l.total) {
      throw new GraphError('publishing_limit', `The account reached Instagram's publishing limit (${l.used}/${l.total} in 24 h).`, true);
    }
  }

  async function media(id) {
    const r = await get(id, { fields: 'id,caption,timestamp,permalink' });
    return { id: str(r.id) ?? id, caption: str(r.caption), timestamp: str(r.timestamp), permalink: str(r.permalink) };
  }

  /** Publishes a post that already passed normalizePost. Returns { id, permalink }. */
  async function publish(p) {
    await checkLimit();
    let creation;
    if (p.type === 'reel') {
      const m = p.media[0];
      const params = { media_type: 'REELS', caption: p.caption };
      if (p.cover !== null) params.cover_url = p.cover;
      if (isUrl(m)) {
        params.video_url = m;
        creation = await createContainer(params);
      } else {
        params.upload_type = 'resumable';
        creation = await createContainer(params);
        await uploadVideo(creation, m);
      }
    } else if (p.type === 'image') {
      creation = await createContainer({ image_url: p.media[0], caption: p.caption });
    } else {
      const children = [];
      for (const m of p.media) children.push(await createContainer(isVideo(m) ? { media_type: 'VIDEO', video_url: m, is_carousel_item: 'true' } : { image_url: m, is_carousel_item: 'true' }));
      for (const c of children) await waitForContainer(c);
      creation = await createContainer({ media_type: 'CAROUSEL', children: children.join(','), caption: p.caption });
    }
    await waitForContainer(creation);
    const id = str((await post(`${ig}/media_publish`, { creation_id: creation })).id);
    if (id === null) throw new GraphError('bad_response', 'media_publish did not return an id.');
    let permalink = null;
    try {
      permalink = (await media(id)).permalink;
    } catch {
      permalink = null;
    }
    return { id, permalink };
  }

  async function recentMedia(limit = 25) {
    const r = await get(`${ig}/media`, { fields: 'id,caption,timestamp,permalink', limit: String(limit) });
    return list(r.data).flatMap((m) => (str(m.id) === null ? [] : [{ id: m.id, caption: str(m.caption), timestamp: str(m.timestamp), permalink: str(m.permalink) }]));
  }

  async function account() {
    const r = await get(ig, { fields: 'id,username' });
    return { id: str(r.id) ?? ig, username: str(r.username) };
  }

  return { publish, containerStatus, publishingLimit, recentMedia, media, account };
}

export function clientFromEnv(env = process.env, extra = {}) {
  return createGraphClient({
    token: env.IG_ACCESS_TOKEN?.trim(),
    igUserId: env.IG_USER_ID?.trim(),
    version: env.IG_GRAPH_VERSION?.trim() || undefined,
    graphUrl: env.IG_GRAPH_URL?.trim() || undefined,
    uploadUrl: env.IG_UPLOAD_URL?.trim() || undefined,
    ...extra,
  });
}
