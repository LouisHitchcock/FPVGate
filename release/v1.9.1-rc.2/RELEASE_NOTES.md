# FPVGate v1.9.1-rc.2

Second release candidate for FPVGate v1.9.1, delivering lap-integrity and data-safety fixes from the v1.9.1 reliability audit, a Wi-Fi Region selector with up to 20 dBm on the C5MK AIO, Timing API v1 race-control envelope fixes, consistent structured JSON error responses, self-test skip semantics, complete v1.9.x configuration import/export fidelity, and UI/EEPROM cleanup on top of v1.9.1-rc.1.

> **Pre-release notice:** `v1.9.1-rc.2` is a release candidate for testing ahead of stable `v1.9.1`. Stable `v1.9.0` remains the live production release. Firmware binaries are hosted on Cloudflare R2 (`downloads.fpvgate.xyz` / `api.fpvgate.xyz`); this GitHub release carries release notes and `SHA256SUMS`.
>
> **Paired receiver firmware:** Use **C5MK `v1.3.1`** (`c5mkaio`, `xiaoc5`, `c5zero`, `c5zero1112`), published on GitHub and Cloudflare R2 (`api.fpvgate.xyz/v1/c5mk/releases`).

## What's Changed in `v1.9.1-rc.2` (since `v1.9.1-rc.1`)

### Timing API v1 & Diagnostics Fixes
- **Dedicated `/api/v1/race/*` handlers with v1 envelopes:** Replaced legacy `/timer/*` rewrites for `POST /api/v1/race/countdown`, `/start`, `/stop`, and `/clear` with dedicated handlers returning Timing API v1 JSON envelopes (`200 {"ok":true}` on single-pilot, `202 {"ok":true,"queued":true,"gateManaged":true}` when queued on C5 multi-pilot, and `409 {"ok":false,"error":"..."}` on busy/unsaved/SD-mount conflicts). Legacy `/timer/*` endpoints remain unchanged for backwards compatibility.
- **Structured JSON error bodies everywhere in Timing API v1 & RH replay:** Replaced bare status-only `400`, `404`, and `503` responses on `/api/v1/event`, `/api/v1/traces`, `/api/rh/passes`, `/api/v1/passes`, and `/api/v1/passes/test` with structured `{"error":"..."}` JSON payloads.
- **Self-test skip semantics (`/api/selftest`):** Skipped hardware checks now emit `"status":"skip","passed":null,"skipped":true` (while pass/fail checks emit `"skipped":false`), aligning with the web UI and preventing skipped checks from being counted as passes by external tooling.

### Wi-Fi Region & Performance
- **Wi-Fi Region selector (Settings -> Connections -> Wi-Fi Region):** The region now sets the Wi-Fi transmit power: Worldwide 16 dBm, UK / EU 18 dBm, US 20 dBm, AU / NZ 20 dBm. **It is your responsibility to select the region where the gate is used.** There is no manual power override. Changes apply between races without a restart.
- **Board limits still apply:** The C5MK AIO is qualified to 20 dBm after a one-hour sustained bench test. Every other board stays at 11 dBm in every region until tested.
- **Upgrade behaviour:** Gates start on Worldwide, so an upgraded C5MK AIO moves from 11 to 16 dBm. The gate holds 11 dBm for the first 30 seconds after boot and for the rest of a boot that followed a brownout.
- **Region API:** `GET /api/wifi` reports `region`, `txPowerDbm`, `txPowerStatus`, `boardLimited` and the `regions` list. `POST /api/wifi {"region":"uk-eu"}` changes it, and `/config` carries `wifiRegion`. See `docs/WIFI_PERFORMANCE.md`.
- **Wi-Fi Performance profiles:** Compatibility, Extended Range and Custom control channel selection, station modem sleep and adaptive live telemetry, but no longer transmit power.

### Event & Race Fixes
- **Confirm & Next Heat on the Race tab:** When a result is waiting for review, Next Heat becomes **Confirm & Next Heat**. It shows the result and, once confirmed, loads the next group, so you no longer need to visit the Event tab between heats.
- **Result review off for new events:** New events advance through the heat order (for example A, B, A, B) without a confirmation step. Review stays available under the Event's race workflow settings, and existing events keep their setting.
- **Finish lap grace:** When the heat time runs out, each pilot's next lap still counts and ends their race. The race stops once everyone has finished or the grace runs out (default 30 s, 0-120 s, set in Race limits and per Event format). Spoken cue: "Time is up. Finish your lap." `/config` carries `finishGraceS`.

