#Requires -Version 7.0
[CmdletBinding()]
param(
    [switch]$ListPins,
    [switch]$CheckToolchainOnly,
    [string]$CacheDirectory = (Join-Path $PSScriptRoot '../.local/windows-media-cache'),
    [string]$OutputDirectory = (Join-Path $PSScriptRoot '../.local/windows-export-tools'),
    [ValidateRange(1, 64)] [int]$Jobs = [Math]::Min(8, [Environment]::ProcessorCount)
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

$pins = [ordered]@{
    'ffmpeg-946fcce07b.tar.gz' = @('86f82e82456005881d1b97e9ce02f8a40bf2d181c8c958f8ae736886fdba2a34', 'https://codeload.github.com/FFmpeg/FFmpeg/tar.gz/946fcce07b')
    'x264-31e19f92.tar.gz' = @('d053c9d86988d6bc78237ca5205865c5ddf99c98ef4cd9927eec8f6d388f6dd9', 'https://code.videolan.org/videolan/x264/-/archive/31e19f92f00c7003fa115047ce50978bc98c3a0d/x264-31e19f92f00c7003fa115047ce50978bc98c3a0d.tar.gz')
    'x265_4.2.tar.gz' = @('40b1ea0453e0309f0eba934e0ddf533f8f6295966679e8894e8f1c1c8d5e1210', 'https://download.videolan.org/pub/videolan/x265/x265_4.2.tar.gz')
    'libvpx-1.17.0.tar.gz' = @('1020f184046187baa2985dbde38e0691f49c44088bca7a1842b0236c6081dc0a', 'https://codeload.github.com/webmproject/libvpx/tar.gz/refs/tags/v1.17.0')
    'opus-1.6.1.tar.gz' = @('6ffcb593207be92584df15b32466ed64bbec99109f007c82205f0194572411a1', 'https://downloads.xiph.org/releases/opus/opus-1.6.1.tar.gz')
    'rubberband-3.3.0.tar.gz' = @('2bb837fe00932442ca90e185af8a468f7591df0c002b4a9e27a1bced1563ac84', 'https://codeload.github.com/breakfastquay/rubberband/tar.gz/refs/tags/v3.3.0')
    'zlib-1.4.tar.gz' = @('02dd159783677a749c04adbdd02b55b8a2bcc7e054f51b76b549199a916ad584', 'https://zlib.net/fossils/zlib-1.4.tar.gz')
    'nv-codec-headers-12.1.14.1.tar.gz' = @('043e46265517855f13bcb98b3a225b2761b2a83983b1645fa1d05876f1c3a781', 'https://github.com/FFmpeg/nv-codec-headers/releases/download/n12.1.14.1/nv-codec-headers-12.1.14.1.tar.gz')
    'AMF-headers-v1.5.3.tar.gz' = @('0f521ad98041f8001147cded4a660127f18b1c27a801a5cd691bda1fa48381be', 'https://github.com/GPUOpen-LibrariesAndSDKs/AMF/releases/download/v1.5.3/AMF-headers-v1.5.3.tar.gz')
    'llvm-mingw-20261117-ucrt-x86_64.zip' = @('4d002e330a0f703625aa5ccbc37e96f8f824413e163bfc7336774aabd2c3a412', 'https://github.com/mstorsjo/llvm-mingw/releases/download/20261117/llvm-mingw-20261117-ucrt-x86_64.zip')
    'msys2-base-x86_64-20260927.tar.xz' = @('ea2f31a0b6ade63914ce441ffb022f0f6aa96982bfefa2326460a26d5fb01322', 'https://repo.msys2.org/distrib/x86_64/msys2-base-x86_64-20260927.tar.xz')
    'diffutils.tar.zst' = @('7902c8ce3d4dd69a0f5e98dc9d5c83c17b23314ba486169db57ef6e2835ce3b6', 'https://repo.msys2.org/msys/x86_64/diffutils-3.12-1-x86_64.pkg.tar.zst')
    'make.tar.zst' = @('af0bdba17f06fe037f0194069adaa31a8fe45f1a11381501896aea1fae37bd5d', 'https://repo.msys2.org/msys/x86_64/make-4.4.1-3-x86_64.pkg.tar.zst')
    'nasm.tar.zst' = @('1ab3d9d7f86f57a66cc506799648527b9215c3eb1b7bd404d886d59b503a05b7', 'https://repo.msys2.org/msys/x86_64/nasm-3.02-1-x86_64.pkg.tar.zst')
    'perl.tar.zst' = @('fe3076e4066df5f34feed3be5a382bb54b631c0f1d80175e2ca29392191b69d3', 'https://repo.msys2.org/msys/x86_64/perl-5.42.3-5-x86_64.pkg.tar.zst')
    'pkgconf.tar.zst' = @('38efd4928ac0cb06e9bd558baa533fc923c0592115bf9bd44970250f3ae2cb7e', 'https://repo.msys2.org/msys/x86_64/pkgconf-2.5.1-1-x86_64.pkg.tar.zst')
}

$sources = @(
    'ffmpeg-946fcce07b.tar.gz', 'x264-31e19f92.tar.gz', 'x265_4.2.tar.gz', 'libvpx-1.17.0.tar.gz',
    'opus-1.6.1.tar.gz', 'rubberband-3.3.0.tar.gz', 'zlib-1.4.tar.gz',
    'nv-codec-headers-12.1.14.1.tar.gz', 'AMF-headers-v1.5.3.tar.gz'
)

# Keep the standalone, offline recipe authoritative for both downloads and extraction.
if ($CheckToolchainOnly) {
    foreach ($name in $sources) {
        if ($name -notlike 'libvpx-*') { $pins.Remove($name) }
    }
}
if ($ListPins) { return $pins }

if (-not $IsWindows -or [Runtime.InteropServices.RuntimeInformation]::OSArchitecture -ne 'X64') {
    throw 'This recipe requires native x64 Windows.'
}

function Assert-Pin([string]$Path, [string]$Hash, [string]$Url) {
    if (-not (Test-Path -LiteralPath $Path -PathType Leaf) -or
        (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash -ne $Hash) {
        throw "Missing or SHA-256 mismatch: $Path. Expected $Hash from $Url"
    }
}

function Invoke-Checked([string]$Command, [string[]]$Arguments) {
    & $Command @Arguments
    if ($LASTEXITCODE -ne 0) { throw "$Command exited with code $LASTEXITCODE" }
}

$cache = (Resolve-Path -LiteralPath $CacheDirectory).Path
# Hosted runners can expose multiple installations. Passing an array to
# Invoke-Checked's string[] would join the matches into one invalid path.
$cmakeExe = (Get-Command cmake.exe -CommandType Application -TotalCount 1 -ErrorAction Stop).Path
$ninjaExe = (Get-Command ninja.exe -CommandType Application -TotalCount 1 -ErrorAction Stop).Path
$output = [IO.Path]::GetFullPath($OutputDirectory, (Get-Location).Path)
if (-not $CheckToolchainOnly -and (Test-Path -LiteralPath $output)) { throw "Output already exists: $output" }
foreach ($name in $pins.Keys) {
    Assert-Pin (Join-Path $cache $name) @($pins[$name])[0] @($pins[$name])[1]
}

$work = Join-Path (Split-Path -Parent $output) '.windows-export-work' ([Guid]::NewGuid().ToString('N'))
$null = New-Item -ItemType Directory -Path $work
$recipeSnapshot = Join-Path $work 'build-windows-export-tools.ps1'
Copy-Item -LiteralPath $PSCommandPath -Destination $recipeSnapshot
Write-Host "[windows-export-tools] Work directory: $work"
$tar = Join-Path $env:SystemRoot 'System32/tar.exe'
$msys = Join-Path $work 'msys64'
$toolchain = Join-Path $work 'llvm-mingw-20261117-ucrt-x86_64'
$ffmpegSource = Join-Path $work 'FFmpeg-946fcce07b'
$x264Source = Join-Path $work 'x264-31e19f92f00c7003fa115047ce50978bc98c3a0d'
$zlibSource = Join-Path $work 'zlib-1.4'
foreach ($name in $pins.Keys) {
    Write-Host "[windows-export-tools] Extracting $name"
    if ($name.EndsWith('.tar.zst')) {
        Invoke-Checked $tar @('-xf', (Join-Path $cache $name), '-C', $msys, 'usr')
    } else {
        Invoke-Checked $tar @('-xf', (Join-Path $cache $name), '-C', $work)
    }
}

$recipe = @'
set -euo pipefail
export LC_ALL=C TZ=UTC SOURCE_DATE_EPOCH=0
export PATH="$PWD/llvm-mingw-20261117-ucrt-x86_64/bin:/usr/bin"
cmake_exe=$(cygpath -u "$2")
ninja_exe=$(cygpath -u "$3")
ninja_native=$(cygpath -m "$3")
"$cmake_exe" --version
"$ninja_exe" --version
unset CFLAGS CPPFLAGS CXXFLAGS LDFLAGS PKG_CONFIG_PATH PKG_CONFIG_SYSROOT_DIR \
    MAKEFLAGS MFLAGS MAKEFILES CC CXX AR AS LD NM RANLIB STRIP RC CL C_INCLUDE_PATH \
    CPLUS_INCLUDE_PATH CPATH LIBRARY_PATH INCLUDE LIB LIBPATH
target=x86_64-w64-mingw32
jobs="$1"

# Run the actual binaries under the isolated PATH, including DLL and Perl module loading.
printf '%s\n' '[windows-export-tools] Checking MSYS2 and LLVM tools'
failed=0
# FFmpeg uses the llvm-mingw gcc wrapper for host tools during cross configuration.
for tool in diff cmp make nasm perl pkg-config awk sed grep gcc \
    "$target-clang" "$target-clang++" "$target-windres" llvm-ar llvm-nm llvm-ranlib llvm-strip llvm-readobj; do
    if ! "$tool" --version >/dev/null; then
        printf '[windows-export-tools] Missing or unusable tool: %s\n' "$tool" >&2
        failed=1
    fi
done
(( failed == 0 )) || exit 1
perl -MGetopt::Long -e 1

printf '%s\n' '[windows-export-tools] Building static libvpx'
cd libvpx-1.17.0
CROSS="$target-" CC="$target-clang" CXX="$target-clang++" LD="$target-clang" AR=llvm-ar STRIP=llvm-strip \
    ./configure --target=x86_64-win64-gcc --as=nasm --disable-examples --disable-tools --disable-docs \
    --disable-unit-tests --disable-vp8 --disable-webm-io --disable-libyuv --disable-shared --enable-static
make -j"$jobs"
test -s libvpx.a || { echo "Missing static libvpx.a" >&2; exit 1; }
cd ..

if [[ "$4" == check ]]; then exit 0; fi

printf '%s\n' '[windows-export-tools] Building static zlib'
cd zlib-1.4
make -j"$jobs" -f win32/Makefile.gcc CC="$target-clang" AR=llvm-ar libz.a
cd ..

printf '%s\n' '[windows-export-tools] Building static x264'
cd x264-31e19f92f00c7003fa115047ce50978bc98c3a0d
CC="$target-clang" AR=llvm-ar RANLIB=llvm-ranlib ./configure \
    --host="$target" --cross-prefix="$target-" --prefix=../x264-install \
    --enable-static --disable-cli --disable-opencl --disable-avs --disable-lavf \
    --disable-ffms --disable-gpac --disable-lsmash --disable-swscale
make -j"$jobs"
make install-lib-static
cd ..

mkdir -p x264-install/include/ffnvcodec
cp nv-codec-headers-12.1.14.1/include/ffnvcodec/*.h x264-install/include/ffnvcodec/
sed 's|@@PREFIX@@|../x264-install|g' nv-codec-headers-12.1.14.1/ffnvcodec.pc.in > x264-install/lib/pkgconfig/ffnvcodec.pc

printf '%s\n' '[windows-export-tools] Building static x265 and Opus'
cmake_opts=(-G Ninja "-DCMAKE_MAKE_PROGRAM:FILEPATH=$ninja_native"
    -DCMAKE_SYSTEM_NAME=Windows -DCMAKE_SYSTEM_PROCESSOR=AMD64 -DCMAKE_BUILD_TYPE=Release
    -DCMAKE_C_COMPILER="$target-clang" -DCMAKE_CXX_COMPILER="$target-clang++" -DCMAKE_RC_COMPILER="$target-windres")
"$cmake_exe" -S x265_4.2/source -B x265-build "${cmake_opts[@]}" -DGIT_ARCHETYPE=1 \
    -DENABLE_CLI=OFF -DENABLE_SHARED=OFF -DENABLE_ASSEMBLY=ON
"$cmake_exe" --build x265-build --target x265-static --parallel "$jobs"
"$cmake_exe" -S opus-1.6.1 -B opus-build "${cmake_opts[@]}" \
    -DOPUS_BUILD_SHARED_LIBRARY=OFF -DOPUS_BUILD_TESTING=OFF -DOPUS_BUILD_PROGRAMS=OFF
"$cmake_exe" --build opus-build --target opus --parallel "$jobs"

# Relative paths are resolved from FFmpeg's build directory. Keep host libraries out of pkg-config.
mkdir -p codec-pc
cat > codec-pc/x265.pc <<'PC'
Name: x265
Description: HEVC encoder
Version: 4.2
Libs: -L../x265-build -lx265 -lc++ -lunwind
Cflags: -I../x265_4.2/source -I../x265-build
PC
cat > codec-pc/opus.pc <<'PC'
Name: opus
Description: Opus codec
Version: 1.6.1
Libs: -L../opus-build -lopus
Cflags: -I../opus-1.6.1/include
PC
cat > codec-pc/vpx.pc <<'PC'
Name: vpx
Description: WebM VP9 encoder and decoder
Version: 1.17.0
Libs: -L../libvpx-1.17.0 -lvpx -lpthread
Cflags: -I../libvpx-1.17.0
PC

printf '%s\n' '[windows-export-tools] Building Rubber Band for FFmpeg and offline R3'
mkdir -p rubberband-install/lib/pkgconfig
"$target-clang++" -std=c++17 -O2 -Irubberband-3.3.0 -Irubberband-3.3.0/src \
    -c rubberband-3.3.0/single/RubberBandSingle.cpp -o rubberband-install/rubberband.o
llvm-ar rcs rubberband-install/lib/librubberband.a rubberband-install/rubberband.o
"$target-clang++" -shared -static -s -Wl,--no-insert-timestamp -o rubberband.dll \
    rubberband-install/rubberband.o rubberband.def
cat > rubberband-install/lib/pkgconfig/rubberband.pc <<'PC'
Name: rubberband
Description: Rubber Band audio time stretching and pitch shifting
Version: 3.3.0
Libs: -L../rubberband-install/lib -lrubberband -lc++ -lunwind
Cflags: -I../rubberband-3.3.0
PC

printf '%s\n' '[windows-export-tools] Configuring GPL FFmpeg and FFprobe'
cd FFmpeg-946fcce07b
# The pinned toolchain uses libc++. The rubberband.pc above declares its runtime.
sed -i '/^enabled librubberband /s/ -lstdc++ \&\& append librubberband_extralibs "-lstdc++"//' configure
export PKG_CONFIG_LIBDIR=../x264-install/lib/pkgconfig:../rubberband-install/lib/pkgconfig:../codec-pc
./configure --arch=x86_64 --target-os=mingw32 --enable-cross-compile \
    --cc="$target-clang" --cxx="$target-clang++" --ar=llvm-ar --nm=llvm-nm \
    --ranlib=llvm-ranlib --strip=llvm-strip --windres="$target-windres" \
    --disable-autodetect --enable-static --disable-shared --disable-pthreads \
    --enable-w32threads --enable-gpl --enable-libx264 --enable-librubberband --enable-zlib --disable-ffplay \
    --enable-libx265 --enable-libvpx --enable-libopus \
    --enable-ffnvcodec --enable-nvenc --enable-amf \
    --disable-avdevice --disable-network --disable-doc --disable-debug \
    --pkg-config-flags=--static --extra-cflags='-I../zlib-1.4 -I../amf-headers-v1.5.3' \
    --extra-ldflags='-L../zlib-1.4 -static -Wl,--no-insert-timestamp'
printf '%s\n' '[windows-export-tools] Compiling FFmpeg and FFprobe'
make -j"$jobs" ffmpeg.exe ffprobe.exe
'@

$rubberBandExports = @(
    'rubberband_new', 'rubberband_delete', 'rubberband_get_engine_version', 'rubberband_set_max_process_size',
    'rubberband_set_expected_input_duration', 'rubberband_study', 'rubberband_process', 'rubberband_available', 'rubberband_retrieve'
)
Set-Content -LiteralPath (Join-Path $work 'rubberband.def') -Value (@('EXPORTS') + $rubberBandExports) -Encoding ascii
$recipePath = Join-Path $work 'compile.sh'
[IO.File]::WriteAllText($recipePath, ($recipe -replace "`r`n", "`n") + "`n")
$mode = if ($CheckToolchainOnly) { 'check' } else { 'build' }
Push-Location -LiteralPath $work
try {
    Invoke-Checked (Join-Path $msys 'usr/bin/bash.exe') @('--noprofile', '--norc', './compile.sh', "$Jobs", $cmakeExe, $ninjaExe, $mode)
} finally {
    Pop-Location
}

if ($CheckToolchainOnly) {
    Remove-Item -LiteralPath $work -Recurse -Force
    Write-Host '[windows-export-tools] Toolchain and static libvpx verified.'
    return
}

$readobj = Join-Path $toolchain 'bin/llvm-readobj.exe'
$systemDlls = '^(?:api-ms-win-[\w-]+|advapi32|bcrypt|crypt32|gdi32|kernel32|msvcrt|ntdll|ole32|oleaut32|psapi|secur32|shell32|shlwapi|ucrtbase|user32|version|winmm|ws2_32)\.dll$'
$stage = New-Item -ItemType Directory -Path (Join-Path $work 'media-tools')
$evidence = foreach ($tool in 'ffmpeg', 'ffprobe', 'rubberband') {
    $binary = if ($tool -eq 'rubberband') { Join-Path $work 'rubberband.dll' } else { Join-Path $ffmpegSource "$tool.exe" }
    $inspection = (Invoke-Checked $readobj @('--file-headers', '--coff-imports', $binary)) -join "`n"
    $imports = @([regex]::Matches($inspection, '(?m)^\s*Name: (\S+\.dll)\s*$') | ForEach-Object { $_.Groups[1].Value })
    if ($inspection -notmatch 'Machine: IMAGE_FILE_MACHINE_AMD64' -or -not $imports.Count -or
        ($imports | Where-Object { $_ -notmatch $systemDlls })) {
        throw "Unexpected architecture or non-system DLL imports for ${tool}: $($imports -join ', ')"
    }
    if ($tool -eq 'rubberband') {
        $exports = (Invoke-Checked $readobj @('--coff-exports', $binary)) -join "`n"
        foreach ($symbol in $rubberBandExports) {
            if ($exports -notmatch "(?m)^\s*Name: ${symbol}\s*$") { throw "Missing Rubber Band export: $symbol" }
        }
        Copy-Item -LiteralPath $binary -Destination $stage.FullName
        "rubberband.dll Windows imports: $($imports -join ', ')"
        continue
    }
    $version = Invoke-Checked $binary @('-version')
    $license = Invoke-Checked $binary @('-L')
    if (($license -join "`n") -notmatch 'GNU General Public License' -or
        ($version -join "`n") -notmatch '(?:^| )--enable-libx264(?: |$)') {
        throw "Expected a GPL libx264 build of $tool"
    }
    if ($tool -eq 'ffmpeg') {
        $filters = (Invoke-Checked $binary @('-hide_banner', '-filters')) -join "`n"
        if ($filters -notmatch '(?m)^\s*[.A-Z]+\s+rubberband\s') { throw 'Missing filter: rubberband' }
        $encoders = (Invoke-Checked $binary @('-hide_banner', '-encoders')) -join "`n"
        foreach ($encoder in 'h264_nvenc', 'h264_amf', 'hevc_nvenc', 'hevc_amf', 'libx265', 'libvpx-vp9', 'qtrle') {
            if ($encoders -notmatch "(?m)^\s*V[.A-Z]{5}\s+$encoder\s") { throw "Missing encoder: $encoder" }
        }
        if ($encoders -notmatch '(?m)^\s*A[.A-Z]{5}\s+libopus\s') { throw 'Missing encoder: libopus' }
        $decoders = (Invoke-Checked $binary @('-hide_banner', '-decoders')) -join "`n"
        if ($decoders -notmatch '(?m)^\s*V[.A-Z]{5}\s+libvpx-vp9\s') { throw 'Missing Alpha decoder: libvpx-vp9' }
    }
    Copy-Item -LiteralPath $binary -Destination $stage.FullName
    "$tool.exe Windows imports: $($imports -join ', ')"
    $version
    ''
}

$notices = [ordered]@{
    'FFmpeg-LICENSE.txt' = (Join-Path $ffmpegSource 'LICENSE.md')
    'FFmpeg-COPYING.GPLv2.txt' = (Join-Path $ffmpegSource 'COPYING.GPLv2')
    'x264-COPYING.txt' = (Join-Path $x264Source 'COPYING')
    'x265-COPYING.txt' = (Join-Path $work 'x265_4.2/COPYING')
    'libvpx-LICENSE.txt' = (Join-Path $work 'libvpx-1.17.0/LICENSE')
    'libvpx-PATENTS.txt' = (Join-Path $work 'libvpx-1.17.0/PATENTS')
    'opus-COPYING.txt' = (Join-Path $work 'opus-1.6.1/COPYING')
    'RubberBand-COPYING.txt' = (Join-Path $work 'rubberband-3.3.0/COPYING')
    'zlib-LICENSE.txt' = (Join-Path $zlibSource 'LICENSE')
    'LLVM-LICENSE.txt' = (Join-Path $toolchain 'LICENSE.TXT')
    'MinGW-w64-runtime-LICENSE.txt' = (Join-Path $toolchain 'x86_64-w64-mingw32/share/mingw32/COPYING.MinGW-w64-runtime.txt')
    'winpthreads-LICENSE.txt' = (Join-Path $toolchain 'x86_64-w64-mingw32/share/mingw32/COPYING.winpthreads.txt')
}
foreach ($name in $notices.Keys) {
    Copy-Item -LiteralPath $notices[$name] -Destination (Join-Path $stage.FullName $name)
}

foreach ($name in $sources) {
    $target = Join-Path $stage.FullName $name
    Copy-Item -LiteralPath (Join-Path $cache $name) -Destination $target
    Assert-Pin $target @($pins[$name])[0] @($pins[$name])[1]
}
Copy-Item -LiteralPath $recipeSnapshot -Destination $stage.FullName

$provenance = @(
    'MakoKaraGenerator Windows x64 Portable: standalone FFmpeg and FFprobe'
    ''
    'The application launches these executables as separate processes; it does not link to them.'
    'The backend loads rubberband.dll (Rubber Band 3.3.0, GPL v2 or later, used under GPL v3) for offline pitch shifting.'
    'FFmpeg (946fcce07b6dcd0331c8cc609192aeff5e1924f8) with x264 (31e19f92f00c7003fa115047ce50978bc98c3a0d), x265 4.2 and Rubber Band 3.3.0 is GPL version 2 or later.'
    'This build includes libvpx 1.17.0 for VP9 video and Opus 1.6.1 for audio.'
    'NVENC uses nv-codec-headers 12.1.14.1 (MIT) and requires NVIDIA driver >= 531.61 on Windows. AMF uses AMF headers v1.5.3 (MIT).'
    'See FFmpeg-LICENSE.txt, FFmpeg-COPYING.GPLv2.txt, x264-COPYING.txt, x265-COPYING.txt, RubberBand-COPYING.txt and zlib-LICENSE.txt.'
    'The WebM and Opus notices are in libvpx-LICENSE.txt, libvpx-PATENTS.txt and opus-COPYING.txt.'
    'LLVM-LICENSE.txt, MinGW-w64-runtime-LICENSE.txt and winpthreads-LICENSE.txt cover the toolchain runtime components.'
    'The backend media-presentation helper is a separate build with its own notices.'
    ''
    'The upstream source archives for FFmpeg, x264, x265, libvpx, Opus, Rubber Band, zlib, nv-codec-headers and AMF headers are in this directory.'
    'The build recipe adjusts the Rubber Band configure check to use the pinned LLVM C++ runtime.'
    'Build on x64 Windows with PowerShell 7, CMake and Ninja on PATH using the pinned build inputs below.'
    '  pwsh -NoProfile -File .\build-windows-export-tools.ps1 -CacheDirectory <cache> -OutputDirectory <new-output-dir>'
    "Put all $($pins.Count) archives (including the $($sources.Count) supplied source archives) in <cache> using the listed names."
    'The recipe contains the compiler, linker and configure settings and does not need WSL or network access.'
    ''
    'Pinned build inputs (SHA-256, filename, origin):'
    foreach ($name in $pins.Keys) { "$($pins[$name][0])  $name  $($pins[$name][1])" }
    ''
    $evidence
)
Set-Content -LiteralPath (Join-Path $stage.FullName 'FFmpeg-Provenance.txt') -Value $provenance -Encoding utf8

$hashes = [ordered]@{}
foreach ($file in Get-ChildItem -LiteralPath $stage.FullName -File | Sort-Object Name) {
    $hashes[$file.Name] = (Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
}
@{ schemaVersion = 1; target = 'windows-x64'; files = $hashes } | ConvertTo-Json |
    Set-Content -LiteralPath (Join-Path $stage.FullName 'media-bundle.json') -Encoding utf8
[IO.Directory]::Move($stage.FullName, $output)
Write-Host "[windows-export-tools] Complete bundle: $output"
