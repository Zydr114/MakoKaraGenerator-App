#!/usr/bin/env bash
set -euo pipefail

# 单文件 CLI（mkfx）一键安装脚本（Linux x64）
# 用法：
#   ./scripts/install.sh
#   MKFX_VERSION=v0.1.0 ./scripts/install.sh
#   MKFX_MIRROR=https://ghfast.top/ ./scripts/install.sh

VERSION="${MKFX_VERSION:-latest}"
MIRROR="${MKFX_MIRROR:-}"
INSTALL_DIR="${MKFX_INSTALL_DIR:-$HOME/.local/bin}"

ARCH="$(uname -m)"
OS="$(uname -s)"
if [[ "$OS" != "Linux" ]]; then
  echo "错误：本脚本仅支持 Linux x64（当前系统：$OS）。Windows 请使用 scripts/install.ps1。" >&2
  exit 1
fi
if [[ "$ARCH" != "x86_64" && "$ARCH" != "amd64" ]]; then
  echo "错误：当前仅提供 linux-x64 预编译包（检测到架构：$ARCH）。" >&2
  exit 1
fi

ASSET="mkfx-linux-x64.tar.gz"
if [[ "$VERSION" == "latest" ]]; then
  if [[ -n "${BASH_SOURCE[0]:-}" && -f "$(dirname "${BASH_SOURCE[0]}")/cli-version.txt" ]]; then
    VERSION="$(cat "$(dirname "${BASH_SOURCE[0]}")/cli-version.txt")"
  else
    VERSION="$(curl -fsSL --connect-timeout 10 --max-time 30 "${MIRROR}https://raw.githubusercontent.com/Zydr114/MakoKaraGenerator-App/main/devkit/scripts/cli-version.txt")"
  fi
fi
if [[ "$VERSION" =~ ^mkfx-v[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  REPO="${MKFX_REPO:-Zydr114/MakoKaraGenerator-App}"
elif [[ "$VERSION" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  REPO="${MKFX_REPO:-Zydr114/MakoKaraGenerator-MkfxDevKit}"
else
  echo "错误：无效的 CLI 版本号 $VERSION" >&2
  exit 1
fi
BASE_URL="${MIRROR}https://github.com/${REPO}/releases/download/${VERSION}"

TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

echo "正在下载 ${BASE_URL}/${ASSET} ..."
curl -fsSL --retry 3 --connect-timeout 15 --max-time 180 "${BASE_URL}/${ASSET}" -o "${TMP_DIR}/${ASSET}"

curl -fsSL --connect-timeout 10 --max-time 30 "${BASE_URL}/SHA256SUMS.txt" -o "${TMP_DIR}/SHA256SUMS.txt"
EXPECTED="$(awk -v asset="$ASSET" 'NF == 2 && $2 == asset { print tolower($1) }' "${TMP_DIR}/SHA256SUMS.txt")"
ACTUAL="$(sha256sum "${TMP_DIR}/${ASSET}" | awk '{print $1}')"
if [[ "$EXPECTED" != "$ACTUAL" ]]; then
  echo "错误：SHA-256 校验清单缺少唯一的匹配记录或校验失败。" >&2
  exit 1
fi
echo "SHA-256 校验通过：${ACTUAL:0:16}..."

tar -xzf "${TMP_DIR}/${ASSET}" -C "${TMP_DIR}" mkfx
[[ -f "${TMP_DIR}/mkfx" && ! -L "${TMP_DIR}/mkfx" ]]
mkdir -p "${INSTALL_DIR}"
install -m 0755 "${TMP_DIR}/mkfx" "${INSTALL_DIR}/mkfx"

echo "已安装 mkfx 到：${INSTALL_DIR}/mkfx"
if ! command -v mkfx >/dev/null 2>&1; then
  echo "提示：请将 ${INSTALL_DIR} 加入 PATH，例如："
  echo "  export PATH=\"${INSTALL_DIR}:\$PATH\""
fi
"${INSTALL_DIR}/mkfx" --version
