# FPVGate

![FPVGate: scalable FPV race timing, from solo practice to 8-pilot club events](images/banner.png)

[![Latest release](https://img.shields.io/github/v/release/LouisHitchcock/FPVGate?label=release&color=009688)](https://github.com/LouisHitchcock/FPVGate/releases/latest)
[![Stars](https://img.shields.io/github/stars/LouisHitchcock/FPVGate?style=flat&color=yellow)](https://github.com/LouisHitchcock/FPVGate/stargazers)
[![Licence: CC BY-NC-SA 4.0](https://img.shields.io/badge/licence-CC%20BY--NC--SA%204.0-lightgrey)](LICENSE)
[![ESP32-S3 + ESP32-C5](https://img.shields.io/badge/ESP32--S3%20%2B%20ESP32--C5-E7352C?logo=espressif&logoColor=white)](https://fpvgate.xyz/c5)
[![RotorHazard](https://img.shields.io/badge/RotorHazard-compatible-2ea44f)](docs/ROTORHAZARD_INTEGRATION.md)
[![Discord](https://img.shields.io/badge/Discord-join-5865F2?logo=discord&logoColor=white)](https://discord.gg/XwammuWCCj)
[![Ko-fi](https://img.shields.io/badge/Ko--fi-support-FF5E5B?logo=ko-fi&logoColor=white)](https://ko-fi.com/louishitchcock)

**[Website](https://fpvgate.xyz)** ·
**[Shop (C5MK AIO £39.99)](https://fpvgate.xyz/shop)** ·
**[Compare timers](https://fpvgate.xyz/compare)** ·
**[Web flasher](https://fpvgate.xyz/flasher)** ·
**[Docs](#documentation)** ·
**[FAQ](#faq)**

FPVGate is an affordable, scalable FPV drone lap timing system for solo practice
through to 8-pilot club events—available as **ready-to-fly pre-built hardware**
(starting at **£39.99 GBP** for the 8-pilot **FPVGate C5MK AIO**, dispatched
from the UK worldwide, and via [DinDrones](https://dindrones.com/products/fpvgate-c5mk-aio-8-pilot-lap-timer)
in the US) or as **free open-source DIY firmware** for ESP32-S3 and ESP32-C5
boards.

It automatically detects laps from each quad's existing 5.8 GHz video
transmitter—**no transponders or extra hardware on your drones**—and works
across mixed video systems including **Analog 5.8 GHz, DJI O3 / O4 / O4 Pro,
Walksnail Avatar, and HDZero**. Open the timer in any phone or laptop browser
and fly; no Raspberry Pi or app install required.

**FPVGate v1.9.1** (available in pre-releases) with **FPVGate C5MK 1.3.1** adds Practice Mode,
live mid-race calibration and lap editing, a reworked announcer, Ethernet
Static IP and SD stop-save resilience. See [What's new](#whats-new-in-191), the
[release notes and downloads](https://github.com/LouisHitchcock/FPVGate/releases/latest)
and the [documentation index](docs/README.md).

## Quick navigation

| I want to... | Go to |
|---|---|
| Buy a ready-made gate | **[Shop FPVGate C5MK AIO (£39.99, 8-pilot)](https://fpvgate.xyz/shop)** · [DinDrones (US)](https://dindrones.com/products/fpvgate-c5mk-aio-8-pilot-lap-timer) · [Prebuilt specs](docs/HARDWARE_GUIDE.md#prebuilt-gates) |
| Compare FPV lap timers | **[8-Pilot FPV Lap Timer Comparison](https://fpvgate.xyz/compare)** (vs FPVPaceMate, SlapRF, FPVSIM Multi, RotorHazard & LapRF) |
| Build my own | [DIY wiring diagrams](docs/HARDWARE_GUIDE.md#diy-wiring-diagrams) · [3D print files](https://fpvgate.xyz/print-files) ([part list](https://github.com/LouisHitchcock/FPVGate/blob/v1.9.1/docs/3D_PRINTS.md)) |
| Flash and connect | [Getting started](docs/GETTING_STARTED.md) · [Web flasher](https://fpvgate.xyz/flasher) · [Networking (Wi-Fi, USB, Ethernet)](https://github.com/LouisHitchcock/FPVGate/blob/v1.9.1/docs/NETWORKING.md) |
| Find a setting | [Settings reference: every control, default and range](https://github.com/LouisHitchcock/FPVGate/blob/v1.9.1/docs/SETTINGS_REFERENCE.md) |
| Get reliable laps | [Calibration guide](https://github.com/LouisHitchcock/FPVGate/blob/v1.9.1/docs/CALIBRATION_GUIDE.md) · [ESP32-C5 multi-pilot](docs/C5_MULTI_PILOT.md) |
| Run a club event | [Event Director & Node Editor](docs/EVENT_DIRECTOR_UI.md) · [Gate-managed progression](docs/GATE_EVENT_PROGRESSION.md) |
| Connect other timing software | [RotorHazard](docs/ROTORHAZARD_INTEGRATION.md) · [API v1 / SlapRF / Lapstream](https://github.com/LouisHitchcock/FPVGate/blob/v1.9.1/docs/FPVGATE_API_V1.md) · [Race results API](https://github.com/LouisHitchcock/FPVGate/blob/v1.9.1/docs/RACE_RESULTS_API.md) · [ELRS race control](docs/ELRS_RACE_CONTROL.md) |
| Fix a problem | [Troubleshooting](https://github.com/LouisHitchcock/FPVGate/blob/v1.9.1/docs/TROUBLESHOOTING.md) |

## Why FPVGate

| | |
|---|---|
| **Hardware-timestamped timing** | C5MK passes use receiver hardware timestamps rather than network arrival time, sampling up to 8 pilots at ~1 kHz each. On average, C5MK is **up to 5 ms more accurate than the industry gold-standard ImmersionRC LapRF system** and delivers **20 ms lower maximum lap-time deviation** than an 8-node RX5808 timer. |
| **Pre-built or DIY** | Buy a pre-assembled, pre-flashed 8-pilot **[FPVGate C5MK AIO (£39.99)](https://fpvgate.xyz/shop)** dispatched from the UK (worldwide shipping) or via [DinDrones (US)](https://dindrones.com/products/fpvgate-c5mk-aio-8-pilot-lap-timer)—or build your own with off-the-shelf ESP32 boards and free browser-flashed firmware. |
| **Works with all FPV video systems** | Supports Analog 5.8 GHz, DJI O3 / O4 / O4 Pro, Walksnail Avatar, and HDZero simultaneously in mixed heats—no transponders on the quad. |
| **Scales with your group** | One pilot on an RX5808 gate, up to eight from one ESP32-C5, Event Mode for club days, and RotorHazard for bigger events. |
| **Event Mode** | Pilot roster, groups, race formats, heat scheduling, and Elo or lap-time seeding, saved on the gate. |
| **Spoken lap times** | Lap times read out by pre-recorded ElevenLabs voices in English, German, Spanish and French, with phonetic pilot names. |
| **Race analysis** | Live standings, gaps, fastest lap, fastest 3 consecutive (RaceGOW), lap and consistency charts, race history and notes. |
| **Visual Marshal** | Review any race on its recorded RSSI graph and correct its laps. |
| **Plug in and fly** | The gate makes its own Wi-Fi network for any phone or laptop, with USB-C networking (Windows and Linux) and wired Ethernet on the Waveshare S3-ETH. |
| **Make it yours** | 23 built-in themes plus custom colours, and an interface in English, German, Spanish, French and Simplified Chinese. |

## From one pilot to a full club event

| | Pilots | Ready-made or DIY hardware |
|---|---|---|
| **Pre-built 8-pilot gate** | Up to 8 simultaneously | **[FPVGate C5MK AIO](https://fpvgate.xyz/shop)** (£39.99 GBP) — pre-assembled ESP32-S3 + ESP32-C5 all-in-one timer, ready out of the box with no soldering or flashing |
| **Solo practice** | 1 | **[FPVGate Novacore AIO](https://fpvgate.xyz/shop)** (£54.99 GBP, pre-built single-pilot), or a DIY ESP32-S3 timer with an SPI-modded RX5808 |
| **DIY 8-pilot racing** | Up to 8 per gate | Any supported ESP32-S3 host wired to an ESP32-C5 receiver running [FPVGate C5MK](https://github.com/LouisHitchcock/FPVGateC5MK) |
| **Club events** | Any size roster | Event Mode with an ESP32-C5: groups of up to eight race in turn, with automatic heat loading, Elo or lap-time seeding, and standings |
| **RotorHazard races** | Up to 8 per C5 / every RH seat | Connect C5MK directly over USB as 8 native RotorHazard nodes, or use the [FPVGate RotorHazard plugin](https://github.com/LouisHitchcock/fpvgate-rh-plugin) over Wi-Fi/Ethernet |

With an ESP32-C5, each pilot gets their own channel, calibration and
results. The gate runs the race itself: each racer finishes at the lap limit,
and the race stops and saves when everyone is done or the heat time runs out,
even with no browser open.

## Screenshots

![FPVGate race screen timing six pilots from one ESP32-C5 receiver, with lap times, gaps and live standings](images/screenshots/v1.9.0/race-multi-pilot.png)

| Event Mode | Race history |
|:---:|:---:|
| ![Event Mode with a 12-pilot roster, three groups, a rotating heat order and Elo ratings](images/screenshots/v1.9.0/event-mode.png) | ![A saved four-pilot race with its timeline, lap table and fastest laps](images/screenshots/v1.9.0/race-history.png) |
| **Calibration** | **Settings** |
| ![Multi-pilot calibration: four pilots' live signals with passes, the selected pilot's Enter and Exit lines, and a card per pilot](images/screenshots/v1.9.0/calibration.png) | ![Lap and announcer settings](images/screenshots/v1.9.0/settings.png) |

<details>
<summary><b>Single-pilot race and phone view</b></summary>
<br>

<p>
  <img src="images/screenshots/v1.9.0/race-single-pilot.png" alt="Single-pilot race with lap times, gaps and race analysis" width="620">
  <img src="images/screenshots/v1.9.0/phone.png" alt="Two-pilot race on a phone" width="200">
</p>

</details>

Screenshots use demo race data.

### Themes

![The same race in six of FPVGate's themes: Material Oceanic, Dracula, Synthwave, Solarized Light, Forest and Night Owl](images/screenshots/v1.9.0/themes.png)

Choose from 23 built-in themes, including Material, Dracula, Monokai, One
Dark, Solarized, Night Owl and Synthwave, or set your own colours, under
**Configuration > User Interface**.

## Get started

### 1. Get the hardware

> [!TIP]
> **Want a ready-to-fly 8-pilot timer?** The **[FPVGate C5MK AIO](https://fpvgate.xyz/shop)**
> (£39.99 GBP) ships pre-assembled and pre-flashed with ESP32-S3 + ESP32-C5
> hardware for up to 8 pilots—no soldering, wiring, or flashing required.
> Dispatched from the UK with worldwide shipping, and stocked in the US by
> [DinDrones](https://dindrones.com/products/fpvgate-c5mk-aio-8-pilot-lap-timer).
> The **[FPVGate Novacore AIO](https://fpvgate.xyz/shop)** (£54.99 GBP) is also
> available for dedicated single-pilot gates.

To build your own:

| Component | Required | Notes |
|---|---|---|
| ESP32-S3 timer board | Yes | [Seeed Studio XIAO ESP32S3](https://wiki.seeedstudio.com/xiao_esp32s3_getting_started/) (recommended), ESP32-S3-DevKitC-1 (8 MB) or [Waveshare ESP32-S3-ETH](docs/WAVESHARE_S3_ETH.md) |
| Receiver | Yes | An RX5808 with the [SPI mod](https://sheaivey.github.io/rx5808-pro-diversity/docs/rx5808-spi-mod.html) for one pilot, or an ESP32-C5 board with a 5 GHz antenna for up to eight |
| MicroSD card | Yes | **Up to 32 GB, formatted FAT32**, for voices, race data and RSSI traces (64 GB+ SDXC cards often stall) |
| 5 V power | Yes | USB or any 5 V source |
| WS2812 RGB LEDs | Optional | 1–2 LEDs for visual feedback |
| Active buzzer | Optional | 3.3–5 V, for beeps |

Wiring diagrams: [XIAO ESP32S3](docs/wiring/Seeed-XIAO-ESP32S3.md) ·
[ESP32-S3-DevKitC-1](docs/wiring/ESP32-S3-DevKitC-1.md) ·
[Waveshare ESP32-S3-ETH](https://github.com/LouisHitchcock/FPVGate/blob/v1.9.1/docs/wiring/Waveshare-ESP32-S3-ETH.md) ·
[ESP32-C5 receiver](docs/C5_MULTI_PILOT.md#wiring).
Free enclosures: **[3D print files](https://fpvgate.xyz/print-files)**.
The [hardware guide](docs/HARDWARE_GUIDE.md) covers components, every board and
the shipping vs community targets.

### 2. Flash the firmware

Open the **[web flasher](https://fpvgate.xyz/flasher)** in Chrome, Edge
or Opera, connect the board over USB, pick your board and press Flash. It
takes 2–3 minutes. Supported boards: **FPVGate C5MK AIO** and **FPVGate Novacore
AIO** (prebuilt), plus community DIY boards Seeed XIAO ESP32S3, ESP32-S3-DevKitC-1,
and Waveshare ESP32-S3-ETH.

Using an ESP32-C5 receiver? Flash it with the
[C5 flasher](https://fpvgate.xyz/c5#flasher) too. After that, FPVGate
can update the C5 over its link from **Configuration > Firmware & backup**.

> [!NOTE]
> **Upgrading from 1.7.x?** Flash once with the web flasher. 1.8 changed the
> partition table, so an over-the-air update from 1.7.x won't work. Later
> updates can go over the air.

<details>
<summary><b>Flash from the command line, or build from source</b></summary>
<br>

Download your board's files from the
[releases page](https://github.com/LouisHitchcock/FPVGate/releases), then:

```bash
esptool.py --chip esp32s3 --port COM3 write_flash -z \
  0x0 [BOARD]-bootloader.bin \
  0x8000 [BOARD]-partitions.bin \
  0xe000 boot_app0.bin \
  0x10000 [BOARD]-firmware.bin \
  0x410000 [BOARD]-littlefs.bin
```

Use the release's board-specific flash instructions. `boot_app0.bin` selects
app0 after a previous OTA update. The Waveshare ESP32-S3-ETH (16 MB) puts the
filesystem at `0x610000`; do not copy the 8 MB offset to that board.

Or build with [PlatformIO](https://platformio.org/):

```bash
git clone --branch v1.9.1 https://github.com/LouisHitchcock/FPVGate.git
cd FPVGate
pio run -e ESP32S3 -t upload      # ESP32-S3-DevKitC-1 (8 MB)
pio run -e ESP32S3 -t uploadfs
```

The [development guide](docs/DEVELOPMENT.md) lists every board target.

</details>

### 3. Connect and race

1. Join the `FPVGate_XXXX` Wi-Fi network (password `fpvgate1`), or plug in
   USB-C on Windows or Linux.
2. Open `http://fpvgate.local` or `http://192.168.4.1` (over USB:
   `http://192.168.7.1`).
3. With an ESP32-C5, set **Configuration > Receiver & battery > Receiver
   Module** to ESP32-C5 Multi-Pilot (fixed on the C5MK AIO) and add your
   pilots under **Pilot & channel**.
4. Set each pilot's channel and calibrate the thresholds in **Calibration**
   ([calibration guide](https://github.com/LouisHitchcock/FPVGate/blob/v1.9.1/docs/CALIBRATION_GUIDE.md)).
5. Start racing, or switch on **Practice Mode** for instant, unlimited laps.

The [getting started guide](docs/GETTING_STARTED.md),
[user guide](docs/USER_GUIDE.md) and
[multi-pilot guide](docs/C5_MULTI_PILOT.md) go into detail.

## How it works

FPVGate tunes a receiver to each pilot's video channel and samples the signal
strength continuously. When the signal rises above **Enter**, a crossing
starts; when it falls below **Exit**, FPVGate records the lap at the peak, the
moment the quad was closest to the gate. An ESP32-C5 receiver hops between up
to eight channels, measuring each one about 1000 times a second.

<details>
<summary><b>All features</b></summary>
<br>

**Timing and racing**
- Up to 8 pilots per gate with an ESP32-C5 receiver, each with their own channel and calibration
- Gate-managed races: per-pilot lap limits, heat time limits and history saved on the gate
- Event Mode: roster, groups, race formats, heat order, Elo or lap-time seeding, standings
- Calibration wizard with ignore regions and editable results; C5 auto-calibrate with preview
- Practice Mode: instant start, unlimited laps, optional save
- Live mid-race threshold / min-lap editing and live Visual Marshal (C5); recalculate laps from the RSSI trace on a saved race
- Discard false laps without losing them, RotorHazard style (C5)
- Edit pilots, seeding and upcoming heats while a heat is running
- Finish lap grace: when heat time runs out, each pilot's next lap still counts
- Event export/import and reusable Event templates saved to the SD card

**Race analysis**
- Live standings with gaps and fastest-lap highlighting
- Fastest 3 consecutive laps (RaceGOW format), best 3 laps and median lap
- Lap time and consistency charts
- Race history with export/import, tagging, naming and notes
- Visual Marshal: review and correct laps on the recorded RSSI graph

**Voice and interface**
- Pre-recorded ElevenLabs voice packs in English, German, Spanish and French, and PiperTTS
- Phonetic name support and configurable announcement formats
- 23 built-in themes plus custom colours
- Interface in English, German, Spanish, French and Simplified Chinese
- OSD overlay for live streaming, and experimental lap times in ExpressLRS goggles

**Connectivity and integration**
- Wi-Fi access point, USB-C networking (Windows and Linux) and wired Ethernet with DHCP, Static IP and `192.168.8.1` fallback (Waveshare S3-ETH)
- Versioned timing API v1 (WebSocket + SSE, replay, UDP discovery, custom gate name) for SlapRF, Lapstream and other clients
- RotorHazard plugin: every pilot, live RSSI, frequencies from RotorHazard, clock sync and lap submission
- Wi-Fi Region setting (up to 20 dBm on the C5MK AIO) and optional ntfy.sh phone notifications with the gate's IP
- Webhooks for race start/stop and laps, with gate LED control
- RGB LED indicators with 10 presets

**Tracks and storage**
- Up to 50 track profiles with distance, images and notes
- SD card storage for audio and race data, with config backup and restore

**Updates and diagnostics**
- Over-the-air updates from a file or straight from fpvgate.xyz
- ESP32-C5 receiver updates over the gate's link, with automatic rollback
- 18-point self-test plus C5 receiver checks

</details>

<details>
<summary><b>Supported channels</b></summary>
<br>

*Analog:*
- **A (Boscam A):** 5865, 5845, 5825, 5805, 5785, 5765, 5745, 5725
- **B (Boscam B):** 5733, 5752, 5771, 5790, 5809, 5828, 5847, 5866
- **E (Boscam E):** 5705, 5685, 5665, 5645, 5885, 5905, 5925, 5945
- **F (Fatshark):** 5740, 5760, 5780, 5800, 5820, 5840, 5860, 5880
- **R (Raceband):** 5658, 5695, 5732, 5769, 5806, 5843, 5880, 5917
- **L (Lowband):** 5362, 5399, 5436, 5473, 5510, 5547, 5584, 5621

*Digital:*
- **DJI:** v1-25, v1-25CE, v1_50, 03/04-20, 03/04-20CE, 03/04-40, 03/04-40CE, 04-R
- **HDZero:** R, E, F, CE
- **Walksnail:** R, 25, 25CE, 50

The ESP32-C5 receiver covers 5180–5917 MHz, so Boscam E7 and E8 need an RX5808.

</details>

## FAQ

**Does FPVGate sell a fully assembled 8-pilot lap timer?**
Yes. The **[FPVGate C5MK AIO](https://fpvgate.xyz/shop)** (£39.99 GBP) is a
complete, pre-assembled, pre-flashed all-in-one timer combining the ESP32-S3
host and ESP32-C5 8-pilot receiver on one board. Plug in USB-C power, connect
your phone or laptop to its Wi-Fi hotspot, and fly. (The **FPVGate Novacore
AIO** is our separate single-pilot pre-built unit; choose the **C5MK AIO** for
multi-pilot / up to 8 pilots.)

**Where does FPVGate ship from? Is there UK / US availability?**
Orders from the [official FPVGate Shop](https://fpvgate.xyz/shop) are
dispatched directly from the **United Kingdom** (priced in GBP £) with tracked
UK and worldwide shipping. Pilots in the United States can also order the
FPVGate C5MK AIO from [DinDrones](https://dindrones.com/products/fpvgate-c5mk-aio-8-pilot-lap-timer).

**Does it work with DJI O3/O4, Walksnail, HDZero and Analog at the same time?**
Yes. FPVGate measures 5.8 GHz RF signal strength (5180–5917 MHz on the C5MK
receiver) rather than decoding video, and includes built-in channel presets for
**Analog 5.8 GHz (Raceband, Fatshark, Boscam, Lowband), DJI (v1, O3, O4, O4
Pro), HDZero, and Walksnail Avatar**. Mixed digital and analog pilots can race
in the same heat with **no transponders or extra hardware on the drones**.

**How accurate is FPVGate?**
On average, FPVGate C5MK is **up to 5 ms more accurate than the industry
gold-standard ImmersionRC LapRF system**, and its maximum lap-time deviation
averages **20 ms lower than an 8-node RX5808 timer's**. Each pass is timed at
the peak of the signal using hardware timestamps from the receiver (~1,000
samples/second per pilot across 8 slots).

**How many pilots can it time?**
Up to **8 pilots simultaneously** from one gate with the **FPVGate C5MK AIO**
or a DIY ESP32-C5 receiver, or 1 pilot with an RX5808 / Novacore AIO. Built-in
Event Mode runs larger club rosters as groups of up to 8 that race in turn.

**Does it display live lap times and save session history on a phone or laptop?**
Yes. The gate creates its own Wi-Fi network (and supports USB-C networking and
wired Ethernet on the Waveshare S3-ETH) serving a mobile- and desktop-friendly
browser interface—no app store download required. All lap times, race history,
consistency charts, Visual Marshal RSSI graphs, and track profiles are stored
locally on the gate's microSD card and can be exported anytime.

**Do I need a Raspberry Pi or RotorHazard?**
No. FPVGate is a standalone timer with its own web interface, Practice Mode,
spoken lap times, and Event Mode. If your club runs RotorHazard, FPVGate C5MK
also connects directly over USB as 8 native RotorHazard nodes or joins over
the network through the [RotorHazard plugin](docs/ROTORHAZARD_INTEGRATION.md).

**What do I need to build a DIY gate?**
An ESP32-S3 board, a receiver (an ESP32-C5 for up to 8 pilots or an SPI-modded
RX5808 for 1 pilot), a FAT32 microSD card (up to 32 GB) and 5 V power. Flash
it from Chrome or Edge with the [web flasher](https://fpvgate.xyz/flasher).

**How is FPVGate related to PhobosLT?**
FPVGate began as a fork of [PhobosLT](https://github.com/phobos-/PhobosLT)
and has since added 8-pilot ESP32-C5 timing (FPVGate C5MK), Practice Mode,
Event Mode, spoken lap times, race analysis, the Visual Marshal, USB
networking, over-the-air updates, Timing API v1, and RotorHazard integration.

## Documentation

| Guide | Contents |
|---|---|
| [Getting started](docs/GETTING_STARTED.md) | Choosing hardware, SD card, flashing and first race |
| [Hardware guide](docs/HARDWARE_GUIDE.md) | Prebuilt quick-cards, shipping vs community boards, wiring diagrams |
| [3D print files](https://github.com/LouisHitchcock/FPVGate/blob/v1.9.1/docs/3D_PRINTS.md) | Enclosures per board, print settings ([fpvgate.xyz/print-files](https://fpvgate.xyz/print-files)) |
| [Networking](https://github.com/LouisHitchcock/FPVGate/blob/v1.9.1/docs/NETWORKING.md) | Wi-Fi AP/station, USB `192.168.7.1`, Ethernet DHCP / Static IP / `192.168.8.1` |
| [Settings reference](https://github.com/LouisHitchcock/FPVGate/blob/v1.9.1/docs/SETTINGS_REFERENCE.md) | Every Configuration page, control, default and range |
| [Calibration guide](https://github.com/LouisHitchcock/FPVGate/blob/v1.9.1/docs/CALIBRATION_GUIDE.md) | Enter/Exit, peak timing, wizard, C5 auto-calibrate, Visual Marshal |
| [User guide](docs/USER_GUIDE.md) | Racing, history, analysis, LEDs, overlays and updates |
| [Multi-pilot with an ESP32-C5](docs/C5_MULTI_PILOT.md) | C5MK 1.3.1 wiring (c5mkaio vs xiaoc5), setup and racing for up to eight pilots |
| [Event Director](docs/EVENT_DIRECTOR_UI.md) | Club events, Node Editor, gate-managed heats |
| [RotorHazard integration](docs/ROTORHAZARD_INTEGRATION.md) | Connecting FPVGate to RotorHazard |
| [Timing API v1](https://github.com/LouisHitchcock/FPVGate/blob/v1.9.1/docs/FPVGATE_API_V1.md) | WebSocket/SSE API for SlapRF, Lapstream and custom clients |
| [Troubleshooting](https://github.com/LouisHitchcock/FPVGate/blob/v1.9.1/docs/TROUBLESHOOTING.md) | SD cards, networking, C5 link, OTA recovery, calibration |
| [Features](docs/FEATURES.md) | In-depth feature documentation |
| [Development](docs/DEVELOPMENT.md) · [Release process](docs/RELEASE_PROCESS.md) | Building from source, contributing and publishing |
| [Changelog](CHANGELOG.md) | Every release |

C5 race completion, history saving and Event progression run on the gate, even
with no browser open. Spoken announcements need an open browser page.
Engineering and test reports live in [docs/engineering](https://github.com/LouisHitchcock/FPVGate/tree/v1.9.1/docs/engineering/).

## What's new in 1.9.1

- **Practice Mode**: instant start with no countdown, lap limit or heat timer; a fixed 63-lap ring buffer per pilot (zero RAM growth) and an optional **Save Practice Session**
- **Lap discard (C5)**: mark a false lap with ✕ and it stops counting but stays on record, struck through, with **Restore** to bring it back. Saved with the race and shown in History and Visual Marshal
- **Event edits mid-race**: change pilots, seeding and upcoming heats while a heat runs; edits save when it stops
- **Live race editing (C5)**: change Enter/Exit, pilot names and Min Lap Time mid-race and double-click a pilot to marshal the race so far. **Recalculate Laps** from the SD RSSI trace works in Visual Marshal on a saved race
- **Reworked announcer**: *Prefix Before Time* (None / Pilot Name / Channel "R1" / Pilot Number), *Time Detail*, live **Sample Callout** and **Test Callout**
- **SD resilience**: one shared SD lock, streaming trace writes, and a **Discard & Reset** escape hatch if a card stalls during save. Use microSD up to 32 GB, FAT32
- **Ethernet**: Static IP, configurable DHCP fallback timeout (default 45 s) and automatic `192.168.8.1` fallback on the Waveshare S3-ETH
- **Custom gate name** and **API v1** additions: S3-side spectrum scan over the API WebSocket (works with C5MK 1.3.1), expanded CORS, webhooks over Ethernet and AP
- **C5MK 1.3.1** pairing, including the dedicated `c5mkaio` board image for the C5MK AIO
- **Wi-Fi Region**: Worldwide (16 dBm), UK / EU (18 dBm), US and AU / NZ (20 dBm). Higher power applies to the C5MK AIO; other boards stay at 11 dBm
- **SD card setup from the gate**: the browser downloads the official voice packs and installs them on the gate's FAT32 card
- **Events**: finish lap grace, **Confirm & Next Heat** from the Race tab, the finished heat stays on screen until Next Heat, and Event export/import with SD-card templates
- **Phone notifications (ntfy.sh)**: optional push notification with a link to the gate's IP when it joins Wi-Fi
- **Lap times in your goggles (experimental)**: one pilot's laps on the ExpressLRS backpack OSD
- **Reliability**: scored C5 heats stop at the 64-crossing limit instead of losing laps, race history is paged so 1,000 races use no extra memory, saves are checked before they replace old files, and an interrupted filesystem update shows a recovery page
- Firmware for the six shipping boards is published to Cloudflare R2, with pre-releases listed separately

### Introduced in 1.9.0

- **Up to 8 pilots per gate** with an ESP32-C5 receiver running FPVGate C5MK
- **Event Mode** for club events: groups, formats, heat scheduling and seeding
- **Gate-managed races** that finish and save on the gate, even with no browser open
- **RotorHazard plugin 2** support: every pilot, live RSSI and frequencies from RotorHazard
- **New boards:** FPVGate C5MK AIO and Waveshare ESP32-S3-ETH with wired Ethernet

The [changelog](CHANGELOG.md) covers every release.

## Contribute

External pull requests are welcome. Help improve the embedded web UI, add tests, clarify the guides or test a firmware change on your board. Start with the [contribution guide](https://github.com/LouisHitchcock/FPVGate/blob/v1.9.1/CONTRIBUTING.md), [development setup](docs/DEVELOPMENT.md) and [architecture](https://github.com/LouisHitchcock/FPVGate/blob/v1.9.1/docs/ARCHITECTURE.md).

Browse [good first issues](https://github.com/LouisHitchcock/FPVGate/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22), [help wanted](https://github.com/LouisHitchcock/FPVGate/issues?q=is%3Aissue+is%3Aopen+label%3A%22help+wanted%22) and the [development roadmap](https://github.com/LouisHitchcock/FPVGate/blob/v1.9.1/ROADMAP.md). Use [Discord](https://discord.gg/XwammuWCCj) for informal help or tester coordination. The [C5MK firmware repository](https://github.com/LouisHitchcock/FPVGateC5MK) handles receiver development.

## Community

- **Chat and help:** [Discord](https://discord.gg/XwammuWCCj)
- **Bugs and feature requests:** [GitHub Issues](https://github.com/LouisHitchcock/FPVGate/issues)
- **Support development:** [Ko-fi](https://ko-fi.com/louishitchcock), or
  [buy a gate](https://fpvgate.xyz/shop)

If FPVGate is useful to you, a ⭐ helps other pilots find it.

## Credits

FPVGate is a heavily modified fork of [PhobosLT](https://github.com/phobos-/PhobosLT)
by phobos-, which provided the foundation for RSSI lap timing. Portions of the
timing logic are inspired by [RotorHazard](https://github.com/RotorHazard/RotorHazard).
[CONTRIBUTORS.md](CONTRIBUTORS.md) lists everyone who has contributed.

## Licence

[CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/): free to
share and adapt for non-commercial use, with attribution, under the same
licence. See [LICENSE](LICENSE).
