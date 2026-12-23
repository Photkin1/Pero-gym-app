// Начало тренировки и операции над ней. При старте все запланированные подходы
// сразу создаются в базе с подставленными весами: если приложение закроется, ничего не потеряется.
import { exerciseIndex, type ExerciseDef, type PlannedExercise, type Workout } from '../core/program';
import { incrementFor, phaseFor, planFor, programWeek, suggestWeight, warmupSets, weightForSet, DEFAULT_WARMUP, type SetLog, type Side, type Suggestion } from '../core/training';
import { parseDuration } from '../core/units';
import {
  getActiveProgram, getLibrary, getPref, getSession, insertSet, insertSets, lastSetsFor, lastSlot, listSets, setPref, startSession,
  updateSessionPlan, deleteSet, getSetting, type StoredProgram,
} from '../db/repo';
import type { NewSet } from '../db/repo';
import { db, notify } from '../db/db';

export function defsFor(program?: StoredProgram | null): Map<string, ExerciseDef> {
  return exerciseIndex(getLibrary(), program?.program);
}

/** Место упражнения в программе: по нему помним вариант и стороны отдельно для каждой тренировки */
export type Slot = { programId: number | null; workoutId: string | null; sessionId?: number };

function slotMemory(def: ExerciseDef, slot?: Slot) {
  if (!slot?.programId || !slot.workoutId || slot.workoutId === 'free') return null;
  return lastSlot(slot.programId, slot.workoutId, def.id, slot.sessionId);
}

// Порядок для варианта и сторон: как делал в прошлый раз в этой же тренировке (если программу с тех пор
// не меняли) → как в программе → последний выбор в любом месте → первый вариант.
export function sidesFor(def: ExerciseDef | undefined, plan: PlannedExercise, slot?: Slot): 'both' | 'each' {
  if (def?.sides === 'each') return 'each';
  if (def?.sides === 'optional') {
    const m = slotMemory(def, slot);
    if (m?.plan && m.plan.sides === plan.sides) return m.each ? 'each' : 'both';
  }
  if (plan.sides) return plan.sides;
  if (def?.sides === 'optional') return getPref(def.id).sides ?? 'both';
  return 'both';
}

export function variantFor(def: ExerciseDef | undefined, plan: PlannedExercise, slot?: Slot): string | null {
  if (!def?.variants?.length) return null;
  const known = (v: string | null | undefined) => (v && def.variants!.some((x) => x.id === v) ? v : null);
  const m = slotMemory(def, slot);
  if (m?.plan && m.plan.variant === plan.variant && known(m.variantId)) return m.variantId;
  return known(plan.variant) ?? known(getPref(def.id).variantId) ?? def.variants[0].id;
}

/** Прошлые подходы и подсказка веса для упражнения с выбранными вариантом и сторонами */
export function adviceFor(plan: PlannedExercise, def: ExerciseDef | undefined, variantId: string | null, each: boolean, progression: 'double' | 'linear' | 'none', sessionId: number): { last: SetLog[]; sug: Suggestion; inc: number } {
  const last = lastSetsFor(plan.exercise, variantId, each, sessionId);
  const pref = getPref(plan.exercise).increment;
  const inc = incrementFor(def, variantId, pref);
  const sug = suggestWeight(planFor(plan, variantId, each, def), last, inc, progression, def && { type: def.type, increment: pref ?? def.increment });
  return { last, sug, inc };
}

function createRows(sessionId: number, position: number, plan: PlannedExercise, def: ExerciseDef | undefined, progression: 'double' | 'linear' | 'none', slot?: Slot): NewSet[] {
  const out: NewSet[] = [];
  const variantId = variantFor(def, plan, slot);
  const sides = sidesFor(def, plan, slot);
  const { last, sug } = adviceFor(plan, def, variantId, sides === 'each', progression, sessionId);
  const rest = parseDuration(plan.rest);
  const sideList: Side[] = sides === 'each' ? ['left', 'right'] : ['both'];
  for (let i = 0; i < plan.sets; i++) {
    for (const side of sideList) {
      const weight = weightForSet(sug, last, i, side);
      out.push({
        sessionId, exerciseId: plan.exercise, variantId, position, setIndex: i, kind: 'work', side,
        weight: def?.type === 'time' ? null : weight, reps: null, durationS: null, rir: null,
        restPlannedS: rest, restActualS: null, completedAt: null, note: null,
      });
    }
  }
  return out;
}

