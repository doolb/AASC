#include "qwen-device.h"
#include "qwen35_vk.h"
#include "llm_shaders_spv.h"

#include <algorithm>
#include <cstdio>
#include <cstdlib>
#include <cstring>

#define LLM_VK_CHECK(x) do { \
    VkResult _r = (x); \
    if (_r != VK_SUCCESS) { fprintf(stderr, "Qwen35Vk err %d at %s:%d\n", _r, __FILE__, __LINE__); return false; } \
} while (0)

namespace {

static uint16_t f32_to_f16(float f) {
    uint32_t x;
    memcpy(&x, &f, 4);
    uint32_t s = (x >> 16) & 0x8000u;
    int32_t e = int32_t((x >> 23) & 0xFFu) - 127 + 15;
    uint32_t m = x & 0x7FFFFFu;
    if (e <= 0) {
        if (e < -10) return static_cast<uint16_t>(s);
        m |= 0x800000u;
        return static_cast<uint16_t>(s | ((m >> (14 - e)) + ((m >> (13 - e)) & 1u)));
    }
    if (e >= 31) return static_cast<uint16_t>(s | 0x7C00u);
    uint32_t r = s | (uint32_t(e) << 10) | (m >> 13);
    if ((m & 0x1FFFu) > 0x1000u || ((m & 0x1FFFu) == 0x1000u && (r & 1u))) r++;
    return static_cast<uint16_t>(r);
}

static uint32_t pack_h2(float a, float b) {
    return uint32_t(f32_to_f16(a)) | (uint32_t(f32_to_f16(b)) << 16);
}

struct GemvPC { int32_t M, K, w_u32_off, zs_off, add_res, x_off, y_off; };
struct GemmPC { int32_t L, M, K, w_u32_off, zs_off, add_res; };
struct RmsPC  { int32_t L, dim, w_off, x_row_off; };
struct ConvPC { int32_t L, D, la_idx; };
struct RecurPC{ int32_t L, la_idx, negA_off, bias_off, norm_off; };
struct QkPC   { int32_t L, start_pos, fa_idx, max_seq, qnorm_off, knorm_off, invfreq_off; };
struct GqaPC  { int32_t L, start_pos, fa_idx, max_seq; };
struct SwiPC  { int32_t N; };
struct ArgPC  { int32_t N, stage; };

VkDescriptorSetLayout mk_ssbo_dsl(VkDevice dev, uint32_t n) {
    std::vector<VkDescriptorSetLayoutBinding> b(n);
    for (uint32_t i = 0; i < n; i++) {
        b[i] = {i, VK_DESCRIPTOR_TYPE_STORAGE_BUFFER, 1, VK_SHADER_STAGE_COMPUTE_BIT, nullptr};
    }
    VkDescriptorSetLayoutCreateInfo ci{VK_STRUCTURE_TYPE_DESCRIPTOR_SET_LAYOUT_CREATE_INFO, nullptr, 0, n, b.data()};
    VkDescriptorSetLayout dsl = VK_NULL_HANDLE;
    if (vkCreateDescriptorSetLayout(dev, &ci, nullptr, &dsl) != VK_SUCCESS) return VK_NULL_HANDLE;
    return dsl;
}

} // namespace

Qwen35VkRuntime::~Qwen35VkRuntime() { destroy(); }

