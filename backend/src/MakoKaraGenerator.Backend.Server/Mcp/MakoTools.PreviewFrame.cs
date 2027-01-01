using System.Diagnostics;
using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Backend.Hosting;
using ModelContextProtocol.Protocol;

namespace MakoKaraGenerator.Backend.Server;

internal sealed partial class MakoTools
{
    private RequestMetadataDto NewFrameMetadata() =>
        new(Guid.NewGuid().ToString("N"), projects.HostInstanceId, grants.Now.AddSeconds(projects.MaxCommandRetryWindowSeconds));

    private async Task<CallToolResult> ReadMcpFrameAsync(string owner, PreviewSessionResponse session, string timeUs,
        CancellationToken cancellationToken)
    {
        var services = accessor.HttpContext!.RequestServices;
        var preview = services.GetRequiredService<PreviewBackendService>();
        string id = session.PreviewId;
        try
        {
            // A fresh one-shot session has no previous position. Playback leaves its generation unchanged.
            var request = await preview.RequestFrameAsync(owner, id, new(session.Source.SourceRevision,
                session.PreviewGeneration, "1", timeUs, "playback", NewFrameMetadata(), Inspect: true)).ConfigureAwait(false);
            if (request.Error is { } requestError) return Failure(requestError);
            var elapsed = Stopwatch.StartNew();
            while (elapsed.Elapsed < TimeSpan.FromSeconds(60))
            {
                cancellationToken.ThrowIfCancellationRequested();
                var status = preview.Read(owner, id);
                if (status.Error is { } error) return Failure(error);
                var state = status.Response!;
                if (state.Failure is { } failure)
                    return Failure(failure with { FailureCode = state.RenderFailureCode ?? failure.FailureCode });
                if (state.Session.PreviewGeneration != session.PreviewGeneration || state.Session.LatestRequestSeq != "1")
                    return Failure(new(BackendErrorCode.PreviewGenerationConflict, "预览代次或请求已改变。"));
                if (state.Session.LatestFrame is { } frame && state.Session.State == "ready")
                {
                    if (frame.TimeUs != timeUs || frame.SourceRevision != session.Source.SourceRevision || frame.RequestSeq != "1")
                        return Failure(new(BackendErrorCode.PreviewGenerationConflict, "预览时刻或来源已改变。"));
                    return await OutputMcpFrameAsync(owner, session, frame, cancellationToken).ConfigureAwait(false);
                }
                await Task.Delay(40, cancellationToken).ConfigureAwait(false);
            }
            return Failure(new(BackendErrorCode.PreviewUnavailable, "60 秒内未收到预览帧。"));
        }
        finally
        {
            await preview.CloseMcpFrameAsync(owner, session).ConfigureAwait(false);
        }
    }

    private async Task<CallToolResult> OutputMcpFrameAsync(string owner, PreviewSessionResponse session,
        PreviewFrameMetadataDto frame, CancellationToken token)
    {
        var services = accessor.HttpContext!.RequestServices;
        var frames = services.GetRequiredService<PreviewFrameHandleStore>();
        var diagnostics = services.GetRequiredService<PreviewDiagnosticsStore>();
        if (!frames.TryAcquireRead(owner, frame.FrameId, grants.Now, out var lease, out var error)) return Failure(error!);
        using var read = lease!;
        PreviewFrameInspectionResponse? inspection = null;
        if (frame.InspectionUrl is not null && !frames.TryReadInspection(owner, frame.FrameId, grants.Now, out inspection, out error))
            return Failure(error!);
        List<BackendDiagnosticDto> entries = [];
        string? cursor = null;
        do
        {
            if (!diagnostics.TryRead(owner, session.PreviewId, cursor, null, out var page, out error)) return Failure(error!);
            entries.AddRange(page!.Diagnostics);
            cursor = page.NextCursor;
        } while (cursor is not null);

        byte[] bytes = new byte[checked((int)read.Stream.Length)];
        await read.Stream.ReadExactlyAsync(bytes, token).ConfigureAwait(false);
        var result = Output(new
        {
            frame.FrameId, frame.SourceRevision, frame.TimeUs, frame.Width, frame.Height, frame.RenderBackend,
            frame.Content.Sha256, inspection = inspection?.Inspection, diagnostics = entries,
            session.PreviewKind, session.EditCandidate,
        });
        result.Content.Add(ImageContentBlock.FromBytes(bytes, frame.Content.ContentType));
        return result;
    }
}

internal sealed partial class PreviewBackendService
{
    // Cleanup must work even when the last request consumed the final client receipt slot.
    internal Task<BackendPreviewSessionResult> CloseMcpFrameAsync(string owner, PreviewSessionResponse session) =>
        _previews.CloseAsync(owner, session.PreviewId, session.PreviewGeneration, session.Source.SourceRevision);
}
