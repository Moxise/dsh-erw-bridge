/**
 * dsh-erw-bridge —— DeepSeek Harness × 工程科研工作台 桥接插件
 *
 * 职责：把「DSH 会话里产出的笔记/实验记录/文件」按工作台的存放规则、命名规范、
 * 七类条目骨架写成知识条目。写入**只走 MCP**（profile 里已配置的
 * @deepseek-ai/dsh-mcp-client），本插件绝不直接改 Workspace/ 下的文件，
 * 以免绕开命名硬校验、索引与活动日志。
 *
 * 三个模型工具：
 * - erw_capture     一条内容 → 合规条目（查重 / 建草稿 / 补正文 / 回读）
 * - erw_import_file 本地文件 → 条目（解析 frontmatter 与 H1）
 * - erw_status      自检：MCP 连通、项目清单、索引状态、当前配置
 *
 * 一个人类命令：/erw [status]
 *
 * 默认 autoCapture=suggest：只在回复末尾给「可归档」建议，绝不自动落盘。
 */

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const name = 'erw-bridge';
export const inject = ['tools', 'systemPrompt', 'commands', 'webServer'];

/**
 * 最近一次激活的插件上下文。
 *
 * DSH 重载插件时会重新执行 apply，但上一实例通过 `webServer.register` 挂上的
 * 路由仍留在路由表里；那个旧 handler 捕获的是已失效的 ctx，取服务会抛
 * `cannot get required service ... in inactive context`。HTTP 处理一律走这个
 * 指针取当前上下文，旧路由因此也能继续工作，直到进程重启把它们一并丢弃。
 */
let activeHost = null;

const KINDS = ['idea', 'journal', 'note', 'experiment', 'milestone', 'summary', 'literature'];
const NOTE_CATEGORIES = ['架构', '方法', '模型', '原理', '数据集'];

const KIND_HINT = {
  idea: '未成形的念头',
  journal: '当天做了什么、阻塞、下一步',
  note: '可复用的方法/原理/模型/架构/数据集',
  experiment: '一次具体实验：配置、数据与口径、结果、失效模式',
  milestone: '有验收条件的节点',
  summary: '阶段收口：完成、产出、经验、下一阶段',
  literature: '外部论文的结论与出处',
};

const DEFAULTS = {
  // 首次安装后为空：在右侧栏「科研工作台 → 齿轮」里选一次工作台内容根即可。
  workspaceRoot: '',
  mcpServer: 'engineering-research-workbench',
  defaultProject: '',
  autoCapture: 'suggest',
  constraintsTtlHours: 24,
  maxBodyChars: 20000,
  // 抽 PDF 原文用的 Python 解释器；留空则依次尝试 ERW_PYTHON、python、python3、py。
  pythonPath: '',
  // 文献拆解专用模型（`provider/model`）；留空跟随 DSH 当前默认模型。
  literatureModel: '',
  // 工作台项目 → 实际工程目录，用于撰写日志/报告时拉取项目进展。
  projectDirs: {},
};

/** 工作台 MCP 工具全名。 */
function mcpToolName(cfg, tool) {
  return `mcp__${cfg.mcpServer}__${tool}`;
}

/** 把工具结果里的 content 归一成文本。 */
function extractContent(content) {
  if (content === null || content === undefined) return '';
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((item) => {
        if (typeof item === 'string') return item;
        if (item && typeof item.text === 'string') return item.text;
        if (item && typeof item.content === 'string') return item.content;
        return '';
      })
      .join('');
  }
  if (typeof content === 'object') {
    if (typeof content.text === 'string') return content.text;
    try {
      return JSON.stringify(content);
    } catch {
      return '';
    }
  }
  return String(content);
}

/** 会话工作目录（导入相对路径时用）。 */
function cwdOf(agent) {
  const candidates = [agent?.cwd, agent?.meta?.cwd, agent?.session?.cwd];
  for (const value of candidates) {
    if (typeof value === 'string' && value.trim().length > 0) return value;
  }
  return process.cwd();
}

/** 去掉空字符串/空数组字段，避免把 undefined 传给 MCP。 */
function compact(object) {
  const out = {};
  for (const [key, value] of Object.entries(object)) {
    if (value === undefined || value === null) continue;
    if (typeof value === 'string' && value.trim() === '') continue;
    if (Array.isArray(value) && value.length === 0) continue;
    out[key] = value;
  }
  return out;
}

