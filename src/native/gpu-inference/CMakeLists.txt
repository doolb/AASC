cmake_minimum_required(VERSION 3.22)
project(aasc_gpu_inference LANGUAGES CXX)
set(CMAKE_CXX_STANDARD 17)
get_filename_component(AASC_ROOT "${CMAKE_CURRENT_LIST_DIR}/../../.." ABSOLUTE)
set(VOICE_SOURCE "${AASC_ROOT}/3rd/tts-server/android-asr/vk_onnx")
set(GPU_GENERATED "${CMAKE_CURRENT_BINARY_DIR}/generated" CACHE PATH "Validated embedded shaders")
if(WIN32)
    include(windows-llm.cmake)
    return()
endif()
set(VOICE_SOURCES
    "${VOICE_SOURCE}/onnx_loader.cpp" "${VOICE_SOURCE}/fbank.cpp"
    "${VOICE_SOURCE}/vk_runtime.cpp" "${VOICE_SOURCE}/vk_gfx_runtime.cpp" "${VOICE_SOURCE}/gles_runtime.cpp"
    "${VOICE_SOURCE}/vp_onnx_loader.cpp" "${VOICE_SOURCE}/vp_vk_runtime.cpp" "${VOICE_SOURCE}/vp_gles_runtime.cpp")
add_library(aasc_gpu_audio STATIC audio-runtime.cpp mrt-device.cpp voiceprint-mrt.cpp ${VOICE_SOURCES})
set_target_properties(aasc_gpu_audio PROPERTIES POSITION_INDEPENDENT_CODE ON)
target_include_directories(aasc_gpu_audio PUBLIC "${VOICE_SOURCE}" "${CMAKE_CURRENT_LIST_DIR}" "${GPU_GENERATED}")
target_compile_definitions(aasc_gpu_audio PUBLIC ENABLE_GLES=1)
target_compile_options(aasc_gpu_audio PRIVATE -O3)
if(ANDROID)
    target_link_libraries(aasc_gpu_audio PUBLIC vulkan EGL GLESv3 log)
    add_library(aasc_gpu_jni SHARED android-jni.cpp
        "${VOICE_SOURCE}/vision_onnx_loader.cpp" "${VOICE_SOURCE}/vision_vk_runtime.cpp")
    target_link_libraries(aasc_gpu_jni PRIVATE aasc_gpu_audio)
    target_compile_options(aasc_gpu_jni PRIVATE -O3)
    target_link_options(aasc_gpu_jni PRIVATE "-Wl,-z,max-page-size=16384")
else()
    target_link_libraries(aasc_gpu_audio PUBLIC vulkan EGL GLESv2 pthread)
    add_executable(aasc-audio-worker audio-worker.cpp)
    target_link_libraries(aasc-audio-worker PRIVATE aasc_gpu_audio)
    set_target_properties(aasc-audio-worker PROPERTIES RUNTIME_OUTPUT_DIRECTORY "${CMAKE_BINARY_DIR}/bin")
    # 独立自研 ONNX-Vulkan / OpenGL ES MRT4-FP16 视觉 Worker（零 MNN / 零 ONNXRuntime 依赖）
    set(VISION_HEADER_VENDOR "${AASC_ROOT}/3rd/android-mnnllm-prebuilt/d407447ed56c4121a11ccbd266dc184ca1ead0c2")
    add_executable(aasc-vision-worker vision-worker.cpp
        "${VOICE_SOURCE}/vision_onnx_loader.cpp" "${VOICE_SOURCE}/vision_vk_runtime.cpp" "${VOICE_SOURCE}/vision_gles_runtime.cpp")
    target_compile_definitions(aasc-vision-worker PRIVATE ENABLE_GLES=1)
    target_include_directories(aasc-vision-worker PRIVATE "${VOICE_SOURCE}" "${GPU_GENERATED}"
        "${VISION_HEADER_VENDOR}/3rd_party/imageHelper"
        "${VISION_HEADER_VENDOR}/apps/Android/MnnLlmChat/app/src/main/cpp/third_party")
    target_link_libraries(aasc-vision-worker PRIVATE vulkan EGL GLESv2 ${CMAKE_DL_LIBS} pthread)
    target_compile_options(aasc-vision-worker PRIVATE -O3)
    set_target_properties(aasc-vision-worker PROPERTIES RUNTIME_OUTPUT_DIRECTORY "${CMAKE_BINARY_DIR}/bin")
    set(MNN_DESKTOP_LIBRARY "" CACHE FILEPATH "Pinned MNN Vulkan multimodal library")
    if(MNN_DESKTOP_LIBRARY)
        set(MNN_SOURCE "${AASC_ROOT}/build/third_party/MNN")
        set(QWEN_SOURCE "${AASC_ROOT}/3rd/mnn-llm-test/vk_llm")
        add_executable(aasc-llm-worker llm-worker.cpp vision-encoder.cpp vision-attention.cpp
            "${QWEN_SOURCE}/qwen35_loader.cpp" "${QWEN_SOURCE}/qwen35_vk.cpp"
            "${QWEN_SOURCE}/qwen35_vit_loader.cpp" "${QWEN_SOURCE}/qwen35_vit_vk.cpp"
            "${MNN_SOURCE}/transformers/llm/engine/src/tokenizer/tokenizer.cpp"
            "${MNN_SOURCE}/transformers/llm/engine/src/tokenizer/unicode.cpp"
            "${MNN_SOURCE}/transformers/llm/engine/src/tokenizer/unicode_data.cpp")
        target_compile_definitions(aasc-llm-worker PRIVATE LLM_USE_JINJA=1)
        target_include_directories(aasc-llm-worker PRIVATE "${MNN_SOURCE}/include" "${MNN_SOURCE}/source"
            "${MNN_SOURCE}/transformers/llm/engine/include" "${MNN_SOURCE}/3rd_party/flatbuffers/include" "${MNN_SOURCE}/schema/current"
            "${MNN_SOURCE}/transformers/llm/engine/src" "${MNN_SOURCE}/tools/cv/include" "${MNN_SOURCE}/3rd_party" "${QWEN_SOURCE}")
        target_link_libraries(aasc-llm-worker PRIVATE aasc_gpu_audio "${MNN_DESKTOP_LIBRARY}" ${CMAKE_DL_LIBS})
        set_target_properties(aasc-llm-worker PROPERTIES RUNTIME_OUTPUT_DIRECTORY "${CMAKE_BINARY_DIR}/bin" BUILD_RPATH "$ORIGIN/../lib")
        add_executable(aasc-vision-verify vision-verify.cpp vision-encoder.cpp vision-attention.cpp
            "${QWEN_SOURCE}/qwen35_vit_loader.cpp" "${QWEN_SOURCE}/qwen35_vit_vk.cpp")
        target_compile_definitions(aasc-vision-verify PRIVATE AASC_GPU_TEST_REFERENCE=1)
        target_include_directories(aasc-vision-verify PRIVATE "${MNN_SOURCE}/include" "${MNN_SOURCE}/source"
            "${MNN_SOURCE}/tools/cv/include" "${MNN_SOURCE}/schema/current" "${MNN_SOURCE}/3rd_party/flatbuffers/include" "${QWEN_SOURCE}")
        target_link_libraries(aasc-vision-verify PRIVATE aasc_gpu_audio "${MNN_DESKTOP_LIBRARY}" ${CMAKE_DL_LIBS})
        set_target_properties(aasc-vision-verify PROPERTIES RUNTIME_OUTPUT_DIRECTORY "${CMAKE_BINARY_DIR}/bin")
    endif()
endif()
