// Проверка веб-версии перед выкладкой (CI, шаг «Web check»): собранный сайт из out/ в настоящем Chrome.
//  1. Сценарий: запуск → тренировка → повторы в шторке → отметить подход → перезагрузка → данные на месте.
//  2. Скорость: сколько мс главного потока уходит на каждое действие (CPU замедлен в 4 раза, как слабый телефон,
//     результат пересчитан на обычную скорость). Если действие тяжелее порога — сборка падает.
// Локально: node scripts/web-check.mjs [папка out] [путь к Chrome]
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import puppeteer from 'puppeteer-core';

const ROOT = path.resolve(process.argv[2] || 'out');
const CHROME = process.argv[3] || process.env.CHROME || '/usr/bin/google-chrome';
const RATE = 4;
const LIMIT_MS = Number(process.env.WEB_LIMIT_MS || 700); // порог на одно действие
const PORT = 8790;
const BASE = `http://localhost:${PORT}/Pero-gym-app/app/`;

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.ttf': 'font/ttf', '.wasm': 'application/wasm', '.json': 'application/json', '.webmanifest': 'application/manifest+json' };
const server = http
  .createServer((q, r) => {
    let f = path.join(ROOT, decodeURIComponent(q.url.split('?')[0]).replace(/^\/Pero-gym-app/, ''));
    if (fs.existsSync(f) && fs.statSync(f).isDirectory()) f = path.join(f, 'index.html');
    if (!fs.existsSync(f)) f = path.join(ROOT, '404.html'); // как GitHub Pages
    r.writeHead(200, { 'Content-Type': TYPES[path.extname(f)] || 'application/octet-stream' });
    fs.createReadStream(f).pipe(r);
  })
  .listen(PORT);

const fails = [];
const expect = (ok, msg) => {
  console.log(`${ok ? 'PASS' : 'FAIL'}: ${msg}`);
  if (!ok) fails.push(msg);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const b = await puppeteer.launch({ executablePath: CHROME, args: ['--no-sandbox'], headless: 'new', userDataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'pero-')) });
const p = await b.newPage();
await p.setViewport({ width: 390, height: 844, isMobile: true });
const errors = [];
p.on('pageerror', (e) => errors.push(String(e).slice(0, 300)));
p.on('console', (m) => m.type() === 'error' && errors.push(m.text().slice(0, 300)));
const text = () => p.evaluate(() => document.body.innerText);
const waitText = async (s, ms = 20000) => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if ((await text()).includes(s)) return true;
    await sleep(200);
  }
  return false;
};

try {
  // Первая загрузка ставит service worker и перезагружает страницу в изолированном режиме
  await p.goto(BASE, { waitUntil: 'load' });
  await sleep(3000);
  await p.reload({ waitUntil: 'load' });
  expect(await waitText('Начать тренировку', 30000), 'приложение запустилось');
  // Анкета «о себе» после заставки
  if (await waitText('Позже', 15000)) await clickText('Позже');
  await sleep(800);

  const cdp = await p.createCDPSession();
  await cdp.send('Performance.enable');
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: RATE });
  const busy = async () => (await cdp.send('Performance.getMetrics')).metrics.find((m) => m.name === 'TaskDuration').value;
  const perf = {};
  const measure = async (label, fn) => {
    const b0 = await busy();
    await fn();
    await sleep(1500);
    perf[label] = Math.round(((await busy()) - b0) * 1000 / RATE);
  };

  await measure('Начать тренировку', () => clickText('Начать тренировку'));
  expect(await waitText('Завершить'), 'тренировка открылась');
  const range = await p.evaluate(() => [...document.querySelectorAll('div')].find((d) => /^\d+–\d+$/.test(d.innerText.trim()) && d.children.length <= 1)?.innerText.trim());
  await measure('Открыть шторку повторов', () => clickText(range, 0));
  expect(await waitText('Готово'), 'шторка повторов открылась');
  // Быстрый ввод сразу после открытия: первая цифра не должна теряться
  await p.click('input');
  await p.keyboard.press('Backspace');
  await p.keyboard.type('17', { delay: 0 });
  expect((await p.$eval('input', (e) => e.value)) === '17', 'в поле напечаталось 17 целиком');
  await measure('Готово в шторке', () => clickText('Готово'));
  expect(!(await text()).includes('Готово'), 'шторка закрылась');
  expect(await p.evaluate(() => [...document.querySelectorAll('div')].some((d) => d.innerText.trim() === '17')), 'введённые 17 повторов видны в подходе');
  await measure('Отметить подход', () => clickToggle(0));
  expect(await waitText('Начать отдых'), 'после подхода предлагается отдых');
  await measure('Отметить второй подход', () => clickToggle(1));
  await measure('Снять отметку', () => clickToggle(1));
  await measure('Вернуться на главную', () => p.goBack());
  await measure('Вкладка Прогресс', () => clickText('Прогресс'));
  await measure('Вкладка История', () => clickText('История'));
  await measure('Вкладка Программа', () => clickText('Программа'));
  await measure('Вкладка Сегодня', () => clickText('Сегодня'));
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });

  // Данные сохраняются (IndexedDB) и переживают перезагрузку; заодно время повторного запуска
  await sleep(1000);
  const t0 = Date.now();
  await p.reload({ waitUntil: 'load' });
  expect(await waitText('Тренировка идёт', 30000), 'после перезагрузки начатая тренировка на месте');
  const startMs = Date.now() - t0;
  console.log(`Повторный запуск до главного экрана: ${startMs} мс (с заставкой)`);
  expect(startMs < 10000, `повторный запуск быстрее 10 с`);
  expect(/1 из \d+ подход/.test(await text()), 'после перезагрузки отмеченный подход сохранился');

  console.log('\nМс главного потока на действие (при обычной скорости CPU):');
  for (const [k, v] of Object.entries(perf)) {
    console.log(`  ${String(v).padStart(5)}  ${k}`);
    expect(v < LIMIT_MS, `${k}: ${v} мс < ${LIMIT_MS} мс`);
  }
  expect(errors.length === 0, `нет ошибок в консоли${errors.length ? ':\n  ' + errors.join('\n  ') : ''}`);
} catch (e) {
  fails.push(String(e));
  console.log('ERROR', e);
  await p.screenshot({ path: 'web-check-fail.png' }).catch(() => {});
}
await b.close();
server.close();
if (fails.length) {
  console.log(`\n${fails.length} проверок не прошло`);
  process.exit(1);
}
console.log('\nВсё прошло');

async function clickText(t, nth = -1) {
  const ok = await p.evaluate(
    (t, nth) => {
      const els = [...document.querySelectorAll('div')].filter((d) => d.textContent === t && d.getBoundingClientRect().width > 0);
      const el = els[nth < 0 ? els.length + nth : nth];
      el?.click();
      return !!el;
    },
    t,
    nth,
  );
  if (!ok) throw new Error(`не найдено: ${t}`);
}
async function clickToggle(i) {
  const ok = await p.evaluate((i) => {
    const a = [...document.querySelectorAll('div')].filter((d) => {
      const r = d.getBoundingClientRect();
      return Math.abs(r.width - 38) < 1 && Math.abs(r.height - 38) < 1 && !d.innerText.trim() && d.querySelector('svg') && r.y > 90 && r.y < 780;
    });
    a[i]?.click();
    return !!a[i];
  }, i);
  if (!ok) throw new Error(`не найдена отметка подхода №${i + 1}`);
}
