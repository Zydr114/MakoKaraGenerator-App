import { constants, copyFileSync, lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import backendHost from '../desktop/runtime/backend-host.cjs';

const RECIPE = 'build-windows-export-tools.ps1';
const MANIFEST = 'media-bundle.json';
const PINNED_FILES = Object.freeze({
  'ffmpeg-946fcce07b.tar.gz': '86f82e82456005881d1b97e9ce02f8a40bf2d181c8c958f8ae736886fdba2a34',
  'x264-31e19f92.tar.gz': 'd053c9d86988d6bc78237ca5205865c5ddf99c98ef4cd9927eec8f6d388f6dd9',
  'x265_4.2.tar.gz': '40b1ea0453e0309f0eba934e0ddf533f8f6295966679e8894e8f1c1c8d5e1210',
  'libvpx-1.17.0.tar.gz': '1020f184046187baa2985dbde38e0691f49c44088bca7a1842b0236c6081dc0a',
  'opus-1.6.1.tar.gz': '6ffcb593207be92584df15b32466ed64bbec99109f007c82205f0194572411a1',
  'x265-COPYING.txt': 'd8afb1bcc7a2cfc603683b168d6987ef0a48e59e0da3693bf55c5d33b67e2b49',
  'libvpx-LICENSE.txt': '8267348d5af1262c11d1a08de2f5afc77457755f1ac658627dd9acf71011d615',
  'libvpx-PATENTS.txt': 'cc3273e0694ea5896145e0677699b53471b03ea43021ddc50e7923fbb9f5023c',
  'opus-COPYING.txt': '01e1167d54a096d123cf6dfbbeb19587278845c6481d2d66d545669846079551',
  'rubberband-3.3.0.tar.gz': '2bb837fe00932442ca90e185af8a468f7591df0c002b4a9e27a1bced1563ac84',
  'RubberBand-COPYING.txt': 'cedd4c1885d75991bf1077cc6e33359103cf04fbc996f20d30ab043d5fc5fcc5',
  'zlib-1.4.tar.gz': '02dd159783677a749c04adbdd02b55b8a2bcc7e054f51b76b549199a916ad584',
  'nv-codec-headers-12.1.14.1.tar.gz': '043e46265517855f13bcb98b3a225b2761b2a83983b1645fa1d05876f1c3a781',
  'AMF-headers-v1.5.3.tar.gz': '0f521ad98041f8001147cded4a660127f18b1c27a801a5cd691bda1fa48381be',
  'FFmpeg-LICENSE.txt': '2e1d16c72fd74e12063776371da757322f8b77589386532f4fd8634bde7de1af',
  'FFmpeg-COPYING.GPLv2.txt': '8177f97513213526df2cf6184d8ff986c675afb514d4e68a404010521b880643',
  'x264-COPYING.txt': '32b1062f7da84967e7019d01ab805935caa7ab7321a7ced0e30ebe75e5df1670',
  'zlib-LICENSE.txt': 'e32ff4e00d9d94930537635291da39e7e612703334bf6fde8c7f1686fe8a45a2',
  'LLVM-LICENSE.txt': '8d85c1057d742e597985c7d4e6320b015a9139385cff4cbae06ffc0ebe89afee',
  'MinGW-w64-runtime-LICENSE.txt': '1db8da07b436c68833c0673ffee3d9fcb2526047f3820b81661865dfedc79a1f',
  'winpthreads-LICENSE.txt': '63263614cdd29f2f93cba85e992f041b31f9fc7b4033692f31269489a8a1b177',
});
const PAYLOAD = [RECIPE, 'FFmpeg-Provenance.txt', ...Object.keys(PINNED_FILES), 'ffmpeg.exe', 'ffprobe.exe', 'rubberband.dll'];

function requireMediaFile(input) {
  if (!lstatSync(input, { throwIfNoEntry: false })?.isFile() || !backendHost.isSamePath(realpathSync(input), input)) {
    throw new Error(`Missing or linked export media bundle file: ${input}`);
  }
}

export function verifyMediaPin(input, sha256) {
  requireMediaFile(input);
  if (backendHost.sha256FileSync(input) !== sha256) {
    throw new Error(`SHA-256 mismatch for export media bundle file: ${input}`);
  }
}

export function windowsMediaInputs(root, options) {
  if (options['ffmpeg-source'] !== undefined) {
    throw new Error('--ffmpeg-source is no longer supported; --ffmpeg-dir must contain the built tools and their matching sources');
  }
  const directory = resolve(options['ffmpeg-dir'] ?? join(root, '.local/windows-export-tools'));
  const manifest = readBundleManifest(directory);
  for (const name of PAYLOAD) verifyMediaPin(join(directory, name), manifest.files[name]);
  return { directory };
}

function readBundleManifest(directory) {
  if (!lstatSync(directory, { throwIfNoEntry: false })?.isDirectory() ||
      !backendHost.isSamePath(realpathSync(directory), directory)) {
    throw new Error(`--ffmpeg-dir must be a non-linked bundle directory from ${RECIPE}: ${directory}`);
  }
  const manifestPath = join(directory, MANIFEST);
  if (!lstatSync(manifestPath, { throwIfNoEntry: false })) {
    throw new Error(`Missing export media bundle manifest: ${manifestPath}; run ${RECIPE}`);
  }
  requireMediaFile(manifestPath);
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  const files = manifest?.files;
  if (manifest?.schemaVersion !== 1 || manifest?.target !== 'windows-x64' ||
      !files || typeof files !== 'object' || Array.isArray(files) || Object.keys(files).length !== PAYLOAD.length ||
      !PAYLOAD.every((name) => Object.hasOwn(files, name) && typeof files[name] === 'string' && /^[0-9a-f]{64}$/.test(files[name]))) {
    throw new Error(`Invalid Windows export media bundle manifest: ${manifestPath}`);
  }
  const pins = { ...PINNED_FILES, [RECIPE]: backendHost.sha256FileSync(join(import.meta.dirname, RECIPE)) };
  for (const [name, sha256] of Object.entries(pins)) {
    if (files[name] !== sha256) throw new Error(`Export media bundle pin mismatch for ${name}; rebuild with ${RECIPE}`);
  }
  return { schemaVersion: 1, target: 'windows-x64', files };
}

export function stageWindowsMedia({ directory }, resources) {
  const manifest = readBundleManifest(directory);
  const tools = join(resources, 'media-tools');
  mkdirSync(tools);
  for (const name of PAYLOAD) {
    const source = join(directory, name);
    requireMediaFile(source);
    const target = join(tools, name);
    copyFileSync(source, target, constants.COPYFILE_EXCL);
    verifyMediaPin(target, manifest.files[name]);
  }
  writeFileSync(join(tools, MANIFEST), `${JSON.stringify(manifest, null, 2)}\n`, { flag: 'wx' });
}
