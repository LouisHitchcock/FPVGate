#pragma once
#include <cstddef>
#include <cstdint>
#include <stdexcept>
class File {
public:
 explicit operator bool() const{return false;}
 void close(){}
 bool seek(uint32_t){throw std::runtime_error("Unexpected file seek in wire-only test");}
 size_t read(uint8_t*,size_t){throw std::runtime_error("Unexpected file read in wire-only test");}
 size_t size() const{return 0;}
};
