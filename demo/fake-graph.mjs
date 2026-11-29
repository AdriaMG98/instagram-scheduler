// A fake Instagram Graph API for tests and the demo. It never talks to Meta.
// Use it in-process (`fake.fetch`) or as a local HTTP server (`node demo/fake-graph.mjs <port-file>`).

import { createServer } from 'node:http';
import { realpathSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const FAKE_TOKEN = 'fake-token';
export const FAKE_IG = '1000000000';

/**
 * options.pollsBeforeFinished: how many status reads say IN_PROGRESS before FINISHED (default 1).
 * options.failures: array of { when: (call) => boolean, status, error } consumed once each.
 * options.quota: [used, total] for content_publishing_limit.
 */
export function createFakeGraph(options = {}) {
  const calls = [];
  const containers = new Map();
  const media = [];
  const failures = [...(options.failures ?? [])];
  let n = 0;
  const uploadHost = options.uploadHost ?? 'upload.invalid';
  const pollsBeforeFinished = options.pollsBeforeFinished ?? 1;
  const now = options.now ?? (() => Date.now());

  function handle(method, url, headers, body) {
    const u = new URL(url);
    const parts = u.pathname.split('/').filter(Boolean);
    const params = typeof body === 'string' ? Object.fromEntries(new URLSearchParams(body)) : {};
    const call = { method, path: u.pathname, host: u.host, query: Object.fromEntries(u.searchParams), params, bytes: body instanceof Uint8Array ? body.length : null, headers };
    calls.push(call);
    const idx = failures.findIndex((f) => f.when(call));
    if (idx !== -1) {
      const f = failures.splice(idx, 1)[0];
      return [f.status ?? 400, { error: f.error ?? { message: 'fake failure', code: 100 } }];
    }
    if (headers.authorization !== `OAuth ${FAKE_TOKEN}`) return [400, { error: { message: 'Invalid OAuth access token', code: 190 } }];
    // Upload host: /<prefix?>/<version>/<container>
    if (method === 'POST' && u.host === uploadHost) {
      const c = containers.get(parts.at(-1));
      if (!c) return [400, { error: { message: 'unknown container', code: 100 } }];
      c.uploaded = call.bytes;
      return [200, { success: true }];
    }
    const [, first, second] = parts; // parts[0] is the version
    if (method === 'GET' && first === FAKE_IG && second === undefined) return [200, { id: FAKE_IG, username: 'demo_account' }];
    if (method === 'GET' && first === FAKE_IG && second === 'content_publishing_limit') {
      const [used, total] = options.quota ?? [media.length, 100];
      return [200, { data: [{ quota_usage: used, config: { quota_total: total, quota_duration: 86400 } }] }];
    }
    if (method === 'GET' && first === FAKE_IG && second === 'media') {
      return [200, { data: [...media].reverse().slice(0, Number(call.query.limit ?? 25)) }];
    }
    if (method === 'POST' && first === FAKE_IG && second === 'media') {
      n += 1;
      const id = `C${n}`;
      containers.set(id, { id, params, polls: 0, uploaded: null });
      return [200, { id }];
    }
    if (method === 'POST' && first === FAKE_IG && second === 'media_publish') {
      const c = containers.get(params.creation_id);
      if (!c) return [400, { error: { message: 'unknown creation_id', code: 100 } }];
      const id = `M${media.length + 1}`;
      media.push({ id, caption: c.params.caption ?? null, timestamp: new Date(now()).toISOString(), permalink: `https://instagram.example/p/${id}/` });
      return [200, { id }];
    }
    if (method === 'GET' && containers.has(first)) {
      const c = containers.get(first);
      c.polls += 1;
      return [200, { id: first, status_code: c.polls > pollsBeforeFinished ? 'FINISHED' : 'IN_PROGRESS' }];
    }
    const m = media.find((x) => x.id === first);
    if (method === 'GET' && m) return [200, m];
    return [400, { error: { message: `fake graph: no route for ${method} ${u.pathname}`, code: 100 } }];
  }

  async function fetch(url, init = {}) {
    const [status, json] = handle(init.method ?? 'GET', url, init.headers ?? {}, init.body);
    return new Response(JSON.stringify(json), { status, headers: { 'content-type': 'application/json' } });
  }

  /** HTTP version. Uploads are served under /upload/ (set IG_UPLOAD_URL=http://127.0.0.1:<port>/upload). */
  function listen(port = 0) {
    const server = createServer((req, res) => {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        const buf = Buffer.concat(chunks);
        const isUpload = req.url.startsWith('/upload/');
        const isForm = (req.headers['content-type'] ?? '').includes('x-www-form-urlencoded');
        const url = isUpload ? `http://${uploadHost}${req.url.slice('/upload'.length)}` : `http://${req.headers.host}${req.url}`;
        const [status, json] = handle(req.method, url, req.headers, isForm ? buf.toString() : new Uint8Array(buf));
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(json));
      });
    });
    return new Promise((done) => server.listen(port, '127.0.0.1', () => done(server)));
  }

  return { fetch, listen, calls, containers, media };
}

const isMain = process.argv[1] !== undefined && pathToFileURL(realpathSync(process.argv[1])).href === import.meta.url;
if (isMain) {
  const server = await createFakeGraph().listen(0);
  const port = server.address().port;
  if (process.argv[2]) writeFileSync(process.argv[2], String(port));
  process.stderr.write(`fake graph listening on 127.0.0.1:${port}\n`);
}
