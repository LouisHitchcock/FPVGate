#!/usr/bin/env python3
"""Build every shipping board and assemble a release directory.

Packaging a release by hand means about forty file copies across two naming
conventions, and a single typo produces a 404 in the web flasher that is only
noticed by a user trying to flash. This does the whole thing from the board
table below, so the names cannot drift.

Two copies of each binary are written, because they serve different consumers:

* `release/vX.Y.Z/boards/<BOARD>-<SIZE>-<part>.bin` is what the web flasher at
  fpvgate.xyz fetches, and the `-8MB-` / `-16MB-` infix is load-bearing. These
  must be committed to the repository - the site pulls from GitHub, not from
  release assets.
* `release/vX.Y.Z/<BOARD>-<part>.bin` is for people flashing by hand, and is
  what gets attached to the GitHub release.

    python tools/package_release.py --version v1.8.0
    python tools/package_release.py --version v1.8.0 --skip-build

On Windows, run this from PowerShell rather than Git Bash. PlatformIO refuses
to install its esptool package under MSys and the filesystem build fails.
"""

import argparse
import hashlib
import os
import re
import shutil
import subprocess
import sys

# The six boards in the 1.9.0 release scope. Keep in step with the matrix in
# .github/workflows/manual-release-build.yml.
BOARDS = [
    ("ESP32S3", "8MB", "ESP32-S3 DevKitC-1 (8MB Flash)"),
    ("FPVGateAIO", "8MB", "FPVGate AIO V3 (XIAO ESP32S3, 8MB)"),
    ("FPVGateC5MKAIO", "8MB", "FPVGate C5MK AIO (XIAO ESP32S3 + XIAO ESP32C5, 8MB)"),
    ("FPVGateSolo", "8MB", "FPVGate Solo (XIAO ESP32S3, 8MB)"),
    ("SeeedXIAOESP32S3", "8MB", "Seeed Studio XIAO ESP32S3 (8MB)"),
    ("WaveshareS3ETH", "16MB", "Waveshare ESP32-S3-ETH (16MB, Ethernet)"),
]

PARTS = ["bootloader", "partitions", "firmware", "littlefs"]

# Offsets the web flasher and the manual instructions both use. bootloader sits
# at 0x0 on the S3, unlike the classic ESP32's 0x1000.
OFFSETS = {"bootloader": "0x0", "partitions": "0x8000", "firmware": "0x10000"}

# Arduino's otadata image choosing app0, at otadata (0xe000 in every FPVGate
# partition table). Without it a board last updated over the air keeps booting
# its old app from app1 after a wired flash writes the new one to app0.
BOOT_APP0 = os.path.join(os.environ.get("PLATFORMIO_CORE_DIR", os.path.expanduser("~/.platformio")),
                         "packages", "framework-arduinoespressif32", "tools", "partitions", "boot_app0.bin")
OTADATA_OFFSET = "0xe000"

FLASH_INSTRUCTIONS = """FPVGate {version} - {description}

Flash all five files in one command. The filesystem offset differs per board,
so use the value below rather than one from another board's instructions.

esptool.py --chip esp32s3 --port <PORT> --baud 460800 write_flash -z \\
  0x0      {board}-bootloader.bin \\
  0x8000   {board}-partitions.bin \\
  0xe000   boot_app0.bin \\
  0x10000  {board}-firmware.bin \\
  {fs_offset}  {board}-littlefs.bin

Notes
-----
* boot_app0.bin makes the gate start the firmware just flashed. Leave it out
  and a gate that was last updated over the air keeps starting its old
  firmware.
* Upgrading from 1.7.x MUST be a full wired flash like the one above. An
  over-the-air update replaces the application only and leaves the old
  partition table in place, which a 1.8 or newer filesystem image will not fit.
* The easier route is the web flasher at https://fpvgate.xyz, which does all
  of this from a browser.
* After flashing, the gate is reachable over USB-C at http://192.168.7.1 as
  well as over WiFi. USB networking works on Windows and Linux; macOS is not
  supported, because Apple removed RNDIS.
"""


