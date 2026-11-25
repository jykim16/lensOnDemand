import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { createWidget, SAVE_REFUSAL, WidgetSchema, withDefaults, type Widget } from '@lod/widget-spec';
import { signInitData } from '../src/telegram.js';
import { DeviceObject } from '../src/device.js';
import { DeviceRegistry } from '../src/registry.js';
import { sqlStorage } from './sql.js';

/**
 * Save and Reset end to end: the real Hono app over a real DeviceObject and a real
 * SQLite library, with only the lens's bearer token standing in for the glasses.
 * glasses-interaction.md section 3 is the spec: Save is idempotent under the widget's
 * title, a plugin-built widget saves with its provenance and comes back by name, a
 * widget with nothing in it refuses with the line the lens shows, and Reset restores
 * the state the widget opened with.
 */

const TOKEN = 'device-token';
const KEY = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))));

const ENV = {
  OPENAI_API_KEY: 'test', OPENAI_MODEL: 'test', DEEPGRAM_API_KEY: 'test', DEEPGRAM_MODEL: 'test',
  GOOGLE_CLIENT_ID: 'client', GOOGLE_CLIENT_SECRET: 'secret', TELEGRAM_BOT_TOKEN: '1:test',
  TELEGRAM_OWNER_ID: '1', DEVICE_TOKEN: TOKEN, CONNECTIONS_KEY: KEY, PUBLIC_BASE_URL: 'http://localhost:8787',
};

/** index.ts imports the same device.js, so the app drives the object this harness holds. */
const { default: app } = await import('../src/index.js');

type Device = {
  setCurrent(w: Widget | null): Widget | null;
  getCurrent(): Promise<{ widget: Widget | null }>;
  listSaved(): unknown[];
  saveWidget(input: { id?: string; name: string; triggers: string[]; description: string; params: unknown[]; spec: Record<string, unknown> }): unknown;
  sendSaved(id: string): Promise<Widget | null>;
};

