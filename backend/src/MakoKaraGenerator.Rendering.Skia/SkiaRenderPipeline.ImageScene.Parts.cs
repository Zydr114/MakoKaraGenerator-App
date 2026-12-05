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

    private static KnownEmptyParts MemberKnownEmptyParts(LyricStyle[] styles, bool ruby, bool? sung)
    {
        bool stroke = false, shadow = false, outer = false;
        foreach (var style in styles)
        {
            stroke |= Enabled(style, static state => state.Unsung.Strokes.IsEnabled);
            outer |= Enabled(style, static state => state.Unsung.Strokes.Skip(1).Any(static layer => layer.IsEnabled));
            shadow |= Enabled(style, static state => state.Shadow is { IsEnabled: true });
            if (stroke && shadow && outer) break;
        }
        return new(ruby, !stroke, !shadow, !outer);
        bool Enabled(LyricStyle style, Func<LyricStyle, bool> enabled)
            => sung is { } side ? enabled(style.ForState(side)) : EitherState(style, enabled);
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
        var line = scene.Frame.Line!;
        string binding = scene.BindingId!;
        var lineStyle = StaticStyleProjection.DrawingSeed(LineBaseStyle(request.Project.LyricStyle, line, scene.Branch));
        yield return lineStyle;
        if (scene.LeadIn is { ResolvedStyle: { } hintStyle } lead && lead.Units.Any(unit => Includes(unit.SyntheticTokenId)))
            yield return hintStyle;
        foreach (var token in line.Tokens)
            if (Includes(token.Id) && token.StyleOverride is { } overlay) yield return ResolveElementStyle(lineStyle, overlay);
        foreach (var output in prepared.TokenStyles)
            if (output.Target.BindingId.Value == binding && Includes(output.Target.TokenId.Value)) yield return prepared.GetTokenDrawingStyle(output.Target);
        foreach (var output in prepared.BaseStyles)
            if (output.Target.BindingId.Value == binding && Includes(output.Target.TokenId.Value)) yield return prepared.GetBaseDrawingStyle(output.Target);
        foreach (var target in prepared.BaseAppearances.Keys)
            if (target.BindingId.Value == binding && Includes(target.TokenId.Value)) yield return prepared.GetBaseDrawingStyle(target);
        var resolver = PresetSceneStyleProjection.Resolver(request.Project);
        foreach (var token in line.Tokens)
            if (Includes(token.Id)) yield return PresetSceneStyleProjection.LyricsForBinding(request.Project, scene, token.Id, prepared.HierarchyScene, resolver).Style;
        bool Includes(string id) => member is ImageEffectTarget.Token token ? token.Target.TokenId.Value == id : !excluded.Contains(id);
    }
}
