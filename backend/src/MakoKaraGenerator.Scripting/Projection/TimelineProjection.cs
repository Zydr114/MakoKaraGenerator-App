using System.Collections.Immutable;
using System.Runtime.CompilerServices;
using MakoKaraGenerator.Core.Lyrics;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Rendering;
using MakoKaraGenerator.Scripting.V2;

namespace MakoKaraGenerator.Scripting.Projection;

/// <summary>固定源／场景时间线；不运行作者代码或按 UI 帧累积事件。</summary>
public sealed class TimelineProjection
{
    private readonly Lazy<EventIndexes> _eventIndexes;
    private readonly ConditionalWeakTable<ProjectSnapshot, SharedSourceBase> _sharedSourceBases = new();

    internal sealed class EventIndexes
    {
        public readonly ImmutableArray<BindingEntered> BindingEnteredEvents;
        public readonly Dictionary<BindingId, List<BindingEntered>> BindingEnteredById;
        public readonly ImmutableArray<ElementTimelineEvent> MarkElementEvents;
        public readonly ImmutableArray<SourceNode> GroupNodes;
        public readonly ImmutableArray<AudioFeatureTick> AudioEvents;
        public readonly Dictionary<LineId, List<TimelineEvent>> EventsByLineId;

        public EventIndexes(TimelineProjection timeline)
        {
            var bindingEntered = ImmutableArray.CreateBuilder<BindingEntered>();
            Dictionary<BindingId, List<BindingEntered>> byBindingId = [];
            var marks = ImmutableArray.CreateBuilder<ElementTimelineEvent>();
            var audio = ImmutableArray.CreateBuilder<AudioFeatureTick>();
            Dictionary<LineId, List<TimelineEvent>> byLine = [];

            foreach (var evt in timeline.Events)
            {
                if (evt is AudioFeatureTick tick)
                {
                    audio.Add(tick);
                    continue;
                }
                if (evt is BindingEntered entered)
                {
                    bindingEntered.Add(entered);
                    if (!byBindingId.TryGetValue(entered.Binding.BindingId, out var list))
                        byBindingId[entered.Binding.BindingId] = list = [];
                    list.Add(entered);
                }
                else if (evt is ElementTimelineEvent { Element: SceneElementIdentity.Mark } markEvt)
                {
                    marks.Add(markEvt);
                }

                LineId? lineId = evt switch
                {
                    TokenPerformanceEvent token => token.LineId,
                    LinePerformanceEvent line => line.LineId,
                    BindingTimelineEvent binding => binding.Binding.LineId,
                    ElementTimelineEvent { Element: SceneElementIdentity.Lyric lyric } => lyric.Binding.LineId,
                    ElementTimelineEvent { Element: SceneElementIdentity.Mark mark } => mark.Target.LineId,
                    LeadInTimelineEvent cue => cue.Target.Target.LineId,
                    CursorTransitionEvent transition => transition.From.LineId,
                    _ => null,
                };
                if (lineId is { } id)
                {
                    if (!byLine.TryGetValue(id, out var list))
                        byLine[id] = list = [];
                    list.Add(evt);
                }
            }

            BindingEnteredEvents = bindingEntered.ToImmutable();
            BindingEnteredById = byBindingId;
            MarkElementEvents = marks.ToImmutable();
            AudioEvents = audio.ToImmutable();
            EventsByLineId = byLine;
            GroupNodes = [.. timeline.Scene.Nodes.Where(static node => node.Kind == SceneNodeKind.Group)];
        }
    }

    internal sealed record IndexedLoad(BindingEntered Entered, SourcePresentationLoad Load, int Ordinal);

    internal sealed class SharedSourceBase
    {
        public readonly ProjectSnapshot NormalizedSnapshot;
        public readonly ImmutableDictionary<(BranchId BranchId, LineId LineId), TextLineContent> SourceLines;
        public readonly HashSet<BranchId> StaticCustomBranches;
        public readonly HashSet<NodeId> RetainingSlots;
        public readonly ImmutableArray<IndexedLoad> AllLoads;
        public readonly Dictionary<LineId, List<IndexedLoad>> LoadsByLineId;

