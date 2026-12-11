using System.Numerics;
using System.Runtime.InteropServices;
using MakoKaraGenerator.Media;
using MathNet.Numerics.IntegralTransforms;
using Microsoft.ML.OnnxRuntime;
using Xunit;

namespace MakoKaraGenerator.Media.Tests;

public sealed class MultitrackAudioTests
{
    [Theory]
    [InlineData(0x1002u, 0x150Eu, OrtHardwareDeviceType.GPU, "WebGPU · AMD GPU (0x1002:0x150E)")]
    [InlineData(0x10DEu, 0x0001u, OrtHardwareDeviceType.GPU, "WebGPU · NVIDIA GPU (0x10DE:0x0001)")]
    [InlineData(0x8086u, 0x0002u, OrtHardwareDeviceType.GPU, "WebGPU · Intel GPU (0x8086:0x0002)")]
    [InlineData(0x1234u, 0x0003u, OrtHardwareDeviceType.GPU, "WebGPU · GPU (0x1234:0x0003)")]
    [InlineData(0u, 0u, OrtHardwareDeviceType.CPU, "WebGPU · CPU")]
    public void WebGpuDeviceNameUsesKnownVendorsAndHardwareIds(uint vendorId, uint deviceId, OrtHardwareDeviceType type, string expected)
        => Assert.Equal(expected, MdxSeparator.FormatWebGpuDevice(vendorId, deviceId, type));

    [Theory]
    [InlineData(0.0, 2.0, null)]
    [InlineData(0.019, 2.0, null)]
    [InlineData(0.02, 2.0, 98.0)]
    [InlineData(0.25, 2.0, 6.0)]
    [InlineData(1.0, 2.0, null)]
    public void EstimatesEtaFromElapsedTimeAndCompletedFraction(double fraction, double elapsedSeconds, double? expected)
        => Assert.Equal(expected, MdxSeparator.EstimateEtaSeconds(fraction, elapsedSeconds));

    [Theory]
    [InlineData(2054)]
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

    [Theory]
    [InlineData(1024)]
    [InlineData(2054)]
    [InlineData(5120)]
    [InlineData(6144)]
    [InlineData(7680)]
    [InlineData(16384)]
    public void ForwardMatchesIndependentMathNetTransforms(int nfft)
    {
        var model = new MdxModelDefinition("test", "Test", new string('a', 64), nfft, nfft / 2 + 1, 16, 1, "Vocals", "stage1");
        var stft = new MdxSpectrogram(model);
        var random = new Random(41);
        float[] source = Enumerable.Range(0, stft.SampleCount * 2).Select(_ => random.NextSingle() - 0.5f).ToArray();
        float[] spectrum = stft.Forward(source, CancellationToken.None);
        foreach (int frame in new[] { 0, model.DimT / 2, model.DimT - 1 })
        for (int channel = 0; channel < 2; channel++)
        {
            var reference = new Complex[nfft];
            for (int n = 0; n < nfft; n++)
            {
                int sample = Math.Abs(frame * MdxSpectrogram.Hop - nfft / 2 + n);
                if (sample >= stft.SampleCount) sample = 2 * stft.SampleCount - 2 - sample;
                reference[n] = source[sample * 2 + channel] * (0.5 - 0.5 * Math.Cos(2 * Math.PI * n / nfft));
            }
            Fourier.Forward(reference, FourierOptions.AsymmetricScaling);
            for (int bin = 0; bin < model.DimF; bin++)
            {
                int index = (2 * channel * model.DimF + bin) * model.DimT + frame;
                Complex expected = bin < 3 ? Complex.Zero : reference[bin];
                Assert.InRange(Math.Abs(spectrum[index] - (float)expected.Real), 0, 2e-6f);
                Assert.InRange(Math.Abs(spectrum[index + model.DimF * model.DimT] - (float)expected.Imaginary), 0, 2e-6f);
            }
        }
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
