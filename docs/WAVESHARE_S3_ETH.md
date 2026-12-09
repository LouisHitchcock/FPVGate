# Waveshare ESP32-S3-ETH

![Waveshare ESP32-S3-ETH + RX5808 or ESP32-C5 wiring diagram](wiring/diagrams/waveshare-s3-eth-c5mk.svg)

The [Waveshare ESP32-S3-ETH](https://www.waveshare.com/wiki/ESP32-S3-ETH) runs
FPVGate with wired Ethernet as well as Wi-Fi and USB. It has an ESP32-S3R8
(8 MB PSRAM), 16 MB flash, a W5500 10/100 Ethernet port, a microSD slot and an
RGB LED, and can be powered over Ethernet with Waveshare's PoE module.

| | |
| --- | --- |
| Status | **Official shipping board** (FPVGate v1.9.1) |
| Firmware | `WaveshareS3ETH`; flasher: *Waveshare ESP32-S3-ETH (16MB, Ethernet)* |
| Flash layout | `custom_16mb.csv`: 3 MB app slots, 2 MB LittleFS at `0x610000`. A full wired flash includes `boot_app0.bin` at `0xe000`. |
| Receivers | RX5808 / Novacore (single pilot) or ESP32-C5 (up to 8 pilots) |

## Wiring

Full pin tables: [S3-ETH wiring](wiring/Waveshare-ESP32-S3-ETH.md). Summary:

| Function | GPIO | Header pin |
| --- | --- | --- |
| RX5808 RSSI / CH1 / CH2 / CH3 | 1 / 15 / 16 / 17 | 25 / 29 / 32 / 34 |
| Buzzer | 18 | 31 |
| ESP32-C5: S3 TX → C5 RX | 43 | 21 |
| ESP32-C5: S3 RX ← C5 TX | 44 | 22 |
| Battery sense (custom build only, external divider) | 2 | 26 |
| C5 5 V (when USB-powered) | VBUS | 40 |
| Ground | GND | 23, 28 or 33 |

On-board: microSD CS4/SCK7/MOSI6/MISO5, W5500 MOSI11/MISO12/SCLK13/CS14/
INT10/RST9, one WS2812 on GPIO21.

C5 side: XIAO C5 (`xiaoc5` image) D4/GPIO23 = RX, D5/GPIO24 = TX; C5-Zero
(`c5zero`) GPIO4 = RX, GPIO5 = TX. Power the C5 from 5 V/VUSB and share
ground. All signals are 3.3 V. Avoid GPIO0/3/45/46 (strapping) and
GPIO33-37 (PSRAM).

## Ethernet setup

Settings: **Configuration > Connections > Ethernet (Wired LAN)**. The status
line shows link state, address and whether it came from DHCP or is fixed.

| Setting | Default | Meaning |
| --- | --- | --- |
| Use Static IP | Off | Off = DHCP, then fallback. On = apply the IP below immediately on link-up. |
| Static / Fallback IP | `192.168.8.1` | Used in Static mode or after the DHCP timeout |
| Subnet Mask | `255.255.255.0` | |
| Gateway / DNS (optional) | `0.0.0.0` | Only for reaching other subnets |
| DHCP Fallback Timeout (s) | **45** | 5-120 s |

**On a network with a router**: plug in; the gate gets a DHCP address. Find it
in the router's client list or on the status line.

**Straight to a laptop**: with no DHCP server, after 45 s the gate uses
**`192.168.8.1`**. Set the laptop's Ethernet adapter to **`192.168.8.2`**,
subnet **`255.255.255.0`** (no gateway) and open `http://192.168.8.1`. Enable
**Use Static IP** to skip the 45 s wait. Step-by-step for Windows, macOS and
Linux: [Networking](NETWORKING.md#direct-cable-to-a-laptop-no-router).

Unplugging and replugging the cable makes the gate ask for DHCP again, so
moving between networks needs no restart. Locked yourself out with a wrong
Static IP? Connect over Wi-Fi (`192.168.4.1`) or USB with the cable unplugged
(`192.168.7.1`) and fix it.

## Wi-Fi, USB and PoE

- Wi-Fi (access point `192.168.4.1` or station) keeps working alongside
  Ethernet.
- USB networking (`192.168.7.1`) only runs while **no** Ethernet cable is
  linked. With the cable in, the computer still sees the USB adapter and
  serial port but gets no address.
- PoE: fit Waveshare's PoE module and power the gate from a PoE switch or
  injector; no USB power needed.
- Gate LED webhooks and the timing APIs work over Ethernet.
- For RotorHazard, enter the gate's Ethernet address in the FPVGate plugin.

## Onboard resources and limitations

- microSD: **up to 32 GB, formatted FAT32**.
- Battery GPIO2 needs an external divider and a custom build with
  `ENABLE_BATTERY_TEST`; the stock build does not monitor the battery.
- No I2S speaker. One RGB LED.

## Status

Released as one of the six shipping boards in v1.9.0 and carried forward in
v1.9.1 (Ethernet Static IP, configurable DHCP timeout, Ethernet status line).
Hardware history from the 1.9.0 cycle: OTA updates, C5 firmware updates
through the gate and an overnight run alongside RotorHazard over Ethernet.
