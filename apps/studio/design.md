# apps/studio: design

This file is for an agent picking up implementation from `apps/studio`. It stands
alone, but the design doc (the Lens on Demand design doc, owned by Jonathan) is the
source of truth. Where this file and the code disagree, the code was written to match
the doc and the difference is called out below. The other two parts have their own
design files: [`../backend/design.md`](../backend/design.md) (which has the full API
contract) and [`../lens/design.md`](../lens/design.md).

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
- One owner for the hackathon: the lens device token and the Telegram owner id both map
  to the same Durable Object (`OWNER = 'owner'` in `apps/backend/src/env.ts`).
- The backend is the source of truth. The lens applies built-in ops at once for feel,
  then replaces its copy with the backend's answer. Timers are stored as `endsAt` from
  the server clock, and the lens computes time left with a clock offset from `serverNow`.

### Auth and secrets

| Boundary | Mechanism | Code |
| --- | --- | --- |
| Lens to backend | Random `DEVICE_TOKEN` in the QR dev URL (`?t=`), saved to `localStorage`, sent as `Authorization: Bearer`; the WebSocket passes it as `?t=` | `apps/lens/src/net.ts`, `apps/backend/src/index.ts` (`lensAuthed`) |
| Studio to backend | Telegram `initData` as `Authorization: tma <initData>`, HMAC-checked with the bot token, max age 24 h, user id must equal `TELEGRAM_OWNER_ID` | `apps/studio/src/main.ts` (`api`), `apps/backend/src/telegram.ts` |
| Backend to Google | OAuth web client, state + PKCE, refresh token sealed with AES-GCM (`CONNECTIONS_KEY`) in the DO | `apps/backend/src/google.ts`, `crypto.ts`, `device.ts` |
| Backend to OpenAI, Deepgram | API keys as Worker secrets | `wrangler secret put`, `.dev.vars` locally |

App secrets (Worker secrets): `OPENAI_API_KEY`, `DEEPGRAM_API_KEY`, `GOOGLE_CLIENT_ID`,
`GOOGLE_CLIENT_SECRET`, `TELEGRAM_BOT_TOKEN`, `TELEGRAM_OWNER_ID`, `DEVICE_TOKEN`,
`CONNECTIONS_KEY`. Per-user plugin credentials (Google tokens, API keys) are entered in
the studio and stored sealed in the DO. Nothing secret reaches the lens, and the studio
never gets a stored key back (only its last four characters). Never commit `.dev.vars`.

### The shared contract: the widget

Defined once in `packages/widget-spec/src/schema.ts` (`WidgetSchema`):

- `type`: `text | countdown | checklist | counter | list | reader`.
- `title` (40 chars), `body` (600), `pages` + `page` (reader), `countdown`
  (`endsAt`, `durationSec`, `paused`), `items` (≤20, label ≤63, `done`, `ref` = the
  plugin's id), `selected`, `counters` (2 to 4), `menu` (≤9 items, 32-byte labels; the
  lens adds Close as id 99), `source` (plugin tool to refresh from), `savedFrom`, `undo`.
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
   refreshes the list. Double press with no binding goes back one widget.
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

The studio: a Telegram Mini App where bigger widgets are designed, checked, saved and
sent to the lens, and where plugins are connected. It is a plain Vite + TypeScript page
(no framework) served by the Worker at `/studio/`. It holds no state of its own: every
screen reads from and writes to the backend's studio API. It is also the project's
Track 1 link (a listed messaging app in the core loop).

Screens, per the design doc:

- **Live:** what is on the glasses right now, drawn with the shared renderer
  (`drawLensPage()`) at its real 576×288 and scaled to the phone's width. Polls
  `GET /studio/api/current` about once a second while it is open. Built.
- **Library:** saved widgets with type, trigger phrases, Send to lens, Delete. Built.
- **Create:** describe a widget in a sentence or paragraph; the agent drafts it in
  studio mode; the draft appears in a lens frame you can play with the gesture keys;
  then name, suggested phrases, Save. Built (params are always empty, see below).
- **Edit:** fields for name, triggers, params, items or counters, and a dropdown per
  gesture. Stretch, not built.
- **Preview:** the widget at lens size, with buttons standing in for press, double
  press and swipes. Built for Create: the shared renderer draws the page at the width
  of the card, and the keys run `applyOp` locally, so the draft is playable before it
  is saved.
