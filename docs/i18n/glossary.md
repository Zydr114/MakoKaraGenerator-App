<!-- AUTO-GENERATED FILE — DO NOT EDIT MANUALLY. -->
<!-- Source of truth: docs/i18n/glossary.json -->
<!-- Run `node scripts/sync-glossary-doc.mjs` to regenerate. -->

# MakoKara Generator 多语言术语表与 DNT 规范

> 本文档由 `docs/i18n/glossary.json`（版本 `1.0.0`）自动生成，严禁手工编辑。
> 当前收录 **76** 条核心领域术语、**80** 条 DNT（Do-Not-Translate）保留原词、**14** 个中文禁用同义词规则与 **12** 条显式白名单豁免。

## 1. 核心领域术语对照表

### 卡拉 OK 打轴（18 条）

| ID | 中文基准词 | 标准英文（en-US） | 标准日文（ja-JP） | 中文禁用词 | DNT | 语境与行业依据 |
| :--- | :--- | :--- | :--- | :--- | :---: | :--- |
| `karaoke-timing` | 逐字打轴 / 打轴 | Karaoke Timing / Syllable Timing | タイムタグ打ち / カラオケタイミング | — | 否 | 为歌词逐字或逐拍打上起止时间戳的核心工作流。；依据：Aegisub 官方文档、ニコカラ社区通行术语 |
| `tap-timing` | 打拍 / 连打 | Tap Timing / Beat Tap | タップ打ち / 連打（交互打ち） | — | 否 | 随音乐播放使用 J/K 轮指逐拍推进时间点的操作。；依据：RhythmicaLyrics 与日本打轴工具操作习惯 |
| `close-beat` | 收尾 / 长按收尾 | Close Beat / Release-to-Close | 拍を閉じる / 長押し終了 | — | 否 | 结束当前拍或当前句的演唱时长（按 L 或松开按键），区别于歌曲片尾 Outro。；依据：MakoKara 打轴交互规范（区别于 Outro） |
| `pause-marker` | 停顿标记 | Pause Marker / Phrase-End Cue | 休止マーカー / フレーズ区切り | — | 否 | 句中或句尾乐句停顿处的收尾提示标记（○）。；依据：卡拉 OK 乐句停顿与气口标注规范 |
| `preserve-pitch` | 保调（变速保调） | Preserve Pitch | ピッチ維持（音程保持） | — | 否 | 变速试听时保持音频音高不变的独立开关（基于 Signalsmith Stretch）。；依据：DAW 与 Adobe Premiere Pro 通用术语 |
| `acoustic-timeline-stage` | 覆盖式声学时间轴 | Acoustic Timeline Stage | 音響タイムライン（波形ステージ） | — | 否 | 叠加 Peak/RMS 波形、Mel 频谱、瞬态标记与字幕胶囊的主时间轴视图。；依据：MakoKara 声学时间轴设计规范 |
| `text-unit` | 文本单元 | Text Unit / Lyric Token | テキスト単位 / トークン | `歌词元素`、`词元` | 否 | 面向用户统一表示协议中的 Token（单个可打轴或可设独立样式的字词单元），严禁混用「歌词元素」「词元」。；依据：MakoKara 前端基准文案统一规范 |
| `lyric-track` | 歌词轨 | Lyric Track | 歌詞トラック | `歌词来源` | 否 | 面向用户统一表示协议中的 LyricBranch（主歌词、翻译、罗马音等分支轨），替代混用的「来源 / 轨道 / 分支」。；依据：Aegisub 与 DAW 多轨概念对齐 |
| `beat-undo-preroll` | 整拍撤回回听 | Beat Undo with Pre-Roll | 拍単位やり直し（プリロール再生） | — | 否 | 按退格或 G 撤回上一拍并自动按当前倍速回跳前导时长回听。；依据：DAW Pre-Roll 录音回听术语 |
| `input-latency-calibration` | 按键延迟校准 | Input Latency Calibration | 入力遅延キャリブレーション | — | 否 | 基于硬件音频输出时钟测量并补偿打轴按键延迟的校准向导。；依据：音游与 DAW 音频延迟校准通行术语 |
| `timing-click-sound` | 打轴按键音 | Timing Click Sound | 打鍵クリック音 | — | 否 | 本地多音聚音的打轴节拍反馈音（木块 / 短滴 / 清铃）。；依据：DAW Metronome Click 术语 |
| `full-text-quick-edit` | 全文快编 | Full-Text Quick Edit | 全文クイック編集 | — | 否 | 以纯文本或多栏分屏快速批量编辑整首歌词并尽量保留已有时间与注音的模式。；依据：MakoKara 歌词工作区三种模式规范 |
| `performer-color-coding` | 演唱者分色 | Performer Color Coding | パート別色分け（歌唱者カラー） | — | 否 | 按演唱者表对歌词轨、行或文本单元分配角色标识与对应配色。；依据：ニコカラ合唱パート色分け通行称谓 |
| `onset-marker` | 瞬态标记 | Onset Marker | オンセットマーカー（アタック検出） | — | 否 | 基于 Spectral Flux 检测的音头瞬态竖线标记，支持吸附瞬态。；依据：MIR（音乐信息检索）与 DAW 瞬态检测标准 |
| `f0-pitch-contour` | 人声音高轮廓 | Vocal Pitch Contour (F0) | ボーカル音高カーブ（F0） | — | 否 | 声学时间轴上叠加的人声基频（F0）追踪曲线。；依据：语音信号处理与音高分析标准 |
| `vocal-focus-filter` | 人声聚焦滤波 | Vocal Focus Filter | ボーカル帯域フィルター | — | 否 | 将波形与频谱聚焦于 250Hz–3.8kHz 人声主要频带的带通滤波。；依据：音频工程带通滤波术语 |
| `fixed-playhead` | 固定播放头 | Fixed Playhead | 再生ヘッド固定 | — | 否 | 播放时保持播放头固定在时间轴锚点、由波形背景连续滚屏的模式。；依据：DaVinci Resolve 与 Logic Pro 滚屏术语 |
| `background-analysis-process` | 后台分析进程 | Background Analysis Process | バックグラウンド解析プロセス | `声学分析 Worker` | 否 | 面向普通用户描述声学分析后台运行环境，替代裸露的 Web Worker / Worker 工程词。；依据：面向创作者的友好文案规范 |

