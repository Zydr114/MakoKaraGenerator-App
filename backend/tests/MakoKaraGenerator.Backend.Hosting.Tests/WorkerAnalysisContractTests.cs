using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Backend.Hosting;
using MakoKaraGenerator.Core.Persistence;
using MakoKaraGenerator.Core.Projects;

namespace MakoKaraGenerator.Backend.Hosting.Tests;

public sealed class WorkerAnalysisContractTests
{
    [Fact]
    public void 旧请求保持逐字节兼容且能力探测不能开启频谱()
    {
        var meta = new WorkerAnalysisMetadata(WorkerAnalysisContract.Profile, new(HostingTestPlatformHelpers.CrossPlatformRootedPath("/owned/input.wav"), 44, new('a', 64)), HostingTestPlatformHelpers.ContractFfmpegPath, HostingTestPlatformHelpers.ContractFfprobePath);
        Guid task = Guid.NewGuid();
        byte[] legacy = WorkerAnalysisContract.EncodeInput(task, meta);
        byte[] enhanced = WorkerAnalysisContract.EncodeInput(task, meta, capabilities: false, withSpectrum: true);
        Assert.Equal(1, legacy[4]);
        Assert.False(WorkerAnalysisContract.DecodeInput(legacy).WithSpectrum);
        Assert.True(WorkerAnalysisContract.DecodeInput(enhanced).WithSpectrum);
        Assert.Equal(legacy[5..], enhanced[5..]);
        Assert.Throws<WorkerProtocolException>(() => WorkerAnalysisContract.EncodeInput(task, meta with { Audio = null }, true, true));
    }

    [Fact]
    public async Task 频谱块按固定二进制编码传输且摘要覆盖起始跳号与全部浮点值()
    {
        var request = SpectrumRequest();
        float[] row = new float[WorkerSpectrumBlock.RowValues];
        row[^1] = -.125f;
        var block = WorkerSpectrumBlock.Create(request, 0, [row]);
        using var wire = new MemoryStream();
        await WorkerProtocol.WriteAsync(wire, block);
        Assert.True(wire.GetBuffer().AsSpan(4, 4).SequenceEqual("KAS2"u8));
        wire.Position = 0;
        var read = Assert.IsType<WorkerMessage>(await WorkerProtocol.ReadAsync(wire));
        WorkerAnalysisContract.ValidateCorrelation(request, read);
        Assert.Equal(1, WorkerSpectrumBlock.Consume(read, 0, values => Assert.Equal(row, values), CancellationToken.None));
        Assert.Throws<WorkerProtocolException>(() => WorkerSpectrumBlock.Consume(read, 16, _ => { }, CancellationToken.None));
        wire.GetBuffer()[(int)wire.Length - 1] ^= 1;
        wire.Position = 0;
        await Assert.ThrowsAsync<WorkerProtocolException>(async () => await WorkerProtocol.ReadAsync(wire));
    }

    [Fact]
    public void 非法频谱值与行数或越界跳号在交付前拒绝()
    {
        var request = SpectrumRequest();
        float[] valid = new float[WorkerSpectrumBlock.RowValues];
        Assert.Throws<WorkerProtocolException>(() => WorkerSpectrumBlock.Create(request, 0, []));
        Assert.Throws<WorkerProtocolException>(() => WorkerSpectrumBlock.Create(request, 0, [new float[1]]));
        Assert.Throws<WorkerProtocolException>(() => WorkerSpectrumBlock.Create(request, 0,
            Enumerable.Repeat(valid, WorkerSpectrumBlock.RowsPerBlock + 1).ToArray()));
        Assert.Throws<WorkerProtocolException>(() => WorkerSpectrumBlock.Create(request, 44992, Enumerable.Repeat(valid, 9).ToArray()));
        Assert.Throws<WorkerProtocolException>(() => WorkerSpectrumBlock.Create(request, 1, [valid]));
        var block = WorkerSpectrumBlock.Create(request, 0, [valid]);
        int delivered = 0;
        foreach (float value in new[] { float.NaN, -1, float.PositiveInfinity })
        {
            System.Buffers.Binary.BinaryPrimitives.WriteSingleLittleEndian(block.Payload.AsSpan(sizeof(int)), value);
            Assert.Throws<WorkerProtocolException>(() => WorkerSpectrumBlock.Consume(block, 0, _ => delivered++, CancellationToken.None));
            valid[0] = value;
            Assert.Throws<WorkerProtocolException>(() => WorkerSpectrumBlock.Create(request, 0, [valid]));
        }
        Assert.Equal(0, delivered);
    }

