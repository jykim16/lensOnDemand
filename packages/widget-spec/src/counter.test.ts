import { getTextWidth } from '@evenrealities/pretext';
import { describe, expect, it } from 'vitest';
import {
  applyOp, BRIGHTNESS, counterRows, hintText, HINT_SEPARATOR, IDS, INNER_W, LIST_ROW_PX, listRows, renderPage,
  SELECTED_COUNTER, selectionRows, usesListBody, WidgetSchema, withDefaults, withSelection, type Widget,
} from './index.js';

const widget = (spec: Record<string, unknown>) => withDefaults(WidgetSchema.parse({ bindings: {}, ...spec }));

const gameNight = (labels: string[], values = labels.map(() => 0)): Widget =>
  widget({
    id: 's',
    type: 'counter',
    title: 'game night',
    counters: labels.map((label, i) => ({ id: `c${i}`, label, value: values[i] })),
  });

const pair = () => gameNight(['jonathan', 'sam'], [7, 5]);
const four = () => gameNight(['jonathan', 'sam', 'priya', 'alex'], [7, 5, 0, 0]);

describe('two players keep the up/down mapping', () => {
  it('binds a swipe to each player and nothing to tap', () => {
    const b = pair().bindings;
    expect(b.swipeUp).toEqual({ op: 'counter.add', counterId: 'c0', delta: 1 });
    expect(b.swipeDown).toEqual({ op: 'counter.add', counterId: 'c1', delta: 1 });
    expect(b.doublePress).toEqual({ op: 'counter.undo' });
    expect(b.press).toBeUndefined();
  });

  it('adds to the counter the gesture names, whichever row is selected', () => {
    const w = { ...pair(), selected: 1 };
    expect(applyOp(w, { op: 'counter.add', counterId: 'c0', delta: 1 }).widget?.counters).toEqual([
      { id: 'c0', label: 'jonathan', value: 8 },
      { id: 'c1', label: 'sam', value: 5 },
    ]);
  });

  it('is still a text body, so the scores sit in one aligned block', () => {
    expect(usesListBody(pair())).toBe(false);
    const page = renderPage(pair());
    expect(page.listObject).toBeUndefined();
    expect(page.textObject).toHaveLength(3);
  });
});

