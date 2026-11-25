import { describe, expect, it } from 'vitest';
import { fillParams, WidgetSchema, withDefaults, type SavedWidget, type Widget } from '@lod/widget-spec';
import {
  definitionFor, fitsAsMuchAs, fitsTitle, nameClash, oldNameOffer, planSave, refine, titleRoom,
  type LibraryItem,
} from '../src/draft.js';
import { HttpError } from '../src/live.js';

/**
 * The library editor's decisions, with no DOM: a save writes back to the entry it
 * opened, a name the title band would cut is refused, a phrase another widget already
 * answers to is refused by name, and a failed revision costs the person nothing.
 */

const checklist = (): Widget =>
  withDefaults(
    WidgetSchema.parse({
      id: 'w-trip',
      type: 'checklist',
      title: 'Trip packing',
      items: [
        { id: 'a', label: 'Passport' },
        { id: 'b', label: 'Charger', done: true },
      ],
      bindings: {},
    }),
  );

const scorer = (): Widget =>
  withDefaults(
    WidgetSchema.parse({
      id: 'w-score',
      type: 'counter',
      title: 'Game night',
      counters: [
        { id: 'c0', label: 'Sam', value: 12 },
        { id: 'c1', label: 'Priya', value: 4 },
      ],
      bindings: {},
    }),
  );

const savedTrip: SavedWidget = {
  id: 'saved-trip',
  name: 'Trip packing',
  triggers: ['pack for the trip'],
  description: 'Everything to pack, with what is already in the bag.',
  params: [],
  spec: {
    type: 'checklist',
    title: 'Trip packing',
    bindings: {},
    items: [{ id: 'a', label: 'Passport' }, { id: 'b', label: 'Charger', done: true }],
  },
  version: 3,
};

const savedScorer: SavedWidget = {
  id: 'saved-score',
  name: 'Game night',
  triggers: ['keep score'],
  description: 'Four players, first to ten.',
  params: [],
  spec: {
    type: 'counter',
    title: 'Game night',
    bindings: {},
    counters: [{ id: 'c0', label: 'Sam', value: 0 }, { id: 'c1', label: 'Priya', value: 0 }],
  },
  version: 1,
};

const library: LibraryItem[] = [savedTrip, savedScorer].map((s) => ({ id: s.id, name: s.name, triggers: s.triggers }));

/** The trip widget as the editor opens it, which is what an untouched save would write back. */
const opened = definitionFor(withDefaults(fillParams(savedTrip, savedTrip.id)), savedTrip.name);

describe('saving an edit', () => {
  it('writes back to the entry it opened, under the same id', () => {
    const widget = withDefaults(fillParams(savedTrip, savedTrip.id));
    const plan = planSave({
      opened,
      entry: savedTrip,
      name: 'Trip packing',
      triggers: ['pack for the trip'],
      description: 'Everything to pack.',
      widget,
      library,
    });
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    // The id is the whole reason this is an update: without it the Worker would take
    // over whichever entry shares the name, or make a second one.
    expect(plan.body.id).toBe(savedTrip.id);
    expect(plan.body.params).toEqual([]);
  });

  it('keeps the name the glasses draw in step with the name voice matches', () => {
    const widget = withDefaults(fillParams(savedTrip, savedTrip.id));
    const plan = planSave({ opened, entry: savedTrip, name: 'Pack list', triggers: [], description: '', widget, library });
    if (!plan.ok) throw new Error(plan.reason);
    expect(plan.body.spec.title).toBe('Pack list');
    expect(plan.body.name).toBe('Pack list');
  });

  it('carries a revision of the widget into the spec, and the person’s own name and phrases with it', () => {
    const revised: Widget = { ...checklist(), items: [{ id: 'a', label: 'Passport' }, { id: 'b', label: 'Charger', done: true }, { id: 'c', label: 'Socks' }] };
    const plan = planSave({
      opened,
      entry: savedTrip,
      name: 'Pack list',
      triggers: ['pack for the trip', 'what is left to pack'],
      description: 'Three things, two in the bag.',
      widget: revised,
      library,
    });
    if (!plan.ok) throw new Error(plan.reason);
    expect(plan.body.triggers).toEqual(['pack for the trip', 'what is left to pack']);
    expect((plan.body.spec.items as { label: string }[]).map((i) => i.label)).toContain('Socks');
  });

  it('drops the session state a definition never keeps', () => {
    const widget = withDefaults(fillParams(savedTrip, savedTrip.id));
    const spec = definitionFor({ ...widget, selected: 1, savedFrom: savedTrip.id }, 'Trip packing');
    expect(spec.id).toBeUndefined();
    expect(spec.selected).toBeUndefined();
    expect(spec.savedFrom).toBeUndefined();
    expect(spec.start).toBeUndefined();
    expect(spec.undo).toBeUndefined();
    expect(spec.title).toBe('Trip packing');
  });

  it('refuses a rename onto a name another widget already answers to, and names it', () => {
    const widget = withDefaults(fillParams(savedTrip, savedTrip.id));
    const plan = planSave({ opened, entry: savedTrip, name: 'game night', triggers: [], description: '', widget, library });
    expect(plan).toEqual({
      ok: false,
      field: 'name',
      reason: 'There\'s already a widget called “Game night”. One name opens one widget, so give this one a different name.',
    });
    expect(nameClash('GAME  NIGHT!', library, savedTrip.id)).toBe('Game night');
    // Its own name is not a clash with itself.
    expect(nameClash('Trip packing', library, savedTrip.id)).toBeNull();
  });
});

