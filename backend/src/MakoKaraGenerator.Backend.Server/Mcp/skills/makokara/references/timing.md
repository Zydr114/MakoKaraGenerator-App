# 歌词分支与打轴

先用 `mako_project_read` 读取 `branches`，确认 `primaryBranchId`、语言、角色及时间模式。选择对应 `branchId` 再请求 `lyrics`，用 `offset` 和 `limit` 分页，窗口最多 100 行。检查目标行及相邻行，注意翻译与主唱句的关联。用户已完成打轴且任务只涉及视觉时，沿用原始起止时间和词元划分。

## 选择编辑方式

先 `mako_describe` 查当前版本所需字段。时间值用微秒字符串。`"1250000"` 是 1.25 秒。帧偏移用整数，以工程帧率为准。

| 用户目标 | 命令 | 注意事项 |
| --- | --- | --- |
| 整句稍后唱 | `lyrics.shiftLine` | `target` 给 `branchId`、`lineId`，`deltaUs` 为相对偏移，例如 `"100000"` 后移 100 ms |
| 词元提前或推后一帧 | `lyrics.nudgeTokenTime` | `target` 再给 `tokenId`，`frameDelta` 为 -1 或 1 |
| 明确多个词元的新起止 | `lyrics.setTokenTimes` | `changes` 每项给 `target`、`startUs`、`endUs`，不得重复目标，每次最多 1000 项 |
| 仅修正文或注音 | `lyrics.setLineText`、`lyrics.setRubyText` | 修改正文可能引起词元变化，先核对时间保留情况 |
| 拆合行或词元 | `lyrics.splitLine`、`lyrics.mergeLines`、`lyrics.splitToken`、`lyrics.mergeToken` | 结构变化后立即重读，重建 ID 对应关系 |

不要由单张图片推断完整唱段时轴。缺少准确时间依据时明确说明缺口。每批改后重新读取相关窗口，核对句首、句尾、留白、重叠唱段及翻译行。多声部允许有意重叠。用 `mako_frame` 查看改动前后邻帧的扫字边界。