function harness() {
  const sql = sqlStorage(new DatabaseSync(':memory:'));
  const device = new DeviceObject({ storage: { sql } } as never, ENV as never) as unknown as Device;
  // One control object for the whole harness: the studio's door reads its users table.
  const registry = new DeviceRegistry(
    { storage: { sql: sqlStorage(new DatabaseSync(':memory:')) } } as never, ENV as never);

  const env = {
    ...ENV,
    DEVICE: { idFromName: (n: string) => n, get: () => device },
    CONTROL: { idFromName: (n: string) => n, get: () => registry },
  };
  return {
    device,
    sql,
    /** A studio request, signed the way Telegram signs a Mini App's initData. */
    studio: async (path: string, init: RequestInit = {}) => {
      const initData = await signInitData(
        { auth_date: String(Math.floor(Date.now() / 1000)), user: JSON.stringify({ id: 1, first_name: 'J' }) },
        ENV.TELEGRAM_BOT_TOKEN,
      );
      return app.request(path, {
        ...init,
        headers: { authorization: `tma ${initData}`, 'content-type': 'application/json', ...init.headers },
      }, env as never);
    },
    /** A lens request: the device token is what the glasses carry. */
    call: (path: string, init: RequestInit = {}) =>
      app.request(
        path,
        { ...init, headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json', ...init.headers } },
        env as never,
      ),
    current: () => device.getCurrent(),
    saved: () => device.listSaved(),
  };
}
type Harness = ReturnType<typeof harness>;

const post = (h: Harness, path: string) => h.call(path, { method: 'POST' });

const press = (h: Harness, w: Widget, gesture: string) =>
  h.call(`/api/lens/widgets/${w.id}/action`, { method: 'POST', body: JSON.stringify({ gesture }) });

const checklist = (): Widget =>
  createWidget(
    WidgetSchema.parse({
      id: 'w-shop', type: 'checklist', title: 'Groceries', bindings: {},
      items: [{ id: 'i0', label: 'eggs' }, { id: 'i1', label: 'milk' }],
    }),
  );

const scoreboard = (): Widget =>
  createWidget(
    WidgetSchema.parse({
      id: 'w-score', type: 'counter', title: 'game night', bindings: {},
      counters: [{ id: 'c0', label: 'me', value: 0 }, { id: 'c1', label: 'sam', value: 0 }],
    }),
  );

/** A Google Tasks checklist as the agent builds it: plugin provenance, and its rows. */
const tasks = (): Widget =>
  createWidget(
    WidgetSchema.parse({
      id: 'w-tasks', type: 'checklist', title: 'Groceries', bindings: {},
      items: [{ id: 'i0', label: 'eggs', done: true, ref: 't1' }, { id: 'i1', label: 'milk', done: false, ref: 't2' }],
      source: { plugin: 'tasks', tool: 'list', args: { list: 'groceries' } },
    }),
  );

/** A card with nothing in it to render again: the one widget Save refuses. */
const hollow = (): Widget =>
  createWidget(WidgetSchema.parse({ id: 'w-hollow', type: 'text', title: 'Empty', body: '', bindings: {} }));

describe('POST /api/lens/widget/save', () => {
  it('needs the device token', async () => {
    const h = harness();
    h.device.setCurrent(checklist());

    const res = await h.call('/api/lens/widget/save', { method: 'POST', headers: { authorization: '' } });

    expect(res.status).toBe(401);
    expect(h.saved()).toEqual([]);
  });

  it('keeps the widget under its own title and returns it', async () => {
    const h = harness();
    h.device.setCurrent(checklist());

    const res = await post(h, '/api/lens/widget/save');
    const body = (await res.json()) as { widget: Widget; saved: { id: string; name: string }; again: boolean };

    expect(res.status).toBe(200);
    expect(body.again).toBe(false);
    expect(body.saved.name).toBe('Groceries');
    // The widget on glass now knows where it lives, so the next save updates that entry.
    expect(body.widget.savedFrom).toBe(body.saved.id);
    expect(h.saved()).toHaveLength(1);
  });

  it('saves twice to the one entry, with the change the wearer made', async () => {
    const h = harness();
    const w = checklist();
    h.device.setCurrent(w);
    const first = (await (await post(h, '/api/lens/widget/save')).json()) as { saved: { id: string } };

    await press(h, w, 'press');
    const res = await post(h, '/api/lens/widget/save');
    const body = (await res.json()) as {
      saved: { id: string; version: number; spec: { items: { done?: boolean }[] } }; again: boolean;
    };

    expect(body.again).toBe(true);
    expect(body.saved.id).toBe(first.saved.id);
    expect(body.saved.version).toBe(2);
    expect(h.saved()).toHaveLength(1);
    expect(body.saved.spec.items[0]?.done).toBe(true);
  });

  it('updates the one entry when a fresh widget comes back under the same title, other case and spacing', async () => {
    const h = harness();
    h.device.setCurrent(withDefaults(
      WidgetSchema.parse({
        id: 'w-score-1', type: 'counter', title: 'Game night scorer', bindings: {},
        counters: [{ id: 'c0', label: 'me', value: 0 }, { id: 'c1', label: 'sam', value: 0 }],
      }),
    ));
    const first = (await (await post(h, '/api/lens/widget/save')).json()) as {
      saved: { id: string; version: number }; again: boolean;
    };
    expect(first.again).toBe(false);
    expect(first.saved.version).toBe(1);

    // A second widget, never saved before, that the agent happens to title the same
    // game in different capitalisation and with a run of spaces. It is the same title,
    // so it is the same library entry: updated in place, version bumped, no twin.
    h.device.setCurrent(withDefaults(
      WidgetSchema.parse({
        id: 'w-score-2', type: 'counter', title: '  Game   NIGHT  scorer ', bindings: {},
        counters: [{ id: 'c0', label: 'me', value: 7 }, { id: 'c1', label: 'sam', value: 2 }],
      }),
    ));
    const second = (await (await post(h, '/api/lens/widget/save')).json()) as {
      saved: { id: string; version: number; spec: { counters: { value: number }[] } }; again: boolean;
    };

    expect(second.again).toBe(true);
    expect(second.saved.id).toBe(first.saved.id);
    expect(second.saved.version).toBe(2);
    expect(h.saved()).toHaveLength(1);
    expect(second.saved.spec.counters.map((c) => c.value)).toEqual([7, 2]);

    // And the name the voice matcher compares on is the same comparison, so the entry
    // saved under the other case still opens by the plain spoken title.
    const asked = (await (await h.call('/api/lens/request', {
      method: 'POST', body: JSON.stringify({ text: 'game night scorer' }),
    })).json()) as { widget: Widget };
    expect(asked.widget.savedFrom).toBe(first.saved.id);
  });

  it('keeps the library entry triggers a lens save did not carry', async () => {
    const h = harness();
    h.device.setCurrent(checklist());
    const first = (await (await post(h, '/api/lens/widget/save')).json()) as {
      saved: { id: string; name: string; description: string; params: unknown[]; spec: Record<string, unknown> };
    };

    // The studio is where trigger phrases are written, so the entry carries some.
    const { id, name, description, params, spec } = first.saved;
    h.device.saveWidget({ id, name, description, params, spec: { ...spec }, triggers: ['groceries', 'shopping'] });

    // A fresh widget under the same title saves over that entry from the glass, which
    // has no notion of phrases: they belong to the entry and must survive.
    h.device.setCurrent(withDefaults(WidgetSchema.parse({
      id: 'w-shop-2', type: 'checklist', title: 'Groceries', bindings: {},
      items: [{ id: 'i0', label: 'eggs' }, { id: 'i1', label: 'milk' }],
    })));
    const second = (await (await post(h, '/api/lens/widget/save')).json()) as {
      saved: { id: string; triggers: string[] };
    };

    expect(second.saved.id).toBe(id);
    expect(second.saved.triggers).toEqual(['groceries', 'shopping']);
    expect(h.saved()).toHaveLength(1);
  });

  it('keeps session state out of the stored definition', async () => {
    const h = harness();
    const w = scoreboard();
    h.device.setCurrent(w);
    await press(h, w, 'swipeUp');

    const body = (await (await post(h, '/api/lens/widget/save')).json()) as { saved: { spec: Record<string, unknown> } };

    expect(body.saved.spec.id).toBeUndefined();
    expect(body.saved.spec.start).toBeUndefined();
    expect(body.saved.spec.savedFrom).toBeUndefined();
    expect(body.saved.spec.title).toBe('game night');
  });

  it('saves a plugin-built widget with its source, and brings it back by name', async () => {
    const h = harness();
    h.device.setCurrent(tasks());

    const saved = (await (await post(h, '/api/lens/widget/save')).json()) as {
      saved: { id: string; name: string }; again: boolean;
    };

    expect(saved.again).toBe(false);
    expect(saved.saved.name).toBe('Groceries');
    expect(h.saved()).toHaveLength(1);

    // Asked for by name on the lens, the library answers on the fast path, no model:
    // the same rows, the same checks, the same provenance.
    const asked = (await (await h.call('/api/lens/request', {
      method: 'POST', body: JSON.stringify({ text: 'Groceries' }),
    })).json()) as { widget: Widget };

    expect(asked.widget.id).not.toBe('w-tasks');
    expect(asked.widget.savedFrom).toBe(saved.saved.id);
    expect(asked.widget.source).toEqual({ plugin: 'tasks', tool: 'list', args: { list: 'groceries' } });
    expect(asked.widget.items?.map((it) => [it.label, it.done, it.ref])).toEqual([
      ['eggs', true, 't1'],
      ['milk', false, 't2'],
    ]);
  });

  it('refuses a widget with nothing in it, with the line the lens shows', async () => {
    const h = harness();
    h.device.setCurrent(hollow());

    const res = await post(h, '/api/lens/widget/save');
    const body = (await res.json()) as { error: string; reason: string };

    expect(res.status).toBe(409);
    expect(body.reason).toBe('nothing_to_save');
    expect(body.error).toBe(SAVE_REFUSAL.nothing_to_save);
    expect(h.saved()).toEqual([]);
  });

  it('refuses on the home page, where there is no widget', async () => {
    const h = harness();

    const res = await post(h, '/api/lens/widget/save');
    const body = (await res.json()) as { reason: string };

    expect(res.status).toBe(409);
    expect(body.reason).toBe('no_widget');
  });
});

describe('POST /api/lens/widget/reset', () => {
  const reset = async (h: Harness) => {
    const res = await post(h, '/api/lens/widget/reset');
    return { res, body: (await res.json()) as { widget: Widget; serverNow: number } };
  };

  it('puts a changed widget back to the state it opened with', async () => {
    const h = harness();
    const w = scoreboard();
    h.device.setCurrent(w);
    await press(h, w, 'swipeUp');
    await press(h, w, 'swipeUp');
    await press(h, w, 'swipeDown');

    const before = await h.current();
    expect(before.widget?.counters?.map((c) => c.value)).toEqual([2, 1]);

    const { res, body } = await reset(h);

    expect(res.status).toBe(200);
    expect(body.widget.counters?.map((c) => c.value)).toEqual([0, 0]);
    expect(body.widget.undo).toBeUndefined();
    expect(body.widget.id).toBe(w.id);
    expect(body).not.toHaveProperty('nothingToReset');

    // And it is the widget the lens holds now, not just the route's answer.
    expect((await h.current()).widget?.counters?.map((c) => c.value)).toEqual([0, 0]);
  });

  it('puts a saved widget back to the definition it opened from', async () => {
    const h = harness();
    const w = checklist();
    h.device.setCurrent(w);
    await press(h, w, 'press');
    const saved = (await (await post(h, '/api/lens/widget/save')).json()) as { saved: { id: string } };

    const opened = (await h.device.sendSaved(saved.saved.id))!;
    expect(opened.items?.[0]?.done).toBe(true);
    await press(h, opened, 'press');
    expect((await h.current()).widget?.items?.[0]?.done).toBe(false);

    const { body } = await reset(h);

    expect(body.widget.id).toBe(opened.id);
    expect(body.widget.savedFrom).toBe(saved.saved.id);
    expect(body.widget.items?.map((it) => it.done)).toEqual([true, undefined]);
  });

  it('resets a plugin-built checklist after the rows change under it', async () => {
    const h = harness();
    const built = tasks();
    h.device.setCurrent(built);
    // What a plugin refresh writes back: the same rows, reticked from the source.
    h.device.setCurrent({ ...built, items: built.items!.map((it) => ({ ...it, done: true })) });
    expect((await h.current()).widget?.items?.map((it) => it.done)).toEqual([true, true]);

    const { body } = await reset(h);

    expect(body.widget.source).toEqual({ plugin: 'tasks', tool: 'list', args: { list: 'groceries' } });
    expect(body.widget.items?.map((it) => [it.label, it.done])).toEqual([['eggs', true], ['milk', false]]);
  });

  it('resets a saved widget loaded with its parameters to the values it was filled with', async () => {
    const h = harness();
    const created = await h.studio('/studio/api/saved', {
      method: 'POST',
      body: JSON.stringify({
        name: 'groceries',
        triggers: ['shopping list'],
        description: 'a list you tick off',
        params: [{ name: 'first', type: 'string', default: 'eggs' }],
        spec: {
          type: 'checklist', title: 'Groceries', bindings: {},
          items: [{ id: 'i0', label: { $param: 'first' } }, { id: 'i1', label: 'milk' }],
        },
      }),
    });
    const saved = (await created.json()) as { id: string };

    const opened = (await (await h.studio(`/studio/api/saved/${saved.id}/send`, { method: 'POST' })).json()) as {
      widget: Widget;
    };
    expect(opened.widget.items?.[0]?.label).toBe('eggs');

    await press(h, opened.widget, 'press');
    expect((await h.current()).widget?.items?.[0]?.done).toBe(true);

    const { body } = await reset(h);

    expect(body.widget.items).toEqual([{ id: 'i0', label: 'eggs' }, { id: 'i1', label: 'milk' }]);
    expect(body.widget.id).toBe(opened.widget.id);
  });

  it('answers with the same widget twice, and never with a refusal field', async () => {
    const h = harness();
    const w = checklist();
    h.device.setCurrent(w);
    await press(h, w, 'press');

    const first = await reset(h);
    const second = await reset(h);

    expect(second.body.widget).toEqual(first.body.widget);
    expect(first.body).not.toHaveProperty('nothingToReset');
    expect(second.body).not.toHaveProperty('nothingToReset');
    expect(Object.keys(first.body).sort()).toEqual(['serverNow', 'widget']);
  });

  it('gives a widget stored before the snapshot existed one the first time it opens, and resets it', async () => {
    const h = harness();
    // Exactly what the device's storage held before the creation snapshot existed.
    const legacy = {
      id: 'w-old', type: 'checklist', title: 'Groceries', bindings: {},
      items: [{ id: 'i0', label: 'eggs' }, { id: 'i1', label: 'milk' }],
    };
    h.sql.exec(`INSERT INTO kv (k, v) VALUES ('current', ?)`, JSON.stringify(legacy));

    const opened = (await (await h.call('/api/lens/widget')).json()) as { widget: Widget };
    expect(opened.widget.start).toEqual({ items: legacy.items });

    h.device.setCurrent({ ...opened.widget, selected: 1, items: opened.widget.items!.map((it) => ({ ...it, done: true })) });
    const { res, body } = await reset(h);

    expect(res.status).toBe(200);
    expect(body.widget.items).toEqual(legacy.items);
    expect(body.widget).not.toHaveProperty('nothingToReset');
  });

  it('does not make a widget with no session state an exception', async () => {
    const h = harness();
    const w = hollow();
    h.device.setCurrent(w);

    const { res, body } = await reset(h);

    expect(res.status).toBe(200);
    expect(w.start).toEqual({});
    expect(body.widget).toEqual(w);
  });
});

describe('widget.close through the action route', () => {
  it('closes the widget, leaving the home page behind it', async () => {
    const h = harness();
    const w = WidgetSchema.parse({
      ...checklist(), menu: [{ label: 'Close', action: { op: 'widget.close' } }],
    });
    h.device.setCurrent(w);

    const res = await h.call(`/api/lens/widgets/${w.id}/action`, {
      method: 'POST', body: JSON.stringify({ menuItemId: 1 }),
    });

    expect(((await res.json()) as { widget: Widget | null }).widget).toBeNull();
  });
});
