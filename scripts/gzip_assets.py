"""Pre-compress the web assets into the LittleFS image at build time.

A cold load of the UI is about 788 KB of text - script.js alone is 382 KB - and
all of it was being served raw. Gzip takes that to roughly a quarter, which
matters for two reasons: the transfer finishes sooner, so concurrent requests
overlap less, and the filesystem partition stops being tight.

`data/` stays the source of truth, uncompressed and diffable. This script stages
a compressed copy into the build directory and points PlatformIO's filesystem
builder at that instead, so nothing in the working tree changes and there is no
"did you remember to re-gzip" failure mode.

For 16 MB targets that set `board_build.bundle_voice_pack = voice_default_en`,
this script also stages that voice pack's MP3s into the LittleFS image so voice
announcements work out of the box with no SD card. A locally generated pack in
`SD_Card/<pack>/` takes precedence; otherwise it extracts the matching legacy
pack from the committed `release/v1.7.1/SD_Card.zip` archive.

ESPAsyncWebServer's AsyncStaticWebHandler::_searchFile tries `<path>` first and
falls back to `<path>.gz`, setting Content-Encoding: gzip. It does NOT check the
request's Accept-Encoding header, so a client that cannot handle gzip will still
be sent gzip. That is why only one form of each file is staged: shipping both
would double the space and the plain file would always win, defeating the point.

Wired up as `extra_scripts = pre:scripts/gzip_assets.py`.
"""

import gzip
import os
import shutil
import zipfile

# Text formats worth compressing. Anything already compressed (png, jpg, woff2,
# mp3) is copied through untouched; re-compressing it wastes build time and
# usually makes the file slightly larger.
COMPRESSIBLE = {".html", ".htm", ".css", ".js", ".json", ".svg", ".txt", ".xml", ".map"}

# Below this, the ~20 byte gzip header and the extra directory entry cost more
# than the saving is worth, and LittleFS allocates by block anyway.
MIN_BYTES = 1024

# Fallback mapping from canonical voice_* directory names to the legacy
# sounds_* directories inside release/v1.7.1/SD_Card.zip.
VOICE_ZIP_FALLBACK = os.path.join("release", "v1.7.1", "SD_Card.zip")
VOICE_ZIP_PREFIXES = {
    "voice_default_en": "sounds_default/",
    "voice_rachel_en": "sounds_rachel/",
    "voice_adam_en": "sounds_adam/",
    "voice_antoni_en": "sounds_antoni/",
    "voice_matilda_en": "sounds_matilda/",
    "sounds_default": "sounds_default/",
    "sounds_rachel": "sounds_rachel/",
    "sounds_adam": "sounds_adam/",
    "sounds_antoni": "sounds_antoni/",
    "sounds_matilda": "sounds_matilda/",
}


def stage_assets(source, target):
    if os.path.isdir(target):
        shutil.rmtree(target)

    raw_total = 0
    staged_total = 0
    compressed_files = 0
    copied_files = 0

    for root, _dirs, files in os.walk(source):
        relative = os.path.relpath(root, source)
        destination = target if relative == "." else os.path.join(target, relative)
        os.makedirs(destination, exist_ok=True)

        for name in files:
            source_path = os.path.join(root, name)
            size = os.path.getsize(source_path)
            raw_total += size
            extension = os.path.splitext(name)[1].lower()

            if extension not in COMPRESSIBLE or size < MIN_BYTES:
                shutil.copy2(source_path, os.path.join(destination, name))
                staged_total += size
                copied_files += 1
                continue

            with open(source_path, "rb") as handle:
                payload = handle.read()
            # mtime=0 keeps the output byte-identical between builds, so an
            # unchanged asset does not produce a different filesystem image.
            compressed = gzip.compress(payload, compresslevel=9, mtime=0)

            # If compression does not actually help, ship the original. A file
            # that grows would otherwise cost space and still force the gzip
            # path on every client.
            if len(compressed) >= size:
                shutil.copy2(source_path, os.path.join(destination, name))
                staged_total += size
                copied_files += 1
                continue

            with open(os.path.join(destination, name + ".gz"), "wb") as handle:
                handle.write(compressed)
            staged_total += len(compressed)
            compressed_files += 1

    return raw_total, staged_total, compressed_files, copied_files


