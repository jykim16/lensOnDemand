import { Hono, type Context } from 'hono';
import { cors } from 'hono/cors';
import { z } from 'zod';
import { ActionSchema, GESTURES, ParamSchema } from '@lod/widget-spec';
import { missingSecrets, type AppEnv } from './env.js';
import { timingSafeEqual } from './crypto.js';
import { verifyInitData } from './telegram.js';
import { resultPage } from './result-page.js';
import { LEGACY_OWNER, ownerForTelegram, ownerFromState } from './owner.js';
import { REGISTRY } from './registry.js';
import { auditLimit, fingerprint, type AuditCaller } from './audit.js';

import type { DeviceObject } from './device.js';
import type { DeviceRegistry } from './registry.js';

export { DeviceObject } from './device.js';
export { DeviceRegistry } from './registry.js';

/**
 * Our widget types hold free-form JSON (plugin args), which the generated RPC
 * stub types can't express, so the stub is typed by the class's own methods.
 */
type DeviceApi = Pick<
  DeviceObject,
  | 'getCurrent' | 'request' | 'action' | 'listSaved' | 'saveWidget' | 'deleteSaved' | 'sendSaved' | 'draft'
  | 'home' | 'launchSaved'
  | 'saveCurrent' | 'resetCurrent'
  | 'refine' | 'draftAction'
  | 'listConnections' | 'saveApiKey' | 'disconnect' | 'googleStart' | 'googleCallback' | 'fetch'
  | 'auditLog'
>;

/** The control object's surface: token→owner lookups, pairing codes, and who is registered. */
type RegistryApi = Pick<
  DeviceRegistry,
  'resolveDevice' | 'listDevices' | 'revokeDevice' | 'createPairing' | 'redeemPairing'
  | 'user' | 'mintInvite' | 'redeemInvite' | 'auditLog'
>;

/** Resolved per request from a verified credential, never from a path, body or query. */
type Vars = {
  telegramUserId: number; ownerId: string; admin: boolean; source: 'operator' | 'invite';
  /** Who this request was verified as, for the audit rows its mutations write. */
  caller: AuditCaller;
};
const app = new Hono<{ Bindings: AppEnv; Variables: Vars }>();

/** A person's own object, by owner id: the id is the object's name, so only its owner's
 * credential reaches it. The legacy owner keeps the object the single-owner build wrote. */
const device = (env: AppEnv, ownerId: string) => env.DEVICE.get(env.DEVICE.idFromName(ownerId)) as unknown as DeviceApi;

/** The one control object. It has to be reachable before an owner is known, which is why
 * the token mapping is not inside a per-owner object. */
const registry = (env: AppEnv) => env.CONTROL.get(env.CONTROL.idFromName(REGISTRY)) as unknown as RegistryApi;

// For a packed .ehpk the WebView's origin isn't this host, so the lens API sends CORS headers.
app.use('/api/*', cors({ origin: (o) => o ?? '*', allowHeaders: ['authorization', 'content-type'] }));

app.get('/api/health', (c) =>
  c.json({ ok: true, missingSecrets: missingSecrets(c.env), model: c.env.OPENAI_MODEL, serverNow: Date.now() }),
);

// ---------- lens API: bearer device token ----------
/** The one lens route with no token, because it is how a lens gets one. */
const PAIR_PATH = '/api/lens/pair';

/**
 * The owner a lens token belongs to, with the device row it resolved to. The legacy
 * DEVICE_TOKEN maps to the legacy owner, so the glasses already paired keep working; every
 * other token is a row in the control object, and a revoked row resolves to nothing on the
 * very next request. The device id is what an audit row names for a lens call: it is the
 * identity the token proved, and the token itself is never stored anywhere.
 */
async function ownerForToken(env: AppEnv, token: string): Promise<{ owner: string; device: string } | null> {
  if (!token) return null;
  if (env.DEVICE_TOKEN && timingSafeEqual(token, env.DEVICE_TOKEN)) return { owner: LEGACY_OWNER, device: 'legacy' };
  const row = await registry(env).resolveDevice(token);
  return row ? { owner: row.owner, device: row.id } : null;
}

/** A browser WebSocket can't set headers, so the lens may also pass its token as `?t=`. */
const lensToken = (c: Context<{ Bindings: AppEnv; Variables: Vars }>): string => {
  const header = c.req.header('authorization') ?? '';
  return header.startsWith('Bearer ') ? header.slice(7) : c.req.query('t') ?? '';
};

