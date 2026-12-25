#include "gpu-export.h"

#include <algorithm>
#include <cerrno>
#include <cstdio>
#include <cstring>
#include <fcntl.h>
#include <libdrm/drm_fourcc.h>
#include <stdexcept>
#include <string>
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
};

constexpr VkImageUsageFlags kStagingUsage =
    VK_IMAGE_USAGE_COLOR_ATTACHMENT_BIT | VK_IMAGE_USAGE_TRANSFER_SRC_BIT |
    VK_IMAGE_USAGE_TRANSFER_DST_BIT | VK_IMAGE_USAGE_SAMPLED_BIT;

constexpr VkImageUsageFlags kSlotUsage =
    VK_IMAGE_USAGE_COLOR_ATTACHMENT_BIT | VK_IMAGE_USAGE_TRANSFER_DST_BIT |
    VK_IMAGE_USAGE_TRANSFER_SRC_BIT | VK_IMAGE_USAGE_SAMPLED_BIT;

} // namespace

struct mkg_gpu_export_session {
  VkInstance vk_instance{};
  VkPhysicalDevice vk_physical{};
  VkDevice vk_device{};
  VkQueue vk_queue{};
  uint32_t vk_queue_family = 0;

  uint32_t width = 0;
  uint32_t height = 0;
  uint32_t packed_width = 0;  // width / 4 (RGBA8888 pixels holding 4 Y or 2 UV bytes each)
  uint32_t packed_height = 0; // height * 3 / 2 (rows 0..H-1 = Y, rows H..H*3/2-1 = UV)
  uint32_t fps_num = 30;
  uint32_t fps_den = 1;

  // Optimal RGBA8888 packed-NV12 target wrapped by SkiaSharp as GRBackendRenderTarget.
  VkImage staging_image{};
  VkDeviceMemory staging_memory{};
  VkDeviceSize staging_alloc_size{};
  VkCommandPool cmd_pool{};
  std::vector<ExportSlot> slots;
  size_t next_slot = 0;

  // VAAPI + FFmpeg libavcodec/libavformat state.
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

  bool finished = false;
  bool has_submitted_frame = false;
  uint64_t frames_submitted = 0;
  uint64_t frames_repeated = 0;
  uint64_t gpu_copies = 0;
  uint64_t packets_written = 0;
  uint64_t bytes_written = 0;

  ~mkg_gpu_export_session() { Cleanup(); }

