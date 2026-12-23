// Логика тренировок без привязки к интерфейсу и базе: прогрессия, разминка,
// расчётный максимум, объём по мышцам, расписание.
import type { ExerciseDef, Muscle, PlannedExercise, Program, Weekday } from './program.ts';
import { WEEKDAYS } from './program.ts';
import { parseRange, roundTo } from './units.ts';

export type SetKind = 'warmup' | 'work';
export type Side = 'both' | 'left' | 'right';

export type SetLog = {
  id: number;
  sessionId: number;
  exerciseId: string;
  variantId: string | null;
  position: number;
  setIndex: number;
  kind: SetKind;
  side: Side;
  weight: number | null;
  reps: number | null;
  durationS: number | null;
  rir: number | null;
  restPlannedS: number | null;
  restActualS: number | null;
  completedAt: number | null;
  note: string | null;
};

// ───────── Расчётный максимум ─────────

/** Формула Эпли с поправкой на RIR: повторения до отказа = reps + rir. Для 1 повторения без запаса возвращает сам вес. */
export function e1rm(weight: number, reps: number, rir = 0): number {
  const r = reps + Math.max(0, rir);
  if (weight <= 0 || r <= 0) return 0;
  if (r === 1) return weight;
  return weight * (1 + r / 30);
}

// ───────── Прогрессия ─────────

export type Suggestion = {
  weight: number | null;
  /** Шаг, на который предлагаем прибавить, если пора */
  bump: number;
  reason: 'first-time' | 'start-weight' | 'repeat' | 'increase' | 'reduce';
  text: string;
};

export function incrementFor(def: ExerciseDef | undefined, variantId: string | null, override?: number | null): number {
  if (override) return override;
  const v = def?.variants?.find((x) => x.id === variantId);
  return v?.increment ?? def?.increment ?? 2.5;
}

/**
 * Двойная прогрессия. Смотрим рабочие подходы прошлой тренировки с этим упражнением и вариантом.
 * Все подходы на верхней границе диапазона с запасом не меньше целевого → прибавляем вес.
 * Больше половины подходов ниже нижней границы → предлагаем снизить на шаг.
 */
const span = (r: { min: number; max: number }) => (r.min === r.max ? `${r.min}` : `${r.min}–${r.max}`);

export function suggestWeight(plan: PlannedExercise, last: SetLog[], increment: number, progression: 'double' | 'linear' | 'none' = 'double', def?: Pick<ExerciseDef, 'type' | 'increment'>): Suggestion {
  if (def?.type === 'bodyweight') return suggestBodyweight(plan, last, increment, progression, def.increment != null);
  const work = last.filter((s) => s.kind === 'work' && s.weight != null && s.reps != null);
  const range = parseRange(plan.reps);
  const target = parseRange(plan.rir ?? 2);
  if (!work.length) {
    if (plan.start_weight != null) return { weight: plan.start_weight, bump: 0, reason: 'start-weight', text: 'Стартовый вес из программы' };
    return { weight: null, bump: 0, reason: 'first-time', text: `Подбери вес, чтобы сделать ${span(range)} повторений с запасом ${span(target)}` };
  }
  const top = Math.max(...work.map((s) => s.weight!));
  const atTop = work.filter((s) => s.weight === top);
  if (progression === 'none') return { weight: top, bump: 0, reason: 'repeat', text: 'Вес как в прошлый раз' };
  if (progression === 'linear') return { weight: top + increment, bump: increment, reason: 'increase', text: `Линейная прогрессия: +${increment} кг` };
  // Все рабочие подходы с максимальным весом на верхней границе и с нужным запасом.
  // Подходов с этим весом должно быть не меньше, чем по плану (если какой-то пропустил, не торопимся).
  const doneSets = setCount(atTop);
  const enoughSets = doneSets >= plan.sets;
  const allTop = enoughSets && atTop.every((s) => s.reps! >= range.max && (s.rir ?? target.min) >= target.min);
  if (allTop) {
    return { weight: top + increment, bump: increment, reason: 'increase', text: `В прошлый раз все подходы по ${range.max}. Пора +${String(increment).replace('.', ',')} кг` };
  }
  if (setCount(work) < plan.sets && atTop.every((s) => s.reps! >= range.max)) {
    return { weight: top, bump: 0, reason: 'repeat', text: `Тот же вес: в прошлый раз сделано ${doneSets} из ${plan.sets} подходов` };
  }
  if (enoughSets && atTop.every((s) => s.reps! >= range.max)) return { weight: top, bump: 0, reason: 'repeat', text: tooHard(target.min) };
  const below = atTop.filter((s) => s.reps! < range.min).length;
  if (below > atTop.length / 2) {
    return { weight: Math.max(0, top - increment), bump: -increment, reason: 'reduce', text: `Прошлый раз меньше ${range.min} повторений. Можно снизить вес` };
  }
  return { weight: top, bump: 0, reason: 'repeat', text: `Тот же вес, добери повторения до ${range.max}` };
}

