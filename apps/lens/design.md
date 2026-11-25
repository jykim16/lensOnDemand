# apps/lens: design

This file is for an agent picking up implementation from `apps/lens`. It stands alone,
but the design doc (the Lens on Demand design doc, owned by Jonathan) is the source of
truth. Where this file and the code disagree, the code was written to match the doc and
the difference is called out below. The other two parts have their own design files:
[`../backend/design.md`](../backend/design.md) (which has the full API contract) and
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
- One owner for the hackathon: the lens device token and the Telegram owner id both map
  to the same Durable Object (`OWNER = 'owner'` in `apps/backend/src/env.ts`).
- The backend is the source of truth. The lens applies built-in ops at once for feel,
  then replaces its copy with the backend's answer. Timers are stored as `endsAt` from
  the server clock, and the lens computes time left with a clock offset from `serverNow`.

### Auth and secrets

| Boundary | Mechanism | Code |
| --- | --- | --- |
| Lens to backend | A device token minted by pairing (`POST /api/lens/pair`, no auth, one-time code), then sent as `Authorization: Bearer`; the WebSocket passes it as `?t=`. The legacy `DEVICE_TOKEN` from the QR dev URL still works and maps to the legacy owner | `apps/lens/src/net.ts`, `apps/lens/src/main.ts` (`resetForToken`), `apps/backend/src/index.ts` (`ownerForToken`, `/api/lens/pair`) |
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

The glasses app: an Even Hub SDK 0.0.16 web page that runs inside the Even app's
WebView on the phone and draws on the G2 lens through the SDK bridge. It renders the
backend's current widget, turns gestures into actions, and streams mic audio while the
touchpad is held. It owns no state of record: timers, lists and scores live on the
backend, and the lens resyncs whenever it comes back to the foreground.

It runs three ways from the same code:

- **In the Even app** (glasses or simulator): `EvenDisplay` in `src/display.ts`, picked
  when `window.flutter_inappwebview` shows up within 2 s.
- **Browser preview**: `PreviewDisplay` draws a 576×288 stand-in in the DOM. Enter is a
  press, D a double press, arrow keys swipe, M opens the menu, holding Space asks for
  typed text instead of speech.
- **Typed request page** `dev.html` (`src/dev.ts`): a text box that posts to
  `/api/lens/request`; the result shows on any open lens.

## Integration points

| Other system | Direction | What crosses | Code here | Code there |
| --- | --- | --- | --- | --- |
| Even app + Even Hub SDK (`@evenrealities/even_hub_sdk` 0.0.16) | both, via JS bridge | Down: `createStartUpPageContainer` (first page), `rebuildPageContainer` (widget change, flickers), `textContainerUpgrade` (in-place text, no flicker), `audioControl(on, Glasses)`. Up: `onEvenHubEvent` with `listEvent`, `textEvent`, `sysEvent` (`OsEventTypeList` click, double click, scroll top/bottom, long press, release, foreground enter), `menuItemClickEvent`, `audioEvent.audioPcm` | `src/display.ts` (`EvenDisplay`) | Even app on the phone; `app.json` (package id, permissions) |
| Backend lens API | out: HTTPS | `GET /api/lens/widget`, `POST /api/lens/request {text}`, `POST /api/lens/widgets/:id/action {gesture? menuItemId? selected? confirmed?}`; answers `{ widget, serverNow, needsConfirm? }`. `Authorization: Bearer <device token>` | `src/net.ts` (`api`, `call`) | `apps/backend/src/index.ts`, `device.ts` (`getCurrent`, `request`, `action`) |
| Backend lens WebSocket | both | `wss://<host>/api/lens/ws?t=<token>`. Up: `listen.start`, `listen.end`, `ping` as JSON text; PCM as binary. Down: `state`, `transcript`, `widget`, `error` JSON. Reconnects with backoff 0.5 s to 10 s. | `src/net.ts` (`LensSocket`, `Down`), `src/main.ts` (`onDown`, `startListening`, `stopListening`) | `apps/backend/src/device.ts` (`fetch`, `onSocketMessage`, `broadcast`) |
| Widget spec (`packages/widget-spec`) | import | `Widget`, `Gesture`, `renderPage()` (widget to SDK container objects), `bodyText()`, `hintText()`, `remainingSec()`, `applyOp()`, `IDS` (container ids 1 title, 2 body, 3 hint), `LensPage` | `src/main.ts`, `src/display.ts` | `packages/widget-spec/src/{render,ops,schema}.ts` |
| Backend static hosting | built output | `vite build` to `dist/` (inputs `index.html`, `dev.html`), copied to `apps/backend/public/lens/`, served at `/lens/` (Vite `base: '/lens/'`) | `vite.config.ts` | `scripts/copy-static.mjs`, `apps/backend/wrangler.toml` |
| Studio (through the backend) | indirect | A widget sent from the studio arrives as a `widget` frame on the socket, or on the next foreground refetch | `onDown` | `apps/backend/src/device.ts` (`sendSaved`) |
| Simulator + CLI (`@evenrealities/evenhub-simulator` 0.9.5, `evenhub-cli` 0.2.0) | dev | `pnpm sim` opens the lens URL with an automation API on :9898 (`/api/input`, `/api/screenshot/glasses`, `/api/console`, `/api/ping`); `pnpm qr` makes the sideload QR; `pack` makes the `.ehpk` | none (scripts drive it) | `scripts/sim.mjs`, `scripts/qr.mjs`, `scripts/demo/run.mjs` |

