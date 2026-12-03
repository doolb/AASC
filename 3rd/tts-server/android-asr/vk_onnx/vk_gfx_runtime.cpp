#include "vk_gfx_runtime.h"
#include "shaders_spv.h"

#include <cstdio>
#include <cstring>
#include <cmath>
#include <algorithm>

#define VK_CHECK(x) do { \
    VkResult _r = (x); \
    if (_r != VK_SUCCESS) { \
        fprintf(stderr, "Vulkan GFX error %d at %s:%d (%s)\n", _r, __FILE__, __LINE__, #x); \
        return false; \
    } \
} while (0)

namespace {

struct GfxEmbedPC   { int32_t T, lang_id, text_norm_id, embed_off4; };
struct GfxLnStatsPC { int32_t D4; float invD, eps; };
struct GfxLnApplyPC { int32_t T, gamma_off4, beta_off4; };
struct GfxQLinearPC { int32_t K4, bias_off4, flags; float scale255, zp_norm; };
struct GfxMhaQkPC   { int32_t T; float scale; };
struct GfxTPc       { int32_t T; };
struct GfxFsmnPC    { int32_t T, fsmn_off4; };
struct GfxArgmaxPC  { int32_t N4, vocab_size; };

float half_to_float(uint16_t h) {
    uint32_t s = uint32_t(h & 0x8000u) << 16;
    uint32_t e = (h >> 10) & 0x1Fu;
    uint32_t m = h & 0x03FFu;
    uint32_t f;
    if (e == 0) {
        if (m == 0) {
            f = s;
        } else {
            e = 127 - 14;
            while ((m & 0x0400u) == 0) { m <<= 1; e--; }
            m &= 0x03FFu;
            f = s | (e << 23) | (m << 13);
        }
    } else if (e == 31) {
        f = s | 0x7F800000u | (m << 13);
    } else {
        f = s | ((e + (127 - 15)) << 23) | (m << 13);
    }
    float out;
    memcpy(&out, &f, 4);
    return out;
}

VkDescriptorSetLayout create_frag_dsl(VkDevice dev, const std::vector<VkDescriptorType>& types) {
    std::vector<VkDescriptorSetLayoutBinding> bindings(types.size());
    for (size_t i = 0; i < types.size(); i++) {
        bindings[i].binding = static_cast<uint32_t>(i);
        bindings[i].descriptorType = types[i];
        bindings[i].descriptorCount = 1;
        bindings[i].stageFlags = VK_SHADER_STAGE_FRAGMENT_BIT;
    }
    VkDescriptorSetLayoutCreateInfo ci{};
    ci.sType = VK_STRUCTURE_TYPE_DESCRIPTOR_SET_LAYOUT_CREATE_INFO;
    ci.bindingCount = static_cast<uint32_t>(bindings.size());
    ci.pBindings = bindings.data();
    VkDescriptorSetLayout dsl = VK_NULL_HANDLE;
    if (vkCreateDescriptorSetLayout(dev, &ci, nullptr, &dsl) != VK_SUCCESS) return VK_NULL_HANDLE;
    return dsl;
}

struct DsBindItem {
    bool is_img;
    VkImageView view;
    VkSampler sampler;
    VkBuffer buf;
};

void update_ds(VkDevice dev, VkDescriptorSet ds, const std::vector<DsBindItem>& items) {
    std::vector<VkDescriptorImageInfo> iinfos(items.size());
    std::vector<VkDescriptorBufferInfo> binfos(items.size());
    std::vector<VkWriteDescriptorSet> writes(items.size());
    for (size_t i = 0; i < items.size(); i++) {
        writes[i] = {};
        writes[i].sType = VK_STRUCTURE_TYPE_WRITE_DESCRIPTOR_SET;
        writes[i].dstSet = ds;
        writes[i].dstBinding = static_cast<uint32_t>(i);
        writes[i].descriptorCount = 1;
        if (items[i].is_img) {
            iinfos[i] = {items[i].sampler, items[i].view, VK_IMAGE_LAYOUT_SHADER_READ_ONLY_OPTIMAL};
            writes[i].descriptorType = VK_DESCRIPTOR_TYPE_COMBINED_IMAGE_SAMPLER;
            writes[i].pImageInfo = &iinfos[i];
        } else {
            binfos[i] = {items[i].buf, 0, VK_WHOLE_SIZE};
            writes[i].descriptorType = VK_DESCRIPTOR_TYPE_STORAGE_BUFFER;
            writes[i].pBufferInfo = &binfos[i];
        }
    }
    vkUpdateDescriptorSets(dev, static_cast<uint32_t>(writes.size()), writes.data(), 0, nullptr);
}

} // namespace

VkGfxSenseVoiceRuntime::~VkGfxSenseVoiceRuntime() {
    destroy();
}

uint32_t VkGfxSenseVoiceRuntime::find_memory_type(uint32_t type_bits, VkMemoryPropertyFlags req, VkMemoryPropertyFlags pref, VkMemoryPropertyFlags avoid) {
    VkPhysicalDeviceMemoryProperties mp{};
    vkGetPhysicalDeviceMemoryProperties(phys_dev_, &mp);
    int best = -1;
    int best_score = -1000;
    for (uint32_t i = 0; i < mp.memoryTypeCount; i++) {
        if ((type_bits & (1u << i)) == 0) continue;
        VkMemoryPropertyFlags f = mp.memoryTypes[i].propertyFlags;
        if ((f & req) != req) continue;
        int score = 0;
        if ((f & pref) == pref) score += 100;
        else score += __builtin_popcount(f & pref) * 10;
        if (avoid && (f & avoid)) score -= 50;
        if (score > best_score) {
            best_score = score;
            best = static_cast<int>(i);
        }
    }
    return best >= 0 ? static_cast<uint32_t>(best) : UINT32_MAX;
}

bool VkGfxSenseVoiceRuntime::create_buffer(VkDeviceSize size, VkBufferUsageFlags usage, VkMemoryPropertyFlags req, VkMemoryPropertyFlags pref, VkBufferAlloc& out) {
    VkBufferCreateInfo bci{};
    bci.sType = VK_STRUCTURE_TYPE_BUFFER_CREATE_INFO;
    bci.size = size;
    bci.usage = usage;
    bci.sharingMode = VK_SHARING_MODE_EXCLUSIVE;
    VK_CHECK(vkCreateBuffer(device_, &bci, nullptr, &out.buf));

    VkMemoryRequirements mr{};
    vkGetBufferMemoryRequirements(device_, out.buf, &mr);
    uint32_t mt = find_memory_type(mr.memoryTypeBits, req, pref, 0);
    if (mt == UINT32_MAX) {
        fprintf(stderr, "No memory type for GFX buffer size=%llu\n", (unsigned long long)size);
        return false;
    }
    VkPhysicalDeviceMemoryProperties mp{};
    vkGetPhysicalDeviceMemoryProperties(phys_dev_, &mp);
    out.coherent = (mp.memoryTypes[mt].propertyFlags & VK_MEMORY_PROPERTY_HOST_COHERENT_BIT) != 0;

    VkMemoryAllocateInfo mai{};
    mai.sType = VK_STRUCTURE_TYPE_MEMORY_ALLOCATE_INFO;
    mai.allocationSize = mr.size;
    mai.memoryTypeIndex = mt;
    VK_CHECK(vkAllocateMemory(device_, &mai, nullptr, &out.mem));
    VK_CHECK(vkBindBufferMemory(device_, out.buf, out.mem, 0));
    out.size = size;
    if (mp.memoryTypes[mt].propertyFlags & VK_MEMORY_PROPERTY_HOST_VISIBLE_BIT) {
        VK_CHECK(vkMapMemory(device_, out.mem, 0, VK_WHOLE_SIZE, 0, &out.mapped));
    }
    return true;
}

void VkGfxSenseVoiceRuntime::destroy_buffer(VkBufferAlloc& b) {
    if (b.mapped) { vkUnmapMemory(device_, b.mem); b.mapped = nullptr; }
    if (b.buf) { vkDestroyBuffer(device_, b.buf, nullptr); b.buf = VK_NULL_HANDLE; }
    if (b.mem) { vkFreeMemory(device_, b.mem, nullptr); b.mem = VK_NULL_HANDLE; }
    b.size = 0;
}

bool VkGfxSenseVoiceRuntime::create_tex_target(uint32_t width, uint32_t height, uint32_t layers, VkFormat fmt,
                                               VkRenderPass rp, VkImageUsageFlags extra_usage, VkTexTarget& out) {
    out.width = width;
    out.height = height;
    out.layers = layers;

    VkImageCreateInfo ici{};
    ici.sType = VK_STRUCTURE_TYPE_IMAGE_CREATE_INFO;
    ici.imageType = VK_IMAGE_TYPE_2D;
    ici.format = fmt;
    ici.extent = {width, height, 1};
    ici.mipLevels = 1;
    ici.arrayLayers = layers;
    ici.samples = VK_SAMPLE_COUNT_1_BIT;
    ici.tiling = VK_IMAGE_TILING_OPTIMAL;
    ici.usage = VK_IMAGE_USAGE_SAMPLED_BIT | (rp != VK_NULL_HANDLE ? VK_IMAGE_USAGE_COLOR_ATTACHMENT_BIT : 0u) | extra_usage;
    ici.sharingMode = VK_SHARING_MODE_EXCLUSIVE;
    ici.initialLayout = VK_IMAGE_LAYOUT_UNDEFINED;
    VK_CHECK(vkCreateImage(device_, &ici, nullptr, &out.img));

    VkMemoryRequirements mr{};
    vkGetImageMemoryRequirements(device_, out.img, &mr);
    uint32_t mt = find_memory_type(mr.memoryTypeBits, VK_MEMORY_PROPERTY_DEVICE_LOCAL_BIT, VK_MEMORY_PROPERTY_DEVICE_LOCAL_BIT, 0);
    if (mt == UINT32_MAX) return false;
    VkMemoryAllocateInfo mai{};
    mai.sType = VK_STRUCTURE_TYPE_MEMORY_ALLOCATE_INFO;
    mai.allocationSize = mr.size;
    mai.memoryTypeIndex = mt;
    VK_CHECK(vkAllocateMemory(device_, &mai, nullptr, &out.mem));
    VK_CHECK(vkBindImageMemory(device_, out.img, out.mem, 0));

    VkImageViewCreateInfo ivci{};
    ivci.sType = VK_STRUCTURE_TYPE_IMAGE_VIEW_CREATE_INFO;
    ivci.image = out.img;
    ivci.viewType = (layers > 1) ? VK_IMAGE_VIEW_TYPE_2D_ARRAY : VK_IMAGE_VIEW_TYPE_2D;
    ivci.format = fmt;
    ivci.subresourceRange = {VK_IMAGE_ASPECT_COLOR_BIT, 0, 1, 0, layers};
    VK_CHECK(vkCreateImageView(device_, &ivci, nullptr, &out.sample_view));

    if (rp != VK_NULL_HANDLE) {
        VkImageView atts[4] = {};
        if (layers == 1) {
            atts[0] = out.sample_view;
        } else {
            for (uint32_t l = 0; l < layers; l++) {
                VkImageViewCreateInfo lv = ivci;
                lv.viewType = VK_IMAGE_VIEW_TYPE_2D;
                lv.subresourceRange = {VK_IMAGE_ASPECT_COLOR_BIT, 0, 1, l, 1};
                VK_CHECK(vkCreateImageView(device_, &lv, nullptr, &out.layer_views[l]));
                atts[l] = out.layer_views[l];
            }
        }
        VkFramebufferCreateInfo fbci{};
        fbci.sType = VK_STRUCTURE_TYPE_FRAMEBUFFER_CREATE_INFO;
        fbci.renderPass = rp;
        fbci.attachmentCount = layers;
        fbci.pAttachments = atts;
        fbci.width = width;
        fbci.height = height;
        fbci.layers = 1;
        VK_CHECK(vkCreateFramebuffer(device_, &fbci, nullptr, &out.fb));
    }
    return true;
}

