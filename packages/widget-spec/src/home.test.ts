import { describe, expect, it } from 'vitest';
import {
  anchorHome, glyphFor, HOME_LIBRARY_MAX, HOME_STATE_SAVED, homeBorderRow, homeHintBand, homeHintText, homePage,
  homeRowAt, homeRows, homeStatus, HINT_SEPARATOR, listRows, HOME_HINT, HOME_HINT_ROWS, type HomeRow, type HomeState,
} from '../src/index.js';

const row = (id: string, name = id): HomeRow => ({ id, name });
const home = (rows: HomeRow[], border: string | null = null): HomeState => anchorHome({ rows, border }, border);

/** The library the payload would carry: deliberately unsorted, so name order is the renderer's doing. */
const library = (n: number): HomeRow[] =>
  [...Array(n).keys()].map((i) => row(`id-${i}`, `widget ${String(i).padStart(2, '0')}`));

describe('home with a library', () => {
  it('draws the library as rows in name order', () => {
    const page = homePage(home([row('c', 'calls'), row('a', 'agenda'), row('b', 'bins')]));
    expect(page.listObject).toHaveLength(1);
    expect(page.listObject![0]!.itemContainer.itemName).toEqual(['agenda', 'bins', 'calls']);
    expect(page.listObject![0]!.itemContainer.isItemSelectBorderEn).toBe(1);
  });

  it('caps a long library at twenty rows', () => {
    const page = homePage(home(library(26)));
    expect(page.listObject![0]!.itemContainer.itemCount).toBe(HOME_LIBRARY_MAX);
    expect(homeRows(home(library(26)))).toHaveLength(20);
  });

  it('draws five rows of room and a page indicator when the library runs past them', () => {
    const page = homePage(home(library(8)));
    expect(page.listObject![0]!.height).toBe(listRows() * 40);
    expect(page.listObject![0]!.itemContainer.itemCount).toBe(8);
    expect(homeHintBand(home(library(8)))).toContain(glyphFor('triDown'));
    expect(homeHintBand(home(library(8)))).not.toContain(glyphFor('triUp'));
  });

  it('is silent in the gutter when the library fits', () => {
    const band = homeHintBand(home(library(3)));
    expect(band).not.toContain(glyphFor('triUp'));
    expect(band).not.toContain(glyphFor('triDown'));
  });

  it('states the count of saved widgets, never a name', () => {
    expect(homeStatus(home(library(3)))).toBe(HOME_STATE_SAVED(3));
    expect(homePage(home(library(3))).textObject[0]!.content).toContain('3 saved');
  });

  it('shows a session state before the count, and nothing at all when empty', () => {
    const offline = { ...home(library(3)), status: 'offline' };
    expect(homeStatus(offline)).toBe('offline');
    expect(homeStatus(home([]))).toBe('');
  });

  it('names the border and open, and asks by hold, in the band', () => {
    const band = homeHintText(home(library(3)));
    expect(band).toBe(HOME_HINT_ROWS);
    for (const verb of ['↑ ↓', 'open', 'ask']) expect(band).toContain(verb);
    expect(band).not.toContain('menu');
  });

  it('gives home no menu and no bindings, because home is not a widget', () => {
    const page = homePage(home(library(3)));
    expect(page.menuObject).toBeUndefined();
    expect(page.menuMap).toEqual({});
  });

  it('draws the ask posture with today\'s body and band when nothing is saved', () => {
    const page = homePage({ rows: [], border: null, ask: '12-minute pasta timer' });
    expect(page.listObject).toBeUndefined();
    const body = page.textObject.find((t) => t.containerName === 'body')!;
    // One centred sentence on the body's middle row, as the idle page has always drawn it.
    expect(body.content.split('\n').pop()!.trim()).toBe('12-minute pasta timer');
    expect(body.content.split('\n').pop()!.startsWith(' ')).toBe(true);
    expect(homeHintText({ rows: [], border: null })).toBe(HOME_HINT);
    expect(homeStatus({ rows: [], border: null })).toBe('');
    expect(page.menuObject).toBeUndefined();
  });
});

describe('home remembers its border', () => {
  it('draws the bordered row first, then the rest in name order around it', () => {
    const state = home([row('a', 'agenda'), row('b', 'bins'), row('c', 'calls'), row('d', 'dates')], 'c');
    expect(homePage(state).listObject![0]!.itemContainer.itemName).toEqual(['calls', 'dates', 'agenda', 'bins']);
    expect(homeBorderRow(state)).toBe(0);
  });

  it('keeps the border on the same widget by id when the library is re-sorted or renamed', () => {
    const before = home([row('a', 'agenda'), row('b', 'bins'), row('c', 'calls')], 'c');
    const after = anchorHome({ ...before, rows: [row('c', 'zebra'), row('a', 'agenda'), row('b', 'bins')] }, before.border);
    expect(after.border).toBe('c');
    expect(homePage(after).listObject![0]!.itemContainer.itemName[0]).toBe('zebra');
  });

  it('falls back to the first row when the bordered widget is gone', () => {
    const before = home([row('a', 'agenda'), row('b', 'bins')], 'b');
    const after = anchorHome({ ...before, rows: [row('a', 'agenda')] }, before.border);
    expect(after.border).toBe('a');
  });

  it('maps a drawn row back to the widget at it', () => {
    const state = home([row('a', 'agenda'), row('b', 'bins'), row('c', 'calls')], 'b');
    expect(homeRowAt(state, 0)?.id).toBe('b');
    expect(homeRowAt(state, 1)?.id).toBe('c');
    expect(homeRowAt(state, 2)?.id).toBe('a');
  });

  it('keeps the painted order while the firmware scrolls, and its gutter tells the truth', () => {
    const eight = home(library(8), 'id-0');
    // The wearer scrolled five rows down: the border moved, the page did not rebuild.
    const scrolled = { ...eight, border: 'id-5' };
    expect(homeBorderRow(scrolled)).toBe(5);
    const band = homeHintBand(scrolled);
    expect(band).toContain(glyphFor('triUp'));
    expect(band).toContain(glyphFor('triDown'));
    // At the end of the library only the up triangle is left.
    const atEnd = { ...eight, border: 'id-7' };
    expect(homeHintBand(atEnd)).toContain(glyphFor('triUp'));
    expect(homeHintBand(atEnd)).not.toContain(glyphFor('triDown'));
  });

  it('separates the band\'s verbs the way every other band does', () => {
    expect(homeHintText(home(library(2))).split(HINT_SEPARATOR)).toHaveLength(3);
  });

  it('leaves the ask posture alone for a library the payload got wrong', () => {
    const junk = { ...home([]), rows: [{ id: '', name: 'x' }, { id: 'y', name: '  ' }] as HomeRow[] };
    expect(homeRows(junk)).toEqual([]);
    expect(homePage(junk).listObject).toBeUndefined();
  });
});
