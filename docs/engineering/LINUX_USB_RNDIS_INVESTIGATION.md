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

## References

- [RFC 2131, sections 4.1 and 4.3](https://www.rfc-editor.org/rfc/rfc2131.html)
- [RFC 2132, sections 3 and 9](https://www.rfc-editor.org/rfc/rfc2132.html)
- [RFC 6842, client identifier in replies](https://www.rfc-editor.org/rfc/rfc6842.html)
- [ESP-IDF v4.4.7 DHCP server](https://github.com/espressif/esp-idf/blob/v4.4.7/components/lwip/apps/dhcpserver/dhcpserver.c)
- [Linux rndis_host](https://github.com/torvalds/linux/blob/v6.12/drivers/net/usb/rndis_host.c)
- [NetworkManager connection and IP settings](https://networkmanager.pages.freedesktop.org/NetworkManager/NetworkManager/nm-settings-nmcli.html)
