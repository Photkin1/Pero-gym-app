#!/usr/bin/env bash
# Автотест таймера отдыха на эмуляторе Android (запускается из .github/workflows/timer-test.yml).
# Сценарии: обычный отдых в свёрнутом приложении, +15, −15, «Стоп».
# Проверяет: уведомление с отсчётом, звонок ровно в конце (точный будильник), переход на «+».
# Скриншоты и логи — в папке shots/ (артефакт CI).
set -u
PKG=app.pero.gym
mkdir -p shots
fail=0
check() { if eval "$2"; then echo "PASS: $1"; else echo "FAIL: $1"; fail=1; fi; }
link() { adb shell am start -a android.intent.action.VIEW -d "\"pero://dev-rest?$1\"" $PKG >/dev/null; }
logs() { adb logcat -d -s PeroRestTimer:* ReactNativeJS:* AndroidRuntime:E > "shots/log-$1.txt"; cat "shots/log-$1.txt"; }
# Ждать до момента T0 + n секунд
until_t() { local now; now=$(date +%s.%N); local w; w=$(echo "$1 + $2 - $now" | bc); if [ "$(echo "$w > 0" | bc)" = 1 ]; then sleep "$w"; fi; }
# Текст элементов на экране (uiautomator): так проверяем, что реально видно в шторке
ui() { adb shell uiautomator dump /data/local/tmp/ui.xml >/dev/null 2>&1 || true; adb shell cat /data/local/tmp/ui.xml > "shots/$1.xml" 2>/dev/null || true; }
tap_attr() { local b; b=$(grep -o "$2[^>]*bounds=\"\[[0-9]*,[0-9]*\]\[[0-9]*,[0-9]*\]\"" "shots/$1.xml" | tail -1 | grep -o '\[[0-9]*,[0-9]*\]\[[0-9]*,[0-9]*\]' | tr -d '[]' | tr ',' ' '); [ -z "$b" ] && return 1; set -- $b; adb shell input tap $(( ($1 + $3) / 2 )) $(( ($2 + $4) / 2 )); }
tap_text() { local b; b=$(grep -o "text=\"$2\"[^>]*bounds=\"\[[0-9]*,[0-9]*\]\[[0-9]*,[0-9]*\]\"" "shots/$1.xml" | head -1 | grep -o '\[[0-9]*,[0-9]*\]\[[0-9]*,[0-9]*\]' | tr -d '[]' | tr ',' ' '); [ -z "$b" ] && return 1; set -- $b; adb shell input tap $(( ($1 + $3) / 2 )) $(( ($2 + $4) / 2 )); }
# Координаты экрана в масштабе 320×640 (как на скриншотах в логе). uiautomator тут не годится:
# тикающий хронометр не даёт ему дождаться «тишины» на экране.
read W H < <(adb shell wm size | grep -o '[0-9]*x[0-9]*' | tail -1 | tr 'x' ' ')
tap_rel() { adb shell input tap $(( $1 * W / 320 )) $(( $2 * H / 640 )); }
late_of() { grep -o 'late by [0-9-]* ms' "shots/log-$1.txt" | head -1 | grep -o '[0-9-]*'; }

adb install -r app.apk
adb shell pm grant $PKG android.permission.POST_NOTIFICATIONS
adb shell settings put system screen_off_timeout 600000
adb shell locksettings set-disabled false || true

# Первый запуск: база, заставка
adb shell monkey -p $PKG -c android.intent.category.LAUNCHER 1 >/dev/null
sleep 15
adb exec-out screencap -p > shots/00-first-launch.png

