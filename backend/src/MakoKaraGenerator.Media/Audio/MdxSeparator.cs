using System.Runtime.InteropServices;
using Microsoft.ML.OnnxRuntime;
using Microsoft.ML.OnnxRuntime.Tensors;

namespace MakoKaraGenerator.Media;

/// <summary>Bounded-memory MDX-Net inference on 44.1 kHz stereo float PCM files.</summary>
public static class MdxSeparator
{
    /// <summary>Separate the primary stem and its exact mixture residual using weighted overlap-add.</summary>
    public static void Separate(string mixturePath, string modelPath, MdxModelDefinition model,
        string primaryPath, string residualPath, Action<double>? progress, Action<string>? log, CancellationToken token)
    {
        model.Validate();
        using InferenceSession session = CreateSession(modelPath, log);
        var input = session.InputMetadata.Single();
        var dimensions = input.Value.Dimensions;
        if (input.Value.ElementType != typeof(float) || dimensions.Length != 4 || dimensions[0] is not (1 or -1)
            || dimensions[1] != 4 || dimensions[2] != model.DimF || dimensions[3] != model.DimT)
            throw new IOException("模型 tensor 与 MDX-Net 元数据不匹配。");
        using FileStream mixture = File.OpenRead(mixturePath);
        if (mixture.Length == 0 || mixture.Length % 8 != 0) throw new IOException("分离来源 PCM 无效。");
        long total = mixture.Length / 8;
        using FileStream primary = new(primaryPath, FileMode.CreateNew, FileAccess.Write);
        using FileStream residual = new(residualPath, FileMode.CreateNew, FileAccess.Write);
        var stft = new MdxSpectrogram(model);
        int size = stft.SampleCount;
        int step = size / 2;
        float[] accumulation = new float[size * 2];
        double[] weights = new double[size];
        float[] chunk = new float[size * 2];
        float[] original = new float[step * 2];
        float[] output = new float[step * 2];
        float[] difference = new float[step * 2];
        using RunOptions run = new();
        using var cancellation = token.Register(() => run.Terminate = true);
        for (long start = -model.Nfft / 2; start < total; start += step)
        {
            token.ThrowIfCancellationRequested();
            ReadSamples(mixture, start, chunk);
            float[] spectrum = stft.Forward(chunk, token);
            using var result = session.Run([NamedOnnxValue.CreateFromTensor(input.Key,
                new DenseTensor<float>(spectrum, [1, 4, model.DimF, model.DimT]))], session.OutputNames, run);
            var tensor = result[0].AsTensor<float>();
            if (!tensor.Dimensions.SequenceEqual(new[] { 1, 4, model.DimF, model.DimT }))
                throw new IOException("MDX-Net 输出 tensor 无效。");
            float[] samples = stft.Inverse(tensor.ToArray(), token);
            for (int sample = 0; sample < size; sample++)
            {
                double weight = 0.5 - 0.5 * Math.Cos(2 * Math.PI * sample / (size - 1));
                weights[sample] += weight;
                accumulation[sample * 2] += (float)(samples[sample * 2] * weight * model.Compensation);
                accumulation[sample * 2 + 1] += (float)(samples[sample * 2 + 1] * weight * model.Compensation);
            }
            ReadSamples(mixture, start, original);
            int first = checked((int)Math.Max(0, -start));
            int last = (int)Math.Min(step, total - start);
            for (int sample = first; sample < last; sample++)
            for (int channel = 0; channel < 2; channel++)
            {
                int index = sample * 2 + channel;
                float value = accumulation[index] / (float)weights[sample];
                if (!float.IsFinite(value)) throw new IOException("MDX-Net 产生了非有限采样。");
                output[index] = value;
                difference[index] = original[index] - value;
            }
            primary.Write(MemoryMarshal.AsBytes(output.AsSpan(first * 2, (last - first) * 2)));
            residual.Write(MemoryMarshal.AsBytes(difference.AsSpan(first * 2, (last - first) * 2)));
            Array.Copy(accumulation, step * 2, accumulation, 0, (size - step) * 2);
            Array.Clear(accumulation, (size - step) * 2, step * 2);
            Array.Copy(weights, step, weights, 0, size - step);
            Array.Clear(weights, size - step, step);
            progress?.Invoke(Math.Clamp((double)(start + step) / total, 0, 1));
        }
    }

    private static InferenceSession CreateSession(string path, Action<string>? log)
    {
        if (OperatingSystem.IsWindows() || OperatingSystem.IsMacOS())
        {
            try
            {
                using var gpu = Options();
                if (OperatingSystem.IsWindows())
                {
                    gpu.EnableMemoryPattern = false;
                    gpu.ExecutionMode = ExecutionMode.ORT_SEQUENTIAL;
                    gpu.AppendExecutionProvider_DML(0);
                }
                else gpu.AppendExecutionProvider("CoreML", new Dictionary<string, string>());
                var session = new InferenceSession(path, gpu);
                log?.Invoke(OperatingSystem.IsWindows() ? "MDX_PROVIDER DirectML" : "MDX_PROVIDER CoreML");
                return session;
            }
            catch (Exception error) when (error is OnnxRuntimeException or DllNotFoundException or EntryPointNotFoundException
                or BadImageFormatException or NotSupportedException or ArgumentException)
            { log?.Invoke($"MDX_PROVIDER_FALLBACK CPU reason={error.GetType().Name}"); }
        }
        using var cpu = Options();
        log?.Invoke("MDX_PROVIDER CPU");
        return new(path, cpu);
    }

    private static SessionOptions Options() => new()
    {
        IntraOpNumThreads = Math.Clamp(Environment.ProcessorCount / 2, 1, 8),
        InterOpNumThreads = 1,
        GraphOptimizationLevel = GraphOptimizationLevel.ORT_ENABLE_ALL,
    };

    private static void ReadSamples(FileStream source, long start, float[] target)
    {
        Array.Clear(target);
        int offset = checked((int)Math.Max(0, -start * 2));
        long position = Math.Max(0, start * 8);
        int count = (int)Math.Min((target.Length - offset) * 4L, Math.Max(0, source.Length - position));
        source.Position = position;
        source.ReadExactly(MemoryMarshal.AsBytes(target.AsSpan()).Slice(offset * 4, count));
    }
}
