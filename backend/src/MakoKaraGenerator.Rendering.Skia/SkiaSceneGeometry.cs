using System.Collections.Concurrent;
using System.Collections.Immutable;
using System.Globalization;
using System.Runtime.CompilerServices;
using System.Text;
using MakoKaraGenerator.Core.Lyrics;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Text;

namespace MakoKaraGenerator.Rendering.Skia;

/// <summary>
/// Skia 场景几何：整行整形、注音与文字标记布局、行与元素的测量，以及装饰外扩量。
/// </summary>
/// <remarks>
/// <para>
/// 几何是脚本求值与绘制共同的输入：脚本宿主经 <see cref="ILineGeometryProvider" /> 取场景帧，
/// <see cref="SkiaRenderPipeline" /> 在同一份布局上绘制。本类型只持有排版引擎与布局缓存，
/// 不依赖渲染设备、中间表面预算或图资源。
/// </para>
/// <para>
/// 排版引擎不跨线程共享（native 字体对象）。测量与使用同一引擎的绘制须在同一把锁内：
/// 由绘制管线或会话工厂创建时传入渲染设备的同步对象，单独创建时使用自己的锁。
/// </para>
/// </remarks>
public sealed partial class SkiaSceneGeometry : ILineGeometryProvider, IDisposable
{
    private readonly SkiaTextLayoutEngine _layoutEngine;
    private readonly bool _ownsLayoutEngine;
    private readonly LayoutCache _layouts;
    private readonly bool _ownsLayouts;
    private readonly object _synchronizationRoot;
    private bool _disposed;

    /// <summary>创建一个独立的几何提供者。</summary>
    /// <param name="layoutEngine">文字布局引擎；为 <see langword="null" /> 时自建并由本实例释放，传入时借用。</param>
    public SkiaSceneGeometry(SkiaTextLayoutEngine? layoutEngine = null)
        : this(layoutEngine, ownsLayoutEngine: false, layouts: null, synchronizationRoot: null) { }

    /// <summary>创建与绘制共用同步对象的几何提供者；布局缓存可在同一固定字体集合的多个实例间共享。</summary>
    internal SkiaSceneGeometry(SkiaTextLayoutEngine? layoutEngine, bool ownsLayoutEngine, LayoutCache? layouts, object? synchronizationRoot)
    {
        _ownsLayoutEngine = layoutEngine is null || ownsLayoutEngine;
        _layouts = layouts ?? new();
        _ownsLayouts = layouts is null;
        _synchronizationRoot = synchronizationRoot ?? new();
        _layoutEngine = layoutEngine ?? new SkiaTextLayoutEngine();
    }

    /// <summary>本实例整形与绘制所用的排版引擎；字形身份属于它，绘制须用同一个。</summary>
    internal SkiaTextLayoutEngine LayoutEngine => _layoutEngine;

    /// <inheritdoc/>
    public void Dispose()
    {
        lock (_synchronizationRoot)
        {
            if (_disposed) return;
            if (_ownsLayouts) _layouts.Clear();
            if (_ownsLayoutEngine) _layoutEngine.Dispose();
            _disposed = true;
        }
        GC.SuppressFinalize(this);
    }

    /// <summary>
    /// 取得（并缓存）一行文本的布局结果。
    /// </summary>
    /// <remarks>
    /// 布局只与"文本 + 字体 + 字号"有关，与时刻无关——这正是"高亮时整行不跳动"的根据：
    /// 同一行在不同时刻复用同一份元素位置。
    /// </remarks>
    internal ShapedLine GetLayout(string text, TextLayoutOptions options)
    {
        LayoutKey key = LayoutKey.Create(text, options);

        return _layouts.GetOrAdd(key, _layoutEngine, text, options);
    }

    /// <summary>将回退字体列表规范化为无歧义的值比较键字符串。</summary>
    internal static string NormalizeFallbackFamilyNames(ImmutableArray<string> fallbackFamilyNames)
    {
        if (fallbackFamilyNames.IsDefaultOrEmpty) return string.Empty;
        StringBuilder builder = new();
        foreach (string name in fallbackFamilyNames)
        {
            string value = name ?? string.Empty;
            builder.Append(value.Length.ToString(CultureInfo.InvariantCulture));
            builder.Append(':');
            builder.Append(value);
            builder.Append('\u001F');
        }
        return builder.ToString();
    }

