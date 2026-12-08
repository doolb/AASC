// 预解密包的独立声学进程：JSON、张量、流式状态均由本进程持有，不启动 Python。
#include <algorithm>
#include <array>
#include <cctype>
#include <cmath>
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <iostream>
#include <limits>
#include <map>
#include <memory>
#include <numeric>
#include <onnxruntime_cxx_api.h>
#include <sonic.h>
#include <sstream>
#include <stdexcept>
#include <string>
#include <vector>

namespace {
void require(bool value) {
    if (!value) throw std::runtime_error("invalid");
}
// 最小完整 JSON 解析器，区分整数、浮点和布尔，避免把 true 当作音素或语速。
struct Json {
    enum Kind { Null, Bool, Number, String, Array, Object } kind = Null;
    double number = 0;
    bool integer = false;
    std::string str;
    std::vector<Json> array;
    std::map<std::string, Json> object;
    const Json &operator[](const std::string &key) const {
        static const Json empty;
        auto it = object.find(key);
        return it == object.end() ? empty : it->second;
    }
    const Json &operator[](size_t i) const { return array.at(i); }
    int64_t i() const {
        require(kind == Number && integer && number >= -9e15 && number <= 9e15);
        return int64_t(number);
    }
    double n() const {
        require(kind == Number && std::isfinite(number));
        return number;
    }
    std::string s() const {
        require(kind == String);
        return str;
    }
};
void utf8(std::string &out, unsigned c) {
    if (c < 128) {
        out += char(c);
        return;
    }
    if (c < 2048) {
        out += char(192 | (c >> 6));
        out += char(128 | (c & 63));
        return;
    }
    if (c < 65536) {
        out += char(224 | (c >> 12));
        out += char(128 | ((c >> 6) & 63));
        out += char(128 | (c & 63));
        return;
    }
    out += char(240 | (c >> 18));
    out += char(128 | ((c >> 12) & 63));
    out += char(128 | ((c >> 6) & 63));
    out += char(128 | (c & 63));
}
struct Parser {
    const std::string &text;
    size_t pos = 0;
    void space() {
        while (pos < text.size() && (text[pos] == ' ' || text[pos] == '\n' || text[pos] == '\r' || text[pos] == '\t'))
            ++pos;
    }
    char take() {
        require(pos < text.size());
        return text[pos++];
    }
    unsigned hex() {
        unsigned value = 0;
        for (int i = 0; i < 4; ++i) {
            char c = take();
            int n = c >= '0' && c <= '9'   ? c - '0'
                    : c >= 'a' && c <= 'f' ? c - 'a' + 10
                    : c >= 'A' && c <= 'F' ? c - 'A' + 10
                                           : -1;
            require(n >= 0);
            value = value * 16 + n;
        }
        return value;
    }
    std::string string() {
        require(take() == '"');
        std::string out;
        while (true) {
            unsigned char c = take();
            if (c == '"') break;
            require(c >= 32);
            if (c != '\\') {
                out += char(c);
                if (c >= 128) {
                    int extra = c >= 0xc2 && c <= 0xdf   ? 1
                                : c >= 0xe0 && c <= 0xef ? 2
                                : c >= 0xf0 && c <= 0xf4 ? 3
                                                         : -1;
                    require(extra > 0);
                    unsigned code = c & ((1u << (6 - extra)) - 1);
                    for (int i = 0; i < extra; ++i) {
                        unsigned char next = take();
                        require((next & 192) == 128);
                        out += char(next);
                        code = (code << 6) | (next & 63);
                    }
                    require(code >= (extra == 1   ? 128u
                                     : extra == 2 ? 2048u
                                                  : 65536u) &&
                            code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff));
                }
                continue;
            }
            switch (take()) {
            case '"':
                out += '"';
                break;
            case '\\':
                out += '\\';
                break;
            case '/':
                out += '/';
                break;
            case 'b':
                out += '\b';
                break;
            case 'f':
                out += '\f';
                break;
            case 'n':
                out += '\n';
                break;
            case 'r':
                out += '\r';
                break;
            case 't':
                out += '\t';
                break;
            case 'u': {
                unsigned u = hex();
                if (u >= 0xd800 && u <= 0xdbff) {
                    size_t saved = pos;
                    if (text.compare(pos, 2, "\\u") == 0) {
                        pos += 2;
                        unsigned v = hex();
                        if (v >= 0xdc00 && v <= 0xdfff) u = 0x10000 + (u - 0xd800) * 1024 + v - 0xdc00;
                        else pos = saved;
                    }
                }
                utf8(out, u);
                break;
            }
            default:
                require(false);
            }
        }
        return out;
    }
    Json value(int depth = 0) {
        require(depth < 128);
        space();
        require(pos < text.size());
        Json out;
        char c = text[pos];
        if (c == '"') {
            out.kind = Json::String;
            out.str = string();
            return out;
        }
        if (c == '[' || c == '{') {
            ++pos;
            bool obj = c == '{';
            out.kind = obj ? Json::Object : Json::Array;
            space();
            if (pos < text.size() && text[pos] == (obj ? '}' : ']')) {
                ++pos;
                return out;
            }
            while (true) {
                space();
                std::string key;
                if (obj) {
                    key = string();
                    space();
                    require(take() == ':');
                }
                Json v = value(depth + 1);
                if (obj) out.object[key] = std::move(v);
                else out.array.push_back(std::move(v));
                space();
                char next = take();
                if (next == (obj ? '}' : ']')) break;
                require(next == ',');
            }
            return out;
        }
        for (const auto &word : {std::string("null"), std::string("true"), std::string("false")}) {
            if (text.compare(pos, word.size(), word) == 0) {
                pos += word.size();
                if (word != "null") {
                    out.kind = Json::Bool;
                    out.number = word == "true";
                }
                return out;
            }
        }
        size_t start = pos;
        if (text[pos] == '-') ++pos;
        require(pos < text.size());
        if (text[pos] == '0') ++pos;
        else {
            require(text[pos] >= '1' && text[pos] <= '9');
            while (pos < text.size() && text[pos] >= '0' && text[pos] <= '9') ++pos;
        }
        out.integer = true;
        if (pos < text.size() && text[pos] == '.') {
            out.integer = false;
            ++pos;
            size_t p = pos;
            while (pos < text.size() && text[pos] >= '0' && text[pos] <= '9') ++pos;
            require(pos > p);
        }
        if (pos < text.size() && (text[pos] == 'e' || text[pos] == 'E')) {
            out.integer = false;
            ++pos;
            if (pos < text.size() && (text[pos] == '+' || text[pos] == '-')) ++pos;
            size_t p = pos;
            while (pos < text.size() && text[pos] >= '0' && text[pos] <= '9') ++pos;
            require(pos > p);
        }
        out.kind = Json::Number;
        out.str = text.substr(start, pos - start);
        out.number = std::stod(out.str);
        require(std::isfinite(out.number));
        return out;
    }
    Json parse() {
        Json v = value();
        space();
        require(pos == text.size());
        return v;
    }
};
std::string quote(const std::string &str) {
    std::string result = "\"";
    const char *hex = "0123456789abcdef";
    for (size_t i = 0; i < str.size(); ++i) {
        unsigned char c = str[i];
        // Python JSON 允许转义的单独 UTF-16 代理项；响应继续使用转义表示。
        if (c == 0xed && i + 2 < str.size() && (uint8_t(str[i + 1]) & 0xe0) == 0xa0) {
            unsigned u = ((c & 15) << 12) | ((uint8_t(str[i + 1]) & 63) << 6) | (uint8_t(str[i + 2]) & 63);
            result += "\\u";
            for (int shift = 12; shift >= 0; shift -= 4) result += hex[(u >> shift) & 15];
            i += 2;
            continue;
        }
        if (c == '"' || c == '\\') {
            result += '\\';
            result += char(c);
        } else if (c < 32) {
            result += "\\u00";
            result += hex[c >> 4];
            result += hex[c & 15];
        } else result += char(c);
    }
    return result + '"';
}
std::string dump(const Json &value) {
    switch (value.kind) {
    case Json::Null:
        return "null";
    case Json::Bool:
        return value.number ? "true" : "false";
    case Json::Number:
        return value.str;
    case Json::String:
        return quote(value.str);
    case Json::Array: {
        std::string out = "[";
        for (auto &v : value.array) {
            if (out.size() > 1) out += ',';
            out += dump(v);
        }
        return out + "]";
    }
    case Json::Object: {
        std::string out = "{";
        for (auto &p : value.object) {
            if (out.size() > 1) out += ',';
            out += quote(p.first) + ":" + dump(p.second);
        }
        return out + "}";
    }
    }
    throw std::runtime_error("invalid");
}
std::string readFile(const std::string &file) {
    std::ifstream input(file, std::ios::binary);
    require(bool(input));
    input.seekg(0, std::ios::end);
    auto length = input.tellg();
    require(length >= 0 && length <= 512 * 1024 * 1024);
    std::string data(size_t(length), '\0');
    input.seekg(0);
    input.read(data.data(), data.size());
    require(bool(input));
    return data;
}
using Tensor = std::shared_ptr<Ort::Value>;
using Values = std::map<std::string, Tensor>;
Ort::AllocatorWithDefaultOptions &allocator() {
    static Ort::AllocatorWithDefaultOptions a;
    return a;
}
size_t elements(const Tensor &t) { return t->GetTensorTypeAndShapeInfo().GetElementCount(); }
std::vector<int64_t> shape(const Tensor &t) { return t->GetTensorTypeAndShapeInfo().GetShape(); }
Tensor tensor(const std::vector<int64_t> &dims, ONNXTensorElementDataType type = ONNX_TENSOR_ELEMENT_DATA_TYPE_FLOAT) {
    size_t n = 1;
    for (auto d : dims) {
        require(d >= 0 && d <= 8000000);
        require(d == 0 || n <= 64000000 / size_t(d));
        n *= d;
    }
    return std::make_shared<Ort::Value>(Ort::Value::CreateTensor(allocator(), dims.data(), dims.size(), type));
}
float *f(const Tensor &t) { return t->GetTensorMutableData<float>(); }
Tensor zeros(const std::vector<int64_t> &dims) {
    auto t = tensor(dims);
    std::fill_n(f(t), elements(t), 0.f);
    return t;
}
Tensor floats(const std::vector<int64_t> &dims, const std::vector<float> &data) {
    auto t = tensor(dims);
    require(elements(t) == data.size());
    std::copy(data.begin(), data.end(), f(t));
    return t;
}
Tensor int64Tensor(int64_t v) {
    auto t = tensor({1}, ONNX_TENSOR_ELEMENT_DATA_TYPE_INT64);
    t->GetTensorMutableData<int64_t>()[0] = v;
    return t;
}
void finite(const Tensor &t) {
    for (size_t i = 0; i < elements(t); ++i) require(std::isfinite(f(t)[i]));
}
struct Session {
    Ort::Session session;
    std::vector<std::string> inputs, outputs;
    Session(Ort::Env &env, const std::string &path, Ort::SessionOptions &opts) : session(env, path.c_str(), opts) {
        for (size_t i = 0; i < session.GetInputCount(); ++i)
            inputs.emplace_back(session.GetInputNameAllocated(i, allocator()).get());
        for (size_t i = 0; i < session.GetOutputCount(); ++i)
            outputs.emplace_back(session.GetOutputNameAllocated(i, allocator()).get());
    }
    std::vector<Tensor> run(const Values &values) {
        std::vector<const char *> in, out;
        std::vector<Ort::Value> tensors;
        for (const auto &name : inputs) {
            in.push_back(name.c_str());
            auto &value = values.at(name);
            tensors.push_back(Ort::Value::CreateTensor(Ort::MemoryInfo::CreateCpu(OrtArenaAllocator, OrtMemTypeDefault),
                                                       value->GetTensorMutableRawData(), value->GetTensorSizeInBytes(),
                                                       shape(value).data(), shape(value).size(),
                                                       value->GetTensorTypeAndShapeInfo().GetElementType()));
        }
        for (const auto &name : outputs) out.push_back(name.c_str());
        auto result =
            session.Run(Ort::RunOptions{nullptr}, in.data(), tensors.data(), in.size(), out.data(), out.size());
        std::vector<Tensor> r;
        for (auto &value : result) r.push_back(std::make_shared<Ort::Value>(std::move(value)));
        return r;
    }
};
struct Matrix {
    size_t k, n;
    std::vector<int8_t> transposed;
    std::vector<int32_t> sums, pairs;
    // 普通整数内积之后仅修正包中记录的高风险相邻对；零点补偿必须在饱和之后。
    std::vector<int32_t> multiply(const std::vector<uint8_t> &a, int az, int bz) const {
        require(a.size() % k == 0);
        size_t m = a.size() / k;
        std::vector<int32_t> out(m * n);
        for (size_t row = 0; row < m; ++row) {
            const uint8_t *x = a.data() + row * k;
            int32_t sum = 0;
            for (size_t j = 0; j < k; ++j) sum += x[j];
            for (size_t col = 0; col < n; ++col) {
                const int8_t *w = transposed.data() + col * k;
                int32_t v = 0;
                for (size_t j = 0; j < k; ++j) v += int32_t(x[j]) * w[j];
                out[row * n + col] = v - az * sums[col] - sum * bz + int(k) * az * bz;
            }
            for (size_t p = 0; p < pairs.size(); p += 2) {
                size_t j = pairs[p] * 2, c = pairs[p + 1];
                int v = int(x[j]) * transposed[c * k + j] + int(x[j + 1]) * transposed[c * k + j + 1];
                out[row * n + c] -= v - std::clamp(v, -32768, 32767);
            }
        }
        return out;
    }
};
struct Quantized {
    std::vector<uint8_t> data;
    float scale;
    int zero;
};
Quantized quantize(const float *data, size_t count) {
    require(count > 0);
    float low = 0, high = 0;
    for (size_t i = 0; i < count; ++i) {
        require(std::isfinite(data[i]));
        low = std::min(low, data[i]);
        high = std::max(high, data[i]);
    }
    float scale = high != low ? (high - low) / 255.f : 1.f;
    require(std::isfinite(scale) && scale > 0);
    int zero = int(std::clamp(std::nearbyint(-low / scale), 0.f, 255.f));
    Quantized q{{}, scale, zero};
    q.data.resize(count);
    for (size_t i = 0; i < count; ++i)
        q.data[i] = uint8_t(std::clamp(std::nearbyint(data[i] / scale) + float(zero), 0.f, 255.f));
    return q;
}
struct Step {
    Json config;
    std::vector<Matrix> w, r;
    std::map<std::string, Tensor> weights;
};
class Engine {
    std::string directory;
    Json bundle;
    Ort::Env env{ORT_LOGGING_LEVEL_ERROR, "native-cpu"};
    Ort::SessionOptions opts;
    std::map<std::string, std::unique_ptr<Session>> sessions;
    std::vector<Step> steps;
    bool saturate;
    Session &session(const std::string &file) {
        auto &item = sessions[file];
        if (!item) item = std::make_unique<Session>(env, directory + "/" + file, opts);
        return *item;
    }
    Tensor load(const Json &desc) {
        std::string name = desc["file"].s();
        require(name.find('/') == std::string::npos && name.find("..") == std::string::npos);
        std::vector<int64_t> dims;
        for (const auto &d : desc["shape"].array) dims.push_back(d.i());
        const std::map<std::string, ONNXTensorElementDataType> types = {{"<f4", ONNX_TENSOR_ELEMENT_DATA_TYPE_FLOAT},
                                                                        {"<i4", ONNX_TENSOR_ELEMENT_DATA_TYPE_INT32},
                                                                        {"<i8", ONNX_TENSOR_ELEMENT_DATA_TYPE_INT64},
                                                                        {"|i1", ONNX_TENSOR_ELEMENT_DATA_TYPE_INT8},
                                                                        {"|u1", ONNX_TENSOR_ELEMENT_DATA_TYPE_UINT8}};
        auto result = tensor(dims, types.at(desc["dtype"].s()));
        auto data = readFile(directory + "/" + name);
        require(data.size() == result->GetTensorSizeInBytes() && data.size() == size_t(desc["bytes"].i()));
        std::memcpy(result->GetTensorMutableRawData(), data.data(), data.size());
        return result;
    }
    Matrix matrix(const Json &desc) {
        auto w = load(desc["weights"]), s = load(desc["sums"]), p = load(desc["pairs"]);
        auto dims = shape(w);
        require(dims.size() == 2 && dims[0] > 0 && dims[1] > 0);
        Matrix m;
        m.k = dims[0];
        m.n = dims[1];
        m.transposed.resize(m.k * m.n);
        auto bytes = w->GetTensorData<int8_t>();
        for (size_t k = 0; k < m.k; ++k)
            for (size_t n = 0; n < m.n; ++n) m.transposed[n * m.k + k] = bytes[k * m.n + n];
        auto si = s->GetTensorData<int32_t>(), pi = p->GetTensorData<int32_t>();
        require(elements(s) == m.n && elements(p) % 2 == 0);
        m.sums.assign(si, si + elements(s));
        m.pairs.assign(pi, pi + elements(p));
        for (size_t i = 0; i < m.pairs.size(); i += 2)
            require(m.pairs[i] >= 0 && size_t(m.pairs[i]) * 2 + 1 < m.k && m.pairs[i + 1] >= 0 &&
                    size_t(m.pairs[i + 1]) < m.n);
        return m;
    }
    static float scaleAt(const Tensor &t, size_t direction, size_t col, size_t width) {
        size_t per = elements(t) / 2;
        require(per == 1 || per == width);
        return f(t)[direction * per + (per == 1 ? 0 : col)];
    }
    std::vector<Tensor> lstm(Step &step, const Values &values) {
        auto &conf = step.config;
        auto x = values.at(conf["inputs"][0].s()), h0 = values.at(conf["inputs"][5].s()),
             c0 = values.at(conf["inputs"][6].s());
        auto dims = shape(x);
        size_t length = dims.at(0), batch = dims.at(1), h = conf["hidden"].i();
        require(batch == 1);
        auto q = quantize(f(x), elements(x));
        auto out = zeros({int64_t(length), 2, 1, int64_t(h)}), fh = zeros({2, 1, int64_t(h)}),
             fc = zeros({2, 1, int64_t(h)});
        for (size_t dir = 0; dir < 2; ++dir) {
            auto projected = step.w[dir].multiply(q.data, q.zero, step.weights.at("wz")->GetTensorData<int8_t>()[dir]);
            std::vector<float> projection(projected.size());
            for (size_t i = 0; i < projection.size(); ++i)
                projection[i] =
                    float(projected[i]) * (q.scale * scaleAt(step.weights.at("ws"), dir, i % (4 * h), 4 * h));
            auto hidden = zeros({1, int64_t(h)}), cell = zeros({1, int64_t(h)}), bias = zeros({1, int64_t(4 * h)});
            std::copy_n(f(h0) + dir * h, h, f(hidden));
            std::copy_n(f(c0) + dir * h, h, f(cell));
            std::copy_n(f(step.weights.at("bias")) + dir * 4 * h, 4 * h, f(bias));
            for (size_t time = 0; time < length; ++time) {
                size_t t = dir == 0 ? time : length - 1 - time;
                auto qh = quantize(f(hidden), h);
                auto recurrent =
                    step.r[dir].multiply(qh.data, qh.zero, step.weights.at("rz")->GetTensorData<int8_t>()[dir]);
                auto gates = zeros({1, int64_t(4 * h)});
                for (size_t j = 0; j < 4 * h; ++j) {
                    float r = float(recurrent[j]) * (qh.scale * scaleAt(step.weights.at("rs"), dir, j, 4 * h));
                    f(gates)[j] = projection[t * 4 * h + j] + r;
                }
                auto result = session(conf["gate"].s()).run({{"gates", gates}, {"bias", bias}, {"cell", cell}});
                hidden = result[0];
                cell = result[1];
                std::copy_n(f(hidden), h, f(out) + (t * 2 + dir) * h);
            }
            std::copy_n(f(hidden), h, f(fh) + dir * h);
            std::copy_n(f(cell), h, f(fc) + dir * h);
        }
        return {out, fh, fc};
    }
    std::vector<Tensor> encode(const Tensor &phones) {
        auto speed = zeros(shape(phones));
        std::fill_n(f(speed), elements(speed), 1.f);
        Values values = {{"inputs", phones}, {"speed_ratios", speed}};
        if (!saturate) return session(bundle["encoder"]["raw"].s()).run(values);
        for (auto &step : steps) {
            const auto &conf = step.config;
            std::vector<Tensor> output;
            auto type = conf["type"].s();
            if (type == "ort") output = session(conf["file"].s()).run(values);
            if (type == "lstm") output = lstm(step, values);
            if (type == "matmul") {
                auto get = [&](size_t i) -> Tensor {
                    if (i >= conf["inputs"].array.size() || conf["inputs"][i].s().empty()) return nullptr;
                    auto name = conf["inputs"][i].s();
                    auto c = step.weights.find(name);
                    return c != step.weights.end() ? c->second : values.at(name);
                };
                auto a = get(0), az = get(2), bz = get(3);
                require(a->GetTensorTypeAndShapeInfo().GetElementType() == ONNX_TENSOR_ELEMENT_DATA_TYPE_UINT8);
                auto p = a->GetTensorData<uint8_t>();
                std::vector<uint8_t> bytes(p, p + elements(a));
                auto zero = [](const Tensor &t) -> int {
                    if (!t) return 0;
                    return t->GetTensorTypeAndShapeInfo().GetElementType() == ONNX_TENSOR_ELEMENT_DATA_TYPE_UINT8
                               ? t->GetTensorData<uint8_t>()[0]
                               : t->GetTensorData<int8_t>()[0];
                };
                auto ints = step.w[0].multiply(bytes, zero(az), zero(bz));
                auto dims = shape(a);
                dims.back() = step.w[0].n;
                auto result = tensor(dims, ONNX_TENSOR_ELEMENT_DATA_TYPE_INT32);
                std::copy(ints.begin(), ints.end(), result->GetTensorMutableData<int32_t>());
                output = {result};
            }
            require(output.size() == conf["outputs"].array.size());
            for (size_t i = 0; i < output.size(); ++i) values[conf["outputs"][i].s()] = output[i];
        }
        std::vector<Tensor> result;
        for (auto &name : bundle["encoder"]["outputs"].array) result.push_back(values.at(name.s()));
        return result;
    }
    // 三维 [1,time,channel] 与 [1,channel,time] 转置；新张量使 ORT 输入始终连续。
    static Tensor transpose(const Tensor &t) {
        auto dims = shape(t);
        require(dims.size() == 3 && dims[0] == 1);
        auto out = zeros({1, dims[2], dims[1]});
        for (int64_t i = 0; i < dims[1]; ++i)
            for (int64_t j = 0; j < dims[2]; ++j) f(out)[j * dims[1] + i] = f(t)[i * dims[2] + j];
        return out;
    }
    struct ConvState {
        Tensor tail;
    };
    Tensor conv(const Json &conf, ConvState &state, const Tensor &x, bool final) {
        auto dims = shape(x);
        int64_t channels = dims[1], count = dims[2], left = conf["pads"][0].i(),
                right = final ? conf["pads"][1].i() : 0;
        int64_t old = state.tail ? shape(state.tail)[2] : left;
        auto work = zeros({1, channels, old + count + right});
        for (int64_t c = 0; c < channels; ++c) {
            if (state.tail) std::copy_n(f(state.tail) + c * old, old, f(work) + c * (old + count + right));
            std::copy_n(f(x) + c * count, count, f(work) + c * (old + count + right) + old);
        }
        int64_t kernel = conf["weights"]["shape"][2].i(), width = old + count + right;
        require(conf["stride"].i() == 1 && conf["dilation"].i() == 1);
        int64_t emitted = std::max<int64_t>(0, width - kernel + 1);
        Tensor output =
            emitted ? session(conf["file"].s()).run({{"x", work}})[0] : zeros({1, conf["weights"]["shape"][0].i(), 0});
        int64_t keep = final ? 0 : width - emitted;
        state.tail = zeros({1, channels, keep});
        for (int64_t c = 0; c < channels; ++c)
            std::copy_n(f(work) + c * width + emitted, keep, f(state.tail) + c * keep);
        return output;
    }
    struct AddState {
        std::vector<float> left, right;
    };
    static Tensor add(AddState &state, const Tensor &a, const Tensor &b) {
        auto da = shape(a), db = shape(b);
        require(da.size() == 3 && db.size() == 3 && da[2] == db[2]);
        size_t channels = da[2];
        state.left.insert(state.left.end(), f(a), f(a) + elements(a));
        state.right.insert(state.right.end(), f(b), f(b) + elements(b));
        size_t n = std::min(state.left.size(), state.right.size());
        auto out = zeros({1, int64_t(n / channels), int64_t(channels)});
        for (size_t i = 0; i < n; ++i) f(out)[i] = state.left[i] + state.right[i];
        state.left.erase(state.left.begin(), state.left.begin() + n);
        state.right.erase(state.right.begin(), state.right.begin() + n);
        return out;
    }
    std::vector<float> decode(const Tensor &features) {
        int64_t total = shape(features)[1], remaining = total, offset = 0;
        std::vector<int64_t> widths;
        while (remaining > 32) {
            int64_t width = std::min<int64_t>(64, ((remaining - 1) / 32) * 32);
            widths.push_back(width);
            remaining -= width;
        }
        widths.push_back(remaining);
        std::array<Tensor, 4> states;
        for (auto &s : states) s = zeros({1, 1, 128});
        std::array<std::array<ConvState, 3>, 2> convs;
        std::array<std::array<AddState, 2>, 2> adds;
        std::vector<float> mels;
        for (size_t part = 0; part < widths.size(); ++part) {
            int64_t width = widths[part];
            bool final = part + 1 == widths.size();
            auto value = zeros({1, width, 256});
            std::copy_n(f(features) + offset * 256, width * 256, f(value));
            offset += width;
            for (size_t block = 0; block < 2; ++block) {
                auto &conf = bundle["decoder"]["blocks"][block];
                auto alpha = decoderWeights.at("alpha" + std::to_string(block));
                auto residual = zeros(shape(value));
                for (size_t j = 0; j < elements(value); ++j)
                    f(residual)[j] = f(value)[j] * f(alpha)[elements(alpha) == 1 ? 0 : j % elements(alpha)];
                // LSTM 需要 [time,1,256]；单 batch 时原 time-major 数据无需转置。
                auto input = zeros({shape(value)[1], 1, 256});
                std::copy_n(f(value), elements(value), f(input));
                auto decoded = session(conf["lstm"].s())
                                   .run({{conf["input"].s(), input},
                                         {"h" + std::to_string(block + 1), states[block * 2]},
                                         {"c" + std::to_string(block + 1), states[block * 2 + 1]}});
                states[block * 2] = decoded[1];
                states[block * 2 + 1] = decoded[2];
                auto repeated = zeros({1, shape(value)[1], 256});
                for (int64_t t = 0; t < shape(value)[1]; ++t)
                    for (int c = 0; c < 256; ++c) f(repeated)[t * 256 + c] = f(decoded[0])[t * 128 + c % 128];
                auto ff = transpose(value);
                for (size_t layer = 0; layer < 3; ++layer) {
                    auto raw = conv(conf["conv"][layer], convs[block][layer], ff, final);
                    auto ds = shape(raw);
                    int64_t channels = ds[1] / 2, time = ds[2];
                    ff = zeros({1, channels, time});
                    for (int64_t c = 0; c < channels; ++c)
                        for (int64_t t = 0; t < time; ++t) {
                            size_t j = c * time + t;
                            float gate = std::clamp(f(raw)[(c + channels) * time + t], -80.f, 80.f);
                            f(ff)[j] = f(raw)[j] / (1.f + std::exp(-gate));
                        }
                }
                value = add(adds[block][1], add(adds[block][0], transpose(ff), repeated), residual);
            }
            auto projected = session(bundle["decoder"]["projection"].s()).run({{"input.52", value}})[0];
            auto bias = decoderWeights.at("bias");
            for (size_t j = 0; j < elements(projected); ++j) mels.push_back(f(projected)[j] + f(bias)[j % 80]);
        }
        require(mels.size() == size_t(total) * 80);
        auto mel = zeros({1, 80, total});
        for (int64_t t = 0; t < total; ++t)
            for (int c = 0; c < 80; ++c) f(mel)[c * total + t] = mels[t * 80 + c] * .25f;
        auto samples = session(bundle["vocoder"].s())
                           .run({{"mel", mel},
                                 {"state1_in", zeros({1, 128})},
                                 {"state2_in", zeros({1, 64})},
                                 {"streaming_control", int64Tensor(2)}})[0];
        finite(samples);
        require(elements(samples) > 0);
        return std::vector<float>(f(samples), f(samples) + elements(samples));
    }
    std::map<std::string, Tensor> decoderWeights;

