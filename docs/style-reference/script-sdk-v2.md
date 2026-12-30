# 脚本 SDK v2 完整 API 参考

[按任务查阅](README.md) · [效果示例](README.md#按效果选择示例) · [类型与成员签名速查](08-api-signature-index.md)

## 目录

本页按章节收录 SDK 2.10 的作者接口。章节中的历史版本号表示接口的引入时间。选择章节标题可直接阅读对应专题，选择小节可定位到具体写法。

## 1. [快速开始](01-manifest-and-basics.md#1-快速开始)

[编写入口](01-manifest-and-basics.md#11-编写入口) · [编写清单](01-manifest-and-basics.md#12-编写清单) · [更新摘要并使用](01-manifest-and-basics.md#13-更新摘要并使用)

## 2. [时间、坐标、颜色与身份](01-manifest-and-basics.md#2-时间坐标颜色与身份)

[时间](01-manifest-and-basics.md#21-时间) · [坐标与矩阵](01-manifest-and-basics.md#22-坐标与矩阵) · [颜色](01-manifest-and-basics.md#23-颜色) · [身份](01-manifest-and-basics.md#24-身份)

## 3. [包清单与能力声明](01-manifest-and-basics.md#3-包清单与能力声明)

[清单字段](01-manifest-and-basics.md#31-清单字段) · [三种导出](01-manifest-and-basics.md#32-三种导出) · [能力名速查](01-manifest-and-basics.md#33-能力名速查)

## 4. [参数、曲线与随机数](01-manifest-and-basics.md#4-参数曲线与随机数)

[参数定义和读取](01-manifest-and-basics.md#41-参数定义和读取) · [曲线](01-manifest-and-basics.md#42-曲线) · [自行构造参数集](01-manifest-and-basics.md#43-自行构造参数集) · [确定性随机](01-manifest-and-basics.md#44-确定性随机) · [SDK 2.2 动画与噪声](01-manifest-and-basics.md#45-sdk-22-动画与噪声)

## 5. [入口与准备数据](02-lifecycle-and-frame.md#5-入口与准备数据)

[生命周期](02-lifecycle-and-frame.md#51-生命周期) · [准备结果](02-lifecycle-and-frame.md#52-准备结果) · [`DeclareContext`](02-lifecycle-and-frame.md#53-declarecontext) · [C# 辅助计算](02-lifecycle-and-frame.md#54-c-辅助计算)

## 6. [源歌词、场景与当前帧](02-lifecycle-and-frame.md#6-源歌词场景与当前帧)

[源歌词目录](02-lifecycle-and-frame.md#61-源歌词目录) · [场景目录](02-lifecycle-and-frame.md#62-场景目录) · [`TextFrame`](02-lifecycle-and-frame.md#63-textframe) · [当前展示与演唱进度](02-lifecycle-and-frame.md#64-当前展示与演唱进度)

## 7. [几何、注音与播放头](03-text-geometry-style-and-exit.md#7-几何注音与播放头)

[歌词混排与动态换字体（SDK 2.10 扩展）](guide-token-typography.md) · [排版接口签名](08-api-signature-index.md#2021-sdk-210-扩展成员)

[手绘字面](guide-custom-glyphs.md) · [字形资源](guide-glyph-resources.md) · [字簇样式](guide-cluster-style.md) · [扫字与附着](guide-sweep-attachment.md) · [笔画与时钟](guide-glyph-helpers.md) · [SDK 2.10 字形与扫字扩展](08-api-signature-index.md#2022-sdk-210-字形与扫字扩展)

[字族与几何字段](03-text-geometry-style-and-exit.md#71-字族与几何字段) · [字簇](03-text-geometry-style-and-exit.md#72-字簇) · [行、标记和组](03-text-geometry-style-and-exit.md#73-行标记和组) · [最终播放头](03-text-geometry-style-and-exit.md#74-最终播放头)

## 8. [文字变换与网格变形](03-text-geometry-style-and-exit.md#8-文字变换与网格变形)

[选择目标](03-text-geometry-style-and-exit.md#81-选择目标) · [仿射与透明度](03-text-geometry-style-and-exit.md#82-仿射与透明度) · [Warp](03-text-geometry-style-and-exit.md#83-warp) · [读取完整映射](03-text-geometry-style-and-exit.md#84-读取完整映射) · [平面投影、倒影与历史轨迹](03-text-geometry-style-and-exit.md#85-平面投影倒影与历史轨迹)

## 9. [填充、描边、阴影、辉光与扫字](03-text-geometry-style-and-exit.md#9-填充描边阴影辉光与扫字)

[两态写入](03-text-geometry-style-and-exit.md#91-两态写入) · [材质与描边](03-text-geometry-style-and-exit.md#92-材质与描边) · [阴影与辉光默认值](03-text-geometry-style-and-exit.md#93-阴影与辉光默认值) · [渐变](03-text-geometry-style-and-exit.md#94-渐变) · [扫字](03-text-geometry-style-and-exit.md#95-扫字) · [读取外观基线](03-text-geometry-style-and-exit.md#96-读取外观基线)

## 10. [图绑定与材质参数](03-text-geometry-style-and-exit.md#10-图绑定与材质参数)

[在脚本中绑定图](03-text-geometry-style-and-exit.md#101-在脚本中绑定图) · [逐帧覆盖材质 uniform](03-text-geometry-style-and-exit.md#102-逐帧覆盖材质-uniform) · [`UniformValue`](03-text-geometry-style-and-exit.md#103-uniformvalue)

## 11. [行退场](03-text-geometry-style-and-exit.md#11-行退场)

[控制退出进度和同槽交接](03-text-geometry-style-and-exit.md#11-行退场) · [查询装载事件](04-timeline-particles-visuals-svg.md#12-时间线与源索引) · [换句时的快门采样](guide-text-replacement-and-shutter.md)

## 12. [时间线与源索引](04-timeline-particles-visuals-svg.md#12-时间线与源索引)

[SDK 2.2 事件查询](04-timeline-particles-visuals-svg.md#120-sdk-22-事件查询) · [读取范围](04-timeline-particles-visuals-svg.md#121-读取范围) · [时间线选择器](04-timeline-particles-visuals-svg.md#122-时间线选择器) · [事件种类与载荷](04-timeline-particles-visuals-svg.md#123-事件种类与载荷) · [源装载](04-timeline-particles-visuals-svg.md#124-源装载) · [基础布局与基础播放头](04-timeline-particles-visuals-svg.md#125-基础布局与基础播放头)

## 13. [粒子计划与粒子数据](04-timeline-particles-visuals-svg.md#13-粒子计划与粒子数据)

[连续发射完整例子](04-timeline-particles-visuals-svg.md#131-连续发射完整例子) · [计划类型](04-timeline-particles-visuals-svg.md#132-计划类型) · [Bridge 与事件爆发](04-timeline-particles-visuals-svg.md#133-bridge-与事件爆发) · [`ParticleSpec` 与默认值](04-timeline-particles-visuals-svg.md#134-particlespec-与默认值) · [身份、出生窗与存活粒子](04-timeline-particles-visuals-svg.md#135-身份出生窗与存活粒子) · [最终锚点的采样策略](04-timeline-particles-visuals-svg.md#136-最终锚点的采样策略)

## 14. [晚期绘制](04-timeline-particles-visuals-svg.md#14-晚期绘制)

[入口与帧](04-timeline-particles-visuals-svg.md#141-入口与帧) · [图元与方法](04-timeline-particles-visuals-svg.md#142-图元与方法) · [声明与批次](04-timeline-particles-visuals-svg.md#143-声明与批次) · [申请接管文字本体（SDK 2.9）](04-timeline-particles-visuals-svg.md#144-申请接管文字本体sdk-29) · [让切片保留外扩样式（SDK 2.10）](04-timeline-particles-visuals-svg.md#145-让切片保留外扩样式sdk-210)

## 15. [图片与 SVG 资源](04-timeline-particles-visuals-svg.md#15-图片与-svg-资源)

[资源目录](04-timeline-particles-visuals-svg.md#151-资源目录) · [SVG 矢量](04-timeline-particles-visuals-svg.md#152-svg-矢量) · [SVG 图集](04-timeline-particles-visuals-svg.md#153-svg-图集)

## 16. [图、shader 与材质包格式](05-image-graph-shader-material.md#16-图shader-与材质包格式)

[完整的材质文件组合](05-image-graph-shader-material.md#161-完整的材质文件组合) · [图字段与节点](05-image-graph-shader-material.md#162-图字段与节点) · [图输入](05-image-graph-shader-material.md#163-图输入) · [程序、uniform 与 child](05-image-graph-shader-material.md#164-程序uniform-与-child) · [合成、旁路与 fallback](05-image-graph-shader-material.md#165-合成旁路与-fallback)

## 17. [音频与背景媒体特征](06-audio-and-media-features.md#17-音频与背景媒体特征)

[音频](06-audio-and-media-features.md#171-音频) · [声明背景媒体查询](06-audio-and-media-features.md#172-声明背景媒体查询) · [查询坐标与时间](06-audio-and-media-features.md#173-查询坐标与时间) · [状态与固定输入](06-audio-and-media-features.md#174-状态与固定输入) · [统计字段](06-audio-and-media-features.md#175-统计字段)

## 18. [编辑、验证与发布](07-limits-and-diagnostics.md#18-编辑验证与发布)

[草稿、编译、试样与打包](07-limits-and-diagnostics.md#18-编辑验证与发布) · [DevKit 命令](README.md#从编辑到验证)

## 19. [规模与诊断参考](07-limits-and-diagnostics.md#19-规模与诊断参考)

[常用规模边界](07-limits-and-diagnostics.md#191-常用规模边界) · [编译提示的处理](07-limits-and-diagnostics.md#192-编译提示的处理) · [常见运行诊断](07-limits-and-diagnostics.md#193-常见运行诊断)

## 20. [完整类型与成员速查](08-api-signature-index.md#20-完整类型与成员速查)

按类型查找[公开签名](08-api-signature-index.md)，或按版本查阅新增接口。

[2.3](08-api-signature-index.md#2014-sdk-23-新类型) · [2.4](08-api-signature-index.md#2015-sdk-24-新类型) · [2.5](08-api-signature-index.md#2016-sdk-25-新类型) · [2.6](08-api-signature-index.md#2017-sdk-26-新类型) · [2.7](08-api-signature-index.md#2018-sdk-27-新类型及扩展成员) · [2.8](08-api-signature-index.md#2019-sdk-28-新类型及扩展成员) · [2.9](08-api-signature-index.md#2020-sdk-29-新类型及扩展成员) · [2.10](08-api-signature-index.md#2021-sdk-210-扩展成员)

## 21. [示例与源码索引](08-api-signature-index.md#21-示例与源码索引)

[可直接参考的官方效果包与开发工具链](08-api-signature-index.md#211-可直接参考的官方效果包与开发工具链) · [维护与进阶阅读](08-api-signature-index.md#212-维护与进阶阅读)
