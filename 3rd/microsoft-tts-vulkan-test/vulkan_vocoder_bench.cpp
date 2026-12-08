// 独立离线原型：主机只解释布局和形状，所有浮点网络层均通过 Vulkan 计算。
// 不链接 ORT、不调用生产声码器，也不读取任何授权配置。
#include <vulkan/vulkan.h>
#include <nlohmann/json.hpp>
#include <algorithm>
#include <array>
#include <chrono>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <functional>
#include <iostream>
#include <limits>
#include <map>
#include <memory>
#include <numeric>
#include <set>
#include <stdexcept>
#include <string>
#include <vector>

using Json = nlohmann::json;
using Shape = std::vector<int64_t>;
namespace fs = std::filesystem;
static void require(bool ok, const std::string& message) { if (!ok) throw std::runtime_error(message); }
static void check(VkResult result, const char* action) {
    require(result == VK_SUCCESS, std::string(action) + ": VkResult=" + std::to_string(result));
}
static int checkedInt(int64_t v) {
    require(v >= 0 && v <= std::numeric_limits<int>::max(), "张量尺寸或偏移超出 int32 范围");
    return static_cast<int>(v);
}
static int count(const Shape& shape) {
    int64_t result = 1;
    for (auto n : shape) { require(n > 0 && result <= std::numeric_limits<int>::max() / n, "非法张量尺寸"); result *= n; }
    return checkedInt(result);
}
template <class T> static std::vector<T> readBinary(const fs::path& path) {
    std::ifstream stream(path, std::ios::binary | std::ios::ate);
    require(stream.good(), "无法读取 " + path.string());
    auto bytes = stream.tellg();
    require(bytes >= 0 && static_cast<size_t>(bytes) % sizeof(T) == 0, "二进制长度错误 " + path.string());
    std::vector<T> data(static_cast<size_t>(bytes) / sizeof(T));
    stream.seekg(0);
    if (!data.empty()) stream.read(reinterpret_cast<char*>(data.data()), bytes);
    require(stream.good(), "二进制读取不完整 " + path.string());
    return data;
}
static Json readJson(const fs::path& path) {
    std::ifstream stream(path); require(stream.good(), "无法读取 " + path.string());
    Json value; stream >> value; return value;
}
static int floatBits(float value) { int result; std::memcpy(&result, &value, 4); return result; }

// 采用 IEEE round-to-nearest-even 的半精度权重压缩；激活和累加仍使用 FP32。
// 只依赖 Vulkan 1.1 的 pack/unpack 语义，Intel HD 610 不需要 shaderFloat16 扩展。
static uint16_t halfBits(float value) {
    uint32_t bits; std::memcpy(&bits, &value, 4);
    uint32_t sign = (bits >> 16) & 0x8000U, mantissa = bits & 0x7fffffU;
    int exponent = static_cast<int>((bits >> 23) & 255U) - 127 + 15;
    if (((bits >> 23) & 255U) == 255U) return static_cast<uint16_t>(sign | 0x7c00U | (mantissa ? 0x200U : 0));
    if (exponent >= 31) return static_cast<uint16_t>(sign | 0x7c00U);
    if (exponent < -10) return static_cast<uint16_t>(sign);
    if (exponent <= 0) {
        mantissa |= 0x800000U;
        unsigned shift = static_cast<unsigned>(14 - exponent);
        uint32_t rounded = (mantissa + ((1U << (shift - 1)) - 1U) + ((mantissa >> shift) & 1U)) >> shift;
        return static_cast<uint16_t>(sign | rounded);
    }
    uint32_t rounded = mantissa + 0xfffU + ((mantissa >> 13) & 1U);
    if (rounded & 0x800000U) { rounded = 0; ++exponent; }
    return static_cast<uint16_t>(sign | (static_cast<uint32_t>(exponent) << 10) | (rounded >> 13));
}

struct Pool {
    struct Block { int offset, size; };
    int high = 0;
    std::map<int, int> free;
    std::shared_ptr<Block> allocate(int size) {
        size = checkedInt((static_cast<int64_t>(size) + 63) / 64 * 64);
        auto best = free.end();
        for (auto it = free.begin(); it != free.end(); ++it)
            if (it->second >= size && (best == free.end() || it->second < best->second)) best = it;
        int offset = high;
        if (best == free.end()) high = checkedInt(static_cast<int64_t>(high) + size);
        else {
            offset = best->first; int rest = best->second - size; free.erase(best);
            if (rest) free[offset + size] = rest;
        }
        return {new Block{offset, size}, [this](Block* b) { release(b->offset, b->size); delete b; }};
    }
    void release(int offset, int size) {
        auto next = free.lower_bound(offset);
        if (next != free.end() && offset + size == next->first) { size += next->second; free.erase(next); }
        next = free.lower_bound(offset);
        if (next != free.begin()) {
            auto previous = std::prev(next);
            if (previous->first + previous->second == offset) { offset = previous->first; size += previous->second; free.erase(previous); }
        }
        free[offset] = size;
    }
};
struct Tensor {
    Shape shape;
    Shape integers;
    std::shared_ptr<Pool::Block> block;
    int offset() const { require(static_cast<bool>(block), "整数形状张量不可作为 GPU 浮点输入"); return block->offset; }
};
struct Dispatch {
    std::string shader;
    std::array<int, 32> p{};
    uint32_t x = 1, y = 1;
};

struct Graph {
    // Pool 必须最先构造、最后析构，确保别名释放时分配器仍有效。
    Pool pool;
    std::map<std::string, Tensor> tensors;
    std::vector<Dispatch> dispatches;
    std::vector<std::pair<int, std::vector<float>>> uploads;
    Json plan;
    bool fp16;
    int frames, melOffset = 0, waveOffset = 0, sampleCount = 0;
    std::map<std::string, int> lastUse;
    std::set<std::string> weightNames;

