# lcd_sim — host LCD simulator for FPVGate

`lcd_sim` compiles the **real** `lib/LCD_UI/fpv_lcd_ui.cpp` and the **real**
LVGL 8.4 from PlatformIO's libdeps for the host, with small stubs for
Arduino / Arduino_GFX / CST820 / QMI8658 / buzzer / FreeRTOS / config. It
renders into the same 240x320 full-screen LVGL buffer the board uses
(`LV_COLOR_16_SWAP=1` RGB565 bytes), drives the real `FpvLcdUI::uiTick()` on a
virtual clock, feeds scripted touch + telemetry, dumps BMP screenshots and
object-tree / hit-test diagnostics, and runs self-checks (`expect`, `waitfor`,
`golden`, `diff`) from script files.

It is a development/debugging tool: **not part of the firmware build or CI**.
It does not touch the ESP32, PlatformIO, or any file outside `tools/lcd_sim/`.
The real `CST820.cpp`, `QMI8658.cpp` and `src/main.cpp` are never compiled.

## Build

Requires WSL/Linux with `gcc`, `g++`, `ar`, `xargs` (Ubuntu 24.04 is what this
was developed on) and an LVGL checkout at
`.pio/libdeps/WaveshareESP32S3LCD2/lvgl` (a PlatformIO build of the
`WaveshareESP32S3LCD2` env fetches it).

```sh
# from the repo root
tools/lcd_sim/build.sh
```

Outputs:

- `tools/lcd_sim/build/lcdsim` — simulator binary
- `tools/lcd_sim/build/liblvgl_sim.a` — cached LVGL static library
- `tools/lcd_sim/build/out/*.bmp` — screenshots, diff/golden images

The LVGL library is compiled once (C sources under `$LVGL_DIR/src`, parallel
`xargs -P`) and reused. It is rebuilt when `build/liblvgl_sim.a` is missing,
when `build.sh` or `$LCD_UI_DIR/lv_conf.h` is newer than the archive, when the
LVGL dir / flags / lv_conf contents change, or with `LCDSIM_REBUILD_LVGL=1`.

Environment overrides:

| Variable | Default | Meaning |
| --- | --- | --- |
| `LCD_UI_DIR` | `<repo>/lib/LCD_UI` | Directory containing `fpv_lcd_ui.{h,cpp}`, `lv_conf.h`, `CST820.h` |
| `LVGL_DIR` | `<repo>/.pio/libdeps/WaveshareESP32S3LCD2/lvgl` | LVGL 8.4 checkout |
| `CC`, `CXX`, `AR`, `JOBS` | `gcc`, `g++`, `ar`, `nproc` | Toolchain / parallelism |
| `LCDSIM_REBUILD_LVGL` | `0` | `1` forces rebuilding `liblvgl_sim.a` |
| `LCDSIM_OUT_DIR` | `<tools/lcd_sim>/build/out` | Where `shot` / `diff` / `.golden.bmp` files go |
| `LCDSIM_GOLDENS_FILE` | `<tools/lcd_sim>/goldens/screens.txt` | Golden hash table (override for testing) |
| `LCDSIM_UPDATE_GOLDENS` | `0` | `1` re-records every `golden` encountered |
| `LCDSIM_FW_LOG` | `1` | `0` silences the firmware `fw| ` stderr log |

`LCD_UI_DIR` defaults to the repo path; point it elsewhere only if you want to
build the simulator against a different copy of the UI sources.

## Run

```sh
# from the repo root
tools/lcd_sim/build/lcdsim tools/lcd_sim/scripts/selfcheck.txt
tools/lcd_sim/build/lcdsim tools/lcd_sim/scripts/goldens.txt
tools/lcd_sim/build/lcdsim --help
```

Multiple script files are run in order in the same simulator process (state
and virtual time carry over). The **last line** of stdout is always:

```
sim: N check(s), M failed
```

`N` counts executed checks (`expect`, `waitfor`, `golden`, `diff`); `M` counts
failed checks plus script errors (unknown commands, bad arguments, missing
script files). Exit code is `1` if `M > 0`, else `0`.

- **stdout**: `bmp:`, `check: PASS/FAIL ...`, `probe:`, `tree:`, `label:`,
  `click:`, `deltas:`, `scroll:`, `time:`, help, and the final `sim:` line.
- **stderr**: firmware `Serial` prints prefixed `fw| `, plus script errors
  (`script:line: ...`). Set `LCDSIM_FW_LOG=0` to silence `fw| ` output.

