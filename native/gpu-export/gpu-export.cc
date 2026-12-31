#include "gpu-export.h"

#include <algorithm>
#include <atomic>
#include <cerrno>
#include <condition_variable>
#include <cstdio>
#include <cstring>
#include <deque>
#include <fcntl.h>
#include <libdrm/drm_fourcc.h>
#include <memory>
#include <mutex>
#include <stdexcept>
#include <string>
#include <thread>
#include <unistd.h>
#include <va/va.h>
#include <va/va_drmcommon.h>
#include <va/va_vpp.h>
#include <vector>
#include <vulkan/vulkan.h>

extern "C" {
#include <libavcodec/avcodec.h>
#include <libavformat/avformat.h>
#include <libavutil/avutil.h>
#include <libavutil/error.h>
#include <libavutil/hwcontext.h>
#include <libavutil/hwcontext_vaapi.h>
#include <libavutil/opt.h>
#include <libavutil/pixfmt.h>
}

namespace {

struct ExportFailure : std::runtime_error {
  mkg_gpu_export_status status;
  int32_t native_code;
  ExportFailure(mkg_gpu_export_status s, const std::string &msg,
                int32_t code = 0)
      : std::runtime_error(msg), status(s), native_code(code) {}
};

void WriteError(mkg_gpu_export_error *out, mkg_gpu_export_status status,
                int32_t code, const std::string &msg) noexcept {
  if (!out || out->size < sizeof(mkg_gpu_export_error))
    return;
  out->status = static_cast<int32_t>(status);
  out->native_code = code;
  std::snprintf(out->message, sizeof(out->message), "%s", msg.c_str());
}

void CheckVk(VkResult result, const char *op) {
  if (result == VK_SUCCESS)
    return;
  auto st = result == VK_ERROR_DEVICE_LOST ? MKG_GPU_EXPORT_DEVICE_LOST
            : (result == VK_ERROR_OUT_OF_DEVICE_MEMORY ||
               result == VK_ERROR_OUT_OF_HOST_MEMORY)
                ? MKG_GPU_EXPORT_OUT_OF_MEMORY
                : MKG_GPU_EXPORT_UNSUPPORTED;
  throw ExportFailure(st, std::string("Vulkan ") + op + " failed",
                      static_cast<int32_t>(result));
}

void CheckVa(VAStatus status, const char *op) {
  if (status == VA_STATUS_SUCCESS)
    return;
  throw ExportFailure(MKG_GPU_EXPORT_UNSUPPORTED,
                      std::string("VAAPI ") + op + " failed: " +
                          vaErrorStr(status),
                      static_cast<int32_t>(status));
}

void CheckAv(int ret, const char *op) {
  if (ret >= 0)
    return;
  char buf[AV_ERROR_MAX_STRING_SIZE]{};
  av_strerror(ret, buf, sizeof(buf));
  auto st = (ret == AVERROR(ENOMEM)) ? MKG_GPU_EXPORT_OUT_OF_MEMORY
            : (ret == AVERROR(EIO) || ret == AVERROR(ENOSPC))
                ? MKG_GPU_EXPORT_IO_ERROR
                : MKG_GPU_EXPORT_INTERNAL_ERROR;
  throw ExportFailure(st, std::string("FFmpeg ") + op + " failed: " + buf, ret);
}

uint32_t FindMemoryType(VkPhysicalDevice physical, uint32_t type_bits,
                        VkMemoryPropertyFlags flags) {
  VkPhysicalDeviceMemoryProperties props{};
  vkGetPhysicalDeviceMemoryProperties(physical, &props);
  for (uint32_t i = 0; i < props.memoryTypeCount; i++) {
    if ((type_bits & (1u << i)) &&
        (props.memoryTypes[i].propertyFlags & flags) == flags) {
      return i;
    }
  }
  throw ExportFailure(MKG_GPU_EXPORT_UNSUPPORTED,
                      "no suitable Vulkan device-local memory type");
}

constexpr VkImageUsageFlags kStagingUsage =
    VK_IMAGE_USAGE_COLOR_ATTACHMENT_BIT | VK_IMAGE_USAGE_TRANSFER_SRC_BIT |
    VK_IMAGE_USAGE_TRANSFER_DST_BIT | VK_IMAGE_USAGE_SAMPLED_BIT;

constexpr VkImageUsageFlags kSlotUsage =
    VK_IMAGE_USAGE_COLOR_ATTACHMENT_BIT | VK_IMAGE_USAGE_TRANSFER_DST_BIT |
    VK_IMAGE_USAGE_TRANSFER_SRC_BIT | VK_IMAGE_USAGE_SAMPLED_BIT;

struct ExportSlot {
  VkImage image{};
  VkDeviceMemory memory{};
  VkDeviceSize allocation_size{};
  VkDeviceSize stride{};
  VkDeviceSize offset{};
  int dmabuf_fd = -1;
  bool external_owned = false;
  VkCommandBuffer cmd{};
  VkFence fence{};
  bool fence_submitted = false;
  VASurfaceID va_surface = VA_INVALID_SURFACE;
  bool in_use = false;
};

struct VulkanLane {
  VkInstance vk_instance{};
  VkPhysicalDevice vk_physical{};
  VkDevice vk_device{};
  VkQueue vk_queue{};
  uint32_t vk_queue_family = 0;

  VkImage staging_image{};
  VkDeviceMemory staging_memory{};
  VkDeviceSize staging_alloc_size{};
  VkCommandPool cmd_pool{};
  std::vector<ExportSlot> slots;
  uint32_t cursor = 0;

  std::mutex slot_mutex;
  std::condition_variable slot_cv;

  VulkanLane() = default;
  VulkanLane(const VulkanLane &) = delete;
  VulkanLane &operator=(const VulkanLane &) = delete;
  ~VulkanLane() { CleanupVulkan(); }

  void WaitPendingCopies() noexcept {
    for (auto &slot : slots) {
      if (slot.fence && slot.fence_submitted) {
        vkWaitForFences(vk_device, 1, &slot.fence, VK_TRUE, UINT64_MAX);
        slot.fence_submitted = false;
      }
    }
  }

  void CleanupVulkan() noexcept {
    if (!vk_device) {
      for (auto &slot : slots) {
        if (slot.dmabuf_fd >= 0) {
          close(slot.dmabuf_fd);
          slot.dmabuf_fd = -1;
        }
      }
      slots.clear();
      return;
    }
    WaitPendingCopies();
    for (auto &slot : slots) {
      if (slot.dmabuf_fd >= 0) {
        close(slot.dmabuf_fd);
        slot.dmabuf_fd = -1;
      }
      if (slot.fence) {
        vkDestroyFence(vk_device, slot.fence, nullptr);
        slot.fence = VK_NULL_HANDLE;
      }
      if (slot.image) {
        vkDestroyImage(vk_device, slot.image, nullptr);
        slot.image = VK_NULL_HANDLE;
      }
      if (slot.memory) {
        vkFreeMemory(vk_device, slot.memory, nullptr);
        slot.memory = VK_NULL_HANDLE;
      }
    }
    slots.clear();
    if (cmd_pool) {
      vkDestroyCommandPool(vk_device, cmd_pool, nullptr);
      cmd_pool = VK_NULL_HANDLE;
    }
    if (staging_image) {
      vkDestroyImage(vk_device, staging_image, nullptr);
      staging_image = VK_NULL_HANDLE;
    }
    if (staging_memory) {
      vkFreeMemory(vk_device, staging_memory, nullptr);
      staging_memory = VK_NULL_HANDLE;
    }
  }
};

struct QueuedFrame {
  int64_t pts = 0;
  uint32_t lane_index = 0;
  uint32_t slot_index = 0;
  bool repeat_previous = false;
};

} // namespace

