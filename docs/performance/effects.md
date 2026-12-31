# 特效准备性能记录

## 测试口径

基线为 `22f0930a`。CachyOS，Ryzen AI 9 H 365，.NET 10.0.16，Release。
A、B、C 依次为「メイドノココロハ アヤツリドール」「無意識レクイエム」「ハルハコブネ」。
在独立进程中依次调用 `ProjectStore.LoadContainer`、`ProjectSnapshot.FromProject`、`CompiledProjectEffects.CompileAsync`（含完整资源校验）、`ProjectRenderSessionFactory.CollectFonts`、`SkiaTextLayoutEngine`、`SkiaSceneGeometry` 和 `compiled.CreateFactory`。分开统计建会话 `CreateAsync` 及逐帧 `PrepareAsync`，后者包括真实字体几何、计算脚本和验证输出，不计解码、光栅化、读回或编码。以完整渲染基准判断用户可感知的收益。

测试使用原画幅和原帧率。按主歌词中带时间的行组成数组，共 N 行。每轮 120 帧，每 10 帧选择一行，行下标为 `(N / 3 + 17 * 组号) % N`，从行内时长的 1/3 处开始，按帧率前进并四舍五入到微秒。每个工程独立创建两次会话，每次三轮。用 `GC.GetAllocatedBytesForCurrentThread` 统计串行准备的托管分配量。

## 1. 着色器参数合并

基线通过 `dotnet-trace` 的 `dotnet-sampled-thread-time` 采样，三个工程各 5 轮、每轮 120 帧。合计 1,800 次 Prepare 中，`StyleUpdate.ApplyMaterials` 占 45.1% 的采样时间，`MaterialUniformScopes.Complete` 占 39.5%，两项有重叠。C 的第二次会话末轮每帧约分配 4.1 MB。

- 每次设置 uniform 先调用不可变字典的 `SetItem`，随后又通过公开构造函数逐项复制并重新校验整个字典。改为沿用已校验的字典，增量校验本次写入对应的节点、名称和值。外部传入的可枚举集合仍逐项校验并复制。
- `StyleUpdate.Then` 合并时先生成一套材质替换操作，随后用原始有序操作列表将其覆盖。改成直接接收合并后的有序列表，保留每个历史操作与最终透明度检查。

## 2. 每写一个参数就重算整套材质

前一项优化后，`MaterialUniformScopes.Complete` 仍在每个存活的 uniform 写入前后各重放一次目标上的全部材质操作。单槽内写入 k 个不同参数时，重放量随 k 的平方增长。改为只在该槽的第一项写入前解析一次材质，逐项检查实际拥有者、材质身份、节点、名称和类型，最后一次性附加该槽的有序操作。整材质替换仍清空旧槽，基础字仍在字族之后解析。新增用例覆盖跨实例覆写、末次写入者、错误归属和操作顺序。

为避免 .NET 分层编译切换扭曲单项对比，以下开发中间对照使用 `DOTNET_TieredCompilation=0`，这个开关只用于探针。仅完成第 1 项时，C 第二次会话末轮的平均分配量从 4,599 KB/帧降至 2,653 KB/帧，平均耗时从 4.69 ms 降至 3.39 ms。不同运行的 JIT、温度和调度有波动，最终以同口径反复测试为准。

## 3. 参数校验的临时容器

基线采样中 `GraphBindingBudget.ChargeMaterial` 约占 Prepare 的 5.9%。每个 uniform 在 SDK 写入和宿主归并阶段都需校验预算，原来两次各构造一个只含单项的不可变字典。单项改为直接传入同一个计量函数，保留预算、原生数值范围、取消及纹理检查。空参数导出不再为了比较两个空集合创建哈希表。新增字节额度回归，精确覆盖节点名、参数名和所属包身份。

第 2 项完成后同一口径下，C 的分配量进一步降到 1,663 KB/帧，平均耗时 2.17 ms（相对 4.69 ms 约 2.17 倍）。A、B 的该项收益有限，帧中没有同等密集的 uniform 覆盖。
