import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BRIGHTNESS, centre, fitWords, glyphFor, hintText, homeAskBody, INNER_W, LIBRARY_RESULT, stateIndicator } from '@lod/widget-spec';
import { ERROR_MS, HINTS, HintChannel, IDLE_EXAMPLES, type Hint } from '../src/hints.js';

const CHECKLIST = {
  id: 'w1', type: 'checklist' as const, title: 'groceries',
  items: [{ id: 'a', label: 'milk' }, { id: 'b', label: 'eggs' }],
  bindings: { press: { op: 'item.toggle' as const } },
};

describe('hint band states', () => {
  it('takes every mark from the renderer glyph table', () => {
    expect(HINTS.listening().text).toBe(`${glyphFor('listening')} listening`);
    expect(HINTS.thinking().text).toBe(`${glyphFor('thinking')} thinking`);
    expect(HINTS.heard('eggs and milk').text).toBe(`${glyphFor('thinking')} eggs and milk`);
    expect(HINTS.error('nope').text).toBe(`${glyphFor('error')} nope`);
    for (const { text } of [HINTS.listening(), HINTS.thinking(), HINTS.offline(), HINTS.error('nope')]) {
      expect(text).not.toMatch(/[\u2713\u2715]/); // the G2 font has no ✓ or ✕
    }
  });

  it('keeps states at chrome and errors at content brightness', () => {
    expect(HINTS.listening().color).toBe(BRIGHTNESS.chrome);
    expect(HINTS.thinking().color).toBe(BRIGHTNESS.chrome);
    expect(HINTS.offline().color).toBe(BRIGHTNESS.chrome);
    expect(HINTS.error('nope').color).toBe(BRIGHTNESS.content);
  });

  it('says the lens is offline in words, not a glyph', () => {
    expect(HINTS.offline().text).toBe('offline  ·  retrying');
  });

  it('fits a long reason to the band and ends with the lens ellipsis', () => {
    const { text } = HINTS.error(`couldn't archive  ·  ${'the gmail connection expired and needs reconnecting '.repeat(3)}`);
    expect(fitWords(text, INNER_W)).toBe(text);
    expect(text.endsWith(glyphFor('ellipsis'))).toBe(true);
    expect(text.endsWith('...')).toBe(false);
  });
});

describe('HintChannel', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const channel = () => {
    const painted: Hint[] = [];
    const c = new HintChannel((h) => painted.push(h), () => 'tap check');
    return { c, last: () => painted[painted.length - 1]! };
  };

  it('falls back to the widget hint after a flash', () => {
    const { c, last } = channel();
    c.flash(HINTS.error('nope'), ERROR_MS);
    expect(last().text).toBe(`${glyphFor('error')} nope`);
    vi.advanceTimersByTime(ERROR_MS - 1);
    expect(last().text).toBe(`${glyphFor('error')} nope`);
    vi.advanceTimersByTime(1);
    expect(last()).toEqual({ text: 'tap check', color: BRIGHTNESS.chrome });
  });

  it('lets a flash win and then returns to the state that was held', () => {
    const { c, last } = channel();
    c.hold(HINTS.listening());
    expect(last().text).toBe(`${glyphFor('listening')} listening`);
    c.flash(HINTS.error('nope'));
    expect(last().text).toBe(`${glyphFor('error')} nope`);
    vi.advanceTimersByTime(ERROR_MS);
    expect(last().text).toBe(`${glyphFor('listening')} listening`);
  });

  it('holds a state until released and drops everything on a new widget', () => {
    const { c, last } = channel();
    c.hold(HINTS.offline());
    vi.advanceTimersByTime(60_000);
    expect(last().text).toBe('offline  ·  retrying');
    c.release();
    expect(last().text).toBe('tap check');
    c.hold(HINTS.thinking());
    c.flash(HINTS.error('nope'));
    c.clear();
    expect(last().text).toBe('tap check');
    vi.advanceTimersByTime(ERROR_MS * 2);
    expect(last().text).toBe('tap check');
  });
});

describe('base hint', () => {
  it('comes from the renderer, with names for the confirm prompt', () => {
    expect(hintText(CHECKLIST, { confirm: 'Archive' })).toContain('tap again to archive');
    expect(hintText(CHECKLIST, { confirm: 'Archive' })).toContain(`${glyphFor('doublePress')} cancel`);
  });

  it('offers the one gesture that always works on a page with nothing bound', () => {
    expect(hintText({ id: 'idle', type: 'text', title: 'lens on demand', body: 'hi', bindings: {} }))
      .toBe(`${glyphFor('hold')} ask`);
  });

  it('leaves the title band to the renderer, status slot and all', () => {
    expect(stateIndicator(CHECKLIST)).toBe('0/2');
    expect(hintText(CHECKLIST)).not.toContain('0/2');
  });
});

describe('idle', () => {
  it('rotates three example sentences, each centred by measurement', () => {
    expect(IDLE_EXAMPLES).toHaveLength(3);
    for (const example of IDLE_EXAMPLES) {
      expect(homeAskBody(example).split('\n').pop()).toBe(centre(example));
    }
  });

  it('says the library could not be read, so it cannot be mistaken for an empty one', () => {
    expect(HINTS.unreadable().text).toBe(fitWords(LIBRARY_RESULT.unreadable, INNER_W));
    expect(HINTS.unreadable().text).toContain("couldn't read your saved widgets");
  });

  it('names a widget the library no longer has, in the refused grammar', () => {
    expect(HINTS.gone('agenda').text).toBe(fitWords(LIBRARY_RESULT.gone('agenda'), INNER_W));
    expect(HINTS.gone('agenda').text).toContain(`${glyphFor('error')} agenda is gone`);
    expect(HINTS.gone('agenda').color).toBe(BRIGHTNESS.content);
  });
});
