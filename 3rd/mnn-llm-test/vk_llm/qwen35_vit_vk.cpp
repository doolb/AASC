#include "qwen35_vit_vk.h"
#include "qwen35_loader.h"
#include "vit_shaders_spv.h"

#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <cstring>

namespace {

// IEEE-754 FP32 -> FP16 转换（用于打包 Wzs 的 (zero_adj, scale)）
uint16_t f32_to_f16(float v) {
    uint32_t x = 0;
    std::memcpy(&x, &v, 4);
    uint32_t s = (x >> 16) & 0x8000u;
    int32_t e = int32_t((x >> 23) & 0xFFu) - 127 + 15;
    uint32_t m = x & 0x007FFFFFu;
    if (e <= 0) {
        if (e < -10) return static_cast<uint16_t>(s);
        m = (m | 0x00800000u) >> (1 - e);
        return static_cast<uint16_t>(s | ((m + 0x00001000u) >> 13));
    }
    if (e >= 31) return static_cast<uint16_t>(s | 0x7C00u);
    return static_cast<uint16_t>(s | (uint32_t(e) << 10) | ((m + 0x00001000u) >> 13));
}

void cmd_barrier(VkCommandBuffer cmd) {
    VkMemoryBarrier mb{VK_STRUCTURE_TYPE_MEMORY_BARRIER};
    mb.srcAccessMask = VK_ACCESS_SHADER_WRITE_BIT;
    mb.dstAccessMask = VK_ACCESS_SHADER_READ_BIT | VK_ACCESS_SHADER_WRITE_BIT;
    vkCmdPipelineBarrier(cmd,
        VK_PIPELINE_STAGE_COMPUTE_SHADER_BIT,
        VK_PIPELINE_STAGE_COMPUTE_SHADER_BIT,
        0, 1, &mb, 0, nullptr, 0, nullptr);
}

} // namespace

Qwen35VitVkRuntime::~Qwen35VitVkRuntime() {
    destroy();
}

bool Qwen35VitVkRuntime::create_buffer(VkDeviceSize size, VkBufferUsageFlags usage,
                                       VkMemoryPropertyFlags props, VitVkBuf& out) {
    out.size = size;
    VkBufferCreateInfo bci{VK_STRUCTURE_TYPE_BUFFER_CREATE_INFO};
    bci.size = size;
    bci.usage = usage;
    bci.sharingMode = VK_SHARING_MODE_EXCLUSIVE;
    if (vkCreateBuffer(dev_, &bci, nullptr, &out.buf) != VK_SUCCESS) return false;

    VkMemoryRequirements mr{};
    vkGetBufferMemoryRequirements(dev_, out.buf, &mr);

    VkPhysicalDeviceMemoryProperties mp{};
    vkGetPhysicalDeviceMemoryProperties(phys_, &mp);
    uint32_t mem_idx = UINT32_MAX;
    for (uint32_t i = 0; i < mp.memoryTypeCount; ++i) {
        if ((mr.memoryTypeBits & (1u << i)) && (mp.memoryTypes[i].propertyFlags & props) == props) {
            mem_idx = i;
            break;
        }
    }
    if (mem_idx == UINT32_MAX) return false;

    VkMemoryAllocateInfo mai{VK_STRUCTURE_TYPE_MEMORY_ALLOCATE_INFO};
    mai.allocationSize = mr.size;
    mai.memoryTypeIndex = mem_idx;
    if (vkAllocateMemory(dev_, &mai, nullptr, &out.mem) != VK_SUCCESS) return false;
    if (vkBindBufferMemory(dev_, out.buf, out.mem, 0) != VK_SUCCESS) return false;

    if (props & VK_MEMORY_PROPERTY_HOST_VISIBLE_BIT) {
        if (vkMapMemory(dev_, out.mem, 0, size, 0, &out.mapped) != VK_SUCCESS) return false;
    }
    return true;
}

void Qwen35VitVkRuntime::destroy_buffer(VitVkBuf& b) {
    if (dev_ == VK_NULL_HANDLE) return;
    if (b.mapped && b.mem != VK_NULL_HANDLE) vkUnmapMemory(dev_, b.mem);
    if (b.buf != VK_NULL_HANDLE) vkDestroyBuffer(dev_, b.buf, nullptr);
    if (b.mem != VK_NULL_HANDLE) vkFreeMemory(dev_, b.mem, nullptr);
    b = {};
}

