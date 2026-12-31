# Linux USB RNDIS investigation

## Source audit at dfc9828f

Forgejo and GitHub `v1.9.1` both pointed to `dfc9828fbfec05a85a330ebb8649f8d07594c326` when this investigation started. The report establishes RNDIS enumeration and IPv4 connectivity after manual addressing. There is no DHCP capture, NetworkManager activation trace, default-route snapshot, or confirmed host-side cause.

| Rank | Finding | Evidence and interpretation |
| --- | --- | --- |
| 1 | DHCP request decoding and lease-state defects | `lib/USBNET/idf/dhcpserver.inc` advances every non-END option by its following byte as a length. RFC 2132 PAD has no length. Known options lack length checks. The input path copies at most two pbufs while passing the whole datagram length to the parser. These are reproducible source defects. A capture is needed to tell whether this host hits one. |
| 2 | NetworkManager profile or route competition | The baseline DHCP wrapper suppresses router option 3 and DNS option 6. A disconnect when explicitly activating the USB NIC can also come from profile reuse, existing static gateway/DNS, route overlap with `192.168.7.0/24`, or a change unrelated to DHCP. No profile, routes or DNS state were captured. Diagnose this independently of the DHCP lease failure. |
| 3 | Cached lease and renewal behaviour | The server reserves or refreshes a MAC lease before it understands the request, ignores server identifier and client identifier, and compares a requested address against its transient candidate. It can NAK a cached same-network request without knowing the client and discard an existing lease on an invalid request. RELEASE uses the same allocation path. Every response is broadcast, including renewal ACKs with `ciaddr`. Those differences can affect reconnect and renewal phases. |
| 4 | USB enumeration ahead of DHCP | Arduino starts USB before application setup. `src/main.cpp` brings up USB IPv4 only after the web transport, and `usbnet.cpp` drops early RX until lwIP and DHCP are ready. RNDIS can already report media connected and accept the packet filter. A cold-boot trace showing a missing first DISCOVER or no later retry is needed before changing readiness signalling or startup order. |
| 5 | RNDIS control/transport issue | Enumeration, module binding and manual IPv4 traffic make a persistent descriptor or data-path mismatch less likely for this report. Cold boot, reconnect and host reboot remain unverified. |

### DHCP and routing details

The Arduino-ESP32 2.0.17 core supplies ESP-IDF 4.4. `usbnet_dhcp.c` compiles its own ESP-IDF DHCP singleton, runs it on the TCP/IP task, binds UDP 67 to the USB IP/netif and ages leases independently of the Wi-Fi AP server. Preserve the existing specific-address bind and netif pinning. Validate broadcast receive and reply source/egress with USB and Wi-Fi AP active together.

The host receives address/mask and may receive the subnet broadcast address. A DHCP server identifier of `192.168.7.1` is normal and is distinct from a router option. The baseline USB `esp_netif_ip_info_t.gw` also points to `192.168.7.1`. This is device-side next-hop configuration and does not by itself set the host gateway. The USB netif has route priority zero and does not explicitly configure forwarding/NAT. Remove the self next hop to express the local-only design. Confirm that connected-subnet access and existing default routes/DNS survive on both sides.

RFC 2131 defines SELECTING (requested address and server ID), INIT-REBOOT (requested address, no server ID), RENEWING/REBINDING (nonzero `ciaddr`), and RELEASE. Only the selected server should answer SELECTING. An unknown client requesting an address on the correct network in INIT-REBOOT must be left to rediscover. NAK is broadcast on this directly attached link. A renewal with matching `ciaddr` should be answered by unicast. For first allocation, retain broadcast when the client requests it or the server cannot deliver a pre-ARP unicast to the client's MAC. RFC 2132 defines PAD, END, option lengths and client identifiers. RFC 6842 requires echoing the client's identifier in a reply when supplied.

### RNDIS and CDC source check

`usbnet.cpp` registers the RNDIS descriptor before Arduino's native USB startup in the available MSC slot. The CDC interface and its endpoints are separate. The host MAC is locally administered and derived from the ESP32 base MAC. The device Ethernet MAC is derived separately. Keep both stable and verify uniqueness across two units. `rndis_reports.c` advertises Ethernet medium, answers media and address queries, enters data-initialized state on a nonzero filter, and clears state on HALT/reset. `ecm_rndis_device.c` resets class state on USB bus reset and opens the notification and bulk endpoints. Linux `rndis_host` uses the initialization response, MAC query and packet filter SET during binding. The baseline reports media connected independently of lwIP readiness. Its RNDIS command handler also does not use the received control size. Neither observation ties a control failure to the reported DHCP symptom. Leave descriptors, filter negotiation, reset response, controller/FIFO and transfer repairs intact for this change.

