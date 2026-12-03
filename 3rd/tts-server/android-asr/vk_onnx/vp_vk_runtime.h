#pragma once
#include "vp_onnx_loader.h"
#include <vulkan/vulkan.h>
#include <cstdint>
#include <string>
#include <vector>

// Native Vulkan Compute runtime for 3D-Speaker ERes2Net-base voiceprint extraction.
// Uses CHW4 vec4 activations + FP16-packed weights (unpackHalf2x16, Vulkan 1.1 universal)
// with fused Clip20 / SiLU / AFF-blend / dual-input zero-copy Split & Concat.
class VpVkRuntime {
public:
    VpVkRuntime() = default;
    ~VpVkRuntime();

    bool init(const Eres2NetModel& model, int initial_max_T = 400, bool allow_fp16 = true);
    bool run(const float* x_t80, int T, std::vector<float>& emb_out);
    void destroy();

    const char* device_name() const { return device_name_; }
    const std::string& tier_label() const { return tier_label_; }

private:
    struct Buf {
        VkBuffer buf = VK_NULL_HANDLE;
        VkDeviceMemory mem = VK_NULL_HANDLE;
        VkDeviceSize size = 0;
        void* mapped = nullptr;
    };

    struct GpuConv {
        int C_out = 0, C_in = 0, kH = 1, kW = 1, stride = 1;
        int w_off = 0; // offset in uvec2 units
        int b_off = 0; // offset in vec4 units
    };
    struct GpuAff { GpuConv att0, att3; };
    struct GpuBlock {
        GpuConv conv1, convs0, convs1, conv3, shortcut;
        bool has_aff = false, has_shortcut = false;
        GpuAff aff;
    };

    uint32_t find_mem(uint32_t bits, VkMemoryPropertyFlags req, VkMemoryPropertyFlags pref);
    bool create_buf(VkDeviceSize sz, VkBufferUsageFlags usage, VkMemoryPropertyFlags req, VkMemoryPropertyFlags pref, Buf& out);
    void destroy_buf(Buf& b);
    bool upload_dev_local(const void* data, VkDeviceSize sz, Buf& dst);
    bool create_pipe(const uint32_t* spv, size_t bytes, VkDescriptorSetLayout dsl, uint32_t pc_sz, VkPipelineLayout& pl, VkPipeline& p);
    bool ensure_capacity(int need_T);
    VkDescriptorSet alloc_ds(VkDescriptorSetLayout dsl, const std::vector<VkBuffer>& bufs);

    void barrier(VkCommandBuffer cmd);
    void dispatch_1x1(VkCommandBuffer cmd, VkBuffer inA, VkBuffer inB, VkBuffer res, VkBuffer outB,
                      int Hin, int Win, int Hout, int Wout, const GpuConv& c,
                      int inA_c4, int inB_c4, int act, int add_res, int inA_off, int inB_off, int out_off);
    void dispatch_3x3(VkCommandBuffer cmd, VkBuffer inA, VkBuffer inB, VkBuffer outB,
                      int Hin, int Win, int Hout, int Wout, const GpuConv& c,
                      int act, int add_inB, int inA_off, int inB_off, int out_off);

    VkInstance instance_ = VK_NULL_HANDLE;
    VkPhysicalDevice phys_dev_ = VK_NULL_HANDLE;
    VkDevice device_ = VK_NULL_HANDLE;
    VkQueue queue_ = VK_NULL_HANDLE;
    uint32_t queue_family_ = 0;
    VkCommandPool cmd_pool_ = VK_NULL_HANDLE;
    VkCommandBuffer cmd_buf_ = VK_NULL_HANDLE;
    VkFence fence_ = VK_NULL_HANDLE;
    VkDescriptorPool desc_pool_ = VK_NULL_HANDLE;
    char device_name_[256] = {};
    std::string tier_label_ = "Vulkan Compute (FP16W)";

    VkDescriptorSetLayout dsl_2_ = VK_NULL_HANDLE;
    VkDescriptorSetLayout dsl_5_ = VK_NULL_HANDLE;
    VkDescriptorSetLayout dsl_6_ = VK_NULL_HANDLE;
    VkPipelineLayout pl_1x1_ = VK_NULL_HANDLE, pl_3x3_ = VK_NULL_HANDLE, pl_pool_ = VK_NULL_HANDLE;
    VkPipeline pipe_1x1_ = VK_NULL_HANDLE, pipe_3x3_ = VK_NULL_HANDLE, pipe_pool_ = VK_NULL_HANDLE;

    Buf buf_w_, buf_b_;
    Buf buf_in_, buf_x_, buf_y_, buf_t_, buf_cat_, buf_aff_, buf_sc_, buf_fuse_, buf_pool_;

    GpuConv stem_, ds1_, ds2_, ds3_;
    GpuAff fuse12_, fuse123_, fuse1234_;
    std::vector<GpuBlock> layer1_, layer2_, layer3_, layer4_;
    Eres2NetModel seg1_host_;

    int max_T_ = 0;
    int cached_T_ = 0;
};
