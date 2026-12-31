# USB networking

FPVGate v1.9.1 exposes a USB network adapter and CDC serial together on the six
shipping targets: `ESP32S3`, `SeeedXIAOESP32S3`, `FPVGateAIO`,
`FPVGateC5MKAIO`, `FPVGateSolo` and `WaveshareS3ETH`. It is enabled by `FPVGATE_USB_NET`;
the community Plus, LCD, LilyGO and Super Mini targets do not define that
flag. User-facing setup for every connection type: [Networking](NETWORKING.md).

## Connect

Use a data cable on the S3's native USB port. The computer should show
a network adapter and serial port. The gate is `192.168.7.1/24` and normally
leases `192.168.7.2` to the host. Open `http://192.168.7.1`; there is no
COM-port connection step in the browser. The serial port is for diagnostics
and flashing.

## NCM and RNDIS

The gate starts as a CDC-NCM adapter, which macOS, Linux and Windows 11 support without a download. Windows 10 has no automatic NCM driver. If the host configures the gate but does not turn the NCM interface on within 8 seconds, the gate disconnects for a second and returns as RNDIS. The serial port disconnects with it. The gate returns to NCM after the USB bus has been suspended for 3 seconds, which happens when the cable is unplugged and also when the computer sleeps.

The two modes use different USB serial numbers (NCM adds `-NCM`), so Windows does not apply the driver it remembers for one to the other. `mode` and `modeSwitches` in `/api/usbnet/status` show the current mode and how often it changed since boot.

| Host | Tested with the NCM and RNDIS build |
| --- | --- |
| macOS 27 | NCM: page loads and an hour of mixed requests without a failure |
| Windows 11 | NCM: 300 requests without a failure. Replug and sleep not tested |
| Windows 10 | Not tested |
| Linux | Not tested. The notes below are from the RNDIS-only build |

Windows 11 rejects an NCM adapter that advertises an NTB alignment divisor below 4 and reports Code 10. TinyUSB 0.17 to 0.21 advertised 1. Keep the value in `ncm_device.c` at 4.

Wi-Fi remains available. S3-ETH suspends USB networking while an Ethernet
link is connected; its USB descriptors/serial port can remain visible even
when the USB network interface has no address. For direct Ethernet use
[the separate setup](WAVESHARE_S3_ETH.md).

