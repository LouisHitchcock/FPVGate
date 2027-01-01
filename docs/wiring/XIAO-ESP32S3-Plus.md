# Seeed Studio XIAO ESP32S3 Plus wiring

![XIAO ESP32S3 (Plus) + RX5808 wiring diagram](diagrams/xiao-s3-rx5808.svg)

| | |
| --- | --- |
| Status | **Community / custom target** (expert mode in the flasher; not a release package) |
| Firmware environment | `XIAOS3Plus` (flasher: *XIAO ESP32S3 Plus (16MB Flash)*) |
| Flash layout | 16 MB, filesystem at `0x610000` |
| USB networking | No (Wi-Fi and USB CDC serial only) |
| Battery monitoring | Compiled in; GPIO1 / D0 |

The Plus uses the same signal mapping as the standard
[XIAO ESP32S3](Seeed-XIAO-ESP32S3.md); only the flash layout and build flags
differ. Never flash the 8 MB `SeeedXIAOESP32S3` image's filesystem offset onto
a Plus, or the 16 MB image onto a standard XIAO.

## Pin map

| Signal | XIAO label | ESP32-S3 GPIO |
| --- | --- | --- |
| RX5808 RSSI | D2 | GPIO3 |
| RX5808 CH1 / DATA | D4 | GPIO5 |
| RX5808 CH2 / SELECT (LE) | D5 | GPIO6 |
| RX5808 CH3 / CLOCK | D3 | GPIO4 |
| microSD CS / SCK / MOSI / MISO | D1 / D8 / D9 / D10 | GPIO2 / 7 / 8 / 9 |
| Active buzzer | D6 | GPIO43 |
| WS2812 data (2 LEDs) | D7 | GPIO44 |
| Battery divider midpoint | D0 | GPIO1 |
| Onboard user LED | - | GPIO21 |
| C5 link: S3 TX / RX | D3 / D4 | GPIO4 / GPIO5 |

## Notes

- RX5808 and C5 share D3/D4: wire one receiver type at a time
  ([XIAO S3 + C5 diagram](diagrams/xiao-s3-c5mk.svg)).
- Check your module's markings: the 8 MB XIAO S3 and the 16 MB Plus need
  different images.
- microSD: **up to 32 GB, formatted FAT32**.

## Build from source

```sh
pio run -e XIAOS3Plus -t upload
pio run -e XIAOS3Plus -t uploadfs
```

See the [hardware guide](../HARDWARE_GUIDE.md) for power and assembly checks.
