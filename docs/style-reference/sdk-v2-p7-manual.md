# SDK 2.8.0 手测 · 投影、文字表面与残影

对照[新增 API](sdk-v2-p7-api.md)。使用包格式 3，示例在 PrismLab 的 `examples/resonance/Echo`。在带 Vulkan 的 DevKit 环境运行 `mkfx verify examples/resonance/Echo --backend vulkan --only-contact-sheet -o .local/echo`。在分开的示例工作树中使用目录的绝对路径。保留两组接触表，分别核对正文与注音。

## 回澜

1. 初次打开后直接定位 3.000 s。应能看见首行文字、下方倒影，切镜前五次采样均消失。跳回 2.980 s 比对 36 ms 间隔的轨迹，再定位 3.080 s，此时仅能看到新镜头中的历史。
2. 将含字孔的歌词和注音并排放在两行，切换不透明背景、透明导出和半尺寸预览。倒影应有透明字孔，原字颜色保持不变。关闭镜像绘制后只减少倒影。把目标改为单个字族，邻字不能进入副本。
3. 在同一相机域放两个相交的文字平面，令其一的 Z 从负变正，检查重叠区前后关系和等深时的稳定顺序。转至侧立、背面并越过近裁剪面，检查裁剪处无拉长的三角形。与网格变形组合，用渐变纹理检查斜视时 UV 是否连续。
4. 让同一行歌词在两个槽位重复装载。普通换句不应消除仍在场的另一行轨迹。新装载不能继承旧对象轨迹。以不同顺序和两个独立会话渲染同一组时刻，比较原始像素。
5. 同时挂载 Tide、逐字材质、入场和退场包，在 1920×1080 检查显存预算、材质异常和共享辉光。检查透明度归零后无虚光。取消再重试同一帧，不能出现半成品。

## 边界和复核

`geometry.history` 允许在 Declare 中声明切镜与等间隔历史，每实例最多 4096 个切镜、32 个不同历史偏移，最大回看 2 秒。非法范围应在准备时失败。历史只重新求值文字与几何，不回放过去的整张画面。表面使用当前时刻的颜色，读取包含下方画面的循环依赖必须失败。

在 backend 目录设置 `MAKO_GPU_SMOKE=1`，运行 `dotnet test tests/MakoKaraGenerator.Rendering.Tests --filter "FullyQualifiedName~Projection|FullyQualifiedName~TextSurface|FullyQualifiedName~GeometryHistory|FullyQualifiedName~SharedGlow|FullyQualifiedName~WarpPixel"`。保存通过、跳过和失败数量。生产脚本宿主需要 Vulkan，CPU 用例检查底层渲染计划。
