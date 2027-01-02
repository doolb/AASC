#pragma once
#include "qwen35_loader.h"
#include <vulkan/vulkan.h>
#include <cstdint>
#include <string>
#include <vector>

struct Qwen35PenaltyEntry {
    int32_t token_id = 0;
    int32_t count = 0;
};

struct Qwen35TopKCandidate {
    int32_t id = 0;
    float score = 0.0f;
};

struct Qwen35DeviceInfo {
    std::string device_name;
    std::string driver_version;
    std::string vulkan_version;
    std::string requested_kernel = "auto";
    std::string actual_kernel;
    std::string fallback_reason;
    std::string memory_summary;
    uint32_t vendor_id = 0;
    uint32_t subgroup_size = 0;
    uint64_t local_memory_bytes = 0;
    uint64_t allocated_device_bytes = 0;
    double model_load_ms = 0.0;
    bool timestamp_supported = false;
    bool profiling_enabled = false;
};

struct Qwen35ForwardProfile {
    double queue_submit_ms = 0.0;
    double fence_wait_ms = 0.0;
    double gpu_compute_ms = 0.0;
    double readback_ms = 0.0;
    double transfer_gpu_ms = 0.0;
    double rmsnorm_ms = 0.0;
    double gemv_ms = 0.0;
    double gemm_ms = 0.0;
    double deltanet_conv_ms = 0.0;
    double deltanet_recur_ms = 0.0;
    double qk_rope_ms = 0.0;
    double gqa_attn_ms = 0.0;
    double swiglu_ms = 0.0;
    double lm_head_ms = 0.0;
    double sample_gpu_ms = 0.0;
    bool has_gpu_timestamps = false;

    void add(const Qwen35ForwardProfile& o) {
        queue_submit_ms += o.queue_submit_ms;
        fence_wait_ms += o.fence_wait_ms;
        gpu_compute_ms += o.gpu_compute_ms;
        readback_ms += o.readback_ms;
        transfer_gpu_ms += o.transfer_gpu_ms;
        rmsnorm_ms += o.rmsnorm_ms;
        gemv_ms += o.gemv_ms;
        gemm_ms += o.gemm_ms;
        deltanet_conv_ms += o.deltanet_conv_ms;
        deltanet_recur_ms += o.deltanet_recur_ms;
        qk_rope_ms += o.qk_rope_ms;
        gqa_attn_ms += o.gqa_attn_ms;
        swiglu_ms += o.swiglu_ms;
        lm_head_ms += o.lm_head_ms;
        sample_gpu_ms += o.sample_gpu_ms;
        has_gpu_timestamps = has_gpu_timestamps || o.has_gpu_timestamps;
    }
};

class Qwen35VkRuntime {
public:
    Qwen35VkRuntime() = default;
    ~Qwen35VkRuntime();

    bool init(const Qwen35Model& model, int max_seq = 512, int max_prefill = 128,
              const char* force_kernel = nullptr, bool enable_profiling = false);
    bool ensure_kv_capacity(int needed_seq, int valid_seq_to_preserve = 0);
    int max_seq() const { return max_seq_; }
    void reset_state();
    void destroy();

    void set_profiling(bool enabled);
    bool profiling_enabled() const { return profiling_enabled_; }

    // 兼容旧调用：执行前向并返回 argmax token（可选通过 HOST_CACHED 回读完整 248320 logits）
    int forward(const std::vector<int>& token_ids, int start_pos, std::vector<float>* out_logits = nullptr,
                const float* embeddings = nullptr, const float* angles = nullptr, const float* deepstack = nullptr);

    // 推荐调用：在 DEVICE_LOCAL 显存内施加惩罚 + 两阶段 GPU Top-K，仅回读 <= 1 KiB 候选到 HOST_CACHED
    bool forward_sample(const std::vector<int>& token_ids, int start_pos, int top_k,
                        const std::vector<Qwen35PenaltyEntry>* penalties,
                        float rep_penalty, float pres_penalty, float freq_penalty,
                        std::vector<Qwen35TopKCandidate>& out_candidates,
                        std::vector<float>* out_logits = nullptr,
                        const float* embeddings = nullptr, const float* angles = nullptr, const float* deepstack = nullptr);

    VkDeviceSize local_bytes() const { return local_bytes_; }
    VkDeviceSize allocated_device_bytes() const { return allocated_device_bytes_; }
    const char* device_name() const { return device_name_; }
    const char* kernel_name() const { return kernel_name_; }
    const Qwen35DeviceInfo& device_info() const { return device_info_; }
    const Qwen35ForwardProfile& last_profile() const { return last_profile_; }
    const std::string& last_error() const { return last_error_; }

private:
    enum class ProfCat : uint8_t {
        Transfer = 0,
        RmsNorm,
        Gemv,
        Gemm,
        DeltaNetConv,
        DeltaNetRecur,
        QkRope,
        GqaAttn,
        SwiGlu,
        LmHead,
        SampleGpu
    };

