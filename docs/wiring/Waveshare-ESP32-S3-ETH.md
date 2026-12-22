# Waveshare ESP32-S3-ETH wiring

![Waveshare ESP32-S3-ETH + RX5808 or ESP32-C5 wiring diagram](diagrams/waveshare-s3-eth-c5mk.svg)

| | |
| --- | --- |
| Status | **Official shipping board** (FPVGate v1.9.1) |
| Firmware environment | `WaveshareS3ETH` (flasher: *Waveshare ESP32-S3-ETH (16MB, Ethernet)*) |
| Flash layout | 16 MB, 3 MB app slots, filesystem at `0x610000` |
| Network | Wired Ethernet (W5500, 10/100, optional PoE module), Wi-Fi, USB networking |
| Battery monitoring | Not compiled into the stock build |

Everything you wire is on the left-hand header. Pin numbers are as printed on
[Waveshare's pinout](https://www.waveshare.com/wiki/ESP32-S3-ETH). microSD,
Ethernet and the RGB LED are on the board. For network setup (DHCP, Static IP
and the `192.168.8.1` fallback) see [Networking](../NETWORKING.md#wired-ethernet-waveshare-esp32-s3-eth)
and the [board guide](../WAVESHARE_S3_ETH.md).

## Pin map: what you wire

| Function | GPIO | Header pin |
| --- | --- | --- |
| RX5808 RSSI | GPIO1 | 25 |
| RX5808 CH1 / DATA | GPIO15 | 29 |
| RX5808 CH2 / SELECT (LE) | GPIO16 | 32 |
| RX5808 CH3 / CLOCK | GPIO17 | 34 |
| Active buzzer | GPIO18 | 31 |
| Battery divider midpoint (custom build only) | GPIO2 | 26 |
| C5 link: S3 TX to C5 RX | GPIO43 | 21 |
| C5 link: S3 RX from C5 TX | GPIO44 | 22 |
| C5 5 V supply (when USB-powered) | VBUS | 40 |
| Ground | GND | 23, 28 or 33 |

C5 side: XIAO C5 with the `xiaoc5` image uses D4/GPIO23 (RX) and D5/GPIO24 (TX);
a C5-Zero uses GPIO4 (RX) and GPIO5 (TX).

## On-board resources (pre-wired)

| Resource | GPIO |
| --- | --- |
| microSD CS / SCK / MOSI / MISO | 4 / 7 / 6 / 5 |
| W5500 MOSI / MISO / SCLK | 11 / 12 / 13 |
| W5500 CS / INT / RST | 14 / 10 / 9 |
| WS2812 RGB LED (1 LED) | 21 |

## Notes

- Avoid GPIO0, 3, 45 and 46 (strapping) and GPIO33-37 (octal PSRAM).
  GPIO19/20 are native USB. GPIO43/44 are UART0; the console runs on USB.
- The W5500 and the microSD card are on separate SPI controllers.
- USB networking (`192.168.7.1`) pauses while an Ethernet cable is linked.
- Battery GPIO2 needs an external divider **and** a custom build with
  `ENABLE_BATTERY_TEST`; the stock build does not include monitoring.
- microSD: **up to 32 GB, formatted FAT32**.

## Build from source

```sh
pio run -e WaveshareS3ETH -t upload
pio run -e WaveshareS3ETH -t uploadfs
```
