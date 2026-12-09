# dsh-erw-bridge

把 [DeepSeek Harness](https://github.com/deepseek-ai) 会话与 [工程科研工作台](https://github.com/Smooling/engineering-research-workbench) 联动的插件：聊天里产出的方法、实验、日志、文献笔记，按工作台的存放规则与命名规范写成知识条目；同时在 DSH 右侧栏提供科研概览面板。

> 本插件围绕 **[工程科研工作台](https://github.com/Smooling/engineering-research-workbench)**（Smooling/engineering-research-workbench）开发，是它的第三方配套插件，不属于工作台官方项目；工作台本身不依赖本插件即可独立运行。
>
> Host + Web Client bundle，零运行时依赖（客户端只用浏览器模块表里的 React）。

## 功能

- **会话归档**：`erw_capture` 一次调用完成「查重 → 建条目 → 写正文 → 校验」，自动套用工作台的七类条目骨架与命名规范。
- **右侧栏「科研工作台」**：数据仪表盘（时间/类型/项目/关键词筛选驱动的 KPI、类型环图、月度趋势、项目规模、标签排行、状态与近 12 周热力图），可切「总览 / 条目 / 项目」，点项目进详情，点条目预览正文。
- **左侧面板「科研条目」**：条目工作台，左侧侧边条分「条目 / 分析 / 项目」——条目是列表 + Markdown 详情（筛选、搜索、追加正文、新建），分析是 KPI、类型环图、月度趋势、项目规模、标签排行、类型 × 项目矩阵、活跃热力图与数据缺口，项目是卡片网格。
- **文献 AI 拆解**：文献条目预览里点「AI 拆解」，由模型读 PDF 原文拆出「涉及知识 / 前置知识 / 阅读顺序」，勾选后一键建档为知识条目。
- **项目进展 → 日志**：在设置里把工作台项目绑到实际工程目录（如 `D:/work/my-project`），写日志时点「拉取项目进展」，模型读 git 提交与最近改动后梳理成日志正文，确认归档。
- **日志与周报**：面板标题栏笔形按钮里，由模型起草后确认写入。
- **只走 MCP 写入**：插件不直接改工作台文件，命名校验、索引与活动日志全部保留。

## 界面

![科研条目面板](docs/screenshots/panel.webp)

- **左侧面板「科研条目」**：搜索、按项目/类型筛选、条目卡片、正文预览、追加正文、新建条目。
- **右侧栏「科研工作台」**：分析仪表盘（KPI、类型环图、月度趋势、项目规模、标签排行、近 12 周热力图），可切「总览 / 条目 / 项目」；标题栏齿轮设置工作区路径、文献拆解模型与项目目录绑定。
- **文献拆解**：文献条目预览里点「AI 拆解」，读 PDF 原文后勾选建档。
- **记录**：标题栏笔形按钮进入；选中已绑定工程目录的项目后可「拉取项目进展」，模型梳理后填入正文。

## 前置条件

| 依赖 | 说明 |
| --- | --- |
| DSH 桌面版 | 需要 Web 界面（`webServer` 服务）与插件管理器 |
| 工程科研工作台 | [Smooling/engineering-research-workbench](https://github.com/Smooling/engineering-research-workbench)；本地部署，且已作为 MCP server 接入 DSH（默认 `serverName: engineering-research-workbench`） |
| Python 3（可选） | 仅「文献 AI 拆解」抽取 PDF 原文需要，装 `PyMuPDF` 或 `pypdf` 任一即可 |

工作台 MCP 接入示例（`cordis.patch.yml`）：

```yaml
- insert:
    - id: mcp-engineering-research-workbench
      name: '@deepseek-ai/dsh-mcp-client'
      config:
        serverName: engineering-research-workbench
        transport: stdio
        command: python
        args: ["-m", "mcp.server"]
        cwd: /absolute/path/to/engineering-research-workbench
```

## 安装

### 方式一：在 DSH 里直接安装（推荐）

打开 **设置 → 插件 → 添加插件**，粘贴仓库地址：

```
https://github.com/Moxise/dsh-erw-bridge
```

也接受 `github:Moxise/dsh-erw-bridge` 写法。安装器会用 pnpm 拉取仓库并注册 bundle。

也可以让 Agent 代劳：

```
plugin_manager install_bundle → target: github:Moxise/dsh-erw-bridge
```

### 方式二：克隆后从本地目录安装

```bash
git clone https://github.com/Moxise/dsh-erw-bridge.git
```

然后在 DSH 插件管理器里「添加插件 → 选择本地目录」，或让 Agent 执行：

```
plugin_manager install_bundle → target: /absolute/path/to/dsh-erw-bridge
```

### 方式三：下载安装包（无需 git）

从 [Releases](https://github.com/Moxise/dsh-erw-bridge/releases/latest) 下载 `dsh-erw-bridge-0.44.0.zip`，解压到任意目录，然后按方式二从该目录安装。

安装完成后**重启 DSH**，新会话生效。

## 首次配置

1. 打开右侧栏「指南」，点「科研工作台」卡片；
2. 点标题栏齿轮，选工作台**内容根**（包含 `Workspace/` 与 `Projects/` 的目录；选到项目子目录会自动纠正）；
3. 同一页可设置「文献拆解模型」，留空则跟随当前会话模型。

设置写回 profile，不写工作台文件。

## 使用

直接用自然语言：

- 「把刚才的质心估计方法记到工作台，项目：星图仿真器」
- 「把这次的实验结果归档成实验条目，编号 4.2」
- 「今天做了这些…记成日志」
- 「导入这个 md 文件到知识库」

命中同题条目时会返回候选、不重复建档；确认追加时用 `mode=append` + 条目 id。

### 自动化档位

`autoCapture`：

- `suggest`（默认）— 会话产出可复用内容时只在回复末尾提示「可归档：…」，不落盘；
- `on` — 直接写成草稿条目；
- `off` — 只有显式要求才写。

## 配置项

| 键 | 默认 | 说明 |
| --- | --- | --- |
| `workspaceRoot` | 空 | 工作台内容根；空值会在面板里提示配置 |
| `mcpServer` | `engineering-research-workbench` | 必须与 `dsh-mcp-client` 的 `serverName` 一致 |
| `defaultProject` | 空 | 新条目默认项目；空则必须显式指定 |
| `autoCapture` | `suggest` | `off` / `suggest` / `on` |
| `constraintsTtlHours` | `24` | 工作台约束缓存有效期 |
| `maxBodyChars` | `20000` | 单条正文上限 |
| `pythonPath` | 空 | 抽 PDF 的解释器，留空依次尝试 `ERW_PYTHON`、`python`、`python3`、`py` |
| `literatureModel` | 空 | 文献拆解专用模型（`provider/model`），留空跟随会话 |

## 安全边界

- 写入只走工作台 MCP，插件不直接改 `Workspace/`；
- 正文含疑似密钥（api key / token / password）时拒绝写入；
- 项目名必须在工作台项目注册表里，禁止虚构；
- 查重命中不新建，避免重复条目。

## 开发

```
index.js   Host：工具、命令、HTTP 接口、系统提示
client.js  客户端：左侧面板 + 右侧栏 tab（手写 JS，无构建步骤）
tools/pdf_text.py  PDF 文本抽取（可选依赖）
```

- 改 `client.js` 后刷新页面即可；
- 改 `index.js` 后需要重启 DSH（设置页「重启插件」只重跑 `apply`，不会重新 import 模块）。

## 相关项目

- [Smooling/engineering-research-workbench](https://github.com/Smooling/engineering-research-workbench) —— 本插件所对接的「工程科研工作台」。插件复用其已有的 MCP 工具、知识库规范与目录约定，**不修改工作台代码**；两者可以独立升级。
- [DeepSeek Harness](https://github.com/deepseek-ai) —— 插件宿主。

## License

[MIT](LICENSE)
