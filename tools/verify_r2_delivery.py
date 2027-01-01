"""Check an already published FPVGate release without publishing or flashing."""
import argparse
import hashlib
import json
import re
from urllib.error import URLError
from urllib.request import Request, urlopen

from package_release import BOARDS, OFFSETS, OTADATA_OFFSET, PARTS, filesystem_offset
from publish_r2_release import TAG, is_prerelease

API = "https://api.fpvgate.xyz"
R2 = "https://downloads.fpvgate.xyz"


def validate_catalogues(version, commit, manifest, index):
    if manifest.get("schema") != 1 or manifest.get("version") != version or manifest.get("commit") != commit:
        raise ValueError(f"R2 manifest does not identify {version} at {commit}")
    # Pre-releases are listed apart, so tools reading `versions` never get one.
    group = "prereleases" if is_prerelease(version) else "versions"
    if manifest.get("prerelease", False) != is_prerelease(version):
        raise ValueError(f"R2 manifest marks {version} as the wrong release type")
    if index.get("schema") != 1 or version not in (index.get(group) or {}):
        raise ValueError(f"Firmware API does not list {version} under {group} in schema 1")

    expected = {environment.lower(): environment for environment, _, _ in BOARDS}
    manifest_boards = manifest.get("boards", {})
    index_boards = index[group][version].get("boards", {})
    for name, boards in (("R2 manifest", manifest_boards), ("Firmware API", index_boards)):
        if set(boards) != set(expected):
            raise ValueError(
                f"{name} board mismatch: missing {sorted(expected.keys() - boards.keys())}, "
                f"unexpected {sorted(boards.keys() - expected.keys())}"
            )

    for board, environment in expected.items():
        offsets = {**OFFSETS, "boot_app0": OTADATA_OFFSET, "littlefs": filesystem_offset(environment)}
        names = {f"{name}.bin" for name in (*PARTS, "boot_app0")}
        raw_parts = manifest_boards[board]["parts"]
        api_parts = index_boards[board]["parts"]
        raw = {part["file"]: part for part in raw_parts}
        served = {part["file"]: part for part in api_parts}
        if (manifest_boards[board].get("chip") != "esp32s3" or index_boards[board].get("chip") != "esp32s3"
                or set(raw) != names or set(served) != names or len(raw_parts) != len(names)
                or len(api_parts) != len(names)):
            raise ValueError(f"{board} does not have one complete ESP32-S3 flash kit")
        for file, part in raw.items():
            key = f"releases/{version}/{board}/{file}"
            download = f"{API}/dl/{version}/{board}/{file}"
            offset = int(offsets[file.removesuffix(".bin")], 16)
            digest = part.get("sha256", "")
            size = part.get("size")
            if (part.get("key") != key or part.get("offset") != offset
                    or type(size) is not int or size <= 0 or not re.fullmatch(r"[a-f0-9]{64}", digest)):
                raise ValueError(f"Invalid R2 metadata for {board}/{file}")
            api_part = served[file]
            if (api_part.get("url"), api_part.get("offset"), api_part.get("size"), api_part.get("sha256")) != (
                download, offset, size, digest
            ):
                raise ValueError(f"Firmware API differs from the R2 manifest for {board}/{file}")
            yield key, download, size, digest


def request(url, method="GET"):
    return urlopen(Request(url, method=method, headers={"Accept-Encoding": "identity"}), timeout=30)


def get_json(url):
    with request(url) as response:
        return json.load(response)


def check_delivery(version, commit, verify_bytes):
    manifest = get_json(f"{R2}/releases/{version}/manifest.json")
    index = get_json(f"{API}/v1/releases")
    parts = list(validate_catalogues(version, commit, manifest, index))
    for key, download, size, digest in parts:
        with request(f"{download}?src=gate-ota", method="HEAD") as response:
            if response.headers.get("Content-Length") != str(size) or response.headers.get("X-Firmware-SHA256") != digest:
                raise ValueError(f"Download headers do not match the manifest for {key}")
        if verify_bytes:
            with request(f"{R2}/{key}") as response:
                if hashlib.file_digest(response, "sha256").hexdigest() != digest:
                    raise ValueError(f"Published R2 bytes do not match the manifest for {key}")
    return len(parts)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("version")
    parser.add_argument("--commit", required=True, help="Full SHA of the approved S3 source commit")
    parser.add_argument("--verify-bytes", action="store_true", help="Download and hash every part directly from R2")
    args = parser.parse_args()
    if not TAG.fullmatch(args.version):
        parser.error("Use a release tag such as v1.9.1 or v1.9.1-rc.1")
    if not re.fullmatch(r"[0-9a-f]{40}", args.commit):
        parser.error("Use the full lowercase Git commit SHA")
    try:
        count = check_delivery(args.version, args.commit, args.verify_bytes)
    except (URLError, OSError, KeyError, TypeError, AttributeError, ValueError) as error:
        parser.exit(1, f"Firmware delivery check failed: {error}\n")
    print(f"Verified {count} {args.version} parts across {len(BOARDS)} boards.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
