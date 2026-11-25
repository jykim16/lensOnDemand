import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HOME_TITLE, withDefaults, WidgetSchema, fitWords, INNER_W, centre, type Widget } from '@lod/widget-spec';
import {
  api, ApiError, deviceToken, ignoredUrlToken, LensSocket, onUnauthorized, pair, storeToken, storedToken,
} from '../src/net.js';
import { PAIRING, PAIRING_FAILURE, PAIRING_PHONE, PAIRING_PHONE_RESULT } from '@lod/widget-spec';
import { enteredCode, pairingPage } from '../src/pairing.js';
import { renderPage } from '@lod/widget-spec';
import { freshSession, resetForToken, type Session } from '../src/session.js';

/**
 * The lens's half of multi-user: redeeming a code, keeping a paired token out of a
 * stale URL's reach, and the one reset that a token change goes through.
 */

const widget = (id: string, title: string): Widget => withDefaults(WidgetSchema.parse({
  id, type: 'checklist', title, items: [{ id: 'a', label: 'milk', done: false }], bindings: {},
}));

function memoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() { return map.size; },
    clear: () => map.clear(),
    getItem: (k: string) => map.get(k) ?? null,
    key: (i: number) => [...map.keys()][i] ?? null,
    removeItem: (k: string) => { map.delete(k); },
    setItem: (k: string, v: string) => { map.set(k, v); },
  } as Storage;
}

/** An identity whose state is on glass: the previous wearer's widget, library and prompt. */
function previousIdentity(): Session {
  const lens = freshSession();
  lens.widget = widget('w1', "sam's groceries");
  lens.page = lens.widget;
  lens.selected = 3;
  lens.row = 2;
  lens.launchedFrom = { widgetId: 'w1', rowId: 'saved-sam' };
  lens.closedId = 'w0';
  lens.shown = renderPage(lens.page);
  lens.shownId = 'w1';
  lens.sidebarOpen = true;
  lens.sidebarSel = 2;
  lens.pendingConfirm = { widgetId: 'w1', gesture: 'press', label: 'archive' };
  lens.home = {
    rows: [{ id: 'saved-sam', name: "sam's taxes" }], border: 'saved-sam', count: 1, order: ['saved-sam'], ask: 'ask sam',
  };
  lens.homeKey = 'home:saved-sam';
  lens.clockOffset = 42;
  lens.shownHero = 7;
  lens.pageHasDigits = true;
  lens.expiredOnGlass = true;
  lens.listening = true;
  lens.echo = { status: '+1m', until: 9e9 };
  lens.idleIndex = 2;
  lens.pulses = 3;
  lens.tickGeneration = 11;
  return lens;
}

const answer = (status: number, body: unknown) =>
  vi.fn(async () => new Response(JSON.stringify(body), {
    status, headers: { 'content-type': 'application/json' },
  }));

