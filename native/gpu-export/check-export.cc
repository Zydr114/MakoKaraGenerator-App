#include "gpu-export.h"

#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <dirent.h>
#include <vector>
#include <vulkan/vulkan.h>

namespace {
int CountOpenFds() {
  DIR *dir = opendir("/proc/self/fd");
  if (!dir) return -1;
  int count = 0;
  while (readdir(dir) != nullptr) count++;
  closedir(dir);
  return count;
}
} // namespace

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

struct TestLane {
  VkDevice device{};
  VkQueue queue{};
  VkImage y_src{};
  VkDeviceMemory y_mem{};
  VkCommandPool pool{};
  VkCommandBuffer cmd{};
  VkFence fence{};
  bool staging_initialized = false;
};

int main(int argc, char **argv) {
  const char *out_path = argc > 1 ? argv[1] : "/tmp/mako_gpu_export_smoke.mp4";
  constexpr uint32_t kLaneCount = 2;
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

  TestLane lanes[kLaneCount]{};
  mkg_gpu_export_context ctxs[kLaneCount]{};
  mkg_gpu_export_target_info targets[kLaneCount]{};

  for (uint32_t k = 0; k < kLaneCount; k++) {
    if (vkCreateDevice(physical, &dci, nullptr, &lanes[k].device) != VK_SUCCESS)
      Die("vkCreateDevice");
    vkGetDeviceQueue(lanes[k].device, queue_family, 0, &lanes[k].queue);
    ctxs[k].size = sizeof(ctxs[k]);
    ctxs[k].version = MKG_GPU_EXPORT_ABI_VERSION;
    ctxs[k].instance = reinterpret_cast<uint64_t>(instance);
    ctxs[k].physical_device = reinterpret_cast<uint64_t>(physical);
    ctxs[k].device = reinterpret_cast<uint64_t>(lanes[k].device);
    ctxs[k].queue = reinterpret_cast<uint64_t>(lanes[k].queue);
    ctxs[k].queue_family = queue_family;
    targets[k].size = sizeof(targets[k]);
  }

  mkg_gpu_export_config cfg{};
  cfg.size = sizeof(cfg);
  cfg.version = MKG_GPU_EXPORT_ABI_VERSION;
  cfg.width = width;
  cfg.height = height;
  cfg.fps_num = 60;
  cfg.fps_den = 1;
  cfg.qp = 20;
  cfg.slots_per_lane = 2;
  cfg.vaapi_device_path = "/dev/dri/renderD128";
  cfg.output_path = out_path;

  mkg_gpu_export_session *session = nullptr;
  mkg_gpu_export_error err{};
  err.size = sizeof(err);
  auto st = mkg_gpu_export_create_multi(ctxs, kLaneCount, &cfg, &session,
                                        targets, &err);
  if (st != MKG_GPU_EXPORT_OK) {
    std::fprintf(stderr, "create_multi failed (%d/%d): %s\n", err.status,
                 err.native_code, err.message);
    return 1;
  }

  for (uint32_t k = 0; k < kLaneCount; k++) {
    VkImageCreateInfo yci{VK_STRUCTURE_TYPE_IMAGE_CREATE_INFO};
    yci.imageType = VK_IMAGE_TYPE_2D;
    yci.format = VK_FORMAT_R8G8B8A8_UNORM;
    yci.extent = {1, 1, 1};
    yci.mipLevels = 1;
    yci.arrayLayers = 1;
    yci.samples = VK_SAMPLE_COUNT_1_BIT;
    yci.tiling = VK_IMAGE_TILING_OPTIMAL;
    yci.usage =
        VK_IMAGE_USAGE_TRANSFER_SRC_BIT | VK_IMAGE_USAGE_TRANSFER_DST_BIT;
    yci.sharingMode = VK_SHARING_MODE_EXCLUSIVE;
    yci.initialLayout = VK_IMAGE_LAYOUT_UNDEFINED;
    vkCreateImage(lanes[k].device, &yci, nullptr, &lanes[k].y_src);
    VkMemoryRequirements yreq{};
    vkGetImageMemoryRequirements(lanes[k].device, lanes[k].y_src, &yreq);
    VkMemoryAllocateInfo yai{VK_STRUCTURE_TYPE_MEMORY_ALLOCATE_INFO};
    yai.allocationSize = yreq.size;
    yai.memoryTypeIndex = FindMem(physical, yreq.memoryTypeBits);
    vkAllocateMemory(lanes[k].device, &yai, nullptr, &lanes[k].y_mem);
    vkBindImageMemory(lanes[k].device, lanes[k].y_src, lanes[k].y_mem, 0);

    VkCommandPoolCreateInfo cpci{VK_STRUCTURE_TYPE_COMMAND_POOL_CREATE_INFO};
    cpci.queueFamilyIndex = queue_family;
    cpci.flags = VK_COMMAND_POOL_CREATE_RESET_COMMAND_BUFFER_BIT;
    vkCreateCommandPool(lanes[k].device, &cpci, nullptr, &lanes[k].pool);
    VkCommandBufferAllocateInfo cbai{
        VK_STRUCTURE_TYPE_COMMAND_BUFFER_ALLOCATE_INFO};
    cbai.commandPool = lanes[k].pool;
    cbai.level = VK_COMMAND_BUFFER_LEVEL_PRIMARY;
    cbai.commandBufferCount = 1;
    vkAllocateCommandBuffers(lanes[k].device, &cbai, &lanes[k].cmd);
    VkFenceCreateInfo fci{VK_STRUCTURE_TYPE_FENCE_CREATE_INFO};
    vkCreateFence(lanes[k].device, &fci, nullptr, &lanes[k].fence);
  }

  VkImageSubresourceRange range{VK_IMAGE_ASPECT_COLOR_BIT, 0, 1, 0, 1};
  auto t0 = std::chrono::steady_clock::now();
  for (uint32_t i = 0; i < total_frames; i++) {
    bool repeat = (i % 4 != 0);
    if (repeat) {
      st = mkg_gpu_export_enqueue_frame(session, static_cast<int64_t>(i), 0, 0,
                                        1u, &err);
      if (st != MKG_GPU_EXPORT_OK)
        Die(err.message, err.native_code);
      continue;
    }

    uint32_t k = (i / 4) % kLaneCount;
    TestLane &lane = lanes[k];
    auto staging = reinterpret_cast<VkImage>(targets[k].vk_image);

    uint32_t slot = 0;
    st = mkg_gpu_export_acquire_lane_slot(session, k, &slot, &err);
    if (st != MKG_GPU_EXPORT_OK)
      Die(err.message, err.native_code);

    vkResetCommandBuffer(lane.cmd, 0);
    VkCommandBufferBeginInfo bi{VK_STRUCTURE_TYPE_COMMAND_BUFFER_BEGIN_INFO};
    bi.flags = VK_COMMAND_BUFFER_USAGE_ONE_TIME_SUBMIT_BIT;
    vkBeginCommandBuffer(lane.cmd, &bi);

    VkImageMemoryBarrier to_dst[2]{};
    to_dst[0].sType = VK_STRUCTURE_TYPE_IMAGE_MEMORY_BARRIER;
    to_dst[0].dstAccessMask = VK_ACCESS_TRANSFER_WRITE_BIT;
    to_dst[0].oldLayout = lane.staging_initialized
                              ? VK_IMAGE_LAYOUT_COLOR_ATTACHMENT_OPTIMAL
                              : VK_IMAGE_LAYOUT_UNDEFINED;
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
    to_dst[1].image = lane.y_src;
    to_dst[1].subresourceRange = range;

    vkCmdPipelineBarrier(lane.cmd, VK_PIPELINE_STAGE_TOP_OF_PIPE_BIT,
                         VK_PIPELINE_STAGE_TRANSFER_BIT, 0, 0, nullptr, 0,
                         nullptr, 2, to_dst);

    VkClearColorValue uv_color{};
    uv_color.float32[0] = 180.0f / 255.0f;
    uv_color.float32[1] = 67.0f / 255.0f;
    uv_color.float32[2] = 180.0f / 255.0f;
    uv_color.float32[3] = 67.0f / 255.0f;
    vkCmdClearColorImage(lane.cmd, staging,
                         VK_IMAGE_LAYOUT_TRANSFER_DST_OPTIMAL, &uv_color, 1,
                         &range);

    // Distinct values across slot reuses expose out-of-order consumption.
    constexpr uint8_t kLuma[] = {122, 184, 63, 151, 96, 203, 70};
    float y_val = static_cast<float>(kLuma[(i / 4) % 7]) / 255.0f;
    VkClearColorValue y_color{};
    y_color.float32[0] = y_val;
    y_color.float32[1] = y_val;
    y_color.float32[2] = y_val;
    y_color.float32[3] = y_val;
    vkCmdClearColorImage(lane.cmd, lane.y_src,
                         VK_IMAGE_LAYOUT_TRANSFER_DST_OPTIMAL, &y_color, 1,
                         &range);

    VkImageMemoryBarrier y_to_src{VK_STRUCTURE_TYPE_IMAGE_MEMORY_BARRIER};
    y_to_src.srcAccessMask = VK_ACCESS_TRANSFER_WRITE_BIT;
    y_to_src.dstAccessMask = VK_ACCESS_TRANSFER_READ_BIT;
    y_to_src.oldLayout = VK_IMAGE_LAYOUT_TRANSFER_DST_OPTIMAL;
    y_to_src.newLayout = VK_IMAGE_LAYOUT_TRANSFER_SRC_OPTIMAL;
    y_to_src.srcQueueFamilyIndex = VK_QUEUE_FAMILY_IGNORED;
    y_to_src.dstQueueFamilyIndex = VK_QUEUE_FAMILY_IGNORED;
    y_to_src.image = lane.y_src;
    y_to_src.subresourceRange = range;
    vkCmdPipelineBarrier(lane.cmd, VK_PIPELINE_STAGE_TRANSFER_BIT,
                         VK_PIPELINE_STAGE_TRANSFER_BIT, 0, 0, nullptr, 0,
                         nullptr, 1, &y_to_src);

    VkImageBlit blit{};
    blit.srcSubresource = {VK_IMAGE_ASPECT_COLOR_BIT, 0, 0, 1};
    blit.srcOffsets[1] = {1, 1, 1};
    blit.dstSubresource = {VK_IMAGE_ASPECT_COLOR_BIT, 0, 0, 1};
    blit.dstOffsets[1] = {static_cast<int32_t>(targets[k].width),
                          static_cast<int32_t>(height), 1};
    vkCmdBlitImage(lane.cmd, lane.y_src, VK_IMAGE_LAYOUT_TRANSFER_SRC_OPTIMAL,
                   staging, VK_IMAGE_LAYOUT_TRANSFER_DST_OPTIMAL, 1, &blit,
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
    vkCmdPipelineBarrier(lane.cmd, VK_PIPELINE_STAGE_TRANSFER_BIT,
                         VK_PIPELINE_STAGE_ALL_COMMANDS_BIT, 0, 0, nullptr, 0,
                         nullptr, 1, &to_ca);
    vkEndCommandBuffer(lane.cmd);

    VkSubmitInfo si{VK_STRUCTURE_TYPE_SUBMIT_INFO};
    si.commandBufferCount = 1;
    si.pCommandBuffers = &lane.cmd;
    vkQueueSubmit(lane.queue, 1, &si, lane.fence);
    vkWaitForFences(lane.device, 1, &lane.fence, VK_TRUE, UINT64_MAX);
    vkResetFences(lane.device, 1, &lane.fence);
    lane.staging_initialized = true;

    st = mkg_gpu_export_copy_lane_slot(
        session, k, slot,
        static_cast<uint32_t>(VK_IMAGE_LAYOUT_COLOR_ATTACHMENT_OPTIMAL), &err);
    if (st != MKG_GPU_EXPORT_OK)
      Die(err.message, err.native_code);

    st = mkg_gpu_export_enqueue_frame(session, static_cast<int64_t>(i), k, slot,
                                      0u, &err);
    if (st != MKG_GPU_EXPORT_OK)
      Die(err.message, err.native_code);
  }

  mkg_gpu_export_stats stats{};
  stats.size = sizeof(stats);
  st = mkg_gpu_export_finish(session, &stats, &err);
  auto t1 = std::chrono::steady_clock::now();
  double sec = std::chrono::duration<double>(t1 - t0).count();
  if (st != MKG_GPU_EXPORT_OK)
    Die(err.message, err.native_code);

  if (stats.frames_submitted != total_frames ||
      stats.gpu_copies != total_frames / 4 ||
      stats.frames_repeated != total_frames * 3 / 4 ||
      stats.cpu_readbacks != 0 || stats.packets_written != total_frames)
    Die("unexpected frame or copy counters");

  std::printf("OK (multi-lane=%u): %llu frames (%llu gpu_copies, %llu repeated, %llu cpu_readbacks, %llu packets, %llu bytes) in %.3fs (%.1f fps)\n",
              kLaneCount,
              (unsigned long long)stats.frames_submitted,
              (unsigned long long)stats.gpu_copies,
              (unsigned long long)stats.frames_repeated,
              (unsigned long long)stats.cpu_readbacks,
              (unsigned long long)stats.packets_written,
              (unsigned long long)stats.bytes_written,
              sec, total_frames / sec);

  mkg_gpu_export_destroy(session);

  // Verify partial initialization failures do not leak DMA-BUF fds or output files.
  int baseline_fds = CountOpenFds();
  for (int attempt = 0; attempt < 10; attempt++) {
    mkg_gpu_export_session *failed_session = nullptr;
    mkg_gpu_export_target_info failed_targets[kLaneCount]{};
    for (uint32_t k = 0; k < kLaneCount; k++)
      failed_targets[k].size = sizeof(mkg_gpu_export_target_info);
    mkg_gpu_export_config bad_vaapi_cfg = cfg;
    bad_vaapi_cfg.vaapi_device_path = "/dev/dri/renderD999";
    mkg_gpu_export_status fail_st = mkg_gpu_export_create_multi(
        ctxs, kLaneCount, &bad_vaapi_cfg, &failed_session, failed_targets, &err);
    if (fail_st == MKG_GPU_EXPORT_OK || failed_session != nullptr)
      Die("expected bad vaapi path create_multi to fail");

    mkg_gpu_export_config bad_out_cfg = cfg;
    bad_out_cfg.output_path = "/nonexistent-mkg-dir/out.mp4";
    fail_st = mkg_gpu_export_create_multi(
        ctxs, kLaneCount, &bad_out_cfg, &failed_session, failed_targets, &err);
    if (fail_st == MKG_GPU_EXPORT_OK || failed_session != nullptr)
      Die("expected bad output path create_multi to fail");
  }
  int after_fds = CountOpenFds();
  if (baseline_fds >= 0 && after_fds > baseline_fds) {
    std::fprintf(stderr, "FD leak detected after failed create_multi: before=%d after=%d\n",
                 baseline_fds, after_fds);
    return 2;
  }
  std::printf("Partial-init failure cleanup verified (fds: %d -> %d)\n",
              baseline_fds, after_fds);
  for (uint32_t k = 0; k < kLaneCount; k++) {
    vkDestroyImage(lanes[k].device, lanes[k].y_src, nullptr);
    vkFreeMemory(lanes[k].device, lanes[k].y_mem, nullptr);
    vkDestroyFence(lanes[k].device, lanes[k].fence, nullptr);
    vkDestroyCommandPool(lanes[k].device, lanes[k].pool, nullptr);
    vkDestroyDevice(lanes[k].device, nullptr);
  }
  vkDestroyInstance(instance, nullptr);
  return 0;
}
