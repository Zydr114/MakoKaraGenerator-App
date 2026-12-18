namespace MakoKaraGenerator.Runtime.Hosting.Authoring;

/// <summary>工坊描边槽名与状态、层索引之间的固定映射。</summary>
public static class TemplateMaterialSlots
{
    /// <summary>按协议顺序排列的所有槽。</summary>
    public static IReadOnlyList<TemplateMaterialSlot> All { get; } = [
        TemplateMaterialSlot.UnsungFill, TemplateMaterialSlot.SungFill,
        TemplateMaterialSlot.Stroke, TemplateMaterialSlot.SungStroke,
        TemplateMaterialSlot.Stroke2, TemplateMaterialSlot.SungStroke2,
        TemplateMaterialSlot.Stroke3, TemplateMaterialSlot.SungStroke3,
        TemplateMaterialSlot.Stroke4, TemplateMaterialSlot.SungStroke4,
    ];

    /// <summary>取槽位的协议名称。</summary>
    public static string Name(TemplateMaterialSlot slot) => slot switch
    {
        TemplateMaterialSlot.UnsungFill => "unsungFill", TemplateMaterialSlot.SungFill => "sungFill",
        TemplateMaterialSlot.Stroke => "stroke", TemplateMaterialSlot.SungStroke => "sungStroke",
        TemplateMaterialSlot.Stroke2 => "stroke2", TemplateMaterialSlot.SungStroke2 => "sungStroke2",
        TemplateMaterialSlot.Stroke3 => "stroke3", TemplateMaterialSlot.SungStroke3 => "sungStroke3",
        TemplateMaterialSlot.Stroke4 => "stroke4", TemplateMaterialSlot.SungStroke4 => "sungStroke4",
        _ => throw new ArgumentOutOfRangeException(nameof(slot)),
    };

    /// <summary>解析协议名称。</summary>
    public static bool TryParse(string? value, out TemplateMaterialSlot slot)
    {
        if (value is not null)
        {
            foreach (TemplateMaterialSlot candidate in All)
            {
                if (Name(candidate) == value)
                {
                    slot = candidate;
                    return true;
                }
            }
        }
        slot = default;
        return false;
    }

    /// <summary>取指定状态和零起始层索引的描边槽。</summary>
    public static TemplateMaterialSlot ForStroke(bool sung, int index) => (sung, index) switch
    {
        (false, 0) => TemplateMaterialSlot.Stroke, (true, 0) => TemplateMaterialSlot.SungStroke,
        (false, 1) => TemplateMaterialSlot.Stroke2, (true, 1) => TemplateMaterialSlot.SungStroke2,
        (false, 2) => TemplateMaterialSlot.Stroke3, (true, 2) => TemplateMaterialSlot.SungStroke3,
        (false, 3) => TemplateMaterialSlot.Stroke4, (true, 3) => TemplateMaterialSlot.SungStroke4,
        _ => throw new ArgumentOutOfRangeException(nameof(index)),
    };

    /// <summary>检查槽位是否为描边。</summary>
    public static bool IsStroke(TemplateMaterialSlot slot) => (int)slot >= (int)TemplateMaterialSlot.Stroke;
    /// <summary>检查槽位是否属于已唱状态。</summary>
    public static bool IsSung(TemplateMaterialSlot slot) => slot switch
    {
        TemplateMaterialSlot.SungFill or TemplateMaterialSlot.SungStroke or TemplateMaterialSlot.SungStroke2
            or TemplateMaterialSlot.SungStroke3 or TemplateMaterialSlot.SungStroke4 => true,
        _ => false,
    };
    /// <summary>取描边槽的零起始层索引。</summary>
    public static int StrokeIndex(TemplateMaterialSlot slot) => slot switch
    {
        TemplateMaterialSlot.Stroke or TemplateMaterialSlot.SungStroke => 0,
        TemplateMaterialSlot.Stroke2 or TemplateMaterialSlot.SungStroke2 => 1,
        TemplateMaterialSlot.Stroke3 or TemplateMaterialSlot.SungStroke3 => 2,
        TemplateMaterialSlot.Stroke4 or TemplateMaterialSlot.SungStroke4 => 3,
        _ => throw new ArgumentOutOfRangeException(nameof(slot)),
    };
}
