'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {hardwareGpuCount, resolvePreviewTransport} = require('./preview-transport.cjs');

test('Linux defaults to SHM when Electron sees multiple hardware adapters', () => {
  const gpus = [{vendorId:0x10de,deviceId:0x2684},{vendorId:0x8086,deviceId:0x46a6},
    {vendorId:0x1414,deviceId:0x8c}];
  assert.equal(hardwareGpuCount(gpus),2);
  assert.deepEqual(resolvePreviewTransport({platform:'linux',gpuDevices:gpus}),
    {transport:'shm',reason:'multiple-gpus',backendEnv:{MAKO_PREVIEW_TRANSPORT_PREFERENCE:'shm'}});
});

test('Linux keeps DMA-BUF on one hardware GPU and ignores software devices', () => {
  assert.deepEqual(resolvePreviewTransport({platform:'linux',gpuDevices:[
    {vendorId:0x1002,deviceId:0x164e},{vendorId:0x1414,deviceId:0x8c}]}),
  {transport:'dma-buf',reason:'platform-default',backendEnv:{}});
  assert.deepEqual(resolvePreviewTransport({platform:'linux',gpuDevices:[{vendorId:0x1414,deviceId:0x8c}]}),
    {transport:'dma-buf',reason:'platform-default',backendEnv:{}});
});

test('explicit transport choice takes precedence over the multi-GPU compatibility default', () => {
  const gpuDevices=[{vendorId:0x10de,deviceId:1},{vendorId:0x8086,deviceId:2}];
  assert.deepEqual(resolvePreviewTransport({platform:'linux',envValue:'dma-buf',gpuDevices}),
    {transport:'dma-buf',reason:'environment',backendEnv:{MAKO_PREVIEW_TRANSPORT:'dma-buf'}});
  assert.deepEqual(resolvePreviewTransport({platform:'linux',envValue:'shm',gpuDevices}),
    {transport:'shm',reason:'environment',backendEnv:{MAKO_PREVIEW_TRANSPORT:'shm'}});
  assert.throws(()=>resolvePreviewTransport({platform:'linux',envValue:'bad',gpuDevices}),/Unsupported MAKO_PREVIEW_TRANSPORT/);
});

test('other platforms continue to default to SHM', () => {
  assert.deepEqual(resolvePreviewTransport({platform:'win32',gpuDevices:[
    {vendorId:0x10de,deviceId:1},{vendorId:0x8086,deviceId:2}]}),
  {transport:'shm',reason:'platform-default',backendEnv:{}});
});