Script syntax: one command per line, `#` starts a comment, blank lines are
ignored.

### Scripts

| Script | Purpose | Expected |
| --- | --- | --- |
| `scripts/smoke.txt` | Boot → feed values → 4 screenshots → tab swipes | exit 0, no checks |
| `scripts/boot.txt` | Boot overlay on/off, touch blocked then works, START tap | exit 0 |
| `scripts/swipe_tap.txt` | Page swipes, Pilot-tab control taps (`deltas`), swipe-from-START no-click, STOP/deltas | exit 0 |
| `scripts/pilots.txt` | Pilots grid count 3/8, tile labels/meta, custom feeds, taps, selection border px, count→1 fallback | exit 0 |
| `scripts/countdown.txt` | Mode 1 countdown → GO → start request, classic mode 0, STOPPED overlay | exit 0 (~12 s) |
| `scripts/selfcheck.txt` | Full UI self-check (boot, page swipe chain, end stops, diagonal rejection, control-swipe, vertical scroll, slider drag, tile tap/slop/selection, count→1, extstate started/stopped/cleared, countdown start/cancel counters, `Tap to cancel` overlay tap cancels countdown + re-enables START) | exit 0, 224 checks |
| `scripts/goldens.txt` | Golden screens: racing, pilots8, pilots4, pilot, calib, system | exit 0 |
| `scripts/expect_fail.txt` | Deliberately failing checks + unknown command | **exit 1** |

Run everything:

```sh
tools/lcd_sim/build.sh
for s in smoke boot swipe_tap pilots countdown selfcheck goldens expect_fail; do
  echo "== $s"; tools/lcd_sim/build/lcdsim tools/lcd_sim/scripts/$s.txt >/dev/null
  echo "exit=$?"
done
```

## Commands

### Clock / touch / screenshots

| Command | Description |
| --- | --- |
| `wait MS` | Advance the virtual clock by MS ms (5 ms steps; UI ticks each step, data feeds every 100 ms) |
| `down X Y` | Touch down at (X,Y); pumps 10 ms so the press is sampled |
| `move X Y` | Move the active touch; pumps 10 ms |
| `up` | Release touch; pumps 10 ms so the release is sampled |
| `tap X Y [HOLD]` | Down at (X,Y), hold HOLD ms (default 60), release, pump 40 ms settle |
| `swipe X1 Y1 X2 Y2 [STEPS] [MS]` | Drag in STEPS moves (default 8) over MS ms (default 200); pumps 60 ms after release |
| `shot NAME` | Pump 20 ms, capture framebuffer to `build/out/NAME.bmp`; prints size stats + FNV-1a32 hash of the raw buffer |
| `grid on\|off` | 20 px coordinate overlay (green lines, cyan every 100 px), applied to the RGB copy at shot time only |

### Telemetry feed (what `src/main.cpp` writes on core 1)

| Command | Description |
| --- | --- |
| `boot` | Call `setBootComplete()` (next UI tick dismisses the boot overlay) |
| `rssi V` | Feed RSSI 0..255 |
| `race on\|off` | Feed race state: `on` feeds the timing values, `off` feeds zeroed timers |
| `timing RACE CURRENT FASTEST BEST3` | Set race / current lap / fastest lap / best-3 timings in ms (fed when race is on) |
| `thr ENTER EXIT` | Feed enter / exit RSSI thresholds 0..255 |
| `band SYS BAND CH FREQ` | Feed system/band/channel indices (0..255) and frequency MHz (0..65535) |
| `batt TENTHS` | Feed battery voltage in tenths of a volt (42 = 4.2 V); `0` = do not feed battery at all (UI keeps `---`) |
| `wifi on\|off` | Feed WiFi status-bar indicator |
| `cd 0\|1` | Feed countdown style: 0 = classic "Less than 5", 1 = visible 10..1..GO |

Feed commands call `simFeed()` and pump 10 ms so their effect is visible to
the next dump/shot without an explicit `wait` (the 100 ms periodic feed still
runs as well).

### Pilot grid feed (`updatePilotGrid`)

