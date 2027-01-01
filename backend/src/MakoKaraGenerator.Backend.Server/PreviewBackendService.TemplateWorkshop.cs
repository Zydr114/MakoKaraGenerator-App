using System.Globalization;
using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Backend.Hosting;
using MakoKaraGenerator.Backend.Rendering;
using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Rendering;
using MakoKaraGenerator.Runtime.Hosting.Authoring;

namespace MakoKaraGenerator.Backend.Server;

internal sealed partial class PreviewBackendService
{
    public Task<BackendOperationResult<TemplatePreviewOptionsResponse>> ReadTemplatePreviewOptionsAsync(
        string client, TemplatePreviewOptionsRequest request, CancellationToken token = default) => MutateAsync(client, async () =>
    {
        using var linked = CancellationTokenSource.CreateLinkedTokenSource(_shutdown.Token, token);
        var resolved = await ResolveTemplatePreviewSourceAsync(client, request.Source, linked.Token).ConfigureAwait(false);
        if (!resolved.Accepted) return BackendOperationResult<TemplatePreviewOptionsResponse>.Rejected(resolved.Error!);
        StyleTemplate template = resolved.Response!;
        CanonicalStyleDto style = ProjectSessionRegistry.ExportFullTemplateStyleForPreview(template);
        StyleStrokeDto[] sungStrokes = style.Sung.Strokes.Kind == StyleFollowKind.Follow
            ? style.Unsung.Strokes : style.Sung.Strokes.Value ?? [];
        TemplateMaterialSlotOptionDto[] slots = [
            Slot(TemplateMaterialSlot.UnsungFill, style.Unsung.Fill, LyricStyleProperty.UnsungFill),
            Slot(TemplateMaterialSlot.SungFill, style.Sung.Fill, LyricStyleProperty.SungFill),
            .. Enumerable.Range(0, MakoKaraGenerator.Core.Projects.StrokeLayers.MaxCount).SelectMany(index => new[] {
                Slot(TemplateMaterialSlots.ForStroke(false, index), style.Unsung.Strokes.ElementAtOrDefault(index)?.Material, LyricStyleProperty.UnsungStrokes),
                Slot(TemplateMaterialSlots.ForStroke(true, index), sungStrokes.ElementAtOrDefault(index)?.Material, LyricStyleProperty.SungStrokes),
            }),
        ];
        TemplateSampleOptionDto[] samples =
        [
            Sample(TemplatePreviewLimits.SingleLineSampleId, false),
            Sample(TemplatePreviewLimits.MultiLineSampleId, true),
        ];
        return BackendOperationResult<TemplatePreviewOptionsResponse>.Success(new(TemplateSourceIdentity(request.Source), samples, slots));

        TemplateMaterialSlotOptionDto Slot(TemplateMaterialSlot slot, StyleMaterialDto? material, params LyricStyleProperty[] properties) =>
            new(SlotName(slot), true, properties.Any(template.Properties.Contains), material is not null, material);
        TemplateSampleOptionDto Sample(string id, bool multi)
        {
            Project scene = TemplateSampleScene.WorkshopScene(multi, null);
            return new(id, multi, TemplateSampleScene.DurationUs.ToString(CultureInfo.InvariantCulture),
                [.. TemplateSampleScene.Targets(scene, template).Select(target => new TemplateSampleTargetDto(target.Key,
                    new(BindingName(target.Binding.Kind), target.Binding.Id, [.. target.Binding.Ids], target.Binding.IncludeDescendants)))]);
        }
    }, token);

    private async Task<BackendOperationResult<StyleTemplate>> ResolveTemplatePreviewSourceAsync(string client,
        TemplatePreviewSourceDto? source, CancellationToken token = default)
    {
        if (ValidateTemplateSource(source) is { } error) return BackendOperationResult<StyleTemplate>.Rejected(error);
        if (source!.Kind == "savedTemplate")
            return await _projects.ReadStaticTemplateForPreviewAsync(source.LibraryId!, source.LibraryRevision!,
                source.TemplateId!, source.TemplateRevision!, token).ConfigureAwait(false);
        return source.DefinitionFormat == "full"
            ? await _projects.CreateFullDraftTemplateForPreviewAsync(client, source.DraftRevision!,
                (FullTemplateDefinitionDto)source.Definition!, token).ConfigureAwait(false)
            : ProjectSessionRegistry.CreateDraftTemplateForPreview(source.DraftRevision!, source.Definition!);
    }

    private static PreviewSourceDto TemplateSourceIdentity(TemplatePreviewSourceDto source) => source.Kind == "savedTemplate"
        ? new("template", source.LibraryId + ":" + source.TemplateId, source.LibraryRevision + ":" + source.TemplateRevision)
        : new("template", "draft:" + source.DraftRevision, source.DraftRevision!);

