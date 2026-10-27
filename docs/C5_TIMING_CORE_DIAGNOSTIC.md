# C5 authoritative timing diagnostic on S3

This is an opt-in investigation, not a release qualification. Define
`C5_TIMING_CORE_V1=1` and use a version containing `diag`. Default builds keep
the existing USB history behavior and do not advertise this capability.
The estimator remains the integer-millisecond plateau middle.

## Ownership and compatibility

Status retains its firmware-3 prefix and appends
`,timing_core_v1,<active-token>,<retention-interval-us>`. Old hosts may ignore
the suffix and continue receiving unchanged `M` records. New hosts use their
legacy detector only when capability is absent. A capable device awaiting
negotiation must not be represented as an authoritative timing session.

`T,<token>,<enter0>,<exit0>,...,<enter7>,<exit7>` atomically configures all
eight seats. Token is a nonzero uint32; all thresholds are decimal 1..254.
The reply `t,<token>` means the complete buffer pool and configuration were
accepted. Repeating the same token/configuration is idempotent. `T,0`, a new
scan list, gain change or update releases that session; renegotiate afterwards.
Never infer activation from a partially parsed command.

Binary frames use the existing A5/length/payload/CRC envelope. Integers below
are little endian; offsets are within payload, starting at zero.

|Record|Offsets and fields|
|---|---|
|D, 27 bytes|0 type; 1 token:u32; 5 seat:u8; 6 pass sequence:u8; 7 pass time us:u32; 11 canonical peak:u16; 13 RH peak:u8; 14 history first us:u32; 18 history last us:u32; 22 clip count:u16; 24 gain:u8; 25 estimator:u8; 26 flags:u8|
|L, 26 bytes|0 type; 1 token:u32; 5 sequence:u8; 6 seat:u8; 7 history level:u16; 9 RH history level:u8; 10 first us:u32; 14 last us:u32; 18 current level:u16; 20 RH current:u8; 21 current time us:u32; 25 flags:u8|

D flags: 1 truncated/unavailable clip, 2 clipping coverage unknown,
4 gain changed, 8 retained samples decimated, 16 boundary anchor raised.
Estimator 0 is plateau middle. L flags: 1 actual crossing, 2 shown crossing
held through merge. Full-scale levels equal the RH value multiplied by four;
they are not independent higher-resolution RF measurements. `M` retains its
original source levels. A matching history record precedes each D record.

## Buffer and history meaning

`passcore::Core` owns admission, retune settling, jump rejection, merge and
time selection. `ClipBuffer` stores about 400 ms before Enter through the
bounded pass window, at most two seconds and at most 2048 points. If eight
full buffers cannot fit, the diagnostic retries an entire eight-seat pool
of 1024 points with a 2 ms retention interval. The detector still sees every
available sample. Allocation failure disables authoritative negotiation;
there is no partial-seat success. Truncation and unknown coverage are explicit.

Diagnostic history is an adapter for RH Marshal: provisional maxima remain
below the selected final anchor, and the final point is published with the
live counter in the same snapshot. It is intentionally not raw RSSI. Default
USB builds retain their original history. Preserve raw traces separately for
estimator analysis.

RH enters on `RSSI > Enter`; the live core admits `RSSI >= Enter`. A pass
whose peak equals Enter therefore needs an anchor one code higher. History
is capped at 254 because the real RH client rejects 255. **Enter 254 cannot
represent that boundary pass in Marshal.** Four strict native cases retain
one live pass and zero recalculated passes. Supported threshold/admission
policy needs an explicit decision; do not describe this as universal parity.

## Validation and limits

Run `multipilot/test/run.sh` unchanged, then `multipilot/test/run_passcore.sh`.
The latter includes the core, USB adapter and diagnostic link tests. S3 native
wire, multipilot, closed-loop, compatibility and actual-RH-client tests are
in the gateway repository. Hardware images must compile and pass host tests
before flashing. Explicit `c5zero_timingdiag` and `xiaoc5_timingdiag` targets keep shipping
environments unchanged.

The current investigation has exact synthetic route parity, but archived RF
replay regresses worst crossing error by 9.715 ms and 16.146 ms on runs D/F,
and pooled SD from 10.0618 to 10.9335 ms. Those guard failures prevent an
accuracy-release claim. Physical USB response and heap checks do not replace
fresh rig measurements, mixed-frequency qualification or field holdout data.

## Gateway reproduction

Diagnostic targets: `WaveshareS3ETH_TimingCoreDiag` and `FPVGateC5MKAIO_TimingCoreDiag`. Both include `C5_TIMING_CORE_V1` and the existing one-seat `C5_TIMING_TRACE` recorder. The version is `alpha-5-diag-core1`. The recorder captures post-C5 levels before gateway smoothing; in authoritative mode input and filtered columns are identical. It is a one-seat bounded PSRAM recorder, not an eight-seat continuous flight logger. Download and archive before another capture overwrites it.

Native commands (from gateway root):

```text
python tests/native/c5link-wire/build.py --source-root .
python tests/native/c5link-wire/build.py --source-root . --timing
python tests/native/c5multipilot-timing/build.py --source-root .
python tests/native/timing-core-loop/build.py --s3-root . --c5-root <C5-checkout> --timing-core
```

The four-way matrix script and README in `tests/native/timing-core-loop/` require explicit old/new roots and write their outputs separately. New-C5/old-S3 preserves legacy M processing. New-S3/old-C5 retains its legacy extra EMA/detector. New/new accepts ordered typed records only for its active token; loss is counted rather than replaced with a second detector. The gateway retains normal race/Gate-1/manual/MinLap bookkeeping. Native agreement does not qualify the unavailable physical S3/AIO routes.

## Mixed-channel clock bound

Only active authoritative sessions train the C5-to-S3 clock from `t0 + max(encoded dt)`, rather than the first capture `t0`. This includes a failed-dump slot timestamp while still dropping its RSSI, and uses maximum dt because a shared-frequency seat may repeat an earlier capture. The legacy path is unchanged. Run `python tests/native/c5-clock-bound/build.py --source-root . --expect-fixed`; it includes the legacy wire suite and real parser/multipilot history snapshots. The original mapper reproduced a valid L point750us in the future, yielding an unsigned web age4294966546us; the fixed case has450us age. This bounds the demonstrated case, not absolute calibration. Encoded dt saturates65535us and modulo ordering assumes relevant differences less than2^31us. Physical mixed-channel testing remains required.
