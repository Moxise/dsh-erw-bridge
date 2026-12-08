# 科研工作台桥接

把 DeepSeek Harness 会话里产出的笔记、实验记录和本地文件，按「工程科研工作台」的存放规则、命名规范与七类条目骨架写成知识条目。

## 解决什么问题

工作台的 MCP 工具本身是齐的，但写一条合规条目要模型自觉走「读约束 → 查项目 → 查重 → 建条目 → 补正文 → 体检」六步，漏一步就会写出歪条目或不写。这个插件把六步收敛成一次调用，并把工作台的写作规约常驻在系统提示里。

## 提供的工具

- `erw_capture`：一段内容 → 合规条目。自动查重、按 `kind` 拼规范标题、建条目、写入正文，返回条目 id 与工作台校验结果。
- `erw_import_file`：一个本地 Markdown/文本文件 → 条目。解析 frontmatter 与首个 H1，推断名称后走同一套写入流程。
- `erw_status`：自检 MCP 连通、项目清单、索引状态与当前配置。写入前不确定环境时先调它。

## 命令

- `/erw status`：检查工作台连通性。

## 自动化档位

由 `autoCapture` 配置控制：

- `suggest`（默认）：会话产出可复用内容时，在回复末尾给一行「可归档：<kind> <建议名称>」，由你决定是否归档，绝不自动落盘。
- `on`：直接写成草稿状态的条目，并在回复里说明条目 id。
- `off`：只有你明确要求时才写。

## 边界

- 写入**只走工作台 MCP**，插件不直接改 `Workspace/` 下的任何文件，因此不会绕开命名硬校验、索引与活动日志。
- 不做双向同步：工作台是唯一事实来源，Harness 不持有副本。
- 项目归属必须显式：只用工作台已有项目名，配置为空时不会自动猜。
- 正文含疑似密钥（api key / token / password）时拒绝写入，需先脱敏。
- 单条正文超过 `maxBodyChars` 会截断并标记。

## 配置

```yaml
config:
  workspaceRoot: D:/Project/engineering-research-workbench
  mcpServer: engineering-research-workbench
  defaultProject: ''
  autoCapture: suggest
  constraintsTtlHours: 24
  maxBodyChars: 20000
  pythonPath: ''
  literatureModel: ''
  projectDirs: {}
```

`mcpServer` 必须与 profile 中 `@deepseek-ai/dsh-mcp-client` 的 `serverName` 一致；插件不新建 MCP 连接，只复用已有连接。

`pythonPath` 只用于「文献 AI 拆解」抽取 PDF 原文；留空时依次尝试环境变量 `ERW_PYTHON`、`python`、`python3`、`py`，成功一次就记住。需要装有 `PyMuPDF` 或 `pypdf` 之一：`python -m pip install pymupdf`。

`literatureModel` 是文献拆解的专用模型（`provider/model`）。留空跟随 DSH 当前默认模型（即设置页里的「跟随当前会话模型」）；填了之后只有「AI 拆解」用它，「AI 整理正文」与「AI 生成周报」仍走默认模型。设置页有下拉可选，也可直接在 profile 里写。

`projectDirs` 把工作台项目映射到实际的代码/工程目录，可以一对多（大项目的子模块/数据仓库分开放时用）：

```yaml
  projectDirs:
    星图仿真器:
      - D:/Project/STK_Starfield_Simulation_Demo
      - D:/Project/Starfield_Data
```

旧写法（单个字符串）仍然兼容。绑定后，记录页选中该项目会显示「拉取项目进展」：Host 逐目录采集近 14 天的 git 提交、未提交改动与改动文件，合并后（材料按目录分节）交给模型写成日志正文，确认后归档为 `journal` 条目。设置页可逐条添加/移除目录，输入框带候选目录（扫描 `D:/Project` 等工作区根下的一级目录）。

## 左侧主面板（0.19.0 起为条目工作台）

插件在左侧面板列表注册「科研条目」，点开后是占满主区的条目工作台。左侧竖向侧边条按「分析 / 条目 / 项目」排列，默认打开分析：

