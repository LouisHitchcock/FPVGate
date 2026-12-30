#!/usr/bin/env bash
# Runs the touchscreen, src/main.cpp's own LCD code and the real C5 race
# controller together. Run ../build.sh first (it builds LVGL).
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SIM="$(cd "$HERE/.." && pwd)"
ROOT="$(cd "$SIM/../.." && pwd)"
LVGL_DIR="${LVGL_DIR:-$ROOT/.pio/libdeps/WaveshareESP32S3LCD2/lvgl}"
CXX="${CXX:-g++}"
B="$SIM/build/race"
[ -f "$SIM/build/liblvgl_sim.a" ] || { echo "run tools/lcd_sim/build.sh first" >&2; exit 1; }
mkdir -p "$B"

# Quoted includes look next to the including file first, so everything that must
# see these stubs is copied into one directory.
NATIVE="$ROOT/tests/native/stubs"
cp "$NATIVE"/{ArduinoJson.h,c5link.h,race_rssi_recorder.h,storage.h,trackmanager.h} "$B/"
cp "$ROOT"/lib/C5LINK/c5multipilot.{h,cpp} "$ROOT"/lib/RACECONTROL/c5racecontrol.{h,cpp} \
   "$ROOT/lib/RACECONTROL/c5raceevents.h" "$ROOT/lib/RACEHISTORY/racehistory.h" "$ROOT/lib/LCD_UI/lcd_bands.h" "$B/"
cp "$HERE"/*.h "$HERE/race_test.cpp" "$B/"
cp "$SIM/stubs/Arduino.h" "$B/sim_arduino.h"
cp "$SIM/stubs/config.h" "$B/sim_config.h"
sed 's/^class Config /class RaceConfig /' "$NATIVE/config.h" > "$B/race_config.h"

# Lift the code under test out of the firmware sources.
lift() { # file, first line, line after the last, output
    tr -d '\r' < "$1" | awk -v a="$2" -v z="$3" 'done { next } on && index($0, z) { done = 1; next } index($0, a) { on = 1 } on { print } END { exit !done }' > "$B/$4" ||
        { echo "race test: could not find \"$2\" .. \"$3\" in $1" >&2; exit 1; }
}
lift "$NATIVE/Arduino.h" 'class String ' 'inline void vTaskDelay' string.inc
lift "$ROOT/src/main.cpp" 'using LcdBands::firstLCDChannel;' '#endif' main_helpers.inc
lift "$ROOT/src/main.cpp" 'if (const char* state = c5RaceControl.takeStateEvent())' 'elrsBackpack.service(' main_events.inc
lift "$ROOT/src/main.cpp" '// Feed live RSSI and timing data to LCD UI' '    // Drive non-blocking audio playback' main_lcd.tmp
# Drop the #endif opened before the block and the #ifdef opened at its end.
awk '/^#if/ { d++ } /^#endif/ { if (!d) next; d-- } { print }' "$B/main_lcd.tmp" | sed '$d' > "$B/main_lcd.inc"
lift "$ROOT/lib/WEBSERVER/webserver.cpp" 'bool Webserver::triggerStart()' 'void Webserver::soloRaceSaved' webserver_triggers.inc
lift "$ROOT/lib/WEBSERVER/webserver.h" 'void notifyGateRaceState' 'void recheckWifiMode' notify_race_state.inc
lift "$ROOT/lib/CONFIG/config.cpp" 'const uint16_t freqLookup[][8] = {' '// Get band and channel' freq_table.inc
grep -E '#define C5_M(IN|AX)_MHZ' "$ROOT/lib/CONFIG/config.h" | tr -d '\r' > "$B/c5_limits.inc"

"$CXX" -g -O1 -std=c++17 -DBOARD_ESP32_S3_TOUCH=1 -DWAVESHARE_ESP32S3_LCD2=1 -DENABLE_LCD_UI=1 -DLV_CONF_INCLUDE_SIMPLE \
    -I"$B" -I"$ROOT/lib/LCD_UI" -I"$SIM/stubs" -I"$LVGL_DIR" \
    "$B/race_test.cpp" "$B/c5multipilot.cpp" "$B/c5racecontrol.cpp" "$ROOT/lib/LCD_UI/fpv_lcd_ui.cpp" \
    "$SIM/stubs/sim_platform.cpp" "$SIM/stubs/CST820_sim.cpp" "$SIM/build/liblvgl_sim.a" -lm -o "$B/race_test"
export LCDSIM_FW_LOG="${LCDSIM_FW_LOG:-0}"
pids=()
for part in 0 1 2 3; do "$B/race_test" "$part" & pids+=($!); done
status=0
for pid in "${pids[@]}"; do wait "$pid" || status=1; done
exit $status
