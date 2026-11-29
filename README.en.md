# instagram-scheduler — let your agent schedule Instagram posts

[Castellano](README.md) · **English**

> **Before anything else:** you need **your own Meta app, approved for content publishing**, and you must use
> **only the official Instagram Graph API**. This tool does exactly that and nothing else: no browser automation,
> no unofficial endpoints, no shared app. Driving the Instagram or Facebook website with a script or an agent's
> browser can get your account restricted. Don't.

## The problem

You want your agent (Claude Code, Codex or any other) to take a finished reel or carousel and get it onto
Instagram at the right time. The obvious shortcuts are bad ones: letting the agent click through the Instagram
website is fragile and breaks Meta's terms, and handing your account to a third-party scheduler means one more
service with your token.

The official Graph API can publish, but it has no scheduling: a post goes out when you call it. It also has its
own dance (create a media container, upload the video, wait until it's processed, publish) and a daily cap.

## The solution

`igs` is a small Node package with no dependencies: a Graph API client, a local queue in a JSON file, a CLI and an
MCP server so the agent can use it directly. **Everything that would publish is a dry run unless you pass
`--publish`**; from the agent it takes two locks: `IGS_MCP_ALLOW_PUBLISH=1` in the MCP server's config and
`"publish": true` in the call.

| Command | What it does |
|---|---|
| `igs schedule …` | Validates a post and adds it to the local queue for a date. Touches nothing on Instagram. |
| `igs list [--all]` | Shows the queue: pending, retrying and failed posts (`--all` adds published and cancelled). |
| `igs cancel <id>` / `igs retry <id>` | Cancels a pending post / requeues a failed one. Local only. |
| `igs run [--publish]` | Publishes the posts that are due. Without `--publish` it only lists them. Meant for cron. |
| `igs publish … [--publish]` | Publishes one post now. Without `--publish` it validates it and prints the API calls it would make. |
| `igs check` | Read-only: account name and the 24 h publishing cap. Use it to test your token. |
| `igs status <container-id>` | Read-only: processing status of a media container. |
| `igs-mcp` | The same operations as MCP tools: `schedule_post`, `list_queue`, `cancel_post`, `run_queue`, `publish_now`, `check_account`. |

Post types:

- **reel**: one `.mp4`/`.mov`, either a local file (uploaded with the resumable upload API) or a public `https` URL. Optional `--cover <https url>`.
- **image**: one public `https` image URL.
- **carousel**: 2 to 10 public `https` URLs (images, or `.mp4`/`.mov` videos).

Images must be at a public `https` URL because Instagram downloads them itself; the API has no upload for images.
`igs` doesn't host files for you: use your own storage or CDN.

## How it works

- `lib/graph.mjs` speaks to the Graph API: creates the container, uploads the video, polls `status_code` every
  3 s until `FINISHED` (up to 5 min), calls `media_publish` and reads the permalink. Before publishing it reads
  `content_publishing_limit` and stops if the cap is used up.
- Errors get a stable code and a retry hint: expired or invalid token (code 190) and permission errors fail at
  once; 5xx, 429 and Meta's transient codes are retried.
- `lib/queue.mjs` keeps the queue in a JSON file (`~/.instagram-scheduler/queue.json`, or `IGS_QUEUE`), written
  atomically and guarded by a lock file so two runs never overlap.
- `igs run --publish` marks each post `publishing` and saves it **before** calling the API. If a run dies half-way,
  the next one first checks the account's recent posts for the same caption: if it's there, it's marked published;
  if not, it's retried. A post whose caption is already on the account (from 10 min before its time) is never
  published twice.
- Transient failures are retried after 1, 2, 5, 10 and 20 minutes; after 5 attempts the post is `failed` and
  `igs retry <id>` starts a new round.
- Nothing runs in the background: something has to call `igs run --publish` every minute or so (cron, a systemd
  timer, or your agent). That's the "scheduler".

## Before you start: the Meta side

This is the part that takes time, and nobody can do it for you:

1. An Instagram **professional account** (Business or Creator). With the default endpoints
   (`graph.facebook.com`, Facebook Login) it has to be linked to a Facebook Page on which you can perform
   admin-equivalent tasks. If the Page requires Page Publishing Authorization (PPA), you can't publish until it
   is completed.
2. **Your own app** in the Meta developer dashboard with the Instagram API product and these permissions:
   - with Facebook Login: `instagram_basic`, `instagram_content_publish`, `pages_show_list` and
     `pages_read_engagement` (plus `ads_management` and `ads_read` if you have a Business Manager role on the
     Page);
   - with Instagram Login: `instagram_business_basic` and `instagram_business_content_publish`.

   With Standard Access, the default, the app only works for people who have a role on it (you, if it's for your
   own account). For anyone else it needs **Advanced Access**, which requires **App Review** and Business
   Verification.
3. A **long-lived access token** and your **Instagram account id** (the numeric id, not the @username).
   Long-lived tokens last about 60 days: `igs check` fails with code 190 when it's time to renew.

If your app uses *Instagram Login* instead of Facebook Login, set `IG_GRAPH_URL=https://graph.instagram.com`.
The above was checked on 30 Nov 2026 against Meta's documentation
([overview](https://developers.facebook.com/docs/instagram-platform/overview/),
[content publishing](https://developers.facebook.com/docs/instagram-platform/content-publishing/),
[get started](https://developers.facebook.com/docs/instagram-platform/instagram-api-with-facebook-login/get-started)).
Meta changes these requirements from time to time; their documentation wins over this README.

The tests and the demo run against a fake API on `127.0.0.1` (`demo/fake-graph.mjs`). This release has not been
run against Meta's servers; the client is extracted from a private tool's publishing code.

## Installation

You need Node 18.19 or later and git. No `npm install`: there are no dependencies.

```bash
cd ~ && git clone https://github.com/AdriaMG98/instagram-scheduler.git
mkdir -p ~/.local/bin
ln -s ~/instagram-scheduler/bin/igs.mjs ~/.local/bin/igs
ln -s ~/instagram-scheduler/bin/igs-mcp.mjs ~/.local/bin/igs-mcp
igs --version      # 1.0.0
```

If `igs` isn't found, add `~/.local/bin` to your `PATH`.

Put your credentials in a file only you can read (it's a secret: keep it out of any repo):

```bash
mkdir -p ~/.instagram-scheduler && touch ~/.instagram-scheduler/env
chmod 600 ~/.instagram-scheduler/env
cat >> ~/.instagram-scheduler/env <<'END'
export IG_ACCESS_TOKEN='your-long-lived-token'
export IG_USER_ID='your-instagram-account-id'
END
. ~/.instagram-scheduler/env && igs check
```

## Usage

### From the terminal

```bash
igs publish --type reel --media launch.mp4 --caption "We're open"      # dry run
igs publish --type reel --media launch.mp4 --caption "We're open" --publish

igs schedule --type carousel \
  --media https://cdn.example.com/1.jpg --media https://cdn.example.com/2.jpg \
  --caption-file caption.txt --at 2026-12-05T18:30
igs list
```

Dates without an offset are read in the machine's time zone (`TZ`); `2026-12-05T18:30+01:00` is explicit.

### The scheduler: cron

```bash
crontab -e
# add this line (one line):
* * * * * . $HOME/.instagram-scheduler/env && $HOME/.local/bin/igs run --publish >> $HOME/.instagram-scheduler/run.log 2>&1
```

If cron can't find `node`, use the full path to it (`command -v node`) in front of the script:
`/usr/bin/node $HOME/instagram-scheduler/bin/igs.mjs run --publish`.

### From your agent (MCP)

`igs-mcp` is a stdio MCP server. It reads `IG_ACCESS_TOKEN`, `IG_USER_ID`, `IGS_QUEUE` and
`IGS_MCP_ALLOW_PUBLISH` from its environment.

Claude Code:

```bash
claude mcp add instagram -e IG_ACCESS_TOKEN=... -e IG_USER_ID=... -- igs-mcp
```

Codex (`~/.codex/config.toml`):

```toml
[mcp_servers.instagram]
command = "igs-mcp"
env = { IG_ACCESS_TOKEN = "...", IG_USER_ID = "..." }
```

Any other harness: register a stdio MCP server whose command is `igs-mcp` (or `node /path/to/bin/igs-mcp.mjs`)
with those two variables. Those config files now hold your token: don't commit them.

`run_queue` and `publish_now` only publish with **two locks**: the server started with
`IGS_MCP_ALLOW_PUBLISH=1` (you set it in its config; the agent can't) and the call passing
`"publish": true`. Without the variable everything is a dry run even if the call asks to publish, and the reply
says so in `publishRefused`. The commands above leave it out on purpose: the agent only schedules and rehearses,
and cron publishes. If you want the agent to publish, add `-e IGS_MCP_ALLOW_PUBLISH=1` (Claude Code) or
`IGS_MCP_ALLOW_PUBLISH = "1"` in `env` (Codex), plus this in your agent's instructions file
(`CLAUDE.md`, `AGENTS.md`…).

> **Heads up:** the lock covers the MCP tools, not the CLI. The CLI doesn't read `IGS_MCP_ALLOW_PUBLISH`, so an
> agent with shell access can run `igs run --publish` and publish anyway. If you give it a shell, keep the Meta
> token out of its reach or deny that command in the agent's permissions.

The text for the instructions file:

```markdown
Instagram: use the `instagram` MCP tools. Schedule with `schedule_post`.
Call `publish_now` or `run_queue` with publish=true only when I ask you to publish;
otherwise show me the dry run first.
```

## Demo

Real output of [`demo/demo.sh`](demo/demo.sh), which runs `igs` against the fake API in `demo/fake-graph.mjs`
(you can run it yourself; your ids and dates will differ, and `<demo>` is the temporary folder it creates and deletes). Lines starting with `#` come from the script.

```text
$ igs --version
1.0.0

$ igs publish --type reel --media clip.mp4 --caption "New menu, out today #food"
DRY RUN: this reel is valid. With --publish these calls would be made:
  POST /{ig-user-id}/media media_type=REELS upload_type=resumable caption="New menu, out today #food"
  POST <upload>/{container}  (uploads <demo>/clip.mp4)
  GET  /{container}?fields=status_code  (every 3 s until FINISHED)
  POST /{ig-user-id}/media_publish creation_id={container}

$ igs schedule --type reel --media clip.mp4 --caption "Friday special" --at 2026-11-29T23:55:52Z
Scheduled bbb04762: reel for 2026-11-29 23:55 (2026-11-29T23:55:52.000Z).
Queue: <demo>/queue.json. Nothing is published until `igs run --publish` runs at or after that time.

$ igs list
bbb04762  2026-11-29 23:55  reel      queued      "Friday special"

$ igs run
DRY RUN: 1 post(s) due; with --publish they would go out now:
bbb04762  2026-11-29 23:55  reel      queued      "Friday special"

# from here on, the IG_* variables point to the fake API on 127.0.0.1

$ igs run --publish
published bbb04762 -> https://instagram.example/p/M1/
Done: 1 published, 0 to retry, 0 failed.

$ igs list --all
bbb04762  2026-11-29 23:55  reel      published   "Friday special"  https://instagram.example/p/M1/

$ igs check
Account: @demo_account (1000000000)
Publishing limit: 1/100 posts in the last 24 h

$ printf '{"jsonrpc":"2.0","id":1,"method":"tools/list"}\n' | igs-mcp | grep -o '"name":"[a-z_]*"'
"name":"schedule_post"
"name":"list_queue"
"name":"cancel_post"
"name":"run_queue"
"name":"publish_now"
"name":"check_account"
```

(The script schedules the post 3 seconds ahead and waits, so that `igs run` finds it due.)

## Environment variables

| Variable | Default | What for |
|---|---|---|
| `IG_ACCESS_TOKEN` | — | Long-lived access token. Needed only to publish or read from the API. |
| `IG_USER_ID` | — | Numeric id of the Instagram professional account. |
| `IG_GRAPH_VERSION` | `v24.0` | Graph API version. Per [Meta's version changelog](https://developers.facebook.com/docs/graph-api/changelog/versions) it is available until 18 Feb 2028; you can set a newer one. |
| `IG_GRAPH_URL` | `https://graph.facebook.com` | `https://graph.instagram.com` for apps with Instagram Login. |
| `IG_UPLOAD_URL` | `https://rupload.facebook.com/ig-api-upload` | Resumable video upload endpoint. |
| `IGS_QUEUE` | `~/.instagram-scheduler/queue.json` | Queue file. |
| `IGS_MCP_ALLOW_PUBLISH` | — | `igs-mcp` only: with `1`, calls with `"publish": true` really publish. Without it, always a dry run. The CLI ignores it. |
| `TZ` | system | Time zone for dates written without an offset, and for `igs list`. |

## Tests

`npm test` (or `node --test test/*.test.mjs`) runs 39 tests: the call sequence for each post type, the publishing
cap, error codes, the queue (backoff, giving up, no duplicates after a crash, cancel, lock), the CLI and the MCP
server (including that it won't publish without `IGS_MCP_ALLOW_PUBLISH=1`). They use the fake API, and a guard loaded into every test process makes any request to a real host fail.

## Verify the install

Offline, with no token, in a throwaway queue:

```bash
igs --version
# 1.0.0
export IGS_QUEUE=$(mktemp -d)/queue.json
igs publish --type image --media https://example.com/a.jpg --caption Test
# DRY RUN: this image is valid. With --publish these calls would be made:
#   POST /{ig-user-id}/media image_url=https://example.com/a.jpg caption="Test"
#   ...
igs schedule --type image --media https://example.com/a.jpg \
  --caption Test --at 2099-01-01T10:00
# Scheduled <id>: image for 2099-01-01 10:00 (...)
igs run
# DRY RUN: no posts are due.
printf '{"jsonrpc":"2.0","id":1,"method":"tools/list"}\n' | igs-mcp | grep -o '"name"' | wc -l
# 6
unset IGS_QUEUE
```

With your token loaded, `igs check` should print your @username and the publishing cap.

Rather have your agent install it? A step-by-step guide for Claude Code, Codex and other agents is coming soon at [adriamartinez.es](https://adriamartinez.es).

## Uninstall

Remove the cron line and the MCP server from your harness, then:

```bash
rm ~/.local/bin/igs ~/.local/bin/igs-mcp
rm -rf ~/instagram-scheduler ~/.instagram-scheduler
```

## License

MIT. See [LICENSE](LICENSE). Made by Adrià Martínez.
