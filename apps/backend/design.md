# apps/backend: design

This file is for an agent picking up implementation from `apps/backend`. It stands
alone, but the design doc (the Lens on Demand design doc, owned by Jonathan) is the
source of truth. Where this file and the code disagree, the code was written to match
the doc and the difference is called out below. The other two parts have their own
design files: [`../lens/design.md`](../lens/design.md) and
[`../studio/design.md`](../studio/design.md).

## System design (the whole thing)

This section is the same in all three design files (`apps/lens`, `apps/studio`,
`apps/backend`). Read it first; the rest of this file is about this folder.

### What the product does

Lens on Demand turns one spoken sentence into a small working tool on the Even
Realities G2 glasses: "12-minute pasta timer", "show my grocery list", "emails from
Priya about the invoice", "keep score, me vs Sam". An agent fills a strict widget
schema (it never writes UI code), the glasses render it, and taps drive it. Bigger
widgets are designed and saved in a Telegram Mini App (the studio) and come back
instantly by name, with no model call. Hackathon entry for Track 4 (Google Workspace:
Gmail and Google Tasks) and Track 1 (Telegram studio). Submissions close Sunday Nov 29,
11:59 AM Pacific; features freeze Saturday 6 PM.

### Components

| Part | Where | Runs on | Job |
| --- | --- | --- | --- |
| Lens app | `apps/lens` | Web page in the Even app's WebView on the phone (Even Hub SDK 0.0.16), or a desktop browser preview, or the Even Hub simulator 0.9.5 | Draws the current widget on the 576×288 lens, turns gestures into actions, streams mic audio up. No keys, no state of record. |
| Studio | `apps/studio` | Telegram Mini App (web page inside Telegram on the phone) | Library of saved widgets, Create (agent drafts a widget, user saves it), Send to lens, Connections (Google OAuth, API keys). |
| Backend Worker | `apps/backend/src/index.ts` | Cloudflare Workers (Hono) | Routes and auth for both front ends, serves both front ends as static files from the same host. |
| `DeviceObject` | `apps/backend/src/device.ts` | Cloudflare Durable Object, one per pair of glasses, SQLite storage | Owns everything stateful: current widget and back stack, saved library, connections, lens WebSocket, Deepgram stream, agent runs, plugin calls. |
| Agent | `apps/backend/src/agent.ts` | Inside the DO | OpenAI Agents SDK (`@openai/agents` 0.22.0). Read-only plugin tools in, one widget out (`AgentOutputSchema`). |
| Widget spec | `packages/widget-spec` | Imported by all three apps | zod schema, strict agent twin, defaults, renderer, saved-widget matching, built-in ops. The one shared contract. |
| Plugin kit | `packages/plugin-kit` | Imported by backend and plugins | MCP-shaped tool type (`defineTool`, `LensHint`, auth kinds). |
| Plugins | `plugins/gmail`, `plugins/tasks` | In-process inside the DO | Gmail and Google Tasks tools over plain `fetch`. |
| Scripts | `scripts/` | Laptop | Dev token, simulator launcher, QR for sideloading, demo driver, static copy. |

Outside services:

| Service | Used by | For |
| --- | --- | --- |
| OpenAI API | backend agent | The model behind the Agents SDK (`OPENAI_MODEL` var, `OPENAI_API_KEY` secret). |
| Deepgram | backend DO | Streaming speech-to-text over an outbound WebSocket (`DEEPGRAM_MODEL`, `DEEPGRAM_API_KEY`). |
| Google OAuth, Gmail API, Tasks API | backend (plugins + `google.ts`) | Sign-in from the studio, then reading and writing mail and tasks. Web OAuth client in testing mode. |
| Telegram | studio (runtime), backend (auth check) | Hosts the Mini App, supplies signed `initData` the backend verifies with the bot token. No webhook, no bot polling. Bot menu button points at `<host>/studio/`. |
| Even app + Even Hub SDK | lens | Bridge to the glasses: display containers, gesture events, mic audio. |
| Cloudflare | backend | Hosting: one Worker `lens-on-demand`, one DO class, no KV/D1/R2. |

### Architecture

```
  G2 glasses                      Phone                                Cloudflare
 ┌──────────┐  BLE (Even app)   ┌────────────────────────────┐
 │ display  │◄─────────────────►│ Even app WebView           │  HTTPS /api/lens/*
 │ touchpad │  SDK bridge only  │   apps/lens  (/lens/)      │──────────────────────┐
 │ mic      │                   │                            │  WSS /api/lens/ws    │
 └──────────┘                   └────────────────────────────┘  (?t=device token)   │
                                ┌────────────────────────────┐                      ▼
                                │ Telegram                   │  HTTPS        ┌──────────────────────┐
                                │   apps/studio (/studio/)   │──────────────►│ Worker (Hono)        │
                                │   Authorization: tma ...   │ /studio/api/* │  apps/backend        │
                                └────────────────────────────┘               │  static: /lens /studio│
                                ┌────────────────────────────┐  GET          │          │ RPC      │
                                │ Phone browser              │──────────────►│  DeviceObject (SQLite)│
                                │   Google consent page      │ /oauth/google │   ├ fast path        │
                                └────────────────────────────┘   /callback   │   ├ agent ──────────►│── OpenAI API
                                                                             │   ├ plugins ────────►│── Gmail / Tasks APIs
                                                                             │   ├ STT ────────────►│── Deepgram (WSS)
                                                                             │   └ OAuth ──────────►│── Google OAuth
                                                                             └──────────────────────┘
```

Key facts:

- The SDK bridge only talks to the glasses. Every call to the backend is the WebView's
  own `fetch` or WebSocket over the phone's internet connection; the Even app doesn't
  relay traffic.
- The Worker serves `/lens/` and `/studio/` from the same host as the API, so the
  front ends are same-origin. A packed `.ehpk` loads from elsewhere, so `/api/*` also
  sends CORS headers and the host goes in `apps/lens/app.json`'s network whitelist.
