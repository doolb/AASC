#pragma once
#include <MNN/expr/Module.hpp>
#include <memory>
#include <string>
namespace aasc_gpu {
MNN::Express::Module* loadVisionWithExplicitAttention(const std::string& file,
    std::shared_ptr<MNN::Express::Executor::RuntimeManager> runtime, const MNN::Express::Module::Config& config);
}
