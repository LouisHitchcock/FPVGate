"""Publish verified FPVGate releases with an immutable R2 manifest.

Stable tags (v1.9.1) and pre-release tags (v1.9.1-rc.1) both go to R2. The
manifest marks pre-releases, and the firmware API lists them apart from
stable releases."""

import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile

from package_release import BOARDS, OFFSETS, OTADATA_OFFSET, PARTS, filesystem_offset


TAG = re.compile(r"v[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z]+(?:[.-][0-9A-Za-z]+)*)?")


def is_prerelease(version):
    return "-" in version


def summary(notes):
    """The first paragraph of release notes, as one line."""
    paragraph = []
    for line in notes.splitlines():
        line = line.strip()
        if line.startswith("#") or (not line and not paragraph):
            continue
        if not line:
            break
        paragraph.append(line)
    return " ".join(paragraph)


def collect(root, version, commit, date=None):
    sums = {}
    for line in (root / "SHA256SUMS").read_text(encoding="utf-8").splitlines():
        digest, name = line.split("  ", 1)
        sums[name] = digest
    files = {}

    def add(source, key):
        path = root / source
        with path.open("rb") as handle:
            digest = hashlib.file_digest(handle, "sha256").hexdigest()
        if sums.get(source) != digest:
            raise ValueError(f"Package checksum mismatch: {source}")
        files[key] = (path, digest)
        return {"file": path.name, "key": key, "size": path.stat().st_size, "sha256": digest}

    prefix = f"releases/{version}"
    boards = {}
    for board, _, label in BOARDS:
        board_id = board.lower()
        offsets = {**OFFSETS, "boot_app0": OTADATA_OFFSET, "littlefs": filesystem_offset(board)}
        parts = []
        for part in (*PARTS, "boot_app0"):
            name = f"{part}.bin"
            source = name if part == "boot_app0" else f"{board}/{name}"
            info = add(source, f"{prefix}/{board_id}/{name}")
            parts.append({**info, "offset": int(offsets[part], 16)})
        boards[board_id] = {"name": label, "chip": "esp32s3",
                            "parts": sorted(parts, key=lambda item: item["offset"])}

    notes = next((name for name in ("RELEASE_NOTES.md", "Release_Notes.txt")
                  if name in sums), None)
    if notes:
        add(notes, f"{prefix}/{notes}")
    manifest = {
        "schema": 1,
        "version": version,
        "commit": commit,
        "prerelease": is_prerelease(version),
        "boards": boards,
        "release_notes": f"https://downloads.fpvgate.xyz/{prefix}/{notes}" if notes else None,
    }
    if date:
        manifest["date"] = date
    if notes:
        manifest["summary"] = summary((root / notes).read_text(encoding="utf-8"))
    return files, manifest


def immutable_upload(endpoint, key, path, digest, content_type):
    common = ["aws", "--endpoint-url", endpoint, "--no-cli-pager", "s3api"]
    target = ["--bucket", "fpvgate-downloads", "--key", key]
    uploaded = subprocess.run(
        [*common, "put-object", *target, "--body", str(path),
         "--if-none-match", "*", "--content-type", content_type,
         "--metadata", f"sha256={digest}"],
        capture_output=True, text=True,
    )
    if uploaded.returncode and "(PreconditionFailed)" not in uploaded.stderr and "(412)" not in uploaded.stderr:
        raise RuntimeError(f"R2 upload failed for {key}: {uploaded.stderr.strip()}")
    head = json.loads(subprocess.check_output([*common, "head-object", *target, "--output", "json"]))
    if head["Metadata"].get("sha256") != digest or head["ContentLength"] != path.stat().st_size:
        raise ValueError(f"R2 already has different content at {key}")
    print(("Verified existing " if uploaded.returncode else "Uploaded ") + key)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("version")
    parser.add_argument("--verify-only", action="store_true")
    args = parser.parse_args()
    if not TAG.fullmatch(args.version):
        parser.error("Use a release tag such as v1.9.1 or v1.9.1-rc.1")
    commit = subprocess.check_output(["git", "rev-parse", "HEAD"], text=True).strip()
    # The commit's date, so a re-run writes the same manifest bytes.
    date = subprocess.check_output(["git", "show", "-s", "--format=%cs", "HEAD"], text=True).strip()
    files, manifest = collect(Path("release") / args.version, args.version, commit, date)
    if args.verify_only:
        print(f"Verified {len(files)} release files for {len(manifest['boards'])} boards")
        return

    account = os.environ["CLOUDFLARE_ACCOUNT_ID"]
    if not re.fullmatch(r"[a-f0-9]{32}", account):
        raise ValueError("Cloudflare account ID is invalid")
    endpoint = f"https://{account}.r2.cloudflarestorage.com"
    for key, (path, digest) in files.items():
        content_type = "text/plain; charset=utf-8" if key.endswith((".md", ".txt")) else "application/octet-stream"
        immutable_upload(endpoint, key, path, digest, content_type)
    # Readers only discover the release after all its immutable objects exist.
    with tempfile.TemporaryDirectory() as directory:
        prefix = f"releases/{args.version}/"
        checksums = "".join(
            f"{digest}  {key.removeprefix(prefix)}\n" for key, (_, digest) in sorted(files.items())
        )
        manifest["checksums"] = prefix + "SHA256SUMS"
        metadata = [
            ("SHA256SUMS", checksums, "text/plain; charset=utf-8"),
            ("manifest.json", json.dumps(manifest, indent=2, sort_keys=True) + "\n", "application/json"),
        ]
        for name, text, content_type in metadata:
            path = Path(directory) / name
            content = text.encode()
            path.write_bytes(content)
            immutable_upload(endpoint, prefix + name, path, hashlib.sha256(content).hexdigest(), content_type)


if __name__ == "__main__":
    main()
