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
    private readonly FftPlan _fft = new(model.Nfft);

    internal float[] Forward(float[] interleaved, CancellationToken token, bool removeLowBins = true)
    {
        int plane = model.DimF * model.DimT;
        float[] spectrum = new float[4 * plane];
        Parallel.For(0, model.DimT, new ParallelOptions { CancellationToken = token },
            () => new Complex[model.Nfft], (frame, _, buffer) =>
        {
            int start = frame * Hop - model.Nfft / 2;
            for (int n = 0; n < buffer.Length; n++)
            {
                int sample = start + n;
                if (sample < 0) sample = -sample;
                if (sample >= SampleCount) sample = 2 * SampleCount - 2 - sample;
                buffer[_fft.Order[n]] = new(interleaved[sample * 2] * _window[n],
                    interleaved[sample * 2 + 1] * _window[n]);
            }
            _fft.Forward(buffer);
            // FFT(L + iR) and its conjugate mirror recover the two real-input spectra.
            for (int bin = removeLowBins ? 3 : 0; bin < model.DimF; bin++)
            {
                Complex positive = buffer[bin];
                Complex negative = buffer[bin == 0 ? 0 : buffer.Length - bin];
                int index = bin * model.DimT + frame;
                spectrum[index] = (float)((positive.Real + negative.Real) * 0.5);
                spectrum[index + plane] = (float)((positive.Imaginary - negative.Imaginary) * 0.5);
                spectrum[index + 2 * plane] = (float)((positive.Imaginary + negative.Imaginary) * 0.5);
                spectrum[index + 3 * plane] = (float)((negative.Real - positive.Real) * 0.5);
            }
            return buffer;
        }, _ => { });
        return spectrum;
    }

    internal float[] Inverse(ReadOnlySpan<float> spectrum, CancellationToken token)
    {
        float[] result = new float[SampleCount * 2];
        double[] weights = new double[SampleCount];
        int plane = model.DimF * model.DimT;
        int lanes = Math.Min(Environment.ProcessorCount, model.DimT);
        var buffers = Enumerable.Range(0, lanes).Select(_ => new Complex[model.Nfft]).ToArray();
        var options = new ParallelOptions { CancellationToken = token };
        for (int first = 0; first < model.DimT; first += lanes)
        {
            int count = Math.Min(lanes, model.DimT - first);
            for (int lane = 0; lane < count; lane++)
            {
                token.ThrowIfCancellationRequested();
                Complex[] buffer = buffers[lane];
                if (model.DimF <= model.Nfft / 2) Array.Clear(buffer);
                for (int bin = 0; bin < model.DimF; bin++)
                {
                    int index = bin * model.DimT + first + lane;
                    double left = spectrum[index], right = spectrum[index + 2 * plane];
                    if (bin == 0 || bin == model.Nfft / 2)
                    {
                        buffer[_fft.Order[bin]] = new(left, right);
                        continue;
                    }
                    double leftImag = spectrum[index + plane], rightImag = spectrum[index + 3 * plane];
                    // Reverse the frequency indices so the forward FFT computes the unscaled inverse.
                    buffer[_fft.Order[model.Nfft - bin]] = new(left - rightImag, right + leftImag);
                    buffer[_fft.Order[bin]] = new(left + rightImag, right - leftImag);
                }
            }
            Parallel.For(0, count, options, lane => _fft.Forward(buffers[lane]));
            // Fold in frame order to preserve the original float overlap-add rounding.
            for (int lane = 0; lane < count; lane++)
            {
                int start = (first + lane) * Hop - model.Nfft / 2;
                Complex[] buffer = buffers[lane];
                for (int n = Math.Max(0, -start); n < Math.Min(buffer.Length, SampleCount - start); n++)
                {
                    int sample = start + n;
                    double scale = _window[n] / model.Nfft;
                    result[sample * 2] += (float)(buffer[n].Real * scale);
                    result[sample * 2 + 1] += (float)(buffer[n].Imaginary * scale);
                    weights[sample] += _window[n] * _window[n];
                }
            }
        }
        for (int sample = 0; sample < SampleCount; sample++)
        {
            result[sample * 2] /= (float)weights[sample];
            result[sample * 2 + 1] /= (float)weights[sample];
        }
        return result;
    }

    // Iterative decimation in time. The STFT writes directly into digit-reversed order.
    private sealed class FftPlan
    {
        internal int[] Order { get; }
        private readonly int[] _radices;
        private readonly Complex[] _roots;

        internal FftPlan(int length)
        {
            var radices = new List<int>();
            int remaining = length;
            foreach (int radix in new[] { 5, 3, 2 })
            {
                while (remaining % radix == 0)
                {
                    radices.Add(radix);
                    remaining /= radix;
                }
            }
            Order = Enumerable.Range(0, length).ToArray();
            _radices = remaining == 1 ? radices.ToArray() : [];
            _roots = _radices.Length == 0 ? [] : Enumerable.Range(0, length)
                .Select(i => Complex.FromPolarCoordinates(1, -2 * Math.PI * i / length)).ToArray();
            for (int dest = 0; dest < length && _radices.Length > 0; dest++)
            {
                int digits = dest, source = 0;
                foreach (int radix in _radices)
                {
                    source = source * radix + digits % radix;
                    digits /= radix;
                }
                Order[source] = dest;
            }
        }

        internal void Forward(Complex[] buffer)
        {
            if (_radices.Length == 0)
            {
                Fourier.Forward(buffer, FourierOptions.AsymmetricScaling);
                return;
            }
            Span<Complex> terms = stackalloc Complex[5];
            int width = 1;
            foreach (int radix in _radices)
            {
                int block = width * radix;
                int stride = buffer.Length / block;
                for (int start = 0; start < buffer.Length; start += block)
                for (int k = 0; k < width; k++)
                {
                    int index = start + k;
                    if (radix == 2)
                    {
                        Complex a = buffer[index];
                        Complex b = buffer[index + width] * _roots[k * stride];
                        buffer[index] = a + b;
                        buffer[index + width] = a - b;
                        continue;
                    }
                    terms[0] = buffer[index];
                    for (int j = 1; j < radix; j++)
                        terms[j] = buffer[index + j * width] * _roots[j * k * stride];
                    for (int i = 0; i < radix; i++)
                    {
                        Complex sum = terms[0];
                        for (int j = 1; j < radix; j++)
                            sum += terms[j] * _roots[(i * j % radix) * (buffer.Length / radix)];
                        buffer[index + i * width] = sum;
                    }
                }
                width = block;
            }
        }
    }
}
