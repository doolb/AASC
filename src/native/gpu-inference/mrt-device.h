#pragma once
#include <vulkan/vulkan.h>
#include <array>
#include <memory>
#include <string>
#include <vector>

namespace aasc_gpu {
// 离屏Vulkan图形管线：每次绘制同时写四个FP16颜色附件，不使用Compute管线。
class MrtDevice {
public:
    struct Texture {
        VkImage image = VK_NULL_HANDLE; VkDeviceMemory memory = VK_NULL_HANDLE;
        VkImageView view = VK_NULL_HANDLE; std::vector<VkImageView> layers;
        VkFramebuffer framebuffer = VK_NULL_HANDLE;
        int width = 0, height = 0, depth = 0; VkFormat format;
    };
    struct Program { VkPipeline pipeline = VK_NULL_HANDLE; VkPipelineLayout layout = VK_NULL_HANDLE; int inputs = 0, constants = 0; };
    ~MrtDevice();
    void init(bool smooth);
    unsigned texture(int width, int height, int layers, VkFormat format, const void* bytes = nullptr);
    Program program(const uint32_t* fragment, size_t size, int inputs, int constants, bool mrt4 = true);
    void upload(unsigned texture, int width, int height, int layers, const void* bytes);
    std::vector<float> read(unsigned texture);
    void draw(const Program&, const std::vector<unsigned>& inputs, unsigned output, int width, int height, const std::vector<int>& constants);
    void begin(); void flush();
    const std::string& name() const { return name_; }
private:
    struct Buffer { VkBuffer buffer; VkDeviceMemory memory; void* data; };
    Buffer buffer(size_t bytes);
    void free(Buffer&);
    uint32_t memoryType(uint32_t bits, VkMemoryPropertyFlags flags);
    VkShaderModule shader(const uint32_t*, size_t);
    VkRenderPass renderPass(int count, VkFormat format);
    VkInstance instance_ = VK_NULL_HANDLE; VkPhysicalDevice physical_ = VK_NULL_HANDLE;
    VkDevice device_ = VK_NULL_HANDLE; VkQueue queue_ = VK_NULL_HANDLE;
    VkCommandPool pool_ = VK_NULL_HANDLE; VkCommandBuffer command_ = VK_NULL_HANDLE; VkFence fence_ = VK_NULL_HANDLE;
    VkDescriptorPool descriptors_ = VK_NULL_HANDLE; VkDescriptorSetLayout bindings_ = VK_NULL_HANDLE;
    VkSampler sampler_ = VK_NULL_HANDLE; VkShaderModule vertex_ = VK_NULL_HANDLE;
    VkRenderPass mrtPass_ = VK_NULL_HANDLE, poolPass_ = VK_NULL_HANDLE;
    std::vector<std::unique_ptr<Texture>> textures_; std::vector<Program> programs_;
    std::string name_; bool smooth_ = false, recording_ = false; int draws_ = 0;
};
}