Device token: one key, `lod.token`, with `lod.token.paired` beside it saying where it came
from. A paired token is the answer outright; `?t=` is adopted only while nothing is paired,
so a stale link cannot take a paired lens over (see "Pairing and the token lifecycle").
Backend origin: same origin by default; `?api=` or `VITE_API_BASE` overrides it for a
packed `.ehpk`, whose origin isn't the Worker.

## Files

| File | What it does |
| --- | --- |
| `index.html` | Status line, the pairing form (a phone-side field, hidden once the lens has a token), browser preview box, key help, loads `src/main.ts`. |
| `dev.html`, `src/dev.ts` | Typed request page (the speech-to-text fallback from the doc). |
| `src/main.ts` | App loop: `draw()` (rebuild on structural change, text upgrade otherwise), countdown ticker (500 ms) and the time's-up pulse, `onInput()` (optimistic built-in ops, then the backend action), the selection handoff as an item index, confirm flow, listen start/stop, `onDown()`, `main()`. |
| `src/hints.ts` | The hint band's state channel (`HintChannel`: flash, hold, release), the idle page (title with status, rotating examples), and the mapping from backend state frames to band states. Nothing transient touches the title band. |
| `src/display.ts` | `Display` interface, `EvenDisplay` (SDK bridge, event routing), `PreviewDisplay` (DOM stand-in and keyboard). |
| `src/net.ts` | The stored token and its source, `pair()` (the one route with no credential), the 401 hook, API base, HTTP `api`, `LensSocket` (with `dispose()` for a swap), `Down` type (copy of the backend's). |
| `src/session.ts` | `Session`: everything on glass that belongs to the identity that put it there, `freshSession()`, and `resetForToken()` — the socket, the token and the whole state, in that order. |
| `src/pairing.ts` | The pairing state of home: the constants (Eyes' copy) and the page its anatomy draws. |
| `app.json` | Even Hub manifest: `com.lensondemand.app`, min app 2.2.10, min SDK 0.0.16, `network` whitelist (placeholder host `lens-on-demand.YOUR-SUBDOMAIN.workers.dev`), `g2-microphone`. |
| `vite.config.ts` | `base: '/lens/'`, two inputs, dev proxy of `/api` (including WebSocket) to :8787. |
| `.env.example` | `VITE_API_BASE`, empty in dev. |

## How the lens draws and reacts

- **Layout** (from `renderPage()`): title text (id 1, y 0 to 36, brightness 3), body
  (id 2, y 36 to 252, text or list, `isEventCapture: 1`, brightness 4 for countdowns),
  hint text (id 3, y 252 to 288, brightness 1), menu with the widget's items and
  Close (id 99). Three containers per page, well under the SDK's 12.
- **Draw rule:** a key of id, type, item count, page and menu length decides rebuild
  vs. text upgrade. Lists and checklists always rebuild (see gotchas).
- **Idle:** with no widget, title `lens on demand` with `ready` or `offline` in the
  status slot, one of three example sentences centred in the body and rotating every
  4 s, hint `hold ask`. `main.ts` writes the title and body itself (`paintIdle()`),
  because the renderer's prose path trims and reflows a body and has no status to show.
  The startup page must exist before the glasses mic can open, so `main()` draws it
  first.
- **Countdown:** time left is `endsAt` minus (local now + clock offset), where the
  offset is `serverNow - Date.now()` from the last response. The minutes are a
  greyscale image container (96 px digits, `packages/widget-spec/src/digits.ts`) and
  the seconds and 24-cell rail are text under it; the image is only pushed when the
  minute changes, and the repaint holds until it lands so the two never disagree. A
  timer too long for two digits, or one the glasses will not paint, uses the 27 px
  text timer instead (`PageOptions.digits`, `?digits=text` to force it). At zero the
  page goes back to text and pulses at 1 Hz between brightness 4 and 1 for ten
  seconds, then settles at 4 (`pulseBrightness()`), never to 0, so the digits stay
  readable (G2 has no speaker or haptics).
- **Gestures:** a bound built-in op (not `plugin.call`, `item.open` or `timer.cancel`)
  is applied locally with `applyOp()` and drawn at once; the action is always posted
  and the backend's widget replaces the local one. List selection comes from
  `listEvent.currentSelectItemIndex`, which is a display row: `main.ts` maps it through
  `rowToItem()` to an item index and stores that, so a checklist drawn in windowed
  order still points at the right item. The item index survives a rebuild and goes into
  the page as `widget.selected`, which is how the row stays put when a checklist is
  ticked.
- **Confirm:** when the backend answers `needsConfirm`, the hint names the action
  (`tap again to archive  ·  2× cancel`, from the menu label or the bound tool); the
  next press resends the action that asked with `confirmed: true`, any other gesture
  cancels.
- **States (all in the hint band, never the title):** `● listening` while held,
  `… thinking` until the answer, `… <transcript>` for 3 s when the mic's text arrives,
  `× <reason>` for 4 s at content brightness on errors, `offline  ·  retrying` until
  the socket comes back. A flash wins over a held state, which wins over the widget's
  own hint; a new widget clears both.
- **Voice:** long press sends `listen.start`, turns the mic on and shows `● listening`;
  PCM frames go up while held; release turns the mic off, sends `listen.end` and shows
  `… thinking`. The backend then pushes the transcript and the widget. In the preview,
  release prompts for typed text and posts it instead.
- **Foreground:** `FOREGROUND_ENTER` refetches the current widget.

## Pairing and the token lifecycle

A lens earns its token once, from a code the studio shows (`apps/backend/design.md`,
"Multi-user isolation"). With no token at all, the lens has nothing to launch, so home
becomes the pairing state instead of a blank screen and a console warning.

- **The state** (`src/pairing.ts`) is home's own three bands: the product's name, `not
  paired` in the state slot, `pair this device` over `enter the code in the even app` in
  the body (content over secondary), and `waiting for the phone` in the hint band. It
  binds nothing — not a menu row, not the sidebar, not a widget, not voice — and it
  never advertises hold, which creates nothing here. The words are Eyes' and belong in
  `lens-style.ts`; until they land, `PAIRING` and `PAIRING_FAILURE` hold exactly those
  values so the swap to the import is one line.
- **The field** is on the phone, not the glass: `index.html` carries a form (`#pair`)
  with a text input that strips dashes and spaces as they arrive, so a code pasted whole
  and one typed out are the same string. It is shown only while the lens has no token,
  and focused on arrival, because the first keystroke a wearer types belongs in it. It
  takes an eight-character pair code; a sixteen-character invite code pasted here is kept
  whole and refused by the route as unknown rather than truncated. While a redemption
  runs the button's label is the progress (`pairing…`) and the field is disabled. Each
  refusal puts Eyes' phone line under the field (`That code doesn't exist. Check all
  eight characters.`) and the lens's line in the hint band (`× that code doesn't exist`,
  `× that code was already used`, `× that code expired`): the phone has room for the next
  step and the glass does not.
- **Success** writes the token through `resetForToken` and holds `paired` in the state
  slot for 3 s before the ordinary home with the library.
- **A 401 is not offline** (the two need opposite things from the wearer: a new code,
  not patience). Every route funnels a rejected credential through one handler
  (`onUnauthorized`), and a dropped socket — whose handshake status the browser hides —
  is probed with one authenticated read, so a revocation is noticed whether the fetch or
  the socket saw it first. Either way the glass is cleared to the pairing state with
  `× this device was unpaired`. `offline · retrying` still means only the network.
- **`resetForToken(token)`** (`src/main.ts` → `src/session.ts`) is the one path a token
  changes: it retires the socket, writes the token, replaces every piece of
  identity-bound state wholesale (`Session`: widget, page, selected, row, home, homeKey,
  shownKey, launchedFrom, closedId, pendingConfirm, sidebar, listening, clock, echo,
  ticker), then boots again from the library. Making the state one object is what makes
  the reset complete: a field added later cannot be forgotten by a swap.

## Status: what exists and what doesn't

Built and typechecked; the browser preview path works against `wrangler dev` (the
WebSocket pushes transcripts, state and widgets). Not run: the simulator (needs a
desktop; the build container had no display), real glasses, real mic audio reaching the
backend as 16 kHz PCM.

### Where the code differs from the design doc

- The doc says checklist ticks update in place without a rebuild; the code rebuilds
  list and checklist pages on every draw, because the list container is redrawn from
  `renderPage()`. Check whether SDK 0.0.16 has an in-place list update; if not, accept
  the flicker on a tick.
- The confirm hint names the action, as the design doc's copy asks.
- A failed plugin action arrives as a card from the backend (`failCard()`: "Couldn't
  archive" over the reason), not as a toast, so the list is replaced until the wearer
  double-presses back.
- The doc says exit with `shutDownPageContainer(1)` and notes that `FOREGROUND_EXIT`
  also fires when the menu opens. The code handles neither exit nor shutdown.
- The browser preview mode and `dev.html` are additions, for work without the simulator.

## Implementation checklist, in order

1. **Spike: simulator.** On a desktop: `pnpm dev` in one terminal, `pnpm sim` in
   another. Ask for each type through `dev.html` (countdown, checklist, counter, list,
   reader, text) and press, double press, swipe on each.
   Done when: every type renders inside the three bands without overflow, and each
   gesture does what the render table in the design doc says. Watch the console for
   `createStartUpPageContainer`/`rebuildPageContainer` warnings.
2. **Check event decoding.** `route()` treats a list or text event with no `eventType`
   as a press, because protobuf JSON drops the zero value of `CLICK_EVENT`. Confirm in
   the simulator console that presses, swipes inside a list and swipes on text arrive
   as expected, and that long press and release both arrive (one docs page says long
   press arrives without `eventSource`; we never use the side of the touch).
   Done when: no gesture is lost or doubled.
3. **Spike: mic.** `pnpm sim --aid <mic device>`, hold to talk.
   Done when: the backend receives binary frames between `listen.start` and
   `listen.end`, the transcript shows in the title, and a widget follows. Measure
   release to transcript and write it in your notes. Check that `audioEvent.audioPcm`
   is a `Uint8Array` of s16le samples at 16 kHz. Fallback: the typed request page,
   driven during the video.
4. **Lifecycle.** Handle `FOREGROUND_EXIT` without tearing anything down (it also fires
   when the menu opens), reconnect the socket on `FOREGROUND_ENTER` if it's closed, and
   call `shutDownPageContainer(1)` where the app exits, as the doc says.
   Done when: backgrounding the Even app for a minute mid-countdown and coming back
   shows the right time left, and opening the menu doesn't drop the widget.
5. **Demo beats.** Using `scripts/demo/run.mjs` (and extending it): timer (swipe up adds
   a minute, press pauses, zero flashes), grocery checklist (press ticks, Google shows
   it ticked), Gmail list (press opens a paged reader, swipe pages, menu Archive behind
   a confirm press), scoreboard (swipe up and down score, double press undoes), and
   "game night" from the studio.
   Done when: each beat runs start to finish and screenshots land in `demo-out/`.
6. **Text limits.** The SDK's text caps are unverified (about 1,000 characters at
   create, 2,000 on update). The renderer caps the body at 600 and fits it with
   `fitBody()`; confirm long reader pages and long list labels look right.
7. **Package for real glasses.** Put the deployed host in `app.json`
   (`permissions[0].whitelist`), `pnpm --filter @lod/lens pack`, and `pnpm qr
   https://lens-on-demand.<subdomain>.workers.dev` for sideloading. With a packed app,
   the origin isn't the Worker, so the backend's CORS on `/api/*` must hold.
   Done when: the app opens on the glasses and loads the current widget.
8. **Hardware (if Jonathan has G2).** Swipes inside a list, the zero flash at full
   brightness, mic quality. Temple-side bindings are a hardware-only bonus; never
   depend on them because the simulator doesn't send the side.

Cut order if time runs out (from the doc): hardware testing goes before the reader
widget; the timer, one Google checklist and the Gmail list must survive.

## Run and test locally

From the repo root (Node 22, pnpm 10):

```sh
pnpm install
pnpm token                      # paste DEVICE_TOKEN into apps/backend/.dev.vars
pnpm dev                        # wrangler dev :8787 + Vite :5173
# browser preview:   http://localhost:5173/lens/?t=<DEVICE_TOKEN>
# typed requests:    http://localhost:5173/lens/dev.html?t=<DEVICE_TOKEN>
pnpm sim                        # simulator on the lens URL, automation API :9898
pnpm demo "12-minute pasta timer"
pnpm qr                         # LAN QR for the Even app's developer mode
pnpm --filter @lod/lens typecheck
pnpm --filter @lod/lens pack    # .ehpk at the repo root
```

The phone must reach the laptop for the LAN QR to work. Vite proxies `/api` and the
WebSocket to `wrangler dev`, so the page stays same-origin in dev.

## Constraints and gotchas

- **Canvas:** 576×288 per eye, 16 shades of green, one fixed font with no sizes or
  alignment, 27 px line height. Centre by padding with spaces (`centre()` in
  `render.ts`); measure with `@evenrealities/pretext`, never guess widths.
- **Containers:** 1 to 12 per page, at most 8 text and 4 image, plus lists; exactly one
  container per page has `isEventCapture: 1` (the body).
- **Flicker:** `rebuildPageContainer` flickers; only rebuild on a real widget change.
  Use `textContainerUpgrade` for ticks and status lines.
- **Menu:** up to 10 items, 32 UTF-8 bytes each, fire-and-forget. The renderer adds
  Close as id 99, which the backend treats as back.
- **Long press is voice.** Don't bind it to anything else. The doc notes the menu opens
  with a tap then a long press; check on the simulator that this doesn't start
  listening by mistake.
- **Foreground only.** The WebView is suspended in the background and sockets drop, so
  the backend owns timers and state; the lens just recomputes from `endsAt`.
- **List item labels** are capped at 63 bytes (simulator limit) in the schema.
- **No keys here.** The device token comes from the QR URL; nothing else secret may be
  bundled. `app.json` should only ever hold the public Worker host.
- **The `Down` type is duplicated** in `src/net.ts` and `apps/backend/src/device.ts`.
  Change both together, or move it into `packages/widget-spec`.
- **Images** are greyscale, up to 288 x 144, one byte per pixel, and take about 800 ms
  to paint, so they carry only what changes slowly: the timer's minutes. A rebuild
  clears every image container, so `EvenDisplay.show()` re-pushes each page's images.