app.use('/api/lens/*', async (c, next) => {
  if (c.req.path === PAIR_PATH) return next();
  const found = await ownerForToken(c.env, lensToken(c));
  if (!found) return c.json({ error: 'bad device token' }, 401);
  c.set('ownerId', found.owner);
  c.set('caller', {
    who: `device:${found.device}`,
    fingerprint: await fingerprint('device', found.device, found.owner),
  });
  await next();
});

/**
 * Pairing, step two: the lens redeems the studio's one-time code and gets a token of its
 * own. Unauthenticated by necessity — it has no token yet — and the code alone decides
 * the owner, so a lens can only ever be paired to the account whose studio issued it.
 */
const PAIRING_ERRORS = {
  unknown: { status: 404, message: 'that pairing code is not one we issued' },
  used: { status: 409, message: 'that pairing code has already been used' },
  expired: { status: 410, message: 'that pairing code has expired, show a new one in the studio' },
} as const;
app.post(PAIR_PATH, async (c) => {
  const { code } = z.object({ code: z.string().min(1).max(64) }).parse(await c.req.json());
  const r = await registry(c.env).redeemPairing(code);
  if ('error' in r) return c.json({ error: PAIRING_ERRORS[r.error].message, reason: r.error }, PAIRING_ERRORS[r.error].status);
  return c.json({ token: r.token, deviceId: r.device.id, serverNow: Date.now() });
});

app.get('/api/lens/widget', async (c) => c.json(await device(c.env, c.get('ownerId')).getCurrent()));

/**
 * The home page's saved widgets. Its own route rather than a field on
 * /api/lens/widget: the widget poll answers "what is on glass now" and this answers
 * "what can I open", the lens asks for them at different moments, and a single read
 * that mixes them would make every state poll pay for the library. A pure DO read,
 * so the lens can fetch it on entering home and again after its own save.
 */
app.get('/api/lens/home', async (c) => {
  const { widgets, total } = await device(c.env, c.get('ownerId')).home();
  return c.json({ widgets, total, serverNow: Date.now() }, 200, { 'Cache-Control': 'no-store' });
});

/**
 * Launch a saved widget from the home page: the same send the studio does, on the
 * lens's own token, so a wearer can open one without speaking. Same payload as
 * /api/lens/request. A row whose widget is gone answers 404 with a reason rather
 * than a 200 carrying nothing.
 */
app.post('/api/lens/saved/:id/send', async (c) => {
  const r = await device(c.env, c.get('ownerId')).launchSaved(c.req.param('id'));
  if ('missing' in r) {
    return c.json({ error: "that widget isn't in your library any more", reason: 'missing_saved' }, 404);
  }
  return c.json({ widget: r.widget, already: r.already, serverNow: Date.now() });
});

app.post('/api/lens/request', async (c) => {
  const { text } = z.object({ text: z.string().min(1).max(500) }).parse(await c.req.json());
  return c.json({ widget: await device(c.env, c.get('ownerId')).request(text), serverNow: Date.now() });
});

const ActionBody = z.object({
  gesture: z.enum(GESTURES).optional(),
  menuItemId: z.number().int().optional(),
  selected: z.number().int().nonnegative().optional(),
  confirmed: z.boolean().optional(),
  op: ActionSchema.optional(),
  // A row of the widget's sidebar the wearer pressed, addressed from 0. Left unbounded on
  // purpose: an out-of-range row is answered below with the panel's size, which says more
  // than a schema complaint about a minimum.
  sidebarRow: z.number().int().optional(),
});
app.post('/api/lens/widgets/:id/action', async (c) => {
  const body = ActionBody.parse(await c.req.json());
  const r = await device(c.env, c.get('ownerId')).action(c.req.param('id'), body);
  // A menuItemId or a sidebarRow the widget does not have is the caller's mistake, not a
  // server fault, and a silent 200 left the lens with no way to tell.
  if (r.badMenu) return c.json({ error: r.badMenu }, 400);
  if (r.badSidebar) return c.json({ error: r.badSidebar }, 400);
  return c.json({
    widget: r.widget, needsConfirm: r.needsConfirm ?? false, ...(r.peek ? { peek: r.peek } : {}), serverNow: Date.now(),
  });
});

// One socket per lens: PCM frames up, widget updates down. Token is in the URL
// because a browser WebSocket can't set headers.
app.get('/api/lens/ws', (c) => device(c.env, c.get('ownerId')).fetch(c.req.raw));

/**
 * The three lifecycle actions of glasses-interaction.md: the lens applies what it can
 * at once and reconciles here. Save and Reset change stored state, so they are routes
 * with a body the lens shows; Close runs through the ordinary action route as a
 * widget.close op, so the lens's own state machine owns returning to home.
 */
