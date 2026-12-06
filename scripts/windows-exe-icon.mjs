import { readFileSync } from 'node:fs';

/** 解析标准 Windows .ico 文件，返回每一帧的元数据与原始图像数据。 */
export function parseIcoImages(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 6) {
    throw new Error('Invalid ICO buffer: missing ICONDIR header');
  }
  const reserved = buffer.readUInt16LE(0);
  const type = buffer.readUInt16LE(2);
  const count = buffer.readUInt16LE(4);
  if (reserved !== 0 || type !== 1 || count < 1) {
    throw new Error(`Invalid ICO header (reserved=${reserved}, type=${type}, count=${count})`);
  }
  const directoryEnd = 6 + count * 16;
  if (buffer.length < directoryEnd) {
    throw new Error('Invalid ICO buffer: truncated ICONDIRENTRY table');
  }
  const images = [];
  for (let i = 0; i < count; i++) {
    const entryOffset = 6 + i * 16;
    const widthByte = buffer.readUInt8(entryOffset);
    const heightByte = buffer.readUInt8(entryOffset + 1);
    const colorCount = buffer.readUInt8(entryOffset + 2);
    const planes = buffer.readUInt16LE(entryOffset + 4) || 1;
    const bitCount = buffer.readUInt16LE(entryOffset + 6) || 32;
    const bytesInRes = buffer.readUInt32LE(entryOffset + 8);
    const imageOffset = buffer.readUInt32LE(entryOffset + 12);
    if (bytesInRes === 0 || imageOffset < directoryEnd || imageOffset + bytesInRes > buffer.length) {
      throw new Error(`Invalid ICO entry #${i} bounds`);
    }
    images.push({
      width: widthByte === 0 ? 256 : widthByte,
      height: heightByte === 0 ? 256 : heightByte,
      widthByte,
      heightByte,
      colorCount,
      planes,
      bitCount,
      data: buffer.subarray(imageOffset, imageOffset + bytesInRes),
    });
  }
  return images;
}

/** 构造 Win32 RT_GROUP_ICON (GRPICONDIR) 资源字节块。 */
export function buildGroupIconResource(images, startId = 1) {
  if (!Array.isArray(images) || images.length === 0) {
    throw new Error('At least one ICO image is required');
  }
  const out = Buffer.alloc(6 + images.length * 14);
  out.writeUInt16LE(0, 0);
  out.writeUInt16LE(1, 2);
  out.writeUInt16LE(images.length, 4);
  for (let i = 0; i < images.length; i++) {
    const image = images[i];
    const pos = 6 + i * 14;
    out.writeUInt8(image.widthByte, pos);
    out.writeUInt8(image.heightByte, pos + 1);
    out.writeUInt8(image.colorCount, pos + 2);
    out.writeUInt8(0, pos + 3);
    out.writeUInt16LE(image.planes, pos + 4);
    out.writeUInt16LE(image.bitCount, pos + 6);
    out.writeUInt32LE(image.data.length, pos + 8);
    out.writeUInt16LE(startId + i, pos + 12);
  }
  return out;
}