void VkGfxSenseVoiceRuntime::destroy_tex_target(VkTexTarget& t) {
    if (t.fb) { vkDestroyFramebuffer(device_, t.fb, nullptr); t.fb = VK_NULL_HANDLE; }
    for (int i = 0; i < 4; i++) {
        if (t.layer_views[i]) { vkDestroyImageView(device_, t.layer_views[i], nullptr); t.layer_views[i] = VK_NULL_HANDLE; }
    }
    if (t.sample_view) { vkDestroyImageView(device_, t.sample_view, nullptr); t.sample_view = VK_NULL_HANDLE; }
    if (t.img) { vkDestroyImage(device_, t.img, nullptr); t.img = VK_NULL_HANDLE; }
    if (t.mem) { vkFreeMemory(device_, t.mem, nullptr); t.mem = VK_NULL_HANDLE; }
}

bool VkGfxSenseVoiceRuntime::upload_weight_textures_2d(const uint32_t* texels, const std::vector<WeightTexDesc>& descs) {
    const size_t n = descs.size();
    w_imgs_.assign(n, VK_NULL_HANDLE);
    w_views_.assign(n, VK_NULL_HANDLE);
    std::vector<VkMemoryRequirements> reqs(n);

    for (size_t i = 0; i < n; i++) {
        VkImageCreateInfo ici{};
        ici.sType = VK_STRUCTURE_TYPE_IMAGE_CREATE_INFO;
        ici.imageType = VK_IMAGE_TYPE_2D;
        ici.format = VK_FORMAT_R8G8B8A8_UNORM;
        ici.extent = {descs[i].width, descs[i].height, 1};
        ici.mipLevels = 1;
        ici.arrayLayers = 1;
        ici.samples = VK_SAMPLE_COUNT_1_BIT;
        ici.tiling = VK_IMAGE_TILING_OPTIMAL;
        ici.usage = VK_IMAGE_USAGE_TRANSFER_DST_BIT | VK_IMAGE_USAGE_SAMPLED_BIT;
        ici.sharingMode = VK_SHARING_MODE_EXCLUSIVE;
        ici.initialLayout = VK_IMAGE_LAYOUT_UNDEFINED;
        VK_CHECK(vkCreateImage(device_, &ici, nullptr, &w_imgs_[i]));
        vkGetImageMemoryRequirements(device_, w_imgs_[i], &reqs[i]);
    }

    constexpr VkDeviceSize MAX_BLOCK = 64ULL * 1024 * 1024;
    size_t idx = 0;
    while (idx < n) {
        uint32_t type_bits = reqs[idx].memoryTypeBits;
        VkDeviceSize block_size = 0;
        std::vector<std::pair<size_t, VkDeviceSize>> items;
        while (idx < n) {
            uint32_t common = type_bits & reqs[idx].memoryTypeBits;
            if (common == 0 && !items.empty()) break;
            VkDeviceSize align = reqs[idx].alignment ? reqs[idx].alignment : 1;
            VkDeviceSize off = (block_size + align - 1) & ~(align - 1);
            if (!items.empty() && off + reqs[idx].size > MAX_BLOCK) break;
            type_bits = common ? common : reqs[idx].memoryTypeBits;
            items.push_back({idx, off});
            block_size = off + reqs[idx].size;
            idx++;
        }
        uint32_t mt = find_memory_type(type_bits, VK_MEMORY_PROPERTY_DEVICE_LOCAL_BIT, VK_MEMORY_PROPERTY_DEVICE_LOCAL_BIT, 0);
        if (mt == UINT32_MAX) return false;
        VkMemoryAllocateInfo mai{};
        mai.sType = VK_STRUCTURE_TYPE_MEMORY_ALLOCATE_INFO;
        mai.allocationSize = block_size;
        mai.memoryTypeIndex = mt;
        VkDeviceMemory mem = VK_NULL_HANDLE;
        VK_CHECK(vkAllocateMemory(device_, &mai, nullptr, &mem));
        w_img_mems_.push_back(mem);
        for (const auto& it : items) {
            VK_CHECK(vkBindImageMemory(device_, w_imgs_[it.first], mem, it.second));
        }
    }

    constexpr VkDeviceSize STG_SIZE = 32ULL * 1024 * 1024;
    VkBufferAlloc stg;
    if (!create_buffer(STG_SIZE, VK_BUFFER_USAGE_TRANSFER_SRC_BIT,
                       VK_MEMORY_PROPERTY_HOST_VISIBLE_BIT | VK_MEMORY_PROPERTY_HOST_COHERENT_BIT,
                       VK_MEMORY_PROPERTY_HOST_VISIBLE_BIT, stg)) {
        return false;
    }

    size_t cur_i = 0;
    while (cur_i < n) {
        VkDeviceSize stg_off = 0;
        std::vector<std::pair<size_t, VkDeviceSize>> batch;
        while (cur_i < n) {
            VkDeviceSize bytes = VkDeviceSize(descs[cur_i].width) * descs[cur_i].height * 4;
            VkDeviceSize aligned = (stg_off + 15) & ~VkDeviceSize(15);
            if (!batch.empty() && aligned + bytes > STG_SIZE) break;
            memcpy(static_cast<uint8_t*>(stg.mapped) + aligned, texels + descs[cur_i].texel_off, bytes);
            batch.push_back({cur_i, aligned});
            stg_off = aligned + bytes;
            cur_i++;
        }

        VkCommandBufferBeginInfo bi{};
        bi.sType = VK_STRUCTURE_TYPE_COMMAND_BUFFER_BEGIN_INFO;
        bi.flags = VK_COMMAND_BUFFER_USAGE_ONE_TIME_SUBMIT_BIT;
        VK_CHECK(vkResetCommandBuffer(cmd_buf_, 0));
        VK_CHECK(vkBeginCommandBuffer(cmd_buf_, &bi));

        std::vector<VkImageMemoryBarrier> pre(batch.size()), post(batch.size());
        for (size_t b = 0; b < batch.size(); b++) {
            VkImage img = w_imgs_[batch[b].first];
            pre[b] = {};
            pre[b].sType = VK_STRUCTURE_TYPE_IMAGE_MEMORY_BARRIER;
            pre[b].oldLayout = VK_IMAGE_LAYOUT_UNDEFINED;
            pre[b].newLayout = VK_IMAGE_LAYOUT_TRANSFER_DST_OPTIMAL;
            pre[b].srcQueueFamilyIndex = VK_QUEUE_FAMILY_IGNORED;
            pre[b].dstQueueFamilyIndex = VK_QUEUE_FAMILY_IGNORED;
            pre[b].image = img;
            pre[b].subresourceRange = {VK_IMAGE_ASPECT_COLOR_BIT, 0, 1, 0, 1};
            pre[b].srcAccessMask = 0;
            pre[b].dstAccessMask = VK_ACCESS_TRANSFER_WRITE_BIT;

            post[b] = pre[b];
            post[b].oldLayout = VK_IMAGE_LAYOUT_TRANSFER_DST_OPTIMAL;
            post[b].newLayout = VK_IMAGE_LAYOUT_SHADER_READ_ONLY_OPTIMAL;
            post[b].srcAccessMask = VK_ACCESS_TRANSFER_WRITE_BIT;
            post[b].dstAccessMask = VK_ACCESS_SHADER_READ_BIT;
        }
        vkCmdPipelineBarrier(cmd_buf_, VK_PIPELINE_STAGE_TOP_OF_PIPE_BIT, VK_PIPELINE_STAGE_TRANSFER_BIT,
                             0, 0, nullptr, 0, nullptr, static_cast<uint32_t>(pre.size()), pre.data());

        for (size_t b = 0; b < batch.size(); b++) {
            size_t wi = batch[b].first;
            VkBufferImageCopy reg{};
            reg.bufferOffset = batch[b].second;
            reg.bufferRowLength = descs[wi].width;
            reg.bufferImageHeight = descs[wi].height;
            reg.imageSubresource = {VK_IMAGE_ASPECT_COLOR_BIT, 0, 0, 1};
            reg.imageOffset = {0, 0, 0};
            reg.imageExtent = {descs[wi].width, descs[wi].height, 1};
            vkCmdCopyBufferToImage(cmd_buf_, stg.buf, w_imgs_[wi], VK_IMAGE_LAYOUT_TRANSFER_DST_OPTIMAL, 1, &reg);
        }

        vkCmdPipelineBarrier(cmd_buf_, VK_PIPELINE_STAGE_TRANSFER_BIT, VK_PIPELINE_STAGE_FRAGMENT_SHADER_BIT,
                             0, 0, nullptr, 0, nullptr, static_cast<uint32_t>(post.size()), post.data());
        VK_CHECK(vkEndCommandBuffer(cmd_buf_));

        VK_CHECK(vkResetFences(device_, 1, &fence_));
        VkSubmitInfo si{};
        si.sType = VK_STRUCTURE_TYPE_SUBMIT_INFO;
        si.commandBufferCount = 1;
        si.pCommandBuffers = &cmd_buf_;
        VK_CHECK(vkQueueSubmit(queue_, 1, &si, fence_));
        VK_CHECK(vkWaitForFences(device_, 1, &fence_, VK_TRUE, UINT64_MAX));
    }
    destroy_buffer(stg);

    for (size_t i = 0; i < n; i++) {
        VkImageViewCreateInfo ivci{};
        ivci.sType = VK_STRUCTURE_TYPE_IMAGE_VIEW_CREATE_INFO;
        ivci.image = w_imgs_[i];
        ivci.viewType = VK_IMAGE_VIEW_TYPE_2D;
        ivci.format = VK_FORMAT_R8G8B8A8_UNORM;
        ivci.subresourceRange = {VK_IMAGE_ASPECT_COLOR_BIT, 0, 1, 0, 1};
        VK_CHECK(vkCreateImageView(device_, &ivci, nullptr, &w_views_[i]));
    }
    return true;
}

