import { describe, expect, it } from 'vitest';
import { sidebarRows, WidgetSchema, menuRows, withDefaults, type Widget } from '@lod/widget-spec';
import { matchVoice } from '../src/voice.js';
import { menuId } from '../src/ui.js';

const widget = (extra: Record<string, unknown> = {}): Widget => withDefaults(WidgetSchema.parse({
  id: 'w1', type: 'list', title: 'inbox', items: [{ id: 'a', label: 'one' }], bindings: {}, ...extra,
}));

const archive = { op: 'plugin.call', plugin: 'gmail', tool: 'archive', args: {}, confirm: false } as const;
const inbox = () => widget({ menu: [{ label: 'Archive', action: archive }, { label: 'open next', action: archive }] });
const timer = () => widget({
  id: 't', type: 'countdown', title: 'pasta',
  countdown: { endsAt: '2026-11-25T12:12:00Z', durationSec: 720 },
});
const rowLabels = (w: Widget, text: string, confirming = false) => {
  const turn = matchVoice(text, w, { confirming });
  return turn.kind === 'row' ? turn.row.label : turn.kind;
};

describe('home: every utterance builds', () => {
  it('treats anything said on home as a create intent', () => {
    for (const text of ['12-minute pasta timer', 'keep score, me vs sam', 'close', 'save this']) {
      expect(matchVoice(text, null)).toEqual({ kind: 'create', text });
    }
  });

  it('treats an empty transcript as nothing at all', () => {
    expect(matchVoice('   ', null)).toEqual({ kind: 'none' });
    expect(matchVoice('', widget())).toEqual({ kind: 'none' });
  });
});

describe('a widget that is open hears its own vocabulary', () => {
  it('saves on save, keep and store', () => {
    for (const text of ['save', 'save this', 'keep it', 'store this']) {
      expect(rowLabels(widget(), text)).toBe('Save');
    }
  });

  it('resets on start over, reset and clear it', () => {
    for (const text of ['reset', 'start over', 'clear it', 'restart']) {
      expect(rowLabels(widget(), text)).toBe('Reset');
    }
  });

  it('closes on close, dismiss, done with this and back', () => {
    // "back" is accepted because people say it, even though there is no back button.
    for (const text of ['close', 'close it', 'dismiss', 'done with this', 'back']) {
      expect(rowLabels(widget(), text)).toBe('Close');
    }
  });

  it('runs a plugin row by its label, whatever order it is said in', () => {
    expect(rowLabels(inbox(), 'archive it')).toBe('Archive');
    expect(rowLabels(inbox(), 'open the next one')).toBe('open next');
    expect(rowLabels(inbox(), 'the next one open')).toBe('open next');
  });

  it('prefers the widget own rows to the constants when both could match', () => {
    const w = widget({ menu: [{ label: 'Save for later', action: archive }] });
    expect(rowLabels(w, 'save for later')).toBe('Save for later');
  });

  it('names a row the menu actually draws, so a pick and a phrase are the same action', () => {
    const turn = matchVoice('archive it', inbox());
    expect(turn.kind === 'row' && turn.row).toEqual(menuRows(inbox())[0]);
    expect(menuId(inbox(), menuRows(inbox())[0]!)).toBe(1);
    // A row this widget does not draw has no id, so a phrase can never pick nothing.
    expect(menuId(widget(), menuRows(inbox())[0]!)).toBe(0);
  });
});

describe('a non-match leaves the widget alone', () => {
  it('is nothing, not a guess, when the widget has no such verb', () => {
    for (const text of ['what is the weather', 'send an email to sam', 'archive it', 'make it louder']) {
      expect(matchVoice(text, widget())).toEqual({ kind: 'none' });
    }
  });

  it('does not take a number on a widget that is not a countdown', () => {
    expect(matchVoice('two more minutes', widget())).toEqual({ kind: 'none' });
  });
});

describe('the one escape: an explicit create intent', () => {
  it('closes and creates rather than being a non-match', () => {
    for (const text of ['new', 'make me another', 'one more', 'instead', 'something else']) {
      expect(matchVoice(text, widget()).kind).toBe('create');
    }
  });

  it('keeps a countdown number as a timer change, not a create', () => {
    const turn = matchVoice('one more minute', timer());
    expect(turn).toEqual({ kind: 'op', action: { op: 'timer.add', seconds: 60 } });
  });
});

describe('numbers on a countdown are the action', () => {
  it('adds the time that was said', () => {
    expect(matchVoice('two more minutes', timer())).toEqual({ kind: 'op', action: { op: 'timer.add', seconds: 120 } });
    expect(matchVoice('5 minutes', timer())).toEqual({ kind: 'op', action: { op: 'timer.add', seconds: 300 } });
    expect(matchVoice('a minute', timer())).toEqual({ kind: 'op', action: { op: 'timer.add', seconds: 60 } });
    expect(matchVoice('give me 30 seconds', timer())).toEqual({ kind: 'op', action: { op: 'timer.add', seconds: 30 } });
  });

  it('subtracts when it is said as less', () => {
    expect(matchVoice('two minutes less', timer())).toEqual({ kind: 'op', action: { op: 'timer.add', seconds: -120 } });
    expect(matchVoice('minus a minute', timer())).toEqual({ kind: 'op', action: { op: 'timer.add', seconds: -60 } });
  });
});

