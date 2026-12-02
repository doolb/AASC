// SenseVoice 只读权重共享：保留原始 ONNX，多个独立线程配置的 session 复用权重与预打包缓存。
#ifndef AASC_SHARED_SENSEVOICE_WEIGHTS_H_
#define AASC_SHARED_SENSEVOICE_WEIGHTS_H_

#include <fcntl.h>
#include <sys/mman.h>
#include <sys/stat.h>
#include <unistd.h>

#include <cstdint>
#include <cstring>
#include <cstdlib>
#include <limits>
#include <map>
#include <memory>
#include <mutex>
#include <sstream>
#include <stdexcept>
#include <string>
#include <vector>

#include "onnxruntime_cxx_api.h"

namespace aasc_asr_shared {

// 只读取 protobuf 的边界和已知 ONNX 字段；未知字段按 wire type 跳过，不依赖 protobuf 动态库。
struct Field {
  uint32_t number;
  uint32_t wire;
  uint64_t value;
  const uint8_t* data;
  size_t size;
};

class Reader {
 public:
  Reader(const void* data, size_t size)
      : cursor_(static_cast<const uint8_t*>(data)), end_(cursor_ + size) {}

  bool empty() const { return cursor_ == end_; }

  uint64_t Varint() {
    uint64_t value = 0;
    for (unsigned shift = 0; shift < 70; shift += 7) {
      if (cursor_ == end_) throw std::runtime_error("ONNX varint truncated");
      const uint8_t byte = *cursor_++;
      if (shift == 63 && byte > 1) throw std::runtime_error("ONNX varint overflow");
      value |= static_cast<uint64_t>(byte & 127) << shift;
      if (!(byte & 128)) return value;
    }
    throw std::runtime_error("ONNX varint overflow");
  }

  Field Next() {
    const uint64_t tag = Varint();
    if ((tag >> 3) == 0 || (tag >> 3) > 0x1fffffff) {
      throw std::runtime_error("ONNX invalid field number");
    }
    Field field{static_cast<uint32_t>(tag >> 3), static_cast<uint32_t>(tag & 7), 0, nullptr, 0};
    switch (field.wire) {
      case 0: field.value = Varint(); return field;
      case 1: field.size = 8; break;
      case 2: {
        const auto length = Varint();
        if (length > static_cast<uint64_t>(end_ - cursor_)) {
          throw std::runtime_error("ONNX field exceeds buffer");
        }
        field.size = static_cast<size_t>(length);
        break;
      }
      case 5: field.size = 4; break;
      default: throw std::runtime_error("ONNX unsupported wire type");
    }
    if (field.size > static_cast<size_t>(end_ - cursor_)) {
      throw std::runtime_error("ONNX fixed field truncated");
    }
    field.data = cursor_;
    cursor_ += field.size;
    return field;
  }

