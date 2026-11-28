/**
 * The studying plate: three exam questions with their answers behind the card.
 *
 * Invented content in the product's shape — a `list` whose rows carry the prose they open
 * (`target: 'sidebar'`, the peek), so the press puts the answer in the panel and the border
 * stays where the wearer left it. The distinction is the point of the beat: the questions
 * are chemistry, which is what a person actually studies at a desk next to a stove, and
 * nothing about the shape changes between this plate and a deck of arithmetic cards.
 */
import type { Widget } from '@lod/widget-spec';

/** What a person says: the sentence the drafter would have built this from. */
export const DECK_SENTENCE = 'make chemistry flashcards for my exam';

const card = (id: string, question: string, answer: string) => ({
  id,
  label: question,
  open: { body: answer, target: 'sidebar' as const },
});

export const CHEMISTRY: Widget = {
  id: 'film-chemistry',
  type: 'list',
  title: 'chemistry',
  items: [
    card('c0', 'molar mass of NaCl?', '58.44 g/mol — 22.99 for sodium, 35.45 for chlorine.'),
    card('c1', 'oxidation state of Mn in KMnO4?', '+7. Oxygen holds -2 four times, potassium +1.'),
    card('c2', 'which way does equilibrium shift when pressure rises?', 'Toward the side with fewer gas molecules.'),
  ],
  bindings: { press: { op: 'view.open' }, doublePress: { op: 'view.close' } },
};
