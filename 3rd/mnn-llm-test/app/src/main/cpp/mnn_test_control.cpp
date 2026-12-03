#include <jni.h>
#include "ThreadPool.hpp"
#include <sched.h>
#include <unistd.h>
#include <sstream>
#include <vector>
#include <cstdint>

// 固定revision的公开符号。调用方保证本进程唯一LLM会话已经释放，不能在推理中清池。
extern "C" JNIEXPORT void JNICALL
Java_com_aasc_mnntest_NativePoolControl_reset(JNIEnv*, jobject) {
    MNN::ThreadPool::destroy();
}

// 固定模型使用normal CPU模式，MNN将该线程池缓存于mask0。
// 在原池上执行短任务，直接取得实际参与计算的线程，避免按comm误认Android辅助线程。
extern "C" JNIEXPORT jstring JNICALL
Java_com_aasc_mnntest_NativePoolControl_workerStatus(JNIEnv* env, jobject, jint requested,
                                                  jlong mask, jboolean bind) {
    MNN::ThreadPool* pool = nullptr;
    const int count = MNN::ThreadPool::init(requested, 0, pool);
    const int index = pool->acquireWorkIndex();
    if (index < 0) {
        env->ThrowNew(env->FindClass("java/lang/IllegalStateException"), "MNN线程池仍被占用");
        return nullptr;
    }
    std::vector<std::string> rows(count);
    MNN::ThreadPool::TASK task = std::make_pair([&](int worker) {
        cpu_set_t selected;
        CPU_ZERO(&selected);
        for (int cpu = 0; cpu < 63; ++cpu) if ((static_cast<uint64_t>(mask) >> cpu) & 1) CPU_SET(cpu, &selected);
        const bool applied = !bind || sched_setaffinity(0, sizeof(selected), &selected) == 0;
        cpu_set_t actual;
        CPU_ZERO(&actual);
        const bool read = sched_getaffinity(0, sizeof(actual), &actual) == 0;
        std::ostringstream row;
        row << "{\"tid\":" << gettid() << ",\"ok\":" << (applied && read ? "true" : "false") << ",\"cpus\":[";
        bool first = true;
        for (int cpu = 0; cpu < CPU_SETSIZE; ++cpu) if (CPU_ISSET(cpu, &actual)) {
            if (!first) row << ',';
            row << cpu;
            first = false;
        }
        row << "]}";
        rows[worker] = row.str();
    }, count);
    pool->active();
    pool->enqueue(&task, index);
    pool->deactive();
    pool->releaseWorkIndex(index);
    std::ostringstream json;
    json << "{\"threadCount\":" << count << ",\"workers\":[";
    for (int i = 0; i < count; ++i) { if (i) json << ','; json << rows[i]; }
    json << "]}";
    return env->NewStringUTF(json.str().c_str());
}
