using C = MakoKaraGenerator.Scripting.V2.CapabilityNames;

namespace MakoKaraGenerator.Scripting.Compilation;

// Requires 是各用法共同的包能力。Outputs 各行给出一种写入目标和对应的输出能力。
// 未整理的成员返回 null，与已知无须额外声明的纯计算或只读成员区分。
internal sealed record ApiContract(string[] Requires, ApiOutput[] Outputs, string Notes, object? ManifestExample = null);
internal sealed record ApiOutput(string Kind, string Target, string[] Requires);

internal static class ApiContracts
{
    private static readonly string[] StyleTargets = ["tokenFamily", "baseToken", "textMark"];
    private static readonly string[] TransformTargets = ["tokenFamily", "baseToken", "line", "group", "textMark", "cluster"];
    private static readonly string[] GraphTargets = ["tokenFamily", "line", "textMark", "group"];
    private static readonly string[] ProjectBinding = ["project"];

    internal static ApiContract? Lookup(string typeName, string memberName, string signature) =>
        (typeName, memberName) switch
        {
            ("ITokenTypographyEffect", "ConfigureTypography") or ("TypographyOutput", "Set")
                => WriteStyle("baseToken", C.TokenTypography, "在 ConfigureTypography 按源 Token 写入排版前的字体族或字号。"),
            ("TypographyOutput", "SetFont") => WriteFont("baseToken", C.TokenTypography,
                "在 ConfigureTypography 使用 source.GetFont 取得的包内字体句柄，参与静态排版。"),
            ("ResourceCatalog" or "TypographyContext", "GetFont") or ("FontHandle", _)
                => Read(C.FontHandle, "按清单中 role=font 的文件路径与从零开始的集合索引读取本包的固定字体。"),
            ("ResourceCatalog", "GetGlyphSet") or ("GlyphSet" or "GlyphSetEntry" or "GlyphSetLayer", _)
                or ("GlyphShape", "FromGlyphSet") => Read(C.GlyphSet,
                    "按 role=glyphSet 描述内的 id 取得字形集。每层须指向 role=image 文件。用完整字簇文本查找，裁片包含留边。"),
            ("GlyphShape", "FromPath" or "FromMask") or ("GlyphLayer", "Above" or "Behind")
                => new([], [], "仅生成字形或装饰层，实际替换须声明 TextOutput.SetGlyphShape 或 SetGlyphFace 的输出。"),
            ("TextFrame", "GetTypography") => Read(C.TypographyRead, "查询字簇的静态排版信息。帧内换字体不改变此结果。"),
            ("VisualFrame", "TryGetDrawnOutline") => Read(C.GeometryOutline, "在 EvaluateVisuals 查询本帧实际绘制轮廓，使用变形前的布局逻辑坐标。"),
            ("TextGeometryIndex", "GetClusterText") => new([], [], "读取完整整形单元的源文本，超出当前装载或绑定时返回 null。"),
            ("GlyphStroke", "Expand") => new([], [], "沿中心线生成闭合笔画，重叠处使用 NonZero 填充。固定路径可保存在准备记录。"),
            ("LineAnimationWindow" or "SingingEnvelope" or "BeatClock" or "SectionMap<T>", _)
                => new([], [], "按歌曲绝对微秒求值。只计算数值，不写入文字输出。"),
            ("TextOutput", "RequestReplacement") or ("VisualOutput", "ReplaceWithMesh")
                or ("VisualFrame", "Replacements") or ("Replacements", "GrantedTargets" or "IsGranted") => Replacement(),
            ("Mesh", "FragmentsPadded") => new([], [],
                "纯网格工厂。sampleBounds 必须包含非空 inkBounds，两框相等即无留边。按行优先提供 columns × rows 个变换和可选的等量透明度，每片 4 个顶点。接管原字查 ReplaceWithMesh，画副本查 DrawMesh2D。"),
            ("TextOutput", _) => Text(memberName, signature),
            ("VisualOutput", _) => Visual(memberName, signature),
            ("ShaderBindingHandle", "Set") => new([C.GraphParamsDynamic],
                [.. Graph(true, true).Outputs, .. Style(C.MaterialUniform, C.GraphParamsDynamic).Outputs],
                "在本次 Evaluate 中按绑定来源选图或材质目标。参数槽须来自同一声明资源。"),
            ("MaterialLayerHandle", "Set") => Style(C.MaterialLayerTransient, C.GraphParamsDynamic, C.MaterialUniform),
            ("DeclareContext", "GlowSlot") => Style(C.StyleGlowTransient) with
            {
                Notes = "在 Declare 声明，加入 PreparedEffect.GlowSlots。在 Evaluate 调用 TextOutput.Glow 时按实际目标声明输出。",
            },
            ("VisualFrame", "TextSurfaces") or ("TextSurfaces", "Get") or ("TextSurface", "Bounds" or "Target" or "Parts")
                => new([C.VisualsTextSurface],
                    [new("Overlay", "canvas", [C.VisualsTextSurface]), .. ReplacementOutputs()],
                    "仅在本次 EvaluateVisuals 内有效。默认捕获 FillAndStroke，All 包含局部阴影和辉光。画副本选 Overlay/canvas，接管原字另声明 visuals.replacement 并选实际目标的 VisualTransform。"),
            ("DeclareContext", "DeclareCut") => Read(C.GeometryHistory, "仅在 Declare 中声明工程时间范围内的全局切镜，边界时刻属于新镜头。"),
            ("DeclareContext", "DeclareHistory") or ("VisualFrame", "Geometry") or ("GeometryHistory", "At" or "SampleHistory")
                => Read(C.GeometryHistory, "在 Declare 中用 DeclareHistory 预先登记回看偏移，最多 32 个不同偏移，最长 2 秒。EvaluateVisuals 中取样，跨装载或切镜时可能无结果。"),
            ("TextFrame" or "VisualFrame", "Events") or ("FrameEvents", "Previous" or "Next" or "Query" or "Count" or "Nth" or "Ordinal")
                => Read(C.TimelineEventsV2, "只读当前订阅范围内的帧事件，时间单位为微秒。"),
            ("TextFrame", "Shapes") or ("FrameShapes", "TryGetOutline" or "GetStatus")
                => Read(C.GeometryOutline, "读取真实字簇的原始矢量轮廓。空白、缺字或无矢量轮廓时用 GetStatus 区分原因。"),
            ("TextFrame" or "VisualFrame", "Sweep") or ("SweepIndex", "Get") or ("SweepField", _)
                => Read(C.SweepInk, "用变形前的排版逻辑坐标读取前沿。先检查 IsAvailable，GetInkSpans 可能返回空数组。"),
            ("AudioFeatures", "Mix") or ("AudioMix", _) => Read(C.AudioSpectrum,
                "通过 Audio.Mix 读取主音轨分析，先检查 Availability。返回 Signal 的链只能在 Declare 中构建。"),
            ("AudioFeatures", "Rhythm") or ("AudioRhythm", _) => Read(C.AudioRhythm,
                "通过 Audio.Rhythm 读取节奏，先检查分析状态。"),
            ("MediaFeatures", "Sample") => Read(C.MediaFeatures,
                "在清单声明媒体查询。仅在当前求值中采样，矩形必须位于查询坐标域内。"),
            _ => null,
        };

