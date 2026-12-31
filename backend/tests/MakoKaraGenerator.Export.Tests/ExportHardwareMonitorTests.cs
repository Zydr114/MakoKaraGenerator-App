namespace MakoKaraGenerator.Export.Tests;

public sealed class ExportHardwareMonitorTests
{
    private const string Name = "NVIDIA GeForce RTX 4060 Laptop GPU";
    private const string Id = "GPU-00000000-1111-2222-3333-444444444444";
    private const string Other = "GPU-55555555-6666-7777-8888-999999999999";

    [Fact]
    public void SelectsTheActualRendererRegardlessOfOrderOrOtherDeviceActivity()
    {
        string active = $"{Id}, {Name}, 29";
        string other = $"{Other}, NVIDIA Second GPU, 100";
        foreach (string text in new[] { active + "\n" + other, other + "\r\n" + active })
        {
            Assert.Equal((Id, 29d), ExportHardwareMonitor.SelectNvidia(text, Name));
            Assert.Null(ExportHardwareMonitor.SelectNvidia(text, null));
            Assert.Null(ExportHardwareMonitor.SelectNvidia(text, "AMD Radeon"));
        }
        Assert.Null(ExportHardwareMonitor.SelectNvidia($"{active}\n{Other}, {Name}, 99", Name));
        Assert.Null(ExportHardwareMonitor.SelectNvidia($"GPU-unsafe, {Name}, 99", Name));
    }

    [Theory]
    [InlineData("N/A")]
    [InlineData("101")]
    [InlineData("-2")]
    public void UnsupportedGpuCountersAreNotTreatedAsZeroOrSaturation(string reading)
    {
        var sample = ExportHardwareMonitor.SelectNvidia($"{Id}, {Name}, {reading}", Name);
        Assert.True(sample.HasValue && double.IsNaN(sample.Value.Percent));
    }

    [Fact]
    public void DrmPrefersTheMatchingVendorAndRejectsAmbiguousCards()
    {
        using var directory = new TemporaryDirectory();
        string amd = MakeCounter("card1", "0x1002");
        MakeCounter("card1-HDMI-A-1", "0x1002");
        MakeCounter("card0", "0x8086");
        Assert.Equal(amd, ExportHardwareMonitor.FindGpuCounter(directory.Path, 0x1002));
        Assert.Null(ExportHardwareMonitor.FindGpuCounter(directory.Path, 0x10de));
        Assert.Null(ExportHardwareMonitor.FindGpuCounter(directory.Path, null));
        MakeCounter("card2", "0x1002");
        Assert.Null(ExportHardwareMonitor.FindGpuCounter(directory.Path, 0x1002));

        string MakeCounter(string card, string vendor)
        {
            string path = Path.Combine(directory.Path, card, "device");
            Directory.CreateDirectory(path);
            File.WriteAllText(Path.Combine(path, "vendor"), vendor + "\n");
            string counter = Path.Combine(path, "gpu_busy_percent");
            File.WriteAllText(counter, "20");
            return counter;
        }
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task NvidiaPinsOneProcessAndFallsBackIfStreamingIsUnsupported(bool loop)
    {
        if (OperatingSystem.IsWindows()) return;
        using var directory = new TemporaryDirectory();
        string path = directory.FilePath("nvidia-smi");
        File.WriteAllText(path, $$"""
            #!/bin/sh
            echo "$@" >> "$0.args"
            case "$1" in
              --id={{Id}})
                {{(loop ? "echo 43; exec sleep 60" : "exit 4")}}
                ;;
              --query-gpu=uuid,name,utilization.gpu)
                echo "{{Other}}, NVIDIA Second GPU, 100"
                if [ -f "$0.started" ]; then value=59; else touch "$0.started"; value=29; fi
                echo "{{Id}}, {{Name}}, $value"
                ;;
              *) exit 2 ;;
            esac
            """.Replace("\r\n", "\n", StringComparison.Ordinal));
        File.SetUnixFileMode(path, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
        using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(10));
        var monitor = new ExportHardwareMonitor(0x10de, Name, path);
        try
        {
            while (monitor.GpuUtilizationPercent != (loop ? 43 : 59))
                await Task.Delay(25, deadline.Token);
        }
        finally { await monitor.DisposeAsync().AsTask().WaitAsync(TimeSpan.FromSeconds(4)); }
        string[] calls = File.ReadAllLines(path + ".args");
        Assert.Equal(loop ? 2 : 3, calls.Length);
        Assert.Contains("--loop-ms=1500", calls[1], StringComparison.Ordinal);
        Assert.StartsWith("--id=" + Id, calls[1], StringComparison.Ordinal);
    }
}