## Implementation plan before edits

1. Validate the packet and options before touching leases. Copy the complete bounded datagram across pbuf segments. Make server selection, cached requests, renewals, releases and client identifiers explicit.
2. Keep the private USB DHCP PCB and AP isolation. Make renewal unicast and preserve broadcast for initial configuration where no L2 unicast path is available. Drop the USB gateway while keeping router and DNS options omitted.
3. Add low-overhead counters for DHCP negotiation and failures, last ACK address and MAC, USB readiness drops and RNDIS data initialization. Compare captures before changing USB startup ordering.
4. Add native regression tests and build every configured USB environment. Document an isolated NetworkManager profile, the temporary static fallback, and Linux/Windows acceptance. Treat all physical qualification as outstanding until measured.

## Result after the initial audit

The private DHCP implementation now validates option boundaries, handles
PAD/END and standard option overload, uses the complete pbuf chain, and
separates selection, cached leases, renewal and release. It tracks client IDs
when provided and echoes them in replies. It retains broadcast for initial
replies and NAK and uses unicast for a valid renewal. It handles a direct USB
link, without relay, DHCPINFORM or lease persistence. Leases live in RAM, so
after a gate reboot the host asks for an address the gate no longer knows.
The gate is the only DHCP server on the USB link and answers as
authoritative: ACK if the address is in the pool and free, otherwise NAK.
This departs from the RFC 2131 rule to stay silent for an unknown client,
which exists for links with several independent servers.

The USB gateway is zero and OFFER/ACK omit router and DNS. Reply egress is
explicitly USB. The Espressif lwIP input matcher checks a PCB's bound netif
before considering IPv4 broadcast delivery. This is source evidence for
isolation. Simultaneous operation still needs a wire capture. RNDIS
negotiation and boot ordering were retained.

A native replay of the baseline parser offered a lease for a minimal
DISCOVER and ignored the same DISCOVER with a leading PAD byte. This
reproduces a firmware defect independently of the Debian report.

The native DHCP fixture exercises production handlers with synthetic lwIP
pbufs, including a four-segment chain, malformed options and datagrams,
multiple client identifiers, address mismatches, simulated send failures,
OFFER/ACK/NAK, cached requests, unicast renewal and explicit release. It
checks router and DNS omission. Its fake socket verifies the selected
output interface and destination. It cannot exercise NetworkManager,
Windows, lwIP hardware timing or actual USB transfers.

## References