    private async Task<BackendOperationResult<PreviewSessionResponse>> CreateWorkshopTemplatePreviewAsync(string client,
        TemplatePreviewSessionRequest request, StyleTemplate template)
    {
        var captured = await CaptureWorkshopTemplateInputAsync(request.Source, request.SampleId, request.TargetKey,
            request.MaterialSlot, request.SimulatedPerformers, template, request.RenderBackend!, request.AlphaMode == PreviewAlphaMode.Straight,
            _shutdown.Token).ConfigureAwait(false);
        if (captured.Error is not null) return BackendOperationResult<PreviewSessionResponse>.Rejected(captured.Error);
        BackendPreviewPinnedInput input = captured.Input!;
        PreviewSessionRequest previewRequest = new(input.Source, request.Size, request.AlphaMode,
            Purpose: "template-sample", PreviewKind: "template", Committable: false, RenderBackend: request.RenderBackend);
        BackendPreviewSessionResult result;
        try { result = _previews.Create(client, previewRequest, input); }
        catch { input.RetentionLease?.Dispose(); throw; }
        if (!result.Accepted) input.RetentionLease?.Dispose();
        return result.Accepted ? BackendOperationResult<PreviewSessionResponse>.Success(result.Status!.Session)
            : BackendOperationResult<PreviewSessionResponse>.Rejected(result.Error!);
    }

    private async Task<BackendPreviewInputCaptureResult> CaptureWorkshopTemplateInputAsync(
        TemplatePreviewSourceDto templateSource,
        string sampleId,
        string? targetKey,
        string? materialSlot,
        WorkshopSimulatedPerformersDto? simulatedPerformers,
        StyleTemplate template,
        string renderBackend,
        bool transparentOutput,
        CancellationToken cancellationToken)
    {
        if (materialSlot is not null && !TemplateMaterialSlots.TryParse(materialSlot, out _))
            return new(null, new(BackendErrorCode.InvalidRequest,
                "材质编辑焦点必须是有效的填充或描边层位。", "materialSlot"));
        if (!WorkshopPalette.TryResolve(simulatedPerformers, out var colors))
            return new(null, new(BackendErrorCode.InvalidRequest, "模拟演唱者模式与颜色数量不匹配。", "simulatedPerformers"));
        bool multiLine = sampleId == TemplatePreviewLimits.MultiLineSampleId;
        // Targets are obtained before media preparation; invalid choices never generate media or create sessions.
        TemplateSampleTarget[] targets = TemplateSampleScene.Targets(TemplateSampleScene.WorkshopScene(multiLine, null), template);
        TemplateSampleTarget? target = targetKey is null ? targets.FirstOrDefault()
            : targets.FirstOrDefault(candidate => candidate.Key == targetKey);
        if (target is null)
            return new(null, new(BackendErrorCode.CommandRejected,
                "当前模板在所选试样中没有匹配的合法目标。", "targetKey", FailureCode: "TemplateSampleTargetUnavailable"));
        try
        {
            // 进程级共享缓存的固定试样媒体：免去每次建会话/缩略图重复合成 WAV 与 DSP 音频分析。
            CachedTemplateSampleMedia cached = await TemplateSampleMedia.GetSharedAsync(cancellationToken).ConfigureAwait(false);
            Project scene = TemplateSampleScene.WorkshopScene(multiLine, cached.Resources, colors);
            scene = scene with
            {
                AudioMedia = new(cached.AudioSha256, cached.AudioByteLength, Path.GetFileName(cached.Resources.AudioPath)),
                Background = scene.Background with
                {
                    Media = new(cached.BackgroundSha256, cached.BackgroundByteLength, Path.GetFileName(cached.Resources.BackgroundPath)),
                },
            };
            ProjectSnapshot snapshot = ProjectSnapshot.FromProject(TemplateSampleScene.ApplyWorkshop(scene, template, target, null));
            PreviewSourceDto source = TemplateSourceIdentity(templateSource) with
            { TemplateSample = new(sampleId, target.Key, materialSlot) };
            BackendPreviewPinnedInput sample = new(source, snapshot, SelectFactory(_factory!, renderBackend))
                { RenderBackend = renderBackend };
            // 工坊试样与作者试样同样经宿主分析固定背景；透明预览固定为透明无媒体输入。
            BackendProjectRuntimeInputLease runtimeInput = _projects.CreateOwnedTemplateSample(snapshot, cached.DirectoryPath);
            return await CompleteCaptureAsync(new(sample, null, RuntimeInput: runtimeInput), null,
                transparentOutput, cancellationToken: cancellationToken).ConfigureAwait(false);
        }
        catch (SnapshotContractException error)
        { return new(null, new(BackendErrorCode.CommandNotSupported,
            "工坊试样未通过固定运行输入校验。", "source", FailureCode: error.Code)); }
        catch (Exception error) when (error is ArgumentException or IOException or UnauthorizedAccessException)
        { return new(null, new(BackendErrorCode.CommandRejected,
            "工坊试样无法准备或应用。", "source", FailureCode: "TemplateSamplePreparationFailed")); }
    }

