#pragma once
#include "onnx_loader.h"
#include <vulkan/vulkan.h>
#include <vector>
#include <cstdint>

struct VkBufferAlloc {
    VkBuffer buf = VK_NULL_HANDLE;
    VkDeviceMemory mem = VK_NULL_HANDLE;
    VkDeviceSize size = 0;
    void* mapped = nullptr;
    bool coherent = false;
};

struct ProfileBreakdown {
    double embed_ms = 0;
    double layernorm_ms = 0;
    double qlinear_qkv_ms = 0;
    double mha_qk_ms = 0;
    double mha_pv_ms = 0;
    double fsmn_ms = 0;
    double qlinear_out_ms = 0;
    double qlinear_ff1_ms = 0;
    double qlinear_ff2_ms = 0;
    double ctc_ms = 0;
    double total_gpu_ms = 0;
};

enum class GpuTier {
    FP32 = 0,
    FP16 = 1,
    INT8_DOT = 2,
};

class VkSenseVoiceRuntime {
public:
    VkSenseVoiceRuntime() = default;
    ~VkSenseVoiceRuntime();

    // Probe device Vulkan extensions/properties before loading ONNX so weights pack in optimal layout.
    static GpuTier probe_gpu_tier(bool allow_int8_dot = true, bool allow_fp16 = true,
                                  bool force_int8_unaccelerated = false, std::string* diag_out = nullptr);

    bool init(const SenseVoiceModel& model, uint32_t initial_max_T, GpuTier tier,
              bool pure_device_local_weights = false, bool low_priority = false);
    bool run(const float* x_in, uint32_t T_raw, uint32_t lang_id, uint32_t text_norm_id,
             std::vector<float>& logits_out, bool profile = false, ProfileBreakdown* prof = nullptr);
    void destroy();

    const char* device_name() const { return device_name_; }
    GpuTier active_tier() const { return active_tier_; }
    bool using_fp16() const { return active_tier_ == GpuTier::FP16; }
    bool using_int8_dot() const { return active_tier_ == GpuTier::INT8_DOT; }
    bool is_low_priority() const { return low_priority_; }
    bool has_hw_low_priority() const { return hw_low_priority_; }
    const std::string& tier_label() const { return tier_label_; }
    uint32_t vocab_size() const { return ctc_lo_.N; }

private:
    bool ensure_activation_capacity(uint32_t need_T);
    uint32_t find_memory_type(uint32_t type_bits, VkMemoryPropertyFlags required, VkMemoryPropertyFlags preferred, VkMemoryPropertyFlags avoid = 0);
    bool create_buffer(VkDeviceSize size, VkBufferUsageFlags usage, VkMemoryPropertyFlags req, VkMemoryPropertyFlags pref, VkMemoryPropertyFlags avoid, VkBufferAlloc& out);
    void destroy_buffer(VkBufferAlloc& b);
    bool upload_to_device_local(const void* data, VkDeviceSize size, VkBufferAlloc& dst);
    bool create_compute_pipeline(const uint32_t* spv, size_t spv_bytes, VkDescriptorSetLayout dsl, uint32_t push_size, VkPipelineLayout& layout, VkPipeline& pipe);

    void record_barrier(VkCommandBuffer cmd);
    void record_qlinear(VkCommandBuffer cmd, VkDescriptorSet quant_ds, VkDescriptorSet ds, uint32_t M, const QLinearDesc& ql, uint32_t flags);
    void record_layernorm(VkCommandBuffer cmd, VkDescriptorSet ds, uint32_t T, const LayerNormDesc& ln);

    VkInstance instance_ = VK_NULL_HANDLE;
    VkPhysicalDevice phys_dev_ = VK_NULL_HANDLE;
    VkDevice device_ = VK_NULL_HANDLE;
    VkQueue queue_ = VK_NULL_HANDLE;
    uint32_t queue_family_ = 0;
    VkCommandPool cmd_pool_ = VK_NULL_HANDLE;
    VkCommandBuffer cmd_buf_ = VK_NULL_HANDLE; // used for staging upload
    std::vector<VkCommandBuffer> chunk_cmds_;
    int num_recorded_chunks_ = 0;
    bool low_priority_ = false;
    bool hw_low_priority_ = false;
    VkFence fence_ = VK_NULL_HANDLE;
    VkFence fence2_ = VK_NULL_HANDLE;
    VkDescriptorPool desc_pool_ = VK_NULL_HANDLE;
    VkQueryPool query_pool_ = VK_NULL_HANDLE;
    float timestamp_period_ns_ = 0.0f;
    char device_name_[256] = {};