/** Начинает тренировку по программе: применяет вводную фазу или разгрузку, создаёт подходы */
export function beginWorkout(workoutId: string): number {
  const sp = getActiveProgram();
  if (!sp) throw new Error('Нет активной программы');
  const w = sp.program.workouts.find((x) => x.id === workoutId);
  if (!w) throw new Error('Тренировка не найдена');
  const week = programWeek(sp.startedAt);
  const phase = phaseFor(sp.program, week);
  const plan: Workout = {
    ...w,
    note: phase.label,
    exercises: w.exercises.map((x) => ({
      ...x,
      sets: Math.max(1, Math.round(x.sets * phase.setsFactor)),
      rir: phase.rir ?? x.rir,
    })),
  };
  const defs = defsFor(sp);
  let id = 0;
  db.withTransactionSync(() => {
    id = startSession(sp.id, plan);
    insertSets(plan.exercises.flatMap((x, i) => createRows(id, i, x, defs.get(x.exercise), sp.program.progression?.type ?? 'double', { programId: sp.id, workoutId: w.id, sessionId: id })));
  });
  return id;
}

/** Пустая тренировка без программы */
export function beginEmptyWorkout(): number {
  const plan: Workout = { id: 'free', name: 'Свободная тренировка', exercises: [] as unknown as Workout['exercises'] };
  return startSession(getActiveProgram()?.id ?? null, plan);
}

export function addExercise(sessionId: number, exerciseId: string) {
  const s = getSession(sessionId);
  if (!s) return;
  const plan: PlannedExercise = { exercise: exerciseId, sets: 3, reps: '8-12', rir: '1-2', rest: '2m' };
  const defs = defsFor(getActiveProgram());
  const def = defs.get(exerciseId);
  if (def?.type === 'time') plan.reps = '30-60s';
  const next = { ...s.plan, exercises: [...s.plan.exercises, plan] };
  db.withTransactionSync(() => {
    updateSessionPlan(sessionId, next);
    insertSets(createRows(sessionId, next.exercises.length - 1, plan, def, 'double'));
  });
}

/** Убирает упражнение из тренировки. Возвращает функцию «Отменить»: она вернёт его вместе с подходами */
export function removeExercise(sessionId: number, position: number): (() => void) | null {
  const s = getSession(sessionId);
  if (!s) return null;
  const plan = s.plan.exercises[position];
  const rows = listSets(sessionId).filter((r) => r.position === position);
  db.withTransactionSync(() => {
    db.runSync('DELETE FROM set_log WHERE session_id = ? AND position = ?', sessionId, position);
    db.runSync('UPDATE set_log SET position = position - 1 WHERE session_id = ? AND position > ?', sessionId, position);
    updateSessionPlan(sessionId, { ...s.plan, exercises: s.plan.exercises.filter((_, i) => i !== position) });
  });
  return () => {
    const cur = getSession(sessionId);
    if (!cur) return;
    const at = Math.min(position, cur.plan.exercises.length);
    const exercises = [...cur.plan.exercises];
    exercises.splice(at, 0, plan);
    db.withTransactionSync(() => {
      db.runSync('UPDATE set_log SET position = position + 1 WHERE session_id = ? AND position >= ?', sessionId, at);
      insertSets(rows.map(({ id: _id, ...r }) => ({ ...r, position: at })));
      updateSessionPlan(sessionId, { ...cur.plan, exercises });
    });
  };
}

/** Удаляет подход и возвращает функцию «Отменить» */
export function removeSet(row: SetLog): () => void {
  deleteSet(row.id);
  return () => {
    if (!getSession(row.sessionId)) return;
    const { id: _id, ...rest } = row;
    insertSet(rest);
  };
}

export function addSet(sessionId: number, position: number, sets: SetLog[]) {
  const work = sets.filter((x) => x.position === position && x.kind === 'work');
  const lastRow = work[work.length - 1];
  const s = getSession(sessionId);
  const plan = s?.plan.exercises[position];
  const idx = work.length ? Math.max(...work.map((x) => x.setIndex)) + 1 : 0;
  const sides: Side[] = work.some((x) => x.side !== 'both') ? ['left', 'right'] : ['both'];
  for (const side of sides) {
    insertSet({
      sessionId, exerciseId: plan?.exercise ?? lastRow.exerciseId, variantId: lastRow?.variantId ?? null, position, setIndex: idx, kind: 'work', side,
      weight: lastRow?.weight ?? null, reps: null, durationS: null, rir: null, restPlannedS: parseDuration(plan?.rest), restActualS: null, completedAt: null, note: null,
    });
  }
}