- **Connections:** this account's glasses — the lenses it has paired, and the pairing
  code that adds another — then every plugin with its status and Connect or Disconnect,
  drawn from the plugin manifests so a new plugin needs no studio code, and the signed-in
  Telegram account in one quiet line at the bottom. For the owner's own account that line
  is followed by a quiet way to mint an invite. Built.
- **The door:** an account the studio does not know yet sees one card with an invite-code
  field instead of any screen, and lands in the app once the code is accepted. Built.

### Create: the draft, its phrases, and the rehearsal

`src/draft.ts` holds the create flow's logic with no DOM — phrases, the menu, the
rehearsal and the refine box — so `test/draft.test.ts` drives all of it against a fake
transport. `src/create.ts` draws it; `main.ts` only mounts it.

- **Phrases come from the drafter.** `POST /draft` returns `triggers` for the widget it
  just built, and those are the chips. The per-type table in `draft.ts`
  (`FALLBACK_TRIGGERS`) is reached only when the answer has no such field at all — an
  older Worker — and the screen labels it as a fallback when it is. An empty
  `triggers: []` is the drafter saying none fit, so it does not fall back.
- **A phrase is the wearer's spoken words**: `normalize()` from widget-spec (lowercase,
  no punctuation, one space), deduplicated, never the widget's own name, at most ten and
  one breath long. A phrase another saved widget already answers to is refused with
  that widget's name, never dropped silently.
- **Anything editable stays drawable.** A name is checked with the renderer's own
  `fitWords()` against the title band minus the state indicator's 40% cap, so a name
  the glass would truncate cannot be saved.
- **The rehearsal is the lens, for what this draft does.** The same
  `renderPage()`/`drawLensPage()` page and the widget's own rows in the order the glasses
  list them (`widget.menu`), with the same band lines (`confirmHint` via
  `PageOptions.confirm`). Gestures and those rows go to `POST /draft/action`; Save, Reset
  and Close are not here, because they are the widget's life rather than what it holds —
  the studio's own Save button is how the person persists the draft, and an action that
  would close the widget on the glasses just ends the rehearsal at the draft. A dry run
  says so under the frame instead of pretending the write happened. A small history lets
  the person step back.
- **Refine is a rewrite, not a form**: one sentence in, the backend's one-sentence
  restatement out, shown as a before/after diff. Hand edits to the name and phrases
  survive a revision; a failed revision keeps the draft exactly as it was.
- **The spec is behind a closed `<details>`**, so the JSON is there for debugging and
  not on screen.

### The door: who is allowed in, and the two kinds of code

The studio's own auth is unchanged (Telegram `initData`, verified by the Worker), but the
Worker now keeps a users table and answers every studio request from an account that is
not in it with `403 { reason: 'invite_required' }`. Two codes exist in the product and the
studio keeps them apart on purpose: a **pairing code** joins a pair of glasses to an
account, an **invite code** joins a person to the studio.

- `src/copy.ts` branches on the Worker's stable `reason`, never on its prose. A 401 (or an
  `initdata_*` reason) is the session and says to reopen from the bot; `invite_required` is
  the door and is a prompt, not an error; any other 403 is this account not being allowed
  that one action. The old `/not the owner/` match outlived its message, so it is gone.
- `api()` raises the invite card the moment a refusal carries `invite_required`, and
  `errorCard()` refuses to paint over it, so a screen that was loading when the door
  answered cannot replace the way in with an error.
- Boot asks `GET /me` first. That single call is the gate: it either identifies the account
  (and the app opens) or raises the invite card.
- The invite card takes the code as typed — the Worker is lenient about case and dashes —
  and gives each refusal its own sentence: not a code of ours, already used, expired, and
  the lockout after too many tries. A 401 while redeeming keeps the session sentence, since
  no code fixes a stale session.
- Minting looks only at `admin` from `GET /me`, and only the owner's seeded row has it. The
  affordance is one quiet line under the account line, so a person who never invites anyone
  barely sees it; the card it fills shows the code as minted (four groups of four), when it
  stops working, and a Copy button.
- Nobody else is treated specially: the owner's row and an invitee's row are the same row
  with the same request-time check, and only the minting affordance reads `admin`.

