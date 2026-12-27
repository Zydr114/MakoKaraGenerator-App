'use strict';

const SOFTWARE_VENDOR_IDS = new Set([0, 0x1414]);

function hardwareGpuCount(devices = []) {
  let count = 0;
  for (const device of devices) {
    if (!Number.isInteger(device?.vendorId) || SOFTWARE_VENDOR_IDS.has(device.vendorId)) continue;
    count++;
  }
  return count;
}

function resolvePreviewTransport({platform, envValue, gpuDevices} = {}) {
  const requested = typeof envValue === 'string' ? envValue.trim().toLowerCase() : '';
  if (requested) {
    if (requested !== 'shm' && requested !== 'dma-buf') {
      throw new Error(`Unsupported MAKO_PREVIEW_TRANSPORT: ${requested}`);
    }
    return {transport:requested, reason:'environment', backendEnv:{MAKO_PREVIEW_TRANSPORT:requested}};
  }
  if (platform === 'linux' && hardwareGpuCount(gpuDevices) > 1) {
    return {transport:'shm', reason:'multiple-gpus', backendEnv:{MAKO_PREVIEW_TRANSPORT_PREFERENCE:'shm'}};
  }
  // The renderer needs a GPU hint, but Server must still choose SHM for a CPU request.
  return {transport:platform === 'linux' ? 'dma-buf' : 'shm', reason:'platform-default', backendEnv:{}};
}

module.exports = {hardwareGpuCount, resolvePreviewTransport};