uint32_t Qwen35VkRuntime::find_mem(uint32_t bits, VkMemoryPropertyFlags req, VkMemoryPropertyFlags pref) {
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

bool Qwen35VkRuntime::create_buf(VkDeviceSize sz, VkBufferUsageFlags usage, VkMemoryPropertyFlags req, VkMemoryPropertyFlags pref, Buf& out) {
    destroy_buf(out);
    if (sz < 16) sz = 16;
    VkBufferCreateInfo bci{VK_STRUCTURE_TYPE_BUFFER_CREATE_INFO, nullptr, 0, sz, usage, VK_SHARING_MODE_EXCLUSIVE, 0, nullptr};
    LLM_VK_CHECK(vkCreateBuffer(device_, &bci, nullptr, &out.buf));
    VkMemoryRequirements mr{};
    vkGetBufferMemoryRequirements(device_, out.buf, &mr);
    uint32_t mt = find_mem(mr.memoryTypeBits, req, pref);
    if (mt == UINT32_MAX) return false;
    VkMemoryAllocateInfo mai{VK_STRUCTURE_TYPE_MEMORY_ALLOCATE_INFO, nullptr, mr.size, mt};
    LLM_VK_CHECK(vkAllocateMemory(device_, &mai, nullptr, &out.mem));
    LLM_VK_CHECK(vkBindBufferMemory(device_, out.buf, out.mem, 0));
    out.size = sz;
    if (req & VK_MEMORY_PROPERTY_HOST_VISIBLE_BIT) {
        LLM_VK_CHECK(vkMapMemory(device_, out.mem, 0, sz, 0, &out.mapped));
    }
    return true;
}

void Qwen35VkRuntime::destroy_buf(Buf& b) {
    if (b.mapped) { vkUnmapMemory(device_, b.mem); b.mapped = nullptr; }
    if (b.buf) { vkDestroyBuffer(device_, b.buf, nullptr); b.buf = VK_NULL_HANDLE; }
    if (b.mem) { vkFreeMemory(device_, b.mem, nullptr); b.mem = VK_NULL_HANDLE; }
    b.size = 0;
}

bool Qwen35VkRuntime::upload_dev_local(const void* data, VkDeviceSize sz, Buf& dst) {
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
    LLM_VK_CHECK(vkResetCommandBuffer(cmd_buf_, 0));
    VkCommandBufferBeginInfo bi{VK_STRUCTURE_TYPE_COMMAND_BUFFER_BEGIN_INFO, nullptr, VK_COMMAND_BUFFER_USAGE_ONE_TIME_SUBMIT_BIT, nullptr};
    LLM_VK_CHECK(vkBeginCommandBuffer(cmd_buf_, &bi));
    VkBufferCopy reg{0, 0, sz};
    vkCmdCopyBuffer(cmd_buf_, stg.buf, dst.buf, 1, &reg);
    LLM_VK_CHECK(vkEndCommandBuffer(cmd_buf_));
    LLM_VK_CHECK(vkResetFences(device_, 1, &fence_));
    VkSubmitInfo si{VK_STRUCTURE_TYPE_SUBMIT_INFO, nullptr, 0, nullptr, nullptr, 1, &cmd_buf_, 0, nullptr};
    LLM_VK_CHECK(vkQueueSubmit(queue_, 1, &si, fence_));
    LLM_VK_CHECK(vkWaitForFences(device_, 1, &fence_, VK_TRUE, UINT64_MAX));
    destroy_buf(stg);
    return true;
}

bool Qwen35VkRuntime::create_pipe(const uint32_t* spv, size_t bytes, VkDescriptorSetLayout dsl, uint32_t pc_sz, VkPipelineLayout& pl, VkPipeline& p) {
    VkShaderModuleCreateInfo smci{VK_STRUCTURE_TYPE_SHADER_MODULE_CREATE_INFO, nullptr, 0, bytes, spv};
    VkShaderModule sm = VK_NULL_HANDLE;
    LLM_VK_CHECK(vkCreateShaderModule(device_, &smci, nullptr, &sm));
    VkPushConstantRange pcr{VK_SHADER_STAGE_COMPUTE_BIT, 0, pc_sz};
    VkPipelineLayoutCreateInfo plci{VK_STRUCTURE_TYPE_PIPELINE_LAYOUT_CREATE_INFO, nullptr, 0, 1, &dsl, 1, &pcr};
    LLM_VK_CHECK(vkCreatePipelineLayout(device_, &plci, nullptr, &pl));
    VkComputePipelineCreateInfo cpci{VK_STRUCTURE_TYPE_COMPUTE_PIPELINE_CREATE_INFO, nullptr, 0,
        {VK_STRUCTURE_TYPE_PIPELINE_SHADER_STAGE_CREATE_INFO, nullptr, 0, VK_SHADER_STAGE_COMPUTE_BIT, sm, "main", nullptr},
        pl, VK_NULL_HANDLE, -1};
    VkResult r = vkCreateComputePipelines(device_, VK_NULL_HANDLE, 1, &cpci, nullptr, &p);
    vkDestroyShaderModule(device_, sm, nullptr);
    LLM_VK_CHECK(r);
    return true;
}

VkDescriptorSet Qwen35VkRuntime::alloc_ds(VkDescriptorSetLayout dsl, const std::vector<VkBuffer>& bufs) {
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

bool Qwen35VkRuntime::init(const Qwen35Model& model, int max_seq, int max_prefill, const char* force_kernel) {
    destroy();
    model_ = &model;
    base_max_seq_ = max_seq;
    max_seq_ = max_seq;
    max_prefill_ = max_prefill;
    strncpy(kernel_name_, "v3-uvec4", sizeof(kernel_name_) - 1);

    VkApplicationInfo ai{VK_STRUCTURE_TYPE_APPLICATION_INFO, nullptr, "qwen35_vk", 1, "e", 1, VK_API_VERSION_1_1};
    VkInstanceCreateInfo ici{VK_STRUCTURE_TYPE_INSTANCE_CREATE_INFO, nullptr, 0, &ai, 0, nullptr, 0, nullptr};
    LLM_VK_CHECK(vkCreateInstance(&ici, nullptr, &instance_));

    uint32_t dc = 0;
    vkEnumeratePhysicalDevices(instance_, &dc, nullptr);
    if (dc == 0) return false;
    std::vector<VkPhysicalDevice> devs(dc);
    vkEnumeratePhysicalDevices(instance_, &dc, devs.data());
    phys_dev_ = qwen_device::select(devs, &local_bytes_);
    if (!phys_dev_) return false;

    VkPhysicalDeviceProperties props{};
    vkGetPhysicalDeviceProperties(phys_dev_, &props);
    strncpy(device_name_, props.deviceName, sizeof(device_name_) - 1);
    max_storage_buffer_range_ = props.limits.maxStorageBufferRange;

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
    VkDeviceCreateInfo dci{VK_STRUCTURE_TYPE_DEVICE_CREATE_INFO, nullptr, 0, 1, &qci, 0, nullptr, 0, nullptr, nullptr};
    LLM_VK_CHECK(vkCreateDevice(phys_dev_, &dci, nullptr, &device_));
    vkGetDeviceQueue(device_, queue_family_, 0, &queue_);

    VkCommandPoolCreateInfo cpci{VK_STRUCTURE_TYPE_COMMAND_POOL_CREATE_INFO, nullptr, VK_COMMAND_POOL_CREATE_RESET_COMMAND_BUFFER_BIT, queue_family_};
    LLM_VK_CHECK(vkCreateCommandPool(device_, &cpci, nullptr, &cmd_pool_));
    VkCommandBufferAllocateInfo cbai{VK_STRUCTURE_TYPE_COMMAND_BUFFER_ALLOCATE_INFO, nullptr, cmd_pool_, VK_COMMAND_BUFFER_LEVEL_PRIMARY, 1};
    LLM_VK_CHECK(vkAllocateCommandBuffers(device_, &cbai, &cmd_buf_));
    VkFenceCreateInfo fci{VK_STRUCTURE_TYPE_FENCE_CREATE_INFO, nullptr, 0};
    LLM_VK_CHECK(vkCreateFence(device_, &fci, nullptr, &fence_));

    VkDescriptorPoolSize dps{VK_DESCRIPTOR_TYPE_STORAGE_BUFFER, 512};
    VkDescriptorPoolCreateInfo dpci{VK_STRUCTURE_TYPE_DESCRIPTOR_POOL_CREATE_INFO, nullptr, 0, 128, 1, &dps};
    LLM_VK_CHECK(vkCreateDescriptorPool(device_, &dpci, nullptr, &desc_pool_));

    dsl_2_ = mk_ssbo_dsl(device_, 2);
    dsl_3_ = mk_ssbo_dsl(device_, 3);
    dsl_4_ = mk_ssbo_dsl(device_, 4);
    dsl_5_ = mk_ssbo_dsl(device_, 5);
    dsl_7_ = mk_ssbo_dsl(device_, 7);
    dsl_8_ = mk_ssbo_dsl(device_, 8);

    // 按 Intel 桌面及 Vulkan Compute Subgroup 算术能力选择 v2 内核；支持 AASC_LLM_KERNEL=v2|v3|auto 显式覆盖
    const char* req_kernel = (force_kernel && *force_kernel) ? force_kernel : std::getenv("AASC_LLM_KERNEL");
    bool has_subgroup = false;
    if (props.apiVersion >= VK_API_VERSION_1_1) {
        VkPhysicalDeviceSubgroupProperties sg{VK_STRUCTURE_TYPE_PHYSICAL_DEVICE_SUBGROUP_PROPERTIES, nullptr};
        VkPhysicalDeviceProperties2 props2{VK_STRUCTURE_TYPE_PHYSICAL_DEVICE_PROPERTIES_2, &sg};
        vkGetPhysicalDeviceProperties2(phys_dev_, &props2);
        const VkSubgroupFeatureFlags need = VK_SUBGROUP_FEATURE_BASIC_BIT | VK_SUBGROUP_FEATURE_ARITHMETIC_BIT;
        has_subgroup = ((sg.supportedStages & VK_SHADER_STAGE_COMPUTE_BIT) != 0) &&
                       ((sg.supportedOperations & need) == need) &&
                       (sg.subgroupSize >= 8u);
    }
    bool want_v2 = false;
    if (req_kernel && strcmp(req_kernel, "v3") == 0) {
        want_v2 = false;
    } else if (req_kernel && strcmp(req_kernel, "v2") == 0) {
        want_v2 = has_subgroup;
    } else {
        want_v2 = (props.vendorID == 0x8086u) && has_subgroup;
    }

    bool use_v2 = false;
    if (want_v2) {
        if (create_pipe(spv_llm_q4_gemv_v2, sizeof(spv_llm_q4_gemv_v2), dsl_4_, sizeof(GemvPC), pl_gemv_, pipe_gemv_) &&
            create_pipe(spv_llm_q4_gemm_v2, sizeof(spv_llm_q4_gemm_v2), dsl_4_, sizeof(GemmPC), pl_gemm_, pipe_gemm_)) {
            use_v2 = true;
            strncpy(kernel_name_, "v2-intel-subgroup", sizeof(kernel_name_) - 1);
        } else {
            // v2 管线创建失败时清理并回退 v3，确保不破坏其他 GPU 可用性
            if (pipe_gemv_) { vkDestroyPipeline(device_, pipe_gemv_, nullptr); pipe_gemv_ = VK_NULL_HANDLE; }
            if (pl_gemv_) { vkDestroyPipelineLayout(device_, pl_gemv_, nullptr); pl_gemv_ = VK_NULL_HANDLE; }
            if (pipe_gemm_) { vkDestroyPipeline(device_, pipe_gemm_, nullptr); pipe_gemm_ = VK_NULL_HANDLE; }
            if (pl_gemm_) { vkDestroyPipelineLayout(device_, pl_gemm_, nullptr); pl_gemm_ = VK_NULL_HANDLE; }
        }
    }
    if (!use_v2) {
        if (!create_pipe(spv_llm_q4_gemv, sizeof(spv_llm_q4_gemv), dsl_4_, sizeof(GemvPC), pl_gemv_, pipe_gemv_)) return false;
        if (!create_pipe(spv_llm_q4_gemm, sizeof(spv_llm_q4_gemm), dsl_4_, sizeof(GemmPC), pl_gemm_, pipe_gemm_)) return false;
        strncpy(kernel_name_, "v3-uvec4", sizeof(kernel_name_) - 1);
    }
    if (!create_pipe(spv_llm_rmsnorm, sizeof(spv_llm_rmsnorm), dsl_3_, sizeof(RmsPC), pl_rms_, pipe_rms_)) return false;
    if (!create_pipe(spv_llm_deltanet_conv, sizeof(spv_llm_deltanet_conv), dsl_4_, sizeof(ConvPC), pl_conv_, pipe_conv_)) return false;
    if (!create_pipe(spv_llm_deltanet_recur, sizeof(spv_llm_deltanet_recur), dsl_7_, sizeof(RecurPC), pl_recur_, pipe_recur_)) return false;
    if (!create_pipe(spv_llm_qk_rope, sizeof(spv_llm_qk_rope), dsl_8_, sizeof(QkPC), pl_qk_, pipe_qk_)) return false;
    if (!create_pipe(spv_llm_gqa_attn, sizeof(spv_llm_gqa_attn), dsl_5_, sizeof(GqaPC), pl_gqa_, pipe_gqa_)) return false;
    if (!create_pipe(spv_llm_swiglu, sizeof(spv_llm_swiglu), dsl_2_, sizeof(SwiPC), pl_swiglu_, pipe_swiglu_)) return false;
    if (!create_pipe(spv_llm_argmax, sizeof(spv_llm_argmax), dsl_3_, sizeof(ArgPC), pl_argmax_, pipe_argmax_)) return false;

    if (!create_pipe(spv_llm_deepstack, sizeof(spv_llm_deepstack), dsl_2_, sizeof(SwiPC) * 2, pl_deepstack_, pipe_deepstack_)) return false;

    // Pack weights into 3 banks (< 128 MB each for universal Vulkan 1.1 compatibility!)
    std::vector<uint8_t> w_host[3];
    std::vector<uint32_t> zs_host[3]; // packHalf2x16(zero_adj, scale) -> half bandwidth!
    w_host[0].reserve(130 * 1024 * 1024);
    w_host[1].reserve(130 * 1024 * 1024);
    w_host[2].reserve(130 * 1024 * 1024);

    auto pack_q4 = [&](const Q4Linear& src, int bank) -> GpuQ4 {
        GpuQ4 g;
        g.M = src.out_c;
        g.K = src.in_c;
        g.bank = bank;
        auto& wb = w_host[bank];
        auto& zsb = zs_host[bank];
        g.w_u4_off = static_cast<int>(wb.size() / 4); // uint32 offset!
        g.zs_off = static_cast<int>(zsb.size());

        size_t old_w = wb.size();
        wb.resize(old_w + src.q4_bytes);
        memcpy(wb.data() + old_w, src.q4_ptr(model.weight_base()), src.q4_bytes);

        size_t num_groups = size_t(src.out_c) * (src.in_c / 64);
        size_t old_z = zsb.size();
        zsb.resize(old_z + num_groups);
        for (size_t i = 0; i < num_groups; i++) {
            float offset = 0.0f, scale = 0.0f;
            src.read_alpha(model.weight_base(), i, offset, scale);
            zsb[old_z + i] = pack_h2(offset - 8.0f * scale, scale);
        }
        return g;
    };

    std::vector<float> norms_host, conv_w_host, la_params_host;
    auto push_f = [](std::vector<float>& dst, const std::vector<float>& src) -> int {
        int off = static_cast<int>(dst.size());
        dst.insert(dst.end(), src.begin(), src.end());
        return off;
    };

    layers_.resize(Qwen35Model::NUM_LAYERS);
    for (int i = 0; i < Qwen35Model::NUM_LAYERS; i++) {
        const auto& L = model.layers[i];
        auto& G = layers_[i];
        int bank = (i < 12) ? 0 : 1;
        G.is_full_attn = L.is_full_attn;
        G.input_norm_off = push_f(norms_host, L.input_norm);
        G.post_attn_norm_off = push_f(norms_host, L.post_attn_norm);

        if (!L.is_full_attn) {
            G.in_proj_qkv = pack_q4(L.in_proj_qkv, bank);
            G.in_proj_a   = pack_q4(L.in_proj_a, bank);
            G.in_proj_b   = pack_q4(L.in_proj_b, bank);
            G.in_proj_z   = pack_q4(L.in_proj_z, bank);
            G.out_proj    = pack_q4(L.out_proj, bank);
            push_f(conv_w_host, L.conv1d_w);
            G.negA_off    = push_f(la_params_host, L.neg_A);
            G.bias_off    = push_f(la_params_host, L.dt_bias);
            G.la_norm_off = push_f(la_params_host, L.la_norm);
        } else {
            G.q_proj = pack_q4(L.q_proj, bank);
            G.k_proj = pack_q4(L.k_proj, bank);
            G.v_proj = pack_q4(L.v_proj, bank);
            G.o_proj = pack_q4(L.o_proj, bank);
            G.q_norm_off = push_f(norms_host, L.q_norm);
            G.k_norm_off = push_f(norms_host, L.k_norm);
        }
        G.gate_proj = pack_q4(L.gate_proj, bank);
        G.up_proj   = pack_q4(L.up_proj, bank);
        G.down_proj = pack_q4(L.down_proj, bank);
    }

    final_norm_off_ = push_f(norms_host, model.final_norm);
    invfreq_off_ = static_cast<int>(norms_host.size());
    norms_host.insert(norms_host.end(), model.rope_inv_freq, model.rope_inv_freq + Qwen35Model::FA_ROPE_DIM / 2);
    angles_off_ = static_cast<int>(norms_host.size());
    norms_host.resize(norms_host.size() + size_t(max_prefill_) * 32);
    lm_head_ = pack_q4(model.lm_head, 2);

    // Upload all weight banks to device-local GPU memory
    for (int b = 0; b < 3; b++) {
        if (!upload_dev_local(w_host[b].data(), w_host[b].size(), buf_w_[b])) return false;
        if (!upload_dev_local(zs_host[b].data(), zs_host[b].size() * sizeof(uint32_t), buf_zs_[b])) return false;
        w_host[b].clear(); w_host[b].shrink_to_fit();
        zs_host[b].clear(); zs_host[b].shrink_to_fit();
    }
    if (!upload_dev_local(norms_host.data(), norms_host.size() * sizeof(float), buf_norms_)) return false;
    if (!upload_dev_local(conv_w_host.data(), conv_w_host.size() * sizeof(float), buf_conv_w_)) return false;
    if (!upload_dev_local(la_params_host.data(), la_params_host.size() * sizeof(float), buf_la_params_)) return false;

    auto mk_dev = [&](VkDeviceSize sz, Buf& b) {
        return create_buf(sz, VK_BUFFER_USAGE_STORAGE_BUFFER_BIT | VK_BUFFER_USAGE_TRANSFER_DST_BIT | VK_BUFFER_USAGE_TRANSFER_SRC_BIT,
                          VK_MEMORY_PROPERTY_DEVICE_LOCAL_BIT, VK_MEMORY_PROPERTY_DEVICE_LOCAL_BIT, b);
    };
    auto mk_host = [&](VkDeviceSize sz, Buf& b) {
        return create_buf(sz, VK_BUFFER_USAGE_STORAGE_BUFFER_BIT | VK_BUFFER_USAGE_TRANSFER_SRC_BIT | VK_BUFFER_USAGE_TRANSFER_DST_BIT,
                          VK_MEMORY_PROPERTY_HOST_VISIBLE_BIT | VK_MEMORY_PROPERTY_HOST_COHERENT_BIT,
                          VK_MEMORY_PROPERTY_DEVICE_LOCAL_BIT, b);
    };

    // Persistent states
    if (!mk_dev(size_t(18) * 6144 * 3 * sizeof(float), buf_conv_state_)) return false;
    if (!mk_dev(size_t(18) * 16 * 128 * 128 * sizeof(float), buf_rnn_state_)) return false;
    if (!mk_dev(size_t(6) * max_seq_ * 2 * 256 * sizeof(float), buf_k_cache_)) return false;
    if (!mk_dev(size_t(6) * max_seq_ * 2 * 256 * sizeof(float), buf_v_cache_)) return false;

    // Activation scratch buffers
    size_t mp = static_cast<size_t>(max_prefill_);
    if (!mk_host(mp * 1024 * sizeof(float), buf_x_host_)) return false;
    if (!mk_host(mp * 32 * sizeof(float), buf_angles_)) return false;
    if (!mk_host(mp * 3 * 1024 * sizeof(float), buf_deepstack_)) return false;
    if (!mk_dev(mp * 1024 * sizeof(float), buf_x_)) return false;
    if (!mk_dev(mp * 1024 * sizeof(float), buf_norm_)) return false;
    if (!mk_dev(mp * 6144 * sizeof(float), buf_qkv_)) return false;
    if (!mk_dev(mp * 6144 * sizeof(float), buf_conv_out_)) return false;
    if (!mk_dev(mp * 16 * sizeof(float), buf_a_)) return false;
    if (!mk_dev(mp * 16 * sizeof(float), buf_b_)) return false;
    if (!mk_dev(mp * 2048 * sizeof(float), buf_z_)) return false;
    if (!mk_dev(mp * 2048 * sizeof(float), buf_q_)) return false;
    if (!mk_dev(mp * 2048 * sizeof(float), buf_gate_attn_)) return false;
    if (!mk_dev(mp * 512 * sizeof(float), buf_k_)) return false;
    if (!mk_dev(mp * 512 * sizeof(float), buf_v_)) return false;
    if (!mk_dev(mp * 2048 * sizeof(float), buf_attn_out_)) return false;
    if (!mk_dev(mp * 3584 * sizeof(float), buf_mlp_gate_)) return false;
    if (!mk_dev(mp * 3584 * sizeof(float), buf_mlp_up_)) return false;
    if (!mk_host(size_t(Qwen35Model::VOCAB) * sizeof(float), buf_logits_)) return false;
    if (!mk_host(1024 * sizeof(float), buf_pval_)) return false;
    if (!mk_host(1024 * sizeof(int32_t), buf_pidx_)) return false;

    // Pre-allocate all persistent descriptor sets ONCE!
    ds_deepstack_ = alloc_ds(dsl_2_, {buf_x_.buf, buf_deepstack_.buf});
    ds_rms_in_ = alloc_ds(dsl_3_, {buf_x_.buf, buf_norm_.buf, buf_norms_.buf});
    ds_conv_   = alloc_ds(dsl_4_, {buf_qkv_.buf, buf_conv_out_.buf, buf_conv_state_.buf, buf_conv_w_.buf});
    ds_recur_  = alloc_ds(dsl_7_, {buf_conv_out_.buf, buf_a_.buf, buf_b_.buf, buf_z_.buf, buf_rnn_state_.buf, buf_attn_out_.buf, buf_la_params_.buf});
    ds_qk_     = alloc_ds(dsl_8_, {buf_qkv_.buf, buf_k_.buf, buf_v_.buf, buf_q_.buf, buf_gate_attn_.buf, buf_k_cache_.buf, buf_v_cache_.buf, buf_norms_.buf});
    ds_gqa_    = alloc_ds(dsl_5_, {buf_q_.buf, buf_gate_attn_.buf, buf_k_cache_.buf, buf_v_cache_.buf, buf_attn_out_.buf});
    ds_swiglu_ = alloc_ds(dsl_2_, {buf_mlp_gate_.buf, buf_mlp_up_.buf});
    ds_argmax_ = alloc_ds(dsl_3_, {buf_logits_.buf, buf_pval_.buf, buf_pidx_.buf});

    for (int b = 0; b < 2; b++) {
        ds_lin_norm_qkv_[b]  = alloc_ds(dsl_4_, {buf_norm_.buf, buf_qkv_.buf, buf_w_[b].buf, buf_zs_[b].buf});
        ds_lin_norm_a_[b]    = alloc_ds(dsl_4_, {buf_norm_.buf, buf_a_.buf, buf_w_[b].buf, buf_zs_[b].buf});
        ds_lin_norm_b_[b]    = alloc_ds(dsl_4_, {buf_norm_.buf, buf_b_.buf, buf_w_[b].buf, buf_zs_[b].buf});
        ds_lin_norm_z_[b]    = alloc_ds(dsl_4_, {buf_norm_.buf, buf_z_.buf, buf_w_[b].buf, buf_zs_[b].buf});
        ds_lin_attn_x_[b]    = alloc_ds(dsl_4_, {buf_attn_out_.buf, buf_x_.buf, buf_w_[b].buf, buf_zs_[b].buf});
        ds_lin_norm_k_[b]    = alloc_ds(dsl_4_, {buf_norm_.buf, buf_k_.buf, buf_w_[b].buf, buf_zs_[b].buf});
        ds_lin_norm_v_[b]    = alloc_ds(dsl_4_, {buf_norm_.buf, buf_v_.buf, buf_w_[b].buf, buf_zs_[b].buf});
        ds_lin_norm_gate_[b] = alloc_ds(dsl_4_, {buf_norm_.buf, buf_mlp_gate_.buf, buf_w_[b].buf, buf_zs_[b].buf});
        ds_lin_norm_up_[b]   = alloc_ds(dsl_4_, {buf_norm_.buf, buf_mlp_up_.buf, buf_w_[b].buf, buf_zs_[b].buf});
        ds_lin_gate_x_[b]    = alloc_ds(dsl_4_, {buf_mlp_gate_.buf, buf_x_.buf, buf_w_[b].buf, buf_zs_[b].buf});
    }
    ds_lin_lm_ = alloc_ds(dsl_4_, {buf_norm_.buf, buf_logits_.buf, buf_w_[2].buf, buf_zs_[2].buf});

    reset_state();
    return true;
}

void Qwen35VkRuntime::update_kv_descriptors() {
    if (!device_ || !ds_qk_ || !ds_gqa_) return;
    VkDescriptorBufferInfo bi_k{buf_k_cache_.buf, 0, VK_WHOLE_SIZE};
    VkDescriptorBufferInfo bi_v{buf_v_cache_.buf, 0, VK_WHOLE_SIZE};
    VkWriteDescriptorSet ws[4] = {
        {VK_STRUCTURE_TYPE_WRITE_DESCRIPTOR_SET, nullptr, ds_qk_, 5, 0, 1, VK_DESCRIPTOR_TYPE_STORAGE_BUFFER, nullptr, &bi_k, nullptr},
        {VK_STRUCTURE_TYPE_WRITE_DESCRIPTOR_SET, nullptr, ds_qk_, 6, 0, 1, VK_DESCRIPTOR_TYPE_STORAGE_BUFFER, nullptr, &bi_v, nullptr},
        {VK_STRUCTURE_TYPE_WRITE_DESCRIPTOR_SET, nullptr, ds_gqa_, 2, 0, 1, VK_DESCRIPTOR_TYPE_STORAGE_BUFFER, nullptr, &bi_k, nullptr},
        {VK_STRUCTURE_TYPE_WRITE_DESCRIPTOR_SET, nullptr, ds_gqa_, 3, 0, 1, VK_DESCRIPTOR_TYPE_STORAGE_BUFFER, nullptr, &bi_v, nullptr},
    };
    vkUpdateDescriptorSets(device_, 4, ws, 0, nullptr);
}

bool Qwen35VkRuntime::ensure_kv_capacity(int needed_seq, int valid_seq_to_preserve) {
    if (!device_) return false;
    if (needed_seq <= max_seq_) return true;
    constexpr int kMaxModelContext = 262144;
    if (needed_seq > kMaxModelContext) return false;

    int target = std::max(max_seq_, 1);
    while (target < needed_seq) {
        target = (target >= kMaxModelContext / 2) ? kMaxModelContext : (target * 2);
    }

    const VkDeviceSize token_bytes = VkDeviceSize(2) * 256 * sizeof(float);
    const VkDeviceSize new_bytes = VkDeviceSize(6) * target * token_bytes;
    if (max_storage_buffer_range_ > 0 && new_bytes > max_storage_buffer_range_) {
        fprintf(stderr, "KV cache size %llu exceeds maxStorageBufferRange %llu\n",
                static_cast<unsigned long long>(new_bytes),
                static_cast<unsigned long long>(max_storage_buffer_range_));
        return false;
    }

    Buf new_k, new_v;
    const VkBufferUsageFlags usage = VK_BUFFER_USAGE_STORAGE_BUFFER_BIT | VK_BUFFER_USAGE_TRANSFER_DST_BIT | VK_BUFFER_USAGE_TRANSFER_SRC_BIT;
    if (!create_buf(new_bytes, usage, VK_MEMORY_PROPERTY_DEVICE_LOCAL_BIT, VK_MEMORY_PROPERTY_DEVICE_LOCAL_BIT, new_k) ||
        !create_buf(new_bytes, usage, VK_MEMORY_PROPERTY_DEVICE_LOCAL_BIT, VK_MEMORY_PROPERTY_DEVICE_LOCAL_BIT, new_v)) {
        destroy_buf(new_k);
        destroy_buf(new_v);
        return false;
    }

    // 仅在 decode 期间扩容时迁移已有 KV，prefill 前直接重建清零
    const int preserve = std::min(std::max(valid_seq_to_preserve, 0), max_seq_);
    if (preserve > 0) {
        VkBufferCopy regions[6];
        const VkDeviceSize old_layer_bytes = VkDeviceSize(max_seq_) * token_bytes;
        const VkDeviceSize new_layer_bytes = VkDeviceSize(target) * token_bytes;
        const VkDeviceSize copy_bytes = VkDeviceSize(preserve) * token_bytes;
        for (int fa = 0; fa < 6; fa++) {
            regions[fa] = {VkDeviceSize(fa) * old_layer_bytes, VkDeviceSize(fa) * new_layer_bytes, copy_bytes};
        }
        vkResetCommandBuffer(cmd_buf_, 0);
        VkCommandBufferBeginInfo bi{VK_STRUCTURE_TYPE_COMMAND_BUFFER_BEGIN_INFO, nullptr, VK_COMMAND_BUFFER_USAGE_ONE_TIME_SUBMIT_BIT, nullptr};
        if (vkBeginCommandBuffer(cmd_buf_, &bi) != VK_SUCCESS) {
            destroy_buf(new_k); destroy_buf(new_v);
            return false;
        }
        vkCmdCopyBuffer(cmd_buf_, buf_k_cache_.buf, new_k.buf, 6, regions);
        vkCmdCopyBuffer(cmd_buf_, buf_v_cache_.buf, new_v.buf, 6, regions);
        vkEndCommandBuffer(cmd_buf_);
        vkResetFences(device_, 1, &fence_);
        VkSubmitInfo si{VK_STRUCTURE_TYPE_SUBMIT_INFO, nullptr, 0, nullptr, nullptr, 1, &cmd_buf_, 0, nullptr};
        if (vkQueueSubmit(queue_, 1, &si, fence_) != VK_SUCCESS ||
            vkWaitForFences(device_, 1, &fence_, VK_TRUE, UINT64_MAX) != VK_SUCCESS) {
            destroy_buf(new_k); destroy_buf(new_v);
            return false;
        }
    }

    destroy_buf(buf_k_cache_);
    destroy_buf(buf_v_cache_);
    buf_k_cache_ = new_k;
    buf_v_cache_ = new_v;
    max_seq_ = target;
    update_kv_descriptors();
    return true;
}

void Qwen35VkRuntime::reset_state() {
    if (!device_) return;
    // 上一次若因超长上下文扩容超过 8192，在下次请求开始时自动回缩至基础容量，释放多余显存
    const int shrink_threshold = std::max(base_max_seq_, 8192);
    if (max_seq_ > shrink_threshold) {
        const VkDeviceSize base_bytes = VkDeviceSize(6) * base_max_seq_ * 2 * 256 * sizeof(float);
        const VkBufferUsageFlags usage = VK_BUFFER_USAGE_STORAGE_BUFFER_BIT | VK_BUFFER_USAGE_TRANSFER_DST_BIT | VK_BUFFER_USAGE_TRANSFER_SRC_BIT;
        Buf shrunk_k, shrunk_v;
        if (create_buf(base_bytes, usage, VK_MEMORY_PROPERTY_DEVICE_LOCAL_BIT, VK_MEMORY_PROPERTY_DEVICE_LOCAL_BIT, shrunk_k) &&
            create_buf(base_bytes, usage, VK_MEMORY_PROPERTY_DEVICE_LOCAL_BIT, VK_MEMORY_PROPERTY_DEVICE_LOCAL_BIT, shrunk_v)) {
            destroy_buf(buf_k_cache_);
            destroy_buf(buf_v_cache_);
            buf_k_cache_ = shrunk_k;
            buf_v_cache_ = shrunk_v;
            max_seq_ = base_max_seq_;
            update_kv_descriptors();
        } else {
            destroy_buf(shrunk_k);
            destroy_buf(shrunk_v);
        }
    }
    vkResetCommandBuffer(cmd_buf_, 0);
    VkCommandBufferBeginInfo bi{VK_STRUCTURE_TYPE_COMMAND_BUFFER_BEGIN_INFO, nullptr, VK_COMMAND_BUFFER_USAGE_ONE_TIME_SUBMIT_BIT, nullptr};
    vkBeginCommandBuffer(cmd_buf_, &bi);
    vkCmdFillBuffer(cmd_buf_, buf_conv_state_.buf, 0, VK_WHOLE_SIZE, 0);
    vkCmdFillBuffer(cmd_buf_, buf_rnn_state_.buf, 0, VK_WHOLE_SIZE, 0);
    vkCmdFillBuffer(cmd_buf_, buf_k_cache_.buf, 0, VK_WHOLE_SIZE, 0);
    vkCmdFillBuffer(cmd_buf_, buf_v_cache_.buf, 0, VK_WHOLE_SIZE, 0);
    vkEndCommandBuffer(cmd_buf_);
    vkResetFences(device_, 1, &fence_);
    VkSubmitInfo si{VK_STRUCTURE_TYPE_SUBMIT_INFO, nullptr, 0, nullptr, nullptr, 1, &cmd_buf_, 0, nullptr};
    vkQueueSubmit(queue_, 1, &si, fence_);
    vkWaitForFences(device_, 1, &fence_, VK_TRUE, UINT64_MAX);
}

void Qwen35VkRuntime::barrier(VkCommandBuffer cmd) {
    VkMemoryBarrier mb{VK_STRUCTURE_TYPE_MEMORY_BARRIER, nullptr, VK_ACCESS_SHADER_WRITE_BIT, VK_ACCESS_SHADER_READ_BIT | VK_ACCESS_SHADER_WRITE_BIT};
    vkCmdPipelineBarrier(cmd, VK_PIPELINE_STAGE_COMPUTE_SHADER_BIT, VK_PIPELINE_STAGE_COMPUTE_SHADER_BIT,
                         0, 1, &mb, 0, nullptr, 0, nullptr);
}

void Qwen35VkRuntime::cmd_linear(VkCommandBuffer cmd, const GpuQ4& W, VkDescriptorSet ds_gemv, VkDescriptorSet ds_gemm,
                                 int L, bool add_res, int x_row_off_for_l1) {
    if (L == 1) {
        vkCmdBindPipeline(cmd, VK_PIPELINE_BIND_POINT_COMPUTE, pipe_gemv_);
        vkCmdBindDescriptorSets(cmd, VK_PIPELINE_BIND_POINT_COMPUTE, pl_gemv_, 0, 1, &ds_gemv, 0, nullptr);
        GemvPC pc{W.M, W.K, W.w_u4_off, W.zs_off, add_res ? 1 : 0, x_row_off_for_l1 * (W.K / 4), 0};
        vkCmdPushConstants(cmd, pl_gemv_, VK_SHADER_STAGE_COMPUTE_BIT, 0, sizeof(pc), &pc);
        vkCmdDispatch(cmd, static_cast<uint32_t>((W.M + 3) / 4), 1, 1);
    } else {
        vkCmdBindPipeline(cmd, VK_PIPELINE_BIND_POINT_COMPUTE, pipe_gemm_);
        vkCmdBindDescriptorSets(cmd, VK_PIPELINE_BIND_POINT_COMPUTE, pl_gemm_, 0, 1, &ds_gemm, 0, nullptr);
        GemmPC pc{L, W.M, W.K, W.w_u4_off, W.zs_off, add_res ? 1 : 0};
        vkCmdPushConstants(cmd, pl_gemm_, VK_SHADER_STAGE_COMPUTE_BIT, 0, sizeof(pc), &pc);
        vkCmdDispatch(cmd, static_cast<uint32_t>(W.M), static_cast<uint32_t>((L + 7) / 8), 1);
    }
}

int Qwen35VkRuntime::forward(const std::vector<int>& token_ids, int start_pos, std::vector<float>* out_logits,
                              const float* embeddings, const float* angles, const float* deepstack) {
    int L = static_cast<int>(token_ids.size());
    if (L <= 0 || L > max_prefill_) return -1;
    if (start_pos + L > max_seq_ && !ensure_kv_capacity(start_pos + L, start_pos)) return -1;

    // 1. Dequantize input token embeddings directly into host staging buffer (4 KB per token!)
    float* x_ptr = static_cast<float*>(buf_x_host_.mapped);
    for (int t = 0; t < L; t++) {
        if (embeddings) memcpy(x_ptr + size_t(t) * Qwen35Model::HIDDEN,
                               embeddings + size_t(t) * Qwen35Model::HIDDEN, Qwen35Model::HIDDEN * sizeof(float));
        else model_->embed_token(token_ids[t], x_ptr + size_t(t) * Qwen35Model::HIDDEN);
        float* destination = static_cast<float*>(buf_angles_.mapped) + size_t(t) * 32;
        for (int i = 0; i < 32; ++i) destination[i] = angles ? angles[size_t(t) * 32 + i] : (start_pos + t) * model_->rope_inv_freq[i];
    }

    if (deepstack) memcpy(buf_deepstack_.mapped, deepstack, size_t(3) * L * 1024 * sizeof(float));

    // Helper to flush & wait command buffer so no single GPU submission ever hits Adreno's 2s watchdog!
    auto flush_cmd = [&]() -> bool {
        if (vkEndCommandBuffer(cmd_buf_) != VK_SUCCESS) return false;
        if (vkResetFences(device_, 1, &fence_) != VK_SUCCESS) return false;
        VkSubmitInfo si{VK_STRUCTURE_TYPE_SUBMIT_INFO, nullptr, 0, nullptr, nullptr, 1, &cmd_buf_, 0, nullptr};
        VkResult r = vkQueueSubmit(queue_, 1, &si, fence_);
        if (r != VK_SUCCESS) { fprintf(stderr, "vkQueueSubmit failed: %d\n", r); return false; }
        r = vkWaitForFences(device_, 1, &fence_, VK_TRUE, UINT64_MAX);
        if (r != VK_SUCCESS) { fprintf(stderr, "vkWaitForFences failed: %d\n", r); return false; }
        return true;
    };
    auto begin_cmd = [&]() -> bool {
        if (vkResetCommandBuffer(cmd_buf_, 0) != VK_SUCCESS) return false;
        VkCommandBufferBeginInfo bi{VK_STRUCTURE_TYPE_COMMAND_BUFFER_BEGIN_INFO, nullptr, VK_COMMAND_BUFFER_USAGE_ONE_TIME_SUBMIT_BIT, nullptr};
        return vkBeginCommandBuffer(cmd_buf_, &bi) == VK_SUCCESS;
    };

    if (!begin_cmd()) return -1;

    VkBufferCopy position_copy{0, VkDeviceSize(angles_off_) * sizeof(float), VkDeviceSize(L) * 32 * sizeof(float)};
    vkCmdCopyBuffer(cmd_buf_, buf_angles_.buf, buf_norms_.buf, 1, &position_copy);
    VkBufferCopy cpy{0, 0, VkDeviceSize(L) * Qwen35Model::HIDDEN * sizeof(float)};
    vkCmdCopyBuffer(cmd_buf_, buf_x_host_.buf, buf_x_.buf, 1, &cpy);
    VkMemoryBarrier tmb{VK_STRUCTURE_TYPE_MEMORY_BARRIER, nullptr, VK_ACCESS_TRANSFER_WRITE_BIT, VK_ACCESS_SHADER_READ_BIT};
    vkCmdPipelineBarrier(cmd_buf_, VK_PIPELINE_STAGE_TRANSFER_BIT, VK_PIPELINE_STAGE_COMPUTE_SHADER_BIT, 0, 1, &tmb, 0, nullptr, 0, nullptr);

    int la_idx = 0, fa_idx = 0;
    for (int li = 0; li < Qwen35Model::NUM_LAYERS; li++) {
        const auto& G = layers_[li];
        int b = (li < 12) ? 0 : 1;

        // Input RMSNorm: buf_x -> buf_norm
        vkCmdBindPipeline(cmd_buf_, VK_PIPELINE_BIND_POINT_COMPUTE, pipe_rms_);
        vkCmdBindDescriptorSets(cmd_buf_, VK_PIPELINE_BIND_POINT_COMPUTE, pl_rms_, 0, 1, &ds_rms_in_, 0, nullptr);
        RmsPC rpc{L, Qwen35Model::HIDDEN, G.input_norm_off, 0};
        vkCmdPushConstants(cmd_buf_, pl_rms_, VK_SHADER_STAGE_COMPUTE_BIT, 0, sizeof(rpc), &rpc);
        vkCmdDispatch(cmd_buf_, static_cast<uint32_t>(L), 1, 1);
        barrier(cmd_buf_);

        if (!G.is_full_attn) {
            // 4 independent projections from buf_norm (no barrier needed between them!)
            cmd_linear(cmd_buf_, G.in_proj_qkv, ds_lin_norm_qkv_[b], ds_lin_norm_qkv_[b], L, false);
            cmd_linear(cmd_buf_, G.in_proj_a,   ds_lin_norm_a_[b],   ds_lin_norm_a_[b],   L, false);
            cmd_linear(cmd_buf_, G.in_proj_b,   ds_lin_norm_b_[b],   ds_lin_norm_b_[b],   L, false);
            cmd_linear(cmd_buf_, G.in_proj_z,   ds_lin_norm_z_[b],   ds_lin_norm_z_[b],   L, false);
            barrier(cmd_buf_);

            // Causal Conv1D + SiLU
            vkCmdBindPipeline(cmd_buf_, VK_PIPELINE_BIND_POINT_COMPUTE, pipe_conv_);
            vkCmdBindDescriptorSets(cmd_buf_, VK_PIPELINE_BIND_POINT_COMPUTE, pl_conv_, 0, 1, &ds_conv_, 0, nullptr);
            ConvPC cpc{L, Qwen35Model::LA_QKV_DIM, la_idx};
            vkCmdPushConstants(cmd_buf_, pl_conv_, VK_SHADER_STAGE_COMPUTE_BIT, 0, sizeof(cpc), &cpc);
            vkCmdDispatch(cmd_buf_, static_cast<uint32_t>(Qwen35Model::LA_QKV_DIM / 64), 1, 1);
            barrier(cmd_buf_);

            // Gated DeltaNet Recurrence + Fused Head RMSNorm(128) * SiLU(z)
            vkCmdBindPipeline(cmd_buf_, VK_PIPELINE_BIND_POINT_COMPUTE, pipe_recur_);
            vkCmdBindDescriptorSets(cmd_buf_, VK_PIPELINE_BIND_POINT_COMPUTE, pl_recur_, 0, 1, &ds_recur_, 0, nullptr);
            RecurPC repc{L, la_idx, G.negA_off, G.bias_off, G.la_norm_off};
            vkCmdPushConstants(cmd_buf_, pl_recur_, VK_SHADER_STAGE_COMPUTE_BIT, 0, sizeof(repc), &repc);
            vkCmdDispatch(cmd_buf_, Qwen35Model::LA_HEADS, 1, 1);
            barrier(cmd_buf_);

            // out_proj + residual add into buf_x
            cmd_linear(cmd_buf_, G.out_proj, ds_lin_attn_x_[b], ds_lin_attn_x_[b], L, true);
            barrier(cmd_buf_);
            la_idx++;
        } else {
            // 3 independent projections: q_proj (into buf_qkv), k_proj, v_proj
            cmd_linear(cmd_buf_, G.q_proj, ds_lin_norm_qkv_[b], ds_lin_norm_qkv_[b], L, false);
            cmd_linear(cmd_buf_, G.k_proj, ds_lin_norm_k_[b],   ds_lin_norm_k_[b],   L, false);
            cmd_linear(cmd_buf_, G.v_proj, ds_lin_norm_v_[b],   ds_lin_norm_v_[b],   L, false);
            barrier(cmd_buf_);

            // Split Q/Gate + QK RMSNorm(256) + Partial RoPE(64) + KV cache write
            vkCmdBindPipeline(cmd_buf_, VK_PIPELINE_BIND_POINT_COMPUTE, pipe_qk_);
            vkCmdBindDescriptorSets(cmd_buf_, VK_PIPELINE_BIND_POINT_COMPUTE, pl_qk_, 0, 1, &ds_qk_, 0, nullptr);
            QkPC qpc{L, start_pos, fa_idx, max_seq_, G.q_norm_off, G.k_norm_off, angles_off_};
            vkCmdPushConstants(cmd_buf_, pl_qk_, VK_SHADER_STAGE_COMPUTE_BIT, 0, sizeof(qpc), &qpc);
            vkCmdDispatch(cmd_buf_, static_cast<uint32_t>(L), 10, 1);
            barrier(cmd_buf_);

            // GQA Attention + Fused * sigmoid(gate)
            vkCmdBindPipeline(cmd_buf_, VK_PIPELINE_BIND_POINT_COMPUTE, pipe_gqa_);
            vkCmdBindDescriptorSets(cmd_buf_, VK_PIPELINE_BIND_POINT_COMPUTE, pl_gqa_, 0, 1, &ds_gqa_, 0, nullptr);
            GqaPC gpc{L, start_pos, fa_idx, max_seq_};
            vkCmdPushConstants(cmd_buf_, pl_gqa_, VK_SHADER_STAGE_COMPUTE_BIT, 0, sizeof(gpc), &gpc);
            vkCmdDispatch(cmd_buf_, static_cast<uint32_t>(L), Qwen35Model::FA_Q_HEADS, 1);
            barrier(cmd_buf_);

            // o_proj + residual add into buf_x
            cmd_linear(cmd_buf_, G.o_proj, ds_lin_attn_x_[b], ds_lin_attn_x_[b], L, true);
            barrier(cmd_buf_);
            fa_idx++;
        }

        // Post-Attention RMSNorm: buf_x -> buf_norm
        vkCmdBindPipeline(cmd_buf_, VK_PIPELINE_BIND_POINT_COMPUTE, pipe_rms_);
        vkCmdBindDescriptorSets(cmd_buf_, VK_PIPELINE_BIND_POINT_COMPUTE, pl_rms_, 0, 1, &ds_rms_in_, 0, nullptr);
        RmsPC rpc2{L, Qwen35Model::HIDDEN, G.post_attn_norm_off, 0};
        vkCmdPushConstants(cmd_buf_, pl_rms_, VK_SHADER_STAGE_COMPUTE_BIT, 0, sizeof(rpc2), &rpc2);
        vkCmdDispatch(cmd_buf_, static_cast<uint32_t>(L), 1, 1);
        barrier(cmd_buf_);

        // SwiGLU MLP: gate_proj & up_proj in parallel -> swiglu -> down_proj + residual
        cmd_linear(cmd_buf_, G.gate_proj, ds_lin_norm_gate_[b], ds_lin_norm_gate_[b], L, false);
        cmd_linear(cmd_buf_, G.up_proj,   ds_lin_norm_up_[b],   ds_lin_norm_up_[b],   L, false);
        barrier(cmd_buf_);

        vkCmdBindPipeline(cmd_buf_, VK_PIPELINE_BIND_POINT_COMPUTE, pipe_swiglu_);
        vkCmdBindDescriptorSets(cmd_buf_, VK_PIPELINE_BIND_POINT_COMPUTE, pl_swiglu_, 0, 1, &ds_swiglu_, 0, nullptr);
        SwiPC spc{L * Qwen35Model::INTER};
        vkCmdPushConstants(cmd_buf_, pl_swiglu_, VK_SHADER_STAGE_COMPUTE_BIT, 0, sizeof(spc), &spc);
        vkCmdDispatch(cmd_buf_, static_cast<uint32_t>((L * Qwen35Model::INTER + 63) / 64), 1, 1);
        barrier(cmd_buf_);

        cmd_linear(cmd_buf_, G.down_proj, ds_lin_gate_x_[b], ds_lin_gate_x_[b], L, true);
        barrier(cmd_buf_);

        // 图像中间特征在前三层输出后注入，顺序与模型导出图一致；文本请求保持原路径。
        if (deepstack && li < 3) {
            vkCmdBindPipeline(cmd_buf_, VK_PIPELINE_BIND_POINT_COMPUTE, pipe_deepstack_);
            vkCmdBindDescriptorSets(cmd_buf_, VK_PIPELINE_BIND_POINT_COMPUTE, pl_deepstack_, 0, 1, &ds_deepstack_, 0, nullptr);
            int32_t parameters[] = {L * 1024, li * L * 1024};
            vkCmdPushConstants(cmd_buf_, pl_deepstack_, VK_SHADER_STAGE_COMPUTE_BIT, 0, sizeof(parameters), parameters);
            vkCmdDispatch(cmd_buf_, (L * 1024 + 63) / 64, 1, 1); barrier(cmd_buf_);
        }

        // For large prefill (L > 1), flush every 4 layers so no submit ever triggers Adreno's 2s watchdog!
        if (L > 1 && ((li + 1) % 4 == 0)) {
            if (!flush_cmd()) return -1;
            if (!begin_cmd()) return -1;
        }
    }

    // Final RMSNorm on LAST token ONLY: buf_x[L-1] -> buf_norm[0]
    vkCmdBindPipeline(cmd_buf_, VK_PIPELINE_BIND_POINT_COMPUTE, pipe_rms_);
    vkCmdBindDescriptorSets(cmd_buf_, VK_PIPELINE_BIND_POINT_COMPUTE, pl_rms_, 0, 1, &ds_rms_in_, 0, nullptr);
    RmsPC frpc{1, Qwen35Model::HIDDEN, final_norm_off_, L - 1};
    vkCmdPushConstants(cmd_buf_, pl_rms_, VK_SHADER_STAGE_COMPUTE_BIT, 0, sizeof(frpc), &frpc);
    vkCmdDispatch(cmd_buf_, 1, 1, 1);
    barrier(cmd_buf_);

    // lm_head (L=1 GEMV): buf_norm[0] -> buf_logits[248320]
    cmd_linear(cmd_buf_, lm_head_, ds_lin_lm_, ds_lin_lm_, 1, false, 0);
    barrier(cmd_buf_);

    // Two-stage GPU Argmax over 248,320 logits
    int num_wgs = (Qwen35Model::VOCAB + 255) / 256; // 970
    vkCmdBindPipeline(cmd_buf_, VK_PIPELINE_BIND_POINT_COMPUTE, pipe_argmax_);
    vkCmdBindDescriptorSets(cmd_buf_, VK_PIPELINE_BIND_POINT_COMPUTE, pl_argmax_, 0, 1, &ds_argmax_, 0, nullptr);
    ArgPC apc0{Qwen35Model::VOCAB, 0};
    vkCmdPushConstants(cmd_buf_, pl_argmax_, VK_SHADER_STAGE_COMPUTE_BIT, 0, sizeof(apc0), &apc0);
    vkCmdDispatch(cmd_buf_, static_cast<uint32_t>(num_wgs), 1, 1);
    barrier(cmd_buf_);

    ArgPC apc1{num_wgs, 1};
    vkCmdPushConstants(cmd_buf_, pl_argmax_, VK_SHADER_STAGE_COMPUTE_BIT, 0, sizeof(apc1), &apc1);
    vkCmdDispatch(cmd_buf_, 1, 1, 1);

    if (!flush_cmd()) return -1;

    if (out_logits) {
        out_logits->resize(Qwen35Model::VOCAB);
        memcpy(out_logits->data(), buf_logits_.mapped, size_t(Qwen35Model::VOCAB) * sizeof(float));
    }
    return static_cast<const int32_t*>(buf_pidx_.mapped)[0];
}

void Qwen35VkRuntime::destroy() {
    if (device_ != VK_NULL_HANDLE) {
        vkDeviceWaitIdle(device_);
        destroy_buf(buf_angles_); destroy_buf(buf_deepstack_);
        if (pipe_deepstack_) { vkDestroyPipeline(device_, pipe_deepstack_, nullptr); pipe_deepstack_ = VK_NULL_HANDLE; }
        if (pl_deepstack_) { vkDestroyPipelineLayout(device_, pl_deepstack_, nullptr); pl_deepstack_ = VK_NULL_HANDLE; }
    }
    if (device_ != VK_NULL_HANDLE) {
        vkDeviceWaitIdle(device_);
        for (int b = 0; b < 3; b++) { destroy_buf(buf_w_[b]); destroy_buf(buf_zs_[b]); }
        destroy_buf(buf_norms_); destroy_buf(buf_conv_w_); destroy_buf(buf_la_params_);
        destroy_buf(buf_conv_state_); destroy_buf(buf_rnn_state_); destroy_buf(buf_k_cache_); destroy_buf(buf_v_cache_);
        destroy_buf(buf_x_host_); destroy_buf(buf_x_); destroy_buf(buf_norm_);
        destroy_buf(buf_qkv_); destroy_buf(buf_conv_out_); destroy_buf(buf_a_); destroy_buf(buf_b_); destroy_buf(buf_z_);
        destroy_buf(buf_q_); destroy_buf(buf_gate_attn_); destroy_buf(buf_k_); destroy_buf(buf_v_); destroy_buf(buf_attn_out_);
        destroy_buf(buf_mlp_gate_); destroy_buf(buf_mlp_up_);
        destroy_buf(buf_logits_); destroy_buf(buf_pval_); destroy_buf(buf_pidx_);

        auto dp = [&](VkPipeline& p, VkPipelineLayout& pl) {
            if (p) { vkDestroyPipeline(device_, p, nullptr); p = VK_NULL_HANDLE; }
            if (pl) { vkDestroyPipelineLayout(device_, pl, nullptr); pl = VK_NULL_HANDLE; }
        };
        dp(pipe_gemv_, pl_gemv_); dp(pipe_gemm_, pl_gemm_); dp(pipe_rms_, pl_rms_);
        dp(pipe_conv_, pl_conv_); dp(pipe_recur_, pl_recur_); dp(pipe_qk_, pl_qk_);
        dp(pipe_gqa_, pl_gqa_); dp(pipe_swiglu_, pl_swiglu_); dp(pipe_argmax_, pl_argmax_);

        auto dd = [&](VkDescriptorSetLayout& d) { if (d) { vkDestroyDescriptorSetLayout(device_, d, nullptr); d = VK_NULL_HANDLE; } };
        dd(dsl_2_); dd(dsl_3_); dd(dsl_4_); dd(dsl_5_); dd(dsl_7_); dd(dsl_8_);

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
}
