#pragma once
#include <vulkan/vulkan.h>
#include <tuple>
#include <vector>

// 文本和视觉共用同一排序。只比较可用的硬件计算设备，同分保留驱动顺序。
namespace qwen_device {
using Score = std::tuple<bool, bool, VkDeviceSize>;
inline Score score(const VkPhysicalDeviceProperties& p, VkDeviceSize bytes) {
    return {p.vendorID == 0x10de, p.deviceType == VK_PHYSICAL_DEVICE_TYPE_DISCRETE_GPU, bytes};
}
inline VkPhysicalDevice select(const std::vector<VkPhysicalDevice>& devices, VkDeviceSize* capacity = nullptr) {
    VkPhysicalDevice selected = VK_NULL_HANDLE;
    Score best{};
    for (auto device : devices) {
        VkPhysicalDeviceProperties p{};
        vkGetPhysicalDeviceProperties(device, &p);
        if (p.apiVersion < VK_API_VERSION_1_1 ||
            (p.deviceType != VK_PHYSICAL_DEVICE_TYPE_DISCRETE_GPU &&
             p.deviceType != VK_PHYSICAL_DEVICE_TYPE_INTEGRATED_GPU)) continue;
        uint32_t count = 0;
        vkGetPhysicalDeviceQueueFamilyProperties(device, &count, nullptr);
        std::vector<VkQueueFamilyProperties> queues(count);
        vkGetPhysicalDeviceQueueFamilyProperties(device, &count, queues.data());
        bool compute = false;
        for (const auto& q : queues) if (q.queueCount && (q.queueFlags & VK_QUEUE_COMPUTE_BIT)) compute = true;
        if (!compute) continue;
        VkPhysicalDeviceMemoryProperties memory{};
        vkGetPhysicalDeviceMemoryProperties(device, &memory);
        VkDeviceSize bytes = 0;
        for (uint32_t i = 0; i < memory.memoryHeapCount; ++i)
            if (memory.memoryHeaps[i].flags & VK_MEMORY_HEAP_DEVICE_LOCAL_BIT) bytes += memory.memoryHeaps[i].size;
        const auto rank = score(p, bytes);
        if (selected && rank <= best) continue;
        best = rank;
        selected = device;
        if (capacity) *capacity = bytes;
    }
    return selected;
}
}
