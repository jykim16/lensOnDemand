import { z } from 'zod';
import { defineTool, getJson, type PluginManifest } from '@lod/plugin-kit';

/**
 * Google Tasks plugin (chosen over Keep on Nov 25): works on a consumer Google
 * account and completes items in place. Plain fetch against the Tasks REST API;
 * not yet run against a real account.
 */

const API = 'https://tasks.googleapis.com/tasks/v1';

type TaskList = { id: string; title: string };
type Task = { id: string; title: string; status: 'needsAction' | 'completed'; due?: string };

/**
 * The end of the day `days` from today, UTC, which is the shape the Tasks API's dueMin/dueMax
 * take. `Task.due` carries a date and no time, so a horizon at the end of a day never cuts a
 * task that falls on the last day it names.
 */
function dueHorizon(days: number): string {
  const d = new Date();
  d.setUTCHours(0, 0, 0, 0);
  d.setUTCDate(d.getUTCDate() + days);
  d.setUTCHours(23, 59, 59, 999);
  return d.toISOString();
}

export const tasks: PluginManifest = {
  name: 'tasks',
  title: 'Google Tasks',
  description: 'Show a task list as a checklist, tick items off and add new ones.',
  auth: { kind: 'oauth', provider: 'google', scopes: ['https://www.googleapis.com/auth/tasks'] },
  tools: [
    defineTool({
      name: 'list_lists',
      description: 'List the task lists, e.g. to find "Groceries".',
      input: z.object({}),
      readOnly: true,
      async run(_args, ctx) {
        const r = await getJson<{ items?: TaskList[] }>(ctx, `${API}/users/@me/lists?maxResults=100`);
        return (r.items ?? []).map((l) => ({ id: l.id, title: l.title }));
      },
    }),
    defineTool({
      name: 'list_tasks',
      description:
        'Tasks in one list, open ones first. Pass dueWithinDays to keep only tasks that fall due '
        + 'within that many days from today (overdue ones included); leave it out for the whole list.',
      input: z.object({
        list: z.string().describe('task list id'),
        dueWithinDays: z.number().int().min(1).max(365).optional()
          .describe('keep only tasks due by the end of that many days from today; a task with no due date is not due'),
      }),
      readOnly: true,
      lens: {
        widget: 'checklist',
        itemLabel: '{title}',
        maxItems: 20,
        // Ticked from the phone as often as from the glasses, so the ticks are worth a
        // couple of minutes and no more.
        ttlSec: 120,
        onToggle: (ref, done, src) => ({ tool: 'complete', args: { list: src.list, task: ref, done } }),
      },
      async run({ list, dueWithinDays }, ctx) {
        const dueMax = dueWithinDays != null ? dueHorizon(dueWithinDays) : null;
        const query = new URLSearchParams({ showCompleted: 'true', showHidden: 'true', maxResults: '100' });
        if (dueMax) query.set('dueMax', dueMax);
        const r = await getJson<{ items?: Task[] }>(
          ctx, `${API}/lists/${encodeURIComponent(list)}/tasks?${query}`,
        );
        return (r.items ?? [])
          // The API applies dueMax itself; the rows are held to it here too, so the argument is
          // a filter this tool keeps rather than a request to a server that might not.
          .filter((t) => t.title && (!dueMax || (!!t.due && t.due <= dueMax)))
          .map((t) => ({ id: t.id, list, title: t.title, due: t.due ?? null, done: t.status === 'completed' }))
          .sort((a, b) => Number(a.done) - Number(b.done));
      },
    }),
    defineTool({
      name: 'complete',
      description: 'Mark a task done, or not done again with done=false.',
      input: z.object({ list: z.string(), task: z.string(), done: z.boolean() }),
      async run({ list, task, done }, ctx) {
        const t = await getJson<Task>(ctx, `${API}/lists/${encodeURIComponent(list)}/tasks/${encodeURIComponent(task)}`, {
          method: 'PATCH',
          body: JSON.stringify(done ? { status: 'completed' } : { status: 'needsAction', completed: null }),
        });
        return { ok: true, id: t.id, done: t.status === 'completed' };
      },
    }),
    defineTool({
      name: 'add',
      description: 'Add a task to a list.',
      input: z.object({ list: z.string(), title: z.string().max(200) }),
      async run({ list, title }, ctx) {
        const t = await getJson<Task>(ctx, `${API}/lists/${encodeURIComponent(list)}/tasks`, {
          method: 'POST', body: JSON.stringify({ title }),
        });
        return { ok: true, id: t.id };
      },
    }),
  ],
};

export default tasks;
