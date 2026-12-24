#!/usr/bin/env bash
# android-emulator-runner executes every script line in a separate shell.
# Keep Gradle's exit status and diagnostic collection in this one process.
set -eu
diagnostics=app/build/ci-android-diagnostics
mkdir -p "$diagnostics"
status=0
./gradlew --no-daemon --stacktrace connectedDebugAndroidTest || status=$?
adb logcat -d -v threadtime > "$diagnostics/logcat.txt" || true
adb shell dumpsys activity activities > "$diagnostics/activities.txt" || true
adb shell dumpsys window windows > "$diagnostics/windows.txt" || true
exit "$status"
