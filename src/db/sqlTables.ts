// Какие таблицы читает и пишет SQL-запрос. По этому экраны решают, надо ли перечитывать данные.
// Без зависимостей, чтобы тестировалось в Node (src/core/core.test.ts).

const readCache = new Map<string, string[]>();

/** Таблицы после FROM и JOIN (включая подзапросы) */
export function readTables(sql: string): string[] {
  let r = readCache.get(sql);
  if (!r) {
    r = [...new Set([...sql.matchAll(/\b(?:FROM|JOIN)\s+([A-Za-z_][A-Za-z0-9_]*)/gi)].map((m) => m[1].toLowerCase()))];
    readCache.set(sql, r);
  }
  return r;
}

/** Таблицы, в которые пишет запрос; null — неизвестно (считаем, что изменилось всё) */
export function writeTables(sql: string): string[] | null {
  const out: string[] = [];
  for (const part of sql.split(';')) {
    if (!part.trim() || /^\s*(SELECT|PRAGMA\s+\w+\s*$|BEGIN|COMMIT|ROLLBACK|SAVEPOINT|RELEASE)/i.test(part)) continue;
    const m = part.match(/^\s*(?:INSERT(?:\s+OR\s+\w+)?\s+INTO|REPLACE\s+INTO|UPDATE(?:\s+OR\s+\w+)?|DELETE\s+FROM)\s+([A-Za-z_][A-Za-z0-9_]*)/i);
    if (!m) return null;
    out.push(m[1].toLowerCase());
  }
  return out;
}
