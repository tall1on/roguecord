import type { Prisma } from '@prisma/client';

export interface SqlStore {
  all<T>(sql: string, params?: unknown[]): Promise<T[]>;
  get<T>(sql: string, params?: unknown[]): Promise<T | undefined>;
  run(sql: string, params?: unknown[]): Promise<number>;
}

// Raw SQLite projections are also used as wire payloads. Keep the previous
// number and UTC timestamp representations rather than leaking BigInt/Date.
export function sqlStore(client: Prisma.TransactionClient): SqlStore {
  async function all<T>(sql: string, params: unknown[] = []) {
    const rows = await client.$queryRawUnsafe<Record<string, unknown>[]>(sql, ...params);
    for (const row of rows) {
      for (const [key, value] of Object.entries(row)) {
        if (typeof value === 'bigint') row[key] = Number(value);
        if (value instanceof Date) row[key] = value.toISOString().replace('T', ' ').replace(/\.000Z$/, '');
      }
    }
    return rows as T[];
  }
  return {
    all,
    get: async <T>(sql: string, params?: unknown[]) => (await all<T>(sql, params))[0],
    run: (sql, params = []) => client.$executeRawUnsafe(sql, ...params)
  };
}