    Tensor makeFloat(Shape shape) { Tensor t; t.shape = std::move(shape); t.block = pool.allocate(count(t.shape)); return t; }
    Tensor makeInt(Shape shape, Shape data) { Tensor t; t.shape = std::move(shape); t.integers = std::move(data); return t; }
    Tensor& input(const Json& n, size_t i = 0) { return tensors.at(n.at("inputs").at(i).get<std::string>()); }
    void output(const Json& n, Tensor value, size_t i = 0) { tensors[n.at("outputs").at(i).get<std::string>()] = std::move(value); }
    static int axis(int64_t a, size_t rank) { if (a < 0) a += static_cast<int64_t>(rank); require(a >= 0 && a < static_cast<int64_t>(rank), "无效 axis"); return static_cast<int>(a); }
    void emit(Dispatch d) { dispatches.push_back(std::move(d)); }
    static void elementGrid(Dispatch& d) {
        uint32_t groups = static_cast<uint32_t>((d.p[2] + 63) / 64);
        d.x = std::min(groups, uint32_t{65535}); d.y = (groups + d.x - 1) / d.x;
    }
    Dispatch element(int op, const Tensor& out, const Tensor& a) {
        Dispatch d; d.shader = "element"; d.p[0] = op; d.p[1] = out.offset(); d.p[2] = count(out.shape);
        d.p[3] = a.offset(); elementGrid(d); return d;
    }
    static void dimensions(Dispatch& d, const Shape& shape) {
        require(shape.size() <= 4, "只支持最多四维张量");
        std::fill(d.p.begin() + 6, d.p.begin() + 10, 1);
        for (size_t i = 0; i < shape.size(); ++i) d.p[10 - shape.size() + i] = checkedInt(shape[i]);
    }
    static void broadcastStrides(Dispatch& d, const Shape& shape, int base) {
        int stride = 1;
        for (int i = static_cast<int>(shape.size()) - 1; i >= 0; --i) {
            d.p[base + 4 - static_cast<int>(shape.size()) + i] = shape[i] == 1 ? 0 : stride;
            stride = checkedInt(static_cast<int64_t>(stride) * shape[i]);
        }
    }
    void unary(const Json& n, int op) {
        const auto& a = input(n); auto out = makeFloat(a.shape); auto d = element(op, out, a);
        if (op == 9) d.p[5] = floatBits(n["attrs"].value("alpha", .01f));
        emit(d); output(n, std::move(out));
    }
    void binary(const Json& n, int op) {
        const auto& a = input(n); const auto& b = input(n, 1);
        size_t rank = std::max(a.shape.size(), b.shape.size()); Shape shape(rank, 1);
        for (size_t j = 0; j < rank; ++j) {
            auto x = j < a.shape.size() ? a.shape[a.shape.size() - 1 - j] : 1;
            auto y = j < b.shape.size() ? b.shape[b.shape.size() - 1 - j] : 1;
            require(x == y || x == 1 || y == 1, "广播维度不兼容"); shape[rank - 1 - j] = std::max(x, y);
        }
        auto out = makeFloat(shape); auto d = element(op, out, a); d.p[4] = b.offset();
        dimensions(d, shape); broadcastStrides(d, a.shape, 10); broadcastStrides(d, b.shape, 14);
        emit(d); output(n, std::move(out));
    }
    void squeeze(const Json& n, bool unsqueeze) {
        Tensor out = input(n); Shape axes = n["attrs"].at("axes").get<Shape>();
        size_t rank = out.shape.size() + (unsqueeze ? axes.size() : 0);
        for (auto& a : axes) a = axis(a, rank);
        std::sort(axes.begin(), axes.end());
        if (unsqueeze) for (auto a : axes) out.shape.insert(out.shape.begin() + a, 1);
        else for (auto it = axes.rbegin(); it != axes.rend(); ++it) {
            require(out.shape[*it] == 1, "Squeeze 非单例维度"); out.shape.erase(out.shape.begin() + *it);
        }
        output(n, std::move(out));
    }
    void reshape(const Json& n) {
        Tensor out = input(n); Shape shape = input(n, 1).integers;
        int64_t known = 1; int unknown = -1;
        for (size_t i = 0; i < shape.size(); ++i) {
            if (shape[i] == 0) shape[i] = out.shape.at(i);
            if (shape[i] == -1) { require(unknown == -1, "重复的 Reshape 推断维度"); unknown = static_cast<int>(i); }
            else { require(shape[i] > 0, "无效 Reshape 尺寸"); known *= shape[i]; }
        }
        if (unknown >= 0) { require(count(out.shape) % known == 0, "Reshape 无法整除"); shape[unknown] = count(out.shape) / known; }
        require(count(shape) == count(out.shape), "Reshape 元素数不一致"); out.shape = shape; output(n, std::move(out));
    }
    void transpose(const Json& n) {
        const auto& a = input(n); auto perm = n["attrs"].at("perm").get<Shape>();
        Shape shape(perm.size()), strides(a.shape.size()); int stride = 1;
        for (int j = static_cast<int>(a.shape.size()) - 1; j >= 0; --j) { strides[j] = stride; stride = checkedInt(static_cast<int64_t>(stride) * a.shape[j]); }
        for (size_t j = 0; j < perm.size(); ++j) shape[j] = a.shape.at(perm[j]);
        auto out = makeFloat(shape); auto d = element(5, out, a); dimensions(d, shape);
        for (size_t j = 0; j < perm.size(); ++j) d.p[14 - perm.size() + j] = checkedInt(strides[perm[j]]);
        emit(d); output(n, std::move(out));
    }
    void concat(const Json& n) {
        const auto& first = input(n); int ax = axis(n["attrs"]["axis"].get<int>(), first.shape.size());
        Shape shape = first.shape; shape[ax] = 0;
        for (const auto& name : n["inputs"]) {
            const auto& t = tensors.at(name.get<std::string>());
            require(t.shape.size() == shape.size(), "Concat 维数不一致");
            for (size_t j = 0; j < shape.size(); ++j) if (static_cast<int>(j) != ax) require(t.shape[j] == shape[j], "Concat 尺寸不一致");
            shape[ax] += t.shape[ax];
        }
        if (!first.block) {
            require(ax == 0 && shape.size() == 1, "只支持一维整数形状拼接"); Shape data;
            for (const auto& name : n["inputs"]) { const auto& v = tensors.at(name.get<std::string>()).integers; data.insert(data.end(), v.begin(), v.end()); }
            output(n, makeInt(shape, data)); return;
        }
        auto out = makeFloat(shape); int inner = 1, position = 0;
        for (size_t j = static_cast<size_t>(ax) + 1; j < shape.size(); ++j) inner *= checkedInt(shape[j]);
        for (const auto& name : n["inputs"]) {
            const auto& a = tensors.at(name.get<std::string>()); auto d = element(7, out, a);
            d.p[2] = count(a.shape); elementGrid(d);
            d.p[5] = inner; d.p[6] = checkedInt(a.shape[ax]); d.p[7] = checkedInt(shape[ax]); d.p[8] = position;
            emit(d); position += d.p[6];
        }
        output(n, std::move(out));
    }
    void pad(const Json& n) {
        const auto& a = input(n); const auto& pads = input(n, 1).integers;
        require(a.shape.size() == 3 && pads.size() == 6 && pads[0] == 0 && pads[1] == 0 && pads[3] == 0 && pads[4] == 0, "Pad 布局不支持");
        std::string mode = n["attrs"].value("mode", "constant");
        require(pads[2] >= 0 && pads[5] >= 0, "此模型不应出现负填充");
        if (mode == "reflect") require(a.shape[2] > std::max(pads[2], pads[5]), "反射填充超出输入范围");
        Shape shape = a.shape; shape[2] += pads[2] + pads[5]; auto out = makeFloat(shape); auto d = element(6, out, a);
        d.p[5] = std::map<std::string, int>{{"constant", 0}, {"edge", 1}, {"reflect", 2}}.at(mode);
        d.p[6] = checkedInt(a.shape[2]); d.p[7] = checkedInt(shape[2]); d.p[8] = checkedInt(pads[2]);
        if (n["inputs"].size() > 2) {
            const auto& value = input(n, 2);
            auto found = std::find_if(uploads.begin(), uploads.end(), [&](const auto& row) { return row.first == value.offset(); });
            require(found != uploads.end() && found->second.size() == 1, "Pad 常量不存在"); d.p[9] = floatBits(found->second[0]);
        }
        emit(d); output(n, std::move(out));
    }
    void conv(const Json& n, bool transposed) {
        const auto& a = input(n); const auto& w = input(n, 1); const auto& attrs = n["attrs"];
        require(a.shape.size() == 3 && a.shape[0] == 1 && w.shape.size() == 3, "Conv 只接受 N=1 的一维布局");
        int ci = checkedInt(a.shape[1]), ti = checkedInt(a.shape[2]), group = attrs.value("group", 1);
        int co = checkedInt(transposed ? w.shape[1] * group : w.shape[0]);
        int kernel = checkedInt(w.shape[2]), stride = attrs.at("strides")[0], dilation = attrs.at("dilations")[0];
        int left = attrs.at("pads")[0], right = attrs.at("pads")[1];
        int extra = attrs.contains("output_padding") ? attrs["output_padding"][0].get<int>() : 0;
        require(group > 0 && ci % group == 0 && co % group == 0 && ci / group * kernel <= 1024, "Conv 组数或共享卷积核越界");
        require(w.shape[0] == (transposed ? ci : co) && w.shape[1] == (transposed ? co : ci) / group, "Conv 权重维度错误");
        int to = transposed ? (ti - 1) * stride - left - right + dilation * (kernel - 1) + 1 + extra
                            : (ti + left + right - dilation * (kernel - 1) - 1) / stride + 1;
        auto out = makeFloat({1, co, to}); Dispatch d; d.shader = "conv";
        d.p = {out.offset(), a.offset(), w.offset(), 0, ti, to, ci, co, kernel, stride, dilation, left, group, transposed ? 1 : 0, 0};
        if (n["inputs"].size() > 2) { d.p[3] = input(n, 2).offset(); d.p[14] = 1; }
        d.x = static_cast<uint32_t>((to + 63) / 64); d.y = static_cast<uint32_t>(co); emit(d); output(n, std::move(out));
    }
    void matmul(const Json& n) {
        const auto& a = input(n); const auto& b = input(n, 1);
        require(a.shape.size() >= 2 && b.shape.size() == 2 && a.shape.back() == b.shape[0], "MatMul 维度不支持");
        Shape shape = a.shape; shape.at(shape.size() - 1) = b.shape.at(1); auto out = makeFloat(shape); auto d = element(8, out, a);
        d.p[4] = b.offset(); d.p[5] = checkedInt(b.shape[0]); d.p[6] = checkedInt(b.shape[1]); emit(d); output(n, std::move(out));
    }
    void gru(const Json& n) {
        const auto& a = input(n); const auto& w = input(n, 1); const auto& r = input(n, 2); const auto& b = input(n, 3);
        int h = n["attrs"].at("hidden_size"), t = checkedInt(a.shape[0]), width = checkedInt(a.shape[2]);
        require(n["attrs"].value("linear_before_reset", 0) == 1 && a.shape[1] == 1 && h <= 128 && width <= 256, "不支持的 GRU 属性");
        require(w.shape == Shape{1, 3 * h, width} && r.shape == Shape{1, 3 * h, h} && b.shape == Shape{1, 6 * h}, "GRU 权重形状错误");
        auto projected = makeFloat({t, 3 * h}); auto y = makeFloat({t, 1, 1, h}); auto state = makeFloat({1, 1, h});
        Dispatch d; d.shader = "gru_project"; d.p = {projected.offset(), a.offset(), w.offset(), b.offset(), width, h, t};
        d.x = static_cast<uint32_t>((t + 63) / 64); d.y = static_cast<uint32_t>(3 * h); emit(d);
        for (int start = 0; start < t; start += 256) {
            Dispatch step; step.shader = "gru_recur";
            step.p = {projected.offset(), r.offset(), b.offset(), start == 0 ? input(n, 5).offset() : state.offset(),
                      y.offset(), state.offset(), h, start, std::min(start + 256, t)}; emit(step);
        }
        output(n, std::move(y)); output(n, std::move(state), 1);
    }
    Graph(const fs::path& bundle, int frameCount, bool useHalf) : plan(readJson(bundle / "vocoder_plan.json")), fp16(useHalf), frames(frameCount) {
        require(plan.at("version") == 1 && plan.at("topology").size() == 277, "执行计划版本或模型拓扑不匹配");
        for (const auto& n : plan["nodes"]) {
            auto op = n["op"].get<std::string>();
            if (op == "Conv" || op == "ConvTranspose" || op == "MatMul" || op == "GRU") weightNames.insert(n["inputs"][1].get<std::string>());
            if (op == "GRU") weightNames.insert(n["inputs"][2].get<std::string>());
        }
        for (auto it = plan["constants"].begin(); it != plan["constants"].end(); ++it) {
            const auto& meta = it.value(); Shape shape = meta.at("shape").get<Shape>();
            if (meta["dtype"] == "int64") {
                auto values = readBinary<int64_t>(bundle / meta.at("file").get<std::string>());
                require(values.size() == static_cast<size_t>(count(shape)), "整数常量长度错误"); tensors[it.key()] = makeInt(shape, values); continue;
            }
            require(meta["dtype"] == "float32", "不支持的常量类型"); auto values = readBinary<float>(bundle / meta.at("file").get<std::string>());
            require(values.size() == static_cast<size_t>(count(shape)), "浮点常量长度错误");
            Tensor t; t.shape = shape;
            if (fp16 && weightNames.count(it.key())) {
                std::vector<float> packed((values.size() + 1) / 2, 0);
                for (size_t j = 0; j < packed.size(); ++j) {
                    uint32_t bits = halfBits(values[j * 2]);
                    if (j * 2 + 1 < values.size()) bits |= static_cast<uint32_t>(halfBits(values[j * 2 + 1])) << 16;
                    std::memcpy(&packed[j], &bits, 4);
                }
                t.block = pool.allocate(checkedInt(packed.size())); values = std::move(packed);
            } else t.block = pool.allocate(count(shape));
            uploads.emplace_back(t.offset(), std::move(values)); tensors[it.key()] = std::move(t);
        }
        tensors["mel"] = makeFloat({1, 80, frames}); melOffset = tensors["mel"].offset();
        tensors["state1_in"] = makeFloat({1, 128}); tensors["state2_in"] = makeFloat({1, 64});
        tensors["streaming_control"] = makeInt({}, {2});
        int index = 0;
        for (const auto& n : plan["nodes"]) { for (const auto& name : n["inputs"]) lastUse[name.get<std::string>()] = index; ++index; }
        for (auto name : {"wave", "state1_out", "state2_out"}) lastUse[name] = std::numeric_limits<int>::max();
        std::map<std::string, std::function<void(const Json&)>> handlers{
            {"Unsqueeze", [&](const Json& n) { squeeze(n, true); }}, {"Squeeze", [&](const Json& n) { squeeze(n, false); }},
            {"Reshape", [&](const Json& n) { reshape(n); }}, {"Transpose", [&](const Json& n) { transpose(n); }},
            {"Concat", [&](const Json& n) { concat(n); }}, {"Pad", [&](const Json& n) { pad(n); }},
            {"Conv", [&](const Json& n) { conv(n, false); }}, {"ConvTranspose", [&](const Json& n) { conv(n, true); }},
            {"LeakyRelu", [&](const Json& n) { unary(n, 9); }}, {"Abs", [&](const Json& n) { unary(n, 4); }},
            {"Add", [&](const Json& n) { binary(n, 1); }}, {"Mul", [&](const Json& n) { binary(n, 2); }},
            {"Div", [&](const Json& n) { binary(n, 3); }}, {"MatMul", [&](const Json& n) { matmul(n); }},
            {"GRU", [&](const Json& n) { gru(n); }},
            {"Shape", [&](const Json& n) { auto shape = input(n).shape; output(n, makeInt({static_cast<int64_t>(shape.size())}, shape)); }},
            {"Gather", [&](const Json& n) {
                const auto& a = input(n); const auto& b = input(n, 1);
                require(!a.block && a.shape.size() == 1 && n["attrs"].value("axis", 0) == 0, "只支持形状 Gather"); Shape values;
                for (auto j : b.integers) { if (j < 0) j += static_cast<int64_t>(a.integers.size()); values.push_back(a.integers.at(j)); }
                output(n, makeInt(b.shape, values));
            }},
            {"ConstantOfShape", [&](const Json& n) {
                require(n["attrs"]["value"]["data"][0] == 0, "动态 ConstantOfShape 只允许零填充");
                auto out = makeFloat(input(n).integers);
                // 动态零张量的空间可能来自回收池，必须每次运行显式清零。
                Dispatch d; d.shader = "fill"; d.p = {out.offset(), count(out.shape)}; emit(d); output(n, std::move(out));
            }}
        };
        index = 0;
        for (const auto& n : plan["nodes"]) {
            try { handlers.at(n["op"].get<std::string>())(n); }
            catch (const std::exception& e) { throw std::runtime_error(n["name"].get<std::string>() + ": " + e.what()); }
            // 别名通过 shared_ptr 延长底层区间生命周期。记录的命令只保存偏移，
            // 同一录制序列中的缓冲区屏障保证回收区间不会在读取完成前被重写。
            for (auto it = tensors.begin(); it != tensors.end();) {
                auto use = lastUse.find(it->first);
                if (!plan["constants"].contains(it->first) && it->first != "mel" && it->first != "state1_in" && it->first != "state2_in" &&
                    (use == lastUse.end() || use->second <= index)) it = tensors.erase(it);
                else ++it;
            }
            ++index;
        }
        waveOffset = tensors.at("wave").offset(); sampleCount = count(tensors.at("wave").shape);
        require(sampleCount == frames * 300, "输出样本数与模型契约不符");
    }
};

