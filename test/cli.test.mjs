import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { createFakeGraph, FAKE_IG, FAKE_TOKEN, tempDir, videoFile } from './helpers.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const IGS = join(ROOT, 'bin/igs.mjs');
const MCP = join(ROOT, 'bin/igs-mcp.mjs');
const GUARD = pathToFileURL(join(ROOT, 'test/guard.mjs')).href;
const dir = tempDir();
const clip = videoFile(dir, 'clip.mp4');
const future = new Date(Date.now() + 86_400_000).toISOString();
const past = () => new Date(Date.now() - 1000).toISOString();

let fake;
let server;
let base;
before(async () => {
  fake = createFakeGraph();
  server = await fake.listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

function env(extra = {}) {
  return { PATH: process.env.PATH, HOME: dir, IGS_QUEUE: join(dir, 'q', `${Math.random()}.json`), NODE_OPTIONS: `--import ${GUARD}`, TZ: 'UTC', ...extra };
}
const withApi = (e) => ({ ...e, IG_ACCESS_TOKEN: FAKE_TOKEN, IG_USER_ID: FAKE_IG, IG_GRAPH_URL: base, IG_UPLOAD_URL: `${base}/upload` });

function igs(args, e) {
  return new Promise((done) => execFile(process.execPath, [IGS, ...args], { env: e, cwd: dir }, (err, stdout, stderr) => done({ code: err ? err.code : 0, stdout, stderr })));
}

describe('igs (CLI)', () => {
  it('prints its version', async () => {
    assert.equal((await igs(['--version'], env())).stdout.trim(), '1.0.0');
  });

  it('publish is a dry run without --publish, and needs no token', async () => {
    const r = await igs(['publish', '--type', 'reel', '--media', 'clip.mp4', '--caption', 'Hi'], env());
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /^DRY RUN: this reel is valid/);
    assert.match(r.stdout, /media_publish/);
  });

  it('schedule, list and a dry run that leaves the queue untouched', async () => {
    const e = env();
    const s = await igs(['schedule', '--type', 'reel', '--media', clip, '--caption', 'Demo', '--at', future], e);
    assert.equal(s.code, 0, s.stderr);
    assert.match(s.stdout, /^Scheduled [0-9a-f]{8}: reel/);
    assert.match((await igs(['list'], e)).stdout, /queued/);
    const before = readFileSync(e.IGS_QUEUE, 'utf8');
    assert.match((await igs(['run'], e)).stdout, /DRY RUN: no posts are due/);
    assert.equal(readFileSync(e.IGS_QUEUE, 'utf8'), before);
  });

  it('run --publish without credentials fails with a clear message', async () => {
    const r = await igs(['run', '--publish'], env());
    assert.equal(r.code, 1);
    assert.match(r.stderr, /IG_ACCESS_TOKEN/);
  });

  it('run --publish publishes due posts (against the fake API); --publicar is an alias', async () => {
    const e = withApi(env());
    const data = { version: 1, items: [{ id: 'abcd1234', type: 'reel', caption: 'Due now', media: [clip], cover: null, publishAt: past(), status: 'queued', attempts: 0, roundAttempts: 0, nextAttempt: null, error: null, mediaId: null, permalink: null, createdAt: past(), updatedAt: past() }] };
    const { mkdirSync, writeFileSync } = await import('node:fs');
    mkdirSync(join(e.IGS_QUEUE, '..'), { recursive: true });
    writeFileSync(e.IGS_QUEUE, JSON.stringify(data));
    const dry = await igs(['run'], e);
    assert.match(dry.stdout, /DRY RUN: 1 post\(s\) due/);
    const r = await igs(['run', '--publicar'], e);
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /published abcd1234 -> https:\/\/instagram\.example\/p\/M\d+\//);
    assert.match(r.stdout, /Done: 1 published, 0 to retry, 0 failed\./);
    assert.match((await igs(['list', '--all'], e)).stdout, /published/);
  });

  it('rejects bad input with exit code 2', async () => {
    const r = await igs(['schedule', '--type', 'image', '--media', './a.jpg', '--caption', 'x', '--at', future], env());
    assert.equal(r.code, 2);
    assert.match(r.stderr, /public https URL/);
  });
});

function mcpSession(e) {
  const child = spawn(process.execPath, [MCP], { env: e, cwd: dir });
  let buf = '';
  const waiting = new Map();
  child.stdout.on('data', (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) !== -1) {
      const msg = JSON.parse(buf.slice(0, i));
      buf = buf.slice(i + 1);
      waiting.get(msg.id)?.(msg);
    }
  });
  let id = 0;
  const request = (method, params) => new Promise((done) => {
    id += 1;
    waiting.set(id, done);
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
  });
  const tool = async (name, args) => {
    const r = await request('tools/call', { name, arguments: args });
    return { ...r.result, data: r.result.isError ? null : JSON.parse(r.result.content[0].text) };
  };
  return { request, tool, notify: (method) => child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method })}\n`), close: () => child.kill() };
}

describe('igs-mcp (MCP server)', () => {
  it('initialises and lists six tools', async () => {
    const s = mcpSession(env());
    const init = await s.request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '0' } });
    assert.equal(init.result.serverInfo.name, 'instagram-scheduler');
    assert.equal(init.result.protocolVersion, '2025-06-18');
    s.notify('notifications/initialized');
    const tools = (await s.request('tools/list', {})).result.tools.map((t) => t.name);
    assert.deepEqual(tools, ['schedule_post', 'list_queue', 'cancel_post', 'run_queue', 'publish_now', 'check_account']);
    s.close();
  });

  it('publish_now with publish=true stays a dry run without IGS_MCP_ALLOW_PUBLISH=1', async () => {
    for (const allow of [undefined, '', 'true', '0']) {
      const s = mcpSession(withApi(env(allow === undefined ? {} : { IGS_MCP_ALLOW_PUBLISH: allow })));
      await s.request('initialize', { protocolVersion: '2025-06-18' });
      const before = fake.media.length;
      const r = await s.tool('publish_now', { type: 'image', media: ['https://cdn.example/a.jpg'], caption: 'From the agent', publish: true });
      assert.equal(r.data.dryRun, true);
      assert.match(r.data.publishRefused, /IGS_MCP_ALLOW_PUBLISH=1/);
      assert.equal(fake.media.length, before);
      s.close();
    }
  });

  it('run_queue with publish=true stays a dry run without IGS_MCP_ALLOW_PUBLISH=1', async () => {
    const s = mcpSession(withApi(env()));
    try {
      await s.request('initialize', {});
      const soon = new Date(Date.now() + 1500).toISOString();
      const added = await s.tool('schedule_post', { type: 'image', media: ['https://cdn.example/q.jpg'], caption: 'Due', at: soon });
      assert.equal(added.data.status, 'queued');
      await new Promise((r) => setTimeout(r, 2000));
      const before = fake.media.length;
      const r = await s.tool('run_queue', { publish: true });
      assert.match(r.data.publishRefused, /IGS_MCP_ALLOW_PUBLISH=1/);
      assert.equal(fake.media.length, before);
      assert.equal((await s.tool('list_queue', {})).data[0].status, 'queued');
    } finally {
      s.close();
    }
  });

  it('publish_now is a dry run unless publish=true (with IGS_MCP_ALLOW_PUBLISH=1)', async () => {
    const s = mcpSession(withApi(env({ IGS_MCP_ALLOW_PUBLISH: '1' })));
    await s.request('initialize', { protocolVersion: '2025-06-18' });
    const before = fake.media.length;
    const dry = await s.tool('publish_now', { type: 'image', media: ['https://cdn.example/a.jpg'], caption: 'From the agent' });
    assert.equal(dry.data.dryRun, true);
    assert.equal(fake.media.length, before);
    const real = await s.tool('publish_now', { type: 'image', media: ['https://cdn.example/a.jpg'], caption: 'From the agent', publish: true });
    assert.equal(real.data.dryRun, false);
    assert.match(real.data.permalink, /instagram\.example/);
    assert.equal(real.data.publishRefused, undefined);
    assert.equal(fake.media.length, before + 1);
    s.close();
  });

  it('schedule_post, list_queue and cancel_post work on the local queue', async () => {
    const s = mcpSession(env());
    await s.request('initialize', {});
    const added = await s.tool('schedule_post', { type: 'carousel', media: ['https://cdn.example/1.jpg', 'https://cdn.example/2.jpg'], caption: 'Two', at: future });
    assert.equal(added.data.status, 'queued');
    assert.equal((await s.tool('list_queue', {})).data.length, 1);
    assert.equal((await s.tool('cancel_post', { id: added.data.id })).data.status, 'cancelled');
    const bad = await s.tool('schedule_post', { type: 'image', media: ['nope'], caption: 'x', at: future });
    assert.equal(bad.isError, true);
    s.close();
  });
});