| Command | Description |
| --- | --- |
| `pilots N` | Grid count 1..8 (default 1). Pilots page is skipped in the swipe chain when count ≤ 1; count dropping to 1 while on the page returns to Racing |
| `sel N` | Selected seat 0..7 (fed as `updatePilotGrid(..., selected)`; `expect sel N` reads `selectedPilot()`) |
| `prssi SEAT V` | Seat RSSI 0..255 |
| `plaps SEAT L` | Seat lap count 0..65535 |
| `pmhz SEAT MHZ` | Seat frequency 0..65535 (meta label shows `L<laps> <mhz>`, or `L<laps>` when 0) |
| `pname SEAT TEXT...` | Seat name (joined words, max 20 chars, UI shows 12); `pname SEAT -` resets to empty → `P<n>` |

Defaults per seat (`i` = 0..7): RSSI `210 - 20*i` (210,190,...,70), laps
`3 - (i % 4)` (3,2,1,0,3,2,1,0), MHz `5658 + 37*i` (5658,5695,...,5917),
name empty → UI displays `P<n>`. Default state is `pilots 1`, `sel 0`.
Overrides persist across `pilots N` changes. `simFeed()` sends the whole grid
every tick with `selected = sim sel`; the pilot-select callback records the
tap and updates `sim sel`, so a tapped selection sticks.

### Overlays / lap list

| Command | Description |
| --- | --- |
| `countdown [trigger 0\|1]` | Request countdown overlay (`requestCountdown`); trigger defaults to 1 (auto-start race on GO; 0 = visual only) |
| `finish` | Request STOPPED overlay (`requestShowFinish`; auto-hides after 2 s) |
| `extstate started\|stopped\|cleared` | External race state (`notifyRaceStarted()` / `notifyRaceStopped()` / `notifyRaceCleared()`) + pump 10 ms so `uiTick()` applies it: started stops countdown/finish, hides START RACE, shows STOP; stopped shows the STOPPED overlay, shows START RACE, hides STOP; cleared removes overlays, shows START RACE, hides STOP |
| `lap [add] MS` | Add a lap time in ms (`addLap`; both `lap add 12345` and `lap 12345` work) |
| `clearlaps` | Clear lap display |

### Self-checks

| Command | Description |
| --- | --- |
| `expect <cond> ...` | Pump 20 ms, evaluate one condition (below), print `check: PASS/FAIL`, count it |
| `waitfor MS <cond> ...` | Pump in 10 ms steps (up to MS) until the condition holds; one check; timeout fails. Optional `expect` keyword before `<cond>` |
| `golden NAME [record]` | Compare current frame's FNV-1a64 (of RGB888) with `goldens/screens.txt`; missing records; mismatch fails + writes `build/out/NAME.golden.bmp`; `record` or `LCDSIM_UPDATE_GOLDENS=1` re-records |
| `diff NAME [MAXPX]` | Compare current frame with `build/out/NAME.bmp`; write `build/out/NAME.diff.bmp` (unchanged pixels dimmed, differing pixels magenta); fail if differing pixels > MAXPX (default 0) |

`expect` conditions (also valid after `waitfor MS`):

| Condition | Passes when |
| --- | --- |
| `page NAME` | `screenName()` equals NAME (`racing`, `pilots`, `pilot`, `calib`, `system`) |
| `text SUBSTR` | A visible non-empty label contains SUBSTR (multi-word substrings join words) |
| `notext SUBSTR` | No visible label contains SUBSTR |
| `px X Y RRGGBB` | Framebuffer pixel at (X,Y) is within ±8 per channel of RRGGBB (reads the RGB888 frame, never the grid overlay; e.g. `#00AAFF` or `00AAFF`) |
| `countdown on\|off` | `countdownActive()` |
| `finish on\|off` | `finishActive()` |
| `boot on\|off` | `bootOverlayActive()` |
| `sel N` / `selected N` | `selectedPilot()` equals N |
| `callback N` | Number of pilot-select callbacks fired so far equals N |
| `scroll Y` / `scroll MIN MAX` | Active page's vertical scroll offset (px) equals Y / is in [MIN,MAX] |
| `start N`, `stop N`, `clear N`, `deepsleep N`, `countdownstart N`, `countdowncancel N` | Consumed fake-main-loop request counters equal N (`consumeStartRequest`, `consumeStopRequest`, `consumeClearRequest`, `consumeDeepSleepRequest`, `consumeCountdownStartRequest`, `consumeCountdownCancelRequest`) |

`text`/`notext` use the same visibility rules as `labels`: hidden/clipped
labels are ignored, and labels painted over by a fully opaque object are
ignored (so `Booting...` disappears after `boot`). `px` values are RGB888
expansions of the RGB565 framebuffer (e.g. selected tile border `#00AAFF`,
unselected tile border ≈ `#313031`, racing START button `#00AA00`).

