using System.Text.Json;
using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Backend.Rendering;
using MakoKaraGenerator.Backend.Worker;
using MakoKaraGenerator.Core.Lyrics;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Core.Time;
using MakoKaraGenerator.Rendering;

namespace MakoKaraGenerator.Backend.Worker.Tests;

public sealed class StaticExportVerificationModeTests
{
    [Fact]
    public async Task 损坏视频30包仅29解码帧时快速模式不伪报解码帧数且完整解码模式拒绝发布()
    {
        using TemporaryDirectory directory = new();
        var snapshot = ProjectSnapshot.FromProject(Project.Create(
            "verification-mode",
            Composition.Create(8, 4, FrameRate.Fps30, new(0, 0, 0, 255), outputDurationUs: 1_000_000),
            LyricsDocument.Create([])));

        // 模拟实测损坏成片：-count_packets 看到 30 个 packet，但 -count_frames 实际只解出 29 帧。
        string packetJson = JsonSerializer.Serialize(new
        {
            streams = new[]
            {
                new { codec_type = "video", codec_name = "h264", width = 8, height = 4, r_frame_rate = "30/1", duration = "1.000", pix_fmt = "yuv420p", nb_frames = "30", nb_read_packets = "30" },
            },
            format = new { duration = "1.000", format_name = "mov,mp4,m4a,3gp,3g2,mj2" },
        });
        string decodeJson = JsonSerializer.Serialize(new
        {
            streams = new[]
            {
                new { codec_type = "video", codec_name = "h264", width = 8, height = 4, r_frame_rate = "30/1", duration = "1.000", pix_fmt = "yuv420p", nb_read_frames = "29" },
            },
            format = new { duration = "1.000", format_name = "mov,mp4,m4a,3gp,3g2,mj2" },
        });

        string fakeProbe = CreateProbeWrapper(directory, packetJson, decodeJson);

        // 1. 默认 fast 模式：走 -count_packets 快速探测，报告 verifiedPackets=30、decodedFrames=null、strictlyVerified=false。
        string fastCandidate = directory.FilePath("fast.mp4");
        WorkerMessage fastResponse = await StaticExportTask.ExecuteAsync(
            BuildRequest(snapshot, fastCandidate, fakeProbe, verificationMode: null),
            guards: true,
            _ => Task.CompletedTask,
            new BlankFactory(),
            CancellationToken.None);
        ExportReportDto fastReport = WorkerExportContract.DecodeReport(
            fastResponse.Payload,
            new("opaqueMp4", false, 8, 4, 30, 1, 30, 1_000_000, VerificationMode: WorkerExportContract.FastVerificationMode));
        Assert.Equal(WorkerExportContract.FastVerificationMode, fastReport.VerificationMode);
        Assert.True(fastReport.IsVerified);
        Assert.False(fastReport.StrictlyVerified);
        Assert.Null(fastReport.DecodedFrames);
        Assert.Equal(30, fastReport.VerifiedPackets);

        // 2. 可选 fullDecode 模式：走 -count_frames 完整解码验证，检测到 29 != 30 并拒绝发布。
        string fullCandidate = directory.FilePath("full-damaged.mp4");
        var failure = await Assert.ThrowsAsync<RenderSessionFailureException>(() => StaticExportTask.ExecuteAsync(
            BuildRequest(snapshot, fullCandidate, fakeProbe, verificationMode: WorkerExportContract.FullDecodeVerificationMode),
            guards: true,
            _ => Task.CompletedTask,
            new BlankFactory(),
            CancellationToken.None));
        Assert.Equal("WorkerExportMediaVerificationFailed", failure.Code);
        Assert.False(File.Exists(fullCandidate));

        // 3. 健康视频在 fullDecode 模式下通过真实 ffprobe -count_frames 校验，返回 decodedFrames=30、strictlyVerified=true。
        string healthyCandidate = directory.FilePath("full-healthy.mp4");
        WorkerMessage fullResponse = await StaticExportTask.ExecuteAsync(
            BuildRequest(snapshot, healthyCandidate, TestMediaToolPaths.Ffprobe, verificationMode: WorkerExportContract.FullDecodeVerificationMode),
            guards: true,
            _ => Task.CompletedTask,
            new BlankFactory(),
            CancellationToken.None);
        ExportReportDto fullReport = WorkerExportContract.DecodeReport(
            fullResponse.Payload,
            new("opaqueMp4", false, 8, 4, 30, 1, 30, 1_000_000, VerificationMode: WorkerExportContract.FullDecodeVerificationMode));
        Assert.Equal(WorkerExportContract.FullDecodeVerificationMode, fullReport.VerificationMode);
        Assert.True(fullReport.IsVerified);
        Assert.True(fullReport.StrictlyVerified);
        Assert.Equal(30, fullReport.DecodedFrames);
    }