### Live: the mirror of the glasses

`src/live.ts` owns the loop and touches no DOM, so `test/live.test.ts` drives it with
timers it controls; the drawing is the shared `drawLensPage()` canvas, the same one the
Create preview and `apps/lens` use.

- `GET /studio/api/current` answers `{ widget, serverNow }`: the same widget JSON the
  lens reads from `GET /api/lens/widget`, `null` until something has been sent, and
  `Cache-Control: no-store` because it is polled about once a second.
- The Worker's clock is the glasses' clock. Each answer's `serverNow` becomes
  `offsetMs = serverNow - Date.now()`, and the page redraws every 500 ms off the local
  clock with that offset, so a countdown shows the seconds the lens shows.
- One request at a time: a tick that finds the previous request still in flight is
  skipped rather than queued.
- `503` (the Durable Object failed) keeps the last drawn page and shows a quiet
  "Reconnecting to the glasses…"; polling continues and the mirror recovers on its own.
- `401` means Telegram's initData went stale. That is a reload, not a retry: the loop
  stops and the screen says to reopen the studio from Telegram.
- `widget: null` is the empty state: nothing has been sent to the glasses yet, with what
  to do about it.
- Polling runs only while Live is the selected tab and `document.visibilityState` is
  `visible`; switching away or hiding the page stops it, and coming back polls at once.
  No other tab polls anything.

## Integration points

| Other system | Direction | What crosses | Code here | Code there |
| --- | --- | --- | --- | --- |
| Telegram (Mini App runtime) | in | `window.Telegram.WebApp`: `initData` (signed launch data), `ready()`, `expand()`, `openLink()`, `showAlert()`, theme CSS variables (`--tg-theme-*`) | `src/main.ts` (`tg`), `src/telegram.d.ts` (types from `@twa-dev/types`), `index.html` (loads `https://telegram.org/js/telegram-web-app.js`) | Telegram app; bot menu button set to `<host>/studio/` in BotFather or with `setChatMenuButton` |
| Backend studio API | out: HTTPS | Every request carries `Authorization: tma <initData>`; JSON bodies below | `src/main.ts` (`api()`) | `apps/backend/src/index.ts` (`/studio/api/*` middleware, `verifyInitData`), `apps/backend/src/device.ts` |
| Backend static hosting | built output | `vite build` to `dist/`, copied to `apps/backend/public/studio/`, served at `/studio/` (Vite `base: '/studio/'`) | `vite.config.ts` | `scripts/copy-static.mjs`, `apps/backend/wrangler.toml` `[assets]` |
| Agent (through the backend) | indirect | `POST /studio/api/draft` runs the backend agent with `mode: 'studio'` (longer lists, custom bindings and menus allowed) | Create screen | `apps/backend/src/agent.ts` (`guide()`, studio mode line) |
| Lens (through the backend) | indirect | `POST /studio/api/saved/:id/send` makes a saved widget current; the backend broadcasts it on the lens WebSocket. Saved names and triggers become lens voice commands via the fast path. | Library screen | `apps/backend/src/device.ts` (`sendSaved`, `request`), `apps/lens/src/main.ts` (`onDown`) |
| Widget spec (`packages/widget-spec`) | import | `Widget`, `SavedWidget` types, `renderPage()` for the preview | `src/main.ts` (`lensSketch`) | `packages/widget-spec/src/{schema,saved,render}.ts` |
| Google OAuth | out: phone browser | Consent URL from the backend, opened with `tg.openLink` (leaves Telegram; Google refuses embedded web views). Google redirects to the backend, not here. | Connections screen | `apps/backend/src/google.ts`, `/oauth/google/callback` |
| Plugin manifests | indirect | The connections list (`plugin`, `title`, `kind`, `status`, `last4`) is built by the backend from `PLUGINS`; `kind` decides the button (Google or API key field) | Connections screen | `apps/backend/src/plugins.ts`, `packages/plugin-kit` (`PluginAuth`) |

### Studio API used here

