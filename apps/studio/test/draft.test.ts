import { describe, expect, it, vi } from 'vitest';
import {
  addPhrase, collisionFor, fallbackTriggers, fitsTitle, homeWidget, MAX_TRIGGERS, refine, rehearsalMenu, replacePhrase,
  seedTriggers, selectRow, spokenPhrase, walk,
  type ActionBody, type ActionAnswer, type LibraryItem, type WalkState,
} from '../src/draft.js';
import { HttpError } from '../src/live.js';
import type { Widget } from '@lod/widget-spec';

const groceries: Widget = {
  id: 'list-1',
  type: 'list',
  title: 'Groceries',
  items: [
    { id: 'i1', label: 'Milk' },
    { id: 'i2', label: 'Bread' },
  ],
  bindings: {},
};

const mail: Widget = {
  id: 'mail-1',
  type: 'list',
  title: 'From Priya',
  items: [
    { id: 'm1', label: 'Invoice for October', ref: '18f0' },
    { id: 'm2', label: 'Re: launch plan', ref: '18f1' },
  ],
  menu: [{ label: 'Archive', action: { op: 'plugin.call', plugin: 'gmail', tool: 'archive', args: { id: { $selected: 'ref' } }, confirm: true } }],
  bindings: {},
};

const checklist: Widget = {
  id: 'check-1',
  type: 'checklist',
  title: 'Trip packing',
  items: [
    { id: 'a', label: 'Passport' },
    { id: 'b', label: 'Charger', done: true },
  ],
  bindings: {},
};

const savedMail: LibraryItem = { id: 'saved-mail', name: 'Priya mail', triggers: ['read priya', 'her emails'] };

const start = (w: Widget): WalkState => ({ widget: w, start: w, pending: null });

describe('phrases as the lens hears them', () => {
  it('lowercases, drops punctuation and collapses spaces', () => {
    expect(spokenPhrase('  Show   My LIST!! ')).toBe('show my list');
    expect(spokenPhrase('What’s on my list?')).toBe('what s on my list');
    expect(spokenPhrase('pasta timer')).toBe('pasta timer');
  });

  it('cuts a long phrase at a word boundary rather than mid-word', () => {
    const phrase = spokenPhrase('bring back the very long grocery list i made on tuesday evening');
    expect(phrase.length).toBeLessThanOrEqual(40);
    expect(phrase.endsWith(' ')).toBe(false);
    expect('bring back the very long grocery list i made on tuesday evening'.startsWith(phrase)).toBe(true);
  });

  it('drops nothing usable: an empty phrase is empty', () => {
    expect(spokenPhrase('   ')).toBe('');
    expect(spokenPhrase('!!!')).toBe('');
  });
});

describe('phrase collisions', () => {
  const opts = { name: 'Groceries', library: [savedMail] };

  it('refuses a phrase another saved widget already answers to, and names it', () => {
    const result = addPhrase([], 'Read Priya', opts);
    expect(result).toEqual({ ok: false, reason: '“read priya” already opens Priya mail.' });
    expect(addPhrase([], 'priya mail', opts)).toEqual({ ok: false, reason: '“priya mail” already opens Priya mail.' });
  });

  it('compares through the same normalisation the matcher uses', () => {
    expect(collisionFor('  READ  priya! ', [savedMail])).toBe('Priya mail');
    expect(collisionFor('read priya', [savedMail], 'saved-mail')).toBeNull();
  });

  it('refuses a duplicate, the widget’s own name, and the eleventh phrase', () => {
    expect(addPhrase(['show list'], 'show list', opts)).toEqual({ ok: false, reason: '“show list” is already there.' });
    expect(addPhrase([], 'groceries', opts)).toEqual({ ok: false, reason: 'That\'s the name: saying it already opens this widget.' });
    const full = Array.from({ length: MAX_TRIGGERS }, (_, i) => `phrase ${i}`);
    expect(addPhrase(full, 'one more', opts)).toEqual({ ok: false, reason: 'Ten phrases is the most one widget can keep.' });
  });

  it('adds a phrase it can hear', () => {
    expect(addPhrase(['what s on my list'], '  What’S   On My List ', opts).ok).toBe(false);
    expect(addPhrase(['show list'], 'What’s in the fridge?', opts)).toEqual({
      ok: true,
      phrases: ['show list', 'what s in the fridge'],
    });
  });

  it('edits in place with the same checks, keeping position', () => {
    const edited = replacePhrase(['show list', 'fridge'], 1, 'What’s in the fridge', opts);
    expect(edited).toEqual({ ok: true, phrases: ['show list', 'what s in the fridge'] });
    expect(replacePhrase(['show list', 'fridge'], 1, 'Her Emails', opts))
      .toEqual({ ok: false, reason: '“her emails” already opens Priya mail.' });
    // Renaming a phrase to itself is not a duplicate.
    expect(replacePhrase(['show list'], 0, 'Show List', opts)).toEqual({ ok: true, phrases: ['show list'] });
  });
});