struct mkg_gpu_export_session {
  uint32_t width = 0;
  uint32_t height = 0;
  uint32_t packed_width = 0;
  uint32_t packed_height = 0;
  uint32_t fps_num = 30;
  uint32_t fps_den = 1;

  std::vector<std::unique_ptr<VulkanLane>> lanes;

  // Shared VAAPI + FFmpeg libavcodec/libavformat state (owned by encoder thread after start).
  AVBufferRef *hw_device_ctx = nullptr;
  AVBufferRef *hw_frames_ctx = nullptr;
  VADisplay va_display = nullptr;
  VAConfigID vpp_config = VA_INVALID_ID;
  VAContextID vpp_context = VA_INVALID_ID;
  VABufferID vpp_pipeline_buf = VA_INVALID_ID;

  AVCodecContext *enc_ctx = nullptr;
  AVFormatContext *fmt_ctx = nullptr;
  AVStream *video_stream = nullptr;
  AVPacket *packet = nullptr;
  AVFrame *last_nv12_frame = nullptr;

  // Dedicated async VAAPI encoder thread & queue.
  std::mutex enc_mutex;
  std::condition_variable enc_cv;
  std::deque<QueuedFrame> enc_queue;
  bool enc_eof = false;
  bool enc_abort = false;
  std::thread enc_thread;

  // Thread-safe error & cancellation latches.
  std::mutex err_mutex;
  std::atomic<bool> has_error{false};
  std::atomic<bool> cancelled{false};
  mkg_gpu_export_status err_status = MKG_GPU_EXPORT_OK;
  int32_t err_code = 0;
  std::string err_message;

  bool finished = false;
  bool finished_successfully = false;
  bool created_output_file = false;
  std::string output_path;
  bool has_encoded_frame = false;
  std::atomic<uint64_t> frames_submitted{0};
  std::atomic<uint64_t> frames_repeated{0};
  std::atomic<uint64_t> gpu_copies{0};
  std::atomic<uint64_t> packets_written{0};
  std::atomic<uint64_t> bytes_written{0};

  ~mkg_gpu_export_session() { Cleanup(); }

  void RecordError(mkg_gpu_export_status st, int32_t code,
                   const std::string &msg) noexcept {
    {
      std::lock_guard<std::mutex> lock(err_mutex);
      if (!has_error.load(std::memory_order_relaxed)) {
        err_status = st;
        err_code = code;
        err_message = msg;
        has_error.store(true, std::memory_order_release);
      }
    }
    WakeAllLanes();
  }

  void ThrowIfError() {
    if (!has_error.load(std::memory_order_acquire))
      return;
    std::lock_guard<std::mutex> lock(err_mutex);
    throw ExportFailure(err_status, err_message, err_code);
  }

  void ThrowIfErrorOrCancelled() {
    ThrowIfError();
    if (cancelled.load(std::memory_order_acquire)) {
      throw ExportFailure(MKG_GPU_EXPORT_CANCELLED, "export session cancelled");
    }
  }

  void Cancel() noexcept {
    cancelled.store(true, std::memory_order_release);
    {
      std::lock_guard<std::mutex> lock(enc_mutex);
      enc_abort = true;
      enc_eof = true;
    }
    enc_cv.notify_all();
    WakeAllLanes();
  }

  void WakeAllLanes() noexcept {
    for (auto &lane : lanes) {
      if (!lane)
        continue;
      std::lock_guard<std::mutex> lock(lane->slot_mutex);
      lane->slot_cv.notify_all();
    }
  }

  void StopEncoderThread(bool abort_now) noexcept {
    if (!enc_thread.joinable())
      return;
    {
      std::lock_guard<std::mutex> lock(enc_mutex);
      if (abort_now)
        enc_abort = true;
      enc_eof = true;
    }
    enc_cv.notify_all();
    enc_thread.join();
  }

  void Cleanup() noexcept {
    StopEncoderThread(/*abort_now=*/true);
    // Cancelled frames may own a submitted Vulkan copy even if the VAAPI
    // consumer never saw their queue entry. Drain before dropping either view.
    for (auto &lane : lanes)
      if (lane)
        lane->WaitPendingCopies();

    if (last_nv12_frame) {
      av_frame_free(&last_nv12_frame);
    }
    if (packet) {
      av_packet_free(&packet);
    }
    if (enc_ctx) {
      avcodec_free_context(&enc_ctx);
    }
    if (fmt_ctx) {
      if (fmt_ctx->pb) {
        avio_closep(&fmt_ctx->pb);
      }
      avformat_free_context(fmt_ctx);
      fmt_ctx = nullptr;
    }
    if (va_display) {
      if (vpp_pipeline_buf != VA_INVALID_ID) {
        vaDestroyBuffer(va_display, vpp_pipeline_buf);
        vpp_pipeline_buf = VA_INVALID_ID;
      }
      if (vpp_context != VA_INVALID_ID) {
        vaDestroyContext(va_display, vpp_context);
        vpp_context = VA_INVALID_ID;
      }
      if (vpp_config != VA_INVALID_ID) {
        vaDestroyConfig(va_display, vpp_config);
        vpp_config = VA_INVALID_ID;
      }
      for (auto &lane : lanes) {
        if (!lane)
          continue;
        for (auto &slot : lane->slots) {
          if (slot.va_surface != VA_INVALID_SURFACE) {
            vaDestroySurfaces(va_display, &slot.va_surface, 1);
            slot.va_surface = VA_INVALID_SURFACE;
          }
        }
      }
      va_display = nullptr;
    }
    if (hw_frames_ctx) {
      av_buffer_unref(&hw_frames_ctx);
    }
    if (hw_device_ctx) {
      av_buffer_unref(&hw_device_ctx);
    }

    for (auto &lane : lanes) {
      if (lane)
        lane->CleanupVulkan();
    }
    lanes.clear();

    if (created_output_file && !finished_successfully && !output_path.empty()) {
      std::remove(output_path.c_str());
      created_output_file = false;
    }
  }

