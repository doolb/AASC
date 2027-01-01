#pragma once
#include <functional>
#include <memory>
#ifndef _WIN32
#include <MNN/expr/Module.hpp>
#include <MNN/expr/ExecutorScope.hpp>
#endif
#include <string>
#include <vector>

struct Qwen35VitModel;
class Qwen35VitVkRuntime;

namespace aasc_gpu {
struct ImageFeatures { int height = 0, width = 0; std::vector<float> embedding, deepstack; };
class VisionEncoder {
public:
    VisionEncoder();
    ~VisionEncoder();
#ifdef AASC_GPU_TEST_REFERENCE
    std::function<void(const std::string&, const std::vector<float>&)> diagnostic;
#endif
    void load(const std::string& directory, bool reference = false);
    ImageFeatures encode(const std::string& file);
    std::vector<float> angles(const std::vector<int>& positions, int count);
private:
#ifdef _WIN32
    float frequency_[32]{};
    int gather_[32]{};
#else
    std::shared_ptr<MNN::Express::Executor> executor_;
    std::shared_ptr<MNN::Express::Executor::RuntimeManager> gpu_, host_;
    std::shared_ptr<MNN::Express::Module> vision_, positions_;
#endif
    std::unique_ptr<Qwen35VitModel> vitModel_;
    std::unique_ptr<Qwen35VitVkRuntime> vitVk_;
    int gpuHeavy_ = 0, cpuHeavy_ = 0;
    std::string directory_;
    bool reference_ = false;
};
}
