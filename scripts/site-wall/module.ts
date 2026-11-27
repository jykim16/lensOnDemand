import type { HomeState, Widget } from '@lod/widget-spec';

/**
 * Writes `apps/backend/src/site/wall-fixtures.ts` from a fresh capture. The capture itself
 * is `apps/backend/test/wall-recapture.test.ts`; this module only turns its result into the
 * file, so the fifteen sentences are the drafter's words and nothing here edits them.
 *
 * The file it emits keeps the shape Frames landed: `AGENT_WIDGETS` holds exactly what came
 * back, and a tile that fills in state for a still says so with `...AGENT_WIDGETS.<id>` plus
 * the fields it changed. Every tile's comment states what its caption is: a fresh run of
 * that sentence on the capture's date at the capture's commit, never "verbatim intent case",
 * because a fresh run is a claim a reader can check.
 */

export type TileRecord = {
  id: string;
  group: 'figure' | 'rows' | 'prose' | 'chrome';
  says: string;
  note: string;
  provenance: 'agent' | 'agent+data' | 'fixture';
  widget?: Widget;
  home?: HomeState;
  selected?: number;
  sidebar?: boolean;
};

export type Capture = {
  /** The raw widget the drafter returned, `id` already rewritten to `ww-<tile>`. */
  captures: Record<string, Widget>;
  tiles: readonly TileRecord[];
  /** Comment lines for a tile, unindented, in the order they should read. */
  comments: Record<string, readonly string[]>;
  capturedOn: string;
  commit: string;
  model: string;
};

const HEADER = (c: Capture): string => `/**
 * The tile set the widget wall is drawn from — the one module to edit to add, drop or reword
 * a tile. Nothing here draws: the wall calls renderPage() for a widget and homePage() for the
 * library, so what it shows is what the lens itself draws at 576x288.
 *
 * A tile is a caption plus the data the renderer is handed. Every caption is a fresh drafter
 * run: one requestWidget call per sentence on ${c.model}, no plugin connections, through the
 * same path apps/backend/src/agent.ts uses, captured ${c.capturedOn} at \`${c.commit}\`.
 * Each tile's comment says which sentence was run and whether that sentence is also a case
 * in apps/backend/test/agent-intent.test.ts — a fresh run of the case's sentence, never a
 * copy of the test's fixture, because those two stopped being the same thing the first time
 * the drafter changed.
 *
 * Provenance, per widget (\`provenance\`):
 *
 *   agent       exactly what the drafter returned for the caption (AGENT_WIDGETS below).
 *   agent+data  the drafter's shape with values filled in for a still: a score, a rating, a
 *               remaining time, a card turned over. Shape, domains, formats and bindings are
 *               the model's; only state changed.
 *   fixture     not a widget at all (home is the saved library).
 *
 * The retired counter type appears nowhere: the schema still accepts it for widgets already
 * stored, but no tile shows a shape the drafter no longer authors.
 *
 * A fixture that stops being a legal widget fails the test suite rather than a page:
 * scripts/site-wall/wall.test.ts parses every tile's widget through WidgetSchema and
 * withDefaults(), so the schema is the gate and this module needs no runtime check of its own.
 *
 * Regenerate it with \`pnpm wall:recapture\` (spends real tokens, needs OPENAI_API_KEY) and
 * then \`pnpm site:wall\`.
 */
import type { HomeState, Widget } from '@lod/widget-spec';
`;

const indent = (text: string, by: string): string => text.split('\n').map((line) => (line ? by + line : line)).join('\n');

function json(value: unknown, by: string): string {
  return JSON.stringify(value, null, 2).split('\n').map((line, i) => (i === 0 || !line ? line : by + line)).join('\n');
}

/** The fields a still changed, so the emitted tile reads as the capture plus its own state. */
function changed(capture: Widget, widget: Widget): string[] {
  return Object.keys(widget).filter((key) => {
    const k = key as keyof Widget;
    return JSON.stringify(widget[k]) !== JSON.stringify(capture[k]);
  });
}

function widgetField(tile: TileRecord, capture: Widget | undefined): string {
  if (!tile.widget) throw new Error(`tile ${tile.id} has no widget`);
  if (!capture) return json(tile.widget, '    ');
  const fields = changed(capture, tile.widget);
  if (!fields.length) return `AGENT_WIDGETS.${tile.id}`;
  const parts = fields.map((key) => `      ${key}: ${json((tile.widget as Record<string, unknown>)[key], '      ')},`);
  return `{\n      ...AGENT_WIDGETS.${tile.id},\n${parts.join('\n')}\n    }`;
}

export function moduleSource(capture: Capture): string {
  const out: string[] = [HEADER(capture)];

  out.push(`/**
 * The raw capture: what requestWidget returned on ${capture.capturedOn} at \`${capture.commit}\`,
 * frozen. Only the \`id\` field was rewritten; everything else is the model's. A tile that
 * changes a value does it in TILES below, so the shapes here stay exactly as the drafter
 * authored them.
 */
export const AGENT_WIDGETS = {
${Object.entries(capture.captures).map(([id, widget]) => `  ${id}: ${json(widget, '  ')} as Widget,`).join('\n')}
};
`);

  out.push(`/** The instant a still is drawn at: fixed, so the checked-in plates do not drift between runs. */
export const NOW = Date.UTC(2026, 10, 26, 17, 4, 0);

const at = (sec: number) => new Date(NOW + sec * 1000).toISOString();

export type Tile = {
  /** Anchor id, so a link can point at one tile. */
  id: string;
  group: 'figure' | 'rows' | 'prose' | 'chrome';
  /** What the wearer says, in quotes on the page. */
  says: string;
  /** One line: what the tile demonstrates. */
  note: string;
  provenance: 'agent' | 'agent+data' | 'fixture';
  widget?: Widget;
  home?: HomeState;
  /** The bordered row, as the lens would have it. */
  selected?: number;
  /** Draw the sidebar overlay (the panel). */
  sidebar?: boolean;
};

export const TILES: Tile[] = [`);

  for (const tile of capture.tiles) {
    const lines: string[] = [];
    for (const comment of capture.comments[tile.id] ?? []) lines.push(`    // ${comment}`);
    lines.push(`    id: '${tile.id}',`);
    lines.push(`    group: '${tile.group}',`);
    lines.push(`    says: ${JSON.stringify(tile.says)},`);
    lines.push(`    note: ${JSON.stringify(tile.note)},`);
    lines.push(`    provenance: '${tile.provenance}',`);
    if (tile.widget) {
      lines.push(`    widget: ${widgetField(tile, capture.captures[tile.id])},`);
    }
    if (tile.home) lines.push(`    home: ${json(tile.home, '    ')},`);
    if (tile.selected != null) lines.push(`    selected: ${tile.selected},`);
    if (tile.sidebar) lines.push(`    sidebar: true,`);
    out.push(`  {\n${lines.join('\n')}\n  },`);
  }

  out.push('];');
  return out.join('\n');
}
