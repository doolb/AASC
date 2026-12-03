#pragma once
#include "vp_onnx_loader.h"
#include <memory>
#include <string>

namespace aasc_gpu {
class VoiceprintMrt {
public:
    VoiceprintMrt(); ~VoiceprintMrt();
    bool load(const Eres2NetModel&, bool smooth);
    bool run(const float*, int frames, std::vector<float>&);
    std::string device() const;
private:
    struct Impl; std::unique_ptr<Impl> impl_;
};
}