export function addWarmups(sessionId: number, position: number, sets: SetLog[]): number {
  const work = sets.filter((x) => x.position === position && x.kind === 'work');
  const w = Math.max(0, ...work.map((x) => x.weight ?? 0));
  const scheme = getSetting('warmupScheme', DEFAULT_WARMUP);
  const ws = warmupSets(w, scheme);
  const first = work[0];
  if (!first) return 0;
  db.withTransactionSync(() => {
    ws.forEach((x, i) =>
      insertSet({
        sessionId, exerciseId: first.exerciseId, variantId: first.variantId, position, setIndex: i, kind: 'warmup', side: 'both',
        weight: x.weight, reps: x.reps, durationS: null, rir: null, restPlannedS: 60, restActualS: null, completedAt: null, note: null,
      }),
    );
  });
  return ws.length;
}

const progressionOf = (sessionId: number) => {
  const s = getSession(sessionId);
  const sp = getActiveProgram();
  return { plan: s?.plan, defs: defsFor(sp), progression: sp?.program.progression?.type ?? ('double' as const) };
};

/**
 * Переключить вариант (штанга/гантели...): запоминаем выбор и подставляем веса этого варианта.
 * Уже сделанные подходы остаются со своим вариантом. Если сделаны все, меняем их вариант:
 * значит, его исправляют задним числом. Возвращает, сколько сделанных подходов осталось как было.
 */
export function switchVariant(sessionId: number, position: number, exerciseId: string, variantId: string): number {
  const rows = listSets(sessionId).filter((x) => x.position === position);
  const open = rows.filter((x) => !x.completedAt);
  const { plan, defs, progression } = progressionOf(sessionId);
  const px = plan?.exercises[position];
  const each = rows.some((x) => x.side !== 'both');
  db.withTransactionSync(() => {
    setPref(exerciseId, { variantId });
    if (!open.some((x) => x.kind === 'work')) {
      db.runSync('UPDATE set_log SET variant_id = ? WHERE session_id = ? AND position = ?', variantId, sessionId, position);
      return;
    }
    const { last, sug } = adviceFor(px ?? { exercise: exerciseId, sets: open.length, reps: '8-12' }, defs.get(exerciseId), variantId, each, progression, sessionId);
    for (const r of open) {
      // Разминка считалась от веса прошлого варианта: убираем, её можно добавить заново
      if (r.kind === 'warmup') db.runSync('DELETE FROM set_log WHERE id = ?', r.id);
      else db.runSync('UPDATE set_log SET variant_id = ?, weight = ? WHERE id = ?', variantId, weightForSet(sug, last, r.setIndex, r.side), r.id);
    }
  });
  notify();
  return open.some((x) => x.kind === 'work') ? rows.length - open.length : 0;
}

/** Переключить «обе стороны / по одной»: веса берём из прошлого раза в этом же режиме */
export function switchSides(sessionId: number, position: number, exerciseId: string, mode: 'both' | 'each') {
  const rows = listSets(sessionId).filter((x) => x.position === position && x.kind === 'work');
  if (rows.some((r) => r.completedAt) || !rows.length) return false;
  const { plan, defs, progression } = progressionOf(sessionId);
  const variantId = rows[0].variantId;
  const { last, sug } = adviceFor(plan?.exercises[position] ?? { exercise: exerciseId, sets: rows.length, reps: '8-12' }, defs.get(exerciseId), variantId, mode === 'each', progression, sessionId);
  db.withTransactionSync(() => {
    setPref(exerciseId, { sides: mode });
    const byIndex = new Map<number, SetLog>();
    for (const r of rows) if (!byIndex.has(r.setIndex)) byIndex.set(r.setIndex, r);
    for (const r of rows) deleteSet(r.id);
    for (const r of byIndex.values()) {
      for (const side of mode === 'each' ? (['left', 'right'] as Side[]) : (['both'] as Side[])) {
        const { id: _id, ...rest } = r;
        insertSet({ ...rest, side, weight: weightForSet(sug, last, r.setIndex, side) });
      }
    }
  });
  return true;
}

/** Перед завершением: незаполненные подходы удаляем */
export function cleanupSession(sessionId: number) {
  db.runSync('DELETE FROM set_log WHERE session_id = ? AND completed_at IS NULL', sessionId);
}
