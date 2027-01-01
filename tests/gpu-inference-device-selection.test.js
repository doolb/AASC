'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

test('Qwen 图文 Vulkan 选卡排除软件和无计算队列设备，优先 NVIDIA 及更大显存', t => {
    const root = path.resolve('tmp/ai');
    fs.mkdirSync(root, { recursive: true });
    const dir = fs.mkdtempSync(path.join(root, 'llm-device-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const env = { ...process.env, TMPDIR: dir, TEMP: dir, TMP: dir };
    const binary = path.join(dir, process.platform === 'win32' ? 'select.exe' : 'select');
    // 用假 Vulkan 查询函数驱动正式选卡代码，无需两张真实显卡。
    const result = spawnSync('c++', ['-std=c++17', '-I3rd/mnn-llm-test/vk_llm', '-x', 'c++', '-', '-o', binary], {
        env, encoding: 'utf8', input: `#include "qwen-device.h"
#include <cassert>
struct VkPhysicalDevice_T { uint32_t vendor; VkPhysicalDeviceType type; VkDeviceSize bytes; bool compute = true; };
VKAPI_ATTR void VKAPI_CALL vkGetPhysicalDeviceProperties(VkPhysicalDevice d, VkPhysicalDeviceProperties* p) {
    p->apiVersion = VK_API_VERSION_1_1; p->vendorID = d->vendor; p->deviceType = d->type;
}
VKAPI_ATTR void VKAPI_CALL vkGetPhysicalDeviceQueueFamilyProperties(VkPhysicalDevice d, uint32_t* n, VkQueueFamilyProperties* q) {
    *n = 1;
    if (q) { q->queueCount = 1; q->queueFlags = d->compute ? VK_QUEUE_COMPUTE_BIT : VK_QUEUE_GRAPHICS_BIT; }
}
VKAPI_ATTR void VKAPI_CALL vkGetPhysicalDeviceMemoryProperties(VkPhysicalDevice d, VkPhysicalDeviceMemoryProperties* m) {
    m->memoryHeapCount = 1; m->memoryHeaps[0] = {d->bytes, VK_MEMORY_HEAP_DEVICE_LOCAL_BIT};
}
int main() {
    VkPhysicalDevice_T intel{0x8086, VK_PHYSICAL_DEVICE_TYPE_INTEGRATED_GPU, 16};
    VkPhysicalDevice_T amd{0x1002, VK_PHYSICAL_DEVICE_TYPE_DISCRETE_GPU, 24};
    VkPhysicalDevice_T nvidia{0x10de, VK_PHYSICAL_DEVICE_TYPE_DISCRETE_GPU, 8};
    auto large = nvidia; large.bytes = 12;
    auto cpu = large; cpu.type = VK_PHYSICAL_DEVICE_TYPE_CPU;
    auto bad = large; bad.compute = false;
    VkDeviceSize bytes = 0;
    assert(!qwen_device::select({&cpu, &bad}));
    assert(qwen_device::select({&intel, &bad}) == &intel);
    assert(qwen_device::select({&intel, &amd}) == &amd);
    assert(qwen_device::select({&intel, &amd, &nvidia, &bad}) == &nvidia);
    assert(qwen_device::select({&large, &nvidia, &intel, &amd}, &bytes) == &large && bytes == 12);
}`
    });
    if (result.error?.code === 'ENOENT' || /vulkan\/vulkan.h: No such file/.test(result.stderr))
        return t.skip('缺少 C++ 编译器或 Vulkan 开发头文件');
    assert.equal(result.status, 0, result.stderr);
    const run = spawnSync(binary, [], { env, encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
});
