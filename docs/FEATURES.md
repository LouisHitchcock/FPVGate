# FPVGate feature reference

Current scope: **FPVGate v1.9.1** (stable) with FPVGate C5MK 1.3.1.
This page describes implemented behavior and its limits. It replaces older
serial/Electron and pre-SD specifications. See [User guide](USER_GUIDE.md)
for operating steps and [Hardware](HARDWARE_GUIDE.md) for board differences.

## Connectivity

| Transport | Implemented behavior |
| --- | --- |
| Wi-Fi AP | `FPVGate_XXXX`, `fpvgate1`, `192.168.4.1`; 2.4 GHz, channel 6, maximum four AP clients |
| Wi-Fi station | Saved SSID/password, router-assigned IP, initial failure fallback to AP |
| USB RNDIS | `192.168.7.1/24`, Windows/Linux, six shipping environments |
| Ethernet | W5500 on S3-ETH: DHCP, then the Static/Fallback IP (default `192.168.8.1/24`) after the DHCP Fallback Timeout (default 45 s, 5-120 s); or Static IP immediately on link-up. See [Networking](NETWORKING.md) |

HTTP is port 80; the browser uses SSE `/events`. CDC serial remains for
diagnostics/flashing, not the current browser connection. USB is full-speed;
12 Mbit/s signaling is not a measured application throughput guarantee.
RNDIS is not supported by macOS. On S3-ETH, Ethernet link-up suspends USB
networking while Wi-Fi remains available.

## Receiver modules and timing

RX5808/Novacore provide the conventional single-receiver path. Novacore filter
controls apply to that path. A separate ESP32-C5 provides up to eight channels
to the S3, which runs per-pilot detection. Supported C5 frequencies are
5180–5917 MHz, so E7/E8 are unavailable. The link is 921600-baud UART with
CRC-protected scan records and a legacy ASCII fallback.

Typical scan mode is about 1 kHz per pilot with eight enabled slots; the
measured status counters show actual rates and dropped samples. Scan slots
are time-sliced on one RF receiver, not eight independent RF front ends.
C5MK AIO has a dedicated build identity and fixed C5 receiver.

