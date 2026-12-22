# C5MK AIO power API bench test, 20 December 2026

One USB-powered FPVGateC5MKAIO and an Intel Wireless-AC 7265 client. The operator confirmed a closed RF enclosure with the client antenna inside, in the UK with the stock gate antenna. Shield attenuation was not independently measured. The hotspot used channel 6, HT20, b/g/n. The SDK reported country CN. The results do not qualify a UK deployment, and the production ceiling remains 11 dBm.

The temporary RC2-based app1 used the new POST /api/wifi handler and driver readback, a test-only 80-unit limit, USB-only writes and volatile profile storage. No C5 firmware, settings or filesystem update. The handler rejected 10, 21, 11.5 and the string "11" with HTTP 400. Each valid block returned HTTP 202, then applied with the expected raw and nominal ceilings. The USB host checked Wi-Fi, S3 and C5 state independently. Each block sent 25 new HTTP GETs to /api/wifi over Wi-Fi and downloaded /script.js five times. Each 114206-byte compressed body matched the previous baseline SHA-256 837aeed2e2b16033e261cd7f3425930464a38ba30654c67ebd2434e90d5952e0.

| Nominal dBm | Driver units | PC RX dBm | Median download Mbps | S3 sensor C | Uptime s |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 11 | 44 | -42 | 2.436 | 82.6 | 42 |
| 5 | 20 | -47 | 2.786 | 82.6 | 51 |
| 8 | 34 | -47 | 2.656 | 82.6 | 60 |
| 11 | 44 | -45 | 2.538 | 82.6 | 70 |
| 13 | 52 | -42 | 2.656 | 82.6 | 79 |
| 14 | 56 | -41 | 2.545 | 83.6 | 88 |
| 15 | 60 | -41 | 2.250 | 83.6 | 98 |
| 16 | 66 | -39 | 2.538 | 83.6 | 107 |
| 18 | 72 | -37 | 2.337 | 83.6 | 117 |
| 20 | 80 | -35 | 2.091 | 84.6 | 126 |
| 11 | 44 | -43 | 2.656 | 83.6 | 146 |

All 275 status requests and 55 downloads completed. No observed brownout, restart, C5 link loss, FIFO overflow, buffer-full event, framing error, invalid record, deaf event or UART write failure. Minimum reported internal heap was 55040 bytes. Maximum reported C5 poll gap reached 3156 us. The internal sensor read 81.6 C on RC1 before installation. The temporary 20-second timeout reverted driver readback from 80 at 19.31 s to 44 at 20.47 s without a host power command. Timeout polling used USB. Wi-Fi traffic occupied only part of the hold.

[Raw measurements](WIFI_C5MK_POWER_API.jsonl) include per-request latencies in ms (coarse Windows monotonic clock), payload rates in Mbps, one client-side directed scan per block with BSSID and increasing timestamp checked, and cumulative UART RX bytes. One observation per elevated setting, ascending order and a strong link limit interpretation. The 11 dBm scans varied by 3 dB. No calibrated RF output, power rail, regulatory compliance, range, race timing, sustained thermal stability, cold boot or EEPROM persistence verification was performed. No throughput advantage was demonstrated at 20 dBm.

Restored original RC1 app0 (1610288 bytes) and confirmed C5 1.3.1 online and hearing S3. Temporary app1 remains inactive until overwritten. The rebuilt local production application matched its pre-test SHA-256 ac03cb14053af896f0fba8f88bfc727b4407e6e8e2de2cb6b7c2f91df916bb5c. The temporary build hash was 89b1c5e9aaa9d7892d7094a57ea0a950af0186e2eda328ae6d41e99eea387e76.
