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
