"""Backfill the published v1.9.0 release without rebuilding or tagging it."""

import hashlib
import json
import os
from pathlib import Path
import re
import tempfile
from urllib.request import Request, urlopen

from publish_r2_release import immutable_upload

SITE = "https://fpvgate.xyz"
VERSION = "v1.9.0"
TAG_COMMIT = "63a5bb550f63ec544755bc6eaa8bcc8b74e34a4c"
INDEX_SHA = "e78907e4fa4448de9ff6db7d560071e4f1ba8a10ad49ec38a358415a34e5dab8"
NOTES_SHA = "4a1096be8f4df23f0cc507b82c378507baf8dba2e31b3f00a7c82a67bf205e9b"
PARTS = {"bootloader.bin", "partitions.bin", "boot_app0.bin", "firmware.bin", "littlefs.bin"}


def verified_bytes(url, digest, size=None):
    request = Request(url, headers={"User-Agent": "FPVGate-R2-Backfill/1.0"})
    limit = size if size is not None else 256 * 1024
    with urlopen(request, timeout=30) as response:
        content = response.read(limit + 1)
    if (size is not None and len(content) != size) or hashlib.sha256(content).hexdigest() != digest:
        raise ValueError(f"Published content does not match the pinned index: {url}")
    return content


def main():
    account = os.environ["CLOUDFLARE_ACCOUNT_ID"]
    if not re.fullmatch(r"[a-f0-9]{32}", account):
        raise ValueError("Invalid Cloudflare account ID")
    index = json.loads(verified_bytes(SITE + "/firmware/api-source.json", INDEX_SHA))
    release = index["versions"][VERSION]
    notes_url = SITE + f"/firmware/{VERSION}/Release_Notes.txt"
    if release["release_notes"] != notes_url or len(release["boards"]) != 5:
        raise ValueError("Unexpected published release inventory")

    prefix = f"releases/{VERSION}/"
    endpoint = f"https://{account}.r2.cloudflarestorage.com"
    manifest = {"schema": 1, "version": VERSION, "commit": TAG_COMMIT,
                "boards": {}, "release_notes": notes_url, "checksums": prefix + "SHA256SUMS"}
    with tempfile.TemporaryDirectory() as directory:
        root = Path(directory)
        files = []

        def stage(name, content, digest, content_type):
            path = root / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(content)
            files.append((name, path, digest, content_type))

        for board, info in release["boards"].items():
            if not re.fullmatch(r"[a-z0-9]+", board) or len(info["parts"]) != len(PARTS):
                raise ValueError("Invalid published board")
            if {part["file"] for part in info["parts"]} != PARTS:
                raise ValueError("Unexpected published flash layout")
            parts = []
            for part in info["parts"]:
                name = f"{board}/{part['file']}"
                if not part["path"].startswith(f"/firmware/{VERSION}/") or ".." in part["path"]:
                    raise ValueError("Unexpected published binary path")
                if int(part["offset_hex"], 16) != part["offset"]:
                    raise ValueError("Inconsistent published offset")
                content = verified_bytes(SITE + part["path"], part["sha256"], part["size"])
                stage(name, content, part["sha256"], "application/octet-stream")
                parts.append({**{key: part[key] for key in ("file", "size", "sha256", "offset")},
                              "key": prefix + name})
            manifest["boards"][board] = {"name": info["name"], "chip": info["chip"], "parts": parts}
        stage("Release_Notes.txt", verified_bytes(notes_url, NOTES_SHA), NOTES_SHA, "text/plain; charset=utf-8")
        sums = "".join(f"{digest}  {name}\n" for name, _, digest, _ in files).encode()
        stage("SHA256SUMS", sums, hashlib.sha256(sums).hexdigest(), "text/plain; charset=utf-8")
        content = (json.dumps(manifest, indent=2, sort_keys=True) + "\n").encode()
        stage("manifest.json", content, hashlib.sha256(content).hexdigest(), "application/json")
        for name, path, digest, content_type in files:
            immutable_upload(endpoint, prefix + name, path, digest, content_type)


if __name__ == "__main__":
    main()