    private static WorkerMessage SpectrumRequest() => new(WorkerAnalysisContract.RequestKind,
        Guid.NewGuid().ToString("N"), new('a', 64), taskId: Guid.NewGuid().ToString("N"), sourceSha256: new('b', 64));

    [Theory]
    [InlineData("header")] [InlineData("version")] [InlineData("reserved")] [InlineData("task")] [InlineData("length")]
    public void 分析封包畸形身份预算和inputSHA拒绝(string mode)
    {
        var meta = new WorkerAnalysisMetadata(WorkerAnalysisContract.Profile, new(HostingTestPlatformHelpers.CrossPlatformRootedPath("/owned/input.wav"), 44, new('a', 64)), HostingTestPlatformHelpers.ContractFfmpegPath, HostingTestPlatformHelpers.ContractFfprobePath);
        byte[] bytes = WorkerAnalysisContract.EncodeInput(Guid.NewGuid(), meta); string sha = WorkerProtocol.ComputeSha256(bytes);
        switch (mode) { case "header": bytes[0] = 0; break; case "version": bytes[4] = 9; break; case "reserved": bytes[31] = 1; break;
            case "task": bytes.AsSpan(8, 16).Clear(); break; case "length": bytes.AsSpan(24, 4).Fill(255); break; }
        Assert.Throws<WorkerProtocolException>(() => WorkerAnalysisContract.DecodeInput(bytes));
        Assert.Throws<WorkerProtocolException>(() => WorkerProtocol.Validate(new(WorkerAnalysisContract.RequestKind, "task", sha, bytes)));
    }
    [Fact]
    public void profile授权路径及重复字段不能被静默忽略()
    {
        var meta = new WorkerAnalysisMetadata(WorkerAnalysisContract.Profile, new("relative.wav", 44, new('a', 64)), HostingTestPlatformHelpers.ContractFfmpegPath, HostingTestPlatformHelpers.ContractFfprobePath);
        Assert.Throws<WorkerProtocolException>(() => WorkerAnalysisContract.EncodeInput(Guid.NewGuid(), meta));
        Assert.Throws<WorkerProtocolException>(() => WorkerAnalysisContract.DecodeJson<WorkerAnalysisCapabilitiesDto>(
            "{\"guardAvailable\":true,\"guardAvailable\":false,\"toolStartupVerified\":true}"u8, 4096));
        Assert.Throws<WorkerProtocolException>(() => WorkerAnalysisContract.EncodeInput(Guid.NewGuid(), meta with { Audio = null }));
    }
    [Fact]
    public void 完整点预算保守ASCII上界小于既有payload上限且短尾只在prepared向上取整()
    {
        var data = new AudioAnalysisRevision(new('a', 64), new('b', 64), WorkerAnalysisContract.MaximumSamples,
            Enumerable.Range(0, WorkerAnalysisContract.MaximumPoints).Select(index =>
                new AudioAnalysisPoint((long)index * 20000, 2.2250738585072014E-308, .9999999999999999, .12345678901234567, .9999999999999999)));
        byte[] bytes = AudioAnalysisJson.Encode(data);
        Assert.True(bytes.Length < WorkerProtocol.MaxPayloadBytes);
        Assert.Equal(45000, AnalysisResultCodec.Decode(bytes, new('a', 64)).Points.Length);
        var decoding = new WorkerMessage(WorkerAnalysisContract.ProgressKind, "task", progressSequence: 1,
            analysisProgress: new("decoding", "48625", TimeUs: "1013020"));
        Assert.Equal(2, WorkerAnalysisContract.ValidateProgress(decoding, 0, 0, -1));
        var prepared = decoding with { ProgressSequence = 2, AnalysisProgress = new("prepared", "48625", "48625", "1013021") };
        Assert.Equal(4, WorkerAnalysisContract.ValidateProgress(prepared, 1, 48625, 2));
        Assert.Throws<WorkerProtocolException>(() => WorkerAnalysisContract.ValidateProgress(prepared with
            { AnalysisProgress = prepared.AnalysisProgress! with { TimeUs = "1013020" } }, 1, 48625, 2));
    }
}
