using System.Reflection;
using System.Text;
using MakoKaraGenerator.Core.Effects;

namespace MakoKaraGenerator.TestSupport;

/// <summary>
/// 随测试打包的 CJK 字体。字形来自 Noto Sans CJK SC Regular 的子集，家族名改为
/// <see cref="Family"/>，避免占用 OFL 保留名，也不读取宿主机字体文件。
/// 许可证见同目录 <c>Fixtures/OFL.txt</c>。
/// </summary>
public static class PackageFontFixture
{
    public const string Family = "Mako Sans CJK SC";
    public const string AlternateFamily = "Mako AltX CJK SC";

    private const string CollectionResource = "MakoKaraGenerator.TestSupport.Fixtures.MakoTestSans.ttc";
    private const string OpenTypeResource = "MakoKaraGenerator.TestSupport.Fixtures.MakoTestSans.otf";

    public static byte[] FontBytes()
    {
        byte[] glyphs = ReadResource(CollectionResource);
        // 同时满足快照内联上限（16 MiB）与模板归档传输预算测试（> 8 MiB）。字形数据本身保持短小，尾部填充不参与 sfnt 表。
        const int minimum = 16 * 1024 * 1024 + 1;
        if (glyphs.Length >= minimum)
            return glyphs;
        byte[] padded = new byte[minimum];
        glyphs.CopyTo(padded, 0);
        return padded;
    }

    public static byte[] SingleFaceOpenType() => ReadResource(OpenTypeResource);

    /// <summary>同一子集、家族名不同的字体集合，用来检查替换提醒而不碰系统字体。</summary>
    public static byte[] AlternateCollection()
    {
        byte[] bytes = FontBytes();
        return ReplaceUtf16Be(bytes, "Mako Sans", "Mako AltX");
    }

    public static EffectPackageContents Contents()
    {
        var files = EffectPackageFixture.Files();
        files.Add("fonts/fixed-cjk.ttc", FontBytes());
        var manifest = EffectPackageFixture.Manifest(files);
        foreach (var file in manifest["files"]!.AsArray())
            if (file!["path"]!.GetValue<string>() == "fonts/fixed-cjk.ttc")
                file["role"] = "font";
        return EffectPackageContents.Create(EffectPackageFixture.Bytes(manifest), EffectPackageFixture.Inputs(files), EffectPackageFixture.Profile);
    }

    private static byte[] ReadResource(string name)
    {
        using Stream stream = Assembly.GetExecutingAssembly().GetManifestResourceStream(name)
            ?? throw new FileNotFoundException("缺少随测试打包的字体资源。", name);
        using MemoryStream copy = new();
        stream.CopyTo(copy);
        return copy.ToArray();
    }

    private static byte[] ReplaceUtf16Be(byte[] bytes, string source, string target)
    {
        byte[] original = Encoding.BigEndianUnicode.GetBytes(source);
        byte[] replacement = Encoding.BigEndianUnicode.GetBytes(target);
        if (original.Length != replacement.Length)
            throw new ArgumentException("UTF-16BE 字体名称替换必须保持字节长度一致。");
        for (int index = 0; index <= bytes.Length - original.Length; index++)
            if (bytes.AsSpan(index, original.Length).SequenceEqual(original))
                replacement.CopyTo(bytes, index);
        return bytes;
    }
}
