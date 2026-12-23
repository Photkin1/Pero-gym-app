/// <reference types="node" />
// Порядок подходов, суперсеты, забытое «Завершить», пропущенные тренировки, сезонные даты.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { activeSet, effectiveEnd, executionOrder, nextAfter, supersetOf } from './flow.ts';
import { isNewYearSeason, isSnowSeason } from './season.ts';
import { nextWorkout, planFor, suggestWeight, weightForSet, type SetLog, type Side } from './training.ts';
import type { ExerciseDef, Program } from './program.ts';

let id = 0;
const row = (position: number, setIndex: number, o: Partial<SetLog> = {}): SetLog => ({
  id: ++id, sessionId: 1, exerciseId: `e${position}`, variantId: null, position, setIndex, kind: 'work', side: 'both', weight: 10, reps: 10,
  durationS: null, rir: null, restPlannedS: 90, restActualS: null, completedAt: null, note: null, ...o,
});
const plan = [{ exercise: 'press' }, { exercise: 'hammer', group: 'A' }, { exercise: 'pushdown', group: 'A' }, { exercise: 'shrug' }];
const key = (r: SetLog | null) => (r ? `${r.position}.${r.setIndex}${r.side === 'left' ? 'L' : r.side === 'right' ? 'R' : ''}` : null);

/** Проходит тренировку до конца по подсказкам и возвращает порядок; «|» — отдых */
function walk(p: typeof plan, rows: SetLog[]) {
  const out: string[] = [];
  let cur = activeSet(p, rows);
  for (let t = 1; cur && t < 100; t++) {
    out.push(key(cur)!);
    const n = nextAfter(p, rows, cur);
    cur.completedAt = t;
    assert.equal(key(activeSet(p, rows)), key(n.next));
    if (n.rest) out.push('|');
    cur = n.next;
  }
  return out.join(' ');
}

test('суперсет: чередование, отдых только после круга', () => {
  const rows = [row(0, 0), row(1, 0), row(1, 1), row(2, 0), row(2, 1), row(3, 0)];
  assert.equal(walk(plan, rows), '0.0 | 1.0 2.0 | 1.1 2.1 | 3.0 |');
});

test('суперсет: разное число подходов и дырки после удаления', () => {
  const rows = [row(1, 0), row(1, 2), row(1, 3), row(2, 0), row(2, 1)];
  assert.equal(walk(plan, rows), '1.0 2.0 | 1.2 2.1 | 1.3 |');
});

test('суперсет: начал со второго упражнения', () => {
  const rows = [row(1, 0), row(1, 1), row(2, 0), row(2, 1)];
  assert.deepEqual([key(nextAfter(plan, rows, rows[2]).next), nextAfter(plan, rows, rows[2]).rest], ['1.0', false]);
});

test('суперсет по одной стороне: сначала вторая сторона, потом партнёр', () => {
  const s = (p: number, side: Side) => row(p, 0, { side });
  assert.equal(walk(plan, [s(1, 'left'), s(1, 'right'), row(2, 0)]), '1.0L 1.0R 2.0 |');
});

test('одна буква у несоседних упражнений — это разные суперсеты', () => {
  const p = [{ exercise: 'a', group: 'A' }, { exercise: 'b' }, { exercise: 'c', group: 'A' }];
  assert.deepEqual(supersetOf(p, 0), [0]);
  assert.deepEqual(supersetOf(plan, 2), [1, 2]);
});

test('без суперсета порядок прежний, пропущенное упражнение не теряется', () => {
  const rows = [row(0, 0), row(0, 1), row(3, 0), row(3, 1)];
  assert.deepEqual(executionOrder(plan, rows).map(key), ['0.0', '0.1', '3.0', '3.1']);
  rows[2].completedAt = 5;
  assert.equal(key(activeSet(plan, rows)), '3.1');
  rows[3].completedAt = 6;
  assert.equal(key(activeSet(plan, rows)), '0.0');
});

test('забытое «Завершить»', () => {
  const M = 60000;
  assert.equal(effectiveEnd(0, 60 * M, 70 * M), 70 * M);
  assert.equal(effectiveEnd(0, 60 * M, 1200 * M), 65 * M);
  assert.equal(effectiveEnd(0, null, 1200 * M), 1200 * M);
});

test('сезон: тема до 8 января, снег до 14 февраля включительно', () => {
  const d = (m: number, day: number) => new Date(2027, m - 1, day, 23, 59);
  assert.deepEqual([d(11, 30), d(12, 1), d(12, 31), d(1, 8), d(1, 9)].map((x) => isNewYearSeason(x)), [false, true, true, true, false]);
  assert.deepEqual([d(11, 30), d(12, 1), d(1, 9), d(2, 14), d(2, 15)].map((x) => isSnowSeason(x)), [false, true, true, true, false]);
});

