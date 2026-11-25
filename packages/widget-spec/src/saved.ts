import { z } from 'zod';
import { WidgetSchema, type Widget } from './schema.js';
import { createWidget } from './ops.js';

/**
 * Saved widgets from the Telegram studio. A saved spec is an ordinary widget
 * where any field may hold {"$param": "name"}; fillParams() swaps in values
 * (or defaults) and the result must pass WidgetSchema, which is checked at
 * save time so a saved widget can't fail later on the lens.
 */

export const ParamSchema = z.object({
  name: z.string().regex(/^[a-z][a-z0-9_]*$/),
  type: z.enum(['number', 'string', 'boolean']),
  default: z.union([z.number(), z.string(), z.boolean()]),
});
export type Param = z.infer<typeof ParamSchema>;

export const SavedWidgetSchema = z.object({
  id: z.string(),
  name: z.string().min(1).max(40),
  triggers: z.array(z.string().min(1)).max(10),
  description: z.string().max(200),
  params: z.array(ParamSchema).max(8),
  spec: z.record(z.string(), z.unknown()), // a Widget with {"$param"} placeholders, minus id
  version: z.number().int().positive(),
});
export type SavedWidget = z.infer<typeof SavedWidgetSchema>;

type Json = unknown;

function fill(node: Json, values: Record<string, unknown>): Json {
  if (Array.isArray(node)) return node.map((n) => fill(n, values));
  if (node && typeof node === 'object') {
    const keys = Object.keys(node);
    if (keys.length === 1 && keys[0] === '$param') {
      return values[(node as { $param: string }).$param];
    }
    return Object.fromEntries(Object.entries(node).map(([k, v]) => [k, fill(v, values)]));
  }
  return node;
}

export function fillParams(saved: SavedWidget, id: string, given: Record<string, unknown> = {}): Widget {
  const values: Record<string, unknown> = {};
  for (const p of saved.params) values[p.name] = given[p.name] ?? p.default;
  const widget = fill({ ...saved.spec, id, savedFrom: saved.id }, values) as Record<string, unknown>;
  return createWidget(WidgetSchema.parse(widget));
}

/** Lowercase, strip punctuation, squash spaces: used by the fast path. */
export function normalize(s: string): string {
  return s.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();
}

/**
 * Fast path: match a transcript to a saved widget by name or trigger phrase,
 * with no model call. A number in the request fills the first number param
 * ("pasta timer 9" -> minutes = 9).
 */
export function matchSaved(
  transcript: string,
  library: SavedWidget[],
): { saved: SavedWidget; params: Record<string, unknown> } | null {
  const t = normalize(transcript);
  const withoutNumbers = normalize(t.replace(/\d+(\.\d+)?/g, ' '));
  for (const saved of library) {
    const phrases = [saved.name, ...saved.triggers].map(normalize);
    const hit = phrases.some(
      (p) => p.length > 0 && (t === p || withoutNumbers === p || t === `start ${p}` || t === `open ${p}`),
    );
    if (!hit) continue;
    const params: Record<string, unknown> = {};
    const num = t.match(/\d+(\.\d+)?/);
    const numParam = saved.params.find((p) => p.type === 'number');
    if (num && numParam) params[numParam.name] = Number(num[0]);
    return { saved, params };
  }
  return null;
}
