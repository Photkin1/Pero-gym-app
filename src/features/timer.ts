// Таймер отдыха. Запускается вручную. Время конца хранится как отметка времени,
// поэтому таймер не сбивается, если телефон заблокирован или приложение свернуто.
// В конце: уведомление со звуком (работает и в фоне) и вибрация.
import { useSyncExternalStore } from 'react';
import { Platform } from 'react-native';
import * as Notifications from 'expo-notifications';
import * as Haptics from 'expo-haptics';
import { getSetting, setSetting, updateSet } from '../db/repo';
import { hideRestNotification, nativeRestEndsAt, onRestStopPressed, restTimerAvailable, showRestNotification } from '../../modules/rest-timer';

export type RestState = {
  /** Подход, после которого отдыхаем: в него запишем фактическое время отдыха */
  setId: number;
  label: string;
  plannedS: number;
  startedAt: number;
  endsAt: number;
  notificationId: string | null;
} | null;

let state: RestState = null;
const SAVED = 'rest';
// Таймер лежит и в базе: Android может закрыть приложение посреди отдыха
function save(s: RestState) {
  // Проверка сигнала и автотест (setId < 1) не настоящий отдых
  if (s && s.setId < 1) return;
  if (!s && !getSetting(SAVED, null)) return;
  setSetting(SAVED, s && { ...s, notificationId: s.notificationId });
}
const KEEP_MS = 15 * 60000;
/** При запуске, когда база готова: продолжаем отдых, если приложение закрыли посреди него */
export function restoreRest() {
  if (state) return;
  const s = getSetting<RestState>(SAVED, null);
  // На Android проверяем, что таймер не остановили кнопкой «Стоп» в уведомлении, пока приложение было закрыто
  const native0 = nativeRestEndsAt();
  const alive = s && Date.now() < s.endsAt + KEEP_MS && Date.now() >= s.startedAt && (native0 == null || native0 === s.endsAt);
  if (!s || !alive) {
    hideRestNotification();
    save(null);
    return;
  }
  state = s;
  buzzed = Date.now() >= s.endsAt;
  ensureTick();
  emit();
  native(s);
}
// «Стоп» в уведомлении останавливает отдых и в приложении
onRestStopPressed(() => {
  stopRest();
});
const listeners = new Set<() => void>();
let ver = 0;
const emit = () => {
  ver++;
  listeners.forEach((l) => l());
};

Notifications.setNotificationHandler({
  handleNotification: async () => ({ shouldShowBanner: true, shouldShowList: true, shouldPlaySound: true, shouldSetBadge: false }),
});

let channelReady = false;
async function ensurePermission() {
  if (Platform.OS === 'android' && restTimerAvailable && !channelReady) {
    // Старые каналы уведомления о конце отдыха больше не нужны: звонит нативный таймер
    await Notifications.deleteNotificationChannelAsync('rest').catch(() => {});
    await Notifications.deleteNotificationChannelAsync('rest-end').catch(() => {});
    channelReady = true;
  }
  if (Platform.OS === 'android' && !channelReady && !restTimerAvailable) {
    // Новый канал: у старого 'rest' был короткий системный звук, а звук канала потом не поменять
    await Notifications.deleteNotificationChannelAsync('rest').catch(() => {});
    await Notifications.setNotificationChannelAsync('rest-end', {
      name: 'Конец отдыха',
      importance: Notifications.AndroidImportance.MAX,
      sound: 'rest_end.wav',
      vibrationPattern: [0, 400, 200, 400, 200, 400],
      lockscreenVisibility: Notifications.AndroidNotificationVisibility.PUBLIC,
    });
    channelReady = true;
  }
  const cur = await Notifications.getPermissionsAsync();
  if (cur.granted) return true;
  const req = await Notifications.requestPermissionsAsync();
  return req.granted;
}

async function schedule(endsAt: number, label: string): Promise<string | null> {
  try {
    if (!(await ensurePermission())) return null;
    // На Android звонит нативный таймер (точный будильник), отдельное уведомление не нужно
    if (restTimerAvailable) return null;
    const seconds = Math.max(1, Math.round((endsAt - Date.now()) / 1000));
    return await Notifications.scheduleNotificationAsync({
      content: { title: 'Отдых закончился', body: `Следующий подход: ${label}`, sound: 'rest_end.wav' },
      trigger: { type: Notifications.SchedulableTriggerInputTypes.TIME_INTERVAL, seconds, channelId: 'rest-end' },
    });
  } catch {
    return null;
  }
}
async function cancel(id: string | null) {
  if (id) await Notifications.cancelScheduledNotificationAsync(id).catch(() => {});
}

