# ESP32-S3 Super Mini (4 MB) wiring

![ESP32-S3 Super Mini + RX5808 wiring diagram](diagrams/supermini-rx5808.svg)

| | |
| --- | --- |
| Status | **Community / custom target** (expert mode in the flasher; not a release package; not recommended for new builds) |
| Firmware environment | `ESP32S3SuperMini` (flasher: *ESP32-S3 Super Mini (4MB Flash)*) |
| Flash layout | 4 MB, filesystem at `0x290000` |
| USB networking | No (Wi-Fi and USB CDC serial only) |
| Battery monitoring | Not compiled in |

## Pin map

| Signal | GPIO |
| --- | --- |
| RX5808 RSSI | 3 |
| RX5808 CH1 / DATA | 6 |
| RX5808 CH2 / SELECT (LE) | 7 |
| RX5808 CH3 / CLOCK | 4 |
| microSD CS / SCK / MOSI / MISO | 8 / **2** / 10 / 9 |
| Status LED definition | **2** (same pin as SD SCK) |
| WS2812 data (2 LEDs) | 1 |
| Active buzzer | 5 |
| Battery pin definition (unused) | 0 |

## Notes

- **GPIO2 is shared.** `config.h` defines GPIO2 as both `PIN_LED` and
  `PIN_SD_SCK`. Wire the SD card's SCK to GPIO2 and do **not** attach an
  external status LED to it.
- GPIO0 and GPIO3 are strapping pins. GPIO0 is defined as `PIN_VBAT`, but
  battery monitoring is not enabled for this target.
- Board quality varies between suppliers and some revisions brown out under
  load. Prefer the [XIAO ESP32S3](Seeed-XIAO-ESP32S3.md) or
  [DevKitC-1](ESP32-S3-DevKitC-1.md) for new builds.
- microSD: **up to 32 GB, formatted FAT32**.

## Build from source

```sh
pio run -e ESP32S3SuperMini -t upload
pio run -e ESP32S3SuperMini -t uploadfs
```
