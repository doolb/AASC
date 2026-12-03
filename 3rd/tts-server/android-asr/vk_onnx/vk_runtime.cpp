#include "vk_runtime.h"
#include "shaders_spv.h"

#include <cstdio>
#include <cstring>
#include <algorithm>

#define VK_CHECK(x) do { \
    VkResult _r = (x); \
    if (_r != VK_SUCCESS) { \
        fprintf(stderr, "Vulkan error %d at %s:%d (%s)\n", _r, __FILE__, __LINE__, #x); \
        return false; \
    } \
} while (0)

namespace {

struct EmbedPC { uint32_t T_raw, T, lang_id, text_norm_id, embed_off; };
struct LayerNormPC { uint32_t T, D, gamma_off, beta_off; float eps; };
struct QuantRowPC { uint32_t M, K; };
struct QLinearPC {
    uint32_t M, K, N, N4, w_off, bias_off;
    float p0, p1; // FP32/FP16: (scale255, zp_norm); INT8_DOT: (w_scale, zp_shift)
    uint32_t flags;
    uint32_t col_sum_off; // INT8_DOT only: float offset in params for w_col_sum[N]
};
struct MhaQkPC { uint32_t T; float scale; };
struct MhaPvPC { uint32_t T; };
struct FsmnPC { uint32_t T, w_off; };

VkDescriptorSetLayout create_dsl(VkDevice dev, uint32_t num_buffers) {
    std::vector<VkDescriptorSetLayoutBinding> bindings(num_buffers);
    for (uint32_t i = 0; i < num_buffers; i++) {
        bindings[i].binding = i;
        bindings[i].descriptorType = VK_DESCRIPTOR_TYPE_STORAGE_BUFFER;
        bindings[i].descriptorCount = 1;
        bindings[i].stageFlags = VK_SHADER_STAGE_COMPUTE_BIT;
    }
    VkDescriptorSetLayoutCreateInfo ci{};
    ci.sType = VK_STRUCTURE_TYPE_DESCRIPTOR_SET_LAYOUT_CREATE_INFO;
    ci.bindingCount = num_buffers;
    ci.pBindings = bindings.data();
    VkDescriptorSetLayout dsl = VK_NULL_HANDLE;
    if (vkCreateDescriptorSetLayout(dev, &ci, nullptr, &dsl) != VK_SUCCESS) return VK_NULL_HANDLE;
    return dsl;
}

void bind_ds(VkDevice dev, VkDescriptorSet ds, const std::vector<VkBuffer>& bufs) {
    std::vector<VkDescriptorBufferInfo> infos(bufs.size());
    std::vector<VkWriteDescriptorSet> writes(bufs.size());
    for (size_t i = 0; i < bufs.size(); i++) {
        infos[i] = {bufs[i], 0, VK_WHOLE_SIZE};
        writes[i] = {};
        writes[i].sType = VK_STRUCTURE_TYPE_WRITE_DESCRIPTOR_SET;
        writes[i].dstSet = ds;
        writes[i].dstBinding = static_cast<uint32_t>(i);
        writes[i].descriptorCount = 1;
        writes[i].descriptorType = VK_DESCRIPTOR_TYPE_STORAGE_BUFFER;
        writes[i].pBufferInfo = &infos[i];
    }
    vkUpdateDescriptorSets(dev, static_cast<uint32_t>(writes.size()), writes.data(), 0, nullptr);
}

} // namespace

VkSenseVoiceRuntime::~VkSenseVoiceRuntime() {
    destroy();
}

