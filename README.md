# Lens on Demand

Say a sentence, get a small working tool on the Even Realities G2 lens: a countdown, a
checklist from your Google Tasks, a scoreboard, a Gmail triage list. Widgets you like
are saved in a Telegram Mini App ("the studio") and come back instantly by name.

Built for the Even Realities hackathon on DoraHacks (tracks 1 and 4). The design doc is
the source of truth; this repo is the starter that matches it.

## How it fits together

```
 G2 glasses ── Even app (WebView) ── apps/lens ──HTTPS/WS──┐
                                                           │
 Telegram ── Mini App ── apps/studio ──HTTPS (initData)────┤
                                                           ▼
                                   apps/backend: Cloudflare Worker (Hono)
                                     └ DeviceObject (Durable Object, SQLite)
                                         ├ fast path: saved widgets by name/trigger
                                         ├ agent: @openai/agents, output = widget schema
                                         ├ plugins: gmail, tasks (read tools → agent,
                                         │          write tools → widget actions)
                                         ├ Deepgram streaming STT (mic audio over WS)
                                         └ Google OAuth tokens, sealed with AES-GCM
```

- **One widget schema** (`packages/widget-spec`) is shared by everything. The agent must
  return it, the studio saves it, the lens renders it with `renderPage()` into at most
  three SDK containers (title band, body, hint band) on the 576×288 canvas.
- **Gestures are data.** A widget carries `bindings` from gesture to action
  (`timer.toggle`, `item.toggle`, `counter.add`, `plugin.call`, ...). Built-in ops run on
  the glasses straight away; the Worker applies them too and is the source of truth.
- **Saved widgets skip the model.** "start game night" or "game night" matches a saved
  widget's name or trigger and returns in milliseconds. Numbers fill the first number
  param ("pasta 12").

## Layout

| Path | What it is |
| --- | --- |
| `apps/lens` | The glasses app (Even Hub SDK 0.0.16). `index.html` runs on the glasses or as a browser preview; `dev.html` has a typed request box. |
| `apps/studio` | Telegram Mini App: Live (a mirror of what is on the glasses), Library, Create (draft with the agent, preview, save), Connections. |
| `apps/backend` | Cloudflare Worker + `DeviceObject` Durable Object. Serves both front ends as static assets. |
| `packages/widget-spec` | zod schemas, the strict agent-output twin, defaults, renderer, saved-widget matching, ops. |
| `packages/plugin-kit` | Tiny MCP-shaped tool definition (`defineTool`, `LensHint`, auth). |
| `plugins/gmail`, `plugins/tasks` | Gmail and Google Tasks tools over plain `fetch`. |
| `scripts` | Dev token, simulator launcher, QR for sideloading, demo driver, static copy. |

## Setup

Needs Node 22 (`.nvmrc`) and pnpm 10 (`corepack enable` gives you the pinned version).

```sh
pnpm install
pnpm typecheck && pnpm test && pnpm build   # all should pass with no keys at all
cp apps/backend/.dev.vars.example apps/backend/.dev.vars
pnpm token                                  # prints DEVICE_TOKEN and CONNECTIONS_KEY to paste in
```

Fill in `.dev.vars` with your keys (see below). `.dev.vars` is gitignored; never commit it.

```sh
pnpm dev     # builds lens + studio, then wrangler dev on :8787 and Vite on :5173
```

- Browser preview of the lens: `http://localhost:5173/lens/?t=<DEVICE_TOKEN>`.
  Enter is a press, D a double press, arrow keys swipe, M opens the menu, holding Space
  asks you to type what you'd have said.
- Typed requests without a mic: `http://localhost:5173/lens/dev.html?t=<DEVICE_TOKEN>`.
- `curl localhost:8787/api/health` lists any secrets still missing.

### On the simulator and the glasses

```sh
pnpm sim               # evenhub-simulator on the lens URL, automation API on :9898
pnpm sim --aid <id>   # pick a mic device for the simulator's audio
pnpm demo "12-minute pasta timer"   # drives the simulator, saves screenshots to demo-out/
pnpm qr                # QR with your LAN IP for the Even app's developer mode
pnpm qr https://lens-on-demand.<you>.workers.dev   # same, for a deployed Worker
```

