import { describe, expect, it } from 'vitest';
import {
  AgentWidgetSchema, AGENT_FORMATS, FORMATS, SIDEBAR_SELECT_FIELDS, glyphFor, HINT_SEPARATOR, hintText, toWidget,
  withDefaults, type AgentWidget,
} from '@lod/widget-spec';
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
  {
    name: 'a row’s gesture follows its cell’s domain',
    says: [
      'A row\'s gesture follows its', 'cell\'s domain: a range cell binds {op:"item.add",delta}',
      'a bool cell', '{op:"item.toggle"}, and an enum cell {op:"value.next"} and {op:"value.prev"}',
      'item.add on a row with nothing to', 'count advertises an increment the row cannot do, and the hint band is the only instruction the wearer gets',
    ],
    accepts: () => ACCEPTED({
      items: [
        row({ label: 'sam', value: 'free', domain: domain({ kind: 'enum', options: [{ id: 'free', label: 'free', glyph: null }] }) }),
        row({ label: 'alex', value: 3, domain: domain({ kind: 'range', min: 0, max: 9, step: 1 }) }),
      ],
      bindings: [
        { gesture: 'press', action: { op: 'value.next' } },
        { gesture: 'doublePress', action: { op: 'value.prev' } },
      ],
    }) && ACCEPTED({
      items: [row({ label: 'priya', value: 3, domain: domain({ kind: 'range', min: 0, max: 9, step: 1 }) })],
      bindings: [
        { gesture: 'press', action: { op: 'item.add', delta: 1 } },
        { gesture: 'doublePress', action: { op: 'item.add', delta: -1 } },
      ],
    }),
  },
  {
    name: 'a widget whose source is not connected draws the connection',
    says: [
      'A widget whose source you cannot read is a connection, not content.',
      'author the connection instead',
      'an action row labelled "connect gmail"',
      'whose action is {op:"plugin.connect",plugin:"gmail"}, with press bound to that same action',
      'Never invent rows to fill it: "Unread message 1" with nothing behind it is a lie that looks like data and',
      'answers nothing, which is worse than an empty list',
    ],
    accepts: () => ACCEPTED({
      items: [row({ label: 'connect gmail', action: { op: 'plugin.connect', plugin: 'gmail' } })],
      bindings: [{ gesture: 'press', action: { op: 'plugin.connect', plugin: 'gmail' } }],
      source: { plugin: 'gmail', tool: 'search', argsJson: '{"query":"is:unread"}', ttlSec: null },
    }),
  },
  {
    name: 'one gesture per action',
    says: [
      'One gesture per action: the press carries the widget\'s primary action, and a second gesture bound to the same',
      'action is a wasted affordance',
      'Bind doublePress only when it does something the press cannot',
    ],
    accepts: () => ACCEPTED({
      items: [row({ label: 'Trattoria', value: 0, domain: domain({ kind: 'range', min: 0, max: 5, step: 1 }), format: 'pips' })],
      bindings: [
        { gesture: 'press', action: { op: 'item.add', delta: 1 } },
        { gesture: 'doublePress', action: { op: 'item.add', delta: -1 } },
      ],
    }),
  },
  {
    name: 'a widget’s name is the wearer’s own words, in lowercase',
    says: [
      "A widget's name is the wearer's own words for the thing, in lowercase: never Title Case, capitalising only a",
      'proper noun (Sam, Australia, a place or a brand)',
      '"keep score, me vs Sam" names the widget "score, me vs sam"',
      'while a card about Canberra may name it "capital of australia"',
    ],
    accepts: () => ACCEPTED({ type: 'text', title: 'capital of australia', body: 'Canberra' }),
  },
  {
    name: 'a title names only the filter its source call carries',
    says: [
      "A widget's title states only what its source's arguments apply; never name a filter the tool call does not carry",
      '"my tasks due this week" is tasks.list_tasks with dueWithinDays',
      '"is:unread -from:me"',
      'when the args cannot carry the filter the title drops it and names what the source reads',
    ],
    accepts: () => ACCEPTED({
      items: [row({ label: 'file taxes', ref: 't1' })],
      title: 'my tasks due this week',
      source: { plugin: 'tasks', tool: 'list_tasks', argsJson: '{"list":"L1","dueWithinDays":7}', ttlSec: null },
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

/**
 * A gesture's verb and the row it acts on are one thing: the hint band reads the binding
 * (hintVerb) while the row is what the domain makes it, so item.add over enum or bool cells
 * advertises an increment the row cannot do. The wall's "who is free: Sam, Alex and Jo" tile is
 * exactly that — enum cells under "tap +1 · 2× -1" — so the drafter's own schema refuses it and
 * the model's retry has to bind the step the domain can actually make.
 */
describe('the drafter refuses a count on a row that holds no number', () => {
  const options = [{ id: 'free', label: 'free', glyph: null }, { id: 'busy', label: 'busy', glyph: null }];
  const count = [
    { gesture: 'press', action: { op: 'item.add', delta: 1 } },
    { gesture: 'doublePress', action: { op: 'item.add', delta: -1 } },
  ];
  /** The wall's tile, in the strict shape the model fills. */
  const presence = (bindings: unknown[] = count) => ({
    items: [
      row({ label: 'sam', value: 'free', domain: domain({ kind: 'enum', options }), format: 'enumLabel' }),
      row({ label: 'alex', value: 'free', domain: domain({ kind: 'enum', options }), format: 'enumLabel' }),
      row({ label: 'jo', value: 'free', domain: domain({ kind: 'enum', options }), format: 'enumLabel' }),
    ],
    bindings,
  });

  it('refuses item.add over enum cells', () => {
    expect(ACCEPTED(presence())).toBe(false);
  });

  it('refuses item.add over bool cells', () => {
    expect(ACCEPTED({
      type: 'checklist',
      items: [row({ label: 'milk', value: false, domain: domain({ kind: 'bool' }), done: false })],
      bindings: count,
    })).toBe(false);
  });

  it('refuses counter.add over enum cells the same way', () => {
    expect(ACCEPTED(presence([{ gesture: 'press', action: { op: 'counter.add', counterIndex: 0, delta: 1 } }]))).toBe(false);
  });

  it('keeps a scoreboard, whose rows are a range', () => {
    expect(ACCEPTED({
      items: [row({ label: 'me', value: 0, domain: domain({ kind: 'range', min: 0, max: 99, step: 1 }) })],
      bindings: count,
    })).toBe(true);
  });

  it('a cell list the model leaves unbound steps instead of counting', () => {
    const widget = withDefaults(toWidget(output(presence([])), { id: 'w' }));
    expect(hintText(widget)).toBe(`${glyphFor('press')} next${HINT_SEPARATOR}${glyphFor('doublePress')} back`);
  });

  it('keeps the enum list once it steps with value.next and value.prev, and the band says next and back', () => {
    const widget = toWidget(output(presence([
      { gesture: 'press', action: { op: 'value.next' } },
      { gesture: 'doublePress', action: { op: 'value.prev' } },
    ])), { id: 'w' });
    expect(hintText(widget)).toBe(`${glyphFor('press')} next${HINT_SEPARATOR}${glyphFor('doublePress')} back`);
  });
});

describe('the name rule and the binding rule are in the prompt', () => {
  it('names a widget in the wearer’s lowercase words, with its worked example', () => {
    expect(flat).toContain("A widget's name is the wearer's own words for the thing, in lowercase: never Title Case");
    expect(flat).toContain('"keep score, me vs Sam" names the widget "score, me vs sam"');
    expect(flat).toContain('while a card about Canberra may name it "capital of australia"');
  });

  it('binds a row’s gesture to its cell’s domain, and says why', () => {
    expect(flat).toContain("A row's gesture follows its cell's domain: a range cell binds {op:\"item.add\",delta}");
    expect(flat).toContain('a bool cell {op:"item.toggle"}');
    expect(flat).toContain('and an enum cell {op:"value.next"} and {op:"value.prev"}');
    expect(flat).toContain('item.add on a row with nothing to count advertises an increment the row cannot do');
    expect(flat).toContain('the hint band is the only instruction the wearer gets');
    expect(flat).not.toContain('Leave bindings empty to get the defaults');
  });
});
