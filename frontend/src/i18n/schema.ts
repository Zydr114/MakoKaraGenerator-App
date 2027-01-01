// 强类型翻译键与命名插值参数模板契约。
// 利用 TypeScript 模板字面量类型在编译期推导全部合法翻译键与必需插值参数；
// 单元测试校验 locales/{zh-CN,en,ja}/*.json 与本契约的键集合及占位符 100% 一致。

export const MESSAGE_TEMPLATES = {
  common: {
    localeAuto: '跟随系统',
    localeZhCn: '简体中文',
    localeEn: 'English',
    localeJa: '日本語',
    cancel: '取消',
    close: '关闭',
    about: '关于',
  },
  settings: {
    title: '设置',
    categoriesLabel: '设置分类',
    tabAppearance: '外观',
    tabMarket: '市场',
    tabAgent: 'Agent 连接',
    tabShortcuts: '快捷键',
    languageHeading: '界面语言',
    languageLabel: '界面语言',
    languageDescription: '立即生效并保存在本机，无需重启应用或重载工程。',
    skinHeading: '界面风格',
    themeModeHeading: '主题模式',
    themeModeAuto: '跟随系统',
    themeModeLight: '浅色',
    themeModeDark: '深色',
    accentColorHeading: '主题色',
    accentColorHint: '每种风格单独保存主题色。点选首个色块可恢复{preset}。',
    accentColorDefault: '{name}（默认）',
    accentColorCustom: '自定义主题色',
    accentColorCurrent: '当前',
    accentColorInvalid: '格式是 #RRGGBB',
    colorStrengthHeading: '色彩强度',
    colorStrengthSoft: '柔和',
    colorStrengthVivid: '鲜明',
    colorRolesHeading: '颜色用在哪里',
    colorRolePrimary: '主色',
    colorRolePrimaryUse: '主要操作、选中、焦点',
    colorRoleSecondary: '辅助色',
    colorRoleSecondaryUse: '选中的行、当前页、开关按钮',
    colorRoleTertiary: '第三色',
    colorRoleTertiaryUse: '播放、播放头、逐字填充',
    colorRoleStage: '幕后底色',
    colorRoleStageUse: '预览和时间轴所在的区域',
    colorRolesNote: '渲染画面的颜色由样式模板决定，不随界面主题变化。',
    workspaceHeading: '编辑工作区',
    legacyInterfaceLabel: '启用旧版界面',
    legacyInterfaceDesc: '在「画面」旁显示独立的「编排」和「外观」页。关闭后，正在使用的旧版页面会切换到「画面」。',
  },
  branches: {
    deletedSource: '已删除的来源',
    mappingEntry: '{input} → {target}',
  },
  export: {
    retainedUntil: '后端保留至 {time}。',
    frameCountOne: '{count} 帧',
    frameCountOther: '{count} 帧',
  },
  errors: {
    Untimed: '这个元素还没有时间，请先打起点。',
    InvalidRange: '终点必须晚于起点。',
    NudgeOutOfBounds: '微调超出范围：不能早于 0，也不能超过音频末尾。',
    BeyondContentDuration: '超出了音频时长。',
    DomainValidationFailed: '结果不符合规则（时间、行或展示设置校验未通过）。',
    TargetStale: '这个目标已经不存在或已被改变，请重新选择。',
    WorkspaceStale: '工程已被替换，请重新打开。',
    InvalidTarget: '目标不符合这个操作的要求。',
    IdentifierExhausted: '无法再分配新的编号。',
    PrimaryBranchProtected: '主歌词不能删除，也不能改变角色。',
    InvalidConfiguration: '来源名称、语言或时间策略不合法。',
    InvalidPrimaryLine: '只能关联到主歌词里的行。',
    InvalidPresentation: '这个设置与当前画面编排不兼容。',
    InvalidCanvasSize: '画布宽高必须是正整数。',
    InvalidFrameRate: '帧率必须是正数。',
    InvalidOutputDuration: '输出时长必须大于 0。',
    MediaDurationUnavailable: '音频时长不可用。',
    EmptyImport: '文件里没有可导入的歌词行。',
    EmptyText: '没有可追加的非空行。',
    unsupportedMediaType: '后端不接受这种文件类型。',
    resourceTooLarge: '文件太大，超出了后端的导入上限。',
    resourceQuotaExceeded: '后端资源空间已满，请稍后再试。',
    requestQuotaExceeded: '后端正忙，请稍后再试。',
    resourceUnauthorized: '这个文件不属于当前连接，请重新选择。',
    taskUnavailable: '后端的音频分析不可用。',
    invalidRequest: '请求参数不合法。',
    unauthorizedClient: '当前连接未获得授权，请重新连接。',
    resourceEmpty: '所选文件为空。',
    resourcePathNotAllowed: '不允许访问该文件路径。',
    resourceNotFound: '找不到对应的文件资源。',
    lyricsImportFailed: '无法解析所选歌词文件。',
    emptyLyrics: '歌词内容为空。',
    noAudioStream: '所选媒体文件中没有可用音频轨。',
    audioPreparationFailed: '音频预处理失败，请检查文件格式。',
    sessionNotFound: '工程会话不存在或已关闭。',
    hostRestarted: '后端服务已重启，请重新连接。',
    sessionConflict: '工程会话状态冲突，请刷新后重试。',
    revisionConflict: '工程内容已更新，请重新同步后再试。',
    commandNotSupported: '当前后端版本不支持此操作。',
    commandRejected: '操作已被后端拒绝。',
    requestExpired: '请求已过期，请重试。',
    requestIdReuse: '请求标识重复，请重新发起操作。',
    clientQuotaExceeded: '客户端连接数已达上限，请关闭多余窗口后重试。',
    clientTokenExpired: '连接凭证已过期，请重新连接。',
    sessionQuotaExceeded: '已打开的工程会话数达到上限。',
    resourceExpired: '文件资源已过期，请重新导入。',
    pathNotAllowed: '不允许访问目标路径。',
    writeLeaseConflict: '工程正由其他窗口占用写入权限。',
    readOnlySession: '当前工程处于只读状态，无法保存更改。',
    sessionClosing: '工程会话正在关闭。',
    dirtySession: '工程存在未保存更改，请先保存或放弃更改。',
    jobNotFound: '找不到指定的后台任务。',
    activeJobs: '仍有正在执行的后台任务，请先等待完成或取消。',
    projectLoadFailed: '无法加载工程文件。',
    operationNotCancellable: '当前阶段已无法取消该操作。',
    internalError: '后端发生内部错误，请稍后重试。',
    previewSessionNotFound: '预览会话不存在，正在重新建立。',
    previewGenerationConflict: '预览画面已过时，正在刷新。',
    previewRequestOutOfOrder: '预览请求顺序已过期。',
    previewFrameNotFound: '未找到对应的预览帧。',
    previewFrameExpired: '预览帧已过期，正在重新渲染。',
    diagnosticCursorExpired: '诊断日志游标已过期。',
    diagnosticLimitExceeded: '诊断日志请求条数超出限制。',
    previewUnavailable: '预览服务当前不可用。',
    validationFailed: '数据校验未通过。',
    taskExecutionFailed: '后台任务执行失败。',
    exportInputRejected: '导出参数不符合要求，请检查设置。',
    exportAudioUnsupported: '所选音频配置不受导出支持。',
    exportArtifactNotFound: '找不到导出的成片文件。',
    exportArtifactExpired: '导出的成片文件已过期，请重新导出。',
    previewInspectionUnavailable: '预览画面检查功能当前不可用。',
  },
} as const;

