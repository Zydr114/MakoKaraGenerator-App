# 入口、准备数据与当前帧

[SDK v2 首页](README.md) · [章节目录](script-sdk-v2.md) · [签名速查](08-api-signature-index.md)

区分 `Declare` 和逐帧求值，查询源歌词、装载实例与演唱进度。

[5. 入口与准备数据](#5-入口与准备数据) · [6. 源歌词、场景与当前帧](#6-源歌词场景与当前帧)

## 5. 入口与准备数据

### 5.1 生命周期

固定输入准备时调用一次 `Declare`。对请求时刻，宿主按需要依次执行文字阶段、合成文字结果、解析粒子，再执行晚期绘制阶段。预览跳转、重复取帧和乱序取帧都通过目标歌曲时刻直接求值。

启用[歌词混排](guide-token-typography.md)时，宿主先收集所有已授权实例的 `ConfigureTypography` 声明，再向普通 `Declare` 开放布局查询。静态入口只能读取固定源 Token、参数和种子。播放中的换字体写在 `Evaluate` 中。

| 接口 | 作者实现的方法 |
| --- | --- |
| `IPureKaraokeEffect<TPrepared>` | `TPrepared Declare(DeclareContext source)`；`void Evaluate(in TextFrame frame, TPrepared data, TextOutput output)` |
| `IPureVisualEffect<TPrepared>` | 上述两个方法，加 `void EvaluateVisuals(in VisualFrame frame, TPrepared data, VisualOutput output)` |
| `IPureKaraokeEffect` | 相同入口，准备类型统一写成 `PreparedEffect` |
| `IPureVisualEffect` | 使用 `PreparedEffect` 的晚期入口，搭配非泛型文字入口 |
| `ITokenTypographyEffect` | 在文字入口之外实现 `void ConfigureTypography(TypographyContext source, TypographyOutput output)` |

泛型入口的 `TPrepared` 派生自 `PreparedEffect`，文字与晚期阶段共用同一个准备类型。接口负责泛型与非泛型调用之间的转接。

固定参数、源码、包资源、工程内容、字体布局、分析输入、画布或成片时长变化时，会建立对应的新准备结果。单纯跳转时刻可复用同一准备数据。

### 5.2 准备结果

推荐用 `sealed record` 保存数值、源身份、资源句柄和不可变集合。嵌套成员也使用只读数据。临时计算可使用局部变量、数组和局部集合，结束后转为 `ImmutableArray` 等固定值。

`PreparedEffect` 提供三个可初始化成员：

| 成员 | 默认值 | 用途 |
| --- | --- | --- |
| `Particles` | `ParticleSchedule.Empty` | 连续与事件爆发计划 |
| `VisualOutputs` | `[]` | 晚期绘制的具名输出 |
| `GeometrySampling` | `GeometrySamplingPolicy.Exact` | 粒子最终锚点的几何采样策略 |

没有准备数据时返回 `PreparedEffect.Empty`。在派生记录上用对象初始化器设置上述成员。

`DeclareContext`、帧、输出 writer、`ParticleFrame`、源查询服务和媒体采样服务在各自阶段调用内使用。长期使用的数据以返回的只读值或准备记录保存。

### 5.3 `DeclareContext`

| 成员 | 类型 | 内容 |
| --- | --- | --- |
| `Content` | `ContentCatalog` | 完整源歌词与演唱者目录 |
| `Scene` | `SceneCatalog` | 完整场景目录 |
| `Parameters` | `ParameterValues` | 当前导出的固定参数 |
| `Audio` | `AudioFeatures` | 固定音频分析 |
| `Media` | `MediaQueryCatalog` | 当前导出的背景查询目录 |
| `Resources` | `ResourceCatalog` | 当前包修订的资源 |
| `Seed` | `ulong` | 固定种子 |
| `InstanceId` | `EffectInstanceId` | 当前实例身份 |
| `Random` | `DeterministicRandom` | 固定种子与实例的随机服务 |
| `Timeline` | `TimelineIndex` | 真实源事件索引 |
| `Indexes` | `SourceIndexes` | 时间线、装载、基础布局和基础播放头索引 |
| `CanvasSize` | `Vector2` | 画布逻辑宽高 |
| `ProjectDurationUs` | `long?` | 工程明确设置的成片时长；未设置时为 `null` |

脚本使用同步、确定性的 C# 计算。数学函数、自定义纯辅助方法、明确使用 ordinal 规则的文本比较、局部集合和不可变集合都可用于组织效果。时间、随机、资源和分析数据通过以上输入取得。

### 5.4 C# 辅助计算

以下标准库写法可配合 SDK 组织效果：

| 用途 | 常用写法 |
| --- | --- |
| 数学与插值 | `Math`、`MathF`，例如 `Sin`、`Cos`、`Clamp`、`Min`、`Max` |
| 文本处理 | `Concat`、`Join`、`Substring`、`Replace`、`Trim`、`Split`、`ToLowerInvariant`、`ToUpperInvariant` |
| 文本比较 | `StringComparison.Ordinal` / `OrdinalIgnoreCase`，`StringComparer.Ordinal` / `OrdinalIgnoreCase` |
| 局部集合 | 当前调用内创建的数组、`List<T>`、`Dictionary<TKey,TValue>`、`HashSet<T>` 和 immutable builder |
| 固定集合 | `System.Collections.Immutable`、`System.Collections.Frozen`，用于准备数据或固定查询结果 |
| 筛选与投影 | `Enumerable.Where`、`Select`、`ToArray` 等；排序显式传入 comparer / comparison |
| 向量与矩阵计算 | `System.Numerics` 的向量、矩阵、四元数与复数；SDK 坐标使用本参考的 `Point2` / `Vector2` |

字符串的搜索、前后缀和比较使用带 `StringComparison` 的重载，或字符重载。集合排序及二分查找显式传入比较规则。固定的网格、渐变、材质值和参数集合可在 `Declare` 中建立，逐时刻调用只计算与当前时刻有关的值。

## 6. 源歌词、场景与当前帧

### 6.1 源歌词目录

`source.Content` 提供 `Branches`、`Lines`、`Tokens`、`Ruby` 和 `Performers`。集合保持原始分支、行、行内元素和工程演唱者表的顺序，序号从 0 开始。

| 类型 | 主要字段 |
| --- | --- |
| `SourceBranch` | `Id`、`Name`、`Role`、`SourceOrder`、`LineIds` |
| `SourceLine` | `Id`、`BranchId`、`Text`、`TimeRange?`、`TimingStatus`、`SourceOrder`、`TokenIds`、`RubyIds` |
| `SourceToken` | `Id`、`BranchId`、`LineId`、`Text`、`TimeRange?`、`TimingStatus`、`SourceOrder` |
| `SourcePerformer` | `Id`（`PerformerId`）、`Name`（显示名）、`Color`（`ColorRgba`）、`SourceOrder`（工程演唱者表中的位置） |
| `SourceRuby` | `Id`、`LineId`、`BaseTokenId`、`Text`、`Language?`、`Segments` |
| `SourceRubySegment` | `Id`、`Text`、`TimeRange?`、`TimingStatus` |

查找方法：`GetBranch(id)`、`GetLine(id)`、`GetToken(id)`、`TryGetToken(id, out token)`、`GetRuby(id)`；`FindTokens(text, comparison = StringComparison.Ordinal)` 按文本找元素，比较方式可取 `Ordinal` 或 `OrdinalIgnoreCase`。

`SourceTimingStatus` 为 `Missing`、`Imported`、`Estimated`、`Edited`、`Confirmed`、`Invalid`。可用于执行的定时数据具有有效时间区间；`Missing` 对应空时间。注音片段保留各自的源时间，适合在准备阶段构造与注音同步的动画表。

`SourceBranch`、`SourceLine` 和 `SourceToken` 共有下表所列的演唱者属性。

| 属性 | 含义 |
| --- | --- |
| `PerformerIds`、`PerformerColors` | 继承解析后的身份和颜色。两个不可变数组按标注顺序逐项对应 |
| `HasExplicitPerformers` | 本层有显式标注，包括显式空列表或标注中的身份均已失效 |
| `HasPerformers` | 解析后至少有一位演唱者 |
| `IsChorus` | 解析后有两位或更多演唱者 |

行继承分支，字词继承所在行。工程标注为 `null` 时沿用上层，显式空列表 `[]` 会阻断继承，非空列表使用本层标注。失效身份会被跳过。参与文字效果的内联前奏合成字词继承目标行解析后的身份和颜色，`HasExplicitPerformers` 为 `false`。

已有 SDK v2 包仍可使用原有构造签名。用四参数构造函数创建的 `ContentCatalog` 的 `Performers` 为空。用原有构造函数创建的分支、行和字词也以空演唱者数组和 `false` 标记作为默认值。

| `ContentCatalog` 查询 | 返回值或用途 |
| --- | --- |
| `GetPerformer(id)`、`TryGetPerformer(id, out performer)` | 查找演唱者。未知身份分别抛出 `KeyNotFoundException` 或返回 `false` |
| `GetPerformerIds(id)`、`GetPerformerColors(id)` | 接受 `BranchId`、`LineId` 或 `TokenId`，读取对应目标的身份或颜色。目标不存在时抛出 `KeyNotFoundException`，目标存在且无演唱者时返回空数组 |
| `FindLinesByPerformer(id)`、`FindTokensByPerformer(id)` | 按源顺序返回匹配目标的 ID 数组，无匹配时返回空数组 |
| `HasPerformer(target, id)` | 检查行或字词是否包含指定演唱者，未知目标返回 `false` |
| `SamePerformers(a, b)` | 比较两行或两个字词解析后的演唱者身份与顺序。空序列彼此相等，未知目标抛出 `KeyNotFoundException` |

工程演唱者分色以单向只读数据提供给 `.mkfx`。脚本可据此编写文字样式与晚期绘制效果，SDK 不暴露样式表达式（MSE）。`Declare` 通过 `source.Content` 读取目录，`Evaluate` 和 `EvaluateVisuals` 通过 `frame.Content` 读取同一份固定目录。

### 6.2 场景目录

`source.Scene` 的 `Nodes`、`Programs`、`Clips`、`LeadIns` 描述固定的场景结构：

| 类型 | 字段与含义 |
| --- | --- |
| `SourceNode` | `Id`、`ParentId?`、`Kind`、`Layout`、`ReferenceRatio`、`BranchId?`、`LineId?`、`RubyId?`、`Order` |
| `SourceProgram` | `Id`、`BranchId`、`RootNodeId`、`DefaultNodeId` |
| `SourceClip` | `Id`、`ProgramId`、`ContainerId`、`LineIds`、`TimeRange` |
| `SourceCue` | `Id`、`ProgramId`、`TargetLineId`、`ContainerId`、`Enabled`、`TimeRange?` |

`SceneNodeKind` 为 `Group`、`Text`；`NodeLayoutKind` 为 `None`、`FreeLine`、`SlotSequence`、`TranslationFlow`、`Ruby`。`GetNode(id)` 查询指定节点。运行中某行具体装载到哪个槽位，可从当前帧的 `FrameLine` 读取。

### 6.3 `TextFrame`

`frame.Source` 为该实例的 `DeclareContext`；`frame.TimeUs` 为当前时刻。以下快捷属性与固定输入对应：`Content`、`Parameters`、`Audio`、`Resources`、`Random`、`Timeline`、`Indexes`、`CanvasSize`、`ProjectDurationUs`。

| 其他成员 | 内容 |
| --- | --- |
| `Presentations` | 当前输出绑定内的文字和标记 |
| `LineLoads` | 行的正常装载与退场阶段 |
| `Geometry` | 各字族的基础几何，保留原数组类型 |
| `GeometryIndex`、`Text` | 2.2 起按目标查询基础几何和筛选字簇 |
| `Events` | 2.2 起按订阅查询真实事件，需 `timeline.events.v2` |
| `Clusters` | 当前真实字簇，按目标身份去重 |
| `LineGeometry` | 行基础几何 |
| `MarkGeometry` | 提示文字标记基础几何 |
| `GroupGeometry` | 场景组基础几何 |
| `Baseline` | 静态继承后的外观基线 |
| `Binding` | 当前实例的输出绑定 |
| `OutputMode` | `Opaque` 或 `Transparent` |
| `Media` | 本次调用的背景媒体采样入口 |

文字阶段读取源几何与源样式，宿主随后按实例顺序合成各实例的输出。每次文字调用完整成功返回时发布该次输出。

### 6.4 当前展示与演唱进度

`FramePresentations` 提供 `LinesInBinding`、`TokensInBinding`、`MarksInBinding`，以及真实组目录 `Groups`。

在工程 Schema 43 中，独立文本块的模板绑定保存在节点上。宿主依据导出声明选择 SDK v2 的既有目标。已支持 `node` 的控制器仍接收节点绑定。仅支持 `lines` 或 `tokens` 且能在块内执行的控制器，接收该块对应的行或文字单元。

- 处理整块变换、透明度和组图像图时，从 `TextFrame.GroupGeometry` 取 `GroupTarget`。填充和各层描边也可以使用包材质。
- 仅声明 `node` 绑定的控制器也能读取绑定范围内正在展示的文字。例如，倒影效果可以读取最终文字几何并向 Overlay 绘制，无须额外声明行或单元写入。空块或尚未装载的块没有当前展示行。读取范围不会扩大效果的写入权限。
- 处理文字时，按 `LinesInBinding`、`TokensInBinding` 和 `TextFrame.LineLoads` 读取当前展示。每个非空行有自己的装载。文本块自身的节点绑定可访问本块的展示行，祖先节点需要开启后代范围。工程级歌词效果不会自动扩展到这些行。
- 同一行可有多种字体与字号。样式片段边界不决定动画单元。宿主在整形后合并无法独立移动的连字，脚本应读取真实绘制单元及几何，避免按字符数或首个字号估算。临时行与单元身份仅用于本次工程快照，勿写入工程或解析其前缀。
- 字幕按显示区间装载、隐藏。使用声明的退场时长时，宿主保留隐藏前的几何供效果继续读取。同一时刻最多允许 128 个退出副本，歌词与字幕共用此预算。字幕不提供演唱进度、演唱者和注音。若效果需要这些输入，请检查可用性，或用装载时钟实现入场与退场。

从工程 Schema v36（0.121.0）起，开启 `ParticipateInTextEffects` 的内联前奏单元以合成字词 `__mako_leadin__/{cueId}/{unitIndex}` 出现在 `TokensInBinding` 中，排在同一行的歌词字词之前。遍历字词的现有文字过渡、强调和材质 `.mkfx` 可直接作用于这些单元。开启 `SyncSingingEmphasis` 时，强调效果可读取各单元推进区间的演唱进度，默认进度来源为 `Missing`。SDK 为二进制兼容保留 `MarksInBinding` 和 `TextMarkTarget`，内联前奏在 `MarksInBinding` 中没有条目。

`FrameLine` 包括 `LineId`、`BranchId`、`BindingId`、`NodeId`、`ParentId`、`ProgramId`、可空的 `ClipId` / `CueId`、`DisplayPhase`、`EnterProgress` 和 `Target`。`DisplayPhase` 为 `Preparing`、`Performing`、`Retained`。

`FrameToken` 包括 `TokenId`、`BranchId`、`LineId`、`BindingId`、可空的 `OccurrenceId`、`SourceText`、`Performance`、`WithRuby`、`BaseOnly`。

`PerformanceSample` 的完整字段：

| 字段 | 含义 |
| --- | --- |
| `TimeRange?`、`DurationUs?` | 演唱区间及其时长 |
| `ElapsedUs?` | 相对演唱起点的局部时间，起唱前可为负数 |
| `Progress?` | `[0,1]` 演唱进度 |
| `IsCurrent` | 当前时刻处于演唱半开区间 |
| `IsSung` | 已到演唱终点 |
| `ProgressSource` | `Token`、`RubySegment`、`Line`、`Missing`、`Unavailable` |

展示阶段、入场进度、布局退出进度与演唱进度分别表达各自的动画时钟。常用逐字效果以 `IsCurrent` 和 `Progress` 判断当前字。`FrameMark` 描述真实提示标记，包含 `Target`、`TargetLine`、`ParentId`、`Text`、`IsElapsed`、`AnimationOpacity`。