beforeEach(() => {
  Object.defineProperty(globalThis, 'localStorage', { value: memoryStorage(), configurable: true, writable: true });
  Object.defineProperty(globalThis, 'location', {
    value: { search: '', origin: 'http://lens.test' }, configurable: true, writable: true,
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('redeeming a pairing code', () => {
  it('posts the code with no token, and stores what came back for the next boot', async () => {
    const fetchMock = answer(200, { token: 'tok-b', deviceId: 'dev-1', serverNow: 1_000 });
    vi.stubGlobal('fetch', fetchMock);
    const r = await pair('abcd-efgh');
    expect(r).toEqual({ ok: true, token: 'tok-b', deviceId: 'dev-1', serverNow: 1_000 });

    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('http://lens.test/api/lens/pair');
    expect(init.body).toBe(JSON.stringify({ code: 'abcd-efgh' }));
    // The one route with no credential: the code alone decides whose lens this becomes.
    expect((init.headers as Record<string, string>).authorization).toBeUndefined();

    const lens = previousIdentity();
    const closed = vi.fn();
    resetForToken(lens, r.ok ? r.token : '', { store: storeToken, closeSocket: closed });
    expect(closed).toHaveBeenCalledTimes(1);
    expect(storedToken()).toEqual({ token: 'tok-b', source: 'paired' });
    // Booting reads the credential the reset wrote, so the next request is the new owner's.
    expect(deviceToken()).toBe('tok-b');
  });

  it('gives each refusal its own line, and never one of the three for a route it cannot read', async () => {
    const cases = [
      [404, 'unknown'], [409, 'used'], [410, 'expired'],
    ] as const;
    for (const [status, reason] of cases) {
      vi.stubGlobal('fetch', answer(status, { error: 'the route sentence', reason }));
      const r = await pair('abcd-efgh');
      expect(r.ok).toBe(false);
      if (r.ok) continue;
      expect(r.reason).toBe(reason);
      expect(r.line).toBe('the route sentence');
      expect(PAIRING_FAILURE[reason]).toBeTruthy();
    }
    // Three reasons, three lines: a wearer who has seen one must not read the next as the same.
    expect(new Set([PAIRING_FAILURE.unknown, PAIRING_FAILURE.used, PAIRING_FAILURE.expired]).size).toBe(3);

    // A 500, or a route whose shape moved, is `failed`: never reported as an unknown code.
    vi.stubGlobal('fetch', answer(500, { error: 'boom' }));
    const failed = await pair('abcd-efgh');
    expect(failed).toMatchObject({ ok: false, reason: 'failed', line: 'boom' });

    // A network that is not there at all is the same fact, with the lens's own line.
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('offline'); }));
    expect(await pair('abcd-efgh')).toEqual({ ok: false, reason: 'failed', line: '' });
  });

  it('carries the phone surface exactly as Eyes wrote it', () => {
    expect(PAIRING_PHONE).toEqual({
      heading: 'pair this lens',
      sub: 'Get a code in the Telegram studio, then enter it here.',
      label: 'pair code',
      placeholder: 'k7qm-2x9d',
      submit: 'pair',
      busy: 'pairing…',
      success: 'Paired. Look at your glasses.',
    });
    expect(PAIRING_PHONE_RESULT).toEqual({
      unknown: "That code doesn't exist. Check all eight characters.",
      used: 'That code has already been used. Get a new one from the studio.',
      expired: 'That code expired. Get a new one from the studio.',
      unpaired: 'This lens was unpaired. Enter a new code to pair it again.',
      failed: "Couldn't reach the studio. Try again.",
    });
  });

  it('takes the field\'s separators off and leaves case and O/I/L to the route', () => {
    // A code read off a phone screen arrives with dashes and spaces in it.
    expect(enteredCode('k7qm-2x9d')).toBe('k7qm2x9d');
    expect(enteredCode(' K7QM 2X9D ')).toBe('K7QM2X9D');
    expect(enteredCode('K7QM-2X9D\n')).toBe('K7QM2X9D');
    // A sixteen-character invite code is kept whole: the route refuses it as unknown
    // rather than the field quietly handing it the first eight characters.
    const invite = 'K7QM-2X9D-4BVT-8HC3';
    expect(enteredCode(invite)).toHaveLength(16);
    // O and I are the route's to read as 0 and 1 (`registry.ts` normalizeCode): one home
    // for that rule, so the lens does not keep a copy to drift from.
    expect(enteredCode('K7QM-2X9D')).toBe(enteredCode('k7qm2x9d').toUpperCase());
  });
});

describe('a token that no longer resolves', () => {
  it('answers 401 as a lost credential, not a lost connection, and clears the glass', async () => {
    storeToken('tok-a');
    const handler = vi.fn();
    onUnauthorized(handler);
    vi.stubGlobal('fetch', answer(401, { error: 'bad device token' }));

    const error = await api.current().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).revoked).toBe(true);
    expect(handler).toHaveBeenCalledTimes(1);

    // What the handler does: the same one reset, with no token left to present.
    const lens = previousIdentity();
    const closed = vi.fn();
    resetForToken(lens, '', { store: storeToken, closeSocket: closed });
    expect(storedToken().token).toBe('');
    expect(deviceToken()).toBe('');
    expect(closed).toHaveBeenCalled();
    // Everything that was the previous wearer's is gone, so the glass cannot keep painting it.
    expect(lens).toEqual(freshSession());
    expect(PAIRING_FAILURE.unpaired).toBe('this device was unpaired');
  });

  it('retires the socket without a retry, so a swap cannot report the old token as offline', () => {
    const made: FakeSocket[] = [];
    class FakeSocket {
      static readonly OPEN = 1;
      readyState = 0;
      binaryType = '';
      onopen: (() => void) | null = null;
      onclose: (() => void) | null = null;
      onmessage: ((e: { data: string }) => void) | null = null;
      closed = false;
      constructor() { made.push(this); }
      close() { this.closed = true; this.onclose?.(); }
      send() { /* nothing to send in a test */ }
    }
    vi.stubGlobal('WebSocket', FakeSocket);
    const onClose = vi.fn();
    const socket = new LensSocket(() => {}, { onClose });
    socket.connect();
    socket.dispose();
    expect(made[0]!.closed).toBe(true);
    expect(onClose).not.toHaveBeenCalled();
    // A disposed socket never reconnects, however it closed.
    expect(made).toHaveLength(1);
  });
});

