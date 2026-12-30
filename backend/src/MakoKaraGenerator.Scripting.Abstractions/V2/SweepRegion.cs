namespace MakoKaraGenerator.Scripting.V2;

/// <summary>相对标准演唱前沿选择可见区域。前后方向随演唱方向变化。</summary>
public enum SweepRegion
{
    /// <summary>完整区域，不依赖演唱时间。</summary>
    Full,
    /// <summary>已经唱过的部分。</summary>
    Sung,
    /// <summary>尚未唱到的部分。</summary>
    Unsung,
    /// <summary>以前沿为中心的窄带。</summary>
    Front,
    /// <summary>前沿后方的已唱侧窄带。</summary>
    BehindFront,
    /// <summary>前沿前方的未唱侧窄带。</summary>
    AheadOfFront,
}
