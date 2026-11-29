"""Archive the original, verified ESP32-S3 bundles from the website Git tree."""

import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import struct
import tempfile
from urllib.error import HTTPError
from urllib.parse import quote
from urllib.request import Request, urlopen

from publish_r2_release import immutable_upload

SITE = "https://fpvgate.xyz"
BOARDS = {
    "esp32s3devkitc1": ("esp32s3", "ESP32-S3 DevKitC-1 (8MB)"),
    "esp32s3": ("esp32s3", "ESP32-S3 DevKitC-1 (8MB)"),
    "esp32s3supermini": ("esp32s3supermini", "ESP32-S3 Super Mini (4MB)"),
    "xiaos3": ("seeedxiaos3", "Seeed Studio XIAO ESP32S3 (8MB)"),
    "seeedxiaoesp32s3": ("seeedxiaos3", "Seeed Studio XIAO ESP32S3 (8MB)"),
    "xiaos3plus": ("xiaos3plus", "XIAO ESP32S3 Plus (16MB Flash)"),
    "lilygotenergys3": ("lilygo", "LilyGO T-Energy S3"),
    "waveshareesp32s3lcd2": ("wavesharelcd2", "Waveshare ESP32-S3-LCD-2 (16MB Flash)"),
    "fpvgateaio": ("fpvgateaio", "FPVGate AIO"),
    "fpvgateaiov3": ("fpvgateaio", "FPVGate AIO"),
    "fpvgatesolo": ("fpvgatesolo", "FPVGate Solo"),
}
PARTS = {"bootloader.bin", "partitions.bin", "firmware.bin", "littlefs.bin"}
ARCHIVE_COMMIT = "3181c9faa4b2e2032ec7ca69fceeeb480db3e8b0"


def published(version, name, blob):
    path = f"/firmware/{version}/" + quote(name)
    headers = {"User-Agent": "FPVGate-Historical-Backfill/1.0"}
    size = blob["size"]
    try:
        with urlopen(Request(SITE + path, headers=headers), timeout=40) as response:
            data = response.read(size + 1)
    except HTTPError as error:
        if error.code != 404:
            raise
        archive = f"https://raw.githubusercontent.com/LouisHitchcock/FPVGate-Website/{ARCHIVE_COMMIT}"
        with urlopen(Request(archive + path, headers=headers), timeout=40) as response:
            data = response.read(size + 1)
    header = f"blob {len(data)}\0".encode()
    if len(data) != size or hashlib.sha1(header + data).hexdigest() != blob["blob"]:
        raise ValueError(f"Bytes differ from the pinned website archive: {name}")
    return data


def flash_layout(binaries):
    for part in ("bootloader.bin", "firmware.bin"):
        image = binaries[part]
        if len(image) < 24 or image[0] != 0xe9 or struct.unpack_from("<H", image, 12)[0] != 9:
            raise ValueError(f"{part} is not an ESP32-S3 image")
    data = binaries["partitions.bin"]
    if not data or len(data) > 4096 or len(data) % 32:
        raise ValueError("Invalid partition table size")
    entries = []
    for pos in range(0, len(data), 32):
        kind, typ, subtype, offset, size, label, _ = struct.unpack_from("<HBBII16sI", data, pos)
        if kind == 0xffff:
            break
        if kind == 0xebeb:
            if hashlib.md5(data[:pos]).digest() != data[pos + 16:pos + 32]:
                raise ValueError("Partition table MD5 mismatch")
            break
        if kind != 0x50aa or offset < 0x9000:
            raise ValueError("Invalid partition table entry")
        entries.append((typ, subtype, offset, size, label.rstrip(b"\0")))
    apps = [entry for entry in entries if entry[0] == 0 and entry[1] in (0, 0x10)]
    fs = [entry for entry in entries if entry[0] == 1 and
          (entry[1] in (0x82, 0x83) or entry[4] in (b"spiffs", b"littlefs"))]
    if len(apps) != 1 or len(fs) != 1 or apps[0][2] != 0x10000:
        raise ValueError("Cannot identify a unique app0 and filesystem layout")
    app, filesystem = apps[0], fs[0]
    if len(binaries["bootloader.bin"]) > 0x8000 or len(binaries["firmware.bin"]) > app[3] or (
        len(binaries["littlefs.bin"]) > filesystem[3]
    ) or filesystem[2] < app[2] + app[3]:
        raise ValueError("A binary would exceed or overlap its flash partition")
    return {"bootloader.bin": 0, "partitions.bin": 0x8000,
            "firmware.bin": app[2], "littlefs.bin": filesystem[2]}


