#!/usr/bin/env node
// MCP server (stdio, newline-delimited JSON-RPC) exposing the scheduler to any agent harness.
// No dependencies. Publishing needs two locks: the server started with IGS_MCP_ALLOW_PUBLISH=1 (set by the
// person in the MCP config) AND the call passing "publish": true. Without both, every call is a dry run.

import { realpathSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';

import { checkAccount, context, listQueue, publishNow, runQueue, schedule, VERSION } from '../lib/actions.mjs';

const SUPPORTED = ['2025-06-18', '2025-03-26', '2024-11-05'];
export const ALLOW_PUBLISH_ENV = 'IGS_MCP_ALLOW_PUBLISH';
const publishAllowed = (env) => env?.[ALLOW_PUBLISH_ENV]?.trim() === '1';
const REFUSED = `publish=true ignored: this MCP server was started without ${ALLOW_PUBLISH_ENV}=1, so this was a dry run. Only the person can enable publishing, in the MCP server config.`;

const POST_PROPS = {
  type: { type: 'string', enum: ['reel', 'image', 'carousel'], description: 'reel: one .mp4/.mov (local file or https URL). image: one https image URL. carousel: 2-10 https URLs.' },
  media: { type: 'array', items: { type: 'string' }, description: 'Absolute path to a local video (reels only) or public https URLs. Instagram downloads images itself, so they must be public.' },
  caption: { type: 'string', description: 'Caption, up to 2200 characters.' },
  cover: { type: 'string', description: 'Optional cover image URL (https), reels only.' },
};

const TOOLS = [
  {
    name: 'schedule_post',
    description: 'Add a post to the local queue for a future date. Local only: nothing reaches Instagram until run_queue is called with publish=true at or after that time.',
    inputSchema: { type: 'object', properties: { ...POST_PROPS, at: { type: 'string', description: '2026-12-01T10:00 (server time zone) or with offset, 2026-12-01T10:00+01:00.' } }, required: ['type', 'media', 'caption', 'at'] },
  },
  {
    name: 'list_queue',
    description: 'List the queued posts (pending, retrying, failed). all=true also shows published and cancelled ones.',
    inputSchema: { type: 'object', properties: { all: { type: 'boolean' } } },
  },
  {
    name: 'cancel_post',
    description: 'Cancel a queued post by id. Local only.',
    inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
  },
  {
    name: 'run_queue',
    description: 'Publish the posts that are due. DRY RUN unless publish=true AND the server was started with IGS_MCP_ALLOW_PUBLISH=1: otherwise it only lists what would go out. Only set publish=true when the person asked to publish.',
    inputSchema: { type: 'object', properties: { publish: { type: 'boolean', default: false } } },
  },
  {
    name: 'publish_now',
    description: 'Publish one post immediately. DRY RUN unless publish=true AND the server was started with IGS_MCP_ALLOW_PUBLISH=1: otherwise it validates the post and returns the API calls it would make. Only set publish=true when the person asked to publish.',
    inputSchema: { type: 'object', properties: { ...POST_PROPS, publish: { type: 'boolean', default: false } }, required: ['type', 'media', 'caption'] },
  },
  {
    name: 'check_account',
    description: 'Read-only: account username and the 24 h publishing limit. Use it to test the token.',
    inputSchema: { type: 'object', properties: {} },
  },
];

async function callTool(ctx, name, a = {}) {
  const asked = a.publish === true;
  const publish = asked && publishAllowed(ctx.env);
  const refused = asked && !publish ? { publishRefused: REFUSED } : {};
  switch (name) {
    case 'schedule_post':
      return schedule(ctx, { ...a, cwd: process.cwd() });
    case 'list_queue':
      return listQueue(ctx, { all: a.all === true });
    case 'cancel_post':
      return ctx.queue.cancel(String(a.id ?? ''));
    case 'run_queue': {
      const log = [];
      const r = await runQueue(ctx, { publish, log: (m) => log.push(m) });
      return { ...refused, ...r, log };
    }
    case 'publish_now':
      return { ...refused, ...(await publishNow(ctx, { ...a, cwd: process.cwd(), publish })) };
    case 'check_account':
      return checkAccount(ctx);
    default:
      throw Object.assign(new Error(`Unknown tool: ${name}`), { rpc: -32602 });
  }
}

export function createServer(ctx = context()) {
  return async function handle(msg) {
    const { id, method, params } = msg;
    const isRequest = id !== undefined && id !== null;
    const reply = (result) => (isRequest ? { jsonrpc: '2.0', id, result } : null);
    const fail = (code, message) => (isRequest ? { jsonrpc: '2.0', id, error: { code, message } } : null);
    switch (method) {
      case 'initialize': {
        const asked = params?.protocolVersion;
        return reply({ protocolVersion: SUPPORTED.includes(asked) ? asked : SUPPORTED[0], capabilities: { tools: {} }, serverInfo: { name: 'instagram-scheduler', version: VERSION } });
      }
      case 'ping':
        return reply({});
      case 'tools/list':
        return reply({ tools: TOOLS });
      case 'tools/call': {
        try {
          const result = await callTool(ctx, params?.name, params?.arguments ?? {});
          return reply({ content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] });
        } catch (e) {
          if (e?.rpc) return fail(e.rpc, e.message);
          return reply({ content: [{ type: 'text', text: `Error: ${e instanceof Error ? e.message : String(e)}` }], isError: true });
        }
      }
      default:
        if (typeof method === 'string' && method.startsWith('notifications/')) return null;
        return fail(-32601, `Method not found: ${method}`);
    }
  };
}

const isMain = process.argv[1] !== undefined && pathToFileURL(realpathSync(process.argv[1])).href === import.meta.url;
if (isMain) {
  const handle = createServer();
  const rl = createInterface({ input: process.stdin });
  let chain = Promise.resolve();
  rl.on('line', (line) => {
    if (line.trim() === '') return;
    chain = chain.then(async () => {
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } })}\n`);
        return;
      }
      const res = await handle(msg);
      if (res !== null) process.stdout.write(`${JSON.stringify(res)}\n`);
    });
  });
}