const tooHard = (rir: number) => `Повторения набраны, но запас был меньше ${rir}. Повтори так же, чтобы далось легче`;

/** Сколько подходов в списке: левая и правая сторона вместе считаются за один */
const setCount = (sets: SetLog[]) => {
  const one = sets.filter((s) => s.side === 'both').length;
  const left = sets.filter((s) => s.side === 'left').length;
  const right = sets.filter((s) => s.side === 'right').length;
  return one + (left && right ? Math.min(left, right) : left + right);
};

/** Упражнения со своим весом: пустой вес означает «без дополнительного», это не «нет данных» */
function suggestBodyweight(plan: PlannedExercise, last: SetLog[], increment: number, progression: 'double' | 'linear' | 'none', loadable: boolean): Suggestion {
  const work = last.filter((s) => s.kind === 'work' && s.reps != null);
  const range = parseRange(plan.reps);
  const target = parseRange(plan.rir ?? 2);
  if (!work.length) {
    if (plan.start_weight != null) return { weight: plan.start_weight, bump: 0, reason: 'start-weight', text: 'Стартовый вес из программы' };
    return { weight: null, bump: 0, reason: 'first-time', text: `Сделай ${span(range)} повторений с запасом ${span(target)}${loadable ? `. Вес добавишь, когда дойдёшь до ${range.max}` : ''}` };
  }
  const top = Math.max(...work.map((s) => s.weight ?? 0));
  const atTop = work.filter((s) => (s.weight ?? 0) === top);
  const same = top || null;
  if (progression === 'none') return { weight: same, bump: 0, reason: 'repeat', text: top ? 'Вес как в прошлый раз' : 'Как в прошлый раз' };
  if (atTop.every((s) => s.reps! >= range.max)) {
    const done = setCount(atTop);
    if (done < plan.sets) return { weight: same, bump: 0, reason: 'repeat', text: `В прошлый раз сделано ${done} из ${plan.sets} подходов. Сначала сделай все` };
    if (atTop.every((s) => (s.rir ?? target.min) >= target.min)) {
      if (!loadable && !top) return { weight: null, bump: 0, reason: 'repeat', text: `Все подходы по ${range.max}. Усложни: медленнее, с паузой или с весом` };
      return { weight: top + increment, bump: increment, reason: 'increase', text: `В прошлый раз все подходы по ${range.max}. Пора добавить ${String(increment).replace('.', ',')} кг` };
    }
    return { weight: same, bump: 0, reason: 'repeat', text: tooHard(target.min) };
  }
  const below = atTop.filter((s) => s.reps! < range.min).length;
  if (top && below > atTop.length / 2) {
    return { weight: Math.max(0, top - increment) || null, bump: -increment, reason: 'reduce', text: `Прошлый раз меньше ${range.min} повторений. Можно снизить вес` };
  }
  return { weight: same, bump: 0, reason: 'repeat', text: `${top ? 'Тот же вес' : 'Без веса'}, добери повторения до ${range.max}` };
}

/** Стартовый вес в программе указан для её варианта и режима сторон: для других он не подходит */
export function planFor(plan: PlannedExercise, variantId: string | null, each: boolean, def?: ExerciseDef): PlannedExercise {
  const planEach = def?.sides === 'each' || plan.sides === 'each';
  if ((plan.variant && plan.variant !== variantId) || planEach !== each) return { ...plan, start_weight: undefined };
  return plan;
}

/** Вес для подхода: прибавка или снижение сразу во все подходы, иначе вес того же подхода в прошлый раз */
export function weightForSet(sug: Suggestion, last: SetLog[], setIndex: number, side: Side): number | null {
  if (sug.reason === 'increase' || sug.reason === 'reduce') return sug.weight;
  return last.find((s) => s.kind === 'work' && s.setIndex === setIndex && s.side === side)?.weight ?? sug.weight;
}