- One Durable Object per owner, named by that owner's id (`src/owner.ts`): `owner` for
  the original account, `tg:<telegram id>` for every other studio account. A lens's
  device token resolves to an owner, and only that owner's object answers. See
  [Multi-user isolation](#multi-user-isolation-owners-device-tokens-pairing).
- The backend is the source of truth. The lens applies built-in ops at once for feel,
  then replaces its copy with the backend's answer. Timers are stored as `endsAt` from
  the server clock, and the lens computes time left with a clock offset from `serverNow`.

### Auth and secrets

| Boundary | Mechanism | Code |
| --- | --- | --- |
| Lens to backend | A device token minted by pairing, sent as `Authorization: Bearer` (the WebSocket passes `?t=`); the legacy `DEVICE_TOKEN` still works and maps to the legacy owner | `apps/lens/src/net.ts`, `apps/backend/src/index.ts` (`ownerForToken`), `src/owner.ts` |
| Studio to backend | Telegram `initData` as `Authorization: tma <initData>`, HMAC-checked with the bot token, max age 24 h, then the user id must have a row in the control object's `users` table — seeded for `TELEGRAM_OWNER_ID`, or written by redeeming an invite code | `apps/studio/src/main.ts` (`api`), `apps/backend/src/telegram.ts`, `src/registry.ts` (`seedOwner`, `user`, `redeemInvite`) |
| Backend to Google | OAuth web client, state + PKCE, refresh token sealed with AES-GCM (`CONNECTIONS_KEY`) in the DO | `apps/backend/src/google.ts`, `crypto.ts`, `device.ts` |
| Backend to OpenAI, Deepgram | API keys as Worker secrets | `wrangler secret put`, `.dev.vars` locally |

App secrets (Worker secrets): `OPENAI_API_KEY`, `DEEPGRAM_API_KEY`, `GOOGLE_CLIENT_ID`,
`GOOGLE_CLIENT_SECRET`, `TELEGRAM_BOT_TOKEN`, `TELEGRAM_OWNER_ID`, `DEVICE_TOKEN`,
`CONNECTIONS_KEY`. Per-user plugin credentials (Google tokens, API keys) are entered in
the studio and stored sealed in the DO. Nothing secret reaches the lens, and the studio
never gets a stored key back (only its last four characters). Never commit `.dev.vars`.

There is no allowlist var and no second way in. `TELEGRAM_OWNER_ID` is the only identity
lever outside the control object: it seeds the one admin row, and without it nobody could
mint the first code. Everyone else is a row in `users`, written by redeeming an invite.
`OPENAI_API_KEY` and `DEEPGRAM_API_KEY` stay shared deployment secrets: they are never per
user and never stored in an object.

### The shared contract: the widget

Defined once in `packages/widget-spec/src/schema.ts` (`WidgetSchema`):

- `type`: `text | countdown | checklist | counter | list | reader`.
- `title` (40 chars), `body` (600), `pages` + `page` (reader), `countdown`
  (`endsAt`, `durationSec`, `paused`), `items` (≤20, label ≤63, `done`, `ref` = the
  plugin's id), `selected`, `counters` (2 to 4), `menu` (≤9 items, 32-byte labels; the
  lens appends its own Save, Reset and Close rows), `source` (plugin tool to refresh
  from), `savedFrom`, `undo`.
- `bindings`: gesture (`press | doublePress | swipeUp | swipeDown`) to `Action`. Long
  press is reserved for voice. Gaps are filled from `DEFAULT_BINDINGS` (`defaults.ts`).
- `Action` ops: `timer.pause|resume|cancel|add`, `item.toggle|open`, `counter.add|undo`,
  `page.next|prev`, `plugin.call` (plugin, tool, args with `"$selected.ref"`, confirm).
  `applyOp()` in `ops.ts` runs the built-in ones identically on the lens and backend.
- `renderPage()` in `render.ts` turns a widget into at most three SDK containers:
  title band (y 0 to 36), body (36 to 252, text or list, the one event-capturing
  container), hint band (252 to 288), plus the menu. The studio uses it for a preview.
- Saved widgets (`saved.ts`): a widget spec where any field may be `{"$param": "name"}`,
  plus `name`, `triggers`, `description`, `params`. `matchSaved()` is the fast path;
  `fillParams()` makes a real widget from it.
- The agent fills a strict twin, `AgentOutputSchema` (`agent-schema.ts`), which
  `toWidget()` converts and re-validates.

A change to any of these is a change to all three apps.

### Main flows, end to end

1. **Voice request.** Long press on the glasses: lens sends `{"type":"listen.start"}`
   on the WebSocket and calls `audioControl(true)`; the DO opens a Deepgram stream and
   broadcasts `state: listening...`. 100 ms PCM frames (16 kHz s16le mono) go up as
   binary frames and on to Deepgram. Release: lens stops the mic and sends
   `listen.end`; the DO flushes Deepgram, broadcasts the `transcript`, then runs step 3.
2. **Typed request** (browser preview, `dev.html`, demo script): `POST /api/lens/request
   {text}` runs the same step 3 and returns the widget.
3. **Request to widget** (`DeviceObject.request`). First the fast path: `matchSaved()`
   checks the normalized text against each saved widget's name and triggers ("game
   night", "start game night"); a hit fills params (a number in the request fills the
   first number param) and returns in milliseconds. Otherwise `state: thinking...`, then
   the agent runs with the widget guide, the current widget (for follow-ups), the saved
   library index and the read-only tools of connected plugins; it may call tools (for
   example `tasks_list_lists` then `tasks_list_tasks`), and returns either a widget or
   `kind: saved` with an id and params. Any failure becomes a "Couldn't build that"
   text widget. The DO stamps countdowns with `endsAt` from the server clock, stores the
   widget as current, and broadcasts it on every lens socket.
4. **Gesture.** The lens applies built-in ops locally at once, then `POST
   /api/lens/widgets/:id/action {gesture | menuItemId, selected, confirmed}`. The DO
   applies the op as the source of truth and answers with the widget. `item.open`
   calls the source tool's `onOpen` hint (Gmail `read`) and pushes a paged reader;
   `item.toggle` writes back through `onToggle` (Tasks `complete`) and reverts on
   failure; `plugin.call` (Gmail `archive`) answers `needsConfirm` first when the action
   or tool demands it, the lens shows "press to confirm", and a second press runs it and
   refreshes the list. A write that fails answers a "Couldn't <tool>" card carrying the
   plugin's own message, so a refused archive never looks like a done one. Double press
   with no binding goes back one widget.
