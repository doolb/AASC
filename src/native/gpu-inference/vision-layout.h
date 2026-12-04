#pragma once
#include <algorithm>
#include <cmath>
#include <limits>
#include <stdexcept>

namespace aasc_gpu {
struct VisionGrid { int width; int height; };

// 图片在 mRoPE 中占据最长网格边对应的位置，而非视觉 token 总数。
inline int advanceVisionPosition(int start, const VisionGrid& grid) {
    return start + std::max(grid.height, grid.width);
}

// 限制视觉 token 和单边长度，在有限网格内兼顾原始宽高比例与图像细节。
inline VisionGrid chooseVisionGrid(int width, int height) {
    if (width <= 0 || height <= 0) throw std::runtime_error("图片尺寸无效");
    constexpr int maxTokens = 169, maxEdge = 48;
    const double ratio = static_cast<double>(width) / height;
    double bestScore = std::numeric_limits<double>::infinity();
    VisionGrid best{1, 1};
    for (int h = 1; h <= maxEdge; ++h) {
        for (int w = 1; w <= maxEdge && w * h <= maxTokens; ++w) {
            const double error = std::abs(std::log((static_cast<double>(w) / h) / ratio));
            const double unused = 1.0 - static_cast<double>(w * h) / maxTokens;
            const double score = error + 0.2 * unused;
            if (score < bestScore) { bestScore = score; best = {w, h}; }
        }
    }
    return best;
}
}