  void Cleanup() noexcept {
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
      for (auto &slot : slots) {
        if (slot.va_surface != VA_INVALID_SURFACE) {
          vaDestroySurfaces(va_display, &slot.va_surface, 1);
          slot.va_surface = VA_INVALID_SURFACE;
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

    if (vk_device) {
      for (auto &slot : slots) {
        if (slot.fence && slot.fence_submitted) {
          vkWaitForFences(vk_device, 1, &slot.fence, VK_TRUE, UINT64_MAX);
          slot.fence_submitted = false;
        }
      }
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
  }

  void InitVulkan(const mkg_gpu_export_config &cfg) {
    uint32_t ext_count = 0;
    CheckVk(vkEnumerateDeviceExtensionProperties(vk_physical, nullptr,
                                                 &ext_count, nullptr),
            "enumerate extensions");
    std::vector<VkExtensionProperties> exts(ext_count);
    CheckVk(vkEnumerateDeviceExtensionProperties(vk_physical, nullptr,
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
        vkGetDeviceProcAddr(vk_device, "vkGetMemoryFdKHR"));
    auto get_modifier =
        reinterpret_cast<PFN_vkGetImageDrmFormatModifierPropertiesEXT>(
            vkGetDeviceProcAddr(vk_device,
                                "vkGetImageDrmFormatModifierPropertiesEXT"));
    if (!get_fd || !get_modifier) {
      throw ExportFailure(MKG_GPU_EXPORT_UNSUPPORTED,
                          "Vulkan DMA-BUF device proc addresses unavailable");
    }

    // 1. Create staging OPTIMAL RGBA8888 packed-NV12 image for SkiaSharp.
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
    CheckVk(vkCreateImage(vk_device, &stage_info, nullptr, &staging_image),
            "create staging image");

    VkMemoryRequirements stage_req{};
    vkGetImageMemoryRequirements(vk_device, staging_image, &stage_req);
    uint32_t stage_mem_type = FindMemoryType(
        vk_physical, stage_req.memoryTypeBits, VK_MEMORY_PROPERTY_DEVICE_LOCAL_BIT);
    VkMemoryAllocateInfo stage_alloc{VK_STRUCTURE_TYPE_MEMORY_ALLOCATE_INFO};
    stage_alloc.allocationSize = stage_req.size;
    stage_alloc.memoryTypeIndex = stage_mem_type;
    CheckVk(vkAllocateMemory(vk_device, &stage_alloc, nullptr, &staging_memory),
            "allocate staging memory");
    staging_alloc_size = stage_req.size;
    CheckVk(vkBindImageMemory(vk_device, staging_image, staging_memory, 0),
            "bind staging image");

    // 2. Create command pool.
    VkCommandPoolCreateInfo pool_info{
        VK_STRUCTURE_TYPE_COMMAND_POOL_CREATE_INFO};
    pool_info.queueFamilyIndex = vk_queue_family;
    pool_info.flags = VK_COMMAND_POOL_CREATE_RESET_COMMAND_BUFFER_BIT;
    CheckVk(vkCreateCommandPool(vk_device, &pool_info, nullptr, &cmd_pool),
            "create command pool");

    // 3. Allocate exportable linear DMA-BUF packed-NV12 slots.
    uint32_t count = cfg.slot_count ? cfg.slot_count : 2u;
    if (count < 2u || count > 4u)
      count = 2u;
    slots.resize(count);

    for (auto &slot : slots) {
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
      CheckVk(vkCreateImage(vk_device, &img_info, nullptr, &slot.image),
              "create dmabuf slot image");

      VkMemoryRequirements req{};
      vkGetImageMemoryRequirements(vk_device, slot.image, &req);
      uint32_t mem_type = FindMemoryType(vk_physical, req.memoryTypeBits,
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
      CheckVk(vkAllocateMemory(vk_device, &alloc, nullptr, &slot.memory),
              "allocate dmabuf slot memory");
      slot.allocation_size = req.size;
      CheckVk(vkBindImageMemory(vk_device, slot.image, slot.memory, 0),
              "bind dmabuf slot image");

      VkImageDrmFormatModifierPropertiesEXT actual_mod{
          VK_STRUCTURE_TYPE_IMAGE_DRM_FORMAT_MODIFIER_PROPERTIES_EXT};
      CheckVk(get_modifier(vk_device, slot.image, &actual_mod),
              "query slot modifier");
      if (actual_mod.drmFormatModifier != DRM_FORMAT_MOD_LINEAR) {
        throw ExportFailure(MKG_GPU_EXPORT_UNSUPPORTED,
                            "exported slot image modifier is not linear");
      }

      VkImageSubresource plane{VK_IMAGE_ASPECT_MEMORY_PLANE_0_BIT_EXT, 0, 0};
      VkSubresourceLayout layout{};
      vkGetImageSubresourceLayout(vk_device, slot.image, &plane, &layout);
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
      CheckVk(get_fd(vk_device, &fd_info, &fd), "export slot dmabuf fd");
      if (fcntl(fd, F_SETFD, FD_CLOEXEC) < 0) {
        close(fd);
        throw ExportFailure(MKG_GPU_EXPORT_IO_ERROR, "fcntl FD_CLOEXEC failed",
                            errno);
      }
      slot.dmabuf_fd = fd;

      VkCommandBufferAllocateInfo cmd_alloc{
          VK_STRUCTURE_TYPE_COMMAND_BUFFER_ALLOCATE_INFO};
      cmd_alloc.commandPool = cmd_pool;
      cmd_alloc.level = VK_COMMAND_BUFFER_LEVEL_PRIMARY;
      cmd_alloc.commandBufferCount = 1;
      CheckVk(vkAllocateCommandBuffers(vk_device, &cmd_alloc, &slot.cmd),
              "allocate slot cmd");

      VkFenceCreateInfo fence_info{VK_STRUCTURE_TYPE_FENCE_CREATE_INFO};
      CheckVk(vkCreateFence(vk_device, &fence_info, nullptr, &slot.fence),
              "create slot fence");
    }
  }

  void InitVaapiAndEncoder(const mkg_gpu_export_config &cfg) {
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

    // Import each packed linear DMA-BUF slot as a 2-plane NV12 VASurfaceID (zero copy, zero CSC!).
    for (auto &slot : slots) {
      VADRMPRIMESurfaceDescriptor prime{};
      prime.fourcc = VA_FOURCC_NV12;
      prime.width = width;
      prime.height = height;
      prime.num_objects = 1;
      prime.objects[0].fd = slot.dmabuf_fd;
      prime.objects[0].size = static_cast<uint32_t>(slot.allocation_size);
      prime.objects[0].drm_format_modifier = DRM_FORMAT_MOD_LINEAR;
      prime.num_layers = 2;
      // Layer 0: Y plane (rows 0 .. height-1)
      prime.layers[0].drm_format = DRM_FORMAT_R8;
      prime.layers[0].num_planes = 1;
      prime.layers[0].object_index[0] = 0;
      prime.layers[0].offset[0] = static_cast<uint32_t>(slot.offset);
      prime.layers[0].pitch[0] = static_cast<uint32_t>(slot.stride);
      // Layer 1: interleaved UV plane (rows height .. height*3/2-1)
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
        // Fallback descriptor layout: 1 combined DRM_FORMAT_NV12 layer with 2 planes.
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

    // Create VAAPI VPP context for pure VRAM NV12 -> NV12 blit (zero color conversion).
    CheckVa(vaCreateConfig(va_display, VAProfileNone, VAEntrypointVideoProc,
                           nullptr, 0, &vpp_config),
            "create VPP config");
    CheckVa(vaCreateContext(va_display, vpp_config, static_cast<int>(width),
                            static_cast<int>(height), VA_PROGRESSIVE, nullptr,
                            0, &vpp_context),
            "create VPP context");

    // Allocate VAAPI NV12 hw_frames_ctx for h264_vaapi.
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

    // Create h264_vaapi encoder.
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

    // Create MP4 muxer.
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
  }

  void CopyStagingToSlot(ExportSlot &slot, VkImageLayout source_layout) {
    if (slot.fence_submitted) {
      CheckVk(vkWaitForFences(vk_device, 1, &slot.fence, VK_TRUE, UINT64_MAX),
              "wait previous slot fence");
      CheckVk(vkResetFences(vk_device, 1, &slot.fence), "reset slot fence");
      slot.fence_submitted = false;
    }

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
    pre[0].image = staging_image;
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
        slot.external_owned ? vk_queue_family : VK_QUEUE_FAMILY_IGNORED;
    pre[1].image = slot.image;
    pre[1].subresourceRange = range;

    vkCmdPipelineBarrier(slot.cmd, VK_PIPELINE_STAGE_ALL_COMMANDS_BIT,
                         VK_PIPELINE_STAGE_TRANSFER_BIT, 0, 0, nullptr, 0,
                         nullptr, 2, pre);

    VkImageCopy region{};
    region.srcSubresource = {VK_IMAGE_ASPECT_COLOR_BIT, 0, 0, 1};
    region.dstSubresource = {VK_IMAGE_ASPECT_COLOR_BIT, 0, 0, 1};
    region.extent = {packed_width, packed_height, 1};
    vkCmdCopyImage(slot.cmd, staging_image,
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
    post[0].image = staging_image;
    post[0].subresourceRange = range;

    post[1].sType = VK_STRUCTURE_TYPE_IMAGE_MEMORY_BARRIER;
    post[1].srcAccessMask = VK_ACCESS_TRANSFER_WRITE_BIT;
    post[1].dstAccessMask = 0;
    post[1].oldLayout = VK_IMAGE_LAYOUT_TRANSFER_DST_OPTIMAL;
    post[1].newLayout = VK_IMAGE_LAYOUT_GENERAL;
    post[1].srcQueueFamilyIndex = vk_queue_family;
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
    CheckVk(vkQueueSubmit(vk_queue, 1, &submit, slot.fence), "submit slot copy");
    slot.fence_submitted = true;
    slot.external_owned = true;
    CheckVk(vkWaitForFences(vk_device, 1, &slot.fence, VK_TRUE, UINT64_MAX),
            "wait slot copy fence");
    CheckVk(vkResetFences(vk_device, 1, &slot.fence), "reset slot copy fence");
    slot.fence_submitted = false;
    gpu_copies++;
  }

  void CopyNv12SlotToEncoderSurface(ExportSlot &slot,
                                    VASurfaceID dst_nv12_surface) {
    VARectangle rect{0, 0, static_cast<uint16_t>(width),
                     static_cast<uint16_t>(height)};
    VAProcPipelineParameterBuffer param{};
    param.surface = slot.va_surface;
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
      bytes_written += static_cast<uint64_t>(std::max(0, packet->size));
      packets_written++;
      int write_ret = av_interleaved_write_frame(fmt_ctx, packet);
      av_packet_unref(packet);
      CheckAv(write_ret, "write mp4 packet");
    }
  }

  void SubmitFrame(int64_t pts, bool repeat_previous,
                   VkImageLayout source_layout) {
    if (finished) {
      throw ExportFailure(MKG_GPU_EXPORT_INVALID_ARGUMENT,
                          "export session already finished");
    }
    AVFrame *frame = av_frame_alloc();
    if (!frame) {
      throw ExportFailure(MKG_GPU_EXPORT_OUT_OF_MEMORY, "av_frame_alloc failed");
    }
    try {
      if (repeat_previous && last_nv12_frame) {
        CheckAv(av_frame_ref(frame, last_nv12_frame), "ref cached NV12 frame");
        frames_repeated++;
      } else {
        ExportSlot &slot = slots[next_slot % slots.size()];
        next_slot++;
        CopyStagingToSlot(slot, source_layout);
        CheckAv(av_hwframe_get_buffer(enc_ctx->hw_frames_ctx, frame, 0),
                "get VAAPI encoder NV12 surface");
        auto dst_surface = static_cast<VASurfaceID>(
            reinterpret_cast<uintptr_t>(frame->data[3]));
        CopyNv12SlotToEncoderSurface(slot, dst_surface);

        if (last_nv12_frame) {
          av_frame_unref(last_nv12_frame);
        } else {
          last_nv12_frame = av_frame_alloc();
        }
        if (last_nv12_frame) {
          av_frame_ref(last_nv12_frame, frame);
        }
      }

      frame->pts = pts;
      CheckAv(avcodec_send_frame(enc_ctx, frame), "send frame to h264_vaapi");
      av_frame_free(&frame);
      DrainPackets();
      frames_submitted++;
      has_submitted_frame = true;
    } catch (...) {
      av_frame_free(&frame);
      throw;
    }
  }

  void Finish() {
    if (finished)
      return;
    finished = true;
    if (has_submitted_frame) {
      CheckAv(avcodec_send_frame(enc_ctx, nullptr), "flush h264_vaapi");
      DrainPackets();
    }
    CheckAv(av_write_trailer(fmt_ctx), "write mp4 trailer");
    if (fmt_ctx->pb) {
      CheckAv(avio_closep(&fmt_ctx->pb), "close output mp4 file");
    }
  }
};

extern "C" {

uint32_t mkg_gpu_export_abi_version(void) { return MKG_GPU_EXPORT_ABI_VERSION; }

mkg_gpu_export_status mkg_gpu_export_create(
    const mkg_gpu_export_context *context,
    const mkg_gpu_export_config *config,
    mkg_gpu_export_session **out_session,
    mkg_gpu_export_target_info *out_target,
    mkg_gpu_export_error *out_error) {
  try {
    if (!context || !config || !out_session || !out_target ||
        context->size < sizeof(mkg_gpu_export_context) ||
        config->size < sizeof(mkg_gpu_export_config) ||
        out_target->size < sizeof(mkg_gpu_export_target_info) ||
        context->version != MKG_GPU_EXPORT_ABI_VERSION ||
        config->version != MKG_GPU_EXPORT_ABI_VERSION ||
        config->width == 0 || config->height == 0 ||
        (config->width % 4) != 0 || (config->height % 2) != 0 ||
        config->fps_num == 0 || config->fps_den == 0 ||
        !config->output_path || config->output_path[0] == '\0') {
      throw ExportFailure(MKG_GPU_EXPORT_INVALID_ARGUMENT,
                          "invalid gpu export arguments (width must be multiple of 4, height multiple of 2)");
    }

    auto *session = new mkg_gpu_export_session();
    try {
      session->vk_instance = reinterpret_cast<VkInstance>(context->instance);
      session->vk_physical =
          reinterpret_cast<VkPhysicalDevice>(context->physical_device);
      session->vk_device = reinterpret_cast<VkDevice>(context->device);
      session->vk_queue = reinterpret_cast<VkQueue>(context->queue);
      session->vk_queue_family = context->queue_family;
      session->width = config->width;
      session->height = config->height;
      session->packed_width = config->width / 4u;
      session->packed_height = (config->height * 3u) / 2u;
      session->fps_num = config->fps_num;
      session->fps_den = config->fps_den;

      session->InitVulkan(*config);
      session->InitVaapiAndEncoder(*config);

      out_target->version = MKG_GPU_EXPORT_ABI_VERSION;
      out_target->vk_image = reinterpret_cast<uint64_t>(session->staging_image);
      out_target->vk_device_memory =
          reinterpret_cast<uint64_t>(session->staging_memory);
      out_target->allocation_bytes = session->staging_alloc_size;
      out_target->width = session->packed_width;
      out_target->height = session->packed_height;
      out_target->vk_format = static_cast<uint32_t>(VK_FORMAT_R8G8B8A8_UNORM);
      out_target->vk_tiling = static_cast<uint32_t>(VK_IMAGE_TILING_OPTIMAL);
      out_target->vk_usage = static_cast<uint32_t>(kStagingUsage);
      out_target->vk_initial_layout =
          static_cast<uint32_t>(VK_IMAGE_LAYOUT_UNDEFINED);
      out_target->queue_family = session->vk_queue_family;
      out_target->reserved = 0;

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

mkg_gpu_export_status mkg_gpu_export_submit_frame(
    mkg_gpu_export_session *session, int64_t pts, uint32_t repeat_previous,
    uint32_t source_layout, mkg_gpu_export_error *out_error) {
  try {
    if (!session) {
      throw ExportFailure(MKG_GPU_EXPORT_INVALID_ARGUMENT, "null session");
    }
    session->SubmitFrame(pts, repeat_previous != 0,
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
      out_stats->frames_submitted = session->frames_submitted;
      out_stats->frames_repeated = session->frames_repeated;
      out_stats->gpu_copies = session->gpu_copies;
      out_stats->cpu_readbacks = 0;
      out_stats->packets_written = session->packets_written;
      out_stats->bytes_written = session->bytes_written;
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