5. **Resume.** The WebView is suspended in the background and sockets drop. On
   `FOREGROUND_ENTER` the lens refetches `GET /api/lens/widget`; the socket reconnects
   with backoff and gets the current widget on connect.
6. **Studio create and save.** In Telegram, the user describes a widget; `POST
   /studio/api/draft` runs the same agent in studio mode (longer lists, custom bindings
   and menus allowed) and returns a widget; the studio previews it with `renderPage()`;
   Save posts name, triggers, params and spec to `POST /studio/api/saved`, which refuses
   any spec that can't become a valid widget with its defaults filled.
7. **Send to lens.** `POST /studio/api/saved/:id/send` makes the saved widget current
   and broadcasts it; an open lens shows it at once, a backgrounded one on its next
   foreground refetch. Saying its name to the lens later takes the fast path in step 3.
8. **Connect Google.** Studio Connections: `POST /studio/api/connections/google/start`
   returns a consent URL (one link for every Google plugin's scopes); the studio opens it
   with `Telegram.WebApp.openLink`, which leaves Telegram for the phone's browser (Google
   refuses embedded web views). Google redirects to `/oauth/google/callback`; the DO
   checks state, exchanges the code with the PKCE verifier, seals the refresh token. The
   studio refreshes its status when it comes back to the front. Later tool calls refresh
   the access token; a 401/403 marks the connection `needs_reconnecting` and the lens
   shows "reconnect ... in Telegram".
9. **API key plugin.** `POST /studio/api/connections/:plugin/key` runs the manifest's
   test call, seals the key, keeps the last four characters for display.

### Data states: where they are set

`render/chrome.ts` draws the four states of `widget-types.md` §2; `src/data.ts` is the
half that decides which one a widget is in, and `DeviceObject` calls it wherever a plugin
is read. `dataState` is session state, like `selected`: `saveCurrent` keeps it out of the
library spec, so a reopened widget starts from its own fetch and not from a `stale` that
was true when it was saved.

