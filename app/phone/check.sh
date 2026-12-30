#!/usr/bin/env bash
# Installs Staneal.apk on the connected (virtual) phone, opens it, and signs in as a sample patient by tapping the screen.
set -u
adb install Staneal.apk || exit 1
adb logcat -c
# A slow virtual phone sometimes says that its own home screen is not responding, on top of the app.
adb shell settings put global hide_error_dialogs 1
adb shell am force-stop com.google.android.apps.nexuslauncher
adb shell am start -W -n in.staneal.tryout/.MainActivity
screen() { adb shell uiautomator dump /sdcard/ui.xml >/dev/null 2>&1; adb shell cat /sdcard/ui.xml; }
wait_for() { for _ in $(seq 1 30); do screen > ui.xml; grep -q "$1" ui.xml && return 0; if grep -q "isn't responding" ui.xml; then adb shell input keyevent KEYCODE_BACK; adb shell am start -n in.staneal.tryout/.MainActivity >/dev/null; fi; sleep 2; done; echo "::error title=Not on screen::$1"; grep -o 'text="[^"]*"' ui.xml | sort -u | head -40; adb logcat -d | grep -iE "Capacitor|chromium|AndroidRuntime" | tail -60; adb exec-out screencap -p > failed.png; exit 1; }
tap() { wait_for "$1"; read -r x y < <(python3 - "$1" <<'PY'
import re, sys
for node in re.findall(r'<node [^>]*>', open('ui.xml', encoding='utf8').read()):
    if re.search(sys.argv[1], node):
        a, b, c, d = map(int, re.search(r'bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"', node).groups())
        print((a + c) // 2, (b + d) // 2); break
PY
); adb shell input tap "$x" "$y"; sleep 1; }
picture() { sleep 2; adb exec-out screencap -p > "$1.png"; echo "PICTURE $1 $(convert "$1.png" -resize 360x -quality 60 jpg:- 2>/dev/null | base64 -w0)"; }
wait_for 'Continue with mobile number'; picture 1-welcome
tap 'Try it with sample people'; tap 'Patient A, the mother'
wait_for 'How are you feeling today'; picture 2-home
# It remembers who is signed in after being closed.
adb shell am force-stop in.staneal.tryout; adb shell am start -W -n in.staneal.tryout/.MainActivity
wait_for 'How are you feeling today'; picture 3-reopened
echo "::notice title=Opened on a virtual phone::Signed in as a sample patient, closed, reopened and still signed in."