### Reliability & Data Safety
- **No lost laps at the lap limit:** A scored C5 heat now stops when a pilot reaches the 64 crossings the gate can record (Gate 1 plus 63 laps) and says why, instead of counting more laps than it saves. Practice keeps its rolling lap buffer.
- **Live automatic lap recalculation removed:** Recalculating laps from the RSSI trace during a race could replace laps recorded while it ran. Mid-race threshold changes, lap discard and Visual Marshal on saved races still work. Older clients calling `/api/c5/race/recalculate` receive a `409` with an explanation.
- **Live Visual Marshal edits are checked:** Saving from the live editor is refused if a lap arrived or the practice buffer rolled while it was open. Reopen it to load the current laps.
- **Safer history saves:** Each race is written to a temporary file, size-checked and then swapped in, so a failed or interrupted save keeps the previous record. Edits only change the shown race once they are on the card. An interrupted save is recovered at startup.
- **Race history scales with the card:** The gate keeps a small, fixed-size index and reads each race from the card when needed, instead of holding every race in memory. History and Results v1 are paged; older races stay reachable. Memory use no longer grows with the number of races. On a C5MK AIO with 925 races the old index had left 9 KB as the largest free block and the gate refused uploads; at 1,000 races the gate now keeps the same free memory as with none. The index lists the newest 5,000 races (300 on boards without PSRAM). Older files stay on the card, and Event recovery treats them as unavailable, not deleted.
- **History loads in the background:** At power-on the card's races are listed by a background task instead of the main loop, so web requests during start-up can no longer reset the gate (a watchdog reset was found while importing races during start-up). Race History reports busy until the list is ready: a few seconds for a few hundred races, about 3 minutes for 1,000 on a C5MK AIO. Timing, LEDs and the web interface keep working meanwhile. Faster SD access also speeds up single-race reads, saves and deletes.
- **Heat time and finish grace use sample time:** The heat limit and finish grace are timed from the receiver's samples, so a busy main loop can neither admit a lap after the cutoff nor drop one that closed just before it. Long practice sessions keep correct lap times past 35 minutes.
- **LED controllers can't stall the race:** Gate LED controller requests run on their own worker. A slow or failing controller backs off without delaying lap processing.
- **Settings save consistently:** Flash and the SD backup receive the same snapshot of the settings, and a change made while saving is not lost.
- **Sound copy to SD verified:** Sounds are copied to the card one complete file at a time. Existing sounds on the card are never overwritten, and an interrupted copy resumes on the next start.
- **Diagnostics wait for the race to end:** Self-test and the SPI test are refused while a race runs, because they write to the card and retune the receiver.
- **Ethernet changes wait for the race to end:** Ethernet settings saved during a race are applied after it stops. `/config` reports `"ethernetDeferred": true` when a change is held.
- **Interrupted updates are detected:** The filesystem image now carries a list of its files with sizes and checksums, which the gate checks at startup. If a filesystem update was interrupted, the gate shows a recovery page with a link to its built-in updater instead of serving broken pages, and the updater reports the failure. `/api/system/info` gains `filesystem.assets` (`verified`, `failed` or `unverified`).
- **ELRS backpack link recovers by itself:** If a goggle OSD send is never confirmed, the gate pauses the backpack link (OSD and radio switch) as before, but now restarts it after a short wait once no race is running, instead of waiting for a Wi-Fi restart. Settings shows the pause, and `/api/elrs` reports `osd.linkStopped`, `linkStoppedAgoMs` and `linkRestarts`.
- **Next heat load failures are reported:** After confirming results, if the next heat cannot be loaded the Event shows why and asks you to press Next Heat to retry.

