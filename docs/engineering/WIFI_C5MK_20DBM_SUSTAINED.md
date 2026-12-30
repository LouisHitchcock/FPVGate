# C5MK AIO sustained 20 dBm test (20 December 2026)

Outcome: completed 60 minutes at 20 dBm under continuous load. The sensor reading stabilised about 4 C above the matched 11 dBm level. There was no reset, brownout, C5 link fault or lasting Wi-Fi failure. This is one board in one enclosure, not a field qualification.

## Setup

At the user's request, temperature protection and timeouts were removed. A temporary image (SHA-256 85508AB2…C526, 1621408 bytes, app1) dropped the 20-second fallback and the 10-minute boot window used in [the earlier tests](WIFI_C5MK_20DBM_LOAD.md). Its other changes matched that image: volatile settings, USB-only power control and a return to 11 dBm on race lock. The host script had no temperature stop and returned the board to 11 dBm on exit. The user confirmed the gate, antenna and Windows client were enclosed, with shielded USB, and that the added cooling had been removed. Because the Ally's SSH was unavailable, the user approved building and running the test on the PC.

The plan ran 5 min at 11 dBm, then 60 min at 20 dBm, then 10 min at 11 dBm. Every group made four Wi-Fi status requests and one checksum-verified script.js download, followed by a USB health sample. The channel was 6, HT20, with a single client. Driver readback was 44 or 80 quarter-dBm, which is a ceiling and not measured EIRP. The driver reported country CN.

## Results

| Phase | Health samples | Sensor min / median / max (C) | Median latency (ms) | p95 (ms) | Median Mbps | Status GETs | Downloads |
|---|---|---|---|---|---|---|---|
| 11 dBm, 5 min | 372 | 84.6 / 86.6 / 87.6 | 19.2 | 37.9 | 2.75 | 1488 | 372 |
| 20 dBm, 60 min | 4060 | 86.6 / 90.6 / 93.6 | 19.6 | 39.1 | 2.38 | 16236 | 4058 |
| 11 dBm, 10 min | 690 | 86.6 / 87.6 / 89.6 | 20.5 | 39.6 | 2.52 | 2760 | 690 |

Sensor median by minute was 88.6 C at 5 min into 20 dBm. It was 90.6 C from 10 min until the end of the block, with short peaks of 91.6 to 93.6 C. The reading levelled off and did not keep climbing. After returning to 11 dBm it fell to 88.6 C within a minute and 87.6 C by 10 minutes, still 1 C above the starting median. The sensor reports in 1 C steps, and its absolute accuracy is unknown.

Client RSSI was -32 to -46 dBm at 20 dBm and -48 to -49 dBm at 11 dBm. Latency was unchanged. Throughput was about 13 % lower at 20 dBm, as in the short test. Every download passed its checksum. Two Wi-Fi connect timeouts occurred (t=3004 s and 3357 s), and each recovered on the next request without a reconnect. Over USB, the S3 stayed on app1 for the whole run with uptime rising continuously. There was no brownout or start failure. The C5 stayed online and hearing the S3, with every UART error counter at zero and a maximum poll gap of 4160 us. Heap low fell from 58940 to 45448 bytes about 8 minutes in, during the first minutes at 20 dBm, and stayed there. That is 5448 bytes above the unchanged 40000-byte floor.

## Interpretation

At this load and enclosure, sustained 20 dBm raised the sensor reading by about 4 C to a stable level near 90.6 C, without a thermal or functional failure. Whether cooling is needed depends on the margin required at higher ambient temperatures, such as outdoors in sun or with heavier traffic, and on the board's rated limits. This test does not establish either. At this short range the higher power improved RSSI but gave no latency or throughput benefit. The heap-low drop should be explained before any build with higher power.

Afterwards, original RC1 app0 was restored at 11 dBm (87.6 C) with C5 1.3.1 online and hearing the S3. The temporary PC Wi-Fi profile was removed. The normal C5MK build was rebuilt and matched its recorded SHA-256 ac03cb14…bb5c. The test image stays inactive in app1. [Raw samples](WIFI_C5MK_20DBM_SUSTAINED.jsonl).
