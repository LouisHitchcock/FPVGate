"""Compile production history serialization and verify immutable response ownership."""
import pathlib
import shutil
import subprocess
import tempfile
import unittest

ROOT = pathlib.Path(__file__).resolve().parents[1]


class HistorySnapshotTests(unittest.TestCase):
    def test_snapshot_matches_history_and_survives_later_edits(self):
        source = (ROOT/'lib/RACEHISTORY/racehistory.cpp').read_text()
        methods = source[source.index('static void writeResultRun('):source.index('bool RaceHistory::fromJsonString(')]
        harness = r'''
#include <algorithm>
#include <cassert>
#include <cstdint>
#include <cstring>
#include <cstdio>
#include <map>
#include <memory>
#include <string>
#include <vector>
#include "history_snapshot.h"
using String=std::string;
constexpr size_t MAX_RACES=50;
bool busy=false;
struct HistoryLock { bool acquired; HistoryLock(int):acquired(!busy){} };
HistorySnapshotAllocator snapshotAllocator;
#define pdMS_TO_TICKS(n) (n)
#define ESP_OK 0
void vTaskDelay(unsigned) {}
int esp_task_wdt_status(void*) { return 1; }
void esp_task_wdt_reset() {}
struct Storage { bool isSDAvailable() const { return false; } };
Storage disk;
struct PilotData {
 std::string name, callsign;
 int slot = -1;
 uint16_t frequency = 0;
 std::vector<uint32_t> lapTimes;
};
struct RaceSession {
 unsigned timestamp;
 std::string name, trackName, pilotName, pilotCallsign;
 uint16_t frequency = 0;
 std::vector<uint32_t> lapTimes;
 std::vector<PilotData> pilots;
};
struct RaceHistory {
 enum class SnapshotView { History, HistoryPage, ResultsV1 };
 struct Entry { unsigned timestamp; };
 std::vector<Entry> index;
 std::map<unsigned, RaceSession> records;
 Storage* storage = &disk;
 unsigned revision = 0;
 bool loading = false;
 uint32_t droppedNewest = 0;
 bool loadedOnce = true;
 void add(RaceSession r) { index.push_back({r.timestamp}); records.emplace(r.timestamp, r); }
 bool readRaceFile(const Entry& e, RaceSession& out, bool)const {
  out = records.at(e.timestamp);
  return true;
 }
 bool tryToJsonSnapshot(std::shared_ptr<char>&,size_t&,uint32_t=0,SnapshotView=SnapshotView::History);
 void writeRaceObject(JsonObject out,const RaceSession&r)const {
  out["timestamp"]=r.timestamp;out["name"]=r.name;
 }
};
''' + methods + r'''
int main() {
 RaceHistory history;
 for(unsigned i=0;i<51;i++)history.add({i,"quote\" slash\\ newline\n"});
 std::shared_ptr<char> snapshot;size_t length=0;
 assert(history.tryToJsonSnapshot(snapshot,length));
 const std::string original(snapshot.get(),length);
 JsonDocument parsed;assert(!deserializeJson(parsed,snapshot.get(),length));
 assert(parsed["races"].size()==50 && history.index.size()==51);
 // Cursor pages include older records while keeping the legacy response capped.
 RaceHistory pages;for(unsigned i=100;i>0;--i)pages.add({i,"pilot"});
 const auto historyPage=RaceHistory::SnapshotView::HistoryPage;
 std::shared_ptr<char> page;size_t count=0;assert(pages.tryToJsonSnapshot(page,count,0,historyPage));
 JsonDocument first;assert(!deserializeJson(first,page.get(),count));assert(first["races"].size()==50&&first["hasMore"].as<bool>()&&first["nextBefore"].as<unsigned>()==51);
 pages.records.emplace(101,RaceSession{101,"new during pagination"}); pages.index.insert(pages.index.begin(),{101}); // cursor cannot shift or duplicate old records
 assert(pages.tryToJsonSnapshot(page,count,51,historyPage));JsonDocument second;assert(!deserializeJson(second,page.get(),count));
 assert(second["races"].size()==50&&!second["hasMore"].as<bool>()&&second["races"][0]["timestamp"].as<unsigned>()==50&&second["races"][49]["timestamp"].as<unsigned>()==1);
 assert(pages.tryToJsonSnapshot(page,count,1,historyPage));JsonDocument empty;assert(!deserializeJson(empty,page.get(),count));assert(empty["races"].size()==0&&!empty["hasMore"].as<bool>());
 const auto results=RaceHistory::SnapshotView::ResultsV1;
 pages.records.at(101).pilots={{"Pilot A","A",0,5658,{1000,8000,8100}},{"Pilot B","B",1,5695,{}}};
 pages.records.at(100).pilotCallsign="Solo";
 pages.records.at(100).lapTimes={1500,9200};
 assert(pages.tryToJsonSnapshot(page,count,0,results));
 JsonDocument exported;assert(!deserializeJson(exported,page.get(),count));
 assert(exported["schemaVersion"]==1 && exported["races"].size()==4 && exported["nextBefore"]==98);
 auto multi=exported["races"][0]["runs"].as<JsonArray>();
 assert(multi.size()==2 && multi[0]["slot"]==0 && multi[0]["frequencyMhz"]==5658);
 assert(multi[0]["gate1Ms"]==1000 && multi[0]["lapTimesMs"].size()==2 && multi[0]["lapTimesMs"][0]==8000);
 assert(multi[1]["gate1Ms"].isNull() && multi[1]["lapTimesMs"].size()==0);
 auto solo=exported["races"][1]["runs"][0];
 assert(solo["callsign"]=="Solo" && solo["slot"].isNull() && solo["frequencyMhz"].isNull());
 assert(solo["gate1Ms"]==1500 && solo["lapTimesMs"][0]==9200);
 assert(pages.tryToJsonSnapshot(page,count,98,results));
 assert(!deserializeJson(exported,page.get(),count) && exported["races"][0]["timestamp"]==97);
 // A large page advances without making one huge in-memory JSON tree.
 RaceHistory wide;
 for(unsigned i=60;i>0;--i)wide.add({i,std::string(3000,'a')});
 assert(wide.tryToJsonSnapshot(page,count,0,historyPage));
 JsonDocument limited;assert(!deserializeJson(limited,page.get(),count));
 assert(count<17*1024 && limited["races"].size()==5 && limited["nextBefore"]==56);
 assert(wide.tryToJsonSnapshot(page,count,56,historyPage));
 assert(!deserializeJson(limited,page.get(),count)&&limited["races"][0]["timestamp"]==55);
 history.index.clear();history.records.clear(); // immutable in-flight response must remain complete
 assert(std::string(snapshot.get(),length)==original);
 busy=true;assert(!history.tryToJsonSnapshot(snapshot,length));
 assert(!snapshot && length==0); // cannot accidentally serve a stale snapshot
 busy=false;assert(history.tryToJsonSnapshot(snapshot,length));
 assert(std::string(snapshot.get(),length)=="{\"races\":[]}");
 void* data=snapshotAllocator.allocate(32);assert(data);
 data=snapshotAllocator.reallocate(data,64);assert(data);
 assert(snapshotAllocator.reallocate(data,0)==nullptr);
}
'''
        compiler = shutil.which('g++') or 'C:/Strawberry/c/bin/g++.exe'
        with tempfile.TemporaryDirectory(prefix='fpvgate-history-snapshot-') as name:
            path=pathlib.Path(name);(path/'test.cpp').write_text(harness)
            subprocess.run([compiler,'-std=c++17',f'-I{ROOT/"lib/RACEHISTORY"}',
                            f'-I{ROOT/".pio/libdeps/FPVGateC5MKAIO/ArduinoJson/src"}',
                            str(path/'test.cpp'),'-o',str(path/'test.exe')],check=True,capture_output=True)
            subprocess.run([str(path/'test.exe')],check=True,capture_output=True)