After flashing, power-cycle if the board stays in its bootloader. Check the
native-versus-UART connector and close serial monitors before trying another
flash. BOOT recovery is available if normal firmware does not start.
See [user connection instructions](USER_GUIDE.md#connecting-to-fpvgate).

## Debian / NetworkManager workaround

A Debian 13 host with XFCE and NetworkManager enumerated the C5MK AIO as
`2886:0056` and loaded `rndis_host`, `cdc_ether` and `usbnet`. The USB
interface was up but NetworkManager showed it disconnected. Hazard confirmed
that the dedicated static profile below made the gate reachable and
reconnected after a gate power cycle. This confirms the static path, while
automatic DHCP and the cause of the earlier home Ethernet interruption
remain unverified.

Find the USB adapter with `nmcli device status`. Replace the example
interface name with the USB adapter on your machine. If you already created
the profile, skip the `con add` command and reactivate the existing profile.
Leave the home Ethernet or Wi-Fi profile alone.

```sh
sudo nmcli con add type ethernet ifname enx7e4fad1e1bec con-name FPVGate-USB \
  ipv4.method manual ipv4.addresses 192.168.7.2/24 ipv4.never-default yes \
  ipv6.method disabled connection.autoconnect yes connection.autoconnect-priority 100
sudo nmcli con up FPVGate-USB
nmcli device status
ip -4 route show default
ping -c 3 192.168.7.1
```

Open `http://192.168.7.1`. Use the numeric address when checking the USB
path. If `fpvgate.local` resolves through another interface, it does not
prove USB is working. If the home network already uses `192.168.7.0/24`,
capture its routes first. The dedicated profile protects the default route
but still adds a connected route for that subnet.

To retest automatic addressing, clone the temporary profile, set the clone to
`ipv4.method auto`, clear its stored address, and activate only that clone.
Keep `ipv4.never-default yes` and `ipv4.ignore-auto-dns yes` for this
isolation test. With a separate clean host/profile, also test a normal
automatic connection without these overrides.

```sh
sudo nmcli con clone FPVGate-USB FPVGate-USB-DHCP
sudo nmcli con modify FPVGate-USB-DHCP ipv4.method auto ipv4.addresses "" \
  ipv4.never-default yes ipv4.ignore-auto-dns yes connection.autoconnect no
sudo nmcli con up FPVGate-USB-DHCP
# Restore the known-working fallback if the DHCP test cannot connect.
sudo nmcli con up FPVGate-USB
```

See the [NetworkManager settings reference](https://networkmanager.pages.freedesktop.org/NetworkManager/NetworkManager/nm-settings-nmcli.html)
and the [hardware validation procedure](engineering/LINUX_USB_RNDIS_INVESTIGATION.md#hardware-validation).

## Implementation

The shipping legacy-core environments use espressif32 6.9.0 / Arduino-ESP32
2.0.17. Their target flags select native TinyUSB, the USB network and CDC and enable
linker wrappers. Do not assume those fixes can be dropped unchanged into the
pioarduino LCD target.

`lib/USBNET/` registers the composite interface, initializes lwIP and a private
DHCP instance, and copies network frames into a bounded transmit pool.
A readiness gate prevents the USB receive callback from feeding lwIP before
the netif is ready. There are nine TX frames: up to eight queued plus one
in flight. Late callbacks retain ownership of their buffers.

The vendored DCD fixes FIFO interrupt synchronization, the legacy local-reset
path and write-one-to-clear interrupt handling. Additional FIFO/ISR/task
wrappers and repair telemetry are in `usbnet_fifo.c`, `usbnet_txfe.c` and
`usbnet_task.c`. See [source provenance](../lib/USBNET/README.md).
Do not enable USBMSC in the descriptor slot used for networking or compile
a second TinyUSB core into these builds.

## Diagnostics and validation

Useful endpoints include:

| Endpoint | Purpose |
| --- | --- |
| `/api/usbnet/status` | DHCP counters, USB mode, interface readiness, early RX drops, pool and transfer counters |
| `/api/usbnet/regs` | Low-level endpoint/register diagnostics |
| `/api/system/info` | Board/build, memory, app and filesystem sizes |
| `/version` | Device firmware label |

Some query parameters change repair settings or clear diagnostics; a plain
read is different from requesting those actions. Use the actual route source
before treating a diagnostic tool as non-mutating.

A stalled transfer can return HTTP 200 headers and an incomplete body. Check
received length against Content-Length; status alone is insufficient.
Use `tools/concurrent_load.py` for synchronized page-asset bursts and
`tools/reliability_check.py` for longer mixed load. The latter calls the
self-test, which performs temporary hardware/storage checks.

Do not describe past failures or a particular clean run as the current state
of every board. Record firmware commit, target, receiver firmware, host/driver,
transport, duration, failures and whether recovery was unaided.
The [validation plan](../tools/VALIDATION_PLAN.md) explains remaining gaps.

## Historical investigation

The earlier engineering diary, including superseded hypotheses and measured
bench runs, is preserved in
[USB networking investigation](archive/USB_NETWORKING_INVESTIGATION.md).
Its "pending" statements are historical, not present release status.
The released source includes the fixes.

## Core dumps

For 8 MB layouts, the coredump partition is `0x7F0000` / `0x10000`.
The current 16 MB partition table has no coredump entry. Read the installed
partition table before issuing a dump command; do not apply an 8 MB address
to every board.

Decode with the matching ELF/build and toolchain. An unchanged dump only says
no new dump was recorded; it does not prove that a failed transfer could not
have involved a reset. CDC reconnects can themselves affect boot/reset state,
so avoid repeated uncontrolled serial open/close cycles during an experiment.
