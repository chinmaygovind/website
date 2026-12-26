#pragma once
#include <atomic>
#include <chrono>
#include <ctime>
#include <thread>
#include <sys/stat.h>

// The machine is shared: touch /tmp/pf.pause to make every long job here sleep,
// remove it to let them go on. A file older than 20 minutes is taken as forgotten. (SIGSTOP/SIGCONT work too.)
inline bool pause_requested(const char* path = "/tmp/pf.pause") { struct stat st; return stat(path, &st) == 0 && time(nullptr) - st.st_mtime < 1200; }

inline void yield_if_asked() {         // call from inside a long loop; costs a clock read
    static std::atomic<long> last{0};
    long now = std::chrono::duration_cast<std::chrono::seconds>(std::chrono::steady_clock::now().time_since_epoch()).count();
    if (now - last < 2) return;
    while (pause_requested()) std::this_thread::sleep_for(std::chrono::seconds(1));
    last = now;
}
