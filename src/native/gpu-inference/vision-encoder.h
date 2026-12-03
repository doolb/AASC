#pragma once
#include <functional>
#include <MNN/expr/Module.hpp>
#include <MNN/expr/ExecutorScope.hpp>
#include <string>
#include <vector>

namespace aasc_gpu {
struct ImageFeatures { int height = 0, width = 0; std::vector<float> embedding, deepstack; };
class VisionEncoder {
public:
#ifdef AASC_GPU_TEST_REFERENCE
    std::function<void(const std::string&, const std::vector<float>&)> diagnostic;
#endif
    void load(const std::string& directory, bool reference = false);
    ImageFeatures encode(const std::string& file);
    std::vector<float> angles(const std::vector<int>& positions, int count);
private:
    std::shared_ptr<MNN::Express::Executor> executor_;
    std::shared_ptr<MNN::Express::Executor::RuntimeManager> gpu_, host_;
    std::shared_ptr<MNN::Express::Module> vision_, positions_;
    int gpuHeavy_ = 0, cpuHeavy_ = 0;
    std::string directory_;
    bool reference_ = false;
};
}
