#!/bin/sh
# Render the filtered SVG art to WebP. Browsers re-run SVG filters on every repaint,
# and with hundreds of coins on screen that made scrolling crawl.
# Needs rsvg-convert (librsvg) and magick (ImageMagick).
set -e
cd "$(dirname "$0")/.."
for f in coin-g coin-s coin-c; do rsvg-convert -w 64 "art/$f.svg" | magick - -define webp:lossless=true "img/$f.webp"; done
for f in btn btn-hover btn-off; do rsvg-convert -z 4 "art/$f.svg" | magick - -define webp:lossless=true "img/$f.webp"; done