  public:
    Engine(const std::string &dir, bool win) : directory(dir), saturate(win) {
        opts.SetIntraOpNumThreads(1);
        opts.SetLogSeverityLevel(3);
        auto data = readFile(dir + "/bundle.json");
        bundle = Parser{data}.parse();
        require(bundle["version"].i() == 1);
        for (const auto &graph : bundle["graphs"].object) session(graph.first);
        for (auto &conf : bundle["encoder"]["steps"].array) {
            Step step;
            step.config = conf;
            if (conf["type"].s() == "lstm") {
                for (auto &m : conf["w"].array) step.w.push_back(matrix(m));
                for (auto &m : conf["r"].array) step.r.push_back(matrix(m));
                for (const auto &name : {"bias", "ws", "wz", "rs", "rz"}) step.weights[name] = load(conf[name]);
            }
            if (conf["type"].s() == "matmul") {
                step.w.push_back(matrix(conf["matrix"]));
                for (auto &w : conf["constants"].object) step.weights[w.first] = load(w.second);
            }
            steps.push_back(std::move(step));
        }
        // 卷积的常量已嵌入 ORT 子图；同时核验清单中的原始权重文件，保证包完整。
        for (size_t i = 0; i < 2; ++i) {
            decoderWeights["alpha" + std::to_string(i)] = load(bundle["decoder"]["blocks"][i]["alpha"]);
            for (size_t j = 0; j < 3; ++j) {
                auto &conf = bundle["decoder"]["blocks"][i]["conv"][j];
                decoderWeights["convW" + std::to_string(i) + std::to_string(j)] = load(conf["weights"]);
                decoderWeights["convB" + std::to_string(i) + std::to_string(j)] = load(conf["bias"]);
            }
        }
        decoderWeights["bias"] = load(bundle["decoder"]["bias"]);
    }
    std::vector<float> synthesize(const Json &chunk, const Json &silences, size_t sampleBudget) {
        auto phones = tensor({1, int64_t(chunk.array.size())}, ONNX_TENSOR_ELEMENT_DATA_TYPE_INT32);
        for (size_t i = 0; i < chunk.array.size(); ++i)
            phones->GetTensorMutableData<int32_t>()[i] =
                chunk[i].kind == Json::Bool ? int(chunk[i].number) : chunk[i].i();
        auto encoded = encode(phones);
        auto features = encoded[0];
        auto dims = shape(features);
        require(dims.size() == 3 && dims[0] == 1 && dims[1] > 0 && dims[2] == 256);
        finite(features);
        // 在声码器分配大数组之前实施同等采样预算，拒绝可预测的过长输出。
        require(size_t(dims[1]) <= sampleBudget / 300);
        auto samples = decode(features);
        require(samples.size() <= sampleBudget);
        if (silences.kind == Json::Null || silences.array.empty()) return samples;
        require(encoded.size() > 1 && elements(encoded[1]) == chunk.array.size());
        auto dur = encoded[1];
        auto type = dur->GetTensorTypeAndShapeInfo().GetElementType();
        std::vector<size_t> positions;
        size_t sum = 0;
        for (size_t i = 0; i < elements(dur); ++i) {
            double n = type == ONNX_TENSOR_ELEMENT_DATA_TYPE_INT64   ? double(dur->GetTensorData<int64_t>()[i])
                       : type == ONNX_TENSOR_ELEMENT_DATA_TYPE_INT32 ? double(dur->GetTensorData<int32_t>()[i])
                                                                     : double(f(dur)[i]);
            require(std::isfinite(n) && n >= 0 && n == std::floor(n) && n <= sampleBudget / 300);
            sum += size_t(n) * 300;
            positions.push_back(sum);
        }
        require(sum == samples.size());
        auto events = silences.array;
        std::stable_sort(events.begin(), events.end(),
                         [](const Json &a, const Json &b) { return a["phoneIndex"].i() < b["phoneIndex"].i(); });
        std::vector<float> output;
        size_t previous = 0;
        for (auto &event : events) {
            size_t position = positions.at(event["phoneIndex"].i()),
                   silence = size_t(std::floor(event["durationMs"].n() * 24 + .5));
            require(output.size() + position - previous + silence <= sampleBudget);
            output.insert(output.end(), samples.begin() + previous, samples.begin() + position);
            output.insert(output.end(), silence, 0.f);
            previous = position;
        }
        require(output.size() + samples.size() - previous <= sampleBudget);
        output.insert(output.end(), samples.begin() + previous, samples.end());
        return output;
    }
};
constexpr float rates[] = {0x1.555556p-2f,
                           0x1.555556p-2f,
                           0x1.555556p-2f,
                           0x1.555556p-2f,
                           0x1.99999cp-2f,
                           0x1.000000p-1f,
                           0x1.333334p-1f,
                           0x1.666668p-1f,
                           0x1.99999ap-1f,
                           0x1.ccccccp-1f,
                           1.f,
                           0x1.19999ap+0f,
                           0x1.333334p+0f,
                           0x1.4cccccp+0f,
                           0x1.666666p+0f,
                           0x1.800000p+0f,
                           0x1.999998p+0f,
                           0x1.b33334p+0f,
                           0x1.cccccep+0f,
                           0x1.e66666p+0f,
                           2.f};