    private static ApiContract Read(string capability, string notes) => new([capability], [], notes);

    private static ApiOutput[] ReplacementOutputs() => Outputs("VisualTransform",
        ["line", "tokenFamily", "baseToken", "cluster"], [C.VisualsTextSurface, C.VisualsReplacement]);

    private static ApiContract Replacement()
    {
        var outputs = ReplacementOutputs();
        var requires = outputs[0].Requires;
        return new(requires, outputs,
            "在 IPureKaraokeEffect.Evaluate 用 RequestReplacement 申请整行、字族、底字或独立字簇。按实际申请目标声明 VisualTransform。"
            + "整行可传 frame.LineLoads 中的 load.Target，tokens 绑定无整行写权。"
            + "宿主按真实绘制单元仲裁，后写覆盖并报告 ReplacementConflict。部分获权时 IsGranted 对整行返回 false。"
            + "在 IPureVisualEffect.EvaluateVisuals 遍历 frame.Replacements.GrantedTargets，"
            + "取 frame.TextSurfaces.Get(target, TextSurfaceParts.All)，用 output.ReplaceWithMesh(target, mesh, surface) 对同一目标提交非空网格。"
            + "每个获权单元须恰好提交一次，漏交报 MissingReplacement。纯接管无需 Overlay 或 visuals.mesh2d。以下为整行示例，合并时保留实际导出和入口。",
            new
            {
                requires,
                exports = new[]
                {
                    new
                    {
                        id = "bend", kind = "controller", name = "Bend", entryType = "Bend",
                        parameters = Array.Empty<string>(), bindingKinds = ProjectBinding,
                        outputs = new[] { new { id = "stage", kind = "VisualTransform", target = "line", requires, dependsOn = Array.Empty<string>() } },
                    },
                },
            });
    }

    private static ApiOutput[] Outputs(string kind, string[] targets, string[] requires) =>
        [.. targets.Select(target => new ApiOutput(kind, target, requires))];