  void InitVulkanLane(VulkanLane &lane, const mkg_gpu_export_context &ctx,
                      uint32_t slots_per_lane) {
    lane.vk_instance = reinterpret_cast<VkInstance>(ctx.instance);
    lane.vk_physical = reinterpret_cast<VkPhysicalDevice>(ctx.physical_device);
    lane.vk_device = reinterpret_cast<VkDevice>(ctx.device);
    lane.vk_queue = reinterpret_cast<VkQueue>(ctx.queue);
    lane.vk_queue_family = ctx.queue_family;

    uint32_t ext_count = 0;
    CheckVk(vkEnumerateDeviceExtensionProperties(lane.vk_physical, nullptr,
                                                 &ext_count, nullptr),
            "enumerate extensions");
    std::vector<VkExtensionProperties> exts(ext_count);
    CheckVk(vkEnumerateDeviceExtensionProperties(lane.vk_physical, nullptr,
                                                 &ext_count, exts.data()),
            "enumerate extensions");
    const char *required[] = {VK_KHR_EXTERNAL_MEMORY_FD_EXTENSION_NAME,
                              VK_EXT_EXTERNAL_MEMORY_DMA_BUF_EXTENSION_NAME,
                              VK_EXT_IMAGE_DRM_FORMAT_MODIFIER_EXTENSION_NAME,
                              VK_EXT_QUEUE_FAMILY_FOREIGN_EXTENSION_NAME};
    for (const char *name : required) {
      if (std::none_of(exts.begin(), exts.end(), [&](const auto &e) {
            return std::strcmp(e.extensionName, name) == 0;
          })) {
        throw ExportFailure(MKG_GPU_EXPORT_UNSUPPORTED,
                            std::string("missing Vulkan extension: ") + name);
      }
    }

    auto get_fd = reinterpret_cast<PFN_vkGetMemoryFdKHR>(
        vkGetDeviceProcAddr(lane.vk_device, "vkGetMemoryFdKHR"));
    auto get_modifier =
        reinterpret_cast<PFN_vkGetImageDrmFormatModifierPropertiesEXT>(
            vkGetDeviceProcAddr(lane.vk_device,
                                "vkGetImageDrmFormatModifierPropertiesEXT"));
    if (!get_fd || !get_modifier) {
      throw ExportFailure(MKG_GPU_EXPORT_UNSUPPORTED,
                          "Vulkan DMA-BUF device proc addresses unavailable");
    }

    // 1. Staging OPTIMAL RGBA8888 packed-NV12 image wrapped by SkiaSharp.
    VkImageCreateInfo stage_info{VK_STRUCTURE_TYPE_IMAGE_CREATE_INFO};
    stage_info.imageType = VK_IMAGE_TYPE_2D;
    stage_info.format = VK_FORMAT_R8G8B8A8_UNORM;
    stage_info.extent = {packed_width, packed_height, 1};
    stage_info.mipLevels = 1;
    stage_info.arrayLayers = 1;
    stage_info.samples = VK_SAMPLE_COUNT_1_BIT;
    stage_info.tiling = VK_IMAGE_TILING_OPTIMAL;
    stage_info.usage = kStagingUsage;
    stage_info.sharingMode = VK_SHARING_MODE_EXCLUSIVE;
    stage_info.initialLayout = VK_IMAGE_LAYOUT_UNDEFINED;
    CheckVk(vkCreateImage(lane.vk_device, &stage_info, nullptr,
                          &lane.staging_image),
            "create staging image");

    VkMemoryRequirements stage_req{};
    vkGetImageMemoryRequirements(lane.vk_device, lane.staging_image,
                                 &stage_req);
    uint32_t stage_mem_type = FindMemoryType(
        lane.vk_physical, stage_req.memoryTypeBits,
        VK_MEMORY_PROPERTY_DEVICE_LOCAL_BIT);
    VkMemoryAllocateInfo stage_alloc{VK_STRUCTURE_TYPE_MEMORY_ALLOCATE_INFO};
    stage_alloc.allocationSize = stage_req.size;
    stage_alloc.memoryTypeIndex = stage_mem_type;
    CheckVk(vkAllocateMemory(lane.vk_device, &stage_alloc, nullptr,
                             &lane.staging_memory),
            "allocate staging memory");
    lane.staging_alloc_size = stage_req.size;
    CheckVk(vkBindImageMemory(lane.vk_device, lane.staging_image,
                              lane.staging_memory, 0),
            "bind staging image");

    // 2. Lane-private command pool.
    VkCommandPoolCreateInfo pool_info{
        VK_STRUCTURE_TYPE_COMMAND_POOL_CREATE_INFO};
    pool_info.queueFamilyIndex = lane.vk_queue_family;
    pool_info.flags = VK_COMMAND_POOL_CREATE_RESET_COMMAND_BUFFER_BIT;
    CheckVk(
        vkCreateCommandPool(lane.vk_device, &pool_info, nullptr, &lane.cmd_pool),
        "create command pool");

    // 3. Double-buffered exportable linear DMA-BUF slots on this lane.
    lane.slots.resize(slots_per_lane);
    for (auto &slot : lane.slots) {
      uint64_t linear_mod = DRM_FORMAT_MOD_LINEAR;
      VkImageDrmFormatModifierListCreateInfoEXT mod_list{
          VK_STRUCTURE_TYPE_IMAGE_DRM_FORMAT_MODIFIER_LIST_CREATE_INFO_EXT};
      mod_list.drmFormatModifierCount = 1;
      mod_list.pDrmFormatModifiers = &linear_mod;

      VkExternalMemoryImageCreateInfo ext_img{
          VK_STRUCTURE_TYPE_EXTERNAL_MEMORY_IMAGE_CREATE_INFO};
      ext_img.handleTypes = VK_EXTERNAL_MEMORY_HANDLE_TYPE_DMA_BUF_BIT_EXT;
      ext_img.pNext = &mod_list;

      VkImageCreateInfo img_info{VK_STRUCTURE_TYPE_IMAGE_CREATE_INFO};
      img_info.pNext = &ext_img;
      img_info.imageType = VK_IMAGE_TYPE_2D;
      img_info.format = VK_FORMAT_R8G8B8A8_UNORM;
      img_info.extent = {packed_width, packed_height, 1};
      img_info.mipLevels = 1;
      img_info.arrayLayers = 1;
      img_info.samples = VK_SAMPLE_COUNT_1_BIT;
      img_info.tiling = VK_IMAGE_TILING_DRM_FORMAT_MODIFIER_EXT;
      img_info.usage = kSlotUsage;
      img_info.sharingMode = VK_SHARING_MODE_EXCLUSIVE;
      img_info.initialLayout = VK_IMAGE_LAYOUT_UNDEFINED;
      CheckVk(vkCreateImage(lane.vk_device, &img_info, nullptr, &slot.image),
              "create dmabuf slot image");

      VkMemoryRequirements req{};
      vkGetImageMemoryRequirements(lane.vk_device, slot.image, &req);
      uint32_t mem_type = FindMemoryType(lane.vk_physical, req.memoryTypeBits,
                                         VK_MEMORY_PROPERTY_DEVICE_LOCAL_BIT);

      VkMemoryDedicatedAllocateInfo dedicated{
          VK_STRUCTURE_TYPE_MEMORY_DEDICATED_ALLOCATE_INFO};
      dedicated.image = slot.image;
      VkExportMemoryAllocateInfo export_alloc{
          VK_STRUCTURE_TYPE_EXPORT_MEMORY_ALLOCATE_INFO};
      export_alloc.handleTypes = VK_EXTERNAL_MEMORY_HANDLE_TYPE_DMA_BUF_BIT_EXT;
      export_alloc.pNext = &dedicated;

      VkMemoryAllocateInfo alloc{VK_STRUCTURE_TYPE_MEMORY_ALLOCATE_INFO};
      alloc.pNext = &export_alloc;
      alloc.allocationSize = req.size;
      alloc.memoryTypeIndex = mem_type;
      CheckVk(vkAllocateMemory(lane.vk_device, &alloc, nullptr, &slot.memory),
              "allocate dmabuf slot memory");
      slot.allocation_size = req.size;
      CheckVk(vkBindImageMemory(lane.vk_device, slot.image, slot.memory, 0),
              "bind dmabuf slot image");

      VkImageDrmFormatModifierPropertiesEXT actual_mod{
          VK_STRUCTURE_TYPE_IMAGE_DRM_FORMAT_MODIFIER_PROPERTIES_EXT};
      CheckVk(get_modifier(lane.vk_device, slot.image, &actual_mod),
              "query slot modifier");
      if (actual_mod.drmFormatModifier != DRM_FORMAT_MOD_LINEAR) {
        throw ExportFailure(MKG_GPU_EXPORT_UNSUPPORTED,
                            "exported slot image modifier is not linear");
      }

      VkImageSubresource plane{VK_IMAGE_ASPECT_MEMORY_PLANE_0_BIT_EXT, 0, 0};
      VkSubresourceLayout layout{};
      vkGetImageSubresourceLayout(lane.vk_device, slot.image, &plane, &layout);
      slot.stride = layout.rowPitch;
      slot.offset = layout.offset;
      if (slot.stride < width ||
          slot.offset + slot.stride * packed_height > slot.allocation_size) {
        throw ExportFailure(MKG_GPU_EXPORT_UNSUPPORTED,
                            "invalid exported NV12 linear plane bounds");
      }

      VkMemoryGetFdInfoKHR fd_info{VK_STRUCTURE_TYPE_MEMORY_GET_FD_INFO_KHR};
      fd_info.memory = slot.memory;
      fd_info.handleType = VK_EXTERNAL_MEMORY_HANDLE_TYPE_DMA_BUF_BIT_EXT;
      int fd = -1;
      CheckVk(get_fd(lane.vk_device, &fd_info, &fd), "export slot dmabuf fd");
      if (fcntl(fd, F_SETFD, FD_CLOEXEC) < 0) {
        close(fd);
        throw ExportFailure(MKG_GPU_EXPORT_IO_ERROR, "fcntl FD_CLOEXEC failed",
                            errno);
      }
      slot.dmabuf_fd = fd;

      VkCommandBufferAllocateInfo cmd_alloc{
          VK_STRUCTURE_TYPE_COMMAND_BUFFER_ALLOCATE_INFO};
      cmd_alloc.commandPool = lane.cmd_pool;
      cmd_alloc.level = VK_COMMAND_BUFFER_LEVEL_PRIMARY;
      cmd_alloc.commandBufferCount = 1;
      CheckVk(vkAllocateCommandBuffers(lane.vk_device, &cmd_alloc, &slot.cmd),
              "allocate slot cmd");

      VkFenceCreateInfo fence_info{VK_STRUCTURE_TYPE_FENCE_CREATE_INFO};
      CheckVk(vkCreateFence(lane.vk_device, &fence_info, nullptr, &slot.fence),
              "create slot fence");
    }
  }

