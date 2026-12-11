using System.Diagnostics;
using System.Runtime.CompilerServices;
using System.Runtime.InteropServices;
using Microsoft.ML.OnnxRuntime;
#if MAKO_ORT_WEBGPU
using Microsoft.ML.OnnxRuntime.EP.WebGpu;
#endif
using Microsoft.ML.OnnxRuntime.Tensors;

namespace MakoKaraGenerator.Media;

/// <summary>Reports the progress of an MDX separation.</summary>
/// <param name="Fraction">The fraction completed, from 0 to 1.</param>
/// <param name="Device">The device used for inference.</param>
/// <param name="EtaSeconds">The estimated time remaining in seconds, or <see langword="null"/> if unavailable.</param>
public readonly record struct MdxSeparationProgress(double Fraction, string Device, double? EtaSeconds);

/// <summary>Bounded-memory MDX-Net inference on 44.1 kHz stereo float PCM files.</summary>
public static class MdxSeparator
{
    private static readonly int IntraOpThreadCount = Math.Clamp(Environment.ProcessorCount / 2, 1, 8);
#if MAKO_ORT_WEBGPU
    private static readonly Lock _webGpuRegistrationLock = new();
    private static bool _webGpuRegistered;
#endif

    /// <summary>Separate the primary stem and its exact mixture residual using weighted overlap-add.</summary>
    [OverloadResolutionPriority(1)] // Preserve existing calls that pass null or an ambiguous lambda.
    public static void Separate(string mixturePath, string modelPath, MdxModelDefinition model,
        string primaryPath, string residualPath, Action<double>? progress, Action<string>? log, CancellationToken token)
        => Separate(mixturePath, modelPath, model, primaryPath, residualPath,
            progress is null ? null : (MdxSeparationProgress update) => progress(update.Fraction), log, token);