describe('three or four players are a firmware list', () => {
  it('leaves the swipes to the list and puts one point on tap', () => {
    for (const w of [gameNight(['a', 'b', 'c']), four()]) {
      const b = w.bindings;
      expect(b.press).toEqual({ op: 'counter.add', counterId: SELECTED_COUNTER, delta: 1 });
      expect(b.doublePress).toEqual({ op: 'counter.undo' });
      expect(b.swipeUp).toBeUndefined();
      expect(b.swipeDown).toBeUndefined();
      expect(usesListBody(w)).toBe(true);
      expect(selectionRows(w)).toBe(w.counters!.length);
    }
  });

  it('drops a fixed-counter binding the widget brought along, so a tap cannot land on the wrong player', () => {
    const w = widget({
      id: 's',
      type: 'counter',
      title: 'game night',
      counters: ['a', 'b', 'c', 'd'].map((label, i) => ({ id: `c${i}`, label, value: 0 })),
      bindings: {
        press: { op: 'counter.add', counterId: 'c0', delta: 1 },
        swipeUp: { op: 'counter.add', counterId: 'c1', delta: 1 },
      },
    });
    expect(w.bindings.press).toEqual({ op: 'counter.add', counterId: SELECTED_COUNTER, delta: 1 });
    expect(w.bindings.swipeUp).toBeUndefined();
  });

  it('adds to the selected player, and undo takes it back off the same one', () => {
    const tapped = applyOp({ ...four(), selected: 2 }, { op: 'counter.add', counterId: SELECTED_COUNTER, delta: 1 });
    expect(tapped.widget?.counters?.map((c) => c.value)).toEqual([7, 5, 1, 0]);
    // The selection comes back on the widget so the rebuilt list keeps its row.
    expect(tapped.widget?.selected).toBe(2);
    expect(applyOp(tapped.widget!, { op: 'counter.undo' }).widget?.counters?.map((c) => c.value)).toEqual([7, 5, 0, 0]);
  });

  it('clamps a selection past the last player instead of going silent', () => {
    const w = withSelection(four(), 9);
    expect(w.selected).toBe(3);
    expect(applyOp(w, { op: 'counter.add', counterId: SELECTED_COUNTER, delta: 1 }).widget?.counters?.[3]?.value).toBe(1);
    expect(applyOp({ ...four(), selected: 0 }, { op: 'counter.add', counterId: SELECTED_COUNTER, delta: 1 }).widget?.counters?.[0]?.value).toBe(8);
  });

  it('renders the body as a list of every player, one event capture, in play order', () => {
    const page = renderPage(four());
    expect(page.listObject).toHaveLength(1);
    const list = page.listObject![0]!;
    expect(list.containerID).toBe(IDS.body);
    expect(list.isEventCapture).toBe(1);
    expect(list.itemContainer.itemCount).toBe(4);
    expect(list.height).toBe(listRows() * LIST_ROW_PX);
    expect(page.itemOrder).toEqual([0, 1, 2, 3]);
    expect(page.textObject.map((t) => t.containerName)).toEqual(['title', 'hint']);
    for (const row of list.itemContainer.itemName) expect(getTextWidth(row)).toBeLessThanOrEqual(INNER_W - 16);
  });

  it('keeps every list row inside the firmware 63-byte row cap, still column-aligned', () => {
    const w = gameNight(['Jonathan', 'Sam', 'Priya', 'Alex'], [7, 5, 12, 3]);
    const rows = renderPage(w).listObject![0]!.itemContainer.itemName;
    for (const row of rows) expect(new TextEncoder().encode(row).length).toBeLessThanOrEqual(63);
    const ends = rows.map((row) => getTextWidth(row.replace(' ●', '')));
    for (const end of ends) expect(Math.abs(end - ends[0]!)).toBeLessThanOrEqual(getTextWidth(' '));
    expect(rows[2]).toMatch(/^Priya +12 ●$/);
  });

  it('only takes the selection when a widget has rows to select', () => {
    expect(withSelection(pair(), 1).selected).toBe(1);
    expect(withSelection(widget({ id: 'x', type: 'text', title: 'hi', body: '' }), 3).selected).toBeUndefined();
  });
});

