import { useEffect, useMemo, useReducer, useState } from 'react';
import { AppState, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import Animated, { FadeInDown } from 'react-native-reanimated';
import { useTheme } from '../../theme';
import { useLive } from '../../db/hooks';
import { getActiveProgram, getOpenSession, listSessions, listSets, getSetting, lastFinishedSession, lastPlannedSession, programLog, setSetting } from '../../db/repo';
import { beginEmptyWorkout, beginWorkout, defsFor, sidesFor, variantFor } from '../../features/session';
import { nextWorkout, phaseFor, programWeek, WEEKDAY_RU, weekdayOf } from '../../core/training';
import { WEEKDAYS, type Workout } from '../../core/program';
import { clock, parseDuration, plural, rangeLabel } from '../../core/units';
import { Btn, Card, Chip, IconBtn, Press, Row, Screen, SectionTitle, Txt, Empty, thud, toast } from '../../ui/kit';
import { Icon } from '../../ui/Icon';
import { ExerciseArt } from '../../ui/ExerciseArt';
import { dayKey } from '../../ui/charts';
import { StreakCard } from '../../ui/StreakCard';
import { shareBackup } from '../../features/files';
import { effectiveEnd } from '../../core/flow';
import { computeStreak } from '../../core/streak';
import { weeklyGoal } from '../../features/achievements';
import { installUpdate, useUpdate } from '../../features/update';

const MONTHS = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];
const DAYS_FULL = ['Воскресенье', 'Понедельник', 'Вторник', 'Среда', 'Четверг', 'Пятница', 'Суббота'];

function estimateMin(w: Workout) {
  return Math.round(w.exercises.reduce((s, x) => s + x.sets * (40 + parseDuration(x.rest)), 0) / 60 / 5) * 5;
}

const MISSED = { mon: 'понедельник', tue: 'вторник', wed: 'среду', thu: 'четверг', fri: 'пятницу', sat: 'субботу', sun: 'воскресенье' };
const FREE = '__free';

