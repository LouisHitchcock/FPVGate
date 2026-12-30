"""Offline contract tests for the R2 publisher and delivery verifier."""
from copy import deepcopy
from hashlib import sha256
from io import BytesIO
from pathlib import Path
import json
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))
from package_release import BOARDS, PARTS
from publish_r2_release import collect
from verify_r2_delivery import API, R2, check_delivery, validate_catalogues

VERSION = "v1.9.1"
COMMIT = "a" * 40


class R2ReleaseTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        names = ["boot_app0.bin", "RELEASE_NOTES.md"]
        for board, _, _ in BOARDS:
            (self.root / board).mkdir()
            names.extend(f"{board}/{part}.bin" for part in PARTS)
        for name in names:
            (self.root / name).write_bytes(name.encode())
        (self.root / "SHA256SUMS").write_text(
            "".join(f"{sha256(name.encode()).hexdigest()}  {name}\n" for name in names),
            encoding="utf-8",
        )
        self.files, self.manifest = collect(self.root, VERSION, COMMIT)
        self.index = {"schema": 1, "versions": {VERSION: {"boards": deepcopy(self.manifest["boards"])}}}
        self.api_boards = self.index["versions"][VERSION]["boards"]
        for board, info in self.api_boards.items():
            for part in info["parts"]:
                del part["key"]
                part["url"] = f"{API}/dl/{VERSION}/{board}/{part['file']}"

    def validate(self):
        return list(validate_catalogues(VERSION, COMMIT, self.manifest, self.index))

    def test_manifest_and_api_agree_for_all_board_parts(self):
        self.assertEqual(len(self.validate()), len(BOARDS) * 5)
        self.assertEqual(len(self.files), len(BOARDS) * 5 + 1)

    def test_rejects_a_missing_api_board(self):
        del self.api_boards["fpvgatec5mkaio"]
        with self.assertRaisesRegex(ValueError, "missing.*fpvgatec5mkaio"):
            self.validate()

    def test_rejects_mismatched_file_metadata(self):
        self.api_boards["waveshares3eth"]["parts"][-1]["offset"] = 0x410000
        with self.assertRaisesRegex(ValueError, "Firmware API differs"):
            self.validate()

    def test_publisher_rejects_changed_package_bytes(self):
        (self.root / "ESP32S3" / "firmware.bin").write_bytes(b"corrupt")
        with self.assertRaisesRegex(ValueError, "Package checksum mismatch"):
            collect(self.root, VERSION, COMMIT)

    def test_checks_head_metadata_and_r2_bytes(self):
        parts = self.validate()

        def fake_request(url, method="GET"):
            if url == f"{R2}/releases/{VERSION}/manifest.json":
                return BytesIO(json.dumps(self.manifest).encode())
            if url == f"{API}/v1/releases":
                return BytesIO(json.dumps(self.index).encode())
            for key, download, size, digest in parts:
                if url == f"{download}?src=gate-ota" and method == "HEAD":
                    response = BytesIO()
                    response.headers = {"Content-Length": str(size), "X-Firmware-SHA256": digest}
                    return response
                if url == f"{R2}/{key}" and method == "GET":
                    return BytesIO(self.files[key][0].read_bytes())
            self.fail(f"Unexpected request: {method} {url}")

        with patch("verify_r2_delivery.request", side_effect=fake_request):
            self.assertEqual(check_delivery(VERSION, COMMIT, verify_bytes=True), len(parts))
            last_key = parts[-1][0]
            self.files[last_key][0].write_bytes(b"corrupt")
            with self.assertRaisesRegex(ValueError, "Published R2 bytes do not match"):
                check_delivery(VERSION, COMMIT, verify_bytes=True)


if __name__ == "__main__":
    unittest.main()