def pio_command(arguments):
    """Build a PlatformIO invocation that does not depend on PATH.

    `pio` is only on PATH if the user installed the shell shims, which is not
    the case inside PlatformIO's own virtualenv - the obvious `["pio", ...]`
    fails there with WinError 2. Running it as a module off the interpreter
    executing this script always resolves.
    """
    executable = shutil.which("pio") or shutil.which("platformio")
    if executable:
        return [executable] + arguments
    return [sys.executable, "-m", "platformio"] + arguments


def run(arguments):
    command = pio_command(arguments)
    print(f"  $ {' '.join(command)}", flush=True)
    result = subprocess.run(command)
    if result.returncode != 0:
        raise SystemExit(f"FAILED: {' '.join(command)}")


def filesystem_offset(environment):
    """Read the spiffs offset from the board's partition CSV.

    Hardcoding it per board is how flash instructions end up wrong after a
    partition change, which is exactly what happened to the 8MB layout in this
    release.
    """
    import configparser

    parser = configparser.ConfigParser()
    parser.read("platformio.ini")
    for extra in parser.get("platformio", "extra_configs", fallback="").split():
        parser.read(extra)
    section = f"env:{environment}"
    csv = parser.get(section, "board_build.partitions", fallback=None)
    if not csv:
        return None
    for candidate in (csv, os.path.join("targets", csv)):
        if os.path.isfile(candidate):
            with open(candidate) as handle:
                for line in handle:
                    if line.strip().startswith("#") or "," not in line:
                        continue
                    fields = [f.strip() for f in line.split(",")]
                    if fields[0] in ("spiffs", "littlefs"):
                        return fields[3]
    return None


def source_version(path=os.path.join("lib", "VERSION", "version.h")):
    """The release tag the firmware source reports, e.g. v1.9.1-rc.1.

    Uses the release stage, not the bench diagnostic one under #ifdef."""
    text = open(path, encoding="utf-8").read()
    version = re.search(r'#define FPVGATE_VERSION "([^"]+)"', text).group(1)
    stages = re.findall(r'#define FPVGATE_VERSION_STAGE "([^"]*)"', text)
    stage = stages[-1] if stages else ""
    return f"v{version}-{stage}" if stage else f"v{version}"