    /// <summary>Separate the stems and report the inference device and estimated time remaining.</summary>
    public static void Separate(string mixturePath, string modelPath, MdxModelDefinition model,
        string primaryPath, string residualPath, Action<MdxSeparationProgress>? progress, Action<string>? log, CancellationToken token)
    {
        model.Validate();
        var (inferenceSession, device) = CreateSession(modelPath, log);
        using var session = inferenceSession;
        progress?.Invoke(new(0, device, null));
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
        double[] window = Enumerable.Range(0, size)
            .Select(sample => 0.5 - 0.5 * Math.Cos(2 * Math.PI * sample / (size - 1))).ToArray();
        float[] chunk = new float[size * 2];
        float[] original = new float[step * 2];
        float[] output = new float[step * 2];
        float[] difference = new float[step * 2];
        using RunOptions run = new();
        using var cancellation = token.Register(() => run.Terminate = true);
        var sw = Stopwatch.StartNew();
        long start = -model.Nfft / 2;
        float[] spectrum = PrepareChunk(start);
        float[]? previous = null;
        for (; start < total; start += step)
        {
            token.ThrowIfCancellationRequested();
            float[] current = spectrum;
            Task<float[]> inference = Task.Run(() => Infer(current), token);
            try
            {
                if (previous is not null) WriteChunk(start - step, previous);
                if (start + step < total) spectrum = PrepareChunk(start + step);
            }
            finally
            {
                // Join before reusing or disposing the session, including on CPU or I/O failure.
                previous = inference.GetAwaiter().GetResult();
            }
        }
        WriteChunk(start - step, previous!);

        float[] PrepareChunk(long position)
        {
            token.ThrowIfCancellationRequested();
            ReadSamples(mixture, position, chunk);
            return stft.Forward(chunk, token);
        }

        float[] Infer(float[] data)
        {
            int[] shape = [1, 4, model.DimF, model.DimT];
            try
            {
                using var result = session.Run([NamedOnnxValue.CreateFromTensor(input.Key,
                    new DenseTensor<float>(data, shape))], session.OutputNames, run);
                token.ThrowIfCancellationRequested();
                var tensor = result[0].AsTensor<float>();
                if (!tensor.Dimensions.SequenceEqual(shape)) throw new IOException("MDX-Net 输出 tensor 无效。");
                return tensor.ToArray();
            }
            catch (OnnxRuntimeException) when (token.IsCancellationRequested)
            {
                throw new OperationCanceledException(token);
            }
        }

        void WriteChunk(long start, float[] prediction)
        {
            token.ThrowIfCancellationRequested();
            float[] samples = stft.Inverse(prediction, token);
            for (int sample = 0; sample < size; sample++)
            {
                double weight = window[sample];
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
            double fraction = Math.Clamp((double)(start + step) / total, 0, 1);
            progress?.Invoke(new(fraction, device, EstimateEtaSeconds(fraction, sw.Elapsed.TotalSeconds)));
        }
    }

    internal static double? EstimateEtaSeconds(double fraction, double elapsedSeconds)
        => fraction is >= 0.02 and < 1.0 ? Math.Max(0, elapsedSeconds * (1 - fraction) / fraction) : null;

    internal static string FormatWebGpuDevice(uint vendorId, uint deviceId, OrtHardwareDeviceType type)
    {
        string device = vendorId switch
        {
            0x1002 => $"AMD {type}",
            0x10DE => $"NVIDIA {type}",
            0x8086 => $"Intel {type}",
            _ => type.ToString(),
        };
        return vendorId != 0 || deviceId != 0
            ? $"WebGPU · {device} (0x{vendorId:X4}:0x{deviceId:X4})"
            : $"WebGPU · {device}";
    }

    private static (InferenceSession Session, string Device) CreateSession(string path, Action<string>? log)
    {
        try
        {
            if (OperatingSystem.IsWindows() || OperatingSystem.IsMacOS())
            {
                using var gpu = Options();
                bool isWindows = OperatingSystem.IsWindows();
                if (isWindows)
                {
                    gpu.EnableMemoryPattern = false;
                    gpu.ExecutionMode = ExecutionMode.ORT_SEQUENTIAL;
                    gpu.AppendExecutionProvider_DML(0);
                }
                else gpu.AppendExecutionProvider_CoreML(CoreMLFlags.COREML_FLAG_USE_NONE);
                var session = new InferenceSession(path, gpu);
                log?.Invoke(isWindows ? "MDX_PROVIDER DirectML" : "MDX_PROVIDER CoreML");
                return (session, isWindows ? "DirectML · GPU #0" : "CoreML");
            }
#if MAKO_ORT_WEBGPU
            if (OperatingSystem.IsLinux())
            {
                var env = OrtEnv.Instance();
                lock (_webGpuRegistrationLock)
                {
                    if (!_webGpuRegistered)
                    {
                        env.RegisterExecutionProviderLibrary("webgpu_ep", WebGpuEp.GetLibraryPath());
                        _webGpuRegistered = true;
                    }
                }
                string epName = WebGpuEp.GetEpName();
                var device = env.GetEpDevices()
                    .Where(candidate => candidate.EpName == epName)
                    .OrderByDescending(candidate => candidate.HardwareDevice?.Type == OrtHardwareDeviceType.GPU)
                    .FirstOrDefault() ?? throw new InvalidOperationException("No WebGPU device found.");
                var hardware = device.HardwareDevice;
                string name = hardware is null ? "WebGPU" : FormatWebGpuDevice(hardware.VendorId, hardware.DeviceId, hardware.Type);
                using var sessionOptions = Options();
                sessionOptions.AppendExecutionProvider(env, [device], new Dictionary<string, string>());
                var session = new InferenceSession(path, sessionOptions);
                log?.Invoke("MDX_PROVIDER WebGPU");
                return (session, name);
            }
#endif
        }
        catch (Exception error)
        { log?.Invoke($"MDX_PROVIDER_FALLBACK CPU reason={error.GetType().Name}"); }
        using var cpu = Options();
        log?.Invoke("MDX_PROVIDER CPU");
        return (new InferenceSession(path, cpu), $"CPU ({IntraOpThreadCount} 线程)");
    }

    private static SessionOptions Options() => new()
    {
        IntraOpNumThreads = IntraOpThreadCount,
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
