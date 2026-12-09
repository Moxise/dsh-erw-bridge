# Design.md · dsh-erw-bridge 界面规范

本文件约束插件在 DSH 里的全部界面。**改样式先改这里，再改代码**；代码里的 `UI_CSS`（`client.js`）是本文件的实现，两者不一致时以本文件为准并同步代码。

## 一、原则

1. **双面板同步**：左侧主面板与右侧栏是同一界面的两个入口，**功能与进度必须一致**。任何一处新增的入口、样式或交互，另一处必须同时具备，不允许"只在一边有"。
2. **服从宿主主题**：颜色用 DSH 的 `--dsw-alias-*` token，不写死背景与文字色；只有品牌强调色（`#3b82f6`）与语义色写死，因为宿主 token 在不同主题下可能是深色/反色。
3. **形状统一**：同一类控件只有一个圆角、一个高度。
4. **层级靠底色，不靠边框**：默认控件用浅底无边框，选中/主操作才用实心色。
5. **信息密度优先**：右栏 360px 是主场景，控件不超过 28px 高、字号 11–12.5px。

### 1.1 双面板对照表

两侧界面由不同组件与不同样式表渲染，改一处必须对照另一处：

| 用途 | 左侧主面板 | 右侧栏 |
| --- | --- | --- |
| 面板根组件 | `ErwPanel` | `WorkspacePanel` |
| 条目卡片 | `WorkRow`（`.erw-work-card`） | `EntryRow`（`.erw-entry`） |
| 注入的样式表 | `WORK_CSS`（+ `UI_CSS`、`MD_CSS`） | `DASH_CSS`（+ `UI_CSS`、`MD_CSS`） |
| 条目引用入口 | 卡片行内「@」 | 卡片行内「@」 |
| 新建条目 | 顶部「新建」→ `NewForm` | 顶部「新建」→ `NewForm` |
| 追加正文 | 已取消 | 已取消 |
| 项目卡片 | `WorkProjects`（`.erw-work-project`） | `ProjectCard`（`.erw-pcard`） |

落地规则：

1. **共享视觉放 `UI_CSS`**：两侧都注入，控件基础样式只写一份；`WORK_CSS` / `DASH_CSS` 只放单侧专用布局。表单控件（`.erw-work-btn` / `-input` / `-select` / `-detail` / `-actions` / `-note`）已归入 `UI_CSS`，正是为了两侧复用同一个 `NewForm`。
2. **共享逻辑抽模块级函数**：引用文本（`entryQuote`）、路径归一（`docPath`）、插入引用（`insertEntryChip`）、新建表单（`NewForm`）等两侧共用，不各写一份。
3. **交付前两侧对照**：功能入口、样式中断（是否回落成浏览器原生样式）、交互（点击/悬停/键盘）三项都要在两边核过。

## 二、Token

定义在 `UI_CSS` 的 `.erw-panel, .erw-work, .erw-picker` 作用域：

| Token | 值 | 用途 |
| --- | --- | --- |
| `--erw-accent` | `#3b82f6` | 主操作、选中态、图表主色 |
| `--erw-accent-hover` | `#2f6fe0` | 主操作 hover |
| `--erw-accent-soft` | `rgba(59,130,246,.12)` | 已选筛选标签底 |
| `--erw-radius-sm` | `6px` | 按钮、图标按钮、删除钮 |
| `--erw-radius-md` | `8px` | 输入框、下拉、代码块 |
| `--erw-radius-lg` | `10px` | 卡片、面板块 |
| `--erw-radius-pill` | `999px` | 胶囊筛选、标签 |
| `--erw-ctl-height` | `28px` | 输入框、下拉 |
| `--erw-ctl-height-sm` | `28px` | 按钮、图标按钮、胶囊 |
| `--erw-border` | `var(--dsw-alias-border-l2)` | 输入框与卡片描边 |
| `--erw-surface` | `rgba(127,127,127,.10)` | 次级控件底 |
| `--erw-surface-hover` | `rgba(127,127,127,.18)` | hover 底 |

深浅主题都用 `rgba(127,127,127,…)` 做中性底，避免只对亮色主题有效。

## 三、控件

### 按钮 `.erw-work-btn`

| 变体 | 写法 | 外观 |
| --- | --- | --- |
| 次级（默认） | `<button className="erw-work-btn">` | 浅底、无边框、正文色 |
| 主操作 | 追加 `data-primary="true"` | 实心 `--erw-accent`、白字 |
| 禁用 | `disabled` | `opacity: .45`，指针不改 |

- 高度 28px（与输入框一致）、水平内边距 10px、圆角 6px、字号 11.5px。
- **同一行最多一个主操作**；多个动作并列时其余全部用次级。

### 输入框与下拉

