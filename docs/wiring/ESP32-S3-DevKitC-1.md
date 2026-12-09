# ESP32-S3-DevKitC-1 (N8, 8 MB) wiring

![ESP32-S3-DevKitC-1 + RX5808 or ESP32-C5 wiring diagram](diagrams/devkitc1-rx5808-c5mk.svg)

| | |
| --- | --- |
| Status | **Official shipping board** (FPVGate v1.9.1) |
| Firmware environment | `ESP32S3` (flasher: *ESP32-S3 DevKitC-1 (8MB Flash)*) |
| Flash layout | 8 MB, filesystem at `0x410000` |
| USB networking | Yes, on the native USB port (`http://192.168.7.1`) |
| Battery monitoring | **Compiled in** (`targets/ESP32S3.ini` sets `-DENABLE_BATTERY_TEST=1`); divider on GPIO1 |

GPIO numbers are the silkscreen GPIO names, not physical header positions.

## Pin map

| Signal | GPIO |
| --- | --- |
| RX5808 RSSI | 4 |
| RX5808 CH1 / DATA | 10 |
| RX5808 CH2 / SELECT (LE) | 11 |
| RX5808 CH3 / CLOCK | 12 |
| microSD CS / SCK / MOSI / MISO | 39 / 36 / 35 / 37 |
| External status LED | 2 |
| WS2812 data (2 LEDs) | 5 |
| Active buzzer | 6 |
| Battery divider midpoint | 1 |
| C5 link: S3 TX to C5 RX | 43 |
| C5 link: S3 RX from C5 TX | 44 |

For the C5 side of the link, see the
[C5 receiver pin table](../C5_MULTI_PILOT.md#wiring): XIAO C5 uses D4/GPIO23
(RX) and D5/GPIO24 (TX) with the `xiaoc5` image; a C5-Zero uses GPIO4 (RX) and
GPIO5 (TX). Cross TX to RX and share ground.

## Notes

- **Use the N8 module without octal PSRAM.** GPIO35-37 (SD) are used by octal
  PSRAM on N8R8 / N16R8 modules. The build deliberately does not enable PSRAM.
- GPIO3 is a strapping pin, which is why RSSI is on GPIO4.
- **Battery monitoring is on by default for this target.** Fit a divider on
  GPIO1 before enabling it in **Configuration > Receiver & battery**
  and set the ratio to match. The default ratio of 2.0 is for a 1S pack only;
  see [Battery monitoring](../BATTERY_MONITORING.md).
- RX5808 and C5 pins do not overlap on this board, but only the receiver chosen
  in **Receiver Module** is used.
- The I2S speaker (MAX98357A) path is disabled in v1.9.1; GPIO16/17/18 are not
  used.
- microSD: **up to 32 GB, formatted FAT32**, with 3.3 V at the card.

## Power

Regulated 5 V supply, common ground, 3.3 V logic on every GPIO. Power the
RX5808 carrier and any C5 board from 5 V to their own specification.

## Build from source

```sh
pio run -e ESP32S3 -t upload
pio run -e ESP32S3 -t uploadfs
```

Enclosure: [DevKitC-1 + RX5808 print files](https://fpvgate.xyz/print-files.html).
See also the [hardware guide](../HARDWARE_GUIDE.md) and
[calibration guide](../CALIBRATION_GUIDE.md).
