using MakoKaraGenerator.Rendering;

namespace MakoKaraGenerator.Scripting.Projection;

internal static class LeadInCursorProjection
{
    internal static IEnumerable<(CursorTrackId TrackId, CursorIdentity Identity, double Progress)> Current(SceneFrame scene)
    {
        foreach (var line in scene.Lines)
        {
            if (line.ExitReplica is not null || line.LeadIn is not
                { Style.Effects: { ParticipateInTextEffects: true, SyncSingingEmphasis: true } } cue) continue;
            foreach (var unit in cue.Units)
            {
                if (unit.ActiveSlice is not { } slice || !slice.Contains(scene.TimeUs)) continue;
                BranchId branch = new(cue.BranchId);
                LineId lineId = new(cue.TargetLineId);
                TokenId token = new(unit.SyntheticTokenId);
                TimeRange range = new(slice.StartUs, slice.EndUs);
                var occurrence = StableIdentities.Occurrence(branch, lineId, token, range);
                yield return (StableIdentities.CursorTrack(branch, new(cue.ProgramId)),
                    new(branch, lineId, new(line.BindingId!), range, ProgressSource.Token, token, occurrence),
                    slice.ProgressAt(scene.TimeUs));
            }
        }
    }

    internal static PlaybackFrame Playback(PreparedRenderFrame frame)
    {
        if (!frame.Playback.IsAvailable) return frame.Playback;
        var cursors = frame.Playback.Cursors;
        foreach (var (track, identity, progress) in Current(frame.HierarchyScene))
        {
            var target = new TokenFamilyTarget(identity.TokenId!.Value, identity.BindingId);
            var geometry = frame.FinalGeometry.SingleOrDefault(item => item.WithRuby == target);
            if (geometry?.ProgressPath is not { } path)
                throw new PreparedFrameException("MissingCursorGeometry", "当前前奏单元缺少真实进度几何。");
            var selected = geometry.GeometryAt(path.At(progress, CursorAnchorMode.Baseline));
            cursors = cursors.Add(new() { TrackId = track, Identity = identity, TimeUs = frame.TimeUs, Progress = progress,
                Path = path, WorldMatrix = selected.BaseWorldMatrix, Mapping = selected.Mapping });
        }
        return cursors == frame.Playback.Cursors ? frame.Playback : new(cursors);
    }
}