bool VkGfxSenseVoiceRuntime::create_render_pass(VkFormat fmt, uint32_t num_color_attachments, VkRenderPass& rp) {
    VkAttachmentDescription atts[4] = {};
    VkAttachmentReference refs[4] = {};
    for (uint32_t i = 0; i < num_color_attachments; i++) {
        atts[i].format = fmt;
        atts[i].samples = VK_SAMPLE_COUNT_1_BIT;
        atts[i].loadOp = VK_ATTACHMENT_LOAD_OP_DONT_CARE;
        atts[i].storeOp = VK_ATTACHMENT_STORE_OP_STORE;
        atts[i].stencilLoadOp = VK_ATTACHMENT_LOAD_OP_DONT_CARE;
        atts[i].stencilStoreOp = VK_ATTACHMENT_STORE_OP_DONT_CARE;
        atts[i].initialLayout = VK_IMAGE_LAYOUT_UNDEFINED;
        atts[i].finalLayout = VK_IMAGE_LAYOUT_SHADER_READ_ONLY_OPTIMAL;
        refs[i] = {i, VK_IMAGE_LAYOUT_COLOR_ATTACHMENT_OPTIMAL};
    }

    VkSubpassDescription subpass{};
    subpass.pipelineBindPoint = VK_PIPELINE_BIND_POINT_GRAPHICS;
    subpass.colorAttachmentCount = num_color_attachments;
    subpass.pColorAttachments = refs;

    VkSubpassDependency deps[2] = {};
    deps[0].srcSubpass = VK_SUBPASS_EXTERNAL;
    deps[0].dstSubpass = 0;
    deps[0].srcStageMask = VK_PIPELINE_STAGE_FRAGMENT_SHADER_BIT | VK_PIPELINE_STAGE_TRANSFER_BIT;
    deps[0].dstStageMask = VK_PIPELINE_STAGE_COLOR_ATTACHMENT_OUTPUT_BIT;
    deps[0].srcAccessMask = VK_ACCESS_SHADER_READ_BIT | VK_ACCESS_TRANSFER_READ_BIT;
    deps[0].dstAccessMask = VK_ACCESS_COLOR_ATTACHMENT_WRITE_BIT;

    deps[1].srcSubpass = 0;
    deps[1].dstSubpass = VK_SUBPASS_EXTERNAL;
    deps[1].srcStageMask = VK_PIPELINE_STAGE_COLOR_ATTACHMENT_OUTPUT_BIT;
    deps[1].dstStageMask = VK_PIPELINE_STAGE_FRAGMENT_SHADER_BIT | VK_PIPELINE_STAGE_TRANSFER_BIT;
    deps[1].srcAccessMask = VK_ACCESS_COLOR_ATTACHMENT_WRITE_BIT;
    deps[1].dstAccessMask = VK_ACCESS_SHADER_READ_BIT | VK_ACCESS_TRANSFER_READ_BIT;

    VkRenderPassCreateInfo rpci{};
    rpci.sType = VK_STRUCTURE_TYPE_RENDER_PASS_CREATE_INFO;
    rpci.attachmentCount = num_color_attachments;
    rpci.pAttachments = atts;
    rpci.subpassCount = 1;
    rpci.pSubpasses = &subpass;
    rpci.dependencyCount = 2;
    rpci.pDependencies = deps;
    VK_CHECK(vkCreateRenderPass(device_, &rpci, nullptr, &rp));
    return true;
}

bool VkGfxSenseVoiceRuntime::create_gfx_pipeline(const uint32_t* frag_spv, size_t frag_bytes, VkRenderPass rp,
                                                 uint32_t num_color_attachments,
                                                 const VkDescriptorSetLayout* dsls, uint32_t dsl_count, uint32_t push_size,
                                                 VkPipelineLayout& layout, VkPipeline& pipe) {
    VkShaderModuleCreateInfo smci{};
    smci.sType = VK_STRUCTURE_TYPE_SHADER_MODULE_CREATE_INFO;
    smci.codeSize = frag_bytes;
    smci.pCode = frag_spv;
    VkShaderModule frag_mod = VK_NULL_HANDLE;
    VK_CHECK(vkCreateShaderModule(device_, &smci, nullptr, &frag_mod));

    VkPushConstantRange pcr{};
    pcr.stageFlags = VK_SHADER_STAGE_FRAGMENT_BIT;
    pcr.offset = 0;
    pcr.size = push_size;

    VkPipelineLayoutCreateInfo plci{};
    plci.sType = VK_STRUCTURE_TYPE_PIPELINE_LAYOUT_CREATE_INFO;
    plci.setLayoutCount = dsl_count;
    plci.pSetLayouts = dsls;
    plci.pushConstantRangeCount = push_size > 0 ? 1 : 0;
    plci.pPushConstantRanges = push_size > 0 ? &pcr : nullptr;
    VK_CHECK(vkCreatePipelineLayout(device_, &plci, nullptr, &layout));

    VkPipelineShaderStageCreateInfo stages[2] = {};
    stages[0].sType = VK_STRUCTURE_TYPE_PIPELINE_SHADER_STAGE_CREATE_INFO;
    stages[0].stage = VK_SHADER_STAGE_VERTEX_BIT;
    stages[0].module = vert_mod_;
    stages[0].pName = "main";
    stages[1].sType = VK_STRUCTURE_TYPE_PIPELINE_SHADER_STAGE_CREATE_INFO;
    stages[1].stage = VK_SHADER_STAGE_FRAGMENT_BIT;
    stages[1].module = frag_mod;
    stages[1].pName = "main";

    VkPipelineVertexInputStateCreateInfo vi{};
    vi.sType = VK_STRUCTURE_TYPE_PIPELINE_VERTEX_INPUT_STATE_CREATE_INFO;

    VkPipelineInputAssemblyStateCreateInfo ia{};
    ia.sType = VK_STRUCTURE_TYPE_PIPELINE_INPUT_ASSEMBLY_STATE_CREATE_INFO;
    ia.topology = VK_PRIMITIVE_TOPOLOGY_TRIANGLE_LIST;

    VkPipelineViewportStateCreateInfo vp{};
    vp.sType = VK_STRUCTURE_TYPE_PIPELINE_VIEWPORT_STATE_CREATE_INFO;
    vp.viewportCount = 1;
    vp.scissorCount = 1;

    VkDynamicState dyn_states[2] = {VK_DYNAMIC_STATE_VIEWPORT, VK_DYNAMIC_STATE_SCISSOR};
    VkPipelineDynamicStateCreateInfo dyn{};
    dyn.sType = VK_STRUCTURE_TYPE_PIPELINE_DYNAMIC_STATE_CREATE_INFO;
    dyn.dynamicStateCount = 2;
    dyn.pDynamicStates = dyn_states;

    VkPipelineRasterizationStateCreateInfo rs{};
    rs.sType = VK_STRUCTURE_TYPE_PIPELINE_RASTERIZATION_STATE_CREATE_INFO;
    rs.polygonMode = VK_POLYGON_MODE_FILL;
    rs.cullMode = VK_CULL_MODE_NONE;
    rs.frontFace = VK_FRONT_FACE_COUNTER_CLOCKWISE;
    rs.lineWidth = 1.0f;

    VkPipelineMultisampleStateCreateInfo ms{};
    ms.sType = VK_STRUCTURE_TYPE_PIPELINE_MULTISAMPLE_STATE_CREATE_INFO;
    ms.rasterizationSamples = VK_SAMPLE_COUNT_1_BIT;

    VkPipelineColorBlendAttachmentState blend_atts[4] = {};
    for (uint32_t i = 0; i < num_color_attachments; i++) {
        blend_atts[i].blendEnable = VK_FALSE;
        blend_atts[i].colorWriteMask = VK_COLOR_COMPONENT_R_BIT | VK_COLOR_COMPONENT_G_BIT |
                                       VK_COLOR_COMPONENT_B_BIT | VK_COLOR_COMPONENT_A_BIT;
    }
    VkPipelineColorBlendStateCreateInfo cb{};
    cb.sType = VK_STRUCTURE_TYPE_PIPELINE_COLOR_BLEND_STATE_CREATE_INFO;
    cb.attachmentCount = num_color_attachments;
    cb.pAttachments = blend_atts;

    VkGraphicsPipelineCreateInfo gpci{};
    gpci.sType = VK_STRUCTURE_TYPE_GRAPHICS_PIPELINE_CREATE_INFO;
    gpci.stageCount = 2;
    gpci.pStages = stages;
    gpci.pVertexInputState = &vi;
    gpci.pInputAssemblyState = &ia;
    gpci.pViewportState = &vp;
    gpci.pRasterizationState = &rs;
    gpci.pMultisampleState = &ms;
    gpci.pColorBlendState = &cb;
    gpci.pDynamicState = &dyn;
    gpci.layout = layout;
    gpci.renderPass = rp;
    gpci.subpass = 0;

    VkResult r = vkCreateGraphicsPipelines(device_, VK_NULL_HANDLE, 1, &gpci, nullptr, &pipe);
    vkDestroyShaderModule(device_, frag_mod, nullptr);
    VK_CHECK(r);
    return true;
}