### 画面编排与前奏（12 条）

| ID | 中文基准词 | 标准英文（en-US） | 标准日文（ja-JP） | 中文禁用词 | DNT | 语境与行业依据 |
| :--- | :--- | :--- | :--- | :--- | :---: | :--- |
| `lead-in-countdown` | 前奏倒计时 | Lead-in Countdown / Lead-in Cue | カウントダウン（リードイン表示） | `前奏字体` | 否 | 开场或长间奏后提示起唱的倒计时指示模块；紧凑标签统一使用「前奏提示」，避免混用零散的「前奏」「倒计时」。；依据：Aegisub Lead-in 与ニコカラ カウントダウン习惯 |
| `lead-in-compact-label` | 前奏提示 | Lead-in Cue | リードイン表示 | — | 否 | 工具栏按钮与紧凑徽标中表示「前奏倒计时」的简短称谓。；依据：MakoKara 紧凑 UI 标签规范 |
| `countdown-pending-elapsed` | 待唱 / 已过 | Pending / Elapsed States | 待機中 / 経過済み | `未到（待唱状态）`、`已过（点亮 / 填充状态）` | 否 | 前奏倒计时专属双态命名，与主歌词的「未唱 / 已唱」区分且不带括号叠加解释。；依据：MakoKara 倒计时状态机与双态命名规范 |
| `scene-structure-tree` | 画面结构树 | Scene Structure Tree | シーン構成ツリー | — | 否 | 编排页中管理组、自动布局容器、轮换槽位容器与文本块的层级树。；依据：After Effects / NLE 场景树通用术语 |
| `slot-sequence` | 轮换槽位容器 | Alternating Slot Container | 交互スロットコンテナ | — | 否 | 对应协议中的 SlotSequence，用于经典卡拉 OK 双行或多行交替预显排布。；依据：卡拉 OK 双行轮换排版术语 |
| `stack-container` | 堆叠容器 | Stack Container | スタックコンテナ | — | 否 | 支持横向或纵向排列并按九宫格对齐子项的布局容器（Stack）。；依据：UI 布局与 Motion 模板通用术语 |
| `orchestration-clip` | 片段 | Clip | クリップ | — | 否 | 将连续歌词行划为独立编排单元并指派到指定容器的分段对象。；依据：NLE 与轨道剪辑标准术语 |
| `quick-layout-preset` | 快速布局 | Quick Layout Preset | クイックレイアウト | — | 否 | 一键套用经典双行、单行居中、底部滚动等编排结构的预设方案。；依据：MakoKara 编排工作区规范 |
| `karaoke-double-smart-layout` | 卡拉 OK 双行智能布局 | Smart Dual-Line Karaoke Layout | カラオケ2行スマートレイアウト | — | 否 | 短句分别围绕画面宽度 35% 与 65% 排列、长句自动回归外侧安全边距的算法。；依据：卡拉 OK 双行视觉平衡设计规范 |
| `reveal-mode` | 揭示时机 | Reveal Timing | 先行表示タイミング | — | 否 | 控制下一句歌词在开唱前何时预显的槽位调度策略。；依据：卡拉 OK 字幕预显（Lead-in Reveal）术语 |
| `retention-policy` | 滞留策略 / 保留到 | Retention Policy | 残存ポリシー（表示維持） | — | 否 | 控制一句歌词唱完后何时退场或被同槽新句替换的调度策略。；依据：MakoKara 槽位调度规范 |
| `safe-area-guides` | 画面辅助线 / 安全区 | Canvas Guides / Safe Area | 画面ガイド / セーフエリア | — | 否 | 预览画布中可切换的中心线、5% 动作安全区与 10% 字幕安全区参考线。；依据：SMPTE / 广播电视字幕安全区标准 |