bool Qwen35VitVkRuntime::upload_to_device(const void* data, VkDeviceSize size, VitVkBuf& dst) {
    VitVkBuf staging;
    if (!create_buffer(size, VK_BUFFER_USAGE_TRANSFER_SRC_BIT,
                       VK_MEMORY_PROPERTY_HOST_VISIBLE_BIT | VK_MEMORY_PROPERTY_HOST_COHERENT_BIT, staging)) {
        return false;
    }
    std::memcpy(staging.mapped, data, static_cast<size_t>(size));
    if (!create_buffer(size, VK_BUFFER_USAGE_STORAGE_BUFFER_BIT | VK_BUFFER_USAGE_TRANSFER_DST_BIT,
                       VK_MEMORY_PROPERTY_DEVICE_LOCAL_BIT, dst)) {
        destroy_buffer(staging);
        return false;
    }

    VkCommandBufferBeginInfo bi{VK_STRUCTURE_TYPE_COMMAND_BUFFER_BEGIN_INFO};
    bi.flags = VK_COMMAND_BUFFER_USAGE_ONE_TIME_SUBMIT_BIT;
    vkResetCommandBuffer(cmd_, 0);
    vkBeginCommandBuffer(cmd_, &bi);
    VkBufferCopy region{0, 0, size};
    vkCmdCopyBuffer(cmd_, staging.buf, dst.buf, 1, &region);
    vkEndCommandBuffer(cmd_);

    vkResetFences(dev_, 1, &fence_);
    VkSubmitInfo si{VK_STRUCTURE_TYPE_SUBMIT_INFO};
    si.commandBufferCount = 1;
    si.pCommandBuffers = &cmd_;
    vkQueueSubmit(queue_, 1, &si, fence_);
    vkWaitForFences(dev_, 1, &fence_, VK_TRUE, UINT64_MAX);

    destroy_buffer(staging);
    return true;
}

bool Qwen35VitVkRuntime::create_pipeline(const uint32_t* spv, size_t spv_bytes,
                                         int num_bindings, uint32_t pc_size,
                                         VkDescriptorSetLayout& dsl, VkPipelineLayout& pl, VkPipeline& pipe) {
    std::vector<VkDescriptorSetLayoutBinding> bindings(num_bindings);
    for (int i = 0; i < num_bindings; ++i) {
        bindings[i].binding = static_cast<uint32_t>(i);
        bindings[i].descriptorType = VK_DESCRIPTOR_TYPE_STORAGE_BUFFER;
        bindings[i].descriptorCount = 1;
        bindings[i].stageFlags = VK_SHADER_STAGE_COMPUTE_BIT;
    }
    VkDescriptorSetLayoutCreateInfo dci{VK_STRUCTURE_TYPE_DESCRIPTOR_SET_LAYOUT_CREATE_INFO};
    dci.bindingCount = static_cast<uint32_t>(num_bindings);
    dci.pBindings = bindings.data();
    if (vkCreateDescriptorSetLayout(dev_, &dci, nullptr, &dsl) != VK_SUCCESS) return false;

    VkPushConstantRange pcr{VK_SHADER_STAGE_COMPUTE_BIT, 0, pc_size};
    VkPipelineLayoutCreateInfo pci{VK_STRUCTURE_TYPE_PIPELINE_LAYOUT_CREATE_INFO};
    pci.setLayoutCount = 1;
    pci.pSetLayouts = &dsl;
    pci.pushConstantRangeCount = pc_size > 0 ? 1u : 0u;
    pci.pPushConstantRanges = pc_size > 0 ? &pcr : nullptr;
    if (vkCreatePipelineLayout(dev_, &pci, nullptr, &pl) != VK_SUCCESS) return false;

    VkShaderModuleCreateInfo smi{VK_STRUCTURE_TYPE_SHADER_MODULE_CREATE_INFO};
    smi.codeSize = spv_bytes;
    smi.pCode = spv;
    VkShaderModule sm = VK_NULL_HANDLE;
    if (vkCreateShaderModule(dev_, &smi, nullptr, &sm) != VK_SUCCESS) return false;

    VkComputePipelineCreateInfo cpi{VK_STRUCTURE_TYPE_COMPUTE_PIPELINE_CREATE_INFO};
    cpi.stage.sType = VK_STRUCTURE_TYPE_PIPELINE_SHADER_STAGE_CREATE_INFO;
    cpi.stage.stage = VK_SHADER_STAGE_COMPUTE_BIT;
    cpi.stage.module = sm;
    cpi.stage.pName = "main";
    cpi.layout = pl;
    VkResult r = vkCreateComputePipelines(dev_, VK_NULL_HANDLE, 1, &cpi, nullptr, &pipe);
    vkDestroyShaderModule(dev_, sm, nullptr);
    return r == VK_SUCCESS;
}

VkDescriptorSet Qwen35VitVkRuntime::alloc_and_update(VkDescriptorSetLayout dsl,
                                                     const std::vector<VkBuffer>& bufs) {
    VkDescriptorSetAllocateInfo ai{VK_STRUCTURE_TYPE_DESCRIPTOR_SET_ALLOCATE_INFO};
    ai.descriptorPool = desc_pool_;
    ai.descriptorSetCount = 1;
    ai.pSetLayouts = &dsl;
    VkDescriptorSet ds = VK_NULL_HANDLE;
    if (vkAllocateDescriptorSets(dev_, &ai, &ds) != VK_SUCCESS) return VK_NULL_HANDLE;

    std::vector<VkDescriptorBufferInfo> infos(bufs.size());
    std::vector<VkWriteDescriptorSet> writes(bufs.size());
    for (size_t i = 0; i < bufs.size(); ++i) {
        infos[i] = {bufs[i], 0, VK_WHOLE_SIZE};
        writes[i] = {VK_STRUCTURE_TYPE_WRITE_DESCRIPTOR_SET};
        writes[i].dstSet = ds;
        writes[i].dstBinding = static_cast<uint32_t>(i);
        writes[i].descriptorCount = 1;
        writes[i].descriptorType = VK_DESCRIPTOR_TYPE_STORAGE_BUFFER;
        writes[i].pBufferInfo = &infos[i];
    }
    vkUpdateDescriptorSets(dev_, static_cast<uint32_t>(writes.size()), writes.data(), 0, nullptr);
    return ds;
}