    private async Task<BackendPreviewInputCaptureResult> CaptureGpuStreamInputAsync(
        string client,
        PreviewSourceDto? source,
        GpuPreviewTemplateSourceDto? templateSource,
        string renderBackend,
        bool transparentOutput,
        BackendPreviewPinnedInput? previewBasis = null,
        PreviewScriptPreparation? scripts = null)
    {
        if (templateSource is null)
            return await CaptureAsync(client, source, renderBackend, transparentOutput, previewBasis, scripts).ConfigureAwait(false);
        if (_factory is null)
            return new(null, RuntimeInfo.DisabledReason ?? new(BackendErrorCode.PreviewUnavailable, "预览Worker未配置。"));
        if (templateSource.SampleId is not (TemplatePreviewLimits.SingleLineSampleId or TemplatePreviewLimits.MultiLineSampleId))
            return new(null, new(BackendErrorCode.InvalidRequest,
                "连续流模板试样仅支持工坊单行或多行样本。", "templateSource.sampleId"));
        BackendOperationResult<StyleTemplate> resolved = await ResolveTemplatePreviewSourceAsync(
            client, templateSource.Source, _shutdown.Token).ConfigureAwait(false);
        if (!resolved.Accepted) return new(null, resolved.Error!);
        return await CaptureWorkshopTemplateInputAsync(templateSource.Source, templateSource.SampleId,
            templateSource.TargetKey, templateSource.MaterialSlot, templateSource.SimulatedPerformers, resolved.Response!, renderBackend,
            transparentOutput, _shutdown.Token).ConfigureAwait(false);
    }

    private async Task<BackendPreviewInputCaptureResult> RecaptureTemplateSnapshotForResizeAsync(
        BackendPreviewPinnedInput existing,
        string renderBackend,
        bool transparentOutput,
        CancellationToken cancellationToken)
    {
        if (_factory is null)
            return new(null, RuntimeInfo.DisabledReason ?? new(BackendErrorCode.PreviewUnavailable, "预览Worker未配置。"));
        try
        {
            CachedTemplateSampleMedia cached = await TemplateSampleMedia.GetSharedAsync(cancellationToken).ConfigureAwait(false);
            ProjectSnapshot snapshot = existing.Snapshot with
            {
                AudioPath = cached.Resources.AudioPath,
                AudioMedia = new(cached.AudioSha256, cached.AudioByteLength, Path.GetFileName(cached.Resources.AudioPath)),
                Background = existing.Snapshot.Background with
                {
                    Path = cached.Resources.BackgroundPath,
                    Media = new(cached.BackgroundSha256, cached.BackgroundByteLength, Path.GetFileName(cached.Resources.BackgroundPath)),
                },
            };
            BackendPreviewPinnedInput sample = new(existing.Source, snapshot, SelectFactory(_factory, renderBackend))
                { RenderBackend = renderBackend };
            BackendProjectRuntimeInputLease runtimeInput = _projects.CreateOwnedTemplateSample(snapshot, cached.DirectoryPath);
            return await CompleteCaptureAsync(new(sample, null, RuntimeInput: runtimeInput), null,
                transparentOutput, cancellationToken: cancellationToken).ConfigureAwait(false);
        }
        catch (SnapshotContractException error)
        { return new(null, new(BackendErrorCode.CommandNotSupported,
            "工坊试样未通过固定运行输入校验。", "source", FailureCode: error.Code)); }
        catch (Exception error) when (error is ArgumentException or IOException or UnauthorizedAccessException)
        { return new(null, new(BackendErrorCode.CommandRejected,
            "工坊试样无法准备或应用。", "source", FailureCode: "TemplateSamplePreparationFailed")); }
    }

    private static string SlotName(TemplateMaterialSlot slot) => TemplateMaterialSlots.Name(slot);

    private static string BindingName(ProjectEffectBindingKind kind) => kind switch
    {
        ProjectEffectBindingKind.Project => "project", ProjectEffectBindingKind.Branch => "branch",
        ProjectEffectBindingKind.Lines => "lines", ProjectEffectBindingKind.Tokens => "tokens",
        ProjectEffectBindingKind.Clips => "clips", ProjectEffectBindingKind.Node => "node",
        _ => throw new ArgumentOutOfRangeException(nameof(kind)),
    };
}
