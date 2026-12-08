# DSH × 工程科研工作台 联动插件方案（dsh-erw-bridge）

> 状态：方案待确认 · 2026-12-05
> 目标读者：需求方（你）+ 后续实施会话

---

## 1. 现状盘点（已核实，非推测）

### 1.1 工作台侧

| 事实 | 位置 / 证据 |
| --- | --- |
| 知识条目唯一事实来源是 `Workspace/Knowledge/<Kind>/<id>.md`，Markdown + frontmatter，SQLite 索引只是派生数据 | `kb_constraints(storage)` |
| 七类条目：idea / journal / note / experiment / milestone / summary / literature，各有前缀、状态机、默认正文骨架 | `kb_constraints(kinds)` |
| 命名规范是**硬约束**（`level=error` 直接拒绝写入），标题形如 `知识-方法-背景扣除质心估计` | `kb_constraints(naming)` |
| 已有 MCP 服务：`python -m mcp.server`（stdio），约 25 个工具，覆盖建/改/删/改名/改 kind/体检/项目/待办/索引/图谱/导出 | `mcp/server.py`、`mcp/tools_knowledge.py` |
| MCP 写入已授权：`config/external-access.json` = `{"mcp_write": true}` | 已读文件 |
| MCP 是**直接落盘**，不走工作台内核 Agent 的「草稿确认闸门」；唯一的闸门是命名/字段硬校验 | `mcp/tools_knowledge.py` |
| 工作台 HTTP 服务在 `127.0.0.1:8765`（备选通道） | `README.md:1090` |
| 工作台自身有插件体系（`plugins/<id>/` + `plugin.json` + `backend.py`），可注册 `p_<id>__<tool>` 工具，但那是给**工作台内 Agent** 用的 | `docs/PLUGIN_SPEC.md`、`docs/manual/08-插件使用与开发.md` |

### 1.2 DSH 侧

| 事实 | 证据 |
| --- | --- |
| 已通过 profile 手写接入工作台 MCP：`@deepseek-ai/dsh-mcp-client`，stdio，`D:/Software/Miniforge/python.exe -m mcp.server`，cwd = 工作台根 | `cordis.patch.yml:716-729` |
| 本会话可见工作台工具，名形如 `mcp__engineering-research-workbench__kb_create_entry` | 当前工具表 |
| DSH 插件 = Cordis bundle：`package.json` 声明 `dsh.bundle.patch`，`export function apply(ctx, config)` | `references/host-plugin.md` |
| 可用扩展点（已从运行时 Service/Event 目录核实）：`ctx.tools.register`、`ctx.tools.execute`（可内部调用其他工具，含 MCP 工具）、`ctx.commands.register`、`ctx.systemPrompt.section`、`ctx.on('agent/turn-stopping' / 'session/event' / 'tools/result' / 'session/flush')` | `cordis_inspect_query` |
| 工作区 `D:\Project\Plugin` 目前为空，只有 `.scratch/` | 已勘察 |

### 1.3 缺口（为什么还要插件）

1. **工具是散的**：写一条合规笔记，模型要自觉执行「读约束 → 查项目 → 查重 → 建条目 → 补正文 → 体检」6 步。漏一步就写出歪条目，或者干脆不写。
2. **没有入口**：DSH 里产出的 `.md`、`.csv`、图、整段会话，无法一键变成「条目 + 附件」。
3. **没有收尾动作**：一次研究会话结束，内容留在聊天记录里，工作台不知道。
4. **模型不掌握上下文**：不知道当前有哪些项目、写过哪些相关条目，导致重复建档、项目名瞎拼。

---

## 2. 目标与非目标

### 目标

- **一条命令/一次调用**把内容写成合规条目（命名、frontmatter、正文骨架、项目归属、查重全部由插件兜住）。
- 会话收尾时**主动提议**归档（不替你决定），必要时可开启自动归档。
- 支持把 DSH 工作区里的文件**导入**为条目或附件。
- 全程只走工作台 MCP，**不直接改 `Workspace/` 下的任何文件**。

### 非目标

- 不做双向同步/镜像：工作台是唯一事实来源，DSH 不持副本。
- 不改工作台 Python 代码、不新增工作台插件（P0/P1 阶段）。
- 不做向量检索/RAG（那是工作台 `tools-rag` / RAG 插件的事）。
- 不自动改写已有条目的正文（只追加，且需显式指定）。

---

## 3. 总体架构