uint32_t VkSenseVoiceRuntime::find_memory_type(uint32_t type_bits, VkMemoryPropertyFlags req, VkMemoryPropertyFlags pref, VkMemoryPropertyFlags avoid) {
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

bool VkSenseVoiceRuntime::create_buffer(VkDeviceSize size, VkBufferUsageFlags usage, VkMemoryPropertyFlags req, VkMemoryPropertyFlags pref, VkMemoryPropertyFlags avoid, VkBufferAlloc& out) {
    VkBufferCreateInfo bci{};
    bci.sType = VK_STRUCTURE_TYPE_BUFFER_CREATE_INFO;
    bci.size = size;
    bci.usage = usage;
    bci.sharingMode = VK_SHARING_MODE_EXCLUSIVE;
    VK_CHECK(vkCreateBuffer(device_, &bci, nullptr, &out.buf));

    VkMemoryRequirements mr{};
    vkGetBufferMemoryRequirements(device_, out.buf, &mr);
    uint32_t mt = find_memory_type(mr.memoryTypeBits, req, pref, avoid);
    if (mt == UINT32_MAX) {
        fprintf(stderr, "No suitable Vulkan memory type (req=0x%x)\n", req);
        return false;
    }

    VkPhysicalDeviceMemoryProperties mp{};
    vkGetPhysicalDeviceMemoryProperties(phys_dev_, &mp);
    VkMemoryPropertyFlags chosen = mp.memoryTypes[mt].propertyFlags;

    VkMemoryAllocateInfo mai{};
    mai.sType = VK_STRUCTURE_TYPE_MEMORY_ALLOCATE_INFO;
    mai.allocationSize = mr.size;
    mai.memoryTypeIndex = mt;
    VK_CHECK(vkAllocateMemory(device_, &mai, nullptr, &out.mem));
    VK_CHECK(vkBindBufferMemory(device_, out.buf, out.mem, 0));

    out.size = size;
    out.coherent = (chosen & VK_MEMORY_PROPERTY_HOST_COHERENT_BIT) != 0;
    if (chosen & VK_MEMORY_PROPERTY_HOST_VISIBLE_BIT) {
        VK_CHECK(vkMapMemory(device_, out.mem, 0, size, 0, &out.mapped));
    }
    return true;
}

void VkSenseVoiceRuntime::destroy_buffer(VkBufferAlloc& b) {
    if (device_ == VK_NULL_HANDLE) return;
    if (b.mapped) { vkUnmapMemory(device_, b.mem); b.mapped = nullptr; }
    if (b.buf) { vkDestroyBuffer(device_, b.buf, nullptr); b.buf = VK_NULL_HANDLE; }
    if (b.mem) { vkFreeMemory(device_, b.mem, nullptr); b.mem = VK_NULL_HANDLE; }
    b.size = 0;
}

bool VkSenseVoiceRuntime::upload_to_device_local(const void* data, VkDeviceSize size, VkBufferAlloc& dst) {
    // Upload in chunks of 32 MB through a staging buffer
    const VkDeviceSize chunk = 32ull * 1024 * 1024;
    VkDeviceSize stg_size = std::min(size, chunk);
    VkBufferAlloc stg;
    if (!create_buffer(stg_size, VK_BUFFER_USAGE_TRANSFER_SRC_BIT,
                       VK_MEMORY_PROPERTY_HOST_VISIBLE_BIT | VK_MEMORY_PROPERTY_HOST_COHERENT_BIT,
                       VK_MEMORY_PROPERTY_HOST_VISIBLE_BIT, 0, stg)) {
        return false;
    }

    const uint8_t* src = static_cast<const uint8_t*>(data);
    VkDeviceSize off = 0;
    while (off < size) {
        VkDeviceSize cur = std::min(stg_size, size - off);
        memcpy(stg.mapped, src + off, cur);

        VkCommandBufferBeginInfo bi{};
        bi.sType = VK_STRUCTURE_TYPE_COMMAND_BUFFER_BEGIN_INFO;
        bi.flags = VK_COMMAND_BUFFER_USAGE_ONE_TIME_SUBMIT_BIT;
        VK_CHECK(vkResetCommandBuffer(cmd_buf_, 0));
        VK_CHECK(vkBeginCommandBuffer(cmd_buf_, &bi));
        VkBufferCopy region{0, off, cur};
        vkCmdCopyBuffer(cmd_buf_, stg.buf, dst.buf, 1, &region);
        VK_CHECK(vkEndCommandBuffer(cmd_buf_));

        VK_CHECK(vkResetFences(device_, 1, &fence_));
        VkSubmitInfo si{};
        si.sType = VK_STRUCTURE_TYPE_SUBMIT_INFO;
        si.commandBufferCount = 1;
        si.pCommandBuffers = &cmd_buf_;
        VK_CHECK(vkQueueSubmit(queue_, 1, &si, fence_));
        VK_CHECK(vkWaitForFences(device_, 1, &fence_, VK_TRUE, UINT64_MAX));
        off += cur;
    }

    destroy_buffer(stg);
    return true;
}

bool VkSenseVoiceRuntime::create_compute_pipeline(const uint32_t* spv, size_t spv_bytes, VkDescriptorSetLayout dsl, uint32_t push_size, VkPipelineLayout& layout, VkPipeline& pipe) {
    VkShaderModuleCreateInfo smci{};
    smci.sType = VK_STRUCTURE_TYPE_SHADER_MODULE_CREATE_INFO;
    smci.codeSize = spv_bytes;
    smci.pCode = spv;
    VkShaderModule mod = VK_NULL_HANDLE;
    VK_CHECK(vkCreateShaderModule(device_, &smci, nullptr, &mod));

    VkPushConstantRange pcr{};
    pcr.stageFlags = VK_SHADER_STAGE_COMPUTE_BIT;
    pcr.offset = 0;
    pcr.size = push_size;

    VkPipelineLayoutCreateInfo plci{};
    plci.sType = VK_STRUCTURE_TYPE_PIPELINE_LAYOUT_CREATE_INFO;
    plci.setLayoutCount = 1;
    plci.pSetLayouts = &dsl;
    plci.pushConstantRangeCount = push_size > 0 ? 1 : 0;
    plci.pPushConstantRanges = push_size > 0 ? &pcr : nullptr;
    VK_CHECK(vkCreatePipelineLayout(device_, &plci, nullptr, &layout));

    VkComputePipelineCreateInfo cpci{};
    cpci.sType = VK_STRUCTURE_TYPE_COMPUTE_PIPELINE_CREATE_INFO;
    cpci.stage.sType = VK_STRUCTURE_TYPE_PIPELINE_SHADER_STAGE_CREATE_INFO;
    cpci.stage.stage = VK_SHADER_STAGE_COMPUTE_BIT;
    cpci.stage.module = mod;
    cpci.stage.pName = "main";
    cpci.layout = layout;
    VkResult r = vkCreateComputePipelines(device_, VK_NULL_HANDLE, 1, &cpci, nullptr, &pipe);
    vkDestroyShaderModule(device_, mod, nullptr);
    VK_CHECK(r);
    return true;
}

GpuTier VkSenseVoiceRuntime::probe_gpu_tier(bool allow_int8_dot, bool allow_fp16,
                                            bool force_int8_unaccelerated, std::string* diag_out) {
    VkApplicationInfo ai{};
    ai.sType = VK_STRUCTURE_TYPE_APPLICATION_INFO;
    ai.pApplicationName = "vk_probe_tier";
    ai.apiVersion = VK_API_VERSION_1_1;
    VkInstanceCreateInfo ici{};
    ici.sType = VK_STRUCTURE_TYPE_INSTANCE_CREATE_INFO;
    ici.pApplicationInfo = &ai;
    VkInstance inst = VK_NULL_HANDLE;
    if (vkCreateInstance(&ici, nullptr, &inst) != VK_SUCCESS) return GpuTier::FP32;

    uint32_t dcnt = 0;
    vkEnumeratePhysicalDevices(inst, &dcnt, nullptr);
    if (dcnt == 0) { vkDestroyInstance(inst, nullptr); return GpuTier::FP32; }
    std::vector<VkPhysicalDevice> devs(dcnt);
    vkEnumeratePhysicalDevices(inst, &dcnt, devs.data());
    VkPhysicalDevice pd = devs[0];

    uint32_t ext_cnt = 0;
    vkEnumerateDeviceExtensionProperties(pd, nullptr, &ext_cnt, nullptr);
    std::vector<VkExtensionProperties> exts(ext_cnt);
    vkEnumerateDeviceExtensionProperties(pd, nullptr, &ext_cnt, exts.data());
    auto has_ext = [&](const char* name) {
        for (const auto& e : exts) if (strcmp(e.extensionName, name) == 0) return true;
        return false;
    };

    auto pfn_feats2 = reinterpret_cast<PFN_vkGetPhysicalDeviceFeatures2>(
        vkGetInstanceProcAddr(inst, "vkGetPhysicalDeviceFeatures2"));
    if (!pfn_feats2) pfn_feats2 = reinterpret_cast<PFN_vkGetPhysicalDeviceFeatures2>(
        vkGetInstanceProcAddr(inst, "vkGetPhysicalDeviceFeatures2KHR"));
    auto pfn_props2 = reinterpret_cast<PFN_vkGetPhysicalDeviceProperties2>(
        vkGetInstanceProcAddr(inst, "vkGetPhysicalDeviceProperties2"));
    if (!pfn_props2) pfn_props2 = reinterpret_cast<PFN_vkGetPhysicalDeviceProperties2>(
        vkGetInstanceProcAddr(inst, "vkGetPhysicalDeviceProperties2KHR"));

    bool has_dot_ext = has_ext(VK_KHR_SHADER_INTEGER_DOT_PRODUCT_EXTENSION_NAME);
    bool dot_feat_ok = false;
    bool dot_accel = false;
    if (allow_int8_dot && has_dot_ext && pfn_feats2 && pfn_props2) {
        VkPhysicalDeviceShaderIntegerDotProductFeatures df{};
        df.sType = VK_STRUCTURE_TYPE_PHYSICAL_DEVICE_SHADER_INTEGER_DOT_PRODUCT_FEATURES;
        VkPhysicalDeviceFeatures2 f2{};
        f2.sType = VK_STRUCTURE_TYPE_PHYSICAL_DEVICE_FEATURES_2;
        f2.pNext = &df;
        pfn_feats2(pd, &f2);
        dot_feat_ok = (df.shaderIntegerDotProduct == VK_TRUE);

        VkPhysicalDeviceShaderIntegerDotProductProperties dp{};
        dp.sType = VK_STRUCTURE_TYPE_PHYSICAL_DEVICE_SHADER_INTEGER_DOT_PRODUCT_PROPERTIES;
        VkPhysicalDeviceProperties2 p2{};
        p2.sType = VK_STRUCTURE_TYPE_PHYSICAL_DEVICE_PROPERTIES_2;
        p2.pNext = &dp;
        pfn_props2(pd, &p2);
        dot_accel = (dp.integerDotProduct4x8BitPackedSignedAccelerated == VK_TRUE);
    }

    bool has_f16_ext = has_ext(VK_KHR_SHADER_FLOAT16_INT8_EXTENSION_NAME);
    bool f16_ok = false;
    if (allow_fp16 && has_f16_ext && pfn_feats2) {
        VkPhysicalDeviceShaderFloat16Int8Features ff{};
        ff.sType = VK_STRUCTURE_TYPE_PHYSICAL_DEVICE_SHADER_FLOAT16_INT8_FEATURES;
        VkPhysicalDeviceFeatures2 f2{};
        f2.sType = VK_STRUCTURE_TYPE_PHYSICAL_DEVICE_FEATURES_2;
        f2.pNext = &ff;
        pfn_feats2(pd, &f2);
        f16_ok = (ff.shaderFloat16 == VK_TRUE);
    }

    vkDestroyInstance(inst, nullptr);

    if (allow_int8_dot && dot_feat_ok && (dot_accel || force_int8_unaccelerated)) {
        if (diag_out) *diag_out = dot_accel ? "Vulkan INT8-Dot" : "Vulkan INT8-Dot(软件模拟)";
        return GpuTier::INT8_DOT;
    }
    if (allow_fp16 && f16_ok) {
        if (diag_out) {
            if (has_dot_ext && !dot_accel) *diag_out = "Vulkan FP16 (INT8非硬件加速)";
            else *diag_out = "Vulkan FP16 (无INT8扩展)";
        }
        return GpuTier::FP16;
    }
    if (diag_out) *diag_out = "Vulkan FP32";
    return GpuTier::FP32;
}

bool VkSenseVoiceRuntime::init(const SenseVoiceModel& model, uint32_t initial_max_T, GpuTier tier,
                               bool pure_device_local_weights, bool low_priority) {
    pure_dev_local_ = pure_device_local_weights;
    low_priority_ = low_priority;
    hw_low_priority_ = false;
    active_tier_ = tier;
    embed_off_ = model.embed_off;
    encoders_ = model.encoders;
    after_norm_ = model.after_norm;
    tp_encoders_ = model.tp_encoders;
    tp_norm_ = model.tp_norm;
    ctc_lo_ = model.ctc_lo;

    VkApplicationInfo ai{};
    ai.sType = VK_STRUCTURE_TYPE_APPLICATION_INFO;
    ai.pApplicationName = "vk_onnx_sensevoice";
    ai.apiVersion = VK_API_VERSION_1_1;

    VkInstanceCreateInfo ici{};
    ici.sType = VK_STRUCTURE_TYPE_INSTANCE_CREATE_INFO;
    ici.pApplicationInfo = &ai;
    VK_CHECK(vkCreateInstance(&ici, nullptr, &instance_));

    uint32_t dcnt = 0;
    vkEnumeratePhysicalDevices(instance_, &dcnt, nullptr);
    if (dcnt == 0) { fprintf(stderr, "No Vulkan devices found\n"); return false; }
    std::vector<VkPhysicalDevice> devs(dcnt);
    vkEnumeratePhysicalDevices(instance_, &dcnt, devs.data());
    phys_dev_ = devs[0];

    VkPhysicalDeviceProperties props{};
    vkGetPhysicalDeviceProperties(phys_dev_, &props);
    strncpy(device_name_, props.deviceName, sizeof(device_name_) - 1);
    timestamp_period_ns_ = props.limits.timestampPeriod;

    std::vector<const char*> enabled_exts;
    VkPhysicalDeviceShaderFloat16Int8Features f16_feat{};
    f16_feat.sType = VK_STRUCTURE_TYPE_PHYSICAL_DEVICE_SHADER_FLOAT16_INT8_FEATURES;
    VkPhysicalDeviceShaderIntegerDotProductFeatures dot_feat{};
    dot_feat.sType = VK_STRUCTURE_TYPE_PHYSICAL_DEVICE_SHADER_INTEGER_DOT_PRODUCT_FEATURES;
    void* device_pnext = nullptr;

    if (active_tier_ == GpuTier::INT8_DOT) {
        enabled_exts.push_back(VK_KHR_SHADER_INTEGER_DOT_PRODUCT_EXTENSION_NAME);
        dot_feat.shaderIntegerDotProduct = VK_TRUE;
        device_pnext = &dot_feat;
        tier_label_ = "Vulkan INT8-Dot";
    } else if (active_tier_ == GpuTier::FP16) {
        enabled_exts.push_back(VK_KHR_SHADER_FLOAT16_INT8_EXTENSION_NAME);
        f16_feat.shaderFloat16 = VK_TRUE;
        f16_feat.shaderInt8 = VK_FALSE;
        device_pnext = &f16_feat;
        tier_label_ = "Vulkan FP16";
    } else {
        tier_label_ = "Vulkan FP32";
    }

    uint32_t qcnt = 0;
    vkGetPhysicalDeviceQueueFamilyProperties(phys_dev_, &qcnt, nullptr);
    std::vector<VkQueueFamilyProperties> qprops(qcnt);
    vkGetPhysicalDeviceQueueFamilyProperties(phys_dev_, &qcnt, qprops.data());
    queue_family_ = UINT32_MAX;
    for (uint32_t i = 0; i < qcnt; i++) {
        if (qprops[i].queueFlags & VK_QUEUE_COMPUTE_BIT) { queue_family_ = i; break; }
    }
    if (queue_family_ == UINT32_MAX) { fprintf(stderr, "No compute queue\n"); return false; }

    float prio = low_priority_ ? 0.0f : 1.0f;
    VkDeviceQueueCreateInfo qci{};
    qci.sType = VK_STRUCTURE_TYPE_DEVICE_QUEUE_CREATE_INFO;
    qci.queueFamilyIndex = queue_family_;
    qci.queueCount = 1;
    qci.pQueuePriorities = &prio;

    VkDeviceQueueGlobalPriorityCreateInfoEXT gpci{};
    size_t base_ext_cnt = enabled_exts.size();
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
            enabled_exts.push_back(gp_ext);
            gpci.sType = VK_STRUCTURE_TYPE_DEVICE_QUEUE_GLOBAL_PRIORITY_CREATE_INFO_EXT;
            gpci.globalPriority = VK_QUEUE_GLOBAL_PRIORITY_LOW_EXT;
            qci.pNext = &gpci;
        }
    }

    VkDeviceCreateInfo dci{};
    dci.sType = VK_STRUCTURE_TYPE_DEVICE_CREATE_INFO;
    dci.pNext = device_pnext;
    dci.queueCreateInfoCount = 1;
    dci.pQueueCreateInfos = &qci;
    dci.enabledExtensionCount = static_cast<uint32_t>(enabled_exts.size());
    dci.ppEnabledExtensionNames = enabled_exts.empty() ? nullptr : enabled_exts.data();
    VkResult dev_res = vkCreateDevice(phys_dev_, &dci, nullptr, &device_);
    if (dev_res != VK_SUCCESS && qci.pNext != nullptr) {
        qci.pNext = nullptr;
        enabled_exts.resize(base_ext_cnt);
        dci.enabledExtensionCount = static_cast<uint32_t>(enabled_exts.size());
        dci.ppEnabledExtensionNames = enabled_exts.empty() ? nullptr : enabled_exts.data();
        VK_CHECK(vkCreateDevice(phys_dev_, &dci, nullptr, &device_));
    } else {
        VK_CHECK(dev_res);
        hw_low_priority_ = (qci.pNext != nullptr);
    }
    if (low_priority_) {
        tier_label_ += hw_low_priority_ ? " (防卡顿·低优)" : " (防卡顿·小块)";
    }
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

    dsl_2buf_ = create_dsl(device_, 2);
    dsl_3buf_ = create_dsl(device_, 3);
    dsl_6buf_ = create_dsl(device_, 6);
    dsl_7buf_ = create_dsl(device_, 7);

    if (!create_compute_pipeline(spv_embed_pe, sizeof(spv_embed_pe), dsl_3buf_, sizeof(EmbedPC), pl_embed_, pipe_embed_)) return false;
    if (!create_compute_pipeline(spv_layernorm, sizeof(spv_layernorm), dsl_3buf_, sizeof(LayerNormPC), pl_ln_, pipe_ln_)) return false;
    if (active_tier_ == GpuTier::INT8_DOT) {
        if (!create_compute_pipeline(spv_quantize_row, sizeof(spv_quantize_row), dsl_3buf_, sizeof(QuantRowPC), pl_quant_, pipe_quant_)) return false;
        if (!create_compute_pipeline(spv_qlinear_int8, sizeof(spv_qlinear_int8), dsl_7buf_, sizeof(QLinearPC), pl_qlinear_, pipe_qlinear_)) return false;
    } else if (active_tier_ == GpuTier::FP16) {
        if (!create_compute_pipeline(spv_qlinear_fp16, sizeof(spv_qlinear_fp16), dsl_6buf_, sizeof(QLinearPC), pl_qlinear_, pipe_qlinear_)) return false;
    } else {
        if (!create_compute_pipeline(spv_qlinear, sizeof(spv_qlinear), dsl_6buf_, sizeof(QLinearPC), pl_qlinear_, pipe_qlinear_)) return false;
    }
    if (!create_compute_pipeline(spv_mha_qk, sizeof(spv_mha_qk), dsl_2buf_, sizeof(MhaQkPC), pl_mha_qk_, pipe_mha_qk_)) return false;
    if (!create_compute_pipeline(spv_mha_softmax, sizeof(spv_mha_softmax), dsl_2buf_, sizeof(MhaQkPC), pl_mha_sm_, pipe_mha_sm_)) return false;
    if (!create_compute_pipeline(spv_mha_pv, sizeof(spv_mha_pv), dsl_3buf_, sizeof(MhaPvPC), pl_mha_pv_, pipe_mha_pv_)) return false;
    if (!create_compute_pipeline(spv_fsmn_conv, sizeof(spv_fsmn_conv), dsl_3buf_, sizeof(FsmnPC), pl_fsmn_, pipe_fsmn_)) return false;

    // Upload weights once
    VkDeviceSize w_bytes = model.w_packed.size() * sizeof(uint32_t);
    VkDeviceSize p_bytes = model.params.size() * sizeof(float);
    if (pure_device_local_weights) {
        if (!create_buffer(w_bytes, VK_BUFFER_USAGE_STORAGE_BUFFER_BIT | VK_BUFFER_USAGE_TRANSFER_DST_BIT,
                           VK_MEMORY_PROPERTY_DEVICE_LOCAL_BIT, VK_MEMORY_PROPERTY_DEVICE_LOCAL_BIT,
                           VK_MEMORY_PROPERTY_HOST_VISIBLE_BIT, buf_w_)) return false;
        if (!create_buffer(p_bytes, VK_BUFFER_USAGE_STORAGE_BUFFER_BIT | VK_BUFFER_USAGE_TRANSFER_DST_BIT,
                           VK_MEMORY_PROPERTY_DEVICE_LOCAL_BIT, VK_MEMORY_PROPERTY_DEVICE_LOCAL_BIT,
                           VK_MEMORY_PROPERTY_HOST_VISIBLE_BIT, buf_params_)) return false;
        if (!upload_to_device_local(model.w_packed.data(), w_bytes, buf_w_)) return false;
        if (!upload_to_device_local(model.params.data(), p_bytes, buf_params_)) return false;
    } else {
        if (!create_buffer(w_bytes, VK_BUFFER_USAGE_STORAGE_BUFFER_BIT,
                           VK_MEMORY_PROPERTY_DEVICE_LOCAL_BIT | VK_MEMORY_PROPERTY_HOST_VISIBLE_BIT,
                           VK_MEMORY_PROPERTY_HOST_CACHED_BIT, VK_MEMORY_PROPERTY_HOST_COHERENT_BIT, buf_w_)) return false;
        if (!create_buffer(p_bytes, VK_BUFFER_USAGE_STORAGE_BUFFER_BIT,
                           VK_MEMORY_PROPERTY_DEVICE_LOCAL_BIT | VK_MEMORY_PROPERTY_HOST_VISIBLE_BIT,
                           VK_MEMORY_PROPERTY_HOST_CACHED_BIT, VK_MEMORY_PROPERTY_HOST_COHERENT_BIT, buf_params_)) return false;
        memcpy(buf_w_.mapped, model.w_packed.data(), w_bytes);
        memcpy(buf_params_.mapped, model.params.data(), p_bytes);
        if (!buf_w_.coherent) {
            VkMappedMemoryRange rng{VK_STRUCTURE_TYPE_MAPPED_MEMORY_RANGE, nullptr, buf_w_.mem, 0, VK_WHOLE_SIZE};
            vkFlushMappedMemoryRanges(device_, 1, &rng);
        }
        if (!buf_params_.coherent) {
            VkMappedMemoryRange rng{VK_STRUCTURE_TYPE_MAPPED_MEMORY_RANGE, nullptr, buf_params_.mem, 0, VK_WHOLE_SIZE};
            vkFlushMappedMemoryRanges(device_, 1, &rng);
        }
    }

    // Descriptor pool + static descriptor sets
    VkDescriptorPoolSize dps{VK_DESCRIPTOR_TYPE_STORAGE_BUFFER, 96};
    VkDescriptorPoolCreateInfo dpci{};
    dpci.sType = VK_STRUCTURE_TYPE_DESCRIPTOR_POOL_CREATE_INFO;
    dpci.maxSets = 20;
    dpci.poolSizeCount = 1;
    dpci.pPoolSizes = &dps;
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

    VkDescriptorSetLayout ql_dsl = (active_tier_ == GpuTier::INT8_DOT) ? dsl_7buf_ : dsl_6buf_;
    ds_embed_ = alloc_ds(dsl_3buf_);
    ds_ln1_ = alloc_ds(dsl_3buf_);
    ds_ln2_ = alloc_ds(dsl_3buf_);
    ds_after_norm_ = alloc_ds(dsl_3buf_);
    if (active_tier_ == GpuTier::INT8_DOT) {
        ds_quant_h_ = alloc_ds(dsl_3buf_);
        ds_quant_ctx_ = alloc_ds(dsl_3buf_);
        ds_quant_ff1_ = alloc_ds(dsl_3buf_);
    }
    ds_qkv_ = alloc_ds(ql_dsl);
    ds_mha_qk_ = alloc_ds(dsl_2buf_);
    ds_mha_pv_ = alloc_ds(dsl_3buf_);
    ds_fsmn_ = alloc_ds(dsl_3buf_);
    ds_out_ = alloc_ds(ql_dsl);
    ds_ff1_ = alloc_ds(ql_dsl);
    ds_ff2_ = alloc_ds(ql_dsl);
    ds_ctc_ = alloc_ds(ql_dsl);

    return ensure_activation_capacity(std::max<uint32_t>(initial_max_T, 128u));
}