        public SharedSourceBase(ProjectSnapshot snapshot, TimelineProjection timeline, CancellationToken token)
        {
            const int MaximumEntries = 200_000;
            NormalizedSnapshot = snapshot with { LyricPresentation = snapshot.LyricPresentation.WithDefaultPrograms(snapshot.Lyrics) };
            SourceLines = TextPresentationCatalog.For(snapshot, token).Branches
                .SelectMany(branch => branch.Lines.Select(line => (Key: (new BranchId(branch.Id), new LineId(line.Id)), Line: line)))
                .ToImmutableDictionary(static item => item.Key, static item => item.Line);
            StaticCustomBranches = TimelineProjection.StaticCustomBranches(NormalizedSnapshot);
            RetainingSlots = [.. NormalizedSnapshot.LyricPresentation.Nodes
                .Where(node => node.Layout?.SlotAnimation?.RetentionPolicy == SlotRetentionPolicy.UntilSlotReplacement)
                .SelectMany(node => node.Layout!.SlotIds).Select(id => new NodeId(id))];

            var schedules = new Dictionary<string, LyricDisplayOccurrence>(StringComparer.Ordinal);
            var followPrimary = new Dictionary<string, string>(StringComparer.Ordinal);
            foreach (var branch in snapshot.Lyrics.Branches)
            {
                token.ThrowIfCancellationRequested();
                if (branch.TimingMode == LyricBranchTimingMode.FollowPrimary)
                    foreach (var line in branch.Lines)
                        if (line.PrimaryLineId is { } primaryId) followPrimary.Add(line.Id, primaryId);
                if (branch.TimingMode == LyricBranchTimingMode.None) continue;
                var program = NormalizedSnapshot.LyricPresentation.FindProgram(branch.Id)!;
                foreach (var occurrence in LyricDisplayScheduleBuilder.Build(branch, program, NormalizedSnapshot.LyricPresentation))
                {
                    token.ThrowIfCancellationRequested();
                    if (schedules.Count >= MaximumEntries)
                        throw new PreparedFrameException("SourceIndexBudgetExceeded", "装载显示计划超过二十万个区段。");
                    string container = occurrence.Segment.ContainerId(program);
                    string parent = occurrence.SlotIndex < 0 ? container : NormalizedSnapshot.LyricPresentation.FindNode(container)!.Layout!.SlotIds[occurrence.SlotIndex];
                    string id = Uri.EscapeDataString(program.Id) + "/binding/" + Uri.EscapeDataString(occurrence.Segment.Identity) + "/"
                        + Uri.EscapeDataString(parent) + "/" + Uri.EscapeDataString(occurrence.Line.Id);
                    if (!schedules.TryAdd(id, occurrence))
                        throw new PreparedFrameException("InvalidSourceIndex", "装载计划身份重复。");
                }
            }

            List<(BindingEntered Entered, long? Hide, int Ordinal)> rawLoads = [];
            var active = new Dictionary<BindingId, (BindingEntered Entered, int Ordinal)>();
            int ordinal = 0;
            foreach (var item in timeline.Events)
            {
                token.ThrowIfCancellationRequested();
                if (item is BindingEntered entered)
                {
                    if (ordinal >= MaximumEntries)
                        throw new PreparedFrameException("SourceIndexBudgetExceeded", "源装载索引超过二十万个装载。");
                    if (!active.TryAdd(entered.Binding.BindingId, (entered, ordinal++)))
                        throw new PreparedFrameException("InvalidSourceIndex", "相同源装载同时重复揭示。");
                }
                else if (item is BindingLeft left)
                {
                    if (!active.Remove(left.Binding.BindingId, out var previous))
                        throw new PreparedFrameException("InvalidSourceIndex", "源装载隐藏边界没有对应揭示。");
                    rawLoads.Add((previous.Entered, left.TimeUs, previous.Ordinal));
                }
            }
            foreach (var remaining in active.Values)
            {
                token.ThrowIfCancellationRequested();
                rawLoads.Add((remaining.Entered, null, remaining.Ordinal));
            }

            rawLoads.Sort(static (a, b) => a.Ordinal.CompareTo(b.Ordinal));
            var enteredByLine = new Dictionary<LineId, List<(BindingEntered Entered, long? Hide, int Ordinal)>>();
            foreach (var raw in rawLoads)
            {
                if (!enteredByLine.TryGetValue(raw.Entered.Binding.LineId, out var list))
                    enteredByLine[raw.Entered.Binding.LineId] = list = [];
                list.Add(raw);
            }

            var allLoads = ImmutableArray.CreateBuilder<IndexedLoad>(rawLoads.Count);
            var loadsByLine = new Dictionary<LineId, List<IndexedLoad>>();
            foreach (var raw in rawLoads)
            {
                token.ThrowIfCancellationRequested();
                var entered = raw.Entered;
                long? hide = raw.Hide;
                bool hasSchedule = schedules.TryGetValue(LyricSceneSampler.SourceBindingKey(entered.Binding.BindingId.Value), out var plan);
                if (!hasSchedule && followPrimary.TryGetValue(entered.Binding.LineId.Value, out var primaryLine)
                    && enteredByLine.TryGetValue(new(primaryLine), out var associated))
                {
                    foreach (var primary in associated)
                    {
                        token.ThrowIfCancellationRequested();
                        if (primary.Entered.TimeUs > entered.TimeUs || primary.Hide is { } primaryHide && primaryHide <= entered.TimeUs) continue;
                        if (!schedules.TryGetValue(LyricSceneSampler.SourceBindingKey(primary.Entered.Binding.BindingId.Value), out plan)) continue;
                        hasSchedule = true;
                        break;
                    }
                }
                TimeRange? preparation = hasSchedule && plan!.LeadIn is not null && plan.Line.Time is { } lyricRange
                    ? Clip(entered.TimeUs, lyricRange.StartUs, entered.TimeUs, hide) : null;
                var load = new SourcePresentationLoad(entered.Binding, entered.TimeUs, hide, raw.Ordinal, preparation, null);
                var indexed = new IndexedLoad(entered, load, raw.Ordinal);
                allLoads.Add(indexed);
                if (!loadsByLine.TryGetValue(entered.Binding.LineId, out var byLineList))
                    loadsByLine[entered.Binding.LineId] = byLineList = [];
                byLineList.Add(indexed);
            }

            AllLoads = allLoads.MoveToImmutable();
            LoadsByLineId = loadsByLine;
        }

