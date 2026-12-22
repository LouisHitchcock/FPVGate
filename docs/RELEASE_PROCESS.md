# FPVGate release process

This guide reflects `tools/package_release.py`, `tools/publish_r2_release.py`
and the two checked-in workflows:

| Workflow | Trigger | Result |
| --- | --- | --- |
| `.github/workflows/publish-firmware-r2.yml` | Push of a stable tag `vX.Y.Z` (and the `ci/github-release-r2` test branch) | Builds and verifies the six shipping boards, then publishes immutable objects and a manifest to Cloudflare R2 (`downloads.fpvgate.xyz`). Tag builds only publish after the tag is confirmed to be on `main`. |
| `.github/workflows/manual-release-build.yml` | `workflow_dispatch` only | Builds the six boards and uploads Actions artifacts plus a combined ZIP. Does not publish. |

A documentation-only commit does not change published binaries.

## Version and source

Set `lib/VERSION/version.h`: `FPVGATE_VERSION` is the base version and
`FPVGATE_VERSION_STAGE` the suffix. A stable release uses an **empty** stage
and a tag matching `^v[0-9]+\.[0-9]+\.[0-9]+$` (for example `v1.9.1`);
pre-releases keep a non-empty stage such as `rc.1`.
`FPVGateC5MKAIO_EMAProbe` and the `_UARTTrace` variants override or extend the
build for diagnostics and are never shipping targets.

Record the exact source commit, board set and hashes. A release tag must
identify the source used for its images; do not move a public tag.

## Shipping boards

| Environment | Flash | Filesystem offset |
| --- | --- | --- |
| `FPVGateC5MKAIO` | 8 MB | `0x410000` |
| `FPVGateAIO` | 8 MB | `0x410000` |
| `FPVGateSolo` | 8 MB | `0x410000` |
| `SeeedXIAOESP32S3` | 8 MB | `0x410000` |
| `ESP32S3` | 8 MB | `0x410000` |
| `WaveshareS3ETH` | 16 MB | `0x610000` |

Keep this table, `BOARDS` in the packaging/publishing scripts and the
workflow matrices in agreement. Community targets (`ESP32S3SuperMini`,
`LilyGOTEnergyS3`, `WaveshareESP32S3LCD2`, `XIAOS3Plus`) are outside the
release scope.

## Automated stable publishing (R2)

On a `vX.Y.Z` tag, `publish-firmware-r2.yml`:

1. Validates the tag format and that the tagged commit is an ancestor of
   `origin/main`.
2. Installs PlatformIO 6.1.18 and runs
   `python tools/package_release.py --version vX.Y.Z`, then
   `python tools/publish_r2_release.py vX.Y.Z --verify-only`.
3. Uploads the verified package as an Actions artifact (`verified-firmware`).
4. In a separate job, downloads that artifact and runs
   `python tools/publish_r2_release.py vX.Y.Z`, which checks every file
   against `SHA256SUMS` and uploads immutable objects under
   `releases/vX.Y.Z/<board>/` in the `fpvgate-downloads` bucket, plus a schema-1
   manifest listing each board's parts, offsets, sizes and SHA-256 hashes and
   the release notes.

The web flasher and the gate's **Firmware & backup > Install Update** list
stable releases from that versioned firmware API and pick the files for the
detected board. Secrets (`FPVGATE_R2_ACCESS_KEY_ID`,
`FPVGATE_R2_SECRET_ACCESS_KEY`, `CLOUDFLARE_ACCOUNT_ID`) live in the repository
settings; never put them in source.

## Build and package locally

```sh
python tools/package_release.py --version vX.Y.Z
```

The script builds app and filesystem for each shipping environment, reads
filesystem offsets from the partition CSV and fails if artifacts are missing.
Run it from PowerShell on Windows. `--only ESP32S3 FPVGateAIO` limits the board
set; `--skip-build` packages existing `.pio/build` outputs (only when they are
known to match the recorded source). It writes `SHA256SUMS`.

## Package layout

Each board's bootloader, partitions, firmware and LittleFS image is copied
into three layouts under `release/<tag>/`:

| Path | Consumer |
| --- | --- |
| `<BOARD>-<part>.bin` | Individual/manual downloads |
| `boards/<BOARD>-<SIZE>-<part>.bin` | Legacy size-qualified flasher layout |
| `<BOARD>/<part>.bin` | Board-ID web flasher, device updater and R2 publisher |

Names and case must match the device's `FPVGATE_BOARD_ID`. The script also
writes `<BOARD>-FLASH_INSTRUCTIONS.txt`, `Supported_Boards.txt` and a shared
`boot_app0.bin`.

## Wired flashing and upgrades

| Offset | Image |
| --- | --- |
| `0x0` | bootloader |
| `0x8000` | partition table |
| `0xe000` | `boot_app0.bin` |
| `0x10000` | application |
| `0x410000` (8 MB) / `0x610000` (16 MB) / `0x290000` (4 MB) | LittleFS |

Use the generated board command. `boot_app0.bin` selects the freshly written
app0 after a previous OTA session. From 1.7.x, perform a full wired flash (the
partition table changed in 1.8); OTA cannot alter the partition table.

## Verify before tagging

1. Run `npm test --prefix tests -- --runInBand` and the relevant native checks.
2. Build app and filesystem for all six shipping boards.
3. Confirm each image's board, stage (empty for stable), flash size and layout.
4. Verify packaged copies and checksums
   (`python tools/publish_r2_release.py vX.Y.Z --verify-only`).
5. Run device, component and page-load tests on available boards and record
   gaps, including C5 closed-browser completion, save retry, Discard & Reset
   and matching web assets.
6. Back up real device data before any write test or flash.
7. Write release notes stating the actual validation and known limits.

Historical alpha packages can still be checked with
`node tools/verify_alpha5_release.mjs`; it applies only to that artifact set.

## Contributor CI and release validation

The GitHub [contributor workflow](../.github/workflows/contributor-validation.yml) builds `ESP32S3` and `FPVGateC5MKAIO` with matching LittleFS images, and checks portable timing, FPVScores and the release manifest contract. These checks use synthetic packages for the Cloudflare contract. Validate private release commits before making them public, then use the six-board packaging path for release evidence.

For the production AIO, record the exact C5MK 1.3.1 receiver commit and build its `c5mkaio` environment with the SRAM check. The S3's stable OTA selector reads the Cloudflare firmware API. The built-in receiver updater reads C5MK GitHub Releases independently, so verify both channels and the paired hardware.

## After publication

Run the read-only delivery check from the approved source checkout:

```sh
python tools/verify_r2_delivery.py v1.9.1 --commit APPROVED_FULL_SHA --verify-bytes
```

Replace `APPROVED_FULL_SHA` with the tagged source commit. The check compares the immutable R2 manifest with the versioned API, verifies the expected boards, parts and offsets, and checks the Worker download headers using HEAD. With `--verify-bytes`, it also hashes the files fetched directly from R2. The API may take a few minutes to reflect a new release. Record the delivery result alongside the bench OTA result.

Check each board's manifest entry and downloads (lengths and hashes), flash a
matching bench board, verify `/version` and `/api/system/info`, then test the
app, storage, receiver and OTA. Report untested boards explicitly.

Pre-releases are not published by the R2 workflow; build them with the manual
workflow or locally and distribute them deliberately. A same-version refresh
must preserve prior provenance and be disclosed in its notes.

Historical notes under `release/` describe past releases; they are not current
build instructions.
