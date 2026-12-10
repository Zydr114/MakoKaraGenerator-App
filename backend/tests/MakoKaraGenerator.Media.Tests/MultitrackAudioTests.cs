using System.Runtime.InteropServices;
using MakoKaraGenerator.Media;
using Xunit;

namespace MakoKaraGenerator.Media.Tests;

public sealed class MultitrackAudioTests
{
    [Theory]
    [InlineData(5120)]
    [InlineData(6144)]
    [InlineData(7680)]
    public void CenteredHannStftRoundTripsStereoWithoutSeams(int nfft)
    {
        var model = new MdxModelDefinition("test", "Test", new string('a', 64), nfft, nfft / 2 + 1, 64, 1, "Vocals", "stage1");
        var stft = new MdxSpectrogram(model);
        float[] source = new float[stft.SampleCount * 2];
        for (int i = 0; i < stft.SampleCount; i++)
        {
            source[i * 2] = (float)(Math.Sin(i * 0.17) * 0.7);
            source[i * 2 + 1] = (float)(Math.Cos(i * 0.31) * 0.4);
        }
        float[] restored = stft.Inverse(stft.Forward(source, CancellationToken.None, removeLowBins: false), CancellationToken.None);
        Assert.Equal(source.Length, restored.Length);
        for (int i = 0; i < source.Length; i++) Assert.InRange(Math.Abs(source[i] - restored[i]), 0, 0.000002);
    }

    [Fact]
    public void MixAppliesOneGainAndPreservesStereoAndCancellation()
    {
        string root = Path.Combine(Path.GetTempPath(), "mako-audio-test-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(root);
        try
        {
            string source = Path.Combine(root, "input.pcm");
            float[] samples = [0.8f, -0.4f, 0.2f, -0.1f];
            File.WriteAllBytes(source, MemoryMarshal.AsBytes(samples.AsSpan()).ToArray());
            string target = Path.Combine(root, "output.pcm");
            double gain = AudioExportTools.Mix([(source, 2)], target, CancellationToken.None);
            float[] actual = MemoryMarshal.Cast<byte, float>(File.ReadAllBytes(target)).ToArray();
            Assert.InRange(gain, 0.55, 0.56);
            Assert.InRange(actual[0], 0.89124f, 0.89126f);
            Assert.Equal(actual[0] / -2, actual[1]);
            Assert.Equal(actual[0] / 4, actual[2]);
            using var cancellation = new CancellationTokenSource();
            cancellation.Cancel();
            Assert.Throws<OperationCanceledException>(() => AudioExportTools.Mix([(source, 1)], Path.Combine(root, "cancel.pcm"), cancellation.Token));
        }
        finally { Directory.Delete(root, recursive: true); }
    }
}
