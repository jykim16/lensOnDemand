import { DurableObject } from 'cloudflare:workers';
import {
  applyOp, connectLabel, fillParams, fallbackWidget, LIMITS, matchSaved, normalize, paginate, peekWidget, SAVE_REFUSAL,
  SavedWidgetSchema, WidgetSchema, withDefaults, withSelection, withSidebarSelect, withStart, DATA_RESULT,
  type Item, type SavedWidget, type SaveRefusal, type Widget,
} from '@lod/widget-spec';
import { PluginHttpError, type LensHint, type PluginManifest, type ToolContext } from '@lod/plugin-kit';
import type { AppEnv } from './env.js';
import { draftWithRetries, refineWidget, requestWidget, showable } from './agent.js';
import { PLUGINS, bindSelected, findTool } from './plugins.js';
import {
  expired, loading, ready, refreshing, stale, withRefreshRow,
} from './data.js';
import {
  CONFIRM_TTL_MS, failureTitle, matchConfirm, needsSelectedRef, resolveAction, resolveItemOpen, resolveSidebarRow,
  type ActionInput, type LifecycleOp, type PendingConfirm,
} from './actions.js';
import { open, randomToken, seal } from './crypto.js';
import {
  createAuditTable, NO_CALLER, readAudit, recordAudit,
  type AuditAction, type AuditRow, type AuditSource,
} from './audit.js';
import { LEGACY_OWNER, encodeOwnerState } from './owner.js';
import { exchangeCode, refreshAccess, revoke, startLink } from './google.js';
import { audioPipe, openDeepgram, type SttSession } from './deepgram.js';

/**
 * One Durable Object per pair of glasses (one owner for the hackathon). It holds
 * the lens WebSocket, the Deepgram stream, the agent run, the current widget and
 * its back stack, the saved library and plugin connections, all in its SQLite.
 */

export type ConnectionStatus = {
  plugin: string; title: string; kind: 'oauth' | 'apiKey';
  status: 'connected' | 'not_connected' | 'needs_reconnecting'; last4?: string;
};

/**
 * The studio's authoring replies. All three of them carry a widget in the shape
 * POST /studio/api/draft returns, so the studio re-renders a draft it refined or
 * pressed through one path.
 */
export type RefineReply = {
  /** The revised draft, or the caller's own draft when the pass failed. */
  widget?: Widget;
  /** Suggested say-phrases for the revised draft; [] when the model offered none. */
  triggers?: string[];
  /** One sentence about what changed, when the model gave a usable one. */
  description?: string | null;
  error?: string;
};

export type DraftActionInput = ActionInput & { dryRun?: boolean };

/**
 * What a press from the lens answers. A menu id or a sidebar row the widget does not have
 * is the caller's mistake and get their own field, which the route turns into a 400; a
 * peek carries the prose a sidebar row opened, without anything having been stored.
 */
export type ActionReply = {
  widget: Widget | null;
  /** The action asks for a confirming press; nothing was run. */
  needsConfirm?: boolean;
  /** The menuItemId names no row on this widget: the route turns this into a 400. */
  badMenu?: string;
  /** The sidebarRow names no row of this widget's panel: the route turns this into a 400. */
  badSidebar?: string;
  /** The prose a sidebar peek row opened, and the region the lens draws it in. */
  peek?: { widget: Widget; region: 'sidebar' | 'body' };
};

export type DraftActionReply = {
  /** The draft after the action. null only when the caller's widget was not a widget. */
  widget: Widget | null;
  /** The action asks for a confirming press; nothing was run. */
  needsConfirm?: boolean;
  /** A plugin call was resolved and not performed. */
  dryRun?: boolean;
  /** The action closes the widget on the glasses; the draft is unchanged. */
  closed?: boolean;
  /** The action is the menu's Save row, which only the glasses can do; nothing was stored. */
  wouldSave?: boolean;
  /** The plugin call the action resolved to, whether or not it ran. */
  wouldCall?: WouldCall;
  /** Why the action could not run: an unknown tool, nothing selected, a call that failed. */
  error?: string;
  /** The menu id names no item on the draft; the route turns this into a 400. */
  badMenu?: string;
};

/** The plugin call an action resolves to, before anything runs. */
type WouldCall = { plugin: string; tool: string; args: Record<string, unknown>; destructive?: boolean; issue?: string };

/** The first thing wrong with the arguments a write would get, in words the studio can show. */
function argIssue(e: { issues: readonly { path: readonly PropertyKey[]; message: string }[] }): string {
  const issue = e.issues[0];
  return issue ? `${issue.path.join('.') || 'args'} ${issue.message}` : 'bad arguments';
}

/** The first thing wrong with a widget the studio sent, in words it can show. */
function invalidWidget(e: { issues: readonly { path: readonly PropertyKey[]; message: string }[] }): string {
  const issue = e.issues[0];
  return `that widget isn't valid: ${issue ? `${issue.path.join('.') || 'widget'} ${issue.message}` : 'no detail'}`;
}

type Down =
  | { type: 'state'; text: string }
  | { type: 'transcript'; text: string }
  | { type: 'widget'; widget: Widget | null; serverNow: number }
  | { type: 'error'; message: string };

/** Why Save refused: the code the lens maps to its own line (SAVE_REFUSAL), and that line. */
export type LifecycleRefusal = { error: string; reason: SaveRefusal };

const authKey = (m: PluginManifest) => (m.auth.kind === 'oauth' ? m.auth.provider : m.name);

/** One line the wearer can read: a plugin's own message, not a stack or a JSON body dump. */
const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e)).replace(/\s+/g, ' ').trim().slice(0, LIMITS.bodyChars);

/**
 * How long a second press of the same saved row counts as the same launch. The lens
 * fires its POST when the row is pressed, so an impatient press or a retried request
 * can arrive twice; inside this window the second one is answered with the widget the
 * first one opened rather than a twin of it.
 */
export const LAUNCH_WINDOW_MS = 3_000;

/** Saved rows the home page offers: as many as a lens item list can draw. */
export const HOME_ROWS_MAX = LIMITS.items;

export class DeviceObject extends DurableObject<AppEnv> {
  private sql: SqlStorage;
  /** This object's own name: the owner id the Worker resolved from a verified credential. */
  private readonly owner: string;
  private sockets = new Set<WebSocket>();
  private stt: SttSession | null = null;
  private audio = audioPipe();
  private requestSeq = 0;
  private accessCache = new Map<string, { token: string; until: number }>();

