// Веб-версия базы: SQLite целиком в памяти страницы (sql.js), без воркера и без SharedArrayBuffer.
// Каждый запрос — обычный вызов функции, поэтому в Safari ничего не тормозит.
// Сохранность: после каждой записи копия базы через ~0,4 с уходит в IndexedDB (и при сворачивании вкладки).
import initSqlJs from 'sql.js/dist/sql-wasm-browser.js';
import type { Database, SqlValue } from 'sql.js';
import * as SQLite from 'expo-sqlite';
import type { WebDb } from './engine';
// eslint-disable-next-line @typescript-eslint/no-require-imports
const WASM = require('sql.js/dist/sql-wasm-browser.wasm');
const wasmUrl = (): string => (typeof WASM === 'string' ? WASM : (WASM?.uri ?? WASM?.default ?? String(WASM)));

type Params = unknown[];

const IDB = 'pero';
const STORE = 'db';
const KEY = 'main';

function idb(): Promise<IDBDatabase> {
  return new Promise((res, rej) => {
    const r = indexedDB.open(IDB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE);
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
async function idbGet(): Promise<Uint8Array | null> {
  const d = await idb();
  return new Promise((res, rej) => {
    const r = d.transaction(STORE, 'readonly').objectStore(STORE).get(KEY);
    r.onsuccess = () => res(r.result ? new Uint8Array(r.result as ArrayBuffer) : null);
    r.onerror = () => rej(r.error);
  });
}
let idbHandle: Promise<IDBDatabase> | null = null;
async function idbPut(bytes: Uint8Array) {
  idbHandle ??= idb();
  const d = await idbHandle;
  await new Promise<void>((res, rej) => {
    const tx = d.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).put(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), KEY);
    tx.oncomplete = () => res();
    tx.onerror = () => rej(tx.error);
  });
}

// Параметры как в expo-sqlite: списком, массивом или объектом
function norm(params: Params): SqlValue[] | Record<string, SqlValue> {
  if (params.length === 1 && params[0] !== null && typeof params[0] === 'object' && !(params[0] instanceof Uint8Array)) {
    return params[0] as SqlValue[] | Record<string, SqlValue>;
  }
  return params.map((v) => (v === undefined ? null : typeof v === 'boolean' ? Number(v) : v)) as SqlValue[];
}
const isWrite = (sql: string) => !/^\s*(SELECT|PRAGMA\s+\w+\s*$|WITH)/i.test(sql);

// Старая веб-база (expo-sqlite в воркере, файлы в OPFS). Открыть её можно только в изолированной странице.
async function legacy(name: string): Promise<Uint8Array | null> {
  const g = globalThis as { crossOriginIsolated?: boolean; navigator?: Navigator };
  // Сразу после обновления service worker может ещё перезагружать страницу в изолированный режим
  if (g.crossOriginIsolated === false && g.navigator?.serviceWorker?.controller) {
    for (let i = 0; i < 40 && !g.crossOriginIsolated; i++) await new Promise((r) => setTimeout(r, 100));
  }
  // Без изоляции старая версия не запускалась вовсе, значит и данных от неё нет
  if (!g.crossOriginIsolated || !g.navigator?.storage?.getDirectory) return null;
  // Файлы может ещё держать прошлая вкладка: пробуем несколько раз
  let old: SQLite.SQLiteDatabase | null = null;
  for (let i = 0; !old; i++) {
    try {
      old = await SQLite.openDatabaseAsync(name);
    } catch (e) {
      if (i >= 6) throw e;
      await new Promise((r) => setTimeout(r, 300 + i * 300));
    }
  }
  try {
    const n = await old.getFirstAsync<{ n: number }>("SELECT COUNT(*) AS n FROM sqlite_master WHERE name = 'session'");
    if (!n?.n) return null;
    await old.execAsync('PRAGMA wal_checkpoint(TRUNCATE)').catch(() => {});
    return await old.serializeAsync();
  } finally {
    await old.closeAsync().catch(() => {});
  }
}

export async function openEngine(name: string): Promise<WebDb> {
  const SQL = await initSqlJs({ locateFile: () => wasmUrl() });
  let bytes = await idbGet().catch(() => null);
  let fromLegacy = false;
  if (!bytes) {
    // Первый запуск новой версии: переносим данные из старой базы (OPFS), если она есть
    bytes = await legacy(name);
    fromLegacy = !!bytes;
  }
  const d: Database = new SQL.Database(bytes ?? undefined);
  d.exec('PRAGMA foreign_keys = ON;');

  let dirty = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let txDepth = 0;
  const flush = () => {
    if (timer) clearTimeout(timer);
    timer = null;
    if (!dirty) return;
    dirty = false;
    idbPut(d.export()).catch((e) => {
      dirty = true;
      console.warn('[db] save failed', e);
    });
  };
  const touch = () => {
    dirty = true;
    if (txDepth) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(flush, 400);
  };
  if (fromLegacy) touch();
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => document.visibilityState === 'hidden' && flush());
    window.addEventListener('pagehide', flush);
  }

  const all = <T,>(sql: string, params: Params): T[] => {
    const st = d.prepare(sql);
    try {
      st.bind(norm(params));
      const out: T[] = [];
      while (st.step()) out.push(st.getAsObject() as T);
      return out;
    } finally {
      st.free();
    }
  };

  return {
    runSync(sql, ...params) {
      d.run(sql, norm(params));
      const changes = d.getRowsModified();
      const id = d.exec('SELECT last_insert_rowid()')[0]?.values[0][0];
      touch();
      return { lastInsertRowId: Number(id ?? 0), changes };
    },
    getAllSync: (sql, ...params) => all(sql, params),
    getFirstSync<T>(sql: string, ...params: Params) {
      return all<T>(sql, params)[0] ?? null;
    },
    execSync(sql) {
      // WAL в памяти не нужен
      const s = sql.replace(/PRAGMA\s+journal_mode\s*=\s*WAL\s*;?/gi, '');
      if (s.trim()) d.exec(s);
      if (isWrite(s)) touch();
    },
    withTransactionSync(fn) {
      d.exec('BEGIN');
      txDepth++;
      try {
        fn();
        d.exec('COMMIT');
      } catch (e) {
        try {
          d.exec('ROLLBACK');
        } catch {}
        throw e;
      } finally {
        txDepth--;
      }
      touch();
    },
  };
}
