#include "vp_vk_runtime.h"
#include "vp_shaders_spv.h"

#include <algorithm>
#include <cstdio>
#include <cstring>

#define VP_VK_CHECK(x) do { \
    VkResult _r = (x); \
    if (_r != VK_SUCCESS) { fprintf(stderr, "VpVk err %d at %s:%d\n", _r, __FILE__, __LINE__); return false; } \
} while (0)

namespace {

struct VpConv1x1PC {
    int32_t H_in, W_in, H_out, W_out;
    int32_t inA_c4, inB_c4, out_c4, stride;
    int32_t w_off, b_off, act, add_res;
    int32_t inA_c4_off, inB_c4_off, out_c4_off, w_is_fp32;
};

struct VpConv3x3PC {
    int32_t H_in, W_in, H_out, W_out;
    int32_t in_c4, out_c4, stride, w_off;
    int32_t b_off, act, add_inB, inA_c4_off;
    int32_t inB_c4_off, out_c4_off;
};

struct VpPoolPC {
    int32_t H, W, C4;
};

VkDescriptorSetLayout create_ssbo_dsl(VkDevice dev, uint32_t n) {
    std::vector<VkDescriptorSetLayoutBinding> b(n);
    for (uint32_t i = 0; i < n; i++) {
        b[i] = {i, VK_DESCRIPTOR_TYPE_STORAGE_BUFFER, 1, VK_SHADER_STAGE_COMPUTE_BIT, nullptr};
    }
    VkDescriptorSetLayoutCreateInfo ci{VK_STRUCTURE_TYPE_DESCRIPTOR_SET_LAYOUT_CREATE_INFO, nullptr, 0, n, b.data()};
    VkDescriptorSetLayout dsl = VK_NULL_HANDLE;
    if (vkCreateDescriptorSetLayout(dev, &ci, nullptr, &dsl) != VK_SUCCESS) return VK_NULL_HANDLE;
    return dsl;
}

uint32_t pack_h2(float a, float b) {
    return uint32_t(vp_float_to_half(a)) | (uint32_t(vp_float_to_half(b)) << 16);
}

} // namespace

VpVkRuntime::~VpVkRuntime() { destroy(); }

uint32_t VpVkRuntime::find_mem(uint32_t bits, VkMemoryPropertyFlags req, VkMemoryPropertyFlags pref) {
    VkPhysicalDeviceMemoryProperties mp{};
    vkGetPhysicalDeviceMemoryProperties(phys_dev_, &mp);
    for (uint32_t i = 0; i < mp.memoryTypeCount; i++) {
        if ((bits & (1u << i)) && (mp.memoryTypes[i].propertyFlags & (req | pref)) == (req | pref)) return i;
    }
    for (uint32_t i = 0; i < mp.memoryTypeCount; i++) {
        if ((bits & (1u << i)) && (mp.memoryTypes[i].propertyFlags & req) == req) return i;
    }
    return UINT32_MAX;
}

bool VpVkRuntime::create_buf(VkDeviceSize sz, VkBufferUsageFlags usage, VkMemoryPropertyFlags req, VkMemoryPropertyFlags pref, Buf& out) {
    destroy_buf(out);
    if (sz < 16) sz = 16;
    VkBufferCreateInfo bci{VK_STRUCTURE_TYPE_BUFFER_CREATE_INFO, nullptr, 0, sz, usage, VK_SHARING_MODE_EXCLUSIVE, 0, nullptr};
    VP_VK_CHECK(vkCreateBuffer(device_, &bci, nullptr, &out.buf));
    VkMemoryRequirements mr{};
    vkGetBufferMemoryRequirements(device_, out.buf, &mr);
    uint32_t mt = find_mem(mr.memoryTypeBits, req, pref);
    if (mt == UINT32_MAX) return false;
    VkMemoryAllocateInfo mai{VK_STRUCTURE_TYPE_MEMORY_ALLOCATE_INFO, nullptr, mr.size, mt};
    VP_VK_CHECK(vkAllocateMemory(device_, &mai, nullptr, &out.mem));
    VP_VK_CHECK(vkBindBufferMemory(device_, out.buf, out.mem, 0));
    out.size = sz;
    if (req & VK_MEMORY_PROPERTY_HOST_VISIBLE_BIT) {
        VP_VK_CHECK(vkMapMemory(device_, out.mem, 0, sz, 0, &out.mapped));
    }
    return true;
}

void VpVkRuntime::destroy_buf(Buf& b) {
    if (b.mapped) { vkUnmapMemory(device_, b.mem); b.mapped = nullptr; }
    if (b.buf) { vkDestroyBuffer(device_, b.buf, nullptr); b.buf = VK_NULL_HANDLE; }
    if (b.mem) { vkFreeMemory(device_, b.mem, nullptr); b.mem = VK_NULL_HANDLE; }
    b.size = 0;
}

