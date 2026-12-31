using System.Collections.Immutable;
using MakoKaraGenerator.Core.Lyrics;
using Fx = MakoKaraGenerator.Scripting;

namespace MakoKaraGenerator.Rendering;

/// <summary>共享源采样与最终文字几何产生的播放头，不读取 UI 播放设备。</summary>
public static class PlaybackProjection
{
    /// <summary>返回全部真实 Current 装载；后端未提供行几何时明确不可用。</summary>
    public static Fx.PlaybackFrame Create(ProjectSnapshot snapshot, SceneFrame scene,
        ImmutableArray<Fx.TokenGeometrySample> finalGeometry)
    {
        ArgumentNullException.ThrowIfNull(snapshot); ArgumentNullException.ThrowIfNull(scene);
        if (finalGeometry.IsDefault) throw new ArgumentException("最终几何不能是 default。", nameof(finalGeometry));
        var lines = scene.LineGeometries.ToDictionary(static item => item.Target);
        if (scene.Lines.Any(sample => !lines.ContainsKey(new(new(sample.Content.Id), new(sample.BindingId!)))))
            return Fx.PlaybackFrame.Unavailable;
        var tokens = finalGeometry.ToDictionary(static item => item.WithRuby);
        List<Fx.CursorGeometry> cursors = [];
        foreach (var source in Sources(snapshot, scene))
        {
            Fx.TextProgressPath path; Fx.Affine2 world; Fx.TextGeometryMapping? mapping;
            if (source.Identity.TokenId is { } tokenId)
            {
                if (!tokens.TryGetValue(new(tokenId, source.Identity.BindingId), out var geometry) || geometry.ProgressPath is not { } tokenPath)
                    throw new PreparedFrameException("MissingCursorGeometry", "当前逐字装载缺少真实进度几何。");
                path = tokenPath;
                var selected = geometry.GeometryAt(path.At(source.Progress, Fx.CursorAnchorMode.Baseline));
                world = selected.BaseWorldMatrix; mapping = selected.Mapping;
            }
            else
            {
                var geometry = lines[new(source.Identity.LineId, source.Identity.BindingId)];
                path = geometry.ProgressPath; world = geometry.BaseGeometry.BaseWorldMatrix; mapping = geometry.BaseGeometry.Mapping;
            }
            cursors.Add(new() { TrackId = source.Track, Identity = source.Identity, TimeUs = scene.TimeUs,
                Progress = source.Progress, Path = path, WorldMatrix = world, Mapping = mapping });
        }
        return new([.. cursors]);
    }

    /// <summary>与正式播放头共用的真实 Current 源／装载集合；不整形、不执行作者或推测几何。</summary>
    public static ImmutableArray<(Fx.CursorTrackId TrackId, Fx.CursorIdentity Identity)> GetSources(ProjectSnapshot snapshot, SceneFrame scene)
    {
        ArgumentNullException.ThrowIfNull(snapshot); ArgumentNullException.ThrowIfNull(scene);
        return [.. Sources(snapshot, scene).Select(static item => (item.Track, item.Identity))];
    }
    private static IEnumerable<(Fx.CursorTrackId Track, Fx.CursorIdentity Identity, double Progress)> Sources(ProjectSnapshot snapshot, SceneFrame scene)
    {
        if (scene.Lines.IsEmpty) yield break;
        Dictionary<(string BranchId, string LineId), List<SceneLineSample>>? visibleByLine = null;
        foreach (var sample in scene.Lines)
        {
            if (sample.ExitReplica is not null || sample.Frame.Line is null) continue;
            visibleByLine ??= [];
            var key = (sample.Branch.Id, sample.Frame.Line.Id);
            if (!visibleByLine.TryGetValue(key, out var list))
            {
                list = [];
                visibleByLine[key] = list;
            }
            list.Add(sample);
        }
        if (visibleByLine is null) yield break;

        var tree = snapshot.LyricPresentation.WithDefaultPrograms(snapshot.Lyrics);
        foreach (var branch in snapshot.Lyrics.Branches)
        {
            Fx.BranchId? branchId = null;
            Fx.CursorTrackId? track = null;
            foreach (var line in branch.Lines)
            {
                if (!visibleByLine.TryGetValue((branch.Id, line.Id), out var visibleSamples)) continue;
                branchId ??= new(branch.Id);
                track ??= Fx.StableIdentities.CursorTrack(branchId.Value, new(tree.FindProgram(branch.Id)!.Id));
                if (visibleSamples.Count > 1)
                    visibleSamples.Sort(static (a, b) => StringComparer.Ordinal.Compare(a.BindingId, b.BindingId));

                var first = visibleSamples[0];
                TextFrameSample performance = first.AnimationPolicy == LyricBranchAnimationPolicy.Karaoke
                    && first.Frame.TimeUs == scene.TimeUs
                    && (first.Frame.LineProgress > 0 || first.Frame.Tokens.Any(static t => t.Source != ProgressSource.Unavailable))
                    ? first.Frame
                    : LyricSampler.SampleLine(line, scene.TimeUs);
                bool hasTimedToken = false;
                foreach (var token in line.Tokens)
                {
                    if (token.Time is not null) { hasTimedToken = true; break; }
                }

                Fx.LineId lineId = new(line.Id);
                foreach (var visible in visibleSamples)
                {
                    Fx.BindingId bindingId = new(visible.BindingId!);
                    if (!hasTimedToken)
                    {
                        if (branch.Role == LyricBranchRole.Custom && visible.AnimationPolicy == LyricBranchAnimationPolicy.Static) continue;
                        if (line.Time is not { IsValid: true } range || !range.Contains(scene.TimeUs)) continue;
                        yield return (track.Value, new(branchId.Value, lineId, bindingId, new(range.StartUs, range.EndUs), Fx.ProgressSource.Line), performance.LineProgress);
                        continue;
                    }
                    if (!performance.TokensMatchLineText) continue;
                    foreach (var sampled in performance.Tokens)
                    {
                        if (CurrentToken(branchId.Value, lineId, bindingId, line, sampled) is { } identity)
                            yield return (track.Value, identity, sampled.Progress);
                    }
                }
            }
        }
    }

    // 端点投影与正式播放头共用真实逐字采样的当前判定和稳定身份。
    internal static Fx.CursorIdentity? CurrentToken(Fx.BranchId branchId, Fx.LineId lineId, Fx.BindingId bindingId,
        LyricLine line, TokenSample sampled)
    {
        if (!sampled.IsCurrent || sampled.Source != ProgressSource.FromToken) return null;
        var source = line.Tokens[sampled.Index];
        Fx.TokenId tokenId = new(source.Id);
        var range = new Fx.TimeRange(source.Time!.Value.StartUs, source.Time.Value.EndUs);
        return new(branchId, lineId, bindingId, range, Fx.ProgressSource.Token, tokenId,
            Fx.StableIdentities.Occurrence(branchId, lineId, tokenId, range));
    }
}