// ───────── Разминка ─────────

export const DEFAULT_WARMUP = [
  { percent: 50, reps: 8 },
  { percent: 70, reps: 4 },
  { percent: 85, reps: 2 },
];

/** Разминочные подходы от рабочего веса. Для лёгких весов (< 40 кг) не нужна. Штанга не легче грифа. */
export function warmupSets(workWeight: number, scheme = DEFAULT_WARMUP, step = 2.5, minBar = 20): { weight: number; reps: number }[] {
  if (workWeight < 40) return [];
  return scheme
    .map((s) => ({ weight: Math.max(minBar, roundTo((workWeight * s.percent) / 100, step)), reps: s.reps }))
    .filter((s, i, arr) => s.weight < workWeight && (i === 0 || s.weight > arr[i - 1].weight));
}

// ───────── Объём ─────────

/** Рабочие подходы на мышцу: основная мышца 1, вспомогательная 0,5. По одной стороне: пара Л+П = 1 подход. */
export function setsPerMuscle(sets: Pick<SetLog, 'exerciseId' | 'kind' | 'side'>[], defs: Map<string, ExerciseDef>): Map<Muscle, number> {
  const out = new Map<Muscle, number>();
  for (const s of sets) {
    if (s.kind !== 'work') continue;
    const d = defs.get(s.exerciseId);
    if (!d) continue;
    const w = s.side === 'both' ? 1 : 0.5;
    for (const m of d.muscles.primary) out.set(m, (out.get(m) ?? 0) + w);
    for (const m of d.muscles.secondary ?? []) out.set(m, (out.get(m) ?? 0) + w * 0.5);
  }
  return out;
}

/** Плановый недельный объём программы по мышцам */
export function plannedWeeklySets(p: Program, defs: Map<string, ExerciseDef>): Map<Muscle, number> {
  const counts = new Map<string, number>();
  if (p.schedule.type === 'weekly') for (const w of Object.values(p.schedule.days)) counts.set(w as string, (counts.get(w as string) ?? 0) + 1);
  else {
    const per = 7 / p.schedule.order.length;
    for (const w of p.schedule.order) if (w !== 'rest') counts.set(w, (counts.get(w) ?? 0) + per);
  }
  const out = new Map<Muscle, number>();
  for (const w of p.workouts) {
    const times = counts.get(w.id) ?? 0;
    for (const x of w.exercises) {
      const d = defs.get(x.exercise);
      if (!d) continue;
      for (const m of d.muscles.primary) out.set(m, (out.get(m) ?? 0) + x.sets * times);
      for (const m of d.muscles.secondary ?? []) out.set(m, (out.get(m) ?? 0) + x.sets * times * 0.5);
    }
  }
  return out;
}

/**
 * Целевой недельный объём по мышцам, рабочих подходов (вспомогательная мышца = 0,5).
 * Крупные мышцы: 10–20 (Schoenfeld 2017, Pelland 2024). Дельты, руки, икры растут и с 8.
 * Передняя дельта, предплечья, приводящие и т. п. получают нагрузку в базовых движениях,
 * отдельная работа на них по желанию, поэтому планка ниже.
 */
export const MUSCLE_ZONE: Record<Muscle, [number, number]> = {
  chest: [10, 20], lats: [10, 20], upper_back: [10, 20], quads: [10, 20], hamstrings: [10, 20], glutes: [10, 20],
  side_delts: [8, 20], rear_delts: [8, 20], biceps: [8, 20], triceps: [8, 20], calves: [8, 20],
  front_delts: [4, 16], abs: [4, 16], traps: [2, 16], lower_back: [2, 12], forearms: [2, 12], adductors: [2, 12], abductors: [2, 12],
};

export const MUSCLE_RU: Record<Muscle, string> = {
  chest: 'Грудь', lats: 'Широчайшие', upper_back: 'Середина спины', lower_back: 'Поясница', traps: 'Трапеции',
  front_delts: 'Передняя дельта', side_delts: 'Средняя дельта', rear_delts: 'Задняя дельта', biceps: 'Бицепс',
  triceps: 'Трицепс', forearms: 'Предплечья', quads: 'Квадрицепс', hamstrings: 'Бицепс бедра', glutes: 'Ягодицы',
  adductors: 'Приводящие', abductors: 'Отводящие', calves: 'Икры', abs: 'Пресс',
};