Full contract in `../backend/design.md`. In short (all under `/studio/api`, all need
`Authorization: tma <initData>` from the owner's Telegram account):

| Call | Body | Answer |
| --- | --- | --- |
| `GET /me` | | `{ userId, owner, admin, source }`: the account line, and whether to offer minting |
| `POST /invites` | | `{ code, expiresAt }`, admin only (403 `not_admin`); 16 Crockford characters, 24 hours |
| `POST /invite/redeem` | `{ code }` | `{ userId, registered, alreadyRegistered }`, or 404 `invite_unknown` / 409 `invite_used` / 410 `invite_expired` / 429 `invite_rate_limited` |
| `GET /current` | | `{ widget, serverNow }`: the glasses' widget (or `null`) and the Worker's clock; `no-store`; 503 when the Durable Object fails |
| `GET /saved` | | `SavedWidget[]` |
| `POST /saved` | `{ id?, name, triggers[], description, params: Param[], spec }` | `SavedWidget` or 400 `{ error }` |
| `DELETE /saved/:id` | | `{ ok }` |
| `POST /saved/:id/send` | | `{ widget }` |
| `POST /draft` | `{ description }` | `{ widget, triggers?, description?, error? }` — `triggers` is absent on a Worker too old to send it, which is the only case the studio seeds its fallback table |
| `POST /draft/refine` | `{ widget, instruction }` | `{ widget, triggers?, description?, error? }` — stateless; a failure returns the original widget plus `error` |
| `POST /draft/action` | `{ widget, gesture?, menuItemId?, selected?, confirmed?, dryRun? }` | `{ widget, needsConfirm?, dryRun?, closed?, wouldCall?, error? }` — stateless; a `plugin.call` is a dry run unless the caller sends `dryRun: false` |
| `POST /devices/pairing` | | `{ code, expiresAt }` — eight Crockford base-32 characters, single use, five minutes |
| `GET /devices` | | `[{ id, createdAt, revokedAt }]`, newest first; a token is never returned |
| `DELETE /devices/:id` | | `{ ok }`, or 404 `{ error }`; the lens's token stops resolving on its next request |
| `GET /connections` | | `[{ plugin, title, kind, status, last4? }]` |
| `POST /connections/google/start` | | `{ url }` |
| `POST /connections/:plugin/key` | `{ key }` | `{ ok, reason? }` |
| `DELETE /connections/:plugin` | | `{ ok }` |

Errors come back as `{ error }` with 400, 401 (`open the studio from Telegram`,
`initData bad hash|expired|...`) or 403 (`not the owner`). `api()` throws with that text.

Saved widget shape (`packages/widget-spec/src/saved.ts`): `spec` is a widget without
`id`, where any field may be `{"$param": "name"}`; `params` are
`{ name: /^[a-z][a-z0-9_]*$/, type: number|string|boolean, default }`, at most 8. The
backend fills defaults and runs `WidgetSchema` on save, so a saved widget can't fail on
the lens. Saving with an existing `id` updates it and bumps `version`.

## Files

| File | What it does |
| --- | --- |
| `index.html` | Loads Telegram's script, inline styles using Telegram theme variables, nav (Library, Create, Connections), `#app` mount. |
| `src/main.ts` | The shell and the screens that are not Create: `api()` helper, Live, Library, Connections (glasses card, pairing code, services, account line), tab switching, `visibilitychange` refresh after Google sign-in. |
| `src/devices.ts` | Pairing and the device list with no DOM: the code as it is shown, its countdown and what replaces it at expiry, the rows, the revoke confirm. |
| `src/copy.ts` | `why()`: the session (401 / `initdata_*`), the door (`invite_required`), a plain 403, and the retry line — branched on the Worker's `reason`, not its prose. `needsInvite()` is the one test for the door. |
| `src/invites.ts` | The invite half with no DOM: who may mint, the code as shown, its expiry line, the four refusal sentences, and redeeming a typed code. |
| `test/invites.test.ts` | 6 tests: `admin` alone permits minting, the code shown as minted, the four refusals distinct, and the typed code sent unchanged. |
| `test/devices.test.ts` | 11 tests: the code shown grouped with its countdown, the expired state offering a new one, the rows, and revoke behind a confirm. |
| `test/copy.test.ts` | 6 tests: the session, the door and a plain 403 stay three sentences, and the retired wording matches nothing. |
| `src/create.ts` | The Create screen: the draft frame, the phrase chips and their editor, the refine box, the rehearsal's keys and menu, the debug JSON. |
| `src/draft.ts` | Create's logic with no DOM: phrase normalisation and collisions, the fallback table, name limits, the widget's own actions, the rehearsal and the refine call. |
| `test/draft.test.ts` | 27 tests: phrases, collisions, the fallback, the name limit, the widget's own rows, every rehearsal path (gesture, row, confirm, cancel, dry run, action error, closed) and refine keeping the draft on failure. |
| `src/telegram.d.ts` | `window.Telegram` type. |
| `vite.config.ts` | `base: '/studio/'`, dev proxy of `/studio/api` and `/oauth` to `localhost:8787`. |
| `package.json` | `@lod/studio`: `dev` (Vite on :5174), `build`, `typecheck`. |

## Status: what exists and what doesn't

Built and typechecked: Live (mirror, poll lifecycle, empty, reconnecting and stale
states), Library (with a lens thumbnail per card), Create (draft, the drafter's phrases
edited by hand, refine in plain words, a walked-through rehearsal, name, Save), Send to
lens, Delete, Connections (pairing code, paired lenses with revoke behind a confirm,
the signed-in account, minting an invite for the owner's account, Google start, API key
form, Disconnect, refresh on return), and the door (the invite card, and landing in the app
once a code is accepted).
Backend side verified against `wrangler dev` with test values: tampered initData is
refused, saving a bad spec gives 400, Send to lens works.

Not verified: a real launch from Telegram (initData from a real client), Google sign-in
started from inside Telegram on a real phone. Live was verified against `wrangler dev`
with initData signed by a test bot token: a real agent request drove a countdown in,
which the mirror drew and counted down one second per second; a widget taken verbatim
from the deployed Worker rendered band-for-band against the simulator's glasses
framebuffer; empty, reconnecting (Durable Object answering 503 mid-poll) and
stale-session each showed their own note. The deployed `GET /studio/api/current` itself
still needs one open of the studio from Telegram.

### Where the code differs from the design doc

- **Create has no mode control, and should not grow one.** A figure's mode
  (`countdown.mode`: timer, stopwatch, clock) is the drafter's decision from the person's
  own sentence — "time me for twelve minutes" is a timer, "start a stopwatch" a stopwatch,
  "what time is it" a clock — so Create draws the draft in whatever mode it arrived in and
  offers no switch. A control that asks the wearer to classify their own request makes them
  do the drafter's job, and it is one more thing that can disagree with what the widget
  actually does. The playable preview already changes with the mode because it is the
  shared renderer drawing the draft, so there is nothing to add for it.
- Create always saves `params: []`, so "pasta timer 9" style numbers can't fill
  anything. There's no UI for params.
- The saved name defaults to the first clause of the user's own sentence, not the
  draft title; the description saved is the user's prompt text. Phrases are suggested
  from the widget type and the countdown length, and the name is left out of them
  because it already routes to the widget.
- Trigger phrases are chips you switch on or off, not a comma-separated field.
- A failed draft shows the reason and a rephrasing hint and offers no Save at all; the
  backend's "Couldn't build that" placeholder can never be saved.
- No Edit screen; to change a saved widget today you delete and recreate it.
- The revocation copy says a lens stops right away; the Worker enforces it on the next
  request, which is what the design means by "immediately" (there is no push to a lens).
- The invite half was built against LENS-48's routes before they merged, so the studio and
  its copy landed with them: pairing and invites cannot both work on a Worker that has only
  the pairing routes.

## Implementation checklist, in order

1. **Spike: open the studio from Telegram.** Deploy the Worker (repo README, "Deploy to
   Cloudflare"), set the bot's menu button to `<host>/studio/`, open it on the phone.
   Done when: the Library loads (empty list is fine), meaning initData passed the
   backend check. If it fails with `bad hash`, compare `apps/backend/src/telegram.ts`
   with Telegram's current Mini Apps docs ("Validating data received via the Mini App");
   the check was written partly from a summary. 30 minute cap; the fallback is the
   studio as a plain web page with the device token (Track 4 only), which is Jonathan's
   call.
2. **Spike: connect Google from the studio.** Connections, Connect with Google, sign in
   in the phone's browser, come back to Telegram.
   Done when: Gmail and Google Tasks both show connected (one Google row covers both)
   after returning to the studio. If Google refuses the sign-in, the fallback is opening
   the same link in the phone browser directly.
3. **Local dev without Telegram.** Outside Telegram `initData` is empty and every call
   gets 401, so layout work is blind. Add a dev-only override: when
   `import.meta.env.DEV` and `tg.initData` is empty, read signed initData from a `?tma=`
   query param (or `sessionStorage`). Add a script (for example `scripts/dev-initdata.mjs`)
   that signs fields with `TELEGRAM_BOT_TOKEN` and `TELEGRAM_OWNER_ID` from
   `apps/backend/.dev.vars`, using the same algorithm as `signInitData()` in
   `apps/backend/src/telegram.ts`. Never ship the override in a production build.
   Done when: `http://localhost:5174/studio/?tma=...` (or `:8787/studio/`) loads the
   Library against `wrangler dev`.
4. **Game night beat (demo).** Create "game night scorer, 4 players, first to 10 wins",
   save as "game night", Send to lens, then say "game night" to the lens.
   Done when: the saved counter opens on the lens with no model call (fast path), and
   its title shows "(saved)".
5. **Params in Create.** Let the user turn one value of the draft into a param before
   saving, at least the countdown duration and counter labels: replace the value in
   `spec` with `{"$param": "<name>"}` and add `{ name, type, default }` to `params`.
   Coordinate units with the backend: `matchSaved()` puts the request's number in raw,
   and `durationSec` is in seconds, so either the param is seconds or the backend adds a
   scale (see `../backend/design.md`, checklist item on params). Done when: a saved
   "pasta timer" opens at 9:00 for "pasta timer 9".
6. **Library polish.** Show which widgets came from which prompt, a clearer type label,
   and confirm before Delete (`tg.showConfirm`). Use `tg.MainButton` for the primary
   action on Create if it reads better on a phone. Done when it's usable one-handed.
7. **Edit screen (stretch).** Name, triggers, params, items or counters, a dropdown per
   gesture (bindings use `ActionSchema` ops), then `POST /saved` with the existing `id`.
   Keep every field within `LIMITS` in `packages/widget-spec/src/schema.ts`.
8. **Lens-size preview (stretch).** Full 576×288 canvas scaled to the screen, text laid
   out with `@evenrealities/pretext` like `renderPage()` does, and buttons for press,
   double press, swipe up, swipe down that run `applyOp()` locally on the draft.

Cut order if time runs out (from the doc): preview, then Edit, before anything on the lens.

## Run and test locally

From the repo root (Node 22, pnpm 10):

```sh
pnpm install
pnpm --filter @lod/studio typecheck
pnpm --filter @lod/studio build      # to dist/, then copied by the backend build
pnpm dev                             # wrangler dev on :8787 serves /studio/ (built copy)
pnpm --filter @lod/studio dev        # Vite on :5174 with live reload, proxies the API to :8787
```

Real testing needs Telegram, which only opens Mini Apps over HTTPS: deploy with
`pnpm run deploy` and open from the bot. Until item 3 lands, local pages get 401 from
every API call.

## Constraints and gotchas

- **Auth is the initData header, nothing else.** Don't add cookies or sessions. initData
  older than 24 hours is refused, so a studio left open for a day needs reopening.
  Only `TELEGRAM_OWNER_ID` gets in.
- **Never show a stored key.** The API only returns `last4`; keep the key field as
  `type="password"` and clear it after submit.
- **Google sign-in must leave Telegram** (`tg.openLink`), and the result page lives on
  the backend. The studio learns the result by refetching connections on
  `visibilitychange`.
- **Everything the studio saves must fit the lens.** Titles 40 chars, body 600, items 20
  with labels up to 63 bytes, 2 to 4 counters, menu 9 items of 32 UTF-8 bytes (the lens
  adds Close). The backend rejects violations with 400; show its `error` text.
- **Escape everything** rendered from widgets or the API (`esc()` in `main.ts`); widget
  text comes from a model and from email subjects.
- **No framework, no new runtime dependencies** unless they clearly pay for themselves;
  the bundle is served from the Worker. Pin any version you add.
- **Telegram's script** must load from `telegram.org` as its docs say; it isn't an npm
  package. `window.Telegram` is undefined outside Telegram, so keep the `tg?.` guards.
- **Don't change the studio API shapes here alone.** They're defined in
  `apps/backend/src/index.ts`; change both sides together.
- **No secrets in this folder.** It's a public static bundle.