app.post('/api/lens/widget/save', async (c) => {
  const r = await device(c.env, c.get('ownerId')).saveCurrent({
    route: 'POST /api/lens/widget/save', caller: c.get('caller'),
  });
  // 409: the widget is fine, this one cannot be saved. The lens shows r.error as-is.
  if ('reason' in r) return c.json(r, 409);
  return c.json({ ...r, serverNow: Date.now() });
});
app.post('/api/lens/widget/reset', async (c) => c.json({ ...(await device(c.env, c.get('ownerId')).resetCurrent()), serverNow: Date.now() }));

// ---------- studio API: Telegram initData, then the users table ----------
/**
 * The one credential check for the studio. Each failure carries a stable reason so the
 * studio can tell "reload Telegram" from "you need an invite" (the gate's own reason)
 * without matching on prose.
 */
const INITDATA_REASONS: Record<string, string> = {
  'no hash': 'initdata_no_hash',
  'bad hash': 'initdata_bad_hash',
  expired: 'initdata_expired',
  'no user': 'initdata_no_user',
  'bad user': 'initdata_bad_user',
};

app.use('/studio/api/*', async (c, next) => {
  const header = c.req.header('authorization') ?? '';
  if (!header.startsWith('tma ')) return c.json({ error: 'open the studio from Telegram', reason: 'initdata_missing' }, 401);
  const r = await verifyInitData(header.slice(4), c.env.TELEGRAM_BOT_TOKEN);
  if (!r.ok) {
    return c.json({ error: `initData ${r.reason}`, reason: INITDATA_REASONS[r.reason] ?? 'initdata_invalid' }, 401);
  }
  c.set('telegramUserId', r.user.id);
  // Who pressed, for the audit: the account initData proved, and a hash of the facts that
  // proof rested on (auth_date and user id). The initData string itself never goes further.
  c.set('caller', {
    who: `tg:${r.user.id}`,
    fingerprint: await fingerprint('initdata', String(r.authDate), String(r.user.id)),
  });
  await next();
});

/**
 * Redeeming is the one studio route a not-yet-registered account has to reach, so the
 * gate below skips it by path — the same carve-out the lens group uses for /api/lens/pair.
 * It stays under /studio/api so the studio's base URL, CORS and `tma` header are unchanged,
 * and it verifies initData above like every other route. Nothing else is exempt.
 */
const INVITE_REDEEM_PATH = '/studio/api/invite/redeem';

/**
 * The door: one rule, the users table. The owner is in it because TELEGRAM_OWNER_ID seeded
 * a row, and everyone else is in it because a code was redeemed — the request-time check
 * is identical, so there is no bypass to leave on and no order of conditions to get wrong.
 * A 403 here touches no device object.
 */
app.use('/studio/api/*', async (c, next) => {
  if (c.req.path === INVITE_REDEEM_PATH) return next();
  const user = await registry(c.env).user(String(c.get('telegramUserId')));
  if (!user) return c.json({ error: 'invite required', reason: 'invite_required' }, 403);
  c.set('admin', user.admin);
  c.set('source', user.source);
  c.set('ownerId', ownerForTelegram(c.get('telegramUserId'), c.env.TELEGRAM_OWNER_ID));
  await next();
});

app.get('/studio/api/me', (c) => c.json({
  userId: c.get('telegramUserId'),
  owner: c.get('ownerId'),
  admin: c.get('admin'),
  source: c.get('source'),
}));

/**
 * Minting is the admin row's, and only the admin row's: TELEGRAM_OWNER_ID is seeded with
 * `admin` and every other row is written with `admin` false. One code per call:
 * a queue of judges is a handful of taps, and a batch route would need a count, a cap and
 * a list response to save those taps — the small route is worth more than the typing.
 */
app.post('/studio/api/invites', async (c) => {
  const r = await registry(c.env).mintInvite(String(c.get('telegramUserId')));
  if ('error' in r) return c.json({ error: 'only the owner can mint invite codes', reason: 'not_admin' }, 403);
  return c.json({ code: r.code, expiresAt: r.expiresAt });
});

/**
 * Registration, from the account's side: verified initData plus the code, and the code
 * plus the initData id is the whole state change. Invite failures use `invite_*` reasons
 * and their own copy, so a screen showing an invite box never shows a pairing code's
 * "unknown|used|expired" line, and vice versa.
 */
