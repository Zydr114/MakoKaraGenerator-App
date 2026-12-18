namespace MakoKaraGenerator.Runtime.Hosting.Authoring;

/// <summary>模板草稿中的材质槽位，描边按状态和由内向外的层序排列。</summary>
public enum TemplateMaterialSlot
{
    /// <summary>未唱填充。</summary>
    UnsungFill = 0,
    /// <summary>已唱填充。</summary>
    SungFill = 1,
    /// <summary>未唱第一层描边。</summary>
    Stroke = 2,
    /// <summary>已唱第一层描边。</summary>
    SungStroke = 3,
    /// <summary>未唱第二层描边。</summary>
    Stroke2 = 4,
    /// <summary>已唱第二层描边。</summary>
    SungStroke2 = 5,
    /// <summary>未唱第三层描边。</summary>
    Stroke3 = 6,
    /// <summary>已唱第三层描边。</summary>
    SungStroke3 = 7,
    /// <summary>未唱第四层描边。</summary>
    Stroke4 = 8,
    /// <summary>已唱第四层描边。</summary>
    SungStroke4 = 9,
}
