# FPVGate documentation (v1.9.1)

These guides describe **FPVGate v1.9.1 (stable)** paired with **FPVGate C5MK
1.3.1**. Stable firmware for prebuilt FPVGate AIOs and featured community DIY boards is built and published to
Cloudflare R2 automatically (`.github/workflows/publish-firmware-r2.yml`) and is
installed with the [web flasher](https://fpvgate.xyz/flasher.html) or the
in-app updater.

## Quick navigation

| Topic | Guides |
| --- | --- |
| **Prebuilt hardware** | [FPVGate C5MK AIO](HARDWARE_GUIDE.md#fpvgate-c5mk-aio) · [FPVGate Novacore AIO](HARDWARE_GUIDE.md#fpvgate-novacore-aio) |
| **DIY builds** | [Hardware guide](HARDWARE_GUIDE.md) · [Wiring diagrams](HARDWARE_GUIDE.md#diy-wiring-diagrams) · [3D print files](3D_PRINTS.md) ([fpvgate.xyz/print-files.html](https://fpvgate.xyz/print-files.html)) |
| **First setup** | [Getting started](GETTING_STARTED.md) · [Networking](NETWORKING.md) · [SD card setup](SD_CARD_MIGRATION_GUIDE.md) |
| **Settings** | [Settings reference](SETTINGS_REFERENCE.md): all 13 Configuration pages, every control, default and range |
| **Accurate laps** | [Calibration guide](CALIBRATION_GUIDE.md) · [ESP32-C5 multi-pilot](C5_MULTI_PILOT.md) |
| **Racing** | [User guide](USER_GUIDE.md) · [Features](FEATURES.md) · [Gate race completion](GATE_RACE_COMPLETION.md) |
| **Streaming** | [OBS overlays](USER_GUIDE.md#overlays-obs) · [Custom overlays](CUSTOM_OVERLAYS.md) |
| **Events** | [Event Director & Node Editor](EVENT_DIRECTOR_UI.md) · [Gate-managed Event progression](GATE_EVENT_PROGRESSION.md) |
| **External timing & APIs** | [RotorHazard](ROTORHAZARD_INTEGRATION.md) · [Timing API v1 (SlapRF / Lapstream)](FPVGATE_API_V1.md) · [Race results API](RACE_RESULTS_API.md) · [ELRS race control](ELRS_RACE_CONTROL.md) · [ELRS goggle lap times](ELRS_BACKPACK_OSD.md) · [ELRS audit](ELRS_AUDIT_20261224.md) |
| **Problems** | [Troubleshooting](TROUBLESHOOTING.md) |

## Wiring references

Each page starts with a colour-coded SVG diagram.

| Board | Status | Page |
| --- | --- | --- |
| Seeed XIAO ESP32S3 (community DIY; same pin map as Novacore AIO) | Community DIY | [wiring/Seeed-XIAO-ESP32S3.md](wiring/Seeed-XIAO-ESP32S3.md) |
| XIAO S3 + ESP32-C5 (c5mkaio vs xiaoc5) | Community DIY | [C5_MULTI_PILOT.md#wiring](C5_MULTI_PILOT.md#wiring) |
| ESP32-S3-DevKitC-1 (8 MB) | Community DIY | [wiring/ESP32-S3-DevKitC-1.md](wiring/ESP32-S3-DevKitC-1.md) |
| Waveshare ESP32-S3-ETH | Community DIY | [wiring/Waveshare-ESP32-S3-ETH.md](wiring/Waveshare-ESP32-S3-ETH.md) · [board guide](WAVESHARE_S3_ETH.md) |
| XIAO ESP32S3 Plus | Community | [wiring/XIAO-ESP32S3-Plus.md](wiring/XIAO-ESP32S3-Plus.md) |
| ESP32-S3 Super Mini | Community | [wiring/ESP32-S3-SuperMini.md](wiring/ESP32-S3-SuperMini.md) |
| LilyGO T-Energy S3 | Community | [wiring/LilyGO-T-Energy-S3.md](wiring/LilyGO-T-Energy-S3.md) |
| Waveshare ESP32-S3-LCD-2 | Community | [wiring/Waveshare-ESP32-S3-LCD-2.md](wiring/Waveshare-ESP32-S3-LCD-2.md) · [power button](POWER_SWITCH.md) |

## More guides

- [USB networking](USB_NETWORKING.md) (implementation and diagnostics)
- [Battery monitoring](BATTERY_MONITORING.md)
- [Voice packs](MULTI_VOICE_SETUP.md) and [voice generation](VOICE_GENERATION_README.md)
- [C5 link / integration contract](C5_RF_NODE_AGENT_SPEC.md)
- [Retry watchdog](RETRY_WATCHDOG.md)

## Development and testing

- [Contributing](../CONTRIBUTING.md) ? [Architecture](ARCHITECTURE.md)

- [Development](DEVELOPMENT.md) · [Release process](RELEASE_PROCESS.md) · [Repository layout](REPOSITORY_LAYOUT.md)
- [Tools](../tools/README.md) · [Validation plan](../tools/VALIDATION_PLAN.md) · [Reliability runbook](../tools/RELIABILITY_RUNBOOK.md)
- [Native harnesses](../tests/native/README.md)
- [DEBUG implementation](../lib/DEBUG/README.md) · [USB implementation/provenance](../lib/USBNET/README.md)
- [Independent Discord worker](../integrations/discord-bot/README.md)

## Engineering reports and history

Dated investigations, bench hand-offs, soak tests and release qualification
notes live in **[docs/engineering/](engineering/)**. They record what was true
when they were written; paths, versions and pending items in them are not
current instructions.

| Report | Topic |
| --- | --- |
| [MULTI_PILOT_REVIEW](engineering/MULTI_PILOT_REVIEW.md) | Multi-pilot integration review |
| [RH_POST_SOAK_INVESTIGATION](engineering/RH_POST_SOAK_INVESTIGATION.md) | RotorHazard post-soak experiments (25 Oct 2026) |
| [ETHERNET_RESTART_INVESTIGATION](engineering/ETHERNET_RESTART_INVESTIGATION.md) | Ethernet restart behaviour |
| [C5_UART_INVESTIGATION](engineering/C5_UART_INVESTIGATION.md) · [C5_UART_BENCH_HANDOFF](engineering/C5_UART_BENCH_HANDOFF.md) | C5 UART link |
| [SLAPRF_TUNING_STUDY](engineering/SLAPRF_TUNING_STUDY.md) | SlapRF timing study |
| [FULL_RACE_DAY_20261107](engineering/FULL_RACE_DAY_20261107.md) | Full race-day test |
| [HANDOFF_20261108](engineering/HANDOFF_20261108.md) · [MEMORY_COMPARISON_20261108](engineering/MEMORY_COMPARISON_20261108.md) · [PR26_AND_MEMORY_20261108](engineering/PR26_AND_MEMORY_20261108.md) · [RELEASE_QUALIFICATION_20261108](engineering/RELEASE_QUALIFICATION_20261108.md) | 8 Nov 2026 hand-off, memory and qualification |
| [HISTORY_FILTERS_20261109](engineering/HISTORY_FILTERS_20261109.md) · [RACE_IMPORT_20261109](engineering/RACE_IMPORT_20261109.md) | History filters and race import |
| [RC3_CORRECTIVE_VALIDATION](engineering/RC3_CORRECTIVE_VALIDATION.md) | RC3 corrective validation |
| [DOCUMENTATION_REVIEW](engineering/DOCUMENTATION_REVIEW.md) | Earlier documentation review |
| [LILYGO_TENERGY_S3_WIRING](engineering/LILYGO_TENERGY_S3_WIRING.md) · [CHANGES](engineering/LILYGO_TENERGY_S3_CHANGES.md) · [VERIFICATION](engineering/LILYGO_TENERGY_S3_VERIFICATION.md) | Historical LilyGO notes (current page: [wiring/LilyGO-T-Energy-S3.md](wiring/LilyGO-T-Energy-S3.md)) |
| [archive/USB_NETWORKING_INVESTIGATION](archive/USB_NETWORKING_INVESTIGATION.md) | Superseded USB networking diary |

The root [changelog](../CHANGELOG.md) and versioned notes under `release/`
describe each release. [Contributors](../CONTRIBUTORS.md) records attribution.

## Source of truth

Pins and config schema: `lib/CONFIG/config.h`. Build features:
`targets/*.ini` and `platformio.ini`. HTTP contracts:
`lib/WEBSERVER/webserver.cpp` and `lib/WEBSERVER/api_v1.cpp`. Settings UI:
`data/index.html` and `data/settings-ui.js`. Packaging:
`tools/package_release.py`.