bool Qwen35VitVkRuntime::init(const Qwen35VitModel& model, int max_patches, int max_src_pixels) {
    destroy();
    max_patches_ = max_patches;
    max_src_pixels_ = max_src_pixels;
    inv_freq_ = model.inv_freq;

    VkApplicationInfo ai{VK_STRUCTURE_TYPE_APPLICATION_INFO};
    ai.pApplicationName = "aasc_vit_vk";
    ai.apiVersion = VK_API_VERSION_1_1;
    VkInstanceCreateInfo ici{VK_STRUCTURE_TYPE_INSTANCE_CREATE_INFO};
    ici.pApplicationInfo = &ai;
    if (vkCreateInstance(&ici, nullptr, &inst_) != VK_SUCCESS) return false;

    uint32_t dev_count = 0;
    vkEnumeratePhysicalDevices(inst_, &dev_count, nullptr);
    if (dev_count == 0) return false;
    std::vector<VkPhysicalDevice> devs(dev_count);
    vkEnumeratePhysicalDevices(inst_, &dev_count, devs.data());
    // 跳过软件 Vulkan（llvmpipe/lavapipe），优先硬件集成/独立 GPU
    phys_ = VK_NULL_HANDLE;
    VkPhysicalDeviceProperties props{};
    for (auto candidate : devs) {
        VkPhysicalDeviceProperties p{};
        vkGetPhysicalDeviceProperties(candidate, &p);
        if (p.deviceType == VK_PHYSICAL_DEVICE_TYPE_CPU) continue;
        phys_ = candidate;
        props = p;
        if (p.deviceType == VK_PHYSICAL_DEVICE_TYPE_DISCRETE_GPU ||
            p.deviceType == VK_PHYSICAL_DEVICE_TYPE_INTEGRATED_GPU) {
            break;
        }
    }
    if (phys_ == VK_NULL_HANDLE) return false;
    device_name_ = props.deviceName;

    uint32_t qcount = 0;
    vkGetPhysicalDeviceQueueFamilyProperties(phys_, &qcount, nullptr);
    std::vector<VkQueueFamilyProperties> qprops(qcount);
    vkGetPhysicalDeviceQueueFamilyProperties(phys_, &qcount, qprops.data());
    qfamily_ = UINT32_MAX;
    for (uint32_t i = 0; i < qcount; ++i) {
        if (qprops[i].queueFlags & VK_QUEUE_COMPUTE_BIT) { qfamily_ = i; break; }
    }
    if (qfamily_ == UINT32_MAX) return false;

    float prio = 1.0f;
    VkDeviceQueueCreateInfo qci{VK_STRUCTURE_TYPE_DEVICE_QUEUE_CREATE_INFO};
    qci.queueFamilyIndex = qfamily_;
    qci.queueCount = 1;
    qci.pQueuePriorities = &prio;

    VkDeviceCreateInfo dci{VK_STRUCTURE_TYPE_DEVICE_CREATE_INFO};
    dci.queueCreateInfoCount = 1;
    dci.pQueueCreateInfos = &qci;
    if (vkCreateDevice(phys_, &dci, nullptr, &dev_) != VK_SUCCESS) return false;
    vkGetDeviceQueue(dev_, qfamily_, 0, &queue_);

    VkCommandPoolCreateInfo cpci{VK_STRUCTURE_TYPE_COMMAND_POOL_CREATE_INFO};
    cpci.flags = VK_COMMAND_POOL_CREATE_RESET_COMMAND_BUFFER_BIT;
    cpci.queueFamilyIndex = qfamily_;
    if (vkCreateCommandPool(dev_, &cpci, nullptr, &cmd_pool_) != VK_SUCCESS) return false;

    VkCommandBufferAllocateInfo cbai{VK_STRUCTURE_TYPE_COMMAND_BUFFER_ALLOCATE_INFO};
    cbai.commandPool = cmd_pool_;
    cbai.level = VK_COMMAND_BUFFER_LEVEL_PRIMARY;
    cbai.commandBufferCount = 1;
    if (vkAllocateCommandBuffers(dev_, &cbai, &cmd_) != VK_SUCCESS) return false;

    VkFenceCreateInfo fci{VK_STRUCTURE_TYPE_FENCE_CREATE_INFO};
    if (vkCreateFence(dev_, &fci, nullptr, &fence_) != VK_SUCCESS) return false;

    // 打包所有 75 个 Q4Linear 权重、FP16 (zero_adj, scale)、FP32 bias 和 25 个 LayerNorm
    std::vector<uint32_t> all_q4;
    std::vector<uint32_t> all_zs;
    std::vector<float> all_bias;
    std::vector<float> all_ln;

    auto pack_linear = [&](const VitQ4Linear& src, VitVkLinearSlice& dst) {
        dst.in_c = src.in_c;
        dst.out_c = src.out_c;
        dst.group_shift = (src.block_size == 128) ? 7 : 6;
        dst.w_u32_off = static_cast<int>(all_q4.size());
        size_t u32_count = src.q4_bytes / 4;
        all_q4.resize(all_q4.size() + u32_count);
        std::memcpy(all_q4.data() + dst.w_u32_off, model.weight_base + src.q4_off, src.q4_bytes);

        dst.zs_off = static_cast<int>(all_zs.size());
        int groups_per_row = src.in_c / src.block_size;
        size_t total_groups = static_cast<size_t>(src.out_c) * groups_per_row;
        all_zs.reserve(all_zs.size() + total_groups);
        for (size_t g = 0; g < total_groups; ++g) {
            float offset = 0.0f, scale = 0.0f;
            if (src.alpha_fp16) {
                const uint16_t* p = reinterpret_cast<const uint16_t*>(model.weight_base + src.alpha_off) + g * 2;
                offset = q4_f16_to_f32(p[0]);
                scale  = q4_f16_to_f32(p[1]);
            } else {
                const float* p = reinterpret_cast<const float*>(model.weight_base + src.alpha_off) + g * 2;
                offset = p[0];
                scale  = p[1];
            }
            // visual.mnn 非对称 INT4 的 offset 已是最小值，直接作为 zero_adj（不再减 8*scale）
            float zero_adj = offset;
            uint32_t packed = uint32_t(f32_to_f16(zero_adj)) | (uint32_t(f32_to_f16(scale)) << 16);
            all_zs.push_back(packed);
        }

        if (src.bias_bytes == static_cast<uint64_t>(src.out_c) * 4) {
            dst.bias_off = static_cast<int>(all_bias.size());
            all_bias.resize(all_bias.size() + src.out_c);
            std::memcpy(all_bias.data() + dst.bias_off, model.weight_base + src.bias_off, src.bias_bytes);
        } else {
            dst.bias_off = -1;
        }
    };

    auto pack_ln = [&](const VitLayerNorm& src, VitVkLnSlice& dst) {
        dst.dim = src.dim;
        dst.eps = src.eps;
        dst.gamma_off = static_cast<int>(all_ln.size());
        all_ln.insert(all_ln.end(), src.gamma.begin(), src.gamma.end());
        dst.beta_off = static_cast<int>(all_ln.size());
        all_ln.insert(all_ln.end(), src.beta.begin(), src.beta.end());
    };

    pack_linear(model.patch_embed, s_patch_embed_);
    for (int b = 0; b < Qwen35VitModel::kNumBlocks; ++b) {
        pack_ln(model.blocks[b].norm1, s_blocks_[b].norm1);
        pack_linear(model.blocks[b].q_proj, s_blocks_[b].q_proj);
        pack_linear(model.blocks[b].k_proj, s_blocks_[b].k_proj);
        pack_linear(model.blocks[b].v_proj, s_blocks_[b].v_proj);
        pack_linear(model.blocks[b].o_proj, s_blocks_[b].o_proj);
        pack_ln(model.blocks[b].norm2, s_blocks_[b].norm2);
        pack_linear(model.blocks[b].fc1, s_blocks_[b].fc1);
        pack_linear(model.blocks[b].fc2, s_blocks_[b].fc2);
    }
    pack_ln(model.merger_norm, s_merger_norm_);
    pack_linear(model.merger_fc1, s_merger_fc1_);
    pack_linear(model.merger_fc2, s_merger_fc2_);

    if (!upload_to_device(all_q4.data(), all_q4.size() * 4, buf_w_q4_)) return false;
    if (!upload_to_device(all_zs.data(), all_zs.size() * 4, buf_w_zs_)) return false;
    if (!upload_to_device(all_bias.data(), all_bias.size() * 4, buf_w_bias_)) return false;
    if (!upload_to_device(all_ln.data(), all_ln.size() * 4, buf_w_ln_)) return false;
    if (!upload_to_device(model.pos_embed.data(), model.pos_embed.size() * 4, buf_pos_embed_)) return false;

    const VkMemoryPropertyFlags host_props = VK_MEMORY_PROPERTY_HOST_VISIBLE_BIT | VK_MEMORY_PROPERTY_HOST_COHERENT_BIT;
    const VkMemoryPropertyFlags dev_props  = VK_MEMORY_PROPERTY_DEVICE_LOCAL_BIT;
    const VkBufferUsageFlags ssbo = VK_BUFFER_USAGE_STORAGE_BUFFER_BIT;

    if (!create_buffer(VkDeviceSize(max_src_pixels_) * 4, ssbo, host_props, buf_rgba_)) return false;
    if (!create_buffer(VkDeviceSize(4 * max_patches_) * 4, ssbo, host_props, buf_idx_)) return false;
    if (!create_buffer(VkDeviceSize(4 * max_patches_) * 4, ssbo, host_props, buf_wt_)) return false;
    if (!create_buffer(VkDeviceSize(max_patches_) * 64 * 4, ssbo, host_props, buf_cs_)) return false;

    if (!create_buffer(VkDeviceSize(max_patches_) * 1536 * 4, ssbo, dev_props, buf_patches_)) return false;
    if (!create_buffer(VkDeviceSize(max_patches_) * 768 * 4, ssbo, dev_props, buf_x_)) return false;
    if (!create_buffer(VkDeviceSize(max_patches_) * 768 * 4, ssbo, dev_props, buf_norm_)) return false;
    if (!create_buffer(VkDeviceSize(max_patches_) * 768 * 4, ssbo, dev_props, buf_q_)) return false;
    if (!create_buffer(VkDeviceSize(max_patches_) * 768 * 4, ssbo, dev_props, buf_k_)) return false;
    if (!create_buffer(VkDeviceSize(max_patches_) * 768 * 4, ssbo, dev_props, buf_v_)) return false;
    if (!create_buffer(VkDeviceSize(max_patches_) * 768 * 4, ssbo, dev_props, buf_attn_)) return false;
    if (!create_buffer(VkDeviceSize(max_patches_) * 3072 * 4, ssbo, dev_props, buf_mlp_)) return false;
    if (!create_buffer(VkDeviceSize(max_patches_ / 4) * 1024 * 4, ssbo, host_props, buf_out_)) return false;

    // 创建 6 条管线
    if (!create_pipeline(spv_vit_resize_patchify, sizeof(spv_vit_resize_patchify), 2, 16, dsl_resize_, pl_resize_, pipe_resize_)) return false;
    if (!create_pipeline(spv_vit_q4_gemm_v2, sizeof(spv_vit_q4_gemm_v2), 5, 32, dsl_gemm_, pl_gemm_, pipe_gemm_)) return false;
    if (!create_pipeline(spv_vit_pos_embed, sizeof(spv_vit_pos_embed), 4, 8, dsl_pos_, pl_pos_, pipe_pos_)) return false;
    if (!create_pipeline(spv_vit_layernorm, sizeof(spv_vit_layernorm), 3, 20, dsl_ln_, pl_ln_, pipe_ln_)) return false;
    if (!create_pipeline(spv_vit_rope2d, sizeof(spv_vit_rope2d), 3, 12, dsl_rope_, pl_rope_, pipe_rope_)) return false;
    if (!create_pipeline(spv_vit_attn, sizeof(spv_vit_attn), 4, 16, dsl_attn_, pl_attn_, pipe_attn_)) return false;

    VkDescriptorPoolSize dps{VK_DESCRIPTOR_TYPE_STORAGE_BUFFER, 128};
    VkDescriptorPoolCreateInfo dpci{VK_STRUCTURE_TYPE_DESCRIPTOR_POOL_CREATE_INFO};
    dpci.maxSets = 32;
    dpci.poolSizeCount = 1;
    dpci.pPoolSizes = &dps;
    if (vkCreateDescriptorPool(dev_, &dpci, nullptr, &desc_pool_) != VK_SUCCESS) return false;

    ds_resize_          = alloc_and_update(dsl_resize_, {buf_rgba_.buf, buf_patches_.buf});
    ds_pos_             = alloc_and_update(dsl_pos_, {buf_x_.buf, buf_pos_embed_.buf, buf_idx_.buf, buf_wt_.buf});
    ds_ln_x_to_norm_    = alloc_and_update(dsl_ln_, {buf_x_.buf, buf_norm_.buf, buf_w_ln_.buf});
    ds_rope_            = alloc_and_update(dsl_rope_, {buf_q_.buf, buf_k_.buf, buf_cs_.buf});
    ds_attn_            = alloc_and_update(dsl_attn_, {buf_q_.buf, buf_k_.buf, buf_v_.buf, buf_attn_.buf});
    ds_gemm_patch_to_x_ = alloc_and_update(dsl_gemm_, {buf_patches_.buf, buf_x_.buf, buf_w_q4_.buf, buf_w_zs_.buf, buf_w_bias_.buf});
    ds_gemm_norm_to_q_  = alloc_and_update(dsl_gemm_, {buf_norm_.buf, buf_q_.buf, buf_w_q4_.buf, buf_w_zs_.buf, buf_w_bias_.buf});
    ds_gemm_norm_to_k_  = alloc_and_update(dsl_gemm_, {buf_norm_.buf, buf_k_.buf, buf_w_q4_.buf, buf_w_zs_.buf, buf_w_bias_.buf});
    ds_gemm_norm_to_v_  = alloc_and_update(dsl_gemm_, {buf_norm_.buf, buf_v_.buf, buf_w_q4_.buf, buf_w_zs_.buf, buf_w_bias_.buf});
    ds_gemm_attn_to_x_  = alloc_and_update(dsl_gemm_, {buf_attn_.buf, buf_x_.buf, buf_w_q4_.buf, buf_w_zs_.buf, buf_w_bias_.buf});
    ds_gemm_norm_to_mlp_= alloc_and_update(dsl_gemm_, {buf_norm_.buf, buf_mlp_.buf, buf_w_q4_.buf, buf_w_zs_.buf, buf_w_bias_.buf});
    ds_gemm_mlp_to_x_   = alloc_and_update(dsl_gemm_, {buf_mlp_.buf, buf_x_.buf, buf_w_q4_.buf, buf_w_zs_.buf, buf_w_bias_.buf});
    ds_gemm_mfc1_       = alloc_and_update(dsl_gemm_, {buf_norm_.buf, buf_mlp_.buf, buf_w_q4_.buf, buf_w_zs_.buf, buf_w_bias_.buf});
    ds_gemm_mfc2_       = alloc_and_update(dsl_gemm_, {buf_mlp_.buf, buf_out_.buf, buf_w_q4_.buf, buf_w_zs_.buf, buf_w_bias_.buf});

    return true;
}

