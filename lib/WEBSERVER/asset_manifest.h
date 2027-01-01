// Verifies the web UI files against the manifest that scripts/gzip_assets.py
// writes into the filesystem image.
//
// A filesystem upload interrupted by a reset can leave LittleFS mountable but
// mixed: new metadata pointing at blocks the upload never reached. The mount
// succeeds and corrupt files are served silently. Checking every file's size
// and CRC-32 at boot turns that into an explicit state the gate can report.
//
// Manifest format (text, one entry per line, written by gzip_assets.py):
//   fpvgate-assets 1
//   <size> <crc32, 8 lowercase hex> <path from the filesystem root>
//
// Header-only and templated over the filesystem so host tests can run the
// production code against a fake filesystem.
#pragma once

#include <stddef.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

#define ASSET_MANIFEST_PATH "/assets.manifest"

struct AssetManifestResult {
    enum State : uint8_t { NoManifest, Verified, Failed };
    State state = NoManifest;
    uint16_t files = 0;
    char bad[64] = "";   // first failing path, or a short reason

    const char* stateName() const {
        return state == Verified ? "verified" : state == Failed ? "failed" : "unverified";
    }
};

// Standard reflected CRC-32 (the zlib/PNG polynomial), so Python's
// zlib.crc32 produces the same value.
inline uint32_t assetCrc32(uint32_t crc, const uint8_t* data, size_t len) {
    crc = ~crc;
    while (len--) {
        crc ^= *data++;
        for (int bit = 0; bit < 8; ++bit) crc = (crc >> 1) ^ (0xEDB88320u & (0u - (crc & 1u)));
    }
    return ~crc;
}

template <class FS>
AssetManifestResult checkAssetManifest(FS& fs, uint8_t* buffer, size_t bufferSize) {
    AssetManifestResult result;
    auto fail = [&result](const char* what) {
        result.state = AssetManifestResult::Failed;
        strncpy(result.bad, what, sizeof(result.bad) - 1);
        result.bad[sizeof(result.bad) - 1] = 0;
        return result;
    };

    auto manifest = fs.open(ASSET_MANIFEST_PATH, "r");
    if (!manifest) return result;   // images built before the manifest existed
    const size_t manifestSize = manifest.size();
    if (manifestSize == 0 || manifestSize > 8192) return fail("manifest size");
    char* text = static_cast<char*>(malloc(manifestSize + 1));
    if (!text) return fail("manifest memory");
    const size_t got = manifest.read(reinterpret_cast<uint8_t*>(text), manifestSize);
    manifest.close();
    text[got] = 0;
    if (got != manifestSize) { free(text); return fail("manifest read"); }

    char* line = text;
    char* next = strchr(line, '\n');
    if (!next || strncmp(line, "fpvgate-assets 1", 16) != 0) { free(text); return fail("manifest header"); }

    for (line = next + 1; *line; line = next ? next + 1 : line + strlen(line)) {
        next = strchr(line, '\n');
        if (next) *next = 0;
        if (!*line) continue;
        char* end = nullptr;
        const unsigned long size = strtoul(line, &end, 10);
        if (end == line || *end != ' ') { free(text); return fail("manifest entry"); }
        char* crcText = end + 1;
        const unsigned long crc = strtoul(crcText, &end, 16);
        if (end != crcText + 8 || *end != ' ' || end[1] != '/') { free(text); return fail("manifest entry"); }
        const char* path = end + 1;

        auto file = fs.open(path, "r");
        if (!file || file.size() != size) {
            AssetManifestResult r = fail(path);
            free(text);
            return r;
        }
        uint32_t actual = 0;
        size_t total = 0;
        for (;;) {
            const size_t n = file.read(buffer, bufferSize);
            if (n == 0) break;
            actual = assetCrc32(actual, buffer, n);
            total += n;
        }
        file.close();
        if (total != size || actual != (uint32_t)crc) {
            AssetManifestResult r = fail(path);
            free(text);
            return r;
        }
        ++result.files;
    }
    free(text);
    result.state = AssetManifestResult::Verified;
    return result;
}