const INVITE_ERRORS = {
  invite_unknown: { status: 404, message: 'that invite code is not one we issued' },
  invite_used: { status: 409, message: 'that invite code has already been used' },
  invite_expired: { status: 410, message: 'that invite code has expired, ask for a new one' },
  invite_rate_limited: { status: 429, message: 'too many wrong invite codes, try again in a few minutes' },
} as const;
app.post(INVITE_REDEEM_PATH, async (c) => {
  const { code } = z.object({ code: z.string().min(1).max(64) }).parse(await c.req.json());
  const r = await registry(c.env).redeemInvite(String(c.get('telegramUserId')), code);
  if ('error' in r) {
    const e = INVITE_ERRORS[r.error];
    const headers = r.retryAfterMs ? { 'Retry-After': String(Math.ceil(r.retryAfterMs / 1000)) } : undefined;
    return c.json({ error: e.message, reason: r.error, ...(r.retryAfterMs ? { retryAfterMs: r.retryAfterMs } : {}) }, e.status, headers);
  }
  return c.json({ userId: c.get('telegramUserId'), registered: true, alreadyRegistered: r.alreadyRegistered });
});

/**
 * The studio's live mirror polls this about once a second, so it is a pure read of
 * the DO's current widget, in the same shape the lens gets from /api/lens/widget.
 */
app.get('/studio/api/current', async (c) => {
  const headers = { 'Cache-Control': 'no-store' };
  try {
    return c.json(await device(c.env, c.get('ownerId')).getCurrent(), 200, headers);
  } catch (e) {
    // 503, not 500: the DO being slow or unreachable is transient, and the studio
    // keeps its last frame and polls again instead of showing a server fault.
    console.error('getCurrent failed', e);
    return c.json({ error: 'device unavailable' }, 503, headers);
  }
});

app.get('/studio/api/saved', async (c) => c.json(await device(c.env, c.get('ownerId')).listSaved()));

const SaveBody = z.object({
  id: z.string().optional(),
  name: z.string().min(1).max(40),
  triggers: z.array(z.string().min(1)).max(10),
  description: z.string().max(200),
  params: z.array(ParamSchema).max(8),
  spec: z.record(z.string(), z.unknown()),
});
app.post('/studio/api/saved', async (c) => {
  const body = SaveBody.parse(await c.req.json());
  try {
    return c.json(await device(c.env, c.get('ownerId')).saveWidget(body, {
      route: 'POST /studio/api/saved', caller: c.get('caller'),
    }));
  } catch (e) {
    return c.json({ error: e instanceof Error ? e.message : String(e) }, 400);
  }
});
app.delete('/studio/api/saved/:id', async (c) => {
  await device(c.env, c.get('ownerId')).deleteSaved(c.req.param('id'), {
    route: 'DELETE /studio/api/saved/:id', caller: c.get('caller'),
  });
  return c.json({ ok: true });
});
app.post('/studio/api/saved/:id/send', async (c) => c.json({ widget: await device(c.env, c.get('ownerId')).sendSaved(c.req.param('id')) }));

/**
 * What happened to this owner's library and lenses: the newest audited saves, deletes and
 * device revocations, newest first. Read-only, behind the same two gates as every other
 * studio route, so "when did my library lose that entry" is answerable without a deploy.
 * The library's rows live in the owner's object and the revocations in the control object,
 * so both are read and merged, each already narrowed to this owner.
 */
app.get('/studio/api/audit', async (c) => {
  const limit = auditLimit(c.req.query('limit'));
  const owner = c.get('ownerId');
  const [library, control] = await Promise.all([
    device(c.env, owner).auditLog(limit),
    registry(c.env).auditLog(owner, limit),
  ]);
  const rows = [...library, ...control].sort((a, b) => b.at - a.at).slice(0, limit);
  return c.json({ rows }, 200, { 'Cache-Control': 'no-store' });
});

app.post('/studio/api/draft', async (c) => {
  const { description } = z.object({ description: z.string().min(1).max(2000) }).parse(await c.req.json());
  return c.json(await device(c.env, c.get('ownerId')).draft(description));
});

/**
 * The studio's refine box: the draft it holds (unsaved edits included, which is why
 * the widget travels in the body and not an id) plus one plain-language instruction.
 * Nothing is stored, so an abandoned refinement costs the draft nothing.
 */
const RefineBody = z.object({
  widget: z.record(z.string(), z.unknown()),
  instruction: z.string().min(1).max(500),
});
app.post('/studio/api/draft/refine', async (c) => {
  const body = RefineBody.parse(await c.req.json());
  const r = await device(c.env, c.get('ownerId')).refine(body.widget, body.instruction);
  // The widget only fails to come back when the caller's own draft was not a widget.
  if (!r.widget) return c.json({ error: r.error ?? 'bad request' }, 400);
  return c.json(r);
});

