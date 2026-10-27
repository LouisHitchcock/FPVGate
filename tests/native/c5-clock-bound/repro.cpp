// Public serial seam: unchanged baseline tests/helpers and real multipilot.
#define main baseline_main
#include "test_wire.cpp"
#undef main
#include "c5multipilot.h"
#include <fstream>
#include <limits>
static Bytes mixed(uint8_t mask,uint64_t t0,uint16_t later){Bytes p{'M',1};u32(p,static_cast<uint32_t>(t0));p.push_back(mask);for(unsigned seat=0;seat<8;++seat)if(mask&(1<<seat)){u16(p,320);u16(p,seat==1?later:0);}return frame(p);}
static uint32_t token(Fixture& f){std::string tx=f.serial.sent();size_t at=tx.rfind("T,");CHECK(at!=std::string::npos);return static_cast<uint32_t>(std::stoul(tx.substr(at+2)));}
static uint32_t activate(Fixture& f){f.put(text("S,0,40,SCAN,3,diag,native,timing_core_v1,0,0"));uint32_t t=token(f);f.put(text("t,"+std::to_string(t)));CHECK(f.link.timingCoreV1());return t;}
static Bytes lev(uint32_t token,uint32_t current){Bytes p{'L'};u32(p,token);p.push_back(0);p.push_back(1);u16(p,320);p.push_back(80);u32(p,current);u32(p,current);u16(p,320);p.push_back(80);u32(p,current);p.push_back(0);return frame(p);}
static Bytes done(uint32_t token,uint32_t crossing){Bytes p{'D'};u32(p,token);p.push_back(1);p.push_back(1);u32(p,crossing);u16(p,640);p.push_back(160);u32(p,crossing);u32(p,crossing);u16(p,0);p.push_back(40);p.push_back(0);p.push_back(2);return frame(p);}
static void scenario(const char* label,bool diag,uint8_t mask,uint64_t t0,uint16_t dt,uint64_t arrival,uint32_t gap,std::ofstream& out){
 Fixture f(mask);f.cfg.slots[1]=dt?5732:5658;if(mask&4)f.cfg.slots[2]=5658;f.scan();uint32_t session=diag?activate(f):0;
 g_nowUs=arrival;f.put(mixed(mask,t0,dt));uint16_t raw;uint32_t sampleUs;CHECK(f.take(1,raw,sampleUs));CHECK(raw==320);
 uint32_t expectedSample=static_cast<uint32_t>(arrival+dt);
#ifdef EXPECT_CLOCK_BOUND
 if(diag)expectedSample=static_cast<uint32_t>(arrival);
#endif
 CHECK(sampleUs==expectedSample);
 uint32_t canonical=static_cast<uint32_t>(((t0+dt)/1000)*1000);
 uint32_t sourcePass=static_cast<uint32_t>(((t0-350000)/1000)*1000);
 uint32_t observedCurrent=0,first=0,passUs=0,age=0;int64_t expanded=0;
 if(diag){
  g_nowUs=arrival+gap;f.put(lev(session,canonical));f.put(done(session,sourcePass));
  C5TimingRecord l,d;CHECK(f.link.takeTimingRecord(l));CHECK(f.link.takeTimingRecord(d));CHECK(l.kind=='L'&&d.kind=='D');observedCurrent=l.currentUs;first=l.firstUs;passUs=d.timeUs;
  uint32_t expectedOffset=static_cast<uint32_t>(arrival-static_cast<uint32_t>(t0));
#ifdef EXPECT_CLOCK_BOUND
  expectedOffset-=dt;
#endif
  CHECK(observedCurrent==canonical+expectedOffset);CHECK(first==observedCurrent);CHECK(passUs==sourcePass+expectedOffset);
  CHECK(f.link.timingBadRecords()==0&&f.link.timingQueueDrops()==0&&f.link.timingSequenceGaps()==0);
  // Replay the exact same valid events into a second real parser/multipilot.
  Fixture p(mask);p.cfg.slots[1]=dt?5732:5658;if(mask&4)p.cfg.slots[2]=5658;p.scan();uint32_t pt=activate(p);g_nowUs=arrival;p.put(mixed(mask,t0,dt));g_nowUs=arrival+gap;p.put(lev(pt,canonical));p.put(done(pt,sourcePass));C5MultiPilot mp;mp.begin(&p.cfg,&p.link);mp.setPassStream(true);mp.update(millis());
  C5Peak peak=mp.takeRhPeak(1);CHECK(peak.value==320&&peak.firstUs==first&&peak.lastUs==first);CHECK(peak.levelFirstUs==first&&peak.levelLastUs==first);C5Peak next=mp.takeRhPeak(1);CHECK(next.firstUs==observedCurrent&&next.value==320);C5Pass pass;CHECK(mp.takePass(pass));CHECK(pass.crossingUs==passUs);CHECK(!mp.takePass(pass));
  // Exact unsigned expressions used by Webserver::sendRhUpdates. The whole
  // webserver is not compiled; snapshots above come from real multipilot.
  uint32_t now=static_cast<uint32_t>(g_nowUs);age=now-peak.firstUs;expanded=static_cast<int64_t>(g_nowUs)-static_cast<int64_t>(static_cast<uint32_t>(now-peak.firstUs));
#ifdef EXPECT_CLOCK_BOUND
  CHECK(static_cast<int32_t>(observedCurrent-now)<=0);CHECK(age<10000);CHECK(expanded>=0);
#else
  if(static_cast<int32_t>(canonical-static_cast<uint32_t>(t0))>static_cast<int32_t>(gap)){CHECK(static_cast<int32_t>(observedCurrent-now)>0);CHECK(age>4000000000u);}
#endif
 }
 out<<label<<','<<diag<<','<<unsigned(mask)<<','<<t0<<','<<dt<<','<<arrival<<','<<gap<<','<<sampleUs<<','<<static_cast<int32_t>(sampleUs-static_cast<uint32_t>(arrival))<<','<<canonical<<','<<observedCurrent<<','<<static_cast<int32_t>(observedCurrent-static_cast<uint32_t>(arrival+gap))<<','<<first<<','<<age<<','<<expanded<<','<<passUs<<'\n';
 std::cout<<label<<": sample-minus-M-arrival="<<static_cast<int32_t>(sampleUs-static_cast<uint32_t>(arrival))<<" us, L-minus-receipt="<<static_cast<int32_t>(observedCurrent-static_cast<uint32_t>(arrival+gap))<<" us, web-age="<<age<<"\n";
}
static void failed_latest(std::ofstream& out){Fixture f(3);f.cfg.slots[1]=5732;f.scan();uint32_t session=activate(f);uint64_t t0=1100900,arrival=10000000;Bytes p{'M',1};u32(p,static_cast<uint32_t>(t0));p.push_back(3);u16(p,320);u16(p,0);u16(p,0x8000);u16(p,1200);g_nowUs=arrival;f.put(frame(p));uint16_t raw;uint32_t ts;CHECK(f.take(0,raw,ts));CHECK(raw==320);CHECK(!f.take(1,raw,ts));uint32_t expected=static_cast<uint32_t>(arrival);
#ifdef EXPECT_CLOCK_BOUND
 expected-=1200;
#endif
 CHECK(ts==expected);CHECK(f.link.acceptedSamples()==1);CHECK(f.link.badRecords()==0);g_nowUs+=350;Bytes l{'L'};u32(l,session);l.push_back(0);l.push_back(0);u16(l,320);l.push_back(80);u32(l,1100000);u32(l,1100000);u16(l,320);l.push_back(80);u32(l,1100000);l.push_back(0);f.put(frame(l));C5TimingRecord r;CHECK(f.link.takeTimingRecord(r));CHECK(r.currentUs==expected-900);CHECK(f.link.timingBadRecords()==0);uint32_t age=micros()-r.firstUs;out<<"diag_failed_latest_slot,1,3,"<<t0<<",1200,"<<arrival<<",350,"<<ts<<','<<static_cast<int32_t>(ts-static_cast<uint32_t>(arrival))<<",1100000,"<<r.currentUs<<','<<static_cast<int32_t>(r.currentUs-micros())<<','<<r.firstUs<<','<<age<<','<<static_cast<int64_t>(g_nowUs)-age<<",0\n";std::cout<<"diag_failed_latest_slot: successful sample-minus-M-arrival="<<static_cast<int32_t>(ts-static_cast<uint32_t>(arrival))<<" us, failed RSSI skipped, web-age="<<age<<'\n';}
int main(){if(baseline_main())return 1;try{std::ofstream out("evidence.csv");out<<"case,diagnostic,mask,c5_t0,dt,s3_m_arrival,gap_us,mapped_last_sample,sample_minus_m_arrival,canonical_l,mapped_l,l_minus_receipt,peak_first,web_unsigned_age,web_expanded_peak,pass_us\n";
 scenario("legacy_mixed",false,3,1100900,1200,10000000,350,out);
 scenario("diag_mixed_realistic_gap",true,3,1100900,1200,10000000,350,out);
 scenario("diag_coalesced_burst",true,3,1100900,400,10000000,0,out);
 scenario("diag_reused_last_seat",true,7,1100900,1200,10000000,350,out);
 scenario("diag_micros_wrap",true,3,0x100000000ULL-900,1800,0x100000100ULL,350,out);
 scenario("diag_same_frequency_control",true,3,1100900,0,10000000,350,out);
 failed_latest(out);
 std::cout<<"PASS observed clock behavior, "<<assertions<<" total checks\n";
 }catch(const std::exception& e){std::cerr<<"FAIL "<<e.what()<<'\n';return 1;}}