bool VpVkRuntime::upload_dev_local(const void* data, VkDeviceSize sz, Buf& dst) {
    Buf stg;
    if (!create_buf(sz, VK_BUFFER_USAGE_TRANSFER_SRC_BIT,
                    VK_MEMORY_PROPERTY_HOST_VISIBLE_BIT | VK_MEMORY_PROPERTY_HOST_COHERENT_BIT,
                    VK_MEMORY_PROPERTY_HOST_VISIBLE_BIT, stg)) return false;
    memcpy(stg.mapped, data, static_cast<size_t>(sz));
    if (!create_buf(sz, VK_BUFFER_USAGE_STORAGE_BUFFER_BIT | VK_BUFFER_USAGE_TRANSFER_DST_BIT,
                    VK_MEMORY_PROPERTY_DEVICE_LOCAL_BIT, VK_MEMORY_PROPERTY_DEVICE_LOCAL_BIT, dst)) {
        destroy_buf(stg);
        return false;
    }
    VP_VK_CHECK(vkResetCommandBuffer(cmd_buf_, 0));
    VkCommandBufferBeginInfo bi{VK_STRUCTURE_TYPE_COMMAND_BUFFER_BEGIN_INFO, nullptr, VK_COMMAND_BUFFER_USAGE_ONE_TIME_SUBMIT_BIT, nullptr};
    VP_VK_CHECK(vkBeginCommandBuffer(cmd_buf_, &bi));
    VkBufferCopy reg{0, 0, sz};
    vkCmdCopyBuffer(cmd_buf_, stg.buf, dst.buf, 1, &reg);
    VP_VK_CHECK(vkEndCommandBuffer(cmd_buf_));
    VP_VK_CHECK(vkResetFences(device_, 1, &fence_));
    VkSubmitInfo si{VK_STRUCTURE_TYPE_SUBMIT_INFO, nullptr, 0, nullptr, nullptr, 1, &cmd_buf_, 0, nullptr};
    VP_VK_CHECK(vkQueueSubmit(queue_, 1, &si, fence_));
    VP_VK_CHECK(vkWaitForFences(device_, 1, &fence_, VK_TRUE, UINT64_MAX));
    destroy_buf(stg);
    return true;
}

bool VpVkRuntime::create_pipe(const uint32_t* spv, size_t bytes, VkDescriptorSetLayout dsl, uint32_t pc_sz, VkPipelineLayout& pl, VkPipeline& p) {
    VkShaderModuleCreateInfo smci{VK_STRUCTURE_TYPE_SHADER_MODULE_CREATE_INFO, nullptr, 0, bytes, spv};
    VkShaderModule sm = VK_NULL_HANDLE;
    VP_VK_CHECK(vkCreateShaderModule(device_, &smci, nullptr, &sm));
    VkPushConstantRange pcr{VK_SHADER_STAGE_COMPUTE_BIT, 0, pc_sz};
    VkPipelineLayoutCreateInfo plci{VK_STRUCTURE_TYPE_PIPELINE_LAYOUT_CREATE_INFO, nullptr, 0, 1, &dsl, 1, &pcr};
    VP_VK_CHECK(vkCreatePipelineLayout(device_, &plci, nullptr, &pl));
    VkComputePipelineCreateInfo cpci{VK_STRUCTURE_TYPE_COMPUTE_PIPELINE_CREATE_INFO, nullptr, 0,
        {VK_STRUCTURE_TYPE_PIPELINE_SHADER_STAGE_CREATE_INFO, nullptr, 0, VK_SHADER_STAGE_COMPUTE_BIT, sm, "main", nullptr},
        pl, VK_NULL_HANDLE, -1};
    VkResult r = vkCreateComputePipelines(device_, VK_NULL_HANDLE, 1, &cpci, nullptr, &p);
    vkDestroyShaderModule(device_, sm, nullptr);
    VP_VK_CHECK(r);
    return true;
}

