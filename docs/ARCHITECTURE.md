# FPVGate architecture

FPVGate runs on the ESP32-S3. It owns race state, lap timing, device configuration, storage and the browser UI. In a C5 setup, [C5MK](https://github.com/LouisHitchcock/FPVGateC5MK) owns RF acquisition and sends timestamped measurements. A conventional receiver uses the local RX5808 path.

```mermaid
flowchart LR
  RX[RX5808] --> LT[Conventional LapTimer]
  C5[C5MK receiver] -->|UART scan records| CLK[C5Link and clock mapping]
  CLK --> MP[C5MultiPilot crossing detection]
  MP --> RC[C5RaceControl]
  LT --> WEB[HTTP and SSE]
  RC --> HIST[Race history and traces]
  RC --> EVT[Event Director]
  HIST --> STORE[LittleFS or SD]
  EVT --> STORE
  RC --> WEB
  WEB <-->|Commands and events| UI[Embedded browser UI]
  WEB --> RH[RotorHazard plugin]
```

## Start-up and tasks

[`src/main.cpp`](../src/main.cpp) contains Arduino `setup()` and `loop()`. Setup brings up LittleFS and logging, loads configuration, initialises the selected receiver and board peripherals, attaches race and storage services, then starts the web or serial node path as applicable. The C5 UART starts late so prior peripheral initialisation cannot take its pins.

On a C5 configuration, a dedicated, higher-priority core 1 task polls the UART and processes per-pilot samples at roughly millisecond cadence. The Arduino loop handles resulting race work and polls device services. The background worker and optional LCD task run on core 0. The async web server runs callbacks outside the Arduino loop. Keep slow SD and HTTP work out of sample handling and preserve cross-task ownership, queue bounds and SSE locking.

## Timing and race ownership

| Source | Responsibility |
| --- | --- |
| [RX5808](../lib/RX5808) and [LapTimer](../lib/LAPTIMER) | Local RSSI acquisition and conventional crossing and lap timing |
| [C5Link](../lib/C5LINK/c5link.cpp) | UART decode, checksums, sample queues and C5-to-host clock mapping |
| [C5MultiPilot](../lib/C5LINK/c5multipilot.cpp) | Per-pilot thresholds, peak and crossing processing |
| [C5RaceControl](../lib/RACECONTROL/c5racecontrol.cpp) | Queue and apply race commands, freeze active settings, complete and persist races |
| [Event Director](../lib/EVENTDIRECTOR/eventdirector.cpp) | Heat selection and progression, gate-managed event results and journals |
| [Race history](../lib/RACEHISTORY) and [Track Manager](../lib/TRACKMANAGER) | Results, trace sidecars and track data |

C5 crossings are derived from sample time mapped to the S3 clock. UART arrival time, HTTP delivery time and the browser graph’s display interval are different clocks or observations. The firmware owns history for gate-managed races. Browser clients should observe completion and avoid a duplicate save. See [C5 integration](C5_MULTI_PILOT.md), [race completion](GATE_RACE_COMPLETION.md) and [event progression](GATE_EVENT_PROGRESSION.md).

## Interfaces and persistence

- [Web server](../lib/WEBSERVER/webserver.cpp) serves HTTP on port 80, including the [embedded frontend](../data), settings, diagnostics and race routes. The live transport is server-sent events on `/events`. RotorHazard consumes `/api/rh/events` separately. [Timing API v1](FPVGATE_API_V1.md) serves WebSocket at `/api/v1/ws` and SSE at `/api/v1/events`. Consult the route registrations and clients for payloads.
- Wi-Fi, [USB networking](USB_NETWORKING.md) and [Ethernet](WAVESHARE_S3_ETH.md) attach according to the target. Use the [user guide](USER_GUIDE.md) for timer linking and [RotorHazard integration](ROTORHAZARD_INTEGRATION.md) for plugin or serial node operation. [Webhooks](../lib/WEBHOOK) and [ELRS Backpack](ELRS_RACE_CONTROL.md) provide additional integration paths.
- [Configuration](../lib/CONFIG) stores the EEPROM schema and migrations alongside board defaults and pin definitions. Preserve imports and the defaults for older saved configuration. [Storage](../lib/STORAGE/storage.cpp) manages LittleFS and SD, with use depending on board, data type and storage selection. The frontend image is staged from editable `data/` by [gzip_assets.py](../scripts/gzip_assets.py). It is flashed separately from the application during development.
- Stable S3 updates are selected by board from the Cloudflare firmware index. The browser fetches the matched app and filesystem and passes them to the gate. C5 receiver updates use a separate release feed. See [release verification](RELEASE_PROCESS.md).
- The root [PlatformIO configuration](../platformio.ini) selects the active [board environments](../targets). Review partition sizes, PSRAM and enabled peripherals when changing board or build definitions. See [development](DEVELOPMENT.md#build-targets) for packaged and retained targets.