bool VkGfxSenseVoiceRuntime::init(const SenseVoiceModel& model, uint32_t initial_max_T, bool low_priority) {
    low_priority_ = low_priority;
    hw_low_priority_ = false;
    embed_off_ = model.embed_off;
    encoders_ = model.encoders;
    after_norm_ = model.after_norm;
    tp_encoders_ = model.tp_encoders;
    tp_norm_ = model.tp_norm;
    ctc_lo_ = model.ctc_lo;

    VkApplicationInfo ai{};
    ai.sType = VK_STRUCTURE_TYPE_APPLICATION_INFO;
    ai.pApplicationName = "vk_gfx_sensevoice";
    ai.apiVersion = VK_API_VERSION_1_1;

    VkInstanceCreateInfo ici{};
    ici.sType = VK_STRUCTURE_TYPE_INSTANCE_CREATE_INFO;
    ici.pApplicationInfo = &ai;
    VK_CHECK(vkCreateInstance(&ici, nullptr, &instance_));

    uint32_t dcnt = 0;
    vkEnumeratePhysicalDevices(instance_, &dcnt, nullptr);
    if (dcnt == 0) return false;
    std::vector<VkPhysicalDevice> devs(dcnt);
    vkEnumeratePhysicalDevices(instance_, &dcnt, devs.data());
    phys_dev_ = devs[0];

    VkPhysicalDeviceProperties props{};
    vkGetPhysicalDeviceProperties(phys_dev_, &props);
    strncpy(device_name_, props.deviceName, sizeof(device_name_) - 1);
    timestamp_period_ns_ = props.limits.timestampPeriod;

    uint32_t max_fb_w = std::min(props.limits.maxImageDimension2D, props.limits.maxFramebufferWidth);
    if (max_fb_w < ctc_lo_.N4 || props.limits.maxColorAttachments < 4) {
        fprintf(stderr, "GFX MRT4 unsupported limits: max_fb_w=%u (need %u), maxColorAttachments=%u\n",
                max_fb_w, ctc_lo_.N4, props.limits.maxColorAttachments);
        return false;
    }

    // Verify required format features (RGBA16F, R32F, RGBA32F color attachment + sampled)
    auto fmt_ok = [&](VkFormat f, VkFormatFeatureFlags req) {
        VkFormatProperties fp{};
        vkGetPhysicalDeviceFormatProperties(phys_dev_, f, &fp);
        return (fp.optimalTilingFeatures & req) == req;
    };
    VkFormatFeatureFlags ca_samp = VK_FORMAT_FEATURE_COLOR_ATTACHMENT_BIT | VK_FORMAT_FEATURE_SAMPLED_IMAGE_BIT;
    if (!fmt_ok(VK_FORMAT_R16G16B16A16_SFLOAT, ca_samp) ||
        !fmt_ok(VK_FORMAT_R32_SFLOAT, ca_samp) ||
        !fmt_ok(VK_FORMAT_R32G32B32A32_SFLOAT, ca_samp)) {
        fprintf(stderr, "GFX MRT4 required float attachment formats unsupported\n");
        return false;
    }

    uint32_t qcnt = 0;
    vkGetPhysicalDeviceQueueFamilyProperties(phys_dev_, &qcnt, nullptr);
    std::vector<VkQueueFamilyProperties> qprops(qcnt);
    vkGetPhysicalDeviceQueueFamilyProperties(phys_dev_, &qcnt, qprops.data());
    queue_family_ = UINT32_MAX;
    for (uint32_t i = 0; i < qcnt; i++) {
        // Per Vulkan spec, VK_QUEUE_GRAPHICS_BIT implicitly supports transfer operations
        if (qprops[i].queueFlags & VK_QUEUE_GRAPHICS_BIT) {
            queue_family_ = i;
            break;
        }
    }
    if (queue_family_ == UINT32_MAX) return false;

    float prio = low_priority_ ? 0.0f : 1.0f;
    VkDeviceQueueCreateInfo qci{};
    qci.sType = VK_STRUCTURE_TYPE_DEVICE_QUEUE_CREATE_INFO;
    qci.queueFamilyIndex = queue_family_;
    qci.queueCount = 1;
    qci.pQueuePriorities = &prio;

    std::vector<const char*> dev_exts;
    VkDeviceQueueGlobalPriorityCreateInfoEXT gpci{};
    if (low_priority_) {
        uint32_t ext_cnt = 0;
        vkEnumerateDeviceExtensionProperties(phys_dev_, nullptr, &ext_cnt, nullptr);
        std::vector<VkExtensionProperties> exts(ext_cnt);
        vkEnumerateDeviceExtensionProperties(phys_dev_, nullptr, &ext_cnt, exts.data());
        const char* gp_ext = nullptr;
        for (const auto& e : exts) {
            if (strcmp(e.extensionName, "VK_KHR_global_priority") == 0) { gp_ext = "VK_KHR_global_priority"; break; }
            if (strcmp(e.extensionName, VK_EXT_GLOBAL_PRIORITY_EXTENSION_NAME) == 0) { gp_ext = VK_EXT_GLOBAL_PRIORITY_EXTENSION_NAME; }
        }
        if (gp_ext) {
            dev_exts.push_back(gp_ext);
            gpci.sType = VK_STRUCTURE_TYPE_DEVICE_QUEUE_GLOBAL_PRIORITY_CREATE_INFO_EXT;
            gpci.globalPriority = VK_QUEUE_GLOBAL_PRIORITY_LOW_EXT;
            qci.pNext = &gpci;
        }
    }

    VkDeviceCreateInfo dci{};
    dci.sType = VK_STRUCTURE_TYPE_DEVICE_CREATE_INFO;
    dci.queueCreateInfoCount = 1;
    dci.pQueueCreateInfos = &qci;
    dci.enabledExtensionCount = static_cast<uint32_t>(dev_exts.size());
    dci.ppEnabledExtensionNames = dev_exts.empty() ? nullptr : dev_exts.data();
    VkResult dev_res = vkCreateDevice(phys_dev_, &dci, nullptr, &device_);
    if (dev_res != VK_SUCCESS && qci.pNext != nullptr) {
        // Fallback cleanly if driver rejects low global priority
        qci.pNext = nullptr;
        dci.enabledExtensionCount = 0;
        dci.ppEnabledExtensionNames = nullptr;
        VK_CHECK(vkCreateDevice(phys_dev_, &dci, nullptr, &device_));
    } else {
        VK_CHECK(dev_res);
        hw_low_priority_ = (qci.pNext != nullptr);
    }
    tier_label_ = low_priority_
        ? (hw_low_priority_ ? "Vulkan MRT4-FP16 (防卡顿·低优)" : "Vulkan MRT4-FP16 (防卡顿·小块)")
        : "Vulkan MRT4-FP16";
    vkGetDeviceQueue(device_, queue_family_, 0, &queue_);

    VkCommandPoolCreateInfo cpci{};
    cpci.sType = VK_STRUCTURE_TYPE_COMMAND_POOL_CREATE_INFO;
    cpci.flags = VK_COMMAND_POOL_CREATE_RESET_COMMAND_BUFFER_BIT;
    cpci.queueFamilyIndex = queue_family_;
    VK_CHECK(vkCreateCommandPool(device_, &cpci, nullptr, &cmd_pool_));

    size_t max_chunks = low_priority_ ? (encoders_.size() + tp_encoders_.size() + 4) : 5;
    chunk_cmds_.assign(max_chunks, VK_NULL_HANDLE);
    VkCommandBufferAllocateInfo cbai{};
    cbai.sType = VK_STRUCTURE_TYPE_COMMAND_BUFFER_ALLOCATE_INFO;
    cbai.commandPool = cmd_pool_;
    cbai.level = VK_COMMAND_BUFFER_LEVEL_PRIMARY;
    cbai.commandBufferCount = 1;
    VK_CHECK(vkAllocateCommandBuffers(device_, &cbai, &cmd_buf_));
    cbai.commandBufferCount = static_cast<uint32_t>(chunk_cmds_.size());
    VK_CHECK(vkAllocateCommandBuffers(device_, &cbai, chunk_cmds_.data()));

    VkFenceCreateInfo fci{};
    fci.sType = VK_STRUCTURE_TYPE_FENCE_CREATE_INFO;
    VK_CHECK(vkCreateFence(device_, &fci, nullptr, &fence_));
    VK_CHECK(vkCreateFence(device_, &fci, nullptr, &fence2_));

    VkQueryPoolCreateInfo qpci{};
    qpci.sType = VK_STRUCTURE_TYPE_QUERY_POOL_CREATE_INFO;
    qpci.queryType = VK_QUERY_TYPE_TIMESTAMP;
    qpci.queryCount = 1600;
    VK_CHECK(vkCreateQueryPool(device_, &qpci, nullptr, &query_pool_));

    VkSamplerCreateInfo sci{};
    sci.sType = VK_STRUCTURE_TYPE_SAMPLER_CREATE_INFO;
    sci.magFilter = VK_FILTER_NEAREST;
    sci.minFilter = VK_FILTER_NEAREST;
    sci.mipmapMode = VK_SAMPLER_MIPMAP_MODE_NEAREST;
    sci.addressModeU = VK_SAMPLER_ADDRESS_MODE_CLAMP_TO_EDGE;
    sci.addressModeV = VK_SAMPLER_ADDRESS_MODE_CLAMP_TO_EDGE;
    sci.addressModeW = VK_SAMPLER_ADDRESS_MODE_CLAMP_TO_EDGE;
    VK_CHECK(vkCreateSampler(device_, &sci, nullptr, &sampler_));

    if (!create_render_pass(VK_FORMAT_R16G16B16A16_SFLOAT, 4, rp_mrt4_)) return false;
    if (!create_render_pass(VK_FORMAT_R32_SFLOAT, 1, rp_r32f_)) return false;
    if (!create_render_pass(VK_FORMAT_R32G32B32A32_SFLOAT, 1, rp_rgba32f_)) return false;

    VkShaderModuleCreateInfo vci{};
    vci.sType = VK_STRUCTURE_TYPE_SHADER_MODULE_CREATE_INFO;
    vci.codeSize = sizeof(spv_gfx_fullscreen_vert);
    vci.pCode = spv_gfx_fullscreen_vert;
    VK_CHECK(vkCreateShaderModule(device_, &vci, nullptr, &vert_mod_));

    dsl_1img_ = create_frag_dsl(device_, {VK_DESCRIPTOR_TYPE_COMBINED_IMAGE_SAMPLER});
    dsl_1img_1buf_ = create_frag_dsl(device_, {VK_DESCRIPTOR_TYPE_COMBINED_IMAGE_SAMPLER, VK_DESCRIPTOR_TYPE_STORAGE_BUFFER});
    dsl_2img_1buf_ = create_frag_dsl(device_, {VK_DESCRIPTOR_TYPE_COMBINED_IMAGE_SAMPLER, VK_DESCRIPTOR_TYPE_COMBINED_IMAGE_SAMPLER, VK_DESCRIPTOR_TYPE_STORAGE_BUFFER});
    dsl_3img_ = create_frag_dsl(device_, {VK_DESCRIPTOR_TYPE_COMBINED_IMAGE_SAMPLER, VK_DESCRIPTOR_TYPE_COMBINED_IMAGE_SAMPLER, VK_DESCRIPTOR_TYPE_COMBINED_IMAGE_SAMPLER});
    dsl_qlinear_ = create_frag_dsl(device_, {VK_DESCRIPTOR_TYPE_COMBINED_IMAGE_SAMPLER, VK_DESCRIPTOR_TYPE_STORAGE_BUFFER,
                                             VK_DESCRIPTOR_TYPE_COMBINED_IMAGE_SAMPLER, VK_DESCRIPTOR_TYPE_COMBINED_IMAGE_SAMPLER});

    VkDescriptorSetLayout ql_dsls[2] = {dsl_qlinear_, dsl_1img_};
    if (!create_gfx_pipeline(spv_gfx_embed_pe, sizeof(spv_gfx_embed_pe), rp_mrt4_, 4, &dsl_1img_1buf_, 1, sizeof(GfxEmbedPC), pl_embed_, pipe_embed_)) return false;
    if (!create_gfx_pipeline(spv_gfx_ln_stats, sizeof(spv_gfx_ln_stats), rp_rgba32f_, 1, &dsl_1img_, 1, sizeof(GfxLnStatsPC), pl_ln_stats_, pipe_ln_stats_)) return false;
    if (!create_gfx_pipeline(spv_gfx_ln_apply, sizeof(spv_gfx_ln_apply), rp_mrt4_, 4, &dsl_2img_1buf_, 1, sizeof(GfxLnApplyPC), pl_ln_apply_, pipe_ln_apply_)) return false;
    if (!create_gfx_pipeline(spv_gfx_qlinear, sizeof(spv_gfx_qlinear), rp_mrt4_, 4, ql_dsls, 2, sizeof(GfxQLinearPC), pl_qlinear_, pipe_qlinear_)) return false;
    if (!create_gfx_pipeline(spv_gfx_mha_qk, sizeof(spv_gfx_mha_qk), rp_r32f_, 1, &dsl_1img_, 1, sizeof(GfxMhaQkPC), pl_mha_qk_, pipe_mha_qk_)) return false;
    if (!create_gfx_pipeline(spv_gfx_sm_stats, sizeof(spv_gfx_sm_stats), rp_rgba32f_, 1, &dsl_1img_, 1, sizeof(GfxTPc), pl_sm_stats_, pipe_sm_stats_)) return false;
    if (!create_gfx_pipeline(spv_gfx_mha_pv, sizeof(spv_gfx_mha_pv), rp_mrt4_, 4, &dsl_3img_, 1, sizeof(GfxTPc), pl_mha_pv_, pipe_mha_pv_)) return false;
    if (!create_gfx_pipeline(spv_gfx_fsmn, sizeof(spv_gfx_fsmn), rp_mrt4_, 4, &dsl_1img_1buf_, 1, sizeof(GfxFsmnPC), pl_fsmn_, pipe_fsmn_)) return false;
    if (!create_gfx_pipeline(spv_gfx_copy, sizeof(spv_gfx_copy), rp_mrt4_, 4, &dsl_1img_, 1, 0, pl_copy_, pipe_copy_)) return false;
    if (!create_gfx_pipeline(spv_gfx_ctc_argmax, sizeof(spv_gfx_ctc_argmax), rp_rgba32f_, 1, &dsl_1img_, 1, sizeof(GfxArgmaxPC), pl_argmax_, pipe_argmax_)) return false;

    // Upload 281 exact (N4, K) 2D R8G8B8A8_UNORM weight textures
    if (!upload_weight_textures_2d(model.w_packed.data(), model.w_tex_descs)) return false;

    // Upload params SSBO (biases, LN gamma/beta, FSMN, embed — < 3 MB)
    VkDeviceSize p_bytes = model.params.size() * sizeof(float);
    if (!create_buffer(p_bytes, VK_BUFFER_USAGE_STORAGE_BUFFER_BIT,
                       VK_MEMORY_PROPERTY_DEVICE_LOCAL_BIT | VK_MEMORY_PROPERTY_HOST_VISIBLE_BIT,
                       VK_MEMORY_PROPERTY_HOST_CACHED_BIT, buf_params_)) {
        if (!create_buffer(p_bytes, VK_BUFFER_USAGE_STORAGE_BUFFER_BIT,
                           VK_MEMORY_PROPERTY_HOST_VISIBLE_BIT | VK_MEMORY_PROPERTY_HOST_COHERENT_BIT,
                           VK_MEMORY_PROPERTY_HOST_VISIBLE_BIT, buf_params_)) return false;
    }
    memcpy(buf_params_.mapped, model.params.data(), p_bytes);
    if (!buf_params_.coherent) {
        VkMappedMemoryRange rng{VK_STRUCTURE_TYPE_MAPPED_MEMORY_RANGE, nullptr, buf_params_.mem, 0, VK_WHOLE_SIZE};
        vkFlushMappedMemoryRanges(device_, 1, &rng);
    }

    uint32_t w_cnt = static_cast<uint32_t>(w_views_.size());
    VkDescriptorPoolSize dps[2] = {
        {VK_DESCRIPTOR_TYPE_COMBINED_IMAGE_SAMPLER, w_cnt + 48},
        {VK_DESCRIPTOR_TYPE_STORAGE_BUFFER, 24},
    };
    VkDescriptorPoolCreateInfo dpci{};
    dpci.sType = VK_STRUCTURE_TYPE_DESCRIPTOR_POOL_CREATE_INFO;
    dpci.maxSets = w_cnt + 24;
    dpci.poolSizeCount = 2;
    dpci.pPoolSizes = dps;
    VK_CHECK(vkCreateDescriptorPool(device_, &dpci, nullptr, &desc_pool_));

    auto alloc_ds = [&](VkDescriptorSetLayout dsl) -> VkDescriptorSet {
        VkDescriptorSetAllocateInfo dsai{};
        dsai.sType = VK_STRUCTURE_TYPE_DESCRIPTOR_SET_ALLOCATE_INFO;
        dsai.descriptorPool = desc_pool_;
        dsai.descriptorSetCount = 1;
        dsai.pSetLayouts = &dsl;
        VkDescriptorSet ds = VK_NULL_HANDLE;
        vkAllocateDescriptorSets(device_, &dsai, &ds);
        return ds;
    };

    ds_w_.resize(w_cnt);
    std::vector<VkDescriptorImageInfo> wi(w_cnt);
    std::vector<VkWriteDescriptorSet> ww(w_cnt);
    for (uint32_t i = 0; i < w_cnt; i++) {
        ds_w_[i] = alloc_ds(dsl_1img_);
        wi[i] = {sampler_, w_views_[i], VK_IMAGE_LAYOUT_SHADER_READ_ONLY_OPTIMAL};
        ww[i] = {};
        ww[i].sType = VK_STRUCTURE_TYPE_WRITE_DESCRIPTOR_SET;
        ww[i].dstSet = ds_w_[i];
        ww[i].dstBinding = 0;
        ww[i].descriptorCount = 1;
        ww[i].descriptorType = VK_DESCRIPTOR_TYPE_COMBINED_IMAGE_SAMPLER;
        ww[i].pImageInfo = &wi[i];
    }
    vkUpdateDescriptorSets(device_, w_cnt, ww.data(), 0, nullptr);

    ds_embed_ = alloc_ds(dsl_1img_1buf_);
    ds_ln_stats_x_ = alloc_ds(dsl_1img_);
    ds_ln_stats_x2_ = alloc_ds(dsl_1img_);
    ds_ln_apply_x_ = alloc_ds(dsl_2img_1buf_);
    ds_ln_apply_x2_ = alloc_ds(dsl_2img_1buf_);
    ds_qkv_ = alloc_ds(dsl_qlinear_);
    ds_out_ = alloc_ds(dsl_qlinear_);
    ds_ff1_ = alloc_ds(dsl_qlinear_);
    ds_ff2_ = alloc_ds(dsl_qlinear_);
    ds_ctc_ = alloc_ds(dsl_qlinear_);
    ds_mha_qk_ = alloc_ds(dsl_1img_);
    ds_sm_stats_ = alloc_ds(dsl_1img_);
    ds_mha_pv_ = alloc_ds(dsl_3img_);
    ds_fsmn_ = alloc_ds(dsl_1img_1buf_);
    ds_copy_ = alloc_ds(dsl_1img_);
    ds_argmax_ = alloc_ds(dsl_1img_);

    return ensure_activation_capacity(std::max<uint32_t>(initial_max_T, 128u));
}

