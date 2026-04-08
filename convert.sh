#!/bin/bash
# =============================================================
# Obsidian Graph Animation Converter
# Converts a screen recording (MP4/MKV/AVI) to optimized
# animated WebP + GIF fallback for GitHub README embedding.
# =============================================================
# Usage (inside container):
#   docker exec obsidian-graph convert.sh /recordings/video.mp4 [max_width] [fps]
#
# Usage (standalone with ffmpeg installed):
#   ./convert.sh <input_video> [max_width] [fps]
#
# Parameters:
#   input_video : path to screen recording
#   max_width   : max output width in px (default: 1200)
#   fps         : frames per second (default: 15)
# =============================================================

set -euo pipefail

INPUT="${1:?Usage: convert.sh <input_video> [max_width] [fps]}"
MAX_WIDTH="${2:-1200}"
FPS="${3:-15}"
OUTPUT_DIR="/usr/share/nginx/html"

# Fallback for standalone usage outside container
if [ ! -d "$OUTPUT_DIR" ]; then
  OUTPUT_DIR="$(dirname "$0")/public"
fi

BASENAME=$(basename "${INPUT%.*}")

echo "==> Converting: $INPUT"
echo "    Max width : ${MAX_WIDTH}px"
echo "    FPS       : ${FPS}"
echo "    Output dir: ${OUTPUT_DIR}"
echo ""

# --- Animated WebP (primary - best quality/size ratio) ---
echo "[1/3] Creating animated WebP..."
ffmpeg -y -i "$INPUT" \
  -vf "fps=${FPS},scale='min(${MAX_WIDTH},iw)':-1:flags=lanczos" \
  -vcodec libwebp \
  -lossless 0 \
  -compression_level 6 \
  -quality 80 \
  -loop 0 \
  -preset default \
  -an \
  "${OUTPUT_DIR}/${BASENAME}.webp"

WEBP_SIZE=$(du -h "${OUTPUT_DIR}/${BASENAME}.webp" | cut -f1)
echo "    WebP size: ${WEBP_SIZE}"

# --- GIF fallback (wider compatibility) ---
echo "[2/3] Creating GIF with optimized palette..."
ffmpeg -y -i "$INPUT" \
  -vf "fps=${FPS},scale='min(${MAX_WIDTH},iw)':-1:flags=lanczos,palettegen=stats_mode=diff" \
  "${OUTPUT_DIR}/_palette.png"

ffmpeg -y -i "$INPUT" -i "${OUTPUT_DIR}/_palette.png" \
  -lavfi "fps=${FPS},scale='min(${MAX_WIDTH},iw)':-1:flags=lanczos [x]; [x][1:v] paletteuse=dither=floyd_steinberg" \
  -loop 0 \
  "${OUTPUT_DIR}/${BASENAME}.gif"

rm -f "${OUTPUT_DIR}/_palette.png"

GIF_SIZE=$(du -h "${OUTPUT_DIR}/${BASENAME}.gif" | cut -f1)
echo "    GIF size: ${GIF_SIZE}"

# --- Summary ---
echo ""
echo "[3/3] Done!"
echo "============================================="
echo "  WebP: ${BASENAME}.webp (${WEBP_SIZE})"
echo "  GIF:  ${BASENAME}.gif  (${GIF_SIZE})"
echo "============================================="
echo ""
echo "Embed in GitHub README:"
echo ""
echo "  <img src=\"https://obsidian.uinclis.de/${BASENAME}.webp\" alt=\"Obsidian Graph\" width=\"800\">"
echo ""
echo "GIF fallback:"
echo ""
echo "  <img src=\"https://obsidian.uinclis.de/${BASENAME}.gif\" alt=\"Obsidian Graph\" width=\"800\">"
