# Seeed Studio XIAO ESP32S3 wiring

![XIAO ESP32S3 + RX5808 wiring diagram](diagrams/xiao-s3-rx5808.svg)

| | |
| --- | --- |
| Status | **Official shipping board** (FPVGate v1.9.1) |
| Firmware environment | `SeeedXIAOESP32S3` (flasher: *Seeed Studio XIAO ESP32S3 (8MB)*) |
| Flash layout | 8 MB, filesystem at `0x410000` |
| USB networking | Yes (`http://192.168.7.1`) |
| Battery monitoring | Compiled in; needs an external divider on D0 |

The same pin map is used internally by the prebuilt **FPVGate Novacore AIO**
(factory-wired) and by the [XIAO ESP32S3 Plus](XIAO-ESP32S3-Plus.md). Want up to
eight pilots? Wire an ESP32-C5 instead of the RX5808:
[XIAO S3 + C5 diagram](diagrams/xiao-s3-c5mk.svg) and the
[C5 multi-pilot guide](../C5_MULTI_PILOT.md#wiring).

## Pin map

| Signal | XIAO label | ESP32-S3 GPIO |
| --- | --- | --- |
| RX5808 RSSI | D2 | GPIO3 |
| RX5808 CH1 / DATA | D4 | GPIO5 |
| RX5808 CH2 / SELECT (LE) | D5 | GPIO6 |
| RX5808 CH3 / CLOCK | D3 | GPIO4 |
| microSD CS | D1 | GPIO2 |
| microSD SCK | D8 | GPIO7 |
| microSD MOSI | D9 | GPIO8 |
| microSD MISO | D10 | GPIO9 |
| Active buzzer | D6 | GPIO43 |
| WS2812 / NeoPixel data (2 LEDs) | D7 | GPIO44 |
| Battery divider midpoint | D0 | GPIO1 |
| Onboard user LED | - | GPIO21 |
| C5 link: S3 TX to C5 RX | D3 | GPIO4 |
| C5 link: S3 RX from C5 TX | D4 | GPIO5 |

## Notes

- **RX5808 or C5, not both.** The C5 UART uses D3/D4, the same pins as RX5808
  CLOCK/DATA. Disconnect the RX5808 control wires before fitting a C5.
- **D-labels are board-local.** XIAO C5 D4/D5 are GPIO23/24, not the S3's
  GPIO5/6.
- The bare XIAO has **no battery divider** on D0. Fit R1/R2 before connecting a
  battery lead; see [Battery monitoring](../BATTERY_MONITORING.md).
- microSD: **up to 32 GB, formatted FAT32**, with 3.3 V at the card.
- Use a 330 Ω series resistor on the NeoPixel data line and a 470-1000 µF
  capacitor across the LED supply.

## Power

Use a regulated 5 V supply (USB-C or the 5V pad), a common ground for every
module, and 3.3 V logic on every GPIO. Power the RX5808 carrier to its own
regulator specification; most carriers accept 5 V. Keep buzzers within the
GPIO drive rating or switch them with a transistor.

## Build from source

```sh
pio run -e SeeedXIAOESP32S3 -t upload
pio run -e SeeedXIAOESP32S3 -t uploadfs
```

Back up races before any filesystem upload. Enclosures for this board:
[3D print files](https://fpvgate.xyz/print-files.html) (XIAO + RX5808 and
XIAO + Novacore cases). See also the [hardware guide](../HARDWARE_GUIDE.md) and
the [calibration guide](../CALIBRATION_GUIDE.md).
