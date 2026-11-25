import {
  anchorHome, homeBorderRow, homeRowAt, type HomeRow, type HomeState, type Widget,
} from '@lod/widget-spec';
import { ApiError } from './net.js';

/**
 * Home's library: the saved widgets the back end lists, the row the firmware's
 * border is on, and what a press on it launches. Everything here is pure except
 * `loadHome` and `openBordered`, which take the two routes as arguments so the
 * orchestration (what happens on a 404, what a refresh keeps) is testable without
 * a browser or a backend.
 */
export type Home = HomeState;

/** The library as the home route gives it: the rows it draws, and how many are saved in all. */
export type Library = { rows: HomeRow[]; total: number };

/**
 * A home payload the lens cannot read at all. It is thrown rather than answered with
 * an empty library, because an empty library and a broken route have to look different
 * to a wearer who cannot see either one's cause.
 */
export class LibraryPayloadError extends Error {}

/**
 * The library out of `/api/lens/home`'s answer, `{ widgets: { id, name }[], total }`.
 * A row without both fields is not a row, so it is dropped rather than drawn as a
 * blank line the wearer cannot press; a payload that carries rows and none of them
 * mappable is a route whose shape moved, not a wearer with nothing saved.
 */
export function libraryFrom(payload: unknown): Library {
  const wrapped = payload as { rows?: unknown; widgets?: unknown; total?: unknown } | null;
  const list = Array.isArray(payload) ? payload : wrapped?.widgets ?? wrapped?.rows;
  if (!Array.isArray(list)) throw new LibraryPayloadError('the home route sent no list of saved widgets');
  const rows = list.flatMap((raw) => {
    const row = raw as { id?: unknown; name?: unknown } | null;
    const id = typeof row?.id === 'string' ? row.id : '';
    const name = typeof row?.name === 'string' ? row.name.trim() : '';
    return id && name ? [{ id, name }] : [];
  });
  if (list.length && !rows.length) throw new LibraryPayloadError('the home rows are not { id, name }');
  const total = typeof wrapped?.total === 'number' && wrapped.total >= rows.length ? wrapped.total : rows.length;
  return { rows, total };
}

/**
 * The same home with a new library. The border is remembered by widget id, so a
 * refresh keeps it on the widget the wearer is looking at and a re-sorted or
 * renamed library cannot slide it onto a neighbour.
 */
export function withLibrary(home: Home, library: Library, remember: string | null = home.border): Home {
  return anchorHome({ ...home, rows: library.rows, count: library.total, order: undefined }, remember);
}

/**
 * The library row a widget came from: the entry it was saved to, or the row home
 * launched it from. A launched widget carries a session id of its own, so its own id
 * names no row; a widget that is neither (a draft nobody saved) has no row either, and
 * home opens on its first.
 */
export function rowFor(widget: { id: string; savedFrom?: string }, launched: { widgetId: string; rowId: string } | null): string {
  return widget.savedFrom ?? (launched?.widgetId === widget.id ? launched.rowId : widget.id);
}

/** The firmware moved its border: remember which widget it is on. */
export function moveBorder(home: Home, row: number): Home {
  const at = homeRowAt(home, row);
  return at ? { ...home, border: at.id } : home;
}

/** The two routes home needs. The lens passes `api`; the tests pass a fake. */
export type LibraryApi = {
  home: () => Promise<unknown>;
  send: (id: string) => Promise<{ widget: Widget | null; serverNow?: number }>;
};

/** Entering home: the library as the back end has it now, border kept where it was. */
export async function loadHome(api: Pick<LibraryApi, 'home'>, home: Home, remember?: string | null): Promise<Home> {
  return withLibrary(home, libraryFrom(await api.home()), remember ?? home.border);
}

export type Opened =
  | { kind: 'open'; widget: Widget; serverNow: number; from: string }
  | { kind: 'gone'; home: Home; name: string }
  | { kind: 'failed'; reason: string };

/**
 * A press on the bordered row: launch it, with no model call. A 404 is the library
 * moving on under the wearer — the row goes and the band names what vanished — and
 * any other failure leaves home exactly as it was.
 */
export async function openBordered(api: LibraryApi, home: Home): Promise<Opened> {
  const row = homeRowAt(home, homeBorderRow(home));
  if (!row) return { kind: 'failed', reason: 'nothing saved' };
  try {
    const r = await api.send(row.id);
    if (!r.widget) return { kind: 'failed', reason: 'that one did not open' };
    // The launched widget carries a session id of its own, so the row it came from is
    // remembered here: home puts its border back on that row when the widget closes.
    return { kind: 'open', widget: r.widget, serverNow: r.serverNow ?? Date.now(), from: row.id };
  } catch (e) {
    // A 401 is not this row's business: the credential itself is gone, and the lens
    // takes the glass to pairing rather than blaming one entry of the library.
    if (e instanceof ApiError && e.revoked) throw e;
    if (!(e instanceof ApiError && e.status === 404)) {
      return { kind: 'failed', reason: e instanceof Error ? e.message : String(e) };
    }
    // The row goes whether or not the refresh lands, so it cannot be pressed twice.
    const kept = home.rows.filter((r) => r.id !== row.id);
    const pruned = withLibrary(home, { rows: kept, total: Math.max(kept.length, (home.count ?? home.rows.length) - 1) });
    try {
      return { kind: 'gone', home: await loadHome(api, pruned), name: row.name };
    } catch {
      return { kind: 'gone', home: pruned, name: row.name };
    }
  }
}
