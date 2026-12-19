import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { importLegacy } from '../src/legacyDatabase';
import type { SqlStore } from '../src/sql';

export function memoryDb() {
  const sqlite = new DatabaseSync(':memory:', { enableForeignKeyConstraints: false });
  const store: SqlStore = {
    async run(sql, params = []) { return Number(sqlite.prepare(sql).run(...params as SQLInputValue[]).changes); },
    async all<T>(sql: string, params: SQLInputValue[] = []) {
      return sqlite.prepare(sql).all(...params).map(row => ({ ...row })) as T[];
    },
    async get<T>(sql: string, params: SQLInputValue[] = []) { return sqlite.prepare(sql).get(...params) as T | undefined; }
  };
  return { ...store, sqlite, close: () => sqlite.close() };
}
type MemoryDb = ReturnType<typeof memoryDb>;
export const run = (db: MemoryDb, sql: string, params?: unknown[]) => db.run(sql, params);
export const all = (db: MemoryDb, sql: string) => db.all<any>(sql);
export const close = (db: MemoryDb) => db.close();
export const exec = async (db: MemoryDb, sql: string) => db.sqlite.exec(sql);
export const migrate = async (db: MemoryDb) => importLegacy(db.sqlite);