### ASS 与 MKFX（16 条）

| ID | 中文基准词 | 标准英文（en-US） | 标准日文（ja-JP） | 中文禁用词 | DNT | 语境与行业依据 |
| :--- | :--- | :--- | :--- | :--- | :---: | :--- |
| `ruby-furigana` | 注音 / Ruby | Ruby / Furigana | ルビ / 振り仮名 | — | 否 | 附着于基准字词上方的读音标注，支持日语假名与多语种注音。；依据：W3C TTML2 Ruby 规范与ニコカラ通行称谓 |
| `beat-grouping-preset` | 分拍方案 | Beat Grouping Preset | 拍割りプリセット | — | 否 | 自动切分与注音时的合拍预设（标准卡拉 OK / 紧凑演唱拍 / 传统逐字）。；依据：日语 Mora 合拍与卡拉 OK 打轴规范 |
| `inline-ruby-kasuga` | 内联注音（春日向语法） | Inline Ruby (Kasuga Syntax) | インラインルビ（Kasuga 記法） | — | 否 | 使用 {正文\|读音} 语法在全文快编中内联编辑注音，保留 Kasuga 原词。；依据：Kasuga 注音语法规范 |
| `style-template` | 样式模板（.mktpl） | Style Template (.mktpl) | スタイルテンプレート（.mktpl） | — | 否 | 可复用与导入导出的外观与效果配方模板文件，支持五层继承。；依据：MakoKara 模板继承架构规范 |
| `mako-style-expression` | 样式表达式（MSE / .fx） | Mako Style Expression (MSE / .fx) | Mako スタイル式（MSE / .fx） | — | 否 | 按演唱者与渲染情境动态求值颜色与参数的表达式语言；仅紧凑徽标使用 fx。；依据：MakoKara MSE 语言规范 |
| `mkfx-effect-package` | MKFX 效果包（.mkfx） | MKFX Effect Package (.mkfx) | MKFX エフェクトパッケージ（.mkfx） | — | 是 | 包含 SkSL 材质、ImageGraph 与 C# 控制器的可编程 GPU 效果包；MKFX 保留原词。；依据：MakoKara SDK v2 品牌与包格式规范 |
| `workshop-300-frame-validation` | 300 帧准入验证 | 300-Frame Workshop Validation | 300フレーム品質検証 | — | 否 | 1920×1080 30fps 共 5 秒（150 帧不透明 + 150 帧透明）的效果包工坊质量检验。；依据：MakoKara 官方工坊与 MkfxDevKit verify --workshop 规范 |
| `pronunciation-dictionary-manager` | 发音词典管理 | Pronunciation Dictionary Manager | 発音辞書管理 | — | 否 | 统一管理日语分词（NAIST-jdic）、自定义读音与英文发音（CMUdict）的三页签面板。；依据：自然语言词典管理工具通行术语 |
| `custom-reading` | 自定义读音 | Custom Reading | カスタム読み | — | 否 | 优先于系统词典的用户自定义词条读音与分拍规则。；依据：日语 IME 与注音工具通行术语 |
| `japanese-mora-rules` | 日语合拍细则 | Japanese Mora Grouping Rules | 日本語拍まとめ詳細ルール | — | 否 | 控制促音、拗音、长音、拨音等 7 项日语假名合拍行为的细分开关。；依据：日语语音学 Mora 与卡拉 OK 打轴习惯 |
| `language-detection-override` | 语言识别覆盖 | Language Detection Override | 言語判定の上書き | — | 否 | 按工程、歌词轨或单句显式指定语言以覆盖自动语言识别。；依据：国际化语言覆盖通用术语 |
| `template-inheritance` | 五层样式继承 | Five-Layer Style Inheritance | 5階層スタイル継承 | — | 否 | 按工程默认 → 歌词轨 → 节点 → 片段 → 单行 → 文本单元逐层覆盖的继承体系。；依据：CSS 级联与 MakoKara 样式继承规范 |
| `effect-market` | 效果市场 | Effect Market | エフェクトマーケット | — | 否 | 顶栏独立的 MKFX 在线效果浏览、筛选、收藏与一键安装页面。；依据：MakoKara 官方市场产品命名 |
| `draft-workshop` | 样式库工坊 / 草稿工坊 | Draft Workshop | エフェクト工房（ドラフトワークショップ） | — | 否 | 内置 CodeMirror 6 编辑器、实时流试样与单帧成本剖析的特效调试工作区。；依据：MakoKara 样式库工坊文档 |
| `single-frame-cost-profiling` | 单帧成本剖析 | Single-Frame Cost Profiling | 単一フレーム負荷プロファイリング | — | 否 | 拆解渲染引擎（Worker）各阶段耗时、宿主进程（Host）开销与脚本调用的专业剖析面板。；依据：图形渲染性能剖析（Frame Profiling）术语 |
| `loss-assessment-plan` | 损失评估计划 | Export Loss Assessment | エクスポート損失評価 | — | 否 | 歌词导出前展示目标格式无法无损保留的特性清单，避免静默丢弃数据。；依据：MakoKara 歌词导出合同与交互规范 |

