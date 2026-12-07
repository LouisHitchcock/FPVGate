"""Checks for SD-less internal userdata partitioning, voice bundling, and trace pruning."""
import configparser
import importlib.util
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]

spec = importlib.util.spec_from_file_location("gzip_assets", ROOT / "scripts/gzip_assets.py")
gzip_assets = importlib.util.module_from_spec(spec)
spec.loader.exec_module(gzip_assets)


def parse_partition_csv(path: Path):
    rows = []
    for raw in path.read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if not line or line.startswith("#"):
            continue
        fields = [f.strip() for f in line.split(",")]
        rows.append({
            "name": fields[0],
            "type": fields[1],
            "subtype": fields[2],
            "offset": int(fields[3], 0),
            "size": int(fields[4], 0),
        })
    return rows


PRUNE_HARNESS = r'''
#include <algorithm>
#include <cassert>
#include <cstdint>
#include <map>
#include <string>
#include <vector>

struct String {
    std::string value;
    String(const char* s = "") : value(s) {}
    String(const std::string& s) : value(s) {}
    size_t length() const { return value.size(); }
    char charAt(size_t i) const { return value[i]; }
    bool endsWith(const char* suffix) const {
        std::string s(suffix);
        return value.size() >= s.size() &&
               value.compare(value.size() - s.size(), s.size(), s) == 0;
    }
    const char* c_str() const { return value.c_str(); }
    String operator+(const String& other) const { return String(value + other.value); }
};

#define DEBUG(...) ((void)0)
#define RACE_RSSI_INTERNAL_RESERVE_BYTES (256u * 1024u)

struct Storage {
    bool sd = false;
    uint64_t total = 1024u * 1024u;
    std::map<std::string, uint64_t> files;
    std::vector<std::string> deleted;
    bool isSDAvailable() const { return sd; }
    uint64_t getUsedBytes() const {
        uint64_t used = 0;
        for (const auto& kv : files) used += kv.second;
        return used;
    }
    uint64_t getFreeBytes() const {
        uint64_t used = getUsedBytes();
        return total > used ? (total - used) : 0;
    }
    bool listDir(const String& dir, std::vector<String>& out) {
        out.clear();
        std::string prefix = std::string(dir.c_str()) + "/";
        for (const auto& kv : files) {
            if (kv.first.rfind(prefix, 0) == 0) {
                out.push_back(String(kv.first.substr(prefix.size())));
            }
        }
        return true;
    }
    bool deleteFile(const String& path) {
        auto it = files.find(path.c_str());
        if (it == files.end()) return false;
        deleted.push_back(path.c_str());
        files.erase(it);
        return true;
    }
};

PARSE_HELPER

struct RaceRssiRecorder {
    Storage* storage = nullptr;
    bool pruneInternalRssiForSpace(size_t neededBytes);
};

PRUNE_METHOD

int main() {
    uint64_t k1 = 0, k2 = 0, k3 = 0;
    assert(parseRssiTimestampKey("251126-120000.rssi", k1));
    assert(parseRssiTimestampKey("021226-090000.rssi", k2));
    assert(parseRssiTimestampKey("010127-000001.rssi", k3));
    assert(k1 < k2 && k2 < k3);
    assert(!parseRssiTimestampKey("_active.rssi", k1));
    assert(!parseRssiTimestampKey("021226-090000.json", k1));

    Storage st;
    st.total = 512u * 1024u;
    // Start with 420 KB used (92 KB free). We need 100 KB + 256 KB reserve = 356 KB free.
    st.files["/races/251126-120000.json"] = 4u * 1024u;
    st.files["/races/251126-120000.rssi"] = 180u * 1024u;  // oldest chronologically (Nov 25, 2026)
    st.files["/races/021226-090000.json"] = 4u * 1024u;
    st.files["/races/021226-090000.rssi"] = 120u * 1024u;  // newer (Dec 2, 2026), alphabetically earlier!
    st.files["/races/151226-090000.rssi"] = 100u * 1024u;  // newest (Dec 15, 2026)
    st.files["/races/_active.rssi"] = 12u * 1024u;

    RaceRssiRecorder rec;
    rec.storage = &st;
    assert(rec.pruneInternalRssiForSpace(100u * 1024u));
    // Must delete Nov 25 first, then Dec 2, leaving Dec 15, _active.rssi, and all .json intact.
    assert(st.deleted.size() == 2);
    assert(st.deleted[0] == "/races/251126-120000.rssi");
    assert(st.deleted[1] == "/races/021226-090000.rssi");
    assert(st.files.count("/races/251126-120000.json") == 1);
    assert(st.files.count("/races/021226-090000.json") == 1);
    assert(st.files.count("/races/151226-090000.rssi") == 1);
    assert(st.files.count("/races/_active.rssi") == 1);
    assert(st.getFreeBytes() >= 100u * 1024u + RACE_RSSI_INTERNAL_RESERVE_BYTES);
    return 0;
}
'''