# ── A. Отдых 15 с, приложение свёрнуто ──
adb logcat -c
T0=$(date +%s.%N)
link "s=15"
sleep 4
adb exec-out screencap -p > shots/A1-app-rest-running.png
adb shell input keyevent KEYCODE_HOME
sleep 1
adb shell cmd statusbar expand-notifications
sleep 2
adb exec-out screencap -p > shots/A2-shade-countdown.png
adb shell dumpsys notification --noredact > shots/A-notification-countdown.txt
until_t "$T0" 16.5
adb shell dumpsys audio > shots/A-audio-during-chime.txt
adb exec-out screencap -p > shots/A3-shade-overtime.png
# кнопки видны только в развёрнутом уведомлении
tap_rel 275 418; sleep 1; adb exec-out screencap -p > shots/A3x-shade-expanded.png
until_t "$T0" 21
adb exec-out screencap -p > shots/A4-shade-overtime-later.png
adb shell dumpsys notification --noredact > shots/A-notification-overtime.txt
adb shell cmd statusbar collapse
adb shell input keyevent KEYCODE_SLEEP
sleep 2
adb shell input keyevent KEYCODE_WAKEUP
sleep 2
adb exec-out screencap -p > shots/A5-lockscreen.png
adb shell input keyevent KEYCODE_MENU
adb shell wm dismiss-keyguard || true
sleep 1
logs A
LATE=$(late_of A)
echo "A: опоздание звонка ${LATE:-?} мс"
check "A: уведомление с отсчётом" "grep -q 'notify overtime=false' shots/log-A.txt"
check "A: точный будильник" "grep -q 'alarm scheduled exact=true' shots/log-A.txt"
check "A: звонок не позже 1 с после конца" "[ -n \"$LATE\" ] && [ \"$LATE\" -ge -100 ] && [ \"$LATE\" -lt 1000 ]"
check "A: звук начал играть" "grep -q 'chime started' shots/log-A.txt"
check "A: звук закончился" "grep -q 'chime done' shots/log-A.txt"
check "A: шторка переключилась на «+»" "grep -q 'notify overtime=true' shots/log-A.txt"
check "A: звук шёл как будильник" "grep -qi 'USAGE_ALARM' shots/A-audio-during-chime.txt"
check "A: уведомление висит после конца" "grep -q 'id=4208' shots/A-notification-overtime.txt"
link "stop=1"; sleep 2

# ── B. Отдых 10 с, на 3-й секунде «+15» → звонок на 25-й ──
adb logcat -c
T0=$(date +%s.%N)
link "s=10"
until_t "$T0" 3
link "add=15"
until_t "$T0" 5
adb shell cmd statusbar expand-notifications
sleep 1
adb exec-out screencap -p > shots/B1-shade-after-plus15.png
adb shell cmd statusbar collapse
until_t "$T0" 12
check "B: на 12-й секунде ещё не звенело (старое время отменено)" "! adb logcat -d -s PeroRestTimer:* | grep -q 'alarm fired'"
until_t "$T0" 27
logs B
LATE=$(late_of B)
echo "B: опоздание звонка ${LATE:-?} мс"
check "B: будильник переставлен" "[ \$(grep -c 'alarm scheduled' shots/log-B.txt) -ge 2 ]"
check "B: звонок по новому времени, не позже 1 с" "[ -n \"$LATE\" ] && [ \"$LATE\" -ge -100 ] && [ \"$LATE\" -lt 1000 ]"
check "B: звонок один раз" "[ \$(grep -c 'alarm fired' shots/log-B.txt) -eq 1 ]"
link "stop=1"; sleep 2

# ── C. Отдых 30 с, на 2-й секунде «−15» → звонок на 15-й ──
adb logcat -c
T0=$(date +%s.%N)
link "s=30"
until_t "$T0" 2
link "add=-15"
until_t "$T0" 17
logs C
LATE=$(late_of C)
echo "C: опоздание звонка ${LATE:-?} мс"
check "C: звонок по сокращённому времени (~15 с), не позже 1 с" "[ -n \"$LATE\" ] && [ \"$LATE\" -ge -100 ] && [ \"$LATE\" -lt 1000 ]"
adb exec-out screencap -p > shots/C1-app-after-minus15.png
link "stop=1"; sleep 2