def groups(files):
    folders = {}
    for path in files:
        if "/" not in path:
            continue
        folder, name = path.split("/", 1)
        suffix = name.lower().rsplit("_", 1)[-1]
        part = "littlefs.bin" if suffix == "filesystem.bin" else suffix
        if part in folders.setdefault(folder, {}):
            raise ValueError(f"Ambiguous part in {folder}")
        folders[folder][part] = path
    return folders


def main():
    inventory = json.loads(Path(__file__).with_name("historical-r2-source.json").read_text())
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("version", choices=inventory)
    parser.add_argument("--verify-only", action="store_true")
    args = parser.parse_args()
    version = args.version
    source = inventory[version]
    prefix = f"releases/{version}/"
    manifest = {"schema": 1, "version": version, "commit": source["commit"], "boards": {},
                "archive_commit": ARCHIVE_COMMIT, "release_notes": None,
                "checksums": prefix + "SHA256SUMS"}
    objects = {}
    for folder, parts in groups(source["files"]).items():
        board = BOARDS.get(re.sub(r"[^a-z0-9]", "", folder.lower()))
        if board is None or set(parts) != PARTS:
            print(f"::warning::Skipped {version}/{folder}: unsupported board or incomplete bundle")
            continue
        board_id, name = board
        if board_id in manifest["boards"]:
            raise ValueError(f"Duplicate board mapping for {version}/{board_id}")
        try:
            binaries = {part: published(version, path, source["files"][path]) for part, path in parts.items()}
            offsets = flash_layout(binaries)
        except ValueError as error:
            print(f"::warning::Skipped {version}/{folder}: {error}")
            continue
        entries = []
        for part, offset in sorted(offsets.items(), key=lambda item: item[1]):
            name_in_r2 = f"{board_id}/{part}"
            data = binaries[part]
            digest = hashlib.sha256(data).hexdigest()
            objects[name_in_r2] = (data, digest, "application/octet-stream")
            entries.append({"file": part, "key": prefix + name_in_r2, "size": len(data),
                            "sha256": digest, "offset": offset})
        manifest["boards"][board_id] = {"chip": "esp32s3", "name": name, "parts": entries}
    if not manifest["boards"]:
        raise ValueError(f"{version} has no verified board bundles")

    notes = next((name for name in ("RELEASE_NOTES.md", "Release_Notes.txt") if name in source["files"]), None)
    if notes:
        try:
            data = published(version, notes, source["files"][notes])
            objects[notes] = (data, hashlib.sha256(data).hexdigest(), "text/plain; charset=utf-8")
            manifest["release_notes"] = f"{SITE}/firmware/{version}/{notes}"
        except ValueError as error:
            print(f"::warning::Skipped {version}/{notes}: {error}")
    print(f"Verified {version}: {len(manifest['boards'])} boards")
    if args.verify_only:
        return

    account = os.environ["CLOUDFLARE_ACCOUNT_ID"]
    if not re.fullmatch(r"[a-f0-9]{32}", account):
        raise ValueError("Invalid Cloudflare account ID")
    endpoint = f"https://{account}.r2.cloudflarestorage.com"
    sums = "".join(f"{digest}  {name}\n" for name, (_, digest, _) in sorted(objects.items())).encode()
    objects["SHA256SUMS"] = (sums, hashlib.sha256(sums).hexdigest(), "text/plain; charset=utf-8")
    body = (json.dumps(manifest, indent=2, sort_keys=True) + "\n").encode()
    objects["manifest.json"] = (body, hashlib.sha256(body).hexdigest(), "application/json")
    with tempfile.TemporaryDirectory() as directory:
        staged = Path(directory) / "object"
        for name, (data, digest, kind) in objects.items():
            staged.write_bytes(data)
            immutable_upload(endpoint, prefix + name, staged, digest, kind)


if __name__ == "__main__":
    main()