bool VkGfxSenseVoiceRuntime::ensure_activation_capacity(uint32_t need_T) {
    if (need_T <= max_T_) return true;
    if (max_T_ > 0) {
        vkDeviceWaitIdle(device_);
        destroy_buffer(buf_xin_stg_);
        destroy_buffer(buf_argmax_rb_);
        destroy_buffer(buf_logits_rb_);
        destroy_tex_target(tex_xin_);
        destroy_tex_target(tex_x_);
        destroy_tex_target(tex_x2_);
        destroy_tex_target(tex_h_);
        destroy_tex_target(tex_qkv_);
        destroy_tex_target(tex_ctx_);
        destroy_tex_target(tex_fsmn_);
        destroy_tex_target(tex_ff1_);
        destroy_tex_target(tex_logits_);
        destroy_tex_target(tex_ln_stats_);
        destroy_tex_target(tex_scores_);
        destroy_tex_target(tex_row_stats_);
        destroy_tex_target(tex_argmax_);
    }

    uint32_t cap = std::max<uint32_t>(need_T, 256u);
    uint32_t cap4 = (cap + 3u) / 4u;
    VkMemoryPropertyFlags host_req = VK_MEMORY_PROPERTY_HOST_VISIBLE_BIT | VK_MEMORY_PROPERTY_HOST_COHERENT_BIT;

    if (!create_buffer(VkDeviceSize(cap) * 560 * 4, VK_BUFFER_USAGE_TRANSFER_SRC_BIT, host_req, host_req, buf_xin_stg_)) return false;
    if (!create_buffer(VkDeviceSize(cap) * 16, VK_BUFFER_USAGE_TRANSFER_DST_BIT, host_req, host_req, buf_argmax_rb_)) return false;

    if (!create_tex_target(140, cap, 1, VK_FORMAT_R32G32B32A32_SFLOAT, VK_NULL_HANDLE, VK_IMAGE_USAGE_TRANSFER_DST_BIT, tex_xin_)) return false;
    if (!create_tex_target(140, cap4, 4, VK_FORMAT_R16G16B16A16_SFLOAT, rp_mrt4_, 0, tex_x_)) return false;
    if (!create_tex_target(128, cap4, 4, VK_FORMAT_R16G16B16A16_SFLOAT, rp_mrt4_, 0, tex_x2_)) return false;
    if (!create_tex_target(140, cap4, 4, VK_FORMAT_R16G16B16A16_SFLOAT, rp_mrt4_, 0, tex_h_)) return false;
    if (!create_tex_target(384, cap4, 4, VK_FORMAT_R16G16B16A16_SFLOAT, rp_mrt4_, 0, tex_qkv_)) return false;
    if (!create_tex_target(128, cap4, 4, VK_FORMAT_R16G16B16A16_SFLOAT, rp_mrt4_, 0, tex_ctx_)) return false;
    if (!create_tex_target(128, cap4, 4, VK_FORMAT_R16G16B16A16_SFLOAT, rp_mrt4_, 0, tex_fsmn_)) return false;
    if (!create_tex_target(512, cap4, 4, VK_FORMAT_R16G16B16A16_SFLOAT, rp_mrt4_, 0, tex_ff1_)) return false;
    if (!create_tex_target(ctc_lo_.N4, cap4, 4, VK_FORMAT_R16G16B16A16_SFLOAT, rp_mrt4_, VK_IMAGE_USAGE_TRANSFER_SRC_BIT, tex_logits_)) return false;

    if (!create_tex_target(1, cap, 1, VK_FORMAT_R32G32B32A32_SFLOAT, rp_rgba32f_, 0, tex_ln_stats_)) return false;
    if (!create_tex_target(cap, 4 * cap, 1, VK_FORMAT_R32_SFLOAT, rp_r32f_, 0, tex_scores_)) return false;
    if (!create_tex_target(1, 4 * cap, 1, VK_FORMAT_R32G32B32A32_SFLOAT, rp_rgba32f_, 0, tex_row_stats_)) return false;
    if (!create_tex_target(1, cap, 1, VK_FORMAT_R32G32B32A32_SFLOAT, rp_rgba32f_, VK_IMAGE_USAGE_TRANSFER_SRC_BIT, tex_argmax_)) return false;

    auto img = [&](const VkTexTarget& t) -> DsBindItem { return {true, t.sample_view, sampler_, VK_NULL_HANDLE}; };
    auto buf = [&](const VkBufferAlloc& b) -> DsBindItem { return {false, VK_NULL_HANDLE, VK_NULL_HANDLE, b.buf}; };

    update_ds(device_, ds_embed_, {img(tex_xin_), buf(buf_params_)});
    update_ds(device_, ds_ln_stats_x_, {img(tex_x_)});
    update_ds(device_, ds_ln_stats_x2_, {img(tex_x2_)});
    update_ds(device_, ds_ln_apply_x_, {img(tex_x_), img(tex_ln_stats_), buf(buf_params_)});
    update_ds(device_, ds_ln_apply_x2_, {img(tex_x2_), img(tex_ln_stats_), buf(buf_params_)});

    update_ds(device_, ds_qkv_, {img(tex_h_), buf(buf_params_), img(tex_fsmn_), img(tex_x_)});
    update_ds(device_, ds_out_, {img(tex_ctx_), buf(buf_params_), img(tex_fsmn_), img(tex_x_)});
    update_ds(device_, ds_ff1_, {img(tex_h_), buf(buf_params_), img(tex_fsmn_), img(tex_x_)});
    update_ds(device_, ds_ff2_, {img(tex_ff1_), buf(buf_params_), img(tex_x2_), img(tex_x2_)});
    update_ds(device_, ds_ctc_, {img(tex_h_), buf(buf_params_), img(tex_fsmn_), img(tex_x_)});

    update_ds(device_, ds_mha_qk_, {img(tex_qkv_)});
    update_ds(device_, ds_sm_stats_, {img(tex_scores_)});
    update_ds(device_, ds_mha_pv_, {img(tex_scores_), img(tex_row_stats_), img(tex_qkv_)});
    update_ds(device_, ds_fsmn_, {img(tex_qkv_), buf(buf_params_)});
    update_ds(device_, ds_copy_, {img(tex_x2_)});
    update_ds(device_, ds_argmax_, {img(tex_logits_)});

    max_T_ = cap;
    cached_cmd_T_ = 0;
    return true;
}

