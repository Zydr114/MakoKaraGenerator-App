# MakoKara 脚本 SDK v2

本参考面向 `.mkfx` 效果包作者。当前 SDK 为 **2.10.0**，只接收 `2.10.x` 清单，包格式为 `3`。C# 示例使用 C# 14 和 .NET 10 脚本参考库。运行脚本效果需要 Vulkan。

第一次写效果包，从[逐字放大示例](01-manifest-and-basics.md#1-快速开始)开始。已有代码可直接查[类型与成员签名](08-api-signature-index.md)，调试时查[编译提示](07-limits-and-diagnostics.md#192-编译提示的处理)和[运行诊断](07-limits-and-diagnostics.md#193-常见运行诊断)。

## 按任务查阅

| 专题 | 适用场景 |
| --- | --- |
| [快速开始、清单与参数](01-manifest-and-basics.md) | 创建第一个控制器，填写 SDK 版本，声明能力，设置时间、坐标、颜色和参数 |
| [入口、准备数据与当前帧](02-lifecycle-and-frame.md) | 区分 `Declare` 和逐帧求值，查询源歌词、装载实例与演唱进度 |
| [文字几何、样式与退场](03-text-geometry-style-and-exit.md) | 选择字族、底字或字簇，修改变换、扫字、描边与材质，处理退场副本 |
| [时间线、粒子与晚期绘制](04-timeline-particles-visuals-svg.md) | 订阅装载事件，发射粒子，接管文字表面，绘制图片或 SVG |
| [图效果、SkSL 与材质](05-image-graph-shader-material.md) | 编写图和着色器，选择采样空间，处理覆盖率与透明输出 |
| [音频与背景媒体特征](06-audio-and-media-features.md) | 读取主音轨频谱和节拍，查询背景区域的颜色与亮度 |
| [验证、预算与诊断](07-limits-and-diagnostics.md) | 发布前检查资源和帧预算，按诊断码定位编译与运行问题 |
| [类型与成员签名速查](08-api-signature-index.md) | 按类型名定位构造器、方法、属性和枚举，查找官方示例与实现源码 |

[全部章节](script-sdk-v2.md) · [官方示例包与工具](08-api-signature-index.md#21-示例与源码索引) · [DevKit CLI](https://github.com/Zydr114/MakoKaraGenerator-MkfxDevKit)

## 按效果选择示例

下表按接口首次引入的版本分类。所有示例均须使用 SDK 2.10.x。对照[能力名速查](01-manifest-and-basics.md#33-能力名速查)填写 `requires`，再声明实际写入的目标与输出。

| 效果 | 示例内容 | 接口版本 |
| --- | --- | --- |
| [字形轮廓与扫字](guide-glyph-outline-and-sweep.md) | 沿实际笔画求扫字交点，识别字孔和轮廓方向 | [SDK 2.3](08-api-signature-index.md#2014-sdk-23-新类型) |
| [局部纹理与连续参数](guide-local-textures-and-uniforms.md) | 让纹理跟随文字，逐目标调整材质参数 | [SDK 2.4](08-api-signature-index.md#2015-sdk-24-新类型) |
| [变形链与自由绘制](guide-deformation-and-drawing.md) | 组合波浪变形，选择图元在文字前后的插入位置 | [SDK 2.5](08-api-signature-index.md#2016-sdk-25-新类型) |
| [临时材质层与字形光照](guide-material-layers-and-lighting.md) | 叠加材质，使用浮点表面、距离场与法线 | [SDK 2.6](08-api-signature-index.md#2017-sdk-26-新类型) |
| [音画联动与粒子](guide-audio-reactive-particles.md) | 把主音轨的节拍和频带信号用于动画与粒子 | [SDK 2.7](08-api-signature-index.md#2018-sdk-27-新类型及扩展成员) |
| [投影、文字表面与残影](guide-projection-and-afterimages.md) | 制作文字倒影，在切镜和重新装载时重置轨迹 | [SDK 2.8](08-api-signature-index.md#2019-sdk-28-新类型及扩展成员) |
| [文字替换、碎散与快门](guide-text-replacement-and-shutter.md) | 申请接管文字，协调退场、换句与多样本曝光 | [SDK 2.9](08-api-signature-index.md#2020-sdk-29-新类型及扩展成员) |
| [留边切片](guide-padded-fragments.md) | 让弯曲的文字切片保留框外描边、阴影和辉光 | [SDK 2.10](08-api-signature-index.md#2021-sdk-210-扩展成员) |
| [歌词混排与动态换字体](guide-token-typography.md) | 按 Token 排版，播放时在原字位切换字体，读取实际绘制轮廓 | [SDK 2.10 扩展](08-api-signature-index.md#2021-sdk-210-扩展成员) |
| [手绘字与分层字面](guide-custom-glyphs.md) | 用笔画、轮廓或位图替换底字，复用原来的扫字时钟 | [SDK 2.10 字形与扫字扩展](08-api-signature-index.md#2022-sdk-210-字形与扫字扩展) |
| [包内字体与字形集](guide-glyph-resources.md) | 按文件和字面索引选字体，按完整字簇匹配图集 | [SDK 2.10 字形与扫字扩展](08-api-signature-index.md#2022-sdk-210-字形与扫字扩展) |
| [字簇两态样式](guide-cluster-style.md) | 分别设置同一词元中各字及注音的填充与描边 | [SDK 2.10 字形与扫字扩展](08-api-signature-index.md#2022-sdk-210-字形与扫字扩展) |
| [随字装饰与扫字遮罩](guide-sweep-attachment.md) | 让图元跟随文字变形，裁出前沿或已唱区域 | [SDK 2.10 字形与扫字扩展](08-api-signature-index.md#2022-sdk-210-字形与扫字扩展) |
| [笔画与时间工具](guide-glyph-helpers.md) | 读取完整字簇、扩展中心线、安排入退场和分段节拍 | [SDK 2.10 字形与扫字扩展](08-api-signature-index.md#2022-sdk-210-字形与扫字扩展) |

<a id="migration"></a>

## 迁移到 2.10

已有 2.10.x 包可原样使用。字体扩展沿用当前包格式和 SDK 版本。使用扩展时请核对宿主、Worker 和开发工具是否支持[新增能力](guide-token-typography.md)。以下步骤适用于 2.10 之前的包。

1. 保留原包和工程副本。App、Worker 和 DevKit 只接收包格式 3、`sdkVersion` 为 `2.10.x`、`shaderProfile` 为 `skia-ganesh-3.119.4-v2` 的清单。2.0～2.9 的包会触发 `PackageProfileMismatch`，内嵌旧包的工程和模板也会受影响。
2. 在源码副本中将 `sdkVersion` 设为 `"2.10.0"`，核对实际使用的 `requires`、`optionalRequires` 和输出。原先走回退分支的可选能力可能已启用。作者自己的 `version` 与 SDK 版本独立。
3. 将 `Mesh.Fragments(r, cols, rows, moves)` 改为 `Mesh.FragmentsPadded(r, r, cols, rows, moves)`。逐片透明度仍是最后一个可选参数。需要覆盖描边或辉光时，按[留边切片](guide-padded-fragments.md)扩大第二个框。
4. 按下方步骤重新验证，再用 `mkfx pack . --strict` 打包。清单和源码变动会产生新修订。工程若已固定旧修订，请先用支持原包的版本处理旧引用，再在副本中导入新版并复查画面。

## 从编辑到验证

在包目录中运行以下 DevKit 命令。先用 `mkfx --version` 核对本机 SDK，再刷新文件摘要并执行严格编译。`verify` 同时检查普通和透明输出。

```bash
mkfx --version
mkfx refresh .
mkfx check . --compile --strict
mkfx verify . --workshop --strict --backend vulkan
```

独立材质如需逐槽验证，在 `verify` 命令后加 `--all-material-slots`。每个兼容槽位独立渲染 300 帧。混合包可同时加 `--all-exports` 遍历导出。