| Moment | State | Glass |
| --- | --- | --- |
| a source widget opens, or a saved one is matched by voice | `loading` (`arrive` → `openSaved`/`request`) | the definition's rows with values blanked (`startItems`), then the fetch in `load` |
| a fetch over rows already on screen (the `refresh` row, "refresh" said aloud, a write's re-read) | `refreshing` (`refresh`) | the previous rows, untouched, plus `refreshing` in the title slot |
| the source answered | `ready` with `asOf` (`fetchRows`) | the new rows; the border follows the row it was on by `ref` |
| the source failed | `stale` with the last success's `asOf` (`stale`) | the old rows at secondary brightness, `stale · 2m`, and one band line through the transient path: `× couldn't load` on a first load, the plugin's own message on a refresh |
| the wearer looks or presses past the source's `ttlSec` | `stale` (`expired`, in `getCurrent` and `action`) | the rows dated rather than drawn as live; a server deadline holds the second it last confirmed |

**The cadence is data, not a timer.** A tool declares `ttlSec` on its lens hint (Gmail
search 60 s, Tasks `list_tasks` 120 s); it travels on the widget's `source`, and a source
that declares none never expires on the clock — it is re-read only when asked. Nothing in
the DO polls a plugin, because a device that re-reads every few seconds spends battery
and network on a screen nobody is looking at. A lowercase `refresh` row is appended to
every source widget's menu (`withRefreshRow`) — after the authored rows, so no learned row
moves — which is also what makes "refresh" work by voice: the voice matcher works on menu
labels, and the menu's capitalised words stay the three lifecycle constants.

### Dev and deploy topology

- Local: `pnpm dev` builds lens and studio, runs `wrangler dev` on :8787 (API, DO,
  static `/lens/` and `/studio/`) and Vite for the lens on :5173 (proxies `/api` and the
  WebSocket to :8787). Studio's own Vite is on :5174 (`pnpm --filter @lod/studio dev`).
  Lens preview: `http://localhost:5173/lens/?t=<DEVICE_TOKEN>`.
- Deployed: `pnpm run deploy` from the root builds both front ends, copies them into
  `apps/backend/public/`, and deploys one Worker at
  `https://lens-on-demand.<subdomain>.workers.dev`. Telegram only opens Mini Apps over
  HTTPS, so the studio is tested against the deployed Worker.
- The glasses load the lens from a QR (`pnpm qr`), either the laptop's LAN Vite URL or
  the deployed host; a packed `.ehpk` is the submission option.

## What this folder is

One Cloudflare Worker (Hono) plus one Durable Object class, `DeviceObject`. It is the
hub of the system above: the only place that holds keys, runs the agent, calls plugins
and owns state. The glasses app and the Telegram studio only render and capture input.

One object per owner. The owner id (`owner` for the original account, `tg:<telegram id>`
for everyone else) is the object's name, and it comes only from a credential —
a device token row for the lens, verified Telegram `initData` for the studio. The scope
that must survive the deadline: the timer, one Google Tasks checklist and the Gmail
list, all driven by voice.

## Multi-user isolation (owners, device tokens, pairing)

The rule everything else follows: **an owner id comes from a credential and nothing
else.** The lens's device token, or the studio's verified Telegram `initData`. Never a
path, a body or a query parameter. `c.get('ownerId')` is set by the two auth middlewares
in `src/index.ts` and read by every route.

### Owner ids and objects

| Owner id | Object name | Who |
| --- | --- | --- |
| `owner` | `owner` | `TELEGRAM_OWNER_ID` — the account the single-owner build belonged to. Its saved widgets, connections and Google token stay where they are: the migration is the mapping, nothing is copied. |
| `tg:<telegram id>` | `tg:<telegram id>` | every other registered Telegram account |

That is the whole format (`src/owner.ts`). The owner id is the Durable Object's name, so
a person's state is isolated by construction: there is no request one owner can make
that resolves to another's object. The legacy `DEVICE_TOKEN` still authenticates the
lens and maps to `owner`, so glasses already in use need no re-pairing.

### Device tokens

A lens presents a token; the Worker has to know whose it is before it can pick an
object, so the token→owner mapping lives in the control object (`DeviceRegistry`,
binding `CONTROL`, one instance named `registry`), not in a per-owner object. It holds
`sha256(token) → owner` plus created/revoked timestamps and the pairing codes — no
widget, connection, token or message. A revoked row stops resolving on the very next
request, because every lens request reads it.

### Pairing, step by step

1. The studio asks for a code: `POST /studio/api/devices/pairing` (Telegram `initData`).
   → `{ code, expiresAt }`. The code is 8 characters of Crockford base 32, bound to the
   caller, single use, 5 minutes.
2. The lens redeems it once: `POST /api/lens/pair` with `{ "code": "abcd-efgh" }`, no
   auth. → `{ token, deviceId, serverNow }`. Case, spaces and dashes don't matter, and
   `O`/`I`/`L` are read as `0`/`1`/`1`.
3. The lens stores the token and sends it as `Authorization: Bearer` (or `?t=` on the
   WebSocket) from then on.
4. Failures: `404` unknown code, `409` already used, `410` expired — each with a
   `reason` of `unknown`, `used` or `expired` and a line the lens can show.
5. `GET /studio/api/devices` lists this owner's lenses, `DELETE /studio/api/devices/:id`
   kills one.

The code alone decides the owner: a lens can only ever be paired to the account whose
studio issued the code, and the response carries no owner id to get wrong.

### Google OAuth per owner

`googleStart` mints the state as `<base64url(owner)>.<64 hex>` and stores the row in that
owner's object with its `owner` column. The callback in the Worker has no credential —
only the state Google hands back — so it routes by the state's owner and then the object
checks that the row it stored names the same owner. A state minted for one person cannot
be redeemed into another's object, and the refresh token is sealed with `CONNECTIONS_KEY`
inside the owner's own object as before.

### Adding a second user (operator steps)

1. The owner mints a code in the studio (`POST /studio/api/invites`) and sends it to the
   person. One code per person, single use, a day to use it.
2. The person opens the studio from the bot in Telegram and enters the code. That writes
   their `users` row, and the studio opens their own object (`tg:<id>`, empty) from then on.
3. They press "Pair a lens" in the studio and enter the code on the glasses, or open the
   lens with the code. They connect Google themselves; their token is sealed in their own
   object and the deployment's `GOOGLE_CLIENT_ID`/`SECRET` stay shared and never per user.
That is the only way in: mint a code, or be the seeded `TELEGRAM_OWNER_ID`.

4. To revoke a person: delete their `users` row (studio access ends on the next request)
   and revoke their lenses with `DELETE /studio/api/devices/:id` (lens access ends). Their
   object is untouched, so re-inviting them brings their library back. Deleting the
   owner's row revokes them too, and the row comes back on the next activation — that is
   how the owner cannot lock himself out of his own studio; an invite row does not.

`OPENAI_API_KEY` and `DEEPGRAM_API_KEY` are deployment secrets for every owner; they are
never entered per user and never stored in an object.

## Integration points

Every system this folder touches, what crosses the boundary, and where in this folder
it happens. Exact request and message shapes are under [Contracts](#contracts).

| Other system | Direction | What crosses | Code here | Code there |
| --- | --- | --- | --- | --- |
| Lens app (`apps/lens`) | in: HTTPS + WebSocket | Requests, gestures, mic PCM up; widgets, transcripts, state down. Bearer device token, or a pairing code once. | `src/index.ts` (`/api/lens/*`, `ownerForToken`, `/api/lens/pair`), `src/device.ts` (`request`, `action`, `fetch`, `onSocketMessage`, `broadcast`) | `apps/lens/src/net.ts`, `main.ts` |
| Studio (`apps/studio`) | in: HTTPS | Saved widget CRUD, drafts, send to lens, connections. Telegram initData. | `src/index.ts` (`/studio/api/*`), `src/device.ts` (`listSaved`, `saveWidget`, `deleteSaved`, `sendSaved`, `draft`, `listConnections`, `saveApiKey`, `disconnect`, `googleStart`) | `apps/studio/src/main.ts` (`api()`) |
| Static hosting of both front ends | out: assets | Built `apps/lens/dist` and `apps/studio/dist` copied to `public/lens/`, `public/studio/` | `wrangler.toml` `[assets]`, `index.ts` fallback route | `scripts/copy-static.mjs`, each app's `vite.config.ts` (`base`) |
| Widget spec (`packages/widget-spec`) | import | `WidgetSchema`, `ActionSchema`, `AgentOutputSchema`, `toWidget`, `applyOp`, `withDefaults`, `fillParams`, `matchSaved`, `paginate`, `fallbackWidget` | `device.ts`, `agent.ts`, `index.ts` | same files the lens and studio import |
| Plugin kit + plugins | import, in-process | `PluginManifest` (tools, auth kind, lens hints), `ToolContext` (credential + fetch), `PluginHttpError` | `src/plugins.ts` (registry), `device.ts` (`callTool`, `credential`, `openItem`, `writeBackToggle`, `refresh`), `agent.ts` (read-only tools) | `packages/plugin-kit/src/index.ts`, `plugins/*/src/index.ts` |
| OpenAI API | out: HTTPS (via Agents SDK) | Instructions, tool schemas and results, structured output | `src/agent.ts` (`Runner`, `OpenAIProvider`) | `OPENAI_API_KEY`, `OPENAI_MODEL` |
| Deepgram | out: WebSocket | PCM frames up, `Results`/`Metadata` down, `CloseStream` | `src/deepgram.ts`, `device.ts` (`listen.start` / `listen.end`) | `DEEPGRAM_API_KEY`, `DEEPGRAM_MODEL` |
| Google OAuth | out: HTTPS + browser redirect in | Consent URL, code exchange, refresh, revoke | `src/google.ts`, `device.ts` (`googleStart`, `googleCallback`, `credential`), `index.ts` (`/oauth/google/callback`) | `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `PUBLIC_BASE_URL` |
| Gmail and Tasks APIs | out: HTTPS | Tool calls with a bearer access token | inside `plugins/gmail`, `plugins/tasks` (called from `device.ts`) | Google |
| Telegram | in: signed initData only | HMAC check against the bot token, then a `users` row in the control object | `src/telegram.ts`, `index.ts` middleware, `src/registry.ts` (`user`, `redeemInvite`) | `TELEGRAM_BOT_TOKEN`, `TELEGRAM_OWNER_ID`; no webhook |
| Cloudflare | platform | Worker, DO namespaces `DEVICE` (one object per owner) and `CONTROL` (tokens and pairing codes), migrations `v1`+`v2`, secrets, logs | `wrangler.toml`, `src/env.ts` | `wrangler deploy`, `wrangler secret put`, `wrangler tail` |
| Scripts | in: HTTP | `scripts/demo/run.mjs` posts `/api/lens/request` with the dev token; `scripts/lib.mjs` reads `DEVICE_TOKEN` from `.dev.vars` | none | `scripts/` |

## Files

| File | What it does |
| --- | --- |
| `src/index.ts` | Hono app. Lens routes (`/api/lens/*`, bearer device token), studio routes (`/studio/api/*`, Telegram initData + a `users` row), invites, pairing, OAuth callback, health, static assets fallback. Resolves the owner per request and gets that owner's stub via `env.DEVICE.idFromName(ownerId)`. |
| `src/owner.ts` | The two owner-id shapes and the owner segment of an OAuth state. Everything that decides "whose data is this" starts here. |
| `src/registry.ts` | `DeviceRegistry`, the control object: token hash → owner, revocation timestamps, one-time pairing codes. Holds nothing personal. |
| `src/device.ts` | `DeviceObject`. SQLite tables, current widget + back stack, `request()` (fast path then agent), `action()` (gesture/menu ops), saved library, connections, Google OAuth, lens WebSocket, Deepgram session, plugin calls, write-backs. |
| `src/agent.ts` | `buildAgent()` and `requestWidget()`. One `Agent` with the widget guide as instructions, read-only plugin tools as function tools, `AgentOutputSchema` as `outputType`. Always returns a valid widget (falls back on any error). |
| `src/data.ts` | The data states (`widget-types.md` §2) where the fetch happens: `loading`/`refreshing`/`ready`/`stale`, start-state rows, `expired` by a source's `ttlSec`, and the appended `refresh` row. |
| `src/plugins.ts` | `PLUGINS` registry (`[gmail, tasks]`), `findTool()`, `bindSelected()` for `$selected.ref`. |
| `src/deepgram.ts` | Outbound WebSocket to Deepgram live API. Untested spike code. |
| `src/google.ts` | OAuth link (state + PKCE S256, 10 min expiry, offline, `prompt=consent`), code exchange, refresh, revoke. Plain `fetch`, no Google client library. |
| `src/telegram.ts` | `verifyInitData()` (HMAC-SHA-256, `WebAppData` key, 24 h max age) and `signInitData()` for tests. |
| `src/crypto.ts` | `seal`/`open` (AES-GCM, `CONNECTIONS_KEY`), `timingSafeEqual`, random tokens, SHA-256 b64url. |
| `src/env.ts` | `Secrets` interface, `AppEnv`, `OWNER`, `missingSecrets()`. |
| `wrangler.toml` | Worker `lens-on-demand`, `nodejs_compat`, static assets from `./public`, DO binding `DEVICE`, migration `v1` (`new_sqlite_classes`), vars `OPENAI_MODEL`, `DEEPGRAM_MODEL`, `PUBLIC_BASE_URL`. |
| `test/data-state.test.ts` | The three plugin cases (succeeds, fails, hangs) through the real DO: start-state rows before data, rows untouched across a refresh in flight, `stale` carrying the last success's age, and a stale countdown that does not advance. |
| `test/agent.test.ts` | Real Agents SDK loop with a scripted model: calls `tasks_list_tasks` on a fake API, returns a checklist; and the junk-output fallback. |
| `test/auth.test.ts` | initData accept/tamper/expiry, AES-GCM round trip. |
| `public/index.html` | Landing page. `public/lens/` and `public/studio/` are build output (gitignored). |

Shared code this folder depends on (all workspace packages, imported by name):

- `packages/widget-spec/src/schema.ts`: `WidgetSchema`, `ActionSchema`, `GESTURES`, `LIMITS`, `fallbackWidget()`.
- `packages/widget-spec/src/agent-schema.ts`: `AgentOutputSchema` (strict twin for structured outputs) and `toWidget()`.
- `packages/widget-spec/src/saved.ts`: `SavedWidgetSchema`, `ParamSchema`, `fillParams()`, `matchSaved()`, `normalize()`.
- `packages/widget-spec/src/ops.ts`: `applyOp()` (built-in ops, same code the lens runs) and `paginate()`.
- `packages/widget-spec/src/defaults.ts`: `DEFAULT_BINDINGS`, `withDefaults()`.
- `packages/widget-spec/src/render.ts`: renderer (the backend doesn't render, but `paginate` uses `BANDS`).
- `packages/plugin-kit/src/index.ts`: `PluginManifest`, `PluginTool`, `LensHint`, `ToolContext`, `PluginHttpError`, `getJson()`.
- `plugins/gmail/src/index.ts`, `plugins/tasks/src/index.ts`: the two plugins.

Changing anything in `packages/widget-spec` changes the contract with both front ends.
Run the whole workspace's typecheck and tests after any change there.

## Contracts

### Lens API (bearer device token)

Auth: `Authorization: Bearer <device token>`, or `?t=<device token>` (needed for the
WebSocket, since a browser WebSocket can't set headers). The token resolves to its owner
through the control object; the legacy `DEVICE_TOKEN` still works and resolves to the
legacy owner. CORS is open on `/api/*` for a packed `.ehpk`, whose WebView origin isn't
this host.

| Method and path | Body | Response |
| --- | --- | --- |
| `GET /api/health` | none, no auth | `{ ok, missingSecrets: string[], model, serverNow }` |
| `POST /api/lens/pair` | `{ code }`, no auth | `{ token, deviceId, serverNow }`; 404 unknown code, 409 already used, 410 expired |
| `GET /api/lens/widget` | none | `{ widget: Widget \| null, serverNow }` |
| `POST /api/lens/request` | `{ text: string (1..500) }` | `{ widget: Widget, serverNow }` |
| `POST /api/lens/widgets/:id/action` | `{ gesture?: Gesture, menuItemId?: int, selected?: int>=0, confirmed?: bool }` | `{ widget: Widget \| null, needsConfirm: bool, serverNow }` |
| `GET /api/lens/ws?t=...` | WebSocket upgrade | see below |

`serverNow` lets the lens compute a clock offset so countdowns don't drift.

Action semantics (`DeviceObject.action`):

- If `:id` isn't the current widget, nothing happens and the current widget comes back.
- `selected` is applied first (the lens tracks list selection; the firmware moves it).
- `menuItemId` is 1-based into the rows `menuRows()` builds: the widget's own `menu` in
  order, then Save, Reset and Close. An id that names no row answers
  `400 { error }`, saying which ids the menu has.
- A gesture with no binding is a no-op: there is no hidden way out of a widget.
- `item.open`: runs the source tool's `lens.onOpen` hint, builds a `reader` widget from
  `lens.present`, pushes it on the stack. Carries over the parent's `plugin.call` menu items.
- `item.toggle`: applies locally, then writes back through `lens.onToggle`; reverts on failure.
- `plugin.call`: needs `confirmed: true` when the action says `confirm` or the tool is
  `destructive` (otherwise answers `needsConfirm: true` and does nothing). Replaces
  `"$selected.ref"` in args, runs the tool, then pops back (if there is a stack) and
  refreshes the widget from its `source` tool.
- The prompt records the resolved call under the `confirm` kv key, and a press carrying
  `confirmed: true` runs that record when the widget id it names is no longer current,
  so a confirm survives an id that drifts mid-round-trip (eviction, refresh, a studio
  send). One prompt, one write, and it expires after `CONFIRM_TTL_MS` (2 minutes).
- An action whose args still need `"$selected.ref"` on a widget with no selected item
  answers a card instead of calling the tool with `undefined` (which was a ZodError
  escaping the DO and becoming a 500).
- A failing `plugin.call`, `item.open` or `item.toggle` write-back answers a
  "Couldn't <tool>" text widget whose body is the plugin's message, pushed on the stack
  so double press returns to the list.
- Everything else goes through `applyOp()`. `timer.cancel` closes and pops back.

### Lens WebSocket

Up (lens to backend):

- Text frames: `{"type":"listen.start"}` opens a Deepgram session; `{"type":"listen.end"}`
  flushes it and runs `request(transcript)`; `{"type":"ping"}` answers `state: pong`.
- Binary frames: 16 kHz, 16-bit little-endian mono PCM, 100 ms frames, forwarded to Deepgram.

Down (backend to lens), the `Down` type in `src/device.ts` (duplicated in `apps/lens/src/net.ts`):

```ts
| { type: 'state'; text: string }        // "listening...", "thinking...", "didn't catch that", "reconnect Gmail in Telegram"
| { type: 'transcript'; text: string }
| { type: 'widget'; widget: Widget | null; serverNow: number }  // sent on connect and on every change
| { type: 'error'; message: string }
```

Every `setCurrent()` broadcasts `widget` to all sockets, so studio "Send to lens" and
HTTP requests both reach an open lens.

### Studio API (Telegram initData, then the users table)

Auth is two checks, in this order, and each refusal has its own stable reason:

1. `Authorization: tma <initData>`, verified by `verifyInitData`. Missing is 401
   `reason: "initdata_missing"`; a bad signature, an aged-out payload or an unusable user
   is 401 `reason: "initdata_no_hash" | "initdata_bad_hash" | "initdata_expired" |
   "initdata_no_user" | "initdata_bad_user"`.
2. The Telegram id must have a row in the control object's `users` table. Otherwise 403
   `{ error: "invite required", reason: "invite_required" }` and no device object is
   touched. `POST /studio/api/invite/redeem` is the only route exempt from this check,
   because it is how a row gets written.

`TELEGRAM_OWNER_ID` is not a second door: the control object seeds a `users` row for it on
startup, so it is admitted by the same row an invitee has. The user id decides which
object every route below reads.

| Method and path | Body | Response |
| --- | --- | --- |
| `GET /studio/api/me` | none | `{ userId, owner, admin, source }`: `source` is `operator` or `invite`, `admin` is `true` only for the seeded `TELEGRAM_OWNER_ID` |
| `POST /studio/api/invites` | none | `{ code, expiresAt }`: one single-use code, 24 hours, admin rows only (403 `reason: "not_admin"` otherwise) |
| `POST /studio/api/invite/redeem` | `{ code (1..64) }` | `{ userId, registered, alreadyRegistered }`; failures are 404 `invite_unknown`, 409 `invite_used`, 410 `invite_expired`, 429 `invite_rate_limited` with `retryAfterMs` and `Retry-After` |
| `POST /studio/api/devices/pairing` | none | `{ code, expiresAt }`: a one-time code for a lens, 5 minutes, bound to the caller |
| `GET /studio/api/devices` | none | `Device[]`: `{ id, createdAt, revokedAt }` for this owner's **live** lenses, newest first, never a token. A revoked lens is not listed and `revokedAt` is always null here; the `devices` row keeps its timestamp as the audit trail |
| `DELETE /studio/api/devices/:id` | none | `{ ok: true }`, or 404 if this owner has no such live device; takes effect on the next lens request |
| `GET /studio/api/saved` | none | `SavedWidget[]`, newest first |
| `POST /studio/api/saved` | `{ id?, name (1..40), triggers: string[] (<=10), description (<=200), params: Param[] (<=8), spec: object }` | `SavedWidget`, or 400 `{ error }` if the spec can't become a valid widget with defaults filled |
| `DELETE /studio/api/saved/:id` | none | `{ ok: true }` |
| `POST /studio/api/saved/:id/send` | none | `{ widget }` (made current, pushed on the stack, broadcast) |
| `POST /studio/api/draft` | `{ description (1..2000) }` | `{ widget, error? }` (agent in studio mode; fallback widget on error) |
| `GET /studio/api/connections` | none | `ConnectionStatus[]`: `{ plugin, title, kind: 'oauth'\|'apiKey', status: 'connected'\|'not_connected'\|'needs_reconnecting', last4? }` |
| `POST /studio/api/connections/google/start` | none | `{ url }` (one link covers every Google plugin's scopes) |
| `POST /studio/api/connections/:plugin/key` | `{ key (8..500) }` | `{ ok, reason? }` (runs the manifest's `auth.test` first) |
| `DELETE /studio/api/connections/:plugin` | none | `{ ok: true }` (revokes Google token, deletes row) |

`GET /oauth/google/callback?state&code` is opened in the phone's browser, not the studio.
It checks state, exchanges the code, seals the refresh token, and returns a plain HTML
page ("Connected. Go back to Telegram.").

Zod errors become 400 `{ error: 'bad request', issues }`; anything else 500. A ZodError
raised inside the DO crosses RPC as a plain `Error`, so `onError` also matches the name.

### Storage (DO SQLite, created in the constructor)

- `kv(k, v)`: `current` (widget), `stack` (up to 10 widgets), `confirm` (the pending
  confirm prompt), `last4:<plugin>`.
- `widgets(id, json, created)`: every widget ever shown (history; nothing reads it yet).
- `saved_widgets(id, owner, name, triggers, description, params, spec, version, created, updated)`.
- `connections(key, kind, scopes, secret, status, last_ok, updated)`: key is `google` for
  OAuth plugins (shared by Gmail and Tasks) or the plugin name for API keys. `secret` is sealed.
- `oauth_states(state, owner, verifier, expires)`: `owner` is who started the link, and
  the callback refuses a state whose row names a different owner.

The control object (`src/registry.ts`) has its own tables and nothing else:

- `devices(id, token_hash, owner, created, revoked)`: SHA-256 of the token, never the
  token. A null `revoked` is live.
- `pairing_codes(code_hash, owner, created, expires, used)`: SHA-256 of the code.
- `users(telegram_id, created, source, admin)`: who may open a studio. The only door.
- `invites(code_hash, created, expires, created_by, redeemed_by, redeemed_at)`: SHA-256 of
  the code, who minted it and which Telegram id spent it.
- `invite_attempts(telegram_id, failures, window_start)`: the failed-redemption window,
  five wrong codes in fifteen minutes, keyed on the Telegram id.

Tables use `CREATE TABLE IF NOT EXISTS`, so a schema change to an existing table needs
an `ALTER TABLE` guarded by a check, not an edit of the `CREATE`. That is separate
from the wrangler migration (`v1`), which only declares the class and must never be edited.

## Status: what exists and what doesn't

Verified in a Linux container with no keys (per the repo README): install, typecheck,
14 tests and build pass; against `wrangler dev` with test values, auth checks reject bad
tokens and tampered initData, a saved "game night" counter matches "Start game night!"
in about 10 ms and gestures change the right scores, a bad saved spec is refused with
400, Send to lens works, the Google link carries PKCE, the WebSocket pushes transcripts,
state and widgets, and a fake OpenAI key falls back to the "Couldn't build that" card.

Not run anywhere yet: the agent on Workers with a real key, Deepgram over an outbound
WebSocket, a real Telegram launch, Google sign-in started from Telegram.

### Where the code differs from the design doc

- The agent's output type is a strict twin (`AgentOutputSchema`): every field required
  and nullable, bindings as an array, plugin args as JSON strings. `toWidget()` converts
  and re-validates with `WidgetSchema`.
- The doc's `use_saved_widget(id, params)` tool is replaced by the agent answering
  `kind: "saved"` with `{ id, paramsJson }`; `requestWidget()` fills it.
- The agent only gets read-only tools. Write tools appear in the instructions so the
  model can attach them to widgets as `plugin.call` actions.
- `counter` is a legal type but never an authored one. The guide sends every tally
  ("keep score, me vs Sam", "scorekeeper for four players") to a `list` with a value
  per row and `item.add` on press and double press. `counter` still parses, renders,
  stores and answers `counter.add`, so stored widgets keep working.
- A saved widget's title gets " (saved)" (in `renderPage`), but the doc's "Build fresh
  instead" menu item is not built.
- The doc's fallback (same Hono app on Node on the laptop behind a cloudflared tunnel)
  is not built. The code depends on `cloudflare:workers` (`DurableObject`,
  `ctx.storage.sql`, `WebSocketPair`), so a Node fallback would need a shim. Only do it
  if the Workers spike fails.
- Logs: the doc says tool names and timings only, no content. `console.warn('agent
  fallback:', error)` can include model text; keep new logging to names and timings.

## Implementation checklist, in order

Work top to bottom. Each item ends with how to know it's done.

1. **Spike: the agent on Workers with a real key.** Deploy (`pnpm run deploy` from the
   repo root), set `OPENAI_API_KEY`, then `POST /api/lens/request` with
   `{"text":"12-minute pasta timer"}` while `wrangler tail` runs.
   Done when: a countdown widget comes back (not the fallback card) in under about 6 s,
   and tail shows no "exceeded CPU time limit". If it does, the account needs Workers
   Paid; tell Jonathan, don't change plans yourself. If the SDK itself breaks on
   Workers, that's the trigger for the Node fallback above.
2. **Spike: Deepgram.** Check `src/deepgram.ts` against Deepgram's current live
   streaming docs (URL params, `Results`/`Metadata` message shapes, `CloseStream`).
   Drive it from the simulator (`pnpm sim --aid <mic>`) or a small script that sends a
   PCM file over `/api/lens/ws`.
   Done when: speaking a request produces a `transcript` frame and a widget, and the
   time from `listen.end` to transcript is measured and written down.
3. **Agent quality pass.** Run about 20 sample requests through `/api/lens/request`
   (the four demo beats plus variants) and 5 near misses of saved widget names.
   Tighten `guide()` in `src/agent.ts`, adding one short few-shot example per widget
   type if needed. The grocery list needs the agent to call `tasks_list_lists` then
   `tasks_list_tasks` (it has `maxTurns: 6`).
   Done when: each demo beat gives the right widget type with `source` set for lists
   and checklists, and no near miss opens a saved widget by mistake.
4. **Google end to end.** With the studio deployed, connect Google from a real phone
   (see `../studio/design.md`). Then "show my grocery list" and "emails from Priya
   about the invoice".
   Done when: ticking an item on the lens shows as completed in Google Tasks; opening an
   email shows a paged reader; Archive asks for a confirm press and the message leaves
   the inbox; a revoked token flips the connection to `needs_reconnecting` and the lens
   shows "reconnect ... in Telegram".
5. **"Build fresh instead" for saved widgets.** When a widget comes from the library
   (`savedFrom` set), add a menu item that re-runs the agent on the original request,
   skipping the fast path. This needs a new action (for example `{ op: 'agent.fresh' }`)
   in `ActionSchema` (and `AgentActionSchema` only if the model should use it), the
   original request text kept on the widget or in `kv`, and a branch in `action()`.
   The lens's `applyOp` default case already leaves unknown ops alone.
   Done when: "game night" opens the saved widget, the menu shows "Build fresh
   instead", and pressing it shows an agent-built widget.
6. **Saved widget params that mean something.** `matchSaved()` puts the first number in
   the request into the first number param as is, and `fillParams()` substitutes it raw.
   So "pasta timer 9" can only work if the saved spec has
   `countdown.durationSec: {"$param": ...}` and the user means seconds. Pick one fix and
   apply it in `packages/widget-spec/src/saved.ts` (for example an optional `scale` on
   `ParamSchema`, so `minutes` becomes `durationSec = value * 60`), and tell the studio
   side (`../studio/design.md`, item on params). `stamp()` already resets `endsAt` from
   `durationSec` when a saved countdown opens.
   Done when: a saved "pasta timer" with a minutes param opens at 9:00 for "pasta timer 9".
7. **Secrets and health on the deployed Worker.** `curl <host>/api/health` shows
   `"missingSecrets":[]`, and `PUBLIC_BASE_URL` in `wrangler.toml` is the deployed host
   (so the OAuth redirect is right). Don't commit real values; the host is not a secret.
8. **Before submission.** Run a secret scan over the repo, keep the Worker deployed
   through Dec 1, reconnect Google close to judging (testing-mode refresh tokens may
   expire after 7 days).

Stretch, only if the above is done: a `search_saved_widgets` tool over SQLite full-text
search once the library passes about 50 items; remote MCP servers through the SDK's
`MCPServerStreamableHttp` (whether it runs on Workers is unverified).

## Run and test locally

Node 22 and pnpm 10 (`corepack enable`). From the repo root:

```sh
pnpm install
pnpm typecheck && pnpm test && pnpm build   # should pass with no keys
cp apps/backend/.dev.vars.example apps/backend/.dev.vars
pnpm token                                  # prints DEVICE_TOKEN and CONNECTIONS_KEY for .dev.vars
pnpm dev            # builds lens + studio, wrangler dev on :8787, Vite (lens) on :5173
pnpm dev:backend    # wrangler dev only
curl localhost:8787/api/health
curl -H "authorization: Bearer $DEVICE_TOKEN" -H 'content-type: application/json' \
  -d '{"text":"12-minute pasta timer"}' localhost:8787/api/lens/request
```

`pnpm test` runs vitest from the root over every package (`vitest.config.ts`). The
backend tests run in Node, not workerd, so they cover `agent.ts`, `telegram.ts` and
`crypto.ts` but not `DeviceObject`. To test the DO, either use `wrangler dev` and drive
the HTTP API (as the README's checks did) or add `@cloudflare/vitest-pool-workers`;
adding a dependency is fine but keep versions pinned like the rest.

Typecheck runs `wrangler types` first, which generates `worker-configuration.d.ts`
(gitignored) with the `Env` type from `wrangler.toml`. Add new bindings or vars there,
not by hand.

Deploy and secrets: see the repo README, "Deploy to Cloudflare". Use `pnpm run deploy`
(plain `pnpm deploy` is a different, built-in pnpm command).

## Constraints and gotchas

- **CPU limits.** Workers Free caps CPU at 10 ms per invocation (DO calls and each
  WebSocket message included) and 50 subrequests per request. An agent run likely goes
  over. Workers Paid raises CPU to 30 s by default. Waiting on OpenAI, Deepgram or
  Google doesn't count as CPU. Upgrading the plan is Jonathan's call.
- **Agents SDK on Workers is experimental** (`@openai/agents` 0.22.0, needs
  `nodejs_compat`). Tracing is disabled in `requestWidget()`; keep it off. The bundle
  is about 5.2 MB raw, 870 KB gzipped.
- **Strict structured outputs.** Anything added to the agent's output must go into
  `AgentWidgetSchema` as required-and-nullable, with no open records. Free-form JSON
  goes in as a string field (`argsJson`) and is parsed in `toWidget()`.
- **The DO's RPC type.** `index.ts` types the stub as `Pick<DeviceObject, ...>` because
  free-form JSON in widgets can't go through the generated RPC types. Add any new public
  method to that `Pick` list.
- **In-memory state is lost on eviction.** `sockets`, `stt` and `accessCache` live in
  memory. The WebSocket deliberately doesn't use the hibernation API, because the
  Deepgram stream must stay open while a request is spoken. A connected lens therefore
  keeps the DO resident. Durable state (current widget, stack, library, connections)
  is all in SQLite.
- **Never edit or remove the applied `v1` migration.** Add a new tag for class changes.
- **An owner is never a parameter.** `c.get('ownerId')` is set by the two auth middlewares
  and nowhere else. A route that reads an owner from a path, body or query reopens the
  hole this design exists to close; the isolation tests in `test/isolation.test.ts` are
  the ones that catch it.
- **Two migrations now.** `v1` declares `DeviceObject`, `v2` declares `DeviceRegistry`.
  A deploy that adds either class needs its migration, and a deploy that adds DO methods
  leaves the running object answering "does not implement X" until it restarts.
- **Destructive tools always confirm**, whatever the model said (`found.tool.destructive`
  check in `action()`). Keep it that way. `draft_reply` only saves a draft; nothing on
  the lens sends email.
- **Google.** Web OAuth client in testing mode, Jonathan as the only test user, redirect
  `<PUBLIC_BASE_URL>/oauth/google/callback`. Scopes: `gmail.modify`, `gmail.compose`,
  `tasks`. `prompt=consent` is what makes Google return a refresh token on reconnects.
- **Privacy.** Email bodies and task lists stay on the backend; the lens only gets the
  page on screen. Gmail bodies are cut to 2,000 chars in the plugin.
- **Secrets.** Only in `.dev.vars` (gitignored) or `wrangler secret put`. Never in code,
  tests, logs or commits. The studio never gets a stored key back, only `last4`.
- **Static assets.** `wrangler.toml` sends `/api/*`, `/oauth/*` and `/studio/api/*` to
  the Worker first; everything else is served from `public/` (`/lens/`, `/studio/`).
  A new route outside those prefixes needs adding to `run_worker_first`.