Against the deployed Worker, with no local wrangler. `DEVICE_TOKEN` must be the Worker's
secret, not the one in your `.dev.vars`:

```sh
DEVICE_TOKEN=... pnpm sim:live    # simulator on the lens the Worker serves at /lens/
pnpm dev:lens:live                # or: your local lens code, Vite proxying /api to the Worker,
DEVICE_TOKEN=... pnpm sim         #     then the simulator on it (hot reload works)
API=https://lens-on-demand.jykim16.workers.dev DEVICE_TOKEN=... pnpm demo "show my google tasks"
```

The simulator window has Up, Down, Click, Double Click, Long Press and Menu buttons under
the glasses display. With the automation API on :9898 you can script it:
`curl -XPOST 127.0.0.1:9898/api/input -d '{"action":"double_click"}'` (actions: `up`,
`down`, `click`, `double_click`, `long_press`, `long_press_release`, `context_menu`),
`curl 127.0.0.1:9898/api/screenshot/glasses > g.png`, and `curl 127.0.0.1:9898/api/console`.

On Linux (Ubuntu 24.04) the simulator needs WebKitGTK and a display:
`sudo apt-get install libwebkit2gtk-4.1-0`. It records from the default ALSA/PulseAudio
input while Long Press is held; `pnpm sim --list-audio-input-devices` lists the others.

The phone has to reach your laptop for the LAN QR to work. Once deployed, set the real
host in `apps/lens/app.json` (`permissions.network.whitelist`) and run
`pnpm --filter @lod/lens pack` to make the `.ehpk`.

### The studio