// Цвет счёта «+» в шторке берём из темы (как у таймера в приложении)
let overColor = '#e8b04b';
export function setRestOverColor(c: string) {
  overColor = c;
}
function native(s: NonNullable<RestState>) {
  showRestNotification(s.endsAt, {
    title: 'Отдых',
    body: `Дальше: ${s.label}`,
    endTitle: 'Отдых закончился',
    endBody: `Пора работать · ${s.label}`,
    endColor: overColor,
  });
}

let tick: ReturnType<typeof setInterval> | null = null;
let buzzed = false;
let lastSec = NaN;
function ensureTick() {
  if (tick) return;
  tick = setInterval(() => {
    if (!state) return;
    if (!buzzed && Date.now() >= state.endsAt) {
      buzzed = true;
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning).catch(() => {});
      // В шторке: время вышло, дальше считаем вверх без звука
      if (Platform.OS === 'web') webChime();
    }
    // Перерисовываем плашку, только когда меняется показываемая секунда
    const sec = Math.floor((Date.now() - state.endsAt) / 1000);
    if (sec !== lastSec) {
      lastSec = sec;
      emit();
    }
  }, 250);
}

export async function startRest(setId: number, plannedS: number, label: string) {
  if (state) await stopRest();
  const now = Date.now();
  state = { setId, label, plannedS, startedAt: now, endsAt: now + plannedS * 1000, notificationId: null };
  buzzed = false;
  save(state);
  ensureTick();
  emit();
  const id = await schedule(state.endsAt, label);
  // После schedule: там же спрашивается разрешение на уведомления
  if (state && state.setId === setId) native(state);
  if (state && state.setId === setId) save((state = { ...state, notificationId: id }));
}

export async function addRest(deltaS: number) {
  if (!state) return;
  const endsAt = Math.max(Date.now() + 1000, state.endsAt + deltaS * 1000);
  await cancel(state.notificationId);
  buzzed = Date.now() >= endsAt;
  state = { ...state, endsAt, plannedS: Math.round((endsAt - state.startedAt) / 1000), notificationId: null };
  save(state);
  emit();
  native(state);
  const id = await schedule(endsAt, state.label);
  if (state) save((state = { ...state, notificationId: id }));
}

/** Останавливает таймер и записывает фактический отдых в подход */
export async function stopRest() {
  if (!state) return;
  const s = state;
  state = null;
  if (tick) {
    clearInterval(tick);
    tick = null;
  }
  save(null);
  emit();
  hideRestNotification();
  await cancel(s.notificationId);
  const actual = Math.round((Date.now() - s.startedAt) / 1000);
  updateSet(s.setId, { restActualS: actual, restPlannedS: s.plannedS });
}

// Веб: уведомлений нет, поэтому звеним сами ~5 секунд, пока вкладка открыта
function webChime() {
  try {
    const AC = (globalThis as { AudioContext?: typeof AudioContext; webkitAudioContext?: typeof AudioContext }).AudioContext ?? (globalThis as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AC) return;
    const ac = new AC();
    const notes = [880, 1108.7, 1318.5];
    for (let r = 0; r < 5; r++)
      notes.forEach((f, i) => {
        const t0 = ac.currentTime + r + i * 0.13;
        const o = ac.createOscillator();
        const g = ac.createGain();
        o.frequency.value = f;
        g.gain.setValueAtTime(0.0001, t0);
        g.gain.exponentialRampToValueAtTime(0.3, t0 + 0.01);
        g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.8);
        o.connect(g).connect(ac.destination);
        o.start(t0);
        o.stop(t0 + 0.85);
      });
    setTimeout(() => ac.close().catch(() => {}), 5500);
  } catch {}
}

export function getRest() {
  return state;
}

const sub = (l: () => void) => {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
};
/** Подписка на таймер: компонент перерисовывается 4 раза в секунду, пока идёт отдых */
export function useRest() {
  useSyncExternalStore(sub, () => ver);
  return state;
}