### 外观与渲染（16 条）

| ID | 中文基准词 | 标准英文（en-US） | 标准日文（ja-JP） | 中文禁用词 | DNT | 语境与行业依据 |
| :--- | :--- | :--- | :--- | :--- | :---: | :--- |
| `unsung-sung-states` | 未唱 / 已唱双态 | Unsung / Sung States | 歌唱前 / 歌唱後（未唱 / 既唱） | — | 否 | 主歌词双态外观标准命名；前奏倒计时独立使用「待唱 / 已过」。；依据：Aegisub Primary/Secondary 与ニコカラ歌唱前/後习惯 |
| `karaoke-wipe` | 扫字 | Karaoke Wipe / Sweep | ワイプ（カラオケワイプ） | `擦除`、`擦除与高亮` | 否 | 对应 ASS \kf 逐字扫色推进效果，全仓统一使用「扫字」替代「擦除」。；依据：ASS \kf 规范与ニコカラ ワイプ通行术语 |
| `wipe-feathering-highlight` | 扫字羽化 / 扫字线高亮 | Wipe Feathering / Wipe Edge Highlight | ワイプのぼかし / ワイプ境界ハイライト | — | 否 | 控制扫字边界柔化宽度（硬边为 Hard Edge）与扫字前沿亮带的样式参数。；依据：视频合成 Feathering 与卡拉 OK 扫字前沿规范 |
| `oklch-hue-path` | OKLCH 色空间与色相路径 | OKLCH Color Space & Hue Interpolation Path | OKLCH 色空間・色相補間経路 | — | 否 | 感知均匀色空间渐变插值及较短/较长/递增/递减 4 种色相路径；OKLCH 保留原词。；依据：W3C CSS Color Module Level 4 标准 |
| `multi-layer-outline` | 多层描边 | Multi-Layer Outline | 多層縁取り | — | 否 | 未唱与已唱两态各自支持最多 4 层由内向外的独立描边。；依据：字幕排版与 Adobe/AviUtl 縁取り通行称谓 |
| `outer-glow` | 辉光 / 静态外辉光 | Outer Glow | 光彩（外側） | `发光` | 否 | 保持全仓已一致的「辉光」，禁止混用「发光」。；依据：Adobe Photoshop / After Effects Outer Glow 官方译法 |
| `linear-premultiplied-alpha` | 线性预乘 Alpha（RGBA16F） | Linear Premultiplied Alpha (RGBA16F) | リニア・プリマルチプライドアルファ（RGBA16F） | — | 否 | GPU 渲染管线中避免黑边与半透明偏色的线性空间预乘合成格式。；依据：After Effects 与 DaVinci Resolve 合成标准 |
| `shutter-motion-blur` | 快门运动模糊 / 运动模糊 | Shutter Motion Blur / Motion Blur | シャッターモーションブラー / モーションブラー | `动态模糊` | 否 | 保持全仓已一致的「运动模糊」，禁止混用「动态模糊」。；依据：Adobe After Effects 与 DaVinci Resolve 官方译法 |
| `transparent-overlay-alpha` | 透明叠加 / 透明通道 | Transparent Overlay / Alpha Channel | 透過オーバーレイ / アルファチャンネル | — | 否 | 移除工程背景并输出带 Alpha 通道的字幕素材（VP9 Alpha / Animation / ProRes 4444）。；依据：FFmpeg 与 NLE Alpha Channel 标准术语 |
| `render-engine` | 渲染引擎 | Render Engine | レンダーエンジン | `渲染 Worker` | 否 | 面向普通用户的预览/渲染后端进程称谓，替代裸露的「渲染 Worker」。；依据：面向创作者的友好文案规范 |
| `procedural-package-material` | 程序化包材质 | Procedural Package Material | プロシージャルパッケージマテリアル | — | 否 | 由 .mkfx 效果包提供的 SkSL 着色器材质，可绑定至文字填充或描边槽位。；依据：实时着色器材质系统术语 |
| `drop-shadow` | 投影阴影 / 阴影 | Drop Shadow | ドロップシャドウ | — | 否 | 支持纯色/渐变、无模糊硬边与外扩张的字幕投影效果。；依据：CSS 与 Adobe 图形软件标准术语 |
| `fallback-font-chain` | 回退字体链 | Fallback Font Chain | フォールバックフォントチェーン | — | 否 | 主字体缺字时按顺序回退查找的字体列表。；依据：CSS Fonts 与 HarfBuzz 排版标准 |
| `eyedropper-frame-picker` | 成片吸管 | Frame Eyedropper | プレビュースポイト | — | 否 | 直接从冻结的成片预览帧像素中吸取颜色的取色工具。；依据：设计工具 Eyedropper / スポイト标准称谓 |
| `sparse-style-override` | 稀疏样式覆写 | Sparse Style Override | スパーススタイル上書き | — | 否 | 仅记录与上级模板存在差异的属性值，其余属性继续沿用继承。；依据：MakoKara 外观检查器架构规范 |
| `schema-version-badge` | 格式版本（Schema vN） | Format Version (Schema vN) | フォーマットバージョン（Schema vN） | — | 否 | 工程设置中展示工程持久化版本时统一带 v 前缀（如 Schema v43），避免裸露工程词。；依据：MakoKara 工程格式版本展示规范 |