 private:
  const uint8_t* cursor_;
  const uint8_t* end_;
};

struct TensorView {
  std::string name;
  std::vector<int64_t> shape;
  ONNXTensorElementDataType type = ONNX_TENSOR_ELEMENT_DATA_TYPE_UNDEFINED;
  const uint8_t* data = nullptr;
  size_t bytes = 0;
};

inline size_t ElementBytes(ONNXTensorElementDataType type) {
  switch (type) {
    case ONNX_TENSOR_ELEMENT_DATA_TYPE_FLOAT:
    case ONNX_TENSOR_ELEMENT_DATA_TYPE_INT32:
    case ONNX_TENSOR_ELEMENT_DATA_TYPE_UINT32: return 4;
    case ONNX_TENSOR_ELEMENT_DATA_TYPE_UINT8:
    case ONNX_TENSOR_ELEMENT_DATA_TYPE_INT8:
    case ONNX_TENSOR_ELEMENT_DATA_TYPE_BOOL: return 1;
    case ONNX_TENSOR_ELEMENT_DATA_TYPE_UINT16:
    case ONNX_TENSOR_ELEMENT_DATA_TYPE_INT16:
    case ONNX_TENSOR_ELEMENT_DATA_TYPE_FLOAT16:
    case ONNX_TENSOR_ELEMENT_DATA_TYPE_BFLOAT16: return 2;
    case ONNX_TENSOR_ELEMENT_DATA_TYPE_INT64:
    case ONNX_TENSOR_ELEMENT_DATA_TYPE_UINT64:
    case ONNX_TENSOR_ELEMENT_DATA_TYPE_DOUBLE: return 8;
    default: return 0;
  }
}

inline TensorView ReadTensor(const Field& initializer) {
  TensorView result;
  Reader reader(initializer.data, initializer.size);
  while (!reader.empty()) {
    const auto field = reader.Next();
    if (field.number == 1 && field.wire == 0) {
      result.shape.push_back(static_cast<int64_t>(field.value));
    } else if (field.number == 1 && field.wire == 2) {
      Reader dimensions(field.data, field.size);
      while (!dimensions.empty()) result.shape.push_back(static_cast<int64_t>(dimensions.Varint()));
    } else if (field.number == 2 && field.wire == 0) {
      result.type = static_cast<ONNXTensorElementDataType>(field.value);
    } else if (field.number == 8 && field.wire == 2) {
      result.name.assign(reinterpret_cast<const char*>(field.data), field.size);
    } else if (field.number == 9 && field.wire == 2) {
      if (result.data) throw std::runtime_error("ONNX duplicate raw_data");
      result.data = field.data;
      result.bytes = field.size;
    }
  }
  // 非 raw_data 的标量和未支持类型继续由 ORT 自己加载，不伪造外部权重。
  const size_t element_bytes = ElementBytes(result.type);
  if (!result.data || result.bytes == 0 || element_bytes == 0) return {};
  if (result.name.empty() || result.name.find('\0') != std::string::npos) {
    throw std::runtime_error("ONNX initializer has invalid name");
  }
  size_t expected = element_bytes;
  for (const int64_t dimension : result.shape) {
    if (dimension <= 0 || static_cast<uint64_t>(dimension) > std::numeric_limits<size_t>::max() / expected) {
      throw std::runtime_error("ONNX initializer shape overflow");
    }
    expected *= static_cast<size_t>(dimension);
  }
  if (expected != result.bytes) throw std::runtime_error("ONNX initializer byte count mismatch");
  return result;
}

inline std::vector<TensorView> ReadInitializers(const void* data, size_t size) {
  std::vector<TensorView> result;
  std::map<std::string, bool> names;
  Reader model(data, size);
  bool graph_seen = false;
  while (!model.empty()) {
    const auto field = model.Next();
    if (field.number != 7 || field.wire != 2) continue;
    if (graph_seen) throw std::runtime_error("ONNX duplicate graph");
    graph_seen = true;
    Reader graph(field.data, field.size);
    while (!graph.empty()) {
      const auto child = graph.Next();
      if (child.number != 5 || child.wire != 2) continue;
      auto tensor = ReadTensor(child);
      if (!tensor.data) continue;
      if (!names.emplace(tensor.name, true).second) throw std::runtime_error("ONNX duplicate initializer");
      result.push_back(std::move(tensor));
    }
  }
  if (!graph_seen) throw std::runtime_error("ONNX graph missing");
  return result;
}

inline void AppendVarint(std::vector<uint8_t>& output, uint64_t value) {
  while (value >= 128) { output.push_back(static_cast<uint8_t>(value & 127) | 128); value >>= 7; }
  output.push_back(static_cast<uint8_t>(value));
}

inline void AppendBlob(std::vector<uint8_t>& output, uint32_t number, const void* data, size_t size) {
  AppendVarint(output, (number << 3) | 2);
  AppendVarint(output, size);
  const auto* bytes = static_cast<const uint8_t*>(data);
  if (size != 0) output.insert(output.end(), bytes, bytes + size);
}

inline void AppendField(std::vector<uint8_t>& output, const Field& field) {
  if (field.wire == 2) { AppendBlob(output, field.number, field.data, field.size); return; }
  AppendVarint(output, (field.number << 3) | field.wire);
  if (field.wire == 0) AppendVarint(output, field.value);
  else output.insert(output.end(), field.data, field.data + field.size);
}

inline void AppendExternalEntry(std::vector<uint8_t>& output, const std::string& key, const std::string& value) {
  std::vector<uint8_t> entry;
  AppendBlob(entry, 1, key.data(), key.size());
  AppendBlob(entry, 2, value.data(), value.size());
  AppendBlob(output, 13, entry.data(), entry.size());
}

// 给 session 的只是轻量 ONNX 元数据，权重位置引用原文件的真实偏移。
// 不能直接把 raw_data 清空：那是不合法的 TensorProto，也会让 ORT 在校验阶段拒绝模型。
inline std::vector<uint8_t> SessionModel(const void* data, size_t size, const std::string& filename) {
  std::vector<uint8_t> output;
  Reader model(data, size);
  while (!model.empty()) {
    const auto field = model.Next();
    if (field.number != 7 || field.wire != 2) { AppendField(output, field); continue; }
    std::vector<uint8_t> graph_bytes;
    Reader graph(field.data, field.size);
    while (!graph.empty()) {
      const auto child = graph.Next();
      if (child.number != 5 || child.wire != 2) { AppendField(graph_bytes, child); continue; }
      const auto view = ReadTensor(child);
      if (!view.data) { AppendField(graph_bytes, child); continue; }
      std::vector<uint8_t> tensor;
      Reader properties(child.data, child.size);
      while (!properties.empty()) {
        const auto property = properties.Next();
        if (property.number == 9 && property.wire == 2) continue;
        if (property.number == 13 || (property.number == 14 && property.value != 0)) {
          throw std::runtime_error("ONNX raw initializer contains external data");
        }
        if (property.number != 14) AppendField(tensor, property);
      }
      AppendVarint(tensor, 14 << 3); AppendVarint(tensor, 1);
      const auto offset = static_cast<size_t>(view.data - static_cast<const uint8_t*>(data));
      AppendExternalEntry(tensor, "location", filename);
      AppendExternalEntry(tensor, "offset", std::to_string(offset));
      AppendExternalEntry(tensor, "length", std::to_string(view.bytes));
      AppendBlob(graph_bytes, 5, tensor.data(), tensor.size());
    }
    AppendBlob(output, 7, graph_bytes.data(), graph_bytes.size());
  }
  return output;
}

class MappedModel {
 public:
  explicit MappedModel(const std::string& path) {
    const int fd = open(path.c_str(), O_RDONLY | O_CLOEXEC | O_NOFOLLOW);
    if (fd < 0) throw std::runtime_error("Cannot open shared ASR model");
    struct ScopedFd { int value; ~ScopedFd() { close(value); } } descriptor{fd};
    std::unique_ptr<char, decltype(&std::free)> canonical(realpath(path.c_str(), nullptr), &std::free);
    if (!canonical) throw std::runtime_error("Cannot resolve shared ASR model");
    const std::string absolute(canonical.get());
    const size_t slash = absolute.find_last_of('/');
    folder_ = slash == 0 ? "/" : absolute.substr(0, slash);
    filename_ = absolute.substr(slash + 1);
    struct stat info {};
    if (fstat(fd, &info) != 0 || !S_ISREG(info.st_mode) || info.st_size <= 0 ||
        static_cast<uint64_t>(info.st_size) > std::numeric_limits<size_t>::max()) {
      throw std::runtime_error("Invalid shared ASR model file");
    }
    size_ = static_cast<size_t>(info.st_size);
    std::ostringstream identity;
    identity << info.st_dev << ':' << info.st_ino << ':' << info.st_size << ':'
             << info.st_mtim.tv_sec << ':' << info.st_mtim.tv_nsec;
    identity_ = identity.str();
    data_ = mmap(nullptr, size_, PROT_READ, MAP_PRIVATE, fd, 0);
    if (data_ == MAP_FAILED) throw std::runtime_error("Cannot map shared ASR model");
  }
  ~MappedModel() { if (data_ != MAP_FAILED) munmap(data_, size_); }
  MappedModel(const MappedModel&) = delete;
  MappedModel& operator=(const MappedModel&) = delete;
  const void* data() const { return data_; }
  size_t size() const { return size_; }
  const std::string& identity() const { return identity_; }
  const std::string& folder() const { return folder_; }
  const std::string& filename() const { return filename_; }
  void DiscardResidentPages() const {
    // 预打包后不必让完整序列化模型一直驻留。只读映射地址仍有效，实际权重读取可重新按需缺页。
    // 失败只影响内存回收效率，不能改变模型内容或让识别失败。
    madvise(data_, size_, MADV_DONTNEED);
  }