def stage_voice_pack(pack_name, project_dir, target):
    """Stage a single voice pack's MP3s into `<target>/<pack_name>/`.

    Returns `(file_count, total_bytes, source_label)`. Raises `FileNotFoundError`
    if neither a local `SD_Card/<pack_name>` directory nor a matching entry in
    `release/v1.7.1/SD_Card.zip` exists.
    """
    pack_name = pack_name.strip().strip("/\\")
    if not pack_name:
        return 0, 0, ""

    dest_dir = os.path.join(target, pack_name)
    os.makedirs(dest_dir, exist_ok=True)

    local_dir = os.path.join(project_dir, "SD_Card", pack_name)
    if os.path.isdir(local_dir):
        count = 0
        total_bytes = 0
        for name in sorted(os.listdir(local_dir)):
            if not name.lower().endswith(".mp3"):
                continue
            src = os.path.join(local_dir, name)
            if not os.path.isfile(src):
                continue
            shutil.copy2(src, os.path.join(dest_dir, name))
            total_bytes += os.path.getsize(src)
            count += 1
        if count > 0:
            return count, total_bytes, os.path.join("SD_Card", pack_name)

    zip_path = os.path.join(project_dir, VOICE_ZIP_FALLBACK)
    prefixes = [pack_name + "/"]
    mapped = VOICE_ZIP_PREFIXES.get(pack_name)
    if mapped and mapped not in prefixes:
        prefixes.append(mapped)

    if os.path.isfile(zip_path):
        with zipfile.ZipFile(zip_path, "r") as archive:
            names = sorted(archive.namelist())
            for prefix in prefixes:
                members = [
                    m for m in names
                    if m.startswith(prefix)
                    and not m.endswith("/")
                    and m.lower().endswith(".mp3")
                ]
                if not members:
                    continue
                total_bytes = 0
                for member in members:
                    filename = os.path.basename(member)
                    if not filename:
                        continue
                    data = archive.read(member)
                    with open(os.path.join(dest_dir, filename), "wb") as handle:
                        handle.write(data)
                    total_bytes += len(data)
                return len(members), total_bytes, f"{VOICE_ZIP_FALLBACK}:{prefix.rstrip('/')}"

    raise FileNotFoundError(
        f"Voice pack '{pack_name}' not found in SD_Card/{pack_name} or {VOICE_ZIP_FALLBACK}"
    )


if "Import" in globals():
    Import("env")  # noqa: F821  - injected by PlatformIO

    source_dir = env.subst("$PROJECT_DATA_DIR")  # noqa: F821
    project_dir = env.subst("$PROJECT_DIR")  # noqa: F821
    staged_dir = os.path.join(env.subst("$BUILD_DIR"), "data_gz")  # noqa: F821

    if os.path.isdir(source_dir):
        raw, staged, compressed_count, copied_count = stage_assets(source_dir, staged_dir)
        saved = raw - staged
        percent = (saved / raw * 100) if raw else 0
        print(f"gzip_assets: {compressed_count} compressed, {copied_count} copied as-is")
        print(f"gzip_assets: {raw / 1024:.0f} KB -> {staged / 1024:.0f} KB "
              f"(saved {saved / 1024:.0f} KB, {percent:.0f}%)")

        voice_pack = env.GetProjectOption("board_build.bundle_voice_pack", "").strip()  # noqa: F821
        if voice_pack:
            v_count, v_bytes, v_source = stage_voice_pack(voice_pack, project_dir, staged_dir)
            print(f"gzip_assets: bundled voice pack '{voice_pack}' "
                  f"({v_count} MP3s, {v_bytes / 1024:.0f} KB) from {v_source}")

        env.Replace(PROJECT_DATA_DIR=staged_dir)  # noqa: F821
    else:
        print(f"gzip_assets: no data directory at {source_dir}, nothing to stage")
