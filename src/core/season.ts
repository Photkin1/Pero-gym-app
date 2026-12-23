// Сезонное оформление. Даты в одном месте: тема, заставка и снег берут их отсюда.
const md = (d: Date) => (d.getMonth() + 1) * 100 + d.getDate();

/** Новогодняя тема и заставка: с 1 декабря по 8 января включительно */
export function isNewYearSeason(d = new Date()) {
  return md(d) >= 1201 || md(d) <= 108;
}

/** Снег: с 1 декабря по 14 февраля включительно */
export function isSnowSeason(d = new Date()) {
  return md(d) >= 1201 || md(d) <= 214;
}

/** Год, в котором начался сезон: для декабря 2026 и января 2027 это 2026 */
export function seasonYear(d = new Date()) {
  return d.getMonth() === 11 ? d.getFullYear() : d.getFullYear() - 1;
}