        private static TimeRange? Clip(long start, long end, long reveal, long? hide)
        {
            start = Math.Max(start, reveal); end = Math.Min(end, hide ?? long.MaxValue);
            return start < end ? new(start, end) : null;
        }
    }

    internal EventIndexes Indexes => _eventIndexes.Value;

    internal SharedSourceBase GetSharedSourceBase(ProjectSnapshot snapshot, CancellationToken token)
    {
        if (_sharedSourceBases.TryGetValue(snapshot, out var existing)) return existing;
        var created = new SharedSourceBase(snapshot, this, token);
        return _sharedSourceBases.GetValue(snapshot, _ => created);
    }

    internal ImmutableDictionary<BranchId, NodeId> NodeOwners { get; private init; } = ImmutableDictionary<BranchId, NodeId>.Empty;

    private TimelineProjection(ContentCatalog content, SceneCatalog scene, ImmutableArray<TimelineEvent> events)
    {
        Content = content; Scene = scene; Events = events;
        CursorTransitions = [.. events.OfType<CursorTransitionEvent>()];
        _eventIndexes = new Lazy<EventIndexes>(() => new EventIndexes(this), LazyThreadSafetyMode.ExecutionAndPublication);
    }
    /// <summary>与事件一致的完整源目录。</summary>
    public ContentCatalog Content { get; }
    /// <summary>与事件一致的完整场景目录。</summary>
    public SceneCatalog Scene { get; }
    /// <summary>稳定排序的源／装载／可见／前奏、真实分析 hop 和语义光标转换事件。</summary>
    public ImmutableArray<TimelineEvent> Events { get; }
    /// <summary>同一固定事件表的真实后继集合；并发边不选择唯一光标。</summary>
    public ImmutableArray<CursorTransitionEvent> CursorTransitions { get; }
    /// <summary>后继两端均按实际输出绑定筛选，不用宽源订阅扩大权限或跳过范围外目标。</summary>
    public ImmutableArray<CursorTransitionEvent> GetCursorSuccessors(CursorIdentity from, EffectBinding binding)
    {
        ArgumentNullException.ThrowIfNull(from);
        var scope = ResolvedSourceSubscription.Create(this, binding, new SourceSubscription.BoundSources());
        return [.. CursorTransitions.Where(edge => edge.From == from && scope.Matches(edge))];
    }
    /// <summary>从真实源时间和共享显示计划建立一次事件表；缺时间字绝不制造起唱。</summary>
    public static TimelineProjection Create(ProjectSnapshot snapshot, ReplayReason reason, AudioFeatures? audio = null,
        CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(snapshot); cancellationToken.ThrowIfCancellationRequested();
        if (!Enum.IsDefined(reason)) throw new ArgumentOutOfRangeException(nameof(reason));
        var content = ContentProjection.Create(snapshot); var scene = SceneProjection.Create(snapshot, content);
        List<TimelineEvent> events = [];
        AddPerformance(snapshot, content, reason, events, cancellationToken);
        AddDisplay(snapshot, content, scene, reason, events, cancellationToken);
        CursorTransitionProjection.Add(snapshot, content, reason, events, cancellationToken);
        if (audio is { Availability: AudioAvailability.Available, DurationUs: { } duration })
            foreach (var point in audio.GetRange(new(0, duration)).Points)
            { cancellationToken.ThrowIfCancellationRequested(); events.Add(new AudioFeatureTick(audio.Revision!, point, reason)); }
        events.Sort(TimelineEvent.Comparer);
        if (events.Select(static evt => evt.EventId).Distinct().Count() != events.Count)
            throw new PreparedFrameException("DuplicateTimelineEvent", "固定事件表中存在重复身份，不能悄悄去重。");
        return new(content, scene, [.. events])
        {
            NodeOwners = TextPresentationCatalog.For(snapshot, cancellationToken).Branches
                .Where(static branch => branch.OwnerNodeId is not null)
                .ToImmutableDictionary(static branch => new BranchId(branch.Id), static branch => new NodeId(branch.OwnerNodeId!)),
        };
    }
    private static void AddPerformance(ProjectSnapshot snapshot, ContentCatalog content, ReplayReason reason, List<TimelineEvent> events, CancellationToken cancellationToken)
    {
        var staticCustom = StaticCustomBranches(snapshot);
        foreach (var line in content.Lines)
        {
            cancellationToken.ThrowIfCancellationRequested();
            int branchOrder = content.GetBranch(line.BranchId).SourceOrder;
            var timed = line.TokenIds.Select(content.GetToken).Where(static token => token.TimeRange is not null).ToArray();
            foreach (var token in timed)
            {
                EventSourceOrder order = new(branchOrder, line.SourceOrder, token.SourceOrder);
                events.Add(new TokenStarted(token, order, reason)); events.Add(new TokenCompleted(token, order, reason));
            }
            var lyrics = timed.Where(static token => !LeadInSyntheticTokenId.IsSynthetic(token.Id.Value)).ToArray();
            if (lyrics.Length == 0 && staticCustom.Contains(line.BranchId)) continue;
            TimeRange? range = lyrics.Length == 0 ? line.TimeRange
                : new(lyrics.Min(static token => token.TimeRange!.Value.StartUs), lyrics.Max(static token => token.TimeRange!.Value.EndUs));
            if (range is not { } performance) continue;
            var source = lyrics.Length == 0 ? ProgressSource.Line : ProgressSource.Token;
            EventSourceOrder rowOrder = new(branchOrder, line.SourceOrder);
            events.Add(new LinePerformanceStarted(line, performance, source, rowOrder, reason));
            events.Add(new LinePerformanceCompleted(line, performance, source, rowOrder, reason));
        }
    }
    internal static HashSet<BranchId> StaticCustomBranches(ProjectSnapshot snapshot) =>
        snapshot.Lyrics.Branches.Where(branch => branch.Role == LyricBranchRole.Custom
            && snapshot.LyricPresentation.Resolve(branch.Id).PolicyFor(branch) == LyricBranchAnimationPolicy.Static)
            .Select(branch => new BranchId(branch.Id)).ToHashSet();