# ── D. «Стоп» до конца → не звенит, уведомление пропадает ──
adb logcat -c
T0=$(date +%s.%N)
link "s=6"
until_t "$T0" 2
link "stop=1"
until_t "$T0" 9
logs D
adb shell dumpsys notification --noredact > shots/D-notification-after-stop.txt
check "D: после «Стоп» не звенело" "! grep -q 'alarm fired' shots/log-D.txt"
check "D: уведомление убрано" "! grep -q 'id=420[78]' shots/D-notification-after-stop.txt"

# ── E. «Стоп» в уведомлении при свёрнутом приложении ──
adb logcat -c
T0=$(date +%s.%N)
link "s=20"
sleep 3
adb shell input keyevent KEYCODE_HOME
sleep 1
adb shell cmd statusbar expand-notifications
sleep 2
adb exec-out screencap -p > shots/E1-shade-with-stop.png
tap_rel 232 418   # «Стоп» в свёрнутом уведомлении (координаты под этот эмулятор)
sleep 1; adb exec-out screencap -p > shots/E1y-after-tap.png
sleep 2
adb shell cmd statusbar collapse
until_t "$T0" 23
logs E
adb shell dumpsys notification --noredact > shots/E-notification-after-stop.txt
check "E: нажатие «Стоп» в уведомлении дошло" "grep -q 'stop pressed' shots/log-E.txt"
check "E: после «Стоп» из уведомления не звенело" "! grep -q 'alarm fired' shots/log-E.txt"
check "E: уведомление убрано" "! grep -q 'id=420[78]' shots/E-notification-after-stop.txt"
adb shell monkey -p $PKG -c android.intent.category.LAUNCHER 1 >/dev/null
sleep 3
adb exec-out screencap -p > shots/E2-app-after-stop.png

# ── F. Звонит поверх другого экрана: уведомление держится сверху, «Стоп» выключает ──
adb shell input keyevent KEYCODE_HOME; sleep 1
adb logcat -c
T0=$(date +%s.%N)
link "s=8"
sleep 3
adb shell input keyevent KEYCODE_HOME
until_t "$T0" 10
adb exec-out screencap -p > shots/F1-heads-up.png
until_t "$T0" 24
adb exec-out screencap -p > shots/F2-heads-up-still.png
adb shell dumpsys notification --noredact > shots/F-notification.txt
adb shell dumpsys activity service com.android.systemui > shots/F-systemui.txt 2>&1 || true
check "F: звонящее уведомление в канале rest-ring" "grep -q 'id=4208' shots/F-notification.txt"
check "F: держится сверху спустя 15 с" "grep -iA25 'HeadsUpManager' shots/F-systemui.txt | grep -q '4208'"
link "stop=1"; sleep 2
# «Стоп» во время звонка
adb logcat -c
T0=$(date +%s.%N)
link "s=6"
sleep 3
adb shell input keyevent KEYCODE_HOME
until_t "$T0" 8
tap_rel 216 72   # «Стоп» во всплывшем уведомлении (координаты под этот эмулятор)
sleep 1.5
adb exec-out screencap -p > shots/F3-after-stop.png
until_t "$T0" 14   # звонок сам закончился бы на 11-й секунде
logs F
adb shell dumpsys notification --noredact > shots/F-notification-after-stop.txt
check "F: «Стоп» во всплывшем уведомлении дошёл" "grep -q 'stop pressed' shots/log-F.txt"
check "F: звук оборвался" "! grep -q 'chime done' shots/log-F.txt"
check "F: уведомление убрано" "! grep -q 'id=420[78]' shots/F-notification-after-stop.txt"

adb logcat -d > shots/logcat-full.txt
check "приложение не падало" "! grep -q 'FATAL EXCEPTION' shots/logcat-full.txt"
exit $fail