bool VkSenseVoiceRuntime::ensure_activation_capacity(uint32_t need_T) {
    if (need_T <= max_T_) return true;
    if (max_T_ > 0) {
        vkDeviceWaitIdle(device_);
        destroy_buffer(buf_xin_);
        destroy_buffer(buf_x_);
        destroy_buffer(buf_x2_);
        destroy_buffer(buf_h_);
        destroy_buffer(buf_qkv_);
        destroy_buffer(buf_scores_);
        destroy_buffer(buf_ctx_);
        destroy_buffer(buf_fsmn_);
        destroy_buffer(buf_ff1_);
        destroy_buffer(buf_logits_);
        destroy_buffer(buf_aq_);
        destroy_buffer(buf_astats_);
    }

    uint32_t cap = std::max<uint32_t>(need_T, 256u);
    VkMemoryPropertyFlags host_req = VK_MEMORY_PROPERTY_HOST_VISIBLE_BIT | VK_MEMORY_PROPERTY_HOST_COHERENT_BIT;
    VkMemoryPropertyFlags host_pref = VK_MEMORY_PROPERTY_DEVICE_LOCAL_BIT | VK_MEMORY_PROPERTY_HOST_CACHED_BIT;
    VkMemoryPropertyFlags dev_req = VK_MEMORY_PROPERTY_DEVICE_LOCAL_BIT;
    VkMemoryPropertyFlags dev_avoid = pure_dev_local_ ? VK_MEMORY_PROPERTY_HOST_VISIBLE_BIT : 0;

    if (!create_buffer(VkDeviceSize(cap) * 560 * 4, VK_BUFFER_USAGE_STORAGE_BUFFER_BIT, host_req, host_pref, 0, buf_xin_)) return false;
    if (!create_buffer(VkDeviceSize(cap) * 560 * 4, VK_BUFFER_USAGE_STORAGE_BUFFER_BIT | VK_BUFFER_USAGE_TRANSFER_DST_BIT, dev_req, dev_req, dev_avoid, buf_x_)) return false;
    if (!create_buffer(VkDeviceSize(cap) * 560 * 4, VK_BUFFER_USAGE_STORAGE_BUFFER_BIT | VK_BUFFER_USAGE_TRANSFER_SRC_BIT, dev_req, dev_req, dev_avoid, buf_x2_)) return false;
    if (!create_buffer(VkDeviceSize(cap) * 560 * 4, VK_BUFFER_USAGE_STORAGE_BUFFER_BIT, dev_req, dev_req, dev_avoid, buf_h_)) return false;
    if (!create_buffer(VkDeviceSize(cap) * 1536 * 4, VK_BUFFER_USAGE_STORAGE_BUFFER_BIT, dev_req, dev_req, dev_avoid, buf_qkv_)) return false;
    if (!create_buffer(VkDeviceSize(4) * cap * cap * 4, VK_BUFFER_USAGE_STORAGE_BUFFER_BIT, dev_req, dev_req, dev_avoid, buf_scores_)) return false;
    if (!create_buffer(VkDeviceSize(cap) * 512 * 4, VK_BUFFER_USAGE_STORAGE_BUFFER_BIT, dev_req, dev_req, dev_avoid, buf_ctx_)) return false;
    if (!create_buffer(VkDeviceSize(cap) * 512 * 4, VK_BUFFER_USAGE_STORAGE_BUFFER_BIT, dev_req, dev_req, dev_avoid, buf_fsmn_)) return false;
    if (!create_buffer(VkDeviceSize(cap) * 2048 * 4, VK_BUFFER_USAGE_STORAGE_BUFFER_BIT, dev_req, dev_req, dev_avoid, buf_ff1_)) return false;
    if (!create_buffer(VkDeviceSize(cap) * ctc_lo_.N * 4, VK_BUFFER_USAGE_STORAGE_BUFFER_BIT, host_req, host_pref, 0, buf_logits_)) return false;

    if (active_tier_ == GpuTier::INT8_DOT) {
        if (!create_buffer(VkDeviceSize(cap) * 2048, VK_BUFFER_USAGE_STORAGE_BUFFER_BIT, dev_req, dev_req, dev_avoid, buf_aq_)) return false;
        if (!create_buffer(VkDeviceSize(cap) * 16, VK_BUFFER_USAGE_STORAGE_BUFFER_BIT, dev_req, dev_req, dev_avoid, buf_astats_)) return false;
    }

    bind_ds(device_, ds_embed_, {buf_xin_.buf, buf_params_.buf, buf_x_.buf});
    bind_ds(device_, ds_ln1_, {buf_x_.buf, buf_params_.buf, buf_h_.buf});
    bind_ds(device_, ds_ln2_, {buf_x2_.buf, buf_params_.buf, buf_h_.buf});
    bind_ds(device_, ds_after_norm_, {buf_x_.buf, buf_params_.buf, buf_x2_.buf});
    bind_ds(device_, ds_mha_qk_, {buf_qkv_.buf, buf_scores_.buf});
    bind_ds(device_, ds_mha_pv_, {buf_scores_.buf, buf_qkv_.buf, buf_ctx_.buf});
    bind_ds(device_, ds_fsmn_, {buf_qkv_.buf, buf_params_.buf, buf_fsmn_.buf});

    if (active_tier_ == GpuTier::INT8_DOT) {
        bind_ds(device_, ds_quant_h_, {buf_h_.buf, buf_aq_.buf, buf_astats_.buf});
        bind_ds(device_, ds_quant_ctx_, {buf_ctx_.buf, buf_aq_.buf, buf_astats_.buf});
        bind_ds(device_, ds_quant_ff1_, {buf_ff1_.buf, buf_aq_.buf, buf_astats_.buf});

        bind_ds(device_, ds_qkv_, {buf_aq_.buf, buf_w_.buf, buf_params_.buf, buf_fsmn_.buf, buf_x_.buf, buf_qkv_.buf, buf_astats_.buf});
        bind_ds(device_, ds_out_, {buf_aq_.buf, buf_w_.buf, buf_params_.buf, buf_fsmn_.buf, buf_x_.buf, buf_x2_.buf, buf_astats_.buf});
        bind_ds(device_, ds_ff1_, {buf_aq_.buf, buf_w_.buf, buf_params_.buf, buf_fsmn_.buf, buf_x_.buf, buf_ff1_.buf, buf_astats_.buf});
        bind_ds(device_, ds_ff2_, {buf_aq_.buf, buf_w_.buf, buf_params_.buf, buf_x2_.buf, buf_x_.buf, buf_x_.buf, buf_astats_.buf});
        bind_ds(device_, ds_ctc_, {buf_aq_.buf, buf_w_.buf, buf_params_.buf, buf_fsmn_.buf, buf_x_.buf, buf_logits_.buf, buf_astats_.buf});
    } else {
        bind_ds(device_, ds_qkv_, {buf_h_.buf, buf_w_.buf, buf_params_.buf, buf_fsmn_.buf, buf_x_.buf, buf_qkv_.buf});
        bind_ds(device_, ds_out_, {buf_ctx_.buf, buf_w_.buf, buf_params_.buf, buf_fsmn_.buf, buf_x_.buf, buf_x2_.buf});
        bind_ds(device_, ds_ff1_, {buf_h_.buf, buf_w_.buf, buf_params_.buf, buf_fsmn_.buf, buf_x_.buf, buf_ff1_.buf});
        bind_ds(device_, ds_ff2_, {buf_ff1_.buf, buf_w_.buf, buf_params_.buf, buf_x2_.buf, buf_x_.buf, buf_x_.buf});
        bind_ds(device_, ds_ctc_, {buf_h_.buf, buf_w_.buf, buf_params_.buf, buf_fsmn_.buf, buf_x_.buf, buf_logits_.buf});
    }

    max_T_ = cap;
    cached_cmd_T_ = 0;
    return true;
}

