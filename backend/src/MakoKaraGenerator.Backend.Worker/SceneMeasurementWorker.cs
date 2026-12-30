using System.Globalization;
using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Backend.Rendering;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Rendering;
using MakoKaraGenerator.Rendering.Skia;
using MakoKaraGenerator.Media;
using MakoKaraGenerator.Scripting;
using MakoKaraGenerator.Runtime.Hosting;
using SkiaSharp;

namespace MakoKaraGenerator.Backend.Worker;

internal static class SceneMeasurementWorker
{
    internal static async Task<byte[]> MeasureSlotWidthsAsync(byte[] payload, CancellationToken token)
    {
        token.ThrowIfCancellationRequested();
        var (branchId, lineIds, source) = WorkerSlotWidthContract.Decode(payload);
        var packages = await ProjectRuntimeInput.ReadPackagesAsync(source, token).ConfigureAwait(false);
        var (snapshot, _, grant) = ProjectRuntimeInputCodec.Decode(source, packages);
        var tree = snapshot.LyricPresentation.WithDefaultPrograms(snapshot.Lyrics);
        if (grant is not null || snapshot.AudioPath is not null || tree.FindProgram(branchId) is not { } program
            || snapshot.Lyrics.Branches.FirstOrDefault(item => item.Id == branchId) is not { } branch)
            throw new WorkerProtocolException("行宽测量来源无效。", "SlotWidthInvalid");
        var requested = lineIds.ToHashSet(StringComparer.Ordinal);
        var occurrences = LyricDisplayScheduleBuilder.Build(branch, program, tree)
            .Where(item => requested.Contains(item.Line.Id)).ToArray();
        if (occurrences.Length != lineIds.Length || occurrences.Any(item => item.SlotIndex < 0))
            throw new WorkerProtocolException("行宽测量必须指定有效槽位中的歌词。", "SlotWidthInvalid");
        if (occurrences.Sum(item => (long)item.Line.Text.Length + item.Line.RubyAnnotations
            .Sum(ruby => ruby.EffectiveSegments.Sum(segment => (long)segment.Text.Length))) > 200_000)
            throw new WorkerProtocolException("行宽测量文本超过预算。", "SlotWidthBudgetExceeded");
        token.ThrowIfCancellationRequested();
        var fonts = ProjectRenderSessionFactory.CollectFonts(snapshot);
        using var engine = fonts.Length == 0 ? null : new SkiaTextLayoutEngine(fonts);
        using var geometry = new SkiaSceneGeometry(engine);
        var widths = geometry.MeasureSlotLineWidthRatios(snapshot, branchId, occurrences);
        return WorkerSlotWidthContract.EncodeWidths(lineIds, widths);
    }