    /// <summary>布局缓存的键：文本 + 字体 + 字号（与时刻无关）。</summary>
    internal readonly record struct LayoutKey(string Text, string? FamilyName, float FontSizePx,
        int FontWeight, bool IsBold, bool IsItalic, float LetterSpacingPx, string FallbackFamilyNamesKey)
    {
        internal static LayoutKey Create(string text, TextLayoutOptions options)
            => new(text, options.FamilyName, options.FontSizePx, options.FontWeight,
                options.IsBold, options.IsItalic, options.LetterSpacingPx,
                NormalizeFallbackFamilyNames(options.FallbackFamilyNames));
    }

    // The owner shares this only among renderers created for the same fixed font set.
    internal sealed class LayoutCache
    {
        internal const int DefaultMaxEntries = 2048;

        private sealed class BoundedStore(int maxEntries)
        {
            private readonly ConcurrentDictionary<LayoutKey, ShapedLine> _entries = new();
            private readonly Queue<LayoutKey> _order = new();
            private readonly object _gate = new();

            internal int Count => _entries.Count;

            internal bool TryGetValue(LayoutKey key, out ShapedLine line)
                => _entries.TryGetValue(key, out line!);

            internal ShapedLine GetOrAdd(LayoutKey key, ShapedLine shaped)
            {
                lock (_gate)
                {
                    if (_entries.TryGetValue(key, out var existing)) return existing;
                    while (_entries.Count >= maxEntries && _order.TryDequeue(out var oldest))
                        _entries.TryRemove(oldest, out _);
                    _entries[key] = shaped;
                    _order.Enqueue(key);
                    return shaped;
                }
            }

            internal void Clear()
            {
                lock (_gate)
                {
                    _entries.Clear();
                    _order.Clear();
                }
            }
        }

        private sealed class BoundedRubyStore(int maxEntries)
        {
            private readonly Dictionary<(LyricLine, LyricStyle), LineLayout> _entries = [];
            private readonly Queue<(LyricLine, LyricStyle)> _order = new();

            internal bool TryGetValue((LyricLine, LyricStyle) key, out LineLayout value)
                => _entries.TryGetValue(key, out value!);

            internal void Set((LyricLine, LyricStyle) key, LineLayout value)
            {
                if (_entries.ContainsKey(key)) return;
                while (_entries.Count >= maxEntries && _order.TryDequeue(out var oldest))
                    _entries.Remove(oldest);
                _entries.Add(key, value);
                _order.Enqueue(key);
            }

            internal void Clear()
            {
                _entries.Clear();
                _order.Clear();
            }
        }

        private readonly record struct WipeMetricsKey(
            string LineId,
            LayoutKey Layout,
            int TokenStructureHash,
            ImmutableArray<LyricToken> StyledTokens,
            int RubyStructureHash)
        {
            internal static WipeMetricsKey Create(LyricLine line, LyricStyle style)
            {
                var tokenHash = new HashCode();
                tokenHash.Add(line.Tokens.Length);
                bool styled = false;
                for (int i = 0; i < line.Tokens.Length; i++)
                {
                    tokenHash.Add(line.Tokens[i].Text.Length);
                    styled |= line.Tokens[i].StyleOverride?.Typography is { IsEmpty: false };
                }

                var rubyHash = new HashCode();
                rubyHash.Add(line.RubyAnnotations.Length);
                if (!line.RubyAnnotations.IsEmpty)
                {
                    rubyHash.Add(style.Ruby);
                    for (int i = 0; i < line.RubyAnnotations.Length; i++)
                    {
                        var r = line.RubyAnnotations[i];
                        rubyHash.Add(r.Id, StringComparer.Ordinal);
                        rubyHash.Add(r.Text, StringComparer.Ordinal);
                        rubyHash.Add(style.Ruby.ResolveScale(r));
                        rubyHash.Add(r.Segments.Length);
                    }
                }

                return new(
                    line.Id,
                    LayoutKey.Create(line.Text, LayoutOptionsFor(style)),
                    tokenHash.ToHashCode(),
                    styled ? line.Tokens : default,
                    rubyHash.ToHashCode());
            }
        }

        private sealed class BoundedWipeMetricsStore(int maxEntries)
        {
            private readonly Dictionary<WipeMetricsKey, LineWipeMetrics> _entries = [];
            private readonly Queue<WipeMetricsKey> _order = new();

            internal bool TryGetValue(WipeMetricsKey key, out LineWipeMetrics value)
                => _entries.TryGetValue(key, out value!);

