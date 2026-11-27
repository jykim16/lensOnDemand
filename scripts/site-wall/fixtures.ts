import type { WallTile } from './page-html.js';

/**
 * Two placeholder tiles until Frames' LENS-64 fixture module lands in the repo. The
 * sentences and clauses are the landing page's own `Try saying` lines, so nothing here
 * is an invented caption: the generator, the layout and the page's structure are what
 * this file exists to exercise.
 */
export const WALL_TILES: WallTile[] = [
  {
    said: 'show my grocery list',
    does: 'your Google Tasks list, tick as you shop',
    widget: {
      id: 'wall-groceries',
      type: 'checklist',
      title: 'groceries',
      bindings: { press: { op: 'item.toggle' } },
      selected: 0,
      items: [
        { id: 'spaghetti', label: 'spaghetti' },
        { id: 'parmesan', label: 'parmesan' },
        { id: 'basil', label: 'basil' },
        { id: 'eggs', label: 'eggs', done: true },
        { id: 'tomatoes', label: 'tomatoes', done: true },
        { id: 'olive-oil', label: 'olive oil', done: true },
      ],
    },
  },
  {
    label: 'the library you come back to',
    does: 'saved widgets, called back by name with no wait',
    home: {
      rows: [
        { id: 'wall-pasta', name: 'pasta' },
        { id: 'wall-groceries', name: 'groceries' },
        { id: 'wall-game-night', name: 'game night' },
      ],
      border: 'wall-pasta',
      count: 3,
    },
  },
];