  void InitSharedVaapiAndEncoder(const mkg_gpu_export_config &cfg) {
    const char *device_path =
        (cfg.vaapi_device_path && cfg.vaapi_device_path[0] != '\0')
            ? cfg.vaapi_device_path
            : "/dev/dri/renderD128";
    CheckAv(av_hwdevice_ctx_create(&hw_device_ctx, AV_HWDEVICE_TYPE_VAAPI,
                                   device_path, nullptr, 0),
            "create VAAPI hwdevice");

    auto *hw_dev = reinterpret_cast<AVHWDeviceContext *>(hw_device_ctx->data);
    auto *va_dev = reinterpret_cast<AVVAAPIDeviceContext *>(hw_dev->hwctx);
    va_display = va_dev->display;
    if (!va_display) {
      throw ExportFailure(MKG_GPU_EXPORT_UNSUPPORTED,
                          "VAAPI display handle is null");
    }

    // Import every lane's DMA-BUF slots into the SINGLE shared VADisplay (zero copy, zero CSC).
    for (auto &lane : lanes) {
      for (auto &slot : lane->slots) {
        VADRMPRIMESurfaceDescriptor prime{};
        prime.fourcc = VA_FOURCC_NV12;
        prime.width = width;
        prime.height = height;
        prime.num_objects = 1;
        prime.objects[0].fd = slot.dmabuf_fd;
        prime.objects[0].size = static_cast<uint32_t>(slot.allocation_size);
        prime.objects[0].drm_format_modifier = DRM_FORMAT_MOD_LINEAR;
        prime.num_layers = 2;
        prime.layers[0].drm_format = DRM_FORMAT_R8;
        prime.layers[0].num_planes = 1;
        prime.layers[0].object_index[0] = 0;
        prime.layers[0].offset[0] = static_cast<uint32_t>(slot.offset);
        prime.layers[0].pitch[0] = static_cast<uint32_t>(slot.stride);
        prime.layers[1].drm_format = DRM_FORMAT_GR88;
        prime.layers[1].num_planes = 1;
        prime.layers[1].object_index[0] = 0;
        prime.layers[1].offset[0] =
            static_cast<uint32_t>(slot.offset + slot.stride * height);
        prime.layers[1].pitch[0] = static_cast<uint32_t>(slot.stride);

        VASurfaceAttrib attribs[2]{};
        attribs[0].type = VASurfaceAttribMemoryType;
        attribs[0].flags = VA_SURFACE_ATTRIB_SETTABLE;
        attribs[0].value.type = VAGenericValueTypeInteger;
        attribs[0].value.value.i = VA_SURFACE_ATTRIB_MEM_TYPE_DRM_PRIME_2;
        attribs[1].type = VASurfaceAttribExternalBufferDescriptor;
        attribs[1].flags = VA_SURFACE_ATTRIB_SETTABLE;
        attribs[1].value.type = VAGenericValueTypePointer;
        attribs[1].value.value.p = &prime;

        VAStatus st = vaCreateSurfaces(va_display, VA_RT_FORMAT_YUV420, width,
                                       height, &slot.va_surface, 1, attribs, 2);
        if (st != VA_STATUS_SUCCESS) {
          prime.num_layers = 1;
          prime.layers[0].drm_format = DRM_FORMAT_NV12;
          prime.layers[0].num_planes = 2;
          prime.layers[0].object_index[0] = 0;
          prime.layers[0].offset[0] = static_cast<uint32_t>(slot.offset);
          prime.layers[0].pitch[0] = static_cast<uint32_t>(slot.stride);
          prime.layers[0].object_index[1] = 0;
          prime.layers[0].offset[1] =
              static_cast<uint32_t>(slot.offset + slot.stride * height);
          prime.layers[0].pitch[1] = static_cast<uint32_t>(slot.stride);
          st = vaCreateSurfaces(va_display, VA_RT_FORMAT_YUV420, width, height,
                                &slot.va_surface, 1, attribs, 2);
        }
        CheckVa(st, "import DMA-BUF as NV12 VASurface");
      }
    }

    CheckVa(vaCreateConfig(va_display, VAProfileNone, VAEntrypointVideoProc,
                           nullptr, 0, &vpp_config),
            "create VPP config");
    CheckVa(vaCreateContext(va_display, vpp_config, static_cast<int>(width),
                            static_cast<int>(height), VA_PROGRESSIVE, nullptr,
                            0, &vpp_context),
            "create VPP context");

    hw_frames_ctx = av_hwframe_ctx_alloc(hw_device_ctx);
    if (!hw_frames_ctx) {
      throw ExportFailure(MKG_GPU_EXPORT_OUT_OF_MEMORY,
                          "av_hwframe_ctx_alloc failed");
    }
    auto *frames = reinterpret_cast<AVHWFramesContext *>(hw_frames_ctx->data);
    frames->format = AV_PIX_FMT_VAAPI;
    frames->sw_format = AV_PIX_FMT_NV12;
    frames->width = static_cast<int>(width);
    frames->height = static_cast<int>(height);
    frames->initial_pool_size = 16;
    CheckAv(av_hwframe_ctx_init(hw_frames_ctx), "init VAAPI hw_frames_ctx");

    const AVCodec *codec = avcodec_find_encoder_by_name("h264_vaapi");
    if (!codec) {
      throw ExportFailure(MKG_GPU_EXPORT_UNSUPPORTED,
                          "h264_vaapi encoder not found in libavcodec");
    }
    enc_ctx = avcodec_alloc_context3(codec);
    if (!enc_ctx) {
      throw ExportFailure(MKG_GPU_EXPORT_OUT_OF_MEMORY,
                          "avcodec_alloc_context3 failed");
    }
    enc_ctx->width = static_cast<int>(width);
    enc_ctx->height = static_cast<int>(height);
    enc_ctx->time_base = AVRational{static_cast<int>(fps_den),
                                    static_cast<int>(fps_num)};
    enc_ctx->framerate = AVRational{static_cast<int>(fps_num),
                                    static_cast<int>(fps_den)};
    enc_ctx->sample_aspect_ratio = AVRational{1, 1};
    enc_ctx->pix_fmt = AV_PIX_FMT_VAAPI;
    enc_ctx->color_range = AVCOL_RANGE_MPEG;
    enc_ctx->hw_frames_ctx = av_buffer_ref(hw_frames_ctx);
    if (!enc_ctx->hw_frames_ctx) {
      throw ExportFailure(MKG_GPU_EXPORT_OUT_OF_MEMORY,
                          "av_buffer_ref(hw_frames_ctx) failed");
    }
    enc_ctx->flags |= AV_CODEC_FLAG_GLOBAL_HEADER;

    int qp = cfg.qp > 0 ? cfg.qp : 20;
    av_opt_set_int(enc_ctx->priv_data, "qp", qp, 0);
    av_opt_set(enc_ctx->priv_data, "rc_mode", "CQP", 0);

    CheckAv(avcodec_open2(enc_ctx, codec, nullptr), "open h264_vaapi");

    CheckAv(avformat_alloc_output_context2(&fmt_ctx, nullptr, "mp4",
                                           cfg.output_path),
            "alloc mp4 output context");
    video_stream = avformat_new_stream(fmt_ctx, nullptr);
    if (!video_stream) {
      throw ExportFailure(MKG_GPU_EXPORT_OUT_OF_MEMORY,
                          "avformat_new_stream failed");
    }
    video_stream->id = 0;
    video_stream->time_base = enc_ctx->time_base;
    video_stream->avg_frame_rate = enc_ctx->framerate;
    CheckAv(avcodec_parameters_from_context(video_stream->codecpar, enc_ctx),
            "copy encoder codecpar");

    if (!(fmt_ctx->oformat->flags & AVFMT_NOFILE)) {
      CheckAv(avio_open(&fmt_ctx->pb, cfg.output_path, AVIO_FLAG_WRITE),
              "open output mp4 file");
      output_path = cfg.output_path;
      created_output_file = true;
    }

    AVDictionary *mux_opts = nullptr;
    av_dict_set(&mux_opts, "movflags", "+faststart", 0);
    int header_ret = avformat_write_header(fmt_ctx, &mux_opts);
    av_dict_free(&mux_opts);
    CheckAv(header_ret, "write mp4 header");

    packet = av_packet_alloc();
    if (!packet) {
      throw ExportFailure(MKG_GPU_EXPORT_OUT_OF_MEMORY,
                          "av_packet_alloc failed");
    }

    // Launch dedicated async VAAPI encoder thread.
    enc_thread = std::thread([this]() { EncoderThreadMain(); });
  }