            internal void Set(WipeMetricsKey key, LineWipeMetrics value)
            {
                if (_entries.ContainsKey(key)) return;
                while (_entries.Count >= maxEntries && _order.TryDequeue(out var oldest))
                    _entries.Remove(oldest);
                _entries.Add(key, value);
                _order.Enqueue(key);
            }

            internal void Clear()
            {
                _entries.Clear();
                _order.Clear();
            }
        }

        private const int DefaultMaxRubyEntries = 256;
        private readonly int _maxEntries;
        private readonly BoundedStore _shared;
        private readonly ConditionalWeakTable<SkiaTextLayoutEngine, BoundedStore> _engineEntries = new();
        private readonly object _rubyGate = new();
        private readonly BoundedRubyStore _ruby = new(DefaultMaxRubyEntries);
        private readonly ConditionalWeakTable<SkiaTextLayoutEngine, BoundedRubyStore> _engineRuby = new();
        private readonly BoundedWipeMetricsStore _wipeMetrics = new(DefaultMaxRubyEntries);

        internal LayoutCache(int maxEntries = DefaultMaxEntries)
        {
            ArgumentOutOfRangeException.ThrowIfNegativeOrZero(maxEntries);
            _maxEntries = maxEntries;
            _shared = new(maxEntries);
        }

        internal int Count => _shared.Count;
        internal int RubyBuildCount { get; private set; }
        internal void Clear()
        {
            _shared.Clear(); _engineEntries.Clear();
            lock (_rubyGate) { _ruby.Clear(); _engineRuby.Clear(); _wipeMetrics.Clear(); }
        }

        internal bool TryGetWipeMetrics(LyricLine line, LyricStyle style, out LineWipeMetrics metrics)
        {
            var metricsKey = WipeMetricsKey.Create(line, style);
            lock (_rubyGate)
            {
                return _wipeMetrics.TryGetValue(metricsKey, out metrics);
            }
        }

        internal void RecordWipeMetrics(LyricLine line, LyricStyle style, LineLayout layout)
        {
            var metricsKey = WipeMetricsKey.Create(line, style);
            lock (_rubyGate)
            {
                if (!_wipeMetrics.TryGetValue(metricsKey, out _))
                    _wipeMetrics.Set(metricsKey, BuildLineWipeMetrics(line, style, layout));
            }
        }

        internal LineLayout GetRuby(LyricLine line, LyricStyle style, SkiaTextLayoutEngine engine, Func<LineLayout> build)
        {
            var metricsKey = WipeMetricsKey.Create(line, style);
            lock (_rubyGate)
            {
                var key = (line, style);
                if (_ruby.TryGetValue(key, out var result))
                {
                    if (!_wipeMetrics.TryGetValue(metricsKey, out _))
                        _wipeMetrics.Set(metricsKey, BuildLineWipeMetrics(line, style, result));
                    return result;
                }
                var local = _engineRuby.GetValue(engine, static _ => new BoundedRubyStore(DefaultMaxRubyEntries));
                if (local.TryGetValue(key, out result))
                {
                    if (!_wipeMetrics.TryGetValue(metricsKey, out _))
                        _wipeMetrics.Set(metricsKey, BuildLineWipeMetrics(line, style, result));
                    return result;
                }
                result = build(); RubyBuildCount++;
                // 纯数值扫字几何不含任何 Skia 原生字体句柄，跨引擎与回退字体均可安全共享。
                _wipeMetrics.Set(metricsKey, BuildLineWipeMetrics(line, style, result));
                // 动态回退字体的字形身份属于原引擎；只有全部布局可共享时才跨管线复用解算。
                bool share = !result.HasMixedFonts && engine.CanShareLayout(result.Shaped, result.Run.Options)
                    && result.Ruby.All(ruby => engine.CanShareLayout(ruby.Shaped, ruby.Options));
                var entries = share ? _ruby : local;
                entries.Set(key, result);
                return result;
            }
        }

        internal ShapedLine GetOrAdd(LayoutKey key, SkiaTextLayoutEngine engine, string text, TextLayoutOptions options)
        {
            if (_shared.TryGetValue(key, out var existing)) return existing;
            var local = _engineEntries.GetValue(engine, _ => new BoundedStore(_maxEntries));
            if (local.TryGetValue(key, out existing)) return existing;
            var shaped = engine.Shape(text, options);
            if (!engine.CanShareLayout(shaped, options))
                return local.GetOrAdd(key, shaped);
            return _shared.GetOrAdd(key, shaped);
        }
    }
}
