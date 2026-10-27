#pragma once
#include <algorithm>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <deque>
#include <string>
#include <vector>
extern uint64_t g_nowUs;
inline uint32_t micros(){return static_cast<uint32_t>(g_nowUs);}
inline uint32_t millis(){return static_cast<uint32_t>(g_nowUs/1000);}
inline size_t strlcpy(char* out,const char* in,size_t n){size_t len=std::strlen(in);if(n){size_t k=std::min(len,n-1);std::memcpy(out,in,k);out[k]=0;}return len;}
constexpr int SERIAL_8N1=0;
class HardwareSerial {
public:
 std::deque<uint8_t> rx; std::vector<uint8_t> tx; size_t rxCapacity=0; uint32_t baud=0;
 void setRxBufferSize(size_t n){rxCapacity=n;}
 void begin(uint32_t b,int,int8_t,int8_t){baud=b;}
 int available() const{return static_cast<int>(rx.size());}
 size_t read(uint8_t* out,size_t n){n=std::min(n,rx.size());for(size_t i=0;i<n;++i){out[i]=rx.front();rx.pop_front();}return n;}
 size_t write(const uint8_t* p,size_t n){tx.insert(tx.end(),p,p+n);return n;}
 void print(const char* p){write(reinterpret_cast<const uint8_t*>(p),std::strlen(p));}
 void print(char c){tx.push_back(static_cast<uint8_t>(c));}
 void inject(const std::vector<uint8_t>& p){rx.insert(rx.end(),p.begin(),p.end());}
 std::string sent() const{return std::string(tx.begin(),tx.end());}
};
using std::min;

struct portMUX_TYPE {};
#define portMUX_INITIALIZER_UNLOCKED {}
#define portENTER_CRITICAL(mux) ((void)(mux))
#define portEXIT_CRITICAL(mux) ((void)(mux))