void VkGfxSenseVoiceRuntime::draw_pass(VkCommandBuffer cmd, VkRenderPass rp, VkFramebuffer fb, uint32_t w, uint32_t h,
                                       VkPipeline pipe, VkPipelineLayout pl, const VkDescriptorSet* sets, uint32_t set_cnt,
                                       const void* pc_data, uint32_t pc_size) {
    VkRenderPassBeginInfo rpbi{};
    rpbi.sType = VK_STRUCTURE_TYPE_RENDER_PASS_BEGIN_INFO;
    rpbi.renderPass = rp;
    rpbi.framebuffer = fb;
    rpbi.renderArea = {{0, 0}, {w, h}};
    vkCmdBeginRenderPass(cmd, &rpbi, VK_SUBPASS_CONTENTS_INLINE);

    VkViewport vp{0.0f, 0.0f, float(w), float(h), 0.0f, 1.0f};
    VkRect2D sc{{0, 0}, {w, h}};
    vkCmdSetViewport(cmd, 0, 1, &vp);
    vkCmdSetScissor(cmd, 0, 1, &sc);

    vkCmdBindPipeline(cmd, VK_PIPELINE_BIND_POINT_GRAPHICS, pipe);
    vkCmdBindDescriptorSets(cmd, VK_PIPELINE_BIND_POINT_GRAPHICS, pl, 0, set_cnt, sets, 0, nullptr);
    if (pc_data && pc_size > 0) {
        vkCmdPushConstants(cmd, pl, VK_SHADER_STAGE_FRAGMENT_BIT, 0, pc_size, pc_data);
    }
    vkCmdDraw(cmd, 3, 1, 0, 0);
    vkCmdEndRenderPass(cmd);
}

void VkGfxSenseVoiceRuntime::record_layernorm(VkCommandBuffer cmd, VkDescriptorSet ds_stats, VkDescriptorSet ds_apply,
                                              VkFramebuffer fb_out, uint32_t T, uint32_t T4, const LayerNormDesc& ln) {
    int32_t D4 = static_cast<int32_t>(ln.D >> 2u);
    GfxLnStatsPC spc{D4, 1.0f / float(ln.D), ln.eps};
    draw_pass(cmd, rp_rgba32f_, tex_ln_stats_.fb, 1, T, pipe_ln_stats_, pl_ln_stats_, &ds_stats, 1, &spc, sizeof(spc));

    GfxLnApplyPC apc{static_cast<int32_t>(T), static_cast<int32_t>(ln.gamma_off >> 2u), static_cast<int32_t>(ln.beta_off >> 2u)};
    draw_pass(cmd, rp_mrt4_, fb_out, static_cast<uint32_t>(D4), T4, pipe_ln_apply_, pl_ln_apply_, &ds_apply, 1, &apc, sizeof(apc));
}

void VkGfxSenseVoiceRuntime::record_qlinear(VkCommandBuffer cmd, VkDescriptorSet ds, VkFramebuffer fb_out,
                                            uint32_t T4, const QLinearDesc& ql, int32_t flags) {
    VkDescriptorSet sets[2] = {ds, ds_w_[ql.tex_idx]};
    GfxQLinearPC pc{static_cast<int32_t>(ql.K >> 2u), static_cast<int32_t>(ql.bias_off >> 2u), flags, ql.scale255, ql.zp_norm};
    draw_pass(cmd, rp_mrt4_, fb_out, ql.N4, T4, pipe_qlinear_, pl_qlinear_, sets, 2, &pc, sizeof(pc));
}