  uint32_t AcquireLaneSlot(uint32_t lane_index) {
    if (lane_index >= lanes.size()) {
      throw ExportFailure(MKG_GPU_EXPORT_INVALID_ARGUMENT,
                          "lane index out of range");
    }
    VulkanLane &lane = *lanes[lane_index];
    std::unique_lock<std::mutex> lock(lane.slot_mutex);
    for (;;) {
      ThrowIfErrorOrCancelled();
      const uint32_t n = static_cast<uint32_t>(lane.slots.size());
      for (uint32_t i = 0; i < n; i++) {
        uint32_t idx = (lane.cursor + i) % n;
        if (!lane.slots[idx].in_use) {
          lane.slots[idx].in_use = true;
          lane.cursor = (idx + 1) % n;
          return idx;
        }
      }
      lane.slot_cv.wait(lock);
    }
  }

  void ReleaseLaneSlot(uint32_t lane_index, uint32_t slot_index) noexcept {
    if (lane_index >= lanes.size())
      return;
    VulkanLane &lane = *lanes[lane_index];
    if (slot_index >= lane.slots.size())
      return;
    {
      std::lock_guard<std::mutex> lock(lane.slot_mutex);
      lane.slots[slot_index].in_use = false;
    }
    lane.slot_cv.notify_one();
  }

  // Ownership passes from the render lane through enc_mutex to the encoder,
  // then back through slot_mutex. Only the current owner can reset the fence.
  static void WaitForCopy(VulkanLane &lane, ExportSlot &slot) {
    if (!slot.fence_submitted)
      return;
    CheckVk(vkWaitForFences(lane.vk_device, 1, &slot.fence, VK_TRUE, UINT64_MAX),
            "wait slot copy fence");
    CheckVk(vkResetFences(lane.vk_device, 1, &slot.fence),
            "reset slot copy fence");
    slot.fence_submitted = false;
  }

