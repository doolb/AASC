#include "mrt-device.h"
#include "shaders_spv.h"
#include <cstring>
#include <stdexcept>
#include <algorithm>

namespace aasc_gpu {
static void check(VkResult result) { if (result != VK_SUCCESS) throw std::runtime_error("Vulkan graphics错误: " + std::to_string(result)); }
uint32_t MrtDevice::memoryType(uint32_t bits, VkMemoryPropertyFlags flags) {
    VkPhysicalDeviceMemoryProperties properties; vkGetPhysicalDeviceMemoryProperties(physical_, &properties);
    for (uint32_t i = 0; i < properties.memoryTypeCount; ++i)
        if ((bits & (1u << i)) && (properties.memoryTypes[i].propertyFlags & flags) == flags) return i;
    throw std::runtime_error("Vulkan内存类型不支持");
}
MrtDevice::Buffer MrtDevice::buffer(size_t bytes) {
    Buffer result{};
    VkBufferCreateInfo create{VK_STRUCTURE_TYPE_BUFFER_CREATE_INFO};
    create.size = std::max(size_t(4), bytes); create.usage = VK_BUFFER_USAGE_TRANSFER_SRC_BIT | VK_BUFFER_USAGE_TRANSFER_DST_BIT;
    check(vkCreateBuffer(device_, &create, nullptr, &result.buffer));
    VkMemoryRequirements requirements; vkGetBufferMemoryRequirements(device_, result.buffer, &requirements);
    VkMemoryAllocateInfo allocate{VK_STRUCTURE_TYPE_MEMORY_ALLOCATE_INFO}; allocate.allocationSize = requirements.size;
    allocate.memoryTypeIndex = memoryType(requirements.memoryTypeBits, VK_MEMORY_PROPERTY_HOST_VISIBLE_BIT | VK_MEMORY_PROPERTY_HOST_COHERENT_BIT);
    check(vkAllocateMemory(device_, &allocate, nullptr, &result.memory));
    check(vkBindBufferMemory(device_, result.buffer, result.memory, 0));
    check(vkMapMemory(device_, result.memory, 0, VK_WHOLE_SIZE, 0, &result.data)); return result;
}
void MrtDevice::free(Buffer& value) { vkUnmapMemory(device_, value.memory); vkDestroyBuffer(device_, value.buffer, nullptr); vkFreeMemory(device_, value.memory, nullptr); }
VkShaderModule MrtDevice::shader(const uint32_t* code, size_t bytes) {
    VkShaderModuleCreateInfo create{VK_STRUCTURE_TYPE_SHADER_MODULE_CREATE_INFO}; create.codeSize = bytes; create.pCode = code;
    VkShaderModule module; check(vkCreateShaderModule(device_, &create, nullptr, &module)); return module;
}
VkRenderPass MrtDevice::renderPass(int count, VkFormat format) {
    std::vector<VkAttachmentDescription> attachments(count);
    std::vector<VkAttachmentReference> references(count);
    for (int i = 0; i < count; ++i) {
        attachments[i].format = format; attachments[i].samples = VK_SAMPLE_COUNT_1_BIT;
        attachments[i].loadOp = VK_ATTACHMENT_LOAD_OP_DONT_CARE; attachments[i].storeOp = VK_ATTACHMENT_STORE_OP_STORE;
        attachments[i].initialLayout = VK_IMAGE_LAYOUT_GENERAL; attachments[i].finalLayout = VK_IMAGE_LAYOUT_GENERAL;
        references[i] = {uint32_t(i), VK_IMAGE_LAYOUT_GENERAL};
    }
    VkSubpassDescription subpass{}; subpass.pipelineBindPoint = VK_PIPELINE_BIND_POINT_GRAPHICS;
    subpass.colorAttachmentCount = count; subpass.pColorAttachments = references.data();
    std::array<VkSubpassDependency, 2> dependencies{};
    dependencies[0] = {VK_SUBPASS_EXTERNAL, 0, VK_PIPELINE_STAGE_ALL_COMMANDS_BIT, VK_PIPELINE_STAGE_COLOR_ATTACHMENT_OUTPUT_BIT,
        VK_ACCESS_MEMORY_WRITE_BIT | VK_ACCESS_MEMORY_READ_BIT, VK_ACCESS_COLOR_ATTACHMENT_WRITE_BIT, 0};
    dependencies[1] = {0, VK_SUBPASS_EXTERNAL, VK_PIPELINE_STAGE_COLOR_ATTACHMENT_OUTPUT_BIT, VK_PIPELINE_STAGE_ALL_COMMANDS_BIT,
        VK_ACCESS_COLOR_ATTACHMENT_WRITE_BIT, VK_ACCESS_MEMORY_READ_BIT | VK_ACCESS_MEMORY_WRITE_BIT, 0};
    VkRenderPassCreateInfo create{VK_STRUCTURE_TYPE_RENDER_PASS_CREATE_INFO};
    create.attachmentCount = count; create.pAttachments = attachments.data(); create.subpassCount = 1; create.pSubpasses = &subpass;
    create.dependencyCount = dependencies.size(); create.pDependencies = dependencies.data();
    VkRenderPass result; check(vkCreateRenderPass(device_, &create, nullptr, &result)); return result;
}
void MrtDevice::init(bool smooth) {
    smooth_ = smooth;
    VkApplicationInfo app{VK_STRUCTURE_TYPE_APPLICATION_INFO}; app.pApplicationName = "AASC声纹Vulkan MRT4"; app.apiVersion = VK_API_VERSION_1_1;
    VkInstanceCreateInfo instance{VK_STRUCTURE_TYPE_INSTANCE_CREATE_INFO}; instance.pApplicationInfo = &app;
    check(vkCreateInstance(&instance, nullptr, &instance_));
    uint32_t count = 0; check(vkEnumeratePhysicalDevices(instance_, &count, nullptr));
    std::vector<VkPhysicalDevice> devices(count); check(vkEnumeratePhysicalDevices(instance_, &count, devices.data()));
    uint32_t family = 0;
    for (auto candidate : devices) {
        VkPhysicalDeviceProperties properties; vkGetPhysicalDeviceProperties(candidate, &properties);
        if (properties.deviceType == VK_PHYSICAL_DEVICE_TYPE_CPU) continue;
        uint32_t families = 0; vkGetPhysicalDeviceQueueFamilyProperties(candidate, &families, nullptr);
        std::vector<VkQueueFamilyProperties> queues(families); vkGetPhysicalDeviceQueueFamilyProperties(candidate, &families, queues.data());
        for (uint32_t i = 0; i < families; ++i) if (queues[i].queueFlags & VK_QUEUE_GRAPHICS_BIT) {
            physical_ = candidate; family = i; name_ = properties.deviceName; break;
        }
        if (physical_) break;
    }
    if (!physical_) throw std::runtime_error("无硬件Vulkan图形队列");
    VkFormatProperties format; vkGetPhysicalDeviceFormatProperties(physical_, VK_FORMAT_R16G16B16A16_SFLOAT, &format);
    if (!(format.optimalTilingFeatures & VK_FORMAT_FEATURE_COLOR_ATTACHMENT_BIT)) throw std::runtime_error("GPU不支持FP16颜色附件");
    const float priority = smooth ? 0.0f : 1.0f;
    VkDeviceQueueCreateInfo queue{VK_STRUCTURE_TYPE_DEVICE_QUEUE_CREATE_INFO}; queue.queueFamilyIndex = family; queue.queueCount = 1; queue.pQueuePriorities = &priority;
    VkDeviceCreateInfo create{VK_STRUCTURE_TYPE_DEVICE_CREATE_INFO}; create.queueCreateInfoCount = 1; create.pQueueCreateInfos = &queue;
    check(vkCreateDevice(physical_, &create, nullptr, &device_)); vkGetDeviceQueue(device_, family, 0, &queue_);
    VkCommandPoolCreateInfo pool{VK_STRUCTURE_TYPE_COMMAND_POOL_CREATE_INFO}; pool.flags = VK_COMMAND_POOL_CREATE_RESET_COMMAND_BUFFER_BIT; pool.queueFamilyIndex = family;
    check(vkCreateCommandPool(device_, &pool, nullptr, &pool_));
    VkCommandBufferAllocateInfo commands{VK_STRUCTURE_TYPE_COMMAND_BUFFER_ALLOCATE_INFO}; commands.commandPool = pool_; commands.level = VK_COMMAND_BUFFER_LEVEL_PRIMARY; commands.commandBufferCount = 1;
    check(vkAllocateCommandBuffers(device_, &commands, &command_));
    VkFenceCreateInfo fence{VK_STRUCTURE_TYPE_FENCE_CREATE_INFO}; check(vkCreateFence(device_, &fence, nullptr, &fence_));
    std::array<VkDescriptorSetLayoutBinding, 5> bindings{};
    for (int i = 0; i < 5; ++i) bindings[i] = {uint32_t(i), VK_DESCRIPTOR_TYPE_COMBINED_IMAGE_SAMPLER, 1, VK_SHADER_STAGE_FRAGMENT_BIT, nullptr};
    VkDescriptorSetLayoutCreateInfo layout{VK_STRUCTURE_TYPE_DESCRIPTOR_SET_LAYOUT_CREATE_INFO}; layout.bindingCount = 5; layout.pBindings = bindings.data();
    check(vkCreateDescriptorSetLayout(device_, &layout, nullptr, &bindings_));
    VkDescriptorPoolSize size{VK_DESCRIPTOR_TYPE_COMBINED_IMAGE_SAMPLER, 8192};
    VkDescriptorPoolCreateInfo descriptors{VK_STRUCTURE_TYPE_DESCRIPTOR_POOL_CREATE_INFO}; descriptors.maxSets = 1024; descriptors.poolSizeCount = 1; descriptors.pPoolSizes = &size;
    check(vkCreateDescriptorPool(device_, &descriptors, nullptr, &descriptors_));
    VkSamplerCreateInfo sampler{VK_STRUCTURE_TYPE_SAMPLER_CREATE_INFO}; sampler.magFilter = sampler.minFilter = VK_FILTER_NEAREST;
    sampler.addressModeU = sampler.addressModeV = sampler.addressModeW = VK_SAMPLER_ADDRESS_MODE_CLAMP_TO_EDGE;
    check(vkCreateSampler(device_, &sampler, nullptr, &sampler_));
    vertex_ = shader(spv_gfx_fullscreen_vert, sizeof(spv_gfx_fullscreen_vert));
    mrtPass_ = renderPass(4, VK_FORMAT_R16G16B16A16_SFLOAT); poolPass_ = renderPass(1, VK_FORMAT_R32G32B32A32_SFLOAT);
}
void MrtDevice::begin() {
    if (recording_) return;
    check(vkResetCommandBuffer(command_, 0));
    VkCommandBufferBeginInfo begin{VK_STRUCTURE_TYPE_COMMAND_BUFFER_BEGIN_INFO}; begin.flags = VK_COMMAND_BUFFER_USAGE_ONE_TIME_SUBMIT_BIT;
    check(vkBeginCommandBuffer(command_, &begin)); recording_ = true; draws_ = 0;
}
void MrtDevice::flush() {
    if (!recording_) return;
    check(vkEndCommandBuffer(command_)); check(vkResetFences(device_, 1, &fence_));
    VkSubmitInfo submit{VK_STRUCTURE_TYPE_SUBMIT_INFO}; submit.commandBufferCount = 1; submit.pCommandBuffers = &command_;
    check(vkQueueSubmit(queue_, 1, &submit, fence_));
    check(vkWaitForFences(device_, 1, &fence_, VK_TRUE, 120000000000ull)); recording_ = false;
    check(vkResetDescriptorPool(device_, descriptors_, 0));
}
unsigned MrtDevice::texture(int width, int height, int depth, VkFormat format, const void* bytes) {
    flush();
    auto texture = std::make_unique<Texture>(); texture->width = width; texture->height = height; texture->depth = depth; texture->format = format;
    VkImageCreateInfo create{VK_STRUCTURE_TYPE_IMAGE_CREATE_INFO}; create.imageType = VK_IMAGE_TYPE_2D; create.format = format;
    create.extent = {uint32_t(width), uint32_t(height), 1}; create.mipLevels = 1; create.arrayLayers = depth; create.samples = VK_SAMPLE_COUNT_1_BIT;
    create.tiling = VK_IMAGE_TILING_OPTIMAL; create.usage = VK_IMAGE_USAGE_SAMPLED_BIT | VK_IMAGE_USAGE_TRANSFER_SRC_BIT | VK_IMAGE_USAGE_TRANSFER_DST_BIT | VK_IMAGE_USAGE_COLOR_ATTACHMENT_BIT;
    check(vkCreateImage(device_, &create, nullptr, &texture->image));
    VkMemoryRequirements requirements; vkGetImageMemoryRequirements(device_, texture->image, &requirements);
    VkMemoryAllocateInfo allocate{VK_STRUCTURE_TYPE_MEMORY_ALLOCATE_INFO}; allocate.allocationSize = requirements.size;
    allocate.memoryTypeIndex = memoryType(requirements.memoryTypeBits, VK_MEMORY_PROPERTY_DEVICE_LOCAL_BIT);
    check(vkAllocateMemory(device_, &allocate, nullptr, &texture->memory)); check(vkBindImageMemory(device_, texture->image, texture->memory, 0));
    VkImageViewCreateInfo view{VK_STRUCTURE_TYPE_IMAGE_VIEW_CREATE_INFO}; view.image = texture->image; view.viewType = depth == 1 ? VK_IMAGE_VIEW_TYPE_2D : VK_IMAGE_VIEW_TYPE_2D_ARRAY;
    view.format = format; view.subresourceRange = {VK_IMAGE_ASPECT_COLOR_BIT, 0, 1, 0, uint32_t(depth)};
    check(vkCreateImageView(device_, &view, nullptr, &texture->view));
    if ((depth == 4 && format == VK_FORMAT_R16G16B16A16_SFLOAT) || (depth == 1 && format == VK_FORMAT_R32G32B32A32_SFLOAT)) {
        for (int layer = 0; layer < depth; ++layer) {
            view.viewType = VK_IMAGE_VIEW_TYPE_2D; view.subresourceRange.baseArrayLayer = layer; view.subresourceRange.layerCount = 1;
            VkImageView attachment; check(vkCreateImageView(device_, &view, nullptr, &attachment)); texture->layers.push_back(attachment);
        }
        VkFramebufferCreateInfo framebuffer{VK_STRUCTURE_TYPE_FRAMEBUFFER_CREATE_INFO}; framebuffer.renderPass = depth == 4 ? mrtPass_ : poolPass_;
        framebuffer.attachmentCount = depth; framebuffer.pAttachments = texture->layers.data(); framebuffer.width = width; framebuffer.height = height; framebuffer.layers = 1;
        check(vkCreateFramebuffer(device_, &framebuffer, nullptr, &texture->framebuffer));
    }
    textures_.push_back(std::move(texture)); const unsigned id = textures_.size();
    begin();
    VkImageMemoryBarrier barrier{VK_STRUCTURE_TYPE_IMAGE_MEMORY_BARRIER}; barrier.image = textures_.back()->image;
    barrier.oldLayout = VK_IMAGE_LAYOUT_UNDEFINED; barrier.newLayout = VK_IMAGE_LAYOUT_GENERAL;
    barrier.srcQueueFamilyIndex = barrier.dstQueueFamilyIndex = VK_QUEUE_FAMILY_IGNORED;
    barrier.subresourceRange = {VK_IMAGE_ASPECT_COLOR_BIT, 0, 1, 0, uint32_t(depth)}; barrier.dstAccessMask = VK_ACCESS_MEMORY_READ_BIT | VK_ACCESS_MEMORY_WRITE_BIT;
    vkCmdPipelineBarrier(command_, VK_PIPELINE_STAGE_TOP_OF_PIPE_BIT, VK_PIPELINE_STAGE_ALL_COMMANDS_BIT, 0, 0, nullptr, 0, nullptr, 1, &barrier);
    flush(); if (bytes) upload(id, width, height, depth, bytes); return id;
}
void MrtDevice::upload(unsigned id, int width, int height, int depth, const void* bytes) {
    flush(); auto& texture = *textures_.at(id - 1);
    const size_t count = size_t(width) * height * depth * (texture.format == VK_FORMAT_R16G16B16A16_SFLOAT ? 8 : 16);
    auto staging = buffer(count); memcpy(staging.data, bytes, count); begin();
    VkBufferImageCopy copy{}; copy.imageSubresource = {VK_IMAGE_ASPECT_COLOR_BIT, 0, 0, uint32_t(depth)}; copy.imageExtent = {uint32_t(width), uint32_t(height), 1};
    vkCmdCopyBufferToImage(command_, staging.buffer, texture.image, VK_IMAGE_LAYOUT_GENERAL, 1, &copy);
    VkMemoryBarrier barrier{VK_STRUCTURE_TYPE_MEMORY_BARRIER}; barrier.srcAccessMask = VK_ACCESS_TRANSFER_WRITE_BIT; barrier.dstAccessMask = VK_ACCESS_SHADER_READ_BIT;
    vkCmdPipelineBarrier(command_, VK_PIPELINE_STAGE_TRANSFER_BIT, VK_PIPELINE_STAGE_FRAGMENT_SHADER_BIT, 0, 1, &barrier, 0, nullptr, 0, nullptr);
    flush(); free(staging);
}
std::vector<float> MrtDevice::read(unsigned id) {
    flush(); auto& texture = *textures_.at(id - 1);
    std::vector<float> result(size_t(texture.width) * texture.height * texture.depth * 4);
    auto staging = buffer(result.size() * sizeof(float)); begin();
    VkBufferImageCopy copy{}; copy.imageSubresource = {VK_IMAGE_ASPECT_COLOR_BIT, 0, 0, uint32_t(texture.depth)};
    copy.imageExtent = {uint32_t(texture.width), uint32_t(texture.height), 1};
    vkCmdCopyImageToBuffer(command_, texture.image, VK_IMAGE_LAYOUT_GENERAL, staging.buffer, 1, &copy); flush();
    memcpy(result.data(), staging.data, result.size() * sizeof(float)); free(staging); return result;
}
MrtDevice::Program MrtDevice::program(const uint32_t* fragment, size_t bytes, int inputs, int constants, bool mrt4) {
    Program program{}; program.inputs = inputs; program.constants = constants;
    VkPushConstantRange range{VK_SHADER_STAGE_FRAGMENT_BIT, 0, uint32_t(constants * sizeof(int))};
    VkPipelineLayoutCreateInfo layout{VK_STRUCTURE_TYPE_PIPELINE_LAYOUT_CREATE_INFO}; layout.setLayoutCount = 1; layout.pSetLayouts = &bindings_;
    layout.pushConstantRangeCount = constants ? 1 : 0; layout.pPushConstantRanges = &range;
    check(vkCreatePipelineLayout(device_, &layout, nullptr, &program.layout));
    VkShaderModule frag = shader(fragment, bytes);
    VkPipelineShaderStageCreateInfo stages[2]{};
    for (int i = 0; i < 2; ++i) { stages[i].sType = VK_STRUCTURE_TYPE_PIPELINE_SHADER_STAGE_CREATE_INFO; stages[i].pName = "main"; }
    stages[0].stage = VK_SHADER_STAGE_VERTEX_BIT; stages[0].module = vertex_; stages[1].stage = VK_SHADER_STAGE_FRAGMENT_BIT; stages[1].module = frag;
    VkPipelineVertexInputStateCreateInfo vertex{VK_STRUCTURE_TYPE_PIPELINE_VERTEX_INPUT_STATE_CREATE_INFO};
    VkPipelineInputAssemblyStateCreateInfo assembly{VK_STRUCTURE_TYPE_PIPELINE_INPUT_ASSEMBLY_STATE_CREATE_INFO}; assembly.topology = VK_PRIMITIVE_TOPOLOGY_TRIANGLE_LIST;
    VkPipelineViewportStateCreateInfo viewport{VK_STRUCTURE_TYPE_PIPELINE_VIEWPORT_STATE_CREATE_INFO}; viewport.viewportCount = viewport.scissorCount = 1;
    VkPipelineRasterizationStateCreateInfo raster{VK_STRUCTURE_TYPE_PIPELINE_RASTERIZATION_STATE_CREATE_INFO}; raster.polygonMode = VK_POLYGON_MODE_FILL; raster.lineWidth = 1;
    VkPipelineMultisampleStateCreateInfo samples{VK_STRUCTURE_TYPE_PIPELINE_MULTISAMPLE_STATE_CREATE_INFO}; samples.rasterizationSamples = VK_SAMPLE_COUNT_1_BIT;
    std::array<VkPipelineColorBlendAttachmentState, 4> blends{}; for (auto& blend : blends) blend.colorWriteMask = 15;
    VkPipelineColorBlendStateCreateInfo blend{VK_STRUCTURE_TYPE_PIPELINE_COLOR_BLEND_STATE_CREATE_INFO}; blend.attachmentCount = mrt4 ? 4 : 1; blend.pAttachments = blends.data();
    VkDynamicState states[] = {VK_DYNAMIC_STATE_VIEWPORT, VK_DYNAMIC_STATE_SCISSOR};
    VkPipelineDynamicStateCreateInfo dynamic{VK_STRUCTURE_TYPE_PIPELINE_DYNAMIC_STATE_CREATE_INFO}; dynamic.dynamicStateCount = 2; dynamic.pDynamicStates = states;
    VkGraphicsPipelineCreateInfo create{VK_STRUCTURE_TYPE_GRAPHICS_PIPELINE_CREATE_INFO}; create.stageCount = 2; create.pStages = stages;
    create.pVertexInputState = &vertex; create.pInputAssemblyState = &assembly; create.pViewportState = &viewport;
    create.pRasterizationState = &raster; create.pMultisampleState = &samples; create.pColorBlendState = &blend; create.pDynamicState = &dynamic;
    create.layout = program.layout; create.renderPass = mrt4 ? mrtPass_ : poolPass_;
    const auto result = vkCreateGraphicsPipelines(device_, VK_NULL_HANDLE, 1, &create, nullptr, &program.pipeline);
    vkDestroyShaderModule(device_, frag, nullptr);
    if (result != VK_SUCCESS) {
        if (program.pipeline) vkDestroyPipeline(device_, program.pipeline, nullptr);
        vkDestroyPipelineLayout(device_, program.layout, nullptr);
        throw std::runtime_error("声纹MRT4片元shader链接失败(" + std::to_string(inputs) + "纹理): " + std::to_string(result));
    }
    programs_.push_back(program); return program;
}
void MrtDevice::draw(const Program& program, const std::vector<unsigned>& inputs, unsigned out, int width, int height, const std::vector<int>& constants) {
    begin(); auto& output = *textures_.at(out - 1);
    VkDescriptorSetAllocateInfo allocate{VK_STRUCTURE_TYPE_DESCRIPTOR_SET_ALLOCATE_INFO}; allocate.descriptorPool = descriptors_; allocate.descriptorSetCount = 1; allocate.pSetLayouts = &bindings_;
    VkDescriptorSet set; check(vkAllocateDescriptorSets(device_, &allocate, &set));
    std::vector<VkDescriptorImageInfo> images(inputs.size()); std::vector<VkWriteDescriptorSet> writes(inputs.size());
    for (size_t i = 0; i < inputs.size(); ++i) {
        images[i] = {sampler_, textures_.at(inputs[i] - 1)->view, VK_IMAGE_LAYOUT_GENERAL};
        writes[i] = {VK_STRUCTURE_TYPE_WRITE_DESCRIPTOR_SET}; writes[i].dstSet = set; writes[i].dstBinding = i;
        writes[i].descriptorCount = 1; writes[i].descriptorType = VK_DESCRIPTOR_TYPE_COMBINED_IMAGE_SAMPLER; writes[i].pImageInfo = &images[i];
    }
    vkUpdateDescriptorSets(device_, writes.size(), writes.data(), 0, nullptr);
    VkRenderPassBeginInfo render{VK_STRUCTURE_TYPE_RENDER_PASS_BEGIN_INFO}; render.renderPass = output.depth == 4 ? mrtPass_ : poolPass_;
    render.framebuffer = output.framebuffer; render.renderArea.extent = {uint32_t(width), uint32_t(height)};
    vkCmdBeginRenderPass(command_, &render, VK_SUBPASS_CONTENTS_INLINE);
    vkCmdBindPipeline(command_, VK_PIPELINE_BIND_POINT_GRAPHICS, program.pipeline);
    vkCmdBindDescriptorSets(command_, VK_PIPELINE_BIND_POINT_GRAPHICS, program.layout, 0, 1, &set, 0, nullptr);
    if (!constants.empty()) vkCmdPushConstants(command_, program.layout, VK_SHADER_STAGE_FRAGMENT_BIT, 0, constants.size() * 4, constants.data());
    VkViewport viewport{0, 0, float(width), float(height), 0, 1}; VkRect2D scissor{{0, 0}, {uint32_t(width), uint32_t(height)}};
    vkCmdSetViewport(command_, 0, 1, &viewport); vkCmdSetScissor(command_, 0, 1, &scissor);
    vkCmdDraw(command_, 3, 1, 0, 0); vkCmdEndRenderPass(command_);
    if (++draws_ >= (smooth_ ? 4 : 24)) flush();
}
MrtDevice::~MrtDevice() {
    if (!device_) { if (instance_) vkDestroyInstance(instance_, nullptr); return; }
    vkDeviceWaitIdle(device_);
    for (auto& texture : textures_) {
        if (texture->framebuffer) vkDestroyFramebuffer(device_, texture->framebuffer, nullptr);
        for (auto layer : texture->layers) vkDestroyImageView(device_, layer, nullptr);
        vkDestroyImageView(device_, texture->view, nullptr); vkDestroyImage(device_, texture->image, nullptr); vkFreeMemory(device_, texture->memory, nullptr);
    }
    for (auto& program : programs_) { vkDestroyPipeline(device_, program.pipeline, nullptr); vkDestroyPipelineLayout(device_, program.layout, nullptr); }
    if (mrtPass_) vkDestroyRenderPass(device_, mrtPass_, nullptr); if (poolPass_) vkDestroyRenderPass(device_, poolPass_, nullptr);
    if (vertex_) vkDestroyShaderModule(device_, vertex_, nullptr); if (sampler_) vkDestroySampler(device_, sampler_, nullptr);
    if (bindings_) vkDestroyDescriptorSetLayout(device_, bindings_, nullptr); if (descriptors_) vkDestroyDescriptorPool(device_, descriptors_, nullptr);
    if (fence_) vkDestroyFence(device_, fence_, nullptr); if (pool_) vkDestroyCommandPool(device_, pool_, nullptr);
    vkDestroyDevice(device_, nullptr); vkDestroyInstance(instance_, nullptr);
}
}