bool VpVkRuntime::init(const Eres2NetModel& model, int initial_max_T, bool allow_fp16) {
    seg1_host_.emb_dim = model.emb_dim;
    seg1_host_.pool_dim = model.pool_dim;
    seg1_host_.seg1_w = model.seg1_w;
    seg1_host_.seg1_b = model.seg1_b;

    VkApplicationInfo ai{VK_STRUCTURE_TYPE_APPLICATION_INFO, nullptr, "vp_vk", 1, "e", 1, VK_API_VERSION_1_1};
    VkInstanceCreateInfo ici{VK_STRUCTURE_TYPE_INSTANCE_CREATE_INFO, nullptr, 0, &ai, 0, nullptr, 0, nullptr};
    VP_VK_CHECK(vkCreateInstance(&ici, nullptr, &instance_));

    uint32_t dc = 0;
    vkEnumeratePhysicalDevices(instance_, &dc, nullptr);
    if (dc == 0) return false;
    std::vector<VkPhysicalDevice> devs(dc);
    vkEnumeratePhysicalDevices(instance_, &dc, devs.data());
    phys_dev_ = devs[0];

    VkPhysicalDeviceProperties props{};
    vkGetPhysicalDeviceProperties(phys_dev_, &props);
    strncpy(device_name_, props.deviceName, sizeof(device_name_) - 1);

    // Probe native FP16 ALU + 16-bit SSBO storage (VK_KHR_shader_float16_int8 + VK_KHR_16bit_storage)
    bool use_native_fp16 = false;
    std::vector<const char*> dev_exts;
    if (allow_fp16) {
        uint32_t ec = 0;
        vkEnumerateDeviceExtensionProperties(phys_dev_, nullptr, &ec, nullptr);
        std::vector<VkExtensionProperties> exts(ec);
        vkEnumerateDeviceExtensionProperties(phys_dev_, nullptr, &ec, exts.data());
        bool has_f16_ext = false, has_16b_ext = false;
        for (const auto& e : exts) {
            if (strcmp(e.extensionName, VK_KHR_SHADER_FLOAT16_INT8_EXTENSION_NAME) == 0) has_f16_ext = true;
            if (strcmp(e.extensionName, VK_KHR_16BIT_STORAGE_EXTENSION_NAME) == 0) has_16b_ext = true;
        }
        if (has_f16_ext && has_16b_ext) {
            auto pfn_feat2 = reinterpret_cast<PFN_vkGetPhysicalDeviceFeatures2>(
                vkGetInstanceProcAddr(instance_, "vkGetPhysicalDeviceFeatures2"));
            if (!pfn_feat2) {
                pfn_feat2 = reinterpret_cast<PFN_vkGetPhysicalDeviceFeatures2>(
                    vkGetInstanceProcAddr(instance_, "vkGetPhysicalDeviceFeatures2KHR"));
            }
            if (pfn_feat2) {
                VkPhysicalDevice16BitStorageFeatures s16{VK_STRUCTURE_TYPE_PHYSICAL_DEVICE_16BIT_STORAGE_FEATURES};
                VkPhysicalDeviceShaderFloat16Int8Features f16{VK_STRUCTURE_TYPE_PHYSICAL_DEVICE_SHADER_FLOAT16_INT8_FEATURES};
                f16.pNext = &s16;
                VkPhysicalDeviceFeatures2 f2{VK_STRUCTURE_TYPE_PHYSICAL_DEVICE_FEATURES_2, &f16};
                pfn_feat2(phys_dev_, &f2);
                if (f16.shaderFloat16 && s16.storageBuffer16BitAccess) {
                    use_native_fp16 = true;
                    dev_exts.push_back(VK_KHR_SHADER_FLOAT16_INT8_EXTENSION_NAME);
                    dev_exts.push_back(VK_KHR_16BIT_STORAGE_EXTENSION_NAME);
                }
            }
        }
    }

    uint32_t qc = 0;
    vkGetPhysicalDeviceQueueFamilyProperties(phys_dev_, &qc, nullptr);
    std::vector<VkQueueFamilyProperties> qps(qc);
    vkGetPhysicalDeviceQueueFamilyProperties(phys_dev_, &qc, qps.data());
    queue_family_ = UINT32_MAX;
    for (uint32_t i = 0; i < qc; i++) {
        if (qps[i].queueFlags & VK_QUEUE_COMPUTE_BIT) { queue_family_ = i; break; }
    }
    if (queue_family_ == UINT32_MAX) return false;

    float prio = 1.0f;
    VkDeviceQueueCreateInfo qci{VK_STRUCTURE_TYPE_DEVICE_QUEUE_CREATE_INFO, nullptr, 0, queue_family_, 1, &prio};
    VkPhysicalDevice16BitStorageFeatures en_s16{VK_STRUCTURE_TYPE_PHYSICAL_DEVICE_16BIT_STORAGE_FEATURES};
    en_s16.storageBuffer16BitAccess = VK_TRUE;
    VkPhysicalDeviceShaderFloat16Int8Features en_f16{VK_STRUCTURE_TYPE_PHYSICAL_DEVICE_SHADER_FLOAT16_INT8_FEATURES};
    en_f16.shaderFloat16 = VK_TRUE;
    en_f16.pNext = &en_s16;
    VkDeviceCreateInfo dci{VK_STRUCTURE_TYPE_DEVICE_CREATE_INFO,
                           use_native_fp16 ? static_cast<const void*>(&en_f16) : nullptr,
                           0, 1, &qci, 0, nullptr,
                           static_cast<uint32_t>(dev_exts.size()), dev_exts.empty() ? nullptr : dev_exts.data(),
                           nullptr};
    VP_VK_CHECK(vkCreateDevice(phys_dev_, &dci, nullptr, &device_));
    vkGetDeviceQueue(device_, queue_family_, 0, &queue_);

    tier_label_ = use_native_fp16 ? "Vulkan Compute (Native FP16)" : "Vulkan Compute (FP32 ALU+FP16 IO)";

    VkCommandPoolCreateInfo cpci{VK_STRUCTURE_TYPE_COMMAND_POOL_CREATE_INFO, nullptr, VK_COMMAND_POOL_CREATE_RESET_COMMAND_BUFFER_BIT, queue_family_};
    VP_VK_CHECK(vkCreateCommandPool(device_, &cpci, nullptr, &cmd_pool_));
    VkCommandBufferAllocateInfo cbai{VK_STRUCTURE_TYPE_COMMAND_BUFFER_ALLOCATE_INFO, nullptr, cmd_pool_, VK_COMMAND_BUFFER_LEVEL_PRIMARY, 1};
    VP_VK_CHECK(vkAllocateCommandBuffers(device_, &cbai, &cmd_buf_));
    VkFenceCreateInfo fci{VK_STRUCTURE_TYPE_FENCE_CREATE_INFO, nullptr, 0};
    VP_VK_CHECK(vkCreateFence(device_, &fci, nullptr, &fence_));

    VkDescriptorPoolSize dps{VK_DESCRIPTOR_TYPE_STORAGE_BUFFER, 2048};
    VkDescriptorPoolCreateInfo dpci{VK_STRUCTURE_TYPE_DESCRIPTOR_POOL_CREATE_INFO, nullptr, VK_DESCRIPTOR_POOL_CREATE_FREE_DESCRIPTOR_SET_BIT, 256, 1, &dps};
    VP_VK_CHECK(vkCreateDescriptorPool(device_, &dpci, nullptr, &desc_pool_));

    dsl_2_ = create_ssbo_dsl(device_, 2);
    dsl_5_ = create_ssbo_dsl(device_, 5);
    dsl_6_ = create_ssbo_dsl(device_, 6);
    if (use_native_fp16) {
        if (!create_pipe(spv_vp_conv1x1_fp16, sizeof(spv_vp_conv1x1_fp16), dsl_6_, sizeof(VpConv1x1PC), pl_1x1_, pipe_1x1_)) return false;
        if (!create_pipe(spv_vp_conv3x3_fp16, sizeof(spv_vp_conv3x3_fp16), dsl_5_, sizeof(VpConv3x3PC), pl_3x3_, pipe_3x3_)) return false;
    } else {
        if (!create_pipe(spv_vp_conv1x1, sizeof(spv_vp_conv1x1), dsl_6_, sizeof(VpConv1x1PC), pl_1x1_, pipe_1x1_)) return false;
        if (!create_pipe(spv_vp_conv3x3, sizeof(spv_vp_conv3x3), dsl_5_, sizeof(VpConv3x3PC), pl_3x3_, pipe_3x3_)) return false;
    }
    if (!create_pipe(spv_vp_stats_pool, sizeof(spv_vp_stats_pool), dsl_2_, sizeof(VpPoolPC), pl_pool_, pipe_pool_)) return false;

    // Pack all 96 Conv weights into a single FP16 uvec2 buffer (1 uvec2 = 4 halfs = 1 vec4 column)
    std::vector<uint32_t> w16_u32; // 2 uint32s per uvec2
    std::vector<float> biases;     // 4 floats per vec4
    w16_u32.reserve(5 * 1024 * 1024);

    auto pack_conv = [&](const VpConvLayer& src, GpuConv& dst) {
        dst.C_out = src.C_out;
        dst.C_in = src.C_in;
        dst.kH = src.kH;
        dst.kW = src.kW;
        dst.stride = src.stride;
        dst.w_off = static_cast<int>(w16_u32.size() / 2);
        dst.b_off = static_cast<int>(biases.size() / 4);

        int oc4 = (src.C_out + 3) / 4;
        int oc16 = (oc4 + 3) / 4;
        int ic4 = (src.C_in + 3) / 4;
        int ksz = src.kH * src.kW;

        // Pack as [oc16, k, ic4, 4_oc, 4_ic] of uvec2 (128B per ic4 = 1 cache line!)
        for (int g = 0; g < oc16; g++) {
            for (int k = 0; k < ksz; k++) {
                for (int i = 0; i < ic4; i++) {
                    for (int lo = 0; lo < 4; lo++) {
                        int o = g * 4 + lo;
                        for (int ii = 0; ii < 4; ii++) {
                            int cin = i * 4 + ii;
                            float col[4] = {0, 0, 0, 0};
                            if (cin < src.C_in) {
                                for (int oo = 0; oo < 4; oo++) {
                                    int cout = o * 4 + oo;
                                    if (cout < src.C_out) {
                                        col[oo] = src.w[size_t(cout) * src.C_in * ksz + size_t(cin) * ksz + k];
                                    }
                                }
                            }
                            w16_u32.push_back(pack_h2(col[0], col[1]));
                            w16_u32.push_back(pack_h2(col[2], col[3]));
                        }
                    }
                }
            }
        }
        for (int o = 0; o < oc16 * 16; o++) {
            biases.push_back(o < src.C_out ? src.b[static_cast<size_t>(o)] : 0.0f);
        }
    };

    auto pack_aff = [&](const VpAffBlock& s, GpuAff& d) {
        pack_conv(s.att0, d.att0);
        pack_conv(s.att3, d.att3);
    };
    auto pack_stage = [&](const std::vector<VpRes2Block>& s, std::vector<GpuBlock>& d) {
        d.resize(s.size());
        for (size_t i = 0; i < s.size(); i++) {
            pack_conv(s[i].conv1, d[i].conv1);
            pack_conv(s[i].convs0, d[i].convs0);
            d[i].has_aff = s[i].has_aff;
            if (s[i].has_aff) pack_aff(s[i].aff, d[i].aff);
            pack_conv(s[i].convs1, d[i].convs1);
            pack_conv(s[i].conv3, d[i].conv3);
            d[i].has_shortcut = s[i].has_shortcut;
            if (s[i].has_shortcut) pack_conv(s[i].shortcut, d[i].shortcut);
        }
    };

    pack_conv(model.stem, stem_);
    pack_stage(model.layer1, layer1_);
    pack_stage(model.layer2, layer2_);
    pack_conv(model.ds1, ds1_);
    pack_aff(model.fuse12, fuse12_);
    pack_stage(model.layer3, layer3_);
    pack_conv(model.ds2, ds2_);
    pack_aff(model.fuse123, fuse123_);
    pack_stage(model.layer4, layer4_);
    pack_conv(model.ds3, ds3_);
    pack_aff(model.fuse1234, fuse1234_);

    if (!upload_dev_local(w16_u32.data(), w16_u32.size() * sizeof(uint32_t), buf_w_)) return false;
    if (!upload_dev_local(biases.data(), biases.size() * sizeof(float), buf_b_)) return false;

    if (!create_buf(size_t(model.pool_dim) * sizeof(float), VK_BUFFER_USAGE_STORAGE_BUFFER_BIT,
                    VK_MEMORY_PROPERTY_HOST_VISIBLE_BIT | VK_MEMORY_PROPERTY_HOST_COHERENT_BIT,
                    VK_MEMORY_PROPERTY_HOST_VISIBLE_BIT, buf_pool_)) return false;

    return ensure_capacity(std::max(initial_max_T, 320));
}