  void CopyLaneSlot(uint32_t lane_index, uint32_t slot_index,
                    VkImageLayout source_layout) {
    ThrowIfErrorOrCancelled();
    if (lane_index >= lanes.size() ||
        slot_index >= lanes[lane_index]->slots.size()) {
      throw ExportFailure(MKG_GPU_EXPORT_INVALID_ARGUMENT,
                          "lane or slot index out of range");
    }
    VulkanLane &lane = *lanes[lane_index];
    ExportSlot &slot = lane.slots[slot_index];

    // A failed or cancelled enqueue may have returned an unconsumed slot.
    WaitForCopy(lane, slot);

    CheckVk(vkResetCommandBuffer(slot.cmd, 0), "reset slot cmd");
    VkCommandBufferBeginInfo begin{VK_STRUCTURE_TYPE_COMMAND_BUFFER_BEGIN_INFO};
    begin.flags = VK_COMMAND_BUFFER_USAGE_ONE_TIME_SUBMIT_BIT;
    CheckVk(vkBeginCommandBuffer(slot.cmd, &begin), "begin slot cmd");

    VkImageSubresourceRange range{VK_IMAGE_ASPECT_COLOR_BIT, 0, 1, 0, 1};

    VkImageMemoryBarrier pre[2]{};
    pre[0].sType = VK_STRUCTURE_TYPE_IMAGE_MEMORY_BARRIER;
    pre[0].srcAccessMask =
        VK_ACCESS_COLOR_ATTACHMENT_WRITE_BIT | VK_ACCESS_MEMORY_WRITE_BIT;
    pre[0].dstAccessMask = VK_ACCESS_TRANSFER_READ_BIT;
    pre[0].oldLayout = source_layout;
    pre[0].newLayout = VK_IMAGE_LAYOUT_TRANSFER_SRC_OPTIMAL;
    pre[0].srcQueueFamilyIndex = VK_QUEUE_FAMILY_IGNORED;
    pre[0].dstQueueFamilyIndex = VK_QUEUE_FAMILY_IGNORED;
    pre[0].image = lane.staging_image;
    pre[0].subresourceRange = range;

    pre[1].sType = VK_STRUCTURE_TYPE_IMAGE_MEMORY_BARRIER;
    pre[1].srcAccessMask = 0;
    pre[1].dstAccessMask = VK_ACCESS_TRANSFER_WRITE_BIT;
    pre[1].oldLayout =
        slot.external_owned ? VK_IMAGE_LAYOUT_GENERAL : VK_IMAGE_LAYOUT_UNDEFINED;
    pre[1].newLayout = VK_IMAGE_LAYOUT_TRANSFER_DST_OPTIMAL;
    pre[1].srcQueueFamilyIndex = slot.external_owned
                                     ? VK_QUEUE_FAMILY_FOREIGN_EXT
                                     : VK_QUEUE_FAMILY_IGNORED;
    pre[1].dstQueueFamilyIndex =
        slot.external_owned ? lane.vk_queue_family : VK_QUEUE_FAMILY_IGNORED;
    pre[1].image = slot.image;
    pre[1].subresourceRange = range;

    vkCmdPipelineBarrier(slot.cmd, VK_PIPELINE_STAGE_ALL_COMMANDS_BIT,
                         VK_PIPELINE_STAGE_TRANSFER_BIT, 0, 0, nullptr, 0,
                         nullptr, 2, pre);

    VkImageCopy region{};
    region.srcSubresource = {VK_IMAGE_ASPECT_COLOR_BIT, 0, 0, 1};
    region.dstSubresource = {VK_IMAGE_ASPECT_COLOR_BIT, 0, 0, 1};
    region.extent = {packed_width, packed_height, 1};
    vkCmdCopyImage(slot.cmd, lane.staging_image,
                   VK_IMAGE_LAYOUT_TRANSFER_SRC_OPTIMAL, slot.image,
                   VK_IMAGE_LAYOUT_TRANSFER_DST_OPTIMAL, 1, &region);

    VkImageMemoryBarrier post[2]{};
    post[0].sType = VK_STRUCTURE_TYPE_IMAGE_MEMORY_BARRIER;
    post[0].srcAccessMask = VK_ACCESS_TRANSFER_READ_BIT;
    post[0].dstAccessMask = VK_ACCESS_COLOR_ATTACHMENT_WRITE_BIT |
                            VK_ACCESS_COLOR_ATTACHMENT_READ_BIT;
    post[0].oldLayout = VK_IMAGE_LAYOUT_TRANSFER_SRC_OPTIMAL;
    post[0].newLayout = source_layout == VK_IMAGE_LAYOUT_UNDEFINED
                            ? VK_IMAGE_LAYOUT_COLOR_ATTACHMENT_OPTIMAL
                            : source_layout;
    post[0].srcQueueFamilyIndex = VK_QUEUE_FAMILY_IGNORED;
    post[0].dstQueueFamilyIndex = VK_QUEUE_FAMILY_IGNORED;
    post[0].image = lane.staging_image;
    post[0].subresourceRange = range;

    post[1].sType = VK_STRUCTURE_TYPE_IMAGE_MEMORY_BARRIER;
    post[1].srcAccessMask = VK_ACCESS_TRANSFER_WRITE_BIT;
    post[1].dstAccessMask = 0;
    post[1].oldLayout = VK_IMAGE_LAYOUT_TRANSFER_DST_OPTIMAL;
    post[1].newLayout = VK_IMAGE_LAYOUT_GENERAL;
    post[1].srcQueueFamilyIndex = lane.vk_queue_family;
    post[1].dstQueueFamilyIndex = VK_QUEUE_FAMILY_FOREIGN_EXT;
    post[1].image = slot.image;
    post[1].subresourceRange = range;

    vkCmdPipelineBarrier(slot.cmd, VK_PIPELINE_STAGE_TRANSFER_BIT,
                         VK_PIPELINE_STAGE_ALL_COMMANDS_BIT, 0, 0, nullptr, 0,
                         nullptr, 2, post);

    CheckVk(vkEndCommandBuffer(slot.cmd), "end slot cmd");

    VkSubmitInfo submit{VK_STRUCTURE_TYPE_SUBMIT_INFO};
    submit.commandBufferCount = 1;
    submit.pCommandBuffers = &slot.cmd;
    CheckVk(vkQueueSubmit(lane.vk_queue, 1, &submit, slot.fence),
            "submit slot copy");
    slot.fence_submitted = true;
    slot.external_owned = true;

    // The post barrier restores the staging image for the next draw on the
    // same Vulkan queue. Only the VAAPI consumer must wait on this slot.
    gpu_copies.fetch_add(1, std::memory_order_relaxed);
  }

  void EnqueueFrame(int64_t pts, uint32_t lane_index, uint32_t slot_index,
                    bool repeat_previous) {
    ThrowIfErrorOrCancelled();
    if (finished) {
      throw ExportFailure(MKG_GPU_EXPORT_INVALID_ARGUMENT,
                          "export session already finished");
    }
    if (!repeat_previous &&
        (lane_index >= lanes.size() ||
         slot_index >= lanes[lane_index]->slots.size())) {
      throw ExportFailure(MKG_GPU_EXPORT_INVALID_ARGUMENT,
                          "lane or slot index out of range");
    }
    {
      std::lock_guard<std::mutex> lock(enc_mutex);
      enc_queue.push_back(QueuedFrame{pts, lane_index, slot_index, repeat_previous});
    }
    enc_cv.notify_one();
  }

  void CopyNv12SlotToEncoderSurface(VASurfaceID src_surface,
                                    VASurfaceID dst_nv12_surface) {
    VARectangle rect{0, 0, static_cast<uint16_t>(width),
                     static_cast<uint16_t>(height)};
    VAProcPipelineParameterBuffer param{};
    param.surface = src_surface;
    param.surface_region = &rect;
    param.output_region = &rect;
    param.surface_color_standard = VAProcColorStandardNone;
    param.output_color_standard = VAProcColorStandardNone;
    param.pipeline_flags = 0;
    param.filter_flags = VA_FILTER_SCALING_FAST;

    if (vpp_pipeline_buf != VA_INVALID_ID) {
      vaDestroyBuffer(va_display, vpp_pipeline_buf);
      vpp_pipeline_buf = VA_INVALID_ID;
    }
    CheckVa(vaCreateBuffer(va_display, vpp_context,
                           VAProcPipelineParameterBufferType, sizeof(param), 1,
                           &param, &vpp_pipeline_buf),
            "create VPP pipeline buffer");
    CheckVa(vaBeginPicture(va_display, vpp_context, dst_nv12_surface),
            "VPP begin picture");
    CheckVa(vaRenderPicture(va_display, vpp_context, &vpp_pipeline_buf, 1),
            "VPP render picture");
    CheckVa(vaEndPicture(va_display, vpp_context), "VPP end picture");
    CheckVa(vaSyncSurface(va_display, dst_nv12_surface), "VPP sync surface");
  }

