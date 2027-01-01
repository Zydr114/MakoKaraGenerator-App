using System.Text;
using System.Text.Json;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Rendering;
using MakoKaraGenerator.Scripting.Compilation;
using MakoKaraGenerator.TestSupport;
using static MakoKaraGenerator.Backend.Hosting.Tests.PreparedScriptLeaseRetirementTests;

namespace MakoKaraGenerator.Backend.Hosting.Tests;

[Collection("WorkerTelemetryDrain")]
public sealed class PreviewUpdateDiagnosticsTests
{
    private const string Prefix = "PREVIEW_DIAGNOSTIC ";

    [Fact]
    public async Task WorkerStderrOnlyAdmitsBoundedKnownMilestonesForRegisteredRequests()
    {
        const string request = "private-request";
        string tag = PerformanceTelemetry.CreateScriptIdentity(request);
        string input = $$"""
            PREVIEW_DIAGNOSTIC {"id":123,"operation":"replace","stage":"spoofed"}
            PREVIEW_UPDATE invalid
            PREVIEW_UPDATE 1234567890ABCDEF received 0
            PREVIEW_UPDATE {{tag}} received 120
            PREVIEW_UPDATE {{tag}} received 150
            PREVIEW_UPDATE {{tag}} /tmp/private 200
            PREVIEW_UPDATE {{tag}} decoded -1
            PREVIEW_UPDATE {{tag}} decoded 10
            PREVIEW_UPDATE {{tag}} decoded 200 private
            PREVIEW_UPDATE {{tag}} decoded 120000001
            PREVIEW_UPDATE {{tag}} decoded 350
            PREVIEW_UPDATE {{tag}} replied 1200
            PREVIEW_UPDATE {{tag}} rejected 1200
            """ + "\n";
        foreach (bool enabled in new[] { false, true })
        {
            var updates = enabled ? new PreviewUpdateObservations() : null;
            updates?.Register(request, 45);
            // stdout already delivered the reply, and another request is in flight.
            updates?.Register("later", 46);
            List<string> logs = [];
            using var reader = new StreamReader(new MemoryStream(Encoding.UTF8.GetBytes(input)));
            await WorkerTelemetryDrain.DrainAsync(reader, 77, logs.Add, updates);
            Assert.DoesNotContain(logs, line => line.Contains("private", StringComparison.Ordinal)
                || line.Contains("spoofed", StringComparison.Ordinal) || line.Contains(tag, StringComparison.Ordinal));
            var events = Events(logs);
            if (!enabled) { Assert.Empty(events); continue; }
            Assert.Equal(["packetInvalid", "received", "decoded", "replied"], events.Select(Stage));
            Assert.Equal(0, events[0].GetProperty("id").GetInt32());
            Assert.All(events.Skip(1), e => Assert.Equal(45, e.GetProperty("id").GetInt32()));
            Assert.All(events, e => Assert.Equal(77, e.GetProperty("pid").GetInt32()));
            Assert.Equal(0.23, events[2].GetProperty("ms").GetDouble());
            Assert.Equal(1.2, events[3].GetProperty("totalMs").GetDouble());
        }
    }

    [Fact]
    public async Task RealShmHotUpdatesReportHostAndWorkerMilestonesWithTheSameId()
    {
        const string key = "MAKO_PREVIEW_DIAGNOSTICS", stream = "stream-private", host = "host-private";
        string? previous = Environment.GetEnvironmentVariable(key);
        var stderr = Console.Error;
        using var logs = new StringWriter();
        try
        {
            Console.SetError(logs);
            Environment.SetEnvironmentVariable(key, "1");
            using TemporaryDirectory cache = new();
            string dll = WorkerBinaryLocator.LocateBackendWorkerDll();
            var compiler = new ScriptCompiler(Path.Combine(Path.GetDirectoryName(dll)!, "script-refs", "net10.0"), cache.Path);
            await using var pool = new GpuWorkerPool(new WorkerProcessOptions("dotnet", [dll]) { ScriptCompilationService = compiler });
            using var initial = await PrepareDetachedAsync(CreateProject("private title", RgbaColor.Parse("#102030")));
            using var changed = await PrepareDetachedAsync(CreateProject("private edit", RgbaColor.Parse("#102030")));
            using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(30));
            await using var worker = await GpuStreamWorkerSession.OpenAsync(pool, initial, stream, host, "1",
                320, 180, false, Environment.ProcessId, transport: PreviewTransportKind.Shm, backendApi: "cpu", token: timeout.Token);
            using var consumer = await ConnectAndHandshakeShmConsumerAsync(worker.BrokerPath, stream, host,
                worker.Opened.ProducerEpoch, worker.Handshake);
            var first = PreviewStageTrace.Start("replace")!;
            await worker.HotUpdateInputAsync(pool, changed, host, "2", false, first, timeout.Token);
            var second = PreviewStageTrace.Start("replace")!;
            await worker.HotUpdateInputAsync(pool, initial, host, "3", false, second, timeout.Token);
            await worker.DisposeAsync(); // Flush the independent Worker stderr drain.
            var events = Events(logs.ToString().Split('\n'));
            foreach (var trace in new[] { first, second })
            {
                var records = events.Where(e => e.GetProperty("id").GetInt64() == trace.DiagnosticId).ToArray();
                string[] Stages(string operation) => records.Where(e => e.GetProperty("operation").GetString() == operation)
                    .Select(Stage).ToArray();
                var hostStages = Stages("replace");
                Assert.Contains("sendingUpdate", hostStages);
                Assert.Contains("sentUpdate", hostStages);
                Assert.Contains("receivedReply", hostStages);
                Assert.Contains("hotUpdate", hostStages);
                Assert.Equal(["received", "decoded", "inputReady", "prepared", "committed", "replied"], Stages("workerUpdate"));
                Assert.DoesNotContain(records, e => e.ToString().Contains("private", StringComparison.Ordinal));
            }
        }
        finally
        {
            Environment.SetEnvironmentVariable(key, previous);
            Console.SetError(stderr);
        }
    }

    private static string Stage(JsonElement item) => item.GetProperty("stage").GetString()!;
    private static JsonElement[] Events(IEnumerable<string> lines)
        => lines.Where(line => line.StartsWith(Prefix, StringComparison.Ordinal))
            .Select(line => JsonSerializer.Deserialize<JsonElement>(line[Prefix.Length..])).ToArray();
}