describe('the score column', () => {
  const scores = (w: Widget) => counterRows(w).map((row) => row.replace(` ${'●'}`, ''));

  it('right-aligns every score to the same measured column', () => {
    const w = gameNight(['jonathan', 'sam', 'priya', 'alex'], [7, 5, 12, 3]);
    const ends = scores(w).map((row) => getTextWidth(row));
    // The column is filled with whole spaces, so a score lands within one space of it.
    const jitter = getTextWidth(' ');
    for (const end of ends) expect(Math.abs(end - ends[0]!)).toBeLessThanOrEqual(jitter);
    // The column sits one mark's width in from the inner edge, and keeps it when nobody leads.
    const markPx = getTextWidth('●') + 2 * getTextWidth(' ');
    expect(ends[0]).toBeLessThan(INNER_W);
    expect(INNER_W - markPx - ends[0]!).toBeLessThanOrEqual(getTextWidth(' '));
    const unled = scores(four()).map((row) => getTextWidth(row));
    for (const end of unled) expect(Math.abs(end - unled[0]!)).toBeLessThanOrEqual(jitter);
  });

  it('marks the leader with one dot, and only the leader', () => {
    const rows = counterRows(gameNight(['jonathan', 'sam', 'priya', 'alex'], [7, 5, 12, 3]));
    const led = rows.filter((r) => r.includes('●'));
    expect(led).toHaveLength(1);
    expect(led[0]).toMatch(/^priya +12 ●$/);
    expect(counterRows(gameNight(['a', 'b', 'c', 'd'])).some((r) => r.includes('●'))).toBe(false);
  });

  it('marks nobody on a tie, or on a board where everyone is on zero', () => {
    expect(counterRows(gameNight(['jonathan', 'sam', 'priya'], [4, 4, 1])).filter((r) => r.includes('●'))).toHaveLength(0);
    expect(counterRows(gameNight(['a', 'b', 'c', 'd'])).filter((r) => r.includes('●'))).toHaveLength(0);
  });

  it('keeps a long name inside the column instead of pushing the score off the row', () => {
    const w = gameNight(['the neighbour from number nine who always arrives late and brings crisps and dips', 'sam', 'priya'], [3, 1, 0]);
    for (const row of counterRows(w)) expect(getTextWidth(row)).toBeLessThanOrEqual(INNER_W);
    expect(counterRows(w)[0]).toContain('…');
  });

  it('draws the 2-player board at the content level, the leader mark included', () => {
    const page = renderPage(pair());
    const body = page.textObject.find((t) => t.containerName === 'body')!;
    expect(body.content).toBe(counterRows(pair()).join('\n'));
    expect(body.content.split('\n')[0]).toMatch(/^jonathan +\d+ ●$/);
    expect(body.textColor).toBe(BRIGHTNESS.content);
  });
});

describe('hints name the player', () => {
  it('says which player a point goes to on a four-player board', () => {
    // Undo only advertises itself once there is a point to take back (render.ts showsHint).
    const scored = { undo: [{ counterId: 'c2', delta: 1 }] };
    expect(hintText({ ...four(), ...scored, selected: 2 })).toBe(`tap +1 priya${HINT_SEPARATOR}2× undo`);
    expect(hintText({ ...four(), ...scored, selected: 3 })).toBe(`tap +1 alex${HINT_SEPARATOR}2× undo`);
    expect(hintText({ ...four(), selected: 2 })).toBe('tap +1 priya');
  });

  it('names the player whose row carries the border, from a fresh board on', () => {
    expect(hintText(four())).toBe('tap +1 jonathan');
  });

  it('names each player on the two-player up/down board', () => {
    const hint = hintText({ ...pair(), undo: [{ counterId: 'c0', delta: 1 }] });
    expect(hint).toContain('+1 jonathan');
    expect(hint).toContain('+1 sam');
    expect(getTextWidth(hint)).toBeLessThanOrEqual(INNER_W);
  });

  it('follows the selection the ops layer stored, so the band and the row agree', () => {
    const tapped = applyOp({ ...four(), selected: 1 }, { op: 'counter.add', counterId: SELECTED_COUNTER, delta: 1 }).widget!;
    expect(hintText(tapped)).toContain('+1 sam');
    // The scored player is drawn on row 1, where the firmware puts the border.
    const page = renderPage(tapped);
    expect(page.itemOrder).toEqual([1, 2, 3, 0]);
    expect(page.listObject![0]!.itemContainer.itemName[0]).toMatch(/^sam +6$/);
  });

  it('keeps the player just scored on the border row, so the next tap scores them again', () => {
    const one = applyOp({ ...four(), selected: 2 }, { op: 'counter.add', counterId: SELECTED_COUNTER, delta: 1 }).widget!;
    expect(renderPage(one).listObject![0]!.itemContainer.itemName[0]).toMatch(/^priya +1$/);
    // The lens sends the row the border is on (row 1), and the shared layer resolves it.
    const two = applyOp(withSelection(one, 0), { op: 'counter.add', counterId: SELECTED_COUNTER, delta: 1 }).widget!;
    expect(two.counters?.map((c) => c.value)).toEqual([7, 5, 2, 0]);
    expect(hintText(two)).toContain('+1 priya');
  });
});
