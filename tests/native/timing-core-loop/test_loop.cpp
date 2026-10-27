#include "Arduino.h"
#include "node_core.h"
#include "rh_usb.h"
#include "c5multipilot.h"
#include <array>
#include <cmath>
#include <fstream>
#include <iostream>
#include <stdexcept>
#include <string>
uint64_t g_nowUs=0;
static unsigned checks=0;
#define CHECK(x) do{++checks;if(!(x))throw std::runtime_error(std::string(__func__)+":"+std::to_string(__LINE__)+": " #x);}while(0)
using Bytes=std::vector<uint8_t>;
static uint16_t be16(const Bytes& p,unsigned i){return static_cast<uint16_t>((p.at(i)<<8)|p.at(i+1));}
static uint64_t extendUs(uint32_t sampleUs){return g_nowUs-static_cast<uint32_t>(micros()-sampleUs);}
struct UsbPort:rhusb::Port {
 Bytes reply;std::array<uint16_t,8> slots{};
 void write(const uint8_t* p,size_t n) override {reply.insert(reply.end(),p,p+n);}
 void frequencies(const uint16_t* p) override {std::copy(p,p+8,slots.begin());}
};
static rhusb::Core* callbackUsb=nullptr;
static std::array<uint64_t,8> callbackCounts{};
static void teeSample(unsigned seat,uint16_t value,uint32_t sampleUs){CHECK(callbackUsb);CHECK(seat<8);callbackUsb->sample(seat,value,static_cast<uint32_t>(extendUs(sampleUs)/1000));++callbackCounts[seat];}
static void usbWrite(rhusb::Core& core,uint8_t command,std::initializer_list<uint8_t> data){core.feed(command,millis());uint8_t sum=0;for(auto v:data){core.feed(v,millis());sum+=v;}core.feed(sum,millis());}
static Bytes usbRead(rhusb::Core& core,UsbPort& port,uint8_t command){port.reply.clear();core.feed(command,millis());CHECK(!port.reply.empty());uint8_t sum=0;for(size_t i=0;i+1<port.reply.size();++i)sum+=port.reply[i];CHECK(sum==port.reply.back());return Bytes(port.reply.begin(),port.reply.end()-1);}
struct LoopIo:node::Io {
 HardwareSerial& serial;
 explicit LoopIo(HardwareSerial& s):serial(s){}
 void write(const char* p,size_t n) override {serial.rx.insert(serial.rx.end(),reinterpret_cast<const uint8_t*>(p),reinterpret_cast<const uint8_t*>(p)+n);}
 bool rxPending() override {return !serial.tx.empty();}
};
// Analytic RSSI fixtures are converted to dB at the RadioPort measurement
// boundary. Only production node_core/meter/PilotFilter and S3/RH code filter.
struct FakeRadio:node::RadioPort {
 unsigned profile=0;uint64_t startUs=0;uint64_t measurements=0;int tuned=0;
 bool tune(int mhz,int) override {tuned=mhz;return true;}
 void setGain(int) override {}
 void hop(int mhz,int) override {tuned=mhz;}
 int gainMax() override {return 63;}
 static double shape(unsigned p,double x){
  if(std::abs(x)>700)return 120;
  if(p==0)return 120+680*std::max(0.0,1-std::abs(x)/350);
  if(p==1)return 120+680*std::exp(-0.5*x*x/(140*140));
  if(p==2){double env=std::max(0.0,1-std::abs(x)/450);return 120+env*(640+55*std::cos(x*0.095));}
  return 120+360*std::exp(-0.5*(x+90)*(x+90)/(80*80))+390*std::exp(-0.5*(x-95)*(x-95)/(85*85));
 }
 bool measure(float* db,uint32_t* sampleUs) override {
  ++measurements;*sampleUs=micros();double elapsed=static_cast<double>(g_nowUs-startUs)/1000;double level=120;
  for(unsigned pass=0;pass<3;++pass)level=std::max(level,shape(profile,elapsed-(2000+4000*pass)));
  *db=static_cast<float>(-10+level*(53.75+10)/1023.0);return true;
 }
};
struct UsbPass {uint64_t crossingUs;uint8_t peak;};
struct S3Pass {uint64_t crossingUs,levelUs;uint16_t peak;};
struct Result {std::array<std::vector<UsbPass>,4> usb;std::array<std::vector<S3Pass>,4> s3;};
static Result run(unsigned shape,const std::string& name,uint64_t startUs,std::ofstream& passes,std::ofstream& peaks,std::ofstream& summary){
 g_nowUs=startUs;callbackCounts.fill(0);
 Config cfg;HardwareSerial serial;LoopIo io(serial);FakeRadio radio;radio.profile=shape;radio.startUs=startUs;
 node::Core node(radio,io);node.setIdentity("loop-baseline","native");
 UsbPort usbPort;rhusb::Core usb(usbPort);usb.begin(millis());callbackUsb=&usb;node.onScanSample=teeSample;
 for(unsigned seat=0;seat<8;++seat){usbWrite(usb,rhusb::WRITE_CURNODE_INDEX,{static_cast<uint8_t>(seat)});usbWrite(usb,rhusb::WRITE_ENTER_AT_LEVEL,{125});usbWrite(usb,rhusb::WRITE_EXIT_AT_LEVEL,{95});unsigned mhz=seat<4?5658:0;usbWrite(usb,rhusb::WRITE_FREQUENCY,{static_cast<uint8_t>(mhz>>8),static_cast<uint8_t>(mhz)});CHECK(usbRead(usb,usbPort,rhusb::READ_ENTER_AT_LEVEL).at(0)==125);CHECK(usbRead(usb,usbPort,rhusb::READ_EXIT_AT_LEVEL).at(0)==95);}
 for(unsigned seat=0;seat<8;++seat)CHECK(usbPort.slots[seat]==cfg.slots[seat]);
 C5Link link;C5MultiPilot multi;multi.begin(&cfg,&link);multi.setPassStream(true);link.begin(&cfg,&serial,1,2);node.boot(micros(),40,true);
 Result result;std::array<uint8_t,4> lastUsbLap{};
 auto routeCommands=[&](){Bytes commands;commands.swap(serial.tx);for(auto byte:commands)node.onByte(static_cast<char>(byte),micros());};
 for(unsigned tick=0;tick<=14000;++tick){
  g_nowUs=startUs+static_cast<uint64_t>(tick)*1000;
  routeCommands();node.step(micros());bool more=link.poll(millis());multi.update(millis());CHECK(!more);
  C5Pass pass;while(multi.takePass(pass)){CHECK(pass.pilot<4);result.s3[pass.pilot].push_back({extendUs(pass.crossingUs),extendUs(pass.levelUs),pass.peak});passes<<name<<",s3,"<<unsigned(pass.pilot)<<','<<result.s3[pass.pilot].size()<<','<<extendUs(pass.crossingUs)<<','<<extendUs(pass.levelUs)<<','<<pass.peak<<','<<g_nowUs<<'\n';}
  if(tick%20==0){for(unsigned seat=0;seat<4;++seat){usbWrite(usb,rhusb::WRITE_CURNODE_INDEX,{static_cast<uint8_t>(seat)});Bytes stats=usbRead(usb,usbPort,rhusb::READ_LAP_STATS);CHECK(stats.size()==16);if(stats[0]!=lastUsbLap[seat]){CHECK(stats[0]==static_cast<uint8_t>(lastUsbLap[seat]+1));lastUsbLap[seat]=stats[0];uint64_t crossingUs=(g_nowUs/1000-be16(stats,1))*1000;result.usb[seat].push_back({crossingUs,stats[5]});passes<<name<<",usb,"<<seat<<','<<result.usb[seat].size()<<','<<crossingUs<<','<<crossingUs<<','<<unsigned(stats[5])*4<<','<<g_nowUs<<'\n';}peaks<<name<<",usb,"<<seat<<','<<g_nowUs<<','<<unsigned(stats[11])*4<<','<<(g_nowUs/1000-be16(stats,12))*1000<<','<<(g_nowUs/1000-be16(stats,12)+be16(stats,14))*1000<<','<<unsigned(stats[11])<<','<<(g_nowUs/1000-be16(stats,12))*1000<<','<<(g_nowUs/1000-be16(stats,12)+be16(stats,14))*1000<<'\n';}}
  if(tick%50==0){std::array<C5Peak,4> window;for(unsigned seat=0;seat<4;++seat){window[seat]=multi.takeRhPeak(static_cast<uint8_t>(seat));const auto& p=window[seat];peaks<<name<<",s3,"<<seat<<','<<g_nowUs<<','<<p.value<<','<<extendUs(p.firstUs)<<','<<extendUs(p.lastUs)<<','<<unsigned(p.level)<<','<<extendUs(p.levelFirstUs)<<','<<extendUs(p.levelLastUs)<<'\n';}for(unsigned seat=1;seat<4;++seat){CHECK(window[seat].value==window[0].value);CHECK(window[seat].firstUs==window[0].firstUs);CHECK(window[seat].lastUs==window[0].lastUs);CHECK(window[seat].levelFirstUs==window[0].levelFirstUs);CHECK(window[seat].levelLastUs==window[0].levelLastUs);}}
 }
 routeCommands();CHECK(!multi.running());CHECK(node.rejected==0);CHECK(node.reader.bad==0);CHECK(node.reader.overflow==0);CHECK(node.badChunks==0);CHECK(node.failedDumps==0);CHECK(node.state()==node::State::Scan);CHECK(node.scanMask()==15);CHECK(link.scanMode());CHECK(link.tuningReady());CHECK(link.badRecords()==0);CHECK(link.sampleQueueDrops()==0);CHECK(link.sampleSequenceGaps()==0);CHECK(link.acceptedSamples()==node.cycles*4);CHECK(node.cycles>13000);CHECK(radio.measurements>=node.cycles);
 for(unsigned seat=0;seat<4;++seat){CHECK(callbackCounts[seat]==node.cycles);CHECK(result.usb[seat].size()==3);CHECK(result.s3[seat].size()==3);for(unsigned i=0;i<3;++i){CHECK(result.usb[seat][i].crossingUs==result.usb[0][i].crossingUs);CHECK(result.usb[seat][i].peak==result.usb[0][i].peak);CHECK(result.s3[seat][i].crossingUs==result.s3[0][i].crossingUs);CHECK(result.s3[seat][i].levelUs==result.s3[0][i].levelUs);CHECK(result.s3[seat][i].peak==result.s3[0][i].peak);}}
 for(unsigned seat=4;seat<8;++seat){CHECK(callbackCounts[seat]==0);uint16_t v;uint32_t t;CHECK(!link.takeSample(seat,v,t));}
 for(unsigned i=0;i<3;++i){auto u=result.usb[0][i];auto s=result.s3[0][i];int64_t delta=static_cast<int64_t>(s.levelUs)-static_cast<int64_t>(u.crossingUs);int64_t rawDelta=static_cast<int64_t>(s.crossingUs)-static_cast<int64_t>(u.crossingUs);
#ifdef LOOP_HAVE_S3_TIMING
#ifdef LOOP_EXPECT_AUTHORITATIVE
 CHECK(link.timingCoreV1());CHECK(link.timingQueueDrops()==0);CHECK(link.timingSequenceGaps()==0);CHECK(link.timingBadRecords()==0);
#else
 CHECK(!link.timingCoreV1());CHECK(!link.timingCoreCapable());CHECK(link.timingSession()==0);
#endif
#endif
#ifdef LOOP_EXPECT_AUTHORITATIVE
 CHECK(rawDelta==0);CHECK(delta==0);
#endif
 summary<<name<<','<<i+1<<','<<u.crossingUs<<','<<s.crossingUs<<','<<s.levelUs<<','<<rawDelta<<','<<delta<<','<<unsigned(u.peak)*4<<','<<s.peak<<'\n';std::cout<<name<<" pass "<<i+1<<": S3-USB full="<<rawDelta<<" us; level="<<delta<<" us\n";}
 std::cout<<"PASS "<<name<<": 4 seats x3 USB and S3 passes, "<<node.cycles<<" cycles, no parser rejects/drops\n";callbackUsb=nullptr;return result;
}
int main(){try{std::ofstream passes("passes.csv"),peaks("peaks.csv"),summary("summary.csv");CHECK(passes&&peaks&&summary);passes<<"profile,route,seat,pass,crossing_us,level_us,peak_raw_or_usb_quantized,reported_us\n";peaks<<"profile,route,seat,poll_us,raw_peak,first_us,last_us,level,level_first_us,level_last_us\n";summary<<"profile,pass,usb_us,s3_full_us,s3_level_us,full_minus_usb_us,level_minus_usb_us,usb_peak_x4,s3_peak\n";const char* names[]={"triangle","gaussian","ripple","competing_tops"};for(unsigned p=0;p<4;++p)run(p,names[p],0,passes,peaks,summary);run(0,"triangle_micros_wrap",0x100000000ULL-3000000,passes,peaks,summary);std::cout<<"PASS baseline closed loop, "<<checks<<" checks; differences reported, no cross-route parity assertion\n";}catch(const std::exception& e){std::cerr<<"FAIL "<<e.what()<<'\n';return 1;}}
