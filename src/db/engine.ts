// Только для веба (см. engine.web.ts). На телефоне база — нативный expo-sqlite, этот файл не используется.
export type WebDb = {
  runSync(sql: string, ...params: unknown[]): { lastInsertRowId: number; changes: number };
  getAllSync<T>(sql: string, ...params: unknown[]): T[];
  getFirstSync<T>(sql: string, ...params: unknown[]): T | null;
  execSync(sql: string): void;
  withTransactionSync(fn: () => void): void;
};
export async function openEngine(_name: string): Promise<WebDb> {
  throw new Error('web only');
}
