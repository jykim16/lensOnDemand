import { describe, expect, it } from 'vitest';
import { AgentWidgetSchema, AGENT_FORMATS, FORMATS, SIDEBAR_SELECT_FIELDS, toWidget, type AgentWidget } from '@lod/widget-spec';
import tasks from '@lod/plugin-tasks';
import { buildAgent } from '../src/agent.js';

/**
 * The prompt and the output type are one artefact (Eyes, 2026-11-25). The schema *is* the model's
 * output type, so a capability the prompt names but the schema cannot emit is a sentence the model
 * can only fail at — tonight's wall. Each row below is a capability: the wording that teaches it,
 * and a widget that proves the schema accepts what the wording asks for. Either half drifting
 * breaks the test, which is the point.
 */

const agent = () => buildAgent({
  apiKey: 'unused', model: 'unused', mode: 'studio', library: [], current: null, connected: [],
});
const instructions = String(agent().instructions);
/** The same words with the array's line breaks flattened: wrapping is not part of what is pinned. */
const flat = instructions.replace(/\s+/g, ' ');

/** The strict shape, filled: a model emits every key, so only what a case sets is spelled here. */
const output = (spec: Record<string, unknown>): AgentWidget => AgentWidgetSchema.parse({
  type: 'list', title: 'w', body: null, pages: null, countdownSeconds: null, figureMode: null,
  items: null, counters: null, bindings: [], menu: null, sidebar: null, source: null, ...spec,
});
const row = (spec: Record<string, unknown>): Record<string, unknown> => ({
  label: 'a', done: null, ref: null, value: null, domain: null, format: null, open: null, action: null, rows: null, ...spec,
});
const prose = (spec: Record<string, unknown>): Record<string, unknown> =>
  ({ title: null, body: null, pages: null, target: null, ...spec });
const panelRow = (spec: Record<string, unknown>): Record<string, unknown> =>
  ({ label: 'a', action: null, open: null, region: null, value: null, ...spec });
const domain = (spec: Record<string, unknown>): Record<string, unknown> =>
  ({ kind: 'bool', min: null, max: null, step: null, wrap: null, options: null, ...spec });

const ACCEPTED = (spec: Record<string, unknown>): boolean => {
  try {
    toWidget(output(spec), { id: 'w' });
    return true;
  } catch {
    return false;
  }
};

type Capability = { name: string; says: string[]; accepts: () => boolean };

