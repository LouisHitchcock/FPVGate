# C5MK AIO extended 20 dBm load test

Outcome: interrupted by the host temperature guard. Sustained operation remains unqualified.

The same temporary qualification firmware as [the initial API test](WIFI_C5MK_POWER_API.md) ran on app1. One enclosed Windows Wi-Fi client exchanged data over channel 6, HT20. USB access was independent. The plan alternated five baseline blocks with four 20 dBm blocks. Each group requested four Wi-Fi status responses and downloaded the compressed script.js file, checking its length and SHA-256 against the previous test. The host checked the S3, Wi-Fi, C5 link and race state after each group. The script stopped at one internal sensor sample at or above 87 C or two consecutive samples at or above 86 C. These are conservative test criteria, not device specifications.

The original firmware reported 83.6 C before testing. In the completed 11 dBm baseline, 52 status requests and 13 verified downloads ran with readings of 83.6 to 84.6 C. The 20 dBm request was verified at t=15.879 s. The first USB sample at the elevated setting reported 83.6 C. Seven complete traffic groups (28 Wi-Fi status requests and seven verified downloads) preceded the stop. Driver readback remained 80 and the final two readings were 86.6 C at t=22.508 and 23.370 s. The host requested rollback and verified 11 dBm at t=23.761 s. A later USB check showed 83.6 C. The host ended this trial before the firmware timeout.

The S3 stayed online without an observed reset or brownout. The C5 link remained bidirectional, RX bytes increased and all monitored UART error counters remained zero. Heap low reached 61564 bytes, and maximum reported C5 polling gap was 3096 us. No 20 dBm scan or complete latency block was available because the guard interrupted the block. The sensor measures silicon temperature imprecisely and does not establish ambient temperature, thermal damage or a device limit. No calibrated RF, rail voltage or timing measurements were made. The starting temperature and enclosure make it impossible to attribute the change solely to the power setting.

Restored original RC1 app0, verified C5 1.3.1 online and hearing the S3, and removed the temporary client profile. The test image remains inactive in app1. [Raw samples](WIFI_C5MK_20DBM_LOAD.jsonl) use seconds from the start of the script. Only completed blocks have full latency and rate arrays.

## Retry with a 90 C guard (20 December 2026)

Outcome: all nine blocks completed, but only in 20-second bursts. Sustained 20 dBm operation is still unqualified.

The user raised the host stop to one sample at or above 90 C, or two consecutive samples at or above 89 C. These are test criteria, not device ratings. They confirmed the gate, antenna and Windows client were enclosed, with shielded USB, and said some cooling had been added. Because the Ally's SSH was unavailable, the user approved this one run from the PC. The same qualification image (SHA-256 89B1C5E9…7E76, 1621424 bytes) ran on app1. The harness now logs every latency and download sample as it is taken.

Before loading, the original RC1 reported 83.6 C at idle with no client. There were 160 health samples over 158 s. Readings at 11 dBm ranged 83.6 to 86.6 C (median 85.6, n=77). Readings at 20 dBm also ranged 83.6 to 86.6 C (median 85.6, n=83). Peak was 86.6 C, and the guard did not trip. The sensor reports in 1 C steps, and within that resolution it showed no difference between the two settings. The earlier 86.6 C stop therefore matches the general traffic load, not the power setting. Every 20 dBm block returned to 11 dBm through the firmware's 20-second timed fallback, at 20.4 to 20.7 s. This test cannot show the temperature at sustained 20 dBm. Answering that needs a qualification image with a longer, explicitly approved hold.

| Block | dBm | Median latency (ms) | p95 (ms) | Median Mbps | Client RSSI (dBm) |
|---|---|---|---|---|---|
| 0 | 11 | 26.1 | 38.4 | 2.72 | -41 |
| 1 | 20 | 27.2 | 40.7 | 2.26 | -34 |
| 2 | 11 | 23.0 | 37.8 | 2.55 | -45 |
| 3 | 20 | 29.5 | 39.3 | 2.51 | -40 |
| 4 | 11 | 17.7 | 35.1 | 2.74 | -44 |
| 5 | 20 | 17.8 | 32.2 | 2.26 | -35 |
| 6 | 11 | 18.0 | 38.2 | 2.69 | -50 |
| 7 | 20 | 19.2 | 40.0 | 2.36 | -39 |
| 8 | 11 | 23.9 | 49.9 | 2.67 | -47 |

Client RSSI was about 6 to 10 dB stronger at 20 dBm. Latency was unchanged and throughput was no higher. At this short enclosed range, the link gained nothing from the extra power. The S3 stayed online on app1 without a brownout or start failure. Heap low was 58880 bytes, and the maximum C5 poll gap was 3249 us. All UART error counters stayed at zero.

After the run, original RC1 app0 was restored at 11 dBm (85.6 C). C5 1.3.1 was online and hearing the S3, with no frame errors and RX bytes rising. The temporary PC Wi-Fi profile was removed. The test image stays inactive in app1. [Raw samples](WIFI_C5MK_20DBM_LOAD_90C.jsonl).