    [Theory]
    [InlineData(null, "30", false)]
    [InlineData("N/A", "30", false)]
    [InlineData("28", "30", false)]
    [InlineData("30", "999", true)]
    public async Task 快速验证严格要求实际观测封包数且绝不回退容器声明帧数(string? readPackets, string containerFrames, bool shouldPass)
    {
        using TemporaryDirectory directory = new();
        var snapshot = ProjectSnapshot.FromProject(Project.Create(
            "verification-packets-only",
            Composition.Create(8, 4, FrameRate.Fps30, new(0, 0, 0, 255), outputDurationUs: 1_000_000),
            LyricsDocument.Create([])));

        Dictionary<string, object?> streamObj = new()
        {
            ["codec_type"] = "video",
            ["codec_name"] = "h264",
            ["width"] = 8,
            ["height"] = 4,
            ["r_frame_rate"] = "30/1",
            ["duration"] = "1.000",
            ["pix_fmt"] = "yuv420p",
            ["nb_frames"] = containerFrames,
        };
        if (readPackets is not null)
            streamObj["nb_read_packets"] = readPackets;

        string packetJson = JsonSerializer.Serialize(new
        {
            streams = new[] { streamObj },
            format = new { duration = "1.000", format_name = "mov,mp4,m4a,3gp,3g2,mj2" },
        });
        string fakeProbe = CreateProbeWrapper(directory, packetJson, packetJson);
        string candidate = directory.FilePath("candidate.mp4");

        if (shouldPass)
        {
            WorkerMessage response = await StaticExportTask.ExecuteAsync(
                BuildRequest(snapshot, candidate, fakeProbe, verificationMode: WorkerExportContract.FastVerificationMode),
                guards: true,
                _ => Task.CompletedTask,
                new BlankFactory(),
                CancellationToken.None);
            ExportReportDto report = WorkerExportContract.DecodeReport(
                response.Payload,
                new("opaqueMp4", false, 8, 4, 30, 1, 30, 1_000_000, VerificationMode: WorkerExportContract.FastVerificationMode));
            Assert.Equal(30, report.VerifiedPackets);
            Assert.Null(report.DecodedFrames);
            Assert.False(report.StrictlyVerified);
        }
        else
        {
            var failure = await Assert.ThrowsAsync<RenderSessionFailureException>(() => StaticExportTask.ExecuteAsync(
                BuildRequest(snapshot, candidate, fakeProbe, verificationMode: WorkerExportContract.FastVerificationMode),
                guards: true,
                _ => Task.CompletedTask,
                new BlankFactory(),
                CancellationToken.None));
            Assert.Equal("WorkerExportMediaVerificationFailed", failure.Code);
            Assert.False(File.Exists(candidate));
        }
    }

    private static WorkerMessage BuildRequest(ProjectSnapshot snapshot, string candidate, string ffprobePath, string? verificationMode)
    {
        string profile = ProjectSnapshotSourceProfile.Select(snapshot);
        byte[] encoded = ProjectSnapshotSourceProfile.Encode(snapshot);
        Guid taskId = Guid.NewGuid();
        var metadata = new WorkerExportMetadata(
            WorkerExportContract.ExecutionProfile,
            profile,
            "opaqueMp4",
            false,
            candidate,
            null,
            TestMediaToolPaths.Ffmpeg,
            ffprobePath,
            VerificationMode: verificationMode);
        byte[] payload = WorkerExportContract.EncodeInput(taskId, metadata, encoded);
        return new(
            WorkerExportContract.RequestKind,
            Guid.NewGuid().ToString("N"),
            WorkerProtocol.ComputeSha256(payload),
            payload,
            sourceSha256: WorkerProtocol.ComputeSha256(encoded),
            taskId: taskId.ToString("N"),
            exportFormat: "opaqueMp4",
            exportIncludeAudio: false);
    }

    private static string CreateProbeWrapper(TemporaryDirectory directory, string packetJson, string decodeJson)
    {
        if (OperatingSystem.IsWindows())
        {
            string py = directory.FilePath("probe.py");
            File.WriteAllText(py, $$"""
                import sys
                if "-count_frames" in sys.argv:
                    print({{JsonSerializer.Serialize(decodeJson)}})
                else:
                    print({{JsonSerializer.Serialize(packetJson)}})
                """);
            string cmd = directory.FilePath("probe.cmd");
            File.WriteAllText(cmd, $"@echo off\r\n\"{TestMediaToolPaths.Python}\" \"{py}\" %*\r\n");
            return cmd;
        }
        string script = directory.FilePath("probe.sh");
        File.WriteAllText(script, $"""
            #!/bin/sh
            exec {TestMediaToolPaths.Python} - "$@" <<'PY'
            import sys
            if "-count_frames" in sys.argv:
                print({JsonSerializer.Serialize(decodeJson)})
            else:
                print({JsonSerializer.Serialize(packetJson)})
            PY
            """);
        File.SetUnixFileMode(script, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
        return script;
    }

    private sealed class BlankFactory : IRenderFrameSessionFactory
    {
        public ValueTask<IRenderFrameSession> CreateAsync(ProjectSnapshot snapshot, CancellationToken cancellationToken = default)
            => ValueTask.FromResult<IRenderFrameSession>(new BlankSession());
        private sealed class BlankSession : IRenderFrameSession
        {
            public ValueTask<RenderFrame> RenderAsync(RenderRequest request, CancellationToken cancellationToken = default)
            {
                var target = request.ResolveTarget();
                return ValueTask.FromResult(new RenderFrame(new byte[target.PixelWidth * target.PixelHeight * 4], target, PixelFormat.Bgra8888Premultiplied, request.TimeUs));
            }
            public ValueTask DisposeAsync() => ValueTask.CompletedTask;
        }
    }
}
