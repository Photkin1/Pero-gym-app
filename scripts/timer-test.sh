#!/usr/bin/env bash
# Автотест таймера отдыха на эмуляторе Android (запускается из .github/workflows/timer-test.yml).
# Проверяет: уведомление с отсчётом, звонок ровно в конце (даже когда приложение свернуто),
# переход на счёт «+». Скриншоты и логи — в папке shots/ (артефакт CI).
set -u
PKG=app.pero.gym
REST=15
mkdir -p shots
fail=0
check() { if eval "$2"; then echo "PASS: $1"; else echo "FAIL: $1"; fail=1; fi; }

adb install -r app.apk
adb shell pm grant $PKG android.permission.POST_NOTIFICATIONS
adb shell settings put system screen_off_timeout 600000
adb shell locksettings set-disabled false || true
adb logcat -c

# Первый запуск: база, заставка
adb shell monkey -p $PKG -c android.intent.category.LAUNCHER 1 >/dev/null
sleep 15
adb exec-out screencap -p > shots/00-first-launch.png

# Отдых на 15 секунд
T0=$(date +%s)
adb shell am start -a android.intent.action.VIEW -d "pero://dev-rest?s=$REST" $PKG
sleep 4
adb exec-out screencap -p > shots/01-app-rest-running.png

# Сворачиваем приложение: звонок и «+» должны прийти без него
adb shell input keyevent KEYCODE_HOME
sleep 1
adb shell cmd statusbar expand-notifications
sleep 2
adb exec-out screencap -p > shots/02-shade-countdown.png
adb shell dumpsys notification --noredact > shots/notification-countdown.txt

# Ждём конца отдыха + 1,5 с: звонок должен играть
now=$(date +%s); w=$(( T0 + REST + 1 - now )); [ $w -gt 0 ] && sleep $w; sleep 0.5
adb shell dumpsys audio > shots/audio-during-chime.txt
adb exec-out screencap -p > shots/03-shade-overtime.png
sleep 4
adb exec-out screencap -p > shots/04-shade-overtime-later.png
adb shell dumpsys notification --noredact > shots/notification-overtime.txt

# Экран блокировки
adb shell cmd statusbar collapse
adb shell input keyevent KEYCODE_SLEEP
sleep 2
adb shell input keyevent KEYCODE_WAKEUP
sleep 2
adb exec-out screencap -p > shots/05-lockscreen.png

sleep 3
adb logcat -d > shots/logcat-full.txt
grep -E "PeroRestTimer|ReactNativeJS|AndroidRuntime" shots/logcat-full.txt > shots/logcat.txt || true
cat shots/logcat.txt | grep -v "^$" | tail -60

check "уведомление показано с отсчётом" "grep -q 'notify overtime=false' shots/logcat.txt"
check "точный будильник поставлен" "grep -q 'alarm scheduled exact=true' shots/logcat.txt"
check "будильник сработал" "grep -q 'alarm fired' shots/logcat.txt"
LATE=$(grep -o 'late by [0-9-]* ms' shots/logcat.txt | head -1 | grep -o '[0-9-]*')
echo "Опоздание звонка: ${LATE:-?} мс"
check "звонок не позже 1 с после конца" "[ -n \"$LATE\" ] && [ \"$LATE\" -lt 1000 ]"
check "звук начал играть" "grep -q 'chime started' shots/logcat.txt"
check "звук закончился (~5 с)" "grep -q 'chime done' shots/logcat.txt"
check "уведомление переключилось на «+»" "grep -q 'notify overtime=true' shots/logcat.txt"
check "звук шёл как будильник во время проверки" "grep -qi 'usage=USAGE_ALARM' shots/audio-during-chime.txt"
check "уведомление 4207 висит после конца" "grep -q 'id=4207' shots/notification-overtime.txt"
check "приложение не падало" "! grep -q 'FATAL EXCEPTION' shots/logcat-full.txt"
exit $fail