### 音频矩阵与导出（14 条）

| ID | 中文基准词 | 标准英文（en-US） | 标准日文（ja-JP） | 中文禁用词 | DNT | 语境与行业依据 |
| :--- | :--- | :--- | :--- | :--- | :---: | :--- |
| `two-stage-vocal-separation` | 两阶段人声与和声分离 | Two-Stage Vocal & Harmony Separation (MDX-Net) | 2段階ボーカル・コーラス分離（MDX-Net） | — | 否 | 阶段 1 分离伴奏与人声，阶段 2 拆分和声与主唱的离线推理流程；保留 MDX-Net 原词。；依据：UVR（Ultimate Vocal Remover）社区标准流程 |
| `multi-track-pitch-matrix` | 多音轨与调性矩阵 | Multi-Track & Pitch Matrix | マルチトラック・キー変更マトリクス | — | 否 | 音轨配方与升降半音组合形成的批量导出矩阵配置。；依据：ニコカラ多音轨与升降调视频制作习惯 |
| `audio-track-recipe` | 音轨配方（原唱 / 留和声伴奏 / 纯伴奏 / 弱导唱） | Audio Track Recipe (Original / Off-Vocal w/ Harmony / Instrumental / Guide Vocal) | 音声トラック構成（オンボーカル / コーラス入りオフボーカル / 純インスト / ガイドボーカル） | `OnVocal`、`OffVocal` | 否 | 中文界面统一使用纯中文「原唱 / 留和声伴奏 / 纯伴奏 / 弱导唱」，避免中英混排 OnVocal/OffVocal；日文严格遵循ニコカラ称谓。；依据：日本ニコカラ社区通行称谓与中文基准纯化规范 |
| `formant-preservation` | 共振峰保留 | Formant Preservation | フォルマント保持 | — | 否 | 人声升降调时保持声道共振峰特征以减少「花栗鼠效应」的音频处理选项。；依据：Rubber Band R3 变调引擎标准术语 |
| `original-vocal-track` | 原唱 | Original | オンボーカル | — | 否 | 保留原曲人声与伴奏的音轨配方。；依据：卡拉 OK 与ニコカラ通行术语 |
| `backing-harmony-track` | 留和声伴奏 | Off-Vocal w/ Harmony | コーラス入りオフボーカル | — | 否 | 去除主唱、保留伴奏与和声的音轨配方。；依据：ニコカラ コーラス入りオフボーカル标准称谓 |
| `pure-instrumental-track` | 纯伴奏 | Instrumental | 純インスト | — | 否 | 不含主唱与和声的纯器乐伴奏音轨配方。；依据：音乐制作与ニコカラ通行称谓 |
| `guide-vocal-track` | 弱导唱 | Guide Vocal | ガイドボーカル | — | 否 | 伴奏叠加和声与可调低音量主唱的练唱辅助音轨配方。；依据：卡拉 OK 机（DAM / JOYSOUND）ガイドボーカル标准称谓 |
| `semitone-pitch-shift` | 升降半音 / 变调 | Pitch Shift (Semitones) | キー変更（半音） | — | 否 | 按半音（±3 / ±6 / ±12）调整导出音轨调性的参数。；依据：音乐理论与卡拉 OK キー変更术语 |
| `single-file-multi-track` | 单文件多音轨 | Single File (Multi-Track) | 単一ファイル・マルチトラック | — | 否 | 将多种音轨配方与调性封装进同一视频文件供播放器切轨的输出模式。；依据：FFmpeg 多音轨容器封装术语 |
| `multiple-videos-to-folder` | 多个视频到目录 | Multiple Videos to Folder | 複数動画をフォルダへ書き出し | — | 否 | 桌面端视频画面仅渲染一次、按音轨矩阵复合成多个独立视频文件的批量输出模式。；依据：MakoKara 桌面端批量混流导出规范 |
| `hardware-encoder` | 硬件编码器 | Hardware Encoder | ハードウェアエンコーダー | — | 否 | 按编码格式探测可用的 NVENC / VAAPI / QSV / AMF 硬件视频编码器。；依据：FFmpeg 硬件加速编码规范 |
| `export-preflight-check` | 导出前预检 | Export Preflight Check | 書き出し前チェック | — | 否 | 导出前自动检查画布尺寸、帧率、歌词时间完整性、音轨与背景媒体的门禁检查。；依据：出版与视频导出 Preflight 通用术语 |
| `project-archive` | 单文件归档工程（.mkgproj） | Single-File Archive Project (.mkgproj) | 単一ファイルプロジェクト（.mkgproj） | — | 否 | 以 ZIP 容器打包歌词、编排、样式与引用的单文件工程格式；保留 .mkgproj 原词。；依据：MakoKara 工程存储架构规范 |