void VkSenseVoiceRuntime::record_barrier(VkCommandBuffer cmd) {
    VkMemoryBarrier bar{};
    bar.sType = VK_STRUCTURE_TYPE_MEMORY_BARRIER;
    bar.srcAccessMask = VK_ACCESS_SHADER_WRITE_BIT;
    bar.dstAccessMask = VK_ACCESS_SHADER_READ_BIT;
    vkCmdPipelineBarrier(cmd, VK_PIPELINE_STAGE_COMPUTE_SHADER_BIT, VK_PIPELINE_STAGE_COMPUTE_SHADER_BIT,
                         0, 1, &bar, 0, nullptr, 0, nullptr);
}

void VkSenseVoiceRuntime::record_layernorm(VkCommandBuffer cmd, VkDescriptorSet ds, uint32_t T, const LayerNormDesc& ln) {
    vkCmdBindPipeline(cmd, VK_PIPELINE_BIND_POINT_COMPUTE, pipe_ln_);
    vkCmdBindDescriptorSets(cmd, VK_PIPELINE_BIND_POINT_COMPUTE, pl_ln_, 0, 1, &ds, 0, nullptr);
    LayerNormPC pc{T, ln.D, ln.gamma_off, ln.beta_off, ln.eps};
    vkCmdPushConstants(cmd, pl_ln_, VK_SHADER_STAGE_COMPUTE_BIT, 0, sizeof(pc), &pc);
    vkCmdDispatch(cmd, T, 1, 1);
}