const weekly = { schedule: { type: 'weekly', days: { mon: 'ua', tue: 'la', thu: 'ub', fri: 'lb' } }, workouts: [] } as unknown as Program;
const at = (day: number) => new Date(2026, 11, day, 12); // 21 декабря 2026 — понедельник
const old = new Date(2026, 10, 1).getTime();

test('расписание: пропущенная предлагается первой, лишних повторов нет', () => {
  const nx = (day: number, weekDone: string[], doneToday = false, startedAt: number | null = old) => {
    const n = nextWorkout(weekly, null, doneToday, at(day), { weekDone, startedAt })!;
    return `${n.workoutId} ${n.when}${n.day ? ` ${n.day}` : ''}`;
  };
  assert.equal(nx(21, []), 'ua today');
  assert.equal(nx(22, []), 'ua missed mon');
  assert.equal(nx(22, ['ua']), 'la today');
  assert.equal(nx(23, ['ua']), 'la missed tue');
  assert.equal(nx(22, ['ua'], true), 'la tue'); // сделал пропущенную сегодня
  assert.equal(nx(22, ['ua', 'la'], true), 'ub thu');
  assert.equal(nx(24, ['ua', 'ub'], true), 'la missed tue');
  assert.equal(nx(27, ['ua', 'la', 'ub', 'lb']), 'ua mon');
  // Программу начал в четверг: понедельник и вторник не пропущены
  assert.equal(nx(24, [], false, at(24).getTime()), 'ub today');
  assert.equal(nx(24, [], false, null), 'ub today');
});

test('круг с повторами доходит до конца', () => {
  const p = { schedule: { type: 'rotation', order: ['a', 'b', 'rest', 'a', 'c'] }, workouts: [] } as unknown as Program;
  const recent: string[] = [];
  for (let i = 0; i < 8; i++) recent.push(nextWorkout(p, recent[recent.length - 1] ?? null, false, at(21), { recent })!.workoutId);
  assert.equal(recent.join(''), 'abacabac');
});

const P = { exercise: 'x', sets: 3, reps: '6-10', rir: '1-2' };
const done = (n: number, o: Partial<SetLog>) => Array.from({ length: n }, (_, i) => row(0, i, { completedAt: 1, ...o }));

test('прибавка только если сделаны все подходы', () => {
  assert.equal(suggestWeight({ ...P, sets: 4 }, done(1, { reps: 10 }), 2.5).reason, 'repeat');
  assert.match(suggestWeight({ ...P, sets: 4 }, done(1, { reps: 10 }), 2.5).text, /1 из 4/);
  assert.equal(suggestWeight(P, done(3, { reps: 10 }), 2.5).reason, 'increase');
  // Левая и правая сторона — один подход
  const pair = (n: number) => [...done(n, { reps: 10, side: 'left' }), ...done(n, { reps: 10, side: 'right' })];
  assert.equal(suggestWeight(P, pair(2), 2.5).reason, 'repeat');
  assert.equal(suggestWeight(P, pair(3), 2.5).reason, 'increase');
});

test('свой вес: пустой вес — это «без веса»', () => {
  const bw = { type: 'bodyweight', increment: 2.5 } as const;
  const s = (o: Partial<SetLog>, def: Pick<ExerciseDef, 'type' | 'increment'> = bw) => suggestWeight(P, done(3, o), 2.5, 'double', def);
  assert.deepEqual([s({ weight: null, reps: 10 }).weight, s({ weight: null, reps: 10 }).reason], [2.5, 'increase']);
  assert.equal(s({ weight: null, reps: 8 }).text, 'Без веса, добери повторения до 10');
  assert.equal(s({ weight: 2.5, reps: 4 }).weight, null);
  assert.equal(s({ weight: null, reps: 10 }, { type: 'bodyweight' }).weight, null);
  assert.equal(suggestWeight(P, [], 2.5, 'double', bw).reason, 'first-time');
});

test('стартовый вес только для варианта и сторон из программы', () => {
  const p = { ...P, variant: 'barbell', start_weight: 70 };
  assert.equal(planFor(p, 'barbell', false).start_weight, 70);
  assert.equal(planFor(p, 'dumbbell', false).start_weight, undefined);
  assert.equal(planFor(p, 'barbell', true).start_weight, undefined);
  const last = done(2, { weight: 60, reps: 8 });
  assert.equal(weightForSet(suggestWeight(P, last, 2.5), last, 1, 'both'), 60);
});
