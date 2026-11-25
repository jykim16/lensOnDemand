import type { DatabaseSync as Database } from 'node:sqlite';

/**
 * The slice of the Workers SQL storage API device.ts uses, over a real SQLite
 * database (node:sqlite), so the tests run the DO's own CREATE/INSERT/SELECT code
 * instead of a stub that only pretends to.
 */

export type TestSql = {
  exec: <T = Record<string, unknown>>(sql: string, ...params: unknown[]) => { toArray: () => T[] };
};

/** Wraps an in-memory database; the DO constructor runs its multi-statement schema call with no params. */
export function sqlStorage(db: Database): TestSql {
  return {
    exec<T>(sql: string, ...params: unknown[]) {
      if (!params.length) {
        db.exec(sql);
        return { toArray: () => [] as T[] };
      }
      const stmt = db.prepare(sql);
      if (/^\s*select/i.test(sql)) {
        const rows = stmt.all(...(params as never[])) as T[];
        return { toArray: () => rows };
      }
      stmt.run(...(params as never[]));
      return { toArray: () => [] as T[] };
    },
  };
}