Telegram only opens Mini Apps over HTTPS, so test the studio against a deployed Worker
(see [Deploy to Cloudflare](#deploy-to-cloudflare)). The studio checks Telegram's
signed `initData` and only lets `TELEGRAM_OWNER_ID` in. Its Live tab polls
`GET /studio/api/current` about once a second while it is open, and draws the answer with
the same renderer the lens uses, at the glasses' 576×288 scaled to the phone.

## What you need to create yourself

None of these exist yet; nothing in this repo signs up for anything or deploys.

1. **Cloudflare account** with Workers (connected; see [Deploy to Cloudflare](#deploy-to-cloudflare)
   for the plan question and the exact commands).
2. **Telegram bot** from @BotFather. Set its Mini App / menu button URL to
   `https://<your worker>/studio/`. Put the token in `TELEGRAM_BOT_TOKEN` and your own
   numeric Telegram user id in `TELEGRAM_OWNER_ID`.
3. **Google Cloud OAuth client** (type "Web application"). Enable the Gmail API and the
   Google Tasks API, keep the consent screen in Testing with yourself as a test user,
   and add redirect URIs `http://localhost:8787/oauth/google/callback` and
   `https://<your worker>/oauth/google/callback`. Fill `GOOGLE_CLIENT_ID` and
   `GOOGLE_CLIENT_SECRET`.
4. **OpenAI API key** in `OPENAI_API_KEY`. The model is the `OPENAI_MODEL` var in
   `wrangler.toml`, set to the Agents SDK's default; change it there.
5. **Deepgram API key** in `DEEPGRAM_API_KEY`.

## Deploy to Cloudflare

**What Cloudflare needs.** One Worker named `lens-on-demand` and one Durable Object
class (`DeviceObject`, SQLite-backed, migration `v1`), both declared in
`apps/backend/wrangler.toml`. `wrangler deploy` creates them. The Worker uses no KV, D1
or R2, so there are no resource ids or `account_id` to fill in; `wrangler login` picks
the account (if you have more than one, wrangler asks, or set `CLOUDFLARE_ACCOUNT_ID`).

**Free or Paid plan.** SQLite Durable Objects are on the Workers Free plan, so the
Worker deploys there and the saved-widget fast path should fit. But Free caps CPU at
**10 ms per invocation**, Durable Object calls and WebSocket messages included, and 50
outbound subrequests per request. A real agent run (Agents SDK, zod validation of the
widget schema, JSON parsing) will likely go over 10 ms. Workers Paid ($5/month) raises
it to 30 s by default. Deploy on Free first if you like, and upgrade in the Cloudflare
dashboard when `wrangler tail` shows "exceeded CPU time limit".

Run these from the repo root unless a step says otherwise.

```sh
pnpm install

# 1. Sign in (opens a browser) and check the account
pnpm --filter @lod/backend exec wrangler login
pnpm --filter @lod/backend exec wrangler whoami

# 2. First deploy: builds lens + studio, copies them into apps/backend/public, deploys.
#    Use `pnpm run deploy`: plain `pnpm deploy` is a built-in pnpm command.
pnpm run deploy
#    Note the URL it prints: https://lens-on-demand.<your-subdomain>.workers.dev
#    (if the account has no workers.dev subdomain yet, wrangler asks you to pick one)

# 3. Secrets. Each command prompts for the value; nothing is written to the repo.
pnpm token        # prints fresh DEVICE_TOKEN and CONNECTIONS_KEY values
cd apps/backend
pnpm exec wrangler secret put OPENAI_API_KEY
pnpm exec wrangler secret put DEEPGRAM_API_KEY
pnpm exec wrangler secret put GOOGLE_CLIENT_ID
pnpm exec wrangler secret put GOOGLE_CLIENT_SECRET
pnpm exec wrangler secret put TELEGRAM_BOT_TOKEN
pnpm exec wrangler secret put TELEGRAM_OWNER_ID
pnpm exec wrangler secret put DEVICE_TOKEN
pnpm exec wrangler secret put CONNECTIONS_KEY
cd ../..

# 4. Point the OAuth redirect at the deployed host: in apps/backend/wrangler.toml set
#    PUBLIC_BASE_URL = "https://lens-on-demand.<your-subdomain>.workers.dev", then
pnpm run deploy

# 5. Check: should print "missingSecrets":[]
curl https://lens-on-demand.<your-subdomain>.workers.dev/api/health
```

Logs from the live Worker: `pnpm --filter @lod/backend exec wrangler tail`.

**Telegram.** The bot doesn't use a webhook: the Worker never receives bot updates, it
only checks the Mini App's signed `initData`. What Telegram needs is the Mini App URL.
Either set it in @BotFather (`/mybots` > your bot > Bot Settings > Menu Button, URL
`https://lens-on-demand.<your-subdomain>.workers.dev/studio/`), or with the Bot API:

```sh
curl -s "https://api.telegram.org/bot<TELEGRAM_BOT_TOKEN>/setChatMenuButton" \
  -H 'content-type: application/json' \
  -d '{"menu_button":{"type":"web_app","text":"Studio","web_app":{"url":"https://lens-on-demand.<your-subdomain>.workers.dev/studio/"}}}'
```

**Google.** Add `https://lens-on-demand.<your-subdomain>.workers.dev/oauth/google/callback`
to the OAuth client's redirect URIs.

**Glasses.** Put the same host in `apps/lens/app.json` (`permissions.network.whitelist`)
and run `pnpm qr https://lens-on-demand.<your-subdomain>.workers.dev`.

## The demo film

`scripts/demo-film` builds the film in the submission video out of the product's own output: every lens plate is `renderPage()` over a widget the drafter returned, the integration beat is fixtures in the tools' row shapes (`fixtures/integration.ts`), and the wall is the backend's own tile fixtures.

```sh
pnpm demo:film             # frames, track, narration, encode, sheet
pnpm demo:film --frames    # picture only, about six minutes at 1080p30
pnpm demo:film --voice     # record the narration (needs DEEPGRAM_API_KEY)
pnpm demo:film --check     # the three frame checks, against the frames on disk
pnpm demo:film --encode    # re-mix and re-encode from the frames on disk
pnpm demo:film --at=10,20  # render named instants to .build/probe-*.png
```

The narration is Arcas (`aura-2-arcas-en`) at 1.2x, one line per entry in `scripts/demo-film/voice.ts`. Each take is cached under a hash of its text, so editing a line records it again — a cache keyed by position would keep serving the take that line replaced, and the change would look applied while sounding wrong. `--voice` refuses a script whose lines overlap or whose last line runs past the film.

Three checks run on the frames, and each one exists because a cut failed it: no frame after 0:03 is empty, no plate shows its title without its body, and no lens plate holds still for more than two seconds — a plate that does not move is a screenshot, not a product.

## What has been verified, and what hasn't

Run in a Linux container with no keys:

- `pnpm install`, `pnpm typecheck`, `pnpm test` (1012 tests, 2 skipped) and `pnpm build` all pass.
  The Worker dry-run bundle is about 5.2 MB raw, 870 KB gzipped.
- One test runs the real Agents SDK loop with a scripted model: it calls
  `tasks_list_tasks` against a fake Google API and returns a checklist widget.
- Against `wrangler dev` with test values: device-token and Telegram `initData` checks
  reject bad or tampered requests; a saved "game night" counter is saved, matched on
  "Start game night!" in about 10 ms, and swipe/undo gestures change the right scores;
  a bad saved spec is refused with 400; "Send to lens" works; the Google link carries
  PKCE and the right redirect; the WebSocket pushes transcripts, state and widgets; with
  a fake OpenAI key the agent path falls back to a "Couldn't build that" card.

Not run here, in the order worth checking:

- ~~**The simulator.**~~ Run on Nov 24 on a Linux desktop against the deployed Worker:
  typed requests (timer, Google Tasks, Gmail) render, swipes, press, double press and
  list selection work, and Long Press streams 16 kHz PCM to the Worker. The simulator
  sends a plain press as `sysEvent` with only `eventSource`, which `display.ts` now
  treats as a press.
- **The agent on the deployed Worker.** `@openai/agents` support for Workers is marked
  experimental. It runs under `wrangler dev` with a real key — the demo film's three
  sentences are real drafts (`gpt-5.6-luna`, recorded in
  `scripts/demo-film/captures/drafter.json`) landing in real widgets — but latency and
  the CPU limit on the deployed Worker are still unmeasured.
- **Deepgram over an outbound WebSocket** (`apps/backend/src/deepgram.ts`): message
  shapes and the close handshake are written from the docs, not tested.
- **Real glasses input.** List and text events sometimes arrive without an `eventType`;
  `display.ts` treats that as a press. Check swipes inside a list on hardware.
- **Mic audio** from `audioControl` on the G2 reaching the Worker as 16 kHz PCM.
- **Telegram initData** from a real launch, and Google sign-in from inside Telegram
  (Google blocks embedded web views, so the studio opens it with `openLink`).
- Google refresh tokens in Testing mode expire after 7 days; reconnect when they do.

## Where the code differs from the design doc

- The agent's output type is a **strict twin** of the widget schema
  (`AgentOutputSchema`): every field required and nullable, no open records, arguments
  as JSON strings. Strict structured outputs need that. `toWidget()` converts it back
  and validates against the real `WidgetSchema`.
- Instead of a `use_saved_widget` tool, the agent can answer `kind: "saved"` with an id
  and params, which the Worker fills in.
- `packages/plugin-kit` is an extra package so plugins don't depend on the backend.
- The agent only gets **read-only** plugin tools. Write tools (archive, complete, ...)
  live on widgets as `plugin.call` actions, and destructive ones ask for a second press.
- The lens has a **browser preview** mode so you can work without the simulator.
- TypeScript 6.0 instead of 7.0, for tool compatibility.

## What existed before Nov 23

Nothing was copied in from earlier projects. Everything here was written for this
hackathon. Outside code comes in only as npm dependencies, pinned in `package.json`
files and `pnpm-lock.yaml`: Even Hub SDK, CLI and simulator, pretext, @openai/agents,
Hono, zod, Vite, Vitest, wrangler and @twa-dev/types. `apps/lens/app.json` started
from `evenhub init`.

## License

MIT, see `LICENSE`.