```mermaid
flowchart LR
    subgraph DSH["DSH 会话"]
        U[用户 / 模型] -->|"/erw capture"| CMD[命令层]
        U -->|erw_capture 等工具| T[工具层]
        HOOK[钩子层<br/>turn-stopping / session-event] --> S[收尾建议]
    end

    subgraph BRIDGE["dsh-erw-bridge（本插件）"]
        CMD --> ORCH[编排器<br/>查重→规范化→建草稿→补正文→校验]
        T --> ORCH
        CTX[上下文层<br/>约束缓存 + 项目/条目快照] --> PROMPT[systemPrompt 注入]
        ORCH --> ADAPT[MCP 适配器<br/>工具名映射 + schema 校验]
    end

    subgraph ERW["工程科研工作台"]
        MCP[["MCP stdio 服务<br/>mcp__engineering-research-workbench__*"]]
        KB[(Workspace/Knowledge/<Kind>/<id>.md)]
        IDX[(SQLite 派生索引)]
        MCP --> KB
        MCP --> IDX
    end

    ADAPT -->|JSON-RPC| MCP
    CTX -.读.-> MCP
```

**形态**：Host-only Cordis bundle（无客户端 UI）。P2 再考虑设置页面板。
**依赖**：现有 MCP 接入；插件只加一层编排，不重复建连接。

---

## 4. 写入流水线（核心）

每条写入都走同一套顺序，失败在最早一步返回，不产生半成品：

```text
① 读约束（缓存 TTL，工作台版本变更即失效）
② 归一化输入（kind / 项目 / 标题 / 状态 / 标签）
③ 查重（kb_search + kb_list_entries：同 kind × 同项目 × 标题相似度）
   ├─ 命中且可合并 → 追问用户：追加到 <id> / 新建
   └─ 未命中 → 继续
④ 建草稿（kb_create_entry：name + category 交给工具生成规范标题，status=草稿/计划）
⑤ 写正文（kb_update_entry，按 kind 的默认骨架分节）
⑥ 体检（kb_check_entries；有 error → 回滚说明，不静默）
⑦ 回读（kb_get_entry）+ 返回 { id, 路径, 状态, 校验结果 }
```

**幂等**：同内容重复调用 → 命中查重 → 返回已存在 id，不重复建。
**可追溯**：`tags` 自动追加 `dsh`、会话 id 短码、来源类型（`会话` / `导入`）。

---

## 5. 能力清单

### 5.1 工具（Host 工具，模型可调）

| 工具 | 作用 | 关键参数 |
| --- | --- | --- |
| `erw_capture` | 一条内容 → 合规条目（全流水线） | kind, name/title, category, project, body, status, tags, mode(create/append) |
| `erw_import_file` | 文件 → 条目或附件 | path, kind, project, title?, as(entry/attachment) |
| `erw_digest` | 当前会话区间 → journal/summary 草稿 | scope(lastTurn/turnRange), kind, project, date |
| `erw_append` | 向已有条目的小节追加 | doc_id, section, content |
| `erw_link` | 写关系（依据的知识/用到的数据/同系列实验） | from_id, to_id, relation |
| `erw_status` | 自检：MCP 连通、写入授权、索引状态、约束版本 | — |

### 5.2 命令（人可调）

- `/erw capture <kind> [标题]`：把「本条消息」或「上一条回复」写成条目。
- `/erw import <路径...>`：批量导入文件。
- `/erw digest`：把本次会话收尾成日志/总结草稿。
- `/erw status`：同上自检。

### 5.3 钩子（自动化）

| 钩子 | 行为 |
| --- | --- |
| `agent/turn-stopping` | 若本回合产生「可沉淀信号」（新建文件、实验数据、明确结论），在回复末尾附一条归档建议（**只建议，不写盘**） |
| `session/flush` | 记录待归档清单，避免会话丢失 |
| `tools/result` | 统计 `erw_*` 调用与失败原因，用于 `erw_status` |
| 文件监听（P2） | 监听 `inboxDir` 下的 `.md/.csv`，自动导入 |

### 5.4 上下文注入

用 `ctx.systemPrompt.section()` 注入一段**精简工作台写作规约**（约 400 token，不是全文粘贴）：

- 七类口径一句话版；
- 命名前缀表；
- 「写入必须走 MCP，不得直接写文件」；
- 「先查重、项目必须显式」；
- 当前项目清单与默认项目。

约束原文缓存在插件内，TTL 到期或 `erw_status` 发现版本变化时刷新。