export type MessageCatalogSchema = typeof MESSAGE_TEMPLATES;
export type MessageDomain = keyof MessageCatalogSchema;

type DomainKeyMap<D extends MessageDomain> = {
  [K in keyof MessageCatalogSchema[D] & string as `${D}.${K}`]: MessageCatalogSchema[D][K];
};

type UnionToIntersection<U> = (U extends unknown ? (arg: U) => void : never) extends (arg: infer I) => void ? I : never;

export type FlatMessageSchema = UnionToIntersection<{ [D in MessageDomain]: DomainKeyMap<D> }[MessageDomain]>;

export type TranslationKey = keyof FlatMessageSchema & string;

export type ExtractPlaceholderNames<Template extends string> =
  Template extends `${string}{${infer Param}}${infer Rest}`
    ? Param | ExtractPlaceholderNames<Rest>
    : never;

export type TranslationParams<K extends TranslationKey> =
  [ExtractPlaceholderNames<FlatMessageSchema[K] & string>] extends [never]
    ? undefined
    : Readonly<Record<ExtractPlaceholderNames<FlatMessageSchema[K] & string>, string | number>>;

export type TranslateArgs<K extends TranslationKey> =
  [ExtractPlaceholderNames<FlatMessageSchema[K] & string>] extends [never]
    ? []
    : [params: Readonly<Record<ExtractPlaceholderNames<FlatMessageSchema[K] & string>, string | number>>];

export type ErrorMessageCode = keyof MessageCatalogSchema['errors'] & string;