### ELRS Goggle Lap Times (Experimental)
- **Lap times in the goggles:** With an ExpressLRS backpack in the goggles on the gate's binding phrase, the gate shows one pilot's last lap and best three consecutive laps on the goggle OSD, plus gate status and RSSI between races. Set it up under Configuration -> ELRS Backpack. Off by default. Works with the C5 receiver (choose the pilot slot) and the built-in receiver.
- **Experimental, not hardware-tested:** Written for HDZero goggles. The encoder, statistics, renderer and send scheduler have host tests, but nothing has been checked on a real backpack or goggle yet. Feedback welcome.
- **One binding phrase:** The OSD shares the phrase and link with ELRS race control. Existing race control settings carry over with the OSD off. `GET /api/elrs` gains an `osd` object, `POST /api/elrs` takes the OSD fields, and `POST /api/elrs/osdtest` sends a display test. See `docs/ELRS_BACKPACK_OSD.md`.
- **Credit:** Proposed and first written by renanbsantos in PR #21.

### Config, UI & Localization Fixes
- **Complete v1.9.x Config Export & Import:** Added `buildConfigImportPayload()` so importing a backup JSON restores all v1.9.x `Config::fromJson()` fields, including multi-pilot C5 settings, Event/Practice mode, Ethernet static IP & custom gate name, Nova filters, battery calibration, sync settings, audio/voice/beep, and pilot/LED colors (with `#RRGGBB` to `uint32_t` normalization for legacy exports). Fixed `downloadConfig()` so device pilot and LED color integers are preserved instead of overwritten by browser values, and synchronized browser `localStorage` caches on import.
- **C5 Gain removed from UI screens:** Removed C5 Gain controls from Calibration, `Configuration -> Pilot & channel`, and Receiver Tuning to prevent accidental mis-tuning; `radio.gain` / `c5Gain` remains available in Timing API v1 as an advanced/internal parameter.
- **Vertical OSD resolution fix:** Updated the OBS Browser Source size instructions for Vertical OSD from `1080x1920` to `1080x1440` in `index.html` and all 5 locale files (`en`, `de`, `es`, `fr`, `zh-CN`).
- **Audio & custom theme reconciliation:** Synced `beepVolume` with EEPROM `/config` on load, save, slider change, and import; stopped posting ignored `custom*Color` keys to `POST /config` and persisted custom theme colors cleanly in browser-local `themeCustomColors`.

### Release Tooling
- **Pre-release R2 support:** Updated `.github/workflows/publish-firmware-r2.yml`, `tools/package_release.py`, `tools/publish_r2_release.py`, and `tools/verify_r2_delivery.py` to support pre-release tags (`vX.Y.Z-rc.N`) and package `docs/release-notes/<version>.md` as `RELEASE_NOTES.md` in immutable R2 manifests.

## v1.9.1 Highlights (Carried from `v1.9.1-rc.1`)

- **Racing & Recovery:** Non-destructive lap discard (instead of deletion), live mid-race threshold/min-lap/pilot edits, mid-race Visual RSSI Marshalling Editor (double-click pilot), Practice Mode with instant start and zero-RAM-growth rolling lap buffer, and SD stop-save deadlock fix with universal SD mutex, Retry Save, and Discard & Reset recovery.
- **Event Director:** Opt-in Node Editor workspace with undo/redo (`Ctrl+Z`/`Ctrl+Y`) and touch-friendly mobile controls, Event Director mode cards, Next Heat auto-populating the Race tab, and mid-race pilot/seeding/heat edits.
- **Calibration & Receiver Tuning:** Practice-pass auto-calibration, direct apply of Visual Marshal thresholds to setup, 8-pilot pit board, Receiver Tuning waterfall, and S3-only spectrum scan.
- **Gate LED Controllers:** Up to 10 named HTTP/WLED/gate LED controllers with device discovery, per-controller race start/stop/lap/leader-color triggers, queued delivery with backoff, and Wi-Fi/hotspot/Ethernet support (Config v26).
- **Integrations:** Timing API v1 (HTTP, SSE, WebSocket), SlapRF WebSocket extensions, read-only `/api/v1/race-results` paging API, RotorHazard missed-pass recovery replay (`/api/rh/passes`) isolated from Timing API passes, CORS preflight & Private Network Access headers, and FPVScores preview export plus local `full_manual_import` uploader (real uploads remain disabled until FPVScores approves).
- **Networking, Audio & Diagnostics:** Ethernet static IP with visible `192.168.8.1` fallback UI, custom gate name, conditional Ethernet UI hidden on non-Ethernet boards, announcement prefix selector (`None`, `Pilot`, `Channel`, `Number`), Muted browser beep, stepper number inputs, configurable RGB LED count, and Bento Diagnostics with S3 die temp/uptime, C5 on-demand health (`/api/c5/monitor`), and full-width self-test/C5 check cards with Copy.
- **Cloudflare R2 OTA & C5MK `v1.3.1`:** Gate OTA powered by the `api.fpvgate.xyz` Cloudflare R2 index, paired with C5MK `v1.3.1` (factory serial, on-demand health, link `<heard>` counter, safer OTA, `c5mkaio` AIO build, unified 95 ms median filter across USB and UART).