    internal static async Task<byte[]> ExecuteAsync(byte[] payload, CancellationToken token, string? renderBackend = null)
    {
        var prepared = WorkerScriptInputs.Read(payload, token);
        var (input, source) = WorkerSceneMeasurementContract.Decode(prepared.Source.ToArray());
        using var runtimeInput = await ProjectRuntimeInput.OpenAsync(source, token, prepared.Compiler).ConfigureAwait(false);
        var snapshot = runtimeInput.Snapshot;
        if (snapshot.LyricPresentation.Nodes.Length > ProjectGeometryReferenceLimits.MaxNodes)
            throw new WorkerProtocolException("测量树超过1024节点。", "SceneMeasurementBudgetExceeded");
        if (snapshot.LineCount > 2048
            || snapshot.Lyrics.AllLines.Sum(line => (long)line.RubyAnnotations.Length + line.RubyAnnotations.Sum(ruby => ruby.EffectiveSegments.Count))
                + snapshot.LineCount + snapshot.LyricPresentation.Nodes.Length > SceneMeasurementContract.MaximumElements
            || snapshot.Lyrics.AllLines.Sum(line => (long)line.Text.Length
                + line.RubyAnnotations.Sum(ruby => ruby.EffectiveSegments.Sum(segment => (long)segment.Text.Length))) > 200_000)
            throw new WorkerProtocolException("完整测量文本/定义超过预算。", "SceneMeasurementBudgetExceeded");
        var projectedTree = snapshot.LyricPresentation.WithDefaultPrograms(snapshot.Lyrics);
        if (projectedTree.Nodes.Length > ProjectGeometryReferenceLimits.MaxNodes) throw new WorkerProtocolException("投影测量树超过节点预算。", "SceneMeasurementBudgetExceeded");
        foreach (var node in projectedTree.Nodes)
        {
            var current = node; int depth = 0;
            while (current.ParentId is { } parent)
            {
                if (++depth > ProjectGeometryReferenceLimits.MaxDepth) throw new WorkerProtocolException("测量树超过深度预算。", "SceneMeasurementBudgetExceeded");
                current = projectedTree.FindNode(parent) ?? throw new WorkerProtocolException("测量父节点不存在。");
            }
        }
        token.ThrowIfCancellationRequested();
        var request = input.Request;
        long time = request.TimeUs is null ? 0 : long.Parse(request.TimeUs, CultureInfo.InvariantCulture);
        bool geometryOnly = request.GeometryOnly == true;
        if (geometryOnly && ProjectRuntimeEffectInputs.Fingerprint(snapshot) is null)
        {
            // 与 SkiaRenderPipeline.MeasureAndRender 的静态分支共用整形与树几何。
            // 已验证固定媒体身份，但选框不依赖背景像素，避免解码视频和创建绘制设备。
            var fonts = ProjectRenderSessionFactory.CollectFonts(snapshot);
            using var engine = fonts.Length == 0 ? null : new SkiaTextLayoutEngine(fonts);
            using var geometry = new SkiaSceneGeometry(engine);
            var scene = geometry.GetSceneFrame(snapshot, time);
            var nodes = SceneTreeGeometryResolver.Resolve(projectedTree.Nodes,
                snapshot.Composition.CanvasWidth, snapshot.Composition.CanvasHeight);
            return EncodeResult(scene, nodes, null, []);
        }
        // 已提交工程的选框跟随正式预览的图检查策略。完整同帧、候选及作者验证继续执行像素检查。
        await using var session = await runtimeInput.CreateFactory(request.Mode == "layout", input.EditingLineId, input.EditingCueId,
            renderBackend, graphPixelChecks: !geometryOnly).CreateAsync(snapshot, token).ConfigureAwait(false);
        if (session is not ISceneMeasurementSession measurable) throw new WorkerProtocolException("Runtime没有同帧测量能力。", "SceneMeasurementUnavailable");
        using var measured = await measurable.MeasureAsync(RenderRequest.At(snapshot, time) with {
            Target = new() { PixelWidth = request.Width, PixelHeight = request.Height },
            TransparentBackground = request.AlphaMode == "transparent", CancellationToken = token }, request.Mode == "layout",
            input.EditingLineId, input.EditingCueId, token).ConfigureAwait(false);
        token.ThrowIfCancellationRequested();
        if (measured.Frame.DiagnosticSnapshot.HasError)
            throw new WorkerProtocolException("实际Runtime诊断禁止测量像素发布。", "WorkerRuntimeDiagnosticError");
        // 缺背景的图效果／材质已按声明兜底；同帧测量照常返回，兜底诊断去重后随结果给出。
        BackendFallbackDiagnosticCollector fallback = new();
        fallback.Add(measured.Frame);
        if (fallback.Truncated) throw new WorkerProtocolException("测量兜底诊断超过预算。", "SceneMeasurementBudgetExceeded");
        return EncodeResult(measured.Scene, measured.Nodes, geometryOnly ? null : measured.Frame, fallback.ToArray());

        byte[] EncodeResult(SceneFrame scene, IReadOnlyDictionary<string, SceneTreeGeometry> nodes,
            RenderFrame? frame, BackendDiagnosticDto[] diagnostics)
        {
            token.ThrowIfCancellationRequested();
            // 可编辑定义是回执的唯一身份集合。内部展示行参与渲染，几何只通过所属容器返回。
            var renderSnapshot = request.Mode == "layout" ? LayoutReferenceScene.CreateSnapshot(snapshot) : snapshot;
            var definitions = SceneDefinitionBuilder.BuildEditable(renderSnapshot).Elements;
            if (definitions.Length > SceneMeasurementContract.MaximumElements)
                throw new WorkerProtocolException("完整测量定义超过预算。", "SceneMeasurementBudgetExceeded");
            var editable = definitions.Select(item => item.Id).ToHashSet(StringComparer.Ordinal);
            var elements = scene.Elements.Where(item => editable.Contains(item.Id)).ToDictionary(item => item.Id, StringComparer.Ordinal);
            if (elements.Values.Sum(element => (long)element.WorldCorners.Length) > SceneMeasurementContract.MaximumCorners)
                throw new WorkerProtocolException("完整测量几何超过预算。", "SceneMeasurementBudgetExceeded");
            var lines = scene.Lines.Where(line => editable.Contains(line.ElementId)).ToDictionary(line => line.ElementId, StringComparer.Ordinal);
            var slots = projectedTree.Nodes.Where(node => node.Layout is not null)
                .SelectMany(node => node.Layout!.SlotIds).ToHashSet(StringComparer.Ordinal);
            var output = definitions.Select(definition => {
                elements.TryGetValue(definition.Id, out var element);
                lines.TryGetValue(definition.Id, out var line);
                var persistent = nodes.GetValueOrDefault(definition.Id);
                var parent = element?.PlacementReference ?? (line is not null ? nodes.GetValueOrDefault(line.ParentId) : null);
                return new SceneMeasurementElementDto(definition.Id, element?.ParentId ?? definition.ParentId,
                    persistent is not null ? slots.Contains(definition.Id) ? "slot" : "container"
                        : definition.SourceBinding.RubyId is not null ? "ruby" : "line",
                    definition.SourceBinding.BranchId, definition.SourceBinding.LineId, definition.SourceBinding.TokenId, definition.SourceBinding.RubyId,
                    element?.BindingId,
                    // SceneLineSample.SlotId is the scheduler role; the public identity is the persisted slot node.
                    line?.SlotId is not null ? line.ParentId : null, request.Mode == "layout" && line is not null,
                    element?.IsVisible ?? false, element?.Opacity ?? 0, element is null ? "notVisible" : element.WorldCorners.IsEmpty ? "emptyReference" : "measuredInk",
                    element is null ? persistent is null ? null : Matrix(persistent.WorldMatrix) : Matrix(element.WorldMatrix),
                    element is null ? persistent is null ? null : Point(persistent.Pivot) : Point(element.Pivot),
                    element is null ? [] : element.WorldCorners.Select(Point).ToArray(), persistent is null ? null : Reference(persistent), parent is null ? null : Reference(parent));
            }).ToArray();
            token.ThrowIfCancellationRequested();
            byte[]? png = frame is null ? null : EncodePng(frame);
            var data = new SceneMeasurementDataDto(input.SourceSha256, input.SampleInputFingerprint, runtimeInput.SourceProfile,
                geometryOnly ? SceneMeasurementContract.GeometryProfile
                    : request.Mode == "layout" ? SceneMeasurementContract.LayoutProfile : input.EditingLineId is null ? SceneMeasurementContract.TimedProfile : "line-reference-v1",
                request.Mode, request.Mode == "layout" ? null : scene.TimeUs.ToString(CultureInfo.InvariantCulture), snapshot.Composition.CanvasWidth,
                snapshot.Composition.CanvasHeight, request.Width, request.Height, request.AlphaMode, output, png is null ? null : WorkerProtocol.ComputeSha256(png), png,
                FallbackDiagnostics: diagnostics);
            token.ThrowIfCancellationRequested();
            try { return SceneMeasurementContract.EncodeBounded(new WorkerSceneMeasurementOutput(data)); }
            catch (WorkerProtocolException ex) when (ex.Code == "SceneMeasurementBudgetExceeded" && png is not null)
            {
                // 只有几何本身能放进回执时，缩小布局图才有意义。探测用的空图绝不会发布。
                _ = SceneMeasurementContract.EncodeBounded(new WorkerSceneMeasurementOutput(data with { Png = [] }));
                throw ImageBudgetExceeded();
            }
        }
    }
    private static ProjectGeometryPointDto Point(CanvasPoint point) => new(point.X, point.Y);
    private static ProjectGeometryMatrixDto Matrix(SceneMatrix matrix) => new(matrix.A, matrix.B, matrix.C, matrix.D, matrix.Tx, matrix.Ty);
    private static ProjectGeometryReferenceDto Reference(SceneTreeGeometry value) => new(value.Width, value.Height, Matrix(value.WorldMatrix), Point(value.Pivot),
        [Point(value.WorldMatrix.Map(new(0,0))), Point(value.WorldMatrix.Map(new(value.Width,0))),
            Point(value.WorldMatrix.Map(new(value.Width,value.Height))), Point(value.WorldMatrix.Map(new(0,value.Height)))]);
    private static byte[] EncodePng(RenderFrame frame)
    {
        if (frame.Format != PixelFormat.Bgra8888Premultiplied || frame.Width is < 1 or > 1280 || frame.Height is < 1 or > 720
            || frame.Stride != frame.Width * 4 || (long)frame.Stride * frame.Height > 4 * 1024 * 1024)
            throw new WorkerProtocolException("测量像素格式或预算无效。");
        using var bitmap = new SKBitmap(new SKImageInfo(frame.Width, frame.Height, SKColorType.Bgra8888, SKAlphaType.Premul));
        if (bitmap.GetPixels() == IntPtr.Zero || bitmap.RowBytes != frame.Stride) throw new WorkerProtocolException("测量PNG缓冲分配失败。");
        frame.PixelMemory.Span.CopyTo(bitmap.GetPixelSpan());
        using var image = SKImage.FromBitmap(bitmap);
        using var encoded = image.Encode(SKEncodedImageFormat.Png, 100) ?? throw new WorkerProtocolException("测量PNG编码失败。");
        if (encoded.Size <= 0) throw new WorkerProtocolException("测量PNG为空。");
        if (encoded.Size > SceneMeasurementContract.MaximumResponseBytes / 4 * 3) throw ImageBudgetExceeded();
        return encoded.ToArray();
    }
    private static WorkerProtocolException ImageBudgetExceeded() =>
        new("测量图片编码后超出响应预算。", "SceneMeasurementImageBudgetExceeded");
}
