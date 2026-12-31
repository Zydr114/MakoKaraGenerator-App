#pragma once
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

#define MKG_GPU_EXPORT_ABI_VERSION 3u

typedef enum mkg_gpu_export_status {
  MKG_GPU_EXPORT_OK = 0,
  MKG_GPU_EXPORT_UNSUPPORTED = 1,
  MKG_GPU_EXPORT_INVALID_ARGUMENT = 2,
  MKG_GPU_EXPORT_DEVICE_LOST = 3,
  MKG_GPU_EXPORT_IO_ERROR = 4,
  MKG_GPU_EXPORT_OUT_OF_MEMORY = 5,
  MKG_GPU_EXPORT_INTERNAL_ERROR = 6,
  MKG_GPU_EXPORT_CANCELLED = 7,
} mkg_gpu_export_status;

typedef struct mkg_gpu_export_error {
  uint32_t size;
  uint32_t version;
  int32_t status;
  int32_t native_code;
  char message[256];
} mkg_gpu_export_error;

typedef struct mkg_gpu_export_context {
  uint32_t size;
  uint32_t version;
  uint64_t instance;
  uint64_t physical_device;
  uint64_t device;
  uint64_t queue;
  uint32_t queue_family;
  uint32_t reserved;
} mkg_gpu_export_context;

typedef struct mkg_gpu_export_config {
  uint32_t size;
  uint32_t version;
  uint32_t width;
  uint32_t height;
  uint32_t fps_num;
  uint32_t fps_den;
  int32_t qp;
  uint32_t slots_per_lane;
  const char *vaapi_device_path;
  const char *output_path;
} mkg_gpu_export_config;

typedef struct mkg_gpu_export_target_info {
  uint32_t size;
  uint32_t version;
  uint64_t vk_image;
  uint64_t vk_device_memory;
  uint64_t allocation_bytes;
  uint32_t width;
  uint32_t height;
  uint32_t vk_format;
  uint32_t vk_tiling;
  uint32_t vk_usage;
  uint32_t vk_initial_layout;
  uint32_t queue_family;
  uint32_t reserved;
} mkg_gpu_export_target_info;

typedef struct mkg_gpu_export_stats {
  uint32_t size;
  uint32_t version;
  uint64_t frames_submitted;
  uint64_t frames_repeated;
  uint64_t gpu_copies;
  uint64_t cpu_readbacks;
  uint64_t packets_written;
  uint64_t bytes_written;
} mkg_gpu_export_stats;

typedef struct mkg_gpu_export_session mkg_gpu_export_session;

uint32_t mkg_gpu_export_abi_version(void);

mkg_gpu_export_status mkg_gpu_export_create_multi(
    const mkg_gpu_export_context *contexts,
    uint32_t lane_count,
    const mkg_gpu_export_config *config,
    mkg_gpu_export_session **out_session,
    mkg_gpu_export_target_info *out_targets,
    mkg_gpu_export_error *out_error);

mkg_gpu_export_status mkg_gpu_export_acquire_lane_slot(
    mkg_gpu_export_session *session,
    uint32_t lane_index,
    uint32_t *out_slot_index,
    mkg_gpu_export_error *out_error);

// Submit a copy on this lane's graphics queue. A successful enqueue transfers
// the slot to the encoder, which waits on its fence before accessing the image.
// On failure the caller must release the slot. Reuse the staging image only
// through the same queue, in source_layout.
mkg_gpu_export_status mkg_gpu_export_copy_lane_slot(
    mkg_gpu_export_session *session,
    uint32_t lane_index,
    uint32_t slot_index,
    uint32_t source_layout,
    mkg_gpu_export_error *out_error);

mkg_gpu_export_status mkg_gpu_export_enqueue_frame(
    mkg_gpu_export_session *session,
    int64_t pts,
    uint32_t lane_index,
    uint32_t slot_index,
    uint32_t repeat_previous,
    mkg_gpu_export_error *out_error);

void mkg_gpu_export_release_lane_slot(
    mkg_gpu_export_session *session,
    uint32_t lane_index,
    uint32_t slot_index);

void mkg_gpu_export_cancel(mkg_gpu_export_session *session);

mkg_gpu_export_status mkg_gpu_export_finish(
    mkg_gpu_export_session *session,
    mkg_gpu_export_stats *out_stats,
    mkg_gpu_export_error *out_error);

void mkg_gpu_export_destroy(mkg_gpu_export_session *session);

#ifdef __cplusplus
}
#endif