## Supported Shipping Boards

| Board Target | Flash | Filesystem Offset | Notes |
| --- | --- | --- | --- |
| `FPVGateC5MKAIO` | 8 MB | `0x410000` | Pair with C5MK `v1.3.1` (`c5mkaio`) |
| `FPVGateAIO` | 8 MB | `0x410000` | FPVGate AIO V3 / Novacore AIO |
| `FPVGateSolo` | 8 MB | `0x410000` | XIAO ESP32-S3 |
| `SeeedXIAOESP32S3` | 8 MB | `0x410000` | Seeed Studio XIAO ESP32-S3 |
| `ESP32S3` | 8 MB | `0x410000` | ESP32-S3 DevKitC-1 |
| `WaveshareS3ETH` | 16 MB | `0x610000` | Ethernet; pair with C5MK `v1.3.1` (`c5zero`) when using external C5 |

*`Ranger` remains excluded from the shipping matrix.*

## Known Open Checks Before Stable `v1.9.1`

- **RC2 hardware smoke:** Bench-flash and verify exact `v1.9.1-rc.2` binaries on available hardware (RC1 was bench-tested on 2× `FPVGateC5MKAIO`, `WaveshareS3ETH` + `c5zero`, and `FPVGateAIO`; `ESP32S3`, `FPVGateSolo`, and `SeeedXIAOESP32S3` are build-verified only).
- **Live flight & bench checks:** Live race pass of lap discard and mid-race event editing on C5MK AIO; practice auto-calibration across 3+ clean passes on clear and noisy slots; Visual Marshal → setup apply (matching pilot, mismatched slot/channel, active-race guard); Diagnostics ID & Copy on the AIO hotspot.
- **Wi-Fi Region:** Range and stability check at 16, 18 and 20 dBm on C5MK AIO outside the RF enclosure. Confirm Worldwide, UK / EU and AU / NZ limits against current regulations and the stock antenna gain.
- **Interrupted update recovery:** Bench-tested on one C5MK AIO with chip resets during and between uploads (recovery page, built-in updater and wired flasher all worked). Still to do: a true supply cut, and the other boards.
- **History on boards without PSRAM:** The 300-race index is build- and host-tested only. Bench it on an `ESP32S3` DevKit (memory after reserving, start-up listing time). Start-up listing time grows faster than the race count on every board (about 3 minutes for 1,000 races on a C5MK AIO); a stored index would remove it in a later release.
- **ELRS goggle OSD:** First hardware pass with an HDZero goggle backpack: display test, both layouts, C5 solo and multi-pilot lap times, backpack power loss mid-race, race control alongside the OSD, and the automatic link restart after a stop (host-tested only).
- **Integration checks:** Full C5MK AIO RotorHazard pass-delivery stress & mixed-node check; SlapRF discovery & `ping` clock-sync jitter over Wi-Fi/Ethernet; LapStream live connection + `/api/v1/race-results` paging + concurrent RotorHazard run; Gate LED controllers end-to-end bench pass (Wi-Fi STA, hotspot, Ethernet, 8-pilot queue, offline backoff, reboot persistence); FPVScores local preview/uploader cross-check (real uploads stay off until approved).

## Flashing & Upgrade Notes

- **Web Flasher / OTA:** Flash from `https://fpvgate.xyz` (selecting pre-releases) or install over the air from **Firmware & backup → Install Update**.
- **Upgrading from `1.7.x`:** Requires a full wired flash including `boot_app0.bin` at `0xe000` because the partition layout changed in `1.8.0`.
- **Backup first:** Export your configuration and race history before flashing pre-release firmware.