- **分析**：KPI 一排、条目类型环图 + 月度趋势、项目规模 + 标签排行、类型 × 项目矩阵（格子按条数着色）、近 12 周热力图、数据缺口与最近更新；顶部时间/类型/项目筛选对整页生效。
- **条目**：左列表 + 右详情。数据走 `/analysis` 文件扫描（全量，实测 262 条）；列表行有类型色点、去前缀标题、两行摘要、项目与标签、状态、日期；详情有元信息网格、标签、Markdown 正文与「追加到本条」；筛选支持搜索、类型、项目、状态与排序。
- **项目**：项目卡片网格（自动列数，带类型分布条与最近两条条目）。**每张卡片直接管理工程目录**：已绑定目录逐条列出（状态点：绿=存在、红=不存在，悬停看 git 与最近提交）、可单条移除，输入框 +「绑定」即可新增，改完立即写回配置。点卡片标题切回条目视图并按该项目筛选。项目清单合并 `Projects/` 目录、已绑定项目与条目里出现过的项目名，新导入的项目也能找到。
- **项目目录绑定的落点**：主面板「项目」视图与右侧栏项目详情都能绑；设置页只显示只读摘要。记录页选中已绑定项目后，「工程目录」一行出现「拉取项目进展」。

窄屏（<900px）时侧边条转为顶部横向标签，条目视图的两栏改为上下。

### 右侧栏「分析」的分区导航

右侧栏「分析」页也有分区侧边条（总览 / 条目 / 项目 / 类型 / 时间 / 标签 / 质量），内容区按宽度自动多栏；窄屏退回单列。筛选（时间 / 类型 / 项目 / 关键词）对全部分区生效。

## 右侧栏「科研工作台」（0.4.0 起）

插件注册了一个右侧栏 tab 类型 `erw-overview`（实现 id 为包名 `dsh-erw-bridge`）：

