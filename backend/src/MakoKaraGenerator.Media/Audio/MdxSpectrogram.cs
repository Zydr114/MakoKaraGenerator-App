using System.Numerics;
using MathNet.Numerics.IntegralTransforms;

namespace MakoKaraGenerator.Media;

/// <summary>UVR-compatible centered stereo STFT with periodic Hann windows.</summary>
internal sealed class MdxSpectrogram(MdxModelDefinition model)
{
    internal const int Hop = 1024;
    internal int SampleCount { get; } = Hop * (model.DimT - 1);
    private readonly double[] _window = Enumerable.Range(0, model.Nfft)
        .Select(i => 0.5 - 0.5 * Math.Cos(2 * Math.PI * i / model.Nfft)).ToArray();

    internal float[] Forward(float[] interleaved, CancellationToken token, bool removeLowBins = true)
    {
        float[] spectrum = new float[4 * model.DimF * model.DimT];
        Complex[] buffer = new Complex[model.Nfft];
        for (int channel = 0; channel < 2; channel++)
        for (int frame = 0; frame < model.DimT; frame++)
        {
            token.ThrowIfCancellationRequested();
            int start = frame * Hop - model.Nfft / 2;
            for (int n = 0; n < buffer.Length; n++)
            {
                int sample = start + n;
                if (sample < 0) sample = -sample;
                if (sample >= SampleCount) sample = 2 * SampleCount - 2 - sample;
                buffer[n] = interleaved[sample * 2 + channel] * _window[n];
            }
            Fourier.Forward(buffer, FourierOptions.AsymmetricScaling);
            for (int bin = removeLowBins ? 3 : 0; bin < model.DimF; bin++)
            {
                spectrum[((channel * 2) * model.DimF + bin) * model.DimT + frame] = (float)buffer[bin].Real;
                spectrum[((channel * 2 + 1) * model.DimF + bin) * model.DimT + frame] = (float)buffer[bin].Imaginary;
            }
        }
        return spectrum;
    }

    internal float[] Inverse(ReadOnlySpan<float> spectrum, CancellationToken token)
    {
        float[] result = new float[SampleCount * 2];
        double[] weights = new double[SampleCount];
        Complex[] buffer = new Complex[model.Nfft];
        for (int channel = 0; channel < 2; channel++)
        for (int frame = 0; frame < model.DimT; frame++)
        {
            token.ThrowIfCancellationRequested();
            Array.Clear(buffer);
            for (int bin = 0; bin < model.DimF; bin++)
            {
                buffer[bin] = new(spectrum[((channel * 2) * model.DimF + bin) * model.DimT + frame],
                    spectrum[((channel * 2 + 1) * model.DimF + bin) * model.DimT + frame]);
                if (bin > 0 && bin < model.Nfft / 2) buffer[model.Nfft - bin] = Complex.Conjugate(buffer[bin]);
            }
            Fourier.Inverse(buffer, FourierOptions.AsymmetricScaling);
            int start = frame * Hop - model.Nfft / 2;
            for (int n = 0; n < buffer.Length; n++)
            {
                int sample = start + n;
                if (sample < 0 || sample >= SampleCount) continue;
                result[sample * 2 + channel] += (float)(buffer[n].Real * _window[n]);
                if (channel == 0) weights[sample] += _window[n] * _window[n];
            }
        }
        for (int sample = 0; sample < SampleCount; sample++)
        {
            result[sample * 2] /= (float)weights[sample];
            result[sample * 2 + 1] /= (float)weights[sample];
        }
        return result;
    }
}