bool VpVkRuntime::ensure_capacity(int need_T) {
    if (max_T_ >= need_T && buf_x_.buf != VK_NULL_HANDLE) return true;
    vkDeviceWaitIdle(device_);
    int cap_T = std::max(need_T, 320);
    VkDeviceSize vec4_sz = 8; // FP16 packed uvec2 (half4) -> half memory & half bandwidth!
    // Max tensor size across all stages: Stage 1 has C4=16, H=80, W=cap_T => 1280 * cap_T uvec2s
    VkDeviceSize main_sz = VkDeviceSize(16) * 80 * cap_T * vec4_sz;
    VkDeviceSize mid_sz  = VkDeviceSize(8) * 80 * cap_T * vec4_sz;
    VkDeviceSize in_sz   = VkDeviceSize(1) * 80 * cap_T * vec4_sz;

    auto mk_dev = [&](VkDeviceSize sz, Buf& b) {
        return create_buf(sz, VK_BUFFER_USAGE_STORAGE_BUFFER_BIT,
                          VK_MEMORY_PROPERTY_DEVICE_LOCAL_BIT, VK_MEMORY_PROPERTY_DEVICE_LOCAL_BIT, b);
    };
    if (!create_buf(in_sz, VK_BUFFER_USAGE_STORAGE_BUFFER_BIT,
                    VK_MEMORY_PROPERTY_HOST_VISIBLE_BIT | VK_MEMORY_PROPERTY_HOST_COHERENT_BIT,
                    VK_MEMORY_PROPERTY_HOST_VISIBLE_BIT, buf_in_)) return false;
    if (!mk_dev(main_sz, buf_x_)) return false;
    if (!mk_dev(main_sz, buf_y_)) return false;
    if (!mk_dev(mid_sz, buf_t_)) return false;
    if (!mk_dev(mid_sz, buf_cat_)) return false;
    if (!mk_dev(mid_sz, buf_aff_)) return false;
    if (!mk_dev(main_sz, buf_sc_)) return false;
    if (!mk_dev(main_sz, buf_fuse_)) return false;

    max_T_ = cap_T;
    cached_T_ = 0;
    return true;
}

