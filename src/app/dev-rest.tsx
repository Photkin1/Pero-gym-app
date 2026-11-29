// Служебный экран для автотеста таймера отдыха на эмуляторе (CI: .github/workflows/timer-test.yml).
//   pero://dev-rest?s=10      — запустить отдых на 10 с, как после подхода
//   pero://dev-rest?add=15    — кнопка «+15» (или add=-15 — «−15»)
//   pero://dev-rest?stop=1    — кнопка «Стоп»
import { useEffect } from 'react';
import { useLocalSearchParams } from 'expo-router';
import { addRest, startRest, stopRest } from '../features/timer';
import { RestBar } from '../ui/workout';
import { Screen, Txt } from '../ui/kit';

export default function DevRest() {
  const { s, add, stop } = useLocalSearchParams<{ s?: string; add?: string; stop?: string }>();
  useEffect(() => {
    if (stop) stopRest();
    else if (add) addRest(Number(add));
    else startRest(0, Math.max(1, Number(s) || 10), 'Жим лёжа');
  }, [s, add, stop]);
  return (
    <Screen title="Тест таймера">
      <Txt>{stop ? 'Стоп' : add ? `Сдвиг ${add} с` : `Отдых ${s ?? 10} с`}</Txt>
      <RestBar pending={null} onStart={() => {}} />
    </Screen>
  );
}
