# Experimental ELRS / HDZero backpack OSD

For the 1.9.0 development branch; disabled by default. This is a sender on the
ESP32-S3 gate, not a replacement firmware for the C3 backpack or C5 receiver.

## Setup

1. Use FPVGate hotspot mode, not a connection to an existing Wi-Fi network.
   USB networking and Ethernet can still provide the management connection.
2. Open **Settings > On Screen Displays > HDZero goggle OSD / ELRS backpack**.
3. Enter the same binding phrase as the target backpack, enable the feature,
   select the C5 race pilot slot (1–8), layout and position, then save.
   Saving restarts the gate after two seconds, only outside an active race.
4. Reconnect to the gate. Its hotspot now uses channel 1. Use **Send display test**,
   then **Refresh status** to inspect ESP-NOW delivery counters.
5. Start a race. The first crossing is Gate 1; the next crossing is lap 1.
   Best 3 is the lowest sum of three consecutive completed laps, never three
   arbitrarily fastest individual laps. Stopping retains results unless hidden.

One pairing and one selected pilot are supported, not eight independently bound
goggles. On RX5808, the pilot selector is ignored. C5 normal and manual crossings
come from the selected racer's authoritative history, including multi-pilot
races and final results after automatic stop. Its existing 64-crossing history
limit (Gate 1 plus 63 laps) still applies. RX5808 statistics use constant memory
and do not evict an old best result in long sessions. Browser history playback
and Marshal edits are not live crossings and are not sent to the goggles.

The phrase is accepted only on save; it is never returned by the API, logged,
compiled in, or stored in plaintext NVS. Only its six-byte derived pairing UID
is persisted. Blank input keeps pairing; explicitly forgetting pairing requires
disabling OSD. The UID is not an encryption key: ESP-NOW is unencrypted, and the
local HTTP settings endpoint is not authenticated. Use a trusted local network.
The separate `elrsosd` NVS namespace does not alter the EEPROM config format and
is not included in existing config export/import or factory-reset semantics.

## Transport and compatibility

The sender emits native MSPv2 `$X<`, function `0x00B6` (`MSP_ELRS_SET_OSD`),
CRC8-DVB-S2. HDZero display payloads are clear `02`, write `03 row col attr text`,
and display `04` on an 18×50 grid. Text is uppercase for the HDZero font.
UID derivation is the first six MD5 bytes of `-DMY_BINDING_PHRASE="<phrase>"`,
with the multicast bit cleared. Both the source STA MAC and unicast peer use
that UID. The normal hotspot keeps its own MAC and standard Wi-Fi protocols.

Packets are serialized behind ESP-NOW completion callbacks, at least 35 ms
apart. A failed delivery abandons the partial display and backs off five seconds
before a full clear/write/display retry. Refreshes are bounded to one frame per
second during races, two seconds outside races. A missing callback disables the
transport until Wi-Fi restart. No send or OSD work runs in the C5 sampling task.

An ACK proves delivery to a radio, **not display of text**. The test message asks
the operator to check the display rather than reporting a misleading “OSD OK”.

- HDZero goggles need a compatible backpack and goggle firmware to render text.
- The [C3 backpack fork](https://github.com/LouisHitchcock/C5VRX-Backpack), based
  on ExpressLRS Backpack, forwards the OSD MSP command on its UART. Its DEBUG
  USB log can confirm receipt (`Processing MSP_ELRS_SET_OSD...`). Capturing the
  UART validates payloads; the USB receipt message alone does not.
- C5VRX's tested V5 backpack integration handles channel changes, **not a live
  OSD renderer**. An attached C3 and C5VRX can test transport but cannot establish
  a visible lap-time overlay. No C5VRX dataplane changes are included here.
- The gate's optional C5MK receiver and the pilot's C5VRX video receiver have
  different roles: the former detects crossings, the latter receives video.

## Validation

Automated checks cover the production wire encoder and bounded race statistics,
including Gate 1 exclusion, consecutive windows, 10,000+ laps, 64-bit sums,
packet boundaries, uppercase conversion and edge-of-grid clipping. DOM tests
cover settings load/save, blank-pairing preservation, write-only replacement,
position validation, API failure handling and honest test/status messaging.
Deterministic host tests also run the production renderer and scheduler methods
against clock/radio/receiver stubs: selected C5 pilot history, final results with
idle disabled, maximum column layout, first-crossing ordering, failed-ACK
backoff, missing-callback shutdown and millisecond wrap comparisons. They do not
simulate FreeRTOS interleavings or establish RF or visual hardware performance.

Development validation on 2026-10-25: ESP32S3 and FPVGateC5MKAIO firmware and
LittleFS builds passed, with 128 tests passing across 12 suites. Hardware acceptance is
still pending. Build products live under `.pio/build/<environment>/`; flash the
firmware **and** filesystem to obtain the new settings panel. Do not infer a
new public release from these local development builds.

Run:

```sh
cd tests && npm install && npm test -- --runInBand
```

The native test can also be run directly from the repository root:

```sh
g++ -std=c++11 -Wall -Wextra -Werror -Ilib/WEBSERVER tests/native/elrs_osd_core_test.cpp -o elrs-osd-test
./elrs-osd-test
pio run -e ESP32S3
pio run -e ESP32S3 -t buildfs
```

Hardware acceptance is **pending**, not inferred from a build or test oracle:

1. Pair gate and backpack using a local-only phrase; verify receipt and ACKs.
2. Check actual goggle text, row/column layouts and extreme allowed positions.
3. Gate 1 + lap durations 10, 11, 12, 9, 8 seconds should end at lap 5, last
   8.00, best 3 = 29.00. Repeat with C5 solo and multi-pilot races, selecting
   different racer slots and injecting manual laps through the C5 pilot API.
4. Stop immediately after a crossing, including max-lap/heat-time automatic stop;
   verify final results with idle status both enabled and disabled.
5. Power off the backpack: the hotspot and timing must remain responsive.
   Power it back on and verify eventual full-screen recovery.
6. Switch to Wi-Fi client mode, then back to hotspot mode. Confirm inactive
   transport in client mode, recovery in hotspot mode, and correct `/api/wifi`.
7. Confirm disabled-by-default behaviour and no timing regression under load.

## Provenance

Feature proposal and original implementation: **renanbsantos**,
[FPVGate PR #21](https://github.com/LouisHitchcock/FPVGate/pull/21), source
`lib/WEBSERVER/elrs_osd.{h,cpp}` at
`dac3f8f98e8a96eaef10bb37a466b719b22ec58a`. This adaptation rewrites race accounting,
multi-pilot integration, network scheduling, settings persistence/API and UI.
Wire-format compatibility is with [ExpressLRS Backpack](https://github.com/ExpressLRS/Backpack)
(`lib/MSP` and `src/Vrx_main.cpp`); no GPL implementation was copied into the sender.

C5VRX compatibility information concerns **C5VRX by Twotoz and the C5VRX
contributors**: [canonical source](https://github.com/Twotoz/C5VRX),
[official website and Discord invite](https://twotoz.github.io/C5VRX/).
This integration is not an official C5VRX release or endorsement. Respect each
project's own licence; credit does not replace its terms.
