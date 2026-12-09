# C5MK AIO UART bench handoff, 22 November 2026

## Current finding

The affected AIO intermittently loses the C5-to-S3 UART return at 921600 baud, 8N1. In the echo state, the S3's command arrived at the C5 RX pad and appeared on the return wire within the same transmission. Measured edge separation was 0–8 ns across 125 falling edges, with probe and instrument skew uncalibrated. The old S3 parser could count its own echoed command as an online indication. Genuine C5 frames were also observed at both return pads with unusable voltage levels. In another failed state, the return line was held below a usable logic-high level.

The local 3.3 V rails held their working voltages in fault captures. The two module grounds differed by about 6–12 mV at UART bit centers during the echo. With the S3 held in hardware reset, the C5 could sometimes drive the connected line high, but one driven-high capture held near 0.5 V for at least 1.5 s with a 3.26 V C5 rail. Verified reflashes, cold reboot, and a logged S3 UART reinitialization did not reliably recover the failed assembly. Releasing S3 TX briefly allowed real C5 traffic in three of four windows. All four active S3 drive strengths still echoed during the live sweep.

The hand-wired spare ran the C5MK AIO firmware on the same GPIO11/12 pin pair without the observed fault while the AIO failed. The populated carrier UART connection is the leading suspect. Reworking the C5 also changed its joints and mounting, so this does not distinguish a PCB layout or footprint defect from a populated assembly fault.

## Single-wire repair

With power removed, electrically isolate **XIAO ESP32-C5 D6 / GPIO11 (TX)** from its corresponding carrier contact and wire it directly to **XIAO ESP32-S3 D4 / GPIO5 (RX)**. Leave the **S3 D3 / GPIO4 TX to C5 D7 / GPIO12 RX** direction on the carrier. The wire must be the only connection from the C5 TX pad into the S3 RX net. Confirm the pin mapping and absence of shorts before applying power. Some bench scope channel labels were reversed. Identify direction by GPIO and decoded traffic.

The two-wire bypass initially restored RSSI. The single-wire repair then completed an eight-hour observation window with 196.4 million decoded samples. USB telemetry was unavailable for approximately 85 minutes early in the run, and counters restarted. The final 6 h 16 min were continuously observed, with 187.5 million decoded samples and zero new dropouts, framing errors, FIFO overflows, bad records, sequence gaps or queue drops. This qualifies the observed interval on the tested repair; it is not an uninterrupted eight-hour pass or a production redesign validation.

## Code and repeatable testing

- FPVGate carries the staging pause, hardware-profile checks, echo rejection, reply diagnostics and the opt-in S3 UART recovery experiment. The recovery build logged one reset and correctly reported the unresolved RX stall.
- C5MK carries trial/profile verification, stale TX pad release, and the optional command counter in status. Its UART recovery and static pad-cycle experiments are bench-only CMake flags. The pad-cycle image deliberately interrupts UART at startup; use the standard C5MK AIO image for repair qualification.
- Read the USB-bound dashboard RSSI event stream with the Accept header set to text/event-stream. Check progression of decoded sample and record counters, UART error deltas, and transport outages separately. Keep original captures and serial transcripts private unless independently reviewed.
- For a revised carrier, provide accessible pads on both ends of each UART signal and a removable series link per direction. Qualify the layout on a representative populated run before treating the temporary wire repair as a design fix.

[FPVGate handoff branch](https://github.com/LouisHitchcock/FPVGate/tree/work/remote-handoff-20261122) · [C5MK handoff branch](https://github.com/LouisHitchcock/FPVGateC5MK/tree/work/remote-handoff-20261122) · [Website handoff branch](https://github.com/LouisHitchcock/FPVGate-Website/tree/work/remote-handoff-20261122)
