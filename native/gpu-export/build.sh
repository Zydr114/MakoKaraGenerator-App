#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
mkdir -p build

vulkan_headers="${VULKAN_INCLUDE_DIR:-}"
if [[ -z "$vulkan_headers" ]]; then
  if [[ -f /usr/include/vulkan/vulkan.h ]]; then
    vulkan_headers="/usr/include"
  else
    vulkan_headers="$(bash ../gpu-preview/bootstrap-headers.sh)"
  fi
fi

if [[ ! -f "$vulkan_headers/vulkan/vulkan.h" ]]; then
  echo 'Vulkan headers unavailable: install vulkan-headers or set VULKAN_INCLUDE_DIR.' >&2
  exit 1
fi

if ! pkg-config --exists libavformat libavcodec libavutil libva libva-drm libdrm; then
  echo 'Missing pkg-config dependencies (libavformat, libavcodec, libavutil, libva, libva-drm, libdrm).' >&2
  exit 1
fi

cxx="${CXX:-c++}"
read -r -a av_cflags <<< "$(pkg-config --cflags libavformat libavcodec libavutil libva libva-drm libdrm)"
read -r -a av_libs <<< "$(pkg-config --libs libavformat libavcodec libavutil libva libva-drm libdrm)"

common_flags=(-std=c++20 -Wall -Wextra -Werror -Wno-missing-field-initializers -O2 -I"$vulkan_headers" "${av_cflags[@]}")

"$cxx" "${common_flags[@]}" -fPIC -shared gpu-export.cc \
  -Wl,--version-script=exports.map \
  -lvulkan "${av_libs[@]}" \
  -o build/libmako_gpu_export.so

"$cxx" "${common_flags[@]}" check-export.cc \
  -Lbuild -Wl,-rpath,'$ORIGIN' -lmako_gpu_export -lvulkan \
  -o build/gpu-export-check
