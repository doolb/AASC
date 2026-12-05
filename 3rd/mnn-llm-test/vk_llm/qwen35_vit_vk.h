#pragma once
#include "qwen35_vit_loader.h"
#include <vulkan/vulkan.h>
#include <string>
#include <vector>

struct VitVkBuf {
    VkBuffer buf = VK_NULL_HANDLE;
    VkDeviceMemory mem = VK_NULL_HANDLE;
    VkDeviceSize size = 0;
    void* mapped = nullptr;
};

struct VitVkLinearSlice {
    int in_c = 0;
    int out_c = 0;
    int w_u32_off = 0;
    int zs_off = 0;
    int bias_off = -1;
    int group_shift = 7; // 7 for block-128
};

struct VitVkLnSlice {
    int dim = 0;
    int gamma_off = 0;
    int beta_off = 0;
    float eps = 1e-6f;
};

struct VitVkBlockSlices {
    VitVkLnSlice norm1;
    VitVkLinearSlice q_proj, k_proj, v_proj, o_proj;
    VitVkLnSlice norm2;
    VitVkLinearSlice fc1, fc2;
};

// Qwen3.5 ViT 独立自研 Vulkan 推理运行时（含 GPU 双线性缩放 + patchify）
class Qwen35VitVkRuntime {
public:
    ~Qwen35VitVkRuntime();

    bool init(const Qwen35VitModel& model, int max_patches = 1024, int max_src_pixels = 2048 * 2048);
    void destroy();

    // 输入原始 RGBA8 图像，直接在 GPU 上缩放、归一化、patchify 并完成 12 层 ViT + PatchMerger
    bool encode_rgba(const uint8_t* rgba, int src_w, int src_h, int grid_w, int grid_h,
                     std::vector<float>& out_embedding, double* elapsed_ms = nullptr);

    std::string device_name() const { return device_name_; }

private:
    bool create_buffer(VkDeviceSize size, VkBufferUsageFlags usage,
                       VkMemoryPropertyFlags props, VitVkBuf& out);
    void destroy_buffer(VitVkBuf& b);
    bool upload_to_device(const void* data, VkDeviceSize size, VitVkBuf& dst);
    bool create_pipeline(const uint32_t* spv, size_t spv_bytes,
                         int num_bindings, uint32_t pc_size,
                         VkDescriptorSetLayout& dsl, VkPipelineLayout& pl, VkPipeline& pipe);
    VkDescriptorSet alloc_and_update(VkDescriptorSetLayout dsl, const std::vector<VkBuffer>& bufs);

    VkInstance inst_ = VK_NULL_HANDLE;
    VkPhysicalDevice phys_ = VK_NULL_HANDLE;
    VkDevice dev_ = VK_NULL_HANDLE;
    VkQueue queue_ = VK_NULL_HANDLE;
    uint32_t qfamily_ = 0;
    VkCommandPool cmd_pool_ = VK_NULL_HANDLE;
    VkCommandBuffer cmd_ = VK_NULL_HANDLE;
    VkFence fence_ = VK_NULL_HANDLE;
    VkDescriptorPool desc_pool_ = VK_NULL_HANDLE;
    std::string device_name_;

    int max_patches_ = 0;
    int max_src_pixels_ = 0;
    std::vector<float> inv_freq_;

    // 静态权重缓冲
    VitVkBuf buf_w_q4_;
    VitVkBuf buf_w_zs_;
    VitVkBuf buf_w_bias_;
    VitVkBuf buf_w_ln_;
    VitVkBuf buf_pos_embed_;

    VitVkLinearSlice s_patch_embed_;
    VitVkBlockSlices s_blocks_[Qwen35VitModel::kNumBlocks];
    VitVkLnSlice s_merger_norm_;
    VitVkLinearSlice s_merger_fc1_;
    VitVkLinearSlice s_merger_fc2_;

    // 动态激活与输入输出缓冲（host-visible 简化零拷贝提交）
    VitVkBuf buf_rgba_;     // [max_src_pixels] uint32
    VitVkBuf buf_idx_;      // [4 * max_patches] int32
    VitVkBuf buf_wt_;       // [4 * max_patches] float
    VitVkBuf buf_cs_;       // [max_patches * 32 * 2] float
    VitVkBuf buf_patches_;  // [max_patches * 1536] float
    VitVkBuf buf_x_;        // [max_patches * 768] float (residual stream)
    VitVkBuf buf_norm_;     // [max_patches * 768] float
    VitVkBuf buf_q_;        // [max_patches * 768] float
    VitVkBuf buf_k_;        // [max_patches * 768] float
    VitVkBuf buf_v_;        // [max_patches * 768] float
    VitVkBuf buf_attn_;     // [max_patches * 768] float
    VitVkBuf buf_mlp_;      // [max_patches * 3072] float
    VitVkBuf buf_out_;      // [(max_patches/4) * 1024] float

    // 6 套管线
    VkDescriptorSetLayout dsl_resize_ = VK_NULL_HANDLE, dsl_gemm_ = VK_NULL_HANDLE,
                          dsl_pos_ = VK_NULL_HANDLE, dsl_ln_ = VK_NULL_HANDLE,
                          dsl_rope_ = VK_NULL_HANDLE, dsl_attn_ = VK_NULL_HANDLE;
    VkPipelineLayout pl_resize_ = VK_NULL_HANDLE, pl_gemm_ = VK_NULL_HANDLE,
                     pl_pos_ = VK_NULL_HANDLE, pl_ln_ = VK_NULL_HANDLE,
                     pl_rope_ = VK_NULL_HANDLE, pl_attn_ = VK_NULL_HANDLE;
    VkPipeline pipe_resize_ = VK_NULL_HANDLE, pipe_gemm_ = VK_NULL_HANDLE,
               pipe_pos_ = VK_NULL_HANDLE, pipe_ln_ = VK_NULL_HANDLE,
               pipe_rope_ = VK_NULL_HANDLE, pipe_attn_ = VK_NULL_HANDLE;

    // 预分配描述符集（按输入输出缓冲组合）
    VkDescriptorSet ds_resize_ = VK_NULL_HANDLE;
    VkDescriptorSet ds_pos_ = VK_NULL_HANDLE;
    VkDescriptorSet ds_ln_x_to_norm_ = VK_NULL_HANDLE;
    VkDescriptorSet ds_rope_ = VK_NULL_HANDLE;
    VkDescriptorSet ds_attn_ = VK_NULL_HANDLE;
    VkDescriptorSet ds_gemm_patch_to_x_ = VK_NULL_HANDLE;
    VkDescriptorSet ds_gemm_norm_to_q_ = VK_NULL_HANDLE;
    VkDescriptorSet ds_gemm_norm_to_k_ = VK_NULL_HANDLE;
    VkDescriptorSet ds_gemm_norm_to_v_ = VK_NULL_HANDLE;
    VkDescriptorSet ds_gemm_attn_to_x_ = VK_NULL_HANDLE;
    VkDescriptorSet ds_gemm_norm_to_mlp_ = VK_NULL_HANDLE;
    VkDescriptorSet ds_gemm_mlp_to_x_ = VK_NULL_HANDLE;
    VkDescriptorSet ds_gemm_mfc1_ = VK_NULL_HANDLE; // norm(N/4 x 3072) -> mlp(N/4 x 3072)
    VkDescriptorSet ds_gemm_mfc2_ = VK_NULL_HANDLE; // mlp(N/4 x 3072)  -> out(N/4 x 1024)
};