describe('where the suggested phrases come from', () => {
  it('takes the drafter’s own phrases when the answer has them', () => {
    const seeded = seedTriggers({ triggers: ['Keep score', 'game night'] }, checklist, 'Trip packing');
    expect(seeded).toEqual({ phrases: ['keep score', 'game night'], fromDrafter: true });
  });

  it('keeps an empty drafter list empty instead of substituting the fallback', () => {
    expect(seedTriggers({ triggers: [] }, checklist, 'Trip packing')).toEqual({ phrases: [], fromDrafter: true });
  });

  it('falls back only when the field is absent, and says it did', () => {
    const seeded = seedTriggers({}, checklist, 'Trip packing');
    expect(seeded.fromDrafter).toBe(false);
    expect(seeded.phrases).toEqual(fallbackTriggers(checklist));
    expect(seeded.phrases).toContain('show my checklist');
  });

  it('never spends a phrase on the widget’s own name or repeats one', () => {
    const seeded = seedTriggers({ triggers: ['Groceries', 'groceries', 'show list', 'Show  List'] }, groceries, 'Groceries');
    expect(seeded.phrases).toEqual(['show list']);
  });
});

describe('a name the title band can draw', () => {
  it('accepts a short name and refuses one the band would cut', () => {
    expect(fitsTitle('Groceries')).toBe(true);
    expect(fitsTitle('Game night scorer for four players, first to ten')).toBe(false);
    expect(fitsTitle('')).toBe(false);
    expect(fitsTitle('x'.repeat(41))).toBe(false);
  });
});

describe('the menu in the lens’s order', () => {
  it('puts the widget’s own rows first, then Save, Reset, Close', () => {
    expect(rehearsalMenu(mail).map((r) => r.label)).toEqual(['Archive', 'Save', 'Reset', 'Close']);
    expect(rehearsalMenu(groceries).map((r) => r.kind)).toEqual(['save', 'reset', 'close']);
    expect(rehearsalMenu(mail)[0]).toEqual({ label: 'Archive', kind: 'plugin', menuItemId: 1 });
  });
});

