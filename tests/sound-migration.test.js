// Compile the production sound migration against a fault-injected LittleFS/SD
// pair. This tests copy verification, resume and preservation of custom sounds;
// it does not establish physical SD durability.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const source = fs.readFileSync(path.join(__dirname, '../lib/STORAGE/storage.cpp'), 'utf8');
const start = source.indexOf('static const char* const SOUND_MIGRATION_MARKER');
const end = source.indexOf('bool Storage::streamAppendOpen(');
if (start < 0 || end < start) throw new Error('Sound migration block not found in storage.cpp');
const migration = source.slice(start, end);

const cpp = `
#include <cassert>
#include <cstdint>
#include <cstring>
#include <map>
#include <set>
#include <string>
#include <vector>
#define HAS_SD_CARD_SUPPORT 1
#define DEBUG(...) ((void)0)
#define pdMS_TO_TICKS(x) (x)
#define FILE_WRITE "w"
struct String : std::string {
  String() = default;
  String(const char* s) : std::string(s ? s : "") {}
  String(const std::string& s) : std::string(s) {}
  String substring(size_t from) const { return from > size() ? String() : String(substr(from)); }
  int lastIndexOf(char c) const { size_t i = rfind(c); return i == npos ? -1 : (int)i; }
};
struct FakeFS;
struct File {
  FakeFS* fs = nullptr; String path, base; bool dir = false, writing = false; size_t pos = 0;
  std::vector<String> children; size_t next = 0;
  explicit operator bool() const { return fs != nullptr; }
  bool isDirectory() const { return dir; }
  const char* name() const { return base.c_str(); }  // ESP32 core 2+ returns the basename
  size_t size() const;
  size_t read(uint8_t* out, size_t n);
  size_t write(const uint8_t* data, size_t n);
  size_t print(const char* s) { return write((const uint8_t*)s, strlen(s)); }
  void flush() {}
  void close() { fs = nullptr; }
  File openNextFile();
};
struct FakeFS {
  std::map<String, String> files; std::set<String> dirs;
  String shortWrite, failRename;
  bool exists(const String& p) const { return files.count(p) || dirs.count(p); }
  bool mkdir(const String& p) { dirs.insert(p); return true; }
  bool remove(const String& p) { return files.erase(p) > 0; }
  bool rename(const String& a, const String& b) {
    if (a == failRename || !files.count(a) || exists(b)) return false;
    files[b] = files[a]; files.erase(a); return true;
  }
  File open(const String& p, const char* mode = "r") {
    File f; f.path = p; f.base = p.substring(p.lastIndexOf('/') + 1);
    if (dirs.count(p)) {
      f.fs = this; f.dir = true;
      for (auto& kv : files) {
        const String prefix = p + "/";
        if (kv.first.rfind(prefix, 0) == 0 && kv.first.find('/', prefix.size()) == std::string::npos)
          f.children.push_back(kv.first);
      }
      return f;
    }
    if (std::string(mode) == "w") { files[p].clear(); f.fs = this; f.writing = true; return f; }
    if (files.count(p)) f.fs = this;
    return f;
  }
};
size_t File::size() const { return fs->files.at(path).size(); }
size_t File::read(uint8_t* out, size_t n) {
  const String& data = fs->files.at(path);
  n = std::min(n, data.size() - pos); memcpy(out, data.data() + pos, n); pos += n; return n;
}
size_t File::write(const uint8_t* data, size_t n) {
  // A full card accepts part of a write and reports the shorter count.
  if (path == fs->shortWrite && n > 1) n /= 2;
  fs->files[path].append((const char*)data, n); return n;
}
File File::openNextFile() { return next < children.size() ? fs->open(children[next++]) : File(); }
FakeFS LittleFS, SD;
bool allowLock = true; int locks = 0;
struct Storage {
  bool sdAvailable = true; int dirtyMarks = 0;
  static bool lockSdGlobal(int) { if (!allowLock) return false; ++locks; return true; }
  static void unlockSdGlobal() { --locks; }
  void markUsedBytesDirty() { ++dirtyMarks; }
  bool migrateSoundsToSD();
  bool copyDirectory(const String&, const String&, bool deleteSource = false);
};
${migration}
static void resetSd() { SD = FakeFS(); }
int main() {
  const String a(std::string(1500, 'a')), b(std::string(700, 'b'));
  LittleFS.dirs = {"/sounds"};
  LittleFS.files = {{"/sounds/a.mp3", a}, {"/sounds/b.mp3", b}};
  Storage s;

  // Fresh card: every file is copied whole and the marker is written last.
  assert(s.migrateSoundsToSD());
  assert(SD.files.at("/sounds/a.mp3") == a && SD.files.at("/sounds/b.mp3") == b);
  assert(SD.exists("/sounds/.migrated") && !SD.exists("/sounds/a.mp3.tmp") && locks == 0);

  // Once marked, later mounts do not copy again.
  LittleFS.files["/sounds/c.mp3"] = "late";
  assert(s.migrateSoundsToSD() && !SD.exists("/sounds/c.mp3"));
  LittleFS.files.erase("/sounds/c.mp3");

  // A short write (full card) never publishes a truncated sound or the marker.
  resetSd(); SD.shortWrite = "/sounds/b.mp3.tmp";
  assert(!s.migrateSoundsToSD());
  assert(SD.files.at("/sounds/a.mp3") == a && !SD.exists("/sounds/b.mp3"));
  assert(!SD.exists("/sounds/b.mp3.tmp") && !SD.exists("/sounds/.migrated") && locks == 0);
  // The next mount resumes with the missing file.
  SD.shortWrite.clear();
  assert(s.migrateSoundsToSD() && SD.files.at("/sounds/b.mp3") == b && SD.exists("/sounds/.migrated"));

  // A card from older firmware has /sounds but no marker. Existing (possibly
  // customised) files are kept; only missing ones are copied.
  resetSd(); SD.dirs = {"/sounds"}; SD.files["/sounds/a.mp3"] = "custom";
  assert(s.migrateSoundsToSD());
  assert(SD.files.at("/sounds/a.mp3") == "custom" && SD.files.at("/sounds/b.mp3") == b);
  assert(SD.exists("/sounds/.migrated"));

  // A failed publish rename leaves neither a staged file nor the marker.
  resetSd(); SD.failRename = "/sounds/a.mp3.tmp";
  assert(!s.migrateSoundsToSD());
  assert(!SD.exists("/sounds/a.mp3") && !SD.exists("/sounds/a.mp3.tmp") && !SD.exists("/sounds/.migrated"));

  // An unavailable SD lock changes nothing.
  resetSd(); allowLock = false;
  assert(!s.migrateSoundsToSD() && SD.files.empty() && SD.dirs.empty());
  allowLock = true;
  assert(locks == 0);
}
`;

test('sound migration publishes only complete files, resumes, and keeps custom sounds', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fpvgate-sound-migration-'));
  const exe = path.join(dir, 'sound-migration.exe');
  try {
    const build = spawnSync(process.env.CXX || 'g++', ['-std=c++17', '-x', 'c++', '-o', exe, '-'], { input: cpp, encoding: 'utf8', timeout: 20000 });
    expect({ status: build.status, stderr: build.stderr }).toEqual({ status: 0, stderr: '' });
    const result = spawnSync(exe, [], { encoding: 'utf8', timeout: 5000 });
    expect({ status: result.status, stderr: result.stderr }).toEqual({ status: 0, stderr: '' });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}, 30000);
