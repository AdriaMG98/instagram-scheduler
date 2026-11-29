#!/usr/bin/env node
// igs — schedule and publish Instagram posts through the official Graph API.

import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';

import { checkAccount, context, listQueue, publishNow, runQueue, schedule, status, VERSION } from '../lib/actions.mjs';

const HELP = `igs ${VERSION} — Instagram scheduler for agents (official Graph API only)

Usage:
  igs schedule --type <reel|image|carousel> --media <file|url> [--media <url> ...]
               (--caption <text> | --caption-file <file>) --at <date> [--cover <url>]
  igs list [--all] [--json]
  igs cancel <id>
  igs retry <id>
  igs run [--publish]          publish the posts that are due (dry run without --publish)
  igs publish <post options>   publish one post now (dry run without --publish)
  igs check                    read the account name and the 24 h publishing limit
  igs status <container-id>    read a media container's processing status
  igs --version

Dates: 2026-12-01T10:00 (this machine's time zone) or 2026-12-01T10:00+01:00.
Environment: IG_ACCESS_TOKEN, IG_USER_ID, IG_GRAPH_VERSION (v24.0), IGS_QUEUE.
Nothing is ever published without --publish.`;

const OPTIONS = {
  type: { type: 'string' },
  media: { type: 'string', multiple: true },
  caption: { type: 'string' },
  'caption-file': { type: 'string' },
  cover: { type: 'string' },
  at: { type: 'string' },
  publish: { type: 'boolean', default: false },
  publicar: { type: 'boolean', default: false },
  all: { type: 'boolean', default: false },
  json: { type: 'boolean', default: false },
  help: { type: 'boolean', short: 'h', default: false },
  version: { type: 'boolean', short: 'v', default: false },
};

const out = (s = '') => process.stdout.write(`${s}\n`);
const local = (iso) => (iso ? new Date(iso).toLocaleString('sv-SE', { hour12: false }).slice(0, 16) : '-');

function postArgs(v) {
  let caption = v.caption;
  if (v['caption-file'] !== undefined) caption = readFileSync(v['caption-file'], 'utf8');
  return { type: v.type, media: v.media ?? [], caption, cover: v.cover, cwd: process.cwd() };
}

function printItem(i) {
  const where = i.status === 'published' ? (i.permalink ?? i.mediaId) : i.status === 'retry' ? `next try ${local(i.nextAttempt)}` : '';
  out(`${i.id}  ${local(i.publishAt)}  ${i.type.padEnd(8)}  ${i.status.padEnd(10)}  ${JSON.stringify(i.caption.slice(0, 40))}${where ? `  ${where}` : ''}`);
  if (i.error) out(`          error: ${i.error}`);
}

async function main(argv) {
  const { values: v, positionals } = parseArgs({ args: argv, options: OPTIONS, allowPositionals: true });
  const publish = v.publish || v.publicar;
  if (v.version) return out(VERSION);
  const [cmd, arg] = positionals;
  if (v.help || cmd === undefined || cmd === 'help') return out(HELP);
  const ctx = context();

  switch (cmd) {
    case 'schedule': {
      const item = schedule(ctx, { ...postArgs(v), at: v.at });
      if (v.json) return out(JSON.stringify(item, null, 2));
      out(`Scheduled ${item.id}: ${item.type} for ${local(item.publishAt)} (${item.publishAt}).`);
      return out(`Queue: ${ctx.queue.path}. Nothing is published until \`igs run --publish\` runs at or after that time.`);
    }
    case 'list': {
      const items = listQueue(ctx, { all: v.all });
      if (v.json) return out(JSON.stringify(items, null, 2));
      if (items.length === 0) return out(v.all ? 'The queue is empty.' : 'Nothing pending. (`igs list --all` shows published and cancelled posts too.)');
      for (const i of items) printItem(i);
      return;
    }
    case 'cancel': {
      const item = ctx.queue.cancel(required(arg, 'id'));
      return out(`Cancelled ${item.id}.`);
    }
    case 'retry': {
      const item = ctx.queue.retry(required(arg, 'id'));
      return out(`Requeued ${item.id}: it goes out on the next \`igs run --publish\`.`);
    }
    case 'run': {
      const r = await runQueue(ctx, { publish, log: (m) => out(m) });
      if (v.json) return out(JSON.stringify(r, null, 2));
      if (r.dryRun) {
        if (r.due.length === 0) out('DRY RUN: no posts are due.');
        else {
          out(`DRY RUN: ${r.due.length} post(s) due; with --publish they would go out now:`);
          for (const i of r.due) printItem(i);
        }
        if (r.stuck.length > 0) out(`${r.stuck.length} post(s) were left 'publishing' by an interrupted run; --publish checks the account before retrying them.`);
        return;
      }
      return out(`Done: ${r.published} published, ${r.retrying} to retry, ${r.failed} failed.`);
    }
    case 'publish': {
      const r = await publishNow(ctx, { ...postArgs(v), publish });
      if (v.json) return out(JSON.stringify(r, null, 2));
      if (r.dryRun) {
        out(`DRY RUN: this ${r.post.type} is valid. With --publish these calls would be made:`);
        for (const c of r.calls) out(`  ${c}`);
        return;
      }
      return out(`Published: ${r.permalink ?? r.id}`);
    }
    case 'check': {
      const r = await checkAccount(ctx);
      if (v.json) return out(JSON.stringify(r, null, 2));
      out(`Account: @${r.account.username ?? '?'} (${r.account.id})`);
      return out(`Publishing limit: ${r.limit.used ?? '?'}/${r.limit.total ?? '?'} posts in the last 24 h`);
    }
    case 'status': {
      const r = await status(ctx, required(arg, 'container id'));
      if (v.json) return out(JSON.stringify(r, null, 2));
      return out(`${r.id}: ${r.statusCode ?? 'unknown'}${r.status ? ` (${r.status})` : ''}`);
    }
    default:
      throw Object.assign(new Error(`Unknown command "${cmd}". Run \`igs help\`.`), { usage: true });
  }
}

function required(value, name) {
  if (value === undefined || value === '') throw Object.assign(new Error(`Missing the ${name}.`), { usage: true });
  return value;
}

main(process.argv.slice(2)).catch((e) => {
  process.stderr.write(`igs: ${e instanceof Error ? e.message : String(e)}\n`);
  process.exit(e?.usage || e?.code === 'ERR_PARSE_ARGS_UNKNOWN_OPTION' || e?.name === 'PostError' ? 2 : 1);
});
