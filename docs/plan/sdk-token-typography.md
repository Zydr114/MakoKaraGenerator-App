# SDK 2.10 扩展计划：歌词 Token 混排与动态换字体

实施基于主线 `430a6a5c`。范围已扩展到编辑器、样式命令与模板。继续支持现有 SDK 2.10.x 效果包。[作者指南](../style-reference/guide-token-typography.md)列出了正式接口、清单权限与可编译示例。

## 一、已确认的行为

| 阶段 | 作者可以做什么 | 布局结果 |
| --- | --- | --- |
| 排版前 | 以歌词 Token 为单位指定字体族、字号，任一项可继承 | 使用最终字体和字号整形，参与行宽、基线、行高、注音和容器适配 |
| 帧求值 | 随时间替换字体族，沿用静态排版确定的字号 | 原字位、基线、行宽、邻字、容器缩放、注音锚点和扫字路径保持不变 |

例如「我／喜欢／你」是三个 Token。效果可把「喜欢」设为 96 px 宋体，其他 Token 继承 72 px 黑体。播放时把「喜欢」换成另一款字体，两个字仍分别使用自己的静态字位和 96 px 字号。替换字形沿原基线水平居中，允许自然溢出及重叠，不压扁、不缩小、不按字位裁切。既有画布边界和显式裁剪继续生效。

多字 Token 共享静态排版声明，无需拆分打轴。保留源文本、Token ID、时间、演唱状态和注音关系。沿用现有字簇目标处理可独立绘制的单字，禁止按 UTF-16 下标切开连字、组合音标或 ZWJ 序列。

**范围边界**　编辑器和元素模板通过现有样式命令设置、恢复字体族和字号。工程 Schema 升至 43，HTTP 合同升至 1.84.0，严格拒绝旧工程，不自动迁移。歌词 Schema 22、模板库 Schema 11 保持不变。SDK 排版声明在工程样式解析后进入只读投影，不写回工程。布局容器继续只负责几何和调度。

## 二、兼容 SDK 2.10.x 的约束

1. 保留包格式 `3`、`sdkVersion: 2.10.x` 和 `skia-ganesh-3.119.4-v2`。沿用 [EffectPackageProfiles](../../backend/src/MakoKaraGenerator.Core/Effects/EffectPackageProfiles.cs) 的主次版本匹配及 [个人库目录](../../backend/src/MakoKaraGenerator.Core/Persistence/LibraryStoragePath.cs) `libraries/sdk-2.10`。旧包无需改清单、源码、资源、修订或重新打包。继续拒绝原先不支持的版本和非法清单。
2. 只新增可选实现的独立接口、类型及无歧义成员。保持 [IPureKaraokeEffect 及泛型入口](../../backend/src/MakoKaraGenerator.Scripting.Abstractions/V2/PureEffect.cs)、既有构造函数、公开签名、程序集绑定和调用语义。不给旧接口增加必实现成员。分别验证旧源码重新编译和旧二进制绑定。
3. 将静态声明、只读查询和帧内换字体分开授权。新写入要求新包显式声明相应 `requires` 和输出范围。旧权限不能隐式取得字体写权。审查现有 `optionalRequires`，避免旧包无意切换回退分支。未使用新能力时沿用原路径，不增加脚本回调、字体解析或排版开销。
4. [Worker 握手](../../backend/src/MakoKaraGenerator.Backend.Hosting/WorkerPackageProfileAdmission.cs) 会比较完整能力集合。宿主、Worker、脚本参考程序集和编译检查须同步更新并随同部署，不放松握手。兼容方向是升级后的宿主运行旧包。旧宿主遇到要求新能力的包，应在能力校验时明确拒绝。
5. 旧包单独运行时固定输入应得到原有几何、事件与画面。与新包叠加时，旧包读取同一份已完成混排的基础几何。动态换字体不改变旧几何查询含义。

## 三、排版前声明与静态整形

### 先确定排版，再开放几何查询

[LoadPure](../../backend/src/MakoKaraGenerator.Scripting/Execution/FrameEffectHost.Pure.cs) 在调用 `Declare` 前已创建源索引，[LayoutAt](../../backend/src/MakoKaraGenerator.Scripting/Projection/PureSourceIndexes.cs) 可查询场景。若在普通 `Declare` 中边查几何边改排版，不同效果可能看到不同的基础行。

独立、可选的排版前入口为 `ITokenTypographyEffect.ConfigureTypography`。先收集全部已授权实例的声明并冻结，再让现有 `Declare`、源索引、编辑参考帧、几何采样和逐帧求值使用同一结果。

