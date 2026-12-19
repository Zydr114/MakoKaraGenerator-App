using System.Runtime.InteropServices;

namespace MakoKaraGenerator.Media;

/// <summary>One offline R3 stretcher per stream. Bind the optional C ABI only after verifying its exports.</summary>
internal sealed unsafe class RubberBandOffline : IDisposable
{
    // rubberband-c.h. Offline processing and shifted formants are the zero-valued defaults.
    private const int EngineFiner = 0x20000000, ChannelsTogether = 0x10000000,
        FormantPreserved = 0x01000000, ThreadingNever = 0x00010000;
    private const int Block = 4096;
    private readonly nint _library;
    private readonly nint _state;
    private readonly delegate* unmanaged[Cdecl]<nint, void> _delete;
    private readonly delegate* unmanaged[Cdecl]<nint, uint, void> _duration;
    private readonly delegate* unmanaged[Cdecl]<nint, float**, uint, int, void> _study, _process;
    private readonly delegate* unmanaged[Cdecl]<nint, int> _available;
    private readonly delegate* unmanaged[Cdecl]<nint, float**, uint, uint> _retrieve;
    private readonly bool _isR3;
    private bool _disposed;

    private RubberBandOffline(nint library, int semitones, bool vocal)
    {
        _library = library;
        nint Bind(string name) => NativeLibrary.GetExport(library, "rubberband_" + name);
        var create = (delegate* unmanaged[Cdecl]<uint, uint, int, double, double, nint>)Bind("new");
        var engine = (delegate* unmanaged[Cdecl]<nint, int>)Bind("get_engine_version");
        var setBlock = (delegate* unmanaged[Cdecl]<nint, uint, void>)Bind("set_max_process_size");
        _delete = (delegate* unmanaged[Cdecl]<nint, void>)Bind("delete");
        _duration = (delegate* unmanaged[Cdecl]<nint, uint, void>)Bind("set_expected_input_duration");
        _study = (delegate* unmanaged[Cdecl]<nint, float**, uint, int, void>)Bind("study");
        _process = (delegate* unmanaged[Cdecl]<nint, float**, uint, int, void>)Bind("process");
        _available = (delegate* unmanaged[Cdecl]<nint, int>)Bind("available");
        _retrieve = (delegate* unmanaged[Cdecl]<nint, float**, uint, uint>)Bind("retrieve");

        int options = EngineFiner | ChannelsTogether | ThreadingNever | (vocal ? FormantPreserved : 0);
        _state = create(44100, 2, options, 1, Math.Pow(2, semitones / 12d));
        _isR3 = _state != 0 && engine(_state) == 3;
        if (_isR3) setBlock(_state, Block);
    }

    internal static RubberBandOffline? TryCreate(string ffmpegPath, int semitones, bool vocal)
    {
        // Only load the Windows DLL alongside the resolved executable, never from the working directory.
        string[] candidates = OperatingSystem.IsWindows() && Path.IsPathFullyQualified(ffmpegPath)
            ? [Path.Combine(Path.GetDirectoryName(ffmpegPath)!, "rubberband.dll")]
            : OperatingSystem.IsLinux() ? ["librubberband.so.3", "librubberband.so.2", "librubberband.so"] : [];
        foreach (string name in candidates)
        {
            if (!NativeLibrary.TryLoad(name, out nint library)) continue;
            try
            {
                var processor = new RubberBandOffline(library, semitones, vocal);
                if (processor._isR3) return processor;
                processor.Dispose();
            }
            catch (EntryPointNotFoundException) { NativeLibrary.Free(library); }
        }
        return null;
    }

    internal void Shift(string source, string target, CancellationToken token)
    {
        ObjectDisposedException.ThrowIf(_disposed, this);
        token.ThrowIfCancellationRequested();
        using var input = File.OpenRead(source);
        long frames = input.Length / 8;
        if (frames is <= 0 or > uint.MaxValue || input.Length % 8 != 0)
            throw new IOException("变调来源 PCM 长度无效。");
        // Very short clips may not prime R3. Zero-extend only these clips and discard the extra tail.
        long padded = Math.Max(frames, Block);
        _duration(_state, (uint)padded);
        using var output = new FileStream(target, FileMode.CreateNew, FileAccess.Write);
        float[] interleaved = new float[Block * 2];
        float** channels = stackalloc float*[2];
        fixed (float* left = new float[Block], right = new float[Block])
        {
            channels[0] = left;
            channels[1] = right;
            for (int pass = 0; pass < 2; pass++)
            {
                input.Position = 0;
                for (long start = 0; start < padded; start += Block)
                {
                    token.ThrowIfCancellationRequested();
                    int count = (int)Math.Min(Block, padded - start);
                    int read = (int)Math.Min(count, frames - start);
                    input.ReadExactly(MemoryMarshal.AsBytes(interleaved.AsSpan(0, read * 2)));
                    for (int i = 0; i < count; i++)
                    {
                        left[i] = i < read ? interleaved[2 * i] : 0;
                        right[i] = i < read ? interleaved[2 * i + 1] : 0;
                    }
                    int final = start + count == padded ? 1 : 0;
                    if (pass == 0) _study(_state, channels, (uint)count, final);
                    else
                    {
                        _process(_state, channels, (uint)count, final);
                        while (_available(_state) is int available && available > 0)
                        {
                            token.ThrowIfCancellationRequested();
                            uint request = (uint)Math.Min(available, Block);
                            uint got = _retrieve(_state, channels, request);
                            if (got == 0 || got > request) throw new IOException("R3 返回了无效的音频块。");
                            int write = (int)Math.Min(got, frames - output.Position / 8);
                            for (int i = 0; i < write; i++)
                            {
                                interleaved[2 * i] = left[i];
                                interleaved[2 * i + 1] = right[i];
                            }
                            output.Write(MemoryMarshal.AsBytes(interleaved.AsSpan(0, write * 2)));
                        }
                    }
                }
            }
        }
        if (output.Length != input.Length) throw new IOException("R3 变调采样数与输入不一致。");
    }

    public void Dispose()
    {
        if (_disposed) return;
        _disposed = true;
        if (_state != 0) _delete(_state);
        NativeLibrary.Free(_library);
    }
}
