# Windows 只需要 Qwen 计算着色器与分词器，不引入 Linux 的 EGL、音频和共享库。
set(MNN_SOURCE "${AASC_ROOT}/build/third_party/MNN")
set(QWEN_SOURCE "${AASC_ROOT}/3rd/mnn-llm-test/vk_llm")
set(TOKENIZER "${MNN_SOURCE}/transformers/llm/engine/src/tokenizer")
add_executable(aasc-llm-worker llm-worker.cpp vision-windows.cpp
    "${QWEN_SOURCE}/qwen35_loader.cpp" "${QWEN_SOURCE}/qwen35_vk.cpp"
    "${QWEN_SOURCE}/qwen35_vit_loader.cpp" "${QWEN_SOURCE}/qwen35_vit_vk.cpp"
    "${TOKENIZER}/tokenizer.cpp" "${TOKENIZER}/unicode.cpp" "${TOKENIZER}/unicode_data.cpp"
    "${MNN_SOURCE}/source/core/AutoTime.cpp")
target_compile_definitions(aasc-llm-worker PRIVATE LLM_USE_JINJA=1 NOMINMAX WIN32_LEAN_AND_MEAN)
target_include_directories(aasc-llm-worker PRIVATE "${GPU_GENERATED}" "${QWEN_SOURCE}"
    "${MNN_SOURCE}/include" "${MNN_SOURCE}/source" "${MNN_SOURCE}/schema/current"
    "${MNN_SOURCE}/3rd_party/flatbuffers/include" "${MNN_SOURCE}/transformers/llm/engine/src"
    "${MNN_SOURCE}/3rd_party" "${AASC_ROOT}/3rd/android-mnnllm-prebuilt/${MNN_REVISION}/apps/Android/MnnLlmChat/app/src/main/cpp/third_party")
if(CMAKE_CROSSCOMPILING)
    # 交叉构建仅使用宿主 Vulkan 头文件，导入表指向 Windows 驱动提供的 vulkan-1.dll。
    find_path(VULKAN_HEADERS vulkan/vulkan.h REQUIRED NO_CMAKE_FIND_ROOT_PATH)
    file(COPY "${VULKAN_HEADERS}/vulkan" "${VULKAN_HEADERS}/vk_video" DESTINATION "${GPU_GENERATED}")
    file(WRITE "${GPU_GENERATED}/vulkan.def" "LIBRARY vulkan-1.dll\nEXPORTS\n")
    foreach(source qwen35_vk.cpp qwen35_vit_vk.cpp qwen-device.h)
        file(READ "${QWEN_SOURCE}/${source}" content)
        string(REGEX MATCHALL "vk[A-Z][A-Za-z0-9]+[(]" calls "${content}")
        foreach(call IN LISTS calls)
            string(REPLACE "(" "" symbol "${call}")
            list(APPEND symbols "${symbol}")
        endforeach()
    endforeach()
    list(REMOVE_DUPLICATES symbols)
    list(JOIN symbols "\n" imports)
    file(APPEND "${GPU_GENERATED}/vulkan.def" "${imports}\n")
    execute_process(COMMAND "${CMAKE_DLLTOOL}" -d "${GPU_GENERATED}/vulkan.def" -l "${GPU_GENERATED}/libvulkan.a" COMMAND_ERROR_IS_FATAL ANY)
    target_link_libraries(aasc-llm-worker PRIVATE "${GPU_GENERATED}/libvulkan.a")
else()
    find_package(Vulkan REQUIRED)
    target_link_libraries(aasc-llm-worker PRIVATE Vulkan::Vulkan)
endif()
target_link_libraries(aasc-llm-worker PRIVATE windowscodecs ole32 uuid)
if(MINGW)
    target_link_options(aasc-llm-worker PRIVATE -static -s)
    target_compile_options(aasc-llm-worker PRIVATE -O2 -Wa,-mbig-obj)
endif()
set_target_properties(aasc-llm-worker PROPERTIES RUNTIME_OUTPUT_DIRECTORY "${CMAKE_BINARY_DIR}/bin")
