#include "vision_vk_runtime.h"
#include "vision_onnx_shaders_spv.h"

#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>

namespace {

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
    return static_cast<uint16_t>(s + (uint32_t(e) << 10) + ((m + 0x00001000u) >> 13));
}

size_t shape_numel(const std::vector<int64_t>& d) {
    size_t n = 1;
    for (int64_t v : d) n *= static_cast<size_t>(v > 0 ? v : 1);
    return n;
}

void pad_to_4d(const std::vector<int64_t>& dims, int out[4]) {
    out[0] = out[1] = out[2] = out[3] = 1;
    int rank = static_cast<int>(dims.size());
    int off = 4 - rank;
    for (int i = 0; i < rank && i < 4; ++i) {
        int idx = (off >= 0) ? (off + i) : i;
        out[idx] = static_cast<int>(dims[i]);
    }
}

void compute_strides_4d(const int d[4], int s[4]) {
    s[3] = 1;
    s[2] = d[3];
    s[1] = d[2] * d[3];
    s[0] = d[1] * d[2] * d[3];
}

void broadcast_strides_4d(const std::vector<int64_t>& in_dims, const int out_d[4], int out_s[4]) {
    int id[4];
    pad_to_4d(in_dims, id);
    int raw_s[4];
    compute_strides_4d(id, raw_s);
    for (int i = 0; i < 4; ++i) {
        out_s[i] = (id[i] == 1 && out_d[i] > 1) ? 0 : raw_s[i];
    }
}

std::vector<int64_t> broadcast_shape(const std::vector<int64_t>& a, const std::vector<int64_t>& b) {
    size_t r = std::max(a.size(), b.size());
    std::vector<int64_t> out(r, 1);
    for (size_t i = 0; i < r; ++i) {
        int64_t da = (i + a.size() >= r) ? a[i + a.size() - r] : 1;
        int64_t db = (i + b.size() >= r) ? b[i + b.size() - r] : 1;
        out[i] = std::max(da, db);
    }
    return out;
}

void resolve_conv_pads(const VisionNode& n, int64_t ih, int64_t iw,
                       int64_t kh, int64_t kw, int64_t sh, int64_t sw, int64_t dh, int64_t dw,
                       int64_t& pt, int64_t& pl, int64_t& pb, int64_t& pr) {
    if (n.auto_pad == "SAME_UPPER" || n.auto_pad == "SAME_LOWER") {
        int64_t oh = (ih + sh - 1) / sh;
        int64_t ow = (iw + sw - 1) / sw;
        int64_t ph = std::max<int64_t>(0, (oh - 1) * sh + dh * (kh - 1) + 1 - ih);
        int64_t pw = std::max<int64_t>(0, (ow - 1) * sw + dw * (kw - 1) + 1 - iw);
        if (n.auto_pad == "SAME_UPPER") {
            pt = ph / 2; pb = ph - pt;
            pl = pw / 2; pr = pw - pl;
        } else {
            pb = ph / 2; pt = ph - pb;
            pr = pw / 2; pl = pw - pr;
        }
        return;
    }
    pt = n.pads.size() >= 4 ? n.pads[0] : 0;
    pl = n.pads.size() >= 4 ? n.pads[1] : 0;
    pb = n.pads.size() >= 4 ? n.pads[2] : pt;
    pr = n.pads.size() >= 4 ? n.pads[3] : pl;
}

void cmd_barrier(VkCommandBuffer cmd) {
    VkMemoryBarrier mb{VK_STRUCTURE_TYPE_MEMORY_BARRIER};
    mb.srcAccessMask = VK_ACCESS_SHADER_WRITE_BIT | VK_ACCESS_TRANSFER_WRITE_BIT;
    mb.dstAccessMask = VK_ACCESS_SHADER_READ_BIT | VK_ACCESS_SHADER_WRITE_BIT | VK_ACCESS_TRANSFER_READ_BIT;
    vkCmdPipelineBarrier(cmd,
        VK_PIPELINE_STAGE_COMPUTE_SHADER_BIT | VK_PIPELINE_STAGE_TRANSFER_BIT,
        VK_PIPELINE_STAGE_COMPUTE_SHADER_BIT | VK_PIPELINE_STAGE_TRANSFER_BIT,
        0, 1, &mb, 0, nullptr, 0, nullptr);
}

} // namespace

// ===================== VisionVkContext =====================

VisionVkContext::~VisionVkContext() {
    destroy();
}

bool VisionVkContext::create_buffer(VkDeviceSize size, VkBufferUsageFlags usage,
                                    VkMemoryPropertyFlags props, VisionVkBuf& out) const {
    VkDeviceSize actual_size = std::max<VkDeviceSize>(size, 16);
    out.size = actual_size;
    VkBufferCreateInfo bci{VK_STRUCTURE_TYPE_BUFFER_CREATE_INFO};
    bci.size = actual_size;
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
        if (vkMapMemory(dev_, out.mem, 0, actual_size, 0, &out.mapped) != VK_SUCCESS) return false;
    }
    return true;
}

void VisionVkContext::destroy_buffer(VisionVkBuf& b) const {
    if (dev_ == VK_NULL_HANDLE) return;
    if (b.mapped && b.mem != VK_NULL_HANDLE) vkUnmapMemory(dev_, b.mem);
    if (b.buf != VK_NULL_HANDLE) vkDestroyBuffer(dev_, b.buf, nullptr);
    if (b.mem != VK_NULL_HANDLE) vkFreeMemory(dev_, b.mem, nullptr);
    b = {};
}

