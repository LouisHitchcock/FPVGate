#pragma once
#include "Arduino.h"
#include <map>
#include <vector>
#include <algorithm>
#include <functional>
class Storage {
public:
    std::map<std::string, std::vector<uint8_t>> files;
    bool failWrite = false, failReplace = false, failDelete = false;
    bool sdAvailable = true;
    bool failList = false;
    String failRead;
    std::function<void(const String&)> onRead;
    bool isSDAvailable() const { return sdAvailable; }
    bool mkdir(const String&) { return true; }
    bool listDir(const String& dir, std::vector<String>& names) {
        names.clear();
        if (failList) return false;
        const String prefix = dir + "/";
        for (const auto& file : files) {
            if (file.first.find(prefix) == 0) names.emplace_back(file.first.substr(prefix.size()));
        }
        return true;
    }
    bool forEachFile(const String& dir, const std::function<bool(const String&)>& fn) {
        std::vector<String> names;
        if (!listDir(dir, names)) return false;
        for (const String& name : names) if (!fn(name)) break;
        return true;
    }
    bool readFile(const String& path, String& out) {
        if (onRead) onRead(path);
        if (path == failRead || !exists(path)) return false;
        const auto& data = files.at(path);
        out.assign(data.begin(), data.end());
        return true;
    }
    bool writeFile(const String& path, const String& data) {
        return writeBinaryFile(path, reinterpret_cast<const uint8_t*>(data.data()), data.size());
    }
    bool exists(const String& p) { return files.count(p); }
    bool fileSize(const String& p, size_t& n) { if (!exists(p)) return false; n = files[p].size(); return true; }
    size_t readBinaryRange(const String& p, size_t at, uint8_t* out, size_t n) {
        if (!exists(p) || at >= files[p].size()) return 0;
        n = std::min(n, files[p].size() - at); std::copy_n(files[p].data() + at, n, out); return n;
    }
    bool writeBinaryFile(const String& p, const uint8_t* data, size_t n) {
        if (failWrite) return false;
        files[p].clear(); if (n) files[p].assign(data, data + n); return true;
    }
    bool appendBinaryFile(const String& p, const uint8_t* data, size_t n) {
        if (failWrite) return false;
        if (n) files[p].insert(files[p].end(), data, data + n);
        return true;
    }
    bool deleteFile(const String& p) { return !failDelete && files.erase(p); }
    bool replaceFileSafely(const String& from, const String& to) {
        if (failReplace || !exists(from)) return false;
        files[to] = files[from]; files.erase(from); return true;
    }
    bool recoverFile(const String& path) {
        const String backup = path + ".bak";
        if (!exists(path) && exists(backup)) return replaceFileSafely(backup, path);
        files.erase(backup);
        return true;
    }
};
