/**
 * The film's first plate: what you need for spaghetti, as a checklist the press ticks.
 *
 * Invented content in the shape the product draws — a `checklist` whose rows carry a bool,
 * so a press is `item.toggle` on the bordered row and the title's count moves with it, the
 * same discipline as `integration.ts`: the data is invented because a film does not show a
 * person's real list, and everything about the shape is the product's.
 */
import type { Widget } from '@lod/widget-spec';

/** What a person says when they want this — the film's opening sentence. */
export const SENTENCE = 'what do I need for spaghetti';

const ingredient = (id: string, label: string, ref: string) => ({
  id,
  label,
  ref,
  domain: { kind: 'bool' as const },
  value: false,
  done: false,
});

export const SPAGHETTI: Widget = {
  id: 'film-spaghetti',
  type: 'checklist',
  title: 'spaghetti',
  items: [
    ingredient('s0', 'spaghetti', 'a1f70c34'),
    ingredient('s1', 'parmesan', 'b62e19d8'),
    ingredient('s2', 'basil', 'c47a05e1'),
    ingredient('s3', 'eggs', 'd90b6f27'),
    ingredient('s4', 'olive oil', 'e31c8a5b'),
    ingredient('s5', 'garlic', 'f7520d6e'),
    ingredient('s6', 'tomatoes', '0a8c4b13'),
  ],
  selected: 0,
  bindings: { press: { op: 'item.toggle' } },
};
