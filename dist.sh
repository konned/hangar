#!/bin/sh
# Build a zip of Hangar to copy to another Mac (Apple Silicon).
# The app is signed ad hoc (no Apple Developer ID), so macOS on the other Mac blocks the first launch:
# see "Instalacja na innym Macu" in README.md.
set -e
cd "$(dirname "$0")"
NAME="Hangar"
VERSION=$(node -p "require('./package.json').version")
OUT="dist/$NAME-$VERSION-mac-arm64.zip"

echo "→ Buduję…"
npx electron-builder --mac --dir >/dev/null
codesign --force --deep -s - "dist/mac-arm64/$NAME.app" 2>/dev/null

echo "→ Pakuję…"
rm -f "$OUT"
ditto -c -k --sequesterRsrc --keepParent "dist/mac-arm64/$NAME.app" "$OUT"
echo "✓ $(pwd)/$OUT ($(du -h "$OUT" | cut -f1 | tr -d ' '))"