struct Vulkan {
    VkInstance instance = VK_NULL_HANDLE;
    VkPhysicalDevice physical = VK_NULL_HANDLE;
    VkDevice device = VK_NULL_HANDLE;
    VkQueue queue = VK_NULL_HANDLE;
    VkBuffer buffer = VK_NULL_HANDLE;
    VkDeviceMemory memory = VK_NULL_HANDLE;
    VkDescriptorSetLayout setLayout = VK_NULL_HANDLE;
    VkPipelineLayout pipelineLayout = VK_NULL_HANDLE;
    VkDescriptorPool descriptorPool = VK_NULL_HANDLE;
    VkCommandPool commandPool = VK_NULL_HANDLE;
    VkCommandBuffer commands = VK_NULL_HANDLE;
    VkFence fence = VK_NULL_HANDLE;
    std::map<std::string, VkPipeline> pipelines;
    VkPhysicalDeviceProperties properties{};
    void* mapped = nullptr;
    uint32_t family = 0;
    bool coherent = false;
    bool timestamps = false;
    uint32_t timestampBits = 0;
    VkQueryPool queryPool = VK_NULL_HANDLE;
    explicit Vulkan() = default;
    Vulkan(const Vulkan&) = delete;
    Vulkan& operator=(const Vulkan&) = delete;
    ~Vulkan() {
        if (device) {
            vkDeviceWaitIdle(device);
            for (const auto& row : pipelines) vkDestroyPipeline(device, row.second, nullptr);
            if (mapped) vkUnmapMemory(device, memory);
            if (queryPool) vkDestroyQueryPool(device, queryPool, nullptr);
            if (fence) vkDestroyFence(device, fence, nullptr);
            if (commandPool) vkDestroyCommandPool(device, commandPool, nullptr);
            if (descriptorPool) vkDestroyDescriptorPool(device, descriptorPool, nullptr);
            if (pipelineLayout) vkDestroyPipelineLayout(device, pipelineLayout, nullptr);
            if (setLayout) vkDestroyDescriptorSetLayout(device, setLayout, nullptr);
            if (buffer) vkDestroyBuffer(device, buffer, nullptr);
            if (memory) vkFreeMemory(device, memory, nullptr);
            vkDestroyDevice(device, nullptr);
        }
        if (instance) vkDestroyInstance(instance, nullptr);
    }
    void initialize(Graph& graph, const fs::path& bundle, const std::vector<float>& mel, const std::string& filter) {
        VkApplicationInfo app{}; app.sType = VK_STRUCTURE_TYPE_APPLICATION_INFO; app.pApplicationName = "vocoder-vk-bench"; app.apiVersion = VK_API_VERSION_1_1;
        VkInstanceCreateInfo ci{}; ci.sType = VK_STRUCTURE_TYPE_INSTANCE_CREATE_INFO; ci.pApplicationInfo = &app;
        check(vkCreateInstance(&ci, nullptr, &instance), "vkCreateInstance");
        uint32_t devices = 0; auto enumerated = vkEnumeratePhysicalDevices(instance, &devices, nullptr);
        require(enumerated == VK_SUCCESS, "无法枚举 Vulkan 设备 (VkResult=" + std::to_string(enumerated) + ")；请在可访问 /dev/dri 的宿主机执行");
        require(devices > 0, "未发现 Vulkan 设备；请在可访问 /dev/dri 的宿主机执行");
        std::vector<VkPhysicalDevice> list(devices); check(vkEnumeratePhysicalDevices(instance, &devices, list.data()), "enumerate devices");
        int best = -1;
        for (auto candidate : list) {
            VkPhysicalDeviceProperties prop{}; vkGetPhysicalDeviceProperties(candidate, &prop);
            if (prop.apiVersion < VK_API_VERSION_1_1 || std::string(prop.deviceName).find(filter) == std::string::npos) continue;
            uint32_t countFamilies = 0; vkGetPhysicalDeviceQueueFamilyProperties(candidate, &countFamilies, nullptr);
            std::vector<VkQueueFamilyProperties> queues(countFamilies); vkGetPhysicalDeviceQueueFamilyProperties(candidate, &countFamilies, queues.data());
            int score = prop.deviceType == VK_PHYSICAL_DEVICE_TYPE_INTEGRATED_GPU ? 30 : 10;
            if (std::string(prop.deviceName).find("610") != std::string::npos) score += 100;
            for (uint32_t j = 0; j < countFamilies; ++j) if ((queues[j].queueFlags & VK_QUEUE_COMPUTE_BIT) && score > best) {
                physical = candidate; properties = prop; family = j; best = score; timestampBits = queues[j].timestampValidBits;
            }
        }
        require(physical != VK_NULL_HANDLE, "没有符合 --device 条件的 Vulkan 1.1 计算设备");
        require(properties.limits.maxComputeWorkGroupInvocations >= 128 && properties.limits.maxComputeSharedMemorySize >= 4096 && properties.limits.maxPushConstantsSize >= 128, "设备计算能力不足");
        VkDeviceSize bytes = static_cast<VkDeviceSize>(graph.pool.high) * 4;
        require(bytes <= properties.limits.maxStorageBufferRange, "工作缓冲区超过设备 maxStorageBufferRange");
        float priority = 1;
        VkDeviceQueueCreateInfo qi{}; qi.sType = VK_STRUCTURE_TYPE_DEVICE_QUEUE_CREATE_INFO; qi.queueFamilyIndex = family; qi.queueCount = 1; qi.pQueuePriorities = &priority;
        VkDeviceCreateInfo di{}; di.sType = VK_STRUCTURE_TYPE_DEVICE_CREATE_INFO; di.queueCreateInfoCount = 1; di.pQueueCreateInfos = &qi;
        check(vkCreateDevice(physical, &di, nullptr, &device), "vkCreateDevice"); vkGetDeviceQueue(device, family, 0, &queue);
        VkBufferCreateInfo bi{}; bi.sType = VK_STRUCTURE_TYPE_BUFFER_CREATE_INFO; bi.size = bytes;
        bi.usage = VK_BUFFER_USAGE_STORAGE_BUFFER_BIT | VK_BUFFER_USAGE_TRANSFER_DST_BIT; bi.sharingMode = VK_SHARING_MODE_EXCLUSIVE;
        check(vkCreateBuffer(device, &bi, nullptr, &buffer), "vkCreateBuffer");
        VkMemoryRequirements needs{}; vkGetBufferMemoryRequirements(device, buffer, &needs);
        VkPhysicalDeviceMemoryProperties mp{}; vkGetPhysicalDeviceMemoryProperties(physical, &mp); uint32_t type = mp.memoryTypeCount;
        int memoryScore = -1;
        for (uint32_t j = 0; j < mp.memoryTypeCount; ++j) {
            auto flags = mp.memoryTypes[j].propertyFlags;
            if (!(needs.memoryTypeBits & (1U << j)) || !(flags & VK_MEMORY_PROPERTY_HOST_VISIBLE_BIT)) continue;
            int score = ((flags & VK_MEMORY_PROPERTY_HOST_COHERENT_BIT) ? 2 : 0) + ((flags & VK_MEMORY_PROPERTY_DEVICE_LOCAL_BIT) ? 4 : 0);
            if (score > memoryScore) { type = j; memoryScore = score; coherent = flags & VK_MEMORY_PROPERTY_HOST_COHERENT_BIT; }
        }
        require(type < mp.memoryTypeCount, "未发现主机可见 Vulkan 内存");
        VkMemoryAllocateInfo ai{}; ai.sType = VK_STRUCTURE_TYPE_MEMORY_ALLOCATE_INFO; ai.allocationSize = needs.size; ai.memoryTypeIndex = type;
        check(vkAllocateMemory(device, &ai, nullptr, &memory), "vkAllocateMemory"); check(vkBindBufferMemory(device, buffer, memory, 0), "vkBindBufferMemory");
        check(vkMapMemory(device, memory, 0, VK_WHOLE_SIZE, 0, &mapped), "vkMapMemory"); std::memset(mapped, 0, static_cast<size_t>(bytes));
        auto data = static_cast<float*>(mapped);
        for (const auto& row : graph.uploads) std::memcpy(data + row.first, row.second.data(), row.second.size() * 4);
        std::memcpy(data + graph.melOffset, mel.data(), mel.size() * 4); flush(false);
        VkDescriptorSetLayoutBinding binding{}; binding.binding = 0; binding.descriptorType = VK_DESCRIPTOR_TYPE_STORAGE_BUFFER; binding.descriptorCount = 1; binding.stageFlags = VK_SHADER_STAGE_COMPUTE_BIT;
        VkDescriptorSetLayoutCreateInfo sli{}; sli.sType = VK_STRUCTURE_TYPE_DESCRIPTOR_SET_LAYOUT_CREATE_INFO; sli.bindingCount = 1; sli.pBindings = &binding;
        check(vkCreateDescriptorSetLayout(device, &sli, nullptr, &setLayout), "descriptor layout");
        VkPushConstantRange push{}; push.stageFlags = VK_SHADER_STAGE_COMPUTE_BIT; push.size = 128;
        VkPipelineLayoutCreateInfo pli{}; pli.sType = VK_STRUCTURE_TYPE_PIPELINE_LAYOUT_CREATE_INFO; pli.setLayoutCount = 1; pli.pSetLayouts = &setLayout; pli.pushConstantRangeCount = 1; pli.pPushConstantRanges = &push;
        check(vkCreatePipelineLayout(device, &pli, nullptr, &pipelineLayout), "pipeline layout");
        for (const std::string name : {"element", "conv", "gru_project", "gru_recur"}) {
            auto code = readBinary<uint32_t>(bundle / (name + (graph.fp16 ? "_fp16.spv" : ".spv")));
            VkShaderModuleCreateInfo mi{}; mi.sType = VK_STRUCTURE_TYPE_SHADER_MODULE_CREATE_INFO; mi.codeSize = code.size() * 4; mi.pCode = code.data();
            VkShaderModule module = VK_NULL_HANDLE; check(vkCreateShaderModule(device, &mi, nullptr, &module), "shader module");
            VkComputePipelineCreateInfo pi{}; pi.sType = VK_STRUCTURE_TYPE_COMPUTE_PIPELINE_CREATE_INFO; pi.layout = pipelineLayout;
            pi.stage.sType = VK_STRUCTURE_TYPE_PIPELINE_SHADER_STAGE_CREATE_INFO; pi.stage.stage = VK_SHADER_STAGE_COMPUTE_BIT; pi.stage.module = module; pi.stage.pName = "main";
            VkPipeline pipeline = VK_NULL_HANDLE; auto result = vkCreateComputePipelines(device, VK_NULL_HANDLE, 1, &pi, nullptr, &pipeline);
            vkDestroyShaderModule(device, module, nullptr); check(result, "compute pipeline"); pipelines[name] = pipeline;
        }
        VkDescriptorPoolSize size{VK_DESCRIPTOR_TYPE_STORAGE_BUFFER, 1};
        VkDescriptorPoolCreateInfo dpi{}; dpi.sType = VK_STRUCTURE_TYPE_DESCRIPTOR_POOL_CREATE_INFO; dpi.maxSets = 1; dpi.poolSizeCount = 1; dpi.pPoolSizes = &size;
        check(vkCreateDescriptorPool(device, &dpi, nullptr, &descriptorPool), "descriptor pool");
        VkDescriptorSetAllocateInfo dai{}; dai.sType = VK_STRUCTURE_TYPE_DESCRIPTOR_SET_ALLOCATE_INFO; dai.descriptorPool = descriptorPool; dai.descriptorSetCount = 1; dai.pSetLayouts = &setLayout;
        VkDescriptorSet set; check(vkAllocateDescriptorSets(device, &dai, &set), "descriptor set");
        VkDescriptorBufferInfo dbi{buffer, 0, bytes}; VkWriteDescriptorSet write{}; write.sType = VK_STRUCTURE_TYPE_WRITE_DESCRIPTOR_SET;
        write.dstSet = set; write.dstBinding = 0; write.descriptorCount = 1; write.descriptorType = VK_DESCRIPTOR_TYPE_STORAGE_BUFFER; write.pBufferInfo = &dbi;
        vkUpdateDescriptorSets(device, 1, &write, 0, nullptr);
        VkCommandPoolCreateInfo cpi{}; cpi.sType = VK_STRUCTURE_TYPE_COMMAND_POOL_CREATE_INFO; cpi.queueFamilyIndex = family;
        check(vkCreateCommandPool(device, &cpi, nullptr, &commandPool), "command pool");
        VkCommandBufferAllocateInfo cai{}; cai.sType = VK_STRUCTURE_TYPE_COMMAND_BUFFER_ALLOCATE_INFO; cai.commandPool = commandPool; cai.level = VK_COMMAND_BUFFER_LEVEL_PRIMARY; cai.commandBufferCount = 1;
        check(vkAllocateCommandBuffers(device, &cai, &commands), "command buffer");
        timestamps = timestampBits > 0 && properties.limits.timestampComputeAndGraphics;
        if (timestamps) {
            VkQueryPoolCreateInfo qci{}; qci.sType = VK_STRUCTURE_TYPE_QUERY_POOL_CREATE_INFO; qci.queryType = VK_QUERY_TYPE_TIMESTAMP; qci.queryCount = 2;
            check(vkCreateQueryPool(device, &qci, nullptr, &queryPool), "timestamp query pool");
        }
        VkCommandBufferBeginInfo begin{}; begin.sType = VK_STRUCTURE_TYPE_COMMAND_BUFFER_BEGIN_INFO; check(vkBeginCommandBuffer(commands, &begin), "begin command buffer");
        // 主机上传发生在提交前；每次提交还显式建立 HOST 到 COMPUTE 的依赖。
        barrier(VK_PIPELINE_STAGE_HOST_BIT | VK_PIPELINE_STAGE_COMPUTE_SHADER_BIT, VK_ACCESS_HOST_WRITE_BIT | VK_ACCESS_SHADER_WRITE_BIT,
                VK_PIPELINE_STAGE_COMPUTE_SHADER_BIT, VK_ACCESS_SHADER_READ_BIT | VK_ACCESS_SHADER_WRITE_BIT);
        if (timestamps) { vkCmdResetQueryPool(commands, queryPool, 0, 2); vkCmdWriteTimestamp(commands, VK_PIPELINE_STAGE_TOP_OF_PIPE_BIT, queryPool, 0); }
        vkCmdBindDescriptorSets(commands, VK_PIPELINE_BIND_POINT_COMPUTE, pipelineLayout, 0, 1, &set, 0, nullptr);
        for (const auto& d : graph.dispatches) {
            if (d.shader == "fill") vkCmdFillBuffer(commands, buffer, static_cast<VkDeviceSize>(d.p[0]) * 4, static_cast<VkDeviceSize>(d.p[1]) * 4, 0);
            else {
                require(d.x <= properties.limits.maxComputeWorkGroupCount[0] && d.y <= properties.limits.maxComputeWorkGroupCount[1], "dispatch 超出设备限制");
                vkCmdBindPipeline(commands, VK_PIPELINE_BIND_POINT_COMPUTE, pipelines.at(d.shader));
                vkCmdPushConstants(commands, pipelineLayout, VK_SHADER_STAGE_COMPUTE_BIT, 0, 128, d.p.data()); vkCmdDispatch(commands, d.x, d.y, 1);
            }
            // 区间回收还需要保护读后写依赖；执行屏障覆盖所有 shader 和 transfer 访问。
            barrier(VK_PIPELINE_STAGE_COMPUTE_SHADER_BIT | VK_PIPELINE_STAGE_TRANSFER_BIT, VK_ACCESS_SHADER_WRITE_BIT | VK_ACCESS_TRANSFER_WRITE_BIT,
                    VK_PIPELINE_STAGE_COMPUTE_SHADER_BIT | VK_PIPELINE_STAGE_TRANSFER_BIT, VK_ACCESS_SHADER_READ_BIT | VK_ACCESS_SHADER_WRITE_BIT | VK_ACCESS_TRANSFER_WRITE_BIT);
        }
        if (timestamps) vkCmdWriteTimestamp(commands, VK_PIPELINE_STAGE_BOTTOM_OF_PIPE_BIT, queryPool, 1);
        barrier(VK_PIPELINE_STAGE_COMPUTE_SHADER_BIT, VK_ACCESS_SHADER_WRITE_BIT, VK_PIPELINE_STAGE_HOST_BIT, VK_ACCESS_HOST_READ_BIT);
        check(vkEndCommandBuffer(commands), "end command buffer");
        VkFenceCreateInfo fci{}; fci.sType = VK_STRUCTURE_TYPE_FENCE_CREATE_INFO; check(vkCreateFence(device, &fci, nullptr, &fence), "fence");
    }
    void barrier(VkPipelineStageFlags from, VkAccessFlags source, VkPipelineStageFlags to, VkAccessFlags destination) {
        VkMemoryBarrier mb{}; mb.sType = VK_STRUCTURE_TYPE_MEMORY_BARRIER; mb.srcAccessMask = source; mb.dstAccessMask = destination;
        vkCmdPipelineBarrier(commands, from, to, 0, 1, &mb, 0, nullptr, 0, nullptr);
    }
    void flush(bool invalidate) {
        if (coherent) return;
        VkMappedMemoryRange range{}; range.sType = VK_STRUCTURE_TYPE_MAPPED_MEMORY_RANGE; range.memory = memory; range.size = VK_WHOLE_SIZE;
        check(invalidate ? vkInvalidateMappedMemoryRanges(device, 1, &range) : vkFlushMappedMemoryRanges(device, 1, &range), "mapped memory synchronization");
    }
    double run() {
        check(vkResetFences(device, 1, &fence), "reset fence");
        VkSubmitInfo submit{}; submit.sType = VK_STRUCTURE_TYPE_SUBMIT_INFO; submit.commandBufferCount = 1; submit.pCommandBuffers = &commands;
        auto begin = std::chrono::steady_clock::now(); check(vkQueueSubmit(queue, 1, &submit, fence), "submit");
        check(vkWaitForFences(device, 1, &fence, VK_TRUE, std::numeric_limits<uint64_t>::max()), "wait fence");
        return std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - begin).count();
    }
    double gpuMilliseconds() const {
        if (!timestamps) return -1;
        uint64_t ticks[2]{}; check(vkGetQueryPoolResults(device, queryPool, 0, 2, sizeof(ticks), ticks, 8, VK_QUERY_RESULT_64_BIT), "timestamp results");
        uint64_t mask = timestampBits == 64 ? std::numeric_limits<uint64_t>::max() : (uint64_t{1} << timestampBits) - 1;
        return static_cast<double>((ticks[1] - ticks[0]) & mask) * properties.limits.timestampPeriod / 1e6;
    }
};