Goldens: `goldens/screens.txt` stores `<name> <16 hex digits>` (FNV-1a64 of
the 240x320 RGB888 frame, sorted by name). `golden NAME` on a missing name
records it and passes; a mismatch fails and saves the actual frame as
`build/out/NAME.golden.bmp`. Re-record all after UI or feed/default changes:

```sh
LCDSIM_UPDATE_GOLDENS=1 tools/lcd_sim/build/lcdsim tools/lcd_sim/scripts/goldens.txt
```

Golden frames include time-dependent pixels (the RSSI chart updates at 10 Hz),
so they are tied to the script timing and host build; re-record after changing
pump/timing behaviour.

### Diagnostics

| Command | Description |
| --- | --- |
| `deltas` | Pump 10 ms and print what the fake main loop consumed: start/stop/clear/deep-sleep/countdownstart/countdowncancel requests, system/band/channel/enter/exit delta counts+sums+last, buzzer cue counts, pilot-select callback count/last seat |
| `probe X Y` | LVGL hit-test at (X,Y) using `lv_indev_search_obj()` in the same layer order as the indev code; prints deepest clickable object (class, pointer, coords, centre, label text) |
| `tree [MAXDEPTH]` | Dump active screen object tree (class, pointer, coords, kids, flags, label text); `layer_top`/`layer_sys` subtrees are appended when non-empty |
| `labels` | Visible labels with on-screen boxes and text |
| `clicks` | Visible clickable objects with boxes, centres, disabled state, label text |
| `scroll` | Print the active page's vertical scroll offset and maximum (see note below) |
| `time` | Print virtual time in ms |
| `help` | Print the command table |

## How it works

- **Virtual clock**: `millis()`/`micros()` come from `sim_now_us`. `pump_ms()`
  advances the clock in 5 ms steps. Each step runs the fake main loop consume
  pass (button requests, deltas, buzzer cues, deep sleep), feeds the UI every
  100 ms like `src/main.cpp`'s `loop()` does, then runs `ui_step()`.
