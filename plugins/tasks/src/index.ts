import { z } from 'zod';
import { defineTool, getJson, type PluginManifest } from '@lod/plugin-kit';

/**
 * Google Tasks plugin (chosen over Keep on Nov 25): works on a consumer Google
 * account and completes items in place. Plain fetch against the Tasks REST API;
 * not yet run against a real account.
 */

const API = 'https://tasks.googleapis.com/tasks/v1';

type TaskList = { id: string; title: string };
type Task = { id: string; title: string; status: 'needsAction' | 'completed' };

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
      description: 'Tasks in one list, open ones first. Use the result as a checklist.',
      input: z.object({ list: z.string().describe('task list id') }),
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
      async run({ list }, ctx) {
        const r = await getJson<{ items?: Task[] }>(
          ctx, `${API}/lists/${encodeURIComponent(list)}/tasks?showCompleted=true&showHidden=true&maxResults=100`,
        );
        return (r.items ?? [])
          .filter((t) => t.title)
          .map((t) => ({ id: t.id, list, title: t.title, done: t.status === 'completed' }))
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