  void DrainPackets() {
    while (true) {
      int ret = avcodec_receive_packet(enc_ctx, packet);
      if (ret == AVERROR(EAGAIN) || ret == AVERROR_EOF) {
        return;
      }
      CheckAv(ret, "receive h264_vaapi packet");
      packet->stream_index = video_stream->index;
      av_packet_rescale_ts(packet, enc_ctx->time_base, video_stream->time_base);
      bytes_written.fetch_add(static_cast<uint64_t>(std::max(0, packet->size)),
                              std::memory_order_relaxed);
      packets_written.fetch_add(1, std::memory_order_relaxed);
      int write_ret = av_interleaved_write_frame(fmt_ctx, packet);
      av_packet_unref(packet);
      CheckAv(write_ret, "write mp4 packet");
    }
  }

  void EncoderThreadMain() noexcept {
    try {
      for (;;) {
        QueuedFrame item{};
        {
          std::unique_lock<std::mutex> lock(enc_mutex);
          enc_cv.wait(lock, [this]() {
            return enc_abort || !enc_queue.empty() || enc_eof;
          });
          if (enc_abort) {
            // Release any queued slots so no producer waits.
            while (!enc_queue.empty()) {
              auto q = enc_queue.front();
              enc_queue.pop_front();
              if (!q.repeat_previous)
                ReleaseLaneSlot(q.lane_index, q.slot_index);
            }
            return;
          }
          if (enc_queue.empty()) {
            if (enc_eof)
              break;
            continue;
          }
          item = enc_queue.front();
          enc_queue.pop_front();
        }

        AVFrame *frame = av_frame_alloc();
        if (!frame) {
          if (!item.repeat_previous)
            ReleaseLaneSlot(item.lane_index, item.slot_index);
          throw ExportFailure(MKG_GPU_EXPORT_OUT_OF_MEMORY,
                              "av_frame_alloc failed");
        }
        try {
          if (item.repeat_previous) {
            if (!last_nv12_frame)
              throw ExportFailure(MKG_GPU_EXPORT_INVALID_ARGUMENT,
                                  "repeat requested before the first frame");
            CheckAv(av_frame_ref(frame, last_nv12_frame),
                    "ref cached NV12 frame");
            frames_repeated.fetch_add(1, std::memory_order_relaxed);
          } else {
            VulkanLane &lane = *lanes[item.lane_index];
            ExportSlot &slot = lane.slots[item.slot_index];
            try {
              CheckAv(av_hwframe_get_buffer(enc_ctx->hw_frames_ctx, frame, 0),
                      "get VAAPI encoder NV12 surface");
              auto dst_surface = static_cast<VASurfaceID>(
                  reinterpret_cast<uintptr_t>(frame->data[3]));
              WaitForCopy(lane, slot);
              CopyNv12SlotToEncoderSurface(slot.va_surface, dst_surface);
            } catch (...) {
              ReleaseLaneSlot(item.lane_index, item.slot_index);
              throw;
            }
            // Immediately release the Vulkan DMA-BUF slot so the lane can start rendering the next frame!
            ReleaseLaneSlot(item.lane_index, item.slot_index);

            if (last_nv12_frame) {
              av_frame_unref(last_nv12_frame);
            } else {
              last_nv12_frame = av_frame_alloc();
            }
            if (!last_nv12_frame)
              throw ExportFailure(MKG_GPU_EXPORT_OUT_OF_MEMORY,
                                  "alloc cached NV12 frame");
            CheckAv(av_frame_ref(last_nv12_frame, frame),
                    "cache encoded NV12 frame");
          }

          frame->pts = item.pts;
          CheckAv(avcodec_send_frame(enc_ctx, frame),
                  "send frame to h264_vaapi");
          av_frame_free(&frame);
          DrainPackets();
          frames_submitted.fetch_add(1, std::memory_order_relaxed);
          has_encoded_frame = true;
        } catch (...) {
          av_frame_free(&frame);
          throw;
        }
      }

      if (has_encoded_frame) {
        CheckAv(avcodec_send_frame(enc_ctx, nullptr), "flush h264_vaapi");
        DrainPackets();
      }
      CheckAv(av_write_trailer(fmt_ctx), "write mp4 trailer");
      if (fmt_ctx->pb) {
        CheckAv(avio_closep(&fmt_ctx->pb), "close output mp4 file");
      }
    } catch (const ExportFailure &e) {
      DrainQueuedSlotsOnFailure();
      RecordError(e.status, e.native_code, e.what());
    } catch (const std::exception &e) {
      DrainQueuedSlotsOnFailure();
      RecordError(MKG_GPU_EXPORT_INTERNAL_ERROR, 0, e.what());
    }
  }

  void DrainQueuedSlotsOnFailure() noexcept {
    std::deque<QueuedFrame> pending;
    {
      std::lock_guard<std::mutex> lock(enc_mutex);
      pending.swap(enc_queue);
      enc_abort = true;
    }
    for (const auto &q : pending) {
      if (!q.repeat_previous)
        ReleaseLaneSlot(q.lane_index, q.slot_index);
    }
  }

  void Finish() {
    if (finished)
      return;
    finished = true;
    StopEncoderThread(/*abort_now=*/false);
    ThrowIfError();
    finished_successfully = true;
  }
};

