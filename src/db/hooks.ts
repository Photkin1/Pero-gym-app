import { useEffect, useReducer, useRef, type DependencyList } from 'react';
import { dbVersion, subscribe, track } from './db';

type Entry<T> = { value: T; tables: Set<string>; json: string; deps: DependencyList; version: number };

const same = (a: DependencyList, b: DependencyList) => a.length === b.length && a.every((v, i) => Object.is(v, b[i]));
const stable = (v: unknown) => {
  try {
    return JSON.stringify(v) ?? 'undefined';
  } catch {
    return String(Math.random());
  }
};

function run<T>(read: () => T, deps: DependencyList): Entry<T> {
  const { value, tables } = track(read);
  return { value, tables, json: stable(value), deps, version: dbVersion() };
}

/**
 * Читает данные из базы и перечитывает, когда в базу что-то записали.
 * Перечитывает только если изменилась таблица, из которой читали, и перерисовывает экран,
 * только если результат действительно другой (иначе возвращает тот же объект, что и раньше).
 */
export function useLive<T>(read: () => T, deps: DependencyList = []): T {
  const [, force] = useReducer((x: number) => x + 1, 0);
  const ref = useRef<Entry<T> | null>(null);
  const readRef = useRef(read);
  readRef.current = read;
  if (!ref.current || !same(ref.current.deps, deps)) ref.current = run(read, deps);

  useEffect(() => {
    const refresh = (changed: ReadonlySet<string> | null) => {
      const cur = ref.current;
      if (!cur) return;
      // Пустой список таблиц — неизвестно, откуда читали: перечитываем при любом изменении
      if (changed && cur.tables.size && ![...cur.tables].some((t) => changed.has(t))) return;
      const next = run(readRef.current, cur.deps);
      for (const t of cur.tables) next.tables.add(t);
      if (next.json === cur.json) {
        cur.tables = next.tables;
        cur.version = next.version;
        return;
      }
      ref.current = next;
      force();
    };
    const un = subscribe(refresh);
    // Запись могла случиться между отрисовкой и подпиской
    if (ref.current && ref.current.version !== dbVersion()) refresh(null);
    return un;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);

  return ref.current.value;
}