/** 简单敏感字段拦截：不把密钥写进知识库。 */
function findSecret(text) {
  const pattern = /(api[_-]?key|secret|password|passwd|access[_-]?token)\s*[:=]\s*["']?[A-Za-z0-9_\-./+]{12,}/i;
  const match = pattern.exec(String(text ?? ''));
  return match ? match[1] : null;
}

/** 拆分 Markdown 的 frontmatter 与首个 H1。 */
function splitMarkdown(raw) {
  let text = String(raw ?? '').replace(/^\uFEFF/, '');
  let frontmatter = {};
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text);
  if (match) {
    frontmatter = {};
    for (const line of match[1].split(/\r?\n/)) {
      const kv = /^([A-Za-z_][\w-]*)\s*:\s*(.+)$/.exec(line.trim());
      if (kv) frontmatter[kv[1]] = kv[2].replace(/^["']|["']$/g, '').trim();
    }
    text = text.slice(match[0].length);
  }
  let h1 = '';
  const h1Match = /^#\s+(.+)$/m.exec(text);
  if (h1Match) {
    h1 = h1Match[1].trim();
    text = text.replace(h1Match[0], '').replace(/^\s*\n/, '');
  }
  return { frontmatter, body: text.trim(), h1 };
}

/** 追加正文：已存在则跳过，避免重复落同一段。 */
function mergeBody(oldBody, addition) {
  const head = String(oldBody ?? '').trim();
  const tail = String(addition ?? '').trim();
  if (!tail) return head;
  if (!head) return tail;
  if (head.includes(tail)) return head;
  return `${head}\n\n${tail}\n`;
}

/** 从任意项目列表结构里取名字。 */
function projectNames(payload) {
  if (!payload) return [];
  const rows = payload.projects ?? payload.items ?? (Array.isArray(payload) ? payload : []);
  if (!Array.isArray(rows)) return [];
  return rows
    .map((row) => (typeof row === 'string' ? row : row?.name ?? row?.title ?? row?.id))
    .filter((value) => typeof value === 'string' && value.trim().length > 0);
}

/** 直接读工作台自己的项目注册表（只读；与 UI/MCP 同一份事实来源）。 */
function projectNamesFromFile(workspaceRoot) {
  try {
    const file = path.join(String(workspaceRoot), 'Workspace', 'System', 'projects.json');
    const rows = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!Array.isArray(rows)) return [];
    return rows
      .map((row) => (typeof row === 'string' ? row : row?.name))
      .filter((value) => typeof value === 'string' && value.trim().length > 0);
  } catch {
    return [];
  }
}

export function apply(host, rawConfig) {
  activeHost = host;
  const cfg = { ...DEFAULTS, ...(rawConfig ?? {}) };
  const disposers = [];
  const state = {
    constraints: {},
    constraintsAt: 0,
  };

  // ---------------------------------------------------------------- MCP 调用

  /**
   * 通过 Host 的 tools.execute 批量通道调用一个已注册的 MCP 工具。
   * 保留 Host 的 scoped executor、guards 与结果包装，不绕过权限。
   */
  async function callMcp(agent, tool, args, signal) {
    const full = mcpToolName(cfg, tool);
    const tools = (activeHost ?? host).tools;
    if (!tools || typeof tools.execute !== 'function') {
      throw new Error('当前 Host 没有可用的 tools.execute，无法调用工作台 MCP');
    }
    let known = true;
    try {
      const definition = typeof tools.get === 'function' ? tools.get(full, agent) : undefined;
      known = definition !== undefined;
    } catch {
      known = true;
    }
    if (!known) {
      throw new Error(
        `工作台 MCP 工具不可用：${full}。` +
          `请确认 profile 中 dsh-mcp-client 的 serverName 等于 "${cfg.mcpServer}"，` +
          `且工作台服务能启动（python -m mcp.server）。`,
      );
    }
    const callId = `erw-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    let outcome;
    try {
      outcome = await tools.execute({
        calls: [
          {
            type: 'tool-call',
            id: callId,
            name: full,
            arguments: JSON.stringify(args ?? {}),
          },
        ],
        agent,
        signal: signal ?? AbortSignal.timeout(120_000),
      });
    } catch (error) {
      const cause = error && typeof error === 'object' && 'cause' in error ? error.cause : undefined;
      const detail = cause instanceof Error ? cause.message : cause ? String(cause) : '';
      throw new Error(
        `调用工作台 MCP 工具 ${tool} 失败：${error instanceof Error ? error.message : String(error)}` +
          (detail ? `（原因：${detail}）` : '') +
          `。请确认工作台 MCP 连接可用。`,
      );
    }
    const results = Array.isArray(outcome) ? outcome : outcome?.results;
    const result = Array.isArray(results) ? results[0]?.result : undefined;
    if (!result) throw new Error(`工作台工具 ${tool} 没有返回结果`);
    const text = extractContent(result.content);
    if (result.isError) throw new Error(text || `工作台工具 ${tool} 执行失败`);
    if (!text) return {};
    try {
      return JSON.parse(text);
    } catch {
      return { _text: text };
    }
  }

  /** 约束缓存：首次写入前拉一次，之后按 TTL 刷新。 */
  async function constraintsOf(agent, force = false, signal) {
    const ttl = Math.max(1, Number(cfg.constraintsTtlHours) || 24) * 3600_000;
    const fresh = state.constraintsAt > 0 && Date.now() - state.constraintsAt < ttl;
    if (fresh && !force) return state.constraints;
    const topics = ['storage', 'naming', 'kinds', 'schema'];
    const next = {};
    for (const topic of topics) {
      try {
        const payload = await callMcp(agent, 'kb_constraints', { topic }, signal);
        const text = payload?.[topic] ?? payload?._text;
        if (typeof text === 'string') next[topic] = text;
      } catch (error) {
        // 约束读取失败不应阻断写入：工作台工具自身仍会做硬校验。
        next[topic] = `__ERROR__${error instanceof Error ? error.message : String(error)}`;
      }
    }
    state.constraints = next;
    state.constraintsAt = Date.now();
    return next;
  }

  // ---------------------------------------------------------------- 业务

  /** 查重：同 kind 的疑似同题条目。 */
  async function findDuplicates(agent, kind, query, signal) {
    if (!query || query.trim().length < 2) return [];
    const payload = await callMcp(agent, 'kb_search', { query: query.trim(), limit: 8 }, signal);
    const hits = Array.isArray(payload?.hits) ? payload.hits : [];
    return hits
      .filter((hit) => !hit?.kind || hit.kind === kind)
      .slice(0, 5)
      .map((hit) => ({
        id: hit?.id ?? hit?.doc_id ?? null,
        title: hit?.title ?? hit?.name ?? null,
        kind: hit?.kind ?? kind,
      }))
      .filter((hit) => hit.id || hit.title);
  }

  /** 核心写入：查重 → 建条目 → 补正文 → 返回校验结果。 */
  async function capture(agent, args, signal) {
    const kind = String(args?.kind ?? '').trim();
    if (!KINDS.includes(kind)) {
      return { written: false, error: `kind 必须是 ${KINDS.join(' / ')} 之一` };
    }
    const mode = args?.mode === 'append' ? 'append' : 'create';
    const maxChars = Math.max(1000, Number(cfg.maxBodyChars) || 20000);
    let body = String(args?.body ?? '').trim();
    let truncated = false;
    if (body.length > maxChars) {
      body = body.slice(0, maxChars);
      truncated = true;
    }
    const secret = findSecret(body);
    if (secret) {
      return { written: false, error: `正文疑似包含敏感字段（${secret}），已拒绝写入。请先脱敏。` };
    }

    // ---- 追加模式
    if (mode === 'append') {
      const docId = String(args?.doc_id ?? '').trim();
      if (!docId) return { written: false, error: 'append 模式需要 doc_id' };
      const current = await callMcp(agent, 'kb_get_entry', { doc_id: docId }, signal);
      const entry = current?.entry ?? current ?? {};
      const merged = mergeBody(entry?.body, body);
      const updated = await callMcp(agent, 'kb_update_entry', { doc_id: docId, body: merged }, signal);
      if (!updated?.updated) {
        return {
          written: false,
          error: updated?._hint ?? '工作台拒绝更新',
          validation: updated?.validation,
          field_issues: updated?.field_issues,
        };
      }
      return {
        written: true,
        mode,
        id: docId,
        title: entry?.title ?? null,
        kind: entry?.kind ?? kind,
        validation: updated?.validation,
        truncated,
      };
    }

    // ---- 新建模式
    const name = String(args?.name ?? '').trim();
    const title = String(args?.title ?? '').trim();
    const category = String(args?.category ?? '').trim();
    if (!name && !title) return { written: false, error: '需要 name（名称段）或 title（完整标题）' };
    if (!title && kind === 'note' && !NOTE_CATEGORIES.includes(category)) {
      return {
        written: false,
        error: `note 条目需要 category：${NOTE_CATEGORIES.join(' / ')}`,
      };
    }
    const project = String(args?.project ?? '').trim() || String(cfg.defaultProject ?? '').trim();
    if (project) {
      const known = projectNamesFromFile(workbenchRoot());
      if (known.length > 0 && !known.includes(project)) {
        return {
          written: false,
          error: `项目 "${project}" 不在工作台项目列表中。可选：${known.join(' / ')}`,
        };
      }
    }
    const tags = [];
    for (const tag of Array.isArray(args?.tags) ? args.tags : []) {
      const value = String(tag ?? '').trim();
      if (value && !tags.includes(value)) tags.push(value);
    }
    if (!tags.includes('dsh')) tags.push('dsh');

    const query = title || name;
    const duplicates = await findDuplicates(agent, kind, query, signal);
    if (duplicates.length > 0 && !args?.allow_duplicate) {
      return {
        written: false,
        duplicates,
        hint: '已存在疑似同题条目，未写入。确认追加请用 mode=append + doc_id；确认新建请传 allow_duplicate=true。',
      };
    }

    await constraintsOf(agent, false, signal);

    const createArgs = compact({
      kind,
      name: title ? '' : name,
      title,
      category,
      status: String(args?.status ?? '').trim(),
      projects: project ? [project] : [],
      tags,
      // journal / summary / experiment 的日期字段，快速记录会带上当天日期
      record_date: String(args?.record_date ?? '').trim(),
    });
    const created = await callMcp(agent, 'kb_create_entry', createArgs, signal);
    if (!created?.created) {
      return {
        written: false,
        error: created?._hint ?? '工作台拒绝写入（命名或字段不符合规范）',
        validation: created?.validation,
        field_issues: created?.field_issues,
      };
    }
    const entry = created?.entry ?? {};
    let validation = created?.validation;
    if (body) {
      const updated = await callMcp(agent, 'kb_update_entry', { doc_id: entry.id, body }, signal);
      if (updated?.updated) validation = updated.validation ?? validation;
    }
    return {
      written: true,
      mode,
      id: entry?.id ?? null,
      title: entry?.title ?? title ?? name,
      kind,
      dir: created?.dir ?? null,
      project: project || null,
      tags,
      truncated,
      validation,
    };
  }

  /** 导入一个本地文件为条目。 */
  async function importFile(agent, args, signal) {
    const raw = String(args?.path ?? '').trim();
    if (!raw) return { written: false, error: '需要 path' };
    const absolute = path.isAbsolute(raw) ? raw : path.resolve(cwdOf(agent), raw);
    let stat;
    try {
      stat = fs.statSync(absolute);
    } catch {
      return { written: false, error: `文件不存在：${absolute}` };
    }
    if (!stat.isFile()) return { written: false, error: `不是文件：${absolute}` };
    if (stat.size > 2 * 1024 * 1024) {
      return { written: false, error: '文件超过 2 MB，请先拆分或改为实验留档附件。' };
    }
    const parsed = splitMarkdown(fs.readFileSync(absolute, 'utf8'));
    const stem = path.basename(absolute, path.extname(absolute));
    const guess = String(args?.name ?? '').trim()
      || String(parsed.frontmatter?.title ?? '').trim()
      || String(parsed.h1 ?? '').trim()
      || stem;
    // 工作台标题可能自带前缀，导入时去掉前缀与类别词，交给工具重新拼。
    const stripped = guess.replace(/^(灵感|日志|知识|实验|里程碑|总结|文献)-/, '').replace(/^(架构|方法|模型|原理|数据集)-/, '');
    const kind = String(args?.kind ?? '').trim() || 'note';
    const category = String(args?.category ?? '').trim() || (kind === 'note' ? '方法' : '');
    const result = await capture(agent, {
      kind,
      name: stripped || stem,
      category,
      project: args?.project,
      tags: args?.tags,
      status: args?.status,
      body: parsed.body,
      allow_duplicate: args?.allow_duplicate,
      mode: args?.mode,
      doc_id: args?.doc_id,
    }, signal);
    return { ...result, source: absolute };
  }

  // ---------------------------------------------------------------- 工具定义

  function textTool(toolName, description, parameters, run) {
    return {
      name: toolName,
      description,
      parameters,
      output: {
        schema: {
          type: 'object',
          properties: { text: { type: 'string', description: '结果说明（JSON 文本）' } },
          required: ['text'],
          additionalProperties: false,
        },
        render: (_args, value) => [{ type: 'text', text: String(value?.text ?? '') }],
      },
      execute: async (args, exec) => ({ text: String(await run(args ?? {}, exec)) }),
    };
  }

  function registerTool(definition) {
    const dispose = host.tools.register(definition);
    if (typeof dispose === 'function') disposers.push(dispose);
  }

  registerTool(
    textTool(
      'erw_capture',
      '把一段内容按工程科研工作台的规范写成知识条目：自动查重、按 kind 拼规范标题、建条目、写入正文，并返回条目 id 与校验结果。写入只走工作台 MCP（不直接改文件）。',
      {
        type: 'object',
        properties: {
          kind: {
            type: 'string',
            enum: KINDS,
            description: KINDS.map((kind) => `${kind}=${KIND_HINT[kind]}`).join('；'),
          },
          name: { type: 'string', description: '名称段（不含前缀与类别词），由工作台按规范拼成标题。note 需配合 category。' },
          title: { type: 'string', description: '完整标题（可选，优先于 name）。不确定规范时请用 name + category。' },
          category: { type: 'string', enum: NOTE_CATEGORIES, description: '仅 note 使用：架构 / 方法 / 模型 / 原理 / 数据集。' },
          project: { type: 'string', description: '项目归属。必须来自工作台已有项目；为空则用插件默认项目，再为空则不挂项目。' },
          body: { type: 'string', description: '正文 Markdown。按该 kind 的默认骨架分节（如实验：目标与假设/配置与参数/数据与口径/结果/结论与失效模式）。' },
          tags: { type: 'array', items: { type: 'string' }, description: '标签（可选，会自动追加 dsh）。' },
          status: { type: 'string', description: '状态（可选）。不传则用该 kind 的首个状态，通常是草稿/计划/记录。' },
          mode: { type: 'string', enum: ['create', 'append'], description: 'create（默认）新建；append 追加到已有条目。' },
          doc_id: { type: 'string', description: 'append 模式必填：目标条目 id。' },
          allow_duplicate: { type: 'boolean', description: '查重命中后仍强制新建（默认 false）。' },
        },
        required: ['kind'],
        additionalProperties: false,
      },
      async (args, exec) => {
        const result = await capture(exec?.agent, args, exec?.signal);
        return JSON.stringify(result, null, 2);
      },
    ),
  );

  registerTool(
    textTool(
      'erw_import_file',
      '把一个本地 Markdown/文本文件导入为工程科研工作台的知识条目（解析 frontmatter 与首个 H1，自动推断名称，其余同 erw_capture）。',
      {
        type: 'object',
        properties: {
          path: { type: 'string', description: '文件路径（绝对或相对当前会话工作目录）。' },
          kind: { type: 'string', enum: KINDS, description: '默认 note。' },
          category: { type: 'string', enum: NOTE_CATEGORIES, description: '仅 note 使用，默认 方法。' },
          name: { type: 'string', description: '覆盖推断出的名称段。' },
          project: { type: 'string', description: '项目归属（可选）。' },
          tags: { type: 'array', items: { type: 'string' }, description: '标签（可选）。' },
          status: { type: 'string', description: '状态（可选）。' },
          allow_duplicate: { type: 'boolean', description: '查重命中后仍强制新建（默认 false）。' },
        },
        required: ['path'],
        additionalProperties: false,
      },
      async (args, exec) => {
        const result = await importFile(exec?.agent, args, exec?.signal);
        return JSON.stringify(result, null, 2);
      },
    ),
  );

  registerTool(
    textTool(
      'erw_status',
      '自检 dsh-erw-bridge：工作台 MCP 是否连通、有哪些项目、索引状态如何、当前插件配置是什么。写入前不确定环境时先调用它。',
      { type: 'object', properties: {}, additionalProperties: false },
      async (_args, exec) => {
        const agent = exec?.agent;
        const signal = exec?.signal;
        const report = {
          ok: true,
          plugin: 'dsh-erw-bridge',
          workspaceRoot: cfg.workspaceRoot,
          mcpServer: cfg.mcpServer,
          autoCapture: cfg.autoCapture,
          defaultProject: cfg.defaultProject || null,
          mcpTools: {
            capture: mcpToolName(cfg, 'kb_create_entry'),
            search: mcpToolName(cfg, 'kb_search'),
            constraints: mcpToolName(cfg, 'kb_constraints'),
          },
        };
        try {
          const constraints = await constraintsOf(agent, true, signal);
          const okOf = (topic) => typeof constraints[topic] === 'string' && !constraints[topic].startsWith('__ERROR__');
          report.constraints = {
            storage: okOf('storage'),
            naming: okOf('naming'),
            kinds: okOf('kinds'),
            schema: okOf('schema'),
            cachedAt: new Date(state.constraintsAt).toISOString(),
          };
          if (!okOf('naming')) {
            report.ok = false;
            report.error = String(constraints.naming ?? '').replace(/^__ERROR__/, '');
          }
        } catch (error) {
          report.ok = false;
          report.error = error instanceof Error ? error.message : String(error);
        }
        const localProjects = projectNamesFromFile(workbenchRoot());
        if (localProjects.length > 0) {
          report.projects = localProjects;
          report.projectsSource = 'System/projects.json';
        } else {
          try {
            report.projects = projectNames(await callMcp(agent, 'ws_list_projects', {}, signal));
            report.projectsSource = 'mcp';
          } catch (error) {
            report.ok = false;
            report.projectsError = error instanceof Error ? error.message : String(error);
          }
        }
        try {
          const index = await callMcp(agent, 'ws_index_status', {}, signal);
          report.index = index?.version ?? index?.lastSync ?? index?._text ?? index;
        } catch (error) {
          report.indexError = error instanceof Error ? error.message : String(error);
        }
        return JSON.stringify(report, null, 2);
      },
    ),
  );

  // ---------------------------------------------------------------- /erw 命令

  if (host.commands && typeof host.commands.register === 'function') {
    try {
      const dispose = host.commands.register({
        definitionId: 'dsh-erw-bridge',
        name: 'erw',
        description: '工程科研工作台：/erw status 检查连通；归档请直接说「记到工作台」',
        input: { hint: '[status]' },
        recordInput: false,
        handler: async (invocation) => {
          const raw = String(invocation?.rawInput ?? '').trim();
          const agent = invocation?.agent;
          if (raw === '' || raw === 'status') {
            try {
              const local = projectNamesFromFile(workbenchRoot());
              const projects = local.length > 0
                ? local
                : projectNames(await callMcp(agent, 'ws_list_projects', {}, invocation?.signal));
              const index = await callMcp(agent, 'ws_index_status', {}, invocation?.signal);
              const lines = [
                '工程科研工作台桥接 · 已连接',
                `MCP 服务：${cfg.mcpServer}`,
                `自动档位：${cfg.autoCapture}`,
                `默认项目：${cfg.defaultProject || '未设置（写入时必须显式指定）'}`,
                `项目：${projects.length ? projects.join('、') : '（无）'}`,
                `索引：${index?.version ?? index?.lastSync ?? '未知'}`,
                '',
                '归档用法：直接在对话里说「把刚才的…记到工作台（项目：X）」，模型会调用 erw_capture。',
              ];
              return { kind: 'success', text: lines.join('\n') };
            } catch (error) {
              return {
                kind: 'error',
                text: `工作台不可达：${error instanceof Error ? error.message : String(error)}`,
              };
            }
          }
          return {
            kind: 'success',
            text: '用法：/erw status 检查连通。归档请直接说「把刚才的…记到工作台」，模型会调用 erw_capture。',
          };
        },
      });
      if (typeof dispose === 'function') disposers.push(dispose);
    } catch {
      // 命令注册失败不影响工具与提示注入。
    }
  }

  // ---------------------------------------------------------------- 右侧面板 HTTP 接口

  const API_PREFIX = '/dsh-erw-bridge/api/v1';

  function sendJson(response, status, body) {
    try {
      response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
      response.end(JSON.stringify(body));
    } catch {
      // 连接已断开时忽略写回。
    }
  }

  function requestMethod(request) {
    return String(request?.method ?? 'GET').toUpperCase();
  }

  function queryParams(request) {
    try {
      return new URL(String(request?.url ?? '/'), 'http://dsh-erw.invalid').searchParams;
    } catch {
      return new URLSearchParams();
    }
  }

  /** 读 POST 体：兼容宿主已解析的 request.body 与 Node 流两种形态。 */
  async function readJsonBody(request) {
    if (request?.body !== undefined) {
      if (typeof request.body === 'string') {
        try {
          return JSON.parse(request.body);
        } catch {
          throw new Error('请求体不是合法 JSON');
        }
      }
      return request.body;
    }
    if (typeof request?.on !== 'function') throw new Error('缺少请求体');
    return await new Promise((resolve, reject) => {
      let size = 0;
      const chunks = [];
      request.on('data', (chunk) => {
        size += chunk.length;
        if (size > 4 * 1024 * 1024) {
          reject(new Error('请求体过大'));
          return;
        }
        chunks.push(chunk);
      });
      request.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        try {
          resolve(text ? JSON.parse(text) : {});
        } catch {
          reject(new Error('请求体不是合法 JSON'));
        }
      });
      request.on('error', (error) => reject(error));
    });
  }

  /** HTTP 侧独立调用工作台 MCP（没有 agent 上下文）。 */
  async function httpMcp(tool, args) {
    return callMcp(undefined, tool, args, AbortSignal.timeout(30_000));
  }

  // ---------------------------------------------------------------- 模型辅助

  function serviceOf(name) {
    try {
      return typeof host.get === 'function' ? host.get(name) : undefined;
    } catch {
      return undefined;
    }
  }

  /** 解析 `provider/model` 形式的模型引用；空串或格式不对返回 null（表示跟随默认模型）。 */
  function parseModelRef(value) {
    const text = String(value ?? '').trim();
    if (!text) return null;
    const index = text.indexOf('/');
    if (index <= 0 || index === text.length - 1) return null;
    return { provider: text.slice(0, index), model: text.slice(index + 1) };
  }

  /** 文献拆解用的模型：配置为空时跟随 DSH 当前默认模型。 */
  function literatureModelOverride() {
    return parseModelRef(cfg.literatureModel);
  }

  /** 用 DSH 当前默认模型（或指定模型）跑一次一次性补全，返回文本与模型信息。 */
  async function llmComplete(system, prompt, signal, maxTokens = 2000, override) {
    const llm = serviceOf('llm');
    if (!llm || typeof llm.stream !== 'function') {
      throw new Error('当前 Host 没有可用的 llm 服务，无法调用模型');
    }
    const picker = serviceOf('agentDefaultModel');
    const fallback = picker && typeof picker.currentSelection === 'function' ? picker.currentSelection() : undefined;
    const selection = override?.provider && override?.model ? override : fallback;
    if (!selection?.provider || !selection?.model) {
      throw new Error('未取到默认模型，请先在 DSH 里选择一个模型');
    }
    const options = {
      provider: selection.provider,
      model: selection.model,
      system,
      messages: [{ role: 'user', content: [{ type: 'text', text: prompt }] }],
      maxTokens,
      signal: signal ?? AbortSignal.timeout(180_000),
    };
    if (selection.reasoningEffort) options.reasoningEffort = selection.reasoningEffort;
    let text = '';
    for await (const chunk of llm.stream(options)) {
      if (chunk?.type === 'text-delta' && typeof chunk.text === 'string') text += chunk.text;
    }
    return { text: text.trim(), provider: selection.provider, model: selection.model };
  }

  /** 用 DSH 当前默认模型跑一次一次性补全，返回纯文本。 */
  async function llmText(system, prompt, signal, maxTokens) {
    const result = await llmComplete(system, prompt, signal, maxTokens);
    return result.text;
  }

  const JOURNAL_SYSTEM = [
    '你是科研工作台的记录助手，帮用户把当天的科研工作整理成一条规范的中文日志。',
    '只输出 Markdown 正文，不要输出标题（工作台会自动加标题），不要输出代码块围栏。',
    '结构固定为三个二级标题：## 今日进展、## 问题与阻塞、## 下一步。',
    '必须基于用户提供的要点，不要编造实验数值、文献名或结论；信息不足时如实写「待补充」。',
    '一条要点不超过两句，动词开头，避免空话套话。',
  ].join('\n');

  const WEEKLY_SYSTEM = [
    '你是科研工作台的周报助手，根据一周的日志条目撰写中文周报。',
    '只输出 Markdown 正文，不要输出总标题，不要输出代码块围栏。',
    '结构：## 本周进展（按项目分小节，每节用要点列出实质进展）、## 问题与阻塞、## 下周计划。',
    '只写项目自身的更新与改进：性能、功能、实验结论、验收结果。不要写文档整理、知识拆分、子项目归档这类文本类工作。',
    '每条都要能追溯到给出的日志；不要编造日志里没有的数字或结论。',
  ].join('\n');

  const LITERATURE_SYSTEM = [
    '你是科研文献的知识拆解助手。输入是一篇文献条目（Markdown，含标题、作者、摘要、核心结论、方法与数据、与当前研究的关系、摘录与批注）。',
    '你要把它拆成「可独立建档的知识点」和「读懂它需要的前置知识」，供研究者快速理解并沉淀进知识库。',
    '只输出一个 JSON 对象，不要输出解释文字，不要加代码块围栏。字段如下：',
    '{',
    '  "summary": "两句以内的中文核心结论",',
    '  "keywords": ["3-6 个关键词"],',
    '  "knowledge": [{',
    '    "title": "知识点名称，中文，12 字以内，不要带「知识-」「方法-」这类前缀",',
    '    "category": "方法|原理|模型|架构|数据集 之一",',
    '    "summary": "这条知识本身讲什么，60-160 字，可直接作为知识条目摘要",',
    '    "body": "展开说明，Markdown，2-4 个 ### 小节（例：适用前提与符号 / 原理与公式 / 实现与用法 / 易错点与边界，按文献实际取舍）；可用表格与公式",',
    '    "prerequisites": ["读懂它需要的前置知识，0-3 条，每条 10 字以内"],',
    '    "evidence": "文献中的依据（章节、图号、表号或实验名）"',
    '  }],',
    '  "prerequisites": [{ "title": "全文层面的前置知识", "why": "为什么需要，20 字以内" }],',
    '  "readingPath": ["建议的阅读顺序，3-5 步，每步一句话"]',
    '}',
    '要求：knowledge 取 3-6 条，覆盖文献最核心的贡献，不要面面俱到；prerequisites 只写真正卡住理解的概念，没有就给空数组；',
    '不要编造文献里没有的数字、公式或结论，信息不足时宁可写「文献未给出」。',
    '这些知识点会直接写成知识库笔记：摘要控制在 160 字内并写清适用边界，正文用 ### 小节组织（不要用 ##）。',
  ].join('\n');

  /** 从模型输出里抠出 JSON：容忍代码块围栏、前后说明文字与结尾多余字符。 */
  function parseJsonLoose(text) {
    const raw = String(text ?? '').trim();
    if (!raw) throw new Error('模型没有返回内容');
    const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(raw);
    const candidate = fenced ? fenced[1] : raw;
    const start = candidate.indexOf('{');
    const end = candidate.lastIndexOf('}');
    if (start < 0 || end <= start) throw new Error('模型没有返回 JSON 对象，请重试');
    const slice = candidate.slice(start, end + 1);
    try {
      return JSON.parse(slice);
    } catch {
      // 常见退化：中文引号、尾逗号、单引号键。
      const repaired = slice
        .replace(/[“”]/g, '"')
        .replace(/,\s*([}\]])/g, '$1')
        .replace(/'([^'\n]*)'(\s*:)/g, '"$1"$2');
      return JSON.parse(repaired);
    }
  }

  /** 把模型给的知识点整形成稳定结构：字段缺失、类别非法、长度越界都在这里收口。 */
  function normalizeLiteratureAnalysis(raw) {
    const text = (value, limit) => String(value ?? '').trim().slice(0, limit);
    const list = (value) => (Array.isArray(value) ? value : []);
    const categories = new Set(['方法', '原理', '模型', '架构', '数据集']);
    const knowledge = list(raw?.knowledge)
      .map((item) => {
        const category = text(item?.category, 8);
        return {
          title: text(item?.title, 40),
          category: categories.has(category) ? category : '方法',
          summary: text(item?.summary, 400),
          body: text(item?.body, 4000),
          prerequisites: list(item?.prerequisites).map((value) => text(value, 40)).filter(Boolean).slice(0, 4),
          evidence: text(item?.evidence, 120),
        };
      })
      .filter((item) => item.title);
    return {
      summary: text(raw?.summary, 400),
      keywords: list(raw?.keywords).map((value) => text(value, 24)).filter(Boolean).slice(0, 8),
      knowledge,
      prerequisites: list(raw?.prerequisites)
        .map((item) => ({ title: text(item?.title ?? item, 60), why: text(item?.why, 120) }))
        .filter((item) => item.title),
      readingPath: list(raw?.readingPath).map((value) => text(value, 160)).filter(Boolean).slice(0, 8),
    };
  }


  // ---------------------------------------------------------------- 工作台文件树

  /** 文件树跳过项：隐藏目录、依赖、缓存与运行时产物。 */
  const TREE_SKIP = new Set(['node_modules', '__pycache__', 'dist', 'build']);
  const TREE_SKIP_PREFIXES = ['ResearchWorkbench.runtime-'];
  const TREE_MAX_NODES = 800;

  /** 目录是否像一个工作台内容根（含 Projects 或 Knowledge）。 */
  function looksLikeContentRoot(dir) {
    return isDir(path.join(dir, 'Projects')) || isDir(path.join(dir, 'Knowledge'));
  }

  /**
   * 把任意起点归一成工作台内容根：
   * 1. `<起点>/Workspace` 存在 → 用它（起点是工作台根）；
   * 2. 起点本身含 Projects/Knowledge → 用它；
   * 3. 向上最多 8 层找含 Projects/Knowledge 的祖先（起点被误设成项目子目录时）；
   * 4. 都不满足 → 原样返回，由调用方决定回退。
   */
  function normalizeContentRoot(start) {
    let current;
    try {
      current = fs.realpathSync(start);
    } catch {
      return start;
    }
    const nested = path.join(current, 'Workspace');
    if (isDir(nested)) return nested;
    if (looksLikeContentRoot(current)) return current;
    let cursor = current;
    for (let depth = 0; depth < 8; depth += 1) {
      const parent = path.dirname(cursor);
      if (!parent || parent === cursor) break;
      if (looksLikeContentRoot(parent)) return fs.realpathSync(parent);
      cursor = parent;
    }
    return current;
  }

  /** 工作台内容根：由 workspaceRoot 归一而来，返回真实路径以对齐符号链接。 */
  function workspaceContentRoot() {
    const base = String(cfg.workspaceRoot ?? '').trim();
    if (!base) throw new Error('未配置 workspaceRoot');
    try {
      return normalizeContentRoot(base);
    } catch {
      return base;
    }
  }

  /** 把请求里的相对路径解析到根内；词法与真实路径各校验一次，越界直接拒绝。 */
  function safeResolve(root, relative) {
    const rel = String(relative ?? '').replace(/\\/g, '/').replace(/^\/+/, '');
    const base = path.resolve(root);
    const target = path.resolve(base, rel);
    if (target !== base && !target.startsWith(base + path.sep)) throw new Error('路径越界');
    try {
      const realBase = fs.realpathSync(base);
      const realTarget = fs.realpathSync(target);
      if (realTarget !== realBase && !realTarget.startsWith(realBase + path.sep)) throw new Error('路径越界');
      return realTarget;
    } catch (error) {
      // 目标不存在时保留字面路径，让调用方返回 404。
      if (error && error.code === 'ENOENT') return target;
      throw error;
    }
  }

  /** 对外错误文案：不回显本机绝对路径。 */
  function safeErrorText(error) {
    if (error && error.code === 'ENOENT') return '文件或目录不存在';
    if (error && (error.code === 'EACCES' || error.code === 'EPERM')) return '没有读取权限';
    if (error && error.code === 'EISDIR') return '这是一个目录';
    return error instanceof Error ? error.message : String(error);
  }

  function errorStatus(error) {
    if (error && error.code === 'ENOENT') return 404;
    if (error && (error.code === 'EACCES' || error.code === 'EPERM')) return 403;
    return 400;
  }

  function isDir(value) {
    try {
      return fs.statSync(value).isDirectory();
    } catch {
      return false;
    }
  }

  /**
   * 目录项是否目录：Windows 目录联接（junction）在 Node 的 Dirent 上表现为
   * isSymbolicLink()=true / isDirectory()=false，按 Dirent 判断会把绑定了外部
   * 工作区的项目目录整个跳过。对 reparse point 回退到 statSync（跟随链接）确认。
   */
  function isDirEntry(dir, entry) {
    if (entry.isDirectory()) return true;
    if (!entry.isSymbolicLink()) return false;
    try {
      return fs.statSync(path.join(dir, entry.name)).isDirectory();
    } catch {
      return false;
    }
  }

  /** 工作台根（内容根的父目录）：projects.json 在 `<工作台根>/Workspace/System/` 下。 */
  function workbenchRoot() {
    try {
      const content = workspaceContentRoot();
      return path.basename(content) === 'Workspace' ? path.dirname(content) : content;
    } catch {
      return String(cfg.workspaceRoot ?? '');
    }
  }

  /** 解析请求的根：缺省用工作台内容根；显式 root 必须是存在的目录。 */
  function resolveRoot(params) {
    const requested = String(params.get('root') ?? '').trim();
    if (!requested) return workspaceContentRoot();
    const absolute = path.resolve(requested.replace(/^file:\/\//i, ''));
    if (!isDir(absolute)) throw new Error('工作区路径不存在或不是目录');
    return fs.realpathSync(absolute);
  }

  // ---------------------------------------------------------------- 项目分析

  const ANALYSIS_MAX_NODES = 8000;

  /** 工作台七类条目，以及文件名前缀到类型的映射（英文与中文命名都要认）。 */
  const KNOWN_KINDS = ['note', 'experiment', 'journal', 'summary', 'milestone', 'idea', 'literature'];
  const KIND_PREFIXES = [
    ['note', 'note'],
    ['experiment', 'experiment'],
    ['journal', 'journal'],
    ['summary', 'summary'],
    ['milestone', 'milestone'],
    ['idea', 'idea'],
    ['literature', 'literature'],
    ['知识', 'note'],
    ['实验', 'experiment'],
    ['日志', 'journal'],
    ['总结', 'summary'],
    ['里程碑', 'milestone'],
    ['灵感', 'idea'],
    ['文献', 'literature'],
  ];

  function kindOf(name, frontmatterKind) {
    const declared = String(frontmatterKind ?? '').trim().toLowerCase();
    if (KNOWN_KINDS.includes(declared)) return declared;
    const lower = String(name ?? '').toLowerCase();
    for (const [prefix, kind] of KIND_PREFIXES) {
      if (lower.startsWith(`${prefix}-`) || lower.startsWith(`${prefix}_`)) return kind;
    }
    return 'other';
  }

  /** frontmatter 解析缓存：键为绝对路径，值随 mtime+size 失效。 */
  const META_CACHE = new Map();
  /** 读文件头的字节数：frontmatter 加一段正文，够抽摘要即可。 */
  const META_HEAD_BYTES = 24 * 1024;
  const EXCERPT_LIMIT = 180;

  /** 去掉 YAML 标量的引号；`~` / `null` / 空串归一成空。 */
  function unquote(raw) {
    const value = String(raw ?? '').trim().replace(/^["']|["']$/g, '').trim();
    return value === '~' || value === 'null' ? '' : value;
  }

  /** frontmatter 标量键（`^key: value`）；行首锚定，不会误伤 projects / project_id 这类前缀键。 */
  function frontmatterScalar(body, key) {
    const match = new RegExp(`^${key}\\s*:\\s*(.*)$`, 'm').exec(body);
    return match ? unquote(match[1]) : '';
  }

  /** frontmatter 列表键：行内数组 `[a, b]`、逗号串或 `- a` 块状列表。 */
  function frontmatterList(body, key) {
    const inline = new RegExp(`^${key}\\s*:\\s*(.+)$`, 'm').exec(body);
    if (inline) {
      return inline[1]
        .trim()
        .replace(/^\[|\]$/g, '')
        .split(',')
        .map(unquote)
        .filter(Boolean);
    }
    const block = new RegExp(`^${key}\\s*:\\s*\\n((?:[ \\t]*-[^\\n]*\\n?)+)`, 'm').exec(body);
    if (!block) return [];
    return block[1]
      .split('\n')
      .map((line) => unquote(line.replace(/^[ \t]*-[ \t]*/, '')))
      .filter(Boolean);
  }

  /** 把一行 Markdown 压成纯文本：去链接、强调、列表标记与 HTML 标签。 */
  function stripMarkdown(line) {
    return String(line ?? '')
      .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/[*_`~]+/g, '')
      .replace(/^>\s*/, '')
      .replace(/^[-+*]\s+/, '')
      .replace(/^\d+[.)]\s+/, '')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  /** 从正文抽一段可读摘要：优先「摘要 / 核心结论 / 今日进展」这类小节，其次第一段正文。 */
  function buildExcerpt(bodyText) {
    const text = String(bodyText ?? '')
      .replace(/```[\s\S]*?```/g, ' ')
      .replace(/~~~[\s\S]*?~~~/g, ' ')
      .replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ');
    const blocks = [];
    let current = { heading: '', lines: [] };
    for (const raw of text.split('\n')) {
      const line = raw.trim();
      const heading = /^(#{1,6})\s+(.*)$/.exec(line);
      if (heading) {
        blocks.push(current);
        current = { heading: heading[2].trim(), lines: [] };
        continue;
      }
      current.lines.push(line);
    }
    blocks.push(current);
    const paragraphs = blocks
      .map((block) => ({
        heading: block.heading,
        text: block.lines
          .filter((line) => line && !line.startsWith('|') && !line.startsWith(':::') && !/^[-=]{3,}$/.test(line))
          .map(stripMarkdown)
          .filter(Boolean)
          .join(' '),
      }))
      .filter((block) => block.text.length >= 12);
    const preferred = paragraphs.find((block) => /摘要|核心结论|结论|概述|简介|研究目标|今日进展|背景|要点/.test(block.heading));
    const picked = preferred ?? paragraphs[0];
    if (!picked) return '';
    const value = picked.text;
    if (value.length <= EXCERPT_LIMIT) return value;
    const head = value.slice(0, EXCERPT_LIMIT);
    const cut = Math.max(head.lastIndexOf('。'), head.lastIndexOf('；'), head.lastIndexOf('. '));
    return `${cut > EXCERPT_LIMIT - 40 ? head.slice(0, cut + 1) : head}…`;
  }

  /** 读 Markdown 头部的 frontmatter 与一段正文摘要；结果按 mtime+size 缓存。 */
  function readMeta(absolute) {
    try {
      const head = readHead(absolute, META_HEAD_BYTES);
      const stamp = `${head.mtime.getTime()}:${head.size}`;
      const cached = META_CACHE.get(absolute);
      if (cached && cached.stamp === stamp) return cached.meta;
      const text = decodeText(head.buffer);
      const mtime = head.mtime.toISOString();
      const result = {
        id: '',
        kind: null,
        title: null,
        created: null,
        updated: null,
        status: '',
        projects: [],
        tags: [],
        marks: [],
        pinned: false,
        authors: '',
        year: '',
        venue: '',
        doi: '',
        attachment: '',
        excerpt: '',
        mtime,
        size: head.size,
      };
      const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
      let body = text;
      if (frontmatter) {
        const meta = frontmatter[1];
        body = text.slice(frontmatter[0].length);
        result.id = frontmatterScalar(meta, 'id');
        result.kind = frontmatterScalar(meta, 'kind') || null;
        result.title = frontmatterScalar(meta, 'title') || null;
        result.created = frontmatterScalar(meta, 'created') || null;
        result.updated = frontmatterScalar(meta, 'updated') || null;
        result.status = frontmatterScalar(meta, 'status');
        result.projects = frontmatterList(meta, 'projects');
        result.tags = frontmatterList(meta, 'tags');
        result.marks = frontmatterList(meta, 'kind_marks');
        result.pinned = frontmatterScalar(meta, 'pinned') === 'true';
        result.authors = frontmatterScalar(meta, 'authors');
        result.year = frontmatterScalar(meta, 'year');
        result.venue = frontmatterScalar(meta, 'venue');
        result.doi = frontmatterScalar(meta, 'doi');
        result.attachment = frontmatterScalar(meta, 'attachment');
      }
      // 没有 frontmatter title 时退回正文首个 H1，避免界面只能显示文件名。
      if (!result.title) {
        const heading = /^#\s+(.+)$/m.exec(body);
        if (heading) result.title = stripMarkdown(heading[1]);
      }
      if (!result.created) result.created = mtime;
      if (!result.updated) result.updated = result.created;
      result.excerpt = buildExcerpt(body);
      // 二级标题清单：模板体检用（扫描时顺带取出，避免再读一遍文件）。
      result.headings = [...body.matchAll(/^##\s+(.+?)\s*$/gm)].map((match) => match[1].trim()).slice(0, 24);
      META_CACHE.set(absolute, { stamp, meta: result });
      return result;
    } catch {
      return null;
    }
  }

  /** 递归统计一个目录的文件数、目录数、总大小与最近修改。 */
  function directoryStats(absolute, budget) {
    const result = { files: 0, dirs: 0, size: 0, updated: 0 };
    const stack = [absolute];
    while (stack.length) {
      const current = stack.pop();
      let entries = [];
      try {
        entries = fs.readdirSync(current, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const entry of entries) {
        if (budget.nodes >= ANALYSIS_MAX_NODES) return result;
        if (
          entry.name.startsWith('.') ||
          TREE_SKIP.has(entry.name) ||
          TREE_SKIP_PREFIXES.some((prefix) => entry.name.startsWith(prefix))
        ) {
          continue;
        }
        budget.nodes += 1;
        const child = path.join(current, entry.name);
        let stat;
        try {
          stat = fs.statSync(child);
        } catch {
          continue;
        }
        if (stat.isDirectory()) {
          result.dirs += 1;
          stack.push(child);
        } else if (stat.isFile()) {
          result.files += 1;
          result.size += stat.size;
          result.updated = Math.max(result.updated, stat.mtimeMs);
        }
      }
    }
    return result;
  }

  /** 扫描 Knowledge 下的 Markdown 条目：类型、所属项目与最近更新。 */
  function scanEntries(absolute, budget) {
    const result = { total: 0, kinds: {}, entries: [] };
    if (!isDir(absolute)) return result;
    const stack = [absolute];
    while (stack.length) {
      const current = stack.pop();
      let entries = [];
      try {
        entries = fs.readdirSync(current, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const entry of entries) {
        if (budget.nodes >= ANALYSIS_MAX_NODES) return result;
        if (entry.name.startsWith('.') || TREE_SKIP.has(entry.name)) continue;
        budget.nodes += 1;
        const child = path.join(current, entry.name);
        if (entry.isDirectory()) {
          stack.push(child);
          continue;
        }
        if (!/\.md$/i.test(entry.name)) continue;
        const meta = readMeta(child);
        if (!meta) continue;
        const kind = kindOf(entry.name, meta.kind);
        result.total += 1;
        result.kinds[kind] = (result.kinds[kind] ?? 0) + 1;
        result.entries.push({
          path: toRelative(absolute, child),
          name: entry.name,
          id: meta.id,
          title: meta.title,
          kind,
          projects: meta.projects,
          updated: meta.updated ?? meta.mtime,
          created: meta.created,
          status: meta.status,
          tags: meta.tags,
          marks: meta.marks,
          pinned: meta.pinned,
          excerpt: meta.excerpt,
          headings: meta.headings ?? [],
          authors: meta.authors,
          year: meta.year,
          venue: meta.venue,
          doi: meta.doi,
          attachment: meta.attachment,
          size: meta.size,
        });
      }
    }
    return result;
  }

  function toRelative(root, absolute) {
    return path.relative(root, absolute).split(path.sep).join('/');
  }

  /** Markdown 标题缓存：键为绝对路径，值随 mtime+size 失效。 */
  const TITLE_CACHE = new Map();

  /** 读 Markdown 的 frontmatter title 或首个 H1；读不到时返回 null。 */
  function readTitle(absolute) {
    if (path.extname(absolute).toLowerCase() !== '.md') return null;
    try {
      const stat = fs.statSync(absolute);
      const stamp = `${stat.mtimeMs}:${stat.size}`;
      const cached = TITLE_CACHE.get(absolute);
      if (cached && cached.stamp === stamp) return cached.title;
      const head = readHead(absolute, 4096);
      const text = decodeText(head.buffer);
      let title = null;
      const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
      if (frontmatter) {
        const match = /^title\s*:\s*(.+)$/m.exec(frontmatter[1]);
        if (match) title = match[1].trim().replace(/^["']|["']$/g, '');
      }
      if (!title) {
        const heading = /^#\s+(.+)$/m.exec(text);
        if (heading) title = heading[1].trim();
      }
      TITLE_CACHE.set(absolute, { stamp, title });
      return title;
    } catch {
      return null;
    }
  }

  function fileNode(root, absolute) {
    const node = {
      name: path.basename(absolute),
      path: toRelative(root, absolute),
      type: 'file',
      size: null,
      mtime: null,
      title: null,
    };
    try {
      const stat = fs.statSync(absolute);
      node.size = stat.size;
      node.mtime = stat.mtime.toISOString();
      node.title = readTitle(absolute);
    } catch {
      // 读不到元信息时保留名称。
    }
    return node;
  }

  /** 递归构造目录节点；depth 控制层数，budget 控制总节点数。 */
  function directoryNode(root, absolute, depth, budget) {
    const node = {
      name: path.basename(absolute) || absolute,
      path: toRelative(root, absolute),
      type: 'dir',
      children: [],
    };
    if (depth <= 0) return node;
    let entries = [];
    try {
      entries = fs.readdirSync(absolute, { withFileTypes: true });
    } catch {
      return node;
    }
    const visible = entries
      .filter(
        (entry) =>
          !entry.name.startsWith('.') &&
          !TREE_SKIP.has(entry.name) &&
          !TREE_SKIP_PREFIXES.some((prefix) => entry.name.startsWith(prefix)),
      )
      .sort((a, b) => {
        const aDir = a.isDirectory();
        const bDir = b.isDirectory();
        if (aDir !== bDir) return aDir ? -1 : 1;
        return a.name.localeCompare(b.name, 'zh-Hans-CN');
      });
    for (const entry of visible) {
      if (budget.nodes >= TREE_MAX_NODES) {
        node.truncated = true;
        break;
      }
      budget.nodes += 1;
      const childAbsolute = path.join(absolute, entry.name);
      if (entry.isDirectory()) {
        node.children.push(directoryNode(root, childAbsolute, depth - 1, budget));
      } else {
        node.children.push(fileNode(root, childAbsolute));
      }
    }
    return node;
  }

  // ---------------------------------------------------------------- 文件预览

  /** 文本预览上限；超过只返回前一段并标记 truncated。 */
  const FILE_PREVIEW_LIMIT = 256 * 1024;
  /** 原文件（图片/PDF）上限。 */
  const RAW_LIMIT = 12 * 1024 * 1024;

  const MIME_TYPES = {
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.gif': 'image/gif',
    '.webp': 'image/webp',
    '.svg': 'image/svg+xml',
    '.bmp': 'image/bmp',
    '.ico': 'image/x-icon',
    '.pdf': 'application/pdf',
    '.md': 'text/markdown; charset=utf-8',
    '.txt': 'text/plain; charset=utf-8',
    '.log': 'text/plain; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.yml': 'text/yaml; charset=utf-8',
    '.yaml': 'text/yaml; charset=utf-8',
    '.csv': 'text/csv; charset=utf-8',
    '.tsv': 'text/tab-separated-values; charset=utf-8',
    '.xml': 'application/xml; charset=utf-8',
    '.html': 'text/html; charset=utf-8',
    '.htm': 'text/html; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8',
    '.ts': 'text/plain; charset=utf-8',
    '.py': 'text/plain; charset=utf-8',
    '.tex': 'text/plain; charset=utf-8',
    '.bib': 'text/plain; charset=utf-8',
  };

  function mimeOf(absolute) {
    return MIME_TYPES[path.extname(absolute).toLowerCase()] ?? 'application/octet-stream';
  }

  /** 只读文件开头 limit 字节，避免把大文件整份读进内存。 */
  function readHead(absolute, limit) {
    const stat = fs.statSync(absolute);
    const want = Math.min(stat.size, limit);
    const buffer = Buffer.alloc(want);
    if (want > 0) {
      const fd = fs.openSync(absolute, 'r');
      try {
        fs.readSync(fd, buffer, 0, want, 0);
      } finally {
        fs.closeSync(fd);
      }
    }
    return { buffer, size: stat.size, mtime: stat.mtime };
  }

  /** 文本解码：认 UTF-16 BOM，否则按 UTF-8。 */
  function decodeText(buffer) {
    if (buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe) {
      return buffer.subarray(2).toString('utf16le');
    }
    if (buffer.length >= 2 && buffer[0] === 0xfe && buffer[1] === 0xff) {
      return Buffer.from(buffer.subarray(2)).swap16().toString('utf16le');
    }
    return buffer.toString('utf8');
  }

  /** 用 NUL 字节与 UTF-8 替换字符比例粗判二进制；UTF-16 BOM 不算二进制。 */
  function looksBinary(buffer) {
    if (buffer.length >= 2 && ((buffer[0] === 0xff && buffer[1] === 0xfe) || (buffer[0] === 0xfe && buffer[1] === 0xff))) {
      return false;
    }
    const sample = buffer.subarray(0, 8192);
    if (sample.includes(0)) return true;
    const text = sample.toString('utf8');
    if (!text.includes('\uFFFD')) return false;
    const bad = text.split('\uFFFD').length - 1;
    return bad / Math.max(1, text.length) > 0.02;
  }

  // ---------------------------------------------------------------- PDF 原文

  /** 插件自身目录：用来定位 tools/pdf_text.py。 */
  const PLUGIN_DIR = path.dirname(fileURLToPath(import.meta.url));
  /** 先从 PDF 抽这么多：读到全文才好裁掉参考文献、再决定给模型哪些段落。 */
  const PDF_EXTRACT_LIMIT = 200000;
  /** 真正喂给模型的正文上限。 */
  const PDF_TEXT_LIMIT = 60000;
  /** 成功用过的 Python 解释器，避免每次都把候选试一遍。 */
  let pythonBin = '';

  function pythonCandidates() {
    const list = [
      String(cfg.pythonPath ?? '').trim(),
      String(process.env.ERW_PYTHON ?? '').trim(),
      'python',
      'python3',
      'py',
    ].filter(Boolean);
    return [...new Set(list)];
  }

  /**
   * 用 Python 抽 PDF 正文，返回 { text, error }。
   * PyMuPDF / pypdf 都不可用、或 PDF 是扫描件时 text 为空，调用方回退到条目说明稿。
   */
  function extractPdfText(absolute, limit = PDF_TEXT_LIMIT) {
    const script = path.join(PLUGIN_DIR, 'tools', 'pdf_text.py');
    if (!fs.existsSync(script)) return { text: '', error: '缺少 tools/pdf_text.py' };
    const candidates = pythonBin ? [pythonBin] : pythonCandidates();
    let lastError = '';
    for (const bin of candidates) {
      let result;
      try {
        result = spawnSync(bin, ['-X', 'utf8', script, absolute, String(limit)], {
          encoding: 'utf8',
          timeout: 90_000,
          maxBuffer: 32 * 1024 * 1024,
          windowsHide: true,
        });
      } catch (error) {
        lastError = error instanceof Error ? error.message : String(error);
        continue;
      }
      if (result.error) {
        lastError = result.error.message;
        continue;
      }
      if (result.status !== 0) {
        lastError = String(result.stderr ?? '').trim().slice(0, 300) || `退出码 ${result.status}`;
        continue;
      }
      pythonBin = bin;
      return { text: String(result.stdout ?? ''), error: '' };
    }
    return { text: '', error: lastError || '没有可用的 Python 解释器' };
  }

  /**
   * 砍掉文末的「非知识」段落：参考文献、致谢、附录、成果列表——它们几乎不含可拆解的内容，
   * 却经常占掉全文三成篇幅。只在这些标题出现在正文后 35% 时才截，避免误伤正文里的同名小节。
   */
  function trimBackMatter(text) {
    // 中文 PDF 的标题行首常带全角空格，字间也可能被排成「参 考 文 献」，这里一并放宽。
    const pattern = /(?:^|\n)[ \t\u3000]*(?:References|REFERENCES|Bibliography|参[ \t\u3000]*考[ \t\u3000]*文[ \t\u3000]*献|致[ \t\u3000]*谢|Acknowledgments?|附[ \t\u3000]*录|Appendix|攻读学位期间|作者在学期间|学位论文使用授权)[^\n]*\n/g;
    let match;
    while ((match = pattern.exec(text))) {
      if (match.index > text.length * 0.45) return text.slice(0, match.index).trim();
    }
    return text;
  }

  /**
   * 长文裁剪：论文的摘要/引言在头、结果与结论在尾，中间的方法细节可以省。
   * 直接截前 N 字符会让模型只看到引言，看不到结论，拆出的知识点偏空。
   */
  function clipLongText(text, limit) {
    if (text.length <= limit) return text;
    const headLength = Math.floor(limit * 0.6);
    const tailLength = limit - headLength;
    return `${text.slice(0, headLength)}\n\n……（中间部分已省略）……\n\n${text.slice(-tailLength)}`;
  }

  // ---------------------------------------------------------------- 项目目录

  /** 遍历项目目录时固定跳过的目录：依赖、缓存、产物构建目录。 */
  const DIGEST_SKIP = new Set([
    'node_modules', '.git', '__pycache__', '.cache', '.pytest_cache', '.playwright-mcp',
    '.scratch', '.idea', '.vscode', 'dist', 'build', '.venv', 'venv', '.mypy_cache', '.ruff_cache',
  ]);
  /** 改动清单里不具信息量的文件类型（二进制、缓存、日志）。 */
  const DIGEST_FILE_SKIP = /\.(pyc|pyo|log|tmp|png|jpe?g|gif|bmp|webp|zip|tar|gz|exe|dll|so|dylib|pdf|docx|xlsx|pptx|npy|npz|pkl|h5|mp4|avi)$/i;
  /** 一次采集最多看多少个文件条目，避免大仓库把面板拖死。 */
  const DIGEST_MAX_FILES = 4000;
  const DIGEST_MAX_ENTRIES = 6000;
  /** 喂给模型的改动文件清单条数。 */
  const DIGEST_LIST_FILES = 25;

  /** 跑一条 git 命令；不是仓库、没装 git、命令失败都返回 null。 */
  function runGit(dir, args, timeout = 20_000) {
    try {
      const result = spawnSync('git', ['-C', dir, ...args], {
        encoding: 'utf8',
        timeout,
        maxBuffer: 8 * 1024 * 1024,
        windowsHide: true,
      });
      if (result.error || result.status !== 0) return null;
      return String(result.stdout ?? '');
    } catch {
      return null;
    }
  }

  function isoDay(date) {
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  }

  /**
   * 采集一个项目目录在最近 N 天的活动：git 提交、未提交改动、改动文件（按目录聚合 + 代表文件）。
   * 不是 git 仓库时只靠文件 mtime，仍能反映「最近动了什么」。
   */
  function collectProjectActivity(dir, days) {
    const sinceDate = new Date(Date.now() - days * 24 * 3600 * 1000);
    const sinceDay = isoDay(sinceDate);
    const isGit = fs.existsSync(path.join(dir, '.git'));
    let branch = '';
    const commits = [];
    const changes = [];
    const recentCommits = [];
    if (isGit) {
      branch = (runGit(dir, ['rev-parse', '--abbrev-ref', 'HEAD']) ?? '').trim();
      const log = runGit(dir, ['log', `--since=${sinceDay} 00:00`, '--pretty=%h|%ad|%s', '--date=short', '-n', '80']);
      if (log) {
        for (const line of log.split('\n')) {
          if (!line.trim()) continue;
          const first = line.indexOf('|');
          const second = line.indexOf('|', first + 1);
          if (first < 0 || second < 0) continue;
          commits.push({
            hash: line.slice(0, first),
            date: line.slice(first + 1, second),
            subject: line.slice(second + 1).trim(),
          });
        }
      }
      // 很多项目不常提交：窗口内没提交时把最近几条带上，标注「早于时间窗」，仍能反映方向。
      if (!commits.length) {
        const fallback = runGit(dir, ['log', '--pretty=%h|%ad|%s', '--date=short', '-n', '3']);
        if (fallback) {
          for (const line of fallback.split('\n')) {
            if (!line.trim()) continue;
            const first = line.indexOf('|');
            const second = line.indexOf('|', first + 1);
            if (first < 0 || second < 0) continue;
            recentCommits.push({
              hash: line.slice(0, first),
              date: line.slice(first + 1, second),
              subject: line.slice(second + 1).trim(),
            });
          }
        }
      }
      const status = runGit(dir, ['status', '--short']);
      if (status) {
        for (const line of status.split('\n')) {
          if (line.trim()) changes.push(line.trim());
          if (changes.length >= 40) break;
        }
      }
    }

    const files = [];
    const stack = [dir];
    let visited = 0;
    while (stack.length && files.length < DIGEST_MAX_FILES && visited < DIGEST_MAX_ENTRIES) {
      const current = stack.pop();
      let entries = [];
      try {
        entries = fs.readdirSync(current, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const entry of entries) {
        visited += 1;
        if (visited > DIGEST_MAX_ENTRIES) break;
        if (entry.name.startsWith('.') || DIGEST_SKIP.has(entry.name)) continue;
        const child = path.join(current, entry.name);
        if (entry.isDirectory()) {
          stack.push(child);
          continue;
        }
        if (!entry.isFile() || DIGEST_FILE_SKIP.test(entry.name)) continue;
        let stat;
        try {
          stat = fs.statSync(child);
        } catch {
          continue;
        }
        if (stat.mtimeMs < sinceDate.getTime()) continue;
        files.push({
          path: path.relative(dir, child).split(path.sep).join('/'),
          mtime: stat.mtime.toISOString(),
        });
      }
    }
    files.sort((a, b) => String(b.mtime).localeCompare(String(a.mtime)));

    const byTop = {};
    for (const file of files) {
      const top = file.path.includes('/') ? file.path.split('/')[0] : '（根目录）';
      byTop[top] = (byTop[top] ?? 0) + 1;
    }
    return {
      dir,
      days,
      since: sinceDay,
      isGit,
      branch,
      commits,
      recentCommits,
      changes,
      fileCount: files.length,
      byTop,
      topFiles: files.slice(0, DIGEST_LIST_FILES),
    };
  }

  /** 把采集结果压成给模型的材料：控制长度，保留能还原「做了什么」的信息。 */
  function formatActivity(activity, projectName) {
    const lines = [
      `项目：${projectName || '（未命名）'}`,
      `目录：${activity.dir}`,
      `时间窗：近 ${activity.days} 天（${activity.since} 起）`,
      activity.isGit ? `git 分支：${activity.branch || '（未知）'}` : '不是 git 仓库，只能依据文件改动时间判断',
      '',
    ];
    if (activity.commits.length) {
      lines.push(`提交记录（${activity.commits.length} 条）：`);
      for (const commit of activity.commits.slice(0, 40)) lines.push(`- ${commit.date} ${commit.subject}`);
      if (activity.commits.length > 40) lines.push(`- ……另有 ${activity.commits.length - 40} 条`);
    } else {
      lines.push('提交记录：时间窗内没有新提交');
      if (activity.recentCommits?.length) {
        lines.push('（以下提交早于时间窗，仅供参考项目方向）');
        for (const commit of activity.recentCommits) lines.push(`- ${commit.date} ${commit.subject}`);
      }
    }
    lines.push('');
    if (activity.changes.length) {
      lines.push(`未提交改动（${activity.changes.length} 项，代表正在进行的工作）：`);
      for (const line of activity.changes.slice(0, 30)) lines.push(`- ${line}`);
    } else if (activity.isGit) {
      lines.push('未提交改动：工作区干净');
    }
    lines.push('');
    lines.push(`改动文件：共 ${activity.fileCount} 个`);
    const tops = Object.entries(activity.byTop).sort((a, b) => b[1] - a[1]).slice(0, 12);
    if (tops.length) lines.push(`按目录分布：${tops.map(([key, count]) => `${key} ${count}`).join('、')}`);
    if (activity.topFiles.length) {
      lines.push('代表性文件（最近改动）：');
      for (const file of activity.topFiles) lines.push(`- ${file.path}（${String(file.mtime).slice(0, 10)}）`);
    }
    return lines.join('\n');
  }

  const PROJECT_DIGEST_SYSTEM = [
    '你是科研项目的进展梳理助手。输入是一个工程/代码目录在指定时间窗内的活动记录：git 提交、未提交改动、改动文件的目录分布与代表文件。',
    '请把这段时间的工作梳理成一条中文进展日志，供研究者归档进知识库。',
    '只输出 Markdown 正文，不要输出总标题，不要代码块围栏。结构固定为三个二级标题：## 今日进展、## 问题与阻塞、## 下一步。',
    '按「做了什么 → 推进到什么程度」写，还原功能与能力的进展；不要罗列文件名，也不要把「改了若干文件」当成进展。',
    '只依据给出的材料推断；材料不足以判断动机、结论或数字时，如实写「待补充」，不要编造实验结果。',
  ].join('\n');
  /** 工作台项目名：优先读 projects.json，读不到就退回 Projects 目录扫描。 */
  function workbenchProjectNames() {
    const fromFile = projectNamesFromFile(workbenchRoot());
    if (fromFile.length) return fromFile;
    try {
      const dir = path.join(workspaceContentRoot(), 'Projects');
      if (!isDir(dir)) return [];
      return fs.readdirSync(dir, { withFileTypes: true })
        .filter((entry) => isDirEntry(dir, entry) && !entry.name.startsWith('.') && !TREE_SKIP.has(entry.name))
        .map((entry) => entry.name)
        .sort((a, b) => a.localeCompare(b, 'zh-Hans-CN'));
    } catch {
      return [];
    }
  }

  /**
   * 读 `projectDirs` 配置并归一成「项目名 → 目录数组」。
   * 兼容早期只存一个字符串的写法；空值视为没绑定。
   */
  function readProjectDirs() {
    const raw = cfg.projectDirs;
    const result = {};
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return result;
    for (const [name, value] of Object.entries(raw)) {
      const key = String(name ?? '').trim();
      if (!key) continue;
      const list = (Array.isArray(value) ? value : [value])
        .map((item) => String(item ?? '').trim().replace(/^file:\/\//i, ''))
        .filter(Boolean);
      if (list.length) result[key] = [...new Set(list)];
    }
    return result;
  }

  /** 一个目录的现状：是否存在、是不是 git 仓库、最后一次提交。 */
  function inspectDir(dir) {
    const value = String(dir ?? '').trim();
    const base = { dir: value, exists: false, isGit: false, lastCommit: '' };
    if (!value) return base;
    try {
      if (!fs.statSync(value).isDirectory()) return base;
    } catch {
      return base;
    }
    const isGit = fs.existsSync(path.join(value, '.git'));
    const lastCommit = isGit ? String(runGit(value, ['log', '-n', '1', '--pretty=%ad %s', '--date=short']) ?? '').trim() : '';
    return { ...base, exists: true, isGit, lastCommit };
  }

  /** 一个项目名下的全部绑定目录，带状态。 */
  function describeProjectDirs(name, dirs) {
    const list = (Array.isArray(dirs) ? dirs : [dirs]).filter(Boolean);
    const items = list.map(inspectDir);
    return {
      name,
      dirs: items,
      // 兼容只关心单个目录的调用方
      dir: items[0]?.dir ?? '',
      exists: items.some((item) => item.exists),
      isGit: items.some((item) => item.isGit),
      lastCommit: items.find((item) => item.lastCommit)?.lastCommit ?? '',
    };
  }

  /** 候选目录：常见工程根下的一级目录，给设置页做输入提示。 */
  function candidateDirs() {
    const roots = [];
    for (const value of [String(process.env.ERW_PROJECT_ROOT ?? '').trim(), 'D:/Project', 'D:/Projects', 'D:/Work']) {
      if (value) roots.push(value);
    }
    try {
      roots.push(path.dirname(workspaceContentRoot()));
    } catch {
      // 工作台根不可用时忽略
    }
    const seen = new Set();
    const rows = [];
    for (const root of roots) {
      if (!root || !isDir(root) || seen.has(path.resolve(root))) continue;
      seen.add(path.resolve(root));
      let entries = [];
      try {
        entries = fs.readdirSync(root, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const entry of entries) {
        if (!isDirEntry(root, entry) || entry.name.startsWith('.') || TREE_SKIP.has(entry.name)) continue;
        const full = path.join(root, entry.name).split(path.sep).join('/');
        if (rows.some((row) => row.path === full)) continue;
        rows.push({ name: entry.name, path: full, isGit: fs.existsSync(path.join(root, entry.name, '.git')) });
      }
    }
    return rows.sort((a, b) => a.name.localeCompare(b.name, 'zh-Hans-CN'));
  }

  /** 把多个目录的采集结果压成一份给模型的材料。 */
  function formatActivities(activities, projectName) {
    if (activities.length === 1) return formatActivity(activities[0], projectName);
    const lines = [
      `项目：${projectName || '（未命名）'}`,
      `共 ${activities.length} 个工程目录，时间窗：近 ${activities[0].days} 天（${activities[0].since} 起）`,
    ];
    const totalCommits = activities.reduce((sum, item) => sum + item.commits.length, 0);
    const totalFiles = activities.reduce((sum, item) => sum + item.fileCount, 0);
    const totalChanges = activities.reduce((sum, item) => sum + item.changes.length, 0);
    lines.push(`合计：${totalCommits} 条提交、${totalChanges} 项未提交改动、${totalFiles} 个改动文件`);
    for (const activity of activities) {
      lines.push('', `## 目录：${activity.dir}`);
      lines.push(formatActivity(activity, projectName));
    }
    return lines.join('\n');
  }

  /** 把前置概念解析成库内条目名：命中写规范标题，没命中保留概念名。 */
  function knowledgeResolver(root) {
    const titles = new Map();
    try {
      const entries = scanEntries(path.join(root, 'Knowledge'), { nodes: 0 }).entries;
      for (const entry of entries) {
        if (entry.kind !== 'note' || !entry.title) continue;
        const bare = String(entry.title).replace(/^知识[-—\s]+(?:(?:方法|原理|模型|架构|数据集)[-—\s]+)?/, '').trim();
        if (bare) titles.set(bare, entry.title);
      }
    } catch {
      // 扫描失败时退回原样输出概念名
    }
    return (concept) => {
      const key = String(concept ?? '').trim();
      if (!key) return '';
      if (titles.has(key)) return titles.get(key);
      for (const [bare, title] of titles) {
        if (bare.includes(key) || key.includes(bare)) return title;
      }
      return key;
    };
  }

  const uiRoutes = [
    {
      name: 'roots',
      method: 'GET',
      handler: async (request, response) => {
        const params = queryParams(request);
        const roots = [];
        const base = String(cfg.workspaceRoot ?? '').trim();
        let contentRoot = '';
        try {
          contentRoot = workspaceContentRoot();
          if (contentRoot && looksLikeContentRoot(contentRoot)) {
            roots.push({ name: '工作台内容', path: contentRoot, current: true });
          }
          // 工作台根 = 内容根的父目录（内容目录通常叫 Workspace）。
          const parent = contentRoot ? path.dirname(contentRoot) : '';
          if (parent && parent !== contentRoot && isDir(parent)) {
            roots.push({ name: '工作台根', path: parent });
          }
          const cwd = String(params.get('cwd') ?? '').trim();
          if (cwd && isDir(cwd)) roots.push({ name: '当前会话工作区', path: fs.realpathSync(cwd) });
        } catch {
          // 单个候选不可用不影响其余候选。
        }
        sendJson(response, 200, {
          default: contentRoot || workspaceContentRoot(),
          configured: base,
          healthy: Boolean(contentRoot) && looksLikeContentRoot(contentRoot),
          givenHealthy: params.get('root')
            ? looksLikeContentRoot(normalizeContentRoot(String(params.get('root'))))
            : undefined,
          roots,
        });
      },
    },
    {
      name: 'analysis',
      method: 'GET',
      handler: async (request, response) => {
        try {
          // 分析始终针对「含 Projects/Knowledge 的工作台根」：用户选到项目/子目录时自动回退，
          // 显式 root 失效也回退，避免分析卡片全为 0。
          const defaultRoot = workspaceContentRoot();
          let root;
          try {
            root = resolveRoot(queryParams(request));
          } catch {
            root = defaultRoot;
          }
          const hasWorkbenchLayout = isDir(path.join(root, 'Projects')) || isDir(path.join(root, 'Knowledge'));
          if (!hasWorkbenchLayout) root = defaultRoot;

          // 先扫 Knowledge：条目的 frontmatter.projects 决定它属于哪些项目。
          const knowledge = scanEntries(path.join(root, 'Knowledge'), { nodes: 0 });
          const perProject = new Map();
          for (const item of knowledge.entries) {
            for (const name of item.projects) {
              const bucket = perProject.get(name) ?? { entries: 0, kinds: {}, updated: null };
              bucket.entries += 1;
              bucket.kinds[item.kind] = (bucket.kinds[item.kind] ?? 0) + 1;
              if (item.updated && (!bucket.updated || String(item.updated) > String(bucket.updated))) {
                bucket.updated = String(item.updated);
              }
              perProject.set(name, bucket);
            }
          }

          const projects = [];
          const projectsDir = path.join(root, 'Projects');
          if (isDir(projectsDir)) {
            for (const entry of fs.readdirSync(projectsDir, { withFileTypes: true })) {
              if (!isDirEntry(projectsDir, entry) || entry.name.startsWith('.') || TREE_SKIP.has(entry.name)) continue;
              const absolute = path.join(projectsDir, entry.name);
              // 每个项目独立预算，避免一个大项目耗尽后其余项目显示 0 文件。
              const stats = directoryStats(absolute, { nodes: 0 });
              const bucket = perProject.get(entry.name) ?? { entries: 0, kinds: {}, updated: null };
              projects.push({
                name: entry.name,
                path: toRelative(root, absolute),
                files: stats.files,
                dirs: stats.dirs,
                size: stats.size,
                entries: bucket.entries,
                kinds: bucket.kinds,
                updated: stats.updated ? new Date(stats.updated).toISOString() : bucket.updated,
              });
            }
          }
          projects.sort(
            (a, b) =>
              String(b.updated ?? '').localeCompare(String(a.updated ?? '')) ||
              a.name.localeCompare(b.name, 'zh-Hans-CN'),
          );
          sendJson(response, 200, {
            root: path.basename(root),
            rootPath: root,
            projects,
            knowledge,
            totals: {
              projects: projects.length,
              projectFiles: projects.reduce((sum, item) => sum + item.files, 0),
              knowledge: knowledge.total,
              entries: knowledge.total,
              assigned: knowledge.entries.filter((item) => item.projects.length > 0).length,
              unassigned: knowledge.entries.filter((item) => item.projects.length === 0).length,
            },
          });
        } catch (error) {
          sendJson(response, errorStatus(error), { error: safeErrorText(error) });
        }
      },
    },
    {
      name: 'project',
      method: 'GET',
      handler: async (request, response) => {
        try {
          const params = queryParams(request);
          const defaultRoot = workspaceContentRoot();
          let root;
          try {
            root = resolveRoot(params);
          } catch {
            root = defaultRoot;
          }
          if (!isDir(path.join(root, 'Projects')) && !isDir(path.join(root, 'Knowledge'))) root = defaultRoot;
          const name = String(params.get('name') ?? '').trim();
          if (!name) {
            sendJson(response, 400, { error: '缺少项目名' });
            return;
          }
          const knowledge = scanEntries(path.join(root, 'Knowledge'), { nodes: 0 });
          const items = knowledge.entries
            .filter((item) => item.projects.includes(name))
            .map((item) => ({
              path: `Knowledge/${item.path}`.replace(/\\/g, '/'),
              name: item.name,
              id: item.id,
              title: item.title,
              kind: item.kind,
              updated: item.updated,
              created: item.created,
              status: item.status,
              tags: item.tags,
              marks: item.marks,
              pinned: item.pinned,
              excerpt: item.excerpt,
              authors: item.authors,
              year: item.year,
              venue: item.venue,
              doi: item.doi,
              attachment: item.attachment,
              size: item.size,
            }))
            .sort((a, b) => String(b.updated ?? '').localeCompare(String(a.updated ?? '')));
          const kinds = {};
          for (const item of items) kinds[item.kind] = (kinds[item.kind] ?? 0) + 1;
          sendJson(response, 200, { project: name, items, kinds, total: items.length });
        } catch (error) {
          sendJson(response, errorStatus(error), { error: safeErrorText(error) });
        }
      },
    },
    {
      name: 'restart',
      method: 'POST',
      handler: async (_request, response) => {
        const fiber = host.fiber;
        if (!fiber || typeof fiber.restart !== 'function') {
          sendJson(response, 400, { restarted: false, error: '当前 profile 不支持重启插件' });
          return;
        }
        // 先回响应再重启，避免请求被 dispose 打断。
        sendJson(response, 200, { restarted: true, hint: '插件正在重启，稍后刷新页面' });
        setTimeout(() => {
          Promise.resolve()
            .then(() => fiber.restart())
            .catch((error) => {
              try {
                host.logger?.warn?.('erw-bridge restart failed', error);
              } catch {
                // 日志不可用时忽略。
              }
            });
        }, 300);
      },
    },
    {
      name: 'ai/compose',
      method: 'POST',
      handler: async (request, response) => {
        try {
          const body = await readJsonBody(request);
          const mode = String(body?.mode ?? 'journal') === 'weekly' ? 'weekly' : 'journal';
          let prompt;
          let system;
          if (mode === 'weekly') {
            const items = Array.isArray(body?.items) ? body.items : [];
            if (!items.length) {
              sendJson(response, 400, { generated: false, error: '这一周没有日志，先生成或补记日志' });
              return;
            }
            system = WEEKLY_SYSTEM;
            prompt = [
              `周期：${String(body?.from ?? '')} ~ ${String(body?.to ?? '')}`,
              body?.project ? `项目：${body.project}` : '',
              '',
              ...items.map((item, index) => [
                `### 日志 ${index + 1}：${String(item?.title ?? '')}`,
                `日期：${String(item?.updated ?? '').slice(0, 10)}`,
                String(item?.excerpt ?? '').trim(),
              ].join('\n')),
            ].filter(Boolean).join('\n\n');
          } else {
            system = JOURNAL_SYSTEM;
            const notes = String(body?.notes ?? '').trim();
            if (!notes) {
              sendJson(response, 400, { generated: false, error: '请先写几条要点，再让模型整理' });
              return;
            }
            prompt = [
              `日期：${String(body?.date ?? '')}`,
              body?.project ? `项目：${body.project}` : '',
              `记录类型：${String(body?.kind ?? 'journal')}`,
              '',
              '用户要点：',
              notes,
            ].filter(Boolean).join('\n');
          }
          const text = await llmText(system, prompt, AbortSignal.timeout(180_000));
          if (!text) {
            sendJson(response, 502, { generated: false, error: '模型没有返回内容' });
            return;
          }
          sendJson(response, 200, { generated: true, text });
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          sendJson(response, error && error.code === 'ENOENT' ? 404 : 502, { generated: false, error: message });
        }
      },
    },
    {
      name: 'ai/literature/analyze',
      method: 'POST',
      handler: async (request, response) => {
        try {
          const body = await readJsonBody(request);
          const relative = String(body?.path ?? '').trim();
          if (!relative) {
            sendJson(response, 400, { ok: false, error: '缺少文献路径' });
            return;
          }
          let root;
          try {
            root = resolveRoot(new URLSearchParams(body?.root ? { root: String(body.root) } : {}));
          } catch {
            root = workspaceContentRoot();
          }
          const absolute = safeResolve(root, relative);
          const stat = fs.statSync(absolute);
          if (!stat.isFile()) {
            sendJson(response, 400, { ok: false, error: '这不是一个文件' });
            return;
          }
          // 条目 md 本身是「说明稿」：frontmatter + 摘要 + 与当前研究的关系 + 批注；
          // 真正的文献原文在 attachment 指向的 PDF 里，优先抽它。
          const limit = 64 * 1024;
          const noteText = decodeText(readHead(absolute, Math.min(stat.size, limit)).buffer)
            .replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '')
            .trim();
          const meta = readMeta(absolute);
          const attachment = String(meta?.attachment ?? '').trim();
          let source = 'note';
          let content = noteText;
          let pdfError = '';
          if (attachment && /\.pdf$/i.test(attachment)) {
            try {
              const pdfAbsolute = safeResolve(root, attachment);
              if (!fs.existsSync(pdfAbsolute)) {
                pdfError = '附件 PDF 不存在';
              } else {
                const extracted = extractPdfText(pdfAbsolute, PDF_EXTRACT_LIMIT);
                // 统一换行：PDF 抽取常见 \r\n，会让按行锚定的裁剪规则失效。
                const pdfText = extracted.text.replace(/\r\n?/g, '\n').trim();
                if (pdfText.length > 800) {
                  content = clipLongText(trimBackMatter(pdfText), PDF_TEXT_LIMIT);
                  source = 'pdf';
                } else {
                  pdfError = extracted.error || 'PDF 里没有可抽取的文本（可能是扫描件）';
                }
              }
            } catch (error) {
              pdfError = safeErrorText(error);
            }
          }
          if (content.length < 120) {
            sendJson(response, 400, { ok: false, error: '文献内容太少，没有可拆解的内容' });
            return;
          }
          const sourceLabel = source === 'pdf' ? 'PDF 原文' : '条目说明稿';
          const prompt = [
            `文件名：${path.basename(absolute)}`,
            body?.title ? `条目标题：${String(body.title)}` : '',
            body?.project ? `所属项目：${String(body.project)}` : '',
            `文本来源：${source === 'pdf'
              ? 'PDF 原文（版面抽取的结果，可能夹杂页眉页脚、公式乱码、图表标题与参考文献列表，请忽略这类噪声）'
              : `条目的说明稿（作者写的摘要、结论与批注，不是文献原文${pdfError ? `；原文不可用：${pdfError}` : ''}）`}`,
            source === 'pdf' && content.length >= PDF_TEXT_LIMIT ? `（原文较长，已保留开头与结尾、省略中间，共 ${content.length} 字符）` : '',
            '',
            source === 'pdf' ? '文献原文：' : '条目说明稿：',
            content,
          ].filter(Boolean).join('\n');
          const result = await llmComplete(LITERATURE_SYSTEM, prompt, AbortSignal.timeout(240_000), 6000, literatureModelOverride());
          const analysis = normalizeLiteratureAnalysis(parseJsonLoose(result.text));
          if (!analysis.knowledge.length) {
            sendJson(response, 502, { ok: false, error: '模型没有拆出知识点，请重试或换一个模型' });
            return;
          }
          sendJson(response, 200, {
            ok: true,
            analysis,
            model: `${result.provider}/${result.model}`,
            source,
            sourceLabel,
            attachment,
            pdfError,
            truncated: source === 'pdf' ? content.length >= PDF_TEXT_LIMIT : content.length >= limit,
            chars: content.length,
          });
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          sendJson(response, error && error.code === 'ENOENT' ? 404 : 502, { ok: false, error: message });
        }
      },
    },
    {
      name: 'ai/literature/save',
      method: 'POST',
      handler: async (request, response) => {
        try {
          const body = await readJsonBody(request);
          const items = Array.isArray(body?.items) ? body.items.slice(0, 12) : [];
          if (!items.length) {
            sendJson(response, 400, { saved: 0, error: '没有要建档的知识点' });
            return;
          }
          const project = String(body?.project ?? '').trim() || String(cfg.defaultProject ?? '').trim();
          const source = String(body?.source ?? '').trim();
          let resolveRef = (value) => String(value ?? '').trim();
          try {
            resolveRef = knowledgeResolver(workspaceContentRoot());
          } catch {
            // 工作台根不可用时保留概念名
          }
          const results = [];
          for (const item of items) {
            const name = String(item?.title ?? '').trim().replace(/^(知识|方法|原理|模型|架构|数据集)[-—\s]+/, '');
            if (!name) {
              results.push({ ok: false, title: '', error: '知识点标题为空' });
              continue;
            }
            // 与知识库既有笔记对齐：摘要 / 正文（### 小节）/ 关联（文献表 + 前置 + 依据）
            const summary = String(item?.summary ?? '').trim();
            const bodyText = String(item?.body ?? '').trim();
            const evidence = String(item?.evidence ?? '').trim();
            const prerequisites = (Array.isArray(item?.prerequisites) ? item.prerequisites : [])
              .map((value) => String(value ?? '').trim())
              .filter(Boolean)
              .slice(0, 4);
            const cell = (value) => String(value ?? '').trim().replace(/\|/g, '\\|') || '—';
            const association = [];
            if (source) {
              const meta = body?.sourceMeta && typeof body.sourceMeta === 'object' ? body.sourceMeta : {};
              const venue = [String(meta.venue ?? '').trim(), String(meta.year ?? '').trim()].filter(Boolean).join(', ');
              association.push('| 文献 | 作者 | 出处 | DOI |');
              association.push('| --- | --- | --- | --- |');
              association.push(`| ${cell(source)} | ${cell(meta.authors)} | ${cell(venue)} | ${cell(meta.doi)} |`);
            }
            if (prerequisites.length) {
              if (association.length) association.push('');
              association.push(`**前置知识**：${prerequisites.map((value) => resolveRef(value)).filter(Boolean).join(' · ')}`);
            }
            if (evidence) {
              if (association.length) association.push('');
              association.push(`**文献依据**：${evidence}`);
            }
            const pieces = [];
            if (summary) pieces.push(`## 摘要\n\n${summary}`);
            if (bodyText) pieces.push(`## 正文\n\n${bodyText}`);
            if (association.length) pieces.push(`## 关联\n\n${association.join('\n')}`);
            const text = pieces.join('\n\n');
            const tags = ['文献拆解'];
            for (const value of Array.isArray(item?.prerequisites) ? item.prerequisites : []) {
              const tag = String(value ?? '').trim();
              if (tag && tag.length <= 20 && !tags.includes(tag)) tags.push(tag);
            }
            try {
              const result = await capture(
                undefined,
                {
                  kind: 'note',
                  name,
                  category: ['方法', '原理', '模型', '架构', '数据集'].includes(String(item?.category ?? ''))
                    ? String(item.category)
                    : '方法',
                  project,
                  tags,
                  body: text,
                },
                AbortSignal.timeout(120_000),
              );
              results.push({
                ok: Boolean(result?.written),
                title: result?.title ?? name,
                id: result?.id ?? '',
                error: result?.written ? '' : String(result?.error ?? result?.hint ?? '写入被拒绝'),
                duplicates: result?.duplicates ?? undefined,
              });
            } catch (error) {
              results.push({ ok: false, title: name, error: error instanceof Error ? error.message : String(error) });
            }
          }
          sendJson(response, 200, {
            saved: results.filter((item) => item.ok).length,
            total: results.length,
            items: results,
          });
        } catch (error) {
          sendJson(response, 502, { saved: 0, error: error instanceof Error ? error.message : String(error) });
        }
      },
    },
    {
      name: 'project-dirs',
      method: 'GET',
      handler: async (_request, response) => {
        const projects = workbenchProjectNames();
        const dirs = readProjectDirs();
        const rows = projects.map((name) => describeProjectDirs(name, dirs[name]));
        // 工作台已删掉项目但配置里还留着时也列出来，方便就地清理。
        for (const name of Object.keys(dirs)) {
          if (!projects.includes(name)) rows.push(describeProjectDirs(name, dirs[name]));
        }
        sendJson(response, 200, { projects, dirs, rows, candidates: candidateDirs() });
      },
    },
    {
      name: 'project-digest',
      method: 'POST',
      handler: async (request, response) => {
        try {
          const body = await readJsonBody(request);
          const project = String(body?.project ?? '').trim();
          const directories = (() => {
            const configured = readProjectDirs()[project] ?? [];
            if (Array.isArray(body?.dirs) && body.dirs.length) return body.dirs.map((item) => String(item ?? '').trim()).filter(Boolean);
            if (body?.dir) return [String(body.dir).trim()];
            return configured;
          })();
          if (!directories.length) {
            sendJson(response, 400, { ok: false, error: '该项目还没有绑定工程目录，请先在设置里填写' });
            return;
          }
          const days = Math.min(60, Math.max(1, Number(body?.days ?? 7) || 7));
          const activities = [];
          const skipped = [];
          for (const raw of [...new Set(directories)]) {
            const absolute = path.resolve(raw);
            let stat;
            try {
              stat = fs.statSync(absolute);
            } catch {
              skipped.push({ dir: absolute, reason: '目录不存在' });
              continue;
            }
            if (!stat.isDirectory()) {
              skipped.push({ dir: absolute, reason: '不是文件夹' });
              continue;
            }
            activities.push(collectProjectActivity(absolute, days));
          }
          if (!activities.length) {
            sendJson(response, 400, {
              ok: false,
              error: `绑定的目录都不可用：${skipped.map((item) => `${item.dir}（${item.reason}）`).join('；')}`,
            });
            return;
          }
          const stats = {
            commits: activities.reduce((sum, item) => sum + item.commits.length, 0),
            changes: activities.reduce((sum, item) => sum + item.changes.length, 0),
            files: activities.reduce((sum, item) => sum + item.fileCount, 0),
            isGit: activities.some((item) => item.isGit),
            since: activities[0].since,
            dirs: activities.length,
          };
          const empty = !stats.commits && !stats.changes && !stats.files;
          if (empty) {
            sendJson(response, 200, {
              ok: true,
              empty: true,
              digest: '',
              project,
              dirs: activities.map((item) => item.dir),
              days,
              stats,
              skipped,
            });
            return;
          }
          const material = formatActivities(activities, project);
          const result = await llmComplete(PROJECT_DIGEST_SYSTEM, material, AbortSignal.timeout(240_000), 3000);
          sendJson(response, 200, {
            ok: true,
            digest: result.text,
            project,
            dirs: activities.map((item) => item.dir),
            days,
            stats,
            skipped,
            model: `${result.provider}/${result.model}`,
          });
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          sendJson(response, 502, { ok: false, error: message });
        }
      },
    },
    {
      name: 'journals',
      method: 'GET',
      handler: async (request, response) => {
        try {
          const params = queryParams(request);
          const defaultRoot = workspaceContentRoot();
          let root;
          try {
            root = resolveRoot(params);
          } catch {
            root = defaultRoot;
          }
          if (!isDir(path.join(root, 'Projects')) && !isDir(path.join(root, 'Knowledge'))) root = defaultRoot;
          const from = String(params.get('from') ?? '').slice(0, 10);
          const to = String(params.get('to') ?? '').slice(0, 10);
          const project = String(params.get('project') ?? '').trim();
          const knowledge = scanEntries(path.join(root, 'Knowledge'), { nodes: 0 });
          const items = [];
          for (const item of knowledge.entries) {
            if (item.kind !== 'journal') continue;
            const day = String(item.updated ?? '').slice(0, 10);
            if (from && day && day < from) continue;
            if (to && day && day > to) continue;
            if (project && !item.projects.includes(project)) continue;
            let excerpt = '';
            try {
              const head = readHead(path.join(root, 'Knowledge', item.path), 6000);
              const text = decodeText(head.buffer).replace(/^---[\s\S]*?---\s*/, '');
              excerpt = text
                .split('\n')
                .filter((line) => !/^\s*#/.test(line))
                .join(' ')
                .trim()
                .slice(0, 280);
            } catch {
              // 摘要失败不影响列表。
            }
            items.push({
              path: item.path,
              title: item.title || item.name,
              projects: item.projects,
              updated: item.updated,
              excerpt,
            });
          }
          items.sort((a, b) => String(b.updated ?? '').localeCompare(String(a.updated ?? '')));
          sendJson(response, 200, { items, total: items.length });
        } catch (error) {
          sendJson(response, errorStatus(error), { error: safeErrorText(error) });
        }
      },
    },
    {
      name: 'import',
      method: 'POST',
      handler: async (request, response) => {
        try {
          const body = await readJsonBody(request);
          const filePath = String(body?.path ?? '').trim();
          if (!filePath) {
            sendJson(response, 400, { written: false, error: '缺少文件路径' });
            return;
          }
          const absolute = path.resolve(filePath.replace(/^file:\/\//i, ''));
          const stat = fs.statSync(absolute);
          if (!stat.isFile()) {
            sendJson(response, 400, { written: false, error: '不是文件' });
            return;
          }
          if (stat.size > 2 * 1024 * 1024) {
            sendJson(response, 400, { written: false, error: '文件超过 2 MB，暂不支持导入' });
            return;
          }
          const text = decodeText(fs.readFileSync(absolute));
          const kind = KINDS.includes(String(body?.kind ?? '').trim()) ? body.kind : 'note';
          const name = String(body?.name ?? '').trim() || path.basename(absolute, path.extname(absolute));
          const result = await capture(undefined, {
            kind,
            name,
            category: kind === 'note' ? String(body?.category ?? '方法') : '',
            project: String(body?.project ?? '').trim(),
            body: text,
          }, AbortSignal.timeout(60_000));
          sendJson(response, result?.written ? 200 : 400, result);
        } catch (error) {
          sendJson(response, errorStatus(error), { written: false, error: safeErrorText(error) });
        }
      },
    },
    {
      name: 'tree',
      method: 'GET',
      handler: async (request, response) => {
        const params = queryParams(request);
        const depth = Math.min(4, Math.max(1, Number(params.get('depth') ?? 1) || 1));
        try {
          const root = resolveRoot(params);
          const absolute = safeResolve(root, params.get('path') ?? '');
          const stat = fs.statSync(absolute);
          if (!stat.isDirectory()) {
            sendJson(response, 400, { error: '不是目录' });
            return;
          }
          const budget = { nodes: 0 };
          const node = directoryNode(root, absolute, depth, budget);
          sendJson(response, 200, {
            root: path.basename(root),
            rootPath: root,
            path: node.path,
            node,
            truncated: Boolean(node.truncated),
          });
        } catch (error) {
          sendJson(response, errorStatus(error), { error: safeErrorText(error) });
        }
      },
    },
    {
      name: 'file',
      method: 'GET',
      handler: async (request, response) => {
        try {
          const params = queryParams(request);
          const root = resolveRoot(params);
          const absolute = safeResolve(root, params.get('path') ?? '');
          const stat = fs.statSync(absolute);
          if (!stat.isFile()) {
            sendJson(response, 400, { error: '不是文件' });
            return;
          }
          const head = readHead(absolute, FILE_PREVIEW_LIMIT);
          const binary = looksBinary(head.buffer);
          sendJson(response, 200, {
            path: toRelative(root, absolute),
            size: head.size,
            mtime: head.mtime.toISOString(),
            binary,
            truncated: head.size > FILE_PREVIEW_LIMIT,
            text: binary ? '' : decodeText(head.buffer),
          });
        } catch (error) {
          sendJson(response, errorStatus(error), { error: safeErrorText(error) });
        }
      },
    },
    {
      name: 'raw',
      method: 'GET',
      handler: async (request, response) => {
        try {
          const params = queryParams(request);
          const root = resolveRoot(params);
          const absolute = safeResolve(root, params.get('path') ?? '');
          const stat = fs.statSync(absolute);
          if (!stat.isFile()) {
            sendJson(response, 400, { error: '不是文件' });
            return;
          }
          if (stat.size > RAW_LIMIT) {
            sendJson(response, 413, { error: '文件过大，不支持预览' });
            return;
          }
          const buffer = fs.readFileSync(absolute);
          response.writeHead(200, {
            'content-type': mimeOf(absolute),
            'content-length': buffer.length,
            'cache-control': 'no-store',
            'x-content-type-options': 'nosniff',
          });
          response.end(buffer);
        } catch (error) {
          sendJson(response, errorStatus(error), { error: safeErrorText(error) });
        }
      },
    },
    {
      name: 'fs/list',
      method: 'GET',
      handler: async (request, response) => {
        try {
          const params = queryParams(request);
          const raw = String(params.get('path') ?? '').trim();
          if (!raw) {
            // 未指定路径：Windows 列盘符，其它平台从根开始
            if (process.platform === 'win32') {
              const dirs = [];
              for (const letter of 'CDEFGHIJKLMNOPQRSTUVWXYZ') {
                const drive = `${letter}:/`;
                if (isDir(drive)) dirs.push({ name: `${letter}:`, path: drive, isGit: false });
              }
              sendJson(response, 200, { path: '', parent: '', dirs, drives: true });
              return;
            }
            sendJson(response, 200, { path: '/', parent: '', dirs: [], drives: false });
            return;
          }
          const absolute = path.resolve(raw.replace(/^file:\/\//i, ''));
          if (!isDir(absolute)) {
            sendJson(response, 400, { error: '目录不存在' });
            return;
          }
          let entries = [];
          try {
            entries = fs.readdirSync(absolute, { withFileTypes: true });
          } catch (error) {
            sendJson(response, error && (error.code === 'EACCES' || error.code === 'EPERM') ? 403 : 400, {
              error: error && (error.code === 'EACCES' || error.code === 'EPERM') ? '没有读取权限' : '读取目录失败',
            });
            return;
          }
          // 只列目录，不暴露文件内容；隐藏目录与依赖缓存跳过
          const dirs = entries
            .filter((entry) => isDirEntry(absolute, entry) && !entry.name.startsWith('.') && !TREE_SKIP.has(entry.name))
            .map((entry) => {
              const child = path.join(absolute, entry.name);
              return {
                name: entry.name,
                path: child.split(path.sep).join('/'),
                isGit: fs.existsSync(path.join(child, '.git')),
              };
            })
            .sort((a, b) => a.name.localeCompare(b.name, 'zh-Hans-CN'))
            .slice(0, 400);
          const parent = path.dirname(absolute);
          sendJson(response, 200, {
            path: absolute.split(path.sep).join('/'),
            parent: parent === absolute ? '' : parent.split(path.sep).join('/'),
            dirs,
            drives: false,
          });
        } catch (error) {
          sendJson(response, 400, { error: error instanceof Error ? error.message : String(error) });
        }
      },
    },
    {
      name: 'settings',
      method: 'GET',
      handler: async (_request, response) => {
        const picker = serviceOf('agentDefaultModel');
        const current = picker && typeof picker.currentSelection === 'function' ? picker.currentSelection() : undefined;
        const override = literatureModelOverride();
        sendJson(response, 200, {
          workspaceRoot: cfg.workspaceRoot,
          mcpServer: cfg.mcpServer,
          autoCapture: cfg.autoCapture,
          defaultProject: cfg.defaultProject,
          literatureModel: cfg.literatureModel ?? '',
          literatureModelOverride: override,
          literatureModelEffective: override ?? current ?? null,
          defaultModel: current ?? null,
          projectDirs: readProjectDirs(),
        });
      },
    },
    {
      name: 'models',
      method: 'GET',
      handler: async (_request, response) => {
        const llm = serviceOf('llm');
        const picker = serviceOf('agentDefaultModel');
        const current = picker && typeof picker.currentSelection === 'function' ? picker.currentSelection() : undefined;
        const override = literatureModelOverride();
        const base = {
          current: current ?? null,
          override: cfg.literatureModel ?? '',
          effective: override ?? current ?? null,
        };
        if (!llm || typeof llm.listProviders !== 'function') {
          sendJson(response, 200, { ...base, providers: [], error: '当前 Host 不支持模型目录' });
          return;
        }
        const providers = [];
        let listError = '';
        try {
          const rows = await llm.listProviders();
          for (const provider of Array.isArray(rows) ? rows : []) {
            const id = String((typeof provider === 'string' ? provider : provider?.id) ?? '').trim();
            if (!id) continue;
            let models = [];
            try {
              const items = typeof llm.listModels === 'function' ? await llm.listModels(id) : [];
              models = (Array.isArray(items) ? items : [])
                .map((model) => ({ id: String(model?.id ?? ''), name: String(model?.name ?? model?.id ?? '') }))
                .filter((model) => model.id);
            } catch {
              models = [];
            }
            providers.push({
              id,
              name: String((typeof provider === 'object' && (provider?.displayName ?? provider?.name)) || id),
              models,
            });
          }
        } catch (error) {
          listError = error instanceof Error ? error.message : String(error);
        }
        sendJson(response, 200, { ...base, providers, error: listError || undefined });
      },
    },
    {
      name: 'settings/save',
      method: 'POST',
      handler: async (request, response) => {
        try {
          const body = await readJsonBody(request);
          const has = (key) => body !== null && typeof body === 'object' && Object.prototype.hasOwnProperty.call(body, key);
          if (!has('workspaceRoot') && !has('literatureModel') && !has('projectDirs')) {
            sendJson(response, 400, { saved: false, error: '没有要保存的设置' });
            return;
          }
          const patch = {};
          let normalized = false;
          if (has('workspaceRoot')) {
            const value = String(body?.workspaceRoot ?? '').trim();
            if (!value) {
              sendJson(response, 400, { saved: false, error: '缺少工作区路径' });
              return;
            }
            if (!isDir(value)) {
              sendJson(response, 400, { saved: false, error: '目录不存在或不是文件夹' });
              return;
            }
            // 归一化：选了项目子目录或工作台根时，存成真正的内容根。
            patch.workspaceRoot = normalizeContentRoot(value);
            normalized = patch.workspaceRoot !== value;
          }
          if (has('literatureModel')) {
            const raw = String(body?.literatureModel ?? '').trim();
            if (raw && !parseModelRef(raw)) {
              sendJson(response, 400, { saved: false, error: '模型格式应为 provider/model，或留空跟随默认模型' });
              return;
            }
            patch.literatureModel = raw;
          }
          if (has('projectDirs')) {
            const value = body.projectDirs;
            if (value === null || typeof value !== 'object' || Array.isArray(value)) {
              sendJson(response, 400, { saved: false, error: 'projectDirs 必须是「项目名 → 目录或目录数组」的对象' });
              return;
            }
            const next = {};
            for (const [rawName, rawValue] of Object.entries(value)) {
              const key = String(rawName ?? '').trim();
              if (!key) continue;
              const list = (Array.isArray(rawValue) ? rawValue : [rawValue])
                .map((item) => String(item ?? '').trim())
                .filter(Boolean);
              if (!list.length) continue; // 空值表示解绑
              const resolved = [];
              for (const dir of list) {
                const absolute = path.resolve(dir.replace(/^file:\/\//i, ''));
                let stat;
                try {
                  stat = fs.statSync(absolute);
                } catch {
                  sendJson(response, 400, { saved: false, error: `「${key}」的目录不存在：${absolute}` });
                  return;
                }
                if (!stat.isDirectory()) {
                  sendJson(response, 400, { saved: false, error: `「${key}」的路径不是文件夹：${absolute}` });
                  return;
                }
                const normalized = absolute.split(path.sep).join('/');
                if (!resolved.includes(normalized)) resolved.push(normalized);
              }
              next[key] = resolved;
            }
            patch.projectDirs = next;
          }
          const entry = host.fiber?.entry;
          const editor = typeof host.get === 'function' ? host.get('configEditor') : undefined;
          if (!entry || !editor) {
            sendJson(response, 400, { saved: false, error: '当前 profile 不支持保存插件配置' });
            return;
          }
          await editor.edit(entry, (current) => ({ ...(current ?? {}), ...patch }));
          sendJson(response, 200, {
            saved: true,
            ...patch,
            normalized,
            hint: normalized ? `已自动定位到工作台内容根：${patch.workspaceRoot}` : undefined,
          });
        } catch (error) {
          sendJson(response, 400, { saved: false, error: error instanceof Error ? error.message : String(error) });
        }
      },
    },
    {
      name: 'summary',
      method: 'GET',
      handler: async (_request, response) => {
        const report = {
          ok: true,
          mcpServer: cfg.mcpServer,
          autoCapture: cfg.autoCapture,
          projects: projectNamesFromFile(workbenchRoot()),
        };
        try {
          const payload = await httpMcp('kb_list_entries', { page_size: 1 });
          report.total = Number(payload?.total ?? 0);
        } catch (error) {
          report.ok = false;
          report.error = error instanceof Error ? error.message : String(error);
        }
        sendJson(response, 200, report);
      },
    },
    {
      name: 'entries',
      method: 'GET',
      handler: async (request, response) => {
        const params = queryParams(request);
        const args = compact({
          query: params.get('query') ?? '',
          kind: params.get('kind') ?? '',
          project: params.get('project') ?? '',
          status: params.get('status') ?? '',
          page: Math.max(1, Number(params.get('page') ?? 1) || 1),
          page_size: Math.min(100, Math.max(1, Number(params.get('limit') ?? 60) || 60)),
          sort: 'updated',
        });
        const payload = await httpMcp('kb_list_entries', args);
        sendJson(response, 200, {
          items: Array.isArray(payload?.items) ? payload.items : [],
          total: payload?.total ?? 0,
          hasMore: Boolean(payload?.has_more),
        });
      },
    },
    {
      name: 'entry',
      method: 'GET',
      handler: async (request, response) => {
        const id = queryParams(request).get('id') ?? '';
        if (!id) {
          sendJson(response, 400, { error: '缺少 id' });
          return;
        }
        sendJson(response, 200, await httpMcp('kb_get_entry', { doc_id: id }));
      },
    },
    {
      name: 'search',
      method: 'GET',
      handler: async (request, response) => {
        const params = queryParams(request);
        const query = String(params.get('q') ?? '').trim();
        const limit = Math.min(30, Math.max(1, Number(params.get('limit') ?? 12) || 12));
        if (!query) {
          sendJson(response, 200, { items: [] });
          return;
        }
        const payload = await httpMcp('kb_search', { query, limit });
        const items = (Array.isArray(payload?.hits) ? payload.hits : []).map((hit) => ({
          id: hit?.id ?? '',
          title: hit?.title ?? '',
          kind: hit?.kind ?? '',
          project: hit?.project ?? '',
          excerpt: hit?.excerpt ?? '',
        })).filter((item) => item.id);
        sendJson(response, 200, { items });
      },
    },
    {
      name: 'projects',
      method: 'GET',
      handler: async (_request, response) => {
        sendJson(response, 200, { projects: projectNamesFromFile(workbenchRoot()) });
      },
    },
    {
      name: 'todos',
      method: 'GET',
      handler: async (request, response) => {
        const params = queryParams(request);
        const payload = await httpMcp('todo_list', compact({
          include_done: params.get('done') === '1',
          project: params.get('project') ?? '',
        }));
        sendJson(response, 200, {
          items: Array.isArray(payload?.items) ? payload.items : [],
          total: payload?.total ?? 0,
        });
      },
    },
    {
      name: 'todo-create',
      method: 'POST',
      handler: async (request, response) => {
        const body = await readJsonBody(request);
        const title = String(body?.title ?? '').trim();
        if (!title) {
          sendJson(response, 400, { error: '待办标题不能为空' });
          return;
        }
        const created = await httpMcp('todo_create', compact({
          title,
          due: body?.due ?? '',
          priority: body?.priority ?? '',
          project: body?.project ?? '',
        }));
        sendJson(response, 200, { created: true, result: created });
      },
    },
    {
      name: 'todo-update',
      method: 'POST',
      handler: async (request, response) => {
        const body = await readJsonBody(request);
        const todoId = String(body?.todo_id ?? '').trim();
        if (!todoId) {
          sendJson(response, 400, { error: '缺少 todo_id' });
          return;
        }
        // 逾期项标记完成需要二次确认；这里是用户自己勾选，直接带 force。
        const updated = await httpMcp('todo_update', compact({
          todo_id: todoId,
          done: Boolean(body?.done),
          force: true,
        }));
        sendJson(response, 200, { updated: true, result: updated });
      },
    },
    {
      name: 'capture',
      method: 'POST',
      handler: async (request, response) => {
        const body = await readJsonBody(request);
        const result = await capture(undefined, body, AbortSignal.timeout(60_000));
        sendJson(response, result?.written ? 200 : 400, result);
      },
    },
    {
      name: 'append',
      method: 'POST',
      handler: async (request, response) => {
        const body = await readJsonBody(request);
        const kind = String(body?.kind ?? '').trim();
        const result = await capture(
          undefined,
          { ...body, kind: KINDS.includes(kind) ? kind : 'note', mode: 'append' },
          AbortSignal.timeout(60_000),
        );
        sendJson(response, result?.written ? 200 : 400, result);
      },
    },
  ];

  if (host.webServer && typeof host.webServer.register === 'function') {
    for (const route of uiRoutes) {
      try {
        const dispose = host.webServer.register({
          kind: 'exact',
          path: `${API_PREFIX}/${route.name}`,
          handler: async (request, response) => {
            try {
              if (requestMethod(request) !== route.method) {
                sendJson(response, 405, { error: `只支持 ${route.method}` });
                return;
              }
              await route.handler(request, response);
            } catch (error) {
              sendJson(response, 500, { error: error instanceof Error ? error.message : String(error) });
            }
          },
        });
        if (typeof dispose === 'function') disposers.push(dispose);
      } catch {
        // 宿主不可注册路由时 UI 不可用，但工具仍可用。
      }
    }
  }

  // ---------------------------------------------------------------- 系统提示

  const suggestLine =
    cfg.autoCapture === 'suggest'
      ? '- 建议模式：会话产出可复用的方法、原理、实验结论或当天进展时，在回复末尾用一行「可归档：<kind> <建议名称>」提示用户；不要自行落盘。'
      : cfg.autoCapture === 'on'
        ? '- 自动模式：会话产出可复用内容时，直接调用 erw_capture 写成草稿状态条目，并在回复中说明条目 id。'
        : '- 手动模式：只有用户明确要求归档时才调用 erw_capture，不做主动提示。';

  const promptText = [
    '## 工程科研工作台（已接入）',
    '知识库的唯一写入通道是 erw_* 工具（内部走工作台 MCP）；不要直接写 Workspace/ 下的文件，那会绕开命名硬校验、索引与活动日志。',
    '- 归档口径：一次可复现的做法→note+方法；机理与口径→note+原理；分层与接口→note+架构；数据集→note+数据集；一次具体实验→experiment（名称带编号）；当天流水→journal；阶段收口→summary；未成形念头→idea；外部文献→literature。',
    '- 写入前先 erw_status 确认连通；erw_capture 会查重，命中 duplicates 时按提示改用 mode=append + doc_id 或改名。',
    '- 项目归属必须显式：只能使用工作台已有项目名，不得虚构；未指定且无默认项目时不挂项目。',
    suggestLine,
  ].join('\n');

  if (host.systemPrompt && typeof host.systemPrompt.section === 'function') {
    try {
      const dispose = host.systemPrompt.section({
        name: 'erw-bridge',
        order: 420,
        text: promptText,
      });
      if (typeof dispose === 'function') disposers.push(dispose);
    } catch {
      // 提示注入失败不阻断工具。
    }
  }

  return () => {
    if (activeHost === host) activeHost = null;
    for (const dispose of disposers) {
      try {
        dispose();
      } catch {
        // 单个资源释放失败不影响其余。
      }
    }
  };
}