## 2. DNT（Do-Not-Translate 保留原词）清单

以下专有名词、协议标识、文件扩展名与算法/编解码器名称在英文与日文界面中必须保留拉丁原文，不得音译、意译或改写大小写。CI 校验脚本（`pnpm run check:glossary`）将自动保护此清单。

### 产品与生态（9 项）

| 保留原词 | 说明 |
| :--- | :--- |
| `MakoKara Generator` | 官方产品全称 |
| `MKFX` | 可编程特效系统与格式简称 |
| `.mkfx` | MKFX 效果包扩展名 |
| `.mkgproj` | 单文件工程扩展名 |
| `.mktpl` | 样式模板扩展名 |
| `MSE` | Mako Style Expression 缩写 |
| `.fx` | 样式表达式文件与紧凑徽标后缀 |
| `makokara://` | 桌面端深链协议头 |
| `MkfxDevKit` | 官方开发者工具链名称 |

### 字幕与歌词格式（14 项）

| 保留原词 | 说明 |
| :--- | :--- |
| `ASS` | Advanced SubStation Alpha 格式 |
| `SSA` | SubStation Alpha 格式 |
| `TTML` | Timed Text Markup Language |
| `TTML2` | W3C TTML2 规范 |
| `AMLL` | Apple Music-like Lyrics 扩展格式 |
| `LRC` | LRC 歌词格式 |
| `ELRC` | Enhanced LRC 格式 |
| `SRT` | SubRip 字幕格式 |
| `WebVTT` | Web Video Text Tracks 格式 |
| `VTT` | WebVTT 简称与扩展名 |
| `UltraStar` | UltraStar 卡拉 OK 格式 |
| `NicoKaraMaker 3` | 日本卡拉 OK 字幕工具名 |
| `.kra` | NicoKaraMaker 工程/歌词扩展名 |
| `Kasuga` | 春日向注音语法专有名称 |

