import { describe, expect, it } from 'vitest';
import { WidgetSchema, withDefaults, type Widget } from '@lod/widget-spec';
import { GestureHold } from '../src/hold.js';
import { gestureAction, menuPick, takesFrame } from '../src/ui.js';

/**
 * The gesture hold (hold.ts) and this thread's routing are two halves of one
 * behaviour: a gesture made while a widget change is on its way is held, and when it
 * is delivered it routes against the widget the wearer can actually see — its
 * bindings, its menu, its voice vocabulary — not the one that was replaced.
 */
const widgetOf = (extra: Record<string, unknown>): Widget => withDefaults(WidgetSchema.parse({
  id: 'w', type: 'text', title: 'note', body: 'x', bindings: {}, ...extra,
}));

const oldWidget = () => widgetOf({ id: 'old', type: 'checklist', items: [{ id: 'a', label: 'milk' }] });
const newWidget = () => widgetOf({
  id: 'new', type: 'countdown', countdown: { endsAt: '2026-11-25T12:08:42Z', durationSec: 720 },
  menu: [{ label: 'Archive', action: { op: 'plugin.call', plugin: 'gmail', tool: 'archive', args: {}, confirm: false } }],
});

describe('a held gesture lands on the widget that arrived', () => {
  it('resolves against the new widget, not the one being replaced', () => {
    const held = new GestureHold();
    // A request is out: the page for it is not on glass yet.
    held.expect();
    const sentEarly: string[] = [];
    const offer = (g: 'press' | 'swipeUp') => { if (held.offer(g)) return; sentEarly.push(g); };
    offer('swipeUp');
    expect(sentEarly).toEqual([]); // nothing went out against the old widget

    // The new page lands and delivers; routing happens against what is on glass now.
    const onGlass = newWidget();
    const routed: string[] = [];
    held.deliver((gesture) => {
      const action = gestureAction(onGlass, gesture);
      routed.push(action?.op ?? 'none');
    });

    expect(routed).toEqual(['timer.add']);
    // The same gesture on the widget it was made over would have done nothing at all.
    expect(gestureAction(oldWidget(), 'swipeUp')).toBeUndefined();
  });

  it('opens the new widget menu, not the old one, once the page lands', () => {
    const held = new GestureHold();
    held.expect();
    held.offer('press');
    const onGlass = newWidget();
    const picked: string[] = [];
    held.deliver((gesture) => {
      // A press on the new widget sends its own menu, which the wearer can now open.
      const row = menuPick(onGlass, 1);
      picked.push(`${gesture}:${row?.label ?? menuPick(oldWidget(), 1)?.label ?? ''}`);
    });
    expect(picked).toEqual(['press:Archive']);
  });

  it('still refuses a frame for the widget the wearer just closed while a gesture is held', () => {
    const closed = oldWidget();
    expect(takesFrame(null, closed, closed.id)).toBe(false);
    // And the new widget's frame is welcome, so its held gesture is delivered.
    expect(takesFrame(null, newWidget(), closed.id)).toBe(true);
  });
});
