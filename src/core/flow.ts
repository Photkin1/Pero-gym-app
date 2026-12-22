// Порядок подходов на тренировке: какой следующий и нужен ли перед ним отдых.
// Суперсет: подряд идущие упражнения с одной буквой делаются по кругу (A1, B1, отдых, A2, B2, отдых).
// Порядок считается из плана тренировки, поэтому работает и для уже начатой тренировки, и для старых программ.
import type { SetLog } from './training.ts';

type Planned = { exercise: string; group?: string };
type Row = Pick<SetLog, 'id' | 'position' | 'kind' | 'setIndex' | 'side' | 'completedAt'>;

/** Позиции упражнений того же суперсета (вместе с самим упражнением); без суперсета — только оно само */
export function supersetOf(plan: Planned[], position: number): number[] {
  const g = plan[position]?.group;
  if (!g) return [position];
  let a = position;
  let b = position;
  while (a > 0 && plan[a - 1].group === g) a--;
  while (b < plan.length - 1 && plan[b + 1].group === g) b++;
  return Array.from({ length: b - a + 1 }, (_, i) => a + i);
}

const SIDE = { both: 0, left: 0, right: 1 };

/** Круг подхода внутри упражнения: 0, 1, 2… Считаем по порядку, потому что после удаления в setIndex бывают дырки */
function roundsOf<R extends Row>(rows: R[]): Map<number, number> {
  const out = new Map<number, number>();
  const byPos = new Map<number, Set<number>>();
  for (const r of rows) if (r.kind === 'work') byPos.set(r.position, (byPos.get(r.position) ?? new Set()).add(r.setIndex));
  const rank = new Map([...byPos].map(([p, s]) => [p, [...s].sort((a, b) => a - b)]));
  for (const r of rows) out.set(r.id, r.kind === 'work' ? rank.get(r.position)!.indexOf(r.setIndex) : -1);
  return out;
}

/** Все подходы в том порядке, в котором их делают */
export function executionOrder<R extends Row>(plan: Planned[], rows: R[]): R[] {
  const round = roundsOf(rows);
  const first = (r: R) => supersetOf(plan, r.position)[0];
  return [...rows].sort(
    (a, b) =>
      first(a) - first(b) ||
      round.get(a.id)! - round.get(b.id)! ||
      a.position - b.position ||
      a.setIndex - b.setIndex ||
      SIDE[a.side] - SIDE[b.side],
  );
}

/**
 * Что делать после подхода `after`. rest = false, если следующий подход идёт без отдыха:
 * вторая сторона того же подхода или партнёр по суперсету в том же круге.
 */
export function nextAfter<R extends Row>(plan: Planned[], rows: R[], after: R): { next: R | null; rest: boolean } {
  const order = executionOrder(plan, rows);
  const open = (r: R) => !r.completedAt && r.id !== after.id;
  const other = order.find((r) => open(r) && r.position === after.position && r.kind === after.kind && r.setIndex === after.setIndex);
  if (other) return { next: other, rest: false };
  if (after.kind === 'work') {
    const group = supersetOf(plan, after.position);
    const round = roundsOf(rows);
    const mate = order.find((r) => open(r) && r.kind === 'work' && r.position !== after.position && group.includes(r.position) && round.get(r.id) === round.get(after.id));
    if (mate) return { next: mate, rest: false };
  }
  const i = order.findIndex((r) => r.id === after.id);
  return { next: order.slice(i + 1).find(open) ?? order.find(open) ?? null, rest: true };
}

/** Какой подход подсветить: следующий после последнего сделанного, а в начале тренировки первый */
export function activeSet<R extends Row>(plan: Planned[], rows: R[]): R | null {
  let last: R | null = null;
  for (const r of rows) if (r.completedAt && (!last || r.completedAt >= last.completedAt!)) last = r;
  return last ? nextAfter(plan, rows, last).next : executionOrder(plan, rows).find((r) => !r.completedAt) ?? null;
}

const MIN = 60000;
/**
 * Когда тренировка закончилась на самом деле. Если после последнего подхода прошло больше 45 минут,
 * «Завершить» просто забыли нажать: концом считаем последний подход + 5 минут.
 */
export function effectiveEnd(startedAt: number, lastSetAt: number | null, now = Date.now()): number {
  if (!lastSetAt || lastSetAt < startedAt || now - lastSetAt <= 45 * MIN) return now;
  return lastSetAt + 5 * MIN;
}
