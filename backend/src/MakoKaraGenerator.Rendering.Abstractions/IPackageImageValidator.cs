using MakoKaraGenerator.Core.Effects;

namespace MakoKaraGenerator.Rendering;

/// <summary>后端实际解码固定包图片的门禁；不向脚本暴露 native 对象。</summary>
public interface IPackageImageValidator
{
    /// <summary>检查全部编码像素及后端容量；失败不能把文件作为 SDK 图片公开。</summary>
    void Validate(EffectPackageFile file, CancellationToken cancellationToken = default);
}

/// <summary>字形集预检需要知道实际解码尺寸。普通包仍可只实现原有图片验证接口。</summary>
public interface IPackageAtlasImageValidator : IPackageImageValidator
{
    /// <summary>验证原图并返回已解码的像素尺寸。</summary>
    (int Width, int Height) ValidateAtlas(EffectPackageFile file, CancellationToken cancellationToken = default);
}