std::vector<float> validate(const Json &request) {
    require(request.kind == Json::Object && request["id"].kind == Json::String);
    size_t chars = 0;
    for (unsigned char c : request["id"].str)
        if ((c & 192) != 128) ++chars;
    require(chars <= 64);
    auto &chunks = request["chunks"];
    require(chunks.kind == Json::Array && chunks.array.size() >= 1 && chunks.array.size() <= 256);
    auto &speed = request["speed"];
    int64_t value = request.object.count("speed") ? speed.i() : 0;
    require(value >= -10 && value <= 10);
    size_t total = 0;
    for (auto &chunk : chunks.array) {
        require(chunk.kind == Json::Array && chunk.array.size() >= 1 && chunk.array.size() <= 4096);
        bool hasInteger = false;
        for (auto &id : chunk.array) {
            // np.asarray 会把混合整数/布尔数组提升为整数；全布尔数组仍拒绝。
            if (id.kind == Json::Bool) continue;
            auto n = id.i();
            require(n >= 0 && n < 192);
            hasInteger = true;
        }
        require(hasInteger);
        total += chunk.array.size();
    }
    require(total <= 16384);
    auto &silences = request["silences"];
    double silenceTotal = 0;
    if (silences.kind != Json::Null) {
        require(silences.kind == Json::Array && silences.array.size() == chunks.array.size());
        for (size_t i = 0; i < chunks.array.size(); ++i) {
            auto &events = silences[i];
            require(events.kind == Json::Array && events.array.size() <= 4096);
            double sum = 0;
            for (auto &event : events.array) {
                require(event.kind == Json::Object);
                auto index = event["phoneIndex"].i();
                double ms = event["durationMs"].n();
                require(index >= 0 && size_t(index) < chunks[i].array.size() && ms >= 0 && ms <= 120000);
                sum += ms;
            }
            require(sum <= 120000);
            silenceTotal += sum;
        }
        require(silenceTotal <= 120000);
    }
    auto &segment = request["segmentRates"];
    if (segment.kind != Json::Null) require(segment.kind == Json::Array && segment.array.size() == chunks.array.size());
    std::vector<float> result;
    for (size_t i = 0; i < chunks.array.size(); ++i) {
        double ratio = segment.kind == Json::Null ? 1 : segment[i].n();
        require(ratio >= .1 && ratio <= 10);
        float rate = float(double(rates[value + 10]) * ratio);
        require(rate >= .1 && rate <= 10);
        result.push_back(rate);
    }
    return result;
}
std::vector<int16_t> sonicRate(std::vector<int16_t> &pcm, float rate) {
    if (rate == 1 || pcm.empty()) return pcm;
    std::unique_ptr<sonicStreamStruct, decltype(&sonicDestroyStream)> stream(sonicCreateStream(24000, 1),
                                                                             sonicDestroyStream);
    require(bool(stream));
    sonicSetQuality(stream.get(), 1);
    sonicSetSpeed(stream.get(), rate);
    require(sonicWriteShortToStream(stream.get(), pcm.data(), int(pcm.size())) && sonicFlushStream(stream.get()));
    int count = sonicSamplesAvailable(stream.get());
    require(count >= 0 && count <= 24000 * 60 * 30 * 10);
    std::vector<int16_t> out(count);
    require(sonicReadShortFromStream(stream.get(), out.data(), count) == count);
    return out;
}
std::string wav(const std::vector<int16_t> &pcm) {
    std::string out;
    auto word = [&](uint32_t n, int bytes) {
        for (int i = 0; i < bytes; ++i) out += char((n >> (i * 8)) & 255);
    };
    out += "RIFF";
    word(pcm.size() * 2 + 38, 4);
    out += "WAVEfmt ";
    word(18, 4);
    word(1, 2);
    word(1, 2);
    word(24000, 4);
    word(48000, 4);
    word(2, 2);
    word(16, 2);
    word(0, 2);
    out += "data";
    word(pcm.size() * 2, 4);
    for (int16_t n : pcm) word(uint16_t(n), 2);
    return out;
}
std::string base64(const std::string &bytes) {
    const char *table = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    std::string out;
    out.reserve((bytes.size() + 2) / 3 * 4);
    for (size_t i = 0; i < bytes.size(); i += 3) {
        uint32_t n = uint8_t(bytes[i]) << 16;
        if (i + 1 < bytes.size()) n |= uint8_t(bytes[i + 1]) << 8;
        if (i + 2 < bytes.size()) n |= uint8_t(bytes[i + 2]);
        out += table[n >> 18];
        out += table[(n >> 12) & 63];
        out += i + 1 < bytes.size() ? table[(n >> 6) & 63] : '=';
        out += i + 2 < bytes.size() ? table[n & 63] : '=';
    }
    return out;
}
std::string synthesize(Engine &engine, const Json &request, const std::vector<float> &speed) {
    std::vector<int16_t> output;
    size_t total = 0;
    auto &chunks = request["chunks"];
    require(chunks.array.size() <= 64);
    bool ssml = request["silences"].kind != Json::Null || request["segmentRates"].kind != Json::Null;
    for (size_t index = 0; index < chunks.array.size(); ++index) {
        auto &silence = request["silences"].kind == Json::Null ? request["silences"] : request["silences"][index];
        auto samples = engine.synthesize(chunks[index], silence, 24000 * 120 - total);
        total += samples.size();
        require(total <= 24000 * 120);
        std::vector<int16_t> pcm(samples.size());
        for (size_t i = 0; i < samples.size(); ++i) {
            float scaled = std::clamp(samples[i], -1.f, 1.f) * 32767.f;
            pcm[i] = int16_t(ssml ? scaled : std::nearbyint(scaled));
        }
        if (ssml && pcm.size() >= 300) {
            std::fill_n(pcm.begin(), 300, 0);
            std::fill(pcm.end() - 300, pcm.end(), 0);
        }
        auto converted = sonicRate(pcm, speed[index]);
        require(output.size() + converted.size() <= (16 * 1024 * 1024 - 46) / 2);
        output.insert(output.end(), converted.begin(), converted.end());
    }
    return wav(output);
}
} // namespace
int main() {
    std::ios::sync_with_stdio(false);
    std::unique_ptr<Engine> engine;
    try {
        const char *dir = std::getenv("TTS_CPU_BUNDLE_DIR");
        require(dir && *dir);
        std::string flag = std::getenv("TTS_CPU_WIN_SATURATE") ? std::getenv("TTS_CPU_WIN_SATURATE") : "1";
        auto first = flag.find_first_not_of(" \t\r\n"), last = flag.find_last_not_of(" \t\r\n");
        flag = first == std::string::npos ? "" : flag.substr(first, last - first + 1);
        std::transform(flag.begin(), flag.end(), flag.begin(), [](unsigned char c) { return std::tolower(c); });
        engine = std::make_unique<Engine>(dir, flag != "0" && flag != "false" && flag != "off");
    } catch (...) {
        std::cout << "{\"type\":\"fatal\",\"error\":\"CPU 初始化失败，请检查预解密模型包与运行依赖\"}" << std::endl;
        return 1;
    }
    std::cout << "{\"type\":\"ready\"}" << std::endl;
    while (true) {
        // 有界逐行读取，包含换行计数，与 Python readline(limit+1) 的退出边界一致。
        std::string line;
        char c;
        while (std::cin.get(c)) {
            line += c;
            if (line.size() > 256 * 1024) return 1;
            if (c == '\n') break;
        }
        if (line.empty()) return 0;
        Json request;
        try {
            request = Parser{line}.parse();
            auto speed = validate(request);
            auto audio = synthesize(*engine, request, speed);
            std::cout << "{\"id\":" << quote(request["id"].s()) << ",\"audio\":" << quote(base64(audio)) << "}"
                      << std::endl;
        } catch (...) {
            std::string id = request.kind == Json::Object ? dump(request["id"]) : "null";
            std::cout << "{\"id\":" << id << ",\"error\":\"CPU 合成失败\"}" << std::endl;
            return 1;
        }
    }
}