---

## 6. 内容 → 条目映射

| DSH 里的东西 | 工作台落点 | 默认状态 |
| --- | --- | --- |
| 一次分析/调试的方法结论 | `note`（方法/原理/模型/架构/数据集） | 草稿 |
| 一次实验：参数、结果、失败模式 | `experiment`（名称带编号） | 进行中 |
| 当天做了什么、阻塞、下一步 | `journal` | 记录 |
| 阶段收口、决策理由 | `summary` | 草稿 |
| 未成形设想 | `idea` | 待整理 |
| 外部论文 | `literature` | 待阅读 |
| 有验收条件的节点 | `milestone` | 计划 |
| 数据文件/图 | 条目正文引用 + `Knowledge/Attachments/` | — |

---

## 7. 配置项

```yaml
id: erw-bridge
name: '@local/dsh-erw-bridge'
config:
  workspaceRoot: D:/Project/engineering-research-workbench
  mcpServer: engineering-research-workbench
  defaultProject: ''          # 为空则每次强制询问，不允许瞎拼
  defaultKind: note
  autoCapture: suggest        # off | suggest | on
  inboxDir: ''                # 空=不开文件监听
  constraintsTtlHours: 24
  maxBodyChars: 20000
```

`autoCapture=on` 时也**先显示将写入的内容摘要**再落盘（MCP 无草稿闸门，插件自己补）。

---

## 8. 安全与一致性

1. **只走 MCP**：代码层面禁止 `fs.write` 到 `Workspace/`；审查点。
2. **默认不自动写**：`suggest` 档只在回复末尾给建议；`on` 档需显式开启。
3. **草稿优先**：新建一律低状态，人工升级。
4. **不覆盖**：正文更新只允许显式 `erw_append`，或 `mode=append` 走查重后确认。
5. **失败显性**：MCP 断连、命名不过、项目不存在、重复标题，全部结构化返回，不吞。
6. **项目白名单**：项目名必须来自 `ws_list_projects`，绝不使用模型虚构的名字。
7. **敏感内容**：正文里的密钥/路径默认不落库（简单正则拦截 `API_KEY`、`token`、`password`）。

---

## 9. 分期与验收

### P0（最小可用，约 1~2 天）

- bundle 骨架 + `install_bundle` 安装成功；
- 上下文注入 + `erw_capture` + `erw_import_file` + `erw_status` + `/erw` 命令；
- 手工验收：说「把刚才的方法记到工作台」→ 一次调用生成 `知识-方法-xxx`，`kb_check_entries` 零 error，前端可见。

### P1

- `erw_digest`（会话提炼）、`erw_append`、`erw_link`；
- 查重与重复处理、收尾建议钩子；
- 验收：同名重复不新建；`autoCapture=off` 时绝不写盘；MCP 断开有明确诊断。

### P2

- 设置页 UI（开关、默认项目、inbox 目录）；
- 文件监听 inbox；
- 与工作台 `report-export` / `metrics-table` 联动（条目直接出报告）。

---

## 10. 风险与未决问题

| 风险 | 缓解 |
| --- | --- |
| MCP 工具名长且随 serverName 变 | 适配器集中映射 + 启动时 `listTools` 校验，缺失即报错 |
| `ctx.tools.execute` 的调用上下文（restrict/权限） | 实施时用运行时 inspection 确认；失败降级为「模型直接调 MCP 工具」 |
| 工作台升级导致工具 schema 变更 | 启动校验 + 版本写入 `erw_status` |
| MCP 直写无确认闸门，误写污染知识库 | 默认草稿状态 + 插件侧预览 + 查重 |
| 自动归档噪音 | 默认 `suggest`，信号阈值可调 |
| 长正文 / 大文件 | `maxBodyChars` 截断并提示；大文件走附件 |

### 需要你拍板的三件事

1. **自动化档位**：默认 `suggest`（只建议）还是 `on`（自动写草稿）？
2. **默认项目**：是否绑定一个默认项目，还是每次都问？
3. **是否要设置页 UI**（P2），还是先纯命令/工具跑通？

---

## 11. 为什么不做在「工作台插件」里

工作台插件跑在工作台进程内，**看不到 DSH 会话**，只能做 UI 面板和给工作台内 Agent 加工具；要实现「DSH 里说一句话就归档」，必须在 DSH 侧拦截会话。两边都做的唯一正当理由是 P2 的 UI，且届时优先用 DSH 侧 UI。
