using System.Diagnostics;
using System.Text.Json;
using MakoKaraGenerator.Rendering.Abstractions;

namespace MakoKaraGenerator.Media.Tests;

public sealed partial class VideoProcessDeadlineTests
{
    [Fact]
    public async Task 探测和首次及远跳解码进程只能读到独立标准输入的文件尾()
    {
        using var child = new MediaChild("read-stdin");
        var start = new ProcessStartInfo(MediaChild.Executable)
        {
            UseShellExecute = false, RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true,
            StandardInputEncoding = new System.Text.UTF8Encoding(encoderShouldEmitUTF8Identifier: false),
            ArgumentList = { "--video-host", child.Input },
        };
        using var host = Process.Start(start)!;
        using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(15));
        try
        {
            using var echoed = new MemoryStream();
            var output = host.StandardOutput.BaseStream.CopyToAsync(echoed, deadline.Token);
            var errors = host.StandardError.ReadToEndAsync(deadline.Token);
            var payload = """{"kind":"gpu-stream-update-input-v1"}"""u8.ToArray();
            byte[] message = new byte[sizeof(int) + payload.Length];
            System.Buffers.Binary.BinaryPrimitives.WriteInt32LittleEndian(message, payload.Length);
            payload.CopyTo(message, sizeof(int));
            await host.StandardInput.BaseStream.WriteAsync(message, deadline.Token);
            host.StandardInput.Close();
            await Task.WhenAll(output, errors, host.WaitForExitAsync(deadline.Token)).WaitAsync(deadline.Token);
            Assert.True(host.ExitCode == 0, await errors);
            Assert.Equal(message, echoed.ToArray());
            string[] reads = File.ReadAllLines(child.Input + ".stdin");
            Assert.Equal(3, reads.Length);
            for (int i = 0; i < reads.Length; i++)
            {
                using var record = JsonDocument.Parse(reads[i]);
                Assert.Equal(-1, record.RootElement.GetProperty("firstByte").GetInt32());
                var args = record.RootElement.GetProperty("args").Deserialize<string[]>()!;
                if (i == 0) Assert.DoesNotContain("-nostdin", args);
                else Assert.Contains("-nostdin", args);
            }
        }
        finally
        {
            if (!host.HasExited) host.Kill(entireProcessTree: true);
            await host.WaitForExitAsync().WaitAsync(TimeSpan.FromSeconds(3));
        }
    }

    [Theory]
    [InlineData("probe-stall")]
    [InlineData("probe-full-stderr")]
    public async Task 探测期限覆盖标准输出停滞且同时排空错误管道(string mode)
    {
        using var child = new MediaChild(mode);
        using var provider = new FfmpegVideoFrameProvider(MediaChild.Executable, MediaChild.Executable);
        Task<IVideoFrameSource?> operation = Task.Run(() => provider.Open(child.Input, out _));
        try
        {
            using var source = await operation.WaitAsync(TimeSpan.FromSeconds(12));
            if (mode == "probe-stall") Assert.Null(source);
            else Assert.NotNull(source);
            await child.AssertExited("probe");
        }
        finally
        {
            child.Stop();
            try { await operation.WaitAsync(TimeSpan.FromSeconds(3)); }
            catch (Exception error) when (error is IOException or JsonException) { }
        }
    }

    [Fact]
    public async Task 只返回半帧的真实子进程在一次取帧期限内终止回收()
    {
        using var child = new MediaChild("half-frame");
        using var provider = new FfmpegVideoFrameProvider(MediaChild.Executable, MediaChild.Executable);
        using var source = provider.Open(child.Input, out _)!;
        Assert.NotNull(source);
        Task<bool> operation = Task.Run(() => source.TryGetFrame(0, out _));
        try
        {
            Assert.False(await operation.WaitAsync(TimeSpan.FromSeconds(12)));
            Assert.Contains("超时", source.LastError, StringComparison.Ordinal);
            await child.AssertExited("decoder");
        }
        finally
        {
            child.Stop();
            try { await operation.WaitAsync(TimeSpan.FromSeconds(3)); }
            catch (Exception error) when (error is IOException or JsonException) { }
        }
    }

    private sealed class MediaChild : IDisposable
    {
        private readonly TemporaryDirectory _directory = new();
        internal string Input { get; }
        internal static string Executable => Path.Combine(AppContext.BaseDirectory, "media-worker",
            "MakoKaraGenerator.Media.Worker" + (OperatingSystem.IsWindows() ? ".exe" : string.Empty));
        internal void SetMode(string mode) => File.WriteAllText(Input, JsonSerializer.Serialize(new { mode }));
        internal int Pid(string kind) => int.Parse(File.ReadAllText(Input + "." + kind + ".pid"), System.Globalization.CultureInfo.InvariantCulture);
        internal MediaChild(string mode)
        {
            Input = _directory.FilePath("fixture.media"); SetMode(mode);
            Assert.True(File.Exists(Executable), "media worker must be built and copied");
        }
        internal async Task AssertExited(string kind)
        {
            string path = Input + "." + kind + ".pid"; Assert.True(File.Exists(path));
            int pid = int.Parse(File.ReadAllText(path), System.Globalization.CultureInfo.InvariantCulture);
            var watch = Stopwatch.StartNew();
            while (Alive(pid) && watch.Elapsed < TimeSpan.FromSeconds(2)) await Task.Delay(10);
            Assert.False(Alive(pid), "owned child is still running: " + pid);
        }
        internal static bool Alive(int pid)
        {
            try { using var process = Process.GetProcessById(pid); return !process.HasExited; }
            catch (ArgumentException) { return false; }
        }
        internal void Stop()
        {
            foreach (string path in Directory.EnumerateFiles(_directory.Path, "*.pid"))
            {
                int pid = int.Parse(File.ReadAllText(path), System.Globalization.CultureInfo.InvariantCulture);
                try
                {
                    using var process = Process.GetProcessById(pid);
                    if (!process.HasExited) { process.Kill(entireProcessTree: true); Assert.True(process.WaitForExit(3000)); }
                }
                catch (ArgumentException) { }
            }
        }
        public void Dispose() { Stop(); _directory.Dispose(); }
    }
}
