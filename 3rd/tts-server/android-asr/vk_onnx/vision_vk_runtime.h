#pragma once
#include "vision_onnx_loader.h"
#include <vulkan/vulkan.h>
#include <memory>
#include <string>
#include <unordered_map>
#include <vector>

struct VisionVkBuf {
    VkBuffer buf = VK_NULL_HANDLE;
    VkDeviceMemory mem = VK_NULL_HANDLE;
    VkDeviceSize size = 0;
    void* mapped = nullptr;
};

struct VisionVkPipeline {
    VkDescriptorSetLayout dsl = VK_NULL_HANDLE;
    VkPipelineLayout pl = VK_NULL_HANDLE;
    VkPipeline pipe = VK_NULL_HANDLE;
};

// 共享的硬件 Vulkan 计算上下文（供 YOLO11 与 RapidOCR 多模型会话复用同一设备与 8 条管线）
class VisionVkContext {
public:
    ~VisionVkContext();

    bool init();
    void destroy();

    bool create_buffer(VkDeviceSize size, VkBufferUsageFlags usage,
                       VkMemoryPropertyFlags props, VisionVkBuf& out) const;
    void destroy_buffer(VisionVkBuf& b) const;
    bool upload_device_local(const void* data, VkDeviceSize size, VisionVkBuf& dst);

    VkDevice device() const { return dev_; }
    VkQueue queue() const { return queue_; }
    VkCommandBuffer cmd() const { return cmd_; }
    VkFence fence() const { return fence_; }
    const std::string& device_name() const { return device_name_; }
    bool has_fp16() const { return has_fp16_; }
    VkDeviceSize ssbo_align() const { return ssbo_align_; }

    VisionVkPipeline p_conv2d;
    VisionVkPipeline p_conv2d_dw;
    VisionVkPipeline p_matmul;
    VisionVkPipeline p_pool;
    VisionVkPipeline p_elem;
    VisionVkPipeline p_reduce;
    VisionVkPipeline p_tensor;
    VisionVkPipeline p_conv_tr;

    // NC4HW4-FP16 快速路径管线（硬件支持 shaderFloat16 + storageBuffer16BitAccess 时启用）
    VisionVkPipeline p_pack_nc4;
    VisionVkPipeline p_conv2d_nc4;
    VisionVkPipeline p_conv2d_nc4_s1;
    VisionVkPipeline p_conv2d_dw_nc4;
    VisionVkPipeline p_conv_tr_nc4;
    VisionVkPipeline p_elem_nc4;

private:
    bool create_pipeline(const uint32_t* spv, size_t spv_bytes,
                         int num_bindings, uint32_t pc_size, VisionVkPipeline& out);
    void destroy_pipeline(VisionVkPipeline& p);

    VkInstance inst_ = VK_NULL_HANDLE;
    VkPhysicalDevice phys_ = VK_NULL_HANDLE;
    VkDevice dev_ = VK_NULL_HANDLE;
    VkQueue queue_ = VK_NULL_HANDLE;
    uint32_t qfamily_ = 0;
    VkCommandPool cmd_pool_ = VK_NULL_HANDLE;
    VkCommandBuffer cmd_ = VK_NULL_HANDLE;
    VkFence fence_ = VK_NULL_HANDLE;
    std::string device_name_;
    bool has_fp16_ = false;
    VkDeviceSize ssbo_align_ = 256;
};

// 单个 ONNX 模型的 Vulkan Compute 执行会话（支持动态 Shape 推导与激活显存池复用）
class VisionVkSession {
public:
    ~VisionVkSession();

    bool load(VisionVkContext* ctx, const std::string& onnx_path);
    void destroy();

    bool run(const float* input_data, const std::vector<int64_t>& input_dims,
             std::vector<float>& output_data, std::vector<int64_t>& output_dims,
             double* gpu_ms = nullptr);

    const VisionOnnxModel& model() const { return model_; }

private:
    struct ConvPackedInfo {
        int w_off = 0; // uint32 offset in buf_w16_ (NCHW fallback)
        int b_off = -1; // float offset in buf_bias_ (NCHW fallback)
        VkDeviceSize w_nc4_byte_off = 0;
        VkDeviceSize w_nc4_bytes = 0;
        VkDeviceSize b_nc4_byte_off = 0;
        VkDeviceSize b_nc4_bytes = 0;
        bool has_bias = false;
        int oc = 0, ic = 0, kh = 1, kw = 1, group = 1;
    };

    struct TensorSlot {
        std::vector<int64_t> dims;
        int buf_idx = -1;          // >=0: act_pool_[buf_idx], -2: const_bufs_
        VkBuffer vk_buf = VK_NULL_HANDLE;
        bool is_int_const = false;
        std::vector<int64_t> host_i64;
        bool is_nc4 = false;       // true: NC4HW4 f16vec4, false: NCHW FP32
        VkBuffer vk_buf_alt = VK_NULL_HANDLE; // 跨布局边界按需转换后的缓存缓冲
    };

    struct LayoutConvOp {
        size_t before_node = 0; // 在第 before_node 个节点前执行
        int mode = 0;           // 0: NCHW->NC4HW4, 1: NC4HW4->NCHW
        VkBuffer nchw_buf = VK_NULL_HANDLE;
        VkBuffer nc4_buf = VK_NULL_HANDLE;
        int C = 1, H = 1, W = 1, C4 = 1;
    };

    bool rebuild_plan(const std::vector<int64_t>& input_dims);
    VkDescriptorSet alloc_ds(VkDescriptorSetLayout dsl, const std::vector<VkBuffer>& bufs);
    VkDescriptorSet alloc_ds_ranges(VkDescriptorSetLayout dsl, const std::vector<VkDescriptorBufferInfo>& infos);

    VisionVkContext* ctx_ = nullptr;
    VisionOnnxModel model_;

    VisionVkBuf buf_w16_;
    VisionVkBuf buf_bias_;
    VisionVkBuf buf_w_nc4_;
    VisionVkBuf buf_b_nc4_;
    std::unordered_map<size_t, ConvPackedInfo> conv_info_;
    std::unordered_map<std::string, VisionVkBuf> const_bufs_;
    std::unordered_map<std::string, VisionVkBuf> const_bufs_nc4_;

    // 动态 Shape 缓存计划（输入尺寸不变时完全零分配复用）
    std::vector<int64_t> cached_input_dims_;
    VkDescriptorPool desc_pool_ = VK_NULL_HANDLE;
    std::vector<VisionVkBuf> act_pool_;
    std::unordered_map<std::string, TensorSlot> slots_;
    std::vector<bool> node_use_nc4_;
    std::vector<LayoutConvOp> layout_ops_;
    VisionVkBuf buf_io_in_;
    VisionVkBuf buf_io_out_;
    std::vector<int64_t> cached_output_dims_;
    size_t cached_output_numel_ = 0;
    std::vector<VkDescriptorSet> node_ds_; // 供录制时复用，或按需分配
};