- 选 `input.erw-work-input` / `select.erw-work-select`（主面板）或 `input.erw-search` / `select.erw-select`（右侧栏、记录页）。
- 高度 28px、圆角 8px、1px 描边、聚焦时描边变 `--erw-accent`。
- 下拉统一 `appearance: none` + 细三角箭头，右内边距 26px。
- 多行输入用 `textarea.erw-work-input` / `textarea.erw-textarea`：不定高、`resize: vertical`、行高 1.6。

### 图标按钮 `.erw-icon-btn`

28×28、圆角 6px、无边框、透明底，hover 才出底色。仅放 13px 线性图标，**不放文字**。

### 胶囊 `.erw-chip` / `.erw-work-chip`

- 高度 28px、圆角 999px、水平内边距 10px、字号 11px。
- 默认浅底；`data-active="true"` 为实心品牌色 + 白字；`.erw-chip-active` 表示「已选筛选」，用淡蓝底 + 蓝字。
- 用于筛选与状态标签；**不要**用胶囊承载主操作。

### 删除/关闭 `.erw-dir-del`

20×20、圆角 6px、透明底，hover 变红底红字。只放 `×`。

## 四、布局

| 区域 | 规则 |
| --- | --- |
| 面板留白 | 主面板 14/16px，右栏 10px |
| 区块间距 | 8px；筛选行 6px；卡片内 6–8px |
| 卡片 | 圆角 10px、1px 描边、`--dsw-alias-bg-layer-1` 底、内边距 10/12px |
| 同一行的卡片 | 网格 `align-items: stretch`，高度必须一致 |
| 栅格 | `repeat(auto-fit, minmax(280px, 1fr))`；KPI `minmax(104px, 1fr)` |
| 侧边导航 | 宽 104–118px，项高 30px，当前项 2px 主色左边条 |
| 模态 | 遮罩 `rgba(0,0,0,.32)`，面板 `min(520px, 100%)`、圆角 12px |

## 五、排版

| 层级 | 字号 | 用法 |
| --- | --- | --- |
| 面板标题 | 15px / 700 | 顶部「科研条目」 |
| 区块标题 | 12–12.5px / 600 | 卡片标题 |
| 条目标题 | 12.5px / 600 | 列表主标题，最多两行 |
| 正文 | 12.5px / 1.72 | Markdown 详情 |
| 摘要 | 11–11.5px | 两行截断，次要色 |
| 辅助/元信息 | 10–11px | 时间、计数、标签 |

- 数字一律 `font-variant-numeric: tabular-nums`，保证列对齐。
- 中文与拉丁字母之间留半角空格（与 `docs/NAMING.md` 一致）。
- 长文本一律 `text-overflow: ellipsis`，并在 `title` 里给全文。

## 六、图表配色

| 类型 | 色值 |
| --- | --- |
| 知识 note | `#4c8bf5` |
| 文献 literature | `#8b5cf6` |
| 实验 experiment | `#f59e0b` |
| 日志 journal | `#10b981` |
| 总结 summary | `#ec4899` |
| 灵感 idea | `#eab308` |
| 里程碑 milestone | `#ef4444` |
| 其他 | `#94a3b8` |

- 单系列图（趋势柱、标签排行、进度条）统一用 `--erw-accent`，**不要**用 `var(--dsw-alias-brand-primary)`——该 token 在部分主题下是深色，会把条形画成黑色。
- 环形图、堆叠条按条目类型取上表颜色，图例色块与扇区必须一致。

## 七、状态与反馈

- 成功/提示：次要色文字，2.2–2.6 秒自动消失。
- 错误：`--dsw-alias-state-error-primary`，**必须可操作**（说清下一步，如「重启 DSH 后再试」），不要只抛 `HTTP 404` 这类原始错误。
- 加载中：按钮文案变「…」或「读取中…」，**不允许**只清空内容。
- 空态：一句说明 + 下一步动作，居中显示。

## 八、可访问性

- 所有图标按钮必须有 `title` 与 `aria-label`。
- 分段/侧边导航用 `role="tab"` + `aria-selected`。
- 焦点环跟随宿主 `--dsw-focus-ring-color`，不要自定义颜色。
- 触控目标不小于 20×20；主操作 26px 高。

## 九、落地检查

改完 UI 必须做三件事：

1. `node --check client.js`
2. `node .scratch/client-smoke.mjs`（全过）
3. 用 `.scratch/build-preview.mjs` 生成预览页，**文本度量**确认：`overflow: []`、同行卡片等高、控件高度一致；需要看图时只截目标区域（1x）。

新增控件时先在本文件登记形状、颜色、高度，再写进 `UI_CSS`；**不要**在组件里写内联 style 定义外观（布局用的 `flex`/`gap` 除外）。
