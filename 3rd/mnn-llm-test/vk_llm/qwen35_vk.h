#pragma once
#include "qwen35_loader.h"
#include <vulkan/vulkan.h>
#include <cstdint>
#include <string>
#include <vector>

class Qwen35VkRuntime {
public:
    Qwen35VkRuntime() = default;
    ~Qwen35VkRuntime();

    bool init(const Qwen35Model& model, int max_seq = 512, int max_prefill = 128, const char* force_kernel = nullptr);
    bool ensure_kv_capacity(int needed_seq, int valid_seq_to_preserve = 0);
    int max_seq() const { return max_seq_; }
    void reset_state();
    void destroy();

    // Run forward pass on `token_ids` starting at `start_pos`.
    // Returns argmax next token ID (and optionally reads back all 248320 logits for verification).
    int forward(const std::vector<int>& token_ids, int start_pos, std::vector<float>* out_logits = nullptr,
                const float* embeddings = nullptr, const float* angles = nullptr, const float* deepstack = nullptr);

    VkDeviceSize local_bytes() const { return local_bytes_; }
    const char* device_name() const { return device_name_; }
    const char* kernel_name() const { return kernel_name_; }
    // 直接只读访问最近一次 forward 产出的 248320 维 logits（host-visible 零拷贝）
    const float* logits_ptr() const { return static_cast<const float*>(buf_logits_.mapped); }

private:
    struct Buf {
        VkBuffer buf = VK_NULL_HANDLE;
        VkDeviceMemory mem = VK_NULL_HANDLE;
        VkDeviceSize size = 0;
        void* mapped = nullptr;
    };

    struct GpuQ4 {
        int M = 0, K = 0;
        int bank = 0;      // 0, 1, or 2 (each bank < 128 MB)
        int w_u4_off = 0;  // offset in uvec4 units
        int zs_off = 0;    // offset in vec2 units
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

    uint32_t find_mem(uint32_t bits, VkMemoryPropertyFlags req, VkMemoryPropertyFlags pref);
    bool create_buf(VkDeviceSize sz, VkBufferUsageFlags usage, VkMemoryPropertyFlags req, VkMemoryPropertyFlags pref, Buf& out);
    void destroy_buf(Buf& b);
    bool upload_dev_local(const void* data, VkDeviceSize sz, Buf& dst);
    bool create_pipe(const uint32_t* spv, size_t bytes, VkDescriptorSetLayout dsl, uint32_t pc_sz, VkPipelineLayout& pl, VkPipeline& p);
    VkDescriptorSet alloc_ds(VkDescriptorSetLayout dsl, const std::vector<VkBuffer>& bufs);
    void update_kv_descriptors();

    void barrier(VkCommandBuffer cmd);
    void cmd_linear(VkCommandBuffer cmd, const GpuQ4& W, VkDescriptorSet ds_gemv, VkDescriptorSet ds_gemm,
                    int L, bool add_res, int x_row_off_for_l1 = 0);

    const Qwen35Model* model_ = nullptr;
    int base_max_seq_ = 512;
    int max_seq_ = 512;
    int max_prefill_ = 128;
    uint64_t max_storage_buffer_range_ = 0;

    VkInstance instance_ = VK_NULL_HANDLE;
    VkPhysicalDevice phys_dev_ = VK_NULL_HANDLE;
    VkDevice device_ = VK_NULL_HANDLE;
    VkQueue queue_ = VK_NULL_HANDLE;
    uint32_t queue_family_ = 0;
    VkCommandPool cmd_pool_ = VK_NULL_HANDLE;
    VkCommandBuffer cmd_buf_ = VK_NULL_HANDLE;
    VkFence fence_ = VK_NULL_HANDLE;
    VkDescriptorPool desc_pool_ = VK_NULL_HANDLE;
    VkDeviceSize local_bytes_ = 0;
    char device_name_[256] = {};
    char kernel_name_[64] = "v3-uvec4";

    VkDescriptorSetLayout dsl_2_ = VK_NULL_HANDLE;
    VkDescriptorSetLayout dsl_3_ = VK_NULL_HANDLE;
    VkDescriptorSetLayout dsl_4_ = VK_NULL_HANDLE;
    VkDescriptorSetLayout dsl_5_ = VK_NULL_HANDLE;
    VkDescriptorSetLayout dsl_7_ = VK_NULL_HANDLE;
    VkDescriptorSetLayout dsl_8_ = VK_NULL_HANDLE;

    VkPipelineLayout pl_gemv_ = VK_NULL_HANDLE, pl_gemm_ = VK_NULL_HANDLE;
    VkPipelineLayout pl_rms_ = VK_NULL_HANDLE, pl_conv_ = VK_NULL_HANDLE, pl_recur_ = VK_NULL_HANDLE;
    VkPipelineLayout pl_qk_ = VK_NULL_HANDLE, pl_gqa_ = VK_NULL_HANDLE, pl_swiglu_ = VK_NULL_HANDLE, pl_argmax_ = VK_NULL_HANDLE;

    VkPipeline pipe_gemv_ = VK_NULL_HANDLE, pipe_gemm_ = VK_NULL_HANDLE;
    VkPipeline pipe_rms_ = VK_NULL_HANDLE, pipe_conv_ = VK_NULL_HANDLE, pipe_recur_ = VK_NULL_HANDLE;
    VkPipeline pipe_qk_ = VK_NULL_HANDLE, pipe_gqa_ = VK_NULL_HANDLE, pipe_swiglu_ = VK_NULL_HANDLE, pipe_argmax_ = VK_NULL_HANDLE;

    // 3 weight banks (< 128 MB each)
    Buf buf_w_[3];
    Buf buf_zs_[3];
    Buf buf_norms_, buf_conv_w_, buf_la_params_;

    // Persistent states
    Buf buf_conv_state_, buf_rnn_state_, buf_k_cache_, buf_v_cache_;

    // Activations
    Buf buf_x_host_, buf_x_, buf_norm_;
    Buf buf_qkv_, buf_conv_out_, buf_a_, buf_b_, buf_z_;
    Buf buf_q_, buf_gate_attn_, buf_k_, buf_v_, buf_attn_out_;
    Buf buf_mlp_gate_, buf_mlp_up_;
    Buf buf_logits_, buf_pval_, buf_pidx_;

    // Pre-allocated persistent descriptor sets (zero vkUpdateDescriptorSets per token!)
    VkDescriptorSet ds_rms_in_ = VK_NULL_HANDLE;
    VkDescriptorSet ds_conv_ = VK_NULL_HANDLE;
    VkDescriptorSet ds_recur_ = VK_NULL_HANDLE;
    VkDescriptorSet ds_qk_ = VK_NULL_HANDLE;
    VkDescriptorSet ds_gqa_ = VK_NULL_HANDLE;
    VkDescriptorSet ds_swiglu_ = VK_NULL_HANDLE;
    VkDescriptorSet ds_argmax_ = VK_NULL_HANDLE;

    // Linear descriptor sets indexed by [bank] for each (X, Y) pair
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
