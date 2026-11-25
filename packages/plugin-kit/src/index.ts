import type { z } from 'zod';

/**
 * The plugin interface. Workers can't start processes, so a plugin is a
 * TypeScript package the Worker imports, not a local MCP server. Each tool is
 * MCP-shaped (name, description, input schema, readOnly/destructive hints), so
 * a later adapter can serve the same packages as remote MCP servers.
 */

export type LensHint = {
  widget: 'list' | 'reader' | 'checklist';
  itemLabel?: string; // e.g. "{from} · {subject}"
  maxItems?: number;
  /**
   * How long this tool's rows stay fresh, in seconds. It is a cadence, not a polling
   * interval: nothing re-reads the source on a timer, and the widget goes `stale · 2m`
   * the next time it is looked at rather than costing battery while nobody looks.
   * Absent means the answer does not decay (a message's text, a list's order) and the
   * widget is only re-read when the wearer asks.
   */
  ttlSec?: number;
  /** Press on a list item from this tool: which tool opens it. */
  onOpen?: (ref: string, sourceArgs: Record<string, unknown>) => { tool: string; args: Record<string, unknown> };
  /** Press on a checklist item from this tool: which tool writes the tick back. */
  onToggle?: (ref: string, done: boolean, sourceArgs: Record<string, unknown>) => { tool: string; args: Record<string, unknown> };
  /** Turn this tool's result into the widget the lens shows (used for opened items). */
  present?: (result: unknown) => { title: string; body: string };
};

/** What a tool's run() gets: credentials for its connection, and fetch. */
export type ToolContext = {
  /** OAuth access token (refreshed by the backend) or API key, per the manifest's auth kind. */
  credential: string;
  fetch: typeof fetch;
};

export type PluginTool<S extends z.ZodObject = z.ZodObject> = {
  name: string;
  description: string;
  input: S;
  readOnly?: boolean;
  /** Destructive tools always run behind a confirm press on the lens, whatever the model said. */
  destructive?: boolean;
  lens?: LensHint;
  run: (args: z.infer<S>, ctx: ToolContext) => Promise<unknown>;
};

export type PluginAuth =
  | { kind: 'oauth'; provider: 'google'; scopes: string[] }
  | { kind: 'apiKey'; label: string; test: (key: string, f: typeof fetch) => Promise<boolean> };

export type PluginManifest = {
  name: string; // stable id, e.g. "gmail"
  title: string; // shown in the studio's Connections screen
  description: string;
  auth: PluginAuth;
  tools: PluginTool[];
};

/** Helper that keeps each tool's arg type tied to its schema. */
export function defineTool<S extends z.ZodObject>(t: PluginTool<S>): PluginTool {
  return t as unknown as PluginTool;
}

export class PluginHttpError extends Error {
  constructor(public status: number, public body: string) {
    super(`HTTP ${status}: ${body.slice(0, 200)}`);
  }
  /** The backend marks the connection "needs reconnecting" on these. */
  get isAuthError() {
    return this.status === 401 || this.status === 403;
  }
}

export async function getJson<T>(ctx: ToolContext, url: string, init: RequestInit = {}): Promise<T> {
  const res = await ctx.fetch(url, {
    ...init,
    headers: { authorization: `Bearer ${ctx.credential}`, 'content-type': 'application/json', ...init.headers },
  });
  const text = await res.text();
  if (!res.ok) throw new PluginHttpError(res.status, text);
  return (text ? JSON.parse(text) : {}) as T;
}