static double median(std::vector<double> data) {
    std::sort(data.begin(), data.end()); size_t i = data.size() / 2; return data.size() % 2 ? data[i] : (data[i - 1] + data[i]) * .5;
}
int main(int argc, char** argv) {
    try {
        fs::path bundle = ".cache/vocoder-vk", melPath, refPath, outputPath; int warmup = 2, runs = 5; bool fp16 = false, planOnly = false; std::string filter;
        for (int i = 1; i < argc; ++i) {
            std::string flag = argv[i];
            if (flag == "--fp16") { fp16 = true; continue; }
            if (flag == "--plan-only") { planOnly = true; continue; }
            if (flag == "--help") {
                std::cout << "Usage: vulkan_vocoder_bench --bundle DIR --mel mel.bin --ref wave.bin --warmup 2 --runs 5 [--fp16] [--device NAME] [--output wave.bin] [--plan-only]\n"
                             "--fp16: packed FP16 weights, FP32 activations and accumulation; medianMs includes queue submission and fence wait.\n"; return 0;
            }
            require(i + 1 < argc, "参数缺少值 " + flag); std::string value = argv[++i];
            std::map<std::string, std::function<void()>> options{
                {"--bundle", [&] { bundle = value; }}, {"--mel", [&] { melPath = value; }}, {"--ref", [&] { refPath = value; }},
                {"--warmup", [&] { size_t end = 0; warmup = std::stoi(value, &end); require(end == value.size(), "warmup 非整数"); }},
                {"--runs", [&] { size_t end = 0; runs = std::stoi(value, &end); require(end == value.size(), "runs 非整数"); }},
                {"--device", [&] { filter = value; }}, {"--output", [&] { outputPath = value; }}
            };
            require(options.count(flag), "未知参数 " + flag); options.at(flag)();
        }
        require(!melPath.empty() && !refPath.empty() && warmup >= 0 && runs > 0, "必须指定 --mel、--ref，且 warmup>=0、runs>0");
        auto mel = readBinary<float>(melPath), reference = readBinary<float>(refPath);
        require(!mel.empty() && mel.size() % 80 == 0, "mel 必须为 float32 [1,80,frames]");
        require(std::all_of(mel.begin(), mel.end(), [](float v) { return std::isfinite(v); }), "mel 包含非有限值");
        Graph graph(bundle, checkedInt(mel.size() / 80), fp16);
        require(reference.size() == static_cast<size_t>(graph.sampleCount), "参考波形长度不匹配");
        if (planOnly) {
            std::cout << Json{{"frames", graph.frames}, {"samples", graph.sampleCount}, {"dispatches", graph.dispatches.size()},
                              {"arenaBytes", static_cast<int64_t>(graph.pool.high) * 4}, {"precisionMode", fp16 ? "fp16-weights-fp32-accumulate" : "fp32"}}.dump() << '\n'; return 0;
        }
        Vulkan vk; vk.initialize(graph, bundle, mel, filter); double warmupMs = 0;
        for (int i = 0; i < warmup; ++i) warmupMs += vk.run();
        std::vector<double> times, gpuTimes;
        for (int i = 0; i < runs; ++i) { times.push_back(vk.run()); if (vk.timestamps) gpuTimes.push_back(vk.gpuMilliseconds()); }
        vk.flush(true); const auto* actual = static_cast<const float*>(vk.mapped) + graph.waveOffset;
        double error = 0, meanA = 0, meanB = 0, va = 0, vb = 0, covariance = 0;
        for (int i = 0; i < graph.sampleCount; ++i) {
            double a = actual[i], b = reference[i]; require(std::isfinite(a) && std::isfinite(b), "GPU 或参考波形包含非有限值");
            error = std::max(error, std::abs(a - b)); double da = a - meanA, db = b - meanB;
            meanA += da / (i + 1); meanB += db / (i + 1); va += da * (a - meanA); vb += db * (b - meanB); covariance += da * (b - meanB);
        }
        double correlation = va > 0 && vb > 0 ? std::clamp(covariance / std::sqrt(va * vb), -1.0, 1.0) : (error == 0 ? 1 : 0);
        Json result{{"deviceName", vk.properties.deviceName}, {"frames", graph.frames}, {"samples", graph.sampleCount},
                    {"warmupMs", warmupMs}, {"medianMs", median(times)}, {"minMs", *std::min_element(times.begin(), times.end())},
                    {"maxAbsError", error}, {"correlation", correlation}, {"runs", runs}, {"warmupRuns", warmup},
                    {"precisionMode", fp16 ? "fp16-weights-fp32-accumulate" : "fp32"}, {"arenaBytes", static_cast<int64_t>(graph.pool.high) * 4}};
        if (!gpuTimes.empty()) result["gpuMedianMs"] = median(gpuTimes);
        if (!outputPath.empty()) {
            std::ofstream stream(outputPath, std::ios::binary); stream.write(reinterpret_cast<const char*>(actual), graph.sampleCount * 4);
            require(stream.good(), "写入输出波形失败");
        }
        std::cout << result.dump() << '\n'; return 0;
    } catch (const std::exception& e) { std::cerr << Json{{"error", e.what()}}.dump() << '\n'; return 1; }
}