VkDescriptorSet VpVkRuntime::alloc_ds(VkDescriptorSetLayout dsl, const std::vector<VkBuffer>& bufs) {
    VkDescriptorSetAllocateInfo ai{VK_STRUCTURE_TYPE_DESCRIPTOR_SET_ALLOCATE_INFO, nullptr, desc_pool_, 1, &dsl};
    VkDescriptorSet ds = VK_NULL_HANDLE;
    if (vkAllocateDescriptorSets(device_, &ai, &ds) != VK_SUCCESS) return VK_NULL_HANDLE;
    std::vector<VkDescriptorBufferInfo> bis(bufs.size());
    std::vector<VkWriteDescriptorSet> ws(bufs.size());
    for (size_t i = 0; i < bufs.size(); i++) {
        bis[i] = {bufs[i], 0, VK_WHOLE_SIZE};
        ws[i] = {VK_STRUCTURE_TYPE_WRITE_DESCRIPTOR_SET, nullptr, ds, static_cast<uint32_t>(i), 0, 1,
                 VK_DESCRIPTOR_TYPE_STORAGE_BUFFER, nullptr, &bis[i], nullptr};
    }
    vkUpdateDescriptorSets(device_, static_cast<uint32_t>(ws.size()), ws.data(), 0, nullptr);
    return ds;
}

void VpVkRuntime::barrier(VkCommandBuffer cmd) {
    VkMemoryBarrier mb{VK_STRUCTURE_TYPE_MEMORY_BARRIER, nullptr, VK_ACCESS_SHADER_WRITE_BIT, VK_ACCESS_SHADER_READ_BIT};
    vkCmdPipelineBarrier(cmd, VK_PIPELINE_STAGE_COMPUTE_SHADER_BIT, VK_PIPELINE_STAGE_COMPUTE_SHADER_BIT,
                         0, 1, &mb, 0, nullptr, 0, nullptr);
}

