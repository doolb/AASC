// 原生共享资源的边界和生命周期回归；使用小型 protobuf 夹具，不依赖模型文件或 Android。
#include <cassert>
#include <cstdio>
#include <fstream>
#include <iostream>
#include <cmath>
#include <future>
#include <iomanip>
#include <thread>
#include "shared-sensevoice-weights.h"

using Bytes = std::vector<uint8_t>;
void Varint(Bytes& out, uint64_t value) {
  while (value >= 128) { out.push_back((value & 127) | 128); value >>= 7; }
  out.push_back(value);
}
void Blob(Bytes& out, int number, const Bytes& bytes) {
  Varint(out, (number << 3) | 2); Varint(out, bytes.size()); out.insert(out.end(), bytes.begin(), bytes.end());
}
Bytes Model(const Bytes& tensor, bool duplicate = false) {
  Bytes graph, model;
  Blob(graph, 5, tensor); if (duplicate) Blob(graph, 5, tensor);
  Blob(model, 7, graph); return model;
}
Bytes Tensor() {
  Bytes out;
  Blob(out, 1, Bytes{2});
  Varint(out, 2 << 3); Varint(out, 1);
  Blob(out, 8, Bytes{'w'});
  Blob(out, 9, Bytes{0, 0, 128, 63, 0, 0, 0, 64});
  return out;
}
template <typename T> void Reject(T action) {
  bool rejected = false;
  try { action(); } catch (const std::exception&) { rejected = true; }
  assert(rejected);
}
void Write(const std::string& file, const Bytes& bytes) {
  std::ofstream output(file, std::ios::binary);
  output.write(reinterpret_cast<const char*>(bytes.data()), bytes.size());
}
std::vector<float> DecodeFeatures(Ort::Session& session) {
  auto memory = Ort::MemoryInfo::CreateCpu(OrtArenaAllocator, OrtMemTypeDefault);
  std::vector<float> features(100 * 560, 0);
  int32_t length = 100, language = 0, normalization = 15;
  const int64_t feature_shape[] = {1, 100, 560}, scalar_shape[] = {1};
  std::vector<Ort::Value> inputs;
  inputs.emplace_back(Ort::Value::CreateTensor<float>(memory, features.data(), features.size(), feature_shape, 3));
  for (auto* input : {&length, &language, &normalization}) {
    inputs.emplace_back(Ort::Value::CreateTensor<int32_t>(memory, input, 1, scalar_shape, 1));
  }
  const char* names[] = {"x", "x_length", "language", "text_norm"};
  const char* outputs[] = {"logits"};
  auto result = session.Run({}, names, inputs.data(), inputs.size(), outputs, 1);
  const auto count = result[0].GetTensorTypeAndShapeInfo().GetElementCount();
  const auto* data = result[0].GetTensorData<float>();
  return {data, data + count};
}

void RealModel(const char* file) {
  using namespace aasc_asr_shared;
  auto weights = Acquire(file);
  Ort::Env environment(ORT_LOGGING_LEVEL_ERROR, "asr-shared-test");
  Ort::SessionOptions single;
  single.SetIntraOpNumThreads(1); single.SetInterOpNumThreads(1);
  // 先从独立加载的真实模型取得完整 logits，不能只比较四舍五入后的总和。
  auto baseline = std::make_unique<Ort::Session>(environment, weights->data(), weights->size(), single);
  auto expected = DecodeFeatures(*baseline);
  baseline.reset();
  auto big = weights->CreateSession(environment, single);
  Ort::SessionOptions parallel;
  parallel.SetIntraOpNumThreads(4); parallel.SetInterOpNumThreads(1);
  auto little = weights->CreateSession(environment, parallel);
  auto first = std::async(std::launch::async, [&] { return DecodeFeatures(*big); });
  auto second = std::async(std::launch::async, [&] { return DecodeFeatures(*little); });
  float max_difference = 0;
  for (auto* future : {&first, &second}) {
    const auto actual = future->get();
    assert(actual.size() == expected.size());
    for (size_t i = 0; i < actual.size(); ++i) {
      assert(std::isfinite(actual[i]) && std::isfinite(expected[i]));
      max_difference = std::max(max_difference, std::abs(actual[i] - expected[i]));
    }
  }
  assert(max_difference <= 0.001f);
  std::cout << "真实模型单线程/四线程并发与独立会话逐元素对照通过，maxAbsDiff=" << max_difference
            << ", sharedInitializerBytes=" << weights->bytes() << '\n';
}