- **右侧栏「指南」入口卡**：右侧栏默认的指南页列出「科研工作台」，点一下即打开该 tab。
- **概览**：顶部状态点显示工作台连通性，统计行显示条目数与项目数（以 `/analysis` 的文件扫描为准，MCP 不可达时仍可用）。
- **浏览**：按 Workspace 目录排布展示——Markdown 显示文件内标题（`frontmatter.title` 或首个 H1），原文件名放进 tooltip；目录懒加载展开，文件名/标题输入框可筛选。
- **文件预览**：点文件进入预览视图——文本/Markdown 显示正文（前 256 KB），图片用 `/raw` 直接渲染（点击切换原尺寸），其它二进制给出提示；可复制绝对路径、返回文件树。读取失败按原因给出中文提示（不存在/无权限/越界/过大/超时）。
- **记录（日志 / 周报）**：`记录` 标签里可写日志或知识要点（日期、类型、项目、标题、Markdown 正文），一键写入工作台；「工程目录」一行在项目已绑定 `projectDirs` 时提供「拉取项目进展」——Host 读近 14 天的 git 提交、未提交改动与改动文件，模型写成「今日进展 / 问题与阻塞 / 下一步」填进正文，确认后保存归档。点「AI 整理正文」由宿主默认模型把要点补成同一结构（正文为空时用当天已有日志当素材）；周报页按周读取 journal 条目，点「AI 生成周报」由模型生成草稿（也可本地拼接），编辑后保存为 `summary` 条目；还可填本地文件路径导入为条目（2 MB 上限）。
- **项目选择**：浏览视图顶部下拉列出「工作台 + 所有项目」，选中即切换浏览根；分析视图的项目列表同样可点击进入。切换只影响当前面板的浏览根，项目分析本身始终基于工作台根。
- **工作区路径设置**：标题栏齿轮按钮打开设置视图，可输入任意绝对路径或从候选根填入；保存时会**自动归一**到含 `Projects`/`Knowledge` 的内容根（选到项目子目录也能纠正）。「保存到插件配置」通过 Host 的 `configEditor` 把 `workspaceRoot` 写回 profile（插件重启后 `/summary`、项目清单与默认根都生效），「仅本次使用」只切换当前面板并记在 localStorage。设置页还有「重启插件」按钮：它只重跑 `apply`（重新注册路由、工具与提示），**不会**重新 import `index.js`，所以改了 Host 侧代码需要重启 DSH；只改 `client.js` 时刷新页面即可。MCP 连接的工作台服务端需在 profile 的 mcp-client 配置中对应。
- **分析（默认视图，左一标签，0.13.0 起为仪表盘）**：筛选控件（时间 全部/30 天/90 天/本年、类型、项目、关键词；点环图图例、趋势柱、标签条可再叠加类型/月份/标签筛选；已选筛选以可移除的标签列出并可一键重置）驱动全部图表与列表。图表含 KPI 卡（条目、涉及项目、已挂项目占比、近 30 天更新与新增、未归属、标签数）、条目类型分布环图 + 图例、按月更新趋势柱图、项目规模堆叠条形（点开项目）、标签排行 Top 10、状态分布与近 12 周按天活跃热力图；分段切换「总览 / 条目 / 项目」，条目页按最近更新/创建/标题排序并分页加载。**项目详情**给出项目概况（文件/目录/大小/最近更新）、类型分布条与可点选的类型筛选、项目内搜索与排序，条目卡片显示类型色点、去前缀标题（`文献-`、`知识-模型-` 拆成类型与类别小标签）、文献的「作者 · 期刊 · 年份」、两行摘要、状态/置顶/附件标记与标签，点击条目直接预览正文，返回可回到项目详情与分析。项目归属来自条目 frontmatter 的 `projects` 字段，类型优先取 `kind`、回退文件名前缀（`note-`/`实验-` 等）。分析始终针对含 `Projects/Knowledge` 的工作台根，子目录根自动回退。
- **文献 AI 拆解（0.14.0 起）**：点开任一 `literature` 条目的预览，文件头多出「AI 拆解」按钮。**拆的是 PDF 原文**——条目 md 只是「说明稿」（摘要、结论、批注），原文在 frontmatter 的 `attachment` 指向的 PDF 里，Host 用 `tools/pdf_text.py`（PyMuPDF 优先、pypdf 回退）抽取正文；抽不出文本（扫描件、缺 Python 依赖、附件缺失）时回退到说明稿，面板概览右上角标明「PDF 原文 / 条目说明稿」，回退时给出原因。原文裁剪：先抽 20 万字符 → 砍掉文末的参考文献、致谢、附录与成果列表 → 仍超长则保留开头 60% 与结尾 40%（结论在尾部，直接截前 N 字符只会让模型看到引言）。面板分四层：文献概览（一句话结论 + 关键词 + 来源标记，标注所用模型或「本地缓存」）、涉及知识（每条含类别、标题、摘要、前置概念与文献依据，默认全选，可勾选后「建档选中的 N 条」）、前置知识（全文层面卡住理解的概念及原因）、建议阅读顺序。建档走 `erw_capture`，知识点写成 `note`，项目继承文献所属项目，标签自动带「文献拆解」与前置概念。拆解结果按「文件路径 + 条目更新时间」缓存在 localStorage，文献更新即失效，也可手动「重新拆解」。
- **顶部导航（0.14.0 起）**：只有「分析」「浏览」两个 tab；写日志与周报属于写入动作，收进标题栏的笔形按钮，记录页顶部有「‹ 返回分析」。
- 顶部 `刷新` 重读树与统计，`条目` 切回左侧主面板。
- 树接口过滤隐藏项、`node_modules`、`__pycache__`、`dist`、`build` 与 `ResearchWorkbench.runtime-*`；目录在前、按名称排序；单次最多 800 个节点；越界路径直接拒绝。

tab 注册遵循 DSH 契约：`sidebarRightTabs.register({ id, kind, priority: 'extension', title, guide })`，正文注册到 `sidebar.right.pane.tab`（key 等于 definition.id）；标题是静态的，直接用 definition.title，故不再注册 `sidebar.right.pane.tab.title`。