    private static ApiContract WriteStyle(string target, string capability, string notes) =>
        new([capability], [new("StyleModulation", target, [capability])],
            notes + " 能力须同时声明在包和该输出的 requires 中。");

    private static ApiContract WriteFont(string target, string capability, string notes) =>
        new([capability, C.FontHandle], [new("StyleModulation", target, [capability])],
            notes + " resources.fontHandle 只需在包级 requires 声明。");

    private static ApiContract Style(params string[] requires) => new(requires, Outputs("StyleModulation", StyleTargets, requires),
        "在 Evaluate 按实际写入的字族、底字或文字标记分别声明输出。");

    private static ApiContract Graph(bool weighted, bool dynamicSlots)
    {
        string[] requires = dynamicSlots ? [C.ImageGraph, C.ImageGraphWeight, C.GraphParamsDynamic]
            : weighted ? [C.ImageGraph, C.ImageGraphWeight] : [C.ImageGraph];
        return new(requires, [.. GraphTargets.Select(target =>
            new ApiOutput("ImageGraph", target, target == "group" ? [.. requires, C.ImageGraphGroup] : requires))],
            "控制器与被引用图导出均声明对应的 ImageGraph 目标。组图须在包和输出声明 image.graph.group，使用 project 或显式 node 绑定。图绑定句柄只在本次 Evaluate 内有效。");
    }

    private static ApiContract Transform(string[] targets, string capability) =>
        new([capability], Outputs("VisualTransform", targets, [capability]), "按实际变换目标选择输出。");

    private static ApiContract PerTarget(string kind, params (string Target, string Capability)[] cases) =>
        new([], [.. cases.Select(item => new ApiOutput(kind, item.Target, [item.Capability]))],
            "每个写入目标需要对应的包级 requires 和控制器输出。只选实际使用的组合。");

    private static ApiContract? Text(string name, string signature) => name switch
    {
        "AppendTransform" => PerTarget("VisualTransform",
            ("tokenFamily", C.TokenAffine), ("baseToken", C.TokenAffine), ("line", C.LineAffine),
            ("group", C.GroupAffine), ("textMark", C.MarkAffine), ("cluster", C.ClusterAffine)),
        "MultiplyOpacity" => PerTarget("StyleModulation",
            ("tokenFamily", C.TokenOpacity), ("baseToken", C.TokenOpacity), ("line", C.LineOpacity),
            ("group", C.GroupOpacity), ("cluster", C.ClusterOpacity)),
        "SetWarp" => PerTarget("VisualTransform", ("tokenFamily", C.TokenWarp), ("baseToken", C.TokenWarp),
            ("cluster", C.ClusterWarp), ("textMark", C.MarkWarp)),
        "AppendDeformer" => Transform([.. StyleTargets, "cluster"], C.GeometryDeformer),
        "AppendTransform3D" => Transform(TransformTargets, C.Transform25D),
        "SetCamera" => Transform(["group"], C.Transform25D),
        "SetWipe" => new([C.StyleWipe], Outputs("StyleModulation", ["tokenFamily", "baseToken"], [C.StyleWipe]),
            "仅支持字族或底字，不能写文字标记。"),
        "SetFontFamily" => WriteStyle("cluster", C.ClusterFont, "仅可替换独立底字字簇，保持排版与演唱路径。"),
        "SetFont" => WriteFont("cluster", C.ClusterFont, "用本包字体句柄替换本帧独立底字字簇，保持排版与演唱路径。"),
        "SetGlyphShape" => WriteStyle("cluster", C.ClusterGlyph, "替换独立底字字簇，主体沿用文字材质与原生扫字。"),
        "SetGlyphFace" => new([C.ClusterGlyph],
            [new("StyleModulation", "cluster", [C.ClusterGlyph]),
                new("StyleModulation", "cluster", [C.ClusterGlyph, C.ClusterGlyphLayers])],
            "无装饰层时仅需 cluster.glyph。存在装饰层时，在包和同一个字簇输出中同时声明 cluster.glyph 与 cluster.glyphLayers。"),
        "SetClusterFill" or "SetClusterStrokes" => WriteStyle("cluster", C.ClusterStyle,
            "仅改写独立底字或注音字簇的填充、描边。支持单态或两态，保留原生演唱分段。"),
        "SetFill" => Style(C.StyleFill),
        "SetStrokes" => Style(C.StyleStroke),
        "SetShadow" => Style(C.StyleShadow),
        "SetGlow" => Style(C.StyleGlow),
        "Glow" or "AddGlow" or "CrossFadeGlow" => Style(C.StyleGlowTransient),
        "AddShadow" => Style(C.StyleShadowTransient),
        "SetMaterialUniform" => Style(C.MaterialUniform),
        "BindMaterial" => Style(C.MaterialUniform, C.GraphParamsDynamic),
        "AddMaterialLayer" when signature.Contains("MaterialResource ", StringComparison.Ordinal)
            => Style(C.MaterialLayerTransient, C.GraphParamsDynamic),
        "AddMaterialLayer" or "SetLayerOpacity" or "SetLayerBlendMode" => Style(C.MaterialLayerTransient),
        "SetLayerUniform" => Style(C.MaterialLayerTransient, C.MaterialUniform),
        "BindGraph" => Graph(false, false),
        "AppendGraph" => Graph(true, signature.Contains("GraphResource ", StringComparison.Ordinal)),
        "SetGraphWeight" => Graph(true, signature.Contains("ShaderBindingHandle ", StringComparison.Ordinal)),
        _ => null,
    };

