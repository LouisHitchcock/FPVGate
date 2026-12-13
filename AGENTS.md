# FPVGate: Agent Development Instructions

FPVGate is the ESP32-S3 FPV lap timer, race manager, and embedded web interface. Receiver RF scanning and direct USB RotorHazard firmware live in the separate [FPVGateC5MK](https://github.com/LouisHitchcock/FPVGateC5MK) repository.

Authoritative guides: [Architecture](docs/ARCHITECTURE.md) | [Development](docs/DEVELOPMENT.md) | [Contributing](CONTRIBUTING.md) | [Release process](docs/RELEASE_PROCESS.md)

## Repository map

- `src/main.cpp`: Firmware entry point and main loop.
- `lib/`: Core firmware modules (`CONFIG`, `C5LINK`, `RACECONTROL`, `EVENTDIRECTOR`, `RACEHISTORY`, `TRACKMANAGER`, `WEBSERVER`, `STORAGE`, `WEBHOOK`).
- `targets/` and `platformio.ini`: Board environments, build flags, and dependencies.
- `data/`: Editable, uncompressed embedded web UI (`index.html`, `script.js`, `c5-multipilot.js`, `locales/`).
- `tests/`: Jest UI/host tests, native C++ harnesses (`tests/native/`), and Python release/FPVScores checks.
- `scripts/` and `tools/`: Build hooks (including `scripts/gzip_assets.py`), packaging, and developer utilities.

## Verified build and test commands

Run from the repository root:

```sh
# Firmware + matching LittleFS image (select target explicitly: ESP32S3, FPVGateC5MKAIO, etc.)
python -m platformio run -e ESP32S3
python -m platformio run -e ESP32S3 -t buildfs
python -m platformio run -e FPVGateC5MKAIO
python -m platformio run -e FPVGateC5MKAIO -t buildfs

# Host / frontend / contract tests (no hardware required)
npm install --prefix tests --no-audit --no-fund
npm test --prefix tests -- --runInBand
bash tests/native/build_c5_slot_test.sh
pwsh -File tests/native/build_lap_discard.ps1
node --test tests/event-fpvscores.test.mjs
python -m unittest discover -s tests -p "test_fpvscores_uploader.py" -v
python -m unittest discover -s tests -p "test_*release.py" -v
```

## Hard constraints and common mistakes

- **Edit `data/`, never generated output:** PlatformIO runs `scripts/gzip_assets.py` to stage gzipped web assets. Always rebuild `-t buildfs` when changing `data/`; never edit `.pio/` outputs.
- **Timing and concurrency:** Keep C5 UART sample ingress and crossing detection free of slow I/O. Preserve sample-time-to-S3 clock mapping, queue bounds, and cross-task SSE locking.
- **Gate-owned race persistence:** For gate-managed races, firmware owns history writes; browser clients must observe completion rather than issuing duplicate saves.
- **Memory and partitions:** Keep RAM/flash tight on non-PSRAM boards. Do not alter `custom_*.csv` partition tables or OTA sizing without checking `tests/ota-size-guard.test.js` and `docs/RELEASE_PROCESS.md`.
- **Compatibility:** Preserve EEPROM migrations (`lib/CONFIG`), HTTP/SSE/WebSocket Timing API v1 contracts (`docs/FPVGATE_API_V1.md`), C5 UART framing, and i18n fallbacks (`data/locales/en.json`).
- **Dependencies:** Keep library pins in `platformio.ini` / `targets/` and avoid unnecessary runtime or frontend dependencies.
- **Style, comments and docs:** Follow [CONTRIBUTING.md](CONTRIBUTING.md#code-style-comments-and-documentation) and `.editorconfig`. Do not use emojis or em dashes in code, comments or documentation. Write comments that explain why non-obvious code exists rather than restating what it does.

## Pull request expectations

- Target public GitHub `main` unless a maintainer specifies another branch. Keep PRs narrowly scoped and avoid reformatting untouched code.
- Update relevant docs and fixtures when behaviour changes.
- Record the exact commands run and clearly state what still requires physical hardware validation (RF timing, SD card behaviour, physical Ethernet/Wi-Fi, or OTA on a gate).
