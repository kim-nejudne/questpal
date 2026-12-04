#!/usr/bin/env bash
# Renders every mock to ../mocks/*.png with headless Chromium. Needs network for Google Fonts.
set -euo pipefail
cd "$(dirname "$0")"
OUT=../mocks; mkdir -p "$OUT"
shot() { # file query out width height scale
  chromium --headless=new --disable-gpu --hide-scrollbars --force-device-scale-factor="$6" \
    --window-size="$4,$5" --virtual-time-budget=8000 --screenshot="$OUT/$3" "file://$PWD/$1?$2" >/dev/null 2>&1
  echo "$3"
}
# landing: measure the full page height first
H=$(chromium --headless=new --disable-gpu --window-size=390,844 --virtual-time-budget=8000 \
  --dump-dom "file://$PWD/landing.html?measure" 2>/dev/null | grep -o 'data-h="[0-9]*"' | grep -o '[0-9]*' || echo 1800)
shot landing.html "" landing-phone.png 390 "$H" 2
shot demo-play.html "skin=fantasy&state=default"   demo-play-phone.png 390 844 2
shot demo-play.html "skin=fantasy&state=streaming" demo-play-phone-streaming.png 390 844 2
shot demo-play.html "skin=fantasy&state=roll"      demo-play-phone-roll.png 390 844 2
shot demo-play.html "skin=fantasy&state=panel"     demo-play-phone-panel.png 390 844 2
shot demo-play.html "skin=pirates&state=default"   demo-play-phone-pirates.png 390 844 2
shot demo-play.html "skin=pirates&state=roll"      demo-play-phone-roll-pirates.png 390 844 2
shot table.html "skin=fantasy&state=explore" table-tv.png 1920 1080 1
shot table.html "skin=fantasy&state=combat"  table-tv-combat.png 1920 1080 1
shot seat.html "skin=fantasy&state=explore" seat-phone.png 390 844 2
shot seat.html "skin=fantasy&state=locked"  seat-phone-locked.png 390 844 2
shot seat.html "skin=fantasy&state=explore" seat-tablet.png 820 1180 2