    private static ApiContract? Visual(string name, string signature) => name switch
    {
        "DrawSweptSprite" or "DrawAttachedSprite" => LocalOverlay(name, "Sprites", C.VisualsSprites),
        "DrawSweptAtlasSprite" or "DrawAttachedAtlasSprite" => LocalOverlay(name, "Sprites", C.VisualsSprites, C.SvgAtlas),
        "DrawSweptVector" or "DrawAttachedVector" => LocalOverlay(name, "Paths", C.VisualsPaths, C.SvgVector),
        "DrawSweptPath" or "DrawAttachedPath" => LocalOverlay(name, "DynamicPath", C.VisualsDynamicPath),
        "DrawSweptMesh2D" or "DrawAttachedMesh2D" => LocalOverlay(name, "Mesh2D", C.VisualsMesh2D),
        "DrawDots" => Overlay("Dots", C.VisualsDots),
        "DrawSegments" => Overlay("Segments", C.VisualsSegments),
        "DrawTrails" => Overlay("Trails", C.VisualsTrails),
        "DrawSprite" or "DrawSprites" => Overlay("Sprites", C.VisualsSprites),
        "DrawAtlasSprites" => Overlay("Sprites", C.VisualsSprites, C.SvgAtlas),
        "DrawPaths" => Overlay("Paths", C.VisualsPaths, C.SvgVector),
        "DrawPath" => Overlay("DynamicPath", C.VisualsDynamicPath),
        "DrawMesh2D" when signature.Contains("TextSurface ", StringComparison.Ordinal) => Overlay("TextSurface", C.VisualsTextSurface),
        "DrawMesh2D" => Overlay("Mesh2D", C.VisualsMesh2D),
        "DrawRibbon" => Overlay("Ribbon", C.VisualsRibbon),
        "DrawPolyline" => Overlay("Polyline", C.VisualsPolyline),
        "DrawInstances" => Overlay("Instances", C.VisualsInstances),
        "DrawTextSurface" or "DrawTextInstances" => Overlay("TextSurface", C.VisualsTextSurface),
        "DrawAfterimages" => Overlay("TextSurface", C.VisualsTextSurface, C.VisualsAfterimages) with
        {
            Requires = [C.VisualsTextSurface, C.VisualsAfterimages, C.GeometryHistory],
            Notes = "在 Declare 中调用 DeclareHistory(count, intervalUs)，并在 VisualOutputs 声明同名 TextSurface 批次。用当前表面与历史几何绘制残影。",
        },
        _ => null,
    };

    private static ApiContract LocalOverlay(string name, string primitive, params string[] capabilities)
    {
        bool swept = name.StartsWith("DrawSwept", StringComparison.Ordinal);
        string[] output = [.. capabilities, swept ? C.SweepMask : C.VisualsAttachment];
        return new(swept ? [.. output, C.SweepInk] : output, [new("Overlay", "canvas", output)],
            $"在 PreparedEffect.VisualOutputs 声明同名 VisualPrimitiveKind.{primitive}，使用 BehindText 或 AboveText。"
            + "同名调用按顺序追加，不能与普通批次混写。"
            + (swept ? "在 EvaluateVisuals 取 frame.Sweep.Get(target)，先裁切再跟随变形。"
                     : "在目标局部锚点绘制，按 follow 继承几何。"));
    }

    private static ApiContract Overlay(string primitive, params string[] requires) =>
        new(requires, [new("Overlay", "canvas", requires)],
            $"在 PreparedEffect.VisualOutputs 声明同名 VisualPrimitiveKind.{primitive}。在 EvaluateVisuals 每个 OutputId 最多写一次。"
            + "将图元能力写入包和该输出的 requires。使用扩展插入层时两处均加 visuals.layers.extended。");
}
