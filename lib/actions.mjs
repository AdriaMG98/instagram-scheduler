// The operations shared by the CLI and the MCP server. Anything that talks to Instagram
// to publish is a dry run unless `publish` is true.

import { clientFromEnv, planCalls } from './graph.mjs';
import { normalizePost } from './post.mjs';
import { defaultQueuePath, openQueue } from './queue.mjs';

export const VERSION = '1.0.0';

export function context(env = process.env, overrides = {}) {
  return {
    env,
    queue: overrides.queue ?? openQueue(defaultQueuePath(env)),
    client: overrides.client ?? null,
    makeClient: () => overrides.client ?? clientFromEnv(env),
  };
}

export function schedule(ctx, { type, media, caption, cover, at, cwd }) {
  return ctx.queue.add({ type, media, caption, cover }, at, { cwd });
}

export function listQueue(ctx, { all = false } = {}) {
  const items = ctx.queue.list();
  return all ? items : items.filter((i) => ['queued', 'retry', 'publishing', 'failed'].includes(i.status));
}

export async function runQueue(ctx, { publish = false, log } = {}) {
  if (!publish) return ctx.queue.run({ publish: false });
  return ctx.queue.run({ publish: true, client: ctx.makeClient(), log });
}

export async function publishNow(ctx, { type, media, caption, cover, cwd, publish = false }) {
  const post = normalizePost({ type, media, caption, cover }, { cwd });
  if (!publish) return { dryRun: true, post, calls: planCalls(post, ctx.env.IG_USER_ID?.trim() || '{ig-user-id}') };
  const result = await ctx.makeClient().publish(post);
  return { dryRun: false, post, ...result };
}

export async function checkAccount(ctx) {
  const client = ctx.makeClient();
  const account = await client.account();
  const limit = await client.publishingLimit();
  return { account, limit };
}

export async function status(ctx, id) {
  const client = ctx.makeClient();
  const s = await client.containerStatus(id);
  return s;
}