### 渲染、着色与色彩（16 项）

| 保留原词 | 说明 |
| :--- | :--- |
| `Vulkan` | 跨平台 GPU 图形 API |
| `Skia` | 2D 图形渲染引擎 |
| `SkSL` | Skia 着色语言 |
| `HarfBuzz` | 文本塑形引擎 |
| `ImageGraph` | 声明式图像合成图 API |
| `Alpha` | 透明度通道专有术语 |
| `RGBA16F` | 半精度浮点四通道像素格式 |
| `OKLCH` | W3C CSS Color 4 感知色空间 |
| `HSV` | 色相-饱和度-明度色空间 |
| `RGB` | 红绿蓝色彩空间 |
| `HEX` | 十六进制颜色表示 |
| `SVG` | 可缩放矢量图形格式 |
| `DMA-BUF` | Linux 内核零拷贝共享缓冲区机制 |
| `SHM` | 共享内存传输模式 |
| `GPU` | 图形处理器缩写 |
| `CPU` | 中央处理器缩写 |

### 编解码、容器与硬件加速（24 项）

| 保留原词 | 说明 |
| :--- | :--- |
| `MP4` | MPEG-4 Part 14 视频容器 |
| `MOV` | QuickTime 视频容器 |
| `WebM` | WebM 开放视频容器 |
| `H.264` | AVC 视频编码标准 |
| `H.265` | HEVC 视频编码标准 |
| `HEVC` | High Efficiency Video Coding |
| `VP9` | VP9 视频编码 |
| `QuickTime Animation` | 支持透明通道的 RLE 无损编码 |
| `ProRes 4444` | Apple 带透明通道高质量中间编码 |
| `AAC` | Advanced Audio Coding |
| `Opus` | Opus 音频编码 |
| `PCM` | 脉冲编码调制无损音频 |
| `WAV` | Waveform 音频容器 |
| `MP3` | MPEG-1 Audio Layer III |
| `FLAC` | 无损音频编码格式 |
| `OGG` | Ogg 多媒体容器 |
| `NVENC` | NVIDIA 硬件编码器 |
| `VAAPI` | Linux Video Acceleration API |
| `AMF` | AMD Advanced Media Framework |
| `QSV` | Intel Quick Sync Video |
| `DirectML` | Windows 硬件机器学习加速层 |
| `CoreML` | Apple 硬件机器学习框架 |
| `WebGPU` | WebGPU 硬件加速后端 |
| `ONNX` | Open Neural Network Exchange 模型格式 |

### 词典与音频算法（17 项）

| 保留原词 | 说明 |
| :--- | :--- |
| `NAIST-jdic` | 日语形态学分析词典名 |
| `CMUdict` | 卡内基梅隆英文发音词典 |
| `Unihan` | Unicode 汉字数据库 |
| `Kuromoji` | 日语分词器名称 |
| `MDX-Net` | 音源分离神经网络架构名 |
| `UVR-MDX-NET Inst HQ 3` | 阶段 1 人声/伴奏分离模型名 |
| `UVR MDXNET KARA 2` | 阶段 2 主唱/和声分离模型名 |
| `Rubber Band R3` | 高精度音频变速变调库名 |
| `Signalsmith Stretch` | 频域保调变速算法库名 |
| `Mel` | 梅尔频率刻度 |
| `STFT` | 短时傅里叶变换缩写 |
| `Peak` | 波形峰值指标 |
| `RMS` | 均方根能量指标 |
| `F0` | 基频符号 |
| `SHA-256` | 完整性校验哈希算法 |
| `UTF-16` | Unicode 编码标准 |
| `BCP-47` | IETF 语言标签标准 |

## 3. 显式白名单豁免清单