    struct Buf {
        VkBuffer buf = VK_NULL_HANDLE;
        VkDeviceMemory mem = VK_NULL_HANDLE;
        VkDeviceSize size = 0;
        VkDeviceSize alloc_size = 0;
        bool is_device_local = false;
        void* mapped = nullptr;
    };

    struct GpuQ4 {
        int M = 0, K = 0;
        int bank = 0;      // 0, 1, or 2 (each bank < 128 MB)
        int w_u4_off = 0;  // offset in uint32 units
        int zs_off = 0;    // offset in uint32 (packHalf2x16) units
    };

    struct GpuLayer {
        bool is_full_attn = false;
        int input_norm_off = 0;
        int post_attn_norm_off = 0;

        // DeltaNet
        GpuQ4 in_proj_qkv, in_proj_a, in_proj_b, in_proj_z, out_proj;
        int negA_off = 0, bias_off = 0, la_norm_off = 0;

        // Full GQA
        GpuQ4 q_proj, k_proj, v_proj, o_proj;
        int q_norm_off = 0, k_norm_off = 0;

        // MLP
        GpuQ4 gate_proj, up_proj, down_proj;
    };

    uint32_t find_mem(uint32_t bits, VkMemoryPropertyFlags req, VkMemoryPropertyFlags pref, bool* out_device_local = nullptr);
    bool create_buf(VkDeviceSize sz, VkBufferUsageFlags usage, VkMemoryPropertyFlags req, VkMemoryPropertyFlags pref, Buf& out);
    void destroy_buf(Buf& b);
    bool upload_dev_local(const void* data, VkDeviceSize sz, Buf& dst);
    bool create_pipe(const uint32_t* spv, size_t bytes, VkDescriptorSetLayout dsl, uint32_t pc_sz, VkPipelineLayout& pl, VkPipeline& p);
    VkDescriptorSet alloc_ds(VkDescriptorSetLayout dsl, const std::vector<VkBuffer>& bufs);
    void update_kv_descriptors();
    bool ensure_query_pool();

    void barrier(VkCommandBuffer cmd);
    void cmd_linear(VkCommandBuffer cmd, const GpuQ4& W, VkDescriptorSet ds_gemv, VkDescriptorSet ds_gemm,
                    int L, bool add_res, int x_row_off_for_l1 = 0);

    const Qwen35Model* model_ = nullptr;
    int base_max_seq_ = 512;
    int max_seq_ = 512;
    int max_prefill_ = 128;
    uint64_t max_storage_buffer_range_ = 0;
    bool use_v3_nv_ = false;
    bool profiling_enabled_ = false;
    bool timestamp_supported_ = false;
    float timestamp_period_ns_ = 0.0f;

    VkInstance instance_ = VK_NULL_HANDLE;
    VkPhysicalDevice phys_dev_ = VK_NULL_HANDLE;
    VkDevice device_ = VK_NULL_HANDLE;
    VkQueue queue_ = VK_NULL_HANDLE;
    uint32_t queue_family_ = 0;
    VkCommandPool cmd_pool_ = VK_NULL_HANDLE;
    VkCommandBuffer cmd_buf_ = VK_NULL_HANDLE;
    VkFence fence_ = VK_NULL_HANDLE;
    VkDescriptorPool desc_pool_ = VK_NULL_HANDLE;
    VkQueryPool query_pool_ = VK_NULL_HANDLE;
    VkDeviceSize local_bytes_ = 0;
    VkDeviceSize allocated_device_bytes_ = 0;
    char device_name_[256] = {};
    char kernel_name_[64] = "";
    Qwen35DeviceInfo device_info_;
    Qwen35ForwardProfile last_profile_;
    std::string last_error_;

    VkDescriptorSetLayout dsl_2_ = VK_NULL_HANDLE;
    VkDescriptorSetLayout dsl_3_ = VK_NULL_HANDLE;
    VkDescriptorSetLayout dsl_4_ = VK_NULL_HANDLE;
    VkDescriptorSetLayout dsl_5_ = VK_NULL_HANDLE;
    VkDescriptorSetLayout dsl_7_ = VK_NULL_HANDLE;
    VkDescriptorSetLayout dsl_8_ = VK_NULL_HANDLE;

    VkPipelineLayout pl_gemv_ = VK_NULL_HANDLE, pl_gemm_ = VK_NULL_HANDLE;
    VkPipelineLayout pl_rms_ = VK_NULL_HANDLE, pl_conv_ = VK_NULL_HANDLE, pl_recur_ = VK_NULL_HANDLE;
    VkPipelineLayout pl_qk_ = VK_NULL_HANDLE, pl_gqa_ = VK_NULL_HANDLE, pl_swiglu_ = VK_NULL_HANDLE;
    VkPipelineLayout pl_argmax_ = VK_NULL_HANDLE, pl_penalty_ = VK_NULL_HANDLE, pl_topk_ = VK_NULL_HANDLE;

