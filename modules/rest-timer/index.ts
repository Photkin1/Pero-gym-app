// Таймер отдыха в шторке и на экране блокировки + звонок в конце (только Android).
// На остальных платформах модуля нет: available = false, вызовы ничего не делают.
import { Platform } from 'react-native';
import { requireOptionalNativeModule } from 'expo';

type Native = {
  addListener(event: 'onStop', cb: () => void): { remove(): void };
  show(endsAt: number, title: string, body: string, endTitle: string, endBody: string, endColor: string): void;
  hide(): void;
  endsAt(): number;
};
const M = Platform.OS === 'android' ? requireOptionalNativeModule<Native>('RestTimer') : null;

/** Есть ли нативный таймер: тогда звонок в конце делает он (точный будильник), а не уведомление */
export const restTimerAvailable = !!M;

/** До endsAt — отсчёт вниз, в endsAt — звонок ~5 с, дальше счёт «+» цветом endColor */
export function showRestNotification(endsAt: number, o: { title: string; body: string; endTitle: string; endBody: string; endColor: string }) {
  try {
    M?.show(endsAt, o.title, o.body, o.endTitle, o.endBody, o.endColor);
  } catch {}
}
export function hideRestNotification() {
  try {
    M?.hide();
  } catch {}
}

/** Момент конца идущего таймера, 0 — таймера нет, null — нативного модуля нет */
export function nativeRestEndsAt(): number | null {
  try {
    return M ? M.endsAt() : null;
  } catch {
    return null;
  }
}

/** Нажали «Стоп» в уведомлении */
export function onRestStopPressed(cb: () => void) {
  try {
    return M?.addListener('onStop', cb) ?? null;
  } catch {
    return null;
  }
}