describe('the rehearsal of a draft', () => {
  it('sends a gesture with the draft widget and the row the border is on', async () => {
    const send = vi.fn(async (body: ActionBody): Promise<ActionAnswer> => ({
      widget: { ...body.widget, items: body.widget.items?.map((it, i) => (i === 0 ? { ...it, done: true } : it)) },
    }));
    const state = { ...start(checklist), widget: selectRow(checklist, 0) };
    const step = await walk(state, { kind: 'gesture', gesture: 'press' }, send);

    expect(send).toHaveBeenCalledWith({ widget: selectRow(checklist, 0), selected: 0, gesture: 'press', confirmed: false });
    expect(step.error).toBeUndefined();
    expect(step.state.widget?.items?.[0]?.done).toBe(true);
    expect(step.state.pending).toBeNull();
  });

  it('sends a menu row by its lens item id', async () => {
    const send = vi.fn(async (): Promise<ActionAnswer> => ({ widget: mail, dryRun: true, wouldCall: { plugin: 'gmail', tool: 'archive', args: {} } }));
    const row = rehearsalMenu(mail)[0]!;
    const step = await walk(start(mail), { kind: 'menu', row }, send);

    expect(send).toHaveBeenCalledWith({ widget: mail, selected: 0, menuItemId: 1, confirmed: false });
    expect(step.notice).toBe('Dry run: Archive was rehearsed, nothing ran.');
    expect(step.state.widget).toEqual(mail);
  });

  it('draws a confirm the action asked for, then answers it on the next press', async () => {
    const send = vi.fn(async (body: ActionBody): Promise<ActionAnswer> =>
      body.confirmed ? { widget: { ...mail, items: mail.items?.slice(1) } } : { widget: mail, needsConfirm: true });

    const asked = await walk(start(mail), { kind: 'menu', row: rehearsalMenu(mail)[0]! }, send);
    expect(asked.confirm).toBe('Archive');
    expect(asked.state.pending).toEqual({ label: 'Archive', again: { kind: 'menu', row: rehearsalMenu(mail)[0]! } });
    expect(asked.state.widget).toEqual(mail);

    const answered = await walk(asked.state, { kind: 'gesture', gesture: 'press' }, send);
    expect(send).toHaveBeenLastCalledWith({ widget: mail, selected: 0, menuItemId: 1, confirmed: true });
    expect(answered.state.pending).toBeNull();
    expect(answered.state.widget?.items).toHaveLength(1);
  });

  it('cancels a confirm on a double press without calling the backend', async () => {
    const send = vi.fn(async (): Promise<ActionAnswer> => ({ widget: mail, needsConfirm: true }));
    const asked = await walk(start(mail), { kind: 'menu', row: rehearsalMenu(mail)[0]! }, send);
    const cancelled = await walk(asked.state, { kind: 'gesture', gesture: 'doublePress' }, send);

    expect(send).toHaveBeenCalledTimes(1);
    expect(cancelled.state.pending).toBeNull();
    expect(cancelled.state.widget).toEqual(mail);
  });

  it('keeps the draft when the host refuses or fails the call', async () => {
    const send = vi.fn(async () => {
      throw new HttpError(404, 'not found');
    });
    const step = await walk(start(groceries), { kind: 'gesture', gesture: 'press' }, send);

    expect(step.state.widget).toEqual(groceries);
    expect(step.unsupported).toBe(true);
    expect(step.error).toContain('does not have this part');
  });

  it('resets to the draft as it was built, confirming first, even when nothing moved', async () => {
    const send = vi.fn(async (): Promise<ActionAnswer> => ({ widget: groceries }));
    const moved = { ...start(groceries), widget: { ...groceries, items: groceries.items?.slice(1) } };
    const resetRow = rehearsalMenu(groceries).find((r) => r.kind === 'reset')!;

    const asked = await walk(moved, { kind: 'menu', row: resetRow }, send);
    expect(asked.confirm).toBe('Reset');
    expect(asked.state.pending?.again).toBe('reset');

    const restored = await walk(asked.state, { kind: 'gesture', gesture: 'press' }, send);
    expect(restored.state.widget).toEqual(groceries);

    // Reset never refuses: the same row on an untouched draft asks, and puts the draft back.
    const again = await walk(start(groceries), { kind: 'menu', row: resetRow }, send);
    expect(again.confirm).toBe('Reset');
    expect(again.line).toBeUndefined();
    const unchanged = await walk(again.state, { kind: 'gesture', gesture: 'press' }, send);
    expect(unchanged.state.widget).toEqual(groceries);
  });

  it('closes to the home page and can come back to the draft', async () => {
    const send = vi.fn(async (): Promise<ActionAnswer> => ({ widget: groceries }));
    const closeRow = rehearsalMenu(groceries).find((r) => r.kind === 'close')!;
    const closed = await walk(start(groceries), { kind: 'menu', row: closeRow }, send);

    expect(send).not.toHaveBeenCalled();
    expect(closed.state.widget).toBeNull();
    expect(closed.notice).toBe('Close puts the home page on the glasses. Your draft is still here.');
    expect(closed.state.start).toEqual(groceries);
    expect(homeWidget().title).toBe('lens on demand');
  });

  it('hands Save to the studio rather than rehearsing it as done', async () => {
    const send = vi.fn(async (): Promise<ActionAnswer> => ({ widget: groceries }));
    const saveRow = rehearsalMenu(groceries).find((r) => r.kind === 'save')!;
    const step = await walk(start(groceries), { kind: 'menu', row: saveRow }, send);

    expect(step.save).toBe(true);
    expect(send).not.toHaveBeenCalled();
    expect(step.state.widget).toEqual(groceries);
  });
});