describe('confirmation phrases answer a pending confirm', () => {
  it('says yes to yes, again and do it', () => {
    for (const text of ['yes', 'again', 'do it', 'ok']) {
      expect(matchVoice(text, widget(), { confirming: true })).toEqual({ kind: 'confirm', answer: true });
    }
  });

  it('says no to no, cancel and stop', () => {
    for (const text of ['no', 'cancel', 'stop', 'forget it']) {
      expect(matchVoice(text, widget(), { confirming: true })).toEqual({ kind: 'confirm', answer: false });
    }
  });

  it('is a non-match when no confirm is waiting', () => {
    expect(matchVoice('yes', widget())).toEqual({ kind: 'none' });
  });

  it('still matches the widget vocabulary when the answer is not a confirmation', () => {
    expect(matchVoice('start over', widget(), { confirming: true })).toMatchObject({ kind: 'row' });
  });
});

describe('the sidebar, while it is open, is the first vocabulary', () => {
  const snooze = { op: 'plugin.call', plugin: 'gmail', tool: 'archive', args: {}, confirm: false } as const;
  // The menu's own row carries a different action: a sidebar may not repeat the menu (§4.7).
  const panel = () => widget({
    id: 'w2', type: 'list', title: 'inbox',
    items: [{ id: 'a', label: 'one' }],
    menu: [{ label: 'Archive', action: { op: 'item.open' } }],
    sidebar: { rows: [{ label: 'snooze', action: snooze }, { label: 'next', action: { op: 'page.next' } }] },
  });
  const rows = (w: Widget) => sidebarRows(w);
  const opener = () => ({ confirming: false, sidebar: rows(panel()) });

  it('runs a row by its label', () => {
    expect(matchVoice('snooze it', panel(), opener())).toMatchObject({ kind: 'sidebar', at: 0 });
    expect(matchVoice('next', panel(), opener())).toMatchObject({ kind: 'sidebar', at: 1 });
  });

  it('takes the panel before the widget behind it', () => {
    // A label both surfaces could answer: the panel's own rows answer first.
    const w = widget({
      id: 'w3', type: 'list', title: 'inbox', items: [{ id: 'a', label: 'one' }],
      menu: [{ label: 'snooze', action: { op: 'item.open' } }],
      sidebar: { rows: [{ label: 'snooze', action: snooze }] },
    });
    expect(matchVoice('snooze', w, { sidebar: rows(w) })).toMatchObject({ kind: 'sidebar', at: 0 });
  });

  it('reaches more… last, because more is an ordinary word', () => {
    const w = widget({
      id: 'w4', type: 'list', title: 'inbox', items: [{ id: 'a', label: 'one' }],
      sidebar: { rows: [1, 2, 3, 4].map((n) => ({ label: `row ${n}`, action: snooze })) },
    });
    // Authored rows stop at the cap, so the fifth action arrives as the overflow row that
    // `withDefaults` is free to insert: four rows with the type's own double click moved in.
    const wide = withDefaults(WidgetSchema.parse({
      id: 'w4', type: 'counter', title: 'score',
      counters: [{ id: 'c0', label: 'us', value: 0 }, { id: 'c1', label: 'sam', value: 0 }],
      bindings: {},
      sidebar: { rows: [1, 2, 3, 4].map((n) => ({ label: `row ${n}`, action: snooze })) },
    }));
    // Four authored rows plus the double click the counter would have spent: the fourth
    // rendered row becomes `more…`, so nothing is lost and nothing is drawn past the cap.
    expect(rows(wide).map((r) => r.label)).toEqual(['undo', 'row 1', 'row 2', 'more…']);
    // "one more" is a create intent, so it still builds a new widget rather than opening more….
    expect(matchVoice('one more', w, { sidebar: rows(wide) })).toMatchObject({ kind: 'create' });
    // "more" alone has nothing else to mean here, so it reaches the overflow row.
    expect(matchVoice('more', w, { sidebar: rows(wide) })).toMatchObject({ kind: 'sidebar', at: 3, row: { label: 'more…' } });
    const turn = matchVoice('more', w, { sidebar: rows(wide) });
    expect(turn.kind === 'sidebar' && turn.row.action).toEqual({ op: 'sidebar.more' });
  });

  it('still answers Save, Reset and Close, which the panel never holds', () => {
    expect(matchVoice('close', panel(), opener())).toMatchObject({ kind: 'row', row: { action: { op: 'widget.close' } } });
  });
});
