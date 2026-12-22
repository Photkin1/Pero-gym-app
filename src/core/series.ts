// Сглаживание рядов (вес тела и т. п.). Без зависимостей от UI, тестируется в Node.

export type Point = { x: number; y: number };
const DAY = 86400000;

/**
 * Скользящее среднее: для каждой точки — среднее точек за `days` дней до неё включительно.
 * Два указателя по отсортированному ряду и бегущая сумма: O(n) вместо O(n²).
 */
export function rollingAvg(pts: Point[], days = 7): Point[] {
  const sorted = isSorted(pts) ? pts : [...pts].sort((a, b) => a.x - b.x);
  const out: Point[] = new Array(sorted.length);
  const span = days * DAY;
  let lo = 0;
  let sum = 0;
  for (let i = 0; i < sorted.length; i++) {
    sum += sorted[i].y;
    while (sorted[lo].x <= sorted[i].x - span) sum -= sorted[lo++].y;
    out[i] = { x: sorted[i].x, y: sum / (i - lo + 1) };
  }
  return out;
}

/**
 * Каждая точка — среднее за окно в `days` дней. Окна отсчитываются назад от конца дня `today`,
 * чтобы последняя точка всегда включала сегодняшнее взвешивание. O(n).
 */
export function bucketAvg(pts: Point[], days = 3, today = Date.now()): Point[] {
  if (!pts.length) return [];
  const end = new Date(today);
  end.setHours(0, 0, 0, 0);
  const endMs = end.getTime() + DAY;
  const groups = new Map<number, { sx: number; sy: number; n: number }>();
  for (const p of pts) {
    const k = Math.floor((endMs - p.x - 1) / (days * DAY));
    const g = groups.get(k);
    if (g) {
      g.sx += p.x;
      g.sy += p.y;
      g.n++;
    } else groups.set(k, { sx: p.x, sy: p.y, n: 1 });
  }
  return [...groups.entries()].sort((a, b) => b[0] - a[0]).map(([, g]) => ({ x: g.sx / g.n, y: g.sy / g.n }));
}

function isSorted(pts: Point[]) {
  for (let i = 1; i < pts.length; i++) if (pts[i].x < pts[i - 1].x) return false;
  return true;
}