| 文件 / Key | 豁免词 | 豁免原因 |
| :--- | :--- | :--- |
| `frontend/src/editor/model/orchestration-lead-ins.ts` | `擦除` | BlinkThenErase 为倒计时图形的逐个擦除消失动画模式，非主歌词扫字（Wipe）概念。 |
| `frontend/src/editor/lyrics/LyricsStageCanvas.tsx` | `词元` | 历史歌词画布内部多处高频文案，待后续全仓 i18n 文案抽离阶段统一收敛为「文本单元」。 |
| `frontend/src/editor/lyrics/LyricsToolbar.tsx` | `词元` | 历史歌词工具栏提示文案，待后续全仓 i18n 文案抽离阶段统一收敛为「文本单元」。 |
| `frontend/src/editor/lyrics/PhoneticsPlanPreview.tsx` | `词元` | 历史注音切分预览文案，待后续全仓 i18n 文案抽离阶段统一收敛为「文本单元」。 |
| `frontend/src/editor/lyrics/edit-selection.ts` | `词元` | 历史选区摘要标签，待后续全仓 i18n 文案抽离阶段统一收敛为「文本单元」。 |
| `frontend/src/editor/model/performers.ts` | `词元` | 历史演唱者选区摘要标签，待后续全仓 i18n 文案抽离阶段统一收敛为「文本单元」。 |
| `frontend/src/editor/model/line-split.ts` | `词元` | 历史断行校验错误文案，待后续全仓 i18n 文案抽离阶段统一收敛为「文本单元」。 |
| `frontend/src/editor/lyrics/PhoneticsPopover.tsx` | `词元` | 历史注音冲突诊断文案，待后续全仓 i18n 文案抽离阶段统一收敛为「文本单元」。 |
| `frontend/src/editor/phonetics/kuromoji-reanalysis.ts` | `词元` | 历史日语重切分诊断文案，待后续全仓 i18n 文案抽离阶段统一收敛为「文本单元」。 |
| `frontend/src/editor/phonetics/planner.ts` | `词元` | 历史注音规划跳过诊断文案，待后续全仓 i18n 文案抽离阶段统一收敛为「文本单元」。 |
| `frontend/src/editor/phonetics/snapshots.ts` | `词元` | 历史快照校验诊断文案，待后续全仓 i18n 文案抽离阶段统一收敛为「文本单元」。 |
| `frontend/src/editor/workspace/Workspace.tsx` | `词元` | 历史工作区补注提示文案，待后续全仓 i18n 文案抽离阶段统一收敛为「文本单元」。 |

## 4. 术语维护与白名单豁免流程

### 4.1 新增或修订术语

1. 编辑唯一真值源 `docs/i18n/glossary.json`：补充或更新 `id`、`category`、`zh`、`en`、`ja`、`forbidden_zh`、`dnt`、`context` 与 `authority_basis` 字段。
2. 运行同步脚本重新生成只读查阅文档：
   ```bash
   node scripts/sync-glossary-doc.mjs
   ```
3. 运行全套术语与 DNT 校验确认零冲突、零漂移：
   ```bash
   pnpm run check:glossary
   ```
4. 在 PR 描述中注明变更的术语 ID、行业依据及受影响的前端文案或语言包键名，经评审后合入。

### 4.2 申请白名单豁免

若某条文案因合法多义词（例如“擦除动画模式”而非“卡拉 OK 扫字”）或历史迁移期需要临时豁免禁用词/DNT 检查，可选择以下两种显式方式之一：

- **行内注释豁免（推荐用于单行多义词）**：在对应源码行尾或上一行添加 `// glossary-ignore: <词条>`（或 `/* glossary-ignore: <词条> */`），并简述原因。
- **配置白名单豁免（适用于整文件或 JSON 资源 Key）**：在 `docs/i18n/glossary.json` 的 `whitelist` 数组中添加 `{ "file": "<相对路径>", "key": "<可选资源键>", "term": "<豁免词>", "reason": "<豁免理由>" }`，并运行 `node scripts/sync-glossary-doc.mjs` 同步本文档。

### 4.3 CI 门禁校验命令

```bash
# 校验 docs/i18n/glossary.md 与 docs/i18n/glossary.json 是否同步
node scripts/sync-glossary-doc.mjs --check

# 运行完整术语库结构、文档同步、中文禁用词与 DNT 保留词校验
pnpm run check:glossary
```