    private static void AddDisplay(ProjectSnapshot snapshot, ContentCatalog content, SceneCatalog scene, ReplayReason reason, List<TimelineEvent> events,
        CancellationToken cancellationToken)
    {
        var tree = snapshot.LyricPresentation.WithDefaultPrograms(snapshot.Lyrics);
        SortedSet<long> boundaries = [0];
        // 独立显示区间只引入可见性边界。演唱事件始终由真实定时数据派生。
        foreach (var row in TextPresentationCatalog.For(snapshot, cancellationToken).Rows)
        {
            if (row.StartUs >= row.EndUs) continue;
            boundaries.Add(row.StartUs);
            boundaries.Add(row.EndUs);
        }
        foreach (var line in content.Lines)
            if (line.TimeRange is { } range) { boundaries.Add(range.StartUs); boundaries.Add(range.EndUs); }
        // 逐字起止事件不改变行／装载／元素可见性，排除 TokenStarted/TokenCompleted 可将边界采样量削减约 85-90%。
        foreach (var evt in events)
            if (evt is not (TokenStarted or TokenCompleted)) boundaries.Add(evt.TimeUs);
        foreach (var branch in snapshot.Lyrics.Branches)
        {
            cancellationToken.ThrowIfCancellationRequested();
            if (branch.TimingMode == LyricBranchTimingMode.None) continue;
            var program = tree.FindProgram(branch.Id)!;
            foreach (var occurrence in LyricDisplayScheduleBuilder.Build(branch, program, tree))
            { boundaries.Add(occurrence.RevealTimeUs); boundaries.Add(occurrence.HideTimeUs); }
        }
        foreach (var clip in scene.Clips) { boundaries.Add(clip.TimeRange.StartUs); boundaries.Add(clip.TimeRange.EndUs); }
        foreach (var cue in scene.LeadIns.Where(static cue => cue.Enabled))
        {
            cancellationToken.ThrowIfCancellationRequested();
            if (cue.TimeRange is not { } range) throw new PreparedFrameException("InvalidLeadInTimeline", "启用前奏缺少有效准备区间：" + cue.Id.Value);
            var program = tree.FindProgram(content.GetLine(cue.TargetLineId).BranchId.Value)!;
            var coreCue = program.LeadIns.Single(item => item.Id == cue.Id.Value);
            int unitCount = coreCue.ResolveStyle(program).Shape.Count;
            var coreRange = new Core.Time.TimeRange(range.StartUs, range.EndUs);
            for (int step = 0; step <= unitCount; step++)
                boundaries.Add(LeadInTiming.StepBoundary(coreRange, unitCount, step));
            var frame = LyricSceneSampler.SampleFrame(snapshot, range.StartUs, cancellationToken);
            var target = FrameProjection.Lines(frame, scene).SingleOrDefault(line => line.LineId == cue.TargetLineId && line.CueId == cue.Id)
                ?? throw new PreparedFrameException("InvalidLeadInTimeline", "前奏开始时共享场景没有目标装载：" + cue.Id.Value);
            var association = new LeadInEventTarget(cue, target, unitCount);
            var order = Order(content, target);
            events.Add(new LeadInStarted(association, order, reason));
            for (int step = 1; step < unitCount; step++)
                events.Add(new LeadInStepChanged(association, LeadInTiming.StepBoundary(coreRange, unitCount, step), step, order, reason));
            events.Add(new LeadInCompleted(association, order, reason));
        }
        Dictionary<RubyId, NodeId> rubyNodes = [];
        foreach (var node in scene.Nodes)
            if (node.RubyId is { } rubyId) rubyNodes[rubyId] = node.Id;
        // 候选边界由源／片段／槽位／准备计划产生；可见变化只认共享采样器的真实左右状态。
        long? prevBoundary = null;
        Dictionary<BindingId, FrameLine>? prevAfterLines = null;
        Dictionary<ElementKey, VisibleElement>? prevAfterElements = null;
        foreach (long boundary in boundaries)
        {
            cancellationToken.ThrowIfCancellationRequested();
            var after = LyricSceneSampler.SampleFrame(snapshot, boundary, cancellationToken);
            var afterLinesList = FrameProjection.Lines(after, scene);
            var nextLines = new Dictionary<BindingId, FrameLine>(afterLinesList.Length);
            foreach (var line in afterLinesList) nextLines[line.BindingId] = line;
            var nextElements = Elements(afterLinesList, scene, content, rubyNodes);
            Dictionary<BindingId, FrameLine> previousLines;
            Dictionary<ElementKey, VisibleElement> previousElements;
            if (boundary == 0)
            {
                previousLines = [];
                previousElements = [];
            }
            else if (prevBoundary == boundary - 1 && prevAfterLines is not null && prevAfterElements is not null)
            {
                previousLines = prevAfterLines;
                previousElements = prevAfterElements;
            }
            else
            {
                var before = LyricSceneSampler.SampleFrame(snapshot, boundary - 1, cancellationToken);
                var beforeLinesList = FrameProjection.Lines(before, scene);
                previousLines = new Dictionary<BindingId, FrameLine>(beforeLinesList.Length);
                foreach (var line in beforeLinesList) previousLines[line.BindingId] = line;
                previousElements = Elements(beforeLinesList, scene, content, rubyNodes);
            }
            foreach (var pair in previousLines)
                if (!nextLines.ContainsKey(pair.Key)) events.Add(new BindingLeft(pair.Value, boundary, Order(content, pair.Value), reason));
            foreach (var pair in nextLines)
                if (!previousLines.ContainsKey(pair.Key)) events.Add(new BindingEntered(pair.Value, boundary, Order(content, pair.Value), reason));
            foreach (var pair in previousElements)
                if (!nextElements.ContainsKey(pair.Key)) events.Add(new ElementHidden(pair.Value.Element, boundary, pair.Value.Order, reason));
            foreach (var pair in nextElements)
                if (!previousElements.ContainsKey(pair.Key)) events.Add(new ElementVisible(pair.Value.Element, boundary, pair.Value.Order, reason));
            prevBoundary = boundary;
            prevAfterLines = nextLines;
            prevAfterElements = nextElements;
        }
    }
    private static EventSourceOrder Order(ContentCatalog content, FrameLine line) => new(content.GetBranch(line.BranchId).SourceOrder, content.GetLine(line.LineId).SourceOrder);
    private readonly record struct ElementKey(NodeId Node, BindingId? Binding);
    private sealed record VisibleElement(SceneElementIdentity Element, EventSourceOrder Order);
    private static Dictionary<ElementKey, VisibleElement> Elements(ImmutableArray<FrameLine> lines, SceneCatalog scene, ContentCatalog content,
        Dictionary<RubyId, NodeId> rubyNodes)
    {
        Dictionary<ElementKey, VisibleElement> elements = [];
        void Add(SceneElementIdentity element, EventSourceOrder order)
        {
            // 共享父组只有一个可见身份；真实多个装载则有各自 binding key。
            ElementKey owner = element switch
            {
                SceneElementIdentity.Lyric lyric => new(lyric.NodeId, lyric.Binding.BindingId),
                SceneElementIdentity.Group group => new(group.NodeId, null),
                _ => throw new InvalidOperationException("未知节点身份。"),
            };
            elements.TryAdd(owner, new(element, order));
        }
        void Ancestors(NodeId id)
        {
            NodeId? current = id;
            while (current is { } nodeId)
            {
                var node = scene.GetNode(nodeId);
                if (node.Kind == SceneNodeKind.Group)
                {
                    var order = node.BranchId is { } branch ? new EventSourceOrder(content.GetBranch(branch).SourceOrder) : EventSourceOrder.Global;
                    Add(new SceneElementIdentity.Group(nodeId, node.BranchId), order);
                }
                current = node.ParentId;
            }
        }
        foreach (var line in lines)
        {
            var order = Order(content, line); Add(new SceneElementIdentity.Lyric(line.NodeId, line), order);
            foreach (var ruby in content.GetLine(line.LineId).RubyIds)
            {
                Add(new SceneElementIdentity.Lyric(rubyNodes[ruby], line, ruby), order);
            }
            Ancestors(line.ParentId);
        }
        return elements;
    }
}