describe('a save that would change nothing', () => {
  it('is not written, so the version does not climb on an invisible edit', () => {
    const widget = withDefaults(fillParams(savedTrip, savedTrip.id));
    const same = planSave({
      opened,
      entry: savedTrip,
      name: savedTrip.name,
      triggers: savedTrip.triggers,
      description: savedTrip.description,
      widget,
      library,
    });
    if (!same.ok) throw new Error(same.reason);
    expect(same.changed).toBe(false);
    // One visible difference is enough to be a real save.
    const renamed = planSave({
      opened,
      entry: savedTrip,
      name: 'Pack list',
      triggers: savedTrip.triggers,
      description: savedTrip.description,
      widget,
      library,
    });
    if (!renamed.ok) throw new Error(renamed.reason);
    expect(renamed.changed).toBe(true);
  });

  it('counts a phrase edit, a sentence edit and a widget edit as changes', () => {
    const widget = withDefaults(fillParams(savedTrip, savedTrip.id));
    const base = { opened, entry: savedTrip, name: savedTrip.name, description: savedTrip.description, widget, library };
    const phrase = planSave({ ...base, triggers: [...savedTrip.triggers, 'bag check'] });
    expect(phrase.ok && phrase.changed).toBe(true);
    const sentence = planSave({ ...base, triggers: savedTrip.triggers, description: 'Something else.' });
    expect(sentence.ok && sentence.changed).toBe(true);
    const revised = planSave({
      ...base,
      triggers: savedTrip.triggers,
      widget: { ...widget, items: [...(widget.items ?? []), { id: 'c', label: 'Socks' }] },
    });
    expect(revised.ok && revised.changed).toBe(true);
  });
});

describe('a name the title band would cut', () => {
  it('refuses it and says how much fits', () => {
    const widget = checklist();
    const long = 'Everything I need to pack for the whole trip';
    expect(fitsTitle(long, widget)).toBe(false);
    const plan = planSave({ opened, entry: savedTrip, name: long, triggers: [], description: '', widget, library });
    expect(plan.ok).toBe(false);
    if (plan.ok) return;
    expect(plan.field).toBe('name');
    expect(plan.reason).toContain('would cut this name short');
    expect(plan.reason).toContain(fitsAsMuchAs(long, widget));
  });

  it('measures against the widest state the widget’s own type can show', () => {
    // A leader's name and score can take the indicator's whole 40% share; `3/3` on a
    // checklist cannot. The same name is therefore allowed on one and refused on the
    // other, which is the difference between a name that fits and one that is cut.
    expect(titleRoom(checklist())).toBeGreaterThan(titleRoom(scorer()));
    // 38 characters: fine beside `1/1`, cut beside a leader's `Sam 12`.
    const between = 'Everything to pack for a whole weekend';
    expect(fitsTitle(between, checklist())).toBe(true);
    expect(fitsTitle(between, scorer())).toBe(false);
  });

  it('refuses an empty or whitespace-only name, and asks for one rather than measuring it', () => {
    expect(fitsTitle('', checklist())).toBe(false);
    expect(fitsTitle('   ', checklist())).toBe(false);
    const widget = checklist();
    for (const name of ['', '   ']) {
      const plan = planSave({ opened, entry: savedTrip, name, triggers: [], description: '', widget, library });
      expect(plan).toEqual({
        ok: false,
        field: 'name',
        reason: 'Give this widget a name: it is what your glasses answer to.',
      });
    }
  });
});

describe('a phrase another saved widget already answers to', () => {
  it('refuses the save and names the widget it would collide with', () => {
    const widget = withDefaults(fillParams(savedTrip, savedTrip.id));
    const plan = planSave({
      opened,
      entry: savedTrip,
      name: 'Trip packing',
      triggers: ['pack for the trip', 'keep score'],
      description: '',
      widget,
      library,
    });
    expect(plan).toEqual({
      ok: false,
      field: 'phrase',
      reason: '“keep score” already opens Game night. Remove it, or rename that widget.',
    });
  });
});

describe('a failed revision', () => {
  const failing = async () => {
    throw new HttpError(502, 'the drafter returned nothing');
  };

  it('hands back the widget it was given, so nothing the person had is lost', async () => {
    const widget = checklist();
    const outcome = await refine(widget, 'add socks', failing);
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.widget).toBe(widget);
    expect(outcome.error).toContain('the drafter returned nothing');
  });

  it('leaves the person’s own name and phrases to be saved exactly as they were typed', async () => {
    const widget = checklist();
    const outcome = await refine(widget, 'add socks', failing);
    if (outcome.ok) throw new Error('expected a failure');
    const plan = planSave({
      opened,
      entry: savedTrip,
      name: 'Pack list',
      triggers: ['what is left to pack'],
      description: 'Everything to pack.',
      widget: outcome.widget,
      library,
    });
    if (!plan.ok) throw new Error(plan.reason);
    expect(plan.body.name).toBe('Pack list');
    expect(plan.body.triggers).toEqual(['what is left to pack']);
    expect(plan.body.spec.title).toBe('Pack list');
  });
});

describe('the old name after a rename', () => {
  it('is offered while it is free, and only then', () => {
    expect(oldNameOffer('Trip packing', 'Pack list', ['pack for the trip'], library, savedTrip.id)).toBe('trip packing');
    expect(oldNameOffer('Trip packing', 'Trip packing', [], library, savedTrip.id)).toBeNull();
    expect(oldNameOffer('Trip packing', 'Pack list', ['trip packing'], library, savedTrip.id)).toBeNull();
    expect(oldNameOffer('Game night', 'Pack list', [], library, savedTrip.id)).toBeNull();
  });
});