## 知识笔记模板（0.20.0 起统一）

`Knowledge/Notes` 下 113 条笔记实测：93 条是「摘要 / 正文 / 关联」三节，正文用 `### 1. …` 编号小节，关联节由文献表与相关笔记组成。文献拆解建档按同一结构写入：

```markdown
## 摘要

用 FIM 统一刻画视线几何的信息量，替代 Lie 导数判据的二元可观性结论。

## 正文

### 1. 定义

F 是 Fisher 信息矩阵……

### 2. 边界

要求量测噪声已知。

## 关联

| 文献 | 作者 | 出处 | DOI |
| --- | --- | --- | --- |
| 文献-FIM-based observability analysis | Gao Menglu; Wang Xuechuan | Acta Astronautica, 2026 | 10.1016/j.actaastro.2026.08.020 |

**前置知识**：Fisher 信息矩阵 · 仅测角导航

**文献依据**：第 2 节
```

| 节 | 来源 | 说明 |
| --- | --- | --- |
| 摘要 | 模型 `summary` | ≤160 字，写清是什么、关键机制与适用边界 |
| 正文 | 模型 `body` | `###` 小节：适用前提与符号 / 原理与公式 / 实现与用法 / 易错点与边界 |
| 关联·文献表 | 文献条目的 `title / authors / venue / year / doi` | 缺项写 `—` |
| 关联·前置知识 | 模型 `prerequisites` | 同时写进 tags，便于检索 |
| 关联·文献依据 | 模型 `evidence` | 章节 / 图号 / 公式号 |

改模板时要同时改 `ai/literature/save` 与 `LITERATURE_SYSTEM`，并用 `.scratch/ui-api-smoke.mjs` 的「正文用知识库模板」用例兜住。

## HTTP 接口

数据全部走同源 HTTP 接口，由 Host 转成工作台 MCP 调用（`/tree`、`/file`、`/raw`、`/roots`、`/analysis` 例外，只读本地工作台目录）：

| 方法 | 路径 | 作用 |
| --- | --- | --- |
| GET | `/dsh-erw-bridge/api/v1/settings` | 读取当前插件配置（workspaceRoot / mcpServer / autoCapture / literatureModel）与生效模型 |
| GET | `/dsh-erw-bridge/api/v1/models` | 模型目录：按 provider 分组的全部模型、当前默认模型与文献拆解生效模型 |
| GET | `/dsh-erw-bridge/api/v1/fs/list?path=` | 目录浏览器：只列子目录（含 `git` 标记），不读文件；空 `path` 列盘符 |
| GET | `/dsh-erw-bridge/api/v1/project-dirs` | 工作台项目清单、项目 → 工程目录绑定、每个目录的存在性与 git 状态 |
| POST | `/dsh-erw-bridge/api/v1/project-digest` | 采集目录近 N 天活动（git 提交、未提交改动、改动文件），由模型梳理成日志正文 |
| POST | `/dsh-erw-bridge/api/v1/settings/save` | 校验并写入 workspaceRoot、literatureModel 与 projectDirs（部分更新，可只改其一） |
| POST | `/dsh-erw-bridge/api/v1/restart` | 重启本插件（`fiber.restart()`，只重跑 `apply`，不重新 import 模块） |
| GET | `/dsh-erw-bridge/api/v1/roots?cwd=` | 候选工作区根（工作台内容/工作台根/当前会话工作区） |
| GET | `/dsh-erw-bridge/api/v1/analysis?root=` | 项目与条目全量扫描：条目带类型、项目、创建/更新时间、状态、标签、摘要与文献元信息，附 `totals`（含 `unassigned`） |
| GET | `/dsh-erw-bridge/api/v1/project?name=&root=` | 某项目关联的条目列表（含摘要、标签、状态、文献元信息）与类型分布 |
| GET | `/dsh-erw-bridge/api/v1/journals?from=&to=&project=` | 指定日期区间的日志条目与正文摘要 |
| POST | `/dsh-erw-bridge/api/v1/import` | 读取本地文件并写入条目（2 MB 上限） |
| POST | `/dsh-erw-bridge/api/v1/ai/compose` | 用宿主默认模型整理日志正文或生成周报草稿 |
| POST | `/dsh-erw-bridge/api/v1/ai/literature/analyze` | 优先抽 `attachment` 指向的 PDF 原文（回退条目说明稿），用默认模型拆成知识点、前置知识与阅读顺序 |
| POST | `/dsh-erw-bridge/api/v1/ai/literature/save` | 把选中的知识点逐条写入 `note` 条目（走查重与命名校验） |
| GET | `/dsh-erw-bridge/api/v1/tree?root=&path=&depth=` | 目录树（depth 默认 1，最大 4；文件节点带 `title`） |
| GET | `/dsh-erw-bridge/api/v1/file?root=&path=` | 文本预览（256 KB 上限、二进制识别） |
| GET | `/dsh-erw-bridge/api/v1/raw?root=&path=` | 原文件字节（≤12 MB，图片/PDF 预览用） |
| GET | `/dsh-erw-bridge/api/v1/summary` | 连通状态、MCP 索引条目数、项目（读工作台根的 `System/projects.json`） |
| GET | `/dsh-erw-bridge/api/v1/entries?query=&kind=&project=&limit=` | 条目列表 |
| GET | `/dsh-erw-bridge/api/v1/entry?id=` | 条目全文 |
| GET | `/dsh-erw-bridge/api/v1/projects` | 项目列表 |
| POST | `/dsh-erw-bridge/api/v1/capture` | 新建条目 |
| POST | `/dsh-erw-bridge/api/v1/append` | 追加正文 |

