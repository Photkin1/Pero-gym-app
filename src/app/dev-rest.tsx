// Служебный экран для автотеста таймера отдыха на эмуляторе (CI: .github/workflows/timer-test.yml).
// Открывается ссылкой pero://dev-rest?s=10 — запускает отдых на s секунд, как после подхода.
import { useEffect } from 'react';
import { useLocalSearchParams } from 'expo-router';
import { startRest } from '../features/timer';
import { RestBar } from '../ui/workout';
import { Screen, Txt } from '../ui/kit';

export default function DevRest() {
  const { s } = useLocalSearchParams<{ s?: string }>();
  useEffect(() => {
    startRest(0, Math.max(1, Number(s) || 10), 'Жим лёжа');
  }, [s]);
  return (
    <Screen title="Тест таймера">
      <Txt>Отдых {s ?? 10} с</Txt>
      <RestBar pending={null} onStart={() => {}} />
    </Screen>
  );
}
