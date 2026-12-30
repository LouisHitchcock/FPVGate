#!/usr/bin/env bash
# Host build for the FPVGate LCD simulator (tools/lcd_sim).
#
# Compiles the real lib/LCD_UI/fpv_lcd_ui.cpp + the real LVGL 8.4 from the
# PlatformIO libdeps directory for the host with small stubs and links
# build/lcdsim. The real CST820.cpp / QMI8658.cpp / src/main.cpp are never
# compiled.
#
# Env overrides:
#   LCD_UI_DIR   default: <repo>/lib/LCD_UI
#                (point at a snapshot, e.g. /tmp/lcdsim_snap/LCD_UI, while
#                 lib/LCD_UI/fpv_lcd_ui.{h,cpp} is being rewritten)
#   LVGL_DIR     default: <repo>/.pio/libdeps/WaveshareESP32S3LCD2/lvgl
#   CC, CXX, AR, JOBS
#   LCDSIM_REBUILD_LVGL=1   force rebuilding build/liblvgl_sim.a
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
LCD_UI_DIR="${LCD_UI_DIR:-$ROOT/lib/LCD_UI}"
LVGL_DIR="${LVGL_DIR:-$ROOT/.pio/libdeps/WaveshareESP32S3LCD2/lvgl}"

BUILD_DIR="$HERE/build"
OUT_DIR="$BUILD_DIR/out"
LVGL_OBJ_DIR="$BUILD_DIR/lvgl_obj"
LVGL_ARCHIVE="$BUILD_DIR/liblvgl_sim.a"
LVGL_STAMP="$BUILD_DIR/.lvgl_stamp"
LVGL_HELPER="$BUILD_DIR/lvgl_cc_helper.sh"
OUT_BIN="$BUILD_DIR/lcdsim"

CC="${CC:-gcc}"
CXX="${CXX:-g++}"
AR="${AR:-ar}"
JOBS="${JOBS:-$(nproc 2>/dev/null || echo 4)}"

die() { echo "lcd_sim: error: $*" >&2; exit 1; }

[ -f "$LCD_UI_DIR/fpv_lcd_ui.cpp" ] || die "LCD_UI_DIR does not look like lib/LCD_UI: $LCD_UI_DIR"
[ -f "$LCD_UI_DIR/fpv_lcd_ui.h" ] || die "missing $LCD_UI_DIR/fpv_lcd_ui.h"
[ -f "$LCD_UI_DIR/CST820.h" ] || die "missing $LCD_UI_DIR/CST820.h"
[ -f "$LCD_UI_DIR/lv_conf.h" ] || die "missing $LCD_UI_DIR/lv_conf.h"
[ -f "$LVGL_DIR/lvgl.h" ] || die "LVGL not found at $LVGL_DIR (run a PlatformIO build once or set LVGL_DIR)"

mkdir -p "$BUILD_DIR" "$OUT_DIR"

# --- LVGL static library (cached) -------------------------------------------
# Rebuilt when the archive is missing, build.sh or lv_conf.h is newer, the
# LVGL dir / flags / lv_conf contents changed, or LCDSIM_REBUILD_LVGL=1.

lvconf_md5="$(md5sum "$LCD_UI_DIR/lv_conf.h" | awk '{print $1}')"
LVGL_STAMP_VALUE="lv_conf_md5=$lvconf_md5
lvgl_dir=$LVGL_DIR
cflags=-g -O1 -std=gnu11 -Wno-unused-function -DLV_CONF_INCLUDE_SIMPLE"

need_lvgl=0
if [ "${LCDSIM_REBUILD_LVGL:-0}" = "1" ] || [ ! -f "$LVGL_ARCHIVE" ]; then
    need_lvgl=1
elif [ ! -f "$LVGL_STAMP" ] || [ "$(cat "$LVGL_STAMP")" != "$LVGL_STAMP_VALUE" ]; then
    need_lvgl=1
elif [ "$HERE/build.sh" -nt "$LVGL_ARCHIVE" ] || [ "$LCD_UI_DIR/lv_conf.h" -nt "$LVGL_ARCHIVE" ]; then
    need_lvgl=1
fi

if [ "$need_lvgl" = "1" ]; then
    echo "lcd_sim: compiling LVGL from $LVGL_DIR (jobs=$JOBS)..."
    rm -rf "$LVGL_OBJ_DIR"
    mkdir -p "$LVGL_OBJ_DIR"

    # Per-file compiler helper used by xargs -P (keeps parallel compiles fast
    # and avoids huge argv lists).
    cat > "$LVGL_HELPER" <<EOF
#!/usr/bin/env bash
set -euo pipefail
src="\$1"
rel="\${src#$LVGL_DIR/src/}"
obj="$LVGL_OBJ_DIR/\${rel//\//_}.o"
exec "$CC" -g -O1 -std=gnu11 -Wno-unused-function -DLV_CONF_INCLUDE_SIMPLE -I"$LCD_UI_DIR" -I"$HERE/stubs" -c "\$src" -o "\$obj"
EOF
    chmod +x "$LVGL_HELPER"

    find "$LVGL_DIR/src" -name '*.c' -print0 | LC_ALL=C sort -z | xargs -0 -P "$JOBS" -n 1 "$LVGL_HELPER"

    rm -f "$LVGL_ARCHIVE"
    "$AR" rcs "$LVGL_ARCHIVE" "$LVGL_OBJ_DIR"/*.o
    printf '%s\n' "$LVGL_STAMP_VALUE" > "$LVGL_STAMP"
    echo "lcd_sim: cached $(basename "$LVGL_ARCHIVE")"
else
    echo "lcd_sim: using cached $(basename "$LVGL_ARCHIVE")"
fi

# --- UI + simulator ---------------------------------------------------------
# -I$LCD_UI_DIR comes first so "CST820.h" resolves to the real header next to
# fpv_lcd_ui.h (quoted includes check that directory first anyway); the stub
# headers that shadow repo headers (config.h, buzzer.h, qmi8658.h, Arduino.h,
# Arduino_GFX_Library.h, Wire.h, freertos/*) live in stubs/.

CXXFLAGS=(
    -g -O1 -std=c++17
    -DBOARD_ESP32_S3_TOUCH=1
    -DWAVESHARE_ESP32S3_LCD2=1
    -DENABLE_LCD_UI=1
    -DLV_CONF_INCLUDE_SIMPLE
    -I"$LCD_UI_DIR"
    -I"$HERE/stubs"
    -I"$LVGL_DIR"
)

CXX_SRCS=(
    "$LCD_UI_DIR/fpv_lcd_ui.cpp"
    "$HERE/sim_main.cpp"
    "$HERE/stubs/sim_platform.cpp"
    "$HERE/stubs/CST820_sim.cpp"
)

echo "lcd_sim: compiling UI + simulator (LCD_UI_DIR=$LCD_UI_DIR)"
"$CXX" "${CXXFLAGS[@]}" "${CXX_SRCS[@]}" -o "$OUT_BIN" "$LVGL_ARCHIVE" -lm

echo "lcd_sim: built $OUT_BIN"
echo "lcd_sim: e.g. tools/lcd_sim/build/lcdsim tools/lcd_sim/scripts/smoke.txt"