const CAPABILITIES: Capability[] = [
  {
    name: 'a row carries a value in a domain',
    says: ['A row that carries something carries a value and a domain:', '{kind:"bool"}', '{kind:"range",min,max,step}', '{kind:"enum",options:[{id,label,glyph}]}'],
    accepts: () => ACCEPTED({ items: [
      row({ label: 'milk', value: false, domain: domain({ kind: 'bool' }) }),
      row({ label: 'priya', value: 3, domain: domain({ kind: 'range', min: 0, max: 9, step: 1 }) }),
      row({ label: 'sam', value: 'busy', domain: domain({ kind: 'enum', options: [{ id: 'busy', label: 'busy', glyph: null }] }) }),
    ] }),
  },
  {
    name: 'a row names a format',
    says: ['glyphPair, integer, pips, letter, bar,', 'clock, duration, percent, enumLabel'],
    accepts: () => ACCEPTED({ items: [row({ label: 'risotto', value: 3, domain: domain({ kind: 'range', min: 0, max: 5, step: 1 }), format: 'pips' })] }),
  },
  {
    name: 'a row opens prose',
    says: ['a row with open shows its prose in the panel itself'],
    accepts: () => ACCEPTED({ items: [row({ label: 'Bar Centrale', open: prose({ body: 'quiet before ten' }) })] }),
  },
  {
    name: 'a card answers itself in the panel, with its own open',
    says: ['its label is the question', 'card\'s own open, open.body (open.pages when it runs long) with open.target "sidebar"'],
    accepts: () => ACCEPTED({ items: [
      row({ label: '7 × 8', open: prose({ body: '56', target: 'sidebar' }) }),
      row({ label: '√81', open: prose({ body: '9', target: 'sidebar' }) }),
    ] }),
  },
  {
    name: 'a card carries rows only when it carries several actions',
    says: ['Give a card items[].rows only when the card carries several actions instead of an answer'],
    accepts: () => ACCEPTED({ items: [row({ label: 'priya · invoice', rows: [
      panelRow({ label: 'reply', action: { op: 'plugin.call', plugin: 'gmail', tool: 'reply', argsJson: '{}', confirm: false } }),
      panelRow({ label: 'archive', action: { op: 'plugin.call', plugin: 'gmail', tool: 'archive', argsJson: '{}', confirm: false } }),
    ] })] }),
  },
  {
    name: 'the label names the card, never the answer or the panel',
    says: ['never a column of', 'never a row labelled "Answer"', 'a label that names the panel names nothing the wearer is looking'],
    accepts: () => ACCEPTED({ items: [
      row({ label: '7 × 8', open: prose({ body: '56', target: 'sidebar' }) }),
      row({ label: '√81', rows: [panelRow({ label: '√81', open: prose({ body: '9' }) })] }),
    ] }),
  },
  {
    name: 'the ask decides the shape, and a noun in it does not',
    says: ['What a sentence becomes. The ask decides the shape, never a noun inside it:', '"explain flashcards", "teach me about X", "what is the water cycle", an article, a note | reader'],
    accepts: () => ACCEPTED({ type: 'reader', title: 'flashcards', pages: ['A card holds a question, and its answer is behind it.'] }),
  },
  {
    name: 'a widget has a panel of rows',
    says: ["A widget's own panel is sidebar.rows", 'a command (action)', 'a peek (open, with', 'region "body" only for the rare row that deliberately replaces the page'],
    accepts: () => ACCEPTED({
      items: [row({ label: 'a' })],
      sidebar: {
        hook: null,
        rows: [
          panelRow({ label: 'archive', action: { op: 'plugin.call', plugin: 'gmail', tool: 'archive', argsJson: '{}', confirm: false } }),
          panelRow({ label: 'message', open: prose({ body: 'the invoice' }) }),
          panelRow({ label: 'summary', open: prose({ body: 'you are on sheet 2' }), region: 'body' }),
        ],
      },
    }),
  },
  {
    name: 'a panel points a field',
    says: ['sidebar.hook.select "selected", "filter", "sort" or "format" on a list', '"page" or "format"', '"timezone" or "format" on a figure'],
    accepts: () => ACCEPTED({
      type: 'reader', title: 'the tunnel', pages: ['one', 'two'],
      sidebar: { hook: { applyTo: null, select: 'page' }, rows: [panelRow({ label: 'one' }), panelRow({ label: 'two' })] },
    }),
  },
  {
    name: 'a figure is a countdown, a stopwatch or a clock',
    says: ['"stopwatch" (time taken, no duration) and "clock" (the time of day)'],
    accepts: () => ACCEPTED({ type: 'countdown', title: 'stopwatch', figureMode: 'stopwatch' })
      && ACCEPTED({ type: 'countdown', title: 'clock', figureMode: 'clock' })
      && ACCEPTED({ type: 'countdown', title: 'tea', figureMode: 'countdown', countdownSeconds: 180 }),
  },
  {
    name: 'a figure’s presets set the duration',
    says: ['{op:"timer.set",seconds} starts a countdown over at that duration', '{op:"timer.add",seconds} moves it by that much', '{op:"timer.lap"}'],
    accepts: () => ACCEPTED({
      type: 'countdown', title: 'focus', countdownSeconds: 1500,
      sidebar: { hook: null, rows: [panelRow({ label: '25 min', action: { op: 'timer.set', seconds: 1500 } })] },
    }),
  },
  {
    name: 'a reader is authored as pages',
    says: ["A reader's pages are the text one page at a time"],
    accepts: () => ACCEPTED({ type: 'reader', title: 'the tunnel', pages: ['one', 'two'] }),
  },
  {
    name: 'a plugin widget carries its source',
    says: ['source is {plugin, tool, argsJson, ttlSec}', 'An inbox is a gmail-sourced list with one item per message'],
    accepts: () => ACCEPTED({
      items: [row({ label: 'priya · invoice', ref: 'm1' })],
      source: { plugin: 'gmail', tool: 'search', argsJson: '{"query":"is:unread","max":1}', ttlSec: 60 },
    }),
  },
];

describe('every capability the prompt teaches is one the schema accepts', () => {
  for (const c of CAPABILITIES) {
    it(c.name, () => {
      for (const phrase of c.says) expect(instructions).toContain(phrase);
      expect(c.accepts()).toBe(true);
    });
  }

  it('names every format the registry draws, and only those', () => {
    for (const name of AGENT_FORMATS) expect(instructions).toContain(name);
    expect([...AGENT_FORMATS].sort()).toEqual(Object.keys(FORMATS).sort());
  });

  it('names every field a panel may select', () => {
    for (const field of SIDEBAR_SELECT_FIELDS) expect(instructions).toContain(`"${field}"`);
  });

  it('says the panel owns the double click both ways, and that the moved default is not the model\'s to add', () => {
    // The rule the runtime enforces (withDefaults): the panel spends the double click, the type's
    // old double-click action moves to the panel's first row only when nothing else reaches it,
    // and a moved default is the host's row — an authored one would be a second way to do it.
    expect(flat).toContain('A widget with a panel owns the double click both ways: bind no doublePress on it');
    expect(flat).toContain(
      "the type's old double-click action moves into the panel's first row only when no other remaining gesture reaches it",
    );
  });

  it('still retires the counter as an authored type', () => {
    expect(instructions).toContain('Never author a counter widget');
  });
});
