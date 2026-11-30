/// <reference types="node" />
// Тесты чистой логики: сглаживание рядов, разбор SQL для реактивных запросов, единицы, серия, прогрессия.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rollingAvg, bucketAvg, type Point } from './series.ts';
import { readTables, writeTables } from '../db/sqlTables.ts';
import { clock, parseDuration, durationToken, parseRange, rangeLabel, num, parseNum, plural, roundTo, restLabel } from './units.ts';
import { computeStreak, weekStart } from './streak.ts';
import { e1rm, suggestWeight, warmupSets, type SetLog } from './training.ts';

const DAY = 86400000;
const near = (a: number, b: number, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} ≈ ${b}`);

// Эталон: прямой O(n²) подсчёт
const naiveRolling = (pts: Point[], days: number) =>
  pts.map((p) => {
    const w = pts.filter((q) => q.x <= p.x && q.x > p.x - days * DAY);
    return { x: p.x, y: w.reduce((s, q) => s + q.y, 0) / w.length };
  });

// ───────── Сглаживание ─────────

test('rollingAvg совпадает с прямым подсчётом на случайных данных', () => {
  let seed = 42;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
  for (let run = 0; run < 50; run++) {
    const n = 1 + Math.floor(rnd() * 120);
    let x = Date.UTC(2026, 0, 1);
    const pts: Point[] = [];
    for (let i = 0; i < n; i++) {
      x += Math.floor(rnd() * 4) * DAY + Math.floor(rnd() * DAY); // бывают пропуски и несколько взвешиваний в день
      pts.push({ x, y: 70 + rnd() * 10 });
    }
    const fast = rollingAvg(pts, 7);
    const slow = naiveRolling(pts, 7);
    fast.forEach((p, i) => {
      assert.equal(p.x, slow[i].x);
      near(p.y, slow[i].y, 1e-9);
    });
  }
});

test('rollingAvg: пустой ряд, одна точка, неотсортированный вход', () => {
  assert.deepEqual(rollingAvg([]), []);
  assert.deepEqual(rollingAvg([{ x: 5, y: 80 }]), [{ x: 5, y: 80 }]);
  const r = rollingAvg([{ x: 3 * DAY, y: 82 }, { x: DAY, y: 80 }], 7);
  assert.deepEqual(r.map((p) => p.x), [DAY, 3 * DAY]);
  near(r[1].y, 81);
});

test('rollingAvg: точка ровно на границе окна не входит', () => {
  const r = rollingAvg([{ x: 0, y: 100 }, { x: 7 * DAY, y: 50 }], 7);
  near(r[1].y, 50);
});

test('rollingAvg на 10 000 точек работает быстро (линейно)', () => {
  const pts = Array.from({ length: 10000 }, (_, i) => ({ x: i * DAY, y: 70 + (i % 7) }));
  const t0 = performance.now();
  rollingAvg(pts, 7);
  assert.ok(performance.now() - t0 < 50, 'должно быть быстрее 50 мс');
});

test('bucketAvg группирует по 3 дня от сегодняшнего дня назад', () => {
  const today = new Date(2026, 10, 30, 12).getTime();
  const d = (n: number) => new Date(2026, 10, 30 - n, 9).getTime();
  const r = bucketAvg([{ x: d(0), y: 80 }, { x: d(1), y: 81 }, { x: d(2), y: 82 }, { x: d(3), y: 90 }], 3, today);
  assert.equal(r.length, 2);
  near(r[1].y, 81); // последнее окно: сегодня, вчера, позавчера
  near(r[0].y, 90);
  assert.ok(r[0].x < r[1].x, 'по возрастанию времени');
  assert.deepEqual(bucketAvg([], 3, today), []);
});

// ───────── Какие таблицы трогает SQL ─────────

test('readTables находит таблицы в FROM, JOIN и подзапросах', () => {
  assert.deepEqual(readTables('SELECT * FROM program WHERE is_active = 1'), ['program']);
  assert.deepEqual(
    readTables('SELECT s.*, COUNT(l.id) FROM session s LEFT JOIN set_log l ON l.session_id = s.id GROUP BY s.id').sort(),
    ['session', 'set_log'],
  );
  assert.deepEqual(readTables('SELECT * FROM set_log WHERE session_id = (SELECT MAX(id) FROM session)').sort(), ['session', 'set_log']);
  assert.deepEqual(readTables('select value from setting where key = ?'), ['setting']);
  assert.deepEqual(readTables('PRAGMA user_version'), []);
});

test('writeTables распознаёт INSERT/UPDATE/DELETE/REPLACE', () => {
  assert.deepEqual(writeTables('INSERT INTO set_log(a) VALUES (?)'), ['set_log']);
  assert.deepEqual(writeTables('INSERT OR REPLACE INTO setting(key, value) VALUES (?, ?)'), ['setting']);
  assert.deepEqual(writeTables('  update session set finished_at = ? where id = ?'), ['session']);
  assert.deepEqual(writeTables('DELETE FROM body_metric WHERE date = ?'), ['body_metric']);
  assert.deepEqual(writeTables('REPLACE INTO exercise_pref VALUES (?)'), ['exercise_pref']);
  assert.deepEqual(writeTables('UPDATE program SET is_active = 0; UPDATE program SET is_active = 1 WHERE id = 2;'), ['program', 'program']);
});

test('writeTables: неизвестные команды → null (перечитать всё), служебные игнорируются', () => {
  assert.equal(writeTables('CREATE TABLE x (a)'), null);
  assert.equal(writeTables('ALTER TABLE session ADD COLUMN mood INTEGER'), null);
  assert.equal(writeTables('DROP TABLE x'), null);
  assert.deepEqual(writeTables('BEGIN; COMMIT;'), []);
  assert.deepEqual(writeTables('PRAGMA user_version'), []);
  assert.equal(writeTables('PRAGMA user_version = 3'), null);
});

// ───────── Единицы ─────────

test('clock', () => {
  assert.equal(clock(0), '0:00');
  assert.equal(clock(59.6), '1:00');
  assert.equal(clock(150), '2:30');
  assert.equal(clock(3600), '1:00:00');
  assert.equal(clock(3725), '1:02:05');
  assert.equal(clock(-5), '0:00');
});

test('parseDuration и durationToken туда и обратно', () => {
  for (const s of [5, 45, 60, 90, 120, 150, 600, 3599]) assert.equal(parseDuration(durationToken(s)), s);
  assert.equal(parseDuration(undefined), 120);
  assert.equal(parseDuration('', 30), 30);
  assert.equal(parseDuration('abc', 77), 77);
  assert.equal(parseDuration(95), 95);
});

test('parseRange и rangeLabel', () => {
  assert.deepEqual(parseRange('8-12'), { min: 8, max: 12, time: false });
  assert.deepEqual(parseRange(10), { min: 10, max: 10, time: false });
  assert.deepEqual(parseRange('30-60s'), { min: 30, max: 60, time: true });
  assert.equal(rangeLabel('8-12'), '8–12');
  assert.equal(rangeLabel('45s'), '45 с');
  assert.equal(rangeLabel(5), '5');
});

test('num, parseNum, roundTo, restLabel', () => {
  assert.equal(num(72.5), '72,5');
  assert.equal(num(70), '70');
  assert.equal(num(72.46, 1), '72,5');
  assert.equal(parseNum('72,5'), 72.5);
  assert.equal(parseNum(' 80 '), 80);
  assert.equal(parseNum(''), null);
  assert.equal(parseNum('abc'), null);
  assert.equal(roundTo(73.7, 2.5), 72.5);
  assert.equal(roundTo(73.8, 2.5), 75);
  assert.equal(restLabel(45), '45 с');
  assert.equal(restLabel(150), '2,5 мин');
});

test('plural для всех окончаний', () => {
  const p = (n: number) => plural(n, 'подход', 'подхода', 'подходов');
  assert.deepEqual([0, 1, 2, 4, 5, 11, 12, 14, 21, 22, 25, 101, 111, 112].map(p), [
    'подходов', 'подход', 'подхода', 'подхода', 'подходов', 'подходов', 'подходов', 'подходов', 'подход', 'подхода', 'подходов', 'подход', 'подходов', 'подходов',
  ]);
});

// ───────── Серия недель ─────────

test('weekStart — понедельник 00:00', () => {
  const sun = new Date(2026, 10, 29, 23, 0).getTime();
  const ws = new Date(weekStart(sun));
  assert.equal(ws.getDay(), 1);
  assert.equal(ws.getDate(), 23);
  assert.equal(ws.getHours(), 0);
});

test('серия: 3 недели подряд по цели + текущая выполнена', () => {
  const now = new Date(2026, 10, 27, 12).getTime(); // пятница
  const w = (k: number, d: number) => weekStart(now) - k * 7 * DAY + d * DAY + 10 * 3600000;
  const times = [0, 1, 2, 3].flatMap((k) => [w(k, 0), w(k, 2)]);
  const s = computeStreak(times, 2, now);
  assert.equal(s.weeks, 4);
  assert.equal(s.weekDone, true);
  assert.equal(s.thisWeek, 2);
});

test('серия: одна пропущенная неделя замораживается, две подряд — обрывают', () => {
  const now = new Date(2026, 10, 27, 12).getTime();
  const w = (k: number) => weekStart(now) - k * 7 * DAY + DAY;
  const one = computeStreak([w(4), w(3), w(1)], 1, now); // пропуск недели 2
  assert.equal(one.weeks, 3); // заморозка не прибавляет неделю, но и не обрывает
  assert.equal(one.frozen, 1);
  const two = computeStreak([w(5), w(4), w(1)], 1, now); // пропуск недель 3 и 2
  assert.equal(two.weeks, 1);
  assert.equal(two.best, 2);
});

test('серия: без тренировок', () => {
  const s = computeStreak([], 3, Date.now());
  assert.equal(s.weeks, 0);
  assert.equal(s.thisWeek, 0);
  assert.equal(s.freezeReady, true);
});

// ───────── Прогрессия и формулы ─────────

const set = (p: Partial<SetLog>): SetLog => ({
  id: 1, sessionId: 1, exerciseId: 'x', variantId: null, position: 0, setIndex: 0, kind: 'work', side: 'both',
  weight: 60, reps: 8, durationS: null, rir: 2, restPlannedS: null, restActualS: null, completedAt: 1, note: null, ...p,
});
const plan = { exercise: 'x', sets: 3, reps: '6-10', rir: 2 } as Parameters<typeof suggestWeight>[0];

test('e1rm: граничные случаи и монотонность', () => {
  assert.equal(e1rm(100, 1), 100);
  assert.equal(e1rm(0, 5), 0);
  assert.equal(e1rm(100, 0), 0);
  near(e1rm(100, 10), 100 * (1 + 10 / 30));
  near(e1rm(100, 8, 2), e1rm(100, 10));
  assert.ok(e1rm(100, 6) < e1rm(100, 7));
  assert.ok(e1rm(100, 6) < e1rm(102.5, 6));
});

test('двойная прогрессия: все подходы на верху диапазона → +шаг', () => {
  const last = [0, 1, 2].map((i) => set({ setIndex: i, reps: 10, rir: 2 }));
  const s = suggestWeight(plan, last, 2.5);
  assert.equal(s.reason, 'increase');
  assert.equal(s.weight, 62.5);
});

test('двойная прогрессия: не все на верху → тот же вес', () => {
  const last = [set({ reps: 10 }), set({ setIndex: 1, reps: 9 }), set({ setIndex: 2, reps: 8 })];
  const s = suggestWeight(plan, last, 2.5);
  assert.equal(s.reason, 'repeat');
  assert.equal(s.weight, 60);
});

test('двойная прогрессия: на верху, но запас меньше целевого → не прибавляем', () => {
  const last = [0, 1, 2].map((i) => set({ setIndex: i, reps: 10, rir: 0 }));
  assert.equal(suggestWeight(plan, last, 2.5).reason, 'repeat');
});

test('двойная прогрессия: большинство ниже диапазона → снизить', () => {
  const last = [set({ reps: 4 }), set({ setIndex: 1, reps: 5 }), set({ setIndex: 2, reps: 7 })];
  const s = suggestWeight(plan, last, 2.5);
  assert.equal(s.reason, 'reduce');
  assert.equal(s.weight, 57.5);
});

test('прогрессия: пропущенный подход не даёт прибавить', () => {
  const last = [set({ reps: 10 }), set({ setIndex: 1, reps: 10 })]; // по плану 3, сделано 2 с этим весом из 3
  const s = suggestWeight(plan, [...last, set({ setIndex: 2, weight: 50, reps: 10 })], 2.5);
  assert.notEqual(s.reason, 'increase');
});

test('прогрессия: первый раз и стартовый вес', () => {
  assert.equal(suggestWeight(plan, [], 2.5).reason, 'first-time');
  assert.equal(suggestWeight({ ...plan, start_weight: 40 }, [], 2.5).weight, 40);
  assert.equal(suggestWeight(plan, [set({ kind: 'warmup' })], 2.5).reason, 'first-time');
});

test('прогрессия: линейная и без прогрессии', () => {
  const last = [set({ reps: 6 })];
  assert.equal(suggestWeight(plan, last, 5, 'linear').weight, 65);
  assert.equal(suggestWeight(plan, last, 5, 'none').weight, 60);
});

test('разминка: веса растут, меньше рабочего, не легче грифа', () => {
  assert.deepEqual(warmupSets(35), []);
  for (const w of [40, 60, 80, 100, 142.5, 200]) {
    const ws = warmupSets(w);
    assert.ok(ws.length > 0);
    ws.forEach((s, i) => {
      assert.ok(s.weight < w);
      assert.ok(s.weight >= 20);
      if (i) assert.ok(s.weight > ws[i - 1].weight);
      near((s.weight / 2.5) % 1, 0);
    });
  }
});
