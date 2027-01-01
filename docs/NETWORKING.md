# Networking guide (FPVGate v1.9.1)

FPVGate serves its web app to any browser. There are four ways to reach it,
and several can run at the same time.

| Connection | Address | Boards | Best for |
| --- | --- | --- | --- |
| [Wi-Fi access point](#wi-fi-access-point-hotspot) | `http://192.168.4.1` (or `http://fpvgate.local`) | All | Phones at the field; zero setup |
| [Wi-Fi station](#wi-fi-station-your-network) | Address from your router, or `http://fpvgate.local` | All | Home/club network, RotorHazard, several gates |
| [USB networking](#usb-networking) | `http://192.168.7.1` | The six shipping boards (macOS / Windows / Linux) | A laptop plugged into the gate |
| [Wired Ethernet](#wired-ethernet-waveshare-esp32-s3-eth) | DHCP address, a Static IP, or `http://192.168.8.1` fallback | Waveshare ESP32-S3-ETH | Race control desks, PoE, long cable runs, RotorHazard |

`http://fpvgate.local` needs mDNS (works on most laptops and iOS; some Android
browsers cannot resolve it). Use the IP address if it does not load, and
always use IP addresses when there are several gates on one network.

## Wi-Fi access point (hotspot)

1. Power the gate and wait for it to boot.
2. Join the Wi-Fi network **`FPVGate_XXXX`**, password **`fpvgate1`**.
3. Open **`http://192.168.4.1`**. If your phone warns that the network has no
   internet, choose to stay connected.

The hotspot runs on Wi-Fi channel 6 (channel 1 when the
[ELRS backpack](ELRS_RACE_CONTROL.md) is enabled) and accepts up to four
connected devices. Those are viewers and controllers, not timed pilots.

## Wi-Fi station (your network)

1. Open **Configuration > Connections > Wi-Fi network**.
2. Enter **WiFi SSID** and **WiFi Password**, then **Apply WiFi Settings**.
   The gate restarts.
3. Find the gate in your router's client list, or open
   `http://fpvgate.local`.

If the gate cannot join the network at startup it falls back to its own
access point, so you can always get back in on `192.168.4.1`. To return to
hotspot-only mode, clear the SSID and apply.

### Find the gate on an Android hotspot

1. Open **Settings > Connections > Phone notifications (ntfy.sh)** from
   the gate's hotspot or USB connection.
2. Enter a long, hard-to-guess topic and select **Save topic**. Subscribe to
   the same topic on `ntfy.sh` in the [ntfy Android app](https://docs.ntfy.sh/subscribe/phone/).
3. Configure the gate to join the phone's hotspot. When the gate gets a Wi-Fi
   address and can reach the internet, it publishes that address to your
   topic. Tap the notification to open the gate in your browser.

Use a separate topic for each gate if you want to distinguish notifications.
Unprotected topics are public to anyone who knows the name. Clearing the
topic and saving turns notifications off.

`GET /api/ntfy` returns the `topic`, its `state` (`disabled`, `waiting`,
`sending`, `sent` or `failed`) and the last `httpStatus`. `POST /api/ntfy`
with `{"topic":"..."}` saves it (up to 64 letters, digits, `_` or `-`). Both
refuse requests sent from other websites (403).

## USB networking

Plug a **data** USB-C cable into the S3's **native** USB port and open
**`http://192.168.7.1`**. The gate appears as a network adapter plus a
serial port; it hands your computer `192.168.7.2`. Nothing to install, and
Wi-Fi keeps working at the same time.

| | |
| --- | --- |
| Boards | `FPVGateC5MKAIO`, `FPVGateAIO`, `SeeedXIAOESP32S3`, `ESP32S3` (DevKitC-1), `WaveshareS3ETH` |
| Not available on | `XIAOS3Plus`, `ESP32S3SuperMini`, `LilyGOTEnergyS3`, `WaveshareESP32S3LCD2` (Wi-Fi and serial only) |
| Operating systems | **macOS, Windows and Linux.** On Windows 10 the gate takes about 10 seconds longer to appear, and its serial port disconnects once while it changes mode. |
| With Ethernet | On the S3-ETH, USB networking **pauses while an Ethernet cable is linked**. The USB serial port stays visible but the network adapter gets no address. |

**Nothing appears?** Unplug and replug. After a firmware update the board can
wait in its bootloader until power is removed; reset alone is not enough. If
the adapter is listed but the page will not load, replug once more (Windows
occasionally re-enables the adapter disabled). Check you are on the native
USB port, not a USB-to-UART bridge. Details: [USB networking](USB_NETWORKING.md).

## Wired Ethernet (Waveshare ESP32-S3-ETH)

The S3-ETH has a W5500 10/100 Ethernet port and can be powered over Ethernet
with Waveshare's PoE module. Settings live in
**Configuration > Connections > Ethernet (Wired LAN)**, which also shows a live
status line (link, address, DHCP or fixed).

### Mode 1: DHCP with automatic fallback (default)

1. Plug the gate into a switch or router.
2. The gate asks for an address (DHCP). Find it in the router's client list or
   on the Ethernet status line.
3. If **no DHCP server answers within the DHCP Fallback Timeout (default 45 s,
   adjustable 5-120 s)**, the gate falls back to the **Static / Fallback IP**,
   `192.168.8.1` / `255.255.255.0` by default.

Unplugging and replugging the cable makes the gate ask for DHCP again, so
moving between networks works without a restart.

### Mode 2: Static IP

Tick **Use Static IP**, set **Static / Fallback IP**, **Subnet Mask** and,
if you need to reach other subnets, **Gateway** and **DNS**, then **Save
Configuration**. The address is applied immediately on cable link-up with no
DHCP wait. Ideal for field use without a router, or a fixed address for
RotorHazard.

### Direct cable to a laptop (no router)

With the defaults, plug the gate straight into the laptop and wait 45 s (or
enable **Use Static IP** to skip the wait). Then give the laptop's Ethernet
adapter a fixed address on the same network:

| | Setting |
| --- | --- |
| IP address | `192.168.8.2` |
| Subnet mask | `255.255.255.0` (prefix length 24) |
| Gateway / DNS | leave blank |

- **Windows**: Settings > Network & Internet > Ethernet > *IP assignment* >
  Edit > Manual > IPv4 on > IP `192.168.8.2`, subnet prefix length `24`
  (or Control Panel > Network Connections > Ethernet > Properties > IPv4 >
  *Use the following IP address*: `192.168.8.2`, `255.255.255.0`).
- **macOS**: System Settings > Network > Ethernet (or your USB-Ethernet
  adapter) > Details > TCP/IP > *Configure IPv4: Manually* > IP `192.168.8.2`,
  Subnet `255.255.255.0`.
- **Linux**: `sudo ip addr add 192.168.8.2/24 dev eth0` (replace `eth0`), or
  NetworkManager: `nmcli con mod <connection> ipv4.method manual ipv4.addresses 192.168.8.2/24`
  then `nmcli con up <connection>`.

Open **`http://192.168.8.1`**. If you changed the fallback IP, use that
address and a matching laptop address in the same subnet.

### Recovering a wrong Static IP

If you saved a Static IP you can no longer reach, connect over **Wi-Fi**
(`192.168.4.1`) or **USB** with the Ethernet cable unplugged
(`192.168.7.1`), fix the address or untick **Use Static IP**, and save.

### Coexistence

- Wi-Fi (access point or station) keeps running alongside Ethernet.
- USB networking pauses while the cable is linked (see above).
- Gate LED webhooks and the timing APIs work over Ethernet, Wi-Fi station and
  the access point.
- For RotorHazard, enter the gate's Ethernet address in the FPVGate plugin.

## Several gates on one network

Give each gate a **Gate Name** (**Configuration > Connections > Gate
identity**), e.g. "Start Gate". It is reported by API v1 `/info`, the
WebSocket `hello` and UDP discovery (`FPVGATE_DISCOVER_V1` to port 39491),
so timing apps can tell gates apart. Use IP addresses rather than
`fpvgate.local`.

Related: [Waveshare S3-ETH guide](WAVESHARE_S3_ETH.md),
[S3-ETH wiring](wiring/Waveshare-ESP32-S3-ETH.md),
[API v1](FPVGATE_API_V1.md), [Troubleshooting](TROUBLESHOOTING.md#networking).
