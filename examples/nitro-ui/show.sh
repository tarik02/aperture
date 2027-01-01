#!/bin/sh
set -eu
if [ $# -lt 2 ] || [ $# -gt 3 ] || { [ $# -eq 3 ] && [ "$3" != --installed ]; }; then
  echo 'usage: pnpm show-session ios|android <device> [--installed]' >&2
  exit 1
fi
case "$1" in
  ios) xcrun simctl list devices booted | grep -Fq "($2)" || { echo 'Boot that simulator first' >&2; exit 1; } ;;
  android) ;;
  *) echo 'Expected ios or android' >&2; exit 1 ;;
esac
encoded=$(node -e '
  const link = process.env.SESSION_LINK;
  if (!/^https?:\/\//u.test(link ?? "")) {
    console.error("Set SESSION_LINK first");
    process.exit(1);
  }
  process.stdout.write(encodeURIComponent(link).replaceAll("\x27", "%27"));
')
unset SESSION_LINK
if [ $# -eq 2 ]; then
  nitro-ui "$1" --device "$2" --release
fi
url="aperture-example://open?link=$encoded"
# Both launchers can echo the URL, including its ticket.
if [ "$1" = ios ]; then
  xcrun simctl openurl "$2" "$url" >/dev/null 2>&1
else
  adb -s "$2" shell am start -W -a android.intent.action.VIEW -d "'$url'" -n dev.aperture.nitroui/.MainActivity >/dev/null 2>&1
fi
