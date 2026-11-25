import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { fileURLToPath } from 'node:url';

/**
 * The rule that makes a second template cheap later (widget-types.md §1, §5): a type
 * module draws into the region it is handed and never reads the canvas. A polish
 * thread can then change one type's drawing without touching anyone else's.
 */

describe('no type module reads the canvas', () => {
  const modules = ['list.ts', 'reader.ts', 'watch.ts'];
  for (const module of modules) {
    it(`${module} names no canvas constant and no band`, () => {
      const source = readFileSync(fileURLToPath(new URL(`../src/render/${module}`, import.meta.url)), 'utf8');
      // A type that reads these is assuming it owns the screen, which is the rule the
      // region model exists to remove (widget-types.md §1). `REGIONS` may be imported
      // by a module only to describe today's template in an exported helper.
      for (const forbidden of ['CANVAS.width', 'CANVAS.height', 'BANDS.body', 'BANDS.title', 'BANDS.hint']) {
        expect(source).not.toContain(forbidden);
      }
      expect(source).not.toMatch(/width:\s*INNER_W/);
    });
  }
});