// ───────── Расписание ─────────

export const WEEKDAY_RU: Record<Weekday, string> = { mon: 'Пн', tue: 'Вт', wed: 'Ср', thu: 'Чт', fri: 'Пт', sat: 'Сб', sun: 'Вс' };

export function weekdayOf(d: Date): Weekday {
  return WEEKDAYS[(d.getDay() + 6) % 7];
}

export type NextWorkout = { workoutId: string; when: 'today' | 'missed' | 'next' | Weekday; /** День по плану для пропущенной */ day?: Weekday };

/**
 * Какую тренировку делать следующей.
 * weekly: сначала пропущенные на этой неделе (с начала программы), потом сегодняшняя, потом ближайшая по дням.
 *   Без `ctx.weekDone` пропуски не учитываются.
 * rotation: следующая по кругу. Если тренировка стоит в круге несколько раз, место находим по истории `ctx.recent`.
 */
export function nextWorkout(
  p: Program,
  lastWorkoutId: string | null,
  doneToday: boolean,
  now = new Date(),
  ctx: { weekDone?: string[]; startedAt?: number | null; recent?: string[] } = {},
): NextWorkout | null {
  if (p.schedule.type === 'rotation') {
    const order = p.schedule.order.filter((x) => x !== 'rest');
    if (!order.length) return null;
    const recent = ctx.recent?.length ? ctx.recent : lastWorkoutId ? [lastWorkoutId] : [];
    let at = -1;
    let best = 0;
    order.forEach((_, i) => {
      let n = 0;
      while (n < order.length && n < recent.length && order[(i - n + order.length) % order.length] === recent[recent.length - 1 - n]) n++;
      if (n > best) {
        best = n;
        at = i;
      }
    });
    return { workoutId: order[(at + 1) % order.length], when: 'next' };
  }
  const days = p.schedule.days;
  const today = WEEKDAYS.indexOf(weekdayOf(now));
  // Сколько раз каждая тренировка уже сделана на этой неделе: вычёркиваем из плана по порядку дней
  const left = new Map<string, number>();
  for (const id of ctx.weekDone ?? []) left.set(id, (left.get(id) ?? 0) + 1);
  const monday = new Date(now);
  monday.setHours(0, 0, 0, 0);
  monday.setDate(monday.getDate() - today);
  const open: { i: number; id: string }[] = [];
  for (let i = 0; i < 7; i++) {
    const id = days[WEEKDAYS[i]] as string | undefined;
    if (!id) continue;
    if (left.get(id)) {
      left.set(id, left.get(id)! - 1);
      continue;
    }
    open.push({ i, id });
  }
  if (ctx.weekDone && ctx.startedAt) {
    const missed = open.find(({ i }) => {
      const end = new Date(monday);
      end.setDate(end.getDate() + i + 1);
      return i < today && end.getTime() > ctx.startedAt!;
    });
    if (missed) return { workoutId: missed.id, when: 'missed', day: WEEKDAYS[missed.i] };
  }
  const cur = open.find(({ i }) => i >= today + (doneToday && !ctx.weekDone ? 1 : 0));
  if (cur) {
    // Сегодняшнюю после другой тренировки в тот же день не навязываем: она станет пропущенной завтра
    if (cur.i === today && !doneToday) return { workoutId: cur.id, when: 'today' };
    return { workoutId: cur.id, when: WEEKDAYS[cur.i] };
  }
  const first = WEEKDAYS.find((d) => days[d]);
  return first ? { workoutId: days[first] as string, when: first } : null;
}

/** Неделя программы (1, 2, ...) по дате первой тренировки — для вводных фаз и разгрузки */
export function programWeek(startedAt: number | null, now = Date.now()): number {
  if (!startedAt) return 1;
  return Math.floor((now - startedAt) / (7 * 86400000)) + 1;
}

export function phaseFor(p: Program, week: number): { rir?: string | number; setsFactor: number; label?: string } {
  const ph = p.phases?.find((x) => x.week === week);
  if (ph) return { rir: ph.rir, setsFactor: ph.sets_factor ?? 1, label: ph.note ?? `Неделя ${week}` };
  const every = p.deload?.every_weeks;
  if (every && week % every === 0) return { rir: p.deload?.rir ?? 3, setsFactor: p.deload?.sets_factor ?? 0.5, label: 'Разгрузочная неделя' };
  return { setsFactor: 1 };
}
