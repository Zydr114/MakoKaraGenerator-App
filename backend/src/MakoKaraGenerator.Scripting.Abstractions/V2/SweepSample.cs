using System.Collections.Immutable;

namespace MakoKaraGenerator.Scripting.V2;

/// <summary>标准演唱前沿的一段单调行程。时间为半开微秒区间，进度为整条路径上的归一化位置。</summary>
/// <param name="TimeRange">演唱时段。</param>
/// <param name="StartProgress">段首进度。</param>
/// <param name="EndProgress">段尾进度，停顿区间继续使用此值。</param>
public readonly record struct SweepSegment(TimeRange TimeRange, double StartProgress, double EndProgress);

// 纯时间/几何求值。帧查询和渲染器共享同一分段，时间采样不依赖前一帧及用户写入的视觉变形。
internal readonly struct SweepSample
{
    private SweepSample(TextProgressPath path, ImmutableArray<SweepSegment> segments, long timeUs)
    {
        Path = path;
        Segments = segments;
        TimeUs = timeUs;
        Progress = Resolve(segments, timeUs, out var active, out bool gap);
        Segment = active;
        InGap = gap;
        Direction = Math.Sign(path.EndX - path.StartX);
        Position = path.At(Progress, CursorAnchorMode.Baseline);
        Speed = active.TimeRange.Contains(timeUs)
            ? Math.Abs(path.EndX - (double)path.StartX) * (active.EndProgress - active.StartProgress)
                * 1_000_000 / active.TimeRange.DurationUs
            : 0;
    }

    internal static SweepSample At(TextProgressPath? path, ImmutableArray<SweepSegment> segments, long timeUs)
        => path is null || path.StartX == path.EndX || segments.IsDefaultOrEmpty ? default : new(path, segments, timeUs);

    internal static double Resolve(ImmutableArray<SweepSegment> segments, long timeUs,
        out SweepSegment active, out bool inGap)
    {
        int low = 0, high = segments.Length;
        while (low < high)
        {
            int mid = low + (high - low) / 2;
            if (timeUs < segments[mid].TimeRange.StartUs) high = mid;
            else low = mid + 1;
        }
        active = segments[Math.Max(0, low - 1)];
        var time = active.TimeRange;
        inGap = low < segments.Length && timeUs >= time.EndUs;
        if (timeUs <= time.StartUs) return active.StartProgress;
        if (timeUs >= time.EndUs) return active.EndProgress;
        double local = (double)(timeUs - time.StartUs) / time.DurationUs;
        return active.StartProgress + (active.EndProgress - active.StartProgress) * local;
    }

    internal TextProgressPath? Path { get; }
    internal ImmutableArray<SweepSegment> Segments { get; }
    internal long TimeUs { get; }
    internal bool IsAvailable => Path is not null;
    internal SweepSegment? Segment { get; }
    internal double Progress { get; }
    internal int Direction { get; }
    internal Point2 Position { get; }
    internal double Speed { get; }
    internal bool InGap { get; }
    internal bool IsActive => IsAvailable && TimeUs >= Segments[0].TimeRange.StartUs && TimeUs < Segments[^1].TimeRange.EndUs;
    internal double Distance(Point2 point) => (point.X - Position.X) * Direction;
    internal double Coverage(Point2 point, double featherPx = 0)
    {
        Point2.Finite(featherPx);
        ArgumentOutOfRangeException.ThrowIfNegative(featherPx);
        if (!IsAvailable || TimeUs < Segments[0].TimeRange.StartUs) return 0;
        if (TimeUs >= Segments[^1].TimeRange.EndUs) return 1;
        double distance = Distance(point);
        return featherPx > 0 ? Math.Clamp(.5 - distance / featherPx, 0, 1) : distance <= 0 ? 1 : 0;
    }

    internal bool TryArrivalTime(Point2 point, out long timeUs)
    {
        timeUs = 0;
        if (Path is not { } path || (point.X - path.StartX) * Direction < 0 || (point.X - path.EndX) * Direction > 0)
            return false;
        // 找首个到达此坐标的分段。用与显示相同的单精度端点，以免停顿边界被舍入至下一拍。
        foreach (var piece in Segments)
        {
            double endX = TextProgressPath.XAt(path.StartX, path.EndX, piece.EndProgress);
            if ((point.X - endX) * Direction > 0) continue;
            double startX = TextProgressPath.XAt(path.StartX, path.EndX, piece.StartProgress);
            double t = startX == endX ? 0 : Math.Clamp((point.X - startX) / (endX - startX), 0, 1);
            var time = piece.TimeRange;
            timeUs = t == 1 ? time.EndUs : time.StartUs + (long)Math.Round(t * time.DurationUs);
            return true;
        }
        return false;
    }

    internal bool TryAge(Point2 point, out long ageUs)
    {
        if (!TryArrivalTime(point, out long arrival)) { ageUs = 0; return false; }
        ageUs = TimeUs - arrival;
        return true;
    }
}
