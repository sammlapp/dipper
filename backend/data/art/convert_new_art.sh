#!/bin/sh
# Convert newly added illustrations (HEIC/PNG/JPEG) in this folder to <slug>.jpg (<= 600 px, quality 85)
# in place and delete the originals. macOS only (sips). Run from anywhere: backend/data/art/convert_new_art.sh
cd "$(dirname "$0")" || exit 1
for f in *.heic *.HEIC *.png *.PNG *.jpeg *.JPEG; do
  [ -e "$f" ] || continue
  sips -s format jpeg -s formatOptions 85 -Z 600 "$f" --out "${f%.*}.jpg" >/dev/null && rm "$f" && echo "converted $f"
done
rm -f .DS_Store