void VpVkRuntime::dispatch_1x1(VkCommandBuffer cmd, VkBuffer inA, VkBuffer inB, VkBuffer res, VkBuffer outB,
                               int Hin, int Win, int Hout, int Wout, const GpuConv& c,
                               int inA_c4, int inB_c4, int act, int add_res, int inA_off, int inB_off, int out_off) {
    VkDescriptorSet ds = alloc_ds(dsl_6_, {inA, inB, res, outB, buf_w_.buf, buf_b_.buf});
    vkCmdBindPipeline(cmd, VK_PIPELINE_BIND_POINT_COMPUTE, pipe_1x1_);
    vkCmdBindDescriptorSets(cmd, VK_PIPELINE_BIND_POINT_COMPUTE, pl_1x1_, 0, 1, &ds, 0, nullptr);
    int out_c4 = (c.C_out + 3) / 4;
    VpConv1x1PC pc{Hin, Win, Hout, Wout, inA_c4, inB_c4, out_c4, c.stride,
                   c.w_off, c.b_off, act, add_res, inA_off, inB_off, out_off, 0};
    vkCmdPushConstants(cmd, pl_1x1_, VK_SHADER_STAGE_COMPUTE_BIT, 0, sizeof(pc), &pc);
    uint32_t gx = static_cast<uint32_t>((Wout + 15) / 16);
    uint32_t gy = static_cast<uint32_t>((Hout + 3) / 4);
    uint32_t gz = static_cast<uint32_t>(((out_c4 + 3) / 4 + 1) / 2);
    vkCmdDispatch(cmd, gx, gy, gz);
    barrier(cmd);
}

void VpVkRuntime::dispatch_3x3(VkCommandBuffer cmd, VkBuffer inA, VkBuffer inB, VkBuffer outB,
                               int Hin, int Win, int Hout, int Wout, const GpuConv& c,
                               int act, int add_inB, int inA_off, int inB_off, int out_off) {
    VkDescriptorSet ds = alloc_ds(dsl_5_, {inA, inB, outB, buf_w_.buf, buf_b_.buf});
    vkCmdBindPipeline(cmd, VK_PIPELINE_BIND_POINT_COMPUTE, pipe_3x3_);
    vkCmdBindDescriptorSets(cmd, VK_PIPELINE_BIND_POINT_COMPUTE, pl_3x3_, 0, 1, &ds, 0, nullptr);
    int in_c4 = (c.C_in + 3) / 4;
    int out_c4 = (c.C_out + 3) / 4;
    VpConv3x3PC pc{Hin, Win, Hout, Wout, in_c4, out_c4, c.stride, c.w_off,
                   c.b_off, act, add_inB, inA_off, inB_off, out_off};
    vkCmdPushConstants(cmd, pl_3x3_, VK_SHADER_STAGE_COMPUTE_BIT, 0, sizeof(pc), &pc);
    uint32_t gx = static_cast<uint32_t>((Wout + 15) / 16);
    uint32_t gy = static_cast<uint32_t>((Hout + 3) / 4);
    uint32_t gz = static_cast<uint32_t>(((out_c4 + 3) / 4 + 1) / 2);
    vkCmdDispatch(cmd, gx, gy, gz);
    barrier(cmd);
}

