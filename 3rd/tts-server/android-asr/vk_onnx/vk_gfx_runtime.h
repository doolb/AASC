#pragma once
#include "onnx_loader.h"
#include "vk_runtime.h"
#include <vulkan/vulkan.h>
#include <vector>
#include <string>
#include <cstdint>

struct VkTexTarget {
    VkImage img = VK_NULL_HANDLE;
    VkDeviceMemory mem = VK_NULL_HANDLE;
    VkImageView sample_view = VK_NULL_HANDLE;    // 2D or 2D_ARRAY view for sampling
    VkImageView layer_views[4] = {};             // per-layer 2D views for MRT4 attachments
    VkFramebuffer fb = VK_NULL_HANDLE;
    uint32_t width = 0;
    uint32_t height = 0;
    uint32_t layers = 1;
};

// Native Vulkan Graphics Fragment-Shader MRT4 + Full RGBA16F Texture Runtime
// Mirrors WebGL2 MRT4+FP16 (200ms on 778G / 315ms on 835) natively in Vulkan with zero browser/ANGLE overhead:
// - All main activations live in RGBA16F 2D-Array VkImages (4 layers = 4 consecutive frames, MRT4 render target)
// - All 281 QLinear weights live in exact (N4, K) 2D R8G8B8A8_UNORM VkImages (hardware TP unpack + 2D binning)
// - Zero shared memory, zero compute barriers, on-chip GMEM tile writeback, < 2 KB GPU argmax readback!
class VkGfxSenseVoiceRuntime {
public:
    VkGfxSenseVoiceRuntime() = default;
    ~VkGfxSenseVoiceRuntime();

    bool init(const SenseVoiceModel& model, uint32_t initial_max_T, bool low_priority = false);
    bool run_argmax(const float* x_in, uint32_t T_raw, uint32_t lang_id, uint32_t text_norm_id,
                    std::vector<int32_t>& ids_out, bool profile = false, ProfileBreakdown* prof = nullptr);
    bool run(const float* x_in, uint32_t T_raw, uint32_t lang_id, uint32_t text_norm_id,
             std::vector<float>& logits_out, bool profile = false, ProfileBreakdown* prof = nullptr);
    void destroy();

    const char* device_name() const { return device_name_; }
    const std::string& tier_label() const { return tier_label_; }
    bool is_low_priority() const { return low_priority_; }
    bool has_hw_low_priority() const { return hw_low_priority_; }
    uint32_t vocab_size() const { return ctc_lo_.N; }

private:
    uint32_t find_memory_type(uint32_t type_bits, VkMemoryPropertyFlags req, VkMemoryPropertyFlags pref, VkMemoryPropertyFlags avoid = 0);
    bool create_buffer(VkDeviceSize size, VkBufferUsageFlags usage, VkMemoryPropertyFlags req, VkMemoryPropertyFlags pref, VkBufferAlloc& out);
    void destroy_buffer(VkBufferAlloc& b);
    bool create_tex_target(uint32_t width, uint32_t height, uint32_t layers, VkFormat fmt, VkRenderPass rp, VkImageUsageFlags extra_usage, VkTexTarget& out);
    void destroy_tex_target(VkTexTarget& t);
    bool upload_weight_textures_2d(const uint32_t* texels, const std::vector<WeightTexDesc>& descs);
    bool create_render_pass(VkFormat fmt, uint32_t num_color_attachments, VkRenderPass& rp);
    bool create_gfx_pipeline(const uint32_t* frag_spv, size_t frag_bytes, VkRenderPass rp, uint32_t num_color_attachments,
                             const VkDescriptorSetLayout* dsls, uint32_t dsl_count, uint32_t push_size,
                             VkPipelineLayout& layout, VkPipeline& pipe);
    bool ensure_activation_capacity(uint32_t need_T);
    bool record_and_submit(const float* x_in, uint32_t T_raw, uint32_t lang_id, uint32_t text_norm_id,
                           bool read_full_logits, bool profile, ProfileBreakdown* prof);

    void draw_pass(VkCommandBuffer cmd, VkRenderPass rp, VkFramebuffer fb, uint32_t w, uint32_t h,
                   VkPipeline pipe, VkPipelineLayout pl, const VkDescriptorSet* sets, uint32_t set_cnt,
                   const void* pc_data, uint32_t pc_size);
    void record_layernorm(VkCommandBuffer cmd, VkDescriptorSet ds_stats, VkDescriptorSet ds_apply,
                          VkFramebuffer fb_out, uint32_t T, uint32_t T4, const LayerNormDesc& ln);
    void record_qlinear(VkCommandBuffer cmd, VkDescriptorSet ds, VkFramebuffer fb_out,
                        uint32_t T4, const QLinearDesc& ql, int32_t flags);

    VkInstance instance_ = VK_NULL_HANDLE;
    VkPhysicalDevice phys_dev_ = VK_NULL_HANDLE;
    VkDevice device_ = VK_NULL_HANDLE;
    VkQueue queue_ = VK_NULL_HANDLE;
    uint32_t queue_family_ = 0;
    VkCommandPool cmd_pool_ = VK_NULL_HANDLE;
    VkCommandBuffer cmd_buf_ = VK_NULL_HANDLE;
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
    std::string tier_label_ = "Vulkan MRT4-FP16";

