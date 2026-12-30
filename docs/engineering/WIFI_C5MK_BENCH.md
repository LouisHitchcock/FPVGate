# C5MK AIO Wi-Fi bench test, 20 December 2026

One USB-connected C5MK AIO, S3 RC1 in app0, temporary RC2-based bench firmware in app1, C5 1.3.1. User reported UK and a stock XIAO antenna. The AP ran channel 6, HT20, b/g/n. SDK country readback was CN (driver default), not a verified deployment region. Keep deployment country, antenna and EIRP checks separate from the driver ceiling. No transmit power meter, scope or range measurement was available.

The test used temporary USB-side control of the S3 transmit ceiling after 30 s uptime. The test command changed the driver ceiling directly and did not change the stored profile or production board limit. Readback used esp_wifi_get_max_tx_power. Nominal 16 uses driver value 66. Production builds remain capped at 44. The test included no active race, RF passes, battery operation, cold starts at elevated power or additional clients.

## Traffic

Windows Intel Wireless-AC 7265 associated to the AP. USB provided independent S3 uptime, heap and C5 link diagnostics. Power order in nominal dBm was 11, 13, 15, 16, 11, 16, 15, 13, 11. Each block had six groups of five fresh HTTP GETs to /api/wifi and one 114206-byte compressed /script.js download per group. HTTP timing includes connection setup. Throughput is application payload per transfer, not radio bitrate.

| Nominal dBm | Status GETs | Median ms | p95 ms | Downloads | Median Mbps |
| --- | ---: | ---: | ---: | ---: | ---: |
| 11 | 90 | 22.28 | 37.09 | 18 | 2.496 |
| 13 | 60 | 17.64 | 34.54 | 12 | 2.789 |
| 15 | 60 | 25.90 | 41.66 | 12 | 2.735 |
| 16 | 60 | 22.50 | 36.46 | 12 | 2.313 |

All 324 Wi-Fi requests completed. All downloads matched each other. No uptime discontinuity, reported brownout, C5 disconnect or counted UART write, framing, malformed record, buffer, FIFO or deafness error during the completed traffic blocks. The recorded heap low reached 55620 bytes and maximum C5 poll gap was 3268 us. Small samples on a strong link cannot establish a throughput winner. See [traffic data](WIFI_C5MK_BENCH.csv).

## Signal checks

The initial Windows interface RSSI stayed at -50 dBm across the entire traffic run. A separate series used directed scans with the hotspot BSSID and timestamp checked. Fast changes showed considerable variation. Longer holds followed. A Windows scan returned busy (170) during the first elevated hold. The script returned to 11 dBm and retried with bounded scanner retries. See [scan data](WIFI_C5MK_SIGNAL.csv). Gate client RSSI measures the opposite direction.

The opening five baseline readings had a median of -45 dBm. The uninterrupted elevated hold had a median of -40 dBm across ten samples. The last five baseline readings had a median of -41 dBm. The bench safety timeout restored 44 between 43.76 and 48.53 seconds without a host command. Two transition samples at 48.53 and 52.70 seconds are excluded from the steady baseline. Variation between baselines prevents a precise gain estimate. No distance or calibrated radiated power was measured.

Restored the original, untouched RC1 app0 slot and verified the original size, SSID, C5 version, online status and two-way communication. The inactive app1 slot contains the temporary test image until the next OTA. No filesystem or C5 firmware update was performed. Removed the temporary Windows network profile. A spurious secondary-channel readout was observed under IDF 4.4.7. The local production source now initialises and validates that field and was rebuilt, but the correction has not been tested on hardware.