bool Qwen35VitVkRuntime::encode_rgba(const uint8_t* rgba, int src_w, int src_h, int grid_w, int grid_h,
                                     std::vector<float>& out_embedding, double* elapsed_ms) {
    const int count = grid_w * grid_h;
    if (count <= 0 || count > max_patches_ || (grid_w & 1) || (grid_h & 1)) return false;
    const int64_t src_pixels = int64_t(src_w) * int64_t(src_h);
    if (src_w <= 0 || src_h <= 0 || src_pixels > 32000000LL) return false;

    // 遇到超高分辨率原图时按需扩容 buf_rgba_ 并原地更新 ds_resize_ 描述符（最高 32MP）
    if (src_pixels > max_src_pixels_) {
        VitVkBuf grown;
        const VkMemoryPropertyFlags host_props =
            VK_MEMORY_PROPERTY_HOST_VISIBLE_BIT | VK_MEMORY_PROPERTY_HOST_COHERENT_BIT;
        if (!create_buffer(VkDeviceSize(src_pixels) * 4, VK_BUFFER_USAGE_STORAGE_BUFFER_BIT, host_props, grown)) {
            return false;
        }
        destroy_buffer(buf_rgba_);
        buf_rgba_ = grown;
        max_src_pixels_ = static_cast<int>(src_pixels);
        VkDescriptorBufferInfo info{buf_rgba_.buf, 0, VK_WHOLE_SIZE};
        VkWriteDescriptorSet write{VK_STRUCTURE_TYPE_WRITE_DESCRIPTOR_SET};
        write.dstSet = ds_resize_;
        write.dstBinding = 0;
        write.descriptorCount = 1;
        write.descriptorType = VK_DESCRIPTOR_TYPE_STORAGE_BUFFER;
        write.pBufferInfo = &info;
        vkUpdateDescriptorSets(dev_, 1, &write, 0, nullptr);
    }

    auto t0 = std::chrono::steady_clock::now();

    // 1. 拷贝原始 RGBA8 到 host-visible 缓冲（后续缩放、归一化、patchify 全在 GPU 完成）
    std::memcpy(buf_rgba_.mapped, rgba, size_t(src_w) * src_h * 4);

    // 2. 在主机端计算轻量位置索引、双线性权重与 2D RoPE cos/sin（仅几十 KB）
    auto* ids = static_cast<int*>(buf_idx_.mapped);
    auto* wts = static_cast<float*>(buf_wt_.mapped);
    auto* cs  = static_cast<float*>(buf_cs_.mapped);
    for (int h = 0; h < grid_h; ++h) {
        for (int w = 0; w < grid_w; ++w) {
            const int index = ((h / 2) * (grid_w / 2) + w / 2) * 4 + (h % 2) * 2 + w % 2;
            const float fh = float(h) * 47.0f / float(grid_h - 1);
            const float fw = float(w) * 47.0f / float(grid_w - 1);
            const int h0 = int(fh), h1 = std::min(47, h0 + 1);
            const int w0 = int(fw), w1 = std::min(47, w0 + 1);
            const float dh = fh - h0, dw = fw - w0;
            ids[0 * count + index] = h0 * 48 + w0;
            ids[1 * count + index] = h0 * 48 + w1;
            ids[2 * count + index] = h1 * 48 + w0;
            ids[3 * count + index] = h1 * 48 + w1;
            wts[0 * count + index] = (1.0f - dh) * (1.0f - dw);
            wts[1 * count + index] = (1.0f - dh) * dw;
            wts[2 * count + index] = dh * (1.0f - dw);
            wts[3 * count + index] = dh * dw;

            float* cs_tok = cs + index * 64;
            for (int i = 0; i < 16; ++i) {
                float ah = float(h) * inv_freq_[i];
                float aw = float(w) * inv_freq_[i];
                cs_tok[i * 2 + 0]        = std::cos(ah);
                cs_tok[i * 2 + 1]        = std::sin(ah);
                cs_tok[(16 + i) * 2 + 0] = std::cos(aw);
                cs_tok[(16 + i) * 2 + 1] = std::sin(aw);
            }
        }
    }

    // 3. 录制单次 CommandBuffer，串联全部 GPU 算子
    vkResetCommandBuffer(cmd_, 0);
    VkCommandBufferBeginInfo bi{VK_STRUCTURE_TYPE_COMMAND_BUFFER_BEGIN_INFO};
    bi.flags = VK_COMMAND_BUFFER_USAGE_ONE_TIME_SUBMIT_BIT;
    vkBeginCommandBuffer(cmd_, &bi);

    auto dispatch_gemm = [&](VkDescriptorSet ds, const VitVkLinearSlice& s, int L, int post_op) {
        struct PC { int L, M, K, w_u32_off, zs_off, bias_off, group_shift, post_op; } pc{
            L, s.out_c, s.in_c, s.w_u32_off, s.zs_off, s.bias_off, s.group_shift, post_op
        };
        vkCmdBindPipeline(cmd_, VK_PIPELINE_BIND_POINT_COMPUTE, pipe_gemm_);
        vkCmdBindDescriptorSets(cmd_, VK_PIPELINE_BIND_POINT_COMPUTE, pl_gemm_, 0, 1, &ds, 0, nullptr);
        vkCmdPushConstants(cmd_, pl_gemm_, VK_SHADER_STAGE_COMPUTE_BIT, 0, sizeof(pc), &pc);
        vkCmdDispatch(cmd_, static_cast<uint32_t>((s.out_c + 31) / 32), static_cast<uint32_t>((L + 31) / 32), 1);
    };

    auto dispatch_ln = [&](const VitVkLnSlice& ln) {
        struct PC { int count, dim, gamma_off, beta_off; float eps; } pc{
            count, ln.dim, ln.gamma_off, ln.beta_off, ln.eps
        };
        vkCmdBindPipeline(cmd_, VK_PIPELINE_BIND_POINT_COMPUTE, pipe_ln_);
        vkCmdBindDescriptorSets(cmd_, VK_PIPELINE_BIND_POINT_COMPUTE, pl_ln_, 0, 1, &ds_ln_x_to_norm_, 0, nullptr);
        vkCmdPushConstants(cmd_, pl_ln_, VK_SHADER_STAGE_COMPUTE_BIT, 0, sizeof(pc), &pc);
        vkCmdDispatch(cmd_, static_cast<uint32_t>(count), 1, 1);
    };

    // (a) GPU 双线性缩放 + 归一化 + patchify
    {
        struct PC { int src_w, src_h, grid_w, grid_h; } pc{src_w, src_h, grid_w, grid_h};
        vkCmdBindPipeline(cmd_, VK_PIPELINE_BIND_POINT_COMPUTE, pipe_resize_);
        vkCmdBindDescriptorSets(cmd_, VK_PIPELINE_BIND_POINT_COMPUTE, pl_resize_, 0, 1, &ds_resize_, 0, nullptr);
        vkCmdPushConstants(cmd_, pl_resize_, VK_SHADER_STAGE_COMPUTE_BIT, 0, sizeof(pc), &pc);
        vkCmdDispatch(cmd_, static_cast<uint32_t>(count), 1, 1);
        cmd_barrier(cmd_);
    }

    // (b) PatchEmbed: [count, 1536] -> [count, 768]
    dispatch_gemm(ds_gemm_patch_to_x_, s_patch_embed_, count, 0);
    cmd_barrier(cmd_);

    // (c) PosEmbed 叠加
    {
        struct PC { int count, dim; } pc{count, Qwen35VitModel::kDim};
        vkCmdBindPipeline(cmd_, VK_PIPELINE_BIND_POINT_COMPUTE, pipe_pos_);
        vkCmdBindDescriptorSets(cmd_, VK_PIPELINE_BIND_POINT_COMPUTE, pl_pos_, 0, 1, &ds_pos_, 0, nullptr);
        vkCmdPushConstants(cmd_, pl_pos_, VK_SHADER_STAGE_COMPUTE_BIT, 0, sizeof(pc), &pc);
        vkCmdDispatch(cmd_, static_cast<uint32_t>(count), static_cast<uint32_t>((Qwen35VitModel::kDim + 63) / 64), 1);
        cmd_barrier(cmd_);
    }

    // (d) 12 层 ViT Block
    for (int b = 0; b < Qwen35VitModel::kNumBlocks; ++b) {
        const auto& blk = s_blocks_[b];
        dispatch_ln(blk.norm1);
        cmd_barrier(cmd_);

        // Q/K/V 相互独立，可并发提交后再一次 barrier
        dispatch_gemm(ds_gemm_norm_to_q_, blk.q_proj, count, 0);
        dispatch_gemm(ds_gemm_norm_to_k_, blk.k_proj, count, 0);
        dispatch_gemm(ds_gemm_norm_to_v_, blk.v_proj, count, 0);
        cmd_barrier(cmd_);

        // 2D RoPE on Q, K
        {
            struct PC { int count, num_heads, head_dim; } pc{count, Qwen35VitModel::kNumHeads, Qwen35VitModel::kHeadDim};
            vkCmdBindPipeline(cmd_, VK_PIPELINE_BIND_POINT_COMPUTE, pipe_rope_);
            vkCmdBindDescriptorSets(cmd_, VK_PIPELINE_BIND_POINT_COMPUTE, pl_rope_, 0, 1, &ds_rope_, 0, nullptr);
            vkCmdPushConstants(cmd_, pl_rope_, VK_SHADER_STAGE_COMPUTE_BIT, 0, sizeof(pc), &pc);
            vkCmdDispatch(cmd_, static_cast<uint32_t>(count), static_cast<uint32_t>(Qwen35VitModel::kNumHeads), 1);
            cmd_barrier(cmd_);
        }

        // FlashAttention
        {
            struct PC { int count, num_heads, head_dim; float scale; } pc{
                count, Qwen35VitModel::kNumHeads, Qwen35VitModel::kHeadDim, 0.125f
            };
            vkCmdBindPipeline(cmd_, VK_PIPELINE_BIND_POINT_COMPUTE, pipe_attn_);
            vkCmdBindDescriptorSets(cmd_, VK_PIPELINE_BIND_POINT_COMPUTE, pl_attn_, 0, 1, &ds_attn_, 0, nullptr);
            vkCmdPushConstants(cmd_, pl_attn_, VK_SHADER_STAGE_COMPUTE_BIT, 0, sizeof(pc), &pc);
            vkCmdDispatch(cmd_, static_cast<uint32_t>(count), static_cast<uint32_t>(Qwen35VitModel::kNumHeads), 1);
            cmd_barrier(cmd_);
        }

        // O_proj + residual add
        dispatch_gemm(ds_gemm_attn_to_x_, blk.o_proj, count, 1);
        cmd_barrier(cmd_);

        // norm2 -> MLP fc1 (fused gelu_tanh) -> fc2 (+ residual add)
        dispatch_ln(blk.norm2);
        cmd_barrier(cmd_);
        dispatch_gemm(ds_gemm_norm_to_mlp_, blk.fc1, count, 2);
        cmd_barrier(cmd_);
        dispatch_gemm(ds_gemm_mlp_to_x_, blk.fc2, count, 1);
        cmd_barrier(cmd_);
    }

    // (e) PatchMerger: norm [count, 768] -> 视作 [count/4, 3072] -> fc1 (gelu_exact) -> fc2 [count/4, 1024]
    const int merged = count / 4;
    dispatch_ln(s_merger_norm_);
    cmd_barrier(cmd_);
    dispatch_gemm(ds_gemm_mfc1_, s_merger_fc1_, merged, 3);
    cmd_barrier(cmd_);
    dispatch_gemm(ds_gemm_mfc2_, s_merger_fc2_, merged, 0);

    vkEndCommandBuffer(cmd_);

    vkResetFences(dev_, 1, &fence_);
    VkSubmitInfo si{VK_STRUCTURE_TYPE_SUBMIT_INFO};
    si.commandBufferCount = 1;
    si.pCommandBuffers = &cmd_;
    if (vkQueueSubmit(queue_, 1, &si, fence_) != VK_SUCCESS) return false;
    vkWaitForFences(dev_, 1, &fence_, VK_TRUE, UINT64_MAX);

    const size_t out_floats = size_t(merged) * Qwen35VitModel::kOutDim;
    out_embedding.resize(out_floats);
    std::memcpy(out_embedding.data(), buf_out_.mapped, out_floats * 4);

    auto t1 = std::chrono::steady_clock::now();
    if (elapsed_ms) *elapsed_ms = std::chrono::duration<double, std::milli>(t1 - t0).count();
    return true;
}