Each crossing uses an RSSI peak timestamp. C5 keeps a pass open across brief
dips, requiring 300 ms below Exit before finalizing it. Gate 1 is the first
crossing; real lap times are differences between later crossings.
Minimum lap is 0.1–20.0 seconds, default 2.0. C5 timing uses the midpoint of
the peak plateau; RX5808/Novacore uses the first highest sample (see the
[calibration guide](CALIBRATION_GUIDE.md#enter-exit-and-the-timing-point)). High timestamp resolution and
live/Marshal agreement do not establish absolute physical timing accuracy.

## Calibration and diagnostics

RX5808 capture supports baseline/pass recording, ignored regions and editable
calculated thresholds. C5 has per-slot live traces, Enter/Exit, pilot
identity, Race participation and auto-calibration with a preview before saving.
During a C5 race, Enter/Exit, pilot names and Min Lap Time can be edited live
(applied in RAM and on the C5, persisted at Stop), and the race so far can be
marshalled live by clicking a pilot's name (after the race, the same click
opens the saved race). Laps are recalculated from the SD
RSSI trace in Visual Marshal once the race is saved; live recalculation was
removed in rc.2 because it could replace laps recorded while it ran. A live
Visual Marshal save is refused if a new lap arrived while it was open. C5 Gain
is no longer on the Calibration screen (apps can still set it through the
timing API). A false lap is discarded rather than deleted: it stops
counting and folds into the next lap but stays on record and can be restored,
like RotorHazard. Discarded passes are saved with the race. Channels
and race participation stay locked while racing. The stored
`autoThresholdEnabled`/`autoThresholdOffset` fields are not used by the v1.9.1
detector.

The diagnostics page exposes logs, debug RSSI, SD remount, C5 checks and an
18-check self-test (plus a C5 identity check when the C5 is selected).
Tests report Pass/Fail/Skip based on available capabilities; they can write
temporary storage files and test the buzzer. The small legacy debug overlay is
for conventional RSSI; C5 has its own multi-trace debug window.

## Race management and synchronization

| Workflow | Authority and limits |
| --- | --- |
| C5 Multi | S3 owns start, per-pilot finish, heat timeout and one history save |
| Conventional Personal/Master/Slave | Retains the previous browser-dependent completion/save workflow |
| Event Mode | The gate records results without a browser. Next Heat loads the next group and clears the lap table. |
| Practice Mode | Instant start, no lap/heat limits; C5 keeps Gate 1 + the latest 63 laps per pilot in a ring buffer and saves only on request |
| RotorHazard | Plugin controls node tuning and consumes timestamped passes; RH applies its race rules |

C5 is exclusively Multi even with one racer; it cannot be daisy-chained as a
Master/Slave. Conventional sync supports up to five configured peers. Messages
between gates are queued and sent by a separate task (`lib/GATESYNC`), so an
unreachable gate never holds up timing: the local race starts or stops first,
gates that did not answer last time are tried last, and a lap over 10 seconds
late is dropped. Failed messages are not retried.
C5 limits are frozen at start. Zero max laps/heat means unlimited within the
64-crossing-per-pilot storage cap; more than 63 requested real laps is rejected.
Save failure keeps the session in RAM, blocks Start/Clear and permits Stop
retry, or **Discard & Reset** (`POST /api/c5/race/discard`) to drop it.
See [completion contract](GATE_RACE_COMPLETION.md).

## Event Mode

C5 Event Mode supports a roster, groups of up to eight, channel overrides,
formats, repeated/rotating heat order, result records, import/export and
seeding by roster/random/Elo/best lap/best consecutive three.
The gate associates results with their heats without a browser, with revision
checks and recovery from already saved history. Editing, seeding and
speech still use a page. The Node Editor experience presents the same event as
a node workspace. See [Event progression](GATE_EVENT_PROGRESSION.md) and
[Event Director](EVENT_DIRECTOR_UI.md).

## Race analysis and history

The live multi-pilot view includes standings, per-pilot lap columns and charts.
Fastest Lap/Fastest 3 Consecutive select the best eligible pilot; Best 3 Laps
and Median use the leader's laps for the summary. Gate 1 is excluded.

History stores identities, channels, per-pilot laps, race rules/metadata,
notes and summary statistics. SD recording adds RSSI sidecars for visual review.
C5 v2 captures eight physical slots as peak-held bytes with elapsed timestamps
at a nominal 20 ms interval. The 45,000-frame cap is about 15 minutes;
recording can truncate or show gaps without extending detector precision.

The editor can add/remove/move/discard/recalculate crossings per pilot and
saves all pilots together. Discarded passes are stored beside the counted laps
(`discardedPasses`, milliseconds from the race start). Missing/corrupt/legacy remote traces use typed entry.
Race JSON exports do not include binary sidecars; keep SD backups for traces.

## Audio and LEDs

The browser uses pre-recorded SD MP3s and Web Speech fallback. Packs include
five English voices and German/Spanish/French directory mappings; Web Speech
is also selectable directly. The old Piper ID normalizes to default and is
not an installed synthesis engine. Speech needs an enabled browser, and OS
voice availability determines fallback/offline behavior.

Consecutive callouts use rolling two-/three-lap totals per pilot, excluding
Gate 1. The spoken prefix is None, Pilot Name, Channel ("R1") or Pilot Number,
combined with *Lap # + Time* or *Time Only*. Voice rate/volume and hardware
buzzer volume are independent. No v1.9.1 target enables the unfinished I2S
speaker path.

Ten RGB presets, colors, brightness, speed and manual override are available
on boards with configured RGB hardware. External gate-controller webhooks
are separate network integrations. Full pilot-specific onboard LED/LCD/OSD
parity is not established merely because the browser has eight pilot cards.

## Tracks and user interface

Up to 50 track profiles hold distance, notes and image metadata. Selected
track metadata is frozen for a C5 race; legacy distance summaries may use the
leader. Interface locales are English, German, Spanish, French and Simplified
Chinese, with incomplete translation of newer C5/Event strings. Themes and
custom colors are separate from pilot colors and voice language.

Overlay routes include `/osd.html`, `/vert-osd.html` (`/vert-OSD`) and `/handcamOverlay`. They primarily use
single-pilot events; verify the selected race mode before streaming them.

## Storage and configuration management

Config is EEPROM schema **v25** with migrations (v25 added Ethernet static IP
fields, `ethDhcpTimeoutSec`, `gateName`, `lapPrefix` and `practiceMode`). Web assets live in LittleFS and
are gzipped during the build. Canonical voice folders are `voice_*` at SD root.
Race/event/track storage uses the storage layer behind one recursive SD
mutex (`Storage::SdGuard`). Use a microSD card **up to 32 GB, FAT32**. An SD
failure does not guarantee that every feature or missing voice will
transparently recover.

| Partition table | App slot size | LittleFS offset | LittleFS size |
| --- | --- | --- | --- |
| `custom_4mb.csv` | `0x140000` | `0x290000` | `0x160000` |
| `custom_8mb.csv` | `0x200000` | `0x410000` | `0x3E0000` |
| `custom_16mb.csv` | `0x300000` | `0x610000` | `0x200000` |

All tables are in `targets/partitions/`. The LCD source target uses the 8 MB
layout despite its 16 MB chip. A filesystem upload replaces that partition;
an OTA update cannot change the partition table. Export settings and races,
and separately back up sidecars/event data.

## Updates and integrations

Device updates use board identity and installed app/filesystem sizes to select
compatible images from the versioned firmware API; stable images are published
to Cloudflare R2 by `.github/workflows/publish-firmware-r2.yml`. C5 link updates
require a compatible C5 boot/update protocol, firmware for the matching
receiver board (`c5mkaio`, `xiaoc5`, `c5zero`) and stable power.

External timing clients use [API v1](FPVGATE_API_V1.md) (WebSocket/SSE, replay,
UDP discovery, spectrum scan) and the [race results API](RACE_RESULTS_API.md).

The [RotorHazard guide](ROTORHAZARD_INTEGRATION.md) documents plugin v2:
the plugin connects to always-available HTTP endpoints, tunes nodes and reads
its own SSE stream. Version 1 gate-to-RH posting and physical mode switches
are obsolete. The independent Discord webhook worker
lives under `integrations/` and has no role in device timing.

## Validation limits

Bench results depend on board, receiver firmware and network. Neither a build,
a self-test nor identical-input simulation proves RF/camera timing accuracy.
Read [validation](../tools/VALIDATION_PLAN.md),
[multi-pilot status](engineering/MULTI_PILOT_REVIEW.md) and
[post-soak evidence](engineering/RH_POST_SOAK_INVESTIGATION.md) before making performance
or release-readiness claims.

