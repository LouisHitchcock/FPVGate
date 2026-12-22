// The boot-time UI file check (lib/WEBSERVER/asset_manifest.h) against the
// manifest format written by scripts/gzip_assets.py. Reproduces the bench
// failure where an interrupted filesystem upload left LittleFS mountable with
// some files still holding old blocks.
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const { spawnSync } = require('child_process');

const header = path.join(__dirname, '../lib/WEBSERVER/asset_manifest.h');
const script = fs.readFileSync(path.join(__dirname, '../scripts/gzip_assets.py'), 'utf8');

function manifest(files) {
  // Same layout as write_manifest() in gzip_assets.py.
  const lines = Object.keys(files).sort().map((p) => `${files[p].length} ${(zlib.crc32(files[p]) >>> 0).toString(16).padStart(8, '0')} ${p}`);
  return ['fpvgate-assets 1', ...lines].join('\n') + '\n';
}

test('gzip_assets.py writes the manifest the firmware parses', () => {
  expect(script).toContain('lines = ["fpvgate-assets 1"]');
  expect(script).toContain('f"{size} {crc:08x} {relative}"');
  expect(script).toContain('MANIFEST_NAME = "assets.manifest"');
});

test('zlib.crc32 and the firmware CRC agree, and mixed or truncated files fail the check', () => {
  const files = {
    '/index.html.gz': Buffer.from('a'.repeat(3000)),
    '/script.js.gz': Buffer.from(Array.from({ length: 5000 }, (_, i) => i & 0xff)),
    '/locales/en.json.gz': Buffer.from('{"x":1}'),
  };
  // Octal escapes keep every byte exact (JSON-style \u00XX would become UTF-8).
  const toCpp = (b) => `std::string("${Array.from(b, (c) => '\\' + c.toString(8).padStart(3, '0')).join('')}", ${b.length})`;
  const fileInit = Object.entries(files).map(([p, b]) => `{"${p}", ${toCpp(b)}}`).join(',');
  const cpp = `
#include <cassert>
#include <cstring>
#include <map>
#include <string>
#include "asset_manifest.h"
struct FakeFile {
  const std::string* data = nullptr; size_t pos = 0;
  explicit operator bool() const { return data != nullptr; }
  size_t size() const { return data->size(); }
  size_t read(uint8_t* out, size_t n) { n = std::min(n, data->size() - pos); memcpy(out, data->data() + pos, n); pos += n; return n; }
  void close() {}
};
struct FakeFS {
  std::map<std::string, std::string> files;
  FakeFile open(const char* p, const char*) { FakeFile f; auto it = files.find(p); if (it != files.end()) f.data = &it->second; return f; }
};
int main() {
  FakeFS fs; fs.files = {${fileInit}};
  uint8_t buf[700];   // smaller than a file, so CRC spans several reads
  // Images built before the manifest existed stay "unverified".
  auto r = checkAssetManifest(fs, buf, sizeof buf);
  assert(r.state == AssetManifestResult::NoManifest && std::string(r.stateName()) == "unverified");

  fs.files[ASSET_MANIFEST_PATH] = ${toCpp(Buffer.from(manifest(files)))};
  r = checkAssetManifest(fs, buf, sizeof buf);
  assert(r.state == AssetManifestResult::Verified && r.files == 3);

  // Same size, old block contents: what the interrupted upload produced.
  auto good = fs.files["/script.js.gz"];
  fs.files["/script.js.gz"][4500] ^= 0x5a;
  r = checkAssetManifest(fs, buf, sizeof buf);
  assert(r.state == AssetManifestResult::Failed && std::string(r.bad) == "/script.js.gz");
  fs.files["/script.js.gz"] = good;

  fs.files["/locales/en.json.gz"].pop_back();          // truncated
  r = checkAssetManifest(fs, buf, sizeof buf);
  assert(r.state == AssetManifestResult::Failed && std::string(r.bad) == "/locales/en.json.gz");
  fs.files.erase("/locales/en.json.gz");                // missing
  r = checkAssetManifest(fs, buf, sizeof buf);
  assert(r.state == AssetManifestResult::Failed && std::string(r.bad) == "/locales/en.json.gz");

  fs.files[ASSET_MANIFEST_PATH] = "garbage\\n";          // damaged manifest fails closed
  r = checkAssetManifest(fs, buf, sizeof buf);
  assert(r.state == AssetManifestResult::Failed && std::string(r.stateName()) == "failed");
}
`;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fpvgate-assets-'));
  try {
    fs.copyFileSync(header, path.join(dir, 'asset_manifest.h'));
    fs.writeFileSync(path.join(dir, 'test.cpp'), cpp);
    const exe = path.join(dir, 'test.exe');
    const build = spawnSync(process.env.CXX || 'g++', ['-std=c++17', '-I', dir, path.join(dir, 'test.cpp'), '-o', exe], { encoding: 'utf8', timeout: 30000 });
    expect({ status: build.status, stderr: build.stderr }).toEqual({ status: 0, stderr: '' });
    const run = spawnSync(exe, [], { encoding: 'utf8', timeout: 5000 });
    expect({ status: run.status, stderr: run.stderr }).toEqual({ status: 0, stderr: '' });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}, 40000);