long PssKiB() {
  std::ifstream status("/proc/self/smaps_rollup");
  std::string line;
  while (std::getline(status, line)) if (line.rfind("Pss:", 0) == 0) return std::stol(line.substr(4));
  throw std::runtime_error("Cannot read process PSS");
}

void MemoryProof(const std::string& mode, const char* file) {
  using namespace aasc_asr_shared;
  if (mode != "shared" && mode != "independent") throw std::runtime_error("Invalid memory proof mode");
  Ort::Env environment(ORT_LOGGING_LEVEL_ERROR, "asr-memory-proof");
  auto weights = mode == "shared" ? Acquire(file) : nullptr;
  std::vector<std::unique_ptr<Ort::Session>> sessions;
  for (int threads : {1, 4, 1}) {
    Ort::SessionOptions options;
    options.SetIntraOpNumThreads(threads); options.SetInterOpNumThreads(1);
    if (weights) {
      sessions.emplace_back(weights->CreateSession(environment, options));
    } else {
      // 对照组每次加载结束就解除源模型映射；不能保留一份无用映射抬高独立加载的 PSS。
      MappedModel transient(file);
      sessions.emplace_back(std::make_unique<Ort::Session>(environment, transient.data(), transient.size(), options));
    }
    double sum = 0;
    { auto logits = DecodeFeatures(*sessions.back()); for (float value : logits) sum += value; }
    std::cout << "{\"mode\":\"" << mode << "\",\"sessions\":" << sessions.size()
              << ",\"threads\":" << threads << ",\"sum\":" << std::setprecision(17) << sum
              << ",\"pssKiB\":" << PssKiB() << "}" << std::endl;
  }
}

int main(int argc, char** argv) {
  using namespace aasc_asr_shared;
  if (argc == 4 && std::string(argv[1]) == "--memory") {
    MemoryProof(argv[2], argv[3]);
    return 0;
  }
  auto model = Model(Tensor());
  auto views = ReadInitializers(model.data(), model.size());
  assert(views.size() == 1 && views[0].bytes == 8 && views[0].shape == std::vector<int64_t>{2});
  for (const Bytes& invalid : {Bytes{0x80}, Bytes{0}, Bytes{0x3a, 0xff, 0xff}, Bytes{0x3d, 0}, Bytes(12, 0xff)}) {
    Reject([&] { ReadInitializers(invalid.data(), invalid.size()); });
  }
  auto duplicate = Model(Tensor(), true);
  Reject([&] { ReadInitializers(duplicate.data(), duplicate.size()); });
  auto malformed_tensor = Tensor(); malformed_tensor[2] = 3;
  auto mismatch = Model(malformed_tensor);
  Reject([&] { ReadInitializers(mismatch.data(), mismatch.size()); });
  char name[] = "/tmp/aasc-asr-weights-XXXXXX";
  const int fd = mkstemp(name); assert(fd >= 0); close(fd);
  Write(name, model);
  {
    auto first = Acquire(name);
    auto second = Acquire(name);
    assert(first == second && first->bytes() == 8);
    std::vector<std::shared_ptr<SharedWeights>> concurrent(12);
    std::vector<std::thread> callers;
    for (size_t i = 0; i < concurrent.size(); ++i) callers.emplace_back([&, i] { concurrent[i] = Acquire(name); });
    for (auto& caller : callers) caller.join();
    for (auto& value : concurrent) assert(value == first);
    // 原子替换模型时必须创建新的资源；旧会话持有的映射不随文件名替换而失效。
    const std::string replacement = std::string(name) + ".replacement";
    Write(replacement, model); assert(rename(replacement.c_str(), name) == 0);
    auto updated = Acquire(name);
    assert(updated != first && first->bytes() == 8);
    assert(SnapshotJson().find("\"modelCount\":2") != std::string::npos);
    const std::string link = std::string(name) + ".link";
    assert(symlink(name, link.c_str()) == 0);
    Reject([&] { Acquire(link); });
    unlink(link.c_str());
  }
  unlink(name);
  assert(SnapshotJson().find("\"modelCount\":0") != std::string::npos);
  std::cout << "ASR 原生解析边界、并发复用、文件换代与生命周期测试通过\n";
  if (argc == 2) RealModel(argv[1]);
}