bool VpVkRuntime::run(const float* x_t80, int T, std::vector<float>& emb_out) {
    if (!ensure_capacity(T)) return false;

    // Transpose input [T, 80] -> CHW4-FP16 [1, 80, T] of uvec2(half4(val, 0, 0, 0))
    uint32_t* dst = static_cast<uint32_t*>(buf_in_.mapped);
    for (int h = 0; h < 80; h++) {
        uint32_t* row = dst + size_t(h) * T * 2;
        for (int w = 0; w < T; w++) {
            row[w * 2 + 0] = pack_h2(x_t80[size_t(w) * 80 + h], 0.0f);
            row[w * 2 + 1] = 0u;
        }
    }

    if (cached_T_ != T) {
        VP_VK_CHECK(vkResetDescriptorPool(device_, desc_pool_, 0));
        VP_VK_CHECK(vkResetCommandBuffer(cmd_buf_, 0));
        VkCommandBufferBeginInfo bi{VK_STRUCTURE_TYPE_COMMAND_BUFFER_BEGIN_INFO, nullptr, 0, nullptr};
        VP_VK_CHECK(vkBeginCommandBuffer(cmd_buf_, &bi));

        int H1 = 80, W1 = T;
        int H2 = 40, W2 = (W1 + 1) / 2;
        int H3 = 20, W3 = (W2 + 1) / 2;
        int H4 = 10, W4 = (W3 + 1) / 2;

        // 0. Stem: buf_in -> buf_x [32, 80, T] + ReLU
        dispatch_3x3(cmd_buf_, buf_in_.buf, buf_in_.buf, buf_x_.buf, H1, W1, H1, W1, stem_, 1, 0, 0, 0, 0);

        auto run_block = [&](const GpuBlock& B, VkBuffer in_buf, VkBuffer out_buf, int Hin, int Win, int Hout, int Wout) {
            int sub_c4 = B.convs0.C_in / 4; // C_mid / 8
            int in_c4 = B.conv1.C_in / 4;
            // 1. conv1 -> buf_t + Clip20
            dispatch_1x1(cmd_buf_, in_buf, in_buf, in_buf, buf_t_.buf, Hin, Win, Hout, Wout, B.conv1, in_c4, 0, 2, 0, 0, 0, 0);
            // 2. convs0(buf_t[0..sub-1]) -> buf_cat[0..sub-1] + Clip20
            dispatch_3x3(cmd_buf_, buf_t_.buf, buf_t_.buf, buf_cat_.buf, Hout, Wout, Hout, Wout, B.convs0, 2, 0, 0, 0, 0);
            // 3. Branch 1 (y0 + s1 OR AFF(y0, s1)) -> convs1 -> buf_cat[sub..2*sub-1] + Clip20
            if (B.has_aff) {
                dispatch_1x1(cmd_buf_, buf_cat_.buf, buf_t_.buf, buf_t_.buf, buf_aff_.buf,
                             Hout, Wout, Hout, Wout, B.aff.att0, sub_c4, sub_c4, 3, 0, 0, sub_c4, 0);
                dispatch_1x1(cmd_buf_, buf_aff_.buf, buf_cat_.buf, buf_t_.buf, buf_sc_.buf,
                             Hout, Wout, Hout, Wout, B.aff.att3, B.aff.att3.C_in / 4, 0, 4, 0, 0, sub_c4, 0);
                dispatch_3x3(cmd_buf_, buf_sc_.buf, buf_sc_.buf, buf_cat_.buf, Hout, Wout, Hout, Wout, B.convs1, 2, 0, 0, 0, sub_c4);
            } else {
                dispatch_3x3(cmd_buf_, buf_cat_.buf, buf_t_.buf, buf_cat_.buf, Hout, Wout, Hout, Wout, B.convs1, 2, 1, 0, sub_c4, sub_c4);
            }
            // 4. Shortcut + conv3 + residual + Clip20 -> out_buf
            VkBuffer res_buf = in_buf;
            if (B.has_shortcut) {
                dispatch_1x1(cmd_buf_, in_buf, in_buf, in_buf, buf_sc_.buf, Hin, Win, Hout, Wout, B.shortcut, in_c4, 0, 0, 0, 0, 0, 0);
                res_buf = buf_sc_.buf;
            }
            dispatch_1x1(cmd_buf_, buf_cat_.buf, buf_cat_.buf, res_buf, out_buf, Hout, Wout, Hout, Wout, B.conv3, sub_c4 * 2, 0, 2, 1, 0, 0, 0);
        };

        auto run_fuse = [&](const GpuAff& F, VkBuffer a_buf, VkBuffer b_buf, VkBuffer out_buf, int H, int W) {
            int c4 = F.att3.C_out / 4;
            dispatch_1x1(cmd_buf_, a_buf, b_buf, b_buf, buf_aff_.buf, H, W, H, W, F.att0, c4, c4, 3, 0, 0, 0, 0);
            dispatch_1x1(cmd_buf_, buf_aff_.buf, a_buf, b_buf, out_buf, H, W, H, W, F.att3, F.att3.C_in / 4, 0, 4, 0, 0, 0, 0);
        };

        // Stage 1 (3 blocks): buf_x -> buf_y -> buf_x -> buf_fuse (out1!)
        run_block(layer1_[0], buf_x_.buf, buf_y_.buf, H1, W1, H1, W1);
        run_block(layer1_[1], buf_y_.buf, buf_x_.buf, H1, W1, H1, W1);
        run_block(layer1_[2], buf_x_.buf, buf_fuse_.buf, H1, W1, H1, W1);

        // Stage 2 (4 blocks): buf_fuse (out1) -> buf_x -> buf_y -> buf_x -> buf_y (out2!)
        run_block(layer2_[0], buf_fuse_.buf, buf_x_.buf, H1, W1, H2, W2);
        run_block(layer2_[1], buf_x_.buf, buf_y_.buf, H2, W2, H2, W2);
        run_block(layer2_[2], buf_y_.buf, buf_x_.buf, H2, W2, H2, W2);
        run_block(layer2_[3], buf_x_.buf, buf_y_.buf, H2, W2, H2, W2);

        // Fusion 1+2: ds1(buf_fuse=out1) -> buf_sc; fuse12(out2=buf_y, ds1=buf_sc) -> buf_fuse (out12!)
        dispatch_3x3(cmd_buf_, buf_fuse_.buf, buf_fuse_.buf, buf_sc_.buf, H1, W1, H2, W2, ds1_, 0, 0, 0, 0, 0);
        run_fuse(fuse12_, buf_y_.buf, buf_sc_.buf, buf_fuse_.buf, H2, W2);

        // Stage 3 (6 blocks): buf_y (out2) -> buf_x -> ... -> buf_y (out3!)
        run_block(layer3_[0], buf_y_.buf, buf_x_.buf, H2, W2, H3, W3);
        run_block(layer3_[1], buf_x_.buf, buf_y_.buf, H3, W3, H3, W3);
        run_block(layer3_[2], buf_y_.buf, buf_x_.buf, H3, W3, H3, W3);
        run_block(layer3_[3], buf_x_.buf, buf_y_.buf, H3, W3, H3, W3);
        run_block(layer3_[4], buf_y_.buf, buf_x_.buf, H3, W3, H3, W3);
        run_block(layer3_[5], buf_x_.buf, buf_y_.buf, H3, W3, H3, W3);

        // Fusion 1+2+3: ds2(buf_fuse=out12) -> buf_sc; fuse123(out3=buf_y, ds2=buf_sc) -> buf_fuse (out123!)
        dispatch_3x3(cmd_buf_, buf_fuse_.buf, buf_fuse_.buf, buf_sc_.buf, H2, W2, H3, W3, ds2_, 0, 0, 0, 0, 0);
        run_fuse(fuse123_, buf_y_.buf, buf_sc_.buf, buf_fuse_.buf, H3, W3);

        // Stage 4 (3 blocks): buf_y (out3) -> buf_x -> buf_y -> buf_x (out4!)
        run_block(layer4_[0], buf_y_.buf, buf_x_.buf, H3, W3, H4, W4);
        run_block(layer4_[1], buf_x_.buf, buf_y_.buf, H4, W4, H4, W4);
        run_block(layer4_[2], buf_y_.buf, buf_x_.buf, H4, W4, H4, W4);

        // Fusion 1+2+3+4: ds3(buf_fuse=out123) -> buf_sc; fuse1234(out4=buf_x, ds3=buf_sc) -> buf_y (out1234!)
        dispatch_3x3(cmd_buf_, buf_fuse_.buf, buf_fuse_.buf, buf_sc_.buf, H3, W3, H4, W4, ds3_, 0, 0, 0, 0, 0);
        run_fuse(fuse1234_, buf_x_.buf, buf_sc_.buf, buf_y_.buf, H4, W4);

        // Temporal Stats Pooling: buf_y [128, 10, W4] -> buf_pool [10240]
        {
            VkDescriptorSet ds = alloc_ds(dsl_2_, {buf_y_.buf, buf_pool_.buf});
            vkCmdBindPipeline(cmd_buf_, VK_PIPELINE_BIND_POINT_COMPUTE, pipe_pool_);
            vkCmdBindDescriptorSets(cmd_buf_, VK_PIPELINE_BIND_POINT_COMPUTE, pl_pool_, 0, 1, &ds, 0, nullptr);
            VpPoolPC ppc{H4, W4, 128};
            vkCmdPushConstants(cmd_buf_, pl_pool_, VK_SHADER_STAGE_COMPUTE_BIT, 0, sizeof(ppc), &ppc);
            vkCmdDispatch(cmd_buf_, 1, 16, 1);
        }

        VP_VK_CHECK(vkEndCommandBuffer(cmd_buf_));
        cached_T_ = T;
    }

    VP_VK_CHECK(vkResetFences(device_, 1, &fence_));
    VkSubmitInfo si{VK_STRUCTURE_TYPE_SUBMIT_INFO, nullptr, 0, nullptr, nullptr, 1, &cmd_buf_, 0, nullptr};
    VP_VK_CHECK(vkQueueSubmit(queue_, 1, &si, fence_));
    VP_VK_CHECK(vkWaitForFences(device_, 1, &fence_, VK_TRUE, UINT64_MAX));

    vp_run_seg1_gemm(seg1_host_, static_cast<const float*>(buf_pool_.mapped), emb_out);
    return true;
}