    VkSampler sampler_ = VK_NULL_HANDLE;
    VkShaderModule vert_mod_ = VK_NULL_HANDLE;
    VkRenderPass rp_mrt4_ = VK_NULL_HANDLE;
    VkRenderPass rp_r32f_ = VK_NULL_HANDLE;
    VkRenderPass rp_rgba32f_ = VK_NULL_HANDLE;

    // Descriptor set layouts
    VkDescriptorSetLayout dsl_1img_ = VK_NULL_HANDLE;           // b0: sampler
    VkDescriptorSetLayout dsl_1img_1buf_ = VK_NULL_HANDLE;      // b0: sampler, b1: params SSBO
    VkDescriptorSetLayout dsl_2img_1buf_ = VK_NULL_HANDLE;      // b0,b1: samplers, b2: params SSBO
    VkDescriptorSetLayout dsl_3img_ = VK_NULL_HANDLE;           // b0,b1,b2: samplers
    VkDescriptorSetLayout dsl_qlinear_ = VK_NULL_HANDLE;        // b0: uA, b1: params, b2: res1, b3: res2

    // Graphics pipelines & layouts
    VkPipelineLayout pl_embed_ = VK_NULL_HANDLE, pl_ln_stats_ = VK_NULL_HANDLE, pl_ln_apply_ = VK_NULL_HANDLE;
    VkPipelineLayout pl_qlinear_ = VK_NULL_HANDLE, pl_mha_qk_ = VK_NULL_HANDLE, pl_sm_stats_ = VK_NULL_HANDLE;
    VkPipelineLayout pl_mha_pv_ = VK_NULL_HANDLE, pl_fsmn_ = VK_NULL_HANDLE, pl_copy_ = VK_NULL_HANDLE, pl_argmax_ = VK_NULL_HANDLE;

    VkPipeline pipe_embed_ = VK_NULL_HANDLE, pipe_ln_stats_ = VK_NULL_HANDLE, pipe_ln_apply_ = VK_NULL_HANDLE;
    VkPipeline pipe_qlinear_ = VK_NULL_HANDLE, pipe_mha_qk_ = VK_NULL_HANDLE, pipe_sm_stats_ = VK_NULL_HANDLE;
    VkPipeline pipe_mha_pv_ = VK_NULL_HANDLE, pipe_fsmn_ = VK_NULL_HANDLE, pipe_copy_ = VK_NULL_HANDLE, pipe_argmax_ = VK_NULL_HANDLE;

    // Model static GPU resources
    VkBufferAlloc buf_params_;
    std::vector<VkImage> w_imgs_;
    std::vector<VkImageView> w_views_;
    std::vector<VkDeviceMemory> w_img_mems_;
    std::vector<VkDescriptorSet> ds_w_;

    // Activation textures & staging buffers
    VkBufferAlloc buf_xin_stg_, buf_argmax_rb_, buf_logits_rb_;
    VkTexTarget tex_xin_;
    VkTexTarget tex_x_, tex_x2_, tex_h_, tex_qkv_, tex_ctx_, tex_fsmn_, tex_ff1_, tex_logits_;
    VkTexTarget tex_ln_stats_, tex_scores_, tex_row_stats_, tex_argmax_;

    // Pre-bound descriptor sets
    VkDescriptorSet ds_embed_ = VK_NULL_HANDLE;
    VkDescriptorSet ds_ln_stats_x_ = VK_NULL_HANDLE, ds_ln_stats_x2_ = VK_NULL_HANDLE;
    VkDescriptorSet ds_ln_apply_x_ = VK_NULL_HANDLE, ds_ln_apply_x2_ = VK_NULL_HANDLE;
    VkDescriptorSet ds_qkv_ = VK_NULL_HANDLE, ds_out_ = VK_NULL_HANDLE, ds_ff1_ = VK_NULL_HANDLE, ds_ff2_ = VK_NULL_HANDLE, ds_ctc_ = VK_NULL_HANDLE;
    VkDescriptorSet ds_mha_qk_ = VK_NULL_HANDLE, ds_sm_stats_ = VK_NULL_HANDLE, ds_mha_pv_ = VK_NULL_HANDLE;
    VkDescriptorSet ds_fsmn_ = VK_NULL_HANDLE, ds_copy_ = VK_NULL_HANDLE, ds_argmax_ = VK_NULL_HANDLE;

    // Model metadata
    uint32_t embed_off_ = 0;
    std::vector<SanmLayerDesc> encoders_;
    LayerNormDesc after_norm_;
    std::vector<SanmLayerDesc> tp_encoders_;
    LayerNormDesc tp_norm_;
    QLinearDesc ctc_lo_;

    uint32_t max_T_ = 0;
    uint32_t cached_cmd_T_ = 0;
    uint32_t cached_cmd_lang_ = 0;
    uint32_t cached_cmd_tn_ = 0;
    bool cached_cmd_profile_ = false;
    bool cached_cmd_logits_ = false;
};
