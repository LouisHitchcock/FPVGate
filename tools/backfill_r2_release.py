"""Backfill pinned published firmware without rebuilding or tagging it."""

import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import tempfile
from urllib.request import Request, urlopen

from publish_r2_release import immutable_upload

SITE = "https://fpvgate.xyz"
INDEX_SHA = "e78907e4fa4448de9ff6db7d560071e4f1ba8a10ad49ec38a358415a34e5dab8"
PARTS = {"bootloader.bin", "partitions.bin", "firmware.bin", "littlefs.bin"}
RELEASES = {
    "v1.9.0": ("63a5bb550f63ec544755bc6eaa8bcc8b74e34a4c", "Release_Notes.txt",
                "4a1096be8f4df23f0cc507b82c378507baf8dba2e31b3f00a7c82a67bf205e9b"),
    "v1.8.4": ("20b73320f6b8a1d9de88d8f81387219638a9205a", "RELEASE_NOTES.md",
                "0709f06156a369ae48411117d11c12fa2d3c6f194c9894d3f4a0edae69bd3dd6"),
    "v1.8.3": ("aa1c633a89987691a855360ba6303fdb5dd94605", "RELEASE_NOTES.md",
                "96a3fd2e50c53312f119cd1bee99235251419361756f17dae580fcd8bbfb1a9e"),
}


def verified_bytes(url, digest, size=None):
    request = Request(url, headers={"User-Agent": "FPVGate-R2-Backfill/1.0"})
    limit = size if size is not None else 256 * 1024
    with urlopen(request, timeout=30) as response:
        content = response.read(limit + 1)
    if (size is not None and len(content) != size) or hashlib.sha256(content).hexdigest() != digest:
        raise ValueError(f"Published content does not match the pinned index: {url}")
    return content


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("version", choices=RELEASES)
    version = parser.parse_args().version
    commit, notes_name, notes_digest = RELEASES[version]
    expected_parts = PARTS | {"boot_app0.bin"} if version == "v1.9.0" else PARTS
    account = os.environ["CLOUDFLARE_ACCOUNT_ID"]
    if not re.fullmatch(r"[a-f0-9]{32}", account):
        raise ValueError("Invalid Cloudflare account ID")
    index = json.loads(verified_bytes(SITE + "/firmware/api-source.json", INDEX_SHA))
    release = index["versions"][version]
    notes_url = SITE + f"/firmware/{version}/{notes_name}"
    if release["release_notes"] != notes_url or len(release["boards"]) != 5:
        raise ValueError("Unexpected published release inventory")

    prefix = f"releases/{version}/"
    endpoint = f"https://{account}.r2.cloudflarestorage.com"
    manifest = {"schema": 1, "version": version, "commit": commit,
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
            if not re.fullmatch(r"[a-z0-9]+", board) or len(info["parts"]) != len(expected_parts):
                raise ValueError("Invalid published board")
            if {part["file"] for part in info["parts"]} != expected_parts:
                raise ValueError("Unexpected published flash layout")
            parts = []
            for part in info["parts"]:
                name = f"{board}/{part['file']}"
                if not part["path"].startswith(f"/firmware/{version}/") or ".." in part["path"]:
                    raise ValueError("Unexpected published binary path")
                if int(part["offset_hex"], 16) != part["offset"]:
                    raise ValueError("Inconsistent published offset")
                content = verified_bytes(SITE + part["path"], part["sha256"], part["size"])
                stage(name, content, part["sha256"], "application/octet-stream")
                parts.append({**{key: part[key] for key in ("file", "size", "sha256", "offset")},
                              "key": prefix + name})
            manifest["boards"][board] = {"name": info["name"], "chip": info["chip"], "parts": parts}
        stage(notes_name, verified_bytes(notes_url, notes_digest), notes_digest, "text/plain; charset=utf-8")
        sums = "".join(f"{digest}  {name}\n" for name, _, digest, _ in files).encode()
        stage("SHA256SUMS", sums, hashlib.sha256(sums).hexdigest(), "text/plain; charset=utf-8")
        content = (json.dumps(manifest, indent=2, sort_keys=True) + "\n").encode()
        stage("manifest.json", content, hashlib.sha256(content).hexdigest(), "application/json")
        for name, path, digest, content_type in files:
            immutable_upload(endpoint, prefix + name, path, digest, content_type)


if __name__ == "__main__":
    main()
