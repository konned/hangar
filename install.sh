#!/bin/sh
# Build Hangar and install it into /Applications without killing running sessions.
# Sessions live in holder processes that run the app's binary, so old bundles are moved aside
# (their files stay valid for running processes) instead of being overwritten in place.
set -e
cd "$(dirname "$0")"
NAME="Hangar"
OLD_NAMES="Solaris - Work Management"   # previous names of the app, replaced by this install
DEST="/Applications/$NAME.app"
STAGE="/Applications/.$NAME.new.app"
TRASH="${TMPDIR:-/tmp}"

echo "→ Buduję…"
npx electron-builder --mac --dir >/dev/null
codesign --force --deep -s - "dist/mac-arm64/$NAME.app" 2>/dev/null

quit_app() {
  if osascript -e "application \"$1\" is running" 2>/dev/null | grep -q true; then
    echo "→ Zamykam „$1” (agenci w tle działają dalej)…"
    osascript -e "tell application \"$1\" to quit"
    while osascript -e "application \"$1\" is running" | grep -q true; do sleep 0.5; done
  fi
}
quit_app "$NAME"
echo "$OLD_NAMES" | while IFS= read -r old; do [ -n "$old" ] && quit_app "$old"; done

echo "→ Instaluję…"
rm -rf "$STAGE"
ditto "dist/mac-arm64/$NAME.app" "$STAGE"
if [ -d "$DEST" ]; then mv "$DEST" "$TRASH/$NAME-old-$(date +%s).app"; fi
echo "$OLD_NAMES" | while IFS= read -r old; do
  if [ -n "$old" ] && [ -d "/Applications/$old.app" ]; then
    echo "→ Usuwam starą wersję „$old”"
    mv "/Applications/$old.app" "$TRASH/$old-old-$(date +%s).app"
  fi
done
mv "$STAGE" "$DEST"
open "$DEST"
echo "✓ Gotowe"
