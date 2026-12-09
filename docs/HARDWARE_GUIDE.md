# FPVGate hardware guide (v1.9.1)

Pick a prebuilt gate, or build your own from an ESP32-S3 board plus a receiver.
Every pin in these guides is taken from `lib/CONFIG/config.h`; build options
come from `targets/*.ini`.

- [Prebuilt gates](#prebuilt-gates)
- [Shipping boards vs community targets](#shipping-boards-vs-community-targets)
- [Choose a receiver](#choose-a-receiver)
- [DIY wiring diagrams](#diy-wiring-diagrams)
- [3D printed enclosures](#3d-printed-enclosures)
- [Power, LEDs, buzzer and battery](#power-leds-buzzer-and-battery)
- [microSD card](#microsd-card)
- [Assembly checks](#assembly-checks)

## Prebuilt gates

No soldering, wiring or enclosure printing. Buy from the
[FPVGate shop](https://fpvgate.xyz/shop.html).

### FPVGate C5MK AIO

| | |
| --- | --- |
| What it is | XIAO ESP32S3 timer + integrated XIAO ESP32-C5 receiver on one PCB: **up to 8 pilots** from one gate |
| Firmware | S3: `FPVGateC5MKAIO` · C5: FPVGate C5MK **1.3.1**, board image **`c5mkaio`** |
| Receiver | Fixed to **ESP32-C5 Multi-Pilot** (cannot be changed) |
| Internal link | S3 GPIO4 (TX) → C5 D7/GPIO12 (RX); S3 GPIO5 (RX) ← C5 D6/GPIO11 (TX); UART1, 921600 8N1 ([diagram](wiring/diagrams/xiao-s3-c5mk.svg)) |
| Connections | Wi-Fi, USB-C networking on the **S3** port (`192.168.7.1`); the **C5** USB-C port is for C5 firmware and [direct RotorHazard USB](https://fpvgate.xyz/c5.html#rotorhazard) |
| Onboard | microSD slot, 3 WS2812 LEDs (D7/GPIO44), buzzer (D6/GPIO43) |
| Battery monitoring | Not compiled into the stock firmware |
| Quick start | [fpvgate.xyz/c5mk-quickstart.html](https://fpvgate.xyz/c5mk-quickstart.html) |

Keep the C5 on the `c5mkaio` image. Update it from **Configuration > Firmware
& backup > C5 receiver firmware**; the gate refuses an image for a different C5
board. Early C5MK AIO units wired on D4/D5 use the legacy `xiaoc5` image:
the Diagnostics **C5 Checks** show which board the receiver reports.

### FPVGate Novacore AIO

| | |
| --- | --- |
| What it is | XIAO ESP32S3 timer with an integrated single-pilot 5.8 GHz receiver; the recommended single-pilot gate |
| Firmware | `FPVGateAIO` |
| Receiver | Single pilot; **Receiver Module** RX5808 or Novacore (an extra antenna for the Novacore module is included) |
| Pins | Same map as the [XIAO ESP32S3](wiring/Seeed-XIAO-ESP32S3.md), factory-wired; 3 WS2812 LEDs |
| Connections | Wi-Fi, USB-C networking (`192.168.7.1`) |
| Onboard | microSD (pre-installed), LEDs, buzzer |
| Battery monitoring | Not compiled into the stock firmware |
| Quick start | [fpvgate.xyz/quickstart.html](https://fpvgate.xyz/quickstart.html) |

## Prebuilt FPVGate boards vs community DIY targets

**Prebuilt FPVGate boards** (C5MK AIO and Novacore AIO) and **featured community DIY boards** (Seeed XIAO ESP32S3, ESP32-S3-DevKitC-1, Waveshare ESP32-S3-ETH) are built and published to Cloudflare
R2 by `.github/workflows/publish-firmware-r2.yml` on every stable release tag,
and are offered by the web flasher and in-app OTA.

| Board | Environment | Flash / FS offset | USB networking | Battery monitor | Wiring |
| --- | --- | --- | --- | --- | --- |
| **FPVGate C5MK AIO** | `FPVGateC5MKAIO` | 8 MB / `0x410000` | Yes | No | Prebuilt ([link diagram](wiring/diagrams/xiao-s3-c5mk.svg)) |
| **FPVGate Novacore AIO** | `FPVGateAIO` | 8 MB / `0x410000` | Yes | No | Prebuilt |
| **Seeed XIAO ESP32S3** | `SeeedXIAOESP32S3` | 8 MB / `0x410000` | Yes | Yes (external divider) | [Wiring](wiring/Seeed-XIAO-ESP32S3.md) |
| **ESP32-S3-DevKitC-1** (N8) | `ESP32S3` | 8 MB / `0x410000` | Yes | **Yes** (`ENABLE_BATTERY_TEST=1`) | [Wiring](wiring/ESP32-S3-DevKitC-1.md) |
| **Waveshare ESP32-S3-ETH** | `WaveshareS3ETH` | 16 MB / `0x610000` | Yes (pauses while Ethernet is linked) | No | [Wiring](wiring/Waveshare-ESP32-S3-ETH.md) |

**Community / custom targets** build from source and appear in the flasher
only in expert mode. They are not part of the release packages.

| Board | Environment | Flash / FS offset | USB networking | Battery monitor | Wiring |
| --- | --- | --- | --- | --- | --- |
| ESP32-S3 Super Mini | `ESP32S3SuperMini` | 4 MB / `0x290000` | No | No | [Wiring](wiring/ESP32-S3-SuperMini.md) |
| LilyGO T-Energy S3 | `LilyGOTEnergyS3` | 8 MB layout / `0x410000` | No | Yes (built in, GPIO3) | [Wiring](wiring/LilyGO-T-Energy-S3.md) |
| Waveshare ESP32-S3-LCD-2 | `WaveshareESP32S3LCD2` | 16 MB chip, 8 MB layout / `0x410000` | No | Yes (built in, GPIO5) | [Wiring](wiring/Waveshare-ESP32-S3-LCD-2.md) |
| XIAO ESP32S3 Plus | `XIAOS3Plus` | 16 MB / `0x610000` | No | Yes | [Wiring](wiring/XIAO-ESP32S3-Plus.md) |

Not buildable release targets: `targets/FPVGateLCDAIO.ini` exists but is not
included by `platformio.ini`, and the flasher's `novablade` entry has no
matching target in this repository.

## Choose a receiver

| Receiver | Pilots | Connection | Notes |
| --- | --- | --- | --- |
| **RX5808** (SPI-modded) | 1 per gate | 3 SPI control lines + analog RSSI | Needs the [SPI mod](https://sheaivey.github.io/rx5808-pro-diversity/docs/rx5808-spi-mod.html); check the module revision rather than blindly bridging R16. Prove it with **Diagnostics > Run SPI Mod Test**. |
| **Novacore** | 1 per gate | Same wiring as RX5808 | Adds the Novacore signal-filter controls. |
| **ESP32-C5 running [FPVGate C5MK](https://github.com/LouisHitchcock/FPVGateC5MK) 1.3.1** | Up to 8 per gate | UART, 921600 8N1 | 5180-5917 MHz (no Boscam E7/E8). The S3 times; the C5 measures. See [C5 multi-pilot](C5_MULTI_PILOT.md). |

Multiple single-pilot gates can also be linked (Master/Slave race sync), or
join [RotorHazard](ROTORHAZARD_INTEGRATION.md) through the plugin.

## DIY wiring diagrams

Each page starts with a colour-coded diagram and a pin table.

| Diagram | Page |
| --- | --- |
| ![XIAO S3 + RX5808](wiring/diagrams/xiao-s3-rx5808.svg) | [Seeed XIAO ESP32S3](wiring/Seeed-XIAO-ESP32S3.md) · [XIAO S3 Plus](wiring/XIAO-ESP32S3-Plus.md) |
| ![XIAO S3 + C5](wiring/diagrams/xiao-s3-c5mk.svg) | [C5 multi-pilot (XIAO host, c5mkaio vs xiaoc5)](C5_MULTI_PILOT.md#wiring) |
| ![S3-ETH](wiring/diagrams/waveshare-s3-eth-c5mk.svg) | [Waveshare ESP32-S3-ETH](wiring/Waveshare-ESP32-S3-ETH.md) |
| ![DevKitC-1](wiring/diagrams/devkitc1-rx5808-c5mk.svg) | [ESP32-S3-DevKitC-1](wiring/ESP32-S3-DevKitC-1.md) |
| ![Super Mini](wiring/diagrams/supermini-rx5808.svg) | [ESP32-S3 Super Mini](wiring/ESP32-S3-SuperMini.md) |
| ![LilyGO](wiring/diagrams/lilygo-tenergy-s3.svg) | [LilyGO T-Energy S3](wiring/LilyGO-T-Energy-S3.md) |
| ![LCD-2](wiring/diagrams/waveshare-s3-lcd2.svg) | [Waveshare ESP32-S3-LCD-2](wiring/Waveshare-ESP32-S3-LCD-2.md) |

There is no physical Wi-Fi/RotorHazard mode switch in v1.9.1. Old diagrams
that assign GPIO9 to such a switch are obsolete.

## 3D printed enclosures

Free STLs with an in-browser 3D preview:
**[fpvgate.xyz/print-files.html](https://fpvgate.xyz/print-files.html)**.
Published cases: XIAO ESP32S3 + RX5808, XIAO ESP32S3 + Novacore, and
ESP32-S3-DevKitC-1 + RX5808. Part list and print settings:
[3D print files](3D_PRINTS.md).

## Power, LEDs, buzzer and battery

| Connection | Requirement |
| --- | --- |
| S3 / C5 board supply | Regulated 5 V (USB-C or VUSB). Power a C5 board from 5 V/VUSB, never the S3's 3V3 pin |
| UART, SPI and ADC signals | 3.3 V logic. Never apply 5 V to a GPIO |
| microSD | 3.3 V at the card; check whether your breakout has its own regulator |
| RX5808 carrier | Its own regulator spec (most carriers accept 5 V); keep RSSI within the ADC range |
| Common ground | Every module |

**LEDs:** `NUM_LEDS` per board: 2 on most DIY boards, 3 on AIO / C5MK AIO, 5 on
1 on S3-ETH, none on LCD-2. Use a 330 Ω data resistor and a 470-1000 µF
capacitor; power long strips separately, never from a GPIO.

**Buzzer:** active buzzer on every target except the LCD-2 (passive, 2700 Hz
PWM on GPIO15). Use a transistor for high-current buzzers. The MAX98357A I2S
speaker path is disabled in v1.9.1.

**Battery:** divider ratio = (R1 + R2) / R2; the default 2.0 suits a 1S pack
only. Size the divider for a fully charged pack with headroom below 3.3 V at
the pin, then calibrate. Stock builds with monitoring: XIAO S3, XIAO S3 Plus,
DevKitC-1, LilyGO, LCD-2. See [Battery monitoring](BATTERY_MONITORING.md).

```text
Battery+ --- R1 ---+--- ADC pin
                   |
                   R2
                   |
Battery- --------- GND
```

## microSD card

Use a **microSD card up to 32 GB, formatted FAT32**. Larger SDXC cards
(64 GB+) come formatted exFAT and, even reformatted, often stall under the
ESP32's FatFs/SPI driver. Copy the `voice_*` folders to the card root. The
card holds voice packs, race history and the RSSI traces used by Visual
Marshal and live recalculation. See [SD setup](SD_CARD_MIGRATION_GUIDE.md).

## Assembly checks

1. Check board revision, polarity, supply voltage and common ground; look for
   shorts before first power.
2. Test the S3 alone, then add the receiver, SD card and optional parts.
3. Disconnect power before rewiring. On a XIAO, remove the RX5808 CLK/DATA
   wires before fitting a C5 (they share D3/D4).
4. Flash with the [web flasher](https://fpvgate.xyz/flasher.html), then run
   **Configuration > Diagnostics > Run System Self-Test** (18 checks, plus *C5
   identity* with a C5). A pass does not prove RF accuracy: calibrate and fly
   test laps ([Calibration guide](CALIBRATION_GUIDE.md)).

Problems? See [Troubleshooting](TROUBLESHOOTING.md#hardware).