const WIN32_ICON_UPDATER_CS = `
using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;

public static class MakoPeIconUpdater
{
    private const uint LOAD_LIBRARY_AS_DATAFILE = 0x00000002;
    private static readonly IntPtr RT_ICON = (IntPtr)3;
    private static readonly IntPtr RT_GROUP_ICON = (IntPtr)14;
    private const ushort DEFAULT_LANG = 1033;

    private delegate bool EnumResNameProc(IntPtr hModule, IntPtr lpszType, IntPtr lpszName, IntPtr lParam);
    private delegate bool EnumResLangProc(IntPtr hModule, IntPtr lpszType, IntPtr lpszName, ushort wIDLanguage, IntPtr lParam);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern IntPtr LoadLibraryExW(string lpFileName, IntPtr hFile, uint dwFlags);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool FreeLibrary(IntPtr hModule);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool EnumResourceNamesW(IntPtr hModule, IntPtr lpszType, EnumResNameProc lpEnumFunc, IntPtr lParam);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool EnumResourceLanguagesW(IntPtr hModule, IntPtr lpszType, IntPtr lpszName, EnumResLangProc lpEnumFunc, IntPtr lParam);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern IntPtr FindResourceExW(IntPtr hModule, IntPtr lpType, IntPtr lpName, ushort wLanguage);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr LoadResource(IntPtr hModule, IntPtr hResInfo);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr LockResource(IntPtr hResData);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern uint SizeofResource(IntPtr hModule, IntPtr hResInfo);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern IntPtr BeginUpdateResourceW(string pFileName, bool bDeleteExistingResources);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool UpdateResourceW(IntPtr hUpdate, IntPtr lpType, IntPtr lpName, ushort wLanguage, byte[] lpData, uint cbData);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool UpdateResourceW(IntPtr hUpdate, IntPtr lpType, string lpName, ushort wLanguage, byte[] lpData, uint cbData);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool EndUpdateResourceW(IntPtr hUpdate, bool fDiscard);

    private static bool IsIntResource(IntPtr value)
    {
        return ((ulong)value.ToInt64() >> 16) == 0;
    }

    private sealed class ResRef
    {
        public bool IsInt;
        public ushort IntId;
        public string StringName;
        public List<ushort> Languages = new List<ushort>();
    }

    public static void Apply(string exePath, string icoPath)
    {
        byte[] ico = File.ReadAllBytes(icoPath);
        if (ico.Length < 6) throw new InvalidOperationException("ICO file is too small.");
        ushort reserved = BitConverter.ToUInt16(ico, 0);
        ushort type = BitConverter.ToUInt16(ico, 2);
        ushort count = BitConverter.ToUInt16(ico, 4);
        if (reserved != 0 || type != 1 || count == 0)
            throw new InvalidOperationException("Invalid ICO header.");

        var oldGroups = new List<ResRef>();
        var oldIconIds = new Dictionary<ushort, List<ushort>>();

        IntPtr hMod = LoadLibraryExW(exePath, IntPtr.Zero, LOAD_LIBRARY_AS_DATAFILE);
        if (hMod == IntPtr.Zero)
            throw new InvalidOperationException("LoadLibraryExW failed: " + Marshal.GetLastWin32Error());

        try
        {
            EnumResourceNamesW(hMod, RT_GROUP_ICON, (mod, t, name, p) =>
            {
                var entry = new ResRef();
                if (IsIntResource(name)) { entry.IsInt = true; entry.IntId = (ushort)name.ToInt64(); }
                else { entry.IsInt = false; entry.StringName = Marshal.PtrToStringUni(name); }
                EnumResourceLanguagesW(mod, RT_GROUP_ICON, name, (m2, t2, n2, lang, p2) =>
                {
                    entry.Languages.Add(lang);
                    IntPtr hr = FindResourceExW(m2, RT_GROUP_ICON, n2, lang);
                    if (hr != IntPtr.Zero)
                    {
                        uint sz = SizeofResource(m2, hr);
                        IntPtr hg = LoadResource(m2, hr);
                        IntPtr ptr = hg != IntPtr.Zero ? LockResource(hg) : IntPtr.Zero;
                        if (ptr != IntPtr.Zero && sz >= 6)
                        {
                            byte[] grp = new byte[sz];
                            Marshal.Copy(ptr, grp, 0, (int)sz);
                            ushort n = BitConverter.ToUInt16(grp, 4);
                            for (int i = 0; i < n && 6 + (i + 1) * 14 <= grp.Length; i++)
                            {
                                ushort iconId = BitConverter.ToUInt16(grp, 6 + i * 14 + 12);
                                if (!oldIconIds.ContainsKey(iconId)) oldIconIds[iconId] = new List<ushort>();
                                if (!oldIconIds[iconId].Contains(lang)) oldIconIds[iconId].Add(lang);
                            }
                        }
                    }
                    return true;
                }, IntPtr.Zero);
                oldGroups.Add(entry);
                return true;
            }, IntPtr.Zero);

            EnumResourceNamesW(hMod, RT_ICON, (mod, t, name, p) =>
            {
                if (!IsIntResource(name)) return true;
                ushort iconId = (ushort)name.ToInt64();
                EnumResourceLanguagesW(mod, RT_ICON, name, (m2, t2, n2, lang, p2) =>
                {
                    if (!oldIconIds.ContainsKey(iconId)) oldIconIds[iconId] = new List<ushort>();
                    if (!oldIconIds[iconId].Contains(lang)) oldIconIds[iconId].Add(lang);
                    return true;
                }, IntPtr.Zero);
                return true;
            }, IntPtr.Zero);
        }
        finally
        {
            FreeLibrary(hMod);
        }

        // Preserve the executable's primary group icon identifier (Electron uses integer ID 1).
        ResRef targetGroup = oldGroups.Count > 0 ? oldGroups[0] : new ResRef { IsInt = true, IntId = 1 };
        ushort targetLang = targetGroup.Languages.Count > 0 ? targetGroup.Languages[0] : DEFAULT_LANG;

        byte[] groupData = new byte[6 + count * 14];
        Buffer.BlockCopy(ico, 0, groupData, 0, 6);
        var frames = new byte[count][];
        for (int i = 0; i < count; i++)
        {
            int srcOff = 6 + i * 16;
            int dstOff = 6 + i * 14;
            uint bytesInRes = BitConverter.ToUInt32(ico, srcOff + 8);
            uint imageOffset = BitConverter.ToUInt32(ico, srcOff + 12);
            if (bytesInRes == 0 || imageOffset + bytesInRes > ico.Length)
                throw new InvalidOperationException("Corrupt ICO entry #" + i);
            frames[i] = new byte[bytesInRes];
            Buffer.BlockCopy(ico, (int)imageOffset, frames[i], 0, (int)bytesInRes);

            Buffer.BlockCopy(ico, srcOff, groupData, dstOff, 12);
            ushort iconId = (ushort)(i + 1);
            groupData[dstOff + 12] = (byte)(iconId & 0xFF);
            groupData[dstOff + 13] = (byte)(iconId >> 8);
        }

        IntPtr hUpdate = BeginUpdateResourceW(exePath, false);
        if (hUpdate == IntPtr.Zero)
            throw new InvalidOperationException("BeginUpdateResourceW failed: " + Marshal.GetLastWin32Error());

        bool commit = false;
        try
        {
            foreach (var kv in oldIconIds)
            {
                foreach (ushort lang in kv.Value)
                {
                    UpdateResourceW(hUpdate, RT_ICON, (IntPtr)kv.Key, lang, null, 0);
                }
            }
            foreach (var grp in oldGroups)
            {
                foreach (ushort lang in grp.Languages)
                {
                    if (grp.IsInt) UpdateResourceW(hUpdate, RT_GROUP_ICON, (IntPtr)grp.IntId, lang, null, 0);
                    else UpdateResourceW(hUpdate, RT_GROUP_ICON, grp.StringName, lang, null, 0);
                }
            }

            for (int i = 0; i < count; i++)
            {
                if (!UpdateResourceW(hUpdate, RT_ICON, (IntPtr)(i + 1), targetLang, frames[i], (uint)frames[i].Length))
                    throw new InvalidOperationException("UpdateResourceW(RT_ICON) failed: " + Marshal.GetLastWin32Error());
            }

            bool groupOk = targetGroup.IsInt
                ? UpdateResourceW(hUpdate, RT_GROUP_ICON, (IntPtr)targetGroup.IntId, targetLang, groupData, (uint)groupData.Length)
                : UpdateResourceW(hUpdate, RT_GROUP_ICON, targetGroup.StringName, targetLang, groupData, (uint)groupData.Length);
            if (!groupOk)
                throw new InvalidOperationException("UpdateResourceW(RT_GROUP_ICON) failed: " + Marshal.GetLastWin32Error());

            commit = true;
        }
        finally
        {
            if (!EndUpdateResourceW(hUpdate, !commit) && commit)
                throw new InvalidOperationException("EndUpdateResourceW failed: " + Marshal.GetLastWin32Error());
        }
    }
}
`;

/** 将多尺寸 .ico 嵌入 Windows x64 可执行文件，替换默认 Electron 图标。 */
export function embedWindowsExeIcon(exePath, icoPath, runEncodedPowerShell) {
  // Validate ICO bytes in Node before invoking Win32 resource update.
  parseIcoImages(readFileSync(icoPath));
  runEncodedPowerShell([
    "$ErrorActionPreference = 'Stop'",
    `Add-Type -TypeDefinition @'\n${WIN32_ICON_UPDATER_CS}\n'@`,
    '[MakoPeIconUpdater]::Apply($env:MAKO_ICON_EXE, $env:MAKO_ICON_ICO)',
  ].join('\n'), {
    MAKO_ICON_EXE: exePath,
    MAKO_ICON_ICO: icoPath,
  });
}