extern "C" {

uint32_t mkg_gpu_export_abi_version(void) { return MKG_GPU_EXPORT_ABI_VERSION; }

mkg_gpu_export_status mkg_gpu_export_create_multi(
    const mkg_gpu_export_context *contexts, uint32_t lane_count,
    const mkg_gpu_export_config *config, mkg_gpu_export_session **out_session,
    mkg_gpu_export_target_info *out_targets, mkg_gpu_export_error *out_error) {
  try {
    if (!contexts || lane_count == 0 || lane_count > 8 || !config ||
        !out_session || !out_targets ||
        config->size < sizeof(mkg_gpu_export_config) ||
        config->version != MKG_GPU_EXPORT_ABI_VERSION || config->width == 0 ||
        config->height == 0 || (config->width % 4) != 0 ||
        (config->height % 2) != 0 || config->fps_num == 0 ||
        config->fps_den == 0 || !config->output_path ||
        config->output_path[0] == '\0') {
      throw ExportFailure(MKG_GPU_EXPORT_INVALID_ARGUMENT,
                          "invalid multi-lane gpu export arguments");
    }
    for (uint32_t k = 0; k < lane_count; k++) {
      if (contexts[k].size < sizeof(mkg_gpu_export_context) ||
          contexts[k].version != MKG_GPU_EXPORT_ABI_VERSION ||
          out_targets[k].size < sizeof(mkg_gpu_export_target_info)) {
        throw ExportFailure(MKG_GPU_EXPORT_INVALID_ARGUMENT,
                            "invalid lane context or target struct size/version");
      }
    }

    auto *session = new mkg_gpu_export_session();
    try {
      session->width = config->width;
      session->height = config->height;
      session->packed_width = config->width / 4u;
      session->packed_height = (config->height * 3u) / 2u;
      session->fps_num = config->fps_num;
      session->fps_den = config->fps_den;

      uint32_t slots_per_lane = config->slots_per_lane ? config->slots_per_lane : 2u;
      if (slots_per_lane < 2u || slots_per_lane > 4u)
        slots_per_lane = 2u;

      session->lanes.reserve(lane_count);
      for (uint32_t k = 0; k < lane_count; k++) {
        session->lanes.push_back(std::make_unique<VulkanLane>());
        VulkanLane &lane = *session->lanes.back();
        session->InitVulkanLane(lane, contexts[k], slots_per_lane);
        out_targets[k].version = MKG_GPU_EXPORT_ABI_VERSION;
        out_targets[k].vk_image =
            reinterpret_cast<uint64_t>(lane.staging_image);
        out_targets[k].vk_device_memory =
            reinterpret_cast<uint64_t>(lane.staging_memory);
        out_targets[k].allocation_bytes = lane.staging_alloc_size;
        out_targets[k].width = session->packed_width;
        out_targets[k].height = session->packed_height;
        out_targets[k].vk_format = static_cast<uint32_t>(VK_FORMAT_R8G8B8A8_UNORM);
        out_targets[k].vk_tiling = static_cast<uint32_t>(VK_IMAGE_TILING_OPTIMAL);
        out_targets[k].vk_usage = static_cast<uint32_t>(kStagingUsage);
        out_targets[k].vk_initial_layout =
            static_cast<uint32_t>(VK_IMAGE_LAYOUT_UNDEFINED);
        out_targets[k].queue_family = lane.vk_queue_family;
        out_targets[k].reserved = 0;
      }

      session->InitSharedVaapiAndEncoder(*config);
      *out_session = session;
      return MKG_GPU_EXPORT_OK;
    } catch (...) {
      delete session;
      throw;
    }
  } catch (const ExportFailure &e) {
    WriteError(out_error, e.status, e.native_code, e.what());
    return e.status;
  } catch (const std::exception &e) {
    WriteError(out_error, MKG_GPU_EXPORT_INTERNAL_ERROR, 0, e.what());
    return MKG_GPU_EXPORT_INTERNAL_ERROR;
  }
}

mkg_gpu_export_status mkg_gpu_export_acquire_lane_slot(
    mkg_gpu_export_session *session, uint32_t lane_index,
    uint32_t *out_slot_index, mkg_gpu_export_error *out_error) {
  try {
    if (!session || !out_slot_index) {
      throw ExportFailure(MKG_GPU_EXPORT_INVALID_ARGUMENT,
                          "null session or out_slot_index");
    }
    *out_slot_index = session->AcquireLaneSlot(lane_index);
    return MKG_GPU_EXPORT_OK;
  } catch (const ExportFailure &e) {
    WriteError(out_error, e.status, e.native_code, e.what());
    return e.status;
  } catch (const std::exception &e) {
    WriteError(out_error, MKG_GPU_EXPORT_INTERNAL_ERROR, 0, e.what());
    return MKG_GPU_EXPORT_INTERNAL_ERROR;
  }
}

mkg_gpu_export_status mkg_gpu_export_copy_lane_slot(
    mkg_gpu_export_session *session, uint32_t lane_index, uint32_t slot_index,
    uint32_t source_layout, mkg_gpu_export_error *out_error) {
  try {
    if (!session) {
      throw ExportFailure(MKG_GPU_EXPORT_INVALID_ARGUMENT, "null session");
    }
    session->CopyLaneSlot(lane_index, slot_index,
                          static_cast<VkImageLayout>(source_layout));
    return MKG_GPU_EXPORT_OK;
  } catch (const ExportFailure &e) {
    WriteError(out_error, e.status, e.native_code, e.what());
    return e.status;
  } catch (const std::exception &e) {
    WriteError(out_error, MKG_GPU_EXPORT_INTERNAL_ERROR, 0, e.what());
    return MKG_GPU_EXPORT_INTERNAL_ERROR;
  }
}

mkg_gpu_export_status mkg_gpu_export_enqueue_frame(
    mkg_gpu_export_session *session, int64_t pts, uint32_t lane_index,
    uint32_t slot_index, uint32_t repeat_previous,
    mkg_gpu_export_error *out_error) {
  try {
    if (!session) {
      throw ExportFailure(MKG_GPU_EXPORT_INVALID_ARGUMENT, "null session");
    }
    session->EnqueueFrame(pts, lane_index, slot_index, repeat_previous != 0);
    return MKG_GPU_EXPORT_OK;
  } catch (const ExportFailure &e) {
    WriteError(out_error, e.status, e.native_code, e.what());
    return e.status;
  } catch (const std::exception &e) {
    WriteError(out_error, MKG_GPU_EXPORT_INTERNAL_ERROR, 0, e.what());
    return MKG_GPU_EXPORT_INTERNAL_ERROR;
  }
}

void mkg_gpu_export_release_lane_slot(mkg_gpu_export_session *session,
                                      uint32_t lane_index,
                                      uint32_t slot_index) {
  if (!session)
    return;
  session->ReleaseLaneSlot(lane_index, slot_index);
}

void mkg_gpu_export_cancel(mkg_gpu_export_session *session) {
  if (!session)
    return;
  session->Cancel();
}

mkg_gpu_export_status mkg_gpu_export_finish(mkg_gpu_export_session *session,
                                            mkg_gpu_export_stats *out_stats,
                                            mkg_gpu_export_error *out_error) {
  try {
    if (!session) {
      throw ExportFailure(MKG_GPU_EXPORT_INVALID_ARGUMENT, "null session");
    }
    session->Finish();
    if (out_stats && out_stats->size >= sizeof(mkg_gpu_export_stats)) {
      out_stats->version = MKG_GPU_EXPORT_ABI_VERSION;
      out_stats->frames_submitted =
          session->frames_submitted.load(std::memory_order_relaxed);
      out_stats->frames_repeated =
          session->frames_repeated.load(std::memory_order_relaxed);
      out_stats->gpu_copies =
          session->gpu_copies.load(std::memory_order_relaxed);
      out_stats->cpu_readbacks = 0;
      out_stats->packets_written =
          session->packets_written.load(std::memory_order_relaxed);
      out_stats->bytes_written =
          session->bytes_written.load(std::memory_order_relaxed);
    }
    return MKG_GPU_EXPORT_OK;
  } catch (const ExportFailure &e) {
    WriteError(out_error, e.status, e.native_code, e.what());
    return e.status;
  } catch (const std::exception &e) {
    WriteError(out_error, MKG_GPU_EXPORT_INTERNAL_ERROR, 0, e.what());
    return MKG_GPU_EXPORT_INTERNAL_ERROR;
  }
}

void mkg_gpu_export_destroy(mkg_gpu_export_session *session) { delete session; }

} // extern "C"
