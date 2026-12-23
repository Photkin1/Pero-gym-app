// Локальная база SQLite. Все данные живут только на телефоне.
// Миграции пронумерованы: новая версия схемы = новый элемент в MIGRATIONS, старые не меняем.
import * as SQLite from 'expo-sqlite';
import { Platform } from 'react-native';

import { openEngine, type WebDb } from './engine';
import { readTables, writeTables } from './sqlTables';

const NAME = 'pero.db';
const WEB = Platform.OS === 'web';
let handle: SQLite.SQLiteDatabase | null = null;
let web: WebDb | null = null;
function open(): SQLite.SQLiteDatabase {
  if (WEB) {
    if (!web) throw new Error('База ещё не открыта');
    return web as unknown as SQLite.SQLiteDatabase;
  }
  if (!handle) handle = SQLite.openDatabaseSync(NAME);
  return handle;
}

// База открывается при первом обращении. В браузере SQLite живёт прямо в странице (sql.js, см. engine.web.ts),
// поэтому там сначала нужно дождаться prepareDb(), а дальше синхронный API работает как на телефоне.
// Попутно запоминаем, какие таблицы читаются и пишутся: экран перерисовывается,
// только если изменились таблицы, из которых он читал (см. useLive в hooks.ts).
export const db = new Proxy({} as SQLite.SQLiteDatabase, {
  get(_, key) {
    const d = open();
    const v = Reflect.get(d, key, d);
    if (typeof v !== 'function') return v;
    if (key === 'getAllSync' || key === 'getFirstSync') {
      return (sql: string, ...params: unknown[]) => {
        if (tracking) for (const t of readTables(sql)) tracking.add(t);
        return (v as (...a: unknown[]) => unknown).call(d, sql, ...params);
      };
    }
    if (key === 'runSync' || key === 'execSync') {
      return (sql: string, ...params: unknown[]) => {
        markWrites(sql);
        return (v as (...a: unknown[]) => unknown).call(d, sql, ...params);
      };
    }
    return v.bind(d);
  },
});

let tracking: Set<string> | null = null;
/** Выполняет read и возвращает результат вместе со списком прочитанных таблиц */
export function track<T>(read: () => T): { value: T; tables: Set<string> } {
  const prev = tracking;
  const tables = new Set<string>();
  tracking = tables;
  try {
    return { value: read(), tables };
  } finally {
    tracking = prev;
  }
}
let pendingAll = false;
const pending = new Set<string>();
function markWrites(sql: string) {
  const w = writeTables(sql);
  if (!w) pendingAll = true;
  else for (const t of w) pending.add(t);
}

export async function prepareDb() {
  if (!WEB) return;
  const g = globalThis as { crossOriginIsolated?: boolean; navigator?: Navigator };
  // Просим постоянное хранилище, чтобы браузер сам не стёр данные (Safari чистит сайты через ~7 дней без визитов)
  g.navigator?.storage?.persist?.().catch(() => {});
  web = await openEngine(NAME);
}

const MIGRATIONS: string[] = [
  `
  CREATE TABLE program (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    json TEXT NOT NULL,           -- программа в том же виде, что и YAML-файл (core/program.ts)
    is_active INTEGER NOT NULL DEFAULT 0,
    started_at INTEGER,           -- первая тренировка по программе, от неё считаются недели
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );

  CREATE TABLE custom_exercise (
    id TEXT PRIMARY KEY,
    json TEXT NOT NULL
  );

  CREATE TABLE session (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    program_id INTEGER,
    workout_id TEXT,
    workout_name TEXT NOT NULL,
    plan_json TEXT NOT NULL,      -- снимок плана на момент начала: история не ломается, если программу поменяли
    started_at INTEGER NOT NULL,
    finished_at INTEGER,
    note TEXT
  );

  CREATE TABLE set_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id INTEGER NOT NULL REFERENCES session(id) ON DELETE CASCADE,
    exercise_id TEXT NOT NULL,
    variant_id TEXT,
    position INTEGER NOT NULL,    -- порядок упражнения в тренировке
    set_index INTEGER NOT NULL,
    kind TEXT NOT NULL DEFAULT 'work',   -- warmup | work
    side TEXT NOT NULL DEFAULT 'both',   -- both | left | right
    weight REAL,
    reps INTEGER,
    duration_s INTEGER,
    rir INTEGER,
    rest_planned_s INTEGER,
    rest_actual_s INTEGER,        -- сколько реально отдыхал после подхода
    completed_at INTEGER,
    note TEXT
  );
  CREATE INDEX set_log_ex ON set_log(exercise_id, variant_id, completed_at);
  CREATE INDEX set_log_session ON set_log(session_id);

  CREATE TABLE exercise_pref (
    exercise_id TEXT PRIMARY KEY,
    variant_id TEXT,              -- последний выбранный вариант
    sides TEXT,                   -- both | each для упражнений с переключателем
    increment REAL                -- свой шаг прибавки
  );

  CREATE TABLE body_metric (
    date TEXT PRIMARY KEY,        -- YYYY-MM-DD
    weight REAL,
    waist REAL,
    note TEXT
  );

  CREATE TABLE setting (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
  `,
  // 2: оценка тренировки после завершения
  `
  ALTER TABLE session ADD COLUMN mood INTEGER;     -- самочувствие 1–5
  ALTER TABLE session ADD COLUMN fatigue INTEGER;  -- усталость 1–5
  `,
  // 3: замеры тела, см
  `
  ALTER TABLE body_metric ADD COLUMN chest REAL;
  ALTER TABLE body_metric ADD COLUMN arm REAL;    -- бицепс в напряжении
  ALTER TABLE body_metric ADD COLUMN hips REAL;   -- ягодицы
  ALTER TABLE body_metric ADD COLUMN thigh REAL;
  `,
  // 4: обхват плеч, см
  `
  ALTER TABLE body_metric ADD COLUMN shoulders REAL;
  `,
];

export function migrate() {
  db.execSync('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
  const row = db.getFirstSync<{ user_version: number }>('PRAGMA user_version');
  let v = row?.user_version ?? 0;
  while (v < MIGRATIONS.length) {
    db.withTransactionSync(() => {
      db.execSync(MIGRATIONS[v]);
      db.execSync(`PRAGMA user_version = ${v + 1}`);
    });
    v++;
  }
}

// ───────── Подписка на изменения ─────────
// Экраны перечитывают данные, когда что-то записано. Без внешних библиотек состояния.

/** changed = null — изменилось неизвестно что, перечитать всё */
type Listener = (changed: ReadonlySet<string> | null) => void;
const listeners = new Set<Listener>();
let version = 0;

export function notify() {
  version++;
  const changed = pendingAll || pending.size === 0 ? null : new Set(pending);
  pending.clear();
  pendingAll = false;
  listeners.forEach((l) => l(changed));
}
export function subscribe(l: Listener) {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
}
export function dbVersion() {
  return version;
}

export const TABLES = ['program', 'custom_exercise', 'session', 'set_log', 'exercise_pref', 'body_metric', 'setting'] as const;