    VkPipeline pipe_gemv_ = VK_NULL_HANDLE, pipe_gemm_ = VK_NULL_HANDLE;
    VkPipeline pipe_rms_ = VK_NULL_HANDLE, pipe_conv_ = VK_NULL_HANDLE, pipe_recur_ = VK_NULL_HANDLE;
    VkPipeline pipe_qk_ = VK_NULL_HANDLE, pipe_gqa_ = VK_NULL_HANDLE, pipe_swiglu_ = VK_NULL_HANDLE;
    VkPipeline pipe_argmax_ = VK_NULL_HANDLE, pipe_penalty_ = VK_NULL_HANDLE, pipe_topk_ = VK_NULL_HANDLE;

    // 3 weight banks (< 128 MB each)
    Buf buf_w_[3];
    Buf buf_zs_[3];
    Buf buf_norms_, buf_conv_w_, buf_la_params_;

    // Persistent states
    Buf buf_conv_state_, buf_rnn_state_, buf_k_cache_, buf_v_cache_;

    // Activations (DEVICE_LOCAL) and separated upload / HOST_CACHED readback staging
    Buf buf_x_host_, buf_x_, buf_norm_;
    Buf buf_qkv_, buf_conv_out_, buf_a_, buf_b_, buf_z_;
    Buf buf_q_, buf_gate_attn_, buf_k_, buf_v_, buf_attn_out_;
    Buf buf_mlp_gate_, buf_mlp_up_;
    Buf buf_logits_;            // 纯 DEVICE_LOCAL（严禁落入 BAR1）
    Buf buf_logits_readback_;   // 仅验证模式按需分配（HOST_CACHED）
    Buf buf_penalty_host_;      // HOST_VISIBLE|COHERENT 上传（<= 4 KiB）
    Buf buf_pval_, buf_pidx_;   // HOST_CACHED 回读（K=1 argmax）
    Buf buf_topk_val_a_, buf_topk_idx_a_; // DEVICE_LOCAL 中间 Top-K (970 * 128)
    Buf buf_topk_val_b_, buf_topk_idx_b_; // DEVICE_LOCAL 中间 Top-K (32 * 128)
    Buf buf_topk_out_val_, buf_topk_out_idx_; // HOST_CACHED 最终回读 (128 floats + 128 ints = 1 KiB)

    // Pre-allocated persistent descriptor sets
    VkDescriptorSet ds_rms_in_ = VK_NULL_HANDLE;
    VkDescriptorSet ds_conv_ = VK_NULL_HANDLE;
    VkDescriptorSet ds_recur_ = VK_NULL_HANDLE;
    VkDescriptorSet ds_qk_ = VK_NULL_HANDLE;
    VkDescriptorSet ds_gqa_ = VK_NULL_HANDLE;
    VkDescriptorSet ds_swiglu_ = VK_NULL_HANDLE;
    VkDescriptorSet ds_argmax_ = VK_NULL_HANDLE;
    VkDescriptorSet ds_penalty_ = VK_NULL_HANDLE;
    VkDescriptorSet ds_topk_s0_ = VK_NULL_HANDLE;
    VkDescriptorSet ds_topk_s1_ = VK_NULL_HANDLE;
    VkDescriptorSet ds_topk_s2_ = VK_NULL_HANDLE;

    VkDescriptorSet ds_lin_norm_qkv_[2] = {};
    VkDescriptorSet ds_lin_norm_a_[2] = {};
    VkDescriptorSet ds_lin_norm_b_[2] = {};
    VkDescriptorSet ds_lin_norm_z_[2] = {};
    VkDescriptorSet ds_lin_attn_x_[2] = {};
    VkDescriptorSet ds_lin_norm_k_[2] = {};
    VkDescriptorSet ds_lin_norm_v_[2] = {};
    VkDescriptorSet ds_lin_norm_gate_[2] = {};
    VkDescriptorSet ds_lin_norm_up_[2] = {};
    VkDescriptorSet ds_lin_gate_x_[2] = {};
    VkDescriptorSet ds_lin_lm_ = VK_NULL_HANDLE;

    std::vector<GpuLayer> layers_;
    GpuQ4 lm_head_;
    int final_norm_off_ = 0;
    int invfreq_off_ = 0;
    int angles_off_ = 0;
    Buf buf_angles_, buf_deepstack_;
    VkDescriptorSet ds_deepstack_ = VK_NULL_HANDLE;
    VkPipelineLayout pl_deepstack_ = VK_NULL_HANDLE;
    VkPipeline pipe_deepstack_ = VK_NULL_HANDLE;
};
