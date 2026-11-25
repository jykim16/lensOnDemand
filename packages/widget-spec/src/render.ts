/**
 * The renderer, split by responsibility (widget-types.md §5). Everything it exported
 * before still comes from here, so nothing that imports the package has to move:
 *
 * - ./render/regions.ts   the region model: the canvas, today's rectangles, the container shapes
 * - ./render/components.ts which component draws which type
 * - ./render/text.ts      measuring and fitting, shared by every component
 * - ./render/list.ts      checklist, list and scoreboard rows
 * - ./render/reader.ts    reader pages, and the plain text card
 * - ./render/watch.ts     the countdown: hero digits, seconds, rail
 * - ./render/chrome.ts    title band with its state indicator, hint band with its gutter
 * - ./render/sidebar.ts   the sidebar frame and the hooks that point it at the body
 * - ./render/child.ts     the prose child a row with `open` pushes
 * - ./render/frames.ts    what one page needs on glass after another: a rebuild, or a text upgrade
 * - ./render/page.ts      page assembly: pick a component, hand it its region
 *
 * The rules it enforces are LENS-6 section 3 and glasses-interaction.md §1: title left
 * with a state slot on the right, hints generated from the widget's bindings, whole rows
 * only, and measured ellipses (never "...").
 */

export * from './render/regions.js';
export * from './render/text.js';
export * from './render/components.js';
export * from './render/list.js';
export * from './render/reader.js';
export * from './render/watch.js';
export * from './render/sidebar.js';
export * from './render/chrome.js';
export * from './render/child.js';
export * from './render/frames.js';
export * from './render/page.js';
