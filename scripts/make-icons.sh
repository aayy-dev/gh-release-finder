#!/usr/bin/env bash
# Regenerates every icon from one drawing (needs ImageMagick 7: `magick`).
#   extension/images/icon-*.png   toolbar and extension icons; icon-128 follows
#                                 Chrome's 96px-art-plus-16px-padding guideline
#   store/chrome/icon-128.png     Chrome Web Store icon
#   safari/.../AppIcon.appiconset macOS app icon on Apple's 824px-in-1024px grid
#   safari/.../Resources/Icon.png icon shown in the macOS app's window
set -euo pipefail
cd "$(dirname "$0")/.."

# No timestamp chunks, so regenerating unchanged icons leaves the files unchanged.
export MAGICK_STRIP="-define png:exclude-chunks=date,time"

app_dir="safari/Release Finder for GitHub/Release Finder for GitHub"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

# The icon body (rounded square, magnifier, download arrow) filling 1024x1024.
magick -size 1024x1024 xc:none \
  -fill '#0f172a' -stroke '#334155' -strokewidth 26 -draw 'roundrectangle 13,13 1011,1011 213,213' \
  -fill none -stroke '#3b82f6' -strokewidth 85 -draw 'circle 435,435 435,200' \
  -strokewidth 102 -draw 'stroke-linecap round line 606,606 840,840' \
  -stroke '#f8fafc' -strokewidth 55 -draw 'stroke-linecap round line 435,307 435,520' \
  -draw 'stroke-linecap round stroke-linejoin round polyline 350,446 435,531 520,446' \
  "$tmp/body.png"

# Icon at `size` with the body scaled to `art` pixels, centred on a transparent canvas.
padded() { magick "$tmp/body.png" $MAGICK_STRIP -resize "${2}x${2}" -background none -gravity center -extent "${1}x${1}" "$3"; }

for size in 16 32 48 64 96 256 512; do
  padded "$size" "$size" "extension/images/icon-$size.png"
done
padded 128 96 extension/images/icon-128.png
mkdir -p store/chrome
cp extension/images/icon-128.png store/chrome/icon-128.png
padded 256 256 "$app_dir/Resources/Icon.png"

# macOS: 824px body with a soft drop shadow on a 1024px canvas.
magick "$tmp/body.png" -resize 824x824 "$tmp/mac-body.png"
magick "$tmp/mac-body.png" \( +clone -background black -shadow 35x12+0+10 \) +swap \
  -background none -layers merge +repage -gravity center -extent 1024x1024 "$tmp/mac-1024.png"
for size in 16 32 128 256 512; do
  magick "$tmp/mac-1024.png" $MAGICK_STRIP -resize "${size}x${size}" "$app_dir/Assets.xcassets/AppIcon.appiconset/mac-icon-${size}@1x.png"
  magick "$tmp/mac-1024.png" $MAGICK_STRIP -resize "$((size * 2))x$((size * 2))" "$app_dir/Assets.xcassets/AppIcon.appiconset/mac-icon-${size}@2x.png"
done
echo "Icons written."