客户端不直接访问工作台，也不读本地文件；所有写入仍走 MCP 的命名校验与索引同步。

## 已验证（2026-12-05，P0）

- `erw_status`：`ok: true`，读回 8 个工作台项目与索引状态。
- `erw_capture`：写入 `知识-方法-…` 条目，`validation.ok: true`，项目归属正确。
- 查重：同题重复写入返回 `written: false` + `duplicates`，不重复建档。
- 项目白名单：不存在的项目名被拒绝并列出可选项目。
- `erw_import_file`：从 Markdown 推断标题、剥离 H1、写入正文。

## 已知限制

- `suggest` 档是**提示词引导**（回复末尾建议归档），没有监听会话事件自动判断；`on` 档同样是提示词引导直接调用工具，不是后台自动扫描。
- 项目白名单读 `Workspace/System/projects.json`（只读），读不到时回退 MCP 且跳过校验。
- 写入是 MCP 直写，没有工作台内核 Agent 的草稿确认闸门；插件用「默认草稿状态 + 查重 + 密钥拦截」做补偿。
- 单文件导入上限 2 MB。
- 文献拆解依赖本机 Python 与 `PyMuPDF`/`pypdf`：两者都没有、或 PDF 是纯扫描件（无文本层）时，会回退到条目说明稿并在面板上说明原因；扫描件需要先做 OCR。
- 项目进展采集只看时间窗内的 git 提交与文件改动：**不读文件内容**（不会把源码或数据发给模型），所以摘要来自提交信息、改动路径与目录分布；提交信息写得太简略时，模型只能给出「待补充」。大仓库单次最多扫 6000 个目录项、4000 个文件。
- PDF 原文裁剪到 6 万字符（保留头 60% + 尾 40%），极长的综述里中段的方法细节可能被省略。
- 文献拆解的模型取自 `literatureModel`，留空则用 `agentDefaultModel`（DSH 默认模型）。插件是 HTTP 路由、没有会话上下文，所以**拿不到某个会话临时切换的模型**；会话里改模型后想同时改拆解模型，请到设置页选一次。
- MCP 的 `kb_list_entries` 返回的条目数与磁盘上的条目数不一致（2026-12-08 实测 50 vs 262），左侧主面板的条目列表因此只覆盖索引里的那部分；右侧仪表盘与项目详情走文件扫描，不受影响。