  constructor(ctx: DurableObjectState, env: AppEnv) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.owner = (ctx as unknown as { id?: { name?: string } }).id?.name ?? LEGACY_OWNER;
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS widgets (id TEXT PRIMARY KEY, json TEXT NOT NULL, created INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS saved_widgets (
        id TEXT PRIMARY KEY, owner TEXT NOT NULL, name TEXT NOT NULL, triggers TEXT NOT NULL,
        description TEXT NOT NULL, params TEXT NOT NULL, spec TEXT NOT NULL, version INTEGER NOT NULL,
        created INTEGER NOT NULL, updated INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS connections (
        key TEXT PRIMARY KEY, kind TEXT NOT NULL, scopes TEXT NOT NULL, secret TEXT NOT NULL,
        status TEXT NOT NULL, last_ok INTEGER, updated INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS oauth_states (
        state TEXT PRIMARY KEY, owner TEXT NOT NULL, verifier TEXT NOT NULL, expires INTEGER NOT NULL);
    `);
    // Launching from the home page records when a saved widget was last used, which the
    // library orders on. Rows written before this column existed have no use time, and
    // ordering falls back to when they were saved.
    const hasUsed = this.sql.exec<{ n: number }>(
      "SELECT COUNT(*) AS n FROM pragma_table_info('saved_widgets') WHERE name = 'last_used'",
    ).toArray()[0]?.n;
    if (!hasUsed) this.sql.exec('ALTER TABLE saved_widgets ADD COLUMN last_used INTEGER');
    // Every link started before multi-user was the single owner's, so a state already
    // in flight keeps redeeming into this object instead of being stranded by the column.
    const hasStateOwner = this.sql.exec<{ n: number }>(
      "SELECT COUNT(*) AS n FROM pragma_table_info('oauth_states') WHERE name = 'owner'",
    ).toArray()[0]?.n;
    if (!hasStateOwner) {
      this.sql.exec(`ALTER TABLE oauth_states ADD COLUMN owner TEXT NOT NULL DEFAULT '${LEGACY_OWNER}'`);
    }
    createAuditTable(this.sql);
  }

  /** A library mutation, recorded beside the library it describes before it is applied. */
  private audit(action: AuditAction, target: string, name: string, source: AuditSource) {
    recordAudit(this.sql, {
      action, target, name, owner: this.owner, route: source.route,
      who: source.caller.who, fingerprint: source.caller.fingerprint,
    });
  }

  // ---------- small storage helpers ----------
  private kvGet<T>(k: string): T | null {
    const row = this.sql.exec<{ v: string }>('SELECT v FROM kv WHERE k = ?', k).toArray()[0];
    return row ? (JSON.parse(row.v) as T) : null;
  }
  private kvSet(k: string, v: unknown) {
    this.sql.exec('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v', k, JSON.stringify(v));
  }
  private kvDelete(k: string) {
    this.sql.exec('DELETE FROM kv WHERE k = ?', k);
  }
  private newId = () => crypto.randomUUID().slice(0, 8);

  private current(): Widget | null {
    return this.kvGet<Widget>('current');
  }
  private setCurrent(w: Widget | null, opts: { push?: boolean } = {}) {
    const prev = this.current();
    if (opts.push && prev) this.kvSet('stack', [...(this.kvGet<Widget[]>('stack') ?? []), prev].slice(-10));
    // A constructed widget already carries the creation snapshot Reset restores; one
    // stored or sent without it (legacy, or an older client) is given one as it opens,
    // and a widget that already has one keeps it (withStart).
    w = w ? this.openable(withStart(w)) : null;
    this.rememberPosition(w);
    if (w) this.sql.exec('INSERT OR REPLACE INTO widgets (id, json, created) VALUES (?, ?, ?)', w.id, JSON.stringify(w), Date.now());
    this.kvSet('current', w);
    this.broadcast({ type: 'widget', widget: w, serverNow: Date.now() });
    return w;
  }
  /**
   * Reading positions, by library id: prose resumes where the wearer left it.
   *
   * The position is session state and not part of the definition — `saveCurrent` keeps
   * the page out of the stored spec, so a saved widget still opens at its own start —
   * and closing throws away the widget that carried it. The one place it survives a
   * close is here, beside the library: `setCurrent` records the page of every reader
   * that came from a library row, and `openSaved` puts it back when that row opens again
   * (widget-types.md §4.5: "reading position remembered per widget and restored on
   * return").
   */
  private positions(): Record<string, number> {
    return this.kvGet<Record<string, number>>('positions') ?? {};
  }

  private rememberPosition(w: Widget | null) {
    const from = w?.savedFrom;
    if (!from || w.type !== 'reader') return;
    const page = Math.max(0, w.page ?? 0);
    const positions = this.positions();
    if (positions[from] === page) return;
    this.kvSet('positions', { ...positions, [from]: page });
  }

  private back(): Widget | null {
    const stack = this.kvGet<Widget[]>('stack') ?? [];
    const prev = stack.pop() ?? null;
    this.kvSet('stack', stack);
    return this.setCurrent(prev);
  }

  // ---------- lens API (called over RPC from the Worker) ----------
  async getCurrent() {
    const w = this.current();
    // A widget stored before the creation snapshot existed gets one the first time it
    // opens, so a legacy widget is resettable instead of being an exception.
    const opened = w && !w.start ? this.setCurrent(w) : w;
    // The lens asks what is on glass when the wearer raises it: the moment a widget with
    // a cadence is found past it, the rows are dated instead of drawn as live.
    const aged = opened ? expired(opened) : null;
    return { widget: aged ? this.setCurrent(aged) : opened, serverNow: Date.now() };
  }

  /** A request from the lens transcript or the typed box: fast path first, then the agent. */
  async request(text: string): Promise<Widget> {
    // A spoken request can overlap the one before it (a failed turn the wearer talks
    // over): only the newest request owns the screen, so a late failure can't replace
    // a newer answer with a card about an older request.
    const seq = ++this.requestSeq;
    this.broadcast({ type: 'transcript', text });
    let widget: Widget;
    try {
      const library = this.listSaved();
      const hit = matchSaved(text, library);
      if (hit) widget = withDefaults(fillParams(hit.saved, this.newId(), hit.params));
      else {
        this.broadcast({ type: 'state', text: 'thinking...' });
        // The board is rough on the demo build's sentence: about one pass in five fails
        // outright and the next one works. The wearer sees the retry as a slightly
        // longer "thinking...", never as an error about a request that was fine.
        const r = await draftWithRetries(
          'lens',
          text,
          async () => requestWidget(text, await this.agentDeps('lens', library), this.newId),
          { superseded: () => seq !== this.requestSeq },
        );
        widget = r.widget;
      }
    } catch (e) {
      console.warn('request failed:', e);
      widget = fallbackWidget(this.newId(), text);
    }
    if (seq !== this.requestSeq) return this.current() ?? widget;
    return this.load(this.setCurrent(this.arrive(this.stamp(widget)))!);
  }

  /**
   * A widget is about to go on glass. One that reads from a source is in one of two
   * places: the agent already ran the tool in this turn, so the rows it carries are as of
   * now and it is `ready`; or it came from a definition the fetch still has to fill, and
   * it goes up on its start-state rows while that fetch runs (`load`).
   */
  private arrive(w: Widget): Widget {
    if (!w.source) return w;
    const hint = this.hintFor(w)?.hint;
    // A source with no lens hint has no rows to fetch: the deadline or the text came with
    // the definition, so the widget is current as of now and its cadence runs from there.
    if (!hint) return withRefreshRow(ready(w));
    // The cadence travels on the widget rather than in a timer: nothing polls, and a
    // source that declares none is re-read only when the wearer asks.
    const sourced = hint.ttlSec ? { ...w, source: { ...w.source, ttlSec: hint.ttlSec } } : w;
    return loading(sourced);
  }

  /**
   * Fetch the rows a widget went up on its start state for. Nothing happens when the
   * widget is not waiting on a fetch, so this is safe to call on any opening path.
   */
  private async load(w: Widget): Promise<Widget> {
    return w.dataState?.state === 'loading' && this.hintFor(w) ? this.fetchRows(w, true) : w;
  }

  /**
   * A press, swipe or menu pick from the lens, or a press on one of the widget's sidebar
   * rows (`input.sidebarRow`). `badMenu` and `badSidebar` mean the id or row names nothing
   * on this widget; the route turns each into a 400.
   */
  async action(
    widgetId: string,
    input: ActionInput,
  ): Promise<ActionReply> {
    let w = this.current();
    if (!w || w.id !== widgetId) {
      // A confirming press answers the prompt that was sent, not the widget the lens
      // happens to hold: the id can drift in the confirm round trip (a rebuilt object,
      // a refresh, a widget sent from the studio), and dropping the press left the
      // wearer pressing confirm at nothing.
      const pending = matchConfirm(this.kvGet<PendingConfirm>('confirm'), widgetId, input.confirmed === true);
      if (pending) {
        this.kvDelete('confirm');
        return { widget: await this.runPluginCall(pending.plugin, pending.tool, pending.args, w) };
      }
      if (w) console.warn(`widget ${w.id}: ignoring action for stale widget id ${widgetId}`);
      return { widget: w };
    }
    // Rows that have outlived their source's cadence are dated before the press acts on
    // them, so this answer never comes back looking live. A press is not a refresh.
    const aged = expired(w);
    if (aged) w = this.setCurrent(aged)!;
    if (input.selected != null) w = withSelection(w, input.selected);

    // A sidebar row is resolved by the panel's own contract, not by the gesture map: the
    // row the wearer pressed decides whether this is a field to point, prose to open or an
    // action to run, and an action row then takes the same path a bound gesture does.
    const resolved = input.sidebarRow != null ? resolveSidebarRow(w, input.sidebarRow) : resolveAction(w, input);
    if (resolved.kind === 'bad') {
      return input.sidebarRow != null ? { widget: w, badSidebar: resolved.message } : { widget: w, badMenu: resolved.message };
    }
    if (resolved.kind === 'none') return { widget: w };
    if (resolved.kind === 'select') {
      // Session state, stored like any other change and pushed like one: the lens holds it
      // through the next payload because the widget it reads carries it. Reset puts it back.
      return { widget: this.setCurrent(withSidebarSelect(w, resolved.field, resolved.value)) };
    }
    if (resolved.kind === 'peek') {
      // The prose is drawn for this press and nothing is stored: the peek is the panel's
      // own moment, not a field of the widget. The stored `peek` field stays the lens's,
      // set and cleared by `view.open` and `view.close` when it presses inside the panel.
      return { widget: w, peek: { widget: peekWidget(w, resolved.open), region: resolved.region } };
    }
    if (resolved.kind === 'lifecycle') return { widget: this.lifecycle(resolved.op) };
    const action = resolved.action;

    // A card that carries its own prose answers a press the way a panel row does (§4.7): the
    // prose goes in the region the card asked for, and the reply carries it, so the panel draws
    // from the server's answer rather than from a state the press left behind. Nothing is stored
    // for the panel — a stored peek is the screen on glass, and the next press would turn its
    // page instead of reading the card the wearer moved to. A card that asked for the page keeps
    // the child view ops records, because that prose is what the page returns to.
    const itemOpen = resolveItemOpen(w, action);
    if (itemOpen) {
      const next = applyOp(w, action).widget!;
      // The prose is the press's own moment, like a row's: the peek is not kept as state, so the
      // next press on a card is still the card's and not a page turn of the peek left behind.
      // What the press did move — the border, or the child the page returns to — is state.
      if (itemOpen.region === 'sidebar') delete next.peek;
      return { widget: this.setCurrent(next), peek: { widget: peekWidget(w, itemOpen.open), region: itemOpen.region } };
    }

    switch (action.op) {
      case 'plugin.connect':
        return { widget: await this.openConnection(w, action.plugin) };
      case 'data.refresh':
        return { widget: await this.refresh(w) };
      case 'item.open':
        return { widget: await this.openItem(w) };
      case 'item.toggle': {
        const next = applyOp(w, action).widget!;
        this.setCurrent(next);
        await this.writeBackToggle(next);
        return { widget: this.current() };
      }
      case 'plugin.call': {
        const found = findTool(action.plugin, action.tool);
        if (!found) {
          console.warn(`widget ${w.id}: action names ${JSON.stringify([action.plugin, action.tool])}, which no plugin provides`);
          return { widget: this.failCard(failureTitle('do that'), 'that action is not available') };
        }
        if (found.tool.name !== action.tool || found.manifest.name !== action.plugin) {
          console.warn(`widget ${w.id}: action names ${action.plugin}.${action.tool}, resolved to ${found.manifest.name}.${found.tool.name}`);
        }
        const ref = w.items?.[w.selected ?? 0]?.ref;
        if (needsSelectedRef(action.args) && ref == null) {
          // Nothing is selected (an emptied list, say): calling the tool would hand it
          // undefined and blow up on its own input schema, which the lens read as a 500.
          console.warn(`widget ${w.id}: action ${found.manifest.name}.${found.tool.name} needs a selected item, and this widget has none`);
          return { widget: this.failCard(failureTitle(found.tool.name), 'nothing is selected on this widget') };
        }
        const args = bindSelected(action.args, ref);
        if ((action.confirm || found.tool.destructive) && !input.confirmed) {
          this.kvSet('confirm', {
            widgetId: w.id, plugin: found.manifest.name, tool: found.tool.name, args,
            expires: Date.now() + CONFIRM_TTL_MS,
          } satisfies PendingConfirm);
          return { widget: w, needsConfirm: true };
        }
        this.kvDelete('confirm');
        return { widget: await this.runPluginCall(found.manifest.name, found.tool.name, args, w) };
      }
      default: {
        const r = applyOp(w, action);
        return { widget: r.closed ? this.back() : this.setCurrent(r.widget) };
      }
    }
  }

  /**
   * The three lifecycle rows (glasses-interaction.md §3). Close returns to the home
   * page: the current widget is cleared and the stack with it, because exactly one UI
   * is loaded and there is no second page to go back to. Save and Reset have their own
   * routes (saveCurrent, resetCurrent), which the lens reconciles against; a row that
   * reaches this one still does what its op says, so the menu, the voice matcher and
   * the routes cannot disagree about what a row means.
   */
  private lifecycle(op: LifecycleOp): Widget | null {
    if (op === 'widget.close') {
      this.kvSet('stack', []);
      return this.setCurrent(null);
    }
    const w = this.current();
    return w ? this.setCurrent(applyOp(w, { op }).widget) : null;
  }

  // ---------- studio API ----------
  /**
   * The library, most recently saved or used first: the order both the studio's list
   * and the lens's home page show. Two widgets with the same time fall back to their
   * ids, so the order never wobbles between two reads.
   */
  listSaved(): SavedWidget[] {
    return this.sql.exec<Record<string, string | number>>(
      'SELECT * FROM saved_widgets ORDER BY max(updated, COALESCE(last_used, 0)) DESC, id ASC',
    ).toArray().map((r) =>
      SavedWidgetSchema.parse({
        id: r.id, name: r.name, triggers: JSON.parse(String(r.triggers)), description: r.description,
        params: JSON.parse(String(r.params)), spec: JSON.parse(String(r.spec)), version: r.version,
      }),
    );
  }

  /**
   * The library entry a save under this title belongs to: the entry the widget came
   * from, else the entry already saved under that title. Title matching uses
   * `normalize`, the same comparison the home page's voice matcher uses on a
   * transcript, so a name that lands on the existing entry at save time is a name
   * that can be spoken back to reopen it. If the two comparisons ever diverged, a
   * wearer could save a widget one way and never manage to call it by the other.
   */
  private entryFor(name: string, savedFrom?: string): SavedWidget | undefined {
    const library = this.listSaved();
    const from = savedFrom ? library.find((s) => s.id === savedFrom) : undefined;
    return from ?? library.find((s) => normalize(s.name) === normalize(name));
  }

  /**
   * The home page's launchable rows, in the library's own order. A pure read of two
   * columns: no model call, no writes, so the lens can fetch it every time it lands
   * on home. An empty library is an empty list, not an error — home is then just home.
   */
  home(): { widgets: { id: string; name: string }[]; total: number } {
    const rows = this.sql.exec<{ id: string; name: string }>(
      'SELECT id, name FROM saved_widgets ORDER BY max(updated, COALESCE(last_used, 0)) DESC, id ASC',
    ).toArray();
    return { widgets: rows.slice(0, HOME_ROWS_MAX).map((r) => ({ id: r.id, name: r.name })), total: rows.length };
  }

  /**
   * The newest audited mutations, newest first: what the studio's audit route answers. A
   * pure read, so asking what happened to a library changes nothing about it.
   */
  auditLog(limit?: number): AuditRow[] {
    return readAudit(this.sql, limit);
  }

  /** Save (or update) a widget in the library. It must render with its param defaults filled in. */
  saveWidget(
    input: Omit<SavedWidget, 'id' | 'version'> & { id?: string },
    source: AuditSource = { route: 'saveWidget', caller: NO_CALLER },
  ): SavedWidget {
    const name = input.name.trim();
    // Without an id this is a create, and a create under a title the library already
    // holds is an update of that entry: the same title is the same widget, which is
    // what the name-matching voice path on the home page assumes too (one name, one
    // entry to open).
    const existing = input.id
      ? this.listSaved().find((s) => s.id === input.id)
      : this.entryFor(name);
    const saved = SavedWidgetSchema.parse({ ...input, name, id: existing?.id ?? this.newId(), version: (existing?.version ?? 0) + 1 });
    fillParams(saved, 'check'); // throws if the spec can't become a valid widget
    const now = Date.now();
    // Before the write, so a library that loses this entry later still shows it was kept.
    this.audit('save', saved.id, saved.name, source);
    this.sql.exec(
      `INSERT INTO saved_widgets (id, owner, name, triggers, description, params, spec, version, created, updated)
       VALUES (?, 'owner', ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET name=excluded.name, triggers=excluded.triggers, description=excluded.description,
         params=excluded.params, spec=excluded.spec, version=excluded.version, updated=excluded.updated`,
      saved.id, saved.name, JSON.stringify(saved.triggers), saved.description, JSON.stringify(saved.params),
      JSON.stringify(saved.spec), saved.version, now, now,
    );
    return saved;
  }

  /**
   * Remove a library entry. The audit row is written first and names the entry: after the
   * delete the name is gone, and "which widget was that" is the question worth answering.
   * An id the library no longer holds still records the attempt, with an empty name, because
   * a request to delete something that is not there is itself a fact about the library.
   */
  deleteSaved(id: string, source: AuditSource = { route: 'deleteSaved', caller: NO_CALLER }) {
    const name = this.sql.exec<{ name: string }>('SELECT name FROM saved_widgets WHERE id = ?', id).toArray()[0]?.name ?? '';
    this.audit('delete', id, name, source);
    this.sql.exec('DELETE FROM saved_widgets WHERE id = ?', id);
    const { [id]: _gone, ...rest } = this.positions();
    this.kvSet('positions', rest);
  }

  /** Send to lens: make it the current widget and push it down the socket. */
  async sendSaved(id: string): Promise<Widget | null> {
    const saved = this.listSaved().find((s) => s.id === id);
    return saved ? this.load(this.openSaved(saved)) : null;
  }

  /**
   * Make a saved widget the current one and push it down the socket — one path for the
   * studio's send and the lens's home press. Opening one counts as using it, so the
   * library's recency order follows what the wearer actually opens.
   *
   * `fillParams` stamps this entry's id as the widget's `savedFrom`, so a launched widget
   * carries the row it came from: `launchSaved` reads it to answer a second press inside
   * the window with the widget already on glass, and `saveCurrent` reads it to update
   * this entry instead of taking over whichever entry shares the widget's title.
   */
  private openSaved(saved: SavedWidget): Widget {
    const base = fillParams(saved, this.newId());
    // A reader comes back to the page the wearer left it on; anything else opens on its
    // own start, because the only position a widget has is prose's.
    const at = this.positions()[saved.id];
    const resumed = at != null && base.type === 'reader' ? { ...base, page: at } : base;
    // A widget whose rows come from a source opens on its start state — the labels the
    // definition knows, values blank — so the frame the wearer first sees is the widget's
    // structure and not an empty panel. The fetch that fills it runs in `load`.
    const w = this.setCurrent(this.arrive(this.stamp(withDefaults(resumed))), { push: true })!;
    this.sql.exec('UPDATE saved_widgets SET last_used = ? WHERE id = ?', Date.now(), saved.id);
    return w;
  }

  /**
   * A press on a saved row of the lens's home page. `missing` is a real answer, not a
   * shape to guess at: the row can outlive the widget (the studio deleted it, or the
   * lens is showing a payload fetched before a save), and the route answers 404 for it.
   *
   * Idempotent inside LAUNCH_WINDOW_MS: a second press of the same row, or the lens
   * retrying a POST it never saw the answer to, lands on the widget the first press
   * opened instead of sending a twin. Two launches cannot interleave here — opening one
   * is synchronous and the object runs one call at a time — so the second press always
   * sees the first one's widget in `current`.
   */
  async launchSaved(id: string): Promise<{ widget: Widget; already: boolean } | { missing: true }> {
    const saved = this.listSaved().find((s) => s.id === id);
    if (!saved) return { missing: true };
    const last = this.kvGet<{ id: string; at: number }>('lastLaunch');
    const w = this.current();
    if (last?.id === id && w?.savedFrom === id && Date.now() - last.at < LAUNCH_WINDOW_MS) {
      return { widget: w, already: true };
    }
    const widget = this.openSaved(saved);
    this.kvSet('lastLaunch', { id, at: Date.now() });
    // Reopening is one of the three ways a source is asked again (§2), and the start-state
    // frame is already on the socket, so the wearer reads rows while the fetch runs.
    return { widget: await this.load(widget), already: false };
  }

  /**
   * Menu Save from the lens: keep the current widget in the library under its own
   * title. Idempotent on the title — the widget remembers the entry it was saved to
   * (`savedFrom`), and a widget that has never been saved takes over the entry
   * already saved under the same title, so a second save updates one entry instead of
   * adding a twin (glasses-interaction.md acceptance 16).
   */
  saveCurrent(
    source: AuditSource = { route: 'saveCurrent', caller: NO_CALLER },
  ): { widget: Widget; saved: SavedWidget; again: boolean } | LifecycleRefusal {
    const w = this.current();
    if (!w) return { error: SAVE_REFUSAL.no_widget, reason: 'no_widget' };
    // A widget built from a plugin call is the widget this product exists to keep: its
    // `source` goes into the snapshot with its args, so the library re-sends it exactly
    // as it was left. Only a widget with nothing in it to render again is refused.
    if (!showable(w)) {
      return { error: SAVE_REFUSAL.nothing_to_save, reason: 'nothing_to_save' };
    }
    const name = w.title.trim() || 'untitled';
    const existing = this.entryFor(name, w.savedFrom);
    // Session state stays out of the definition: a saved widget opens at its own start.
    // That is the same rule the border and the reading position follow — `page`, the rows'
    // `filter`, their `sort`, the `format` and the `timezone` are the wearer's view of this
    // sitting, not what the widget is — so a library entry never carries a selection made
    // after it was created. `dataState` is a fact about the last fetch, not about the
    // widget, so a library entry never carries a `stale` that was true when it was saved.
    const {
      id: _id, start: _start, undo: _undo, selected: _selected, savedFrom: _savedFrom, dataState: _data,
      page: _page, filter: _filter, sort: _sort, format: _format, timezone: _timezone, ...spec
    } = w;
    const saved = this.saveWidget({
      ...(existing ? { id: existing.id } : {}),
      name,
      // The studio's phrases and description belong to the library entry, not to the
      // glass, so a save from the lens keeps whatever the entry already had.
      triggers: existing?.triggers ?? [],
      description: existing?.description ?? '',
      params: [], // the definition holds this widget's own values, not $param placeholders
      spec,
    }, source);
    return { widget: this.setCurrent({ ...w, savedFrom: saved.id })!, saved, again: saved.version > 1 };
  }

  /**
   * Menu Reset from the lens: put the widget back to its creation state and keep it on
   * glass. Every widget carries that snapshot, so Reset always has something to restore
   * and the route always answers with the widget (glasses-interaction.md §5).
   */
  resetCurrent(): { widget: Widget | null } {
    const w = this.current();
    if (!w) return { widget: null };
    return { widget: this.setCurrent(applyOp(w, { op: 'widget.reset' }).widget) };
  }

  /**
   * Studio Create screen: the same agent drafts a widget in studio mode, and the same
   * bounded retry the lens gets — a transient bad pass here costs a red error and a
   * re-typed brief, which is worse than two more attempts the person never sees.
   */
  async draft(description: string) {
    const r = await draftWithRetries(
      'studio',
      description,
      async () => requestWidget(description, await this.agentDeps('studio', []), this.newId),
    );
    return { widget: r.widget, triggers: r.triggers, description: r.description, error: r.error };
  }

  /**
   * Studio refine: one agent pass over an unsaved draft, so the studio can iterate
   * without starting over. Nothing is stored and nothing reaches the lens — the
   * caller holds the draft, and gets it back unchanged if the pass fails.
   */
  async refine(draft: unknown, instruction: string): Promise<RefineReply> {
    const parsed = WidgetSchema.safeParse(draft);
    if (!parsed.success) return { error: invalidWidget(parsed.error) };
    const original = withDefaults(parsed.data);
    const r = await refineWidget(original, instruction, await this.agentDeps('studio', [], original));
    return { widget: r.widget, triggers: r.triggers, description: r.description, ...(r.error ? { error: r.error } : {}) };
  }

  /**
   * Studio test: run one press, swipe or menu pick against an unsaved draft, with
   * the same resolution and ops the lens gets. It is stateless on purpose — no
   * setCurrent, no back stack, no confirm record, no broadcast — so testing an
   * Archive button cannot touch the glasses. A plugin call is rehearsed unless the
   * caller passes dryRun: false.
   */
  async draftAction(draft: unknown, input: DraftActionInput): Promise<DraftActionReply> {
    const parsed = WidgetSchema.safeParse(draft);
    if (!parsed.success) return { widget: null, error: invalidWidget(parsed.error) };
    let w = parsed.data;
    if (input.selected != null) w = withSelection(w, input.selected);

    const resolved = resolveAction(w, input);
    if (resolved.kind === 'bad') return { widget: w, badMenu: resolved.message };
    if (resolved.kind === 'none') return { widget: w };
    if (resolved.kind === 'lifecycle') {
      // Save, Reset and Close are the menu's last three rows on the glasses (LIFECYCLE_ROWS).
      // A draft has nowhere to save to and has not opened anywhere to reset back to, so
      // each one answers with what it would do instead of doing it.
      if (resolved.op === 'widget.close') return { widget: w, closed: true };
      if (resolved.op === 'widget.save') return { widget: w, wouldSave: true };
      // A draft is a widget being built, so it carries its creation snapshot like any
      // other; one sent without it (an older Worker or studio) is given one here before
      // the rehearsal resets it.
      return { widget: applyOp(withStart(w), { op: 'widget.reset' }).widget ?? w };
    }
    const action = resolved.action;

    switch (action.op) {
      case 'item.open': {
        const item = w.items?.[w.selected ?? 0];
        const src = this.hintFor(w);
        if (!item?.ref || !src?.hint.onOpen) {
          console.warn(`draft ${w.id}: asked to open a row, but it has ${item?.ref ? 'no open route' : 'nothing to open'}`);
          return { widget: w, dryRun: true, error: 'Nothing to open' };
        }
        const { tool, args } = src.hint.onOpen(item.ref, w.source!.args);
        if (input.dryRun !== false) return { widget: w, dryRun: true, wouldCall: { plugin: src.manifest.name, tool, args } };
        const opened = await this.readItem(w);
        return { widget: opened.widget, dryRun: false, wouldCall: { plugin: src.manifest.name, tool, args }, ...(opened.error ? { error: opened.error } : {}) };
      }
      case 'item.toggle': {
        // No write-back: a test tap must not tick the real task in Google Tasks.
        return { widget: applyOp(w, action).widget ?? w };
      }
      case 'plugin.call': {
        const found = findTool(action.plugin, action.tool);
        if (!found) {
          console.warn(`draft ${w.id}: action names ${JSON.stringify([action.plugin, action.tool])}, which no plugin provides`);
          return { widget: w, dryRun: true, error: 'that action is not available' };
        }
        const ref = w.items?.[w.selected ?? 0]?.ref;
        const args = bindSelected(action.args, ref);
        const wouldCall: WouldCall = {
          plugin: found.manifest.name, tool: found.tool.name, args,
          destructive: !!found.tool.destructive,
        };
        if (needsSelectedRef(action.args) && ref == null) {
          return { widget: w, dryRun: true, wouldCall, error: 'nothing is selected on this widget' };
        }
        // The tool's own input schema, without calling it: the studio finds out here
        // that a draft hands a write the wrong arguments instead of on the glasses.
        const parsedArgs = found.tool.input.safeParse(args);
        const call: WouldCall = parsedArgs.success ? wouldCall : { ...wouldCall, issue: argIssue(parsedArgs.error) };
        if ((action.confirm || found.tool.destructive) && !input.confirmed) {
          return { widget: w, needsConfirm: true, dryRun: true, wouldCall: call };
        }
        if (input.dryRun !== false) return { widget: w, dryRun: true, wouldCall: call };
        if (!parsedArgs.success) return { widget: w, dryRun: false, wouldCall: call, error: `bad arguments: ${call.issue ?? ''}` };
        try {
          await this.callTool(found.manifest, found.tool.name, args);
          return { widget: w, dryRun: false, wouldCall: call };
        } catch (e) {
          console.warn(`draft action ${found.manifest.name}.${found.tool.name} failed:`, e);
          return { widget: w, dryRun: false, wouldCall: call, error: errorText(e) };
        }
      }
      default: {
        // A timer that ends closes the widget on the glasses; the draft stays as it is.
        const r = applyOp(w, action);
        return r.closed ? { widget: w, closed: true } : { widget: r.widget ?? w };
      }
    }
  }

  listConnections(): ConnectionStatus[] {
    return PLUGINS.map((m) => {
      const row = this.sql.exec<{ status: string; secret: string }>('SELECT status, secret FROM connections WHERE key = ?', authKey(m)).toArray()[0];
      return {
        plugin: m.name, title: m.title, kind: m.auth.kind,
        status: (row?.status as ConnectionStatus['status']) ?? 'not_connected',
        ...(m.auth.kind === 'apiKey' && row ? { last4: this.kvGet<string>(`last4:${m.name}`) ?? undefined } : {}),
      };
    });
  }

  async saveApiKey(plugin: string, key: string): Promise<{ ok: boolean; reason?: string }> {
    const m = PLUGINS.find((p) => p.name === plugin);
    if (!m || m.auth.kind !== 'apiKey') return { ok: false, reason: 'not an API key plugin' };
    if (!(await m.auth.test(key, fetch))) return { ok: false, reason: 'the test call failed' };
    await this.storeSecret(m.name, 'apiKey', [], key);
    this.kvSet(`last4:${m.name}`, key.slice(-4));
    return { ok: true };
  }

  async disconnect(plugin: string) {
    const m = PLUGINS.find((p) => p.name === plugin);
    if (!m) return;
    const key = authKey(m);
    if (m.auth.kind === 'oauth') {
      const row = this.sql.exec<{ secret: string }>('SELECT secret FROM connections WHERE key = ?', key).toArray()[0];
      if (row) await revoke(await open(row.secret, this.env.CONNECTIONS_KEY));
    }
    this.sql.exec('DELETE FROM connections WHERE key = ?', key);
    this.accessCache.delete(key);
  }

  /**
   * Google sign-in link covering every Google plugin's scopes, so one sign-in connects
   * Gmail and Tasks. The state names the owner that started it: the callback arrives
   * from Google with no credential of its own, so that name is how it finds this object.
   */
  async googleStart(ownerId: string): Promise<string> {
    const scopes = [...new Set(PLUGINS.flatMap((p) => (p.auth.kind === 'oauth' && p.auth.provider === 'google' ? p.auth.scopes : [])))];
    const state = `${encodeOwnerState(ownerId)}.${randomToken(24)}`;
    const link = await startLink({ clientId: this.env.GOOGLE_CLIENT_ID, redirectUri: this.redirectUri(), scopes, state });
    this.sql.exec('DELETE FROM oauth_states WHERE expires < ?', Date.now());
    this.sql.exec(
      'INSERT INTO oauth_states (state, owner, verifier, expires) VALUES (?, ?, ?, ?)',
      link.state, ownerId, link.verifier, link.expiresAt,
    );
    return link.url;
  }

  /**
   * `ownerId` is the owner the callback resolved from the state's own name, and this
   * object is that owner's. The row has to agree: a state minted in one person's object
   * can then never deposit a refresh token in another's, even if the two ever shared a
   * storage area by mistake.
   */
  async googleCallback(ownerId: string, state: string, code: string): Promise<{ ok: boolean; reason?: string }> {
    const row = this.sql.exec<{ verifier: string; expires: number; owner: string }>(
      'SELECT verifier, expires, owner FROM oauth_states WHERE state = ?', state,
    ).toArray()[0];
    this.sql.exec('DELETE FROM oauth_states WHERE state = ?', state);
    if (!row || row.expires < Date.now()) return { ok: false, reason: 'sign-in link expired, start again from the studio' };
    if (row.owner !== ownerId) return { ok: false, reason: 'that sign-in belongs to another account' };
    const tokens = await exchangeCode({
      code, verifier: row.verifier, clientId: this.env.GOOGLE_CLIENT_ID,
      clientSecret: this.env.GOOGLE_CLIENT_SECRET, redirectUri: this.redirectUri(),
    });
    if (!tokens.refresh_token) return { ok: false, reason: 'Google returned no refresh token' };
    await this.storeSecret('google', 'oauth', tokens.scope.split(' '), tokens.refresh_token);
    this.accessCache.set('google', { token: tokens.access_token, until: Date.now() + (tokens.expires_in - 60) * 1000 });
    return { ok: true };
  }

  // ---------- lens WebSocket: mic audio up, widget updates down ----------
  // Not using the hibernation API: the Deepgram stream lives in memory while a request is spoken.
  async fetch(req: Request): Promise<Response> {
    if (req.headers.get('Upgrade') !== 'websocket') return new Response('expected websocket', { status: 426 });
    const { 0: client, 1: server } = new WebSocketPair();
    server.accept();
    server.binaryType = 'arraybuffer';
    this.sockets.add(server);
    server.addEventListener('message', (ev) => this.onSocketMessage(server, ev.data));
    server.addEventListener('close', () => this.sockets.delete(server));
    server.addEventListener('error', () => this.sockets.delete(server));
    this.send(server, { type: 'widget', widget: this.current(), serverNow: Date.now() });
    return new Response(null, { status: 101, webSocket: client });
  }

  private async onSocketMessage(ws: WebSocket, data: string | ArrayBuffer | Blob) {
    if (typeof data !== 'string') {
      this.audio.push(this.stt, data);
      return;
    }
    let msg: { type?: string; text?: string; scoped?: boolean };
    try { msg = JSON.parse(data); } catch { return; }
    try {
      if (msg.type === 'listen.start') {
        this.stt?.close();
        this.stt = await openDeepgram(this.env.DEEPGRAM_API_KEY, this.env.DEEPGRAM_MODEL);
        this.broadcast({ type: 'state', text: 'listening...' });
      } else if (msg.type === 'listen.end') {
        const stt = this.stt;
        this.stt = null;
        await this.audio.drained();
        const transcript = stt ? await stt.finish() : '';
        stt?.close();
        if (!transcript) this.broadcast({ type: 'state', text: "didn't catch that" });
        // A widget that is open owns its own vocabulary: the lens matches the transcript
        // against that widget's actions and acts, so the turn must not build anything
        // (glasses-interaction.md §4). Home has no vocabulary to match, so it creates.
        else if (msg.scoped && this.current()) this.broadcast({ type: 'transcript', text: transcript });
        else await this.request(transcript);
      } else if (msg.type === 'ping') {
        this.send(ws, { type: 'state', text: 'pong' });
      }
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      // A spoken turn that fails must not leave the previous request's card on screen
      // as if it answered this one.
      if (msg.type === 'listen.end') {
        this.setCurrent(fallbackWidget(this.newId(), "the request didn't get through, so ask again"));
      }
      this.send(ws, { type: 'error', message });
    }
  }

  private send(ws: WebSocket, m: Down) {
    try { ws.send(JSON.stringify(m)); } catch { this.sockets.delete(ws); }
  }
  private broadcast(m: Down) {
    for (const ws of this.sockets) this.send(ws, m);
  }

  // ---------- plugins ----------
  private redirectUri() {
    return `${this.env.PUBLIC_BASE_URL.replace(/\/$/, '')}/oauth/google/callback`;
  }

  private async storeSecret(key: string, kind: string, scopes: string[], secret: string) {
    const sealed = await seal(secret, this.env.CONNECTIONS_KEY);
    // A reconnect must not keep serving the access token cached for the old grant.
    this.accessCache.delete(key);
    this.sql.exec(
      `INSERT INTO connections (key, kind, scopes, secret, status, last_ok, updated) VALUES (?, ?, ?, ?, 'connected', ?, ?)
       ON CONFLICT(key) DO UPDATE SET kind=excluded.kind, scopes=excluded.scopes, secret=excluded.secret,
         status='connected', last_ok=excluded.last_ok, updated=excluded.updated`,
      key, kind, JSON.stringify(scopes), sealed, Date.now(), Date.now(),
    );
  }

  private markNeedsReconnect(key: string) {
    this.sql.exec("UPDATE connections SET status = 'needs_reconnecting', updated = ? WHERE key = ?", Date.now(), key);
    this.accessCache.delete(key);
  }

  private async credential(m: PluginManifest): Promise<string> {
    const key = authKey(m);
    const row = this.sql.exec<{ secret: string; status: string }>('SELECT secret, status FROM connections WHERE key = ?', key).toArray()[0];
    // These messages are shown to the wearer, so they say what to do about it.
    if (!row) throw new Error(`${m.title} is not connected. Connect it in the Telegram studio.`);
    if (row.status !== 'connected') throw new Error(`${m.title} needs reconnecting in the Telegram studio.`);
    const secret = await open(row.secret, this.env.CONNECTIONS_KEY);
    if (m.auth.kind === 'apiKey') return secret;
    const cached = this.accessCache.get(key);
    if (cached && cached.until > Date.now()) return cached.token;
    try {
      const t = await refreshAccess({ refreshToken: secret, clientId: this.env.GOOGLE_CLIENT_ID, clientSecret: this.env.GOOGLE_CLIENT_SECRET });
      this.accessCache.set(key, { token: t.access_token, until: Date.now() + (t.expires_in - 60) * 1000 });
      return t.access_token;
    } catch (e) {
      this.markNeedsReconnect(key);
      throw e;
    }
  }

  private toolCtx(m: PluginManifest) {
    return async (): Promise<ToolContext> => ({ credential: await this.credential(m), fetch: fetch.bind(globalThis) });
  }

  private async callTool(m: PluginManifest, toolName: string, args: Record<string, unknown>): Promise<unknown> {
    const t = m.tools.find((x) => x.name === toolName);
    if (!t) throw new Error(`no tool ${m.name}.${toolName}`);
    // Parse here rather than throwing a ZodError through the RPC boundary, where it
    // arrives at the Worker as a bare Error and the route turns a caller's mistake into
    // a 500 "server error" instead of something the wearer can read.
    const input = t.input.safeParse(args);
    if (!input.success) {
      const issue = input.error.issues[0];
      throw new Error(`${m.title} ${toolName} got bad arguments: ${issue ? `${issue.path.join('.') || 'args'} ${issue.message}` : 'no detail'}`);
    }
    try {
      return await t.run(input.data as never, await this.toolCtx(m)());
    } catch (e) {
      if (e instanceof PluginHttpError && e.isAuthError) this.markNeedsReconnect(authKey(m));
      throw e;
    }
  }

  /**
   * A write from a press. Its failure used to reach the lens as an unhandled RPC
   * error (a 500, or nothing at all when a refresh hid it), so a refused archive
   * looked exactly like a successful one. Every failure now ends on a card.
   */
  private async runPluginCall(
    plugin: string, toolName: string, args: Record<string, unknown>, w: Widget | null,
  ): Promise<Widget | null> {
    const found = findTool(plugin, toolName);
    if (!found) return this.failCard(failureTitle('do that'), 'that action is not available');
    try {
      await this.callTool(found.manifest, found.tool.name, args);
    } catch (e) {
      console.warn(`widget action ${found.manifest.name}.${found.tool.name} failed:`, e);
      return this.failCard(failureTitle(found.tool.name), errorText(e));
    }
    const stack = this.kvGet<Widget[]>('stack') ?? [];
    return stack.length ? this.refresh(this.back()) : this.refresh(w ?? this.current());
  }

  /** The lens already renders a text widget, so a failed action speaks in the widget the wearer is looking at. */
  private card(title: string, message: string): Widget {
    return withDefaults(WidgetSchema.parse({
      id: this.newId(), type: 'text', title: title.slice(0, LIMITS.titleChars),
      body: message.slice(0, LIMITS.bodyChars), bindings: {},
    }));
  }

  private failCard(title: string, message: string): Widget {
    return this.setCurrent(this.card(title, message), { push: true })!;
  }

  private async agentDeps(mode: 'lens' | 'studio', library: SavedWidget[], current: Widget | null = this.current()) {
    const connected = PLUGINS.filter((m) => this.listConnections().some((c) => c.plugin === m.name && c.status === 'connected'));
    return {
      apiKey: this.env.OPENAI_API_KEY, model: this.env.OPENAI_MODEL,
      connected: connected.map((manifest) => ({ manifest, ctx: this.toolCtx(manifest) })),
      library, current, mode,
    };
  }

  private hintFor(w: Widget): { manifest: PluginManifest; hint: LensHint } | null {
    if (!w.source) return null;
    const found = findTool(w.source.plugin, w.source.tool);
    return found?.tool.lens ? { manifest: found.manifest, hint: found.tool.lens } : null;
  }

  /**
   * An item.open press only works when every row carries a plugin ref and the source
   * tool has an onOpen route. The lens's hint band reads these bindings, so an
   * invented list must not advertise an "open" the backend cannot honour.
   */
  private openable(w: Widget): Widget {
    if (w.bindings.press?.op !== 'item.open') return w;
    const rows = w.items ?? [];
    if (rows.length && rows.every((it) => it.ref) && this.hintFor(w)?.hint.onOpen) return w;
    const { press: _drop, ...bindings } = w.bindings;
    return { ...w, bindings };
  }

  private async openItem(w: Widget): Promise<Widget | null> {
    const r = await this.readItem(w);
    return this.setCurrent(r.widget, { push: true });
  }

  /**
   * The reader an item.open press shows, or the card that says why it can't: built
   * without touching the screen, so a studio test can look at it and the lens press
   * can still put it up.
   */
  private async readItem(w: Widget): Promise<{ widget: Widget; error?: string }> {
    const item = w.items?.[w.selected ?? 0];
    const src = this.hintFor(w);
    // A press that cannot open anything used to hand back the same list, so the wearer
    // pressed a row again while the hint band kept promising "open". Say so instead.
    if (!item?.ref || !src?.hint.onOpen) {
      console.warn(`widget ${w.id}: asked to open a row, but it has ${item?.ref ? 'no open route' : 'nothing to open'}`);
      const message = "this list's rows aren't linked to anything I can open, so there's nothing behind them";
      return { widget: this.card('Nothing to open', message), error: message };
    }
    const { tool, args } = src.hint.onOpen(item.ref, w.source!.args);
    let result: unknown;
    try {
      result = await this.callTool(src.manifest, tool, args);
    } catch (e) {
      console.warn(`opening an item on ${w.id} failed:`, e);
      return { widget: this.card(failureTitle(tool), errorText(e)), error: errorText(e) };
    }
    const present = findTool(src.manifest.name, tool)?.tool.lens?.present;
    const view = present ? present(result) : { title: item.label, body: JSON.stringify(result) };
    const pages = paginate(view.body);
    return {
      widget: withDefaults(WidgetSchema.parse({
        id: this.newId(), type: 'reader', title: view.title.slice(0, 40), pages, page: 0, bindings: {},
        items: [{ id: 'self', label: item.label, ref: item.ref }], selected: 0,
        menu: (w.menu ?? []).filter((m) => m.action.op === 'plugin.call'),
      })),
    };
  }

  private async writeBackToggle(w: Widget) {
    const item = w.items?.[w.selected ?? 0];
    const src = this.hintFor(w);
    if (!item?.ref || !src?.hint.onToggle) return;
    const { tool, args } = src.hint.onToggle(item.ref, !!item.done, w.source!.args);
    try {
      await this.callTool(src.manifest, tool, args);
    } catch (e) {
      console.warn('toggle write-back failed, reverting', e);
      const reverted = structuredClone(w);
      const it = reverted.items?.[reverted.selected ?? 0];
      if (it) it.done = !it.done;
      this.setCurrent(reverted);
      this.broadcast({ type: 'state', text: errorText(e) });
    }
  }

  /**
   * Re-read a widget's source and rebuild its rows (after a write, on the Refresh row, or
   * when the wearer says "refresh"). The rows the wearer is reading go up unchanged under
   * `refreshing` first: a panel that blanks on every fetch is a panel nobody can read.
   */
  private async refresh(w: Widget | null): Promise<Widget | null> {
    if (!w?.source || !this.hintFor(w)) return w;
    const shown = this.setCurrent(refreshing(w));
    return this.fetchRows(shown ?? w, false);
  }

  /**
   * The press an unconnected widget has (widget-types.md §2): the row is the connection, so the
   * press opens it. Both endings are honest ones. A connection made since the widget was drawn
   * is simply read — that is what the widget was for — and one that has not been made yet says
   * where it is made, rather than answering nothing while the band promised otherwise.
   */
  private async openConnection(w: Widget, plugin: string): Promise<Widget | null> {
    const known = PLUGINS.find((m) => m.name === plugin);
    if (!known) {
      console.warn(`widget ${w.id}: a connect row names ${JSON.stringify(plugin)}, which is no plugin we have`);
      return this.failCard(connectLabel(plugin), 'there is no such service to connect');
    }
    const live = this.listConnections().find((c) => c.plugin === plugin);
    if (live?.status !== 'connected') {
      return this.failCard(connectLabel(plugin), `${known.title} is not connected: connect it in the studio app, Connections, then ask again.`);
    }
    // Connected since the widget was drawn: read it. The connect row is not a row anything can
    // open, so the press is dropped for the fetch and the list's own defaults fill it back in
    // from the rows that arrive — `openable` then drops it again unless the source can open one.
    const { press: _connection, ...bindings } = w.bindings;
    const read = await this.refresh({ ...w, bindings, ...(w.dataState ? { dataState: undefined } : {}) });
    return read?.items?.some((it) => it.ref) ? this.setCurrent(withDefaults({ ...read, bindings: {} })) : read;
  }

  /**
   * Ask the source and fold the answer into the widget's data state (widget-types.md §2).
   * The caller has already put the state on glass — `loading` over start-state rows for a
   * first fetch, `refreshing` over rows the wearer can read — so this owns only the two
   * endings: `ready` with the time the data is, or `stale` with the rows and the time of
   * the last success.
   */
  private async fetchRows(w: Widget, first: boolean): Promise<Widget> {
    const src = this.hintFor(w);
    if (!w.source || !src) return w;
    try {
      const rows = (await this.callTool(src.manifest, w.source.tool, w.source.args)) as Record<string, unknown>[];
      const items = this.itemsFrom(src.hint, w, rows);
      if (!items.length) {
        // An empty row set is a card, not a list with nothing in it: the schema refuses the
        // second and a blank panel would say nothing about why. Nothing is left to ask, so
        // the card keeps no Refresh row and no freshness of its own.
        const menu = (w.menu ?? []).filter((m) => m.action.op !== 'data.refresh');
        return this.setCurrent({
          ...w, type: 'text', body: 'Nothing left here.', items: undefined, dataState: undefined,
          menu: menu.length ? menu : undefined,
        })!;
      }
      // The border follows the row it was on, by the source's own id: a fetch that
      // reorders the rows must not move the wearer somewhere they were not. A row whose
      // id this fetch no longer has falls back to its own place in the list, clamped into
      // the rows that are left — never to the top, which is somewhere they never were.
      const prev = Math.max(0, w.selected ?? 0);
      const byRef = items.findIndex((it) => !!it.ref && it.ref === w.items?.[prev]?.ref);
      const at = byRef >= 0 ? byRef : Math.min(prev, items.length - 1);
      return this.setCurrent(withRefreshRow(ready({ ...w, items, selected: at })))!;
    } catch (e) {
      // A refresh that fails silently is why a dead connection looked like a working
      // read: the stale list stayed on screen and only the write ever complained.
      console.warn(`${first ? 'loading' : 'refreshing'} ${w.id} from ${w.source.plugin}.${w.source.tool} failed:`, e);
      this.broadcast({ type: 'state', text: first ? DATA_RESULT.loadFailed(errorText(e)) : errorText(e) });
      return this.setCurrent(stale(w))!;
    }
  }

  /** A tool's rows as the widget's items: labels from the lens hint, refs from the data. */
  private itemsFrom(hint: LensHint, w: Widget, rows: Record<string, unknown>[]): Item[] {
    const label = (r: Record<string, unknown>) =>
      (hint.itemLabel ?? '{title}').replace(/\{(\w+)\}/g, (_m, k: string) => String(r[k] ?? '')).slice(0, 63);
    return rows.slice(0, hint.maxItems ?? 20).map((r, i) => ({
      id: `i${i}`, label: label(r), ref: String(r.id ?? ''), ...(typeof r.done === 'boolean' ? { done: r.done } : {}),
    }));
  }

  /**
   * Saved countdowns get a fresh end time from the server clock when they open, and the
   * creation snapshot moves with it: Reset must put a timer back to a full countdown,
   * never to the end time its definition happened to be written with. A stopwatch and a
   * clock have no deadline to stamp: one counts from nothing and the other reads the
   * device, so opening them is opening them as they were stored.
   */
  private stamp(w: Widget): Widget {
    if (w.type === 'countdown' && w.countdown && !w.countdown.paused
      && w.countdown.mode !== 'stopwatch' && w.countdown.mode !== 'clock') {
      const countdown = { ...w.countdown, endsAt: new Date(Date.now() + (w.countdown.durationSec ?? 0) * 1000).toISOString() };
      return { ...w, countdown, ...(w.start ? { start: { ...w.start, countdown } } : {}) };
    }
    return w;
  }
}
