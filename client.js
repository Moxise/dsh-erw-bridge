/**
 * dsh-erw-bridge · 客户端面板
 *
 * 两个入口：
 * 1. 左侧面板列表「科研条目」→ 主面板：搜索 / 筛选 / 卡片 / 正文 / 追加 / 新建。
 * 2. 右侧栏 tab「科研工作台」→ 概览统计 + Workspace 文件树 + 文本/图片预览：
 *    目录懒加载展开，文件点选后直接在面板内预览；入口是右侧栏「指南」里的卡片。
 * 数据全部走 Host 的同源 HTTP 接口（/dsh-erw-bridge/api/v1/*），
 * 由 Host 侧转成工作台 MCP 调用，客户端不直接碰工作台。
 */
window.__ModuleLoader__.load({
  id: '@local/dsh-erw-bridge',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const { useCallback, useEffect, useRef, useState } = React;

    const API = '/dsh-erw-bridge/api/v1';
    const PANEL_ID = 'erw-knowledge';
    /** 右侧栏 tab 类型：kind 决定 openTab 的目标，id 决定 body 的注册键。 */
    const RIGHT_KIND = 'erw-overview';
    const RIGHT_ID = '@local/dsh-erw-bridge';
    /** 原文件预览上限，与 Host /raw 保持一致。 */
    const RAW_LIMIT = 12 * 1024 * 1024;
    /** apply 时的客户端上下文，供面板内按钮调用 layout。 */
    let clientCtx = null;

    const KIND_LABEL = {
      idea: '灵感',
      journal: '日志',
      note: '知识',
      experiment: '实验',
      milestone: '里程碑',
      summary: '总结',
      literature: '文献',
      other: '其他',
    };
    const KIND_ORDER = ['note', 'experiment', 'journal', 'summary', 'idea', 'literature', 'milestone'];
    const CATEGORIES = ['方法', '原理', '模型', '架构', '数据集'];

    /** 宿主主题 token（名字取自 Client Theme.listTokens，不存在的变量会静默落到兜底色）。 */
    const T = {
      border: '1px solid var(--dsw-alias-border-l2, rgba(127,127,127,.22))',
      text: 'var(--dsw-alias-label-primary, currentColor)',
      dim: 'var(--dsw-alias-label-secondary, rgba(127,127,127,.85))',
      faint: 'var(--dsw-alias-label-secondary, rgba(127,127,127,.7))',
      accent: 'var(--dsw-alias-brand-primary, #3b82f6)',
      bg: 'var(--dsw-alias-bg-layer-1, rgba(127,127,127,.06))',
      success: 'var(--dsw-alias-state-success-primary, #2f9e44)',
      error: 'var(--dsw-alias-state-error-primary, #e5484d)',
      radius: 10,
    };

    async function api(path, init) {
      const response = await fetch(API + path, init);
      let data = {};
      try {
        data = await response.json();
      } catch {
        data = {};
      }
      if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
      return data;
    }

    function kindLabel(kind) {
      return KIND_LABEL[kind] ?? kind ?? '条目';
    }

    function shortDate(value) {
      if (typeof value !== 'string' || value.length < 10) return '';
      return value.slice(0, 10);
    }

    /* ------------------------------------------------------ 右侧栏工作台面板 */

    const PANEL_CSS = `
.erw-panel { font-size: 12px; color: var(--dsw-alias-label-primary); }
.erw-head { display: flex; align-items: center; gap: 8px; }
.erw-title { display: flex; align-items: center; gap: 6px; min-width: 0; }
.erw-title strong { font-size: 13px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.erw-icon-btn { display: inline-flex; align-items: center; justify-content: center; width: 26px; height: 26px; padding: 0; border: 1px solid var(--dsw-alias-border-l2); border-radius: 7px; background: transparent; color: var(--dsw-alias-label-secondary); cursor: pointer; }
.erw-icon-btn:hover { background: var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-layer-1)); color: var(--dsw-alias-label-primary); }
.erw-icon-btn:disabled { opacity: .5; cursor: default; }
.erw-icon-btn:focus-visible, .erw-row:focus-visible, .erw-search:focus-visible { outline: 2px solid var(--dsw-focus-ring-color, var(--dsw-alias-brand-primary)); outline-offset: 1px; }
.erw-stats { display: flex; align-items: center; gap: 8px; font-size: 11px; color: var(--dsw-alias-label-secondary); }
.erw-dot { width: 6px; height: 6px; border-radius: 999px; background: var(--dsw-alias-state-idle-primary); flex: 0 0 auto; }
.erw-dot[data-ok="true"] { background: var(--dsw-alias-state-success-primary); }
.erw-dot[data-ok="false"] { background: var(--dsw-alias-state-error-primary); }
.erw-search { width: 100%; box-sizing: border-box; font-size: 12px; padding: 5px 8px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 8px; background: transparent; color: var(--dsw-alias-label-primary); outline: none; font-family: inherit; }
.erw-search::placeholder { color: var(--dsw-alias-label-secondary); }
.erw-search:focus { border-color: var(--dsw-alias-brand-primary); }
.erw-tree { flex: 1; min-height: 0; overflow-y: auto; display: flex; flex-direction: column; gap: 2px; padding: 2px 0; }
.erw-row { display: flex; align-items: center; gap: 4px; width: 100%; min-height: 26px; padding: 4px 6px; border: none; border-radius: 7px; background: transparent; cursor: pointer; text-align: left; font: inherit; font-size: 12px; color: var(--dsw-alias-label-primary); white-space: nowrap; overflow: hidden; }
.erw-row:hover { background: var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-layer-1)); }
.erw-row[data-selected="true"] { background: var(--dsw-alias-interactive-bg-active, var(--dsw-alias-bg-layer-2)); }
.erw-row[data-dir="true"] { font-weight: 600; }
.erw-caret { flex: 0 0 auto; width: 10px; color: var(--dsw-alias-label-secondary); }
.erw-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; }
.erw-meta { flex: 0 0 auto; font-size: 11px; color: var(--dsw-alias-label-secondary); }
.erw-preview { display: flex; flex-direction: column; gap: 8px; flex: 1; min-height: 0; }
.erw-file-head { display: flex; align-items: center; gap: 8px; }
.erw-file-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 600; font-size: 12px; }
.erw-file-meta { display: flex; align-items: center; gap: 6px; font-size: 11px; color: var(--dsw-alias-label-secondary); }
.erw-file-body { flex: 1; min-height: 0; border: 1px solid var(--dsw-alias-border-l2); border-radius: 10px; background: var(--dsw-alias-bg-layer-1); overflow: auto; }
.erw-file-body pre { margin: 0; padding: 10px; font-size: 11px; line-height: 1.6; white-space: pre-wrap; word-break: break-word; color: var(--dsw-alias-label-primary); font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
.erw-file-body img { display: block; max-width: 100%; height: auto; cursor: zoom-in; }
.erw-file-body img.erw-zoom { max-width: none; cursor: zoom-out; }
.erw-empty { color: var(--dsw-alias-label-secondary); font-size: 12px; padding: 18px 8px; text-align: center; }
.erw-error { color: var(--dsw-alias-state-error-primary); font-size: 12px; padding: 6px 2px; word-break: break-word; }
.erw-notice { flex: 0 0 auto; font-size: 11px; color: var(--dsw-alias-label-secondary); }
.erw-root { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; text-align: right; border: none; background: transparent; color: var(--dsw-alias-label-secondary); font: inherit; font-size: 11px; cursor: pointer; padding: 0; }
.erw-root:hover { color: var(--dsw-alias-label-primary); }
.erw-tabs { display: flex; gap: 2px; border-bottom: 1px solid var(--dsw-alias-border-l1); }
.erw-tab { font-size: 12px; padding: 4px 10px; border: none; border-bottom: 2px solid transparent; background: transparent; color: var(--dsw-alias-label-secondary); cursor: pointer; font-family: inherit; }
.erw-tab[data-active="true"] { color: var(--dsw-alias-label-primary); border-bottom-color: var(--dsw-alias-brand-primary); font-weight: 600; }
.erw-row-actions { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.erw-chips { display: flex; flex-wrap: wrap; gap: 4px; }
.erw-chip { font-size: 11px; padding: 2px 8px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 999px; background: transparent; color: var(--dsw-alias-label-secondary); cursor: pointer; font-family: inherit; }
.erw-chip:hover { color: var(--dsw-alias-label-primary); background: var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-layer-1)); }
.erw-analysis { flex: 1; min-height: 0; overflow-y: auto; display: flex; flex-direction: column; gap: 8px; padding: 2px 0; }
.erw-cards { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 6px; }
.erw-card { border: 1px solid var(--dsw-alias-border-l2); border-radius: 8px; background: var(--dsw-alias-bg-layer-1); padding: 7px 8px; display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.erw-card-label { font-size: 11px; color: var(--dsw-alias-label-secondary); }
.erw-card-value { font-size: 16px; font-weight: 600; line-height: 1.2; }
.erw-section { font-size: 11px; color: var(--dsw-alias-label-secondary); margin-top: 2px; }
.erw-project { display: flex; flex-direction: column; gap: 5px; width: 100%; padding: 9px 10px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 9px; background: var(--dsw-alias-bg-layer-1); cursor: pointer; text-align: left; font: inherit; color: var(--dsw-alias-label-primary); }
.erw-project:hover { border-color: var(--dsw-alias-brand-primary); background: var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-layer-2)); }
.erw-project-top { display: flex; align-items: baseline; gap: 8px; }
.erw-project-name { flex: 1; min-width: 0; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; font-size: 12.5px; font-weight: 600; line-height: 1.35; }
.erw-project-date { flex: 0 0 auto; font-size: 11px; color: var(--dsw-alias-label-secondary); }
.erw-project-meta { display: flex; align-items: center; gap: 4px; font-size: 11px; color: var(--dsw-alias-label-secondary); }
.erw-project-kinds { display: flex; flex-wrap: wrap; gap: 4px; }
.erw-kind { font-size: 10.5px; padding: 1px 6px; border-radius: 999px; border: 1px solid var(--dsw-alias-border-l2); color: var(--dsw-alias-label-secondary); }
.erw-kinds { display: flex; flex-wrap: wrap; gap: 6px; }
.erw-kind-stat { display: inline-flex; align-items: baseline; gap: 5px; font-size: 11px; color: var(--dsw-alias-label-secondary); padding: 4px 8px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 7px; }
.erw-kind-stat b { font-size: 13px; color: var(--dsw-alias-label-primary); }
.erw-settings { display: flex; flex-direction: column; gap: 8px; flex: 1; min-height: 0; overflow-y: auto; padding: 2px 0; }
.erw-select { width: 100%; box-sizing: border-box; font-size: 12px; padding: 5px 8px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 8px; background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary); outline: none; font-family: inherit; }
.erw-select:focus { border-color: var(--dsw-alias-brand-primary); }
.erw-project-view { display: flex; flex-direction: column; gap: 8px; flex: 1; min-height: 0; overflow-y: auto; padding: 2px 0; }
.erw-project-head { display: flex; align-items: center; gap: 8px; }
.erw-project-title { flex: 1; min-width: 0; font-size: 13px; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.erw-project-items { display: flex; flex-direction: column; gap: 2px; }
.erw-item { display: flex; align-items: center; gap: 8px; width: 100%; padding: 6px 8px; border: none; border-radius: 7px; background: transparent; cursor: pointer; text-align: left; font: inherit; font-size: 12px; color: var(--dsw-alias-label-primary); }
.erw-item:hover { background: var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-layer-1)); }
.erw-item-kind { flex: 0 0 auto; font-size: 10.5px; color: var(--dsw-alias-label-secondary); }
.erw-item-title { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.erw-item-date { flex: 0 0 auto; font-size: 10.5px; color: var(--dsw-alias-label-secondary); }
.erw-record { display: flex; flex-direction: column; gap: 8px; flex: 1; min-height: 0; overflow-y: auto; padding: 2px 0; }
.erw-subtabs { display: flex; gap: 4px; }
.erw-record-body { display: flex; flex-direction: column; gap: 8px; }
.erw-field { display: flex; flex-direction: column; gap: 4px; }
.erw-field label { font-size: 11px; color: var(--dsw-alias-label-secondary); }
.erw-textarea { width: 100%; box-sizing: border-box; font-size: 12px; padding: 6px 8px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 8px; background: transparent; color: var(--dsw-alias-label-primary); font-family: inherit; resize: vertical; min-height: 90px; outline: none; }
.erw-textarea:focus { border-color: var(--dsw-alias-brand-primary); }
.erw-chip[data-active="true"] { color: var(--dsw-alias-label-primary); border-color: var(--dsw-alias-brand-primary); background: var(--dsw-alias-bg-layer-1); }
.erw-week-items { display: flex; flex-direction: column; gap: 4px; }
.erw-week-item { border: 1px solid var(--dsw-alias-border-l2); border-radius: 8px; padding: 6px 8px; display: flex; flex-direction: column; gap: 3px; }
.erw-week-head { display: flex; align-items: baseline; gap: 8px; }
.erw-week-title { flex: 1; min-width: 0; font-size: 12px; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.erw-week-excerpt { font-size: 11px; color: var(--dsw-alias-label-secondary); line-height: 1.5; display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; }
`;

    /**
     * 右侧栏「科研工作台」：概览统计 + 工作台文件树 + 文本/图片预览。
     * 数据来自同源 HTTP：/summary、/tree、/file、/raw。
     */
    function WorkspacePanel(props) {
      const info = props.useTabInfo();
      const tab = info?.tab ?? {};
      const sessionId = props.sessionId;
      const cwd = props.useSessions((sessions) => sessions?.byId?.[sessionId]?.cwd) ?? '';

      const [nodes, setNodes] = useState({});
      const [expanded, setExpanded] = useState(() => new Set(['']));
      const [rootName, setRootName] = useState('Workspace');
      const [rootPath, setRootPath] = useState('');
      const [activeRoot, setActiveRoot] = useState(() => readSavedRoot());
      const [roots, setRoots] = useState([]);
      const [rootState, setRootState] = useState({
        healthy: true,
        givenHealthy: undefined,
        configured: '',
        defaultRoot: '',
      });
      const [mode, setMode] = useState('analysis');
      const [query, setQuery] = useState('');
      const [view, setView] = useState('tree');
      const [file, setFile] = useState(null);
      const [fileTab, setFileTab] = useState('text');
      const [summary, setSummary] = useState(null);
      const [summaryError, setSummaryError] = useState('');
      const [analysis, setAnalysis] = useState(null);
      const [analysisError, setAnalysisError] = useState('');
      const [analysisLoading, setAnalysisLoading] = useState(false);
      const [project, setProject] = useState(null);
      const [settingsDraft, setSettingsDraft] = useState('');
      const [settingsBusy, setSettingsBusy] = useState(false);
      const [settingsMsg, setSettingsMsg] = useState(null);
      // 文献拆解模型：modelDraft 为 '' 表示跟随 DSH 当前默认模型。
      const [modelDraft, setModelDraft] = useState('');
      const [modelCatalog, setModelCatalog] = useState({ providers: [], current: null, error: '' });
      const [recordTab, setRecordTab] = useState('journal');
      const [journal, setJournal] = useState(() => ({
        date: isoDate(new Date()),
        kind: 'journal',
        project: '',
        title: '',
        body: '',
      }));
      const [recordBusy, setRecordBusy] = useState(false);
      const [recordMsg, setRecordMsg] = useState(null);
      const [aiBusy, setAiBusy] = useState(false);
      const [aiMsg, setAiMsg] = useState(null);
      const [weekOffset, setWeekOffset] = useState(0);
      const [weekItems, setWeekItems] = useState([]);
      const [weekLoading, setWeekLoading] = useState(false);
      const [weekMsg, setWeekMsg] = useState(null);
      const [weekDraft, setWeekDraft] = useState('');
      const [importPath, setImportPath] = useState('');
      const [importBusy, setImportBusy] = useState(false);
      const [importMsg, setImportMsg] = useState(null);
      const [loading, setLoading] = useState(true);
      const [error, setError] = useState('');
      const [notice, setNotice] = useState('');
      const seq = useRef(0);
      const fileSeq = useRef(0);
      const timer = useRef(0);

      useEffect(() => () => {
        seq.current += 1;
        fileSeq.current += 1;
        window.clearTimeout(timer.current);
      }, []);

      const flash = useCallback((text) => {
        setNotice(text);
        window.clearTimeout(timer.current);
        timer.current = window.setTimeout(() => setNotice(''), 2400);
      }, []);

      const loadDir = useCallback(async (relPath, root = activeRoot) => {
        const id = ++seq.current;
        setLoading(true);
        setError('');
        try {
          const params = new URLSearchParams({ path: relPath, depth: '1' });
          if (root) params.set('root', root);
          const data = await api(`/tree?${params.toString()}`);
          if (seq.current !== id) return false;
          const node = data.node;
          if (!node) throw new Error('接口未返回目录节点');
          setRootName(data.root || 'Workspace');
          setRootPath(data.rootPath || '');
          setNodes((prev) => ({ ...prev, [node.path]: node }));
          setLoading(false);
          return true;
        } catch (err) {
          if (seq.current !== id) return false;
          setLoading(false);
          setError(friendlyError(err));
          return false;
        }
      }, [activeRoot]);

      const loadRoots = useCallback(async () => {
        try {
          const params = new URLSearchParams();
          if (cwd) params.set('cwd', cwd);
          if (activeRoot) params.set('root', activeRoot);
          const data = await api(`/roots?${params.toString()}`);
          setRoots(Array.isArray(data.roots) ? data.roots : []);
          setRootState({
            healthy: data.healthy !== false,
            givenHealthy: data.givenHealthy,
            configured: String(data.configured ?? ''),
            defaultRoot: String(data.default ?? ''),
          });
          return data;
        } catch {
          setRoots([]);
          return null;
        }
      }, [cwd, activeRoot]);

      const loadSummary = useCallback(async () => {
        setSummaryError('');
        const controller = new AbortController();
        const abort = window.setTimeout(() => controller.abort(), 8000);
        try {
          const data = await api('/summary', { signal: controller.signal });
          setSummary(data);
        } catch (err) {
          setSummary(null);
          setSummaryError(friendlyError(err));
        } finally {
          window.clearTimeout(abort);
        }
      }, []);

      const loadAnalysis = useCallback(async () => {
        setAnalysisLoading(true);
        setAnalysisError('');
        try {
          const params = new URLSearchParams();
          if (activeRoot) params.set('root', activeRoot);
          const data = await api(`/analysis?${params.toString()}`);
          setAnalysis(data);
        } catch (err) {
          setAnalysis(null);
          setAnalysisError(friendlyError(err));
        } finally {
          setAnalysisLoading(false);
        }
      }, [activeRoot]);

      const refresh = useCallback(async () => {
        // 重读磁盘，但保留展开的目录与当前预览。
        const keep = [...expanded];
        setNodes({});
        setLoading(true);
        await loadDir('');
        for (const dir of keep) {
          if (dir !== '') await loadDir(dir);
        }
        await loadSummary();
        if (mode === 'analysis') await loadAnalysis();
      }, [expanded, loadDir, loadSummary, loadAnalysis, mode]);

      useEffect(() => {
        loadDir('');
        loadRoots();
        loadSummary();
      }, [loadDir, loadRoots, loadSummary]);

      useEffect(() => {
        if (mode === 'analysis') loadAnalysis();
      }, [mode, loadAnalysis]);


      useEffect(() => {
        if (typeof tab?.actions?.bindCommands !== 'function') return undefined;
        return tab.actions.bindCommands({ refresh });
      }, [tab?.actions, refresh]);

      const switchRoot = useCallback(async (next, options) => {
        const value = String(next ?? '').trim();
        saveRoot(value);
        setActiveRoot(value);
        setNodes({});
        setExpanded(new Set(['']));
        setFile(null);
        setView('tree');
        if (!options?.keepMode) setMode('tree');
        setQuery('');
        await loadDir('', value);
      }, [loadDir]);

      // 当前根不是工作台内容根（例如被设成某个项目目录）时，自动切回工作台内容根。
      const autoFixedRoot = useRef('');
      useEffect(() => {
        const target = rootState.defaultRoot;
        if (!target || rootState.healthy === false) return;
        if (rootState.givenHealthy !== false) return;
        if (autoFixedRoot.current === target) return;
        autoFixedRoot.current = target;
        flash(`当前根不含 Projects/Knowledge，已自动切到工作台内容根`);
        Promise.resolve(switchRoot(target, { keepMode: true })).then(() => {
          loadAnalysis();
        });
      }, [rootState, switchRoot, flash, loadAnalysis]);

      const openFile = useCallback(async (node, root = activeRoot) => {
        const id = ++fileSeq.current;
        setView('file');
        setFileTab('text');
        setFile({ node, root, loading: true, text: '', binary: false, truncated: false, error: '', image: false });
        if (isImagePath(node.path)) {
          if (typeof node.size === 'number' && node.size > RAW_LIMIT) {
            setFile({ node, root, loading: false, text: '', binary: true, truncated: false, error: '图片过大（上限 12 MB），无法预览', image: false });
            return;
          }
          setFile({ node, root, loading: false, text: '', binary: true, truncated: false, error: '', image: true });
          return;
        }
        try {
          const params = new URLSearchParams({ path: node.path });
          if (root) params.set('root', root);
          const data = await api(`/file?${params.toString()}`);
          if (fileSeq.current !== id) return;
          setFile({
            node,
            root,
            loading: false,
            text: data.text ?? '',
            binary: Boolean(data.binary),
            truncated: Boolean(data.truncated),
            error: '',
            image: false,
          });
        } catch (err) {
          if (fileSeq.current !== id) return;
          setFile({
            node,
            root,
            loading: false,
            text: '',
            binary: false,
            truncated: false,
            error: friendlyError(err),
            image: false,
          });
        }
      }, [activeRoot]);

      const toggle = useCallback(async (node) => {
        if (node.type !== 'dir') {
          await openFile(node, activeRoot);
          return;
        }
        if (expanded.has(node.path)) {
          setExpanded((prev) => {
            const next = new Set(prev);
            next.delete(node.path);
            return next;
          });
          return;
        }
        if (!nodes[node.path]) {
          const loaded = await loadDir(node.path);
          if (!loaded) return;
        }
        setExpanded((prev) => new Set(prev).add(node.path));
      }, [expanded, nodes, loadDir, openFile, activeRoot]);

      const copyPath = useCallback(async () => {
        const target = view === 'file' ? file?.node : null;
        if (!target) return;
        const base = file?.root || rootPath;
        const absolute = base
          ? `${String(base).replace(/[\\/]+$/, '')}/${target.path}`.replace(/\\/g, '/')
          : target.path;
        try {
          await navigator.clipboard.writeText(absolute);
          flash('绝对路径已复制');
        } catch {
          flash('复制失败，请手动选择');
        }
      }, [view, file, rootPath, flash]);

      const openFullPanel = useCallback(() => {
        try {
          clientCtx.layout.selectPanel(PANEL_ID);
          flash('已打开完整面板');
        } catch (err) {
          flash(`打开失败：${err instanceof Error ? err.message : String(err)}`);
        }
      }, [flash]);

      const openProjectDetail = useCallback(async (item) => {
        setMode('project');
        setProject({ ...item, loading: true, items: [], kinds: {}, error: '' });
        try {
          const params = new URLSearchParams({ name: item.name });
          if (activeRoot) params.set('root', activeRoot);
          const data = await api(`/project?${params.toString()}`);
          setProject({
            ...item,
            loading: false,
            items: Array.isArray(data.items) ? data.items : [],
            kinds: data.kinds ?? {},
            error: '',
          });
        } catch (err) {
          setProject({ ...item, loading: false, items: [], kinds: {}, error: friendlyError(err) });
        }
      }, [activeRoot]);

      const openProjectItem = useCallback((item) => {
        const root = analysis?.rootPath || activeRoot;
        const relative = String(item.path ?? '').replace(/^\/+/, '');
        const path = relative.startsWith('Knowledge/') ? relative : `Knowledge/${relative}`;
        openFile({ name: item.name, path, type: 'file', size: item.size ?? null, mtime: item.updated }, root);
      }, [analysis, activeRoot, openFile]);

      const loadModelCatalog = useCallback(async () => {
        try {
          const data = await api('/models');
          setModelCatalog({ providers: Array.isArray(data.providers) ? data.providers : [], current: data.current ?? null, error: data.error ?? '' });
          setModelDraft(String(data.override ?? ''));
        } catch (err) {
          setModelCatalog({ providers: [], current: null, error: friendlyError(err) });
        }
      }, []);

      const openSettings = useCallback(() => {
        setSettingsDraft(activeRoot || rootPath);
        setSettingsMsg(null);
        setMode('settings');
        loadModelCatalog();
      }, [activeRoot, rootPath, loadModelCatalog]);

      const saveJournal = useCallback(async () => {
        const form = journal;
        const title = form.title.trim() || `${form.date} 工作记录`;
        if (!form.body.trim() && !form.title.trim()) {
          setRecordMsg({ ok: false, text: '至少填写标题或正文' });
          return;
        }
        setRecordBusy(true);
        setRecordMsg(null);
        try {
          const data = await api('/capture', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              kind: form.kind,
              name: title,
              category: form.kind === 'note' ? '方法' : '',
              project: form.project,
              body: form.body,
            }),
          });
          if (!data.written) throw new Error(data.error || data.hint || '未写入');
          setRecordMsg({ ok: true, text: `已写入：${data.title || data.id}` });
          setJournal((prev) => ({ ...prev, body: '' }));
        } catch (err) {
          setRecordMsg({ ok: false, text: friendlyError(err) });
        } finally {
          setRecordBusy(false);
        }
      }, [journal]);

      const weekRange = () => {
        const start = startOfWeek(weekOffset);
        const end = addDays(start, 6);
        return { from: isoDate(start), to: isoDate(end) };
      };

      /** 让模型把要点整理成日志正文；没有要点时，退化为用当天已有日志做素材。 */
      const aiComposeJournal = useCallback(async () => {
        setAiBusy(true);
        setAiMsg(null);
        try {
          let notes = journal.body.trim();
          if (!notes) {
            const params = new URLSearchParams({ from: journal.date, to: journal.date });
            if (journal.project) params.set('project', journal.project);
            const data = await api(`/journals?${params.toString()}`);
            const items = Array.isArray(data.items) ? data.items : [];
            if (!items.length) {
              setAiMsg({ ok: false, text: '先写几条要点，或当天已有日志可作素材' });
              return;
            }
            notes = items
              .map((item) => `${item.title}：${item.excerpt || ''}`.trim())
              .join('\n');
          }
          const data = await api('/ai/compose', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              mode: 'journal',
              notes,
              date: journal.date,
              kind: journal.kind,
              project: journal.project,
            }),
          });
          if (!data.generated) throw new Error(data.error || '生成失败');
          setJournal((prev) => ({ ...prev, body: data.text }));
          setAiMsg({ ok: true, text: '模型已整理正文，确认后可保存' });
        } catch (err) {
          setAiMsg({ ok: false, text: friendlyError(err) });
        } finally {
          setAiBusy(false);
        }
      }, [journal]);

      /** 让模型根据本周日志写周报草稿。 */
      const aiComposeWeekly = useCallback(async () => {
        const range = weekRange();
        setAiBusy(true);
        setAiMsg(null);
        try {
          let items = weekItems;
          if (!items.length) {
            const params = new URLSearchParams({ from: range.from, to: range.to });
            if (journal.project) params.set('project', journal.project);
            const data = await api(`/journals?${params.toString()}`);
            items = Array.isArray(data.items) ? data.items : [];
            setWeekItems(items);
          }
          if (!items.length) {
            setAiMsg({ ok: false, text: '这一周没有日志，先补记日志或手动生成' });
            return;
          }
          const data = await api('/ai/compose', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              mode: 'weekly',
              from: range.from,
              to: range.to,
              project: journal.project,
              items,
            }),
          });
          if (!data.generated) throw new Error(data.error || '生成失败');
          setWeekDraft(data.text);
          setAiMsg({ ok: true, text: `模型已根据 ${items.length} 条日志生成周报，确认后可保存` });
        } catch (err) {
          setAiMsg({ ok: false, text: friendlyError(err) });
        } finally {
          setAiBusy(false);
        }
      }, [weekItems, journal.project, weekOffset]);

      const loadWeek = useCallback(async () => {
        const range = weekRange();
        setWeekLoading(true);
        setWeekMsg(null);
        try {
          const params = new URLSearchParams({ from: range.from, to: range.to });
          if (journal.project) params.set('project', journal.project);
          const data = await api(`/journals?${params.toString()}`);
          const items = Array.isArray(data.items) ? data.items : [];
          setWeekItems(items);
          setWeekMsg(items.length
            ? { ok: true, text: `读取 ${items.length} 条日志` }
            : { ok: false, text: '这一周没有日志记录' });
        } catch (err) {
          setWeekItems([]);
          setWeekMsg({ ok: false, text: friendlyError(err) });
        } finally {
          setWeekLoading(false);
        }
      }, [weekOffset, journal.project]);

      const buildWeekly = useCallback(() => {
        const range = weekRange();
        const lines = [`# ${range.from} ~ ${range.to} 周报`, ''];
        if (!weekItems.length) lines.push('（本周暂无日志记录）');
        for (const item of weekItems) {
          lines.push(`## ${formatTime(item.updated)} ${item.title}`);
          if (item.excerpt) lines.push(item.excerpt);
          lines.push('');
        }
        setWeekDraft(lines.join('\n'));
        setWeekMsg({ ok: true, text: '已生成草稿，可编辑后保存' });
      }, [weekItems, weekOffset]);

      const saveWeekly = useCallback(async () => {
        if (!weekDraft.trim()) return;
        const range = weekRange();
        setWeekLoading(true);
        setWeekMsg(null);
        try {
          const data = await api('/capture', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              kind: 'summary',
              name: `${range.from}~${range.to} 周报`,
              project: journal.project,
              body: weekDraft,
            }),
          });
          if (!data.written) throw new Error(data.error || data.hint || '未写入');
          setWeekMsg({ ok: true, text: `已保存：${data.title || data.id}` });
        } catch (err) {
          setWeekMsg({ ok: false, text: friendlyError(err) });
        } finally {
          setWeekLoading(false);
        }
      }, [weekDraft, journal.project, weekOffset]);

      const importFile = useCallback(async () => {
        const value = importPath.trim();
        if (!value) return;
        setImportBusy(true);
        setImportMsg(null);
        try {
          const data = await api('/import', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              path: value,
              kind: journal.kind,
              project: journal.project,
              category: journal.kind === 'note' ? '方法' : '',
            }),
          });
          if (!data.written) throw new Error(data.error || data.hint || '未导入');
          setImportMsg({ ok: true, text: `已导入：${data.title || data.id}` });
          setImportPath('');
        } catch (err) {
          setImportMsg({ ok: false, text: friendlyError(err) });
        } finally {
          setImportBusy(false);
        }
      }, [importPath, journal.kind, journal.project]);

      const restartPlugin = useCallback(async () => {
        setSettingsBusy(true);
        setSettingsMsg(null);
        try {
          const data = await api('/restart', { method: 'POST' });
          if (!data.restarted) throw new Error(data.error || '重启失败');
          setSettingsMsg({ ok: true, text: '插件正在重启（约 1–2 秒），随后刷新页面即可' });
        } catch (err) {
          setSettingsMsg({ ok: false, text: friendlyError(err) });
        } finally {
          setSettingsBusy(false);
        }
      }, []);

      const saveToConfig = useCallback(async () => {
        const value = settingsDraft.trim();
        if (!value) return;
        setSettingsBusy(true);
        setSettingsMsg(null);
        const switched = value !== (activeRoot || rootPath);
        try {
          const data = await api('/settings/save', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ workspaceRoot: value, literatureModel: modelDraft }),
          });
          if (!data.saved) throw new Error(data.error || '保存失败');
          saveRoot(value);
          if (switched) setActiveRoot(value);
          setSettingsMsg({
            ok: true,
            text: modelDraft
              ? '已保存；文献拆解改用所选模型，其余功能仍跟随默认模型。'
              : '已保存；文献拆解跟随默认模型。',
          });
        } catch (err) {
          const text = friendlyError(err);
          setSettingsMsg({ ok: false, text: `${text}（若插件已重启，请刷新页面确认）` });
        } finally {
          setSettingsBusy(false);
        }
      }, [settingsDraft, modelDraft, activeRoot, rootPath]);

      const useOnce = useCallback(async () => {
        const value = settingsDraft.trim();
        if (!value) return;
        await switchRoot(value);
      }, [settingsDraft, switchRoot]);

      const q = query.trim().toLowerCase();
      const matched = new Set();
      if (q) {
        // 已加载目录的直接子项覆盖文件与未展开目录；命中项连同祖先一并保留。
        for (const node of Object.values(nodes)) {
          for (const child of node.children ?? []) {
            const needle = child.name.toLowerCase();
            const title = String(child.title ?? '').toLowerCase();
            if (needle.includes(q) || title.includes(q)) {
              matched.add(child.path);
              let cursor = child.path;
              while (cursor) {
                const index = cursor.lastIndexOf('/');
                cursor = index >= 0 ? cursor.slice(0, index) : '';
                matched.add(cursor);
              }
            }
          }
        }
      }
      const isOpen = (nodePath) => (q ? matched.has(nodePath) : expanded.has(nodePath));

      const rows = [];
      const walk = (node, depth) => {
        if (q && !matched.has(node.path)) return;
        rows.push(h(TreeRow, {
          key: node.path || '/',
          node,
          depth,
          open: isOpen(node.path),
          filtering: Boolean(q),
          selected: view === 'file' && file?.node?.path === node.path,
          onToggle: (target) => {
            if (q) setQuery('');
            toggle(target);
          },
        }));
        if (node.type !== 'dir' || !isOpen(node.path)) return;
        const loaded = nodes[node.path];
        if (!loaded) {
          rows.push(h(
            'div',
            {
              key: `${node.path}:loading`,
              style: { fontSize: 11, color: T.dim, padding: `2px 4px 2px ${6 + (depth + 1) * 13}px` },
            },
            '加载中…',
          ));
          return;
        }
        for (const child of loaded.children) walk(child, depth + 1);
      };
      // 根节点不单独成行：统计行已经显示 Workspace，直接列一级内容。
      if (nodes['']) for (const child of nodes[''].children) walk(child, 0);

      // 当前预览文件对应的分析条目：用来识别文献（可显示 AI 拆解）与所属项目。
      const fileEntry = file ? findEntryByPath(analysis, file.node.path) : null;
      const isLiterature = Boolean(fileEntry && fileEntry.kind === 'literature');
      const summaryOk = summaryError ? false : summary ? summary.ok !== false : undefined;
      // 顶部计数以文件扫描的分析结果为准：MCP 索引可能滞后，条目数会与实际不符。
      const statsText = analysis
        ? `${analysis.totals?.entries ?? analysis.knowledge?.total ?? '—'} 条目 · ${analysis.totals?.projects ?? analysis.projects?.length ?? '—'} 项目`
        : summaryError
          ? '工作台不可达'
          : summary
            ? `${summary.total ?? '—'} 条目 · ${Array.isArray(summary.projects) ? summary.projects.length : '—'} 项目`
            : '工作台状态 —';

      // 项目下拉：工作台根 + 全部分析到的项目，选择后切换浏览根。
      const normalizePath = (value) => String(value ?? '').replace(/\\/g, '/').replace(/\/+$/, '');
      const projectBase = analysis?.rootPath ? normalizePath(analysis.rootPath) : '';
      const projectOptions = (analysis?.projects ?? []).map((project) => ({
        value: projectBase ? `${projectBase}/${project.path}` : project.path,
        label: project.name,
      }));
      const currentProject = normalizePath(rootPath);
      const selectionValue = projectBase && currentProject === projectBase
        ? '__workspace'
        : projectOptions.find((item) => normalizePath(item.value) === currentProject)?.value ?? '';

      return h(
        'div',
        {
          className: 'erw-panel',
          style: {
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
            height: '100%',
            boxSizing: 'border-box',
            padding: '10px 10px 8px',
            overflow: 'hidden',
          },
        },
        h('style', null, PANEL_CSS),
        h('style', null, DASH_CSS),
        h('style', null, LIT_CSS),
        h(
          'div',
          { className: 'erw-head' },
          h('div', { className: 'erw-title' }, h(PanelIcon, { size: 15 }), h('strong', null, '科研工作台')),
          h('span', { style: { flex: 1 } }),
          h('button', {
            type: 'button',
            className: 'erw-icon-btn',
            onClick: () => { setMode('record'); setView('tree'); },
            title: '写记录（日志 / 周报）',
            'aria-label': '写记录',
          }, h(IconPen, { size: 13 })),
          h('button', {
            type: 'button',
            className: 'erw-icon-btn',
            onClick: openSettings,
            title: '设置工作区路径',
            'aria-label': '设置工作区路径',
          }, h(IconSettings, { size: 13 })),
          h('button', {
            type: 'button',
            className: 'erw-icon-btn',
            onClick: refresh,
            disabled: loading,
            title: '刷新',
            'aria-label': '刷新',
          }, h(IconRefresh, { size: 13 })),
          h('button', {
            type: 'button',
            className: 'erw-icon-btn',
            onClick: openFullPanel,
            title: '打开科研条目主面板',
            'aria-label': '打开科研条目主面板',
          }, h(IconList, { size: 13 })),
        ),
        h(
          'div',
          { className: 'erw-tabs', role: 'tablist' },
          h('button', {
            type: 'button',
            className: 'erw-tab',
            role: 'tab',
            'data-active': String(mode === 'analysis' || mode === 'project'),
            'aria-selected': String(mode === 'analysis'),
            onClick: () => { setMode('analysis'); setView('tree'); loadAnalysis(); },
          }, '分析'),
          h('button', {
            type: 'button',
            className: 'erw-tab',
            role: 'tab',
            'data-active': String(mode === 'tree' && view !== 'file'),
            'aria-selected': String(mode === 'tree' && view !== 'file'),
            onClick: () => { setMode('tree'); setView('tree'); },
          }, '浏览'),
        ),
        h(
          'div',
          { className: 'erw-stats' },
          h('span', {
            className: 'erw-dot',
            'data-ok': summaryOk === undefined ? undefined : String(summaryOk),
            title: summaryOk === undefined ? '正在检查工作台' : summaryOk ? '工作台已连通' : '工作台未连通',
          }),
          h('span', null, statsText),
          h('span', { className: 'erw-root', title: rootPath || undefined }, rootName || 'Workspace'),
        ),
        view === 'file' && file
          ? h(
              'div',
              { className: 'erw-preview' },
              h(
                'div',
                { className: 'erw-file-head' },
                h('button', {
                  type: 'button',
                  className: 'erw-icon-btn',
                  onClick: () => {
                    fileSeq.current += 1;
                    setView('tree');
                  },
                  title: '返回文件树',
                  'aria-label': '返回文件树',
                }, '‹'),
                h('span', { className: 'erw-file-name', title: (fileEntry?.title || file.node.title) ? `${fileEntry?.title || file.node.title}\n${file.node.name}` : file.node.path }, fileEntry?.title || file.node.title || file.node.name),
                isLiterature
                  ? h('button', {
                      type: 'button',
                      className: 'erw-chip',
                      'data-active': String(fileTab === 'ai'),
                      title: '用当前默认模型把文献拆成知识点与前置知识，可一键建档',
                      onClick: () => setFileTab(fileTab === 'ai' ? 'text' : 'ai'),
                    }, 'AI 拆解')
                  : null,
                h('button', {
                  type: 'button',
                  className: 'erw-icon-btn',
                  onClick: copyPath,
                  title: '复制路径',
                  'aria-label': '复制路径',
                }, h(IconCopy, { size: 13 })),
              ),
              h(
                'div',
                { className: 'erw-file-meta' },
                h('span', { style: { flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }, title: file.node.path }, file.node.path || '/'),
                h('span', null, [formatSize(file.node.size), formatTime(file.node.mtime)].filter(Boolean).join(' · ')),
              ),
              isLiterature && fileTab === 'ai'
                ? h(LiteraturePanel, {
                    file,
                    entry: fileEntry,
                    onSaved: () => {
                      loadAnalysis();
                      flash('知识点已写入工作台，正在刷新分析');
                    },
                  })
                : h(
                    'div',
                    { className: 'erw-file-body' },
                    file.loading
                      ? h('div', { className: 'erw-empty' }, '加载中…')
                      : file.error
                        ? h('div', { className: 'erw-error', style: { padding: 10 } }, `读取失败：${file.error}`)
                        : file.image
                          ? h('img', {
                              src: `${API}/raw?path=${encodeURIComponent(file.node.path)}`,
                              alt: file.node.name,
                              onClick: () => setFile((prev) => (prev ? { ...prev, zoom: !prev.zoom } : prev)),
                              className: file.zoom ? 'erw-zoom' : undefined,
                              title: file.zoom ? '点击还原' : '点击查看原尺寸',
                              onError: () => setFile((prev) => (prev ? { ...prev, image: false, error: '图片加载失败或文件过大' } : prev)),
                            })
                          : file.binary
                            ? h('div', { className: 'erw-empty' }, '二进制文件，暂不支持预览')
                            : h('pre', null, file.text || '（空文件）'),
                  ),
              file.truncated ? h('div', { className: 'erw-notice' }, '内容过长，仅显示前 256 KB') : null,
            )
          : mode === 'settings'
            ? h(SettingsView, {
                value: settingsDraft,
                onChange: setSettingsDraft,
                roots,
                busy: settingsBusy,
                message: settingsMsg,
                modelDraft,
                onModelChange: setModelDraft,
                catalog: modelCatalog,
                onSave: saveToConfig,
                onUseOnce: useOnce,
                onCancel: () => setMode('analysis'),
                onRestart: restartPlugin,
              })
            : mode === 'analysis'
            ? h(DashboardView, {
                analysis,
                loading: analysisLoading,
                error: analysisError,
                rootState,
                onOpenProject: openProjectDetail,
                onOpenSettings: openSettings,
                onReload: loadAnalysis,
                onOpenEntry: openProjectItem,
              })
            : mode === 'project'
            ? h(ProjectView, {
                project,
                onBack: () => setMode('analysis'),
                onOpenItem: openProjectItem,
              })
            : mode === 'record'
            ? h(RecordView, {
                onBack: () => setMode('analysis'),
                tab: recordTab,
                setTab: setRecordTab,
                journal,
                setJournal,
                projects: analysis?.projects ?? [],
                busy: recordBusy,
                message: recordMsg,
                onSave: saveJournal,
                aiBusy,
                aiMessage: aiMsg,
                onAiJournal: aiComposeJournal,
                onAiWeekly: aiComposeWeekly,
                weekOffset,
                setWeekOffset,
                weekItems,
                weekLoading,
                weekMsg,
                weekDraft,
                setWeekDraft,
                onLoadWeek: loadWeek,
                onBuildWeekly: buildWeekly,
                onSaveWeekly: saveWeekly,
                importPath,
                setImportPath,
                importBusy,
                importMessage: importMsg,
                onImport: importFile,
              })
            : h(
              'div',
              { style: { display: 'flex', flexDirection: 'column', gap: 6, flex: 1, minHeight: 0 } },
              h(
                'select',
                {
                  className: 'erw-select',
                  value: selectionValue,
                  onChange: (event) => {
                    const value = event.target.value;
                    if (value === '__workspace') switchRoot(analysis?.rootPath || '');
                    else if (value) switchRoot(value);
                  },
                  'aria-label': '选择工作区或项目',
                  title: '选择工作区或项目',
                },
                h('option', { value: '' }, '选择项目…'),
                analysis?.rootPath
                  ? h('option', { value: '__workspace' }, `工作台（${analysis.root || 'Workspace'}）`)
                  : null,
                projectOptions.map((item) => h('option', { key: item.value, value: item.value }, item.label)),
              ),
              h('input', {
                className: 'erw-search',
                type: 'search',
                value: query,
                onChange: (event) => setQuery(event.target.value),
                placeholder: '筛选文件名…',
                'aria-label': '筛选文件名',
              }),
              h(
                'div',
                { className: 'erw-tree', role: 'tree', 'aria-label': '工作台文件树' },
                error
                  ? h('div', { className: 'erw-error' }, `加载失败：${error}`)
                  : rows.length
                    ? rows
                    : h('div', { className: 'erw-empty' }, loading ? '正在读取…' : q ? '没有匹配的文件' : '（空）'),
              ),
              h('div', { className: 'erw-notice' }, q ? '清空筛选后可继续展开目录' : '点目录展开，点文件预览内容'),
            ),
        notice ? h('div', { className: 'erw-notice', role: 'status', 'aria-live': 'polite' }, notice) : null,
      );
    }

    /* ------------------------------------------------------------ 分析仪表盘 */

    /** 七类条目的固定配色：环图、图例、条形与条目卡片共用。 */
    const KIND_COLOR = {
      note: '#4c8bf5',
      literature: '#8b5cf6',
      experiment: '#f59e0b',
      journal: '#10b981',
      summary: '#ec4899',
      idea: '#eab308',
      milestone: '#ef4444',
      other: '#94a3b8',
    };

    function kindColor(kind) {
      return KIND_COLOR[kind] ?? KIND_COLOR.other;
    }

    /** 标题前缀：`文献-…` / `知识-模型-…`；前缀与类型对不上时保留原标题。 */
    const TITLE_PREFIX = /^(知识|实验|日志|总结|里程碑|灵感|文献)[-—·\s]+(?:(方法|原理|模型|架构|数据集)[-—·\s]+)?/;

    /** 把条目标题拆成「正文标题 + 类别词」，避免列表里满屏 `文献-`/`知识-模型-` 前缀。 */
    function splitTitle(title, kind) {
      const text = String(title ?? '').trim();
      const match = TITLE_PREFIX.exec(text);
      if (!match) return { main: text, category: '' };
      if (kind && KIND_LABEL[kind] && match[1] !== KIND_LABEL[kind]) return { main: text, category: '' };
      const main = text.slice(match[0].length).trim();
      return { main: main || text, category: match[2] ?? '' };
    }

    function toDate(value) {
      if (!value) return null;
      const date = new Date(String(value).replace(' ', 'T'));
      return Number.isNaN(date.getTime()) ? null : date;
    }

    function monthKey(value) {
      const date = value instanceof Date ? value : toDate(value);
      if (!date) return '';
      return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
    }

    /** 生成 [start, end] 之间全部「YYYY-MM」键（含两端）。 */
    function monthSpan(start, end) {
      const [startYear, startMonth] = start.split('-').map(Number);
      const [endYear, endMonth] = end.split('-').map(Number);
      const keys = [];
      let year = startYear;
      let month = startMonth;
      while ((year < endYear || (year === endYear && month <= endMonth)) && keys.length < 240) {
        keys.push(`${year}-${String(month).padStart(2, '0')}`);
        month += 1;
        if (month > 12) {
          month = 1;
          year += 1;
        }
      }
      return keys;
    }

    function countBy(items, keyOf) {
      const counts = new Map();
      for (const item of items) {
        const key = keyOf(item);
        if (key === null || key === undefined || key === '') continue;
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }
      return counts;
    }

    function percent(part, total) {
      return total ? `${Math.round((part / total) * 100)}%` : '0%';
    }

    const DASH_CSS = `
.erw-dash { display: flex; flex-direction: column; gap: 8px; flex: 1; min-height: 0; }
.erw-dash-scroll { flex: 1; min-height: 0; overflow-y: auto; padding: 2px 0 6px; }
.erw-dash-col { display: flex; flex-direction: column; gap: 8px; }
.erw-ctl { display: flex; flex-direction: column; gap: 6px; padding: 7px 8px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 9px; background: var(--dsw-alias-bg-layer-1); }
.erw-ctl-row { display: flex; align-items: center; gap: 4px; flex-wrap: wrap; }
.erw-ctl-label { flex: 0 0 auto; font-size: 10.5px; color: var(--dsw-alias-label-secondary); margin-right: 2px; }
.erw-ctl-select { flex: 0 0 auto; width: auto; max-width: 46%; padding: 3px 6px; font-size: 11px; }
.erw-ctl-search { flex: 1; min-width: 90px; padding: 3px 7px; font-size: 11px; }
.erw-chip-active { color: var(--dsw-alias-label-primary); border-color: var(--dsw-alias-brand-primary); }
.erw-seg { display: inline-flex; border: 1px solid var(--dsw-alias-border-l2); border-radius: 8px; overflow: hidden; }
.erw-seg button { font: inherit; font-size: 11px; padding: 3px 9px; border: none; background: transparent; color: var(--dsw-alias-label-secondary); cursor: pointer; white-space: nowrap; }
.erw-seg button + button { border-left: 1px solid var(--dsw-alias-border-l2); }
.erw-seg button[data-active="true"] { background: var(--dsw-alias-brand-primary, #3b82f6); color: #fff; }
.erw-kpis { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 6px; }
.erw-kpi { border: 1px solid var(--dsw-alias-border-l2); border-radius: 9px; background: var(--dsw-alias-bg-layer-1); padding: 6px 8px; display: flex; flex-direction: column; gap: 1px; min-width: 0; }
.erw-kpi-label { font-size: 10.5px; color: var(--dsw-alias-label-secondary); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.erw-kpi-value { font-size: 17px; font-weight: 650; line-height: 1.25; font-variant-numeric: tabular-nums; }
.erw-kpi-hint { font-size: 10px; color: var(--dsw-alias-label-secondary); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.erw-panel-card { border: 1px solid var(--dsw-alias-border-l2); border-radius: 10px; background: var(--dsw-alias-bg-layer-1); padding: 8px 10px; display: flex; flex-direction: column; gap: 7px; }
.erw-card-head { display: flex; align-items: baseline; gap: 6px; }
.erw-card-title { font-size: 12px; font-weight: 600; }
.erw-card-sub { font-size: 10.5px; color: var(--dsw-alias-label-secondary); }
.erw-donut-row { display: flex; align-items: center; gap: 10px; }
.erw-donut { flex: 0 0 auto; }
.erw-donut-arc { cursor: pointer; }
.erw-donut-num { font-size: 17px; font-weight: 650; fill: var(--dsw-alias-label-primary, currentColor); }
.erw-donut-sub { font-size: 9px; fill: var(--dsw-alias-label-secondary, rgba(127,127,127,.85)); }
.erw-legend { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 1px; }
.erw-legend-row { display: flex; align-items: center; gap: 6px; width: 100%; padding: 2px 4px; border: none; border-radius: 6px; background: transparent; color: var(--dsw-alias-label-primary); font: inherit; font-size: 11px; cursor: pointer; text-align: left; }
.erw-legend-row:hover { background: var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-layer-2)); }
.erw-legend-row[data-active="true"] { background: var(--dsw-alias-interactive-bg-active, var(--dsw-alias-bg-layer-2)); font-weight: 600; }
.erw-legend-row[data-dim="true"] { opacity: .55; }
.erw-swatch { flex: 0 0 auto; width: 8px; height: 8px; border-radius: 2px; }
.erw-legend-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.erw-legend-num { flex: 0 0 auto; font-variant-numeric: tabular-nums; color: var(--dsw-alias-label-secondary); }
.erw-bars { display: flex; align-items: flex-end; gap: 2px; height: 76px; padding-top: 12px; }
.erw-bar-col { flex: 1; min-width: 0; height: 100%; display: flex; flex-direction: column; justify-content: flex-end; align-items: center; gap: 2px; border: none; background: transparent; padding: 0; cursor: pointer; color: var(--dsw-alias-label-secondary); font: inherit; }
.erw-bar-col:hover .erw-bar { opacity: .8; }
.erw-bar { width: 100%; max-width: 14px; border-radius: 3px 3px 0 0; background: var(--dsw-alias-brand-primary, #3b82f6); min-height: 2px; }
.erw-bar[data-zero="true"] { background: var(--dsw-alias-bg-layer-2, rgba(127,127,127,.18)); }
.erw-bar-col[data-active="true"] .erw-bar { background: var(--dsw-alias-state-warning-primary, #f59e0b); }
.erw-bar-num { font-size: 9px; line-height: 1; font-variant-numeric: tabular-nums; }
.erw-bar-axis { display: flex; gap: 2px; margin-top: 2px; }
.erw-bar-axis span { flex: 1; min-width: 0; font-size: 9px; color: var(--dsw-alias-label-secondary); text-align: center; white-space: nowrap; overflow: visible; }
.erw-hbars { display: flex; flex-direction: column; gap: 3px; }
.erw-hbar { display: flex; flex-direction: column; gap: 3px; width: 100%; border: none; background: transparent; padding: 2px 0; cursor: pointer; text-align: left; font: inherit; color: var(--dsw-alias-label-primary); }
.erw-hbar:hover .erw-hbar-name { color: var(--dsw-alias-brand-primary, #3b82f6); }
.erw-hbar[data-active="true"] .erw-hbar-name { font-weight: 600; }
.erw-hbar-top { display: flex; align-items: baseline; gap: 6px; font-size: 11px; }
.erw-hbar-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.erw-hbar-num { flex: 0 0 auto; font-size: 10.5px; color: var(--dsw-alias-label-secondary); font-variant-numeric: tabular-nums; }
.erw-hbar-track { display: flex; height: 7px; border-radius: 4px; background: var(--dsw-alias-bg-layer-2, rgba(127,127,127,.16)); overflow: hidden; }
.erw-hbar-seg { height: 100%; min-width: 1px; }
.erw-pills { display: flex; flex-wrap: wrap; gap: 4px; }
.erw-pill { font-size: 10px; padding: 1px 6px; border-radius: 999px; border: 1px solid var(--dsw-alias-border-l2); color: var(--dsw-alias-label-secondary); white-space: nowrap; }
.erw-pill-project { max-width: 150px; overflow: hidden; text-overflow: ellipsis; }
.erw-tag { font-size: 10px; padding: 1px 6px; border-radius: 4px; background: var(--dsw-alias-bg-layer-2, rgba(127,127,127,.14)); color: var(--dsw-alias-label-secondary); white-space: nowrap; max-width: 120px; overflow: hidden; text-overflow: ellipsis; }
.erw-heat-wrap { display: flex; align-items: flex-end; justify-content: space-between; gap: 8px; }
.erw-heat { display: grid; grid-template-rows: repeat(7, 10px); grid-auto-flow: column; grid-auto-columns: 10px; gap: 2px; }
.erw-heat-cell { width: 10px; height: 10px; border-radius: 2px; background: var(--dsw-alias-bg-layer-2, rgba(127,127,127,.16)); }
.erw-heat-cell[data-level="1"] { background: rgba(59,130,246,.38); }
.erw-heat-cell[data-level="2"] { background: rgba(59,130,246,.66); }
.erw-heat-cell[data-level="3"] { background: rgba(59,130,246,.95); }
.erw-heat-cell[data-future="true"] { opacity: .35; }
.erw-heat-legend { display: flex; align-items: center; gap: 3px; font-size: 9px; color: var(--dsw-alias-label-secondary); }
.erw-entry { display: flex; flex-direction: column; gap: 4px; width: 100%; padding: 8px 9px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 9px; background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary); font: inherit; text-align: left; cursor: pointer; }
.erw-entry:hover { border-color: var(--dsw-alias-brand-primary); background: var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-layer-2)); }
.erw-entry-top { display: flex; align-items: center; gap: 5px; font-size: 10.5px; color: var(--dsw-alias-label-secondary); }
.erw-kind-dot { flex: 0 0 auto; width: 7px; height: 7px; border-radius: 2px; }
.erw-entry-cat { padding: 0 5px; border-radius: 4px; border: 1px solid var(--dsw-alias-border-l2); }
.erw-entry-date { flex: 0 0 auto; font-variant-numeric: tabular-nums; }
.erw-entry-title { font-size: 12.5px; font-weight: 600; line-height: 1.4; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.erw-entry-meta { font-size: 10.5px; color: var(--dsw-alias-label-secondary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.erw-entry-excerpt { font-size: 11px; line-height: 1.5; color: var(--dsw-alias-label-secondary); display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.erw-entry-foot { display: flex; flex-wrap: wrap; align-items: center; gap: 4px; }
.erw-pcard { display: flex; flex-direction: column; gap: 5px; width: 100%; padding: 9px 10px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 9px; background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary); font: inherit; text-align: left; cursor: pointer; }
.erw-pcard:hover { border-color: var(--dsw-alias-brand-primary); background: var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-layer-2)); }
.erw-pcard-latest { display: flex; flex-direction: column; gap: 2px; font-size: 11px; color: var(--dsw-alias-label-secondary); }
.erw-pcard-latest-row { display: flex; align-items: center; gap: 5px; }
.erw-pcard-latest-title { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.erw-project-stats { display: flex; flex-wrap: wrap; gap: 4px; font-size: 11px; color: var(--dsw-alias-label-secondary); }
`;

    function KpiCard(props) {
      return h(
        'div',
        { className: 'erw-kpi', title: props.hint ?? undefined },
        h('span', { className: 'erw-kpi-label' }, props.label),
        h('span', { className: 'erw-kpi-value' }, String(props.value ?? '—')),
        props.hint ? h('span', { className: 'erw-kpi-hint' }, props.hint) : null,
      );
    }

    /** 类型分布环图：扇区可点选，中心显示总数。 */
    function KindDonut(props) {
      const { rows, total, active, onPick } = props;
      const size = 96;
      const stroke = 15;
      const radius = (size - stroke) / 2;
      const circle = 2 * Math.PI * radius;
      let offset = 0;
      const arcs = rows.map((row) => {
        const length = total ? (row.count / total) * circle : 0;
        const arc = { ...row, length, offset };
        offset += length;
        return arc;
      });
      return h(
        'svg',
        {
          className: 'erw-donut',
          width: size,
          height: size,
          viewBox: `0 0 ${size} ${size}`,
          role: 'img',
          'aria-label': `条目类型分布，共 ${total} 条`,
        },
        h('circle', {
          cx: size / 2,
          cy: size / 2,
          r: radius,
          fill: 'none',
          stroke: 'var(--dsw-alias-bg-layer-2, rgba(127,127,127,.16))',
          strokeWidth: stroke,
        }),
        arcs.map((arc) => h('circle', {
          key: arc.key,
          className: 'erw-donut-arc',
          cx: size / 2,
          cy: size / 2,
          r: radius,
          fill: 'none',
          stroke: arc.color,
          strokeWidth: active === arc.key ? stroke + 3 : stroke,
          strokeDasharray: `${arc.length} ${Math.max(0, circle - arc.length)}`,
          strokeDashoffset: -arc.offset,
          transform: `rotate(-90 ${size / 2} ${size / 2})`,
          onClick: () => onPick(arc.key),
        })),
        h('text', { x: size / 2, y: size / 2 + 1, textAnchor: 'middle', className: 'erw-donut-num' }, String(total)),
        h('text', { x: size / 2, y: size / 2 + 14, textAnchor: 'middle', className: 'erw-donut-sub' }, '条目'),
      );
    }

    /** 环图图例：类型名 + 条数 + 占比，点击切换类型筛选。 */
    function KindLegend(props) {
      const { rows, total, active, onPick } = props;
      return h(
        'div',
        { className: 'erw-legend' },
        rows.map((row) => h(
          'button',
          {
            key: row.key,
            type: 'button',
            className: 'erw-legend-row',
            'data-active': String(active === row.key),
            'data-dim': String(Boolean(active) && active !== row.key),
            title: `只看${row.label}（再点一次取消）`,
            onClick: () => onPick(row.key),
          },
          h('span', { className: 'erw-swatch', style: { background: row.color } }),
          h('span', { className: 'erw-legend-name' }, row.label),
          h('span', { className: 'erw-legend-num' }, `${row.count} · ${percent(row.count, total)}`),
        )),
      );
    }

    /** 按月柱状趋势：点柱锁定/取消某个月份。 */
    function MonthBars(props) {
      const { data, active, onPick } = props;
      const max = Math.max(1, ...data.map((item) => item.count));
      const step = data.length > 12 ? 3 : data.length > 6 ? 2 : 1;
      return h(
        'div',
        null,
        h(
          'div',
          { className: 'erw-bars' },
          data.map((item) => h(
            'button',
            {
              key: item.key,
              type: 'button',
              className: 'erw-bar-col',
              title: `${item.key}：${item.count} 条`,
              'data-active': String(active === item.key),
              onClick: () => onPick(item.key),
            },
            item.count ? h('span', { className: 'erw-bar-num' }, String(item.count)) : null,
            h('span', {
              className: 'erw-bar',
              'data-zero': String(item.count === 0),
              style: { height: `${item.count ? Math.max(6, Math.round((item.count / max) * 100)) : 3}%` },
            }),
          )),
        ),
        h(
          'div',
          { className: 'erw-bar-axis' },
          data.map((item, index) => {
            if (index % step !== 0) return h('span', { key: item.key });
            const month = item.key.slice(5);
            const label = month === '01' ? `${item.key.slice(2, 4)}/01` : `${Number(month)}月`;
            return h('span', { key: item.key }, label);
          }),
        ),
      );
    }

    /** 横向条形：项目规模（按类型堆叠）与标签排行共用。 */
    function HBars(props) {
      const { rows, max, active, unit } = props;
      return h(
        'div',
        { className: 'erw-hbars' },
        rows.map((row) => h(
          'button',
          {
            key: row.key,
            type: 'button',
            className: 'erw-hbar',
            'data-active': String(active === row.key),
            title: row.title ?? `${row.label}：${row.count}${unit ?? ''}`,
            onClick: row.onPick,
          },
          h(
            'div',
            { className: 'erw-hbar-top' },
            h('span', { className: 'erw-hbar-name' }, row.label),
            h('span', { className: 'erw-hbar-num' }, `${row.count}${unit ?? ''}`),
          ),
          h(
            'div',
            { className: 'erw-hbar-track' },
            (row.segments ?? [{ color: 'var(--dsw-alias-brand-primary, #3b82f6)', count: row.count }]).map((segment, index) => h('span', {
              key: `${row.key}-${index}`,
              className: 'erw-hbar-seg',
              style: { width: `${max ? (segment.count / max) * 100 : 0}%`, background: segment.color },
            })),
          ),
        )),
      );
    }

    /** 近 12 周按天活跃热力图（周一起始，列 = 周）。 */
    function Heatmap(props) {
      const { days } = props;
      const level = (count) => (count <= 0 ? 0 : count === 1 ? 1 : count <= 3 ? 2 : 3);
      return h(
        'div',
        { className: 'erw-heat-wrap' },
        h(
          'div',
          { className: 'erw-heat' },
          days.map((day) => h('span', {
            key: day.key,
            className: 'erw-heat-cell',
            'data-level': String(level(day.count)),
            'data-future': String(Boolean(day.future)),
            title: day.future ? undefined : `${day.key}：${day.count} 条`,
          })),
        ),
        h(
          'div',
          { className: 'erw-heat-legend' },
          '少',
          [0, 1, 2, 3].map((value) => h('span', { key: value, className: 'erw-heat-cell', 'data-level': String(value) })),
          '多',
        ),
      );
    }

    /** 条目卡片：类型色点 + 去前缀标题 + 文献信息 + 摘要 + 状态/标签。 */
    function EntryRow(props) {
      const { entry, onOpen, showProject } = props;
      const { main, category } = splitTitle(entry.title || entry.name, entry.kind);
      const meta = [entry.authors, entry.venue, entry.year].filter(Boolean).join(' · ');
      const tags = entry.tags ?? [];
      return h(
        'button',
        { type: 'button', className: 'erw-entry', title: entry.name, onClick: () => onOpen(entry) },
        h(
          'div',
          { className: 'erw-entry-top' },
          h('span', { className: 'erw-kind-dot', style: { background: kindColor(entry.kind) } }),
          h('span', null, kindLabel(entry.kind)),
          category ? h('span', { className: 'erw-entry-cat' }, category) : null,
          h('span', { style: { flex: 1 } }),
          entry.pinned ? h('span', { className: 'erw-pill' }, '置顶') : null,
          entry.attachment ? h('span', { className: 'erw-pill' }, '附件') : null,
          h('span', { className: 'erw-entry-date' }, formatTime(entry.updated)),
        ),
        h('div', { className: 'erw-entry-title' }, main),
        meta ? h('div', { className: 'erw-entry-meta' }, meta) : null,
        entry.excerpt ? h('div', { className: 'erw-entry-excerpt' }, entry.excerpt) : null,
        h(
          'div',
          { className: 'erw-entry-foot' },
          entry.status ? h('span', { className: 'erw-pill' }, entry.status) : null,
          showProject && entry.projects?.length ? h('span', { className: 'erw-pill erw-pill-project' }, entry.projects.join(' / ')) : null,
          tags.slice(0, 4).map((value) => h('span', { key: value, className: 'erw-tag' }, value)),
          tags.length > 4 ? h('span', { className: 'erw-tag' }, `+${tags.length - 4}`) : null,
        ),
      );
    }

    /** 项目卡片：规模条 + 最近两条条目标题，点开进项目详情。 */
    function ProjectCard(props) {
      const { row, max, onOpen } = props;
      const { project } = row;
      return h(
        'button',
        { type: 'button', className: 'erw-pcard', title: project.path, onClick: onOpen },
        h(
          'div',
          { className: 'erw-project-top' },
          h('span', { className: 'erw-project-name' }, project.name),
          h('span', { className: 'erw-project-date' }, formatTime(project.updated) || '—'),
        ),
        h(
          'div',
          { className: 'erw-project-stats' },
          h('span', null, `${row.count} 条目`),
          h('span', null, `· ${project.files ?? 0} 文件`),
          project.size ? h('span', null, `· ${formatSize(project.size)}`) : null,
        ),
        h(
          'div',
          { className: 'erw-hbar-track' },
          row.segments.map((segment, index) => h('span', {
            key: index,
            className: 'erw-hbar-seg',
            style: { width: `${max ? (segment.count / max) * 100 : 0}%`, background: segment.color },
          })),
        ),
        h(
          'div',
          { className: 'erw-pcard-latest' },
          row.latest.length
            ? row.latest.map((entry) => h(
                'div',
                { key: entry.path, className: 'erw-pcard-latest-row' },
                h('span', { className: 'erw-kind-dot', style: { background: kindColor(entry.kind) } }),
                h('span', { className: 'erw-pcard-latest-title' }, splitTitle(entry.title || entry.name, entry.kind).main),
                h('span', { className: 'erw-item-date' }, formatTime(entry.updated)),
              ))
            : '该项目在当前筛选下没有条目',
        ),
      );
    }

    const RANGE_OPTIONS = [
      ['all', '全部'],
      ['30d', '30 天'],
      ['90d', '90 天'],
      ['year', '本年'],
    ];

    /**
     * 分析仪表盘：筛选控件（时间 / 类型 / 项目 / 标签 / 月份 / 关键词）驱动
     * KPI、类型环图、月度趋势、项目规模、标签排行、状态与热力图，以及可读的条目列表。
     */
    function DashboardView(props) {
      const { analysis, loading, error, rootState, onOpenProject, onOpenSettings, onReload, onOpenEntry } = props;
      const [range, setRange] = useState('all');
      const [kind, setKind] = useState('all');
      const [project, setProject] = useState('all');
      const [tag, setTag] = useState('');
      const [month, setMonth] = useState('');
      const [query, setQuery] = useState('');
      const [section, setSection] = useState('overview');
      const [sort, setSort] = useState('updated');
      const [limit, setLimit] = useState(40);

      if (loading) return h('div', { className: 'erw-empty' }, '正在分析…');
      if (error) return h('div', { className: 'erw-error' }, `分析失败：${error}`);
      if (!analysis) return h('div', { className: 'erw-empty' }, '暂无数据');

      const entries = analysis.knowledge?.entries ?? [];
      const projects = analysis.projects ?? [];
      const healthy = rootState?.healthy !== false;
      const now = new Date();
      const cutoff = range === '30d'
        ? addDays(now, -30)
        : range === '90d'
          ? addDays(now, -90)
          : range === 'year'
            ? new Date(now.getFullYear(), 0, 1)
            : null;
      const needle = query.trim().toLowerCase();

      const inRange = (entry) => {
        if (!cutoff) return true;
        const date = toDate(entry.updated);
        return Boolean(date) && date >= cutoff;
      };
      const inMonth = (entry) => !month || monthKey(entry.updated) === month;
      const hasTag = (entry) => !tag || (entry.tags ?? []).includes(tag);
      const inKind = (entry) => kind === 'all' || entry.kind === kind;
      const inProject = (entry) => project === 'all'
        || (project === '__none__' ? entry.projects.length === 0 : entry.projects.includes(project));
      const hits = (entry) => !needle
        || `${entry.title ?? ''} ${entry.name ?? ''} ${entry.excerpt ?? ''} ${(entry.tags ?? []).join(' ')} ${(entry.projects ?? []).join(' ')}`
          .toLowerCase()
          .includes(needle);

      // 各图表只排除「自己那一个」筛选，这样被选中的那一项仍能切换回其它值。
      const kindBase = entries.filter((entry) => inRange(entry) && inMonth(entry) && hasTag(entry) && hits(entry) && inProject(entry));
      const projectBase = entries.filter((entry) => inRange(entry) && inMonth(entry) && hasTag(entry) && hits(entry) && inKind(entry));
      const tagBase = entries.filter((entry) => inRange(entry) && inMonth(entry) && hits(entry) && inKind(entry) && inProject(entry));
      const monthBase = entries.filter((entry) => inRange(entry) && hasTag(entry) && hits(entry) && inKind(entry) && inProject(entry));
      const filtered = entries.filter((entry) => inRange(entry) && inMonth(entry) && hasTag(entry) && hits(entry) && inKind(entry) && inProject(entry));

      const byUpdatedDesc = (a, b) => String(b.updated ?? '').localeCompare(String(a.updated ?? ''));
      const kindRows = [...countBy(kindBase, (entry) => entry.kind).entries()]
        .map(([key, count]) => ({ key, label: kindLabel(key), count, color: kindColor(key) }))
        .sort((a, b) => b.count - a.count);
      const allKindRows = KIND_ORDER
        .filter((key) => entries.some((entry) => entry.kind === key))
        .map((key) => ({ key, label: kindLabel(key) }));
      const statusRows = [...countBy(filtered, (entry) => entry.status || '未标状态').entries()].sort((a, b) => b[1] - a[1]);
      const tagRows = [...countBy(tagBase.flatMap((entry) => entry.tags ?? []), (value) => value).entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 10)
        .map(([key, count]) => ({ key, label: key, count, onPick: () => setTag(tag === key ? '' : key) }));
      const tagTotal = countBy(filtered.flatMap((entry) => entry.tags ?? []), (value) => value).size;

      const monthCounts = countBy(monthBase.map((entry) => monthKey(entry.updated)).filter(Boolean), (key) => key);
      const monthKeys = [...monthCounts.keys()].sort();
      const timeline = monthKeys.length
        ? monthSpan(monthKeys[0], monthKeys[monthKeys.length - 1])
            .slice(-18)
            .map((key) => ({ key, count: monthCounts.get(key) ?? 0 }))
        : [];

      const dayCounts = countBy(filtered.map((entry) => toDate(entry.updated)).filter(Boolean).map(isoDate), (key) => key);
      const heatStart = startOfWeek(-11);
      const heatDays = [];
      for (let index = 0; index < 84; index += 1) {
        const date = addDays(heatStart, index);
        const key = isoDate(date);
        const future = date > now;
        heatDays.push({ key, count: future ? 0 : dayCounts.get(key) ?? 0, future });
      }

      const projectRows = projects
        .map((item) => {
          const bucket = projectBase.filter((entry) => entry.projects.includes(item.name));
          const kinds = countBy(bucket, (entry) => entry.kind);
          return {
            key: item.name,
            label: item.name,
            count: bucket.length,
            segments: [...kinds.entries()].sort((a, b) => b[1] - a[1]).map(([key, count]) => ({ color: kindColor(key), count })),
            project: item,
            latest: bucket.slice().sort(byUpdatedDesc).slice(0, 2),
            onPick: () => onOpenProject(item),
          };
        })
        .sort((a, b) => b.count - a.count || String(b.project.updated ?? '').localeCompare(String(a.project.updated ?? '')));
      const unassignedCount = projectBase.filter((entry) => entry.projects.length === 0).length;
      const projectMax = Math.max(1, ...projectRows.map((row) => row.count), unassignedCount);

      const assigned = filtered.filter((entry) => entry.projects.length > 0).length;
      const recent30 = filtered.filter((entry) => {
        const date = toDate(entry.updated);
        return Boolean(date) && date >= addDays(now, -30);
      }).length;
      const created30 = filtered.filter((entry) => {
        const date = toDate(entry.created);
        return Boolean(date) && date >= addDays(now, -30);
      }).length;
      const projectNames = new Set(filtered.flatMap((entry) => entry.projects));

      const sorted = filtered.slice().sort(
        sort === 'title'
          ? (a, b) => String(a.title ?? a.name).localeCompare(String(b.title ?? b.name), 'zh-Hans-CN')
          : sort === 'created'
            ? (a, b) => String(b.created ?? '').localeCompare(String(a.created ?? ''))
            : byUpdatedDesc,
      );
      const visible = sorted.slice(0, limit);

      const activeFilters = [];
      if (range !== 'all') activeFilters.push(['时间', RANGE_OPTIONS.find(([value]) => value === range)[1], () => setRange('all')]);
      if (kind !== 'all') activeFilters.push(['类型', kindLabel(kind), () => setKind('all')]);
      if (project !== 'all') activeFilters.push(['项目', project === '__none__' ? '未归属' : project, () => setProject('all')]);
      if (tag) activeFilters.push(['标签', tag, () => setTag('')]);
      if (month) activeFilters.push(['月份', month, () => setMonth('')]);
      if (needle) activeFilters.push(['搜索', query.trim(), () => setQuery('')]);
      const resetAll = () => {
        setRange('all');
        setKind('all');
        setProject('all');
        setTag('');
        setMonth('');
        setQuery('');
      };
      const toggleKind = (key) => setKind(kind === key ? 'all' : key);
      const toggleMonth = (key) => setMonth(month === key ? '' : key);

      const overview = h(
        'div',
        { className: 'erw-dash-col' },
        h(
          'div',
          { className: 'erw-kpis' },
          h(KpiCard, { label: '条目', value: filtered.length, hint: `全库 ${entries.length} 条` }),
          h(KpiCard, { label: '涉及项目', value: projectNames.size, hint: `目录 ${projects.length} 个` }),
          h(KpiCard, { label: '已挂项目', value: percent(assigned, filtered.length), hint: `${assigned} 条有关联` }),
          h(KpiCard, { label: '近 30 天更新', value: recent30, hint: `其中新增 ${created30}` }),
          h(KpiCard, { label: '未归属', value: filtered.length - assigned, hint: '无项目关联' }),
          h(KpiCard, { label: '标签', value: tagTotal, hint: `置顶 ${filtered.filter((entry) => entry.pinned).length} 条` }),
        ),
        h(
          'div',
          { className: 'erw-panel-card' },
          h(
            'div',
            { className: 'erw-card-head' },
            h('span', { className: 'erw-card-title' }, '条目类型分布'),
            h('span', { className: 'erw-card-sub' }, '点扇区或图例筛选'),
          ),
          kindRows.length
            ? h(
                'div',
                { className: 'erw-donut-row' },
                h(KindDonut, { rows: kindRows, total: kindBase.length, active: kind, onPick: toggleKind }),
                h(KindLegend, { rows: kindRows, total: kindBase.length, active: kind, onPick: toggleKind }),
              )
            : h('div', { className: 'erw-empty' }, '当前筛选下没有条目'),
        ),
        h(
          'div',
          { className: 'erw-panel-card' },
          h(
            'div',
            { className: 'erw-card-head' },
            h('span', { className: 'erw-card-title' }, '更新趋势'),
            h('span', { className: 'erw-card-sub' }, month ? `已锁定 ${month}（再点取消）` : '按月统计，点柱锁定月份'),
          ),
          timeline.length
            ? h(MonthBars, { data: timeline, active: month, onPick: toggleMonth })
            : h('div', { className: 'erw-empty' }, '暂无时间数据'),
        ),
        h(
          'div',
          { className: 'erw-panel-card' },
          h(
            'div',
            { className: 'erw-card-head' },
            h('span', { className: 'erw-card-title' }, '项目规模'),
            h('span', { className: 'erw-card-sub' }, '当前筛选下的条目数，点开项目'),
          ),
          projectRows.length
            ? h(HBars, {
                rows: unassignedCount
                  ? [...projectRows, { key: '__none__', label: '未归属任何项目', count: unassignedCount, onPick: () => setProject(project === '__none__' ? 'all' : '__none__') }]
                  : projectRows,
                max: projectMax,
                active: project,
                unit: ' 条',
              })
            : h('div', { className: 'erw-empty' }, '暂无项目'),
        ),
        h(
          'div',
          { className: 'erw-panel-card' },
          h(
            'div',
            { className: 'erw-card-head' },
            h('span', { className: 'erw-card-title' }, '标签排行'),
            h('span', { className: 'erw-card-sub' }, tag ? `已选「${tag}」（再点取消）` : '前 10 个，点条筛选'),
          ),
          tagRows.length
            ? h(HBars, { rows: tagRows, max: tagRows[0].count, active: tag, unit: ' 次' })
            : h('div', { className: 'erw-empty' }, '当前筛选下没有标签'),
        ),
        h(
          'div',
          { className: 'erw-panel-card' },
          h(
            'div',
            { className: 'erw-card-head' },
            h('span', { className: 'erw-card-title' }, '状态与近期活跃'),
            h('span', { className: 'erw-card-sub' }, '近 12 周按天'),
          ),
          statusRows.length
            ? h('div', { className: 'erw-pills' }, statusRows.map(([status, count]) => h('span', { key: status, className: 'erw-pill' }, `${status} ${count}`)))
            : null,
          h(Heatmap, { days: heatDays }),
        ),
      );

      const entriesView = h(
        'div',
        { className: 'erw-dash-col' },
        h(
          'div',
          { className: 'erw-ctl-row' },
          h('span', { className: 'erw-card-sub' }, `共 ${sorted.length} 条，点条目看正文`),
          h('span', { style: { flex: 1 } }),
          h(
            'select',
            { className: 'erw-select erw-ctl-select', value: sort, 'aria-label': '排序方式', onChange: (event) => setSort(event.target.value) },
            h('option', { value: 'updated' }, '最近更新'),
            h('option', { value: 'created' }, '最近创建'),
            h('option', { value: 'title' }, '按标题'),
          ),
        ),
        visible.length
          ? visible.map((entry) => h(EntryRow, { key: entry.path, entry, onOpen: onOpenEntry, showProject: true }))
          : h('div', { className: 'erw-empty' }, '当前筛选下没有条目'),
        sorted.length > visible.length
          ? h('button', { type: 'button', className: 'erw-chip', onClick: () => setLimit(limit + 40) }, `再显示 ${Math.min(40, sorted.length - visible.length)} 条`)
          : null,
      );

      const projectsView = h(
        'div',
        { className: 'erw-dash-col' },
        projectRows.length
          ? projectRows.map((row) => h(ProjectCard, { key: row.key, row, max: projectMax, onOpen: () => onOpenProject(row.project) }))
          : h('div', { className: 'erw-empty' }, '暂无项目'),
      );

      return h(
        'div',
        { className: 'erw-dash' },
        healthy
          ? null
          : h(
              'div',
              { className: 'erw-error' },
              `当前工作台根不是内容目录：${rootState?.configured || '（未配置）'}。请点右上角齿轮把它设到含 Projects/Knowledge 的目录。`,
              h(
                'div',
                { className: 'erw-row-actions', style: { marginTop: 6 } },
                h('button', { type: 'button', className: 'erw-chip', onClick: onOpenSettings, disabled: !onOpenSettings }, '打开设置'),
                h('button', { type: 'button', className: 'erw-chip', onClick: onReload, disabled: !onReload }, '重新分析'),
              ),
            ),
        h(
          'div',
          { className: 'erw-ctl' },
          h(
            'div',
            { className: 'erw-ctl-row' },
            h('span', { className: 'erw-ctl-label' }, '时间'),
            RANGE_OPTIONS.map(([value, label]) => h(
              'button',
              { key: value, type: 'button', className: 'erw-chip', 'data-active': String(range === value), onClick: () => setRange(value) },
              label,
            )),
          ),
          h(
            'div',
            { className: 'erw-ctl-row' },
            h('span', { className: 'erw-ctl-label' }, '类型'),
            h('button', { type: 'button', className: 'erw-chip', 'data-active': String(kind === 'all'), onClick: () => setKind('all') }, '全部'),
            allKindRows.map((row) => h(
              'button',
              { key: row.key, type: 'button', className: 'erw-chip', 'data-active': String(kind === row.key), onClick: () => toggleKind(row.key) },
              row.label,
            )),
          ),
          h(
            'div',
            { className: 'erw-ctl-row' },
            h(
              'select',
              { className: 'erw-select erw-ctl-select', value: project, 'aria-label': '按项目筛选', onChange: (event) => setProject(event.target.value) },
              h('option', { value: 'all' }, `全部项目（${projects.length}）`),
              h('option', { value: '__none__' }, '未归属任何项目'),
              projects.map((item) => h('option', { key: item.name, value: item.name }, item.name)),
            ),
            h('input', {
              className: 'erw-search erw-ctl-search',
              type: 'search',
              value: query,
              placeholder: '搜标题 / 摘要 / 标签…',
              'aria-label': '搜索条目',
              onChange: (event) => setQuery(event.target.value),
            }),
          ),
          activeFilters.length
            ? h(
                'div',
                { className: 'erw-ctl-row' },
                activeFilters.map(([label, value, clear], index) => h(
                  'button',
                  { key: `${label}-${index}`, type: 'button', className: 'erw-chip erw-chip-active', title: '点击移除该筛选', onClick: clear },
                  `${label}：${value} ×`,
                )),
                h('button', { type: 'button', className: 'erw-chip', onClick: resetAll }, '重置'),
              )
            : null,
        ),
        h(
          'div',
          { className: 'erw-ctl-row' },
          h(
            'div',
            { className: 'erw-seg', role: 'tablist' },
            [['overview', '总览'], ['entries', '条目'], ['projects', '项目']].map(([value, label]) => h(
              'button',
              { key: value, type: 'button', role: 'tab', 'aria-selected': String(section === value), 'data-active': String(section === value), onClick: () => setSection(value) },
              label,
            )),
          ),
          h('span', { style: { flex: 1 } }),
          h('span', { className: 'erw-card-sub' }, `筛出 ${filtered.length} / ${entries.length} 条`),
        ),
        h('div', { className: 'erw-dash-scroll' }, section === 'overview' ? overview : section === 'entries' ? entriesView : projectsView),
      );
    }

    /** 项目详情：项目概况 + 类型分布 + 可读条目卡片（标题去前缀、摘要、标签、状态）。 */
    function ProjectView(props) {
      const { project, onBack, onOpenItem } = props;
      const [kind, setKind] = useState('all');
      const [query, setQuery] = useState('');
      const [sort, setSort] = useState('updated');
      const [limit, setLimit] = useState(60);

      if (!project) return h('div', { className: 'erw-empty' }, '暂无项目');
      if (project.loading) return h('div', { className: 'erw-empty' }, '正在读取项目条目…');
      if (project.error) return h('div', { className: 'erw-error' }, `读取失败：${project.error}`);

      const items = project.items ?? [];
      const total = items.length;
      const kindRows = Object.entries(project.kinds ?? {}).sort((a, b) => b[1] - a[1]);
      const needle = query.trim().toLowerCase();
      const filtered = items.filter((item) => {
        if (kind !== 'all' && item.kind !== kind) return false;
        if (!needle) return true;
        return `${item.title ?? ''} ${item.excerpt ?? ''} ${(item.tags ?? []).join(' ')}`.toLowerCase().includes(needle);
      });
      const sorted = filtered.slice().sort(
        sort === 'title'
          ? (a, b) => String(a.title ?? a.name).localeCompare(String(b.title ?? b.name), 'zh-Hans-CN')
          : sort === 'created'
            ? (a, b) => String(b.created ?? '').localeCompare(String(a.created ?? ''))
            : (a, b) => String(b.updated ?? '').localeCompare(String(a.updated ?? '')),
      );
      const visible = sorted.slice(0, limit);

      return h(
        'div',
        { className: 'erw-project-view' },
        h(
          'div',
          { className: 'erw-project-head' },
          h('button', { type: 'button', className: 'erw-icon-btn', onClick: onBack, title: '返回分析', 'aria-label': '返回分析' }, '‹'),
          h('span', { className: 'erw-project-title', title: project.path }, project.name),
          h('span', { className: 'erw-project-date' }, `${total} 条目`),
        ),
        h(
          'div',
          { className: 'erw-project-stats' },
          h('span', null, `${project.files ?? 0} 文件`),
          h('span', null, `· ${project.dirs ?? 0} 目录`),
          project.size ? h('span', null, `· ${formatSize(project.size)}`) : null,
          project.updated ? h('span', null, `· 最近更新 ${formatTime(project.updated)}`) : null,
        ),
        total
          ? h(
              'div',
              { className: 'erw-hbar-track', title: kindRows.map(([key, count]) => `${kindLabel(key)} ${count}`).join(' · ') },
              kindRows.map(([key, count]) => h('span', {
                key,
                className: 'erw-hbar-seg',
                style: { width: `${(count / total) * 100}%`, background: kindColor(key) },
              })),
            )
          : null,
        h(
          'div',
          { className: 'erw-chips' },
          h('button', { type: 'button', className: 'erw-chip', 'data-active': String(kind === 'all'), onClick: () => setKind('all') }, `全部 ${total}`),
          kindRows.map(([key, count]) => h(
            'button',
            { key, type: 'button', className: 'erw-chip', 'data-active': String(kind === key), onClick: () => setKind(kind === key ? 'all' : key) },
            `${kindLabel(key)} ${count}`,
          )),
        ),
        h(
          'div',
          { className: 'erw-ctl-row' },
          h('input', {
            className: 'erw-search erw-ctl-search',
            type: 'search',
            value: query,
            placeholder: '搜本项目标题 / 摘要 / 标签…',
            'aria-label': '搜索项目条目',
            onChange: (event) => setQuery(event.target.value),
          }),
          h(
            'select',
            { className: 'erw-select erw-ctl-select', value: sort, 'aria-label': '排序方式', onChange: (event) => setSort(event.target.value) },
            h('option', { value: 'updated' }, '最近更新'),
            h('option', { value: 'created' }, '最近创建'),
            h('option', { value: 'title' }, '按标题'),
          ),
        ),
        h(
          'div',
          { className: 'erw-project-items' },
          visible.length
            ? visible.map((item) => h(EntryRow, { key: item.path, entry: item, onOpen: onOpenItem }))
            : h('div', { className: 'erw-empty' }, total ? '没有匹配的条目' : '该项目暂无关联条目'),
          sorted.length > visible.length
            ? h('button', { type: 'button', className: 'erw-chip', onClick: () => setLimit(limit + 60) }, `再显示 ${Math.min(60, sorted.length - visible.length)} 条`)
            : null,
        ),
      );
    }

    /* ---------------------------------------------------------- 文献 AI 拆解 */

    /** 按文件相对路径反查分析结果里的条目（文件树给的是 `Knowledge/...`，分析给的是去掉前缀的相对路径）。 */
    function findEntryByPath(analysis, path) {
      const target = String(path ?? '').replace(/\\/g, '/');
      for (const entry of analysis?.knowledge?.entries ?? []) {
        const full = `Knowledge/${entry.path}`.replace(/\\/g, '/');
        if (full === target || entry.path === target) return entry;
      }
      return null;
    }

    /** 文献拆解结果按「路径 + 条目更新时间」缓存：文献改过就自动失效。 */
    const LIT_CACHE_PREFIX = 'erw.lit.v1:';

    function readLitCache(path, stamp) {
      try {
        const raw = window.localStorage.getItem(LIT_CACHE_PREFIX + path);
        if (!raw) return null;
        const value = JSON.parse(raw);
        if (!value || value.stamp !== stamp || !value.analysis) return null;
        return value;
      } catch {
        return null;
      }
    }

    function writeLitCache(path, stamp, analysis, model, meta = {}) {
      try {
        window.localStorage.setItem(LIT_CACHE_PREFIX + path, JSON.stringify({ stamp, analysis, model, ...meta }));
      } catch {
        // 隐私模式或容量不足时忽略，下次重新分析即可。
      }
    }

    /** 文献拆解面板：概览 → 知识点（可勾选）→ 前置知识 → 阅读路径 → 一键建档。 */
    function LiteraturePanel(props) {
      const { file, entry, onSaved } = props;
      const stamp = entry?.updated ?? '';
      const [state, setState] = useState(() => {
        const hit = readLitCache(file.node.path, stamp);
        return {
          analysis: hit?.analysis ?? null,
          model: hit?.model ?? '',
          source: hit?.source ?? '',
          pdfError: hit?.pdfError ?? '',
          fromCache: Boolean(hit),
        };
      });
      const [picked, setPicked] = useState(() => new Set());
      const [busy, setBusy] = useState(false);
      const [saving, setSaving] = useState(false);
      const [error, setError] = useState('');
      const [msg, setMsg] = useState(null);

      const toggle = (index) => setPicked((prev) => {
        const next = new Set(prev);
        if (next.has(index)) next.delete(index);
        else next.add(index);
        return next;
      });

      const run = useCallback(async () => {
        setBusy(true);
        setError('');
        setMsg(null);
        try {
          const data = await api('/ai/literature/analyze', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              path: file.node.path,
              title: entry?.title ?? file.node.title ?? file.node.name,
              project: (entry?.projects ?? [])[0] ?? '',
              root: file.root ?? '',
            }),
          });
          if (!data.ok) throw new Error(data.error || '分析失败');
          setState({
            analysis: data.analysis,
            model: data.model ?? '',
            source: data.source ?? '',
            pdfError: data.pdfError ?? '',
            fromCache: false,
          });
          setPicked(new Set(data.analysis.knowledge.map((_, index) => index)));
          writeLitCache(file.node.path, stamp, data.analysis, data.model ?? '', {
            source: data.source ?? '',
            pdfError: data.pdfError ?? '',
          });
        } catch (err) {
          setError(friendlyError(err));
        } finally {
          setBusy(false);
        }
      }, [file.node.path, file.node.title, file.node.name, file.root, entry, stamp]);

      const save = useCallback(async () => {
        const items = [...picked]
          .sort((a, b) => a - b)
          .map((index) => state.analysis?.knowledge?.[index])
          .filter(Boolean);
        if (!items.length) {
          setMsg({ ok: false, text: '先勾选要建档的知识点' });
          return;
        }
        setSaving(true);
        setMsg(null);
        try {
          const data = await api('/ai/literature/save', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              items,
              project: (entry?.projects ?? [])[0] ?? '',
              source: entry?.title ?? file.node.name,
            }),
          });
          const failed = (data.items ?? []).filter((item) => !item.ok);
          setMsg({
            ok: failed.length === 0,
            text: failed.length === 0
              ? `已建档 ${data.saved} 条知识条目`
              : `已建档 ${data.saved}/${data.total} 条：${failed.map((item) => `${item.title || '（无标题）'}（${item.error}）`).join('；')}`,
          });
          if (data.saved) {
            setPicked(new Set());
            onSaved?.();
          }
        } catch (err) {
          setMsg({ ok: false, text: friendlyError(err) });
        } finally {
          setSaving(false);
        }
      }, [picked, state.analysis, entry, file.node.name, onSaved]);

      const analysis = state.analysis;
      const knowledge = analysis?.knowledge ?? [];
      const allPicked = knowledge.length > 0 && picked.size === knowledge.length;

      return h(
        'div',
        { className: 'erw-lit' },
        !analysis
          ? h(
              'div',
              { className: 'erw-lit-intro' },
              h('div', { className: 'erw-card-title' }, 'AI 拆解这篇文献'),
              h('div', { className: 'erw-card-sub' }, entry?.attachment
                ? '优先读取附件 PDF 的原文；抽不出文本（扫描件或缺依赖）时回退到条目的说明稿。'
                : '这篇文献没有 PDF 附件，将基于条目说明稿（摘要、结论与批注）拆解。'),
              h('div', { className: 'erw-card-sub' }, '拆成「可独立建档的知识点」和「读懂它需要的前置知识」，勾选后可一键写成知识条目。'),
              h('div', { className: 'erw-row-actions' },
                h('button', { type: 'button', className: 'erw-chip erw-chip-active', onClick: run, disabled: busy }, busy ? '模型分析中…' : '开始拆解'),
                h('span', { className: 'erw-card-sub' }, '一次约 10-40 秒')),
              error ? h('div', { className: 'erw-error' }, error) : null,
            )
          : h(
              'div',
              { className: 'erw-lit-body' },
              h(
                'div',
                { className: 'erw-layer' },
                h('div', { className: 'erw-card-head' },
                  h('span', { className: 'erw-card-title' }, '文献概览'),
                  h('span', { style: { flex: 1 } }),
                  state.source
                    ? h('span', { className: 'erw-pill', title: state.pdfError || undefined }, state.source === 'pdf' ? 'PDF 原文' : '条目说明稿')
                    : null,
                  h('span', { className: 'erw-card-sub' }, state.fromCache ? '本地缓存' : state.model || '')),
                analysis.summary ? h('div', { className: 'erw-lit-summary' }, analysis.summary) : null,
                state.source === 'note' && state.pdfError
                  ? h('div', { className: 'erw-notice' }, `原文不可用：${state.pdfError}（已改用条目说明稿）`)
                  : null,
                analysis.keywords?.length
                  ? h('div', { className: 'erw-pills' }, analysis.keywords.map((word) => h('span', { key: word, className: 'erw-pill' }, word)))
                  : null,
              ),
              h(
                'div',
                { className: 'erw-layer' },
                h('div', { className: 'erw-card-head' },
                  h('span', { className: 'erw-card-title' }, `涉及知识（${knowledge.length}）`),
                  h('span', { style: { flex: 1 } }),
                  h('button', {
                    type: 'button',
                    className: 'erw-chip',
                    onClick: () => setPicked(allPicked ? new Set() : new Set(knowledge.map((_, index) => index))),
                  }, allPicked ? '取消全选' : '全选')),
                h('div', { className: 'erw-lit-list' }, knowledge.map((item, index) => h(
                  'label',
                  { key: `${item.title}-${index}`, className: 'erw-lit-card', 'data-picked': String(picked.has(index)) },
                  h('input', {
                    type: 'checkbox',
                    checked: picked.has(index),
                    onChange: () => toggle(index),
                  }),
                  h(
                    'div',
                    { className: 'erw-lit-card-main' },
                    h('div', { className: 'erw-lit-card-top' },
                      h('span', { className: 'erw-kind-dot', style: { background: kindColor('note') } }),
                      h('span', { className: 'erw-lit-cat' }, item.category),
                      h('span', { className: 'erw-lit-title' }, item.title)),
                    item.summary ? h('div', { className: 'erw-lit-text' }, item.summary) : null,
                    item.prerequisites?.length
                      ? h('div', { className: 'erw-lit-pre' }, '前置：', item.prerequisites.map((value) => h('span', { key: value, className: 'erw-tag' }, value)))
                      : null,
                    item.evidence ? h('div', { className: 'erw-lit-evidence' }, `依据：${item.evidence}`) : null,
                  ),
                ))),
              ),
              analysis.prerequisites?.length
                ? h(
                    'div',
                    { className: 'erw-layer' },
                    h('div', { className: 'erw-card-head' }, h('span', { className: 'erw-card-title' }, `前置知识（${analysis.prerequisites.length}）`)),
                    h('div', { className: 'erw-lit-list' }, analysis.prerequisites.map((item) => h(
                      'div',
                      { key: item.title, className: 'erw-lit-bullet' },
                      h('b', null, item.title),
                      item.why ? h('span', { className: 'erw-card-sub' }, ` — ${item.why}`) : null,
                    ))),
                  )
                : null,
              analysis.readingPath?.length
                ? h(
                    'div',
                    { className: 'erw-layer' },
                    h('div', { className: 'erw-card-head' }, h('span', { className: 'erw-card-title' }, '建议阅读顺序')),
                    h('ol', { className: 'erw-lit-path' }, analysis.readingPath.map((step, index) => h('li', { key: index }, step))),
                  )
                : null,
              h(
                'div',
                { className: 'erw-lit-actions' },
                h('button', {
                  type: 'button',
                  className: 'erw-chip erw-chip-active',
                  onClick: save,
                  disabled: saving || !picked.size,
                }, saving ? '写入中…' : `建档选中的 ${picked.size} 条`),
                h('button', { type: 'button', className: 'erw-chip', onClick: run, disabled: busy }, busy ? '重新分析中…' : '重新拆解'),
                msg ? h('span', { className: msg.ok ? 'erw-notice' : 'erw-error' }, msg.text) : null,
                error ? h('span', { className: 'erw-error' }, error) : null,
              ),
            ),
      );
    }

    const LIT_CSS = `
.erw-lit { flex: 1; min-height: 0; overflow-y: auto; display: flex; flex-direction: column; gap: 8px; padding: 8px; }
.erw-lit-intro { display: flex; flex-direction: column; gap: 6px; border: 1px dashed var(--dsw-alias-border-l2); border-radius: 9px; padding: 10px; }
.erw-lit-body { display: flex; flex-direction: column; gap: 8px; }
.erw-layer { display: flex; flex-direction: column; gap: 6px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 9px; background: var(--dsw-alias-bg-layer-1); padding: 8px 9px; }
.erw-lit-summary { font-size: 11.5px; line-height: 1.6; }
.erw-lit-list { display: flex; flex-direction: column; gap: 5px; }
.erw-lit-card { display: flex; align-items: flex-start; gap: 6px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 8px; padding: 6px 7px; cursor: pointer; background: var(--dsw-alias-bg-layer-1); }
.erw-lit-card[data-picked="true"] { border-color: var(--dsw-alias-brand-primary); }
.erw-lit-card input { margin: 2px 0 0; flex: 0 0 auto; }
.erw-lit-card-main { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 3px; }
.erw-lit-card-top { display: flex; align-items: center; gap: 5px; font-size: 11px; color: var(--dsw-alias-label-secondary); }
.erw-lit-cat { padding: 0 5px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 4px; }
.erw-lit-title { flex: 1; min-width: 0; font-size: 12px; font-weight: 600; color: var(--dsw-alias-label-primary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.erw-lit-text { font-size: 11px; line-height: 1.5; color: var(--dsw-alias-label-secondary); display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; }
.erw-lit-pre { display: flex; align-items: center; flex-wrap: wrap; gap: 3px; font-size: 10.5px; color: var(--dsw-alias-label-secondary); }
.erw-lit-evidence { font-size: 10px; color: var(--dsw-alias-label-secondary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.erw-lit-bullet { font-size: 11.5px; line-height: 1.5; }
.erw-lit-path { margin: 0; padding-left: 16px; font-size: 11.5px; line-height: 1.6; }
.erw-lit-actions { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; position: sticky; bottom: 0; padding: 6px 0 2px; background: var(--dsw-alias-bg-layer-1); }
.erw-lit-tabs { display: flex; gap: 4px; }
`;
    /** 记录视图：写日志/知识要点，按周汇总日志生成周报，导入文件为条目。 */
    function RecordView(props) {
      const {
        onBack, tab, setTab, journal, setJournal, projects, busy, message, onSave,
        aiBusy, aiMessage, onAiJournal, onAiWeekly,
        weekOffset, setWeekOffset, weekItems, weekLoading, weekMsg, weekDraft, setWeekDraft,
        onLoadWeek, onBuildWeekly, onSaveWeekly,
        importPath, setImportPath, importBusy, importMessage, onImport,
      } = props;
      const start = startOfWeek(weekOffset);
      const end = addDays(start, 6);
      const range = `${isoDate(start)} ~ ${isoDate(end)}`;
      const kindOptions = [
        ['journal', '日志'],
        ['note', '知识'],
        ['idea', '灵感'],
        ['experiment', '实验'],
        ['summary', '总结'],
      ];
      return h(
        'div',
        { className: 'erw-record' },
        h(
          'div',
          { className: 'erw-project-head' },
          h('button', {
            type: 'button',
            className: 'erw-icon-btn',
            onClick: onBack,
            title: '返回分析',
            'aria-label': '返回分析',
          }, '‹'),
          h('span', { className: 'erw-project-title' }, '写记录'),
          h('span', { className: 'erw-project-date' }, '日志 / 周报'),
        ),
        h(
          'div',
          { className: 'erw-subtabs' },
          h('button', { type: 'button', className: 'erw-chip', 'data-active': String(tab === 'journal'), onClick: () => setTab('journal') }, '日志'),
          h('button', { type: 'button', className: 'erw-chip', 'data-active': String(tab === 'weekly'), onClick: () => setTab('weekly') }, '周报'),
        ),
        tab === 'journal'
          ? h(
              'div',
              { className: 'erw-record-body' },
              h('div', { className: 'erw-field' },
                h('label', null, '日期'),
                h('input', { className: 'erw-search', type: 'date', value: journal.date, onChange: (event) => setJournal({ ...journal, date: event.target.value }) })),
              h('div', { className: 'erw-field' },
                h('label', null, '类型'),
                h('select', { className: 'erw-select', value: journal.kind, onChange: (event) => setJournal({ ...journal, kind: event.target.value }) },
                  kindOptions.map(([value, label]) => h('option', { key: value, value }, label)))),
              h('div', { className: 'erw-field' },
                h('label', null, '项目'),
                h('select', { className: 'erw-select', value: journal.project, onChange: (event) => setJournal({ ...journal, project: event.target.value }) },
                  h('option', { value: '' }, '不挂项目'),
                  projects.map((project) => h('option', { key: project.name, value: project.name }, project.name)))),
              h('div', { className: 'erw-field' },
                h('label', null, '标题'),
                h('input', { className: 'erw-search', value: journal.title, placeholder: `${journal.date} 工作记录`, onChange: (event) => setJournal({ ...journal, title: event.target.value }) })),
              h('div', { className: 'erw-field' },
                h('label', null, '正文（Markdown）'),
                h('textarea', { className: 'erw-textarea', rows: 8, value: journal.body, placeholder: '今天做了什么、阻塞、下一步…', onChange: (event) => setJournal({ ...journal, body: event.target.value }) })),
              h('div', { className: 'erw-row-actions' },
                h('button', { type: 'button', className: 'erw-chip', onClick: onSave, disabled: busy }, busy ? '写入中…' : '保存到工作台'),
                h('button', { type: 'button', className: 'erw-chip', onClick: onAiJournal, disabled: aiBusy }, aiBusy ? '模型中…' : 'AI 整理正文')),
              h('div', { className: 'erw-notice' }, '写几条要点后点「AI 整理正文」，模型会补成「今日进展 / 问题与阻塞 / 下一步」的结构，确认后再保存。'),
              aiMessage ? h('div', { className: aiMessage.ok ? 'erw-notice' : 'erw-error' }, aiMessage.text) : null,
              message ? h('div', { className: message.ok ? 'erw-notice' : 'erw-error' }, message.text) : null,
              h('div', { className: 'erw-field' },
                h('label', null, '导入文件为条目'),
                h('input', { className: 'erw-search', type: 'text', value: importPath, placeholder: '本地文件绝对路径', onChange: (event) => setImportPath(event.target.value) }),
                h('button', { type: 'button', className: 'erw-chip', onClick: onImport, disabled: importBusy }, importBusy ? '导入中…' : '导入')),
              importMessage ? h('div', { className: importMessage.ok ? 'erw-notice' : 'erw-error' }, importMessage.text) : null,
            )
          : h(
              'div',
              { className: 'erw-record-body' },
              h('div', { className: 'erw-row-actions' },
                h('button', { type: 'button', className: 'erw-chip', onClick: () => setWeekOffset(weekOffset - 1) }, '‹ 上一周'),
                h('span', { className: 'erw-notice' }, range),
                h('button', { type: 'button', className: 'erw-chip', onClick: () => setWeekOffset(weekOffset + 1) }, '下一周 ›')),
              h('div', { className: 'erw-row-actions' },
                h('button', { type: 'button', className: 'erw-chip', onClick: onLoadWeek, disabled: weekLoading }, weekLoading ? '读取中…' : '读取本周日志'),
                h('button', { type: 'button', className: 'erw-chip', onClick: onAiWeekly, disabled: aiBusy }, aiBusy ? '模型中…' : 'AI 生成周报'),
                h('button', { type: 'button', className: 'erw-chip', onClick: onBuildWeekly }, '本地拼接草稿'),
                h('button', { type: 'button', className: 'erw-chip', onClick: onSaveWeekly, disabled: weekLoading || !weekDraft.trim() }, '保存周报')),
              aiMessage ? h('div', { className: aiMessage.ok ? 'erw-notice' : 'erw-error' }, aiMessage.text) : null,
              weekMsg ? h('div', { className: weekMsg.ok ? 'erw-notice' : 'erw-error' }, weekMsg.text) : null,
              weekItems.length
                ? h('div', { className: 'erw-week-items' }, weekItems.map((item) => h(
                    'div',
                    { key: item.path, className: 'erw-week-item' },
                    h('div', { className: 'erw-week-head' },
                      h('span', { className: 'erw-item-date' }, formatTime(item.updated)),
                      h('span', { className: 'erw-week-title' }, item.title)),
                    item.excerpt ? h('div', { className: 'erw-week-excerpt' }, item.excerpt) : null,
                  )))
                : null,
              h('textarea', { className: 'erw-textarea', rows: 10, value: weekDraft, placeholder: '点「生成草稿」后在此编辑周报…', onChange: (event) => setWeekDraft(event.target.value) }),
            ),
      );
    }

    /** 设置视图：把工作区路径与文献拆解模型写入插件配置，或仅切换当前面板。 */
    function SettingsView(props) {
      const {
        value, onChange, roots, busy, message, onSave, onUseOnce, onCancel, onRestart,
        modelDraft, onModelChange, catalog,
      } = props;
      const providers = catalog?.providers ?? [];
      const current = catalog?.current;
      const currentLabel = current ? `${current.provider}/${current.model}` : '未知';
      return h(
        'div',
        {
          className: 'erw-settings',
        },
        h('div', { className: 'erw-section' }, '工作区路径'),
        h('input', {
          className: 'erw-search',
          type: 'text',
          value,
          onChange: (event) => onChange(event.target.value),
          placeholder: '例如 D:/Project/engineering-research-workbench',
          'aria-label': '工作区路径',
        }),
        roots.length
          ? h('div', { className: 'erw-chips' }, roots.map((item) => h('button', {
              key: item.path,
              type: 'button',
              className: 'erw-chip',
              title: item.path,
              onClick: () => onChange(item.path),
            }, item.name)))
          : null,
        h('div', { className: 'erw-section' }, '文献拆解模型'),
        h(
          'select',
          {
            className: 'erw-select',
            value: modelDraft,
            'aria-label': '文献拆解模型',
            onChange: (event) => onModelChange(event.target.value),
          },
          h('option', { value: '' }, `跟随当前会话模型（${currentLabel}）`),
          providers.map((provider) => h(
            'optgroup',
            { key: provider.id, label: provider.name },
            (provider.models ?? []).map((model) => h(
              'option',
              { key: `${provider.id}/${model.id}`, value: `${provider.id}/${model.id}` },
              model.name,
            )),
          )),
        ),
        h(
          'div',
          { className: 'erw-notice' },
          catalog?.error
            ? `模型目录读取失败：${catalog.error}（仍可手动在 profile 里填 literatureModel）`
            : '留空时「AI 拆解」与对话用同一个模型；选了具体模型后只有文献拆解用它，日志整理与周报仍走默认模型。',
        ),
        h(
          'div',
          { className: 'erw-row-actions' },
          h('button', { type: 'button', className: 'erw-chip', onClick: onSave, disabled: busy }, busy ? '保存中…' : '保存到插件配置'),
          h('button', { type: 'button', className: 'erw-chip', onClick: onUseOnce }, '仅本次使用'),
          h('button', { type: 'button', className: 'erw-chip', onClick: onCancel }, '返回'),
          h('button', { type: 'button', className: 'erw-chip', onClick: onRestart, disabled: busy, title: '重新加载插件代码（改了 Host 侧代码后用它）' }, '重启插件'),
        ),
        message ? h('div', { className: message.ok ? 'erw-notice' : 'erw-error' }, message.text) : null,
        h(
          'div',
          { className: 'erw-notice' },
          '「保存到插件配置」会写入 profile 并重启插件；之后 /summary、项目清单与默认根都使用该路径。MCP 连接的工作台服务端需在 profile 的 mcp-client 配置中对应。',
        ),
      );
    }

    /** 树的一行：目录可展开，文件可选中并打开预览。 */
    function TreeRow(props) {
      const { node, depth, open, selected, filtering, onToggle } = props;
      const isDir = node.type === 'dir';
      return h(
        'button',
        {
          type: 'button',
          className: 'erw-row',
          'data-dir': String(isDir),
          'data-selected': String(selected),
          'data-filtering': String(Boolean(filtering)),
          role: 'treeitem',
          'aria-level': depth + 1,
          'aria-selected': String(selected),
          'aria-expanded': isDir ? open : undefined,
          title: node.path || node.name,
          onClick: () => onToggle(node),
          style: { paddingLeft: 6 + depth * 13 },
        },
        h('span', { className: 'erw-caret' }, isDir && !filtering ? (open ? '▾' : '▸') : ''),
        h('span', { className: 'erw-name', title: node.title ? `${node.title}\n${node.name}` : node.path || node.name }, node.title || node.name),
        !isDir && node.size != null ? h('span', { className: 'erw-meta' }, formatSize(node.size)) : null,
        node.truncated ? h('span', { className: 'erw-meta' }, '…') : null,
      );
    }

    /** 把后端/网络的原始错误收敛成用户能看懂的一句话。 */
    function friendlyError(error) {
      const text = String(error instanceof Error ? error.message : error ?? '').trim();
      if (!text) return '请求失败';
      if (/ENOENT|不存在/.test(text)) return '文件或目录不存在（可能已移动或删除）';
      if (/EACCES|EPERM|权限/.test(text)) return '没有读取权限';
      if (/路径越界/.test(text)) return '路径不在工作区内';
      if (/413|过大/.test(text)) return '文件过大，无法预览';
      if (/abort|timeout|超时/i.test(text)) return '请求超时，请稍后重试';
      return text;
    }

    /** 记住用户选择的工作区根（浏览器本地）。 */
    function readSavedRoot() {
      try {
        return window.localStorage.getItem('erw.root') || '';
      } catch {
        return '';
      }
    }

    function saveRoot(value) {
      try {
        window.localStorage.setItem('erw.root', String(value ?? ''));
      } catch {
        // 隐私模式或存储不可用时忽略。
      }
    }

    function isImagePath(value) {
      return /\.(png|jpe?g|gif|webp|svg|bmp|ico)$/i.test(String(value ?? ''));
    }

    function formatSize(value) {
      if (typeof value !== 'number' || !Number.isFinite(value)) return '';
      if (value < 1024) return `${value} B`;
      if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
      return `${(value / 1024 / 1024).toFixed(1)} MB`;
    }

    function formatTime(value) {
      if (typeof value !== 'string' || value.length < 10) return '';
      return value.slice(0, 10);
    }

    /** 本周（或偏移 N 周）的周一零点。 */
    function startOfWeek(offset = 0) {
      const date = new Date();
      const day = date.getDay() || 7;
      date.setHours(0, 0, 0, 0);
      date.setDate(date.getDate() - (day - 1) + offset * 7);
      return date;
    }

    function isoDate(date) {
      const year = date.getFullYear();
      const month = String(date.getMonth() + 1).padStart(2, '0');
      const day = String(date.getDate()).padStart(2, '0');
      return `${year}-${month}-${day}`;
    }

    function addDays(date, days) {
      const next = new Date(date);
      next.setDate(next.getDate() + days);
      return next;
    }

    function IconRefresh(props) {
      const size = props?.size ?? 14;
      return h(
        'svg',
        { viewBox: '0 0 24 24', width: size, height: size, fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true },
        h('path', { d: 'M21 12a9 9 0 1 1-2.64-6.36' }),
        h('path', { d: 'M21 3v6h-6' }),
      );
    }

    function IconList(props) {
      const size = props?.size ?? 14;
      return h(
        'svg',
        { viewBox: '0 0 24 24', width: size, height: size, fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true },
        h('path', { d: 'M8 6h13M8 12h13M8 18h13' }),
        h('path', { d: 'M3 6h.01M3 12h.01M3 18h.01' }),
      );
    }

    function IconCopy(props) {
      const size = props?.size ?? 14;
      return h(
        'svg',
        { viewBox: '0 0 24 24', width: size, height: size, fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true },
        h('rect', { x: 9, y: 9, width: 12, height: 12, rx: 2 }),
        h('path', { d: 'M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1' }),
      );
    }

    function IconSettings(props) {
      const size = props?.size ?? 14;
      return h(
        'svg',
        { viewBox: '0 0 24 24', width: size, height: size, fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true },
        h('circle', { cx: 12, cy: 12, r: 3 }),
        h('path', { d: 'M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.01a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.01a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z' }),
      );
    }
    function IconPen(props) {
      const size = props?.size ?? 14;
      return h(
        'svg',
        { viewBox: '0 0 24 24', width: size, height: size, fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true },
        h('path', { d: 'M12 20h9' }),
        h('path', { d: 'M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z' }),
      );
    }

    /* ------------------------------------------------------------------ 面板 */

    function ErwPanel() {
      const [items, setItems] = useState([]);
      const [total, setTotal] = useState(0);
      const [projects, setProjects] = useState([]);
      const [loading, setLoading] = useState(false);
      const [error, setError] = useState('');
      const [query, setQuery] = useState('');
      const [kind, setKind] = useState('');
      const [project, setProject] = useState('');
      const [detail, setDetail] = useState(null);
      const [mode, setMode] = useState('list');
      const [form, setForm] = useState({ kind: 'note', name: '', category: '方法', project: '', body: '' });
      const [notice, setNotice] = useState('');
      const [appendText, setAppendText] = useState('');

      const load = useCallback(async () => {
        setLoading(true);
        setError('');
        try {
          const params = new URLSearchParams();
          if (query.trim()) params.set('query', query.trim());
          if (kind) params.set('kind', kind);
          if (project) params.set('project', project);
          params.set('limit', '60');
          const data = await api(`/entries?${params.toString()}`);
          setItems(Array.isArray(data.items) ? data.items : []);
          setTotal(Number(data.total ?? 0));
        } catch (err) {
          setError(err instanceof Error ? err.message : String(err));
        } finally {
          setLoading(false);
        }
      }, [query, kind, project]);

      useEffect(() => {
        load();
      }, [load]);

      useEffect(() => {
        api('/projects')
          .then((data) => setProjects(Array.isArray(data.projects) ? data.projects : []))
          .catch(() => setProjects([]));
      }, []);

      const openDetail = useCallback(async (id) => {
        setDetail({ loading: true, entry: null, error: '' });
        try {
          const data = await api(`/entry?id=${encodeURIComponent(id)}`);
          setDetail({ loading: false, entry: data.entry ?? null, error: '' });
        } catch (err) {
          setDetail({ loading: false, entry: null, error: err instanceof Error ? err.message : String(err) });
        }
      }, []);

      const copy = useCallback(async (text, label) => {
        try {
          await navigator.clipboard.writeText(text);
          setNotice(`${label}已复制`);
        } catch {
          setNotice('复制失败，请手动选择');
        }
        window.setTimeout(() => setNotice(''), 2200);
      }, []);

      const submitNew = useCallback(async () => {
        setNotice('');
        try {
          const payload = {
            kind: form.kind,
            name: form.name.trim(),
            category: form.kind === 'note' ? form.category : '',
            project: form.project,
            body: form.body,
          };
          if (!payload.name && !form.body.trim()) {
            setNotice('至少填写名称');
            return;
          }
          const data = await api('/capture', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(payload),
          });
          if (!data.written) {
            setNotice(data.error || data.hint || '未写入');
            return;
          }
          setNotice(`已写入：${data.title || data.id}`);
          setMode('list');
          setForm({ kind: 'note', name: '', category: '方法', project: '', body: '' });
          await load();
        } catch (err) {
          setNotice(err instanceof Error ? err.message : String(err));
        }
      }, [form, load]);

      const submitAppend = useCallback(async () => {
        if (!detail?.entry?.id || !appendText.trim()) return;
        setNotice('');
        try {
          const data = await api('/append', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              kind: detail.entry.kind,
              doc_id: detail.entry.id,
              body: appendText.trim(),
            }),
          });
          if (!data.written) {
            setNotice(data.error || '追加失败');
            return;
          }
          setAppendText('');
          setNotice('已追加');
          await openDetail(detail.entry.id);
        } catch (err) {
          setNotice(err instanceof Error ? err.message : String(err));
        }
      }, [detail, appendText, openDetail]);

      /* ---------------------------------------------------------------- 渲染 */

      if (detail) {
        return h(DetailView, {
          detail,
          notice,
          appendText,
          setAppendText,
          onSubmitAppend: submitAppend,
          onCopy: copy,
          onBack: () => setDetail(null),
        });
      }

      if (mode === 'new') {
        return h(NewForm, { form, setForm, projects, notice, onSubmit: submitNew, onCancel: () => setMode('list') });
      }

      return h(
        'div',
        { style: { display: 'flex', flexDirection: 'column', gap: 10, height: '100%', boxSizing: 'border-box', padding: '14px 14px 18px', color: T.text } },
        h(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: 8 } },
          h('strong', { style: { fontSize: 14 } }, '科研条目'),
          h('span', { style: { fontSize: 12, color: T.dim } }, `${total} 条`),
          h('span', { style: { flex: 1 } }),
          h(
            'button',
            { type: 'button', onClick: () => setMode('new'), style: buttonStyle(true) },
            '新建',
          ),
          h(
            'button',
            { type: 'button', onClick: load, style: buttonStyle(false), title: '刷新' },
            loading ? '…' : '刷新',
          ),
        ),
        h(
          'div',
          { style: { display: 'flex', gap: 6, flexWrap: 'wrap' } },
          h('input', {
            value: query,
            onChange: (event) => setQuery(event.target.value),
            onKeyDown: (event) => {
              if (event.key === 'Enter') load();
            },
            placeholder: '搜索标题 / 正文…',
            style: { ...inputStyle, flex: '1 1 140px', minWidth: 120 },
          }),
          h(
            'select',
            { value: kind, onChange: (event) => setKind(event.target.value), style: selectStyle },
            h('option', { value: '' }, '全部类型'),
            KIND_ORDER.map((value) => h('option', { key: value, value }, kindLabel(value))),
          ),
          h(
            'select',
            { value: project, onChange: (event) => setProject(event.target.value), style: selectStyle },
            h('option', { value: '' }, '全部项目'),
            projects.map((value) => h('option', { key: value, value }, value)),
          ),
        ),
        error
          ? h('div', { style: { color: '#e5484d', fontSize: 12 } }, `加载失败：${error}`)
          : null,
        notice
          ? h('div', { style: { color: T.dim, fontSize: 12 } }, notice)
          : null,
        h(
          'div',
          { style: { flex: 1, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 8, paddingRight: 2 } },
          items.length === 0
            ? h('div', { style: { color: T.dim, fontSize: 12, padding: '18px 0' } }, loading ? '加载中…' : '没有匹配的条目')
            : items.map((item) => h(EntryCard, { key: item.id, item, onOpen: openDetail, onCopy: copy })),
        ),
      );
    }

    /* -------------------------------------------------------------- 子组件 */

    function EntryCard(props) {
      const { item, onOpen, onCopy } = props;
      const marks = Array.isArray(item.kind_marks) ? item.kind_marks : [];
      return h(
        'div',
        {
          onClick: () => onOpen(item.id),
          style: {
            border: T.border,
            borderRadius: T.radius,
            padding: '10px 12px',
            cursor: 'pointer',
            background: T.bg,
            display: 'flex',
            flexDirection: 'column',
            gap: 5,
          },
        },
        h(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: 6 } },
          h(Badge, { text: kindLabel(item.kind), tone: 'kind' }),
          marks.slice(0, 2).map((mark) => h(Badge, { key: mark, text: mark, tone: 'mark' })),
          h('span', { style: { flex: 1 } }),
          h('span', { style: { fontSize: 11, color: T.dim } }, shortDate(item.updated)),
        ),
        h('div', { style: { fontSize: 13, fontWeight: 600, lineHeight: 1.35 } }, item.title || item.id),
        h(
          'div',
          { style: { fontSize: 11, color: T.dim, display: 'flex', gap: 8, flexWrap: 'wrap' } },
          item.project ? h('span', null, item.project) : null,
          item.status ? h('span', null, item.status) : null,
        ),
        item.excerpt
          ? h(
              'div',
              {
                style: {
                  fontSize: 11.5,
                  color: T.dim,
                  lineHeight: 1.45,
                  display: '-webkit-box',
                  WebkitLineClamp: 2,
                  WebkitBoxOrient: 'vertical',
                  overflow: 'hidden',
                },
              },
              item.excerpt,
            )
          : null,
        h(
          'div',
          { style: { display: 'flex', gap: 6 } },
          h(
            'button',
            {
              type: 'button',
              onClick: (event) => {
                event.stopPropagation();
                onCopy(item.id, '条目 id ');
              },
              style: buttonStyle(false),
            },
            '复制 id',
          ),
          h(
            'button',
            {
              type: 'button',
              onClick: (event) => {
                event.stopPropagation();
                onOpen(item.id);
              },
              style: buttonStyle(false),
            },
            '打开',
          ),
        ),
      );
    }

    function DetailView(props) {
      const { detail, notice, appendText, setAppendText, onSubmitAppend, onCopy, onBack } = props;
      const entry = detail.entry;
      const body = typeof entry?.body === 'string' ? entry.body : '';
      return h(
        'div',
        { style: { display: 'flex', flexDirection: 'column', gap: 10, height: '100%', boxSizing: 'border-box', padding: '14px 14px 18px', color: T.text } },
        h(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: 8 } },
          h('button', { type: 'button', onClick: onBack, style: buttonStyle(false) }, '‹ 返回'),
          h('span', { style: { flex: 1 } }),
          entry
            ? h('button', { type: 'button', onClick: () => onCopy(entry.id, '条目 id '), style: buttonStyle(false) }, '复制 id')
            : null,
          entry
            ? h('button', { type: 'button', onClick: () => onCopy(body, '正文'), style: buttonStyle(false) }, '复制正文')
            : null,
        ),
        detail.loading
          ? h('div', { style: { color: T.dim, fontSize: 12 } }, '加载中…')
          : detail.error
            ? h('div', { style: { color: '#e5484d', fontSize: 12 } }, `加载失败：${detail.error}`)
            : h(
                'div',
                { style: { flex: 1, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 8 } },
                h('div', { style: { display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' } },
                  h(Badge, { text: kindLabel(entry?.kind), tone: 'kind' }),
                  entry?.status ? h(Badge, { text: entry.status, tone: 'mark' }) : null,
                  h('span', { style: { flex: 1 } }),
                  h('span', { style: { fontSize: 11, color: T.dim } }, shortDate(entry?.updated)),
                ),
                h('div', { style: { fontSize: 14, fontWeight: 700, lineHeight: 1.4 } }, entry?.title || entry?.id),
                h('div', { style: { fontSize: 11, color: T.dim } },
                  [entry?.project, Array.isArray(entry?.tags) ? entry.tags.join(' · ') : ''].filter(Boolean).join('  |  ')),
                h(
                  'pre',
                  {
                    style: {
                      margin: 0,
                      padding: '10px 12px',
                      border: T.border,
                      borderRadius: T.radius,
                      background: T.bg,
                      whiteSpace: 'pre-wrap',
                      wordBreak: 'break-word',
                      fontSize: 12,
                      lineHeight: 1.6,
                      fontFamily: 'inherit',
                      maxHeight: '46vh',
                      overflowY: 'auto',
                    },
                  },
                  body || '（正文为空）',
                ),
                h('textarea', {
                  value: appendText,
                  onChange: (event) => setAppendText(event.target.value),
                  placeholder: '追加一段到这条目（Markdown），写入后立即生效…',
                  rows: 3,
                  style: { ...inputStyle, resize: 'vertical', width: '100%' },
                }),
                h(
                  'div',
                  { style: { display: 'flex', gap: 6, alignItems: 'center' } },
                  h('button', { type: 'button', onClick: onSubmitAppend, style: buttonStyle(true) }, '追加到本条'),
                  notice ? h('span', { style: { fontSize: 12, color: T.dim } }, notice) : null,
                ),
              ),
      );
    }

    function NewForm(props) {
      const { form, setForm, projects, notice, onSubmit, onCancel } = props;
      const patch = (key) => (event) => setForm({ ...form, [key]: event.target.value });
      return h(
        'div',
        { style: { display: 'flex', flexDirection: 'column', gap: 9, height: '100%', boxSizing: 'border-box', padding: '14px 14px 18px', color: T.text } },
        h('div', { style: { display: 'flex', alignItems: 'center', gap: 8 } },
          h('button', { type: 'button', onClick: onCancel, style: buttonStyle(false) }, '‹ 返回'),
          h('strong', { style: { fontSize: 13 } }, '新建条目'),
        ),
        h('div', { style: { display: 'flex', gap: 6 } },
          h('select', { value: form.kind, onChange: patch('kind'), style: { ...selectStyle, flex: 1 } },
            KIND_ORDER.map((value) => h('option', { key: value, value }, kindLabel(value)))),
          form.kind === 'note'
            ? h('select', { value: form.category, onChange: patch('category'), style: { ...selectStyle, flex: 1 } },
                CATEGORIES.map((value) => h('option', { key: value, value }, value)))
            : null,
        ),
        h('input', { value: form.name, onChange: patch('name'), placeholder: '名称（不含前缀；note 会拼成 知识-方法-…）', style: inputStyle }),
        h('select', { value: form.project, onChange: patch('project'), style: selectStyle },
          h('option', { value: '' }, '不挂项目'),
          projects.map((value) => h('option', { key: value, value }, value)),
        ),
        h('textarea', {
          value: form.body,
          onChange: patch('body'),
          placeholder: '正文（Markdown，可留空后补）',
          rows: 8,
          style: { ...inputStyle, resize: 'vertical', flex: 1, minHeight: 120, fontFamily: 'inherit' },
        }),
        h('div', { style: { display: 'flex', gap: 6, alignItems: 'center' } },
          h('button', { type: 'button', onClick: onSubmit, style: buttonStyle(true) }, '写入工作台'),
          notice ? h('span', { style: { fontSize: 12, color: T.dim, wordBreak: 'break-all' } }, notice) : null,
        ),
      );
    }

    function Badge(props) {
      const tone = props.tone === 'kind'
        ? { color: T.accent, borderColor: T.accent, background: 'transparent' }
        : {};
      return h(
        'span',
        {
          style: {
            fontSize: 10.5,
            lineHeight: '16px',
            padding: '0 6px',
            borderRadius: 999,
            border: T.border,
            color: T.dim,
            whiteSpace: 'nowrap',
            ...tone,
          },
        },
        props.text,
      );
    }

    function buttonStyle(primary) {
      return {
        fontSize: 11.5,
        lineHeight: '20px',
        padding: '2px 9px',
        borderRadius: 7,
        cursor: 'pointer',
        // 主按钮用品牌色描边 + 正文色，避免依赖不存在的 on-color token 与低对比实心底。
        border: primary ? `1px solid ${T.accent}` : T.border,
        background: 'transparent',
        color: primary ? T.accent : T.text,
        fontWeight: primary ? 600 : 400,
        fontFamily: 'inherit',
      };
    }

    const inputStyle = {
      fontSize: 12,
      padding: '5px 8px',
      borderRadius: 8,
      border: T.border,
      background: 'transparent',
      color: T.text,
      fontFamily: 'inherit',
      outline: 'none',
    };

    const selectStyle = {
      ...inputStyle,
      maxWidth: '100%',
    };

    /* ------------------------------------------------------------ 注册 */

    function PanelIcon(props) {
      const size = Number(props?.size) || 18;
      return h(
        'svg',
        {
          viewBox: '0 0 24 24',
          width: size,
          height: size,
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.6,
          strokeLinejoin: 'round',
          'aria-hidden': true,
        },
        h('path', { d: 'M5 4.5A1.5 1.5 0 0 1 6.5 3H11v18H6.5A1.5 1.5 0 0 1 5 19.5z' }),
        h('path', { d: 'M19 4.5A1.5 1.5 0 0 0 17.5 3H13v18h4.5a1.5 1.5 0 0 0 1.5-1.5z' }),
        h('path', { d: 'M8 8h1.2M14.8 8H16M8 12h1.2M14.8 12H16' }),
      );
    }

    return {
      inject: ['slots', 'layout', 'sidebarRightTabs'],
      apply(ctx) {
        clientCtx = ctx;

        /* 左侧面板列表「科研条目」→ 主面板（原有功能不变）。 */
        ctx.slots.inject('sidebar.panellist', () =>
          ctx.slots.register(
            { name: 'sidebar.panellist', id: PANEL_ID, order: 60, label: () => '科研条目' },
            PanelIcon,
          ),
        );
        ctx.slots.inject('main', () =>
          ctx.slots.register({ name: 'main', key: PANEL_ID }, ErwPanel),
        );

        /* 右侧栏 tab 类型：guide 卡让右侧「指南」页列出入口。 */
        ctx.effect(() => ctx.sidebarRightTabs.register({
          id: RIGHT_ID,
          kind: RIGHT_KIND,
          priority: 'extension',
          title: () => '科研工作台',
          guide: [{
            id: 'overview',
            order: 20,
            title: () => '科研工作台',
            description: () => '概览统计、文件树与文件预览',
            icon: PanelIcon,
          }],
        }), 'erw: right sidebar workspace tree type');

        /* 右侧栏正文；chip 标题沿用 definition.title，无需再注册 title 槽。 */
        ctx.slots.inject('sidebar.right.pane.tab', () =>
          ctx.slots.register({ name: 'sidebar.right.pane.tab', key: RIGHT_ID }, WorkspacePanel),
        );
      },
    };
  },
});
