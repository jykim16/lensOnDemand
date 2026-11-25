import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BRIGHTNESS, centre, fitWords, glyphFor, hintText, INNER_W, titleStatus } from '@lod/widget-spec';
import { baseHint, ERROR_MS, HINTS, HintChannel, IDLE_EXAMPLES, idleBody, idleWidget, type Hint } from '../src/hints.js';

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
    expect(baseHint(CHECKLIST)).toBe(hintText(CHECKLIST));
    expect(baseHint(CHECKLIST)).toContain('check');
    expect(baseHint(CHECKLIST, 'Archive')).toContain('tap again to archive');
    expect(baseHint(CHECKLIST, 'Archive')).toContain(`${glyphFor('doublePress')} cancel`);
  });

  it('offers the one gesture that always works on the idle page', () => {
    expect(baseHint(idleWidget())).toBe(`${glyphFor('hold')} ask`);
  });

  it('leaves the title band to the renderer, status slot and all', () => {
    expect(titleStatus(CHECKLIST)).toBe('0/2');
    expect(baseHint(CHECKLIST)).not.toContain('0/2');
  });
});

describe('idle', () => {
  it('rotates three example sentences, each centred by measurement', () => {
    expect(IDLE_EXAMPLES).toHaveLength(3);
    for (let i = 0; i < 3; i++) {
      const line = idleBody(i).split('\n').pop()!;
      expect(line).toBe(centre(IDLE_EXAMPLES[i]!));
    }
    expect(idleBody(3)).toBe(idleBody(0));
    expect(idleWidget(1).body).toBe(idleBody(1));
    expect(idleWidget(1).title).toBe('lens on demand');
  });
});
