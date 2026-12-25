#include "gpu-export.h"

#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <vector>
#include <vulkan/vulkan.h>

static void Die(const char *msg, int code = 1) {
  std::fprintf(stderr, "FATAL: %s (code=%d)\n", msg, code);
  std::exit(1);
}

static uint32_t FindMem(VkPhysicalDevice physical, uint32_t bits) {
  VkPhysicalDeviceMemoryProperties props{};
  vkGetPhysicalDeviceMemoryProperties(physical, &props);
  for (uint32_t i = 0; i < props.memoryTypeCount; i++) {
    if ((bits & (1u << i)) &&
        (props.memoryTypes[i].propertyFlags &
         VK_MEMORY_PROPERTY_DEVICE_LOCAL_BIT))
      return i;
  }
  Die("no device-local memory");
  return 0;
}

int main(int argc, char **argv) {
  const char *out_path = argc > 1 ? argv[1] : "/tmp/mako_gpu_export_smoke.mp4";
  uint32_t width = 1920, height = 1080, total_frames = 120;

  VkApplicationInfo app{VK_STRUCTURE_TYPE_APPLICATION_INFO};
  app.pApplicationName = "mkg-gpu-export-check";
  app.apiVersion = VK_API_VERSION_1_2;
  VkInstanceCreateInfo ici{VK_STRUCTURE_TYPE_INSTANCE_CREATE_INFO};
  ici.pApplicationInfo = &app;
  VkInstance instance{};
  if (vkCreateInstance(&ici, nullptr, &instance) != VK_SUCCESS)
    Die("vkCreateInstance");

  uint32_t dev_count = 0;
  vkEnumeratePhysicalDevices(instance, &dev_count, nullptr);
  if (dev_count == 0)
    Die("no Vulkan physical devices");
  std::vector<VkPhysicalDevice> devs(dev_count);
  vkEnumeratePhysicalDevices(instance, &dev_count, devs.data());

  VkPhysicalDevice physical = VK_NULL_HANDLE;
  uint32_t queue_family = 0;
  for (auto d : devs) {
    VkPhysicalDeviceProperties p{};
    vkGetPhysicalDeviceProperties(d, &p);
    if (p.deviceType == VK_PHYSICAL_DEVICE_TYPE_CPU)
      continue;
    uint32_t qcount = 0;
    vkGetPhysicalDeviceQueueFamilyProperties(d, &qcount, nullptr);
    std::vector<VkQueueFamilyProperties> qprops(qcount);
    vkGetPhysicalDeviceQueueFamilyProperties(d, &qcount, qprops.data());
    for (uint32_t q = 0; q < qcount; q++) {
      if (qprops[q].queueFlags & VK_QUEUE_GRAPHICS_BIT) {
        physical = d;
        queue_family = q;
        break;
      }
    }
    if (physical)
      break;
  }
  if (!physical)
    Die("no hardware GPU with graphics queue");

  const char *exts[] = {VK_KHR_EXTERNAL_MEMORY_FD_EXTENSION_NAME,
                        VK_EXT_EXTERNAL_MEMORY_DMA_BUF_EXTENSION_NAME,
                        VK_EXT_IMAGE_DRM_FORMAT_MODIFIER_EXTENSION_NAME,
                        VK_EXT_QUEUE_FAMILY_FOREIGN_EXTENSION_NAME,
                        VK_EXT_PHYSICAL_DEVICE_DRM_EXTENSION_NAME};
  float prio = 1.0f;
  VkDeviceQueueCreateInfo qci{VK_STRUCTURE_TYPE_DEVICE_QUEUE_CREATE_INFO};
  qci.queueFamilyIndex = queue_family;
  qci.queueCount = 1;
  qci.pQueuePriorities = &prio;

  VkDeviceCreateInfo dci{VK_STRUCTURE_TYPE_DEVICE_CREATE_INFO};
  dci.queueCreateInfoCount = 1;
  dci.pQueueCreateInfos = &qci;
  dci.enabledExtensionCount = 5;
  dci.ppEnabledExtensionNames = exts;
  VkDevice device{};
  if (vkCreateDevice(physical, &dci, nullptr, &device) != VK_SUCCESS)
    Die("vkCreateDevice");
  VkQueue queue{};
  vkGetDeviceQueue(device, queue_family, 0, &queue);

  mkg_gpu_export_context ctx{};
  ctx.size = sizeof(ctx);
  ctx.version = MKG_GPU_EXPORT_ABI_VERSION;
  ctx.instance = reinterpret_cast<uint64_t>(instance);
  ctx.physical_device = reinterpret_cast<uint64_t>(physical);
  ctx.device = reinterpret_cast<uint64_t>(device);
  ctx.queue = reinterpret_cast<uint64_t>(queue);
  ctx.queue_family = queue_family;

  mkg_gpu_export_config cfg{};
  cfg.size = sizeof(cfg);
  cfg.version = MKG_GPU_EXPORT_ABI_VERSION;
  cfg.width = width;
  cfg.height = height;
  cfg.fps_num = 60;
  cfg.fps_den = 1;
  cfg.qp = 20;
  cfg.slot_count = 2;
  cfg.vaapi_device_path = "/dev/dri/renderD128";
  cfg.output_path = out_path;

  mkg_gpu_export_session *session = nullptr;
  mkg_gpu_export_target_info target{};
  target.size = sizeof(target);
  mkg_gpu_export_error err{};
  err.size = sizeof(err);
  auto st = mkg_gpu_export_create(&ctx, &cfg, &session, &target, &err);
  if (st != MKG_GPU_EXPORT_OK) {
    std::fprintf(stderr, "create failed (%d/%d): %s\n", err.status,
                 err.native_code, err.message);
    return 1;
  }

  // Create a 1x1 helper RGBA8888 image to blit exact Y plane values into rows 0..H-1.
  VkImage y_src{};
  VkDeviceMemory y_mem{};
  VkImageCreateInfo yci{VK_STRUCTURE_TYPE_IMAGE_CREATE_INFO};
  yci.imageType = VK_IMAGE_TYPE_2D;
  yci.format = VK_FORMAT_R8G8B8A8_UNORM;
  yci.extent = {1, 1, 1};
  yci.mipLevels = 1;
  yci.arrayLayers = 1;
  yci.samples = VK_SAMPLE_COUNT_1_BIT;
  yci.tiling = VK_IMAGE_TILING_OPTIMAL;
  yci.usage = VK_IMAGE_USAGE_TRANSFER_SRC_BIT | VK_IMAGE_USAGE_TRANSFER_DST_BIT;
  yci.sharingMode = VK_SHARING_MODE_EXCLUSIVE;
  yci.initialLayout = VK_IMAGE_LAYOUT_UNDEFINED;
  vkCreateImage(device, &yci, nullptr, &y_src);
  VkMemoryRequirements yreq{};
  vkGetImageMemoryRequirements(device, y_src, &yreq);
  VkMemoryAllocateInfo yai{VK_STRUCTURE_TYPE_MEMORY_ALLOCATE_INFO};
  yai.allocationSize = yreq.size;
  yai.memoryTypeIndex = FindMem(physical, yreq.memoryTypeBits);
  vkAllocateMemory(device, &yai, nullptr, &y_mem);
  vkBindImageMemory(device, y_src, y_mem, 0);

  VkCommandPool pool{};
  VkCommandPoolCreateInfo cpci{VK_STRUCTURE_TYPE_COMMAND_POOL_CREATE_INFO};
  cpci.queueFamilyIndex = queue_family;
  cpci.flags = VK_COMMAND_POOL_CREATE_RESET_COMMAND_BUFFER_BIT;
  vkCreateCommandPool(device, &cpci, nullptr, &pool);
  VkCommandBuffer cmd{};
  VkCommandBufferAllocateInfo cbai{
      VK_STRUCTURE_TYPE_COMMAND_BUFFER_ALLOCATE_INFO};
  cbai.commandPool = pool;
  cbai.level = VK_COMMAND_BUFFER_LEVEL_PRIMARY;
  cbai.commandBufferCount = 1;
  vkAllocateCommandBuffers(device, &cbai, &cmd);
  VkFence fence{};
  VkFenceCreateInfo fci{VK_STRUCTURE_TYPE_FENCE_CREATE_INFO};
  vkCreateFence(device, &fci, nullptr, &fence);

  auto staging = reinterpret_cast<VkImage>(target.vk_image);
  VkImageSubresourceRange range{VK_IMAGE_ASPECT_COLOR_BIT, 0, 1, 0, 1};
  auto t0 = std::chrono::steady_clock::now();
  for (uint32_t i = 0; i < total_frames; i++) {
    bool repeat = (i % 4 != 0);
    if (!repeat) {
      vkResetCommandBuffer(cmd, 0);
      VkCommandBufferBeginInfo bi{VK_STRUCTURE_TYPE_COMMAND_BUFFER_BEGIN_INFO};
      bi.flags = VK_COMMAND_BUFFER_USAGE_ONE_TIME_SUBMIT_BIT;
      vkBeginCommandBuffer(cmd, &bi);

      VkImageMemoryBarrier to_dst[2]{};
      to_dst[0].sType = VK_STRUCTURE_TYPE_IMAGE_MEMORY_BARRIER;
      to_dst[0].dstAccessMask = VK_ACCESS_TRANSFER_WRITE_BIT;
      to_dst[0].oldLayout = i == 0 ? VK_IMAGE_LAYOUT_UNDEFINED
                                   : VK_IMAGE_LAYOUT_COLOR_ATTACHMENT_OPTIMAL;
      to_dst[0].newLayout = VK_IMAGE_LAYOUT_TRANSFER_DST_OPTIMAL;
      to_dst[0].srcQueueFamilyIndex = VK_QUEUE_FAMILY_IGNORED;
      to_dst[0].dstQueueFamilyIndex = VK_QUEUE_FAMILY_IGNORED;
      to_dst[0].image = staging;
      to_dst[0].subresourceRange = range;

      to_dst[1].sType = VK_STRUCTURE_TYPE_IMAGE_MEMORY_BARRIER;
      to_dst[1].dstAccessMask = VK_ACCESS_TRANSFER_WRITE_BIT;
      to_dst[1].oldLayout = VK_IMAGE_LAYOUT_UNDEFINED;
      to_dst[1].newLayout = VK_IMAGE_LAYOUT_TRANSFER_DST_OPTIMAL;
      to_dst[1].srcQueueFamilyIndex = VK_QUEUE_FAMILY_IGNORED;
      to_dst[1].dstQueueFamilyIndex = VK_QUEUE_FAMILY_IGNORED;
      to_dst[1].image = y_src;
      to_dst[1].subresourceRange = range;

      vkCmdPipelineBarrier(cmd, VK_PIPELINE_STAGE_TOP_OF_PIPE_BIT,
                           VK_PIPELINE_STAGE_TRANSFER_BIT, 0, 0, nullptr, 0,
                           nullptr, 2, to_dst);

      // Clear staging to UV=(180, 67), y_src to Y=122 (BT.601 limited for RGB=(26,153,230)).
      VkClearColorValue uv_color{};
      uv_color.float32[0] = 180.0f / 255.0f;
      uv_color.float32[1] = 67.0f / 255.0f;
      uv_color.float32[2] = 180.0f / 255.0f;
      uv_color.float32[3] = 67.0f / 255.0f;
      vkCmdClearColorImage(cmd, staging, VK_IMAGE_LAYOUT_TRANSFER_DST_OPTIMAL,
                           &uv_color, 1, &range);

      float y_val = (122.0f + 20.0f * (float(i) / float(total_frames))) / 255.0f;
      VkClearColorValue y_color{};
      y_color.float32[0] = y_val;
      y_color.float32[1] = y_val;
      y_color.float32[2] = y_val;
      y_color.float32[3] = y_val;
      vkCmdClearColorImage(cmd, y_src, VK_IMAGE_LAYOUT_TRANSFER_DST_OPTIMAL,
                           &y_color, 1, &range);

      VkImageMemoryBarrier y_to_src{VK_STRUCTURE_TYPE_IMAGE_MEMORY_BARRIER};
      y_to_src.srcAccessMask = VK_ACCESS_TRANSFER_WRITE_BIT;
      y_to_src.dstAccessMask = VK_ACCESS_TRANSFER_READ_BIT;
      y_to_src.oldLayout = VK_IMAGE_LAYOUT_TRANSFER_DST_OPTIMAL;
      y_to_src.newLayout = VK_IMAGE_LAYOUT_TRANSFER_SRC_OPTIMAL;
      y_to_src.srcQueueFamilyIndex = VK_QUEUE_FAMILY_IGNORED;
      y_to_src.dstQueueFamilyIndex = VK_QUEUE_FAMILY_IGNORED;
      y_to_src.image = y_src;
      y_to_src.subresourceRange = range;
      vkCmdPipelineBarrier(cmd, VK_PIPELINE_STAGE_TRANSFER_BIT,
                           VK_PIPELINE_STAGE_TRANSFER_BIT, 0, 0, nullptr, 0,
                           nullptr, 1, &y_to_src);

      VkImageBlit blit{};
      blit.srcSubresource = {VK_IMAGE_ASPECT_COLOR_BIT, 0, 0, 1};
      blit.srcOffsets[1] = {1, 1, 1};
      blit.dstSubresource = {VK_IMAGE_ASPECT_COLOR_BIT, 0, 0, 1};
      blit.dstOffsets[1] = {static_cast<int32_t>(target.width),
                            static_cast<int32_t>(height), 1};
      vkCmdBlitImage(cmd, y_src, VK_IMAGE_LAYOUT_TRANSFER_SRC_OPTIMAL, staging,
                     VK_IMAGE_LAYOUT_TRANSFER_DST_OPTIMAL, 1, &blit,
                     VK_FILTER_NEAREST);

      VkImageMemoryBarrier to_ca{VK_STRUCTURE_TYPE_IMAGE_MEMORY_BARRIER};
      to_ca.srcAccessMask = VK_ACCESS_TRANSFER_WRITE_BIT;
      to_ca.dstAccessMask = VK_ACCESS_COLOR_ATTACHMENT_WRITE_BIT;
      to_ca.oldLayout = VK_IMAGE_LAYOUT_TRANSFER_DST_OPTIMAL;
      to_ca.newLayout = VK_IMAGE_LAYOUT_COLOR_ATTACHMENT_OPTIMAL;
      to_ca.srcQueueFamilyIndex = VK_QUEUE_FAMILY_IGNORED;
      to_ca.dstQueueFamilyIndex = VK_QUEUE_FAMILY_IGNORED;
      to_ca.image = staging;
      to_ca.subresourceRange = range;
      vkCmdPipelineBarrier(cmd, VK_PIPELINE_STAGE_TRANSFER_BIT,
                           VK_PIPELINE_STAGE_ALL_COMMANDS_BIT, 0, 0, nullptr, 0,
                           nullptr, 1, &to_ca);
      vkEndCommandBuffer(cmd);

      VkSubmitInfo si{VK_STRUCTURE_TYPE_SUBMIT_INFO};
      si.commandBufferCount = 1;
      si.pCommandBuffers = &cmd;
      vkQueueSubmit(queue, 1, &si, fence);
      vkWaitForFences(device, 1, &fence, VK_TRUE, UINT64_MAX);
      vkResetFences(device, 1, &fence);
    }

    st = mkg_gpu_export_submit_frame(
        session, static_cast<int64_t>(i), repeat ? 1u : 0u,
        static_cast<uint32_t>(VK_IMAGE_LAYOUT_COLOR_ATTACHMENT_OPTIMAL), &err);
    if (st != MKG_GPU_EXPORT_OK) {
      std::fprintf(stderr, "submit %u failed (%d/%d): %s\n", i, err.status,
                   err.native_code, err.message);
      mkg_gpu_export_destroy(session);
      return 1;
    }
  }

  mkg_gpu_export_stats stats{};
  stats.size = sizeof(stats);
  st = mkg_gpu_export_finish(session, &stats, &err);
  auto t1 = std::chrono::steady_clock::now();
  double sec = std::chrono::duration<double>(t1 - t0).count();
  if (st != MKG_GPU_EXPORT_OK) {
    std::fprintf(stderr, "finish failed (%d/%d): %s\n", err.status,
                 err.native_code, err.message);
    mkg_gpu_export_destroy(session);
    return 1;
  }

  std::printf("OK: %llu frames (%llu gpu_copies, %llu repeated, %llu cpu_readbacks, %llu packets, %llu bytes) in %.3fs (%.1f fps)\n",
              (unsigned long long)stats.frames_submitted,
              (unsigned long long)stats.gpu_copies,
              (unsigned long long)stats.frames_repeated,
              (unsigned long long)stats.cpu_readbacks,
              (unsigned long long)stats.packets_written,
              (unsigned long long)stats.bytes_written,
              sec, total_frames / sec);

  mkg_gpu_export_destroy(session);
  vkDestroyImage(device, y_src, nullptr);
  vkFreeMemory(device, y_mem, nullptr);
  vkDestroyFence(device, fence, nullptr);
  vkDestroyCommandPool(device, pool, nullptr);
  vkDestroyDevice(device, nullptr);
  vkDestroyInstance(instance, nullptr);
  return 0;
}