bool VisionVkContext::upload_device_local(const void* data, VkDeviceSize size, VisionVkBuf& dst) {
    VkDeviceSize actual = std::max<VkDeviceSize>(size, 16);
    VisionVkBuf staging;
    if (!create_buffer(actual, VK_BUFFER_USAGE_TRANSFER_SRC_BIT,
                       VK_MEMORY_PROPERTY_HOST_VISIBLE_BIT | VK_MEMORY_PROPERTY_HOST_COHERENT_BIT, staging)) {
        return false;
    }
    if (data && size > 0) std::memcpy(staging.mapped, data, static_cast<size_t>(size));
    else std::memset(staging.mapped, 0, static_cast<size_t>(actual));

    if (!create_buffer(actual, VK_BUFFER_USAGE_STORAGE_BUFFER_BIT | VK_BUFFER_USAGE_TRANSFER_DST_BIT,
                       VK_MEMORY_PROPERTY_DEVICE_LOCAL_BIT, dst)) {
        destroy_buffer(staging);
        return false;
    }

    vkResetCommandBuffer(cmd_, 0);
    VkCommandBufferBeginInfo bi{VK_STRUCTURE_TYPE_COMMAND_BUFFER_BEGIN_INFO};
    bi.flags = VK_COMMAND_BUFFER_USAGE_ONE_TIME_SUBMIT_BIT;
    vkBeginCommandBuffer(cmd_, &bi);
    VkBufferCopy region{0, 0, actual};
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

bool VisionVkContext::create_pipeline(const uint32_t* spv, size_t spv_bytes,
                                      int num_bindings, uint32_t pc_size, VisionVkPipeline& out) {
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
    if (vkCreateDescriptorSetLayout(dev_, &dci, nullptr, &out.dsl) != VK_SUCCESS) return false;

    VkPushConstantRange pcr{VK_SHADER_STAGE_COMPUTE_BIT, 0, pc_size};
    VkPipelineLayoutCreateInfo pci{VK_STRUCTURE_TYPE_PIPELINE_LAYOUT_CREATE_INFO};
    pci.setLayoutCount = 1;
    pci.pSetLayouts = &out.dsl;
    pci.pushConstantRangeCount = pc_size > 0 ? 1u : 0u;
    pci.pPushConstantRanges = pc_size > 0 ? &pcr : nullptr;
    if (vkCreatePipelineLayout(dev_, &pci, nullptr, &out.pl) != VK_SUCCESS) return false;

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
    cpi.layout = out.pl;
    VkResult r = vkCreateComputePipelines(dev_, VK_NULL_HANDLE, 1, &cpi, nullptr, &out.pipe);
    vkDestroyShaderModule(dev_, sm, nullptr);
    return r == VK_SUCCESS;
}

void VisionVkContext::destroy_pipeline(VisionVkPipeline& p) {
    if (dev_ == VK_NULL_HANDLE) return;
    if (p.pipe) vkDestroyPipeline(dev_, p.pipe, nullptr);
    if (p.pl) vkDestroyPipelineLayout(dev_, p.pl, nullptr);
    if (p.dsl) vkDestroyDescriptorSetLayout(dev_, p.dsl, nullptr);
    p = {};
}

bool VisionVkContext::init() {
    destroy();
    VkApplicationInfo ai{VK_STRUCTURE_TYPE_APPLICATION_INFO};
    ai.pApplicationName = "aasc_vision_vk";
    ai.apiVersion = VK_API_VERSION_1_1;
    VkInstanceCreateInfo ici{VK_STRUCTURE_TYPE_INSTANCE_CREATE_INFO};
    ici.pApplicationInfo = &ai;
    if (vkCreateInstance(&ici, nullptr, &inst_) != VK_SUCCESS) return false;

    uint32_t dev_count = 0;
    vkEnumeratePhysicalDevices(inst_, &dev_count, nullptr);
    if (dev_count == 0) return false;
    std::vector<VkPhysicalDevice> devs(dev_count);
    vkEnumeratePhysicalDevices(inst_, &dev_count, devs.data());

    // 拒绝软件 Vulkan（llvmpipe/lavapipe），优先硬件集成/独立 GPU
    phys_ = VK_NULL_HANDLE;
    VkPhysicalDeviceProperties props{};
    for (auto d : devs) {
        VkPhysicalDeviceProperties p{};
        vkGetPhysicalDeviceProperties(d, &p);
        if (p.deviceType == VK_PHYSICAL_DEVICE_TYPE_CPU) continue;
        phys_ = d;
        props = p;
        if (p.deviceType == VK_PHYSICAL_DEVICE_TYPE_DISCRETE_GPU ||
            p.deviceType == VK_PHYSICAL_DEVICE_TYPE_INTEGRATED_GPU) break;
    }
    if (phys_ == VK_NULL_HANDLE) return false;
    device_name_ = props.deviceName;
    ssbo_align_ = std::max<VkDeviceSize>(props.limits.minStorageBufferOffsetAlignment, 16);

    // 探测 VK_KHR_shader_float16_int8 + VK_KHR_16bit_storage 硬件支持（支持环境变量 AASC_VISION_VK_FP16=0 强制关闭）
    has_fp16_ = false;
    bool allow_fp16 = true;
    if (const char* env = std::getenv("AASC_VISION_VK_FP16")) {
        if (env[0] == '0') allow_fp16 = false;
    }
    std::vector<const char*> dev_exts;
    VkPhysicalDeviceShaderFloat16Int8Features f16_feat{VK_STRUCTURE_TYPE_PHYSICAL_DEVICE_SHADER_FLOAT16_INT8_FEATURES};
    VkPhysicalDevice16BitStorageFeatures s16_feat{VK_STRUCTURE_TYPE_PHYSICAL_DEVICE_16BIT_STORAGE_FEATURES};
    if (allow_fp16) {
        uint32_t ext_cnt = 0;
        vkEnumerateDeviceExtensionProperties(phys_, nullptr, &ext_cnt, nullptr);
        std::vector<VkExtensionProperties> exts(ext_cnt);
        vkEnumerateDeviceExtensionProperties(phys_, nullptr, &ext_cnt, exts.data());
        bool has_f16_ext = false, has_s16_ext = false;
        for (const auto& e : exts) {
            if (std::strcmp(e.extensionName, VK_KHR_SHADER_FLOAT16_INT8_EXTENSION_NAME) == 0) has_f16_ext = true;
            if (std::strcmp(e.extensionName, VK_KHR_16BIT_STORAGE_EXTENSION_NAME) == 0) has_s16_ext = true;
        }
        VkPhysicalDeviceFeatures2 feat2{VK_STRUCTURE_TYPE_PHYSICAL_DEVICE_FEATURES_2};
        f16_feat.pNext = &s16_feat;
        feat2.pNext = &f16_feat;
        vkGetPhysicalDeviceFeatures2(phys_, &feat2);
        if (has_f16_ext && has_s16_ext && f16_feat.shaderFloat16 && s16_feat.storageBuffer16BitAccess) {
            has_fp16_ = true;
            dev_exts.push_back(VK_KHR_SHADER_FLOAT16_INT8_EXTENSION_NAME);
            dev_exts.push_back(VK_KHR_16BIT_STORAGE_EXTENSION_NAME);
        }
    }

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

    VkPhysicalDeviceShaderFloat16Int8Features en_f16{VK_STRUCTURE_TYPE_PHYSICAL_DEVICE_SHADER_FLOAT16_INT8_FEATURES};
    VkPhysicalDevice16BitStorageFeatures en_s16{VK_STRUCTURE_TYPE_PHYSICAL_DEVICE_16BIT_STORAGE_FEATURES};
    VkDeviceCreateInfo dci{VK_STRUCTURE_TYPE_DEVICE_CREATE_INFO};
    dci.queueCreateInfoCount = 1;
    dci.pQueueCreateInfos = &qci;
    if (has_fp16_) {
        en_f16.shaderFloat16 = VK_TRUE;
        en_s16.storageBuffer16BitAccess = VK_TRUE;
        en_f16.pNext = &en_s16;
        dci.pNext = &en_f16;
        dci.enabledExtensionCount = static_cast<uint32_t>(dev_exts.size());
        dci.ppEnabledExtensionNames = dev_exts.data();
    }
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

    if (!create_pipeline(spv_onnx_conv2d_tiled, sizeof(spv_onnx_conv2d_tiled), 4, 72, p_conv2d)) return false;
    if (!create_pipeline(spv_onnx_conv2d_dw, sizeof(spv_onnx_conv2d_dw), 4, 68, p_conv2d_dw)) return false;
    if (!create_pipeline(spv_onnx_matmul_tiled, sizeof(spv_onnx_matmul_tiled), 3, 24, p_matmul)) return false;
    if (!create_pipeline(spv_onnx_pool, sizeof(spv_onnx_pool), 2, 48, p_pool)) return false;
    if (!create_pipeline(spv_onnx_elementwise, sizeof(spv_onnx_elementwise), 3, 64, p_elem)) return false;
    if (!create_pipeline(spv_onnx_reduce_softmax, sizeof(spv_onnx_reduce_softmax), 2, 16, p_reduce)) return false;
    if (!create_pipeline(spv_onnx_tensor_ops, sizeof(spv_onnx_tensor_ops), 2, 64, p_tensor)) return false;
    if (!create_pipeline(spv_onnx_conv_transpose, sizeof(spv_onnx_conv_transpose), 4, 60, p_conv_tr)) return false;

    if (has_fp16_) {
        if (!create_pipeline(spv_onnx_pack_nc4hw4, sizeof(spv_onnx_pack_nc4hw4), 2, 20, p_pack_nc4) ||
            !create_pipeline(spv_onnx_conv2d_nc4hw4_f16, sizeof(spv_onnx_conv2d_nc4hw4_f16), 4, 64, p_conv2d_nc4) ||
            !create_pipeline(spv_onnx_conv2d_dw_nc4hw4_f16, sizeof(spv_onnx_conv2d_dw_nc4hw4_f16), 4, 60, p_conv2d_dw_nc4) ||
            !create_pipeline(spv_onnx_conv_transpose_nc4hw4_f16, sizeof(spv_onnx_conv_transpose_nc4hw4_f16), 4, 52, p_conv_tr_nc4) ||
            !create_pipeline(spv_onnx_elem_pool_resize_nc4hw4_f16, sizeof(spv_onnx_elem_pool_resize_nc4hw4_f16), 3, 68, p_elem_nc4)) {
            fprintf(stderr, "[vision_vk] NC4HW4-FP16 pipeline creation failed, falling back to NCHW FP32\n");
            destroy_pipeline(p_pack_nc4);
            destroy_pipeline(p_conv2d_nc4);
            destroy_pipeline(p_conv2d_dw_nc4);
            destroy_pipeline(p_conv_tr_nc4);
            destroy_pipeline(p_elem_nc4);
            has_fp16_ = false;
        }
    }
    return true;
}

void VisionVkContext::destroy() {
    if (dev_ != VK_NULL_HANDLE) {
        vkDeviceWaitIdle(dev_);
        destroy_pipeline(p_conv2d);
        destroy_pipeline(p_conv2d_dw);
        destroy_pipeline(p_matmul);
        destroy_pipeline(p_pool);
        destroy_pipeline(p_elem);
        destroy_pipeline(p_reduce);
        destroy_pipeline(p_tensor);
        destroy_pipeline(p_conv_tr);
        destroy_pipeline(p_pack_nc4);
        destroy_pipeline(p_conv2d_nc4);
        destroy_pipeline(p_conv2d_dw_nc4);
        destroy_pipeline(p_conv_tr_nc4);
        destroy_pipeline(p_elem_nc4);
        has_fp16_ = false;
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

// ===================== VisionVkSession =====================

VisionVkSession::~VisionVkSession() {
    destroy();
}

void VisionVkSession::destroy() {
    if (!ctx_ || ctx_->device() == VK_NULL_HANDLE) return;
    vkDeviceWaitIdle(ctx_->device());
    if (desc_pool_) { vkDestroyDescriptorPool(ctx_->device(), desc_pool_, nullptr); desc_pool_ = VK_NULL_HANDLE; }
    for (auto& b : act_pool_) ctx_->destroy_buffer(b);
    act_pool_.clear();
    ctx_->destroy_buffer(buf_io_in_);
    ctx_->destroy_buffer(buf_io_out_);
    ctx_->destroy_buffer(buf_w16_);
    ctx_->destroy_buffer(buf_bias_);
    ctx_->destroy_buffer(buf_w_nc4_);
    ctx_->destroy_buffer(buf_b_nc4_);
    for (auto& kv : const_bufs_) ctx_->destroy_buffer(kv.second);
    const_bufs_.clear();
    for (auto& kv : const_bufs_nc4_) ctx_->destroy_buffer(kv.second);
    const_bufs_nc4_.clear();
    conv_info_.clear();
    slots_.clear();
    node_use_nc4_.clear();
    layout_ops_.clear();
    cached_input_dims_.clear();
    ctx_ = nullptr;
}

bool VisionVkSession::load(VisionVkContext* ctx, const std::string& onnx_path) {
    destroy();
    ctx_ = ctx;
    if (!ctx_ || !model_.load(onnx_path)) return false;

    const bool use_nc4 = ctx_->has_fp16();
    const VkDeviceSize align = ctx_->ssbo_align();
    std::vector<uint32_t> all_w16;
    std::vector<float> all_bias;
    std::vector<uint16_t> all_w_nc4; // f16vec4 对齐权重池
    std::vector<uint16_t> all_b_nc4; // f16vec4 对齐 bias 池
    std::unordered_map<std::string, bool> consumed_as_conv_weight;

    auto align_u16_vec = [&](std::vector<uint16_t>& v) -> VkDeviceSize {
        VkDeviceSize bytes = v.size() * 2;
        VkDeviceSize aligned = (bytes + align - 1) & ~(align - 1);
        if (aligned > bytes) v.resize(aligned / 2, 0u);
        return aligned;
    };

    auto pack_fp16_rows = [&](const float* src, int rows, int cols) -> int {
        int off = static_cast<int>(all_w16.size());
        int cols2 = (cols + 1) >> 1;
        all_w16.resize(off + size_t(rows) * cols2, 0u);
        for (int r = 0; r < rows; ++r) {
            const float* rp = src + size_t(r) * cols;
            uint32_t* dp = all_w16.data() + off + size_t(r) * cols2;
            for (int c = 0; c < cols; c += 2) {
                uint16_t h0 = f32_to_f16(rp[c]);
                uint16_t h1 = (c + 1 < cols) ? f32_to_f16(rp[c + 1]) : 0u;
                dp[c >> 1] = uint32_t(h0) | (uint32_t(h1) << 16);
            }
        }
        return off;
    };

    auto pack_bias_nc4 = [&](const float* src, int oc, ConvPackedInfo& ci) {
        int oc4 = (oc + 3) / 4;
        ci.b_nc4_byte_off = align_u16_vec(all_b_nc4);
        size_t start = all_b_nc4.size();
        all_b_nc4.resize(start + size_t(oc4) * 4, 0u);
        for (int c = 0; c < oc; ++c) all_b_nc4[start + c] = f32_to_f16(src[c]);
        ci.b_nc4_bytes = std::max<VkDeviceSize>(size_t(oc4) * 8, 16);
        ci.has_bias = true;
    };

    for (size_t i = 0; i < model_.nodes.size(); ++i) {
        const auto& n = model_.nodes[i];
        if (n.op_type == "Conv" && n.inputs.size() >= 2) {
            auto wit = model_.initializers.find(n.inputs[1]);
            if (wit == model_.initializers.end() || wit->second.dims.size() != 4) return false;
            const auto& wt = wit->second;
            ConvPackedInfo ci;
            ci.oc = static_cast<int>(wt.dims[0]);
            ci.ic = static_cast<int>(wt.dims[1]);
            ci.kh = static_cast<int>(wt.dims[2]);
            ci.kw = static_cast<int>(wt.dims[3]);
            ci.group = static_cast<int>(n.group);
            bool is_dw = (ci.group == ci.oc && ci.ic == 1 && ci.group > 1);
            if (!use_nc4 || (ci.group > 1 && !is_dw)) {
                int K = ci.ic * ci.kh * ci.kw;
                ci.w_off = pack_fp16_rows(wt.f32.data(), ci.oc, K);
            }
            if (use_nc4 && (ci.group == 1 || is_dw)) {
                int oc4 = (ci.oc + 3) / 4;
                int khw = ci.kh * ci.kw;
                ci.w_nc4_byte_off = align_u16_vec(all_w_nc4);
                size_t start = all_w_nc4.size();
                if (is_dw) {
                    // DW 权重布局: [c4, kh, kw] of f16vec4
                    size_t elems = size_t(oc4) * khw * 4;
                    all_w_nc4.resize(start + elems, 0u);
                    for (int c = 0; c < ci.oc; ++c) {
                        int c4 = c / 4, cc = c % 4;
                        for (int k = 0; k < khw; ++k) {
                            all_w_nc4[start + (size_t(c4) * khw + k) * 4 + cc] = f32_to_f16(wt.f32[size_t(c) * khw + k]);
                        }
                    }
                    ci.w_nc4_bytes = std::max<VkDeviceSize>(elems * 2, 16);
                } else {
                    // 通用 Conv 权重布局: [oc4, kh, kw, ic4, 4_ic] of f16vec4
                    int ic4 = (ci.ic + 3) / 4;
                    size_t elems = size_t(oc4) * khw * ic4 * 4 * 4;
                    all_w_nc4.resize(start + elems, 0u);
                    for (int oc = 0; oc < ci.oc; ++oc) {
                        int oz = oc / 4, osub = oc % 4;
                        for (int ic = 0; ic < ci.ic; ++ic) {
                            int iz = ic / 4, isub = ic % 4;
                            for (int k = 0; k < khw; ++k) {
                                size_t vec_idx = (((size_t(oz) * khw + k) * ic4 + iz) * 4 + isub);
                                all_w_nc4[start + vec_idx * 4 + osub] = f32_to_f16(wt.f32[(size_t(oc) * ci.ic + ic) * khw + k]);
                            }
                        }
                    }
                    ci.w_nc4_bytes = std::max<VkDeviceSize>(elems * 2, 16);
                }
            }
            consumed_as_conv_weight[n.inputs[1]] = true;
            if (n.inputs.size() >= 3 && !n.inputs[2].empty() && model_.initializers.count(n.inputs[2])) {
                const auto& bt = model_.initializers[n.inputs[2]];
                if (!use_nc4 || (ci.group > 1 && !is_dw)) {
                    ci.b_off = static_cast<int>(all_bias.size());
                    all_bias.insert(all_bias.end(), bt.f32.begin(), bt.f32.end());
                }
                if (use_nc4 && (ci.group == 1 || is_dw)) {
                    pack_bias_nc4(bt.f32.data(), ci.oc, ci);
                }
                consumed_as_conv_weight[n.inputs[2]] = true;
            }
            conv_info_[i] = ci;
        } else if (n.op_type == "ConvTranspose" && n.inputs.size() >= 2) {
            auto wit = model_.initializers.find(n.inputs[1]);
            if (wit == model_.initializers.end() || wit->second.dims.size() != 4) return false;
            const auto& wt = wit->second; // [IC, OC, KH, KW]
            ConvPackedInfo ci;
            ci.ic = static_cast<int>(wt.dims[0]);
            ci.oc = static_cast<int>(wt.dims[1]);
            ci.kh = static_cast<int>(wt.dims[2]);
            ci.kw = static_cast<int>(wt.dims[3]);
            int khw = ci.kh * ci.kw;
            if (!use_nc4) {
                int K = ci.ic * khw;
                std::vector<float> reordered(size_t(ci.oc) * K);
                for (int c_in = 0; c_in < ci.ic; ++c_in) {
                    for (int c_out = 0; c_out < ci.oc; ++c_out) {
                        const float* src = wt.f32.data() + (size_t(c_in) * ci.oc + c_out) * khw;
                        float* dst = reordered.data() + size_t(c_out) * K + size_t(c_in) * khw;
                        std::memcpy(dst, src, size_t(khw) * 4);
                    }
                }
                ci.w_off = pack_fp16_rows(reordered.data(), ci.oc, K);
            } else {
                int oc4 = (ci.oc + 3) / 4;
                int ic4 = (ci.ic + 3) / 4;
                ci.w_nc4_byte_off = align_u16_vec(all_w_nc4);
                size_t start = all_w_nc4.size();
                size_t elems = size_t(oc4) * khw * ic4 * 4 * 4;
                all_w_nc4.resize(start + elems, 0u);
                for (int ic = 0; ic < ci.ic; ++ic) {
                    int iz = ic / 4, isub = ic % 4;
                    for (int oc = 0; oc < ci.oc; ++oc) {
                        int oz = oc / 4, osub = oc % 4;
                        for (int k = 0; k < khw; ++k) {
                            size_t vec_idx = (((size_t(oz) * khw + k) * ic4 + iz) * 4 + isub);
                            all_w_nc4[start + vec_idx * 4 + osub] = f32_to_f16(wt.f32[(size_t(ic) * ci.oc + oc) * khw + k]);
                        }
                    }
                }
                ci.w_nc4_bytes = std::max<VkDeviceSize>(elems * 2, 16);
            }
            consumed_as_conv_weight[n.inputs[1]] = true;
            if (n.inputs.size() >= 3 && !n.inputs[2].empty() && model_.initializers.count(n.inputs[2])) {
                const auto& bt = model_.initializers[n.inputs[2]];
                if (!use_nc4) {
                    ci.b_off = static_cast<int>(all_bias.size());
                    all_bias.insert(all_bias.end(), bt.f32.begin(), bt.f32.end());
                } else {
                    pack_bias_nc4(bt.f32.data(), ci.oc, ci);
                }
                consumed_as_conv_weight[n.inputs[2]] = true;
            }
            conv_info_[i] = ci;
        }
    }

    if (!ctx_->upload_device_local(all_w16.data(), all_w16.size() * 4, buf_w16_)) return false;
    if (!ctx_->upload_device_local(all_bias.data(), all_bias.size() * 4, buf_bias_)) return false;
    if (use_nc4) {
        if (!ctx_->upload_device_local(all_w_nc4.data(), all_w_nc4.size() * 2, buf_w_nc4_)) return false;
        if (!ctx_->upload_device_local(all_b_nc4.data(), all_b_nc4.size() * 2, buf_b_nc4_)) return false;
    }

    // 其余常量（Add/Sub/Mul/Div/MatMul 等使用）上传到独立设备缓冲
    for (const auto& kv : model_.initializers) {
        if (consumed_as_conv_weight.count(kv.first)) continue;
        if (kv.second.f32.empty()) continue;
        VisionVkBuf cb;
        if (!ctx_->upload_device_local(kv.second.f32.data(), kv.second.f32.size() * 4, cb)) return false;
        const_bufs_[kv.first] = cb;

        // 为 4D(B==1) 或标量常量预先打包 NC4HW4-FP16 版本，免去运行期转换
        if (use_nc4) {
            const auto& d = kv.second.dims;
            bool is_scalar = d.empty() || (d.size() == 1 && d[0] == 1);
            bool is_4d = (d.size() == 4 && d[0] == 1);
            if (is_scalar || is_4d) {
                int C = is_4d ? static_cast<int>(d[1]) : 1;
                int H = is_4d ? static_cast<int>(d[2]) : 1;
                int W = is_4d ? static_cast<int>(d[3]) : 1;
                int C4 = (C + 3) / 4;
                size_t hw = size_t(H) * W;
                std::vector<uint16_t> packed(size_t(C4) * hw * 4, 0u);
                for (int c = 0; c < C; ++c) {
                    int z = c / 4, sub = c % 4;
                    const float* sp = kv.second.f32.data() + size_t(c) * hw;
                    uint16_t* dp = packed.data() + size_t(z) * hw * 4 + sub;
                    for (size_t p = 0; p < hw; ++p) dp[p * 4] = f32_to_f16(sp[p]);
                }
                if (C == 1 && H == 1 && W == 1) {
                    packed[1] = packed[2] = packed[3] = packed[0];
                }
                VisionVkBuf cb_nc4;
                if (!ctx_->upload_device_local(packed.data(), packed.size() * 2, cb_nc4)) return false;
                const_bufs_nc4_[kv.first] = cb_nc4;
            }
        }
    }

    VkDescriptorPoolSize dps{VK_DESCRIPTOR_TYPE_STORAGE_BUFFER, 32768};
    VkDescriptorPoolCreateInfo dpci{VK_STRUCTURE_TYPE_DESCRIPTOR_POOL_CREATE_INFO};
    dpci.maxSets = 8192;
    dpci.poolSizeCount = 1;
    dpci.pPoolSizes = &dps;
    if (vkCreateDescriptorPool(ctx_->device(), &dpci, nullptr, &desc_pool_) != VK_SUCCESS) return false;
    return true;
}

VkDescriptorSet VisionVkSession::alloc_ds_ranges(VkDescriptorSetLayout dsl, const std::vector<VkDescriptorBufferInfo>& infos) {
    VkDescriptorSetAllocateInfo ai{VK_STRUCTURE_TYPE_DESCRIPTOR_SET_ALLOCATE_INFO};
    ai.descriptorPool = desc_pool_;
    ai.descriptorSetCount = 1;
    ai.pSetLayouts = &dsl;
    VkDescriptorSet ds = VK_NULL_HANDLE;
    if (vkAllocateDescriptorSets(ctx_->device(), &ai, &ds) != VK_SUCCESS) return VK_NULL_HANDLE;

    std::vector<VkWriteDescriptorSet> writes(infos.size());
    for (size_t i = 0; i < infos.size(); ++i) {
        writes[i] = {VK_STRUCTURE_TYPE_WRITE_DESCRIPTOR_SET};
        writes[i].dstSet = ds;
        writes[i].dstBinding = static_cast<uint32_t>(i);
        writes[i].descriptorCount = 1;
        writes[i].descriptorType = VK_DESCRIPTOR_TYPE_STORAGE_BUFFER;
        writes[i].pBufferInfo = &infos[i];
    }
    vkUpdateDescriptorSets(ctx_->device(), static_cast<uint32_t>(writes.size()), writes.data(), 0, nullptr);
    return ds;
}

VkDescriptorSet VisionVkSession::alloc_ds(VkDescriptorSetLayout dsl, const std::vector<VkBuffer>& bufs) {
    std::vector<VkDescriptorBufferInfo> infos(bufs.size());
    for (size_t i = 0; i < bufs.size(); ++i) infos[i] = {bufs[i], 0, VK_WHOLE_SIZE};
    return alloc_ds_ranges(dsl, infos);
}

bool VisionVkSession::rebuild_plan(const std::vector<int64_t>& input_dims) {
    vkDeviceWaitIdle(ctx_->device());
    vkResetDescriptorPool(ctx_->device(), desc_pool_, 0);
    for (auto& b : act_pool_) ctx_->destroy_buffer(b);
    act_pool_.clear();
    ctx_->destroy_buffer(buf_io_in_);
    ctx_->destroy_buffer(buf_io_out_);
    slots_.clear();

    const VkMemoryPropertyFlags host_props = VK_MEMORY_PROPERTY_HOST_VISIBLE_BIT | VK_MEMORY_PROPERTY_HOST_COHERENT_BIT;
    const VkMemoryPropertyFlags dev_props  = VK_MEMORY_PROPERTY_DEVICE_LOCAL_BIT;
    const VkBufferUsageFlags ssbo = VK_BUFFER_USAGE_STORAGE_BUFFER_BIT | VK_BUFFER_USAGE_TRANSFER_SRC_BIT | VK_BUFFER_USAGE_TRANSFER_DST_BIT;

    size_t in_numel = shape_numel(input_dims);
    if (!ctx_->create_buffer(in_numel * 4, ssbo, host_props, buf_io_in_)) return false;

    // 1. 初始化输入与常量槽位
    slots_[model_.inputs[0].name] = {input_dims, -1, buf_io_in_.buf, false, {}};
    for (const auto& kv : model_.initializers) {
        TensorSlot ts;
        ts.dims = kv.second.dims;
        ts.buf_idx = -2;
        auto it = const_bufs_.find(kv.first);
        if (it != const_bufs_.end()) ts.vk_buf = it->second.buf;
        if (kv.second.data_type == 6 || kv.second.data_type == 7 || !kv.second.i64.empty()) {
            ts.is_int_const = true;
            ts.host_i64 = kv.second.i64;
        }
        slots_[kv.first] = std::move(ts);
    }

    // 2. 计算每个激活张量的最后消费节点索引（用于显存池生命周期复用）
    std::unordered_map<std::string, size_t> last_use;
    for (size_t i = 0; i < model_.nodes.size(); ++i) {
        for (const auto& in : model_.nodes[i].inputs) {
            if (!in.empty()) last_use[in] = i;
        }
    }
    const std::string& out_name = model_.outputs[0].name;
    last_use[out_name] = model_.nodes.size();

    // 显存池：记录每个池缓冲的大小及当前是否空闲
    struct PoolEntry { VkDeviceSize bytes = 0; bool in_use = false; std::string owner; };
    std::vector<PoolEntry> pool_meta;
    // 记录别名归属（Reshape/Squeeze/Unsqueeze 共享底层缓冲，延长原缓冲生命周期）
    std::unordered_map<std::string, int> name_to_pool;

    const bool use_nc4 = ctx_->has_fp16();
    node_use_nc4_.assign(model_.nodes.size(), false);
    layout_ops_.clear();

    auto is_4d_b1 = [](const std::vector<int64_t>& d) -> bool {
        return d.size() == 4 && d[0] == 1;
    };
    auto nc4_bytes = [](const std::vector<int64_t>& d) -> VkDeviceSize {
        int64_t c4 = (d[1] + 3) / 4;
        return std::max<VkDeviceSize>(VkDeviceSize(c4) * d[2] * d[3] * 8, 16);
    };

    auto acquire_bytes = [&](const std::string& name, VkDeviceSize need_raw) -> int {
        VkDeviceSize need = std::max<VkDeviceSize>(need_raw, 16);
        int best = -1;
        for (size_t idx = 0; idx < pool_meta.size(); ++idx) {
            if (!pool_meta[idx].in_use && pool_meta[idx].bytes >= need) {
                if (best < 0 || pool_meta[idx].bytes < pool_meta[best].bytes) best = static_cast<int>(idx);
            }
        }
        if (best >= 0) {
            pool_meta[best].in_use = true;
            pool_meta[best].owner = name;
            name_to_pool[name] = best;
            return best;
        }
        VisionVkBuf nb;
        if (!ctx_->create_buffer(need, ssbo, dev_props, nb)) return -1;
        int idx = static_cast<int>(act_pool_.size());
        act_pool_.push_back(nb);
        pool_meta.push_back({need, true, name});
        name_to_pool[name] = idx;
        return idx;
    };

    auto acquire_buf = [&](const std::string& name, size_t numel) -> int {
        return acquire_bytes(name, VkDeviceSize(numel) * 4);
    };

    // 确保张量在 step_idx 之前处于目标布局（NC4HW4-FP16 或 NCHW-FP32），必要时插入一次 pack/unpack 并缓存
    auto ensure_layout = [&](const std::string& name, bool want_nc4, size_t step_idx) -> VkBuffer {
        auto& s = slots_[name];
        if (s.is_nc4 == want_nc4) return s.vk_buf;
        if (s.buf_idx == -2) {
            if (want_nc4) {
                auto it = const_bufs_nc4_.find(name);
                if (it != const_bufs_nc4_.end()) return it->second.buf;
            } else {
                auto it = const_bufs_.find(name);
                if (it != const_bufs_.end()) return it->second.buf;
            }
        }
        if (s.vk_buf_alt != VK_NULL_HANDLE) return s.vk_buf_alt;

        int C = 1, H = 1, W = 1;
        if (s.dims.size() == 4) { C = static_cast<int>(s.dims[1]); H = static_cast<int>(s.dims[2]); W = static_cast<int>(s.dims[3]); }
        else if (s.dims.size() == 1) { C = static_cast<int>(s.dims[0]); }
        int C4 = (C + 3) / 4;
        std::string alt_name = name + (want_nc4 ? "#nc4" : "#nchw");
        VkDeviceSize bytes = want_nc4 ? (VkDeviceSize(C4) * H * W * 8) : (VkDeviceSize(shape_numel(s.dims)) * 4);
        int bidx = acquire_bytes(alt_name, bytes);
        if (bidx < 0) return VK_NULL_HANDLE;
        size_t lu = last_use.count(name) ? last_use[name] : step_idx;
        last_use[alt_name] = std::max(lu, step_idx);
        s.vk_buf_alt = act_pool_[bidx].buf;

        LayoutConvOp cop;
        cop.before_node = step_idx;
        cop.mode = want_nc4 ? 0 : 1;
        cop.nchw_buf = want_nc4 ? s.vk_buf : s.vk_buf_alt;
        cop.nc4_buf = want_nc4 ? s.vk_buf_alt : s.vk_buf;
        cop.C = C; cop.H = H; cop.W = W; cop.C4 = C4;
        layout_ops_.push_back(cop);
        return s.vk_buf_alt;
    };

    // 3. 逐节点推导 Shape 并分配/复用显存槽位
    for (size_t i = 0; i < model_.nodes.size(); ++i) {
        const auto& n = model_.nodes[i];
        const std::string& op = n.op_type;

        auto get_slot = [&](size_t idx) -> const TensorSlot* {
            if (idx >= n.inputs.size() || n.inputs[idx].empty()) return nullptr;
            auto it = slots_.find(n.inputs[idx]);
            return it == slots_.end() ? nullptr : &it->second;
        };

        if (op == "Shape") {
            const auto* s0 = get_slot(0);
            if (!s0) return false;
            TensorSlot ts;
            ts.dims = {static_cast<int64_t>(s0->dims.size())};
            ts.is_int_const = true;
            ts.host_i64 = s0->dims;
            slots_[n.outputs[0]] = std::move(ts);
        } else if (op == "Reshape") {
            const auto* s0 = get_slot(0);
            const auto* s1 = get_slot(1);
            if (!s0 || !s1 || !s1->is_int_const) return false;
            VkBuffer nchw_buf = ensure_layout(n.inputs[0], false, i);
            s0 = get_slot(0);
            size_t total = shape_numel(s0->dims);
            std::vector<int64_t> od = s1->host_i64;
            int neg_idx = -1;
            size_t known = 1;
            for (size_t k = 0; k < od.size(); ++k) {
                if (od[k] == 0 && k < s0->dims.size()) od[k] = s0->dims[k];
                if (od[k] == -1) neg_idx = static_cast<int>(k);
                else known *= static_cast<size_t>(od[k]);
            }
            if (neg_idx >= 0) od[neg_idx] = static_cast<int64_t>(total / known);
            TensorSlot ts = *s0;
            ts.dims = std::move(od);
            ts.vk_buf = nchw_buf;
            ts.is_nc4 = false;
            ts.vk_buf_alt = VK_NULL_HANDLE;
            if (s0->is_nc4) {
                // 指向新生成的 #nchw 池缓冲，延长其生命周期
                auto nit = name_to_pool.find(n.inputs[0] + "#nchw");
                if (nit != name_to_pool.end()) ts.buf_idx = nit->second;
            }
            if (ts.buf_idx >= 0) {
                size_t lu = last_use.count(n.outputs[0]) ? last_use[n.outputs[0]] : i;
                if (last_use[pool_meta[ts.buf_idx].owner] < lu) last_use[pool_meta[ts.buf_idx].owner] = lu;
            }
            slots_[n.outputs[0]] = std::move(ts);
        } else if (op == "Squeeze" || op == "Unsqueeze") {
            const auto* s0 = get_slot(0);
            if (!s0) return false;
            VkBuffer nchw_buf = ensure_layout(n.inputs[0], false, i);
            s0 = get_slot(0);
            std::vector<int64_t> axes = n.axes;
            if (axes.empty() && n.inputs.size() >= 2 && get_slot(1) && get_slot(1)->is_int_const) {
                axes = get_slot(1)->host_i64;
            }
            std::vector<int64_t> od = s0->dims;
            if (op == "Squeeze") {
                if (axes.empty()) {
                    od.erase(std::remove(od.begin(), od.end(), 1), od.end());
                } else {
                    for (auto& a : axes) if (a < 0) a += static_cast<int64_t>(s0->dims.size());
                    std::sort(axes.rbegin(), axes.rend());
                    for (auto a : axes) if (a >= 0 && a < static_cast<int64_t>(od.size())) od.erase(od.begin() + a);
                }
            } else {
                int64_t new_rank = static_cast<int64_t>(od.size() + axes.size());
                for (auto& a : axes) if (a < 0) a += new_rank;
                std::sort(axes.begin(), axes.end());
                for (auto a : axes) od.insert(od.begin() + a, 1);
            }
            TensorSlot ts = *s0;
            ts.dims = std::move(od);
            ts.vk_buf = nchw_buf;
            ts.is_nc4 = false;
            ts.vk_buf_alt = VK_NULL_HANDLE;
            if (s0->is_nc4) {
                auto nit = name_to_pool.find(n.inputs[0] + "#nchw");
                if (nit != name_to_pool.end()) ts.buf_idx = nit->second;
            }
            if (ts.buf_idx >= 0) {
                size_t lu = last_use.count(n.outputs[0]) ? last_use[n.outputs[0]] : i;
                if (last_use[pool_meta[ts.buf_idx].owner] < lu) last_use[pool_meta[ts.buf_idx].owner] = lu;
            }
            slots_[n.outputs[0]] = std::move(ts);
        } else if (op == "Conv" || op == "ConvTranspose") {
            const auto* s0 = get_slot(0);
            const auto& ci = conv_info_[i];
            if (!s0 || s0->dims.size() != 4) return false;
            int64_t B = s0->dims[0], ih = s0->dims[2], iw = s0->dims[3];
            int64_t sh = n.strides.size() >= 2 ? n.strides[0] : 1;
            int64_t sw = n.strides.size() >= 2 ? n.strides[1] : 1;
            int64_t dh = n.dilations.size() >= 2 ? n.dilations[0] : 1;
            int64_t dw = n.dilations.size() >= 2 ? n.dilations[1] : 1;
            int64_t pt = 0, pl = 0, pb = 0, pr = 0;
            resolve_conv_pads(n, ih, iw, ci.kh, ci.kw, sh, sw, dh, dw, pt, pl, pb, pr);
            int64_t oh = (op == "Conv")
                ? ((ih + pt + pb - dh * (ci.kh - 1) - 1) / sh + 1)
                : ((ih - 1) * sh - pt - pb + ci.kh);
            int64_t ow = (op == "Conv")
                ? ((iw + pl + pr - dw * (ci.kw - 1) - 1) / sw + 1)
                : ((iw - 1) * sw - pl - pr + ci.kw);
            std::vector<int64_t> od = {B, ci.oc, oh, ow};
            bool is_dw = (op == "Conv" && ci.group == ci.oc && ci.ic == 1 && ci.group > 1);
            bool nc4 = use_nc4 && B == 1 && (op == "ConvTranspose" || ci.group == 1 || is_dw);
            node_use_nc4_[i] = nc4;
            ensure_layout(n.inputs[0], nc4, i);
            int bidx = nc4 ? acquire_bytes(n.outputs[0], nc4_bytes(od)) : acquire_buf(n.outputs[0], shape_numel(od));
            if (bidx < 0) return false;
            slots_[n.outputs[0]] = {od, bidx, act_pool_[bidx].buf, false, {}, nc4, VK_NULL_HANDLE};
        } else if (op == "MaxPool" || op == "AveragePool" || op == "GlobalAveragePool") {
            const auto* s0 = get_slot(0);
            if (!s0 || s0->dims.size() != 4) return false;
            int64_t B = s0->dims[0], C = s0->dims[1], ih = s0->dims[2], iw = s0->dims[3];
            int64_t oh = 1, ow = 1;
            if (op != "GlobalAveragePool") {
                int64_t kh = n.kernel_shape[0], kw = n.kernel_shape[1];
                int64_t sh = n.strides.size() >= 2 ? n.strides[0] : 1;
                int64_t sw = n.strides.size() >= 2 ? n.strides[1] : 1;
                int64_t pt = 0, pl = 0, pb = 0, pr = 0;
                resolve_conv_pads(n, ih, iw, kh, kw, sh, sw, 1, 1, pt, pl, pb, pr);
                oh = (ih + pt + pb - kh) / sh + 1;
                ow = (iw + pl + pr - kw) / sw + 1;
            }
            std::vector<int64_t> od = {B, C, oh, ow};
            bool nc4 = use_nc4 && B == 1;
            node_use_nc4_[i] = nc4;
            ensure_layout(n.inputs[0], nc4, i);
            int bidx = nc4 ? acquire_bytes(n.outputs[0], nc4_bytes(od)) : acquire_buf(n.outputs[0], shape_numel(od));
            if (bidx < 0) return false;
            slots_[n.outputs[0]] = {od, bidx, act_pool_[bidx].buf, false, {}, nc4, VK_NULL_HANDLE};
        } else if (op == "MatMul") {
            const auto* a = get_slot(0);
            const auto* b = get_slot(1);
            if (!a || !b || a->dims.size() < 2 || b->dims.size() < 2) return false;
            ensure_layout(n.inputs[0], false, i);
            ensure_layout(n.inputs[1], false, i);
            a = get_slot(0); b = get_slot(1);
            std::vector<int64_t> ba(a->dims.begin(), a->dims.end() - 2);
            std::vector<int64_t> bb(b->dims.begin(), b->dims.end() - 2);
            auto od = broadcast_shape(ba, bb);
            od.push_back(a->dims[a->dims.size() - 2]);
            od.push_back(b->dims[b->dims.size() - 1]);
            int bidx = acquire_buf(n.outputs[0], shape_numel(od));
            if (bidx < 0) return false;
            slots_[n.outputs[0]] = {od, bidx, act_pool_[bidx].buf, false, {}, false, VK_NULL_HANDLE};
        } else if (op == "Add" || op == "Sub" || op == "Mul" || op == "Div" || op == "Pow") {
            const auto* a = get_slot(0);
            const auto* b = get_slot(1);
            if (!a || !b) return false;
            if (a->is_int_const && b->is_int_const) {
                auto od = broadcast_shape(a->dims, b->dims);
                size_t cnt = shape_numel(od);
                std::vector<int64_t> res(cnt, 0);
                for (size_t k = 0; k < cnt; ++k) {
                    int64_t va = a->host_i64[k % a->host_i64.size()];
                    int64_t vb = b->host_i64[k % b->host_i64.size()];
                    if (op == "Add") res[k] = va + vb;
                    else if (op == "Sub") res[k] = va - vb;
                    else if (op == "Mul") res[k] = va * vb;
                    else if (op == "Div") res[k] = vb ? (va / vb) : 0;
                }
                slots_[n.outputs[0]] = {od, -2, VK_NULL_HANDLE, true, std::move(res), false, VK_NULL_HANDLE};
            } else {
                auto od = broadcast_shape(a->dims, b->dims);
                bool a_scalar = a->dims.empty() || (a->dims.size() == 1 && a->dims[0] == 1);
                bool b_scalar = b->dims.empty() || (b->dims.size() == 1 && b->dims[0] == 1);
                bool a_ok = is_4d_b1(a->dims) || a_scalar;
                bool b_ok = is_4d_b1(b->dims) || b_scalar;
                bool ch_ok = a_scalar || b_scalar || (a->dims[1] == b->dims[1] || a->dims[1] == 1 || b->dims[1] == 1);
                bool nc4 = use_nc4 && is_4d_b1(od) && a_ok && b_ok && ch_ok;
                node_use_nc4_[i] = nc4;
                ensure_layout(n.inputs[0], nc4, i);
                ensure_layout(n.inputs[1], nc4, i);
                int bidx = nc4 ? acquire_bytes(n.outputs[0], nc4_bytes(od)) : acquire_buf(n.outputs[0], shape_numel(od));
                if (bidx < 0) return false;
                slots_[n.outputs[0]] = {od, bidx, act_pool_[bidx].buf, false, {}, nc4, VK_NULL_HANDLE};
            }
        } else if (op == "Relu" || op == "Sigmoid" || op == "HardSigmoid" || op == "Clip" ||
                   op == "Erf" || op == "Sqrt" || op == "Softmax" || op == "Cast") {
            const auto* s0 = get_slot(0);
            if (!s0) return false;
            if (op == "Cast" && s0->is_int_const) {
                slots_[n.outputs[0]] = *s0;
            } else {
                bool nc4 = use_nc4 && op != "Softmax" && op != "Cast" && is_4d_b1(s0->dims);
                node_use_nc4_[i] = nc4;
                ensure_layout(n.inputs[0], nc4, i);
                s0 = get_slot(0);
                int bidx = nc4 ? acquire_bytes(n.outputs[0], nc4_bytes(s0->dims)) : acquire_buf(n.outputs[0], shape_numel(s0->dims));
                if (bidx < 0) return false;
                slots_[n.outputs[0]] = {s0->dims, bidx, act_pool_[bidx].buf, false, {}, nc4, VK_NULL_HANDLE};
            }
        } else if (op == "ReduceMean") {
            const auto* s0 = get_slot(0);
            if (!s0) return false;
            std::vector<int64_t> od = s0->dims;
            std::vector<int64_t> axes = n.axes.empty() ? std::vector<int64_t>{-1} : n.axes;
            for (auto& ax : axes) if (ax < 0) ax += static_cast<int64_t>(od.size());
            std::sort(axes.begin(), axes.end());
            if (n.keepdims) {
                for (auto ax : axes) od[ax] = 1;
            } else {
                for (auto it = axes.rbegin(); it != axes.rend(); ++it) od.erase(od.begin() + *it);
            }
            bool nc4 = use_nc4 && is_4d_b1(s0->dims) && n.keepdims && axes.size() == 2 && axes[0] == 2 && axes[1] == 3;
            node_use_nc4_[i] = nc4;
            ensure_layout(n.inputs[0], nc4, i);
            int bidx = nc4 ? acquire_bytes(n.outputs[0], nc4_bytes(od)) : acquire_buf(n.outputs[0], shape_numel(od));
            if (bidx < 0) return false;
            slots_[n.outputs[0]] = {od, bidx, act_pool_[bidx].buf, false, {}, nc4, VK_NULL_HANDLE};
        } else if (op == "Concat") {
            const auto* s0 = get_slot(0);
            if (!s0) return false;
            int64_t ax = n.axis < 0 ? (n.axis + static_cast<int64_t>(s0->dims.size())) : n.axis;
            std::vector<int64_t> od = s0->dims;
            od[ax] = 0;
            bool all_int = true;
            bool all_4d_c4 = is_4d_b1(s0->dims) && (ax == 1);
            for (size_t k = 0; k < n.inputs.size(); ++k) {
                const auto* sk = get_slot(k);
                if (!sk) return false;
                od[ax] += sk->dims[ax];
                if (!sk->is_int_const) all_int = false;
                if (!is_4d_b1(sk->dims) || (sk->dims[1] % 4) != 0) all_4d_c4 = false;
            }
            if (all_int && od.size() == 1) {
                std::vector<int64_t> v;
                for (size_t k = 0; k < n.inputs.size(); ++k) {
                    const auto* sk = get_slot(k);
                    v.insert(v.end(), sk->host_i64.begin(), sk->host_i64.end());
                }
                slots_[n.outputs[0]] = {od, -2, VK_NULL_HANDLE, true, std::move(v), false, VK_NULL_HANDLE};
            } else {
                bool nc4 = use_nc4 && all_4d_c4;
                node_use_nc4_[i] = nc4;
                for (const auto& nm : n.inputs) ensure_layout(nm, nc4, i);
                int bidx = nc4 ? acquire_bytes(n.outputs[0], nc4_bytes(od)) : acquire_buf(n.outputs[0], shape_numel(od));
                if (bidx < 0) return false;
                slots_[n.outputs[0]] = {od, bidx, act_pool_[bidx].buf, false, {}, nc4, VK_NULL_HANDLE};
            }
        } else if (op == "Split") {
            const auto* s0 = get_slot(0);
            if (!s0) return false;
            int64_t ax = n.axis < 0 ? (n.axis + static_cast<int64_t>(s0->dims.size())) : n.axis;
            std::vector<int64_t> splits;
            if (n.inputs.size() >= 2 && get_slot(1) && get_slot(1)->is_int_const) {
                splits = get_slot(1)->host_i64;
            } else {
                int64_t chunk = s0->dims[ax] / static_cast<int64_t>(n.outputs.size());
                splits.assign(n.outputs.size(), chunk);
            }
            bool all_c4 = is_4d_b1(s0->dims) && (ax == 1);
            for (auto sp : splits) if ((sp % 4) != 0) all_c4 = false;
            bool nc4 = use_nc4 && all_c4;
            node_use_nc4_[i] = nc4;
            ensure_layout(n.inputs[0], nc4, i);
            s0 = get_slot(0);
            for (size_t k = 0; k < n.outputs.size(); ++k) {
                std::vector<int64_t> od = s0->dims;
                od[ax] = splits[k];
                int bidx = nc4 ? acquire_bytes(n.outputs[k], nc4_bytes(od)) : acquire_buf(n.outputs[k], shape_numel(od));
                if (bidx < 0) return false;
                slots_[n.outputs[k]] = {od, bidx, act_pool_[bidx].buf, false, {}, nc4, VK_NULL_HANDLE};
            }
        } else if (op == "Slice") {
            const auto* s0 = get_slot(0);
            const auto* st = get_slot(1);
            const auto* en = get_slot(2);
            const auto* ax_s = get_slot(3);
            if (!s0 || !st || !en || !st->is_int_const || !en->is_int_const) return false;
            std::vector<int64_t> od = s0->dims;
            for (size_t k = 0; k < st->host_i64.size(); ++k) {
                int64_t ax = (ax_s && ax_s->is_int_const) ? ax_s->host_i64[k] : static_cast<int64_t>(k);
                if (ax < 0) ax += static_cast<int64_t>(od.size());
                int64_t dim = od[ax];
                int64_t b = st->host_i64[k]; if (b < 0) b += dim; b = std::clamp<int64_t>(b, 0, dim);
                int64_t e = en->host_i64[k]; if (e < 0) e += dim; e = std::clamp<int64_t>(e, 0, dim);
                od[ax] = std::max<int64_t>(0, e - b);
            }
            if (s0->is_int_const && od.size() == 1) {
                int64_t dim = s0->dims[0];
                int64_t b = st->host_i64[0]; if (b < 0) b += dim; b = std::clamp<int64_t>(b, 0, dim);
                int64_t e = en->host_i64[0]; if (e < 0) e += dim; e = std::clamp<int64_t>(e, 0, dim);
                std::vector<int64_t> sub(s0->host_i64.begin() + b, s0->host_i64.begin() + e);
                slots_[n.outputs[0]] = {od, -2, VK_NULL_HANDLE, true, std::move(sub), false, VK_NULL_HANDLE};
            } else {
                ensure_layout(n.inputs[0], false, i);
                int bidx = acquire_buf(n.outputs[0], shape_numel(od));
                if (bidx < 0) return false;
                slots_[n.outputs[0]] = {od, bidx, act_pool_[bidx].buf, false, {}, false, VK_NULL_HANDLE};
            }
        } else if (op == "Transpose") {
            const auto* s0 = get_slot(0);
            if (!s0) return false;
            ensure_layout(n.inputs[0], false, i);
            s0 = get_slot(0);
            std::vector<int64_t> od(s0->dims.size());
            for (size_t k = 0; k < n.perm.size(); ++k) od[k] = s0->dims[n.perm[k]];
            int bidx = acquire_buf(n.outputs[0], shape_numel(od));
            if (bidx < 0) return false;
            slots_[n.outputs[0]] = {od, bidx, act_pool_[bidx].buf, false, {}, false, VK_NULL_HANDLE};
        } else if (op == "Resize") {
            const auto* s0 = get_slot(0);
            if (!s0 || s0->dims.size() != 4) return false;
            std::vector<int64_t> od = s0->dims;
            if (n.inputs.size() >= 4 && !n.inputs[3].empty() && get_slot(3) && get_slot(3)->is_int_const) {
                od = get_slot(3)->host_i64;
            } else if (n.inputs.size() >= 3 && !n.inputs[2].empty() && model_.initializers.count(n.inputs[2])) {
                const auto& sc = model_.initializers[n.inputs[2]].f32;
                for (size_t k = 0; k < 4 && k < sc.size(); ++k) {
                    od[k] = static_cast<int64_t>(std::floor(s0->dims[k] * sc[k]));
                }
            }
            bool nc4 = use_nc4 && is_4d_b1(od);
            node_use_nc4_[i] = nc4;
            ensure_layout(n.inputs[0], nc4, i);
            int bidx = nc4 ? acquire_bytes(n.outputs[0], nc4_bytes(od)) : acquire_buf(n.outputs[0], shape_numel(od));
            if (bidx < 0) return false;
            slots_[n.outputs[0]] = {od, bidx, act_pool_[bidx].buf, false, {}, nc4, VK_NULL_HANDLE};
        } else {
            fprintf(stderr, "[vision_vk] unsupported op in shape inference: %s\n", op.c_str());
            return false;
        }

        // 释放生命周期已结束的池缓冲
        for (size_t p = 0; p < pool_meta.size(); ++p) {
            if (pool_meta[p].in_use) {
                auto it = last_use.find(pool_meta[p].owner);
                if (it != last_use.end() && it->second <= i) {
                    pool_meta[p].in_use = false;
                }
            }
        }
    }

    auto oit = slots_.find(out_name);
    if (oit == slots_.end() || oit->second.vk_buf == VK_NULL_HANDLE) return false;
    cached_output_dims_ = oit->second.dims;
    cached_output_numel_ = shape_numel(cached_output_dims_);
    if (!ctx_->create_buffer(cached_output_numel_ * 4, ssbo, host_props, buf_io_out_)) return false;
    cached_input_dims_ = input_dims;
    return true;
}

bool VisionVkSession::run(const float* input_data, const std::vector<int64_t>& input_dims,
                          std::vector<float>& output_data, std::vector<int64_t>& output_dims,
                          double* gpu_ms) {
    if (!ctx_ || model_.nodes.empty()) return false;
    if (input_dims != cached_input_dims_) {
        if (!rebuild_plan(input_dims)) return false;
    }

    auto t0 = std::chrono::steady_clock::now();
    std::memcpy(buf_io_in_.mapped, input_data, shape_numel(input_dims) * 4);

    vkResetDescriptorPool(ctx_->device(), desc_pool_, 0);
    VkCommandBuffer cmd = ctx_->cmd();
    vkResetCommandBuffer(cmd, 0);
    VkCommandBufferBeginInfo bi{VK_STRUCTURE_TYPE_COMMAND_BUFFER_BEGIN_INFO};
    bi.flags = VK_COMMAND_BUFFER_USAGE_ONE_TIME_SUBMIT_BIT;
    vkBeginCommandBuffer(cmd, &bi);

    auto get_buf = [&](const std::string& name, bool want_nc4) -> VkBuffer {
        const auto& s = slots_[name];
        if (s.is_nc4 == want_nc4) return s.vk_buf;
        if (s.buf_idx == -2) {
            if (want_nc4) {
                auto it = const_bufs_nc4_.find(name);
                if (it != const_bufs_nc4_.end()) return it->second.buf;
            } else {
                auto it = const_bufs_.find(name);
                if (it != const_bufs_.end()) return it->second.buf;
            }
        }
        return s.vk_buf_alt;
    };

    size_t layout_cursor = 0;
    for (size_t i = 0; i < model_.nodes.size(); ++i) {
        // 先执行挂在本节点前的 NCHW <-> NC4HW4 布局转换
        while (layout_cursor < layout_ops_.size() && layout_ops_[layout_cursor].before_node == i) {
            const auto& cop = layout_ops_[layout_cursor++];
            VkDescriptorSet ds = alloc_ds(ctx_->p_pack_nc4.dsl, {cop.nchw_buf, cop.nc4_buf});
            struct PC { int mode, C, H, W, C4; } pc{cop.mode, cop.C, cop.H, cop.W, cop.C4};
            vkCmdBindPipeline(cmd, VK_PIPELINE_BIND_POINT_COMPUTE, ctx_->p_pack_nc4.pipe);
            vkCmdBindDescriptorSets(cmd, VK_PIPELINE_BIND_POINT_COMPUTE, ctx_->p_pack_nc4.pl, 0, 1, &ds, 0, nullptr);
            vkCmdPushConstants(cmd, ctx_->p_pack_nc4.pl, VK_SHADER_STAGE_COMPUTE_BIT, 0, sizeof(pc), &pc);
            vkCmdDispatch(cmd, (cop.W + 7) / 8, (cop.H + 7) / 8, cop.C4);
            cmd_barrier(cmd);
        }

        const auto& n = model_.nodes[i];
        const std::string& op = n.op_type;
        if (op == "Shape" || op == "Reshape" || op == "Squeeze" || op == "Unsqueeze") continue;
        if (slots_[n.outputs[0]].is_int_const) continue;

        const bool nc4 = node_use_nc4_[i];
        const auto& s0 = slots_[n.inputs[0]];
        const auto& so = slots_[n.outputs[0]];
        VkBuffer in0_buf = get_buf(n.inputs[0], nc4);

        if (op == "Conv") {
            const auto& ci = conv_info_[i];
            int B = static_cast<int>(s0.dims[0]);
            int ic = static_cast<int>(s0.dims[1]), ih = static_cast<int>(s0.dims[2]), iw = static_cast<int>(s0.dims[3]);
            int oc = static_cast<int>(so.dims[1]), oh = static_cast<int>(so.dims[2]), ow = static_cast<int>(so.dims[3]);
            int sh = n.strides.size() >= 2 ? static_cast<int>(n.strides[0]) : 1;
            int sw = n.strides.size() >= 2 ? static_cast<int>(n.strides[1]) : 1;
            int dh = n.dilations.size() >= 2 ? static_cast<int>(n.dilations[0]) : 1;
            int dw = n.dilations.size() >= 2 ? static_cast<int>(n.dilations[1]) : 1;
            int64_t pt64 = 0, pl64 = 0, pb64 = 0, pr64 = 0;
            resolve_conv_pads(n, ih, iw, ci.kh, ci.kw, sh, sw, dh, dw, pt64, pl64, pb64, pr64);
            int ph = static_cast<int>(pt64), pw = static_cast<int>(pl64);

            if (nc4) {
                int ic4 = (ic + 3) / 4, oc4 = (oc + 3) / 4;
                VkDescriptorBufferInfo binfo = ci.has_bias
                    ? VkDescriptorBufferInfo{buf_b_nc4_.buf, ci.b_nc4_byte_off, ci.b_nc4_bytes}
                    : VkDescriptorBufferInfo{buf_b_nc4_.buf, 0, VK_WHOLE_SIZE};
                std::vector<VkDescriptorBufferInfo> infos = {
                    {in0_buf, 0, VK_WHOLE_SIZE},
                    {buf_w_nc4_.buf, ci.w_nc4_byte_off, ci.w_nc4_bytes},
                    binfo,
                    {so.vk_buf, 0, VK_WHOLE_SIZE}
                };
                if (ci.group == ic && ci.group == oc && ci.group > 1) {
                    VkDescriptorSet ds = alloc_ds_ranges(ctx_->p_conv2d_dw_nc4.dsl, infos);
                    struct PC { int ih, iw, c4, oh, ow, kh, kw, sh, sw, ph, pw, dh, dw, has_bias, act; } pc{
                        ih, iw, oc4, oh, ow, ci.kh, ci.kw, sh, sw, ph, pw, dh, dw, ci.has_bias ? 1 : 0, int(n.fused_act)
                    };
                    vkCmdBindPipeline(cmd, VK_PIPELINE_BIND_POINT_COMPUTE, ctx_->p_conv2d_dw_nc4.pipe);
                    vkCmdBindDescriptorSets(cmd, VK_PIPELINE_BIND_POINT_COMPUTE, ctx_->p_conv2d_dw_nc4.pl, 0, 1, &ds, 0, nullptr);
                    vkCmdPushConstants(cmd, ctx_->p_conv2d_dw_nc4.pl, VK_SHADER_STAGE_COMPUTE_BIT, 0, sizeof(pc), &pc);
                    vkCmdDispatch(cmd, (ow + 7) / 8, (oh + 7) / 8, oc4);
                } else {
                    VkDescriptorSet ds = alloc_ds_ranges(ctx_->p_conv2d_nc4.dsl, infos);
                    struct PC { int ih, iw, ic4, oh, ow, oc4, kh, kw, sh, sw, ph, pw, dh, dw, has_bias, act; } pc{
                        ih, iw, ic4, oh, ow, oc4, ci.kh, ci.kw, sh, sw, ph, pw, dh, dw, ci.has_bias ? 1 : 0, int(n.fused_act)
                    };
                    vkCmdBindPipeline(cmd, VK_PIPELINE_BIND_POINT_COMPUTE, ctx_->p_conv2d_nc4.pipe);
                    vkCmdBindDescriptorSets(cmd, VK_PIPELINE_BIND_POINT_COMPUTE, ctx_->p_conv2d_nc4.pl, 0, 1, &ds, 0, nullptr);
                    vkCmdPushConstants(cmd, ctx_->p_conv2d_nc4.pl, VK_SHADER_STAGE_COMPUTE_BIT, 0, sizeof(pc), &pc);
                    int ow4 = (ow + 3) / 4;
                    vkCmdDispatch(cmd, (ow4 + 7) / 8, (oh + 7) / 8, oc4);
                }
            } else if (ci.group == ic && ci.group == oc && ci.group > 1) {
                VkDescriptorSet ds = alloc_ds(ctx_->p_conv2d_dw.dsl, {in0_buf, so.vk_buf, buf_w16_.buf, buf_bias_.buf});
                vkCmdBindPipeline(cmd, VK_PIPELINE_BIND_POINT_COMPUTE, ctx_->p_conv2d_dw.pipe);
                vkCmdBindDescriptorSets(cmd, VK_PIPELINE_BIND_POINT_COMPUTE, ctx_->p_conv2d_dw.pl, 0, 1, &ds, 0, nullptr);
                for (int b = 0; b < B; ++b) {
                    struct PC { int c, ih, iw, oh, ow, kh, kw, sh, sw, ph, pw, dh, dw, w_off, b_off, act, b_idx; } pc{
                        oc, ih, iw, oh, ow, ci.kh, ci.kw, sh, sw, ph, pw, dh, dw, ci.w_off, ci.b_off, int(n.fused_act), b
                    };
                    vkCmdPushConstants(cmd, ctx_->p_conv2d_dw.pl, VK_SHADER_STAGE_COMPUTE_BIT, 0, sizeof(pc), &pc);
                    vkCmdDispatch(cmd, (ow + 15) / 16, (oh + 15) / 16, oc);
                }
            } else {
                VkDescriptorSet ds = alloc_ds(ctx_->p_conv2d.dsl, {in0_buf, so.vk_buf, buf_w16_.buf, buf_bias_.buf});
                vkCmdBindPipeline(cmd, VK_PIPELINE_BIND_POINT_COMPUTE, ctx_->p_conv2d.pipe);
                vkCmdBindDescriptorSets(cmd, VK_PIPELINE_BIND_POINT_COMPUTE, ctx_->p_conv2d.pl, 0, 1, &ds, 0, nullptr);
                int total_sp = oh * ow;
                for (int b = 0; b < B; ++b) {
                    struct PC { int ic, ih, iw, oc, oh, ow, kh, kw, sh, sw, ph, pw, dh, dw, w_off, b_off, act, b_idx; } pc{
                        ic, ih, iw, oc, oh, ow, ci.kh, ci.kw, sh, sw, ph, pw, dh, dw, ci.w_off, ci.b_off, int(n.fused_act), b
                    };
                    vkCmdPushConstants(cmd, ctx_->p_conv2d.pl, VK_SHADER_STAGE_COMPUTE_BIT, 0, sizeof(pc), &pc);
                    vkCmdDispatch(cmd, (oc + 31) / 32, (total_sp + 31) / 32, 1);
                }
            }
            cmd_barrier(cmd);
        } else if (op == "ConvTranspose") {
            const auto& ci = conv_info_[i];
            int B = static_cast<int>(s0.dims[0]);
            int ic = static_cast<int>(s0.dims[1]), ih = static_cast<int>(s0.dims[2]), iw = static_cast<int>(s0.dims[3]);
            int oc = static_cast<int>(so.dims[1]), oh = static_cast<int>(so.dims[2]), ow = static_cast<int>(so.dims[3]);
            int sh = n.strides.size() >= 2 ? static_cast<int>(n.strides[0]) : 1;
            int sw = n.strides.size() >= 2 ? static_cast<int>(n.strides[1]) : 1;
            int ph = n.pads.size() >= 4 ? static_cast<int>(n.pads[0]) : 0;
            int pw = n.pads.size() >= 4 ? static_cast<int>(n.pads[1]) : 0;
            if (nc4) {
                int ic4 = (ic + 3) / 4, oc4 = (oc + 3) / 4;
                VkDescriptorBufferInfo binfo = ci.has_bias
                    ? VkDescriptorBufferInfo{buf_b_nc4_.buf, ci.b_nc4_byte_off, ci.b_nc4_bytes}
                    : VkDescriptorBufferInfo{buf_b_nc4_.buf, 0, VK_WHOLE_SIZE};
                VkDescriptorSet ds = alloc_ds_ranges(ctx_->p_conv_tr_nc4.dsl, {
                    {in0_buf, 0, VK_WHOLE_SIZE},
                    {buf_w_nc4_.buf, ci.w_nc4_byte_off, ci.w_nc4_bytes},
                    binfo,
                    {so.vk_buf, 0, VK_WHOLE_SIZE}
                });
                struct PC { int ih, iw, ic4, oh, ow, oc4, kh, kw, sh, sw, ph, pw, has_bias; } pc{
                    ih, iw, ic4, oh, ow, oc4, ci.kh, ci.kw, sh, sw, ph, pw, ci.has_bias ? 1 : 0
                };
                vkCmdBindPipeline(cmd, VK_PIPELINE_BIND_POINT_COMPUTE, ctx_->p_conv_tr_nc4.pipe);
                vkCmdBindDescriptorSets(cmd, VK_PIPELINE_BIND_POINT_COMPUTE, ctx_->p_conv_tr_nc4.pl, 0, 1, &ds, 0, nullptr);
                vkCmdPushConstants(cmd, ctx_->p_conv_tr_nc4.pl, VK_SHADER_STAGE_COMPUTE_BIT, 0, sizeof(pc), &pc);
                vkCmdDispatch(cmd, (ow + 7) / 8, (oh + 7) / 8, oc4);
            } else {
                VkDescriptorSet ds = alloc_ds(ctx_->p_conv_tr.dsl, {in0_buf, so.vk_buf, buf_w16_.buf, buf_bias_.buf});
                vkCmdBindPipeline(cmd, VK_PIPELINE_BIND_POINT_COMPUTE, ctx_->p_conv_tr.pipe);
                vkCmdBindDescriptorSets(cmd, VK_PIPELINE_BIND_POINT_COMPUTE, ctx_->p_conv_tr.pl, 0, 1, &ds, 0, nullptr);
                for (int b = 0; b < B; ++b) {
                    struct PC { int ic, ih, iw, oc, oh, ow, kh, kw, sh, sw, ph, pw, w_off, b_off, b_idx; } pc{
                        ic, ih, iw, oc, oh, ow, ci.kh, ci.kw, sh, sw, ph, pw, ci.w_off, ci.b_off, b
                    };
                    vkCmdPushConstants(cmd, ctx_->p_conv_tr.pl, VK_SHADER_STAGE_COMPUTE_BIT, 0, sizeof(pc), &pc);
                    vkCmdDispatch(cmd, (ow + 15) / 16, (oh + 15) / 16, oc);
                }
            }
            cmd_barrier(cmd);
        } else if (op == "MaxPool" || op == "AveragePool" || op == "GlobalAveragePool") {
            int mode = (op == "MaxPool") ? 0 : (op == "AveragePool" ? 1 : 2);
            int total_c = static_cast<int>(s0.dims[0] * s0.dims[1]);
            int ih = static_cast<int>(s0.dims[2]), iw = static_cast<int>(s0.dims[3]);
            int oh = static_cast<int>(so.dims[2]), ow = static_cast<int>(so.dims[3]);
            int kh = n.kernel_shape.size() >= 2 ? static_cast<int>(n.kernel_shape[0]) : 1;
            int kw = n.kernel_shape.size() >= 2 ? static_cast<int>(n.kernel_shape[1]) : 1;
            int sh = n.strides.size() >= 2 ? static_cast<int>(n.strides[0]) : 1;
            int sw = n.strides.size() >= 2 ? static_cast<int>(n.strides[1]) : 1;
            int64_t pt64 = 0, pl64 = 0, pb64 = 0, pr64 = 0;
            resolve_conv_pads(n, ih, iw, kh, kw, sh, sw, 1, 1, pt64, pl64, pb64, pr64);
            int ph = static_cast<int>(pt64), pw = static_cast<int>(pl64);
            if (nc4) {
                int c4 = (total_c + 3) / 4;
                VkDescriptorSet ds = alloc_ds(ctx_->p_elem_nc4.dsl, {in0_buf, in0_buf, so.vk_buf});
                struct PC { int kind, op, oh, ow, oc4, ah, aw, ac1, bh, bw, bc1, p0_i, p1_i, p2_i; float p0_f, p1_f; } pc{
                    1, mode, oh, ow, c4, ih, iw, 0, kh, kw, sh, sw, ph, pw, 0.0f, 0.0f
                };
                vkCmdBindPipeline(cmd, VK_PIPELINE_BIND_POINT_COMPUTE, ctx_->p_elem_nc4.pipe);
                vkCmdBindDescriptorSets(cmd, VK_PIPELINE_BIND_POINT_COMPUTE, ctx_->p_elem_nc4.pl, 0, 1, &ds, 0, nullptr);
                vkCmdPushConstants(cmd, ctx_->p_elem_nc4.pl, VK_SHADER_STAGE_COMPUTE_BIT, 0, sizeof(pc), &pc);
                vkCmdDispatch(cmd, (ow + 7) / 8, (oh + 7) / 8, c4);
            } else {
                VkDescriptorSet ds = alloc_ds(ctx_->p_pool.dsl, {in0_buf, so.vk_buf});
                struct PC { int mode, total_c, ih, iw, oh, ow, kh, kw, sh, sw, ph, pw; } pc{
                    mode, total_c, ih, iw, oh, ow, kh, kw, sh, sw, ph, pw
                };
                vkCmdBindPipeline(cmd, VK_PIPELINE_BIND_POINT_COMPUTE, ctx_->p_pool.pipe);
                vkCmdBindDescriptorSets(cmd, VK_PIPELINE_BIND_POINT_COMPUTE, ctx_->p_pool.pl, 0, 1, &ds, 0, nullptr);
                vkCmdPushConstants(cmd, ctx_->p_pool.pl, VK_SHADER_STAGE_COMPUTE_BIT, 0, sizeof(pc), &pc);
                vkCmdDispatch(cmd, (ow + 15) / 16, (oh + 15) / 16, total_c);
            }
            cmd_barrier(cmd);
        } else if (op == "MatMul") {
            const auto& sb = slots_[n.inputs[1]];
            VkBuffer in1_buf = get_buf(n.inputs[1], false);
            int M = static_cast<int>(s0.dims[s0.dims.size() - 2]);
            int K = static_cast<int>(s0.dims[s0.dims.size() - 1]);
            int N = static_cast<int>(sb.dims[sb.dims.size() - 1]);
            int Ba = static_cast<int>(shape_numel(s0.dims) / (size_t(M) * K));
            int Bb = static_cast<int>(shape_numel(sb.dims) / (size_t(K) * N));
            int Bt = static_cast<int>(shape_numel(so.dims) / (size_t(M) * N));
            VkDescriptorSet ds = alloc_ds(ctx_->p_matmul.dsl, {in0_buf, in1_buf, so.vk_buf});
            struct PC { int Bt, Ba, Bb, M, N, K; } pc{Bt, Ba, Bb, M, N, K};
            vkCmdBindPipeline(cmd, VK_PIPELINE_BIND_POINT_COMPUTE, ctx_->p_matmul.pipe);
            vkCmdBindDescriptorSets(cmd, VK_PIPELINE_BIND_POINT_COMPUTE, ctx_->p_matmul.pl, 0, 1, &ds, 0, nullptr);
            vkCmdPushConstants(cmd, ctx_->p_matmul.pl, VK_SHADER_STAGE_COMPUTE_BIT, 0, sizeof(pc), &pc);
            vkCmdDispatch(cmd, (M + 31) / 32, (N + 31) / 32, Bt);
            cmd_barrier(cmd);
        } else if (op == "Add" || op == "Sub" || op == "Mul" || op == "Div" || op == "Pow" ||
                   op == "Relu" || op == "Sigmoid" || op == "HardSigmoid" || op == "Clip" ||
                   op == "Erf" || op == "Sqrt") {
            int eop = 0;
            if (op == "Add") eop = 0;
            else if (op == "Sub") eop = 1;
            else if (op == "Mul") eop = 2;
            else if (op == "Div") eop = 3;
            else if (op == "Pow") eop = 4;
            else if (op == "Relu") eop = 10;
            else if (op == "Sigmoid") eop = 11;
            else if (op == "HardSigmoid") eop = 12;
            else if (op == "Clip") eop = 13;
            else if (op == "Erf") eop = 14;
            else if (op == "Sqrt") eop = 15;

            float p0 = n.alpha, p1 = n.beta;
            if (op == "Clip") {
                p0 = -3.4e38f; p1 = 3.4e38f;
                if (n.inputs.size() >= 2 && !n.inputs[1].empty() && model_.initializers.count(n.inputs[1]))
                    p0 = model_.initializers[n.inputs[1]].f32[0];
                if (n.inputs.size() >= 3 && !n.inputs[2].empty() && model_.initializers.count(n.inputs[2]))
                    p1 = model_.initializers[n.inputs[2]].f32[0];
            }
            if (nc4) {
                VkBuffer b_buf = (eop < 10) ? get_buf(n.inputs[1], true) : in0_buf;
                int oh = static_cast<int>(so.dims[2]), ow = static_cast<int>(so.dims[3]);
                int oc4 = static_cast<int>((so.dims[1] + 3) / 4);
                int ah = (s0.dims.size() == 4) ? static_cast<int>(s0.dims[2]) : 1;
                int aw = (s0.dims.size() == 4) ? static_cast<int>(s0.dims[3]) : 1;
                int ac1 = (s0.dims.size() < 4 || s0.dims[1] == 1) ? 1 : 0;
                int bh = 1, bw = 1, bc1 = 1;
                if (eop < 10) {
                    const auto& sb = slots_[n.inputs[1]];
                    bh = (sb.dims.size() == 4) ? static_cast<int>(sb.dims[2]) : 1;
                    bw = (sb.dims.size() == 4) ? static_cast<int>(sb.dims[3]) : 1;
                    bc1 = (sb.dims.size() < 4 || sb.dims[1] == 1) ? 1 : 0;
                }
                VkDescriptorSet ds = alloc_ds(ctx_->p_elem_nc4.dsl, {in0_buf, b_buf, so.vk_buf});
                struct PC { int kind, op, oh, ow, oc4, ah, aw, ac1, bh, bw, bc1, p0_i, p1_i, p2_i; float p0_f, p1_f; } pc{
                    0, eop, oh, ow, oc4, ah, aw, ac1, bh, bw, bc1, 0, 0, 0, p0, p1
                };
                vkCmdBindPipeline(cmd, VK_PIPELINE_BIND_POINT_COMPUTE, ctx_->p_elem_nc4.pipe);
                vkCmdBindDescriptorSets(cmd, VK_PIPELINE_BIND_POINT_COMPUTE, ctx_->p_elem_nc4.pl, 0, 1, &ds, 0, nullptr);
                vkCmdPushConstants(cmd, ctx_->p_elem_nc4.pl, VK_SHADER_STAGE_COMPUTE_BIT, 0, sizeof(pc), &pc);
                vkCmdDispatch(cmd, (ow + 7) / 8, (oh + 7) / 8, oc4);
            } else {
                int od[4], as[4] = {0,0,0,0}, bs[4] = {0,0,0,0};
                pad_to_4d(so.dims, od);
                VkBuffer b_buf = in0_buf;
                if (eop < 10) {
                    const auto& sb = slots_[n.inputs[1]];
                    b_buf = get_buf(n.inputs[1], false);
                    broadcast_strides_4d(s0.dims, od, as);
                    broadcast_strides_4d(sb.dims, od, bs);
                }
                int total = static_cast<int>(shape_numel(so.dims));
                VkDescriptorSet ds = alloc_ds(ctx_->p_elem.dsl, {in0_buf, b_buf, so.vk_buf});
                struct PC { int op, total, d0, d1, d2, d3, as0, as1, as2, as3, bs0, bs1, bs2, bs3; float p0, p1; } pc{
                    eop, total, od[0], od[1], od[2], od[3], as[0], as[1], as[2], as[3], bs[0], bs[1], bs[2], bs[3], p0, p1
                };
                vkCmdBindPipeline(cmd, VK_PIPELINE_BIND_POINT_COMPUTE, ctx_->p_elem.pipe);
                vkCmdBindDescriptorSets(cmd, VK_PIPELINE_BIND_POINT_COMPUTE, ctx_->p_elem.pl, 0, 1, &ds, 0, nullptr);
                vkCmdPushConstants(cmd, ctx_->p_elem.pl, VK_SHADER_STAGE_COMPUTE_BIT, 0, sizeof(pc), &pc);
                vkCmdDispatch(cmd, (total + 255) / 256, 1, 1);
            }
            cmd_barrier(cmd);
        } else if (op == "Softmax" || op == "ReduceMean") {
            if (nc4) {
                int c4 = static_cast<int>((s0.dims[1] + 3) / 4);
                int ih = static_cast<int>(s0.dims[2]), iw = static_cast<int>(s0.dims[3]);
                VkDescriptorSet ds = alloc_ds(ctx_->p_elem_nc4.dsl, {in0_buf, in0_buf, so.vk_buf});
                struct PC { int kind, op, oh, ow, oc4, ah, aw, ac1, bh, bw, bc1, p0_i, p1_i, p2_i; float p0_f, p1_f; } pc{
                    1, 2, 1, 1, c4, ih, iw, 0, 1, 1, 1, 1, 0, 0, 0.0f, 0.0f
                };
                vkCmdBindPipeline(cmd, VK_PIPELINE_BIND_POINT_COMPUTE, ctx_->p_elem_nc4.pipe);
                vkCmdBindDescriptorSets(cmd, VK_PIPELINE_BIND_POINT_COMPUTE, ctx_->p_elem_nc4.pl, 0, 1, &ds, 0, nullptr);
                vkCmdPushConstants(cmd, ctx_->p_elem_nc4.pl, VK_SHADER_STAGE_COMPUTE_BIT, 0, sizeof(pc), &pc);
                vkCmdDispatch(cmd, 1, 1, c4);
            } else {
                int mode = (op == "Softmax") ? 0 : 1;
                std::vector<int64_t> axes = (op == "Softmax")
                    ? std::vector<int64_t>{n.axis}
                    : (n.axes.empty() ? std::vector<int64_t>{-1} : n.axes);
                for (auto& ax : axes) if (ax < 0) ax += static_cast<int64_t>(s0.dims.size());
                std::sort(axes.begin(), axes.end());
                int64_t ax_first = axes.front(), ax_last = axes.back();
                int outer_n = 1, axis_len = 1, inner_n = 1;
                for (int64_t k = 0; k < ax_first; ++k) outer_n *= static_cast<int>(s0.dims[k]);
                for (int64_t k = ax_first; k <= ax_last; ++k) axis_len *= static_cast<int>(s0.dims[k]);
                for (size_t k = static_cast<size_t>(ax_last + 1); k < s0.dims.size(); ++k) inner_n *= static_cast<int>(s0.dims[k]);
                VkDescriptorSet ds = alloc_ds(ctx_->p_reduce.dsl, {in0_buf, so.vk_buf});
                struct PC { int mode, outer_n, axis_len, inner_n; } pc{mode, outer_n, axis_len, inner_n};
                vkCmdBindPipeline(cmd, VK_PIPELINE_BIND_POINT_COMPUTE, ctx_->p_reduce.pipe);
                vkCmdBindDescriptorSets(cmd, VK_PIPELINE_BIND_POINT_COMPUTE, ctx_->p_reduce.pl, 0, 1, &ds, 0, nullptr);
                vkCmdPushConstants(cmd, ctx_->p_reduce.pl, VK_SHADER_STAGE_COMPUTE_BIT, 0, sizeof(pc), &pc);
                vkCmdDispatch(cmd, (outer_n * inner_n + 63) / 64, 1, 1);
            }
            cmd_barrier(cmd);
        } else if (op == "Concat") {
            if (nc4) {
                int oh = static_cast<int>(so.dims[2]), ow = static_cast<int>(so.dims[3]);
                int dst_c4 = 0;
                vkCmdBindPipeline(cmd, VK_PIPELINE_BIND_POINT_COMPUTE, ctx_->p_elem_nc4.pipe);
                for (const auto& in_name : n.inputs) {
                    const auto& sk = slots_[in_name];
                    int c4 = static_cast<int>(sk.dims[1] / 4);
                    VkBuffer kb = get_buf(in_name, true);
                    VkDescriptorSet ds = alloc_ds(ctx_->p_elem_nc4.dsl, {kb, kb, so.vk_buf});
                    struct PC { int kind, op, oh, ow, oc4, ah, aw, ac1, bh, bw, bc1, p0_i, p1_i, p2_i; float p0_f, p1_f; } pc{
                        3, 0, oh, ow, c4, oh, ow, 0, 0, 0, 0, 0, dst_c4, 0, 0.0f, 0.0f
                    };
                    vkCmdBindDescriptorSets(cmd, VK_PIPELINE_BIND_POINT_COMPUTE, ctx_->p_elem_nc4.pl, 0, 1, &ds, 0, nullptr);
                    vkCmdPushConstants(cmd, ctx_->p_elem_nc4.pl, VK_SHADER_STAGE_COMPUTE_BIT, 0, sizeof(pc), &pc);
                    vkCmdDispatch(cmd, (ow + 7) / 8, (oh + 7) / 8, c4);
                    dst_c4 += c4;
                }
            } else {
                int64_t ax = n.axis < 0 ? (n.axis + static_cast<int64_t>(so.dims.size())) : n.axis;
                int od4[4], os4[4];
                pad_to_4d(so.dims, od4);
                compute_strides_4d(od4, os4);
                int ax4 = static_cast<int>(ax + (4 - so.dims.size()));
                int out_offset_along_ax = 0;
                vkCmdBindPipeline(cmd, VK_PIPELINE_BIND_POINT_COMPUTE, ctx_->p_tensor.pipe);
                for (const auto& in_name : n.inputs) {
                    const auto& sk = slots_[in_name];
                    VkBuffer kb = get_buf(in_name, false);
                    int id4[4], is4[4];
                    pad_to_4d(sk.dims, id4);
                    compute_strides_4d(id4, is4);
                    int total = static_cast<int>(shape_numel(sk.dims));
                    VkDescriptorSet ds = alloc_ds(ctx_->p_tensor.dsl, {kb, so.vk_buf});
                    struct PC { int mode, total, p0,p1,p2,p3, p4,p5,p6,p7, p8,p9,p10,p11, in_base, out_base; } pc{
                        0, total, id4[0],id4[1],id4[2],id4[3], is4[0],is4[1],is4[2],is4[3],
                        os4[0],os4[1],os4[2],os4[3], 0, out_offset_along_ax * os4[ax4]
                    };
                    vkCmdBindDescriptorSets(cmd, VK_PIPELINE_BIND_POINT_COMPUTE, ctx_->p_tensor.pl, 0, 1, &ds, 0, nullptr);
                    vkCmdPushConstants(cmd, ctx_->p_tensor.pl, VK_SHADER_STAGE_COMPUTE_BIT, 0, sizeof(pc), &pc);
                    vkCmdDispatch(cmd, (total + 255) / 256, 1, 1);
                    out_offset_along_ax += id4[ax4];
                }
            }
            cmd_barrier(cmd);
        } else if (op == "Split") {
            if (nc4) {
                int oh = static_cast<int>(s0.dims[2]), ow = static_cast<int>(s0.dims[3]);
                int src_c4 = 0;
                vkCmdBindPipeline(cmd, VK_PIPELINE_BIND_POINT_COMPUTE, ctx_->p_elem_nc4.pipe);
                for (const auto& out_nm : n.outputs) {
                    const auto& sk = slots_[out_nm];
                    int c4 = static_cast<int>(sk.dims[1] / 4);
                    VkDescriptorSet ds = alloc_ds(ctx_->p_elem_nc4.dsl, {in0_buf, in0_buf, sk.vk_buf});
                    struct PC { int kind, op, oh, ow, oc4, ah, aw, ac1, bh, bw, bc1, p0_i, p1_i, p2_i; float p0_f, p1_f; } pc{
                        3, 0, oh, ow, c4, oh, ow, 0, 0, 0, 0, src_c4, 0, 0, 0.0f, 0.0f
                    };
                    vkCmdBindDescriptorSets(cmd, VK_PIPELINE_BIND_POINT_COMPUTE, ctx_->p_elem_nc4.pl, 0, 1, &ds, 0, nullptr);
                    vkCmdPushConstants(cmd, ctx_->p_elem_nc4.pl, VK_SHADER_STAGE_COMPUTE_BIT, 0, sizeof(pc), &pc);
                    vkCmdDispatch(cmd, (ow + 7) / 8, (oh + 7) / 8, c4);
                    src_c4 += c4;
                }
            } else {
                int64_t ax = n.axis < 0 ? (n.axis + static_cast<int64_t>(s0.dims.size())) : n.axis;
                int id4[4], is4[4];
                pad_to_4d(s0.dims, id4);
                compute_strides_4d(id4, is4);
                int ax4 = static_cast<int>(ax + (4 - s0.dims.size()));
                int in_offset_along_ax = 0;
                vkCmdBindPipeline(cmd, VK_PIPELINE_BIND_POINT_COMPUTE, ctx_->p_tensor.pipe);
                for (const auto& out_nm : n.outputs) {
                    const auto& sk = slots_[out_nm];
                    int od4[4], os4[4];
                    pad_to_4d(sk.dims, od4);
                    compute_strides_4d(od4, os4);
                    int total = static_cast<int>(shape_numel(sk.dims));
                    VkDescriptorSet ds = alloc_ds(ctx_->p_tensor.dsl, {in0_buf, sk.vk_buf});
                    struct PC { int mode, total, p0,p1,p2,p3, p4,p5,p6,p7, p8,p9,p10,p11, in_base, out_base; } pc{
                        0, total, od4[0],od4[1],od4[2],od4[3], is4[0],is4[1],is4[2],is4[3],
                        os4[0],os4[1],os4[2],os4[3], in_offset_along_ax * is4[ax4], 0
                    };
                    vkCmdBindDescriptorSets(cmd, VK_PIPELINE_BIND_POINT_COMPUTE, ctx_->p_tensor.pl, 0, 1, &ds, 0, nullptr);
                    vkCmdPushConstants(cmd, ctx_->p_tensor.pl, VK_SHADER_STAGE_COMPUTE_BIT, 0, sizeof(pc), &pc);
                    vkCmdDispatch(cmd, (total + 255) / 256, 1, 1);
                    in_offset_along_ax += od4[ax4];
                }
            }
            cmd_barrier(cmd);
        } else if (op == "Slice") {
            const auto& st = slots_[n.inputs[1]];
            std::vector<int64_t> s_dims = s0.dims, o_dims = so.dims;
            std::vector<int64_t> axes;
            const auto* ax_s = (n.inputs.size() >= 4 && !n.inputs[3].empty()) ? &slots_[n.inputs[3]] : nullptr;
            for (size_t k = 0; k < st.host_i64.size(); ++k) {
                int64_t ax = (ax_s && ax_s->is_int_const) ? ax_s->host_i64[k] : static_cast<int64_t>(k);
                if (ax < 0) ax += static_cast<int64_t>(s_dims.size());
                axes.push_back(ax);
            }
            while (s_dims.size() > 4) {
                int drop = -1;
                for (int d = 0; d < static_cast<int>(s_dims.size()); ++d) {
                    if (s_dims[d] == 1 && o_dims[d] == 1 &&
                        std::find(axes.begin(), axes.end(), d) == axes.end()) { drop = d; break; }
                }
                if (drop < 0) return false;
                s_dims.erase(s_dims.begin() + drop);
                o_dims.erase(o_dims.begin() + drop);
                for (auto& ax : axes) if (ax > drop) ax--;
            }
            int id4[4], is4[4], od4[4], os4[4];
            pad_to_4d(s_dims, id4); compute_strides_4d(id4, is4);
            pad_to_4d(o_dims, od4); compute_strides_4d(od4, os4);
            int in_base = 0;
            int rank_off = 4 - static_cast<int>(s_dims.size());
            for (size_t k = 0; k < st.host_i64.size(); ++k) {
                int64_t ax = axes[k];
                int64_t dim = s_dims[ax];
                int64_t b = st.host_i64[k]; if (b < 0) b += dim; b = std::clamp<int64_t>(b, 0, dim);
                in_base += static_cast<int>(b) * is4[rank_off + ax];
            }
            int total = static_cast<int>(shape_numel(so.dims));
            VkDescriptorSet ds = alloc_ds(ctx_->p_tensor.dsl, {in0_buf, so.vk_buf});
            struct PC { int mode, total, p0,p1,p2,p3, p4,p5,p6,p7, p8,p9,p10,p11, in_base, out_base; } pc{
                0, total, od4[0],od4[1],od4[2],od4[3], is4[0],is4[1],is4[2],is4[3],
                os4[0],os4[1],os4[2],os4[3], in_base, 0
            };
            vkCmdBindPipeline(cmd, VK_PIPELINE_BIND_POINT_COMPUTE, ctx_->p_tensor.pipe);
            vkCmdBindDescriptorSets(cmd, VK_PIPELINE_BIND_POINT_COMPUTE, ctx_->p_tensor.pl, 0, 1, &ds, 0, nullptr);
            vkCmdPushConstants(cmd, ctx_->p_tensor.pl, VK_SHADER_STAGE_COMPUTE_BIT, 0, sizeof(pc), &pc);
            vkCmdDispatch(cmd, (total + 255) / 256, 1, 1);
            cmd_barrier(cmd);
        } else if (op == "Transpose") {
            std::vector<int64_t> s_dims = s0.dims, o_dims = so.dims, perm = n.perm;
            while (s_dims.size() > 4) {
                int drop_in = -1;
                for (int d = 0; d < static_cast<int>(s_dims.size()); ++d) {
                    if (s_dims[d] == 1) { drop_in = d; break; }
                }
                if (drop_in < 0) return false;
                int drop_out = -1;
                for (int d = 0; d < static_cast<int>(perm.size()); ++d) {
                    if (perm[d] == drop_in) { drop_out = d; break; }
                }
                s_dims.erase(s_dims.begin() + drop_in);
                o_dims.erase(o_dims.begin() + drop_out);
                perm.erase(perm.begin() + drop_out);
                for (auto& p : perm) if (p > drop_in) p--;
            }
            int id4[4], is4[4], od4[4];
            pad_to_4d(s_dims, id4); compute_strides_4d(id4, is4);
            pad_to_4d(o_dims, od4);
            int rank_off = 4 - static_cast<int>(s_dims.size());
            int ps[4] = {is4[0], is4[1], is4[2], is4[3]};
            for (size_t k = 0; k < perm.size(); ++k) {
                ps[rank_off + k] = is4[rank_off + perm[k]];
            }
            int total = static_cast<int>(shape_numel(so.dims));
            VkDescriptorSet ds = alloc_ds(ctx_->p_tensor.dsl, {in0_buf, so.vk_buf});
            struct PC { int mode, total, p0,p1,p2,p3, p4,p5,p6,p7, p8,p9,p10,p11, in_base, out_base; } pc{
                1, total, od4[0],od4[1],od4[2],od4[3], ps[0],ps[1],ps[2],ps[3], 0,0,0,0, 0, 0
            };
            vkCmdBindPipeline(cmd, VK_PIPELINE_BIND_POINT_COMPUTE, ctx_->p_tensor.pipe);
            vkCmdBindDescriptorSets(cmd, VK_PIPELINE_BIND_POINT_COMPUTE, ctx_->p_tensor.pl, 0, 1, &ds, 0, nullptr);
            vkCmdPushConstants(cmd, ctx_->p_tensor.pl, VK_SHADER_STAGE_COMPUTE_BIT, 0, sizeof(pc), &pc);
            vkCmdDispatch(cmd, (total + 255) / 256, 1, 1);
            cmd_barrier(cmd);
        } else if (op == "Resize") {
            int C_total = static_cast<int>(s0.dims[0] * s0.dims[1]);
            int ih = static_cast<int>(s0.dims[2]), iw = static_cast<int>(s0.dims[3]);
            int oh = static_cast<int>(so.dims[2]), ow = static_cast<int>(so.dims[3]);
            int rmode = (n.mode == "linear") ? 1 : 0;
            int cmode = (n.coord_mode == "half_pixel") ? 1 : 0;
            if (nc4) {
                int c4 = (C_total + 3) / 4;
                VkDescriptorSet ds = alloc_ds(ctx_->p_elem_nc4.dsl, {in0_buf, in0_buf, so.vk_buf});
                struct PC { int kind, op, oh, ow, oc4, ah, aw, ac1, bh, bw, bc1, p0_i, p1_i, p2_i; float p0_f, p1_f; } pc{
                    2, rmode, oh, ow, c4, ih, iw, 0, 0, 0, 0, cmode, 0, 0, 0.0f, 0.0f
                };
                vkCmdBindPipeline(cmd, VK_PIPELINE_BIND_POINT_COMPUTE, ctx_->p_elem_nc4.pipe);
                vkCmdBindDescriptorSets(cmd, VK_PIPELINE_BIND_POINT_COMPUTE, ctx_->p_elem_nc4.pl, 0, 1, &ds, 0, nullptr);
                vkCmdPushConstants(cmd, ctx_->p_elem_nc4.pl, VK_SHADER_STAGE_COMPUTE_BIT, 0, sizeof(pc), &pc);
                vkCmdDispatch(cmd, (ow + 7) / 8, (oh + 7) / 8, c4);
            } else {
                int total = C_total * oh * ow;
                VkDescriptorSet ds = alloc_ds(ctx_->p_tensor.dsl, {in0_buf, so.vk_buf});
                struct PC { int mode, total, p0,p1,p2,p3, p4,p5,p6,p7, p8,p9,p10,p11, in_base, out_base; } pc{
                    2, total, C_total, ih, iw, oh, ow, rmode, cmode, 0, 0,0,0,0, 0, 0
                };
                vkCmdBindPipeline(cmd, VK_PIPELINE_BIND_POINT_COMPUTE, ctx_->p_tensor.pipe);
                vkCmdBindDescriptorSets(cmd, VK_PIPELINE_BIND_POINT_COMPUTE, ctx_->p_tensor.pl, 0, 1, &ds, 0, nullptr);
                vkCmdPushConstants(cmd, ctx_->p_tensor.pl, VK_SHADER_STAGE_COMPUTE_BIT, 0, sizeof(pc), &pc);
                vkCmdDispatch(cmd, (total + 255) / 256, 1, 1);
            }
            cmd_barrier(cmd);
        } else if (op == "Cast") {
            VkBufferCopy region{0, 0, shape_numel(so.dims) * 4};
            vkCmdCopyBuffer(cmd, in0_buf, so.vk_buf, 1, &region);
            cmd_barrier(cmd);
        }
    }

    // 拷贝或直接解包最终输出至 host-visible 缓冲
    const auto& out_slot = slots_[model_.outputs[0].name];
    if (out_slot.is_nc4) {
        int C = static_cast<int>(out_slot.dims[1]);
        int H = static_cast<int>(out_slot.dims[2]);
        int W = static_cast<int>(out_slot.dims[3]);
        int C4 = (C + 3) / 4;
        VkDescriptorSet ds = alloc_ds(ctx_->p_pack_nc4.dsl, {buf_io_out_.buf, out_slot.vk_buf});
        struct PC { int mode, C, H, W, C4; } pc{1, C, H, W, C4};
        vkCmdBindPipeline(cmd, VK_PIPELINE_BIND_POINT_COMPUTE, ctx_->p_pack_nc4.pipe);
        vkCmdBindDescriptorSets(cmd, VK_PIPELINE_BIND_POINT_COMPUTE, ctx_->p_pack_nc4.pl, 0, 1, &ds, 0, nullptr);
        vkCmdPushConstants(cmd, ctx_->p_pack_nc4.pl, VK_SHADER_STAGE_COMPUTE_BIT, 0, sizeof(pc), &pc);
        vkCmdDispatch(cmd, (W + 7) / 8, (H + 7) / 8, C4);
    } else {
        VkBufferCopy out_copy{0, 0, cached_output_numel_ * 4};
        vkCmdCopyBuffer(cmd, out_slot.vk_buf, buf_io_out_.buf, 1, &out_copy);
    }
    vkEndCommandBuffer(cmd);

    VkFence fence = ctx_->fence();
    vkResetFences(ctx_->device(), 1, &fence);
    VkSubmitInfo si{VK_STRUCTURE_TYPE_SUBMIT_INFO};
    si.commandBufferCount = 1;
    si.pCommandBuffers = &cmd;
    if (vkQueueSubmit(ctx_->queue(), 1, &si, fence) != VK_SUCCESS) return false;
    vkWaitForFences(ctx_->device(), 1, &fence, VK_TRUE, UINT64_MAX);

    output_dims = cached_output_dims_;
    output_data.resize(cached_output_numel_);
    std::memcpy(output_data.data(), buf_io_out_.mapped, cached_output_numel_ * 4);
    auto t1 = std::chrono::steady_clock::now();
    if (gpu_ms) *gpu_ms = std::chrono::duration<double, std::milli>(t1 - t0).count();
    return true;
}