describe('where the token lives', () => {
  it('keeps the legacy ?t= path exactly as it was', () => {
    (globalThis.location as { search: string }).search = '?t=dev-token';
    expect(deviceToken()).toBe('dev-token');
    expect(storedToken()).toEqual({ token: 'dev-token', source: 'legacy' });
    // Reloading without the query string still has it, which is what the QR flow relies on.
    (globalThis.location as { search: string }).search = '';
    expect(deviceToken()).toBe('dev-token');
    expect(ignoredUrlToken()).toBe('');
  });

  it('does not let a stale ?t= silently replace a paired token', () => {
    storeToken('paired-token');
    (globalThis.location as { search: string }).search = '?t=stale-dev-token';
    expect(deviceToken()).toBe('paired-token');
    expect(storedToken()).toEqual({ token: 'paired-token', source: 'paired' });
    // Ignored, and the dev build says so rather than looking broken.
    expect(ignoredUrlToken()).toBe('stale-dev-token');
  });

  it('a pairing written after a dev token replaces it, marker and all', () => {
    storeToken('dev-token', 'legacy');
    storeToken('paired-token');
    expect(storedToken()).toEqual({ token: 'paired-token', source: 'paired' });
    storeToken('');
    expect(storedToken()).toEqual({ token: '', source: 'none' });
  });
});

describe('resetForToken', () => {
  it('leaves nothing of the first identity behind', () => {
    const lens = previousIdentity();
    expect(JSON.stringify(lens)).toContain('sam');
    const closed = vi.fn();
    const written: string[] = [];
    resetForToken(lens, 'tok-b', { store: (t) => { written.push(t); storeToken(t); }, closeSocket: closed });

    expect(written).toEqual(['tok-b']);
    expect(closed).toHaveBeenCalledTimes(1);
    // Wholesale replacement, not field-by-field: a field added later cannot be forgotten.
    expect(lens).toEqual(freshSession());
    for (const field of [
      'widget', 'page', 'selected', 'row', 'launchedFrom', 'closedId', 'shown', 'shownId', 'sidebarOpen', 'sidebarSel',
      'pendingConfirm', 'home', 'homeKey', 'clockOffset', 'shownHero', 'shownBody', 'pageHasDigits', 'expiredOnGlass',
      'listening', 'echo', 'idleIndex', 'pulses', 'tickGeneration',
    ] as const) {
      expect(lens[field], field).toEqual(freshSession()[field]);
    }
    expect(JSON.stringify(lens)).not.toContain('sam');
    expect(JSON.stringify(lens)).not.toContain('w1');
  });

  it('closes the socket before it fetches with the new token', () => {
    const order: string[] = [];
    const lens = freshSession();
    resetForToken(lens, 'tok-b', {
      store: () => { order.push('store'); },
      closeSocket: () => { order.push('close'); },
    });
    expect(order).toEqual(['close', 'store']);
  });
});

describe('the pairing state of home', () => {
  it('is home in the same three bands: the name, `not paired`, where the code goes, and what it waits on', () => {
    const page = pairingPage();
    const box = (id: number) => page.textObject.find((t) => t.containerID === id)!;
    expect(page.containerTotalNum).toBe(4);
    expect(page.textObject).toHaveLength(4);
    expect(page.menuMap).toEqual({});
    expect(page.listObject).toBeUndefined();

    const title = box(1);
    expect(title.content).toContain(HOME_TITLE);
    expect(title.content).toContain(PAIRING.state);

    expect(box(2).content).toBe(centre(fitWords(PAIRING.ask, INNER_W)));
    expect(box(6).content).toBe(centre(fitWords(PAIRING.where, INNER_W)));
    expect(box(6).textColor).toBeLessThan(box(2).textColor!);
    expect(box(3).content).toBe(fitWords(PAIRING.hint, INNER_W));
  });

  it('says the phone has the keyboard and never advertises hold, which creates nothing here', () => {
    const said = Object.values(PAIRING).join(' ');
    expect(said).toContain('even app');
    expect(said).not.toMatch(/\bhold\b/i);
    expect(said).not.toMatch(/\btype\b/i);
    // The result and failure vocabulary is Eyes' five, no invented line among them.
    expect(PAIRING).toEqual({
      state: 'not paired', paired: 'paired', ask: 'pair this device',
      where: 'enter the code in the even app', hint: 'waiting for the phone',
    });
  });
});
