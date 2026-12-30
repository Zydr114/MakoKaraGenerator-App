using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Scripting;
using static MakoKaraGenerator.Rendering.Skia.SkiaSceneGeometry;

namespace MakoKaraGenerator.Rendering.Skia;

public sealed partial class SkiaRenderPipeline
{
    /// <summary>F3：先判空再分配；关闭时每个部件照常捕获，供回归对照。</summary>
    internal bool SkipKnownEmptyParts { get; set; } = true;

    /// <summary>本帧一个对象成员里必然没有像素的部件类别（F3）。</summary>
    /// <param name="Ruby">该成员没有注音。</param>
    /// <param name="Stroke">该成员所有可能参与绘制的样式在所选态都没有启用描边。</param>
    /// <param name="Shadow">该成员所有可能参与绘制的样式在所选态都没有启用阴影。</param>
    /// <param name="OuterStroke">所有可能参与绘制的样式在两态都没有第 2 层起会绘制的描边（P3 设计 §6.3）。</param>
    private readonly record struct KnownEmptyParts(bool Ruby, bool Stroke, bool Shadow, bool OuterStroke)
    {
        /// <summary>注音部件（含注音材质）一律可跳；描边只跳原样部件，描边材质仍按自身区域执行。</summary>
        internal bool Contains(SceneColorPart part, bool material) => Ruby && CapturePaint.IsRuby(part)
            || Stroke && !material && part is SceneColorPart.BaseStroke or SceneColorPart.RubyStroke
            || (Stroke || OuterStroke) && part is SceneColorPart.BaseOuterStroke or SceneColorPart.RubyOuterStroke
            || Shadow && part is SceneColorPart.BaseShadow or SceneColorPart.RubyShadow;
    }

    private static (KnownEmptyParts Both, KnownEmptyParts Unsung, KnownEmptyParts Sung) MemberKnownEmptyParts(
        IEnumerable<LyricStyle> styles, bool ruby)
    {
        KnownEmptyParts unsung = new(ruby, true, true, true), sung = unsung;
        foreach (var style in styles)
        {
            unsung = Include(unsung, style.Unsung.Strokes, style.Unsung.Shadow);
            sung = Include(sung, style.Sung.Strokes.FollowsUnsung ? style.Unsung.Strokes : style.Sung.Strokes.Value!,
                style.Sung.Shadow.FollowsUnsung ? style.Unsung.Shadow : style.Sung.Shadow.Value);
        }
        return (new(ruby, unsung.Stroke && sung.Stroke, unsung.Shadow && sung.Shadow, unsung.OuterStroke && sung.OuterStroke), unsung, sung);

        static KnownEmptyParts Include(KnownEmptyParts empty, StrokeLayers strokes, ShadowSpec? shadow)
        {
            bool outerEmpty = empty.OuterStroke;
            for (int i = 1; outerEmpty && i < strokes.Count; i++) outerEmpty = !strokes[i].IsEnabled;
            return new(empty.Ruby, empty.Stroke && !strokes.IsEnabled, empty.Shadow && shadow is not { IsEnabled: true }, outerEmpty);
        }
    }

    /// <summary>对象绘制时可能用到的全部样式，保守取并集：任一来源启用描边／阴影就照常捕获。</summary>
    /// <remarks>行：行基础样式与元素覆盖（原样绘制与注音所用）、本帧装载的源外观、脚本字族外观、基础字外观；
    /// 标记：其最终绘制样式。像素检查开启时，判空的部件仍按原样部件捕获并核对（见 DrawObject）。</remarks>
    private static IEnumerable<LyricStyle> ObjectPartStyles(RenderRequest request, SceneDrawItem item, ImageEffectTarget member, HashSet<string> excluded)
    {
        var prepared = request.PreparedFrame!;
        if (item.Mark is { } mark)
        {
            var target = prepared.FinalMarkGeometry.Single(value => value.Target.NodeId.Value == mark.NodeId && value.Target.CueId.Value == mark.CueId
                && value.Target.BindingId.Value == mark.Geometry.BindingId).Target;
            yield return prepared.MarkStyles.Any(output => output.Target == target) ? prepared.GetMarkDrawingStyle(target) : mark.Appearance.ToLyricStyle();
            yield break;
        }
        var scene = item.Line!;
        var line = scene.Content;
        string binding = scene.BindingId!;
        var lineStyle = StaticStyleProjection.DrawingSeed(LineBaseStyle(request.Project.LyricStyle, scene));
        yield return lineStyle;
        if (scene.LeadIn is { ResolvedStyle: { } hintStyle } lead && lead.Units.Any(unit => Includes(unit.SyntheticTokenId)))
            yield return hintStyle;
        foreach (var token in line.Tokens)
            if (Includes(token.Id) && token.StyleOverride is { } overlay) yield return ResolveElementStyle(lineStyle, overlay);
        foreach (var output in prepared.TokenStyles)
            if (output.Target.BindingId.Value == binding && Includes(output.Target.TokenId.Value)) yield return prepared.GetTokenDrawingStyle(output.Target);
        foreach (var entry in prepared.ClusterStyles.Values)
            if (entry.Target.BindingId.Value == binding && Includes(entry.Target.TokenId.Value)) yield return entry.Drawing;
        foreach (var output in prepared.BaseStyles)
            if (output.Target.BindingId.Value == binding && Includes(output.Target.TokenId.Value)) yield return prepared.GetBaseDrawingStyle(output.Target);
        foreach (var target in prepared.BaseAppearances.Keys)
            if (target.BindingId.Value == binding && Includes(target.TokenId.Value)) yield return prepared.GetBaseDrawingStyle(target);
        BindingId load = new(binding);
        foreach (var token in line.Tokens)
            if (Includes(token.Id)) yield return prepared.LoadedSourceStyles[new(new(token.Id), load)];
        bool Includes(string id) => member is ImageEffectTarget.Token token ? token.Target.TokenId.Value == id : !excluded.Contains(id);
    }
}
