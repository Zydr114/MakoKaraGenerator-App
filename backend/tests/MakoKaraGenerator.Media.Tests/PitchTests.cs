using System.Numerics;
using MathNet.Numerics.IntegralTransforms;
using System.Runtime.InteropServices;

namespace MakoKaraGenerator.Media.Tests;

public sealed class PitchTests
{
    [Theory]
    [InlineData(-3, false)]
    [InlineData(3, true)]
    public async Task FfmpegFallbackShiftsStereoWithoutChangingLength(int semitones, bool vocal)
    {
        var tools = new AudioExportTools(TestMediaToolPaths.Ffmpeg, TestMediaToolPaths.Ffprobe);
        if (!await tools.HasRubberBandAsync(CancellationToken.None)) return;
        await VerifyShiftAsync((source, target) =>
            tools.PitchWithFfmpegAsync(source, target, semitones, vocal, CancellationToken.None), semitones);
    }

    private static async Task VerifyShiftAsync(Func<string, string, Task> shift, int semitones)
    {
        var directory = Directory.CreateTempSubdirectory();
        try
        {
            string source = Path.Combine(directory.FullName, "source.pcm");
            string target = Path.Combine(directory.FullName, "shifted.pcm");
            const int rate = 44100;
            float[] input = new float[rate * 2];
            for (int i = 0; i < rate; i++)
                input[2 * i] = input[2 * i + 1] = (float)Math.Sin(2 * Math.PI * 440 * i / rate);
            File.WriteAllBytes(source, MemoryMarshal.AsBytes(input.AsSpan()));
            await shift(source, target);
            var output = MemoryMarshal.Cast<byte, float>(File.ReadAllBytes(target)).ToArray();
            Assert.Equal(input.Length, output.Length);
            var spectrum = new Complex[65536];
            for (int i = 0; i < rate; i++)
            {
                Assert.True(float.IsFinite(output[2 * i]));
                Assert.True(Math.Abs(output[2 * i] - output[2 * i + 1]) < 0.001);
                double hann = 0.5 - 0.5 * Math.Cos(2 * Math.PI * i / rate);
                spectrum[i] = output[2 * i] * hann;
            }
            Fourier.Forward(spectrum);
            int peak = Enumerable.Range(0, spectrum.Length / 2).MaxBy(i => spectrum[i].Magnitude);
            double expected = 440 * Math.Pow(2, semitones / 12d);
            Assert.InRange(peak * (double)rate / spectrum.Length, expected - 4, expected + 4);
        }
        finally { directory.Delete(true); }
    }
}