    // Pipelines & layouts
    VkDescriptorSetLayout dsl_3buf_ = VK_NULL_HANDLE;
    VkDescriptorSetLayout dsl_2buf_ = VK_NULL_HANDLE;
    VkDescriptorSetLayout dsl_6buf_ = VK_NULL_HANDLE;
    VkDescriptorSetLayout dsl_7buf_ = VK_NULL_HANDLE;

    VkPipelineLayout pl_embed_ = VK_NULL_HANDLE, pl_ln_ = VK_NULL_HANDLE, pl_quant_ = VK_NULL_HANDLE;
    VkPipelineLayout pl_qlinear_ = VK_NULL_HANDLE, pl_mha_qk_ = VK_NULL_HANDLE, pl_mha_sm_ = VK_NULL_HANDLE;
    VkPipelineLayout pl_mha_pv_ = VK_NULL_HANDLE, pl_fsmn_ = VK_NULL_HANDLE;

    VkPipeline pipe_embed_ = VK_NULL_HANDLE, pipe_ln_ = VK_NULL_HANDLE, pipe_quant_ = VK_NULL_HANDLE;
    VkPipeline pipe_qlinear_ = VK_NULL_HANDLE, pipe_mha_qk_ = VK_NULL_HANDLE, pipe_mha_sm_ = VK_NULL_HANDLE;
    VkPipeline pipe_mha_pv_ = VK_NULL_HANDLE, pipe_fsmn_ = VK_NULL_HANDLE;

    // Weight & activation buffers
    VkBufferAlloc buf_w_, buf_params_;
    VkBufferAlloc buf_xin_, buf_x_, buf_x2_, buf_h_;
    VkBufferAlloc buf_qkv_, buf_scores_, buf_ctx_, buf_fsmn_, buf_ff1_, buf_logits_;
    VkBufferAlloc buf_aq_, buf_astats_; // INT8 dynamic activation quantization buffers

    // Pre-bound descriptor sets
    VkDescriptorSet ds_embed_ = VK_NULL_HANDLE;
    VkDescriptorSet ds_ln1_ = VK_NULL_HANDLE;
    VkDescriptorSet ds_ln2_ = VK_NULL_HANDLE;
    VkDescriptorSet ds_after_norm_ = VK_NULL_HANDLE;
    VkDescriptorSet ds_quant_h_ = VK_NULL_HANDLE;
    VkDescriptorSet ds_quant_ctx_ = VK_NULL_HANDLE;
    VkDescriptorSet ds_quant_ff1_ = VK_NULL_HANDLE;
    VkDescriptorSet ds_qkv_ = VK_NULL_HANDLE;
    VkDescriptorSet ds_mha_qk_ = VK_NULL_HANDLE;
    VkDescriptorSet ds_mha_pv_ = VK_NULL_HANDLE;
    VkDescriptorSet ds_fsmn_ = VK_NULL_HANDLE;
    VkDescriptorSet ds_out_ = VK_NULL_HANDLE;
    VkDescriptorSet ds_ff1_ = VK_NULL_HANDLE;
    VkDescriptorSet ds_ff2_ = VK_NULL_HANDLE;
    VkDescriptorSet ds_ctc_ = VK_NULL_HANDLE;

    // Model topology metadata (without large host weight arrays)
    uint32_t embed_off_ = 0;
    std::vector<SanmLayerDesc> encoders_;
    LayerNormDesc after_norm_;
    std::vector<SanmLayerDesc> tp_encoders_;
    LayerNormDesc tp_norm_;
    QLinearDesc ctc_lo_;

    uint32_t max_T_ = 0;
    GpuTier active_tier_ = GpuTier::FP32;
    std::string tier_label_ = "Vulkan FP32";
    bool pure_dev_local_ = false;
    uint32_t cached_cmd_T_ = 0;
    uint32_t cached_cmd_lang_ = 0;
    uint32_t cached_cmd_tn_ = 0;
    bool cached_cmd_profile_ = false;
};