void VkSenseVoiceRuntime::record_qlinear(VkCommandBuffer cmd, VkDescriptorSet quant_ds, VkDescriptorSet ds, uint32_t M, const QLinearDesc& ql, uint32_t flags) {
    if (active_tier_ == GpuTier::INT8_DOT) {
        vkCmdBindPipeline(cmd, VK_PIPELINE_BIND_POINT_COMPUTE, pipe_quant_);
        vkCmdBindDescriptorSets(cmd, VK_PIPELINE_BIND_POINT_COMPUTE, pl_quant_, 0, 1, &quant_ds, 0, nullptr);
        QuantRowPC qpc{M, ql.K};
        vkCmdPushConstants(cmd, pl_quant_, VK_SHADER_STAGE_COMPUTE_BIT, 0, sizeof(qpc), &qpc);
        vkCmdDispatch(cmd, M, 1, 1);
        record_barrier(cmd);
    }

    vkCmdBindPipeline(cmd, VK_PIPELINE_BIND_POINT_COMPUTE, pipe_qlinear_);
    vkCmdBindDescriptorSets(cmd, VK_PIPELINE_BIND_POINT_COMPUTE, pl_qlinear_, 0, 1, &ds, 0, nullptr);
    float p0 = (active_tier_ == GpuTier::INT8_DOT) ? ql.w_scale : ql.scale255;
    float p1 = (active_tier_ == GpuTier::INT8_DOT) ? ql.w_zp_shift : ql.zp_norm;
    QLinearPC pc{M, ql.K, ql.N, ql.N4, ql.w_off, ql.bias_off, p0, p1, flags, ql.col_sum_off};
    vkCmdPushConstants(cmd, pl_qlinear_, VK_SHADER_STAGE_COMPUTE_BIT, 0, sizeof(pc), &pc);
    uint32_t gx = (ql.N + 63u) / 64u;
    uint32_t gy = (M + 31u) / 32u;
    vkCmdDispatch(cmd, gx, gy, 1);
}

