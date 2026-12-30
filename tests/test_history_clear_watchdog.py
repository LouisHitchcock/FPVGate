"""Run production history I/O against slow operations and a task watchdog."""
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
HARNESS = r'''
#include <cassert>
#include <algorithm>
#include <map>
#include <cstdint>
#include <string>
#include <vector>
#include <functional>
#include <cstring>
struct String:std::string {
 using std::string::string;
 String(std::string s):std::string(s){}
 bool endsWith(const char* s)const {std::string suffix(s);return size()>=suffix.size() && compare(size()-suffix.size(),suffix.size(),suffix)==0;}
 String substring(size_t p,size_t e=std::string::npos)const {return substr(p,e-p);}
 bool reserve(size_t n){std::string::reserve(n);return true;}
};
String operator+(String a,const char* b){a.append(b);return a;}
String operator+(String a,const String& b){a.append(b);return a;}
String operator+(const char* a,const String& b){return String(std::string(a)+b);}
constexpr int ESP_OK=0;
unsigned clockMs=0,lastFeed=0,feeds=0,deletes=0,writes=0,deleteMs=100;
bool subscribed=true,watchdogFired=false;
void elapsed(unsigned n){clockMs+=n;if(subscribed && clockMs-lastFeed>5000)watchdogFired=true;}
int esp_task_wdt_status(void*){return subscribed?ESP_OK:1;}
void esp_task_wdt_reset(){++feeds;lastFeed=clockMs;}
void vTaskDelay(unsigned n){elapsed(n);}
#define pdMS_TO_TICKS(n) (n)
#define RACES_DIR "/races"
struct HistoryLock{};
struct RaceRssiMeta { bool hasHistory=false; uint16_t intervalMs=0; bool truncated=false; };
struct RaceSession {unsigned timestamp=1, importedAt=0; RaceRssiMeta rssiMeta;};
struct JsonObject {};
int snapshotAllocator;
bool jsonOverflow=false;
struct JsonDocument {
 explicit JsonDocument(int*){}
 template<class T>T to(){return {};}
 bool overflowed(){return jsonOverflow;}
};
size_t measureJson(JsonDocument&){return 2;}
size_t serializeJson(JsonDocument&,String& out){out.assign("{}");return 2;}
String raceFilePathForTimestamp(unsigned t){return String("/races/"+std::to_string(t));}
struct Storage {
 std::vector<String> names;
 std::map<String,String> files;
 bool failWrites=false, failReplace=false, shortStage=false;
 int replacements=0;
 unsigned scans=0;
 bool forEachFile(const char*,const std::function<bool(const String&)>& fn){
   ++scans;auto snapshot=names;for(const String& n:snapshot)if(!fn(n))break;return true;
 }
 bool deleteFile(const String& path){
   ++deletes;elapsed(deleteMs);files.erase(path);
   const String name=path.substr(path.rfind('/')+1);
   names.erase(std::remove(names.begin(),names.end(),name),names.end());return true;
 }
 bool writeFile(const String& path,const String& value){
   ++writes;elapsed(deleteMs);
   files[path]=failWrites||shortStage ? String("{") : value;
   return !failWrites;
 }
 bool fileSize(const String& path,size_t& size){size=files.at(path).size();return true;}
 bool replaceFileSafely(const String& from,const String& to){
   ++replacements;
   if(failReplace)return false;
   files[to]=files.at(from);files.erase(from);return true;
 }
 bool recoverFile(const String& path){
   const String backup=path+".bak";
   if(!files.count(path)&&files.count(backup))files[path]=files.at(backup);
   files.erase(backup);return true;
 }
};
struct RaceHistory {
 struct Entry {char filename[32];uint32_t timestamp,importedAt;uint16_t traceInterval;bool traceTruncated;};
 Storage* storage;std::vector<Entry> index;bool indexComplete=false;uint32_t revision=0;bool loading=false;
 uint32_t droppedNewest=0;bool loadedOnce=false;void (*reloadHandler)()=nullptr;
 bool clearAll();bool writeRaceFile(const RaceSession&);
 auto findRace(uint32_t ts) const {
   return std::find_if(index.begin(),index.end(),[&](const Entry& e){return e.timestamp==ts;});
 }
 static bool makeEntry(const String& name,uint32_t ts,uint32_t imported,const RaceRssiMeta&,Entry& out){
   if(name.size()>=32)return false;out={};std::memcpy(out.filename,name.c_str(),name.size());out.timestamp=ts;out.importedAt=imported;return true;
 }
 void indexEntry(const Entry& e){auto f=findRace(e.timestamp);if(f!=index.end())index[f-index.begin()]=e;else index.push_back(e);}
 void writeRaceObject(JsonObject,const RaceSession&)const{}
};
PRODUCTION
void reset(bool watched,unsigned operationMs){clockMs=lastFeed=feeds=deletes=writes=0;watchdogFired=false;subscribed=watched;deleteMs=operationMs;}
int main(){
 Storage storage;
 auto fill=[&]{storage.names.clear();for(int i=0;i<60;++i){storage.names.push_back(String(std::to_string(i)+".json"));storage.names.push_back(String(std::to_string(i)+".rssi"));}
  storage.names.push_back("notes.txt");};
 fill();
 RaceHistory history{&storage};
 reset(true,100);assert(history.clearAll());
 // 12 seconds of real progress must not time out the calling task.
 if(watchdogFired)return 10;
 assert(deletes==120 && feeds==120 && history.index.empty());
 // Calls from an unregistered task must not try to feed an absent watchdog.
 fill();reset(false,100);assert(history.clearAll());assert(feeds==0 && deletes==120);
 // Reporting progress after an operation must not mask a hung operation.
 storage.names={"stuck.json"};reset(true,6000);history.clearAll();assert(watchdogFired);
 // A 91-record backup import also spans multiple seconds in one HTTP event.
 reset(true,100);RaceSession race;
 for(int i=0;i<91;++i)assert(history.writeRaceFile(race));
 if(watchdogFired)return 20;
 assert(writes==91 && feeds==91);
 reset(false,100);assert(history.writeRaceFile(race));assert(feeds==0);
 reset(true,6000);history.writeRaceFile(race);assert(watchdogFired);
 reset(true,100);
 storage.files["/races/1"]="previous";
 storage.failWrites=true;
 assert(!history.writeRaceFile(race));
 storage.failWrites=false;storage.shortStage=true;
 assert(!history.writeRaceFile(race));
 storage.shortStage=false;storage.failReplace=true;
 assert(!history.writeRaceFile(race));
 storage.failReplace=false;jsonOverflow=true;
 assert(!history.writeRaceFile(race));
 assert(storage.files.at("/races/1")=="previous"&&!storage.files.count("/races/1.tmp"));
 jsonOverflow=false;
 assert(history.writeRaceFile(race)&&storage.files.at("/races/1")=="{}");

 // Interrupted saves (.bak, .tmp) are cleared too; other files are kept.
 storage.files={{"/races/1","{}"},{"/races/a.json.bak","old"},{"/races/b.json.bak","old"},{"/races/b.json","new"},{"/races/c.json.tmp","partial"}};
 storage.names={"a.json.bak","b.json.bak","b.json","c.json.tmp","notes.txt"};
 assert(history.clearAll()&&storage.files.size()==1&&storage.files.count("/races/1"));
 assert(storage.names.size()==1&&storage.names[0]=="notes.txt");
 // Large folders are cleared in batches, each from a fresh scan.
 for(int i=0;i<100;++i)storage.names.push_back(String(std::to_string(i)+".json"));
 storage.scans=0;reset(true,10);assert(history.clearAll()&&deletes==100&&storage.scans==5);
}
'''