 private:
  void* data_ = MAP_FAILED;
  size_t size_ = 0;
  std::string identity_;
  std::string folder_;
  std::string filename_;
};

class SharedWeights {
 public:
  explicit SharedWeights(std::unique_ptr<MappedModel> mapping)
      : mapping_(std::move(mapping)), prepacked_{} {
    const auto memory = Ort::MemoryInfo::CreateCpu(OrtDeviceAllocator, OrtMemTypeDefault);
    for (auto& view : ReadInitializers(mapping_->data(), mapping_->size())) {
      auto value = Ort::Value::CreateTensor(memory, const_cast<uint8_t*>(view.data), view.bytes,
                                           view.shape.data(), view.shape.size(), view.type);
      bytes_ += view.bytes;
      tensors_.emplace_back(std::move(view.name), std::move(value));
    }
    if (tensors_.empty()) throw std::runtime_error("No shareable ASR initializers");
    session_model_ = SessionModel(mapping_->data(), mapping_->size(), mapping_->filename());
  }

  std::unique_ptr<Ort::Session> CreateSession(Ort::Env& environment, const Ort::SessionOptions& options) {
    // 同一缓存的 session 初始化串行进行；推理不持有这个锁，也不修改权重。
    std::lock_guard<std::mutex> guard(session_mutex_);
    auto configured = options.Clone();
    // 核组线程用于算子内部并行；图按顺序执行，避免额外再创建一组 inter-op 线程。
    configured.SetInterOpNumThreads(1);
    configured.SetExecutionMode(ORT_SEQUENTIAL);
    configured.AddConfigEntry("session.model_external_initializers_file_folder_path", mapping_->folder().c_str());
    for (const auto& tensor : tensors_) configured.AddInitializer(tensor.first.c_str(), tensor.second);
    auto session = std::make_unique<Ort::Session>(environment, session_model_.data(), session_model_.size(), configured, prepacked_);
    mapping_->DiscardResidentPages();
    return session;
  }
  const void* data() const { return mapping_->data(); }
  size_t size() const { return mapping_->size(); }
  size_t bytes() const { return bytes_; }
  size_t count() const { return tensors_.size(); }