void VpVkRuntime::destroy() {
    if (device_ != VK_NULL_HANDLE) {
        vkDeviceWaitIdle(device_);
        destroy_buf(buf_w_); destroy_buf(buf_b_);
        destroy_buf(buf_in_); destroy_buf(buf_x_); destroy_buf(buf_y_);
        destroy_buf(buf_t_); destroy_buf(buf_cat_); destroy_buf(buf_aff_);
        destroy_buf(buf_sc_); destroy_buf(buf_fuse_); destroy_buf(buf_pool_);
        if (pipe_1x1_) { vkDestroyPipeline(device_, pipe_1x1_, nullptr); pipe_1x1_ = VK_NULL_HANDLE; }
        if (pl_1x1_) { vkDestroyPipelineLayout(device_, pl_1x1_, nullptr); pl_1x1_ = VK_NULL_HANDLE; }
        if (pipe_3x3_) { vkDestroyPipeline(device_, pipe_3x3_, nullptr); pipe_3x3_ = VK_NULL_HANDLE; }
        if (pl_3x3_) { vkDestroyPipelineLayout(device_, pl_3x3_, nullptr); pl_3x3_ = VK_NULL_HANDLE; }
        if (pipe_pool_) { vkDestroyPipeline(device_, pipe_pool_, nullptr); pipe_pool_ = VK_NULL_HANDLE; }
        if (pl_pool_) { vkDestroyPipelineLayout(device_, pl_pool_, nullptr); pl_pool_ = VK_NULL_HANDLE; }
        if (dsl_2_) { vkDestroyDescriptorSetLayout(device_, dsl_2_, nullptr); dsl_2_ = VK_NULL_HANDLE; }
        if (dsl_5_) { vkDestroyDescriptorSetLayout(device_, dsl_5_, nullptr); dsl_5_ = VK_NULL_HANDLE; }
        if (dsl_6_) { vkDestroyDescriptorSetLayout(device_, dsl_6_, nullptr); dsl_6_ = VK_NULL_HANDLE; }
        if (desc_pool_) { vkDestroyDescriptorPool(device_, desc_pool_, nullptr); desc_pool_ = VK_NULL_HANDLE; }
        if (fence_) { vkDestroyFence(device_, fence_, nullptr); fence_ = VK_NULL_HANDLE; }
        if (cmd_pool_) { vkDestroyCommandPool(device_, cmd_pool_, nullptr); cmd_pool_ = VK_NULL_HANDLE; }
        vkDestroyDevice(device_, nullptr);
        device_ = VK_NULL_HANDLE;
    }
    if (instance_ != VK_NULL_HANDLE) {
        vkDestroyInstance(instance_, nullptr);
        instance_ = VK_NULL_HANDLE;
    }
    max_T_ = 0;
    cached_T_ = 0;
}
