using System.Text.Json.Serialization;

namespace MakoKaraGenerator.Media;

/// <summary>MDX-Net STFT parameters supplied alongside a separately acquired model.</summary>
[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
public sealed record MdxModelDefinition(string Id, string Name, string Sha256, int Nfft, int DimF,
    int DimT, double Compensation, string PrimaryStem, string Stage, string? DownloadUrl = null)
{
    /// <summary>Reject unsupported tensor sizes before allocating inference buffers.</summary>
    public void Validate()
    {
        if (string.IsNullOrWhiteSpace(Id) || Id.Length > 80 || Id.Any(c => !char.IsAsciiLetterOrDigit(c) && c != '-')
            || string.IsNullOrWhiteSpace(Name) || Name.Length > 160
            || Sha256 is not { Length: 64 } || Sha256.Any(c => !char.IsAsciiHexDigit(c) || char.IsAsciiLetterUpper(c))
            || Nfft is < 1024 or > 16384 || Nfft % 2 != 0 || DimF < 4 || DimF > Nfft / 2 + 1
            || DimT is < 64 or > 512 || !double.IsFinite(Compensation) || Compensation is <= 0 or > 2
            || PrimaryStem is not ("Instrumental" or "Vocals") || Stage is not ("stage1" or "stage2")
            || DownloadUrl is not null && (!Uri.TryCreate(DownloadUrl, UriKind.Absolute, out var uri) || uri.Scheme != "https"))
            throw new ArgumentException("MDX-Net 模型元数据不受支持。");
    }
}
