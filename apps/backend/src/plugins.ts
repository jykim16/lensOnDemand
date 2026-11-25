import gmail from '@lod/plugin-gmail';
import tasks from '@lod/plugin-tasks';
import type { PluginManifest, PluginTool } from '@lod/plugin-kit';

/** Every plugin the Worker knows. New sources plug in by adding a package here. */
export const PLUGINS: PluginManifest[] = [gmail, tasks];

/** Case, spacing and separators are not information: "Gmail archive", "gmail_archive" and "gmail.archive" are one name. */
const key = (s: string) => s.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');

/**
 * The agent writes plugin names into widgets by hand, so the spelling follows the
 * prompt rather than the manifest: it mixes "gmail.archive" with the function-tool
 * form it was given ("gmail_archive") and sometimes capitalises. Match all of them,
 * and still fail on a name no plugin has, so action() can say so instead of going
 * quiet.
 */
export function findTool(plugin: string, tool: string): { manifest: PluginManifest; tool: PluginTool } | null {
  const p = key(plugin);
  const manifest =
    PLUGINS.find((m) => key(m.name) === p) ??
    PLUGINS.find((m) => key(m.title) === p) ??
    PLUGINS.find((m) => p.startsWith(`${key(m.name)}_`));
  if (!manifest) return null;

  const t = key(tool);
  const bare = key(manifest.name);
  const names = t.startsWith(`${bare}_`) ? [t, t.slice(bare.length + 1)] : [t];
  const found = manifest.tools.find((x) => names.includes(key(x.name)));
  return found ? { manifest, tool: found } : null;
}

/** Replace "$selected.ref" anywhere in args with the selected item's ref. */
export function bindSelected(args: Record<string, unknown>, ref: string | undefined): Record<string, unknown> {
  return JSON.parse(JSON.stringify(args), (_k, v) => (v === '$selected.ref' ? ref : v));
}