 private:
  // 成员按逆序销毁：先释放 OrtValue 和预打包容器，最后才解除底层只读映射。
  std::unique_ptr<MappedModel> mapping_;
  std::vector<uint8_t> session_model_;
  Ort::PrepackedWeightsContainer prepacked_;
  std::vector<std::pair<std::string, Ort::Value>> tensors_;
  size_t bytes_ = 0;
  std::mutex session_mutex_;
};

struct Registry {
  std::mutex mutex;
  std::map<std::string, std::weak_ptr<SharedWeights>> models;
};

inline Registry& Models() { static Registry registry; return registry; }

inline std::shared_ptr<SharedWeights> Acquire(const std::string& path) {
  auto mapping = std::make_unique<MappedModel>(path);
  const std::string key = mapping->identity();
  auto& registry = Models();
  std::lock_guard<std::mutex> guard(registry.mutex);
  for (auto it = registry.models.begin(); it != registry.models.end();) {
    if (it->second.expired()) it = registry.models.erase(it); else ++it;
  }
  const auto found = registry.models.find(key);
  if (found != registry.models.end()) {
    if (auto live = found->second.lock()) return live;
  }
  auto weights = std::make_shared<SharedWeights>(std::move(mapping));
  registry.models[key] = weights;
  return weights;
}

inline std::string SnapshotJson() {
  auto& registry = Models();
  std::lock_guard<std::mutex> guard(registry.mutex);
  size_t models = 0, bytes = 0, initializers = 0;
  for (const auto& entry : registry.models) {
    if (auto model = entry.second.lock()) {
      ++models;
      bytes += model->bytes();
      initializers += model->count();
    }
  }
  std::ostringstream json;
  json << "{\"available\":true,\"modelCount\":" << models
       << ",\"initializerBytes\":" << bytes << ",\"initializerCount\":" << initializers << '}';
  return json.str();
}

}  // namespace aasc_asr_shared
#endif
