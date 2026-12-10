/**
 * dsh-erw-bridge · 客户端面板
 *
 * 两个入口：
 * 1. 左侧面板列表「科研工作台」→ 主面板：搜索 / 筛选 / 卡片 / 正文 / 新建。
 * 2. 右侧栏 tab「科研工作台」→ 概览统计 + Workspace 文件树 + 文本/图片预览：
 *    目录懒加载展开，文件点选后直接在面板内预览；入口是右侧栏「指南」里的卡片。
 * 数据全部走 Host 的同源 HTTP 接口（/dsh-erw-bridge/api/v1/*），
 * 由 Host 侧转成工作台 MCP 调用，客户端不直接碰工作台。
 */
window.__ModuleLoader__.load({
  id: 'dsh-erw-bridge',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const { Fragment, useCallback, useEffect, useRef, useState } = React;

    const API = '/dsh-erw-bridge/api/v1';
    /** 客户端版本：改 client.js 后必须重启 DSH（刷新页面不会重读文件），这里用于确认是否加载了新代码。 */
    const CLIENT_VERSION = '0.53.0';
    const PANEL_ID = 'erw-knowledge';
    /** 侧栏悬浮卡点击后希望主面板打开的视图（面板挂载时消费一次）。 */
    let pendingView = '';
    /** 右侧栏 tab 类型：kind 决定 openTab 的目标，id 决定 body 的注册键。 */
    const RIGHT_KIND = 'erw-overview';
    const RIGHT_ID = 'dsh-erw-bridge';
    /** 原文件预览上限，与 Host /raw 保持一致。 */
    const RAW_LIMIT = 12 * 1024 * 1024;
    /** apply 时的客户端上下文，供面板内按钮调用 layout。 */
    let clientCtx = null;
    /** 当前可见面板的提示函数：右侧栏与左侧面板共用同一套「插入对话」逻辑。 */
    let notifyUser = null;
    /**
     * 会话作用域的输入桥：`conversation.input.dock` 是 session scope 插槽，
     * 它的 props（InputZone）带 session，由它把当前会话 id 交给 root 作用域的面板。
     */
    let composerBridge = null;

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
    /**
     * 「@」引用按钮的内联样式。
     * 卡片可能渲染在不同样式表作用域下（主面板 WORK_CSS / 右侧栏 DASH_CSS），
     * 那份样式一旦没注入就会退化成浏览器原生按钮，所以这里内联兜底；
     * hover 高亮仍由 UI_CSS 的 .erw-at-btn:hover 负责。
     */
    const AT_BTN_STYLE = {
      flex: '0 0 auto',
      font: 'inherit',
      fontSize: 10,
      lineHeight: '14px',
      padding: '1px 7px',
      borderRadius: 999,
      border: '1px solid var(--dsw-alias-border-l2, rgba(127,127,127,.32))',
      background: 'transparent',
      color: 'var(--dsw-alias-label-secondary, rgba(127,127,127,.9))',
      cursor: 'pointer',
      opacity: 0.7,
      fontFamily: 'inherit',
    };
    const KIND_ORDER = ['note', 'experiment', 'journal', 'summary', 'idea', 'literature', 'milestone'];
    const CATEGORIES = ['方法', '原理', '模型', '架构', '数据集'];

    /** 「@」按钮的悬停态：由组件状态驱动，避免被内联样式挡住。 */
    const AT_BTN_HOVER = {
      background: 'var(--dsw-alias-bg-layer-2, rgba(127,127,127,.16))',
      color: 'var(--dsw-alias-brand-primary, #3b82f6)',
      border: '1px solid var(--dsw-alias-brand-primary, #3b82f6)',
      opacity: 1,
    };

    /**
     * 卡片行内的「@」引用按钮。
     * 基础样式是内联的（不依赖样式表注入），悬停反馈用组件状态切换内联样式——
     * 内联样式会盖掉 CSS 的 :hover，所以反馈不能交给样式表。
     */
    function AtButton(props) {
      const [hover, setHover] = useState(false);
      const { entry, onQuote } = props;
      return h('button', {
        type: 'button',
        className: 'erw-at-btn',
        style: hover ? { ...AT_BTN_STYLE, ...AT_BTN_HOVER } : AT_BTN_STYLE,
        title: '插入引用到对话（与文件树的 @文件 相同）',
        'aria-label': '插入引用到对话',
        onMouseEnter: () => setHover(true),
        onMouseLeave: () => setHover(false),
        onFocus: () => setHover(true),
        onBlur: () => setHover(false),
        onClick: (event) => {
          event.stopPropagation();
          if (onQuote) onQuote(entry);
          else quoteEntryToChat(entry);
        },
      }, '@');
    }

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


    /* ---------------------------------------------------------- 设计系统 */
    /* 控件 token 与统一形状：改这里就能全局生效，见 docs/Design.md */
    const UI_CSS = `
.erw-panel, .erw-work, .erw-picker {
  --erw-accent: #3b82f6;
  --erw-accent-hover: #2f6fe0;
  --erw-accent-soft: rgba(59, 130, 246, .12);
  --erw-radius-sm: 6px;
  --erw-radius-md: 8px;
  --erw-radius-lg: 10px;
  --erw-radius-pill: 999px;
  --erw-ctl-height: 28px;
  --erw-ctl-height-sm: 28px;
  --erw-border: var(--dsw-alias-border-l2, rgba(127, 127, 127, .24));
  --erw-surface: rgba(127, 127, 127, .10);
  --erw-surface-hover: rgba(127, 127, 127, .18);
}
/* 按钮：默认浅底无边框；data-primary 实心品牌色 */
.erw-work-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: var(--erw-ctl-height-sm);
  box-sizing: border-box;
  padding: 0 10px;
  border: 1px solid transparent;
  border-radius: var(--erw-radius-sm);
  background: var(--erw-surface);
  color: var(--dsw-alias-label-primary);
  font-family: inherit;
  font-size: 11.5px;
  line-height: 1;
  white-space: nowrap;
  cursor: pointer;
  transition: background .12s ease, color .12s ease;
}
.erw-work-btn:hover:not(:disabled) { background: var(--erw-surface-hover); }
.erw-work-btn[data-primary="true"] { background: var(--erw-accent); color: #fff; font-weight: 500; }
.erw-work-btn[data-primary="true"]:hover:not(:disabled) { background: var(--erw-accent-hover); }
.erw-work-btn:disabled { opacity: .45; cursor: default; }
/* 输入框与下拉：同高、同圆角、同边框 */
input.erw-work-input, select.erw-work-select, input.erw-search, select.erw-select, input.erw-ctl-input {
  height: var(--erw-ctl-height);
  box-sizing: border-box;
  padding: 0 9px;
  border: 1px solid var(--erw-border);
  border-radius: var(--erw-radius-md);
  background-color: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary);
  font-family: inherit;
  font-size: 12px;
  outline: none;
}
textarea.erw-work-input, textarea.erw-textarea {
  box-sizing: border-box;
  padding: 6px 9px;
  border: 1px solid var(--erw-border);
  border-radius: var(--erw-radius-md);
  background-color: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary);
  font-family: inherit;
  font-size: 12px;
  line-height: 1.6;
  outline: none;
  resize: vertical;
}
input.erw-work-input:focus, select.erw-work-select:focus, input.erw-search:focus,
select.erw-select:focus, textarea.erw-work-input:focus, textarea.erw-textarea:focus {
  border-color: var(--erw-accent);
}
/* 图标按钮：无边框、方角小圆角 */
.erw-icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: var(--erw-ctl-height-sm);
  height: var(--erw-ctl-height-sm);
  box-sizing: border-box;
  padding: 0;
  border: 1px solid transparent;
  border-radius: var(--erw-radius-sm);
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  cursor: pointer;
}
.erw-icon-btn:hover:not(:disabled) { background: var(--erw-surface-hover); color: var(--dsw-alias-label-primary); }
.erw-icon-btn:disabled { opacity: .45; cursor: default; }
/* 胶囊筛选/标签 */
.erw-chip, .erw-work-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: var(--erw-ctl-height-sm);
  box-sizing: border-box;
  padding: 0 10px;
  border: 1px solid transparent;
  border-radius: var(--erw-radius-pill);
  background: var(--erw-surface);
  color: var(--dsw-alias-label-secondary);
  font-family: inherit;
  font-size: 11px;
  line-height: 1;
  white-space: nowrap;
  cursor: pointer;
  transition: background .12s ease, color .12s ease, border-color .12s ease;
}
.erw-chip:hover:not(:disabled), .erw-work-chip:hover:not(:disabled) { background: var(--erw-surface-hover); color: var(--dsw-alias-label-primary); }
.erw-chip[data-active="true"], .erw-work-chip[data-active="true"] { background: var(--erw-accent); border-color: var(--erw-accent); color: #fff; font-weight: 500; }
.erw-chip[data-active="true"]:hover, .erw-work-chip[data-active="true"]:hover { background: var(--erw-accent-hover); border-color: var(--erw-accent-hover); }
.erw-chip-active, .erw-chip-active:hover { color: var(--erw-accent); background: var(--erw-accent-soft); border-color: rgba(59, 130, 246, .35); }
.erw-chip:disabled, .erw-work-chip:disabled { opacity: .45; cursor: default; }
/* 删除/关闭：小方钮，hover 变红 */
.erw-dir-del {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  padding: 0;
  border: none;
  border-radius: var(--erw-radius-sm);
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font-size: 13px;
  line-height: 1;
  cursor: pointer;
}
.erw-dir-del:hover:not(:disabled) { background: rgba(229, 72, 77, .14); color: var(--dsw-alias-state-error-primary, #e5484d); }
/* 侧边导航项 */
.erw-rail-item {
  height: 30px;
  box-sizing: border-box;
  padding: 0 8px;
  border: none;
  border-left: 2px solid transparent;
  border-radius: 0 var(--erw-radius-sm) var(--erw-radius-sm) 0;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font-family: inherit;
  font-size: 11.5px;
  text-align: left;
  white-space: nowrap;
  cursor: pointer;
}
.erw-rail-item:hover { background: var(--erw-surface); color: var(--dsw-alias-label-primary); }
.erw-rail-item[data-active="true"] { border-left-color: var(--erw-accent); background: var(--erw-surface); color: var(--dsw-alias-label-primary); font-weight: 600; }
/* 卡片与列表项统一圆角 */
.erw-panel-card, .erw-work-project, .erw-work-card, .erw-entry, .erw-pcard, .erw-dir-editor, .erw-lit-card, .erw-layer {
  border-radius: var(--erw-radius-lg);
}

/* 条目行内的引用按钮：与 .erw-pill 同规格的胶囊，默认淡显，悬停转品牌色 */
.erw-at-btn {
  flex: 0 0 auto;
  font: inherit;
  font-size: 10px;
  line-height: 14px;
  padding: 1px 7px;
  border-radius: 999px;
  border: 1px solid var(--dsw-alias-border-l2);
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  cursor: pointer;
  opacity: .7;
  transition: opacity .12s, color .12s, border-color .12s, background .12s;
}
.erw-work-card:hover .erw-at-btn,
.erw-entry:hover .erw-at-btn { opacity: 1; color: var(--dsw-alias-brand-primary); border-color: var(--dsw-alias-brand-primary); }
.erw-at-btn:hover { background: var(--dsw-alias-bg-layer-2, rgba(127,127,127,.16)); color: var(--dsw-alias-brand-primary); border-color: var(--dsw-alias-brand-primary); opacity: 1; }

/* 跨面板共享控件：新建/详情表单两侧都用（NewForm 在主面板与右侧栏复用） */
.erw-work-spacer { flex: 1; }
.erw-work-btn { font-size: 11.5px; line-height: 20px; padding: 2px 9px; border-radius: 7px; cursor: pointer; border: 1px solid var(--dsw-alias-border-l2); background: transparent; color: var(--dsw-alias-label-primary); font-family: inherit; }
.erw-work-btn[data-primary="true"] { border-color: var(--dsw-alias-brand-primary); color: var(--dsw-alias-brand-primary); font-weight: 600; }
.erw-work-btn:disabled { opacity: .5; cursor: default; }
.erw-work-filters { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.erw-work-input { font-size: 12px; padding: 5px 9px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 8px; background: transparent; color: var(--dsw-alias-label-primary); outline: none; font-family: inherit; }
.erw-work-input:focus { border-color: var(--dsw-alias-brand-primary); }
.erw-work-select { font-size: 12px; padding: 5px 8px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 8px; background-color: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary); outline: none; font-family: inherit; background-image: url("data:image/svg+xml;charset=utf-8,%3Csvg xmlns='http://www.w3.org/2000/svg' width='10' height='6' viewBox='0 0 10 6'%3E%3Cpath fill='%239a9a9a' d='M0 0h10L5 6z'/%3E%3C/svg%3E"); background-repeat: no-repeat; background-position: right 9px center; appearance: none; -webkit-appearance: none; padding-right: 26px; }
.erw-work-detail { min-height: 0; display: flex; flex-direction: column; gap: 8px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 10px; padding: 12px 14px; overflow: hidden; background: var(--dsw-alias-bg-layer-1); }
.erw-work-detail-head { display: flex; align-items: flex-start; gap: 8px; }
.erw-work-detail-title { flex: 1; min-width: 0; font-size: 15px; font-weight: 700; line-height: 1.4; }
.erw-work-meta { display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: 4px 12px; font-size: 11px; color: var(--dsw-alias-label-secondary); }
.erw-work-meta b { font-weight: 600; color: var(--dsw-alias-label-primary); }
.erw-work-tags { display: flex; flex-wrap: wrap; gap: 4px; }
.erw-work-tag { font-size: 10px; padding: 1px 6px; border-radius: 4px; background: var(--dsw-alias-bg-layer-2, rgba(127,127,127,.14)); color: var(--dsw-alias-label-secondary); }
.erw-work-actions { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.erw-work-note { font-size: 11px; color: var(--dsw-alias-label-secondary); }
.erw-work-error { font-size: 11.5px; color: var(--dsw-alias-state-error-primary); }
.erw-work-empty { flex: 1; display: flex; align-items: center; justify-content: center; font-size: 12px; color: var(--dsw-alias-label-secondary); }
/* 侧栏悬浮卡：快速记录 */
.erw-footer-quick-btn {
  flex: 0 0 auto; margin-left: 4px; padding: 0 4px;
  border: 1px solid transparent; border-radius: 6px;
  background: transparent; color: var(--dsw-alias-label-secondary);
  font: inherit; font-size: 11px; line-height: 16px; cursor: pointer;
}
.erw-footer-quick-btn:hover { color: var(--dsw-alias-brand-primary); border-color: var(--dsw-alias-border-l2); }
.erw-footer-quick-btn[data-active="true"] { background: var(--dsw-alias-brand-primary, #3b82f6); color: #fff; border-color: transparent; }
.erw-footer-quick { display: flex; flex-direction: column; gap: 4px; margin-top: 2px; }
.erw-footer-quick-input {
  width: 100%; box-sizing: border-box; resize: vertical;
  padding: 5px 7px; border-radius: 8px; border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-2, rgba(127,127,127,.08));
  color: var(--dsw-alias-label-primary); font: inherit; font-size: 11px; outline: none;
}
.erw-footer-quick-actions { display: flex; align-items: center; gap: 6px; }
.erw-footer-quick-msg { font-size: 10px; color: var(--dsw-alias-label-secondary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

/* 多选批量引用 */
.erw-work-card[data-picked="true"] { border-color: var(--dsw-alias-brand-primary); background: var(--dsw-alias-interactive-bg-active, var(--dsw-alias-bg-layer-2)); }
.erw-pick-box {
  flex: 0 0 auto; width: 13px; height: 13px; border-radius: 4px;
  border: 1.5px solid var(--dsw-alias-border-l2, rgba(127, 127, 127, .45));
  box-sizing: border-box;
}
.erw-pick-box[data-on="true"] {
  border-color: transparent; background: var(--dsw-alias-brand-primary, #3b82f6);
  box-shadow: inset 0 0 0 2px var(--dsw-alias-bg-layer-1, #fff);
}
.erw-work-btn[data-active="true"] { border-color: var(--dsw-alias-brand-primary); color: var(--dsw-alias-brand-primary); font-weight: 600; }

/* 选中文字的右键菜单 */
.erw-sel-menu {
  position: fixed; z-index: 4700; min-width: 132px;
  display: flex; flex-direction: column; padding: 4px;
  border: 1px solid var(--dsw-alias-border-l2); border-radius: 10px;
  background: var(--dsw-alias-bg-overlay, var(--dsw-alias-bg-layer-1, #fff));
  box-shadow: 0 10px 28px rgba(0, 0, 0, .22);
}
.erw-sel-item {
  display: block; width: 100%; padding: 5px 10px; box-sizing: border-box;
  border: none; border-radius: 6px; background: transparent; text-align: left;
  color: var(--dsw-alias-label-primary); font: inherit; font-size: 12px; cursor: pointer;
}
.erw-sel-item:hover { background: var(--dsw-alias-bg-layer-2, rgba(127, 127, 127, .14)); }

/* 选中文字后的「引用选段」浮层 */
.erw-pick-quote {
  position: fixed; z-index: 4600;
  padding: 4px 10px; border-radius: 999px;
  border: 1px solid var(--dsw-alias-border-l2, rgba(127, 127, 127, .35));
  background: var(--dsw-alias-bg-overlay, var(--dsw-alias-bg-layer-1, #fff));
  color: var(--dsw-alias-label-primary);
  font: inherit; font-size: 11.5px; line-height: 16px; cursor: pointer;
  box-shadow: 0 4px 14px rgba(0, 0, 0, .16); white-space: nowrap;
}
.erw-pick-quote:hover {
  border-color: var(--dsw-alias-brand-primary, #3b82f6);
  color: var(--dsw-alias-brand-primary, #3b82f6);
}

/* 正文小节引用按钮 */
.erw-md-h { position: relative; }
.erw-md-quote {
  margin-left: 8px; padding: 0 6px; vertical-align: middle;
  border: 1px solid var(--dsw-alias-border-l2); border-radius: 999px;
  background: transparent; color: var(--dsw-alias-label-secondary);
  font: inherit; font-size: 10px; line-height: 15px; cursor: pointer;
  opacity: .45; transition: opacity .12s, color .12s, border-color .12s;
}
.erw-md-h:hover .erw-md-quote { opacity: 1; }
.erw-md-quote:hover { color: var(--dsw-alias-brand-primary); border-color: var(--dsw-alias-brand-primary); }

/* 逾期提示 */
.erw-footer-more[data-overdue="true"],
.erw-work-note[data-overdue="true"] { color: var(--dsw-alias-state-error-primary, #e5484d); }

/* 「今日」视图 */
.erw-today-list { display: flex; flex-direction: column; gap: 4px; }
.erw-today-item {
  display: flex; align-items: center; gap: 8px; width: 100%;
  padding: 5px 8px; border: 1px solid transparent; border-radius: 8px;
  background: transparent; color: var(--dsw-alias-label-primary);
  font: inherit; font-size: 12px; text-align: left; cursor: pointer;
}
.erw-today-item:hover { background: var(--dsw-alias-bg-layer-2, rgba(127,127,127,.12)); border-color: var(--dsw-alias-border-l2); }
.erw-today-box { flex: 0 0 auto; width: 13px; height: 13px; border-radius: 4px; border: 1.5px solid var(--dsw-alias-border-l2, rgba(127,127,127,.45)); }
.erw-today-box[data-done="true"] { background: var(--dsw-alias-brand-primary, #3b82f6); border-color: transparent; }
.erw-today-title { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.erw-today-due { flex: 0 0 auto; font-size: 10.5px; color: var(--dsw-alias-label-secondary); font-variant-numeric: tabular-nums; }
.erw-today-due[data-overdue="true"] { color: var(--dsw-alias-state-error-primary, #e5484d); }
.erw-today-item[data-overdue="true"] .erw-today-title { color: var(--dsw-alias-state-error-primary, #e5484d); }

/* 左侧边栏底部悬浮卡 */
.erw-footer-card {
  display: flex; flex-direction: column; gap: 4px; width: 100%;
  margin: 4px 0; padding: 7px 9px; box-sizing: border-box;
  border: 1px solid var(--dsw-alias-border-l2); border-radius: 10px;
  background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary);
  font: inherit; text-align: left; cursor: pointer;
}
.erw-footer-card:hover { border-color: var(--dsw-alias-brand-primary); }
.erw-footer-head { display: flex; align-items: baseline; gap: 6px; }
.erw-footer-title { font-size: 11.5px; font-weight: 700; }
.erw-footer-count { margin-left: auto; font-size: 11px; font-weight: 700; color: var(--dsw-alias-brand-primary); font-variant-numeric: tabular-nums; }
.erw-footer-count[data-empty="true"] { color: var(--dsw-alias-label-secondary); font-weight: 400; }
.erw-footer-list { display: flex; flex-direction: column; gap: 3px; }
.erw-footer-item { display: flex; align-items: center; gap: 5px; min-width: 0; }
.erw-footer-text { flex: 1; min-width: 0; font-size: 10.5px; color: var(--dsw-alias-label-secondary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.erw-footer-text[data-overdue="true"] { color: var(--dsw-alias-state-error-primary, #e5484d); }
.erw-footer-due { flex: 0 0 auto; font-size: 9.5px; color: var(--dsw-alias-label-secondary); font-variant-numeric: tabular-nums; }
.erw-footer-due[data-overdue="true"] { color: var(--dsw-alias-state-error-primary, #e5484d); }
.erw-footer-empty { font-size: 10.5px; color: var(--dsw-alias-label-secondary); }
.erw-footer-more { font-size: 9.5px; color: var(--dsw-alias-label-secondary); }

`;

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
.erw-file-doc { padding: 10px 12px; }
.erw-file-doc .erw-md { flex: none; min-height: 0; overflow: visible; }
.erw-frontmatter { display: flex; flex-wrap: wrap; gap: 4px 14px; margin-bottom: 10px; padding: 7px 10px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 8px; background: var(--dsw-alias-bg-layer-2, rgba(127,127,127,.08)); font-size: 11px; color: var(--dsw-alias-label-secondary); }
.erw-fm-item { display: inline-flex; gap: 2px; max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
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
.erw-chip { font-size: 11px; line-height: 18px; padding: 2px 10px; border: 1px solid transparent; border-radius: 999px; background: rgba(127,127,127,.10); color: var(--dsw-alias-label-secondary); cursor: pointer; font-family: inherit; white-space: nowrap; transition: background .12s ease, color .12s ease, border-color .12s ease; }
.erw-chip:hover { color: var(--dsw-alias-label-primary); background: rgba(127,127,127,.18); }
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
.erw-select { width: 100%; box-sizing: border-box; font-size: 12px; padding: 5px 8px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 8px; background-color: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary); outline: none; font-family: inherit; background-image: url("data:image/svg+xml;charset=utf-8,%3Csvg xmlns='http://www.w3.org/2000/svg' width='10' height='6' viewBox='0 0 10 6'%3E%3Cpath fill='%239a9a9a' d='M0 0h10L5 6z'/%3E%3C/svg%3E"); background-repeat: no-repeat; background-position: right 9px center; appearance: none; -webkit-appearance: none; padding-right: 26px; }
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
.erw-chip[data-active="true"] { color: #fff; border-color: #3b82f6; background: #3b82f6; font-weight: 500; }
.erw-chip[data-active="true"]:hover { color: #fff; background: #2f6fe0; border-color: #2f6fe0; }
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
      // 文件预览里的「引用文本」：与左侧条目详情同一套交互
      const [picked, setPicked] = useState(null);
      const [selMenu, setSelMenu] = useState(null);
      const mdRef = useRef(null);
      const [newOpen, setNewOpen] = useState(false);
      // 多选批量引用：pickMode 打开后点卡片勾选，再一次性插入多个 chip
      const [pickMode, setPickMode] = useState(false);
      const [pickedKeys, setPickedKeys] = useState(() => new Set());
      const [newBusy, setNewBusy] = useState(false);
      const [newForm, setNewForm] = useState({ kind: 'note', name: '', category: '方法', project: '', body: '' });
      const [newNotice, setNewNotice] = useState('');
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
      // 工作台项目 → 实际工程目录（可多个）：dirsDraft 是设置页正在编辑的值。
      const [projectDirs, setProjectDirs] = useState({ dirs: {}, rows: [], projects: [], candidates: [] });
      const [dirsDraft, setDirsDraft] = useState({});
      const [dirInput, setDirInput] = useState({});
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


      /** 文件预览正文：选中文字后浮出「引用文本」。 */
      const onPickMouseUp = useCallback((event) => {
        const found = readSelection(mdRef.current || event.currentTarget);
        if (!found) {
          setPicked(null);
          return;
        }
        setPicked({
          text: found.text,
          left: Math.max(12, Math.min(found.rect.left + found.rect.width / 2 - 40, window.innerWidth - 140)),
          top: Math.max(12, found.rect.top - 34),
        });
      }, []);
      const onPickContextMenu = useCallback((event) => {
        const found = readSelection(mdRef.current || event.currentTarget);
        if (!found) return;
        event.preventDefault();
        setPicked(null);
        setSelMenu({
          text: found.text,
          x: Math.max(8, Math.min(event.clientX, window.innerWidth - 180)),
          y: Math.max(8, Math.min(event.clientY, window.innerHeight - 90)),
        });
      }, []);
      // 普通函数而非 useCallback：fileEntry 在本组件更靠后定义，
      // 依赖数组里引用它会触发 TDZ；函数体只在点击时求值，是安全的。
      const chipOfText = (text) => ({
        ref: `text:${fileEntry?.id || ''}:${encodeURIComponent(text)}`,
        label: '引用文本',
        appearance: 'file',
      });
      const quotePickedText = useCallback(() => {
        if (!picked) return;
        if (insertRefChip(chipOfText(picked.text), () => {})) flash('已引用选中的文本到对话');
        else flash('未能引用：请确认对话输入框可用');
        setPicked(null);
      }, [picked, flash]);
      const quoteMenuText = useCallback(() => {
        if (!selMenu) return;
        if (insertRefChip(chipOfText(selMenu.text), () => {})) flash('已引用选中的文本到对话');
        else flash('未能引用：请确认对话输入框可用');
        setSelMenu(null);
      }, [selMenu, flash]);
      const copyMenuText = useCallback(async () => {
        if (!selMenu) return;
        try {
          await navigator.clipboard.writeText(selMenu.text);
          flash('选段已复制');
        } catch {
          flash('复制失败，请用 Ctrl+C');
        }
        setSelMenu(null);
      }, [selMenu, flash]);
      useEffect(() => {
        if (!selMenu) return undefined;
        const onDown = () => setSelMenu(null);
        const onKey = (event) => { if (event.key === 'Escape') setSelMenu(null); };
        window.addEventListener('mousedown', onDown);
        window.addEventListener('keydown', onKey);
        return () => {
          window.removeEventListener('mousedown', onDown);
          window.removeEventListener('keydown', onKey);
        };
      }, [selMenu]);

      /* 让条目卡片上的「@条目」按钮借用本面板的提示位。 */
      useEffect(() => {
        notifyUser = flash;
        return () => {
          if (notifyUser === flash) notifyUser = null;
        };
      }, [flash]);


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

      /** 右侧栏新建条目：与主面板同一套 /capture 接口与新表单组件。 */
      const submitNewEntry = useCallback(async () => {
        setNewBusy(true);
        setNewNotice('');
        try {
          if (!newForm.name.trim() && !newForm.body.trim()) throw new Error('至少填写名称或正文');
          const data = await api('/capture', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              kind: newForm.kind,
              name: newForm.name.trim(),
              category: newForm.kind === 'note' ? newForm.category : '',
              project: newForm.project,
              body: newForm.body,
            }),
          });
          if (!data.written) throw new Error(data.error || data.hint || '未写入');
          setNewNotice(`已写入：${data.title || data.id}`);
          setNewForm({ kind: 'note', name: '', category: '方法', project: '', body: '' });
          setNewOpen(false);
          loadAnalysis();
        } catch (error) {
          setNewNotice(friendlyError(error));
        } finally {
          setNewBusy(false);
        }
      }, [newForm, loadAnalysis]);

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
        // 顶部「刷新」同时重载分析数据，替代原先单独的「重新分析」按钮。
        await loadAnalysis();
      }, [expanded, loadDir, loadSummary, loadAnalysis]);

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

      /** 把当前文件整理成对话引用（路径 + 内容，长文截断）。 */
      const copyQuote = useCallback(async () => {
        const target = view === 'file' ? file : null;
        if (!target) return;
        const text = fileQuote(target.node.path, target.text || '');
        try {
          await navigator.clipboard.writeText(text);
          flash('引用已复制，粘贴到对话输入框即可');
        } catch {
          flash('复制失败，请手动选择');
        }
      }, [view, file, flash]);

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

      const loadProjectDirs = useCallback(async () => {
        try {
          const data = await api('/project-dirs');
          const raw = data.dirs && typeof data.dirs === 'object' ? data.dirs : {};
          const dirs = {};
          for (const [name, value] of Object.entries(raw)) {
            const list = (Array.isArray(value) ? value : [value]).map((item) => String(item ?? '').trim()).filter(Boolean);
            if (list.length) dirs[name] = list;
          }
          setProjectDirs({
            dirs,
            rows: Array.isArray(data.rows) ? data.rows : [],
            projects: Array.isArray(data.projects) ? data.projects : [],
            candidates: Array.isArray(data.candidates) ? data.candidates : [],
          });
          setDirsDraft({ ...dirs });
        } catch {
          setProjectDirs({ dirs: {}, rows: [], projects: [], candidates: [] });
        }
      }, []);

      /** 项目详情里绑定/解绑目录，改完立即写回配置。 */
      const saveProjectDirs = useCallback(async (name, next) => {
        const merged = { ...dirsDraft };
        if (next.length) merged[name] = next;
        else delete merged[name];
        setSettingsBusy(true);
        try {
          const data = await api('/settings/save', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ projectDirs: merged }),
          });
          if (!data.saved) throw new Error(data.error || '保存失败');
          setDirsDraft(merged);
          flash(next.length ? `已绑定 ${next.length} 个目录` : '已解除绑定');
          await loadProjectDirs();
        } catch (err) {
          flash(friendlyError(err));
        } finally {
          setSettingsBusy(false);
        }
      }, [dirsDraft, loadProjectDirs, flash]);

      const addProjectDir = useCallback((name, value) => {
        const dir = String(value ?? '').trim();
        if (!dir) return;
        setDirsDraft((prev) => {
          const list = prev[name] ?? [];
          if (list.includes(dir)) return prev;
          return { ...prev, [name]: [...list, dir] };
        });
      }, []);

      const removeProjectDir = useCallback((name, index) => {
        setDirsDraft((prev) => {
          const list = (prev[name] ?? []).filter((_, position) => position !== index);
          const next = { ...prev };
          if (list.length) next[name] = list;
          else delete next[name];
          return next;
        });
      }, []);

      const openSettings = useCallback(() => {
        setSettingsDraft(activeRoot || rootPath);
        setSettingsMsg(null);
        setMode('settings');
        loadModelCatalog();
        loadProjectDirs();
      }, [activeRoot, rootPath, loadModelCatalog, loadProjectDirs]);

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

      /** 拉取已绑定工程目录的近期活动（可多个目录），让模型梳理成日志正文。 */
      const pullProjectDigest = useCallback(async () => {
        const project = journal.project;
        if (!project) {
          setAiMsg({ ok: false, text: '先在「项目」里选一个项目，再拉取它的进展' });
          return;
        }
        const dirs = projectDirs.dirs?.[project] ?? [];
        if (!dirs.length) {
          setAiMsg({ ok: false, text: `「${project}」还没绑定工程目录，去标题栏齿轮里填一下` });
          return;
        }
        setAiBusy(true);
        setAiMsg(null);
        try {
          const data = await api('/project-digest', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ project, dirs, days: 14 }),
          });
          if (!data.ok) throw new Error(data.error || '拉取失败');
          if (data.empty) {
            setAiMsg({ ok: false, text: `近 14 天这 ${dirs.length} 个目录都没有改动` });
            return;
          }
          const digest = String(data.digest ?? '').trim();
          if (!digest) {
            setAiMsg({ ok: false, text: '模型没有返回内容' });
            return;
          }
          setJournal((prev) => ({ ...prev, body: prev.body.trim() ? `${prev.body.trim()}\n\n${digest}` : digest }));
          const stats = data.stats ?? {};
          setAiMsg({
            ok: true,
            text: `已拉取 ${stats.dirs ?? dirs.length} 个目录：${stats.commits ?? 0} 条提交、${stats.files ?? 0} 个改动文件（近 14 天），正文已填入，可再点「AI 整理正文」细化`,
          });
        } catch (err) {
          setAiMsg({ ok: false, text: friendlyError(err) });
        } finally {
          setAiBusy(false);
        }
      }, [journal.project, projectDirs.dirs]);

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
            body: JSON.stringify({ workspaceRoot: value, literatureModel: modelDraft, projectDirs: dirsDraft }),
          });
          if (!data.saved) throw new Error(data.error || '保存失败');
          saveRoot(value);
          if (switched) setActiveRoot(value);
          if (data.projectDirs && typeof data.projectDirs === 'object') setDirsDraft({ ...data.projectDirs });
          loadProjectDirs();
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
      }, [settingsDraft, modelDraft, dirsDraft, activeRoot, rootPath, loadProjectDirs]);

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


      const pickOverlay = picked
        ? h('button', {
            type: 'button',
            className: 'erw-pick-quote',
            style: { left: picked.left, top: picked.top },
            title: `引用选中的 ${picked.text.length} 字到对话`,
            onMouseDown: (event) => event.preventDefault(),
            onClick: quotePickedText,
          }, '引用文本')
        : null;
      const pickMenu = selMenu
        ? h('div', {
            className: 'erw-sel-menu',
            style: { left: selMenu.x, top: selMenu.y },
            onMouseDown: (event) => event.stopPropagation(),
          },
          h('button', { type: 'button', className: 'erw-sel-item', onClick: quoteMenuText }, '引用到对话'),
          h('button', { type: 'button', className: 'erw-sel-item', onClick: copyMenuText }, '复制'),
        )
        : null;
      return h(Fragment, null, h(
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
        h('style', null, UI_CSS),
        h('style', null, MD_CSS),
        h(
          'div',
          { className: 'erw-head' },
          h('div', { className: 'erw-title' }, h(PanelIcon, { size: 15 }), h('strong', null, '科研工作台')),
          h('span', { style: { flex: 1 } }),
          h('button', {
            type: 'button',
            className: 'erw-icon-btn',
            onClick: () => { setMode('record'); setView('tree'); loadProjectDirs(); },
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
            title: '打开科研工作台主面板',
            'aria-label': '打开科研工作台主面板',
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
        h('button', {
          type: 'button',
          className: 'erw-chip',
          'data-active': String(newOpen),
          title: '新建知识条目',
          onClick: () => {
            setNewNotice('');
            setNewOpen((prev) => !prev);
          },
        }, '新建'),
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
        newOpen
          ? h(NewForm, {
              form: newForm,
              setForm: setNewForm,
              projects: (analysis?.projects ?? []).map((item) => item.name),
              notice: newNotice,
              busy: newBusy,
              onSubmit: submitNewEntry,
              onCancel: () => setNewOpen(false),
            })
          : view === 'file' && file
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
                  className: 'erw-chip',
                  onClick: copyQuote,
                  title: '把文件路径与内容复制为对话引用',
                }, '加入对话'),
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
                            : /\.md$/i.test(file.node.name || '')
                              ? (() => {
                                  const doc = splitDoc(file.text || '');
                                  return h(
                                    'div',
                                    { className: 'erw-file-doc' },
                                    doc.meta.length
                                      ? h(
                                          'div',
                                          { className: 'erw-frontmatter' },
                                          doc.meta.map(([key, value]) => h(
                                            'span',
                                            { key, className: 'erw-fm-item', title: `${key}: ${value}` },
                                            h('b', null, `${key}：`),
                                            value,
                                          )),
                                        )
                                      : null,
                                    h('div', {
                                      className: 'erw-md',
                                      ref: mdRef,
                                      onMouseUp: onPickMouseUp,
                                      onContextMenu: onPickContextMenu,
                                    }, renderMarkdown(doc.body || '（空文件）', fileEntry?.id
                                      ? {
                                          onQuoteSection: (heading) => {
                                            if (insertSectionChip(fileEntry, heading, () => {})) flash(`已引用「${heading}」到对话`);
                                            else flash(`未能引用「${heading}」：请确认对话输入框可用`);
                                          },
                                        }
                                      : undefined)),
                                  );
                                })()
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
                dirRows: projectDirs.rows,
                dirsDraft,
                dirInput,
                candidates: projectDirs.candidates,
                onDirInput: (name, value) => setDirInput((prev) => ({ ...prev, [name]: value })),
                onAddDir: addProjectDir,
                onRemoveDir: removeProjectDir,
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
                dirs: projectDirs.dirs?.[project?.name] ?? [],
                statusMap: Object.fromEntries((projectDirs.rows ?? []).find((row) => row.name === project?.name)?.dirs?.map((item) => [item.dir, item]) ?? []),
                candidates: projectDirs.candidates ?? [],
                dirBusy: settingsBusy,
                onSaveDirs: (name, next) => saveProjectDirs(name, next),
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
                projectDir: (projectDirs.dirs?.[journal.project] ?? []).join('  ·  '),
                projectDirCount: (projectDirs.dirs?.[journal.project] ?? []).length,
                onPullDigest: pullProjectDigest,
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
      ), pickOverlay, pickMenu);;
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
.erw-chips { display: flex; flex-wrap: wrap; gap: 4px; }
.erw-chip { font-size: 11px; line-height: 18px; padding: 2px 10px; border: 1px solid transparent; border-radius: 999px; background: rgba(127,127,127,.10); color: var(--dsw-alias-label-secondary); cursor: pointer; font-family: inherit; white-space: nowrap; transition: background .12s ease, color .12s ease, border-color .12s ease; }
.erw-chip:hover { color: var(--dsw-alias-label-primary); background: rgba(127,127,127,.18); }
.erw-chip[data-active="true"] { color: #fff; border-color: #3b82f6; background: #3b82f6; font-weight: 500; }
.erw-chip[data-active="true"]:hover { color: #fff; background: #2f6fe0; border-color: #2f6fe0; }
.erw-chip-active, .erw-chip-active:hover { color: #2563eb; background: rgba(59,130,246,.12); border-color: rgba(59,130,246,.35); }
.erw-dash { display: flex; flex-direction: column; gap: 8px; flex: 1; min-height: 0; }
.erw-dash-scroll { flex: 1; min-height: 0; overflow-y: auto; padding: 2px 0 6px; }
.erw-dash-col { display: flex; flex-direction: column; gap: 8px; }
.erw-ctl { display: flex; flex-direction: column; gap: 6px; padding: 7px 8px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 9px; background: var(--dsw-alias-bg-layer-1); }
.erw-ctl-row { display: flex; align-items: center; gap: 5px; flex-wrap: wrap; row-gap: 6px; }
.erw-ctl-label { flex: 0 0 auto; font-size: 10.5px; letter-spacing: .02em; color: var(--dsw-alias-label-secondary); margin-right: 3px; }
.erw-ctl-select { flex: 0 0 auto; width: auto; min-width: 84px; max-width: 46%; padding: 3px 26px 3px 8px; font-size: 11px; text-overflow: ellipsis; }
.erw-ctl-search { flex: 1; min-width: 90px; padding: 3px 7px; font-size: 11px; }
.erw-chip-active, .erw-chip-active:hover { color: #2563eb; background: rgba(59,130,246,.12); border-color: rgba(59,130,246,.35); }
.erw-seg { display: inline-flex; border: 1px solid var(--dsw-alias-border-l2); border-radius: 8px; overflow: hidden; }
.erw-seg button { font: inherit; font-size: 11px; padding: 3px 9px; border: none; background: transparent; color: var(--dsw-alias-label-secondary); cursor: pointer; white-space: nowrap; }
.erw-seg button + button { border-left: 1px solid var(--dsw-alias-border-l2); }
.erw-seg button[data-active="true"] { background: var(--dsw-alias-brand-primary, #3b82f6); color: #fff; }
.erw-kpis { display: grid; grid-template-columns: repeat(auto-fit, minmax(104px, 1fr)); gap: 6px; align-items: stretch; }
.erw-kpi { border: 1px solid var(--dsw-alias-border-l2); border-radius: 9px; background: var(--dsw-alias-bg-layer-1); padding: 7px 9px; display: flex; flex-direction: column; justify-content: space-between; gap: 2px; min-width: 0; }
.erw-kpi-label { font-size: 10.5px; color: var(--dsw-alias-label-secondary); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.erw-kpi-value { font-size: 17px; font-weight: 650; line-height: 1.25; font-variant-numeric: tabular-nums; }
.erw-kpi-hint { font-size: 10px; color: var(--dsw-alias-label-secondary); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.erw-panel-card { border: 1px solid var(--dsw-alias-border-l2); border-radius: 10px; background: var(--dsw-alias-bg-layer-1); padding: 10px 12px; display: flex; flex-direction: column; gap: 8px; height: 100%; box-sizing: border-box; }
.erw-card-head { display: flex; align-items: baseline; gap: 6px; }
.erw-card-title { font-size: 12px; font-weight: 600; }
.erw-card-sub { font-size: 10.5px; color: var(--dsw-alias-label-secondary); }
.erw-donut-row { display: flex; align-items: center; gap: 10px; flex: 1; min-height: 0; }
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
.erw-legend-num { flex: 0 0 auto; min-width: 74px; text-align: right; font-variant-numeric: tabular-nums; color: var(--dsw-alias-label-secondary); }
.erw-bars { display: flex; align-items: flex-end; gap: 2px; height: 76px; padding-top: 12px; margin: auto 0; }
.erw-bar-col { flex: 1; min-width: 0; height: 100%; display: flex; flex-direction: column; justify-content: flex-end; align-items: center; gap: 2px; border: none; background: transparent; padding: 0; cursor: pointer; color: var(--dsw-alias-label-secondary); font: inherit; }
.erw-bar-col:hover .erw-bar { opacity: .8; }
.erw-bar { width: 100%; max-width: 14px; border-radius: 3px 3px 0 0; background: #3b82f6; min-height: 2px; }
.erw-bar[data-zero="true"] { background: var(--dsw-alias-bg-layer-2, rgba(127,127,127,.18)); }
.erw-bar-col[data-active="true"] .erw-bar { background: #f59e0b; }
.erw-bar-num { font-size: 9px; line-height: 1; font-variant-numeric: tabular-nums; }
.erw-bar-axis { display: flex; gap: 2px; margin-top: 2px; }
.erw-bar-axis span { flex: 1; min-width: 0; font-size: 9px; color: var(--dsw-alias-label-secondary); text-align: center; white-space: nowrap; overflow: visible; }
.erw-hbars { display: flex; flex-direction: column; justify-content: space-between; gap: 3px; flex: 1; min-height: 0; }
.erw-hbar { display: flex; flex-direction: column; gap: 3px; width: 100%; border: none; background: transparent; padding: 2px 0; cursor: pointer; text-align: left; font: inherit; color: var(--dsw-alias-label-primary); }
.erw-hbar:hover .erw-hbar-name { color: #3b82f6; }
.erw-hbar[data-active="true"] .erw-hbar-name { font-weight: 600; }
.erw-hbar-top { display: flex; align-items: baseline; gap: 6px; font-size: 11px; }
.erw-hbar-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.erw-hbar-num { flex: 0 0 auto; font-size: 10.5px; color: var(--dsw-alias-label-secondary); font-variant-numeric: tabular-nums; }
.erw-hbar-track { display: flex; height: 7px; border-radius: 4px; background: var(--dsw-alias-bg-layer-2, rgba(127,127,127,.16)); overflow: hidden; }
.erw-hbar-seg { height: 100%; min-width: 1px; }
.erw-pills { display: flex; flex-wrap: wrap; align-content: flex-start; gap: 4px; }
.erw-pill { display: inline-flex; align-items: baseline; gap: 4px; font-size: 10px; padding: 2px 7px; border-radius: 999px; border: 1px solid var(--dsw-alias-border-l2); color: var(--dsw-alias-label-secondary); white-space: nowrap; }
.erw-pill b { font-weight: 600; color: var(--dsw-alias-label-primary); font-variant-numeric: tabular-nums; }
.erw-pill-project { display: inline-block; max-width: 150px; overflow: hidden; text-overflow: ellipsis; vertical-align: middle; }
.erw-tag { font-size: 10px; padding: 1px 6px; border-radius: 4px; background: var(--dsw-alias-bg-layer-2, rgba(127,127,127,.14)); color: var(--dsw-alias-label-secondary); white-space: nowrap; max-width: 120px; overflow: hidden; text-overflow: ellipsis; }
.erw-heat-wrap { display: flex; align-items: flex-end; justify-content: space-between; gap: 8px; flex: 1; min-height: 0; }
.erw-heat { display: grid; grid-template-rows: repeat(7, 12px); grid-auto-flow: column; grid-auto-columns: 12px; gap: 3px; }
.erw-heat-cell { width: 12px; height: 12px; border-radius: 3px; background: var(--dsw-alias-bg-layer-2, rgba(127,127,127,.16)); box-shadow: inset 0 0 0 1px rgba(127,127,127,.14); }
.erw-heat-cell[data-level="1"] { background: rgba(59,130,246,.38); }
.erw-heat-cell[data-level="2"] { background: rgba(59,130,246,.66); }
.erw-heat-cell[data-level="3"] { background: rgba(59,130,246,.95); }
.erw-heat-cell[data-future="true"] { opacity: .35; }
.erw-heat-legend { display: flex; align-items: center; gap: 3px; font-size: 9px; color: var(--dsw-alias-label-secondary); }
.erw-entry { display: flex; flex-direction: column; gap: 4px; width: 100%; min-height: 132px; box-sizing: border-box; padding: 8px 9px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 9px; background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary); font: inherit; text-align: left; cursor: pointer; }
.erw-entry:hover { border-color: var(--dsw-alias-brand-primary); background: var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-layer-2)); }
.erw-entry-top { display: flex; align-items: center; gap: 5px; min-width: 0; font-size: 10.5px; color: var(--dsw-alias-label-secondary); }
.erw-kind-dot { flex: 0 0 auto; width: 7px; height: 7px; border-radius: 2px; }
.erw-entry-cat { padding: 0 5px; border-radius: 4px; border: 1px solid var(--dsw-alias-border-l2); }
.erw-entry-date { flex: 0 0 auto; white-space: nowrap; font-variant-numeric: tabular-nums; }
.erw-entry-title { font-size: 12.5px; font-weight: 600; line-height: 1.4; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.erw-entry-meta { font-size: 10.5px; color: var(--dsw-alias-label-secondary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.erw-entry-excerpt { font-size: 11px; line-height: 1.5; color: var(--dsw-alias-label-secondary); display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.erw-entry-foot { display: flex; flex-wrap: nowrap; align-items: center; gap: 4px; overflow: hidden; }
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
            return h('span', { key: item.key }, barLabel(item.key));
          }),
        ),
      );
    }

    /**
     * 柱状图轴标签。
     * 月份数据 key 为 `YYYY-MM`，周数据 key 为 `YYYY-MM-DD`，
     * 两者共用 MonthBars，必须按段数区分，否则形如 `12-08` 会被 Number() 成 NaN。
     */
    function barLabel(key) {
      const raw = String(key ?? '');
      const parts = raw.split('-');
      if (parts.length >= 3) {
        const month = Number(parts[1]);
        const day = Number(parts[2]);
        if (Number.isFinite(month) && Number.isFinite(day)) return `${month}/${day}`;
        return raw;
      }
      if (parts.length === 2) {
        const month = Number(parts[1]);
        if (!Number.isFinite(month)) return raw;
        return month === 1 ? `${parts[0].slice(2)}/01` : `${month}月`;
      }
      return raw;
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
            (row.segments ?? [{ color: '#3b82f6', count: row.count }]).map((segment, index) => h('span', {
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

    /**
     * 「今日」视图：今天到期与已逾期的待办 + 今天的研究日志，两侧面板共用。
     * 数据来自 Host 的 /todos、/todo-create、/todo-update（内部走工作台 MCP 待办工具）。
     */
    function TodayView(props) {
      const { onOpenEntry } = props;
      const [todos, setTodos] = useState([]);
      const [journals, setJournals] = useState([]);
      const [loading, setLoading] = useState(true);
      const [error, setError] = useState('');
      const [title, setTitle] = useState('');
      const [busy, setBusy] = useState(false);
      const [notice, setNotice] = useState('');
      const [quick, setQuick] = useState('');
      const [quickBusy, setQuickBusy] = useState(false);
      const today = isoDate(new Date());

      /** 快速记录：写进今天的日志。 */
      const load = useCallback(async () => {
        setLoading(true);
        setError('');
        try {
          const [todoData, journalData] = await Promise.all([
            api('/todos'),
            api(`/entries?kind=journal&limit=60`),
          ]);
          const items = Array.isArray(todoData.items) ? todoData.items : [];
          // 今日计划 = 未完成且（今天到期 或 已逾期 或 没有日期）
          setTodos(items);
          const rows = Array.isArray(journalData.items) ? journalData.items : [];
          setJournals(rows.filter((row) => String(row.record_date ?? row.updated ?? '').slice(0, 10) === today));
        } catch (err) {
          setError(err instanceof Error ? err.message : String(err));
        } finally {
          setLoading(false);
        }
      }, [today]);

      useEffect(() => { load(); }, [load]);

      const saveQuick = useCallback(async () => {
        if (!quick.trim()) return;
        setQuickBusy(true);
        setNotice('');
        try {
          await quickJournal(quick, today);
          setQuick('');
          setNotice('已记入今日日志');
          await load();
        } catch (err) {
          setNotice(err instanceof Error ? err.message : String(err));
        } finally {
          setQuickBusy(false);
        }
      }, [quick, today, load]);

      const submit = useCallback(async () => {
        if (!title.trim()) return;
        setBusy(true);
        setNotice('');
        try {
          await api('/todo-create', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ title: title.trim(), due: today }),
          });
          setTitle('');
          setNotice('已加入今日待办');
          await load();
        } catch (err) {
          setNotice(err instanceof Error ? err.message : String(err));
        } finally {
          setBusy(false);
        }
      }, [title, today, load]);

      const toggle = useCallback(async (item) => {
        setBusy(true);
        setNotice('');
        try {
          await api('/todo-update', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ todo_id: item.id, done: !item.done }),
          });
          await load();
        } catch (err) {
          setNotice(err instanceof Error ? err.message : String(err));
        } finally {
          setBusy(false);
        }
      }, [load]);

      const groups = splitTodos(todos, today);
      const overdueOf = (item) => Boolean(item.due) && String(item.due).slice(0, 10) < today;

      return h(
        'div',
        { className: 'erw-work-analysis' },
        h(
          'div',
          { className: 'erw-panel-card' },
          h('div', { className: 'erw-card-head' }, h('span', { className: 'erw-card-title' }, '快速记录')),
          h('textarea', {
            className: 'erw-footer-quick-input',
            rows: 2,
            value: quick,
            placeholder: '一句话记下刚才做了什么…（Ctrl+Enter 保存）',
            onChange: (event) => setQuick(event.target.value),
            onKeyDown: (event) => {
              if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') saveQuick();
            },
          }),
          h(
            'div',
            { className: 'erw-row-actions' },
            h('button', {
              type: 'button',
              className: 'erw-work-btn',
              'data-primary': 'true',
              onClick: saveQuick,
              disabled: quickBusy || !quick.trim(),
            }, quickBusy ? '保存中…' : '记下'),
            notice ? h('span', { className: 'erw-work-note' }, notice) : null,
          ),
        ),
        h(
          'div',
          { className: 'erw-panel-card' },
          h(
            'div',
            { className: 'erw-card-head' },
            h('span', { className: 'erw-card-title' }, '今日计划'),
            h('span', { className: 'erw-card-sub' }, today),
            h('span', { style: { flex: 1 } }),
            h('button', { type: 'button', className: 'erw-chip', onClick: load, disabled: loading }, loading ? '…' : '刷新'),
          ),
          h('div', { className: 'erw-row-actions' },
            h('input', {
              className: 'erw-work-input',
              value: title,
              placeholder: '加一条今日待办…',
              onChange: (event) => setTitle(event.target.value),
              onKeyDown: (event) => { if (event.key === 'Enter') submit(); },
              style: { flex: 1, minWidth: 0 },
            }),
            h('button', { type: 'button', className: 'erw-work-btn', 'data-primary': 'true', onClick: submit, disabled: busy || !title.trim() }, busy ? '保存中…' : '添加'),
          ),
          notice ? h('div', { className: 'erw-work-note' }, notice) : null,
          error ? h('div', { className: 'erw-work-error' }, `加载失败：${error}`) : null,
          groups.rows.length
            ? h('div', { className: 'erw-today-list' }, groups.rows.map((item) => h(
                'button',
                {
                  key: item.id,
                  type: 'button',
                  className: 'erw-today-item',
                  'data-overdue': String(overdueOf(item)),
                  title: item.project ? `项目：${item.project}` : undefined,
                  onClick: () => toggle(item),
                },
                h('span', { className: 'erw-today-box', 'data-done': String(Boolean(item.done)) }),
                h('span', { className: 'erw-today-title' }, item.title || item.id),
                item.due ? h('span', { className: 'erw-today-due', 'data-overdue': String(overdueOf(item)) }, String(item.due).slice(5, 10)) : null,
              )))
            : h('div', { className: 'erw-work-note' }, loading ? '加载中…' : '今天没有到期的待办，加一条试试'),
          groups.rows.length === 0 && groups.overdue.length
            ? h('div', { className: 'erw-work-note', 'data-overdue': 'true' }, `另有 ${groups.overdue.length} 条逾期未完成`)
            : null,
        ),
        h(
          'div',
          { className: 'erw-panel-card' },
          h('div', { className: 'erw-card-head' }, h('span', { className: 'erw-card-title' }, '今日日志')),
          journals.length
            ? h('div', { className: 'erw-today-list' }, journals.map((row) => h(
                'button',
                {
                  key: row.path || row.id,
                  type: 'button',
                  className: 'erw-today-item',
                  onClick: () => onOpenEntry?.(row),
                },
                h('span', { className: 'erw-today-title' }, row.title || row.name || row.id),
                row.status ? h('span', { className: 'erw-today-due' }, row.status) : null,
              )))
            : h('div', { className: 'erw-work-note' }, '今天还没有日志；可在对话里说「记一下今天的进展」'),
        ),
      );
    }

    /**
     * 左侧边栏底部悬浮卡：今日待办摘要。
     * 注册到 `sidebar.footer.action`（费用插件用的同一个位置），点击打开主面板「今日」。
     */
    function TodayFooterCard() {
      const [todos, setTodos] = useState([]);
      const [loading, setLoading] = useState(true);
      const [quickOpen, setQuickOpen] = useState(false);
      const [quickText, setQuickText] = useState('');
      const [quickBusy, setQuickBusy] = useState(false);
      const [quickMsg, setQuickMsg] = useState('');
      const today = isoDate(new Date());

      /** 快速记录：一句话写进今天的日志，不需要建条目表单。 */
      const saveQuick = useCallback(async () => {
        const text = quickText.trim();
        if (!text) return;
        setQuickBusy(true);
        setQuickMsg('');
        try {
          await quickJournal(text, today);
          setQuickText('');
          setQuickMsg('已记入今日日志');
          window.setTimeout(() => setQuickMsg(''), 2000);
        } catch (err) {
          setQuickMsg(err instanceof Error ? err.message : String(err));
        } finally {
          setQuickBusy(false);
        }
      }, [quickText, today]);

      const load = useCallback(async () => {
        try {
          const data = await api('/todos');
          const items = Array.isArray(data.items) ? data.items : [];
          setTodos(items);
        } catch {
          setTodos([]);
        } finally {
          setLoading(false);
        }
      }, []);

      useEffect(() => { load(); }, [load]);

      const openToday = useCallback(() => {
        pendingView = 'today';
        clientCtx?.layout?.selectPanel?.(PANEL_ID);
      }, []);

      const groups = splitTodos(todos, today);
      const overdue = (item) => Boolean(item.due) && String(item.due).slice(0, 10) < today;
      const shown = groups.rows.slice(0, 3);

      return h(
        Fragment,
        null,
        // 侧栏常驻：面板没打开时收不到面板注入的样式，这里自带一份。
        h('style', null, UI_CSS),
        h(
        'div',
        {
          className: 'erw-footer-card',
          role: 'button',
          tabIndex: 0,
          title: '打开「科研工作台 → 今日」',
          onClick: openToday,
          onKeyDown: (event) => {
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault();
              openToday();
            }
          },
        },
        h(
          'div',
          { className: 'erw-footer-head' },
          h('span', { className: 'erw-footer-title' }, '今日计划'),
          h('span', { className: 'erw-footer-count', 'data-empty': String(groups.rows.length === 0) }, loading ? '…' : String(groups.rows.length)),
          h('button', {
            type: 'button',
            className: 'erw-footer-quick-btn',
            'data-active': String(quickOpen),
            title: '快速记录到今日日志',
            'aria-label': '快速记录到今日日志',
            onClick: (event) => {
              event.stopPropagation();
              setQuickMsg('');
              setQuickOpen((prev) => !prev);
            },
          }, '✎'),
        ),
        quickOpen
          ? h(
              'div',
              { className: 'erw-footer-quick', onClick: (event) => event.stopPropagation() },
              h('textarea', {
                className: 'erw-footer-quick-input',
                rows: 2,
                value: quickText,
                placeholder: '记一笔…（Ctrl+Enter 保存）',
                onChange: (event) => setQuickText(event.target.value),
                onKeyDown: (event) => {
                  if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') saveQuick();
                },
              }),
              h(
                'div',
                { className: 'erw-footer-quick-actions' },
                h('button', {
                  type: 'button',
                  className: 'erw-work-btn',
                  'data-primary': 'true',
                  onClick: saveQuick,
                  disabled: quickBusy || !quickText.trim(),
                }, quickBusy ? '保存中…' : '记下'),
                quickMsg ? h('span', { className: 'erw-footer-quick-msg' }, quickMsg) : null,
              ),
            )
          : null,
        shown.length
          ? h('div', { className: 'erw-footer-list' }, shown.map((item) => h(
              'div',
              { key: item.id, className: 'erw-footer-item' },
              h('span', { className: 'erw-today-box', 'data-done': 'false' }),
              h('span', { className: 'erw-footer-text', 'data-overdue': String(overdue(item)) }, item.title || item.id),
              item.due ? h('span', { className: 'erw-footer-due', 'data-overdue': String(overdue(item)) }, String(item.due).slice(5, 10)) : null,
            )))
          : h('div', { className: 'erw-footer-empty' }, loading ? '加载中…' : '今天没有待办'),
        groups.rows.length > shown.length
          ? h('div', { className: 'erw-footer-more' }, `还有 ${groups.rows.length - shown.length} 条`)
          : null,
        groups.rows.length === 0 && groups.overdue.length
          ? h('div', { className: 'erw-footer-more', 'data-overdue': 'true' }, `另有 ${groups.overdue.length} 条逾期`)
          : null,
        ),
      );
    }

    /** 条目卡片：类型色点 + 去前缀标题 + 文献信息 + 摘要 + 状态/标签。 */
    function EntryRow(props) {
      const { entry, onOpen, showProject, onQuote, pickMode, picked, onTogglePick } = props;
      const { main, category } = splitTitle(entry.title || entry.name, entry.kind);
      const meta = [entry.authors, entry.venue, entry.year].filter(Boolean).join(' · ');
      const tags = entry.tags ?? [];
      return h(
        'div',
        {
          className: 'erw-entry',
          'data-picked': String(Boolean(picked)),
          title: entry.name,
          role: 'button',
          tabIndex: 0,
          onClick: () => (pickMode ? onTogglePick?.(entry) : onOpen(entry)),
          onKeyDown: (event) => {
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault();
              if (pickMode) onTogglePick?.(entry);
              else onOpen(entry);
            }
          },
        },
        h(
          'div',
          { className: 'erw-entry-top' },
          pickMode
            ? h('span', { className: 'erw-pick-box', 'data-on': String(Boolean(picked)), 'aria-hidden': true })
            : null,
          h('span', { className: 'erw-kind-dot', style: { background: kindColor(entry.kind) } }),
          h('span', null, kindLabel(entry.kind)),
          category ? h('span', { className: 'erw-entry-cat' }, category) : null,
          h('span', { style: { flex: 1 } }),
          entry.pinned ? h('span', { className: 'erw-pill' }, '置顶') : null,
          entry.attachment ? h('span', { className: 'erw-pill' }, '附件') : null,
          pickMode ? null : h(AtButton, { entry, onQuote }),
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
     * 分析工作台：左侧分区导航（总览 / 条目 / 项目 / 类型 / 时间 / 标签 / 质量），
     * 右侧内容区。宽屏用多栏网格，窄屏回退单列。筛选条件对全部分区生效。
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
      // 多选批量引用（与主面板一致）
      const [pickMode, setPickMode] = useState(false);
      const [pickedKeys, setPickedKeys] = useState(() => new Set());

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

      // 各图表只排除「自己那一个」筛选，这样被选中的项仍能切换回其它值。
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
      const tagRanking = [...countBy(tagBase.flatMap((entry) => entry.tags ?? []), (value) => value).entries()]
        .sort((a, b) => b[1] - a[1]);
      const tagRows = tagRanking.slice(0, 10).map(([key, count]) => ({ key, label: key, count, onPick: () => setTag(tag === key ? '' : key) }));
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

      // 近 12 周的周分布：按周一对齐。
      const weekCounts = new Map();
      for (const entry of filtered) {
        const date = toDate(entry.updated);
        if (!date) continue;
        const monday = addDays(date, -((date.getDay() || 7) - 1));
        const key = isoDate(monday);
        weekCounts.set(key, (weekCounts.get(key) ?? 0) + 1);
      }
      const weeks = [];
      for (let offset = -11; offset <= 0; offset += 1) {
        const key = isoDate(startOfWeek(offset));
        weeks.push({ key, count: weekCounts.get(key) ?? 0 });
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
      const withExcerpt = filtered.filter((entry) => entry.excerpt).length;
      const withTags = filtered.filter((entry) => (entry.tags ?? []).length).length;
      const pinned = filtered.filter((entry) => entry.pinned).length;

      const sorted = filtered.slice().sort(
        sort === 'title'
          ? (a, b) => String(a.title ?? a.name).localeCompare(String(b.title ?? b.name), 'zh-Hans-CN')
          : sort === 'created'
            ? (a, b) => String(b.created ?? '').localeCompare(String(a.created ?? ''))
            : byUpdatedDesc,
      );

      const visible = sorted.slice(0, limit);

      // 类型 × 项目矩阵：看每个项目在各类知识上的分布。
      const matrixKinds = allKindRows;
      const matrixRows = projectRows.map((row) => {
        const bucket = projectBase.filter((entry) => entry.projects.includes(row.project.name));
        return {
          key: row.key,
          label: row.label,
          total: bucket.length,
          cells: matrixKinds.map((item) => bucket.filter((entry) => entry.kind === item.key).length),
        };
      });
      const matrixNone = {
        key: '__none__',
        label: '未归属项目',
        total: projectBase.filter((entry) => entry.projects.length === 0).length,
        cells: matrixKinds.map((item) => projectBase.filter((entry) => entry.projects.length === 0 && entry.kind === item.key).length),
      };

      // 数据质量：直观看出哪些条目还缺东西。
      const gaps = [
        { key: 'no-project', label: '未归属项目', count: entries.filter((entry) => entry.projects.length === 0).length, samples: entries.filter((entry) => entry.projects.length === 0) },
        { key: 'no-tag', label: '没有标签', count: entries.filter((entry) => !(entry.tags ?? []).length).length, samples: entries.filter((entry) => !(entry.tags ?? []).length) },
        { key: 'no-excerpt', label: '没有摘要', count: entries.filter((entry) => !entry.excerpt).length, samples: entries.filter((entry) => !entry.excerpt) },
        { key: 'no-status', label: '没标状态', count: entries.filter((entry) => !entry.status).length, samples: entries.filter((entry) => !entry.status) },
      ].filter((item) => item.count > 0);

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

      const sectionItems = [
        ['today', '今日'],
        ['overview', '总览'],
        ['entries', '条目'],
        ['projects', '项目'],
        ['kinds', '类型'],
        ['time', '时间'],
        ['tags', '标签'],
        ['quality', '质量'],
      ];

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
          h(KpiCard, { label: '标签', value: tagTotal, hint: `置顶 ${pinned} 条` }),
        ),
        h(
          'div',
          { className: 'erw-grid2' },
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
              h('span', { className: 'erw-card-sub' }, month ? `已锁定 ${month}` : '按月统计，点柱锁定月份'),
            ),
            timeline.length
              ? h(MonthBars, { data: timeline, active: month, onPick: toggleMonth })
              : h('div', { className: 'erw-empty' }, '暂无时间数据'),
          ),
        ),
        h(
          'div',
          { className: 'erw-grid2' },
          h(
            'div',
            { className: 'erw-panel-card' },
            h(
              'div',
              { className: 'erw-card-head' },
              h('span', { className: 'erw-card-title' }, '项目规模'),
              h('span', { className: 'erw-card-sub' }, '当前筛选下的条目数'),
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
              h('span', { className: 'erw-card-sub' }, tag ? `已选「${tag}」` : '前 10 个'),
            ),
            tagRows.length
              ? h(HBars, { rows: tagRows, max: tagRows[0].count, active: tag, unit: ' 次' })
              : h('div', { className: 'erw-empty' }, '当前筛选下没有标签'),
          ),
        ),
        h(
          'div',
          { className: 'erw-grid2' },
          h(
            'div',
            { className: 'erw-panel-card' },
            h(
              'div',
              { className: 'erw-card-head' },
              h('span', { className: 'erw-card-title' }, '状态分布'),
              h('span', { className: 'erw-card-sub' }, `${statusRows.length} 种状态`),
            ),
            statusRows.length
              ? h('div', { className: 'erw-pills' }, statusRows.map(([status, count]) => h('span', { key: status, className: 'erw-pill' }, h('span', null, status), h('b', null, String(count)))))
              : h('div', { className: 'erw-empty' }, '暂无状态'),
          ),
          h(
            'div',
            { className: 'erw-panel-card' },
            h(
              'div',
              { className: 'erw-card-head' },
              h('span', { className: 'erw-card-title' }, '近期活跃'),
              h('span', { className: 'erw-card-sub' }, '近 12 周按天'),
            ),
            h(Heatmap, { days: heatDays }),
          ),
        ),
      );

      const entryKeyOf = (entry) => String(entry?.id || entry?.path || '');
      const togglePick = (entry) => {
        const key = entryKeyOf(entry);
        if (!key) return;
        setPickedKeys((prev) => {
          const next = new Set(prev);
          if (next.has(key)) next.delete(key);
          else next.add(key);
          return next;
        });
      };
      const quotePicked = () => {
        const list = sorted.filter((entry) => pickedKeys.has(entryKeyOf(entry)));
        if (!list.length) return;
        const done = insertRefChips(entryChipsOf(list), () => {});
        if (done > 0) {
          notifyUser?.(`已引用 ${done} 个条目到对话`);
          setPickedKeys(new Set());
          setPickMode(false);
        } else {
          notifyUser?.('未能插入引用：请确认对话输入框可用');
        }
      };

      const entriesView = h(
        'div',
        { className: 'erw-dash-col' },
        h(
          'div',
          { className: 'erw-ctl-row' },
          h('span', { className: 'erw-card-sub' }, `共 ${sorted.length} 条，点条目看正文`),
          h('span', { style: { flex: 1 } }),
          h('button', {
            type: 'button',
            className: 'erw-chip',
            'data-active': String(pickMode),
            title: '多选条目，一次引用多个',
            onClick: () => {
              setPickMode((prev) => !prev);
              setPickedKeys(new Set());
            },
          }, pickMode ? '取消多选' : '多选'),
          pickMode && pickedKeys.size
            ? h('button', { type: 'button', className: 'erw-chip', 'data-primary': 'true', onClick: quotePicked }, `引用选中 ${pickedKeys.size} 个`)
            : null,
          h(
            'select',
            { className: 'erw-select erw-ctl-select', value: sort, 'aria-label': '排序方式', onChange: (event) => setSort(event.target.value) },
            h('option', { value: 'updated' }, '最近更新'),
            h('option', { value: 'created' }, '最近创建'),
            h('option', { value: 'title' }, '按标题'),
          ),
        ),
        visible.length
          ? visible.map((entry) => h(EntryRow, {
              key: entry.path,
              entry,
              onOpen: onOpenEntry,
              showProject: true,
              pickMode,
              picked: pickedKeys.has(entryKeyOf(entry)),
              onTogglePick: togglePick,
            }))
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

      const kindsView = h(
        'div',
        { className: 'erw-dash-col' },
        h(
          'div',
          { className: 'erw-panel-card' },
          h(
            'div',
            { className: 'erw-card-head' },
            h('span', { className: 'erw-card-title' }, '类型 × 项目'),
            h('span', { className: 'erw-card-sub' }, '行是项目，列是条目类型，格子里是该组合的条数'),
          ),
          matrixKinds.length
            ? h(
                'table',
                { className: 'erw-matrix' },
                h(
                  'thead',
                  null,
                  h(
                    'tr',
                    null,
                    h('th', null, '项目'),
                    matrixKinds.map((item) => h('th', { key: item.key }, item.label)),
                    h('th', null, '合计'),
                  ),
                ),
                h(
                  'tbody',
                  null,
                  [...matrixRows, matrixNone].map((row) => h(
                    'tr',
                    { key: row.key },
                    h('td', { title: row.label }, row.label),
                    row.cells.map((count, index) => h('td', {
                      key: index,
                      'data-zero': String(count === 0),
                      style: count ? { background: `color-mix(in srgb, ${kindColor(matrixKinds[index].key)} ${Math.min(70, 12 + count * 6)}%, transparent)` } : undefined,
                    }, count || '')),
                    h('td', null, row.total),
                  )),
                ),
              )
            : h('div', { className: 'erw-empty' }, '暂无数据'),
        ),
        h(
          'div',
          { className: 'erw-panel-card' },
          h('div', { className: 'erw-card-head' }, h('span', { className: 'erw-card-title' }, '每种类型的最近更新')),
          kindRows.length
            ? h('div', { className: 'erw-dash-col' }, kindRows.map((row) => {
                const latest = kindBase.filter((entry) => entry.kind === row.key).slice().sort(byUpdatedDesc)[0];
                return h(
                  'button',
                  {
                    key: row.key,
                    type: 'button',
                    className: 'erw-hbar',
                    onClick: () => toggleKind(row.key),
                    'data-active': String(kind === row.key),
                  },
                  h(
                    'div',
                    { className: 'erw-hbar-top' },
                    h('span', { className: 'erw-swatch', style: { background: row.color } }),
                    h('span', { className: 'erw-hbar-name' }, row.label),
                    h('span', { className: 'erw-hbar-num' }, `${row.count} 条 · ${latest ? formatTime(latest.updated) : '—'}`),
                  ),
                  h('span', { className: 'erw-work-note', style: { textIndent: 14, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } },
                    latest ? splitTitle(latest.title || latest.name, latest.kind).main : ''),
                );
              }))
            : h('div', { className: 'erw-empty' }, '暂无数据'),
        ),
      );

      const timeView = h(
        'div',
        { className: 'erw-dash-col' },
        h(
          'div',
          { className: 'erw-panel-card' },
          h(
            'div',
            { className: 'erw-card-head' },
            h('span', { className: 'erw-card-title' }, '按月更新'),
            h('span', { className: 'erw-card-sub' }, month ? `已锁定 ${month}（再点取消）` : '点柱锁定月份'),
          ),
          timeline.length
            ? h(MonthBars, { data: timeline, active: month, onPick: toggleMonth })
            : h('div', { className: 'erw-empty' }, '暂无时间数据'),
        ),
        h(
          'div',
          { className: 'erw-grid2' },
          h(
            'div',
            { className: 'erw-panel-card' },
            h('div', { className: 'erw-card-head' }, h('span', { className: 'erw-card-title' }, '近 12 周')),
            h(MonthBars, { data: weeks.map((item) => ({ key: item.key, count: item.count })), active: '', onPick: () => {} }),
          ),
          h(
            'div',
            { className: 'erw-panel-card' },
            h('div', { className: 'erw-card-head' }, h('span', { className: 'erw-card-title' }, '按天活跃')),
            h(Heatmap, { days: heatDays }),
          ),
        ),
      );

      const tagsView = h(
        'div',
        { className: 'erw-dash-col' },
        h(
          'div',
          { className: 'erw-panel-card' },
          h(
            'div',
            { className: 'erw-card-head' },
            h('span', { className: 'erw-card-title' }, `标签排行（${tagRanking.length} 个）`),
            h('span', { className: 'erw-card-sub' }, tag ? `已选「${tag}」，再点取消` : '点条筛选'),
          ),
          tagRanking.length
            ? h(HBars, {
                rows: tagRanking.slice(0, 24).map(([key, count]) => ({ key, label: key, count, onPick: () => setTag(tag === key ? '' : key) })),
                max: tagRanking[0][1],
                active: tag,
                unit: ' 次',
              })
            : h('div', { className: 'erw-empty' }, '当前筛选下没有标签'),
        ),
        tag
          ? h(
              'div',
              { className: 'erw-dash-col' },
              h('div', { className: 'erw-card-sub' }, `带「${tag}」的条目（${filtered.length}）`),
              filtered.length
                ? filtered.slice(0, 30).map((entry) => h(EntryRow, { key: entry.path, entry, onOpen: onOpenEntry, showProject: true }))
                : h('div', { className: 'erw-empty' }, '没有条目'),
            )
          : null,
      );

      const qualityView = h(
        'div',
        { className: 'erw-dash-col' },
        h(
          'div',
          { className: 'erw-kpis' },
          h(KpiCard, { label: '有摘要', value: percent(withExcerpt, filtered.length), hint: `${withExcerpt} 条` }),
          h(KpiCard, { label: '有标签', value: percent(withTags, filtered.length), hint: `${withTags} 条` }),
          h(KpiCard, { label: '置顶', value: pinned, hint: '优先阅读' }),
        ),
        gaps.length
          ? gaps.map((gap) => h(
              'div',
              { key: gap.key, className: 'erw-panel-card' },
              h(
                'div',
                { className: 'erw-card-head' },
                h('span', { className: 'erw-card-title' }, gap.label),
                h('span', { className: 'erw-card-sub' }, `${gap.count} 条`),
              ),
              h('div', { className: 'erw-pills' }, gap.samples.slice(0, 8).map((entry) => h(
                'button',
                {
                  key: entry.path,
                  type: 'button',
                  className: 'erw-pill',
                  title: entry.path,
                  style: { maxWidth: 220, overflow: 'hidden', textOverflow: 'ellipsis' },
                  onClick: () => onOpenEntry(entry),
                },
                splitTitle(entry.title || entry.name, entry.kind).main,
              ))),
              gap.count > gap.samples.slice(0, 8).length
                ? h('div', { className: 'erw-card-sub' }, `……另有 ${gap.count - gap.samples.slice(0, 8).length} 条`)
                : null,
            ))
          : h('div', { className: 'erw-panel-card' }, h('div', { className: 'erw-empty' }, '所有条目都有项目、标签、摘要与状态')),
      );

      const content = section === 'overview'
        ? overview
        : section === 'today'
          ? h(TodayView, { onOpenEntry: onOpenEntry })
          : section === 'entries'
          ? entriesView
          : section === 'projects'
            ? projectsView
            : section === 'kinds'
              ? kindsView
              : section === 'time'
                ? timeView
                : section === 'tags'
                  ? tagsView
                  : qualityView;

      return h(
        'div',
        { className: 'erw-dash' },
        h(
          'div',
          { className: 'erw-dash-rail' },
          sectionItems.map(([value, label]) => h(
            'button',
            {
              key: value,
              type: 'button',
              role: 'tab',
              'aria-selected': String(section === value),
              className: 'erw-rail-item',
              'data-active': String(section === value),
              onClick: () => setSection(value),
            },
            label,
          )),
        ),
        h(
          'div',
          { className: 'erw-dash-main' },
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
            h('span', { className: 'erw-card-sub' }, `筛出 ${filtered.length} / ${entries.length} 条`),
            h('span', { style: { flex: 1 } }),
          ),
          h('div', { className: 'erw-dash-scroll' }, content),
        ),
      );
    }
    /** 项目详情：项目概况 + 类型分布 + 可读条目卡片（标题去前缀、摘要、标签、状态）。 */
    function ProjectView(props) {
      const { project, onBack, onOpenItem, dirs, statusMap, candidates, dirBusy, onSaveDirs } = props;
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
        h('div', { className: 'erw-dir-editor', style: { borderTop: 'none', paddingTop: 0 } },
          h('div', { className: 'erw-card-head' },
            h('span', { className: 'erw-card-title', style: { fontSize: 11.5 } }, '工程目录'),
            h('span', { className: 'erw-card-sub' }, (dirs ?? []).length ? `${dirs.length} 个目录` : '')),
          h(ProjectDirEditor, {
            projectName: project.name,
            dirs: dirs ?? [],
            statusMap,
            candidates,
            busy: dirBusy,
            onChange: (next) => onSaveDirs(project.name, next),
          })),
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

    /** 笔记模板体检：`知识-` 条目应有「摘要 / 正文 / 关联」三节。 */
    function templateIssues(entry) {
      // 置顶的导航类条目（如「知识库全局说明」）本来就不是知识笔记，不套模板
      if (!entry || entry.kind !== 'note' || entry.pinned) return [];
      const heads = Array.isArray(entry.headings) ? entry.headings : [];
      const issues = [];
      if (!heads.includes('摘要')) issues.push('缺摘要节');
      if (!heads.includes('正文')) issues.push('缺正文节');
      if (!heads.includes('关联')) issues.push('缺关联节');
      return issues;
    }

    /** 按文件相对路径反查分析结果里的条目（文件树给的是 `Knowledge/...`，分析给的是去掉前缀的相对路径）。 */
    function findEntryByPath(analysis, path) {
      const target = String(path ?? '').replace(/\\/g, '/');
      for (const entry of analysis?.knowledge?.entries ?? []) {
        const full = docPath(entry);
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
              sourceMeta: {
                authors: entry?.authors ?? '',
                venue: entry?.venue ?? '',
                year: entry?.year ?? '',
                doi: entry?.doi ?? '',
              },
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
.erw-dash { display: grid; grid-template-columns: 118px minmax(0, 1fr); gap: 10px; flex: 1; min-height: 0; }
.erw-dash-rail { display: flex; flex-direction: column; gap: 2px; padding-right: 8px; border-right: 1px solid var(--dsw-alias-border-l2); }
.erw-rail-item { text-align: left; font: inherit; font-size: 11.5px; padding: 5px 8px; border: none; border-left: 2px solid transparent; border-radius: 0 7px 7px 0; background: transparent; color: var(--dsw-alias-label-secondary); cursor: pointer; white-space: nowrap; }
.erw-rail-item:hover { background: var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-layer-1)); color: var(--dsw-alias-label-primary); }
.erw-rail-item[data-active="true"] { border-left-color: #3b82f6; background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary); font-weight: 600; }
.erw-dash-main { display: flex; flex-direction: column; gap: 8px; min-height: 0; min-width: 0; }
.erw-grid2 { display: grid; grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); gap: 8px; align-items: stretch; }
.erw-matrix { width: 100%; border-collapse: collapse; table-layout: fixed; font-size: 11px; }
.erw-matrix th, .erw-matrix td { border-bottom: 1px solid var(--dsw-alias-border-l2); padding: 4px 6px; text-align: right; white-space: nowrap; }
.erw-matrix th:first-child, .erw-matrix td:first-child { width: 232px; text-align: left; overflow: hidden; text-overflow: ellipsis; }
.erw-matrix thead th { color: var(--dsw-alias-label-secondary); font-weight: 500; }
.erw-matrix td[data-zero="true"] { color: var(--dsw-alias-label-secondary); opacity: .4; }
@media (max-width: 860px) {
  .erw-dash { grid-template-columns: 1fr; }
  .erw-dash-rail { flex-direction: row; overflow-x: auto; padding: 0 0 6px; border-right: none; border-bottom: 1px solid var(--dsw-alias-border-l2); }
}
.erw-dir-row { display: flex; flex-direction: column; gap: 3px; padding: 5px 0; border-bottom: 1px solid var(--dsw-alias-border-l2); }
.erw-dir-name { font-size: 11px; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.erw-dir-status { font-size: 10px; color: var(--dsw-alias-label-secondary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.erw-dir-item { display: flex; align-items: center; gap: 6px; font-size: 10.5px; }
.erw-dir-item-path { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--dsw-alias-label-primary); }
.erw-dir-del { border: none; background: transparent; cursor: pointer; color: var(--dsw-alias-label-secondary); font-size: 13px; line-height: 1; padding: 0 2px; }
.erw-dir-del:hover { color: var(--dsw-alias-state-error-primary); }
.erw-dir-add { display: flex; gap: 4px; align-items: center; }
.erw-dir-add input { flex: 1; min-width: 0; }
.erw-gap-row { display: flex; flex-direction: column; gap: 4px; padding: 4px 0; border-bottom: 1px dashed var(--dsw-alias-border-l2); }
.erw-gap-row:last-child { border-bottom: none; }
.erw-gap-head { display: flex; align-items: baseline; gap: 8px; }
.erw-gap-label { flex: 1; font-size: 11.5px; font-weight: 600; }
.erw-gap-count { font-size: 10.5px; color: var(--dsw-alias-label-secondary); font-variant-numeric: tabular-nums; }
`;
    /** 记录视图：写日志/知识要点，按周汇总日志生成周报，导入文件为条目。 */
    function RecordView(props) {
      const {
        onBack, tab, setTab, journal, setJournal, projects, busy, message, onSave,
        aiBusy, aiMessage, onAiJournal, onAiWeekly,
        projectDir, projectDirCount, onPullDigest,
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
                h('label', null, '工程目录（可选，用来拉取进展）'),
                projectDir
                  ? h('div', { className: 'erw-row-actions' },
                      h('span', {
                        className: 'erw-dir-status',
                        title: projectDir,
                        style: { flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
                      }, projectDirCount > 1 ? `${projectDirCount} 个目录：${projectDir}` : projectDir),
                      h('button', { type: 'button', className: 'erw-chip', onClick: onPullDigest, disabled: aiBusy }, aiBusy ? '梳理中…' : '拉取项目进展'))
                  : h('span', { className: 'erw-dir-status' }, journal.project
                      ? '该项目还没绑定工程目录：标题栏齿轮 → 项目目录'
                      : '先选一个项目')),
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
        dirRows, dirsDraft, dirInput, candidates, onDirInput, onAddDir, onRemoveDir,
      } = props;
      const boundSummary = Object.entries(dirsDraft ?? {})
        .map(([name, value]) => ({ name, count: (Array.isArray(value) ? value : [value]).filter(Boolean).length }))
        .filter((row) => row.count > 0);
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
        h('div', { className: 'erw-section' }, '项目目录'),
        h(
          'div',
          { className: 'erw-notice' },
          '项目目录已移到「项目」视图：左侧「科研工作台」→ 项目，在项目卡片里直接绑定或解绑，改完立即生效。这里只显示当前绑定情况。',
        ),
        boundSummary.length
          ? h('div', { className: 'erw-dash-col' }, boundSummary.map((row) => h(
              'div',
              { key: row.name, className: 'erw-dir-item' },
              h('span', { className: 'erw-dir-item-path', title: row.name }, row.name),
              h('span', { className: 'erw-dir-status' }, `${row.count} 个目录`),
            )))
          : h('div', { className: 'erw-dir-status' }, '还没有项目绑定工程目录'),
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
      if (/HTTP 404|not found/i.test(text)) return '接口不存在：Host 可能是旧版本，重启 DSH 后再试';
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

    /* ------------------------------------------------------------ 主面板工作台 */

    /** Markdown 正文与公式排版：左右两个面板都要用，单独成表，避免只给一个面板注入。 */
    const MD_CSS = `
.erw-md { flex: 1; min-height: 0; overflow-y: auto; font-size: 12.5px; line-height: 1.72; }
.erw-md h1, .erw-md h2, .erw-md h3, .erw-md h4 { margin: 12px 0 5px; line-height: 1.35; }
.erw-md h1 { font-size: 16px; }
.erw-md h2 { font-size: 14.5px; }
.erw-md h3 { font-size: 13.5px; }
.erw-md h4 { font-size: 12.5px; }
.erw-md p { margin: 6px 0; }
.erw-md ul, .erw-md ol { margin: 6px 0; padding-left: 20px; }
.erw-md li { margin: 2px 0; }
.erw-md code { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 11.5px; padding: 1px 4px; border-radius: 4px; background: var(--dsw-alias-bg-layer-2, rgba(127,127,127,.14)); }
.erw-md pre { margin: 8px 0; padding: 9px 11px; border-radius: 8px; background: var(--dsw-alias-bg-layer-2, rgba(127,127,127,.12)); overflow-x: auto; }
.erw-md pre code { padding: 0; background: transparent; font-size: 11.5px; line-height: 1.6; }
.erw-md blockquote { margin: 8px 0; padding: 4px 10px; border-left: 3px solid var(--dsw-alias-border-l2); color: var(--dsw-alias-label-secondary); }
.erw-md table { border-collapse: collapse !important; margin: 8px 0; font-size: 11.5px; width: 100%; table-layout: auto; }
.erw-md table th, .erw-md table td { border: 1px solid var(--dsw-alias-border-l2, rgba(127,127,127,.45)) !important; padding: 4px 8px; text-align: left; word-break: break-word; }
.erw-md th { background: var(--dsw-alias-bg-layer-2, rgba(127,127,127,.12)); }
.erw-md a { color: var(--dsw-alias-brand-primary); text-decoration: none; }
.erw-md a:hover { text-decoration: underline; }
.erw-md hr { border: none; border-top: 1px solid var(--dsw-alias-border-l2); margin: 10px 0; }
.erw-tex { font-family: "Cambria Math", "Latin Modern Math", "Times New Roman", serif; font-size: 1.05em; line-height: 1.5; }
.erw-tex-block { display: block; margin: 8px 0; padding: 8px 10px; overflow-x: auto; text-align: center; background: var(--dsw-alias-bg-layer-2, rgba(127,127,127,.08)); border-radius: 8px; }
.erw-tex-frac { display: inline-flex; flex-direction: column; vertical-align: middle; text-align: center; margin: 0 2px; line-height: 1.15; }
.erw-tex-num { padding: 0 3px; border-bottom: 1px solid currentColor; }
.erw-tex-den { padding: 0 3px; }
.erw-tex-sup { font-size: .72em; vertical-align: super; }
.erw-tex-sub { font-size: .72em; vertical-align: sub; }
.erw-tex-sqrt { display: inline-flex; align-items: stretch; }
.erw-tex-radical { margin-right: 1px; }
.erw-tex-radicand { border-top: 1px solid currentColor; padding: 0 2px; }
.erw-tex-accent { position: relative; }
.erw-tex-mark { position: absolute; left: 50%; top: -.62em; transform: translateX(-50%); font-size: .8em; }
`;

    const WORK_CSS = `
.erw-work { display: flex; flex-direction: column; gap: 10px; height: 100%; box-sizing: border-box; padding: 14px 16px 16px; color: var(--dsw-alias-label-primary); font-size: 12px; }
.erw-work-head { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.erw-work-title { font-size: 15px; font-weight: 700; }
.erw-work-ver { font-size: 10px; color: var(--dsw-alias-label-secondary); opacity: .75; }
.erw-work-stat { font-size: 11.5px; color: var(--dsw-alias-label-secondary); font-variant-numeric: tabular-nums; }
.erw-work-chip { font-size: 11px; line-height: 18px; padding: 2px 10px; border: 1px solid transparent; border-radius: 999px; background: rgba(127,127,127,.10); color: var(--dsw-alias-label-secondary); cursor: pointer; font-family: inherit; white-space: nowrap; transition: background .12s ease, color .12s ease, border-color .12s ease; }
.erw-work-chip:hover { color: var(--dsw-alias-label-primary); background: rgba(127,127,127,.18); }
.erw-work-chip[data-active="true"] { color: #fff; border-color: #3b82f6; background: #3b82f6; font-weight: 500; }
.erw-work-layout { flex: 1; min-height: 0; display: grid; grid-template-columns: minmax(300px, 36%) 1fr; gap: 12px; }
.erw-work-col { display: flex; flex-direction: column; min-height: 0; gap: 6px; }
.erw-work-rows { flex: 1; min-height: 0; overflow-y: auto; display: flex; flex-direction: column; gap: 6px; padding-right: 2px; }
.erw-work-card { display: flex; flex-direction: column; gap: 4px; width: 100%; min-height: 128px; box-sizing: border-box; text-align: left; padding: 8px 10px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 9px; background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary); font: inherit; cursor: pointer; }
.erw-work-card:hover { border-color: var(--dsw-alias-brand-primary); }
.erw-work-card[data-selected="true"] { border-color: var(--dsw-alias-brand-primary); background: var(--dsw-alias-interactive-bg-active, var(--dsw-alias-bg-layer-2)); }
.erw-work-card-top { display: flex; align-items: center; gap: 5px; min-width: 0; font-size: 10.5px; color: var(--dsw-alias-label-secondary); }
.erw-work-card-title { font-size: 12.5px; font-weight: 600; line-height: 1.4; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.erw-work-card-excerpt { font-size: 11px; line-height: 1.5; color: var(--dsw-alias-label-secondary); display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.erw-work-card-meta { display: flex; align-items: center; gap: 5px; flex-wrap: nowrap; overflow: hidden; font-size: 10px; color: var(--dsw-alias-label-secondary); }
/* 主面板只注入 WORK_CSS，这几类在别处定义，这里补一份避免样式缺失 */
.erw-kind-dot { flex: 0 0 auto; width: 7px; height: 7px; border-radius: 2px; }
.erw-entry-cat { padding: 0 5px; border-radius: 4px; border: 1px solid var(--dsw-alias-border-l2); }
.erw-pill { display: inline-flex; align-items: baseline; gap: 4px; font-size: 10px; padding: 2px 7px; border-radius: 999px; border: 1px solid var(--dsw-alias-border-l2); color: var(--dsw-alias-label-secondary); white-space: nowrap; }
.erw-pill b { font-weight: 600; color: var(--dsw-alias-label-primary); font-variant-numeric: tabular-nums; }
.erw-work-append { display: flex; flex-direction: column; gap: 5px; border-top: 1px solid var(--dsw-alias-border-l2); padding-top: 8px; }
.erw-work-body { flex: 1; min-height: 0; display: grid; grid-template-columns: 104px minmax(0, 1fr); gap: 12px; }
.erw-work-rail { display: flex; flex-direction: column; gap: 2px; padding-right: 8px; border-right: 1px solid var(--dsw-alias-border-l2); }
.erw-work-main { min-width: 0; min-height: 0; display: flex; flex-direction: column; gap: 8px; }
.erw-work-entries { flex: 1; min-height: 0; display: flex; flex-direction: column; gap: 8px; }
.erw-work-analysis { flex: 1; min-height: 0; overflow-y: auto; display: flex; flex-direction: column; gap: 8px; padding-right: 2px; }
.erw-work-grid { flex: 1; min-height: 0; overflow-y: auto; display: grid; grid-template-columns: repeat(auto-fill, minmax(320px, 1fr)); gap: 8px; align-content: start; padding-right: 2px; }
.erw-work-project { display: flex; flex-direction: column; gap: 6px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 9px; background: var(--dsw-alias-bg-layer-1); padding: 9px 10px; }
.erw-work-project-head { display: flex; align-items: baseline; gap: 8px; width: 100%; padding: 0; border: none; background: transparent; color: var(--dsw-alias-label-primary); font: inherit; text-align: left; cursor: pointer; }
.erw-work-project-head:hover .erw-work-project-name { color: #3b82f6; }
.erw-work-project-name { flex: 1; min-width: 0; font-size: 12.5px; font-weight: 600; line-height: 1.4; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.erw-work-project-meta { flex: 0 0 auto; font-size: 10.5px; color: var(--dsw-alias-label-secondary); font-variant-numeric: tabular-nums; }
.erw-dir-editor { display: flex; flex-direction: column; gap: 4px; border-top: 1px dashed var(--dsw-alias-border-l2); padding-top: 6px; }
.erw-picker-mask { position: fixed; inset: 0; z-index: 4000; background: rgba(0,0,0,.32); display: flex; align-items: center; justify-content: center; padding: 24px; }
.erw-picker { display: flex; flex-direction: column; gap: 8px; width: min(520px, 100%); max-height: min(560px, 100%); box-sizing: border-box; padding: 12px 14px; border-radius: 12px; background: var(--dsw-alias-bg-layer-1, #fff); border: 1px solid var(--dsw-alias-border-l2); box-shadow: 0 18px 48px rgba(0,0,0,.28); }
.erw-picker-head { display: flex; align-items: center; gap: 8px; }
.erw-picker-title { font-size: 13px; font-weight: 700; }
.erw-picker-path { font-size: 11px; color: var(--dsw-alias-label-secondary); font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.erw-picker-list { flex: 1; min-height: 180px; max-height: 360px; overflow-y: auto; display: flex; flex-direction: column; gap: 2px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 8px; padding: 4px; }
.erw-picker-item { display: flex; align-items: center; gap: 6px; width: 100%; padding: 5px 8px; border: none; border-radius: 6px; background: transparent; color: var(--dsw-alias-label-primary); font: inherit; font-size: 12px; text-align: left; cursor: pointer; }
.erw-picker-item:hover { background: rgba(127,127,127,.12); }
.erw-picker-icon { flex: 0 0 auto; width: 16px; text-align: center; }
.erw-picker-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.erw-picker-foot { display: flex; align-items: center; gap: 6px; }
.erw-dir-dot { flex: 0 0 auto; width: 6px; height: 6px; border-radius: 999px; }
@media (max-width: 900px) {
  .erw-work-layout { grid-template-columns: 1fr; grid-template-rows: minmax(180px, 40%) 1fr; }
  .erw-work-body { grid-template-columns: 1fr; }
  .erw-work-rail { flex-direction: row; overflow-x: auto; padding: 0 0 6px; border-right: none; border-bottom: 1px solid var(--dsw-alias-border-l2); }
}
`;

    /** 去掉 frontmatter：详情按正文渲染，元信息已经在下面的字段网格里展示。 */
    function stripFrontmatter(text) {
      return String(text ?? '').replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '').trim();
    }

    /** 文件预览用：拆出 frontmatter 键值对与正文，正文交给 Markdown 渲染。 */
    const FRONTMATTER_KEYS = ['id', 'kind', 'title', 'status', 'project', 'projects', 'tags', 'created', 'updated'];
    function splitDoc(text) {
      const source = String(text ?? '');
      const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(source);
      if (!match) return { meta: [], body: source };
      const meta = [];
      for (const line of match[1].split(/\r?\n/)) {
        const kv = /^([A-Za-z_][\w-]*):\s*(.+)$/.exec(line.trim());
        if (kv && FRONTMATTER_KEYS.includes(kv[1])) {
          const value = kv[2].trim().replace(/^["']|["']$/g, '');
          meta.push([kv[1], value]);
        }
      }
      return { meta, body: source.slice(match[0].length) };
    }

    /* ---------------------------------------------------------------- 数学公式 */

    const TEX_GREEK = {
      alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ε', varepsilon: 'ε', zeta: 'ζ',
      eta: 'η', theta: 'θ', vartheta: 'ϑ', iota: 'ι', kappa: 'κ', lambda: 'λ', mu: 'μ', nu: 'ν',
      xi: 'ξ', pi: 'π', rho: 'ρ', sigma: 'σ', tau: 'τ', upsilon: 'υ', phi: 'φ', varphi: 'φ',
      chi: 'χ', psi: 'ψ', omega: 'ω', Gamma: 'Γ', Delta: 'Δ', Theta: 'Θ', Lambda: 'Λ', Xi: 'Ξ',
      Pi: 'Π', Sigma: 'Σ', Upsilon: 'Υ', Phi: 'Φ', Psi: 'Ψ', Omega: 'Ω',
    };
    const TEX_SYMBOLS = {
      times: '×', cdot: '·', div: '÷', pm: '±', mp: '∓', ast: '∗', star: '⋆', circ: '∘',
      approx: '≈', neq: '≠', leq: '≤', geq: '≥', le: '≤', ge: '≥', ll: '≪', gg: '≫',
      equiv: '≡', sim: '∼', simeq: '≃', propto: '∝', infty: '∞', partial: '∂', nabla: '∇',
      sum: '∑', prod: '∏', int: '∫', oint: '∮',
      rightarrow: '→', to: '→', leftarrow: '←', Rightarrow: '⇒', Leftarrow: '⇐', leftrightarrow: '↔',
      forall: '∀', exists: '∃', in: '∈', notin: '∉', subset: '⊂', supset: '⊃', cup: '∪', cap: '∩',
      emptyset: '∅', angle: '∠', perp: '⊥', parallel: '∥', ldots: '…', dots: '…', cdots: '⋯', vdots: '⋮',
      alpha: 'α', percent: '%', degree: '°',
    };
    const TEX_SPACES = { ',': '\u2009', ';': '\u2005', ':': '\u2004', '!': '', ' ': ' ', quad: '\u2003', qquad: '\u2003\u2003' };
    const TEX_ACCENTS = { dot: '\u0307', ddot: '\u0308', bar: '\u0304', vec: '\u20d7', hat: '\u0302', tilde: '\u0303' };

    /** 读取一个 TeX 组：`{...}`、`\命令` 或单字符。 */
    function readTexGroup(src, at) {
      let i = at;
      if (src[i] === '{') {
        let depth = 1;
        let out = '';
        i += 1;
        while (i < src.length) {
          const ch = src[i];
          if (ch === '{') depth += 1;
          else if (ch === '}') {
            depth -= 1;
            if (depth === 0) {
              i += 1;
              break;
            }
          }
          out += ch;
          i += 1;
        }
        return { value: out, next: i };
      }
      if (src[i] === '\\') {
        const m = /^\\([A-Za-z]+|[,;:! ])/.exec(src.slice(i));
        if (m) return { value: m[0], next: i + m[0].length };
      }
      return { value: src[i] ?? '', next: i + 1 };
    }

    /** 迷你 TeX：常见命令转成 React 节点（分式 / 根号 / 上下标 / 希腊字母 / 运算符）。未知命令原样降级。 */
    function renderTex(src, prefix) {
      const nodes = [];
      const text = String(src ?? '');
      let i = 0;
      let seq = 0;
      let buffer = '';
      const key = () => `${prefix}-m${seq++}`;
      const flush = () => {
        if (buffer) {
          nodes.push(buffer);
          buffer = '';
        }
      };
      while (i < text.length) {
        const ch = text[i];
        if (ch === '\\') {
          const m = /^\\([A-Za-z]+|[,;:! ])/.exec(text.slice(i));
          if (!m) {
            buffer += ch;
            i += 1;
            continue;
          }
          const command = m[1];
          i += m[0].length;
          flush();
          if (command === 'frac') {
            const a = readTexGroup(text, i);
            i = a.next;
            const b = readTexGroup(text, i);
            i = b.next;
            nodes.push(h(
              'span',
              { key: key(), className: 'erw-tex-frac' },
              h('span', { className: 'erw-tex-num' }, renderTex(a.value, key())),
              h('span', { className: 'erw-tex-den' }, renderTex(b.value, key())),
            ));
            continue;
          }
          if (command === 'sqrt') {
            const g = readTexGroup(text, i);
            i = g.next;
            nodes.push(h(
              'span',
              { key: key(), className: 'erw-tex-sqrt' },
              h('span', { className: 'erw-tex-radical' }, '√'),
              h('span', { className: 'erw-tex-radicand' }, renderTex(g.value, key())),
            ));
            continue;
          }
          if (command === 'text' || command === 'mathrm' || command === 'mathbf' || command === 'mathit' || command === 'operatorname') {
            const g = readTexGroup(text, i);
            i = g.next;
            const style = command === 'mathbf'
              ? { fontWeight: 700 }
              : command === 'mathit'
                ? { fontStyle: 'italic' }
                : { fontStyle: 'normal' };
            nodes.push(h('span', { key: key(), style }, g.value));
            continue;
          }
          if (TEX_ACCENTS[command]) {
            const g = readTexGroup(text, i);
            i = g.next;
            nodes.push(h('span', { key: key(), className: 'erw-tex-accent' }, renderTex(g.value, key()), h('span', { className: 'erw-tex-mark' }, TEX_ACCENTS[command])));
            continue;
          }
          if (command === 'left' || command === 'right' || command === 'big' || command === 'Big' || command === 'bigl' || command === 'bigr') {
            continue;
          }
          if (TEX_SPACES[command] !== undefined) {
            nodes.push(TEX_SPACES[command]);
            continue;
          }
          if (command === 'lbrace' || command === '{') {
            nodes.push('{');
            continue;
          }
          if (command === 'rbrace' || command === '}') {
            nodes.push('}');
            continue;
          }
          if (TEX_GREEK[command]) {
            nodes.push(TEX_GREEK[command]);
            continue;
          }
          if (TEX_SYMBOLS[command]) {
            nodes.push(TEX_SYMBOLS[command]);
            continue;
          }
          // 未知命令：保留可读名称，避免整条公式变成源码
          nodes.push(command);
          continue;
        }
        if (ch === '^' || ch === '_') {
          i += 1;
          const g = readTexGroup(text, i);
          i = g.next;
          flush();
          nodes.push(h(
            ch === '^' ? 'sup' : 'sub',
            { key: key(), className: ch === '^' ? 'erw-tex-sup' : 'erw-tex-sub' },
            renderTex(g.value, key()),
          ));
          continue;
        }
        if (ch === '{') {
          const g = readTexGroup(text, i);
          i = g.next;
          flush();
          nodes.push(...renderTex(g.value, key()));
          continue;
        }
        if (ch === '}') {
          i += 1;
          continue;
        }
        if (ch === '&') {
          buffer += '\u2003';
          i += 1;
          continue;
        }
        if (ch === '~') {
          buffer += ' ';
          i += 1;
          continue;
        }
        buffer += ch;
        i += 1;
      }
      flush();
      return nodes;
    }

    /** 普通行内 Markdown：代码、粗体、斜体、链接（不含公式）。 */
    function renderPlainInline(text, prefix) {
      const nodes = [];
      let rest = String(text ?? '');
      let index = 0;
      const pattern = /(`[^`]+`)|(\*\*[^*]+\*\*)|(\*[^*\n]+\*)|(!?\[[^\]]*\]\([^)]+\))/;
      while (rest) {
        const match = pattern.exec(rest);
        if (!match) {
          nodes.push(rest);
          break;
        }
        if (match.index > 0) nodes.push(rest.slice(0, match.index));
        const token = match[0];
        const key = `${prefix}-i${index++}`;
        if (token.startsWith('`')) {
          nodes.push(h('code', { key }, token.slice(1, -1)));
        } else if (token.startsWith('**')) {
          nodes.push(h('strong', { key }, token.slice(2, -2)));
        } else if (token.startsWith('*')) {
          nodes.push(h('em', { key }, token.slice(1, -1)));
        } else {
          const link = /\[([^\]]*)\]\(([^)]+)\)/.exec(token);
          if (link && !token.startsWith('!')) {
            nodes.push(h('a', { key, href: link[2], target: '_blank', rel: 'noreferrer' }, link[1] || link[2]));
          } else if (link) {
            nodes.push(h('span', { key, className: 'erw-work-note' }, '[图片]'));
          } else {
            nodes.push(token);
          }
        }
        rest = rest.slice(match.index + token.length);
      }
      return nodes;
    }

    /** 行内渲染入口：先切出 `$…$` 公式，其余交给普通行内规则。 */
    function renderInline(text, prefix) {
      const source = String(text ?? '');
      if (!source.includes('$')) return renderPlainInline(source, prefix);
      const parts = source.split(/(\$[^$\n]+\$)/g);
      const out = [];
      parts.forEach((part, index) => {
        if (!part) return;
        if (part.length > 2 && part.startsWith('$') && part.endsWith('$')) {
          out.push(h(
            'span',
            { key: `${prefix}-tex${index}`, className: 'erw-tex' },
            renderTex(part.slice(1, -1), `${prefix}-tex${index}`),
          ));
          return;
        }
        out.push(...renderPlainInline(part, `${prefix}-p${index}`));
      });
      return out;
    }

    /** 块级 Markdown：标题、列表、代码块、表格、引用、分割线、段落。够渲染知识条目正文。 */
    /**
     * 块级 Markdown 渲染。
     * @param text - Markdown 正文
     * @param quoteCtx - 可选：提供后每个标题右侧出现「引用本节」，用于把某一小节投进对话
     */
    function renderMarkdown(text, quoteCtx) {
      const lines = String(text ?? '').replace(/\r\n?/g, '\n').split('\n');
      const blocks = [];
      let i = 0;
      let key = 0;
      const nextKey = () => `b${key++}`;
      while (i < lines.length) {
        const line = lines[i];
        if (!line.trim()) {
          i += 1;
          continue;
        }
        if (/^\s*\$\$/.test(line)) {
          const buffer = [];
          let rest = line.trim().replace(/^\$\$/, '');
          if (rest.includes('$$')) {
            buffer.push(rest.slice(0, rest.indexOf('$$')));
            i += 1;
          } else {
            i += 1;
            while (i < lines.length) {
              const closing = lines[i].indexOf('$$');
              if (closing >= 0) {
                buffer.push(lines[i].slice(0, closing));
                i += 1;
                break;
              }
              buffer.push(lines[i]);
              i += 1;
            }
          }
          const texKey = `tex${key++}`;
          blocks.push(h(
            'div',
            { key: nextKey(), className: 'erw-tex-block' },
            h('span', { className: 'erw-tex' }, renderTex(buffer.join(' '), texKey)),
          ));
          continue;
        }
        if (/^```/.test(line.trim())) {
          const buffer = [];
          i += 1;
          while (i < lines.length && !/^```/.test(lines[i].trim())) {
            buffer.push(lines[i]);
            i += 1;
          }
          i += 1;
          blocks.push(h('pre', { key: nextKey() }, h('code', null, buffer.join('\n'))));
          continue;
        }
        const heading = /^(#{1,6})\s+(.*)$/.exec(line);
        if (heading) {
          const level = Math.min(4, heading[1].length);
          const title = heading[2].trim();
          blocks.push(h(
            `h${level}`,
            { key: nextKey(), className: quoteCtx ? 'erw-md-h' : undefined },
            renderInline(title, `h${key}`),
            quoteCtx
              ? h('button', {
                  type: 'button',
                  className: 'erw-md-quote',
                  title: `引用「${title}」到对话`,
                  onClick: (event) => {
                    event.stopPropagation();
                    quoteCtx.onQuoteSection?.(title);
                  },
                }, '引用本节')
              : null,
          ));
          i += 1;
          continue;
        }
        if (/^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/.test(line)) {
          blocks.push(h('hr', { key: nextKey() }));
          i += 1;
          continue;
        }
        if (/^\s*\|/.test(line) && /^\s*\|?[\s:|-]+\|?\s*$/.test(lines[i + 1] ?? '')) {
          const split = (row) => row.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((cell) => cell.trim());
          const head = split(line);
          i += 2;
          const rows = [];
          while (i < lines.length && /^\s*\|/.test(lines[i])) {
            rows.push(split(lines[i]));
            i += 1;
          }
          const tableKey = key;
          blocks.push(h(
            'table',
            { key: nextKey() },
            h('thead', null, h('tr', null, head.map((cell, ci) => h('th', { key: `h${tableKey}-${ci}` }, renderInline(cell, `th${tableKey}-${ci}`))))),
            h('tbody', null, rows.map((row, ri) => h(
              'tr',
              { key: `r${tableKey}-${ri}` },
              row.map((cell, ci) => h('td', { key: `c${tableKey}-${ri}-${ci}` }, renderInline(cell, `td${tableKey}-${ri}-${ci}`))),
            ))),
          ));
          continue;
        }
        if (/^>\s?/.test(line)) {
          const buffer = [];
          while (i < lines.length && /^>\s?/.test(lines[i])) {
            buffer.push(lines[i].replace(/^>\s?/, ''));
            i += 1;
          }
          blocks.push(h('blockquote', { key: nextKey() }, renderInline(buffer.join(' '), `q${key}`)));
          continue;
        }
        const bullet = /^(\s*)([-*+]|\d+[.)])\s+/;
        if (bullet.test(line)) {
          const ordered = /^\s*\d+[.)]\s+/.test(line);
          const items = [];
          while (i < lines.length && bullet.test(lines[i])) {
            items.push(lines[i].replace(bullet, ''));
            i += 1;
          }
          const listKey = key;
          blocks.push(h(
            ordered ? 'ol' : 'ul',
            { key: nextKey() },
            items.map((item, ii) => h('li', { key: `l${listKey}-${ii}` }, renderInline(item, `li${listKey}-${ii}`))),
          ));
          continue;
        }
        const paragraph = [];
        while (i < lines.length && lines[i].trim()
          && !/^```/.test(lines[i].trim())
          && !/^#{1,6}\s/.test(lines[i])
          && !/^>\s?/.test(lines[i])
          && !bullet.test(lines[i])
          && !/^\s*\|/.test(lines[i])) {
          paragraph.push(lines[i].trim());
          i += 1;
        }
        blocks.push(h('p', { key: nextKey() }, renderInline(paragraph.join(' '), `p${key}`)));
      }
      return blocks;
    }

    /* ---------------------------------------------------------------- 投入输入框 */

    /**
     * 把一段 Markdown 作为文件投递进对话输入框（DSH 原生附件通道）。
     *
     * 做法与用户手工粘贴 .md 文件一致：构造一个 File，派发 document 级 paste。
     * ui-conversation 的 file-intake 会在 document 上接住剪贴板文件并加入草稿附件。
     * 插件无法直接写入编辑器草稿（DSH 未开放该 API），这是最接近原生的一条通道。
     *
     * @param name - 附件显示名（自动补 .md）
     * @param text - 文件内容
     * @returns 是否成功派发
     */
    function sendFileToComposer(name, text) {
      try {
        const safe = String(name || '工作台条目')
          .replace(/[\\/:*?"<>|]/g, '-')
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 80) || '工作台条目';
        const fileName = /\.md$/i.test(safe) ? safe : `${safe}.md`;
        const file = new File([String(text ?? '')], fileName, { type: 'text/markdown' });
        const transfer = new DataTransfer();
        transfer.items.add(file);
        const event = new ClipboardEvent('paste', {
          clipboardData: transfer,
          bubbles: true,
          cancelable: true,
        });
        document.dispatchEvent(event);
        return true;
      } catch {
        return false;
      }
    }

    /**
     * 直接插入引用 chip —— 与 DSH 文件树的「@文件」同一条路径。
     *
     * 文件树用的是 `ctx.get('conversation').input.for(actx).insertReference(chip, span)`，
     * 不经过 `@` 菜单，因此不需要用户先敲触发符。span 取当前草稿的 draftRev 与末尾位置，
     * Host 自己做阶段与版本校验，返回是否写入成功。
     *
     * @param entry - 目标条目
     * @returns 是否插入成功
     */
    /**
     * 把草稿文本偏移折算成编辑器里的真实偏移。
     * 引用 chip 在 draft 里是「一个字符的占位符 + 被替换掉的原文」，两者长度不同，
     * 所以直接拿 draft.length 当插入位置时，第二个 chip 会落到错误坐标而被 CAS 拒绝。
     * @param draft - 草稿纯文本
     * @param occurrences - 各 chip 在 draft 中的 { offset, length }
     * @param offset - 想要的 draft 偏移
     * @returns 编辑器偏移
     */
    function foldClipboardOffset(draft, occurrences, offset) {
      const target = Math.max(0, Math.min(offset, draft.length));
      let shrink = 0;
      for (const occurrence of occurrences) {
        if (target >= occurrence.offset + occurrence.length) {
          shrink += occurrence.length - 1;
          continue;
        }
        if (target > occurrence.offset) return occurrence.offset - shrink + 1;
        break;
      }
      return target - shrink;
    }

    /**
     * 草稿末尾在编辑器里的位置。
     * `claimed` 阶段还有 `/命令` chip：它只占一个占位符，且不出现在 occurrences 里，
     * 需要单独把它折叠掉。
     * @param snapshot - 输入框快照（含 draft / occurrences / phase / claim）
     * @returns 编辑器偏移，无法推导时为 undefined
     */
    function appendOffsetOf(snapshot) {
      if (!snapshot || typeof snapshot.draft !== 'string') return undefined;
      const draft = snapshot.draft;
      const occurrences = Array.isArray(snapshot.occurrences) ? snapshot.occurrences : [];
      const claim = snapshot.claim;
      const token = snapshot.phase === 'claimed' && claim?.token && draft.startsWith(claim.token)
        ? claim.token
        : '';
      if (token === '') return foldClipboardOffset(draft, occurrences, draft.length);
      const rest = draft.slice(token.length);
      return 1 + foldClipboardOffset(
        rest,
        occurrences
          .filter((occurrence) => occurrence.offset >= token.length)
          .map((occurrence) => ({ offset: occurrence.offset - token.length, length: occurrence.length })),
        rest.length,
      );
    }

    /**
     * 往当前会话的输入框插入一个引用 chip。
     * @param payload - { ref, label, appearance }
     * @param report - 失败原因回调
     * @returns 是否插入成功
     */
    function insertRefChip(payload, report) {
      if (!payload || !clientCtx) {
        report?.('no-client');
        return false;
      }
      try {
        const ctx = clientCtx;
        // 面板页没有输入框时，用最近一次渲染过输入框的会话。
        const sessionId = composerBridge?.sessionId || readLastSession();
        if (!sessionId) {
          report?.('no-session');
          return false;
        }
        const actx = ctx.sessions && typeof ctx.sessions.scope === 'function'
          ? ctx.sessions.scope(sessionId)
          : undefined;
        if (!actx) {
          report?.('session-closed');
          return false;
        }
        // conversation 是会话作用域服务：先问会话上下文，再退回根上下文。
        const conversation = (typeof actx.get === 'function' ? actx.get('conversation') : undefined)
          || (typeof ctx.get === 'function' ? ctx.get('conversation') : undefined);
        const input = conversation && conversation.input && typeof conversation.input.for === 'function'
          ? conversation.input.for(actx)
          : undefined;
        if (!input || typeof input.insertReference !== 'function') {
          report?.('no-input');
          return false;
        }
        const snapshot = input.state && typeof input.state.getSnapshot === 'function'
          ? input.state.getSnapshot()
          : undefined;
        if (!snapshot || snapshot.draftRev === undefined || snapshot.draftRev === null) {
          report?.('no-snapshot');
          return false;
        }
        if (snapshot.phase === 'adjudicating' || snapshot.phase === 'submitting') {
          report?.('busy');
          return false;
        }
        const at = appendOffsetOf(snapshot);
        if (at === undefined) {
          report?.('no-offset');
          return false;
        }
        const label = payload.label || payload.ref || '工作台条目';
        return input.insertReference({
          source: 'erw-workbench',
          ref: payload.ref,
          label,
          appearance: payload.appearance || 'file',
          clipboardText: label,
        }, {
          draftRev: snapshot.draftRev,
          start: at,
          end: at,
        }) === true;
      } catch {
        return false;
      }
    }

    /** 条目 → 插入引用 chip，并给用户一句反馈（右侧栏与左侧面板共用）。 */
    /**
     * 读取落在容器内的文本选区。
     * @param container - 正文容器元素
     * @returns { text, rect } 或 null（无选区 / 选区在容器外）
     */
    function readSelection(container) {
      try {
        const selection = window.getSelection?.();
        if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null;
        const text = String(selection.toString() ?? '').trim();
        if (!text) return null;
        const range = selection.getRangeAt(0);
        if (!container || !container.contains(range.commonAncestorContainer)) return null;
        const rect = range.getBoundingClientRect();
        return { text, rect };
      } catch {
        return null;
      }
    }

    /** 选中文本引用：chip 只带摘要，序列化直接返回原文。 */
    function insertSelectionChip(entry, text, report) {
      const value = String(text ?? '').trim();
      if (!value) {
        report?.('no-selection');
        return false;
      }
      const label = value.replace(/\s+/g, ' ').slice(0, 16);
      return insertRefChip({
        ref: `text:${entry?.id || ''}:${encodeURIComponent(value)}`,
        label: `${label}…`,
        appearance: 'file',
      }, report);
    }

    /** 条目整体引用：只插 chip，正文由发送时的序列化按路径补。 */
    function insertEntryChip(entry, report) {
      if (!entry) {
        report?.('no-entry');
        return false;
      }
      return insertRefChip({
        ref: `entry:${entry.id || entry.path || ''}`,
        label: entry.title || entry.name || entry.id || '工作台条目',
        appearance: 'file',
      }, report);
    }

    /**
     * 批量插入多个引用（条目/小节/选段都适用）。
     * 每次插入都会改动草稿版本号，所以必须逐条重新读取快照再插。
     * @param payloads - [{ ref, label, appearance }]
     * @param report - 失败原因回调
     * @returns 成功插入的条数
     */
    function insertRefChips(payloads, report) {
      const list = (Array.isArray(payloads) ? payloads : []).filter((item) => item && item.ref);
      let done = 0;
      for (const payload of list) {
        if (insertRefChip(payload, report)) done += 1;
      }
      return done;
    }

    /** 多个条目 → chip 列表。 */
    function entryChipsOf(entries) {
      return (Array.isArray(entries) ? entries : [])
        .filter((entry) => entry && (entry.id || entry.path))
        .map((entry) => ({
          ref: `entry:${entry.id || entry.path}`,
          label: entry.title || entry.name || entry.id || '工作台条目',
          appearance: 'file',
        }));
    }

    /** 小节引用：chip 只带标题，序列化时按标题取出该节正文。 */
    function insertSectionChip(entry, heading, report) {
      if (!entry?.id || !heading) {
        report?.('no-section');
        return false;
      }
      return insertRefChip({
        ref: `section:${entry.id}:${encodeURIComponent(heading)}`,
        label: heading,
        appearance: 'file',
      }, report);
    }

    /** 各失败原因对应的人话，避免用户只看到「插入失败」。 */
    const CHIP_FAIL_REASON = {
      'no-client': '插件尚未就绪',
      'no-session': '还没有可用的会话：先在对话页发一次消息，再回来引用',
      'session-closed': '上次的会话已关闭：请到对话页切换或新建一个会话',
      'no-input': '当前 DSH 版本没有开放的输入框接口',
      'no-snapshot': '输入框状态尚未就绪',
      'no-offset': '无法定位输入光标，请点一下输入框再试',
      'busy': '输入框正在发送中，稍后再试',
    };

    function quoteEntryToChat(entry) {
      if (!entry) return false;
      let reason = '';
      if (insertEntryChip(entry, (why) => { reason = why; })) {
        notifyUser?.('已在输入框中插入引用，切到对话页回车即可发送');
        return true;
      }
      notifyUser?.(`未能插入引用：${CHIP_FAIL_REASON[reason] || '未知原因'}`);
      return false;
    }

    /** 条目 → 投递进输入框；失败时回退为复制引用。 */
    async function entryToComposer(entry, body, notify, copyFallback) {
      if (!entry) return false;
      // 首选：直接插入 @ 引用 chip（与文件树「@文件」一致）
      if (insertEntryChip(entry)) {
        notify?.('已在输入框中插入引用，回车即可发送');
        return true;
      }
      const text = entryQuote(entry, body);
      const name = entry.title || entry.name || entry.id || '工作台条目';
      if (sendFileToComposer(name, text)) {
        notify?.('已作为附件放入输入框，按回车即可发送');
        return true;
      }
      if (copyFallback) {
        await copyFallback(text);
        notify?.('此 DSH 版本无法投递到输入框，已复制引用，请手动粘贴');
      } else {
        notify?.('此 DSH 版本无法投递到输入框');
      }
      return false;
    }


    /** 把内容整理成一段可直接粘贴到对话的引用文本。 */
    /**
     * 条目在工作区内的相对路径。
     * 数据有两套来源：索引/HTTP 的 `path` 已带 `Knowledge/` 前缀，文件扫描出来的不带，
     * 统一在这里归一，避免拼出 `Knowledge/Knowledge/…`。
     */
    function docPath(entry) {
      const raw = String(entry?.path ?? entry?.filename ?? '')
        .replace(/\\/g, '/')
        .replace(/^\/+/, '');
      if (!raw) return '';
      return raw.startsWith('Knowledge/') ? raw : `Knowledge/${raw}`;
    }

    /** 正文首行若是与条目标题相同的 H1，去掉它（引用头已经写过标题）。 */
    function stripLeadingHeading(body, title) {
      const text = String(body ?? '');
      const match = /^\s*#\s+(.+?)\s*\r?\n/.exec(text);
      if (!match) return text;
      const heading = match[1].trim();
      const target = String(title ?? '').trim();
      const same = target
        && (heading === target || heading.endsWith(target) || target.endsWith(heading));
      return same ? text.slice(match[0].length).replace(/^\s+/, '') : text;
    }

    /** 按上限截断，尽量在段落/换行处断开，避免把句子切一半。 */
    function clipText(text, limit) {
      const value = String(text ?? '');
      if (value.length <= limit) return { text: value, clipped: false, total: value.length };
      let cut = value.lastIndexOf('\n', limit);
      if (cut < limit * 0.6) cut = limit;
      return {
        text: `${value.slice(0, cut).trimEnd()}\n\n（已截断，原文 ${value.length} 字）`,
        clipped: true,
        total: value.length,
      };
    }

    function quoteBlock(head, fields, body, limit = 8000) {
      const lines = [head];
      for (const [label, value] of fields) {
        if (value !== undefined && value !== null && String(value).trim()) lines.push(`${label}：${value}`);
      }
      const text = String(body ?? '').trim();
      if (text) {
        lines.push('');
        lines.push(clipText(text, limit).text);
      }
      return lines.join('\n');
    }

    /** 条目 → 引用文本（元信息 + 正文）。 */
    function entryQuote(entry, body) {
      if (!entry) return '';
      const title = entry.title || entry.name || entry.id || '';
      return quoteBlock(
        `【知识条目】${title}`,
        [
          ['id', entry.id],
          ['路径', docPath(entry)],
          ['项目', (entry.projects ?? []).join(' / ')],
          ['状态', entry.status],
          ['更新', formatTime(entry.updated) || ''],
        ],
        stripLeadingHeading(body, title),
      );
    }

    /**
     * 把未完成待办按日期分组。
     * 「今日计划」只显示当天到期的（用户口径），逾期与未来各自计数，避免把旧任务混进来。
     * @param items - 待办列表（含 done/due/priority）
     * @param today - 当天日期 YYYY-MM-DD
     * @returns { today, overdue, upcoming, open }
     */
    function splitTodos(items, today) {
      const open = (Array.isArray(items) ? items : []).filter((item) => !item.done);
      const dayOf = (item) => String(item?.due ?? '').slice(0, 10);
      const overdue = open.filter((item) => dayOf(item) !== '' && dayOf(item) < today);
      const overdueIds = new Set(overdue.map((item) => item.id));
      // 排序与工作台「当前任务」一致：距今天越近越靠前，同距离按优先级、截止、id
      const stamp = (value) => {
        const match = /^(\d{4}-\d{2}-\d{2})(?:[ T](\d{2}:\d{2}))?/.exec(String(value ?? ''));
        if (!match) return NaN;
        return Date.parse(`${match[1]}T${match[2] || '23:59'}:00`);
      };
      const reference = Date.parse(`${today}T12:00:00`);
      const distanceOf = (due) => {
        const at = stamp(due);
        return Number.isFinite(at) ? Math.abs(at - reference) : Infinity;
      };
      const weight = { 紧急: 0, 高: 1, 普通: 2, 低: 3 };
      const rows = [...open].sort((a, b) =>
        distanceOf(a.due) - distanceOf(b.due)
        || (weight[a.priority] ?? 2) - (weight[b.priority] ?? 2)
        || String(a.due ?? '9999').localeCompare(String(b.due ?? '9999'))
        || String(a.id).localeCompare(String(b.id)));
      return { rows, overdue, overdueIds, total: rows.length };
    }

    /**
     * 快速记录：把一段自由文本写成当天的日志条目。
     * 侧栏悬浮卡与「今日」视图共用，标题取内容摘要。
     * @param text - 用户输入的自由文本
     * @param today - 当天日期 YYYY-MM-DD
     * @returns 写入结果
     */
    async function quickJournal(text, today) {
      const value = String(text ?? '').trim();
      if (!value) throw new Error('内容为空');
      const summary = value.replace(/\s+/g, ' ').slice(0, 24);
      const data = await api('/capture', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          kind: 'journal',
          // 工作台要求日志标题以完整日期开头（日志-YYYY-MM-DD …）
          name: `${today} ${summary}`,
          body: value,
          record_date: today,
          tags: ['快速记录'],
        }),
      });
      if (!data.written) throw new Error(data.error || data.hint || '未写入');
      return data;
    }

    /**
     * 条目引用（轻量）：只给标题、id 与路径，不贴正文。
     * 对话里的模型可以按路径自行读取，避免把整篇内容灌进上下文。
     */
    function entryRef(entry) {
      if (!entry) return '';
      return [
        `【知识条目】${entry.title || entry.name || entry.id || ''}`,
        `id：${entry.id || ''}`,
        `路径：${docPath(entry)}`,
        entry.projects?.length ? `项目：${entry.projects.join(' / ')}` : '',
      ].filter(Boolean).join('\n');
    }

    /**
     * 从 Markdown 正文里取出一个小节的正文。
     * 小节范围 = 该标题之后，到下一个同级或更高级标题之前。
     * @param body - 完整正文
     * @param title - 小节标题（不含 #）
     * @returns 小节内容；找不到返回空串
     */
    function sectionOf(body, title) {
      const target = String(title ?? '').trim();
      if (!target) return '';
      const lines = String(body ?? '').replace(/\r\n?/g, '\n').split('\n');
      let startLine = -1;
      let level = 0;
      for (let index = 0; index < lines.length; index += 1) {
        const match = /^(#{1,6})\s+(.*)$/.exec(lines[index]);
        if (!match) continue;
        if (match[2].trim() === target) {
          startLine = index;
          level = match[1].length;
          break;
        }
      }
      if (startLine < 0) return '';
      const collected = [];
      for (let index = startLine + 1; index < lines.length; index += 1) {
        const match = /^(#{1,6})\s+/.exec(lines[index]);
        if (match && match[1].length <= level) break;
        collected.push(lines[index]);
      }
      return collected.join('\n').trim();
    }

    /** 小节引用的序列化文本：标题 + 该节正文。 */
    function sectionQuote(entry, title, body) {
      const content = sectionOf(body, title);
      const head = `【知识条目】${entry?.title || entry?.name || entry?.id || ''}`;
      const meta = [`小节：${title}`, `路径：${docPath(entry || {})}`].filter(Boolean).join('\n');
      return `${head}\n${meta}\n\n${content || '（该小节为空）'}`;
    }

    /** 工作台文件 → 引用文本。 */
    function fileQuote(path, body) {
      return quoteBlock(`【工作台文件】${path || ''}`, [], body);
    }

    /** 项目 → 引用文本（含绑定目录）。 */
    function projectQuote(name, count, dirs) {
      const bound = (dirs ?? []).filter(Boolean);
      return quoteBlock(
        `【项目】${name || ''}`,
        [
          ['条目数', count === undefined || count === null ? '' : `${count} 条`],
          ['工程目录', bound.join('；')],
        ],
        '',
      );
    }

    /** 主面板「分析」视图：宽屏多栏，复用右侧栏的图表组件。 */
    function WorkAnalysis(props) {
      const { entries, projects, onOpenEntry, onOpenProject } = props;
      const [range, setRange] = useState('all');
      const [kind, setKind] = useState('all');
      const [project, setProject] = useState('all');
      const now = new Date();
      const cutoff = range === '30d' ? addDays(now, -30) : range === '90d' ? addDays(now, -90) : range === 'year' ? new Date(now.getFullYear(), 0, 1) : null;

      const inRange = (entry) => {
        if (!cutoff) return true;
        const date = toDate(entry.updated);
        return Boolean(date) && date >= cutoff;
      };
      const inKind = (entry) => kind === 'all' || entry.kind === kind;
      const inProject = (entry) => project === 'all'
        || (project === '__none__' ? (entry.projects ?? []).length === 0 : (entry.projects ?? []).includes(project));

      const kindBase = entries.filter((entry) => inRange(entry) && inProject(entry));
      const projectBase = entries.filter((entry) => inRange(entry) && inKind(entry));
      const filtered = entries.filter((entry) => inRange(entry) && inKind(entry) && inProject(entry));
      const byUpdatedDesc = (a, b) => String(b.updated ?? '').localeCompare(String(a.updated ?? ''));

      const kindRows = [...countBy(kindBase, (entry) => entry.kind).entries()]
        .map(([key, count]) => ({ key, label: kindLabel(key), count, color: kindColor(key) }))
        .sort((a, b) => b.count - a.count);
      const kindOptions = KIND_ORDER.filter((key) => entries.some((entry) => entry.kind === key));

      const projectRows = projects
        .map((item) => {
          const bucket = projectBase.filter((entry) => (entry.projects ?? []).includes(item.name));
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
      const projectMax = Math.max(1, ...projectRows.map((row) => row.count));
      const tagRanking = [...countBy(filtered.flatMap((entry) => entry.tags ?? []), (value) => value).entries()].sort((a, b) => b[1] - a[1]);

      const monthCounts = countBy(filtered.map((entry) => monthKey(entry.updated)).filter(Boolean), (key) => key);
      const monthKeys = [...monthCounts.keys()].sort();
      const timeline = monthKeys.length
        ? monthSpan(monthKeys[0], monthKeys[monthKeys.length - 1]).slice(-18).map((key) => ({ key, count: monthCounts.get(key) ?? 0 }))
        : [];
      const dayCounts = countBy(filtered.map((entry) => toDate(entry.updated)).filter(Boolean).map(isoDate), (key) => key);
      const heatStart = startOfWeek(-11);
      const heatDays = [];
      for (let index = 0; index < 84; index += 1) {
        const date = addDays(heatStart, index);
        const key = isoDate(date);
        heatDays.push({ key, count: date > now ? 0 : dayCounts.get(key) ?? 0, future: date > now });
      }

      const assigned = filtered.filter((entry) => (entry.projects ?? []).length > 0).length;
      const recent30 = filtered.filter((entry) => {
        const date = toDate(entry.updated);
        return Boolean(date) && date >= addDays(now, -30);
      }).length;
      const created30 = filtered.filter((entry) => {
        const date = toDate(entry.created);
        return Boolean(date) && date >= addDays(now, -30);
      }).length;

      // 类型 × 项目矩阵
      const matrixKinds = kindOptions.map((key) => ({ key, label: kindLabel(key) }));
      const matrixRows = projects.map((item) => {
        const bucket = projectBase.filter((entry) => (entry.projects ?? []).includes(item.name));
        return { key: item.name, label: item.name, total: bucket.length, cells: matrixKinds.map((item2) => bucket.filter((entry) => entry.kind === item2.key).length) };
      });
      const matrixNone = {
        key: '__none__',
        label: '未归属项目',
        total: projectBase.filter((entry) => (entry.projects ?? []).length === 0).length,
        cells: matrixKinds.map((item2) => projectBase.filter((entry) => (entry.projects ?? []).length === 0 && entry.kind === item2.key).length),
      };

      const gaps = [
        { key: 'no-project', label: '未归属项目', rows: entries.filter((entry) => (entry.projects ?? []).length === 0) },
        { key: 'no-tag', label: '没有标签', rows: entries.filter((entry) => !(entry.tags ?? []).length) },
        { key: 'no-excerpt', label: '没有摘要', rows: entries.filter((entry) => !entry.excerpt) },
        { key: 'no-status', label: '没标状态', rows: entries.filter((entry) => !entry.status) },
        { key: 'template', label: '模板不全', rows: entries.filter((entry) => templateIssues(entry).length > 0) },
      ].filter((item) => item.rows.length > 0);

      return h(
        'div',
        { className: 'erw-work-analysis' },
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
            h('span', { className: 'erw-ctl-label' }, '类型'),
            h('button', { type: 'button', className: 'erw-chip', 'data-active': String(kind === 'all'), onClick: () => setKind('all') }, '全部'),
            kindOptions.map((value) => h(
              'button',
              { key: value, type: 'button', className: 'erw-chip', 'data-active': String(kind === value), onClick: () => setKind(kind === value ? 'all' : value) },
              kindLabel(value),
            )),
            h(
              'select',
              { className: 'erw-work-select', value: project, 'aria-label': '分析按项目筛选', onChange: (event) => setProject(event.target.value) },
              h('option', { value: 'all' }, '全部项目'),
              h('option', { value: '__none__' }, '未归属任何项目'),
              projects.map((item) => h('option', { key: item.name, value: item.name }, item.name)),
            ),
            h('span', { className: 'erw-work-stat' }, `筛出 ${filtered.length} / ${entries.length} 条`),
          ),
        ),
        h(
          'div',
          { className: 'erw-kpis' },
          h(KpiCard, { label: '条目', value: filtered.length, hint: `全库 ${entries.length} 条` }),
          h(KpiCard, { label: '涉及项目', value: new Set(filtered.flatMap((entry) => entry.projects ?? [])).size, hint: `目录 ${projects.length} 个` }),
          h(KpiCard, { label: '已挂项目', value: percent(assigned, filtered.length), hint: `${assigned} 条有关联` }),
          h(KpiCard, { label: '近 30 天更新', value: recent30, hint: `其中新增 ${created30}` }),
          h(KpiCard, { label: '未归属', value: filtered.length - assigned, hint: '无项目关联' }),
          h(KpiCard, { label: '标签', value: tagRanking.length, hint: `置顶 ${filtered.filter((entry) => entry.pinned).length} 条` }),
        ),
        h(
          'div',
          { className: 'erw-grid2' },
          h(
            'div',
            { className: 'erw-panel-card' },
            h('div', { className: 'erw-card-head' },
              h('span', { className: 'erw-card-title' }, '条目类型分布'),
              h('span', { className: 'erw-card-sub' }, '点扇区或图例筛选')),
            kindRows.length
              ? h('div', { className: 'erw-donut-row' },
                  h(KindDonut, { rows: kindRows, total: kindBase.length, active: kind, onPick: (key) => setKind(kind === key ? 'all' : key) }),
                  h(KindLegend, { rows: kindRows, total: kindBase.length, active: kind, onPick: (key) => setKind(kind === key ? 'all' : key) }))
              : h('div', { className: 'erw-empty' }, '当前筛选下没有条目'),
          ),
          h(
            'div',
            { className: 'erw-panel-card' },
            h('div', { className: 'erw-card-head' }, h('span', { className: 'erw-card-title' }, '更新趋势'), h('span', { className: 'erw-card-sub' }, '按月')),
            timeline.length ? h(MonthBars, { data: timeline, active: '', onPick: () => {} }) : h('div', { className: 'erw-empty' }, '暂无时间数据'),
          ),
        ),
        h(
          'div',
          { className: 'erw-grid2' },
          h(
            'div',
            { className: 'erw-panel-card' },
            h('div', { className: 'erw-card-head' }, h('span', { className: 'erw-card-title' }, '项目规模'), h('span', { className: 'erw-card-sub' }, '点开项目')),
            projectRows.length
              ? h(HBars, { rows: projectRows, max: projectMax, active: project, unit: ' 条' })
              : h('div', { className: 'erw-empty' }, '暂无项目'),
          ),
          h(
            'div',
            { className: 'erw-panel-card' },
            h('div', { className: 'erw-card-head' }, h('span', { className: 'erw-card-title' }, '标签排行'), h('span', { className: 'erw-card-sub' }, `共 ${tagRanking.length} 个`)),
            tagRanking.length
              ? h(HBars, {
                  rows: tagRanking.slice(0, 10).map(([key, count]) => ({ key, label: key, count })),
                  max: tagRanking[0][1],
                  active: '',
                  unit: ' 次',
                })
              : h('div', { className: 'erw-empty' }, '没有标签'),
          ),
        ),
        h(
          'div',
          { className: 'erw-panel-card' },
          h('div', { className: 'erw-card-head' },
            h('span', { className: 'erw-card-title' }, '类型 × 项目'),
            h('span', { className: 'erw-card-sub' }, '行是项目，列是类型，格子里是条数')),
          h(
            'table',
            { className: 'erw-matrix' },
            h('thead', null, h('tr', null,
              h('th', null, '项目'),
              matrixKinds.map((item) => h('th', { key: item.key }, item.label)),
              h('th', null, '合计'))),
            h('tbody', null, [...matrixRows, matrixNone].map((row) => h(
              'tr',
              { key: row.key },
              h('td', { title: row.label }, row.label),
              row.cells.map((count, index) => h('td', {
                key: index,
                'data-zero': String(count === 0),
                style: count ? { background: `color-mix(in srgb, ${kindColor(matrixKinds[index].key)} ${Math.min(70, 12 + count * 6)}%, transparent)` } : undefined,
              }, count || '')),
              h('td', null, row.total),
            ))),
          ),
        ),
        h(
          'div',
          { className: 'erw-grid2' },
          h(
            'div',
            { className: 'erw-panel-card' },
            h('div', { className: 'erw-card-head' }, h('span', { className: 'erw-card-title' }, '近期活跃'), h('span', { className: 'erw-card-sub' }, '近 12 周按天')),
            h(Heatmap, { days: heatDays }),
          ),
          h(
            'div',
            { className: 'erw-panel-card' },
            h(
              'div',
              { className: 'erw-card-head' },
              h('span', { className: 'erw-card-title' }, '数据缺口'),
              h('span', { className: 'erw-card-sub' }, gaps.length ? `${gaps.length} 类` : '全部完整'),
            ),
            gaps.length
              ? h(
                  'div',
                  { className: 'erw-dash-col' },
                  gaps.map((gap) => h(
                    'div',
                    { key: gap.key, className: 'erw-gap-row' },
                    h(
                      'div',
                      { className: 'erw-gap-head' },
                      h('span', { className: 'erw-gap-label' }, gap.label),
                      h('span', { className: 'erw-gap-count' }, `${gap.rows.length} 条`),
                    ),
                    h('div', { className: 'erw-pills' }, gap.rows.slice(0, 6).map((entry) => h(
                      'button',
                      {
                        key: entry.path,
                        type: 'button',
                        className: 'erw-pill',
                        title: `${entry.path}${templateIssues(entry).length ? `（${templateIssues(entry).join('、')}）` : ''}`,
                        onClick: () => onOpenEntry(entry),
                      },
                      h('span', null, splitTitle(entry.title || entry.name, entry.kind).main),
                    ))),
                  )),
                )
              : h('div', { className: 'erw-work-note' }, '所有条目都完整'),
          ),
        ),
        h(
          'div',
          { className: 'erw-panel-card' },
          h('div', { className: 'erw-card-head' }, h('span', { className: 'erw-card-title' }, '最近更新'), h('span', { className: 'erw-card-sub' }, '前 8 条，点开看正文')),
          filtered.slice().sort(byUpdatedDesc).slice(0, 8).map((entry) => h(EntryRow, { key: entry.path, entry, onOpen: onOpenEntry, showProject: true })),
        ),
      );
    }

    /** 主面板「项目」视图：卡片网格。 */
    /** DSH 桌面端注入的原生目录选择器（Electron dialog），返回绝对路径或 null。 */
    function nativePickDirectory() {
      try {
        const api = typeof window !== 'undefined' ? window.__DSH_DIRECTORY_PICKER__ : undefined;
        if (!api || typeof api.pick !== 'function') return null;
        return Promise.resolve(api.pick());
      } catch {
        return null;
      }
    }

    /** 目录选择器：点开逐层选文件夹，结果回填给绑定输入框。 */
    function DirPicker(props) {
      const { startPath, onPick, onClose } = props;
      const [current, setCurrent] = useState('');
      const [listing, setListing] = useState({ dirs: [], parent: '', path: '', drives: false, error: '' });
      const [loading, setLoading] = useState(false);

      const load = useCallback(async (target) => {
        setLoading(true);
        try {
          const params = new URLSearchParams();
          if (target) params.set('path', target);
          const data = await api(`/fs/list?${params.toString()}`);
          setListing({ dirs: Array.isArray(data.dirs) ? data.dirs : [], parent: data.parent ?? '', path: data.path ?? '', drives: Boolean(data.drives), error: '' });
          setCurrent(data.path ?? '');
        } catch (err) {
          setListing((prev) => ({ ...prev, error: friendlyError(err) }));
        } finally {
          setLoading(false);
        }
      }, []);

      useEffect(() => {
        load(startPath || '');
      }, [load, startPath]);

      return h(
        'div',
        { className: 'erw-picker-mask', onClick: onClose },
        h(
          'div',
          { className: 'erw-picker', onClick: (event) => event.stopPropagation() },
          h(
            'div',
            { className: 'erw-picker-head' },
            h('span', { className: 'erw-picker-title' }, '选择工程目录'),
            h('span', { style: { flex: 1 } }),
            h('button', { type: 'button', className: 'erw-dir-del', title: '关闭', onClick: onClose }, '×'),
          ),
          h(
            'div',
            { className: 'erw-picker-path', title: current || '（选择磁盘）' },
            current || (listing.drives ? '选择磁盘' : ''),
          ),
          h(
            'div',
            { className: 'erw-picker-list' },
            listing.parent
              ? h('button', { type: 'button', className: 'erw-picker-item', onClick: () => load(listing.parent) }, '↩ 上一级')
              : null,
            listing.dirs.length
              ? listing.dirs.map((item) => h(
                  'button',
                  {
                    key: item.path,
                    type: 'button',
                    className: 'erw-picker-item',
                    title: item.path,
                    onClick: () => load(item.path),
                  },
                  h('span', { className: 'erw-picker-icon' }, listing.drives ? '💽' : '📁'),
                  h('span', { className: 'erw-picker-name' }, item.name),
                  item.isGit ? h('span', { className: 'erw-pill' }, 'git') : null,
                ))
              : h('div', { className: 'erw-work-note' }, loading ? '读取中…' : '没有子目录'),
            listing.error ? h('div', { className: 'erw-work-error' }, listing.error) : null,
          ),
          h(
            'div',
            { className: 'erw-picker-foot' },
            h('span', { className: 'erw-work-note' }, current ? '选中的目录会填入绑定框' : '先选磁盘'),
            h('span', { style: { flex: 1 } }),
            h('button', { type: 'button', className: 'erw-work-btn', onClick: onClose }, '取消'),
            h('button', {
              type: 'button',
              className: 'erw-work-btn',
              'data-primary': 'true',
              disabled: !current,
              onClick: () => {
                if (current) onPick(current);
                onClose();
              },
            }, '用这个目录'),
          ),
        ),
      );
    }

    /** 项目目录编辑：卡片内直接增删绑定，改完立即写回配置。 */
    function ProjectDirEditor(props) {
      const { projectName, dirs, statusMap, candidates, busy, onChange } = props;
      const [draft, setDraft] = useState('');
      const [picking, setPicking] = useState(false);
      const statusOf = (dir) => (statusMap?.[dir] ?? null);
      const submit = () => {
        const value = draft.trim();
        if (!value) return;
        if (dirs.includes(value)) {
          setDraft('');
          return;
        }
        setDraft('');
        onChange([...dirs, value]);
      };
      return h(
        'div',
        { className: 'erw-dir-editor' },
        dirs.length
          ? dirs.map((dir, index) => {
              const state = statusOf(dir);
              return h(
                'div',
                { key: `${dir}-${index}`, className: 'erw-dir-item' },
                h('span', {
                  className: 'erw-dir-dot',
                  style: { background: state && state.exists === false ? 'var(--dsw-alias-state-error-primary, #e5484d)' : '#2f9e44' },
                  title: state
                    ? (state.exists ? (state.isGit ? `git · ${state.lastCommit || '无提交'}` : '目录存在（非 git）') : '目录不存在')
                    : '未校验',
                }),
                h('span', { className: 'erw-dir-item-path', title: dir }, dir),
                h('button', {
                  type: 'button',
                  className: 'erw-dir-del',
                  title: '移除这个目录',
                  disabled: busy,
                  onClick: () => onChange(dirs.filter((_, position) => position !== index)),
                }, '×'),
              );
            })
          : h('div', { className: 'erw-dir-status' }, '尚未绑定：输入路径或点「浏览…」选择文件夹'),
        h(
          'div',
          { className: 'erw-dir-add' },
          h('input', {
            className: 'erw-work-input',
            type: 'text',
            list: 'erw-dir-candidates',
            value: draft,
            placeholder: '绑定目录，如 D:/Project/xxx',
            'aria-label': `绑定目录：${projectName}`,
            onChange: (event) => setDraft(event.target.value),
            onKeyDown: (event) => {
              if (event.key === 'Enter') submit();
            },
          }),
          h('button', {
            type: 'button',
            className: 'erw-work-btn',
            disabled: busy,
            title: '浏览文件夹',
            onClick: async () => {
              const pending = nativePickDirectory();
              if (pending) {
                try {
                  const picked = await pending;
                  if (picked) setDraft(picked);
                  return;
                } catch {
                  // 原生对话框失败时退回内置浏览器
                }
              }
              setPicking(true);
            },
          }, '浏览…'),
          h('button', { type: 'button', className: 'erw-work-btn', onClick: submit, disabled: busy || !draft.trim() }, busy ? '…' : '绑定'),
        ),
        picking
          ? h(DirPicker, {
              startPath: draft.trim() || (candidates?.[0]?.path ?? ''),
              onPick: (picked) => setDraft(picked),
              onClose: () => setPicking(false),
            })
          : null,
      );
    }

    /** 「项目」视图：卡片网格，每张卡直接绑定/解绑工程目录。 */
    function WorkProjects(props) {
      const { projects, entries, onOpenProject, dirs, statusRows, candidates, busy, onSaveDirs, onCopy } = props;
      const byUpdatedDesc = (a, b) => String(b.updated ?? '').localeCompare(String(a.updated ?? ''));
      const rows = projects.map((item) => {
        const bucket = entries.filter((entry) => (entry.projects ?? []).includes(item.name));
        const kinds = countBy(bucket, (entry) => entry.kind);
        return {
          key: item.name,
          label: item.name,
          count: bucket.length,
          segments: [...kinds.entries()].sort((a, b) => b[1] - a[1]).map(([key, count]) => ({ color: kindColor(key), count })),
          project: item,
          latest: bucket.slice().sort(byUpdatedDesc).slice(0, 2),
        };
      }).sort((a, b) => b.count - a.count);
      const max = Math.max(1, ...rows.map((row) => row.count));

      return h(
        'div',
        { className: 'erw-work-grid' },
        rows.length
          ? rows.map((row) => {
              const bound = dirs[row.label] ?? [];
              const statusMap = {};
              for (const item of statusRows[row.label] ?? []) statusMap[item.dir] = item;
              return h(
                'div',
                { key: row.key, className: 'erw-work-project' },
                h(
                  'button',
                  { type: 'button', className: 'erw-work-project-head', title: row.project.path, onClick: () => onOpenProject(row.project) },
                  h('span', { className: 'erw-work-project-name' }, row.label),
                  h('span', { className: 'erw-work-project-meta' }, `${row.count} 条${bound.length ? ` · ${bound.length} 个目录` : ''}`),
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
                h(ProjectDirEditor, {
                  projectName: row.label,
                  dirs: bound,
                  statusMap,
                  candidates,
                  busy,
                  onChange: (next) => onSaveDirs(row.label, next),
                }),
                h(
                  'div',
                  { style: { display: 'flex', justifyContent: 'flex-end' } },
                  h('button', {
                    type: 'button',
                    className: 'erw-work-btn',
                    title: '把项目名与绑定目录复制为对话引用',
                    onClick: () => onCopy(projectQuote(row.label, row.count, bound), '项目引用'),
                  }, '加入对话'),
                ),
              );
            })
          : h('div', { className: 'erw-work-empty' }, '暂无项目'),
      );
    }

    /** 主面板列表行：类型色点 + 去前缀标题 + 摘要 + 项目/标签/日期。 */
    function WorkRow(props) {
      const { entry, selected, onOpen, onQuote, pickMode, picked, onTogglePick } = props;
      const { main, category } = splitTitle(entry.title || entry.name, entry.kind);
      return h(
        'div',
        {
          className: 'erw-work-card',
          'data-selected': String(selected),
          'data-picked': String(Boolean(picked)),
          title: entry.path,
          role: 'button',
          tabIndex: 0,
          onClick: () => (pickMode ? onTogglePick?.(entry) : onOpen(entry)),
          onKeyDown: (event) => {
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault();
              if (pickMode) onTogglePick?.(entry);
              else onOpen(entry);
            }
          },
        },
        h(
          'div',
          { className: 'erw-work-card-top' },
          pickMode
            ? h('span', { className: 'erw-pick-box', 'data-on': String(Boolean(picked)), 'aria-hidden': true })
            : null,
          h('span', { className: 'erw-kind-dot', style: { background: kindColor(entry.kind) } }),
          h('span', null, kindLabel(entry.kind)),
          category ? h('span', { className: 'erw-entry-cat' }, category) : null,
          entry.status ? h('span', { className: 'erw-pill' }, entry.status) : null,
          h('span', { style: { flex: 1 } }),
          pickMode ? null : h(AtButton, { entry, onQuote }),
          h('span', null, formatTime(entry.updated)),
        ),
        h('div', { className: 'erw-work-card-title' }, main),
        entry.excerpt ? h('div', { className: 'erw-work-card-excerpt' }, entry.excerpt) : null,
        h(
          'div',
          { className: 'erw-work-card-meta' },
          entry.projects?.length ? h('span', null, entry.projects.join(' / ')) : h('span', null, '未归属项目'),
          (entry.tags ?? []).slice(0, 3).map((tag) => h('span', { key: tag, className: 'erw-work-tag' }, tag)),
        ),
      );
    }

    /** 详情：元信息表格 + Markdown 正文 + 复制/追加。 */
    function WorkDetail(props) {
      const { entry, body, onCopy, onInsert, notice } = props;
      // hooks 必须先于任何条件返回执行，否则 entry 从空到有值时 hook 数量变化会抛错。
      const [picked, setPicked] = useState(null);
      const mdRef = useRef(null);
      /** 鼠标松开：若在正文里选中了文字，浮出「引用选段」。 */
      const onBodyMouseUp = useCallback((event) => {
        const found = readSelection(mdRef.current || event.currentTarget);
        if (!found) {
          setPicked(null);
          return;
        }
        setPicked({
          text: found.text,
          left: Math.max(12, Math.min(found.rect.left + found.rect.width / 2 - 40, window.innerWidth - 140)),
          top: Math.max(12, found.rect.top - 34),
        });
      }, []);
      const quotePicked = useCallback(() => {
        if (!picked) return;
        if (insertSelectionChip(entry, picked.text, () => {})) notifyUser?.(`已引用选段（${picked.text.length} 字）到对话`);
        else notifyUser?.('未能引用选段：请确认对话输入框可用');
        setPicked(null);
      }, [picked, entry]);

      // 右键菜单：选中文字后提供「引用到对话」，同时保留复制
      const [menu, setMenu] = useState(null);
      const onBodyContextMenu = useCallback((event) => {
        const found = readSelection(mdRef.current || event.currentTarget);
        if (!found) return; // 无选区时保留浏览器原生菜单
        event.preventDefault();
        setPicked(null);
        setMenu({
          text: found.text,
          x: Math.max(8, Math.min(event.clientX, window.innerWidth - 180)),
          y: Math.max(8, Math.min(event.clientY, window.innerHeight - 90)),
        });
      }, []);
      const closeMenu = useCallback(() => setMenu(null), []);
      const menuQuote = useCallback(() => {
        if (!menu) return;
        if (insertSelectionChip(entry, menu.text, () => {})) notifyUser?.(`已引用选段（${menu.text.length} 字）到对话`);
        else notifyUser?.('未能引用选段：请确认对话输入框可用');
        setMenu(null);
      }, [menu, entry]);
      const menuCopy = useCallback(async () => {
        if (!menu) return;
        try {
          await navigator.clipboard.writeText(menu.text);
          notifyUser?.('选段已复制');
        } catch {
          notifyUser?.('复制失败，请用 Ctrl+C');
        }
        setMenu(null);
      }, [menu]);
      useEffect(() => {
        if (!menu) return undefined;
        const onDown = () => setMenu(null);
        const onKey = (event) => { if (event.key === 'Escape') setMenu(null); };
        window.addEventListener('mousedown', onDown);
        window.addEventListener('keydown', onKey);
        return () => {
          window.removeEventListener('mousedown', onDown);
          window.removeEventListener('keydown', onKey);
        };
      }, [menu]);

      if (!entry) {
        return h('div', { className: 'erw-work-detail' },
          h('div', { className: 'erw-work-empty' }, '从左侧选一条条目查看正文'));
      }
      const { main } = splitTitle(entry.title || entry.name, entry.kind);
      const meta = [
        ['类型', kindLabel(entry.kind)],
        ['项目', (entry.projects ?? []).join(' / ') || '未归属'],
        ['状态', entry.status || '—'],
        ['更新', formatTime(entry.updated) || '—'],
        ['创建', formatTime(entry.created) || '—'],
        ['路径', entry.path],
      ];
      if (entry.kind === 'literature') {
        if (entry.authors) meta.push(['作者', entry.authors]);
        if (entry.venue) meta.push(['期刊', entry.venue]);
        if (entry.year) meta.push(['年份', entry.year]);
        if (entry.doi) meta.push(['DOI', entry.doi]);
      }
      const quoteMenu = menu
        ? h('div', {
            className: 'erw-sel-menu',
            style: { left: menu.x, top: menu.y },
            onMouseDown: (event) => event.stopPropagation(),
          },
          h('button', { type: 'button', className: 'erw-sel-item', onClick: menuQuote }, '引用到对话'),
          h('button', { type: 'button', className: 'erw-sel-item', onClick: menuCopy }, '复制'),
        )
        : null;

      const quoteOverlay = picked
        ? h('button', {
            type: 'button',
            className: 'erw-pick-quote',
            style: { left: picked.left, top: picked.top },
            title: `引用选中的 ${picked.text.length} 字到对话`,
            onMouseDown: (event) => event.preventDefault(),
            onClick: quotePicked,
          }, '引用文本')
        : null;

      return h(
        Fragment,
        null,
        h(
        'div',
        { className: 'erw-work-detail' },
        h(
          'div',
          { className: 'erw-work-detail-head' },
          h('span', { className: 'erw-kind-dot', style: { background: kindColor(entry.kind), marginTop: 6 } }),
          h('span', { className: 'erw-work-detail-title' }, main),
        ),
        h(
          'div',
          { className: 'erw-work-actions' },
          entry.id ? h('button', { type: 'button', className: 'erw-work-btn', onClick: () => onCopy(entry.id, '条目 id ') }, '复制 id') : null,
          h('button', { type: 'button', className: 'erw-work-btn', onClick: () => onCopy(body.text ?? '', '正文') }, '复制正文'),
          h('button', { type: 'button', className: 'erw-work-btn', onClick: () => onCopy(docPath(entry), '路径') }, '复制路径'),
          h('button', { type: 'button', className: 'erw-work-btn', 'data-primary': 'true', onClick: () => onInsert?.(entry, body.text) }, '插入对话'),
          entry.attachment ? h('span', { className: 'erw-work-tag' }, '有 PDF 附件') : null,
          entry.pinned ? h('span', { className: 'erw-work-tag' }, '置顶') : null,
        ),
        h(
          'div',
          { className: 'erw-work-meta' },
          meta.map(([label, value]) => h('span', { key: label, title: value }, h('b', null, `${label}：`), value)),
        ),
        (entry.tags ?? []).length
          ? h('div', { className: 'erw-work-tags' }, entry.tags.map((tag) => h('span', { key: tag, className: 'erw-work-tag' }, tag)))
          : null,
        body.loading
          ? h('div', { className: 'erw-work-note' }, '正在读取正文…')
          : body.error
            ? h('div', { className: 'erw-work-error' }, `读取失败：${body.error}`)
            : h('div', {
                className: 'erw-md',
                ref: mdRef,
                onMouseUp: onBodyMouseUp,
                onContextMenu: onBodyContextMenu,
              }, renderMarkdown(body.text, {
                onQuoteSection: (heading) => {
                  if (insertSectionChip(entry, heading, () => {})) notice?.(`已引用「${heading}」到对话`);
                  else notifyUser?.(`未能引用「${heading}」：请确认对话输入框可用`);
                },
              })),
        ),
        quoteOverlay,
        quoteMenu,
      );
    }

    /**
     * 主面板「科研工作台」：左侧全量条目列表（262 条来自文件扫描，非索引的 50 条），
     * 右侧 Markdown 详情，支持搜索/类型/项目/状态/排序与新建。
     */
    function ErwPanel() {
      const [entries, setEntries] = useState([]);
      const [projects, setProjects] = useState([]);
      const [loading, setLoading] = useState(true);
      const [error, setError] = useState('');
      const [query, setQuery] = useState('');
      const [kind, setKind] = useState('');
      const [project, setProject] = useState('');
      const [status, setStatus] = useState('');
      const [sort, setSort] = useState('updated');
      const [selected, setSelected] = useState(null);
      const [body, setBody] = useState({ loading: false, text: '', error: '' });
      const [busy, setBusy] = useState(false);
      const [notice, setNotice] = useState('');
      const [newOpen, setNewOpen] = useState(false);
      // 多选批量引用：pickMode 打开后点卡片勾选，再一次性插入多个 chip
      const [pickMode, setPickMode] = useState(false);
      const [pickedKeys, setPickedKeys] = useState(() => new Set());
      // 侧栏悬浮卡可以把面板直接带到「今日」
      const [view, setView] = useState(() => {
        const wanted = pendingView || 'analysis';
        pendingView = '';
        return wanted;
      });
      const [dirBusy, setDirBusy] = useState(false);
      const [projectDirs, setProjectDirs] = useState({ dirs: {}, rows: [], candidates: [] });
      const [dirsDraft, setDirsDraft] = useState({});
      const [form, setForm] = useState({ kind: 'note', name: '', category: '方法', project: '', body: '' });
      const seq = useRef(0);
      const timer = useRef(0);

      const flash = useCallback((text) => {
        setNotice(text);
        window.clearTimeout(timer.current);
        timer.current = window.setTimeout(() => setNotice(''), 2600);
      }, []);

      /* 让条目卡片上的「@条目」按钮借用本面板的提示位。 */
      useEffect(() => {
        notifyUser = flash;
        return () => {
          if (notifyUser === flash) notifyUser = null;
        };
      }, [flash]);

      const load = useCallback(async () => {
        const id = ++seq.current;
        setLoading(true);
        try {
          const data = await api('/analysis');
          if (seq.current !== id) return;
          setEntries(Array.isArray(data.knowledge?.entries) ? data.knowledge.entries : []);
          setProjects((Array.isArray(data.projects) ? data.projects : []).filter((item) => item && item.name));
          setError('');
          try {
            const dirs = await api('/project-dirs');
            const map = dirs.dirs && typeof dirs.dirs === 'object' ? dirs.dirs : {};
            const normalized = {};
            for (const [name, value] of Object.entries(map)) {
              const list = (Array.isArray(value) ? value : [value]).map((item) => String(item ?? '').trim()).filter(Boolean);
              if (list.length) normalized[name] = list;
            }
            setProjectDirs({
              dirs: normalized,
              rows: Array.isArray(dirs.rows) ? dirs.rows : [],
              candidates: Array.isArray(dirs.candidates) ? dirs.candidates : [],
            });
            setDirsDraft({ ...normalized });
          } catch {
            // 项目目录不可用不影响条目加载
          }
        } catch (err) {
          if (seq.current !== id) return;
          // 文件扫描不可用时退回 MCP 索引列表，但会明确提示可能不全。
          try {
            const data = await api('/entries?limit=100&sort=updated');
            if (seq.current !== id) return;
            setEntries((Array.isArray(data.items) ? data.items : []).map((item) => ({
              path: String(item.path ?? '').replace(/^Knowledge\//, ''),
              name: item.filename,
              id: item.id,
              title: item.title,
              kind: item.kind,
              projects: item.projects ?? [],
              updated: item.updated,
              created: item.created,
              status: item.status,
              tags: item.tags ?? [],
              marks: item.kind_marks ?? [],
              pinned: item.pinned,
              excerpt: item.excerpt,
              authors: item.authors,
              year: item.year,
              venue: item.venue,
              doi: item.doi,
              attachment: item.attachment,
            })));
            setError('文件扫描失败，已回退到索引列表（可能不是全量）');
          } catch (inner) {
            setError(friendlyError(inner));
          }
        } finally {
          if (seq.current === id) setLoading(false);
        }
      }, []);

      useEffect(() => {
        load();
      }, [load]);

      /** 项目视图里绑定/解绑目录：立即写回配置，不等设置页统一保存。 */
      const saveProjectDirs = useCallback(async (name, next) => {
        const merged = { ...dirsDraft };
        if (next.length) merged[name] = next;
        else delete merged[name];
        setDirBusy(true);
        try {
          const data = await api('/settings/save', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ projectDirs: merged }),
          });
          if (!data.saved) throw new Error(data.error || '保存失败');
          setDirsDraft(merged);
          flash(next.length ? `已绑定 ${next.length} 个目录` : '已解除绑定');
          await load();
        } catch (err) {
          flash(friendlyError(err));
        } finally {
          setDirBusy(false);
        }
      }, [dirsDraft, load, flash]);

      /** 主面板里点项目：切回条目视图并按该项目筛选。 */
      const focusProject = useCallback((item) => {
        setProject(item?.name ?? '');
        setView('entries');
      }, []);


      const openEntry = useCallback(async (entry) => {
        setSelected(entry);
        setBody({ loading: true, text: '', error: '' });
        try {
          const params = new URLSearchParams({ path: docPath(entry) });
          const data = await api(`/file?${params.toString()}`);
          if (data.binary) {
            setBody({ loading: false, text: '', error: '这是二进制文件，无法以 Markdown 预览' });
            return;
          }
          setBody({ loading: false, text: stripFrontmatter(String(data.text ?? '')), error: '' });
        } catch (err) {
          setBody({ loading: false, text: '', error: friendlyError(err) });
        }
      }, []);

      const copy = useCallback(async (text, label) => {        try {
          await navigator.clipboard.writeText(text);
          flash(`${label}已复制`);
        } catch {
          flash('复制失败，请手动选择');
        }
      }, [flash]);

      /** 列表卡片「插入对话」：先读正文，再作为附件投递进输入框。 */
      const quoteEntry = useCallback(async (entry) => {
        if (!entry) return;
        let text = '';
        try {
          const data = await api(`/file?path=${encodeURIComponent(docPath(entry))}`);
          if (!data.binary) text = stripFrontmatter(String(data.text ?? ''));
        } catch {
          text = '';
        }
        await entryToComposer(entry, text, flash, (value) => copy(value, '条目引用'));
      }, [copy, flash]);

      const entryKey = (entry) => String(entry?.id || entry?.path || '');
      const togglePick = useCallback((entry) => {
        const key = entryKey(entry);
        if (!key) return;
        setPickedKeys((prev) => {
          const next = new Set(prev);
          if (next.has(key)) next.delete(key);
          else next.add(key);
          return next;
        });
      }, []);
      /** 详情「插入对话」：正文已在内存里，直接投递。 */
      const insertFromDetail = useCallback(async (entry, bodyText) => {
        await entryToComposer(entry, bodyText ?? '', flash, (value) => copy(value, '条目引用'));
      }, [copy, flash]);

      const submitNew = useCallback(async () => {
        setBusy(true);
        try {
          if (!form.name.trim() && !form.body.trim()) throw new Error('至少填写名称或正文');
          const data = await api('/capture', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              kind: form.kind,
              name: form.name.trim(),
              category: form.kind === 'note' ? form.category : '',
              project: form.project,
              body: form.body,
            }),
          });
          if (!data.written) throw new Error(data.error || data.hint || '未写入');
          flash(`已写入：${data.title || data.id}`);
          setNewOpen(false);
          setForm({ kind: 'note', name: '', category: '方法', project: '', body: '' });
          await load();
        } catch (err) {
          flash(friendlyError(err));
        } finally {
          setBusy(false);
        }
      }, [form, load, flash]);

      const needle = query.trim().toLowerCase();
      // 项目清单：Projects 目录 + 已绑定 + 条目里出现过的，合并去重，新导入项目也能找到
      const projectList = (() => {
        const list = projects.slice();
        const seen = new Set(list.map((item) => item.name));
        for (const name of Object.keys(projectDirs.dirs ?? {})) {
          if (name && !seen.has(name)) {
            list.push({ name, path: '', files: 0, entries: 0 });
            seen.add(name);
          }
        }
        for (const entry of entries) {
          for (const name of entry.projects ?? []) {
            if (name && !seen.has(name)) {
              list.push({ name, path: '', files: 0, entries: 0 });
              seen.add(name);
            }
          }
        }
        return list;
      })();
      const dirStatusRows = Object.fromEntries((projectDirs.rows ?? []).map((row) => [row.name, row.dirs ?? []]));

      const statusOptions = [...new Set(entries.map((entry) => entry.status).filter(Boolean))].sort();
      const kindOptions = KIND_ORDER.filter((value) => entries.some((entry) => entry.kind === value));
      const filtered = entries.filter((entry) => {
        if (kind && entry.kind !== kind) return false;
        if (project && !(entry.projects ?? []).includes(project)) return false;
        if (status && entry.status !== status) return false;
        if (!needle) return true;
        return `${entry.title ?? ''} ${entry.excerpt ?? ''} ${(entry.tags ?? []).join(' ')} ${(entry.projects ?? []).join(' ')}`
          .toLowerCase()
          .includes(needle);
      });
      const sorted = filtered.slice().sort(
        sort === 'title'
          ? (a, b) => String(a.title ?? a.name).localeCompare(String(b.title ?? b.name), 'zh-Hans-CN')
          : sort === 'created'
            ? (a, b) => String(b.created ?? '').localeCompare(String(a.created ?? ''))
            : (a, b) => String(b.updated ?? '').localeCompare(String(a.updated ?? '')),
      );


      const pickedEntries = sorted.filter((entry) => pickedKeys.has(entryKey(entry)));
      const quotePickedEntries = useCallback(() => {
        const list = pickedEntries;
        if (!list.length) return;
        const done = insertRefChips(entryChipsOf(list), () => {});
        if (done > 0) {
          flash(`已引用 ${done} 个条目到对话`);
          setPickedKeys(new Set());
          setPickMode(false);
        } else {
          flash('未能插入引用：请确认对话输入框可用');
        }
      }, [pickedEntries, flash]);

      return h(
        'div',
        { className: 'erw-work' },
        h('style', null, WORK_CSS),
        // 主面板的分析视图复用右侧栏的图表组件，样式也要一起注入
        h('style', null, DASH_CSS),
        h('style', null, LIT_CSS),
        h('style', null, UI_CSS),
        h('style', null, MD_CSS),
        h(
          'div',
          { className: 'erw-work-head' },
          h('span', { className: 'erw-work-title' }, '科研工作台'),
          h('span', { className: 'erw-work-ver', title: '客户端版本：重启 DSH 后应变为最新版本' }, `v${CLIENT_VERSION}`),
          h('span', { className: 'erw-work-stat' }, loading ? '正在扫描…' : `${sorted.length} / ${entries.length} 条 · ${projectList.length} 个项目`),
          h('span', { className: 'erw-work-spacer' }),
          h('button', {
            type: 'button',
            className: 'erw-work-btn',
            'data-active': String(pickMode),
            title: '多选条目，一次引用多个',
            onClick: () => {
              setPickMode((prev) => !prev);
              setPickedKeys(new Set());
            },
          }, pickMode ? '取消多选' : '多选'),
          pickMode && pickedKeys.size
            ? h('button', { type: 'button', className: 'erw-work-btn', 'data-primary': 'true', onClick: quotePickedEntries }, `引用选中 ${pickedKeys.size} 个`)
            : null,
          h('button', { type: 'button', className: 'erw-work-btn', 'data-primary': 'true', onClick: () => setNewOpen(true) }, '新建'),
          h('button', { type: 'button', className: 'erw-work-btn', onClick: load, disabled: loading, title: '刷新' }, loading ? '…' : '刷新'),
        ),
        error ? h('div', { className: 'erw-work-error' }, error) : null,
        notice ? h('div', { className: 'erw-work-note' }, notice) : null,
        newOpen
          ? h(NewForm, { form, setForm, projects: projects.map((item) => item.name), notice, busy, onSubmit: submitNew, onCancel: () => setNewOpen(false) })
          : null,
        h(
          'div',
          { className: 'erw-work-body' },
          h(
            'div',
            { className: 'erw-work-rail' },
            [['today', '今日'], ['entries', '条目'], ['analysis', '分析'], ['projects', '项目']].map(([value, label]) => h(
              'button',
              {
                key: value,
                type: 'button',
                role: 'tab',
                'aria-selected': String(view === value),
                className: 'erw-rail-item',
                'data-active': String(view === value),
                onClick: () => setView(value),
              },
              label,
            )),
          ),
          h(
            'div',
            { className: 'erw-work-main' },
            view === 'today'
              ? h(TodayView, { onOpenEntry: openEntry })
              : view === 'analysis'
              ? h(WorkAnalysis, { entries, projects, onOpenEntry: openEntry, onOpenProject: focusProject })
              : view === 'projects'
                ? h(WorkProjects, {
                    projects: projectList,
                    entries,
                    onOpenProject: focusProject,
                    dirs: projectDirs.dirs ?? {},
                    statusRows: dirStatusRows,
                    candidates: projectDirs.candidates ?? [],
                    busy: dirBusy,
                    onSaveDirs: saveProjectDirs,
                    onCopy: copy,
                  })
                : h(
                    'div',
                    { className: 'erw-work-entries' },
                    h(
                      'div',
                      { className: 'erw-work-filters' },
                      h('input', {
                        className: 'erw-work-input',
                        type: 'search',
                        value: query,
                        placeholder: '搜索标题 / 摘要 / 标签 / 项目…',
                        'aria-label': '搜索条目',
                        style: { flex: '1 1 220px', minWidth: 160 },
                        onChange: (event) => setQuery(event.target.value),
                      }),
                      h('button', { type: 'button', className: 'erw-work-chip', 'data-active': String(!kind), onClick: () => setKind('') }, '全部类型'),
                      kindOptions.map((value) => h(
                        'button',
                        { key: value, type: 'button', className: 'erw-work-chip', 'data-active': String(kind === value), onClick: () => setKind(kind === value ? '' : value) },
                        kindLabel(value),
                      )),
                      h(
                        'select',
                        { className: 'erw-work-select', value: project, 'aria-label': '按项目筛选', onChange: (event) => setProject(event.target.value) },
                        h('option', { value: '' }, '全部项目'),
                        projectList.map((item) => h('option', { key: item.name, value: item.name }, item.name)),
                      ),
                      statusOptions.length
                        ? h(
                            'select',
                            { className: 'erw-work-select', value: status, 'aria-label': '按状态筛选', onChange: (event) => setStatus(event.target.value) },
                            h('option', { value: '' }, '全部状态'),
                            statusOptions.map((value) => h('option', { key: value, value }, value)),
                          )
                        : null,
                      h(
                        'select',
                        { className: 'erw-work-select', value: sort, 'aria-label': '排序', onChange: (event) => setSort(event.target.value) },
                        h('option', { value: 'updated' }, '最近更新'),
                        h('option', { value: 'created' }, '最近创建'),
                        h('option', { value: 'title' }, '按标题'),
                      ),
                    ),
                    h(
                      'div',
                      { className: 'erw-work-layout' },
                      h(
                        'div',
                        { className: 'erw-work-col' },
                        h(
                          'div',
                          { className: 'erw-work-rows' },
                          sorted.length
                            ? sorted.slice(0, 400).map((entry) => h(WorkRow, {
                                key: entry.path,
                                entry,
                                selected: selected?.path === entry.path,
                                onOpen: openEntry,
                                onQuote: quoteEntry,
                                pickMode,
                                picked: pickedKeys.has(entryKey(entry)),
                                onTogglePick: togglePick,
                              }))
                            : h('div', { className: 'erw-work-empty' }, loading ? '正在读取…' : '没有匹配的条目'),
                        ),
                        sorted.length > 400
                          ? h('div', { className: 'erw-work-note' }, `只显示前 400 条（共 ${sorted.length} 条），用搜索或筛选缩小范围`)
                          : null,
                      ),
                      h(WorkDetail, {
                        entry: selected,
                        body,
                        onCopy: copy,
                        onInsert: insertFromDetail,
                        notice,
                      }),
                    ),
                  ),
          ),
        ),
      );
    }

    function NewForm(props) {
      const { form, setForm, projects, notice, busy, onSubmit, onCancel } = props;
      const patch = (key) => (event) => setForm({ ...form, [key]: event.target.value });
      return h(
        'div',
        { className: 'erw-work-detail', style: { flex: '0 0 auto' } },
        h(
          'div',
          { className: 'erw-work-detail-head' },
          h('span', { className: 'erw-work-detail-title', style: { fontSize: 13.5 } }, '新建条目'),
          h('span', { className: 'erw-work-spacer' }),
          h('button', { type: 'button', className: 'erw-work-btn', onClick: onCancel }, '取消'),
        ),
        h(
          'div',
          { className: 'erw-work-filters' },
          h('select', { className: 'erw-work-select', value: form.kind, 'aria-label': '条目类型', onChange: patch('kind') },
            KIND_ORDER.map((value) => h('option', { key: value, value }, kindLabel(value)))),
          form.kind === 'note'
            ? h('select', { className: 'erw-work-select', value: form.category, 'aria-label': '类别', onChange: patch('category') },
                CATEGORIES.map((value) => h('option', { key: value, value }, value)))
            : null,
          h('select', { className: 'erw-work-select', value: form.project, 'aria-label': '项目', onChange: patch('project') },
            h('option', { value: '' }, '不挂项目'),
            projects.map((value) => h('option', { key: value, value }, value))),
        ),
        h('input', {
          className: 'erw-work-input',
          value: form.name,
          placeholder: '名称（不含前缀；note 会拼成 知识-方法-…）',
          'aria-label': '名称',
          onChange: patch('name'),
        }),
        h('textarea', {
          className: 'erw-work-input',
          value: form.body,
          placeholder: '正文（Markdown，可留空后补）',
          rows: 6,
          onChange: patch('body'),
          style: { resize: 'vertical', fontFamily: 'inherit' },
        }),
        h(
          'div',
          { className: 'erw-work-actions' },
          h('button', { type: 'button', className: 'erw-work-btn', 'data-primary': 'true', onClick: onSubmit, disabled: busy }, busy ? '写入中…' : '写入工作台'),
          notice ? h('span', { className: 'erw-work-note', style: { wordBreak: 'break-all' } }, notice) : null,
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

    /**
     * 隐形桥（session 作用域）：把当前会话 id 交给 root 作用域的面板，
     * 使面板按钮能用 `conversation.input.for(actx).insertReference()` 插入引用。
     */
    function ComposerBridge(props) {
      const sessionId = props?.session?.sessionId ?? null;
      useEffect(() => {
        if (!sessionId) return undefined;
        // 每次挂载发一个令牌：卸载时只清掉自己写的那份，
        // 否则切换会话时"旧桥卸载 → 把新桥的记录也清了"。
        const token = {};
        composerBridge = { sessionId, token };
        rememberLastSession(sessionId);
        return () => {
          if (composerBridge && composerBridge.token === token) composerBridge = null;
        };
      }, [sessionId]);
      return null;
    }

    /** 最近一次渲染过输入框的会话（localStorage，跨面板页可用）。 */
    const LAST_SESSION_KEY = 'erw:lastSession';
    function rememberLastSession(sessionId) {
      try {
        window.localStorage.setItem(LAST_SESSION_KEY, String(sessionId));
      } catch {
        // 隐私模式等写入失败时忽略。
      }
    }
    function readLastSession() {
      try {
        return window.localStorage.getItem(LAST_SESSION_KEY) || '';
      } catch {
        return '';
      }
    }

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
      inject: ['slots', 'layout', 'sidebarRightTabs', 'inputTriggers', 'sessions'],
      apply(ctx) {
        clientCtx = ctx;

        /* 左侧面板列表「科研工作台」→ 主面板。 */
        ctx.slots.inject('sidebar.panellist', () =>
          ctx.slots.register(
            { name: 'sidebar.panellist', id: PANEL_ID, order: 60, label: () => '科研工作台' },
            PanelIcon,
          ),
        );
        ctx.slots.inject('main', () =>
          ctx.slots.register({ name: 'main', key: PANEL_ID }, ErwPanel),
        );

        /* 左侧边栏底部悬浮卡：今日待办摘要，点击打开面板「今日」。 */
        ctx.slots.inject('sidebar.footer.action', () =>
          ctx.slots.register(
            { name: 'sidebar.footer.action', id: 'erw-today', order: 90 },
            TodayFooterCard,
          ),
        );

        /* 隐形输入桥：拿到当前会话 id，供面板「插入对话」直接插引用 chip。 */
        ctx.slots.inject('conversation.input.dock', () =>
          ctx.slots.register(
            { name: 'conversation.input.dock', id: 'erw-composer-bridge', order: 90 },
            ComposerBridge,
          ),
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

        /* @ 触发源：工作台条目 / 目录 / 文件，选中插入引用 chip，发送时展开内容。 */
        if (ctx.inputTriggers && typeof ctx.inputTriggers.registerSource === 'function') {
          ctx.effect(() => ctx.inputTriggers.registerSource({
            trigger: '@',
            name: 'erw-workbench',
            order: 30,
            showGroupTitle: true,
            async candidates(_session, req) {
              const query = String(req?.query ?? '').trim();
              const toEntry = (item) => ({
                name: item.id,
                label: item.title || item.id,
                description: [kindLabel(item.kind), item.project].filter(Boolean).join(' · '),
                icon: 'file',
                value: `entry:${item.id}`,
              });
              const toNode = (node) => (node.type === 'dir'
                ? {
                    name: `${node.path}/`,
                    label: `${node.name}/`,
                    description: '目录',
                    icon: 'folder',
                    value: `dir:${node.path}`,
                    drill: true,
                  }
                : {
                    name: node.path,
                    label: node.name,
                    description: formatSize(node.size),
                    icon: 'file',
                    value: `file:${node.path}`,
                  });
              const listDir = async (dirPath, filter) => {
                const data = await api(`/tree?path=${encodeURIComponent(dirPath)}&depth=1`);
                const children = data?.node?.children ?? [];
                const needle = String(filter ?? '').toLowerCase();
                return children
                  .filter((node) => !needle || String(node.name).toLowerCase().includes(needle))
                  .slice(0, 40)
                  .map(toNode);
              };
              try {
                if (query.includes('/')) {
                  const cut = query.lastIndexOf('/');
                  return await listDir(query.slice(0, cut), query.slice(cut + 1));
                }
                const [entries, root] = await Promise.all([
                  query
                    ? api(`/search?q=${encodeURIComponent(query)}&limit=10`).then((data) => (data.items ?? []).map(toEntry))
                    : api('/entries?limit=6').then((data) => (data.items ?? []).map(toEntry)),
                  listDir('', query).catch(() => []),
                ]);
                return [...root, ...entries].slice(0, 40);
              } catch {
                return [];
              }
            },
            onPick(pick) {
              const candidate = pick?.candidate ?? {};
              const value = String(candidate.value || candidate.name || '');
              if (pick?.action === 'drill' && value.startsWith('dir:')) {
                return { text: `${value.slice(4)}/`, continue: true };
              }
              const label = candidate.label || candidate.name || '工作台条目';
              return {
                insert: {
                  source: 'erw-workbench',
                  ref: value,
                  label,
                  appearance: value.startsWith('dir:') ? 'folder' : 'file',
                  clipboardText: `@${label}`,
                },
              };
            },
            codec: {
              clipboardText(ref) {
                return `@${ref}`;
              },
              async serialize(ref) {
                const raw = String(ref ?? '');
                const sep = raw.indexOf(':');
                const kind = sep >= 0 ? raw.slice(0, sep) : '';
                const id = sep >= 0 ? raw.slice(sep + 1) : raw;
                try {
                  if (kind === 'entry' && id) {
                    // 只给路径与标题，正文交给模型按需读取
                    const data = await api(`/entry?id=${encodeURIComponent(id)}`);
                    const entry = data?.entry ?? {};
                    return entryRef(entry);
                  }
                  if (kind === 'text') {
                    // ref 形如 text:<docId>:<encodeURIComponent(选中文本)>
                    const rest = String(ref ?? '').slice('text:'.length);
                    const cut = rest.indexOf(':');
                    const docId = cut >= 0 ? rest.slice(0, cut) : '';
                    const quoted = cut >= 0 ? decodeURIComponent(rest.slice(cut + 1)) : '';
                    let head = '【知识条目片段】';
                    if (docId) {
                      try {
                        const data = await api(`/entry?id=${encodeURIComponent(docId)}`);
                        const entry = data?.entry ?? {};
                        head = `【知识条目片段】${entry.title || docId}\n路径：${docPath(entry)}\n\n`;
                      } catch {
                        head = `【知识条目片段】${docId}\n\n`;
                      }
                    }
                    return `${head}${quoted}`;
                  }
                  if (kind === 'section') {
                    // ref 形如 sec:<docId>:<encodeURIComponent(小节标题)>
                    const rest = String(ref ?? '').slice('section:'.length);
                    const cut = rest.indexOf(':');
                    const docId = cut >= 0 ? rest.slice(0, cut) : rest;
                    const heading = cut >= 0 ? decodeURIComponent(rest.slice(cut + 1)) : '';
                    if (!docId || !heading) return `【知识条目小节】${heading}`;
                    const data = await api(`/entry?id=${encodeURIComponent(docId)}`);
                    const entry = data?.entry ?? {};
                    return sectionQuote(entry, heading, entry.body);
                  }
                  if (kind === 'file' && id) {
                    const data = await api(`/file?path=${encodeURIComponent(id)}`);
                    if (data?.binary) return `【工作台文件】${id}（二进制，未展开）`;
                    return quoteBlock(`【工作台文件】${id}`, [], String(data?.text ?? ''));
                  }
                  if (kind === 'dir') {
                    const data = await api(`/tree?path=${encodeURIComponent(id)}&depth=2`);
                    const files = [];
                    const walk = (node, prefix) => {
                      for (const child of node?.children ?? []) {
                        if (child.type === 'dir') walk(child, `${prefix}${child.name}/`);
                        else files.push(`${prefix}${child.name}`);
                      }
                    };
                    walk(data?.node, '');
                    return `【工作台目录】${id || '/'}\n${files.slice(0, 200).join('\n')}${files.length > 200 ? '\n…' : ''}`;
                  }
                } catch {
                  return `【工作台引用】${raw}（读取失败）`;
                }
                return raw;
              },
            },
          }), 'erw: @ trigger source');
        }
      },
    };
  },
});