- [RFC 2131, sections 4.1 and 4.3](https://www.rfc-editor.org/rfc/rfc2131.html)
- [RFC 2132, sections 3 and 9](https://www.rfc-editor.org/rfc/rfc2132.html)
- [RFC 6842, client identifier in replies](https://www.rfc-editor.org/rfc/rfc6842.html)
- [ESP-IDF v4.4.7 DHCP server](https://github.com/espressif/esp-idf/blob/v4.4.7/components/lwip/apps/dhcpserver/dhcpserver.c)
- [Espressif lwIP UDP input and interface binding](https://github.com/espressif/esp-lwip/blob/2.1.3-esp/src/core/udp.c)
- [Linux rndis_host](https://github.com/torvalds/linux/blob/v6.12/drivers/net/usb/rndis_host.c)
- [NetworkManager device activation and profile selection](https://networkmanager.pages.freedesktop.org/NetworkManager/NetworkManager/nmcli.html)
- [NetworkManager connection and IP settings](https://networkmanager.pages.freedesktop.org/NetworkManager/NetworkManager/nm-settings-nmcli.html)

## Hardware validation

Record device target, application and filesystem builds, OS/version, USB port
and cable, NetworkManager version, Wi-Fi/Ethernet topology, connection
profile, lease timing, status JSON and packet captures. Use the original
`dfc9828f` firmware and candidate on the same hardware and host when practical.
Keep a known-good Windows build available for comparison.

### Linux

Run on Debian 13 and Ubuntu with NetworkManager. Replace the example with
the detected USB interface. Identify it by comparing `nmcli device status`
before and after plugging the board in.

```sh
usb=enx7e4fad1e1bec
lsusb -t
nmcli device status
nmcli -f GENERAL,IP4,DHCP4 device show "$usb"
nmcli -f NAME,UUID,TYPE,DEVICE con show --active
ip -4 addr show dev "$usb"
ip -4 route show table all
ip -4 route get 192.168.7.1
ip -4 route show default
ip -6 route show default
NetworkManager --version
journalctl -b -u NetworkManager --no-pager
sudo tcpdump -ni "$usb" -vv -w fpvgate-usb-dhcp.pcap \
  'arp or (udp and (port 67 or port 68))'
```

Keep the capture running from before connection through the first lease.
Use a fresh automatic profile first and check OFFER/ACK for the absence of
options 3 and 6. If the existing uplink fails, compare active connection
UUIDs, routes and DNS before/after. A disappearing connection UUID, competing
default route, or overlapping connected route each points to a different
problem. Inspect the intended wired profile's interface/MAC binding and
gateway, DNS, route settings before using `nmcli device connect` again.
Use the [dedicated static fallback](../USB_NETWORKING.md#debian--networkmanager-workaround)
for recovery while collecting logs.

### Windows

Run on Windows 10 and 11. Confirm the RNDIS adapter and CDC serial port appear
alongside the existing uplink. Inspect `Get-NetAdapter`,
`Get-NetIPConfiguration`, `Get-NetRoute -AddressFamily IPv4`, and
`Get-DnsClientServerAddress` before and after connecting. Capture DHCP with
Wireshark on the USB adapter if available. Verify the FPVGate address, no
default USB route or USB-provided DNS, and unchanged connectivity through the
existing uplink. Renew the lease on the named USB adapter only, or capture a
natural lease renewal. Avoid releasing the uplink adapter.

### Repeat on each OS

| Scenario | Acceptance evidence |
| --- | --- |
| Fresh USB connection and cold device power-on | DHCP lease and dashboard access without manual configuration. Capture USB discovery, first DISCOVER and retry timing. |
| Existing wired Ethernet, then existing Wi-Fi | USB access plus continued IP connectivity and DNS via the same uplink. No new USB default route. |
| Repeated USB disconnect/reconnect, gate power cycle, host reboot | Same host USB MAC for the same unit. Automatic recovery on each cycle. Record time to lease, cached-address handling and retries. |
| Renewal and rebinding | Unicast ACK for a known valid `ciaddr`. Check that later broadcasts or a link interruption recover. Test RELEASE followed by re-acquisition. |
| USB and gate Wi-Fi AP simultaneously | Independent address pools and reply interfaces, both dashboards accessible. Repeat with STA if available. |
| Sustained dashboard traffic and CDC serial | Complete responses under repeated page reloads and live updates, CDC serial traffic simultaneously, no USB stalls or gate resets, and normal race/timing behaviour. Use the [reliability procedure](../../tools/VALIDATION_PLAN.md). |
| Second USB-enabled hardware configuration | Verify a non-AIO target and the intended Ethernet/USB switching on Waveshare S3-ETH. Confirm two units report distinct host MACs. |

Collect `/api/usbnet/status` from Wi-Fi when USB fails, and again after
recovery. `mode` is `ncm` or `rndis`, and `dataReady` says whether the host has turned that network interface on.
`rxBeforeReady` includes any frame dropped before application IPv4
readiness, including while USB networking is intentionally suspended.
`dhcp.ready` reports the USB DHCP socket. DHCP reply counters reflect
successful lwIP submissions and must be correlated with the wire capture.
Treat captures and status JSON containing client identifiers as private.

### Baseline observations

- Hazard confirmed the dedicated static NetworkManager profile stayed usable
  after a Debian 13 gate power cycle. The automatic DHCP path was not verified
  on that host.
- The attached C5MK AIO reported `1.9.1-rc.3` on Windows 11 Home
  `10.0.26300`. Windows showed `192.168.7.2/24` sourced from DHCP on the
  RNDIS adapter. That adapter held neither an IPv4 default route nor IPv4
  DNS servers, the physical Ethernet adapter held the default route, and
  the gate answered HTTP via the USB subnet. A CDC COM device was present.
  This was a read-only check of the existing lease. It did not exercise
  fresh enumeration, renewal, CDC traffic or fallback.

### Candidate observations

- Commit `9929d206` was run on the same C5MK AIO and Windows 11 host. USB
  DHCP, the USB subnet and the existing Ethernet default route all worked,
  but recovery after a gate reboot regressed. In two reboots out of two the
  gate ignored five cached-address requests, Windows logged DHCP Client event
  1003, and the lease arrived about 21 seconds after the link came up. The
  cause was the silent INIT-REBOOT rule described above. The baseline ACKs
  the first pool address in that state.
- Commit `fe4637c8` replaces it with the authoritative reply. On the same
  gate and host, two reboots out of two recovered with one request and one
  ACK and no event 1003. The gate answered over USB 8.3 and 7.6 seconds after
  the reboot request. The USB adapter had no DNS servers and the default
  route stayed on Ethernet. Physical replugging, lease renewal, CDC traffic
  and simultaneous Wi-Fi AP use were not exercised.

Linux validation of the candidate has not been performed.
