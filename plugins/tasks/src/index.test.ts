import { describe, expect, it } from 'vitest';
import type { ToolContext } from '@lod/plugin-kit';
import tasks from './index.js';

/**
 * The due filter "my tasks due this week" needs (JON-130): the argument has to reach the Tasks
 * API and the rows have to obey it, or the title cannot say "due".
 */

const listTasks = tasks.tools.find((t) => t.name === 'list_tasks')!;

const fetches: string[] = [];

function ctx(items: Record<string, unknown>[]): ToolContext {
  return {
    credential: 'tok',
    fetch: (async (url: string) => {
      fetches.push(String(url));
      return new Response(JSON.stringify({ items }));
    }) as unknown as typeof fetch,
  };
}

/** The API's answer, with its own filtering ignored, so the tool's own hold is what is measured. */
const rows = [
  { id: 't0', title: 'eggs', status: 'needsAction', due: '2026-11-20T00:00:00.000Z' },
  { id: 't1', title: 'milk', status: 'needsAction', due: '2026-11-29T00:00:00.000Z' },
  { id: 't2', title: 'someday', status: 'needsAction' },
  { id: 't3', title: 'next month', status: 'needsAction', due: '2026-12-31T00:00:00.000Z' },
];

describe('tasks.list_tasks due filter', () => {
  it('reads the whole list and sends no dueMax when no window is asked for', async () => {
    fetches.length = 0;
    const out = (await listTasks.run({ list: 'L1' }, ctx(rows))) as { id: string; due: string | null }[];
    expect(fetches[0]).toContain('/lists/L1/tasks');
    expect(fetches[0]).not.toContain('dueMax');
    expect(out.map((t) => t.id)).toEqual(['t0', 't1', 't2', 't3']);
    expect(out.find((t) => t.id === 't2')!.due).toBeNull();
  });

  it('sends dueMax and keeps only tasks due inside the window', async () => {
    fetches.length = 0;
    const out = (await listTasks.run({ list: 'L1', dueWithinDays: 7 }, ctx(rows))) as { id: string }[];
    const url = new URL(fetches[0]!);
    const dueMax = url.searchParams.get('dueMax');
    expect(dueMax).toBeTruthy();
    const horizon = Date.now() + 7 * 86_400_000;
    expect(Date.parse(dueMax!)).toBeGreaterThan(horizon);
    expect(Date.parse(dueMax!)).toBeLessThan(horizon + 2 * 86_400_000);
    // Overdue and soon survive; undated ("not due") and beyond the horizon do not.
    expect(out.map((t) => t.id)).toEqual(['t0', 't1']);
  });

  it('still keeps the due date on each row, so the lens mapping can read it', async () => {
    const out = (await listTasks.run({ list: 'L1', dueWithinDays: 7 }, ctx(rows))) as { title: string; due: string | null }[];
    expect(out).toEqual([
      { id: 't0', list: 'L1', title: 'eggs', due: '2026-11-20T00:00:00.000Z', done: false },
      { id: 't1', list: 'L1', title: 'milk', due: '2026-11-29T00:00:00.000Z', done: false },
    ]);
  });
});