describe('refining a draft in plain words', () => {
  const revised: Widget = { ...groceries, items: [...(groceries.items ?? []), { id: 'i3', label: 'Eggs' }] };

  it('takes the revised widget and the sentence the backend wrote for it', async () => {
    const send = vi.fn(async () => ({ widget: revised, description: 'Groceries, three items' }));
    const outcome = await refine(groceries, 'add eggs', send);

    expect(send).toHaveBeenCalledWith({ widget: groceries, instruction: 'add eggs' });
    expect(outcome).toEqual({ ok: true, widget: revised, sentence: 'Groceries, three items' });
  });

  it('falls back to the instruction when the backend writes no sentence', async () => {
    const outcome = await refine(groceries, '  add eggs ', async () => ({ widget: revised }));
    expect(outcome).toEqual({ ok: true, widget: revised, sentence: 'add eggs' });
  });

  it('keeps the draft exactly as it was when the revision fails', async () => {
    const outcome = await refine(groceries, 'add eggs', async () => ({ widget: groceries, error: 'that made no sense' }));

    expect(outcome.ok).toBe(false);
    expect(outcome.ok === false && outcome.widget).toEqual(groceries);
    expect(outcome.ok === false && outcome.error).toBe('that made no sense');
  });

  it('keeps the draft when the request itself fails', async () => {
    const outcome = await refine(groceries, 'add eggs', async () => {
      throw new HttpError(500, 'draft failed');
    });

    expect(outcome).toEqual({ ok: false, widget: groceries, error: 'draft failed', unsupported: false });
  });

  it('treats a missing refine route as a host that does not have it yet', async () => {
    const outcome = await refine(groceries, 'add eggs', async () => {
      throw new HttpError(404, 'not found');
    });

    expect(outcome.ok).toBe(false);
    expect(outcome.ok === false && outcome.unsupported).toBe(true);
    expect(outcome.ok === false && outcome.widget).toEqual(groceries);
  });
});

describe('what the draft-action route can answer besides a new widget', () => {
  it('keeps the draft and shows the reason when the action cannot run', async () => {
    const send = vi.fn(async (): Promise<ActionAnswer> => ({ widget: groceries, error: 'nothing is selected on this widget' }));
    const step = await walk(start(groceries), { kind: 'gesture', gesture: 'press' }, send);

    expect(step.error).toBe('nothing is selected on this widget');
    expect(step.state.widget).toEqual(groceries);
  });

  it('lands on the home page when the action closed the widget', async () => {
    const send = vi.fn(async (): Promise<ActionAnswer> => ({ widget: checklist, closed: true }));
    const step = await walk(start(checklist), { kind: 'gesture', gesture: 'doublePress' }, send);

    expect(step.state.widget).toBeNull();
    expect(step.state.start).toEqual(checklist);
  });

  it('names the argument error a rehearsal caught', async () => {
    const send = vi.fn(async (): Promise<ActionAnswer> => ({
      widget: mail,
      dryRun: true,
      wouldCall: { plugin: 'gmail', tool: 'archive', args: {}, issue: 'id: expected a string' },
    }));
    const step = await walk(start(mail), { kind: 'menu', row: rehearsalMenu(mail)[0]! }, send);

    expect(step.notice).toBe('Dry run: Archive was rehearsed, nothing ran. The tool would reject these arguments: id: expected a string.');
  });
});