export default function Today() {
  const t = useTheme();
  const router = useRouter();
  const program = useLive(() => getActiveProgram());
  const open = useLive(() => getOpenSession());
  const sessions = useLive(() => listSessions(1000));
  const last = useLive(() => lastFinishedSession());
  const lastPlanned = useLive(() => lastPlannedSession());
  const openRows = useLive(() => (open ? listSets(open.id) : []), [open?.id]);
  const defs = useMemo(() => defsFor(program), [program]);
  const lastOpenSet = openRows.reduce((m, r) => Math.max(m, r.completedAt ?? 0), 0);
  const openForgotten = !!open && Date.now() - effectiveEnd(open.startedAt, lastOpenSet || null) > 60000;
  const [picked, setPicked] = useState<string | null>(null);
  const update = useUpdate();

  // Приложение могло пролежать свёрнутым до следующего дня: вернулись — пересчитываем «сегодня»
  const [, refresh] = useReducer((x: number) => x + 1, 0);
  useEffect(() => {
    const sub = AppState.addEventListener('change', (s) => s === 'active' && refresh());
    return () => sub.remove();
  }, []);

  const now = new Date();
  const todayKey = dayKey(Date.now());
  const doneToday = sessions.some((s) => dayKey(s.startedAt) === todayKey && s.programId === program?.id && s.workoutId !== 'free');
  const monday = new Date(now);
  monday.setHours(0, 0, 0, 0);
  monday.setDate(monday.getDate() - ((now.getDay() + 6) % 7));
  const log = useLive(() => (program ? programLog(program.id, monday.getTime()) : { weekDone: [], recent: [] }), [program?.id, monday.getTime()]);
  const nxt = program ? nextWorkout(program.program, lastPlanned?.workoutId ?? null, doneToday, now, { ...log, startedAt: program.startedAt }) : null;
  const wid = picked ?? nxt?.workoutId ?? program?.program.workouts[0]?.id;
  const free = picked === FREE;
  const workout = program?.program.workouts.find((w) => w.id === wid);
  const week = programWeek(program?.startedAt ?? null);
  const phase = program ? phaseFor(program.program, week) : null;

  // Неделя: что запланировано и что сделано
  const weekDone = new Set(sessions.filter((s) => s.startedAt >= monday.getTime()).map((s) => dayKey(s.startedAt)));
  const thisWeekCount = sessions.filter((s) => s.startedAt >= monday.getTime()).length;
  const plannedCount = program?.program.schedule.type === 'weekly' ? Object.keys(program.program.schedule.days).length : null;

  // Подсказка о разгрузке: 3 последние тренировки с усталостью 4–5
  const tired = sessions.slice(0, 3);
  const needDeload = tired.length === 3 && tired.every((s) => (s.fatigue ?? 0) >= 4);

  // Варианты, которые подставятся при старте: те же, что в прошлый раз в этой тренировке
  const variants = useLive(() => {
    if (!program || !workout) return [];
    const slot = { programId: program.id, workoutId: workout.id };
    return workout.exercises.map((x) => ({ v: variantFor(defs.get(x.exercise), x, slot), each: sidesFor(defs.get(x.exercise), x, slot) === 'each' }));
  }, [program, workout?.id, defs]);

  // Данные живут только на телефоне: напоминаем о копии раз в две недели
  const backupAt = useLive(() => Math.max(getSetting('backup.lastAt', 0), getSetting('backup.snoozedAt', 0) - 7 * 86400000));
  const needBackup = !open && sessions.length >= 3 && Date.now() - backupAt > 14 * 86400000;

  const start = () => {
    // Выбор вручную действует на одну тренировку
    setPicked(null);
    if (free) {
      thud();
      router.push(`/workout/${beginEmptyWorkout()}`);
      return;
    }
    if (!workout) return;
    thud();
    const id = beginWorkout(workout.id);
    router.push(`/workout/${id}`);
  };

  const whenLabel = free ? 'Без плана' : picked ? 'Выбрана вручную' : nxt?.when === 'missed' ? `Пропущена в этот ${MISSED[nxt.day!]}` : nxt?.when === 'today' || nxt?.when === weekdayOf(now) ? 'Сегодня' : nxt?.when === 'next' ? 'Следующая' : nxt ? `${DAYS_FULL[(WEEKDAYS.indexOf(nxt.when as never) + 1) % 7]}` : '';

  return (
    <Screen
      headerBand
      title={open ? 'Тренировка идёт' : free ? 'Свободная' : workout ? workout.name : 'Pero'}
      subtitle={`${DAYS_FULL[now.getDay()]}, ${now.getDate()} ${MONTHS[now.getMonth()]}`}
      right={<IconBtn name="gear" onPress={() => router.push('/settings')} color={t.id === 'energy' ? t.c.onHeader : t.c.ink} label="Настройки" />}
    >
      {update && (
        <Animated.View entering={FadeInDown.duration(350)}>
          <Card onPress={installUpdate} style={{ borderColor: t.c.accent }}>
            <Row>
              <View style={{ transform: [{ rotate: "180deg" }] }}><Icon name="share" color={t.c.accent} size={22} /></View>
              <View style={{ flex: 1, gap: 2 }}>
                <Txt v="h3">Доступно обновление</Txt>
                <Txt v="small" color={t.c.muted}>Нажми, чтобы скачать и установить. Данные сохранятся.</Txt>
              </View>
            </Row>
          </Card>
        </Animated.View>
      )}
      {open && (
        <Animated.View entering={FadeInDown.duration(350)}>
          <Card onPress={() => router.push(`/workout/${open.id}`)} style={{ backgroundColor: t.c.accent, borderWidth: 0 }}>
            <Row>
              <View style={{ flex: 1, gap: 2 }}>
                <Text style={{ fontFamily: t.f.display, fontSize: 18, color: t.c.onAccent }}>{open.workoutName}</Text>
                <Text style={{ fontFamily: t.f.medium, fontSize: 13.5, color: t.c.onAccent, opacity: 0.85 }}>
                  {openForgotten ? 'Осталась незавершённой' : `Идёт ${clock((Date.now() - open.startedAt) / 1000)}`} · {openRows.filter((r) => r.completedAt && r.kind === 'work').length} из {openRows.filter((r) => r.kind === 'work').length} подходов
                </Text>
              </View>
              <View style={{ backgroundColor: 'rgba(0,0,0,0.15)', borderRadius: 999, padding: 10 }}>
                <Icon name="play" size={22} color={t.c.onAccent} />
              </View>
            </Row>
          </Card>
        </Animated.View>
      )}

      {!program && (
        <Empty icon="list" title="Нет программы" text="Выбери готовую программу или собери свою" action={<Btn title="К программам" onPress={() => router.push('/program')} />} />
      )}

      {program && free && !open && (
        <Animated.View key="free" entering={FadeInDown.duration(300)}>
          <Card pad={16} style={{ gap: 14 }}>
            <View style={{ gap: 2 }}>
              <Txt v="label" color={t.c.accentText}>{whenLabel}</Txt>
              <Txt v="h2">Свободная тренировка</Txt>
              <Txt v="small">Пустая тренировка: упражнения добавляешь по ходу из библиотеки. Подходы попадут в историю и статистику, но очередь тренировок по программе не сдвинется.</Txt>
            </View>
            <Btn title="Начать свободную" icon="play" onPress={start} />
          </Card>
        </Animated.View>
      )}

      {program && workout && !free && !open && (
        <Animated.View entering={FadeInDown.duration(400)}>
          <Card pad={16} style={{ gap: 14 }}>
            <Row>
              <View style={{ flex: 1, gap: 2 }}>
                <Txt v="label" color={t.c.accentText}>{whenLabel}</Txt>
                <Txt v="h2">{workout.name}</Txt>
                <Txt v="small">
                  {workout.exercises.length} {plural(workout.exercises.length, 'упражнение', 'упражнения', 'упражнений')} · ~{estimateMin(workout)} мин
                </Txt>
              </View>
            </Row>
            {phase?.label && (
              <Row gap={8} style={{ backgroundColor: t.c.chip, borderRadius: t.r.md, paddingHorizontal: 12, paddingVertical: 9 }}>
                <Icon name="info" size={16} color={t.c.warm} />
                <Text style={{ flex: 1, fontFamily: t.f.semibold, fontSize: 13, color: t.c.ink }}>
                  Неделя {week}: {phase.label.charAt(0).toLowerCase() + phase.label.slice(1)}{phase.rir !== undefined ? `, запас ${phase.rir}` : ''}
                </Text>
              </Row>
            )}
            <View style={{ gap: 10 }}>
              {workout.exercises.map((x, i) => {
                const d = defs.get(x.exercise);
                const m = variants[i];
                const v = d?.variants?.find((vv) => vv.id === m?.v);
                return (
                  <Row key={`${x.exercise}${i}`} gap={12}>
                    <ExerciseArt def={d} variantId={m?.v ?? null} size={38} />
                    <View style={{ flex: 1 }}>
                      <Txt v="medium" numberOfLines={1}>{d?.name ?? x.exercise}</Txt>
                      <Txt v="small" numberOfLines={1}>{v ? `${v.name} · ` : ''}{x.sets} × {rangeLabel(x.reps)}{m?.each ? ' · по одной' : ''}{x.group ? ` · суперсет ${x.group}` : ''}</Txt>
                    </View>
                  </Row>
                );
              })}
            </View>
            <Btn title="Начать тренировку" icon="play" onPress={start} />
          </Card>
        </Animated.View>
      )}

      {program && !open && (
        <View style={{ gap: 8 }}>
          <Txt v="label">Другая тренировка</Txt>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            {program.program.workouts.map((w) => (
              <Chip key={w.id} label={w.name} on={!free && w.id === wid} onPress={() => setPicked(w.id === nxt?.workoutId ? null : w.id)} />
            ))}
            <Chip label="Свободная" on={free} onPress={() => setPicked(free ? null : FREE)} />
          </View>
        </View>
      )}

      {program && (
        <Animated.View entering={FadeInDown.delay(80).duration(400)}>
          <StreakCard s={computeStreak(sessions.map((x) => x.startedAt), weeklyGoal(program.program))} onPress={() => router.push('/achievements')} />
        </Animated.View>
      )}

      {needBackup && (
        <Card style={{ gap: 12 }}>
          <Row gap={12}>
            <Icon name="share" size={22} color={t.c.warm} />
            <View style={{ flex: 1 }}>
              <Txt v="medium">Пора сохранить копию</Txt>
              <Txt v="small">Тренировки хранятся только здесь. Отправь файл себе в Telegram или на Google Диск.</Txt>
            </View>
          </Row>
          <Row gap={8}>
            <Btn small title="Сохранить бэкап" onPress={() => shareBackup().catch((e) => toast((e as Error).message, 'info'))} style={{ flex: 1 }} />
            <Btn small kind="secondary" title="Через неделю" onPress={() => setSetting('backup.snoozedAt', Date.now())} style={{ flex: 1 }} />
          </Row>
        </Card>
      )}

      {needDeload && (
        <Card style={{ flexDirection: 'row', gap: 12, alignItems: 'center' }}>
          <Icon name="info" size={22} color={t.c.warm} />
          <View style={{ flex: 1 }}>
            <Txt v="medium">Похоже, копится усталость</Txt>
            <Txt v="small">Три тренировки подряд с усталостью 4–5. Подумай о разгрузочной неделе: половина подходов с теми же весами и RIR 3.</Txt>
          </View>
        </Card>
      )}

      {program && (
        <>
          <SectionTitle right={plannedCount ? <Txt v="small">{thisWeekCount} из {plannedCount}</Txt> : undefined}>Эта неделя</SectionTitle>
          <Card>
            <Row gap={6} style={{ justifyContent: 'space-between' }}>
              {WEEKDAYS.map((wd, i) => {
                const d = new Date(monday);
                d.setDate(monday.getDate() + i);
                const done = weekDone.has(dayKey(d.getTime()));
                const isToday = weekdayOf(now) === wd;
                const planned = program.program.schedule.type === 'weekly' ? program.program.schedule.days[wd] : undefined;
                const pw = planned ? program.program.workouts.find((w) => w.id === planned) : undefined;
                return (
                  <Press key={wd} haptic={false} style={{ flex: 1, alignItems: 'center', gap: 6 }}>
                    <Text style={{ fontFamily: isToday ? t.f.bold : t.f.medium, fontSize: 12, color: isToday ? t.c.accentText : t.c.muted }}>{WEEKDAY_RU[wd]}</Text>
                    <View style={{ width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center', backgroundColor: done ? t.c.accent : planned ? t.c.chip : 'transparent', borderWidth: isToday && !done ? 2 : 0, borderColor: t.c.accent }}>
                      {done ? <Icon name="check" size={18} color={t.c.onAccent} strokeWidth={2.6} /> : <Text style={{ fontFamily: t.f.bold, fontSize: 12, color: planned ? t.c.ink : t.c.faint }}>{d.getDate()}</Text>}
                    </View>
                    <Text numberOfLines={1} style={{ fontFamily: t.f.medium, fontSize: 10, color: t.c.muted }}>{pw ? shortName(pw.name) : ' '}</Text>
                  </Press>
                );
              })}
            </Row>
          </Card>
        </>
      )}

      {last && (
        <>
          <SectionTitle>Прошлая тренировка</SectionTitle>
          <Card onPress={() => router.push(`/history/${last.id}`)}>
            <Row>
              <View style={{ flex: 1, gap: 2 }}>
                <Txt v="medium">{last.workoutName}</Txt>
                <Txt v="small">
                  {new Date(last.startedAt).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' })} · {clock(((last.finishedAt ?? last.startedAt) - last.startedAt) / 1000)}
                </Txt>
              </View>
              <Icon name="chevron" size={20} color={t.c.muted} />
            </Row>
          </Card>
        </>
      )}
    </Screen>
  );
}

function shortName(n: string) {
  const m = /^(\S+)\s+(\S)/.exec(n);
  return m ? `${m[1].slice(0, 4)} ${m[2]}` : n.slice(0, 6);
}