bool VkGfxSenseVoiceRuntime::record_and_submit(const float* x_in, uint32_t T_raw, uint32_t lang_id, uint32_t text_norm_id,
                                               bool read_full_logits, bool profile, ProfileBreakdown* prof) {
    uint32_t T = T_raw + 4;
    uint32_t T4 = (T + 3u) / 4u;
    if (!ensure_activation_capacity(T)) return false;

    if (read_full_logits && buf_logits_rb_.size < VkDeviceSize(ctc_lo_.N4) * T4 * 4 * 8) {
        destroy_buffer(buf_logits_rb_);
        VkMemoryPropertyFlags host_req = VK_MEMORY_PROPERTY_HOST_VISIBLE_BIT | VK_MEMORY_PROPERTY_HOST_COHERENT_BIT;
        if (!create_buffer(VkDeviceSize(ctc_lo_.N4) * ((max_T_ + 3u) / 4u) * 4 * 8,
                           VK_BUFFER_USAGE_TRANSFER_DST_BIT, host_req, host_req, buf_logits_rb_)) return false;
    }

    memcpy(buf_xin_stg_.mapped, x_in, size_t(T_raw) * 560 * sizeof(float));

    uint32_t ts_idx = 0;
    struct TsSpan { uint32_t start, end; int kind; };
    static std::vector<TsSpan> spans;

    if (cached_cmd_T_ != T || cached_cmd_lang_ != lang_id || cached_cmd_tn_ != text_norm_id ||
        cached_cmd_profile_ != profile || cached_cmd_logits_ != read_full_logits) {
        spans.clear();
        int cur_chunk = 0;
        VkCommandBuffer cmd = chunk_cmds_[0];

        auto begin_chunk = [&](int idx) -> bool {
            cmd = chunk_cmds_[idx];
            VK_CHECK(vkResetCommandBuffer(cmd, 0));
            VkCommandBufferBeginInfo bi{};
            bi.sType = VK_STRUCTURE_TYPE_COMMAND_BUFFER_BEGIN_INFO;
            VK_CHECK(vkBeginCommandBuffer(cmd, &bi));
            return true;
        };
        auto next_chunk = [&]() -> bool {
            VK_CHECK(vkEndCommandBuffer(cmd));
            cur_chunk++;
            return begin_chunk(cur_chunk);
        };

        if (!begin_chunk(0)) return false;

        if (profile) {
            vkCmdResetQueryPool(cmd, query_pool_, 0, 1600);
            vkCmdWriteTimestamp(cmd, VK_PIPELINE_STAGE_TOP_OF_PIPE_BIT, query_pool_, ts_idx++);
        }

        auto mark = [&](int kind, auto&& fn) {
            uint32_t s = 0;
            if (profile) {
                s = ts_idx++;
                vkCmdWriteTimestamp(cmd, VK_PIPELINE_STAGE_BOTTOM_OF_PIPE_BIT, query_pool_, s);
            }
            fn();
            if (profile) {
                uint32_t e = ts_idx++;
                vkCmdWriteTimestamp(cmd, VK_PIPELINE_STAGE_BOTTOM_OF_PIPE_BIT, query_pool_, e);
                spans.push_back({s, e, kind});
            }
        };

        // Upload x_in buffer -> tex_xin_ (140, T_raw)
        {
            VkImageMemoryBarrier b1{};
            b1.sType = VK_STRUCTURE_TYPE_IMAGE_MEMORY_BARRIER;
            b1.oldLayout = VK_IMAGE_LAYOUT_UNDEFINED;
            b1.newLayout = VK_IMAGE_LAYOUT_TRANSFER_DST_OPTIMAL;
            b1.srcQueueFamilyIndex = VK_QUEUE_FAMILY_IGNORED;
            b1.dstQueueFamilyIndex = VK_QUEUE_FAMILY_IGNORED;
            b1.image = tex_xin_.img;
            b1.subresourceRange = {VK_IMAGE_ASPECT_COLOR_BIT, 0, 1, 0, 1};
            b1.srcAccessMask = 0;
            b1.dstAccessMask = VK_ACCESS_TRANSFER_WRITE_BIT;
            vkCmdPipelineBarrier(cmd, VK_PIPELINE_STAGE_TOP_OF_PIPE_BIT, VK_PIPELINE_STAGE_TRANSFER_BIT,
                                 0, 0, nullptr, 0, nullptr, 1, &b1);

            VkBufferImageCopy reg{};
            reg.bufferOffset = 0;
            reg.bufferRowLength = 140;
            reg.bufferImageHeight = T_raw;
            reg.imageSubresource = {VK_IMAGE_ASPECT_COLOR_BIT, 0, 0, 1};
            reg.imageOffset = {0, 0, 0};
            reg.imageExtent = {140, T_raw, 1};
            vkCmdCopyBufferToImage(cmd, buf_xin_stg_.buf, tex_xin_.img, VK_IMAGE_LAYOUT_TRANSFER_DST_OPTIMAL, 1, &reg);

            VkImageMemoryBarrier b2 = b1;
            b2.oldLayout = VK_IMAGE_LAYOUT_TRANSFER_DST_OPTIMAL;
            b2.newLayout = VK_IMAGE_LAYOUT_SHADER_READ_ONLY_OPTIMAL;
            b2.srcAccessMask = VK_ACCESS_TRANSFER_WRITE_BIT;
            b2.dstAccessMask = VK_ACCESS_SHADER_READ_BIT;
            vkCmdPipelineBarrier(cmd, VK_PIPELINE_STAGE_TRANSFER_BIT, VK_PIPELINE_STAGE_FRAGMENT_SHADER_BIT,
                                 0, 0, nullptr, 0, nullptr, 1, &b2);
        }

        // 0. Embed + PE: tex_xin -> tex_x (140, T4, 4)
        mark(0, [&]() {
            GfxEmbedPC epc{static_cast<int32_t>(T), static_cast<int32_t>(lang_id), static_cast<int32_t>(text_norm_id),
                           static_cast<int32_t>(embed_off_ >> 2u)};
            draw_pass(cmd, rp_mrt4_, tex_x_.fb, 140, T4, pipe_embed_, pl_embed_, &ds_embed_, 1, &epc, sizeof(epc));
        });

        int global_layer = 0;
        int layers_per_chunk = low_priority_ ? 4 : 14;
        int max_chunks = static_cast<int>(chunk_cmds_.size());
        auto record_sanm_layers = [&](const std::vector<SanmLayerDesc>& layers) -> bool {
            for (const auto& L : layers) {
                if (global_layer > 0 && (global_layer % layers_per_chunk == 0) && cur_chunk + 1 < max_chunks) {
                    if (!next_chunk()) return false;
                }
                // 1. norm1: x -> h
                mark(1, [&]() {
                    record_layernorm(cmd, ds_ln_stats_x_, ds_ln_apply_x_, tex_h_.fb, T, T4, L.norm1);
                });
                // 2. qkv: h -> qkv
                mark(2, [&]() {
                    record_qlinear(cmd, ds_qkv_, tex_qkv_.fb, T4, L.qkv, 0);
                });
                // 3. mha_qk + sm_stats
                mark(3, [&]() {
                    GfxMhaQkPC qpc{static_cast<int32_t>(T), 0.0883883461356163f};
                    draw_pass(cmd, rp_r32f_, tex_scores_.fb, T, 4 * T, pipe_mha_qk_, pl_mha_qk_, &ds_mha_qk_, 1, &qpc, sizeof(qpc));
                    GfxTPc spc{static_cast<int32_t>(T)};
                    draw_pass(cmd, rp_rgba32f_, tex_row_stats_.fb, 1, 4 * T, pipe_sm_stats_, pl_sm_stats_, &ds_sm_stats_, 1, &spc, sizeof(spc));
                });
                // 4. mha_pv: -> ctx
                mark(4, [&]() {
                    GfxTPc pvc{static_cast<int32_t>(T)};
                    draw_pass(cmd, rp_mrt4_, tex_ctx_.fb, 128, T4, pipe_mha_pv_, pl_mha_pv_, &ds_mha_pv_, 1, &pvc, sizeof(pvc));
                });
                // 5. fsmn: -> fsmn
                mark(5, [&]() {
                    GfxFsmnPC fpc{static_cast<int32_t>(T), static_cast<int32_t>(L.fsmn_w_off >> 2u)};
                    draw_pass(cmd, rp_mrt4_, tex_fsmn_.fb, 128, T4, pipe_fsmn_, pl_fsmn_, &ds_fsmn_, 1, &fpc, sizeof(fpc));
                });
                // 6. linear_out + fsmn (+ x residual) -> x2
                mark(6, [&]() {
                    int32_t out_flags = L.has_attn_residual ? 6 : 2;
                    record_qlinear(cmd, ds_out_, tex_x2_.fb, T4, L.out, out_flags);
                });
                // 7. norm2: x2 -> h
                mark(1, [&]() {
                    record_layernorm(cmd, ds_ln_stats_x2_, ds_ln_apply_x2_, tex_h_.fb, T, T4, L.norm2);
                });
                // 8. ff1 + ReLU: h -> ff1
                mark(7, [&]() {
                    record_qlinear(cmd, ds_ff1_, tex_ff1_.fb, T4, L.ff1, 1);
                });
                // 9. ff2 + residual x2: ff1 -> x
                mark(8, [&]() {
                    record_qlinear(cmd, ds_ff2_, tex_x_.fb, T4, L.ff2, 2);
                });
                global_layer++;
            }
            return true;
        };

        if (!record_sanm_layers(encoders_)) return false;

        // after_norm: x -> x2, copy x2 -> x
        mark(1, [&]() {
            record_layernorm(cmd, ds_ln_stats_x_, ds_ln_apply_x_, tex_x2_.fb, T, T4, after_norm_);
            draw_pass(cmd, rp_mrt4_, tex_x_.fb, 128, T4, pipe_copy_, pl_copy_, &ds_copy_, 1, nullptr, 0);
        });

        if (!record_sanm_layers(tp_encoders_)) return false;

        if (low_priority_ && cur_chunk + 1 < max_chunks) {
            if (!next_chunk()) return false;
        }

        // tp_norm: x -> h
        mark(1, [&]() {
            record_layernorm(cmd, ds_ln_stats_x_, ds_ln_apply_x_, tex_h_.fb, T, T4, tp_norm_);
        });

        // ctc_lo + GPU argmax
        mark(9, [&]() {
            record_qlinear(cmd, ds_ctc_, tex_logits_.fb, T4, ctc_lo_, 0);
            if (!read_full_logits) {
                GfxArgmaxPC apc{static_cast<int32_t>(ctc_lo_.N4), static_cast<int32_t>(ctc_lo_.N)};
                draw_pass(cmd, rp_rgba32f_, tex_argmax_.fb, 1, T, pipe_argmax_, pl_argmax_, &ds_argmax_, 1, &apc, sizeof(apc));
            }
        });

        // Copy readback image -> host-visible buffer
        if (!read_full_logits) {
            VkImageMemoryBarrier b{};
            b.sType = VK_STRUCTURE_TYPE_IMAGE_MEMORY_BARRIER;
            b.oldLayout = VK_IMAGE_LAYOUT_SHADER_READ_ONLY_OPTIMAL;
            b.newLayout = VK_IMAGE_LAYOUT_TRANSFER_SRC_OPTIMAL;
            b.srcQueueFamilyIndex = VK_QUEUE_FAMILY_IGNORED;
            b.dstQueueFamilyIndex = VK_QUEUE_FAMILY_IGNORED;
            b.image = tex_argmax_.img;
            b.subresourceRange = {VK_IMAGE_ASPECT_COLOR_BIT, 0, 1, 0, 1};
            b.srcAccessMask = VK_ACCESS_COLOR_ATTACHMENT_WRITE_BIT;
            b.dstAccessMask = VK_ACCESS_TRANSFER_READ_BIT;
            vkCmdPipelineBarrier(cmd, VK_PIPELINE_STAGE_COLOR_ATTACHMENT_OUTPUT_BIT, VK_PIPELINE_STAGE_TRANSFER_BIT,
                                 0, 0, nullptr, 0, nullptr, 1, &b);

            VkBufferImageCopy reg{};
            reg.bufferOffset = 0;
            reg.bufferRowLength = 1;
            reg.bufferImageHeight = T;
            reg.imageSubresource = {VK_IMAGE_ASPECT_COLOR_BIT, 0, 0, 1};
            reg.imageOffset = {0, 0, 0};
            reg.imageExtent = {1, T, 1};
            vkCmdCopyImageToBuffer(cmd, tex_argmax_.img, VK_IMAGE_LAYOUT_TRANSFER_SRC_OPTIMAL, buf_argmax_rb_.buf, 1, &reg);
        } else {
            VkImageMemoryBarrier b{};
            b.sType = VK_STRUCTURE_TYPE_IMAGE_MEMORY_BARRIER;
            b.oldLayout = VK_IMAGE_LAYOUT_SHADER_READ_ONLY_OPTIMAL;
            b.newLayout = VK_IMAGE_LAYOUT_TRANSFER_SRC_OPTIMAL;
            b.srcQueueFamilyIndex = VK_QUEUE_FAMILY_IGNORED;
            b.dstQueueFamilyIndex = VK_QUEUE_FAMILY_IGNORED;
            b.image = tex_logits_.img;
            b.subresourceRange = {VK_IMAGE_ASPECT_COLOR_BIT, 0, 1, 0, 4};
            b.srcAccessMask = VK_ACCESS_COLOR_ATTACHMENT_WRITE_BIT;
            b.dstAccessMask = VK_ACCESS_TRANSFER_READ_BIT;
            vkCmdPipelineBarrier(cmd, VK_PIPELINE_STAGE_COLOR_ATTACHMENT_OUTPUT_BIT, VK_PIPELINE_STAGE_TRANSFER_BIT,
                                 0, 0, nullptr, 0, nullptr, 1, &b);

            VkBufferImageCopy reg{};
            reg.bufferOffset = 0;
            reg.bufferRowLength = ctc_lo_.N4;
            reg.bufferImageHeight = T4;
            reg.imageSubresource = {VK_IMAGE_ASPECT_COLOR_BIT, 0, 0, 4};
            reg.imageOffset = {0, 0, 0};
            reg.imageExtent = {ctc_lo_.N4, T4, 1};
            vkCmdCopyImageToBuffer(cmd, tex_logits_.img, VK_IMAGE_LAYOUT_TRANSFER_SRC_OPTIMAL, buf_logits_rb_.buf, 1, &reg);
        }

        if (profile) {
            vkCmdWriteTimestamp(cmd, VK_PIPELINE_STAGE_BOTTOM_OF_PIPE_BIT, query_pool_, ts_idx++);
        }

        VK_CHECK(vkEndCommandBuffer(cmd));
        num_recorded_chunks_ = cur_chunk + 1;
        cached_cmd_T_ = T;
        cached_cmd_lang_ = lang_id;
        cached_cmd_tn_ = text_norm_id;
        cached_cmd_profile_ = profile;
        cached_cmd_logits_ = read_full_logits;
    }

    if (low_priority_ && num_recorded_chunks_ > 1) {
        // 2-in-flight ring fence pacing (MAX_IN_FLIGHT = 2 chunks, ~12ms max queued on GPU):
        // Keeps GPU pipeline busy (no DVFS clock collapse) while capping ringbuffer depth so
        // foreground 60/120fps frames preempt cleanly with minimal jank!
        VkFence ring[2] = {fence_, fence2_};
        bool armed[2] = {false, false};
        for (int i = 0; i < num_recorded_chunks_; i++) {
            int slot = i & 1;
            if (armed[slot]) {
                VK_CHECK(vkWaitForFences(device_, 1, &ring[slot], VK_TRUE, UINT64_MAX));
            }
            VK_CHECK(vkResetFences(device_, 1, &ring[slot]));
            VkSubmitInfo si{};
            si.sType = VK_STRUCTURE_TYPE_SUBMIT_INFO;
            si.commandBufferCount = 1;
            si.pCommandBuffers = &chunk_cmds_[i];
            VK_CHECK(vkQueueSubmit(queue_, 1, &si, ring[slot]));
            armed[slot] = true;
        }
        for (int s = 0; s < 2; s++) {
            if (armed[s]) {
                VK_CHECK(vkWaitForFences(device_, 1, &ring[s], VK_TRUE, UINT64_MAX));
            }
        }
    } else {
        VK_CHECK(vkResetFences(device_, 1, &fence_));
        for (int i = 0; i < num_recorded_chunks_; i++) {
            VkSubmitInfo si{};
            si.sType = VK_STRUCTURE_TYPE_SUBMIT_INFO;
            si.commandBufferCount = 1;
            si.pCommandBuffers = &chunk_cmds_[i];
            VK_CHECK(vkQueueSubmit(queue_, 1, &si, (i == num_recorded_chunks_ - 1) ? fence_ : VK_NULL_HANDLE));
        }
        VK_CHECK(vkWaitForFences(device_, 1, &fence_, VK_TRUE, UINT64_MAX));
    }

    if (profile && prof) {
        *prof = {};
        uint32_t total_q = 2 + static_cast<uint32_t>(spans.size()) * 2;
        std::vector<uint64_t> ts(total_q, 0);
        vkGetQueryPoolResults(device_, query_pool_, 0, total_q, total_q * sizeof(uint64_t), ts.data(), sizeof(uint64_t),
                              VK_QUERY_RESULT_64_BIT | VK_QUERY_RESULT_WAIT_BIT);
        double scale_ms = double(timestamp_period_ns_) * 1e-6;
        prof->total_gpu_ms = double(ts[total_q - 1] - ts[0]) * scale_ms;
        for (const auto& sp : spans) {
            double dt = double(ts[sp.end] - ts[sp.start]) * scale_ms;
            switch (sp.kind) {
                case 0: prof->embed_ms += dt; break;
                case 1: prof->layernorm_ms += dt; break;
                case 2: prof->qlinear_qkv_ms += dt; break;
                case 3: prof->mha_qk_ms += dt; break;
                case 4: prof->mha_pv_ms += dt; break;
                case 5: prof->fsmn_ms += dt; break;
                case 6: prof->qlinear_out_ms += dt; break;
                case 7: prof->qlinear_ff1_ms += dt; break;
                case 8: prof->qlinear_ff2_ms += dt; break;
                case 9: prof->ctc_ms += dt; break;
            }
        }
    }
    return true;
}

