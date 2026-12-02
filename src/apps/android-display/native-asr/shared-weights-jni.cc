// 只报告共享模型资源，不暴露文件路径或 native 指针；与 Sherpa JNI 链接在同一个库中。
#include <jni.h>
#include "shared-sensevoice-weights.h"

extern "C" JNIEXPORT jstring JNICALL
Java_com_aasc_display_AsrSharedWeights_nativeSnapshot(JNIEnv* environment, jobject) {
  try {
    return environment->NewStringUTF(aasc_asr_shared::SnapshotJson().c_str());
  } catch (const std::exception&) {
    return environment->NewStringUTF("{\"available\":false}");
  }
}