/**
 * The studio's test buttons: one action against the draft it holds, resolved and
 * applied by the DeviceObject's own code, with nothing written and nothing sent to
 * the lens. A plugin.call is a dry run unless the body says dryRun: false.
 */
const DraftActionBody = z.object({
  widget: z.record(z.string(), z.unknown()),
  gesture: z.enum(GESTURES).optional(),
  menuItemId: z.number().int().optional(),
  selected: z.number().int().nonnegative().optional(),
  confirmed: z.boolean().optional(),
  // The same escape hatch the lens route has: an op it resolved itself, such as a
  // countdown number said aloud, tested here without the widget being on the glasses.
  op: ActionSchema.optional(),
  dryRun: z.boolean().optional(),
});
app.post('/studio/api/draft/action', async (c) => {
  const body = DraftActionBody.parse(await c.req.json());
  const r = await device(c.env, c.get('ownerId')).draftAction(body.widget, body);
  if (r.badMenu) return c.json({ error: r.badMenu }, 400);
  if (!r.widget) return c.json({ error: r.error ?? 'bad request' }, 400);
  return c.json(r);
});

/**
 * Pairing, step one: a one-time code bound to the Telegram account that asked for it,
 * for the lens to redeem at POST /api/lens/pair. Five minutes, single use.
 */
app.post('/studio/api/devices/pairing', async (c) => c.json(await registry(c.env).createPairing(c.get('ownerId'))));

/** The lenses this owner has paired and not revoked. A token is never returned again. */
app.get('/studio/api/devices', async (c) => c.json(await registry(c.env).listDevices(c.get('ownerId'))));

/** Kill a lens now: the token it holds stops resolving before the next request. */
app.delete('/studio/api/devices/:id', async (c) =>
  (await registry(c.env).revokeDevice(c.get('ownerId'), c.req.param('id'), {
    route: 'DELETE /studio/api/devices/:id', caller: c.get('caller'),
  }))
    ? c.json({ ok: true })
    : c.json({ error: 'no such device' }, 404));

app.get('/studio/api/connections', async (c) => c.json(await device(c.env, c.get('ownerId')).listConnections()));
app.post('/studio/api/connections/google/start', async (c) =>
  c.json({ url: await device(c.env, c.get('ownerId')).googleStart(c.get('ownerId')) }));
app.post('/studio/api/connections/:plugin/key', async (c) => {
  const { key } = z.object({ key: z.string().min(8).max(500) }).parse(await c.req.json());
  return c.json(await device(c.env, c.get('ownerId')).saveApiKey(c.req.param('plugin'), key));
});
app.delete('/studio/api/connections/:plugin', async (c) => {
  await device(c.env, c.get('ownerId')).disconnect(c.req.param('plugin'));
  return c.json({ ok: true });
});

// ---------- Google OAuth callback (opened in the phone's browser) ----------
app.get('/oauth/google/callback', async (c) => {
  const state = c.req.query('state');
  const code = c.req.query('code');
  if (!state || !code) return c.html(resultPage(false, 'Google sign-in was cancelled, so nothing was connected.'), 400);
  // This request carries no credential, only what Google hands back. The state names the
  // owner that started the link, and that owner's object is the only one holding the row
  // that can redeem it, so a state minted for one person cannot connect another's Gmail.
  const ownerId = ownerFromState(state);
  if (!ownerId) return c.html(resultPage(false, "That sign-in link isn't one this server issued."), 400);
  const r = await device(c.env, ownerId).googleCallback(ownerId, state, code);
  if (r.ok) return c.html(resultPage(true, 'Google is connected, so Gmail and Tasks now work on your glasses.'));
  return c.html(resultPage(false, `Couldn't connect Google: ${r.reason}.`), 400);
});

app.onError((err, c) => {
  if (err instanceof z.ZodError) return c.json({ error: 'bad request', issues: err.issues }, 400);
  // A ZodError raised inside the Durable Object crosses RPC as a plain Error, so
  // instanceof no longer sees it: match the name too, and answer 400 rather than 500.
  if (err.name === 'ZodError') return c.json({ error: 'bad request' }, 400);
  console.error(err);
  return c.json({ error: 'server error' }, 500);
});

// Everything else (/, /lens/*, /studio/*) is a static asset.
app.all('*', (c) => c.env.ASSETS.fetch(c.req.raw));

export default app;