bool VkGfxSenseVoiceRuntime::run_argmax(const float* x_in, uint32_t T_raw, uint32_t lang_id, uint32_t text_norm_id,
                                        std::vector<int32_t>& ids_out, bool profile, ProfileBreakdown* prof) {
    if (!record_and_submit(x_in, T_raw, lang_id, text_norm_id, false, profile, prof)) return false;
    uint32_t T = T_raw + 4;
    const float* rb = static_cast<const float*>(buf_argmax_rb_.mapped);
    ids_out.resize(T);
    for (uint32_t t = 0; t < T; t++) {
        int32_t lo = static_cast<int32_t>(std::lround(rb[t * 4 + 0]));
        int32_t hi = static_cast<int32_t>(std::lround(rb[t * 4 + 1]));
        ids_out[t] = lo + (hi << 8);
    }
    return true;
}

bool VkGfxSenseVoiceRuntime::run(const float* x_in, uint32_t T_raw, uint32_t lang_id, uint32_t text_norm_id,
                                 std::vector<float>& logits_out, bool profile, ProfileBreakdown* prof) {
    if (!record_and_submit(x_in, T_raw, lang_id, text_norm_id, true, profile, prof)) return false;
    uint32_t T = T_raw + 4;
    uint32_t T4 = (T + 3u) / 4u;
    uint32_t N = ctc_lo_.N;
    uint32_t N4 = ctc_lo_.N4;
    logits_out.resize(size_t(T) * N);
    const uint16_t* src = static_cast<const uint16_t*>(buf_logits_rb_.mapped);
    // Buffer layout from vkCmdCopyImageToBuffer (layerCount=4): [layer][y=g][x=n4][4 halfs]
    size_t layer_stride = size_t(T4) * N4 * 4;
    for (uint32_t t = 0; t < T; t++) {
        uint32_t g = t >> 2u;
        uint32_t l = t & 3u;
        const uint16_t* row_src = src + size_t(l) * layer_stride + size_t(g) * N4 * 4;
        float* row_dst = logits_out.data() + size_t(t) * N;
        for (uint32_t c = 0; c < N; c++) {
            row_dst[c] = half_to_float(row_src[c]);
        }
    }
    return true;
}

void VkGfxSenseVoiceRuntime::destroy() {
    if (device_ != VK_NULL_HANDLE) {
        vkDeviceWaitIdle(device_);
        destroy_buffer(buf_params_);
        destroy_buffer(buf_xin_stg_);
        destroy_buffer(buf_argmax_rb_);
        destroy_buffer(buf_logits_rb_);

        destroy_tex_target(tex_xin_);
        destroy_tex_target(tex_x_);
        destroy_tex_target(tex_x2_);
        destroy_tex_target(tex_h_);
        destroy_tex_target(tex_qkv_);
        destroy_tex_target(tex_ctx_);
        destroy_tex_target(tex_fsmn_);
        destroy_tex_target(tex_ff1_);
        destroy_tex_target(tex_logits_);
        destroy_tex_target(tex_ln_stats_);
        destroy_tex_target(tex_scores_);
        destroy_tex_target(tex_row_stats_);
        destroy_tex_target(tex_argmax_);

        for (auto v : w_views_) if (v) vkDestroyImageView(device_, v, nullptr);
        w_views_.clear();
        for (auto img : w_imgs_) if (img) vkDestroyImage(device_, img, nullptr);
        w_imgs_.clear();
        for (auto m : w_img_mems_) if (m) vkFreeMemory(device_, m, nullptr);
        w_img_mems_.clear();
        ds_w_.clear();

        auto dpipe = [&](VkPipeline& p, VkPipelineLayout& pl) {
            if (p) { vkDestroyPipeline(device_, p, nullptr); p = VK_NULL_HANDLE; }
            if (pl) { vkDestroyPipelineLayout(device_, pl, nullptr); pl = VK_NULL_HANDLE; }
        };
        dpipe(pipe_embed_, pl_embed_);
        dpipe(pipe_ln_stats_, pl_ln_stats_);
        dpipe(pipe_ln_apply_, pl_ln_apply_);
        dpipe(pipe_qlinear_, pl_qlinear_);
        dpipe(pipe_mha_qk_, pl_mha_qk_);
        dpipe(pipe_sm_stats_, pl_sm_stats_);
        dpipe(pipe_mha_pv_, pl_mha_pv_);
        dpipe(pipe_fsmn_, pl_fsmn_);
        dpipe(pipe_copy_, pl_copy_);
        dpipe(pipe_argmax_, pl_argmax_);

        if (vert_mod_) { vkDestroyShaderModule(device_, vert_mod_, nullptr); vert_mod_ = VK_NULL_HANDLE; }
        if (rp_mrt4_) { vkDestroyRenderPass(device_, rp_mrt4_, nullptr); rp_mrt4_ = VK_NULL_HANDLE; }
        if (rp_r32f_) { vkDestroyRenderPass(device_, rp_r32f_, nullptr); rp_r32f_ = VK_NULL_HANDLE; }
        if (rp_rgba32f_) { vkDestroyRenderPass(device_, rp_rgba32f_, nullptr); rp_rgba32f_ = VK_NULL_HANDLE; }
        if (sampler_) { vkDestroySampler(device_, sampler_, nullptr); sampler_ = VK_NULL_HANDLE; }

        if (dsl_1img_) { vkDestroyDescriptorSetLayout(device_, dsl_1img_, nullptr); dsl_1img_ = VK_NULL_HANDLE; }
        if (dsl_1img_1buf_) { vkDestroyDescriptorSetLayout(device_, dsl_1img_1buf_, nullptr); dsl_1img_1buf_ = VK_NULL_HANDLE; }
        if (dsl_2img_1buf_) { vkDestroyDescriptorSetLayout(device_, dsl_2img_1buf_, nullptr); dsl_2img_1buf_ = VK_NULL_HANDLE; }
        if (dsl_3img_) { vkDestroyDescriptorSetLayout(device_, dsl_3img_, nullptr); dsl_3img_ = VK_NULL_HANDLE; }
        if (dsl_qlinear_) { vkDestroyDescriptorSetLayout(device_, dsl_qlinear_, nullptr); dsl_qlinear_ = VK_NULL_HANDLE; }

        if (desc_pool_) { vkDestroyDescriptorPool(device_, desc_pool_, nullptr); desc_pool_ = VK_NULL_HANDLE; }
        if (query_pool_) { vkDestroyQueryPool(device_, query_pool_, nullptr); query_pool_ = VK_NULL_HANDLE; }
        if (fence_) { vkDestroyFence(device_, fence_, nullptr); fence_ = VK_NULL_HANDLE; }
        if (fence2_) { vkDestroyFence(device_, fence2_, nullptr); fence2_ = VK_NULL_HANDLE; }
        if (cmd_pool_) { vkDestroyCommandPool(device_, cmd_pool_, nullptr); cmd_pool_ = VK_NULL_HANDLE; }
        chunk_cmds_.clear();
        num_recorded_chunks_ = 0;
        vkDestroyDevice(device_, nullptr);
        device_ = VK_NULL_HANDLE;
    }
    if (instance_ != VK_NULL_HANDLE) {
        vkDestroyInstance(instance_, nullptr);
        instance_ = VK_NULL_HANDLE;
    }
}