def main():
    parser = argparse.ArgumentParser(description=__doc__,
                                     formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--version", required=True, help="release tag, e.g. v1.8.0")
    parser.add_argument("--skip-build", action="store_true",
                        help="package binaries already in .pio/build")
    parser.add_argument("--only", nargs="*", help="limit to these environments")
    args = parser.parse_args()
    if not re.fullmatch(r"v\d+\.\d+\.\d+(?:-[0-9A-Za-z]+(?:[.-][0-9A-Za-z]+)*)?", args.version):
        parser.error("--version must be a version tag such as v1.9.0-alpha-6")
    unknown = set(args.only or []) - {board[0] for board in BOARDS}
    if unknown:
        parser.error("unknown environments: " + ", ".join(sorted(unknown)))

    boards = [b for b in BOARDS if not args.only or b[0] in args.only]
    if not boards:
        raise SystemExit("no matching boards")

    root = os.path.join("release", args.version)
    board_dir = os.path.join(root, "boards")
    # Preflight the complete requested set before touching a release directory.
    missing = []
    offsets = {}
    for environment, size, description in boards:
        print(f"\n=== {environment} ({size}) ===")
        if not args.skip_build:
            run(["run", "-e", environment])
            run(["run", "-e", environment, "-t", "buildfs"])

        build = os.path.join(".pio", "build", environment)
        offsets[environment] = filesystem_offset(environment)
        if not offsets[environment]:
            missing.append(f"{environment}/filesystem partition offset")
        for part in PARTS:
            source = os.path.join(build, f"{part}.bin")
            if not os.path.isfile(source):
                missing.append(f"{environment}/{part}.bin")
    if not os.path.isfile(BOOT_APP0):
        missing.append(BOOT_APP0)
    if missing:
        print("\nMISSING artefacts/configuration:")
        for item in missing:
            print(f"  {item}")
        return 1

    os.makedirs(board_dir, exist_ok=True)
    for environment, size, description in boards:
        build = os.path.join(".pio", "build", environment)
        for part in PARTS:
            source = os.path.join(build, f"{part}.bin")
            shutil.copy2(source, os.path.join(root, f"{environment}-{part}.bin"))
            shutil.copy2(source, os.path.join(board_dir, f"{environment}-{size}-{part}.bin"))
            # Third copy, in the "modern" per-board layout, used by two
            # consumers that both address it by board id:
            #
            #   the device updater  <site>/<firmware|preRelease>/<tag>/<board>/
            #                       firmware.bin and littlefs.bin only
            #                       (otaBuildUrls() in data/script.js)
            #   the web flasher     the same directory, but all four images
            #                       (generateManifest() in the website's
            #                       flasher.js, which maps filesystem.bin to
            #                       littlefs.bin)
            #
            # So all four are copied: the flasher 404s on bootloader or
            # partitions otherwise, and the updater simply ignores the two it
            # does not need. The directory name must be exactly the board id
            # reported by /api/system/info.
            ota_dir = os.path.join(root, environment)
            os.makedirs(ota_dir, exist_ok=True)
            shutil.copy2(source, os.path.join(ota_dir, f"{part}.bin"))
            print(f"  {part:11} {os.path.getsize(source) / 1024:7.0f} KB")

        offset = offsets[environment]
        with open(os.path.join(root, f"{environment}-FLASH_INSTRUCTIONS.txt"), "w") as handle:
            handle.write(FLASH_INSTRUCTIONS.format(version=args.version,
                                                   description=description,
                                                   board=environment,
                                                   fs_offset=offset))

    shutil.copy2(BOOT_APP0, os.path.join(root, "boot_app0.bin"))

    # The release's own notes travel with the package, so the R2 publisher can
    # serve them beside the images.
    notes = os.path.join("docs", "release-notes", f"{args.version}.md")
    if os.path.isfile(notes):
        shutil.copy2(notes, os.path.join(root, "RELEASE_NOTES.md"))

    with open(os.path.join(root, "Supported_Boards.txt"), "w") as handle:
        handle.write(f"FPVGate {args.version} - Supported Boards\n\n")
        for environment, size, description in boards:
            handle.write(f"  - {description}\n")
        handle.write("\nUSB networking (http://192.168.7.1 over USB-C) is available on all of\n"
                     "these. Windows and Linux only; macOS does not support RNDIS.\n")

    # Cover every delivered layout and its instructions, not just one copy.
    checksums = []
    for directory, directories, filenames in os.walk(root):
        directories.sort()
        for filename in sorted(filenames):
            source = os.path.join(directory, filename)
            relative = os.path.relpath(source, root).replace(os.sep, "/")
            if relative == "SHA256SUMS":
                continue
            digest = hashlib.sha256()
            with open(source, "rb") as handle:
                for chunk in iter(lambda: handle.read(65536), b""):
                    digest.update(chunk)
            checksums.append(f"{digest.hexdigest()}  {relative}\n")
    with open(os.path.join(root, "SHA256SUMS"), "w", encoding="utf-8", newline="\n") as handle:
        handle.writelines(checksums)

    print(f"\npackaged into {root}")
    print(f"  {len(boards)} boards, {len(boards) * len(PARTS)} board binaries, three copies each, plus boot_app0.bin")
    print("\nVerify SHA256SUMS and see docs/RELEASE_PROCESS.md for R2 delivery.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
