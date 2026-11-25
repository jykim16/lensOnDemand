import { describe, expect, it } from 'vitest';
import { findTool } from '../src/plugins.js';

describe('findTool', () => {
  it('finds a tool by the manifest names', () => {
    expect(findTool('gmail', 'archive')?.tool.name).toBe('archive');
    expect(findTool('tasks', 'list_tasks')?.tool.name).toBe('list_tasks');
  });

  it('finds it however the agent spelled the pair in the widget', () => {
    // The guide writes "gmail.archive" while the agent's function tools are named
    // "gmail_search", so it writes either form, sometimes capitalised or spaced.
    const spellings: [string, string, string][] = [
      ['gmail', 'archive', 'archive'],
      ['Gmail', 'archive', 'archive'],
      ['GMAIL', 'ARCHIVE', 'archive'],
      [' gmail ', ' archive ', 'archive'],
      ['gmail_archive', 'archive', 'archive'],
      ['gmail', 'gmail_archive', 'archive'],
      ['gmail_star', 'star', 'star'],
      ['Google Tasks', 'list_tasks', 'list_tasks'],
    ];
    for (const [plugin, tool, expected] of spellings) {
      expect(findTool(plugin, tool)?.tool.name, `${plugin}.${tool}`).toBe(expected);
    }
  });

  it('still misses a name no plugin has, so the caller can say so', () => {
    expect(findTool('gmail', 'archive_email')).toBeNull();
    expect(findTool('google', 'archive')).toBeNull();
    expect(findTool('calendar', 'list')).toBeNull();
  });
});