class HistoryClearWatchdogTests(unittest.TestCase):
    def test_batches_report_progress_but_stuck_operations_still_time_out(self):
        text = (ROOT / 'lib/RACEHISTORY/racehistory.cpp').read_text(encoding='utf-8')
        start = text.index('bool RaceHistory::clearAll(')
        body = text[start:text.index('size_t RaceHistory::getRaceCount(', start)]
        start = text.index('bool RaceHistory::writeRaceFile(')
        write = text[start:text.index('void RaceHistory::deleteSidecar(', start)]
        compiler = shutil.which('g++') or 'C:/Strawberry/c/bin/g++.exe'
        feed = 'if (esp_task_wdt_status(nullptr) == ESP_OK) esp_task_wdt_reset();'
        self.assertIn(feed, body)
        self.assertIn(feed, write)
        with tempfile.TemporaryDirectory(prefix='fpvgate-clear-watchdog-') as folder:
            variants = [('yield-only-clear', write + body.replace(feed, ''), 10),
                        ('yield-only-import', write.replace(feed, '') + body, 20),
                        ('progress', write + body, 0)]
            for label, implementation, expected in variants:
                source, binary = Path(folder) / (label + '.cpp'), Path(folder) / (label + '.exe')
                source.write_text(HARNESS.replace('PRODUCTION', implementation), encoding='utf-8')
                subprocess.run([compiler, '-std=c++17', str(source), '-o', str(binary)], check=True, capture_output=True)
                result = subprocess.run([str(binary)], capture_output=True)
                self.assertEqual(result.returncode, expected, result.stderr)