bool VkSenseVoiceRuntime::run(const float* x_in, uint32_t T_raw, uint32_t lang_id, uint32_t text_norm_id,
                              std::vector<float>& logits_out, bool profile, ProfileBreakdown* prof) {
    uint32_t T = T_raw + 4;
    if (!ensure_activation_capacity(T)) {
        fprintf(stderr, "Failed to resize activation buffers for T=%u\n", T);
        return false;
    }

    // Copy input features to host-visible buffer
    memcpy(buf_xin_.mapped, x_in, size_t(T_raw) * 560 * sizeof(float));

    // Record chunked command buffers (5 chunks of 14 layers -> avoids Android KGSL 2s per-submit watchdog!)
    uint32_t ts_idx = 0;
    struct TsSpan { uint32_t start, end; int kind; };
    static std::vector<TsSpan> spans;

    if (cached_cmd_T_ != T || cached_cmd_lang_ != lang_id || cached_cmd_tn_ != text_norm_id || cached_cmd_profile_ != profile) {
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
                vkCmdWriteTimestamp(cmd, VK_PIPELINE_STAGE_COMPUTE_SHADER_BIT, query_pool_, s);
            }
            fn();
            if (profile) {
                uint32_t e = ts_idx++;
                vkCmdWriteTimestamp(cmd, VK_PIPELINE_STAGE_COMPUTE_SHADER_BIT, query_pool_, e);
                spans.push_back({s, e, kind});
            }
        };

        // 0. Embed + Sinusoidal PE
        mark(0, [&]() {
            vkCmdBindPipeline(cmd, VK_PIPELINE_BIND_POINT_COMPUTE, pipe_embed_);
            vkCmdBindDescriptorSets(cmd, VK_PIPELINE_BIND_POINT_COMPUTE, pl_embed_, 0, 1, &ds_embed_, 0, nullptr);
            EmbedPC epc{T_raw, T, lang_id, text_norm_id, embed_off_};
            vkCmdPushConstants(cmd, pl_embed_, VK_SHADER_STAGE_COMPUTE_BIT, 0, sizeof(epc), &epc);
            vkCmdDispatch(cmd, (560u + 63u) / 64u, T, 1);
            record_barrier(cmd);
        });

        int global_layer = 0;
        int layers_per_chunk = low_priority_ ? 4 : 14;
        int max_chunks = static_cast<int>(chunk_cmds_.size());
        auto record_sanm_layers = [&](const std::vector<SanmLayerDesc>& layers) -> bool {
            for (const auto& L : layers) {
                if (global_layer > 0 && (global_layer % layers_per_chunk == 0) && cur_chunk + 1 < max_chunks) {
                    if (!next_chunk()) return false;
                }
                // norm1: buf_x -> buf_h
                mark(1, [&]() {
                    record_layernorm(cmd, ds_ln1_, T, L.norm1);
                    record_barrier(cmd);
                });
                // qkv: buf_h -> buf_qkv
                mark(2, [&]() {
                    record_qlinear(cmd, ds_quant_h_, ds_qkv_, T, L.qkv, 0);
                    record_barrier(cmd);
                });
                // mha_qk (2D tiled GEMM) + mha_softmax: buf_qkv -> buf_scores
                mark(3, [&]() {
                    vkCmdBindPipeline(cmd, VK_PIPELINE_BIND_POINT_COMPUTE, pipe_mha_qk_);
                    vkCmdBindDescriptorSets(cmd, VK_PIPELINE_BIND_POINT_COMPUTE, pl_mha_qk_, 0, 1, &ds_mha_qk_, 0, nullptr);
                    MhaQkPC mpc{T, 0.0883883461356163f};
                    vkCmdPushConstants(cmd, pl_mha_qk_, VK_SHADER_STAGE_COMPUTE_BIT, 0, sizeof(mpc), &mpc);
                    uint32_t gt = (T + 31u) / 32u;
                    vkCmdDispatch(cmd, gt, gt, 4);
                    record_barrier(cmd);

                    vkCmdBindPipeline(cmd, VK_PIPELINE_BIND_POINT_COMPUTE, pipe_mha_sm_);
                    vkCmdBindDescriptorSets(cmd, VK_PIPELINE_BIND_POINT_COMPUTE, pl_mha_sm_, 0, 1, &ds_mha_qk_, 0, nullptr);
                    vkCmdPushConstants(cmd, pl_mha_sm_, VK_SHADER_STAGE_COMPUTE_BIT, 0, sizeof(mpc), &mpc);
                    vkCmdDispatch(cmd, T, 4, 1);
                    record_barrier(cmd);
                });
                // mha_pv: (buf_scores, buf_qkv) -> buf_ctx (16 query rows per WG!)
                mark(4, [&]() {
                    vkCmdBindPipeline(cmd, VK_PIPELINE_BIND_POINT_COMPUTE, pipe_mha_pv_);
                    vkCmdBindDescriptorSets(cmd, VK_PIPELINE_BIND_POINT_COMPUTE, pl_mha_pv_, 0, 1, &ds_mha_pv_, 0, nullptr);
                    MhaPvPC pvc{T};
                    vkCmdPushConstants(cmd, pl_mha_pv_, VK_SHADER_STAGE_COMPUTE_BIT, 0, sizeof(pvc), &pvc);
                    vkCmdDispatch(cmd, 4, (T + 15u) / 16u, 1);
                });
                // fsmn_conv: (buf_qkv, buf_params) -> buf_fsmn (vectorized vec4!)
                mark(5, [&]() {
                    vkCmdBindPipeline(cmd, VK_PIPELINE_BIND_POINT_COMPUTE, pipe_fsmn_);
                    vkCmdBindDescriptorSets(cmd, VK_PIPELINE_BIND_POINT_COMPUTE, pl_fsmn_, 0, 1, &ds_fsmn_, 0, nullptr);
                    FsmnPC fpc{T, L.fsmn_w_off / 4u};
                    vkCmdPushConstants(cmd, pl_fsmn_, VK_SHADER_STAGE_COMPUTE_BIT, 0, sizeof(fpc), &fpc);
                    vkCmdDispatch(cmd, 128u / 32u, (T + 3u) / 4u, 1);
                    record_barrier(cmd);
                });
                // linear_out + fsmn (+ x residual if layer > 0) -> buf_x2
                mark(6, [&]() {
                    uint32_t out_flags = L.has_attn_residual ? (2u | 4u) : 2u;
                    record_qlinear(cmd, ds_quant_ctx_, ds_out_, T, L.out, out_flags);
                    record_barrier(cmd);
                });
                // norm2: buf_x2 -> buf_h
                mark(1, [&]() {
                    record_layernorm(cmd, ds_ln2_, T, L.norm2);
                    record_barrier(cmd);
                });
                // ff1 + ReLU: buf_h -> buf_ff1
                mark(7, [&]() {
                    record_qlinear(cmd, ds_quant_h_, ds_ff1_, T, L.ff1, 1u);
                    record_barrier(cmd);
                });
                // ff2 + residual buf_x2 -> buf_x
                mark(8, [&]() {
                    record_qlinear(cmd, ds_quant_ff1_, ds_ff2_, T, L.ff2, 2u);
                    record_barrier(cmd);
                });
                global_layer++;
            }
            return true;
        };

        // 1. 50 encoder layers
        if (!record_sanm_layers(encoders_)) return false;

        // 2. after_norm: buf_x -> buf_x2, then copy buf_x2 -> buf_x
        mark(1, [&]() {
            record_layernorm(cmd, ds_after_norm_, T, after_norm_);
            VkMemoryBarrier b1{VK_STRUCTURE_TYPE_MEMORY_BARRIER, nullptr, VK_ACCESS_SHADER_WRITE_BIT, VK_ACCESS_TRANSFER_READ_BIT};
            vkCmdPipelineBarrier(cmd, VK_PIPELINE_STAGE_COMPUTE_SHADER_BIT, VK_PIPELINE_STAGE_TRANSFER_BIT,
                                 0, 1, &b1, 0, nullptr, 0, nullptr);
            VkBufferCopy region{0, 0, VkDeviceSize(T) * 512 * sizeof(float)};
            vkCmdCopyBuffer(cmd, buf_x2_.buf, buf_x_.buf, 1, &region);
            VkMemoryBarrier b2{VK_STRUCTURE_TYPE_MEMORY_BARRIER, nullptr, VK_ACCESS_TRANSFER_WRITE_BIT, VK_ACCESS_SHADER_READ_BIT};
            vkCmdPipelineBarrier(cmd, VK_PIPELINE_STAGE_TRANSFER_BIT, VK_PIPELINE_STAGE_COMPUTE_SHADER_BIT,
                                 0, 1, &b2, 0, nullptr, 0, nullptr);
        });

        // 3. 20 tp_encoder layers
        if (!record_sanm_layers(tp_encoders_)) return false;

        if (low_priority_ && cur_chunk + 1 < max_chunks) {
            if (!next_chunk()) return false;
        }

        // 4. tp_norm: buf_x -> buf_h
        mark(1, [&]() {
            record_layernorm(cmd, ds_ln1_, T, tp_norm_);
            record_barrier(cmd);
        });

        // 5. ctc_lo: buf_h -> buf_logits
        mark(9, [&]() {
            record_qlinear(cmd, ds_quant_h_, ds_ctc_, T, ctc_lo_, 0u);
        });

        if (profile) {
            vkCmdWriteTimestamp(cmd, VK_PIPELINE_STAGE_BOTTOM_OF_PIPE_BIT, query_pool_, ts_idx++);
        }

        VK_CHECK(vkEndCommandBuffer(cmd));
        num_recorded_chunks_ = cur_chunk + 1;
        cached_cmd_T_ = T;
        cached_cmd_lang_ = lang_id;
        cached_cmd_tn_ = text_norm_id;
        cached_cmd_profile_ = profile;
    }

    if (low_priority_ && num_recorded_chunks_ > 1) {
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

    size_t out_n = size_t(T) * ctc_lo_.N;
    logits_out.resize(out_n);
    memcpy(logits_out.data(), buf_logits_.mapped, out_n * sizeof(float));

    if (profile && prof) {
        *prof = {};
        uint32_t total_q = 2 + static_cast<uint32_t>(spans.size()) * 2;
        std::vector<uint64_t> ts(total_q, 0);
        vkGetQueryPoolResults(device_, query_pool_, 0, total_q, total_q * sizeof(uint64_t), ts.data(), sizeof(uint64_t), VK_QUERY_RESULT_64_BIT | VK_QUERY_RESULT_WAIT_BIT);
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

void VkSenseVoiceRuntime::destroy() {
    if (device_ != VK_NULL_HANDLE) {
        vkDeviceWaitIdle(device_);
        destroy_buffer(buf_w_);
        destroy_buffer(buf_params_);
        destroy_buffer(buf_xin_);
        destroy_buffer(buf_x_);
        destroy_buffer(buf_x2_);
        destroy_buffer(buf_h_);
        destroy_buffer(buf_qkv_);
        destroy_buffer(buf_scores_);
        destroy_buffer(buf_ctx_);
        destroy_buffer(buf_fsmn_);
        destroy_buffer(buf_ff1_);
        destroy_buffer(buf_logits_);
        destroy_buffer(buf_aq_);
        destroy_buffer(buf_astats_);

        auto dpipe = [&](VkPipeline& p, VkPipelineLayout& pl) {
            if (p) { vkDestroyPipeline(device_, p, nullptr); p = VK_NULL_HANDLE; }
            if (pl) { vkDestroyPipelineLayout(device_, pl, nullptr); pl = VK_NULL_HANDLE; }
        };
        dpipe(pipe_embed_, pl_embed_);
        dpipe(pipe_ln_, pl_ln_);
        dpipe(pipe_quant_, pl_quant_);
        dpipe(pipe_qlinear_, pl_qlinear_);
        dpipe(pipe_mha_qk_, pl_mha_qk_);
        dpipe(pipe_mha_sm_, pl_mha_sm_);
        dpipe(pipe_mha_pv_, pl_mha_pv_);
        dpipe(pipe_fsmn_, pl_fsmn_);

        if (dsl_2buf_) { vkDestroyDescriptorSetLayout(device_, dsl_2buf_, nullptr); dsl_2buf_ = VK_NULL_HANDLE; }
        if (dsl_3buf_) { vkDestroyDescriptorSetLayout(device_, dsl_3buf_, nullptr); dsl_3buf_ = VK_NULL_HANDLE; }
        if (dsl_6buf_) { vkDestroyDescriptorSetLayout(device_, dsl_6buf_, nullptr); dsl_6buf_ = VK_NULL_HANDLE; }
        if (dsl_7buf_) { vkDestroyDescriptorSetLayout(device_, dsl_7buf_, nullptr); dsl_7buf_ = VK_NULL_HANDLE; }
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