void Qwen35VitVkRuntime::destroy() {
    if (dev_ != VK_NULL_HANDLE) {
        vkDeviceWaitIdle(dev_);
        auto kill_pipe = [&](VkPipeline& p, VkPipelineLayout& pl, VkDescriptorSetLayout& dsl) {
            if (p) vkDestroyPipeline(dev_, p, nullptr);
            if (pl) vkDestroyPipelineLayout(dev_, pl, nullptr);
            if (dsl) vkDestroyDescriptorSetLayout(dev_, dsl, nullptr);
            p = VK_NULL_HANDLE; pl = VK_NULL_HANDLE; dsl = VK_NULL_HANDLE;
        };
        kill_pipe(pipe_resize_, pl_resize_, dsl_resize_);
        kill_pipe(pipe_gemm_, pl_gemm_, dsl_gemm_);
        kill_pipe(pipe_pos_, pl_pos_, dsl_pos_);
        kill_pipe(pipe_ln_, pl_ln_, dsl_ln_);
        kill_pipe(pipe_rope_, pl_rope_, dsl_rope_);
        kill_pipe(pipe_attn_, pl_attn_, dsl_attn_);
        if (desc_pool_) { vkDestroyDescriptorPool(dev_, desc_pool_, nullptr); desc_pool_ = VK_NULL_HANDLE; }
        destroy_buffer(buf_w_q4_); destroy_buffer(buf_w_zs_); destroy_buffer(buf_w_bias_);
        destroy_buffer(buf_w_ln_); destroy_buffer(buf_pos_embed_);
        destroy_buffer(buf_rgba_); destroy_buffer(buf_idx_); destroy_buffer(buf_wt_); destroy_buffer(buf_cs_);
        destroy_buffer(buf_patches_); destroy_buffer(buf_x_); destroy_buffer(buf_norm_);
        destroy_buffer(buf_q_); destroy_buffer(buf_k_); destroy_buffer(buf_v_);
        destroy_buffer(buf_attn_); destroy_buffer(buf_mlp_); destroy_buffer(buf_out_);
        if (fence_) { vkDestroyFence(dev_, fence_, nullptr); fence_ = VK_NULL_HANDLE; }
        if (cmd_pool_) { vkDestroyCommandPool(dev_, cmd_pool_, nullptr); cmd_pool_ = VK_NULL_HANDLE; }
        vkDestroyDevice(dev_, nullptr);
        dev_ = VK_NULL_HANDLE;
    }
    if (inst_ != VK_NULL_HANDLE) {
        vkDestroyInstance(inst_, nullptr);
        inst_ = VK_NULL_HANDLE;
    }
}
