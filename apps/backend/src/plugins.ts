import gmail from '@lod/plugin-gmail';
import tasks from '@lod/plugin-tasks';
import type { PluginManifest, PluginTool } from '@lod/plugin-kit';

/** Every plugin the Worker knows. New sources plug in by adding a package here. */
export const PLUGINS: PluginManifest[] = [gmail, tasks];

export function findTool(plugin: string, tool: string): { manifest: PluginManifest; tool: PluginTool } | null {
  const manifest = PLUGINS.find((p) => p.name === plugin);
  const t = manifest?.tools.find((x) => x.name === tool);
  return manifest && t ? { manifest, tool: t } : null;
}

/** Replace "$selected.ref" anywhere in args with the selected item's ref. */
export function bindSelected(args: Record<string, unknown>, ref: string | undefined): Record<string, unknown> {
  return JSON.parse(JSON.stringify(args), (_k, v) => (v === '$selected.ref' ? ref : v));
}
