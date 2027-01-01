// Host Arduino stand-in shared by the timing and race-control simulations.
#pragma once
#include <cstdint>
#include <cstring>
#include <string>
#include <cstdlib>

inline long random(long minimum, long maximum) {
    return maximum > minimum ? minimum + std::rand() % (maximum - minimum) : minimum;
}

extern uint64_t g_nowUs;
inline int64_t esp_timer_get_time() { return (int64_t)g_nowUs; }
inline uint32_t micros() { return (uint32_t)g_nowUs; }
inline uint32_t millis() { return (uint32_t)(g_nowUs / 1000); }
class String : public std::string {
public:
    using std::string::string;
    String() = default;
    String(const std::string& s) : std::string(s) {}
    explicit String(int n) : std::string(std::to_string(n)) {}
    bool endsWith(const char* suffix) const {
        const size_t len = std::strlen(suffix);
        return size() >= len && compare(size() - len, len, suffix) == 0;
    }
    bool startsWith(const char* prefix) const { return find(prefix) == 0; }
    String substring(size_t start, size_t end = std::string::npos) const { return substr(start, end - start); }
    bool reserve(size_t n) { std::string::reserve(n); return true; }
};
inline void vTaskDelay(unsigned) {}
#define pdMS_TO_TICKS(n) (n)
struct portMUX_TYPE {};
#define portMUX_INITIALIZER_UNLOCKED {}
#define portENTER_CRITICAL(mux) ((void)(mux))
#define portEXIT_CRITICAL(mux) ((void)(mux))