class InternalStorageTests(unittest.TestCase):
    def test_partition_tables_are_aligned_non_overlapping_and_preserve_spiffs_offsets(self):
        expected = [
            ("targets/partitions/custom_16mb.csv", 16 * 1024 * 1024, 0x610000, 0x500000, 0x4E0000),
            ("targets/partitions/custom_8mb.csv", 8 * 1024 * 1024, 0x410000, 0x3E0000, None),
        ]
        for rel, flash_bytes, spiffs_off, spiffs_sz, userdata_sz in expected:
            rows = parse_partition_csv(ROOT / rel)
            by_name = {r["name"]: r for r in rows}
            # Non-overlapping and within flash bounds
            cursor = 0
            for r in rows:
                self.assertGreaterEqual(r["offset"], cursor, f"overlap in {rel}: {r['name']}")
                self.assertEqual(r["offset"] % 0x1000, 0)
                self.assertEqual(r["size"] % 0x1000, 0)
                cursor = r["offset"] + r["size"]
                self.assertLessEqual(cursor, flash_bytes, f"overflow in {rel}: {r['name']}")

            self.assertEqual(by_name["spiffs"]["offset"], spiffs_off)
            self.assertEqual(by_name["spiffs"]["size"], spiffs_sz)
            self.assertEqual(by_name["spiffs"]["subtype"], "spiffs")
            if userdata_sz is not None:
                # userdata MUST NOT have subtype spiffs/littlefs/fat so PlatformIO buildfs
                # and ElegantOTA U_SPIFFS always target spiffs and preserve userdata.
                self.assertEqual(by_name["userdata"]["type"], "data")
                self.assertEqual(by_name["userdata"]["subtype"], "undefined")
                self.assertEqual(by_name["userdata"]["size"], userdata_sz)
            else:
                # 8MB boards preserve their 3.875 MiB spiffs partition so online OTA stays intact.
                self.assertNotIn("userdata", by_name)
            self.assertIn("coredump", by_name)

    def test_16mb_targets_use_16mb_partitions_and_bundle_default_voice(self):
        for ini in ("WaveshareS3ETH.ini", "XIAOS3Plus.ini", "WaveshareESP32S3LCD2.ini", "FPVGateLCDAIO.ini"):
            parser = configparser.ConfigParser()
            parser.read(ROOT / "targets" / ini)
            section = parser.sections()[0]
            self.assertEqual(parser.get(section, "board_build.partitions"), "targets/partitions/custom_16mb.csv")
            self.assertEqual(parser.get(section, "board_build.bundle_voice_pack"), "voice_default_en")

    def test_stage_assets_and_voice_pack_fit_inside_target_partitions(self):
        with tempfile.TemporaryDirectory(prefix="fpvgate-stage-") as temp:
            target = Path(temp) / "data_gz"
            _raw, staged, _comp, _copied = gzip_assets.stage_assets(str(ROOT / "data"), str(target))
            # 8MB spiffs is 1.125 MiB (1,152 KB); gzipped UI must fit with ample headroom.
            ui_blocks = sum(((p.stat().st_size + 4095) // 4096) * 4096 for p in target.rglob("*") if p.is_file())
            self.assertLess(ui_blocks, 700 * 1024)
            self.assertGreater(staged, 100 * 1024)

            count, vbytes, source = gzip_assets.stage_voice_pack("voice_default_en", str(ROOT), str(target))
            self.assertEqual(count, 215)
            self.assertGreater(vbytes, 3000 * 1024)
            self.assertIn("SD_Card.zip", source)
            self.assertTrue((target / "voice_default_en" / "gate_1.mp3").is_file())

            # Total 4KB-aligned size (UI + voice pack) must fit inside 16MB spiffs (5 MiB) with headroom.
            total_blocks = sum(((p.stat().st_size + 4095) // 4096) * 4096 for p in target.rglob("*") if p.is_file())
            self.assertLess(total_blocks, 4500 * 1024)

    def test_local_sd_card_voice_directory_overrides_zip_fallback(self):
        with tempfile.TemporaryDirectory(prefix="fpvgate-local-voice-") as temp:
            proj = Path(temp) / "proj"
            local_voice = proj / "SD_Card" / "voice_default_en"
            local_voice.mkdir(parents=True)
            (local_voice / "gate_1.mp3").write_bytes(b"custom-mp3")
            out = Path(temp) / "staged"
            out.mkdir()
            count, vbytes, source = gzip_assets.stage_voice_pack("voice_default_en", str(proj), str(out))
            self.assertEqual(count, 1)
            self.assertEqual(vbytes, len(b"custom-mp3"))
            self.assertEqual(source, "SD_Card/voice_default_en")
            self.assertEqual((out / "voice_default_en" / "gate_1.mp3").read_bytes(), b"custom-mp3")

    def test_internal_rssi_pruning_deletes_chronologically_oldest_sidecars_only(self):
        text = (ROOT / "lib/RACEHISTORY/race_rssi_recorder.cpp").read_text(encoding="utf-8")
        parse_start = text.index("bool parseRssiTimestampKey(")
        parse_end = text.index("}  // namespace", parse_start)
        parse_helper = text[parse_start:parse_end]

        prune_start = text.index("bool RaceRssiRecorder::pruneInternalRssiForSpace(")
        prune_end = text.index("void RaceRssiRecorder::init(", prune_start)
        prune_method = text[prune_start:prune_end]

        compiler = shutil.which("g++") or "C:/Strawberry/c/bin/g++.exe"
        with tempfile.TemporaryDirectory(prefix="fpvgate-rssi-prune-") as folder:
            src = Path(folder) / "prune.cpp"
            exe = Path(folder) / "prune.exe"
            src.write_text(
                PRUNE_HARNESS.replace("PARSE_HELPER", parse_helper).replace("PRUNE_METHOD", prune_method),
                encoding="utf-8",
            )
            subprocess.run([compiler, "-std=c++17", str(src), "-o", str(exe)], check=True, capture_output=True)
            subprocess.run([str(exe)], check=True, capture_output=True)


if __name__ == "__main__":
    unittest.main()