1. 只读输入限于写入绑定内的源歌词 Token、参数和确定性种子。禁止读取当前帧、历史和待求解的几何。按固定输入求值，参数、绑定、源内容或资源修订变化时失效。
2. 输出为按来源和绑定限定的稀疏字体族、字号覆盖。验证目标归属、字号为有限正值、字体引用和输出预算。按属性处理冲突，沿用宿主确定性顺序和诊断机制，禁止依赖线程完成顺序。失败时撤回该实例的无效输出。
3. 在实际装载的行样式和预设解析完成后应用覆盖。复用 [ShapeTextRow](../../backend/src/MakoKaraGenerator.Rendering.Skia/SkiaSceneGeometry.TextBlocks.cs) 的字素边界和连续区间合并逻辑。仅在有效排版参数变化处划分整形区间，相同参数跨 Token 一起整形，保留字偶距与连字。跨边界字素采用起始元素的排版。
4. [LineLayout.Compose](../../backend/src/MakoKaraGenerator.Rendering.Skia/SkiaSceneGeometry.TextRun.cs) 合并原文偏移、字位、墨迹和逐单元字体参数。歌词仍保留演唱、逐字覆盖和 Ruby 绘制路径。按底字实际字号计算注音比例和扫字羽化。复核行间距、布局适配、退场副本及预览与导出的一致性。
5. 布局、Ruby、扫字和场景缓存纳入有效区间及字体资源身份。特别检查 [WipeMetricsKey](../../backend/src/MakoKaraGenerator.Rendering.Skia/SkiaSceneGeometry.cs)，仅凭 Token 长度和行级样式无法区分两次混排。无静态差异时复用原整行结果。

## 四、帧内换字体

- **入口**　为 `TextOutput` 增加只接受目标和字体的写入。只读查询提供静态请求字体、实际回退字体和有效字号。先检查绑定、能力、输出声明及 [字簇独立性](../../backend/src/MakoKaraGenerator.Scripting.Abstractions/V2/TextClusters.cs)。跨 Token 共享字簇拒绝局部改写并给出诊断。底字换字体不联动替换注音。
- **替换**　以完整源字簇整形目标字体，继承该字位的字号、字重和斜体。按原分配宽度与新字形组宽度之差的一半平移，保持原基线。一个原始绘制单元可以承载多个新字形，保留原 `DrawUnitId` 与源区间。不得把原字体的 glyph ID 直接交给新字体绘制。下一帧未写入即恢复静态字形。
- **几何**　保持基础布局与原轮廓查询稳定。绘制、描边、阴影、发光、变形、文字表面捕获使用替换字形和实际墨迹。按新墨迹扩展必要的中间表面并计入资源预算，避免溢出部分被内部裁掉。需要替换后轮廓的下游效果通过新增只读查询获取，避免同一阶段读回尚未合成的输出。
- **资源**　复用[会话字体收集](../../backend/src/MakoKaraGenerator.Runtime.Hosting/ProjectRenderSessionFactory.cs)和字体回退。按固定包修订加载角色为 `font` 的文件，SDK 使用字体内部族名，不开放文件路径或原生句柄。按字体身份、静态参数和源字簇做有界缓存，避免逐帧重排整行或污染静态布局缓存。

## 五、实施顺序与验收

每步单独验证、提交。前两步先固定旧包兼容基线。对外公布能力前须打通对应完整路径。

| 步骤 | 交付与验证 |
| --- | --- |
| 1. 冻结兼容基线 | 保留未经修改的 2.10.0、2.10.7 包、原参考程序集编译的测试产物与固定字体画面。记录导入、项目重开、库、Worker、预览和导出结果。 |
| 2. 提取共用整形 | 回归原歌词及富文本字幕。无排版差异时逐字位置、连字、轮廓、扫字和固定环境像素保持一致。 |
| 3. 接入排版前声明 | 验证三 Token 示例、同字不同字号、相同文本不同绑定、Ruby、字距、模板继承、缓存失效、越权和冲突。验证旧包在 `Declare` 中读到最终静态排版。 |
| 4. 接入动态替换 | 固定 72 px，测试「歌」黑体切宋体、窄 `i` 切等宽字体、`ffi` 从一个字形变为多个。逐帧断言字号、原字位、行宽、基线、邻字坐标和扫字路径不变。允许新墨迹越界，验证连续切换和停止写入。 |
| 5. 联合回归与作者文档 | 覆盖旧包单跑、新旧包叠加、随机跳转、退场、字幕共存、捕获、变形、粒子及 Windows/Linux 预览和导出。更新能力表、签名索引与最小示例，记录缺失字体和旧宿主的诊断。 |

兼容验收至少覆盖 `EffectPackageV2AdmissionTests`、`EffectPackageCompilationTests`、`WorkerPackageProfileAdmissionTests`，补充旧程序集加载和真实旧包前后对照。渲染回归以 `CaptionGeometryTests`、`CaptionPaintTests`、`ShapedDrawUnitTests` 为起点。最后执行后端构建与测试、前端类型与单元测试、根测试和合同零漂移检查。任何旧包被迫迁移、未启用新能力时出现行为变化或动态切换引发重排，都阻止交付。