- **UI pump**: `ui_step()` calls the real `g_lcdUi->uiTick()` — one pass of the
  firmware UI task (cross-core updates, pilot grid, countdown/finish/boot,
  `lv_timer_handler()`, repaint invalidation and the SPI blit). `uiTask()` is
  never launched (the FreeRTOS stub's `xTaskCreatePinnedToCore` is a no-op).
- **Pilot-select callback**: `setPilotSelectCallback()` is registered in
  `sim_main.cpp`; it increments the callback counter, records the last seat
  and updates the sim `sel` so the next `updatePilotGrid()` feed agrees with
  the tap.
- **Stubs** (`stubs/`):
  - `config.h` — board/pin macros (`ENABLE_LCD_UI`, `WAVESHARE_ESP32S3_LCD2`,
    `BOARD_ESP32_S3_TOUCH`, LCD pin numbers, `QMI8658_PORTRAIT_INVERT 0`),
    no ArduinoJson, `HAS_I2S_AUDIO` deliberately undefined.
  - `Arduino.h` / `sim_platform.cpp` — virtual clock, `delay()` (advances the
    clock), GPIO/PWM no-ops (last `analogWrite` recorded), `map()`,
    deterministic `random()`, `Serial` (stderr `fw| `), fake
    `ESP.getFreeHeap()` etc., `heap_caps_*` -> malloc/free, FreeRTOS no-ops.
  - `Arduino_GFX_Library.h` — `Arduino_DataBus`, `Arduino_ESP32SPI`,
    `Arduino_GFX`, `Arduino_ST7789`; output is ignored (the framebuffer is read
    from LVGL).
  - `qmi8658.h` — IMU never ready (no auto-rotate).
  - `buzzer.h` — `BuzzerCue` enum with the real names/order.
  - `Wire.h`, `freertos/{FreeRTOS,task,semphr}.h` — minimal shims.
  - `CST820_sim.cpp` — implements `CST820` against the **real**
    `lib/LCD_UI/CST820.h` (so the class layout matches `fpv_lcd_ui.cpp`); there
    is intentionally no `stubs/CST820.h`. Touch state lives in `sim_bridge.h`.
- **Framebuffer capture**: reads
  `lv_disp_get_draw_buf(lv_disp_get_default())->buf_act` (240x320 uint16,
  direct mode full-screen buffer). Bytes are unswapped (`LV_COLOR_16_SWAP=1`)
  to standard RGB565, expanded to RGB888 and written as a 24-bit bottom-up
  BMP. `shot` prints `nonblack` pixels, unique RGB565 `colors`, and an
  FNV-1a32 hash of the raw buffer.
- **Visibility**: `labels`/`clicks`/`text` intersect object coords with the
  screen and every clipping ancestor (ancestors without
  `LV_OBJ_FLAG_OVERFLOW_VISIBLE` clip children), skip `HIDDEN` subtrees, and
  for labels drop objects painted over by a fully opaque later object.
  `clicks` intentionally lists every visible `CLICKABLE` object (LVGL
  containers/tab pages are clickable by default), so it is verbose. `probe`
  uses the real `lv_indev_search_obj()`, which checks clickability/disabled
  state and ignores visual occlusion — exactly like LVGL's input handling.
- **`scroll`**: `expect scroll`/`scroll` finds the tabview in the active screen
  tree and reports the scrollable descendant of the active page with the
  largest vertical scroll range (on Racing that is the inner `content`
  container, not the tab page itself). Exact scroll positions after a fling
  can vary by a few pixels depending on gesture/indev timing; prefer a
  `MIN MAX` range in scripts. The System page reports `max=8` but does not
  actually scroll (`y` stays 0).
- **Battery / race**: `batt 0` skips `setBatteryDisplay()` entirely (header
  stays `---`). `race off` feeds zeros for all four timers every tick; `race
  on` feeds the `timing` values.
- **`deltas`** reports cumulative counts/sums plus the last value for each
  fake-main-loop consumer; it is not cleared between calls.

## Files

```
tools/lcd_sim/
  build.sh              host build (LVGL static lib cached under build/)
  sim_main.cpp          command table, virtual clock, capture, checks, dumps
  stubs/                config/Arduino/GFX/QMI/buzzer/Wire/FreeRTOS shims,
                        sim_platform.cpp (implementations), CST820_sim.cpp
  scripts/              boot, swipe_tap, pilots, countdown, selfcheck,
                        goldens, expect_fail, smoke
  goldens/screens.txt   golden frame hashes
  README.md
  .gitignore            build/
```

## Known gaps / notes

- `clicks` lists every clickable container; add filters later if it gets too
  noisy.
- Tabs are switched with swipes only (no `tab N` command).
- QMI8658 auto-rotate, deep-sleep hardware calls and audio are stubbed; the
  real SPI blit is replaced by the framebuffer capture; `uiTask()` itself is
  not run (only `uiTick()`).
- On 64-bit hosts `fpv_lcd_ui.cpp` and `spi_mutex.h` emit `-Wformat` warnings
  for `%lu` with `uint32_t`; harmless, not from `tools/lcd_sim`.
- Known UI observation (not fixed here): on the System page, a vertical drag
  that starts on the **Sleep** button still fires its click (`deepsleep`
  counter increments) because the page has no scrollable range, so LVGL never
  cancels the press; vertical drags from scrollable pages (e.g. START RACE on
  Racing) scroll instead and do not click. (The `_tap_cancelled_` drag latch
  added later in `fpv_lcd_ui.cpp` addresses this.)
- Countdown cancel by touch: while `countdownActive()` the full-screen
  `countdown_overlay` on `lv_layer_top()` shows a small "Tap to cancel" hint
  (montserrat_12, 0x888888, bottom-centre) and handles `LV_EVENT_CLICKED`:
  `stopCountdown()`, START RACE is re-enabled (it was disabled, still visible),
  and `_countdownCancelRequested` is set so main consumes
  `consumeCountdownCancelRequest()` (cancels an armed C5 countdown). `stop`
  stays hidden and no start request is raised; tapping the hint label itself
  also cancels (label is non-clickable, the click lands on the overlay).
  `selfcheck.txt` asserts `countdown off` / `countdowncancel` incremented /
  unchanged start+stop counters and page racing, plus a second tap-to-cancel
  on the hint label itself.

## Race test

`race/run.sh` runs the touchscreen with the real C5 race controller and the LCD
code lifted from `src/main.cpp` and `webserver.cpp`, using simulated taps. It
covers starting and cancelling from the LCD, ELRS and a browser, late and
simultaneous GO, band selection and the lap list. Run `build.sh` first.
