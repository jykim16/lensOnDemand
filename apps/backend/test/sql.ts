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
      // Any SELECT goes through the statement path, params or not: a paramless read
      // (listSaved's) is still a read, and returning [] for it hid the whole library.
      if (/^\s*select/i.test(sql)) {
        const rows = db.prepare(sql).all(...(params as never[])) as T[];
        return { toArray: () => rows };
      }
      if (!params.length) {
        db.exec(sql);
        return { toArray: () => [] as T[] };
      }
      db.prepare(sql).run(...(params as never[]));
      return { toArray: () => [] as T[] };
    },
  };
}
