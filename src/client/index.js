    const React = require("react");
    // 上游 updater（同 bundle）以裸标识符调用这五个 React API；必须从同一份 React 绑定。
    const { createElement, useState, useRef, useEffect, useCallback } = React;

    const TYPE_ID = "@vagrant/dsh-sticky-notes/notes";
    // 本 bundle 的**内容指纹**（不是版本号——版本号区分不了同版内多次修订）。
    // 由 tools/stamp-client-build.mjs 按说明书配方盖章；render-smoke 断言它与配方一致 ⇒ 忘盖章即红。
    const CLIENT_BUILD = "__CLIENT_BUILD__";
    // 内嵌更新模块（官方 dsh-embedded-updater v0.2.22，随包构建内嵌）。
    // 配置前言由 scripts/build.mjs 经官方 assembleUpdaterClient 注入到同一 factory 作用域；
    // 没有配置任何更新来源时不 mount 官方客户端，也不提供任何可执行的更新入口。
    const STICKY_UPDATER_CONFIG = typeof EMBEDDED_UPDATER_CONFIG !== "undefined" && EMBEDDED_UPDATER_CONFIG !== null ? EMBEDDED_UPDATER_CONFIG : null;
    const STICKY_UPDATER_VERSION = STICKY_UPDATER_CONFIG && STICKY_UPDATER_CONFIG.manifest ? String(STICKY_UPDATER_CONFIG.manifest.version || "") : "";
    const STICKY_UPDATER_CONFIGURED = Boolean(STICKY_UPDATER_CONFIG && Array.isArray(STICKY_UPDATER_CONFIG.sources) && STICKY_UPDATER_CONFIG.sources.length > 0);
    const KIND = "sticky-notes";
    const SVC = "@vagrant/dsh-sticky-notes#stickyNotes";

    // 与**官方生成物**一致的极简 strict codec（0.1.21 修正；ERD 2026-10-02 v5 报告定位）。
    //
    // 为什么必须是 create 工厂，而不是直接给 schema 对象：
    //   · 校验点 dsh-typert-registry/lib/client.js:1357
    //       if (typeof codec.create !== "function") throw new Error(`typert: ${subject} strict codec has no create() factory`);
    //     —— 旧写法（mode/typeSymbol + 一个 schema 字段、没有 create）⇒ 在 **$mount 内部**的 descriptor 校验就抛，
    //        与 remote 服务是否就绪无关（抢跑修法救不了它）⇒ 客户端 fiber FAILED
    //        ⇒ 页面报 "@vagrant/dsh-sticky-notes: failed" / "1 entry did not activate"。
    //   · 消费点 dsh-api-gateway/lib/index.js:1504
    //       value = codec.create().parse(value);
    //     —— 工厂返回的对象要带 .parse；这里透明透传（我们的载荷都是 JSON）。
    //   · 官方生成物对照：dsh-goal/lib/typert.remote-client.js 用 create: 21 处、schema: 0 处。
    function strictCodec(sym) {
      return { mode: "strict", typeSymbol: sym, create: () => ({ parse: (v) => v }) };
    }

    const CONTRIBUTION = {
      package: "@vagrant/dsh-sticky-notes",
      descriptors: ["listNotes", "readNote", "listTags", "registerTag", "updateTag", "deleteTag", "replaceTag", "getConfig", "getInjectionStats", "reportClient", "saveConfig", "createNote", "saveNote", "deleteNote"].map((method) => ({
        id: SVC + "/" + method,
        service: "stickyNotes",
        namespace: "stickyNotes",
        method,
        invocation: { kind: "direct" },
        parameters: [{ name: "args", wire: "args", source: "json", codec: strictCodec(SVC + "/" + method + ":args") }],
        result: strictCodec(SVC + "/" + method + ":result")
      }))
    };

    const CSS = [
      ".ksn-root{box-sizing:border-box;display:grid;grid-template-columns:minmax(170px,33%) minmax(0,1fr);grid-template-rows:auto minmax(0,1fr);gap:8px;height:100%;min-width:0;min-height:0;padding:10px;color:var(--dsw-alias-label-primary);font-size:13px;line-height:1.45}",
      ".ksn-header{grid-column:1/-1;display:flex;align-items:center;gap:8px;min-width:0;padding:0 2px 8px;border-bottom:1px solid var(--dsw-alias-border-l1)}",
      ".ksn-header-icon{color:var(--dsw-alias-label-secondary);display:inline-flex;flex:none}",
      ".ksn-header-title{font-size:14px;font-weight:650;white-space:nowrap}",
      ".ksn-header-subtitle{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-label-caption);font-size:12px}",
      ".ksn-header-state{margin-left:auto;flex:none;color:var(--dsw-alias-label-caption);font-size:11px;white-space:nowrap}",
      ".ksn-side{display:flex;flex-direction:column;gap:8px;min-width:0;min-height:0;overflow:hidden}",
      ".ksn-scope-tabs{display:flex;flex-wrap:wrap;gap:4px;flex:none}",
      ".ksn-scope-toolbar{display:flex;align-items:center;gap:4px;flex:none;padding:0 0 8px;border-bottom:1px solid var(--dsw-alias-border-l1)}",
      ".ksn-tool-button{box-sizing:border-box;width:28px;height:28px;display:inline-flex;align-items:center;justify-content:center;border:1px solid transparent;border-radius:8px;background:transparent;color:var(--dsw-alias-label-secondary);padding:5px;cursor:pointer}",
      ".ksn-tool-button:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}",
      ".ksn-tool-button[data-active=true]{border-color:var(--dsw-alias-border-l2);background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}",
      ".ksn-tool-button:disabled{cursor:default;opacity:.48}",
      ".ksn-tool-button:disabled:hover{background:transparent;color:var(--dsw-alias-label-secondary)}",
      ".ksn-search-row{display:flex;flex:none;min-width:0;padding-bottom:8px}",
      ".ksn-search-input{box-sizing:border-box;width:100%;min-width:0;height:28px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;padding:4px 8px;outline:none}",
      ".ksn-search-input:focus{border-color:var(--dsw-alias-state-business-primary,#4d9cff)}",
      ".ksn-search-input::placeholder{color:var(--dsw-alias-label-caption)}",
      ".ksn-scope-button{border:1px solid transparent;border-radius:8px;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;padding:5px 8px;cursor:pointer;white-space:nowrap}",
      ".ksn-scope-button:hover{background:var(--dsw-alias-interactive-bg-hover)}",
      ".ksn-scope-button[data-active=true]{border-color:var(--dsw-alias-border-l2);background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}",
      ".ksn-list{display:flex;flex-direction:column;gap:4px;min-width:0;min-height:0;overflow:auto;padding-right:4px}",
      ".ksn-note-row{display:flex;align-items:center;gap:2px;min-width:0}",
      ".ksn-note-row .ksn-note-item{flex:1;min-width:0}",
      ".ksn-note-item{display:flex;flex-direction:column;gap:2px;width:100%;min-width:0;box-sizing:border-box;border:1px solid transparent;border-radius:9px;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;text-align:left;padding:7px 9px;cursor:pointer}",
      ".ksn-note-item:hover{background:var(--dsw-alias-interactive-bg-hover)}",
      ".ksn-note-item[data-selected=true]{border-color:var(--dsw-alias-border-l2);background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}",
      ".ksn-context-menu{position:fixed;z-index:20;min-width:126px;padding:4px;border:1px solid var(--dsw-alias-border-l2);border-radius:9px;background:var(--dsw-alias-bg-layer-2,var(--dsw-alias-bg-layer-1,#202124));box-shadow:0 10px 28px rgba(0,0,0,.32)}",
      ".ksn-context-menu button{display:block;width:100%;border:0;border-radius:6px;background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;text-align:left;padding:7px 9px;cursor:pointer}",
      ".ksn-context-menu button:hover{background:var(--dsw-alias-interactive-bg-hover)}",
      ".ksn-context-menu button.danger{color:var(--dsw-alias-state-error-primary,#e05a5a)}",
      ".ksn-context-menu .ksn-menu-note{padding:6px 9px 4px;color:var(--dsw-alias-label-caption);font-size:11px}",
      ".ksn-note-title{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:12px}",
      ".ksn-note-meta{display:flex;align-items:center;gap:5px;color:var(--dsw-alias-label-caption);font-size:11px}",
      ".ksn-note-dot{width:6px;height:6px;flex:none;border-radius:999px;background:var(--dsw-alias-state-success-primary,#31a86e)}",
      ".ksn-note-warn{flex:none;color:var(--dsw-alias-state-warn-primary,#d99b2b)}",
      ".ksn-note-dot.manual{background:var(--dsw-alias-state-warn-primary,#d6a53a)}",
      ".ksn-note-dot.disabled{background:var(--dsw-alias-label-tertiary)}",
      ".ksn-note-item[data-pinned=true]{border-color:rgba(214,165,58,.45)}",
      ".ksn-note-item[data-pinned=true] .ksn-note-title{color:var(--dsw-alias-label-primary)}",
      ".ksn-empty{padding:12px 4px;color:var(--dsw-alias-label-tertiary);font-size:12px}",
      ".ksn-error{padding:8px 10px;margin:0 0 8px;border:1px solid var(--dsw-alias-state-error-primary,#e05a5a);border-radius:8px;color:var(--dsw-alias-state-error-primary,#e05a5a);font-size:12px;white-space:pre-wrap;overflow-wrap:anywhere}",
      ".ksn-content{display:flex;flex-direction:column;gap:12px;min-width:0;min-height:0;overflow:auto;border-left:1px solid var(--dsw-alias-border-l1);padding:0 2px 0 12px}",
      ".ksn-content-head{display:flex;align-items:center;gap:8px;min-width:0}",
      ".ksn-content-title{min-width:0;flex:1;color:var(--dsw-alias-label-primary);font-size:16px;font-weight:650;line-height:1.35;overflow-wrap:anywhere}",
      ".ksn-content-actions{display:flex;align-items:center;gap:6px;flex:none}",
      ".ksn-edit-button{box-sizing:border-box;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;line-height:20px;padding:3px 12px;cursor:pointer;white-space:nowrap}",
      ".ksn-edit-button:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}",
      ".ksn-edit-button:disabled{cursor:default;opacity:.5}",
      ".ksn-edit-button:disabled:hover{background:transparent;color:var(--dsw-alias-label-secondary)}",
      ".ksn-edit-button.primary{border-color:var(--dsw-alias-state-business-primary,#4d9cff);color:var(--dsw-alias-state-business-primary,#4d9cff)}",
      ".ksn-edit-button.danger{border-color:var(--dsw-alias-state-error-primary,#e05a5a);color:var(--dsw-alias-state-error-primary,#e05a5a)}",
      ".ksn-edit-button.danger:hover{background:rgba(224,90,90,.12);color:var(--dsw-alias-state-error-primary,#e05a5a)}",
      ".ksn-title-input{box-sizing:border-box;width:100%;min-width:0;flex:1;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:16px;font-weight:650;padding:4px 8px;outline:none}",
      ".ksn-title-input:focus{border-color:var(--dsw-alias-state-business-primary,#4d9cff)}",
      ".ksn-edit-hint{flex:none;color:var(--dsw-alias-label-caption);font-size:11px}",
      ".ksn-mode{flex:none;border:1px solid var(--dsw-alias-border-l2);border-radius:999px;color:var(--dsw-alias-label-caption);font-size:11px;line-height:20px;padding:0 8px;white-space:nowrap}",
      ".ksn-content-info{display:flex;flex-wrap:wrap;align-items:center;gap:6px;color:var(--dsw-alias-label-caption);font-size:11px}",
      ".ksn-info-chip{border:1px solid var(--dsw-alias-border-l1);border-radius:999px;padding:2px 7px}",
      ".ksn-body{min-width:0;color:var(--dsw-alias-label-secondary);font-size:13px;line-height:1.65}",
      ".ksn-body-para{white-space:pre-wrap;overflow-wrap:anywhere}",
      ".ksn-body-literal{color:var(--dsw-alias-label-tertiary)}",
      ".ksn-body-heading{margin:14px 0 5px;color:var(--dsw-alias-label-primary);font-size:13.5px;font-weight:650}",
      ".ksn-body-subheading{margin:11px 0 4px;color:var(--dsw-alias-label-primary);font-size:13px;font-weight:600}",
      ".ksn-body-h4{margin:10px 0 3px;color:var(--dsw-alias-label-primary);font-size:12.5px;font-weight:600}",
      ".ksn-body-heading:first-child,.ksn-body-subheading:first-child,.ksn-body-h4:first-child{margin-top:0}",
      ".ksn-body-list{margin:6px 0;padding-left:22px}",
      ".ksn-body-list li{margin:2px 0}",
      ".ksn-body-quote{margin:8px 0;padding:2px 0 2px 12px;border-left:2px solid var(--dsw-alias-border-l2);color:var(--dsw-alias-label-secondary)}",
      ".ksn-body-hr{margin:14px 0;border:0;border-top:1px solid var(--dsw-alias-border-l1)}",
      ".ksn-body-code{margin:8px 0;border:1px solid var(--dsw-alias-border-l1);border-radius:10px;background:var(--dsw-alias-markdown-code-block,rgba(127,127,127,.12));overflow:hidden}",
      ".ksn-body-code-lang{padding:4px 10px;border-bottom:1px solid var(--dsw-alias-border-l1);color:var(--dsw-alias-label-caption);font-family:var(--ds-font-family-code,ui-monospace,Menlo,monospace);font-size:11px}",
      ".ksn-body-code pre{margin:0;padding:10px;overflow-x:auto;font-family:var(--ds-font-family-code,ui-monospace,Menlo,monospace);font-size:12px;line-height:1.6;color:var(--dsw-alias-label-primary)}",
      ".ksn-body-inline-code{font-family:var(--ds-font-family-code,ui-monospace,Menlo,monospace);font-size:12px;background:var(--dsw-alias-markdown-code-block,rgba(127,127,127,.14));border-radius:5px;padding:1px 5px;overflow-wrap:anywhere}",
      ".ksn-body-link{color:var(--dsw-alias-state-business-primary,#4d9cff);text-decoration:none;border-bottom:1px solid rgba(77,156,255,.35);overflow-wrap:anywhere}",
      ".ksn-body-link:hover{border-bottom-color:currentColor}",
      ".ksn-body-image{display:block;width:auto;height:auto;max-width:100%;max-height:240px;margin:8px 0;border-radius:10px;border:1px solid var(--dsw-alias-border-l1);cursor:zoom-in}",
      ".ksn-body-image:hover{border-color:var(--dsw-alias-state-business-primary,#4d9cff)}",
      ".ksn-lightbox{display:flex;flex-direction:column;align-items:center;gap:8px;max-width:94vw}",
      ".ksn-lightbox-img{display:block;width:auto;height:auto;max-width:94vw;max-height:86vh;border-radius:12px;border:1px solid var(--dsw-alias-border-l2);box-shadow:0 24px 64px rgba(0,0,0,.5)}",
      ".ksn-lightbox-cap{max-width:94vw;color:var(--dsw-alias-label-secondary);font-size:12px;text-align:center;overflow-wrap:anywhere}",
      ".ksn-body-input{box-sizing:border-box;width:100%;min-width:0;min-height:240px;flex:1;border:1px solid var(--dsw-alias-border-l2);border-radius:10px;background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;line-height:1.65;padding:10px;resize:vertical;outline:none;white-space:pre-wrap}",
      ".ksn-body-input:focus{border-color:var(--dsw-alias-state-business-primary,#4d9cff)}",
      ".ksn-mask{position:fixed;inset:0;z-index:60;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,.5)}",
      ".ksn-modal{box-sizing:border-box;display:flex;flex-direction:column;gap:12px;width:min(460px,92vw);max-height:84vh;overflow-y:auto;padding:16px;border:1px solid var(--dsw-alias-border-l2);border-radius:14px;background:var(--dsw-alias-bg-layer-2,var(--dsw-alias-bg-layer-1,#16161a));color:var(--dsw-alias-label-primary);box-shadow:0 18px 48px rgba(0,0,0,.42)}",
      ".ksn-modal.ksn-modal-fixed{height:min(84vh,640px);max-height:84vh;overflow:hidden}",
      ".ksn-modal-head{display:flex;align-items:flex-start;gap:6px;flex:none;min-width:0}",
      ".ksn-modal-head .ksn-modal-title{flex:1;min-width:0}",
      ".ksn-modal-body{display:flex;flex-direction:column;gap:12px;flex:1 1 auto;min-height:0;overflow-y:auto;scrollbar-gutter:stable;padding-right:2px}",
      ".ksn-modal-foot{display:flex;flex-direction:column;gap:8px;flex:none}",
      ".ksn-modal-title{font-size:14px;font-weight:700;overflow-wrap:anywhere}",
      ".ksn-modal-statusbar{display:flex;align-items:center;gap:6px;flex:none;min-width:0;min-height:24px}",
      ".ksn-modal-status{display:flex;align-items:center;gap:4px;flex:1 1 auto;min-width:0;color:var(--dsw-alias-label-caption);font-size:11px;line-height:1.45;white-space:nowrap}",
      ".ksn-modal-status-state{flex:none;white-space:nowrap}",
      ".ksn-modal-status-state[data-tone=error]{color:var(--dsw-alias-state-error-primary,#e05a5a)}",
      ".ksn-modal-status-narrow{display:none}",
      ".ksn-modal-status-prev{flex:none;white-space:nowrap;color:var(--dsw-alias-label-caption)}",
      ".ksn-modal-status-warn{display:flex;align-items:center;gap:4px;flex:none;min-width:0;color:var(--dsw-alias-state-warn-primary,#d99b2b);white-space:nowrap}",
      ".ksn-modal-status-part{flex:none;white-space:nowrap}",
      ".ksn-modal-status-icon{flex:none}",
      ".ksn-modal-diagnostics{display:flex;align-items:center;gap:2px;flex:none;min-width:0;color:var(--dsw-alias-label-caption);font-size:11px;white-space:nowrap}",
      "@media (max-width:420px){.ksn-modal-status{gap:3px;font-size:10.5px}.ksn-modal-status-warn{gap:3px}}",
      "@media (max-width:340px){.ksn-modal-status{gap:1px;font-size:10.5px}.ksn-modal-status-warn{gap:2px}.ksn-modal-status-icon{display:none}.ksn-modal-status-wide{display:none}.ksn-modal-status-narrow{display:inline}}",
      "@media (max-width:300px){.ksn-modal-status{gap:1px;font-size:10px}.ksn-modal-status-warn{gap:1px}.ksn-modal-status-icon{display:none}}",
      ".ksn-field{display:flex;flex-direction:column;gap:5px}",
      ".ksn-flabel{color:var(--dsw-alias-label-caption);font-size:11.5px}",
      ".ksn-modal-actions{display:flex;gap:8px;justify-content:flex-end;margin-top:2px}",
      ".ksn-modal-actions.between{justify-content:space-between}",
      ".ksn-subhead{display:flex;align-items:center;gap:6px;flex:none;font-size:12px;font-weight:600;color:var(--dsw-alias-label-primary)}",
      ".ksn-tag-modal-mask{position:fixed;inset:0;z-index:1100;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,.5)}",
      ".ksn-tag-modal{box-sizing:border-box;display:flex;flex-direction:column;gap:12px;width:min(420px,92vw);padding:16px;border:1px solid var(--dsw-alias-border-l2);border-radius:14px;background:var(--dsw-alias-bg-layer-2,var(--dsw-alias-bg-layer-1,#16161a));color:var(--dsw-alias-label-primary);box-shadow:0 18px 48px rgba(0,0,0,.42)}",
      ".ksn-tag-between{color:var(--dsw-alias-label-caption);font-size:12px;text-align:center}",
      ".ksn-tag-select{box-sizing:border-box;flex:1;min-width:0;height:32px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-layer-1,transparent);color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;padding:0 8px;outline:none}",
      ".ksn-tag-select-row{display:flex;flex-direction:column;gap:8px}",
      ".ksn-tag-picked{display:flex;flex-wrap:wrap;gap:6px;min-height:28px;align-items:center}",
      ".ksn-tag-error{border:1px solid var(--dsw-alias-state-error-primary,#e05a5a);border-radius:8px;padding:8px 10px;color:var(--dsw-alias-state-error-primary,#e05a5a);font-size:12px;overflow-wrap:anywhere}",
      ".ksn-modal-note{color:var(--dsw-alias-label-caption);font-size:11px;overflow-wrap:anywhere}",
      ".ksn-help-wrap{display:inline-flex;align-items:center;flex:none;min-width:0;vertical-align:middle}",
      ".ksn-help-btn{box-sizing:border-box;position:relative;width:24px;height:24px;display:inline-flex;align-items:center;justify-content:center;flex:none;border:0;border-radius:50%;background:transparent;color:var(--dsw-alias-label-caption);font:inherit;font-size:10px;line-height:1;padding:0;cursor:help}",
      ".ksn-help-btn::before{content:\"\";position:absolute;left:4px;top:4px;width:16px;height:16px;box-sizing:border-box;border:1px solid var(--dsw-alias-border-l2);border-radius:50%;background:transparent}",
      ".ksn-help-btn:hover{color:var(--dsw-alias-label-primary)}",
      ".ksn-help-btn:hover::before{border-color:var(--dsw-alias-state-business-primary,#4d9cff)}",
      ".ksn-help-btn:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary,#4d9cff);outline-offset:0}",
      ".ksn-help-btn[aria-expanded=true]{color:var(--dsw-alias-label-primary)}",
      ".ksn-help-btn[aria-expanded=true]::before{border-color:var(--dsw-alias-state-business-primary,#4d9cff)}",
      ".ksn-help-pop{position:fixed;z-index:1300;box-sizing:border-box;width:min(280px,calc(100vw - 16px));max-height:min(50vh,320px);overflow-y:auto;padding:8px 10px;border:1px solid var(--dsw-alias-border-l2);border-radius:10px;background:var(--dsw-alias-bg-layer-2,var(--dsw-alias-bg-layer-1,#202124));color:var(--dsw-alias-label-secondary);font-size:11.5px;line-height:1.6;white-space:pre-wrap;overflow-wrap:anywhere;text-align:left;box-shadow:0 10px 28px rgba(0,0,0,.32)}",
      ".ksn-help-pop:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary,#4d9cff);outline-offset:1px}",
      ".ksn-preview-line{box-sizing:border-box;width:100%;border:1px dashed var(--dsw-alias-border-l2);border-radius:8px;padding:6px 8px;font-family:var(--ds-font-family-code,ui-monospace,Menlo,monospace);font-size:11.5px;line-height:1.5;color:var(--dsw-alias-label-primary);white-space:pre-wrap;overflow-wrap:anywhere;user-select:text}",
      ".ksn-preview-unknown{box-sizing:border-box;width:100%;border:1px dashed var(--dsw-alias-state-error-primary,#e05a5a);border-radius:8px;padding:6px 8px;font-size:11.5px;line-height:1.5;color:var(--dsw-alias-state-error-primary,#e05a5a);overflow-wrap:anywhere}",
      ".ksn-title-hint{flex:none;color:var(--dsw-alias-label-caption);font-size:11px;line-height:1.5;overflow-wrap:anywhere}",
      ".ksn-conflict{border:1px solid var(--dsw-alias-state-warn-primary,#d99b2b);border-radius:8px;padding:6px 8px;font-size:11.5px;line-height:1.5;color:var(--dsw-alias-state-warn-primary,#d99b2b);overflow-wrap:anywhere}",
      ".ksn-preview-muted{opacity:.55}",
      ".ksn-tag-badge{flex:none;border:1px solid var(--dsw-alias-border-l2);border-radius:999px;padding:0 6px;font-size:10px;line-height:16px;color:var(--dsw-alias-label-caption)}",
      ".ksn-ledger-list{display:flex;flex-direction:column;gap:6px;max-height:52vh;overflow-y:auto}",
      ".ksn-ledger-item{display:flex;flex-direction:column;gap:3px;min-width:0;padding:6px 8px;border:1px solid var(--dsw-alias-border-l1);border-radius:8px}",
      ".ksn-ledger-head{display:flex;align-items:baseline;gap:8px;min-width:0}",
      ".ksn-ledger-name{flex:none;max-width:100%;font-size:12px;font-weight:600;overflow-wrap:anywhere}",
      ".ksn-ledger-count{margin-left:auto;flex:1 1 auto;min-width:0;color:var(--dsw-alias-label-caption);font-size:11px;text-align:right;white-space:normal;overflow-wrap:anywhere}",
      ".ksn-ledger-note{color:var(--dsw-alias-label-secondary);font-size:11px;overflow-wrap:anywhere}",
      ".ksn-ledger-sep{height:1px;background:var(--dsw-alias-border-l1)}",
      ".ksn-stats-card{box-sizing:border-box;height:50px;min-height:50px;padding:6px 8px;gap:2px;overflow:hidden}",
      ".ksn-stats-card .ksn-ledger-count{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;overflow-wrap:normal}",
      ".ksn-stats-card .ksn-ledger-note{flex:none;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}",
      ".ksn-stats-meta{flex:none;height:16px;line-height:1.45;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}",
      ".ksn-stats-prev{flex:none;color:var(--dsw-alias-label-caption);font-size:11px;white-space:nowrap}",
      ".ksn-mode-row{display:flex;flex-wrap:wrap;gap:6px}",
      ".ksn-settings-input{box-sizing:border-box;width:100%;min-width:0;height:30px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;padding:4px 8px;outline:none}",
      ".ksn-settings-input:focus{border-color:var(--dsw-alias-state-business-primary,#4d9cff)}",
      ".ksn-set{display:flex;flex-direction:column;gap:16px;color:var(--dsw-alias-label-primary)}",
      ".ksn-set-head{display:flex;align-items:center;gap:8px}",
      ".ksn-set-title{flex:1;min-width:0;font-size:16px;font-weight:600;line-height:24px}",
      ".ksn-set-btn{border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;line-height:22px;padding:3px 12px;cursor:pointer;white-space:nowrap}",
      ".ksn-set-btn:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}",
      ".ksn-set-hint{color:var(--dsw-alias-label-caption);font-size:11px;line-height:1.6}",
      ".ksn-set-group{display:flex;flex-direction:column;gap:10px;border:1px solid var(--dsw-alias-border-l1);border-radius:12px;padding:14px 16px}",
      ".ksn-set-group-title{font-size:13px;font-weight:600;color:var(--dsw-alias-label-primary)}",
      ".ksn-set-row{display:flex;align-items:center;gap:12px}",
      ".ksn-set-label{flex:1;min-width:0;font-size:13px;color:var(--dsw-alias-label-secondary)}",
      ".ksn-set-input{box-sizing:border-box;flex:none;width:132px;height:30px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;padding:4px 8px;outline:none;text-align:right}",
      ".ksn-set-input:focus{border-color:var(--dsw-alias-state-business-primary,#4d9cff)}",
      ".ksn-set-unit{flex:none;width:30px;color:var(--dsw-alias-label-caption);font-size:11px}",
      ".ksn-tag-view{height:100%;display:flex;flex-direction:column;gap:14px;min-height:0}",
      ".ksn-tag-box{box-sizing:border-box;flex:0 0 33%;min-height:120px;display:flex;flex-wrap:wrap;align-content:flex-start;gap:8px;border:1px solid var(--dsw-alias-border-l1);border-radius:12px;padding:12px;overflow:auto}",
      ".ksn-tag-chip{display:inline-flex;align-items:center;gap:4px;border:1px solid var(--dsw-alias-border-l2);border-radius:999px;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;line-height:24px;padding:0 6px 0 10px;white-space:nowrap;cursor:pointer}",
      ".ksn-tag-chip:hover{background:var(--dsw-alias-interactive-bg-hover)}",
      ".ksn-tag-chip.active{border-color:var(--dsw-alias-state-business-primary,#4d9cff);color:var(--dsw-alias-label-primary)}",
      ".ksn-set-btn.danger{border-color:var(--dsw-alias-state-error-primary,#e05a5a);color:var(--dsw-alias-state-error-primary,#e05a5a)}",
      ".ksn-set-btn.danger:hover{background:rgba(224,90,90,.12)}",
      ".ksn-tag-name{min-width:0;overflow:hidden;text-overflow:ellipsis}",
      ".ksn-tag-x{flex:none;width:18px;height:18px;display:inline-flex;align-items:center;justify-content:center;border:0;border-radius:50%;background:transparent;color:var(--dsw-alias-label-caption);font:inherit;font-size:11px;line-height:1;padding:0;cursor:pointer}",
      ".ksn-tag-x:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-state-error-primary,#e05a5a)}",
      ".ksn-tag-chip-count{margin-left:6px;color:var(--dsw-alias-label-caption);font-size:11px}",
      ".ksn-tag-empty{color:var(--dsw-alias-label-tertiary);font-size:12px}",
      ".ksn-tag-form{display:flex;flex-direction:column;gap:10px;border:1px solid var(--dsw-alias-border-l1);border-radius:12px;padding:14px 16px}",
      ".ksn-tag-input{flex:1;width:auto;text-align:left}",
      ".ksn-tag-actions{justify-content:flex-end}",
      ".ksn-set-btn.primary{border-color:var(--dsw-alias-state-business-primary,#4d9cff);color:var(--dsw-alias-state-business-primary,#4d9cff)}",
      ".ksn-set-btn:disabled{cursor:default;opacity:.5}",
      ".ksn-mode-button{border:1px solid var(--dsw-alias-border-l2);border-radius:999px;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:11px;line-height:22px;padding:0 11px;cursor:pointer}",
      ".ksn-mode-button[data-active=true]{border-color:var(--dsw-alias-state-business-primary,#4d9cff);color:var(--dsw-alias-state-business-primary,#4d9cff)}",
      "@media(max-width:560px){.ksn-root{grid-template-columns:1fr;grid-template-rows:auto minmax(160px,38%) minmax(0,1fr)}.ksn-content{border-left:0;border-top:1px solid var(--dsw-alias-border-l1);padding:10px 2px 0}.ksn-header-state{display:none}}"
    ].join("\n");

    const cssId = "@vagrant/dsh-sticky-notes/ui.css";
    if (typeof document !== "undefined" && document.querySelector("style[data-plugin-css=\"" + cssId + "\"]") === null) {
      const tag = document.createElement("style");
      tag.dataset.plugin = "@vagrant/dsh-sticky-notes";
      tag.dataset.pluginCss = cssId;
      tag.textContent = CSS;
      document.head.appendChild(tag);
    }

    // locale 是内嵌 updater 的 createTranslator(ctx.locale) 依赖；Cordis 未声明即访问会抛
    // `cannot get property "locale" without inject`，因此必须在此声明。
    const inject = ["slots", "remote", "sidebarRightTabs", "locale"];

    const SCOPE_LABELS = { global: "全局", local: "局部", private: "私有" };
    const MODE_LABELS = { fixed: "固定注入", automatic: "自动注入", title: "标题注入", manual: "手动读取", disabled: "禁用" };
    const MODE_ORDER = ["fixed", "automatic", "title", "manual", "disabled"];
    const TRACE_SCOPES = new Set(["global", "local", "private"]);
    const TRACE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
    const TRACE_TITLE_MARK = "以下是便利贴的标题索引";
    const TRACE_TITLE_SECTION = "sticky-notes:title";
    const TRACE_RUNTIME_SECTION = "sticky-notes:runtime";

    // ── 标题注入「索引行预览」＝宿主规则的第二份实现（改动必须同步）────────────
    // 权威实现只在宿主 lib/index.js，按名字检索（不写行号——宿主文件一长，行号就指错地方）：
    //   oneLineInjectionCopy() / neutralizePromptTemplateSyntax() / renderNoteForTitleIndex()
    // 客户端不能 import 宿主模块（宿主那份带 node:fs / cordis 依赖），所以这里逐字复刻，
    // 三条规则的对应关系：
    //   宿主 oneLineInjectionCopy           → titlePreviewOneLine      （同等单行化）
    //   宿主 neutralizePromptTemplateSyntax → titlePreviewNeutralize   （中性化）
    //   宿主 renderNoteForTitleIndex        → buildTitleIndexPreview   （行格式）
    // 漂移由 tests/title-preview.mjs 抓：它拿宿主真算出的索引行与这里的预览逐字比对。
    // 预览只给「模型看得见的那一行」＝定位参数 + 标题 + 标签；正文与标签备注一律不进。
    const TITLE_PREVIEW_BREAK = "\u200B";                    // 同宿主 PROMPT_TEMPLATE_BREAK（U+200B）
    // 宿主用 Buffer.byteLength(ch, "utf8") 决定补几个空格；这几个字符的 UTF-8 字节数是定死的，
    // 写成表是为了不依赖 Buffer（浏览器里没有）。漏一条就等于预览与注入不等长。
    const TITLE_PREVIEW_LINE_BREAK_BYTES = {
      "\r": 1, "\n": 1, "\v": 1, "\f": 1, "\u0085": 2, "\u2028": 3, "\u2029": 3
    };

    /** 同等单行化：把可能被渲染器当成换行的字符换成**等 UTF-8 字节数**的空格。 */
    function titlePreviewOneLine(value) {
      return String(value == null ? "" : value).replace(/[\r\n\u000B\u000C\u0085\u2028\u2029]/g, function (ch) {
        return " ".repeat(TITLE_PREVIEW_LINE_BREAK_BYTES[ch] || 1);
      });
    }

    /** 中性化：断开连续左花括号，用户内容不该意外拿到宿主模板语义（只改预览副本）。 */
    function titlePreviewNeutralize(value) {
      return String(value == null ? "" : value).replace(/\{(?=\{)/g, "{" + TITLE_PREVIEW_BREAK);
    }

    /**
     * 一条便利贴在 title 通道里的索引行（预览＝保存后模型会看到的那一行）。
     * 认不出来的东西**明说、不猜**：scope 不是 global/local/private、或 id 不合 locator 口径时，
     * 不给可复制的整行（怕用户照着半截行去调 sticky_notes_read），只给原因。
     * @param {{ scope?: string, id?: string, title?: string, tags?: string[] }} input
     * @returns {{ known: boolean, line: string, reason: string, fallbackTitle: boolean, emptyTags: boolean }}
     */
    function buildTitleIndexPreview(input) {
      const data = input && typeof input === "object" ? input : {};
      const scope = typeof data.scope === "string" ? data.scope.trim() : "";
      const id = typeof data.id === "string" ? data.id.trim() : "";
      const scopeKnown = TRACE_SCOPES.has(scope);
      const idKnown = TRACE_ID_RE.test(id);
      // 标题为空时宿主注入行放的是 id（listNotes 与 collectScopeForInjection 都是 `parsed.title || id`），
      // 这里同口径，并把它标出来让界面能说清「这一行现在靠 id 顶着」。
      const rawTitle = titlePreviewOneLine(data.title);
      const fallbackTitle = rawTitle.trim() === "" && idKnown;
      const title = fallbackTitle ? titlePreviewOneLine(id) : rawTitle;
      const tags = (Array.isArray(data.tags) ? data.tags : [])
        .map(titlePreviewOneLine)
        .filter(function (tag) { return tag !== ""; });
      // 与宿主同一装配顺序：先拼整行，再对整行中性化（标题/标签里的 {{ 才会被断开）。
      const line = titlePreviewNeutralize(
        "- (scope=" + scope + ", id=" + id + ") 「" + title + "」" +
        (tags.length ? "｜" + tags.join("、") : "")
      );
      const reasons = [];
      if (!scopeKnown) reasons.push("作用域未知（只认 global / local / private）");
      if (!idKnown) reasons.push("便利贴 id 未知或不合法（id 就是文件名，保存之后才有）");
      return {
        known: scopeKnown && idKnown,
        line: scopeKnown && idKnown ? line : "",
        reason: reasons.join("；"),
        fallbackTitle,
        emptyTags: tags.length === 0
      };
    }

    // ── 系统标签 / 规则贴：界面只认宿主字段，不按名字硬编码 ─────────────────────
    // 字段来源（宿主 V1.31 已落地，RPC 形状没变）：
    //   · listTags  → tags[0] = { tag, note, count, system: true }（内建「规矩」永远排第一，
    //                 台账里遗留的同名条目由宿主去重，界面拿到的是内建定义）
    //   · getConfig → presenceRuleTags（**生效的**在场集合 = 内建「规矩」+ 配置追加，宿主 presenceRuleTagsOf()）
    //               / ruleTags（只有配置追加那一份）；旧宿主没有 presence 时回退用 ruleTags
    //   · listNotes → 每条 note.ruleConflict（**已保存**状态的冲突，宿主只标不改）
    // 旧宿主不发 system 字段时，「规矩」在界面里就是普通标签的样子——不假装它是系统项。
    // 按需读取的模式集合与宿主 ON_DEMAND_LOAD_MODES（lib/index.js 同名常量）同口径：真判在宿主核心，
    // 界面这条只是**提前**提示（保存被拒时以宿主报错原文为准）。
    const ON_DEMAND_LOAD_MODES = ["title", "manual"];
    function isSystemTagItem(item) {
      return Boolean(item) && item.system === true;
    }
    /**
     * 生效的「在场」规则标签集合：新宿主给 presenceRuleTags（= 内建「规矩」+ 配置追加，
     * lib/index.js 的 presenceRuleTagsOf()），旧宿主只有 ruleTags（纯配置那一份）⇒ 回退用它。
     * 配置留空只取消**额外**追加的标签，取消不了内建「规矩」。
     * @param {{ presenceRuleTags?: string[], ruleTags?: string[] }} source getConfig / getInjectionStats 的载荷
     */
    function presenceTagsOf(source) {
      const src = source && typeof source === "object" ? source : {};
      const names = Array.isArray(src.presenceRuleTags) ? src.presenceRuleTags : src.ruleTags;
      return (Array.isArray(names) ? names : []).map(String).filter(function (tag) { return tag !== ""; });
    }

    /** 标签草稿字符串（逗号分隔）⇒ 去空数组；编辑器 / 设置弹层 / 新建弹窗共用同一解析口径。 */
    function parseTagDraft(text) {
      return String(text || "").split(/[,，]/).map(function (t) { return t.trim(); }).filter(Boolean);
    }
    // 「至少 1 个」与「只选已注册」的口径文案：三个挂载点共用，HelpTip 只是增强不是唯一载体。
    const TAG_PICKER_HELP = "只能选已注册的标签；未注册的普通标签不能写进便利贴，去「设置 → 便利贴 → 标签管理」注册。内建系统标签不受这条限制。";

    /** 让“最后一次请求”成为唯一可提交者：切换会话或关闭弹窗即作废旧 token。 */
    function createLoadGate() {
      let generation = 0;
      return {
        begin(sessionId) { return { generation: ++generation, sessionId }; },
        current(ticket, sessionId) {
          return ticket !== null && ticket !== undefined
            && ticket.generation === generation && ticket.sessionId === sessionId;
        },
        invalidate() { generation += 1; }
      };
    }

    function traceEvent(entry) {
      return entry && entry.type === "event" && entry.event && typeof entry.event.type === "string"
        ? entry.event
        : null;
    }

    function traceReadArgs(raw) {
      let value;
      try { value = JSON.parse(String(raw)); } catch { return { argsState: "malformed", scope: null, id: null }; }
      if (value === null || typeof value !== "object" || Array.isArray(value)) {
        return { argsState: "malformed", scope: null, id: null };
      }
      const scope = typeof value.scope === "string" ? value.scope.trim().toLowerCase() : "";
      const id = typeof value.id === "string" ? value.id.trim() : "";
      const scopeOk = TRACE_SCOPES.has(scope);
      const idOk = TRACE_ID_RE.test(id);
      return {
        scope: scopeOk ? scope : null,
        id: idOk ? id : null,
        argsState: scopeOk && idOk ? "ok" : !scopeOk && !idOk ? "invalid" : !scopeOk ? "invalid-scope" : "invalid-id"
      };
    }

    /** 只从专名 title section 的、行首稳定 locator 取 scope/id；标题/标签一律丢弃。 */
    function traceTitleLocators(text) {
      const out = [];
      const seen = new Set();
      for (const rawLine of String(text == null ? "" : text).split("\n")) {
        const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
        const hit = /^- \(scope=(global|local|private), id=([A-Za-z0-9][A-Za-z0-9._-]{0,63})\)/.exec(line);
        if (!hit) continue;
        const key = hit[1] + "/" + hit[2];
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({ scope: hit[1], id: hit[2] });
      }
      return out;
    }

    /**
     * 最新 runtime snapshot 的标题归因。
     * 只认专名 sticky-notes:title；旧混合 sticky-notes:runtime 不解析。
     * 缺专名、窗口不全、被拒/无快照一律返回未知或 not-present，不向更早回退。
     */
    function traceTitleState(events, turnStartSeq, hasMore) {
      let latest = null;
      for (let i = events.length - 1; i >= 0; i -= 1) {
        const event = events[i];
        if (event.type !== "user/message") continue;
        const source = event.data && event.data.source;
        if (source && source.kind === "runtime-context" && source.form === "snapshot") {
          latest = event;
          break;
        }
      }
      if (latest === null) {
        return { state: hasMore ? "unknown" : "not-recorded", snapshotSeq: null, locators: [], empty: false };
      }
      const sections = Array.isArray(latest.data?.source?.sections) ? latest.data.source.sections : [];
      const titleSection = sections.find((section) => section && section.name === TRACE_TITLE_SECTION);
      const runtimeSection = sections.find((section) => section && section.name === TRACE_RUNTIME_SECTION);
      if (titleSection) {
        const locators = traceTitleLocators(titleSection.text);
        return {
          state: latest.seq >= turnStartSeq ? "recorded-this-turn" : "inherited",
          snapshotSeq: latest.seq,
          locators,
          empty: locators.length === 0
        };
      }
      if (runtimeSection && typeof runtimeSection.text === "string" && runtimeSection.text.includes(TRACE_TITLE_MARK)) {
        return { state: "legacy-mixed", snapshotSeq: latest.seq, locators: [], empty: false };
      }
      return { state: "not-present", snapshotSeq: latest.seq, locators: [], empty: false };
    }

    function traceHeaderInfo(event) {
      const data = event.data || {};
      const header = data.header || {};
      const config = header.config || {};
      return {
        seq: event.seq,
        reason: typeof data.reason === "string" ? data.reason : "unknown",
        startsSeries: data.startsSeries === true,
        provider: typeof config.provider === "string" ? config.provider : null,
        model: typeof config.model === "string" ? config.model : null,
        toolCount: Array.isArray(header.tools) ? header.tools.length : 0
      };
    }

    function traceEndState(endEvent) {
      if (!endEvent) return { kind: "open", code: null };
      const reason = endEvent.data && endEvent.data.reason;
      const known = new Set(["completed", "aborted", "blocked", "error", "max-tokens", "interrupted", "forked"]);
      if (!reason || !known.has(reason.kind)) return { kind: "other", code: null };
      const code = reason.kind === "error" && reason.error && typeof reason.error.code === "string"
        ? reason.error.code
        : null;
      return { kind: reason.kind, code };
    }

    /**
     * 纯函数：从 session.events 的一页记录推导“本轮记录”。
     * 不读磁盘、不读正文、不推断 provider 收没收到，也不把 header 数当请求数。
     */
    function buildTurnRecord(page) {
      const records = page && Array.isArray(page.records) ? page.records : [];
      const hasMore = Boolean(page && page.hasMore);
      const pageCursor = page && Number.isSafeInteger(page.cursor) ? page.cursor : null;
      const events = records.map(traceEvent).filter(Boolean);
      let startIndex = -1;
      for (let i = events.length - 1; i >= 0; i -= 1) {
        if (events[i].type === "turn/start") { startIndex = i; break; }
      }
      if (startIndex < 0) {
        return {
          available: false,
          reason: hasMore ? "window-incomplete" : "no-turn",
          windowHasMore: hasMore,
          pageCursor
        };
      }
      const startEvent = events[startIndex];
      const turnNumber = startEvent.data?.turn;
      let endIndex = -1;
      for (let i = startIndex + 1; i < events.length; i += 1) {
        if (events[i].type === "turn/end" && events[i].data?.turn === turnNumber) { endIndex = i; break; }
      }
      const endEvent = endIndex >= 0 ? events[endIndex] : null;
      const inTurn = events.slice(startIndex, endIndex >= 0 ? endIndex + 1 : events.length);
      const endState = traceEndState(endEvent);
      const titleIndex = traceTitleState(events, startEvent.seq, hasMore);

      const headers = [];
      const inherited = (() => {
        for (let i = startIndex - 1; i >= 0; i -= 1) {
          if (events[i].type === "request/header") return traceHeaderInfo(events[i]);
        }
        return null;
      })();

      const steps = [];
      const stepByNumber = new Map();
      let activeStep = null;
      for (const event of inTurn) {
        if (event.type === "step/start") {
          activeStep = {
            step: event.data.step,
            startSeq: event.seq,
            endSeq: null,
            attempts: [],
            reads: []
          };
          steps.push(activeStep);
          stepByNumber.set(event.data.step, activeStep);
          continue;
        }
        if (event.type === "step/end") {
          const step = stepByNumber.get(event.data.step);
          if (step) step.endSeq = event.seq;
          continue;
        }
        if (event.type === "request/header") {
          headers.push(Object.assign(traceHeaderInfo(event), {
            step: activeStep ? activeStep.step : null
          }));
          continue;
        }
        if (event.type === "assistant/attempt" || event.type === "assistant/message") {
          const step = stepByNumber.get(event.data?.step);
          if (step) step.attempts.push({ seq: event.seq, kind: event.type });
        }
      }

      const calls = inTurn.filter((event) => event.type === "tool/call" && event.data?.name === "sticky_notes_read");
      const resultsByKey = new Map();
      for (const event of inTurn) {
        if (event.type !== "tool/result") continue;
        const message = event.data?.message;
        if (!message || typeof message.toolCallId !== "string") continue;
        const key = String(event.data.turn) + ":" + String(event.data.step) + ":" + message.toolCallId;
        const list = resultsByKey.get(key) || [];
        list.push(event);
        resultsByKey.set(key, list);
      }
      const callCounts = new Map();
      for (const event of calls) {
        const key = String(event.data.turn) + ":" + String(event.data.step) + ":" + String(event.data.callId || "");
        callCounts.set(key, (callCounts.get(key) || 0) + 1);
      }
      for (const event of calls) {
        const step = stepByNumber.get(event.data?.step);
        if (!step) continue;
        const callId = String(event.data.callId || "");
        const key = String(event.data.turn) + ":" + String(event.data.step) + ":" + callId;
        const results = resultsByKey.get(key) || [];
        const locator = traceReadArgs(event.data.arguments);
        let status = endEvent ? "unknown" : "pending";
        let resultSeq = null;
        let errorCode = null;
        if ((callCounts.get(key) || 0) > 1 || results.length > 1) {
          status = "ambiguous";
        } else if (results.length === 1) {
          const result = results[0];
          resultSeq = result.seq;
          const resultTurn = result.data?.turn;
          const resultStep = result.data?.step;
          if (resultTurn !== event.data.turn || resultStep !== event.data.step) {
            status = "mismatch";
          } else {
            const message = result.data?.message;
            if (!message) {
              status = "inconsistent";
            } else if (message.isError === true) {
              status = "failure";
              errorCode = result.data?.error && typeof result.data.error.code === "string"
                ? result.data.error.code
                : null;
            } else if (message.isError === false) {
              status = result.data?.error ? "inconsistent" : "success";
            } else {
              status = "unconfirmed";
            }
          }
        }
        step.reads.push({
          callSeq: event.seq,
          resultSeq,
          callId,
          scope: locator.scope,
          id: locator.id,
          argsState: locator.argsState,
          status,
          errorCode
        });
      }

      return {
        available: true,
        windowHasMore: hasMore,
        pageCursor,
        turn: {
          number: turnNumber,
          startSeq: startEvent.seq,
          endSeq: endEvent ? endEvent.seq : null,
          endKind: endState.kind,
          endCode: endState.code,
          headers,
          inheritedHeader: headers.length === 0 ? inherited : null,
          inheritedHeaderUnknown: headers.length === 0 && inherited === null && hasMore,
          steps
        },
        titleIndex
      };
    }

    function PinGlyph(props) {
      const size = props.size || 16;
      return React.createElement("svg", {
        width: size, height: size, viewBox: "0 0 16 16", fill: "none",
        className: props.className, "aria-hidden": "true"
      },
        React.createElement("path", { d: "M5 2.5h6M6 2.5v4l-1.8 2.1h7.6L10 6.5v-4M8 8.6v4.9", stroke: "currentColor", strokeWidth: 1.2, strokeLinecap: "round", strokeLinejoin: "round" })
      );
    }

    function SearchGlyph(props) {
      const size = props.size || 16;
      return React.createElement("svg", {
        width: size, height: size, viewBox: "0 0 16 16", fill: "none",
        className: props.className, "aria-hidden": "true"
      },
        React.createElement("circle", { cx: 6.8, cy: 6.8, r: 3.8, stroke: "currentColor", strokeWidth: 1.25 }),
        React.createElement("path", { d: "m9.7 9.7 3.1 3.1", stroke: "currentColor", strokeWidth: 1.25, strokeLinecap: "round" })
      );
    }

    function PlusGlyph(props) {
      const size = props.size || 16;
      return React.createElement("svg", {
        width: size, height: size, viewBox: "0 0 16 16", fill: "none",
        className: props.className, "aria-hidden": "true"
      },
        React.createElement("path", { d: "M8 3v10M3 8h10", stroke: "currentColor", strokeWidth: 1.25, strokeLinecap: "round" })
      );
    }

    function GearGlyph(props) {
      const size = props.size || 16;
      return React.createElement("svg", {
        width: size, height: size, viewBox: "0 0 16 16", fill: "none",
        className: props.className, "aria-hidden": "true"
      },
        React.createElement("path", { d: "M6.8 2.1h2.4l.35 1.35c.35.13.68.32.98.57l1.34-.38 1.2 2.08-1 1c.06.36.06.73 0 1.09l1 1-1.2 2.08-1.34-.38c-.3.25-.63.44-.98.57l-.35 1.35H6.8l-.35-1.35a4.6 4.6 0 0 1-.98-.57l-1.34.38-1.2-2.08 1-1a4.6 4.6 0 0 1 0-1.09l-1-1 1.2-2.08 1.34.38c.3-.25.63-.44.98-.57L6.8 2.1Z", stroke: "currentColor", strokeWidth: 1.05, strokeLinejoin: "round" }),
        React.createElement("circle", { cx: 8, cy: 7.27, r: 1.65, stroke: "currentColor", strokeWidth: 1.05 })
      );
    }

    /** 用量字形：柱状仪表（三条柱对应三条注入通道）。 */
    function GaugeGlyph(props) {
      const size = props.size || 16;
      return React.createElement("svg", {
        width: size, height: size, viewBox: "0 0 16 16", fill: "none",
        className: props.className, "aria-hidden": "true"
      },
        React.createElement("path", { d: "M3 13V8.5M8 13V3.5M13 13v-6", stroke: "currentColor", strokeWidth: 1.6, strokeLinecap: "round" })
      );
    }

    /** 本轮记录字形：会话日志纸页（多条横线），与用量柱状仪表明确区分。 */
    function LedgerGlyph(props) {
      const size = props.size || 16;
      return React.createElement("svg", {
        width: size, height: size, viewBox: "0 0 16 16", fill: "none",
        className: props.className, "aria-hidden": "true"
      },
        React.createElement("rect", { x: 3, y: 2.5, width: 10, height: 11, rx: 1.5, stroke: "currentColor", strokeWidth: 1.2 }),
        React.createElement("path", { d: "M5.5 5.5h5M5.5 8h5M5.5 10.5h3", stroke: "currentColor", strokeWidth: 1.2, strokeLinecap: "round" })
      );
    }

    /** 链接地址白名单：只放行 http/https/mailto，挡掉 javascript: 之类。 */
    function safeLinkUrl(url) {
      const value = String(url == null ? "" : url).trim();
      return /^(https?:\/\/|mailto:)/i.test(value) ? value : null;
    }

    /** 图片地址白名单：只放行 http/https（本地图片尚未支持）。 */
    function safeImageUrl(url) {
      const value = String(url == null ? "" : url).trim();
      return /^https?:\/\//i.test(value) ? value : null;
    }

    /**
     * 行内解析：图片、链接、行内代码、粗体、斜体。
     * 结果全部是 React 元素与纯文本，不使用 dangerouslySetInnerHTML，
     * 所以正文里的 HTML 只会被当字面量转义显示。
     */
    function renderInline(text, keyPrefix, onImageClick) {
      const nodes = [];
      const source = String(text == null ? "" : text);
      const pattern = /!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)|\[([^\]]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)|`([^`]+)`|\*\*([^*]+)\*\*|\*([^*]+)\*/g;
      let last = 0;
      let index = 0;
      let match;
      while ((match = pattern.exec(source)) !== null) {
        if (match.index > last) nodes.push(source.slice(last, match.index));
        const key = keyPrefix + "-i" + index;
        index += 1;
        if (match[1] !== undefined) {
          const alt = match[1];
          const src = safeImageUrl(match[2]);
          if (src) nodes.push(React.createElement("img", {
            className: "ksn-body-image",
            src,
            alt,
            loading: "lazy",
            title: "点击查看大图",
            onClick: () => { if (typeof onImageClick === "function") onImageClick({ src, alt }); },
            key
          }));
          else nodes.push(React.createElement("span", { className: "ksn-body-literal", key }, match[0]));
        } else if (match[3] !== undefined) {
          const href = safeLinkUrl(match[4]);
          if (href) nodes.push(React.createElement("a", { className: "ksn-body-link", href, target: "_blank", rel: "noreferrer noopener", key }, match[3]));
          else nodes.push(React.createElement("span", { className: "ksn-body-literal", key }, match[3]));
        } else if (match[5] !== undefined) {
          nodes.push(React.createElement("code", { className: "ksn-body-inline-code", key }, match[5]));
        } else if (match[6] !== undefined) {
          nodes.push(React.createElement("strong", { key }, match[6]));
        } else if (match[7] !== undefined) {
          nodes.push(React.createElement("em", { key }, match[7]));
        }
        last = pattern.lastIndex;
      }
      if (last < source.length) nodes.push(source.slice(last));
      return nodes;
    }

    /**
     * 把便利贴正文渲染成结构。
     * 支持：代码围栏、二级及以下标题、列表、引用、分隔线、段落，
     * 行内支持图片 / 链接 / 行内代码 / 粗体 / 斜体。
     */
    function renderBody(text, onImageClick) {
      const lines = String(text == null ? "" : text).split("\n");
      const blocks = [];
      let i = 0;
      const nextKey = (prefix) => prefix + blocks.length;
      while (i < lines.length) {
        const line = lines[i];
        // 代码围栏 ```lang ... ```
        const fence = /^\s*```+\s*([A-Za-z0-9_+.-]*)\s*$/.exec(line);
        if (fence !== null) {
          const lang = fence[1];
          const body = [];
          i += 1;
          while (i < lines.length && !/^\s*```+\s*$/.test(lines[i])) {
            body.push(lines[i]);
            i += 1;
          }
          i += 1;
          blocks.push(React.createElement("div", { className: "ksn-body-code", key: nextKey("c") },
            lang ? React.createElement("div", { className: "ksn-body-code-lang" }, lang) : null,
            React.createElement("pre", null, React.createElement("code", null, body.join("\n")))
          ));
          continue;
        }
        // 空行
        if (line.trim() === "") {
          i += 1;
          continue;
        }
        // 分隔线
        if (/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(line)) {
          blocks.push(React.createElement("hr", { className: "ksn-body-hr", key: nextKey("r") }));
          i += 1;
          continue;
        }
        // 标题（一级标题是便利贴名字，正文里从二级开始）
        const heading = /^\s*(#{2,6})\s+(.*)$/.exec(line);
        if (heading !== null) {
          const level = heading[1].length;
          const cls = level === 2 ? "ksn-body-heading" : level === 3 ? "ksn-body-subheading" : "ksn-body-h4";
          const key = nextKey("h");
          blocks.push(React.createElement("div", { className: cls, key }, renderInline(heading[2], key, onImageClick)));
          i += 1;
          continue;
        }
        // 引用
        if (/^\s*>\s?/.test(line)) {
          const quote = [];
          while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
            quote.push(lines[i].replace(/^\s*>\s?/, ""));
            i += 1;
          }
          const key = nextKey("q");
          blocks.push(React.createElement("div", { className: "ksn-body-quote", key }, renderInline(quote.join("\n"), key, onImageClick)));
          continue;
        }
        // 列表（有序 / 无序）
        const ordered = /^\s*\d+[.)]\s+/.test(line);
        if (ordered || /^\s*[-*+]\s+/.test(line)) {
          const items = [];
          while (i < lines.length) {
            const matched = ordered ? /^\s*\d+[.)]\s+(.*)$/.exec(lines[i]) : /^\s*[-*+]\s+(.*)$/.exec(lines[i]);
            if (matched === null) break;
            items.push(matched[1]);
            i += 1;
          }
          const key = nextKey("l");
          blocks.push(React.createElement(ordered ? "ol" : "ul", { className: "ksn-body-list", key },
            items.map((item, index) => React.createElement("li", { key: key + "-" + index }, renderInline(item, key + "-" + index, onImageClick)))
          ));
          continue;
        }
        // 段落
        const para = [];
        while (i < lines.length) {
          const current = lines[i];
          if (current.trim() === "") break;
          if (/^\s*```/.test(current)) break;
          if (/^\s*(#{2,6})\s+/.test(current)) break;
          if (/^\s*[-*+]\s+/.test(current)) break;
          if (/^\s*\d+[.)]\s+/.test(current)) break;
          if (/^\s*>\s?/.test(current)) break;
          para.push(current);
          i += 1;
        }
        if (para.length === 0) {
          // 兜底：理论上到不了这里，但绝不能让循环空转。
          i += 1;
          continue;
        }
        const key = nextKey("p");
        blocks.push(React.createElement("div", { className: "ksn-body-para", key }, renderInline(para.join("\n"), key, onImageClick)));
      }
      if (blocks.length === 0) blocks.push(React.createElement("div", { className: "ksn-body-para", key: "empty" }, "(空)"));
      return blocks;
    }

    function modeClassOf(loadMode) {
      // title 与 automatic 同色（都属「会出现在上下文」的一类）；manual / disabled 有各自的弱化色。
      if (loadMode === "manual") return "manual";
      if (loadMode === "disabled") return "disabled";
      return "fixed";
    }

    // 同一时刻只允许一个二级说明浮窗处于激活态；打开新浮窗时旧浮窗静默关闭（不抢焦点）。
    let activeHelpTip = null;

    /**
     * 二级说明：短提示旁的「!」按钮（命中区 24×24，视觉圆点仍 16×16）。
     * 悬停 / 键盘 focus / 点击（含触屏）打开；离开按钮后有 180ms 可取消延迟，
     * 指针移入浮窗即取消（跨过 6px 空隙不会闪关）。浮窗可聚焦、可滚动，用
     * disclosure region 语义并通过 aria-describedby 关联到触发按钮。
     * Esc 只关当前活跃浮窗；hover-only 且焦点在别处时不劫持焦点。
     */
    function HelpTip(props) {
      const [open, setOpen] = React.useState(false);
      const [pos, setPos] = React.useState(null);
      const buttonRef = React.useRef(null);
      const wrapRef = React.useRef(null);
      const panelRef = React.useRef(null);
      const focusedRef = React.useRef(false);
      const returnFocusRef = React.useRef(false);
      const hoverTimerRef = React.useRef(null);
      const instanceRef = React.useRef(null);
      if (instanceRef.current === null) instanceRef.current = { source: "hover", close: null };
      const panelId = props.id || "ksn-help";
      const label = props.label || "说明";

      const clearHoverTimer = function () {
        if (hoverTimerRef.current !== null) {
          clearTimeout(hoverTimerRef.current);
          hoverTimerRef.current = null;
        }
      };

      const place = function () {
        const button = buttonRef.current;
        if (!button || typeof button.getBoundingClientRect !== "function") return;
        const rect = button.getBoundingClientRect();
        const vw = (typeof window !== "undefined" && typeof window.innerWidth === "number") ? window.innerWidth : 1024;
        const vh = (typeof window !== "undefined" && typeof window.innerHeight === "number") ? window.innerHeight : 768;
        const maxWidth = Math.min(280, Math.max(160, vw - 16));
        const left = Math.min(Math.max(8, rect.left), Math.max(8, vw - maxWidth - 8));
        const limitTop = 8;
        let limitBottom = vh - 8;
        // 浮窗在本插件弹窗里时，不压住固定脚部的刷新/关闭。
        try {
          const modal = typeof button.closest === "function" ? button.closest(".ksn-modal") : null;
          if (modal && typeof modal.querySelector === "function") {
            const foot = modal.querySelector(".ksn-modal-foot");
            if (foot && typeof foot.getBoundingClientRect === "function") {
              const footRect = foot.getBoundingClientRect();
              if (footRect.height > 0) limitBottom = Math.min(limitBottom, footRect.top - 6);
            }
          }
        } catch (error) { /* 定位失败时退回视口边界 */ }
        const gap = 6;
        const desired = Math.min(320, Math.max(120, vh * 0.5));
        const panel = panelRef.current;
        let natural = 0;
        if (panel && typeof panel.getBoundingClientRect === "function") {
          const box = panel.getBoundingClientRect();
          natural = Math.max(box.height, typeof panel.scrollHeight === "number" ? panel.scrollHeight : 0);
        }
        const belowTop = rect.bottom + gap;
        const belowSpace = Math.max(0, limitBottom - belowTop);
        const aboveSpace = Math.max(0, rect.top - gap - limitTop);
        const wanted = natural > 0 ? Math.min(desired, natural) : desired;
        let top;
        let height;
        if (wanted <= belowSpace || belowSpace >= aboveSpace) {
          top = belowTop;
          height = Math.min(desired, belowSpace);
        } else {
          height = Math.min(desired, aboveSpace);
          top = Math.max(limitTop, rect.top - gap - height);
        }
        height = Math.max(60, Math.min(height, vh - 16));
        setPos({ left: left, top: top, maxHeight: height });
      };

      const closeTip = function (returnFocus) {
        clearHoverTimer();
        if (activeHelpTip === instanceRef.current) activeHelpTip = null;
        setOpen(false);
        if (!returnFocus) return;
        const button = buttonRef.current;
        if (button && typeof button.focus === "function") {
          const doc = typeof document !== "undefined" ? document : null;
          if (!doc || doc.activeElement !== button) {
            returnFocusRef.current = true;
            button.focus();
          }
        }
      };
      instanceRef.current.close = closeTip;

      const focusInside = function () {
        const wrap = wrapRef.current;
        const doc = typeof document !== "undefined" ? document : null;
        return Boolean(wrap && doc && doc.activeElement && typeof wrap.contains === "function" && wrap.contains(doc.activeElement));
      };
      const show = function (source) {
        instanceRef.current.source = source || "hover";
        if (activeHelpTip && activeHelpTip !== instanceRef.current) {
          const previous = activeHelpTip;
          activeHelpTip = null;
          if (typeof previous.close === "function") previous.close(false);
        }
        activeHelpTip = instanceRef.current;
        clearHoverTimer();
        place();
        setOpen(true);
      };
      const scheduleHoverClose = function () {
        clearHoverTimer();
        hoverTimerRef.current = setTimeout(function () {
          hoverTimerRef.current = null;
          if (activeHelpTip === instanceRef.current) closeTip(false);
        }, 180);
      };
      const handleEscape = function (event) {
        if (!event || event.key !== "Escape") return;
        if (activeHelpTip !== instanceRef.current) return;
        closeTip(instanceRef.current.source !== "hover" || focusInside());
        if (typeof event.stopPropagation === "function") event.stopPropagation();
        if (typeof event.preventDefault === "function") event.preventDefault();
      };
      const handleBlur = function (event) {
        const next = event && event.relatedTarget;
        const wrap = wrapRef.current;
        if (next && wrap && typeof wrap.contains === "function" && wrap.contains(next)) {
          focusedRef.current = true;
          return;
        }
        focusedRef.current = false;
        if (activeHelpTip === instanceRef.current) closeTip(false);
      };

      React.useEffect(function () {
        if (!open) return undefined;
        place();
        const onKey = function (event) {
          if (event && event.key === "Escape" && activeHelpTip === instanceRef.current) {
            closeTip(instanceRef.current.source !== "hover" || focusInside());
            if (typeof event.stopPropagation === "function") event.stopPropagation();
            if (typeof event.preventDefault === "function") event.preventDefault();
          }
        };
        const onPointer = function (event) {
          if (activeHelpTip !== instanceRef.current) return;
          const wrap = wrapRef.current;
          if (wrap && event && event.target && typeof wrap.contains === "function" && wrap.contains(event.target)) return;
          closeTip(false);
        };
        const doc = typeof document !== "undefined" ? document : null;
        if (doc && typeof doc.addEventListener === "function") {
          doc.addEventListener("keydown", onKey, true);
          doc.addEventListener("pointerdown", onPointer, true);
          doc.addEventListener("scroll", place, true);
        }
        if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
          window.addEventListener("resize", place);
        }
        return function () {
          if (doc && typeof doc.removeEventListener === "function") {
            doc.removeEventListener("keydown", onKey, true);
            doc.removeEventListener("pointerdown", onPointer, true);
            doc.removeEventListener("scroll", place, true);
          }
          if (typeof window !== "undefined" && typeof window.removeEventListener === "function") {
            window.removeEventListener("resize", place);
          }
          clearHoverTimer();
          if (activeHelpTip === instanceRef.current) activeHelpTip = null;
        };
      }, [open]);

      return React.createElement("span", {
        className: "ksn-help-wrap",
        ref: wrapRef,
        onMouseLeave: function () {
          if (!focusedRef.current) scheduleHoverClose();
        }
      },
        React.createElement("button", {
          type: "button",
          className: "ksn-help-btn",
          ref: buttonRef,
          "aria-label": label,
          "aria-expanded": open ? "true" : "false",
          "aria-controls": panelId,
          "aria-describedby": open ? panelId : undefined,
          onMouseEnter: function () { show("hover"); },
          onFocus: function () {
            focusedRef.current = true;
            if (returnFocusRef.current) { returnFocusRef.current = false; return; }
            show("focus");
          },
          onBlur: handleBlur,
          onClick: function (event) {
            if (event && typeof event.stopPropagation === "function") event.stopPropagation();
            show("click");
          },
          onKeyDown: handleEscape
        }, "!"),
        open ? React.createElement("span", {
          className: "ksn-help-pop",
          id: panelId,
          role: "region",
          tabIndex: 0,
          "aria-label": label + "内容",
          ref: panelRef,
          style: pos
            ? { left: pos.left + "px", top: pos.top + "px", maxHeight: pos.maxHeight + "px" }
            : { left: "0px", top: "0px" },
          onMouseEnter: clearHoverTimer,
          onFocus: function () { focusedRef.current = true; },
          onBlur: handleBlur,
          onKeyDown: handleEscape,
          onClick: function (event) { if (event && typeof event.stopPropagation === "function") event.stopPropagation(); }
        }, props.text) : null
      );
    }

    function NoteItem(props) {
      const note = props.note;
      const item = React.createElement("button", {
        type: "button",
        className: "ksn-note-item",
        "data-selected": note.id === props.selectedId,
        "data-pinned": Boolean(note.pinned),
        onClick: () => props.onSelect(note.id),
        onContextMenu: (event) => {
          event.preventDefault();
          props.onContextMenu(event, note.id);
        }
      },
        React.createElement("span", { className: "ksn-note-title" }, (note.pinned ? "📌 " : "") + (note.readOnly ? "🔒 " : "") + note.title),
        React.createElement("span", { className: "ksn-note-meta" },
          React.createElement("span", { className: "ksn-note-dot " + modeClassOf(note.loadMode), "aria-hidden": "true" }),
          MODE_LABELS[note.loadMode] || note.loadMode,
          " · ",
          (note.tags && note.tags.length ? note.tags[0] : "未分类"),
          // 轻量标记：宿主只标不改（listNotes.ruleConflict），点「设置」里去修。
          note.ruleConflict === true ? React.createElement("span", {
            className: "ksn-note-warn"
          }, "⚠ 规则冲突") : null
        )
      );
      if (note.ruleConflict !== true) return item;
      return React.createElement("div", { className: "ksn-note-row" },
        item,
        React.createElement(HelpTip, {
          label: "列表项规则冲突说明",
          id: "ksn-help-rule-conflict-" + note.id,
          text: "带规则标签却用了按需读取：正文不在场；用的若是「标题注入」，连索引行也会被宿主挡掉。打开「设置」摘掉该标签，或改成容纳正文的方式。"
        })
      );
    }

    function NoteBody(props) {
      const note = props.note;
      if (!note) return React.createElement("div", { className: "ksn-empty" }, "请选择一张便利贴查看内容");
      const editing = props.editing;
      // 只读锁：作用域只读或这条自己锁定，都不允许进入编辑。
      const canEdit = props.writable !== false && note.readOnly !== true;
      const titleNode = editing
        ? React.createElement("input", {
            className: "ksn-title-input",
            value: props.draftTitle,
            onChange: (event) => props.onDraftTitle(event.target.value),
            placeholder: "标题：写清场景与适用边界"
          })
        : React.createElement("div", { className: "ksn-content-title" }, note.title);
      const actionsNode = editing
        ? React.createElement("div", { className: "ksn-content-actions" },
            React.createElement("button", { type: "button", className: "ksn-edit-button danger", onClick: props.onCancel, disabled: props.busy }, "不保存"),
            React.createElement("button", { type: "button", className: "ksn-edit-button primary", onClick: props.onSave, disabled: props.busy || !canEdit }, props.busy ? "保存中…" : "保存")
          )
        : React.createElement("div", { className: "ksn-content-actions" },
            React.createElement("button", { type: "button", className: "ksn-edit-button", onClick: props.onEdit, disabled: props.busy || !canEdit }, "编辑")
          );
      const bodyNode = editing
        ? React.createElement("textarea", {
            className: "ksn-body-input",
            value: props.draftBody,
            onChange: (event) => props.onDraftBody(event.target.value),
            placeholder: "## 小标题\n便利贴内容…"
          })
        : React.createElement("div", { className: "ksn-body" }, renderBody(note.body, props.onImageClick));
      return React.createElement(React.Fragment, null,
        React.createElement("div", { className: "ksn-content-head" }, titleNode, actionsNode),
        React.createElement("div", { className: "ksn-content-info" },
          React.createElement("span", { className: "ksn-mode" }, MODE_LABELS[note.loadMode] || note.loadMode),
          (note.tags || []).map((tag) => React.createElement("span", { className: "ksn-info-chip", key: tag }, tag)),
          React.createElement("span", { className: "ksn-info-chip" }, note.id + ".md"),
          note.bytes != null ? React.createElement("span", { className: "ksn-info-chip" }, note.bytes + " 字节") : null,
          props.writable === false ? React.createElement("span", { className: "ksn-info-chip" }, "只读") : null,
          note.readOnly ? React.createElement("span", { className: "ksn-info-chip" }, "🔒 已锁定") : null,
          // 同一槽位换文案：0 个标签时这条就是「保存会被拦」的常驻提示，不另加行、不动头部。
          editing ? React.createElement("span", { className: "ksn-edit-hint" },
            (props.draftTags || []).length === 0 ? "还差 1 个标签" : "正在编辑，尚未保存") : null
        ),
        // 编辑态就地补标签：复用设置弹层同一选择控件与同一草稿态，旧无标签帖不必丢输入去设置。
        editing ? React.createElement(TagPickerField, {
          draftTags: props.draftTags || [],
          availableTags: props.availableTags || [],
          onAddTag: props.onAddTag,
          onRemoveTag: props.onRemoveTag,
          disabled: props.busy === true || !canEdit,
          helpLabel: "编辑器标签说明",
          helpId: "ksn-help-editor-tags"
        }) : null,
        // 标题注入模式下模型只看得到标题这一行，所以写法提示跟着编辑态出现（其他模式不打扰）。
        editing && note.loadMode === "title"
          ? React.createElement("div", { className: "ksn-title-hint" },
              "标题注入只看标题行 ",
              React.createElement(HelpTip, {
                label: "标题写法说明",
                id: "ksn-help-title-hint",
                text: "标题注入只看这一行（正文要模型按需读）：标题写清「场景 + 适用边界」，要更细的区分就补具体标签。标签不强制；不建议用「经验」这类宽泛标签。"
              }))
          : null,
        bodyNode
      );
    }

    function traceReadStatusLabel(read) {
      if (read.status === "success") return "成功";
      if (read.status === "failure") return "失败" + (read.errorCode ? "（" + read.errorCode + "）" : "");
      if (read.status === "pending") return "进行中";
      if (read.status === "unknown") return "结果未记录";
      if (read.status === "unconfirmed") return "结果存在，但未标记成功/失败";
      if (read.status === "mismatch") return "归属不一致";
      if (read.status === "ambiguous") return "结果归属不唯一";
      return "记录不一致";
    }

    function traceTitleLabel(titleIndex) {
      if (!titleIndex) return "标题索引：未读取";
      const seq = titleIndex.snapshotSeq == null ? "" : " seq " + titleIndex.snapshotSeq;
      switch (titleIndex.state) {
        case "recorded-this-turn": return "标题索引快照" + seq + "（本轮新增）";
        case "inherited": return "此前已记录标题索引" + seq + "；本轮未见新快照";
        case "legacy-mixed": return "标题索引为旧混合格式，未提供逐条归因";
        case "not-present": return "当前最新快照未包含专名标题段";
        case "not-recorded": return "未记录到标题索引快照";
        default: return "标题索引归因未知（窗口不完整）";
      }
    }

    function traceUnavailableText(reason) {
      if (reason === "window-incomplete") return "本轮记录不可用：当前轮起点不在最近一页";
      if (reason === "no-turn") return "本轮尚无已记录的轮次";
      if (reason === "no-session") return "本轮记录不可用：当前标签页没有会话身份";
      if (reason === "no-session-remote") return "本轮记录不可用：当前宿主没有可用的 session.events";
      return "本轮记录不可用";
    }

    function TraceRecordView(props) {
      const record = props.record;
      if (props.loading) {
        return React.createElement("div", { className: "ksn-modal-note" }, "本轮记录读取中…");
      }
      if (props.error) {
        return React.createElement("div", { className: "ksn-modal-note" }, "本轮记录读取失败（未显示细节）");
      }
      if (!record) {
        return React.createElement("div", { className: "ksn-modal-note" }, "本轮记录未读取");
      }
      if (!record.available) {
        return React.createElement("div", { className: "ksn-modal-note" }, traceUnavailableText(record.reason));
      }
      const turn = record.turn || {};
      const children = [];
      children.push(React.createElement("div", { className: "ksn-modal-note", key: "scope" },
        "第 " + (turn.number == null ? "?" : turn.number) + " 轮 · " +
        (turn.endKind === "open" ? "进行中" : "结束：" + (turn.endKind || "unknown") +
          (turn.endCode ? "（" + turn.endCode + "）" : "")) +
        (record.windowHasMore ? " · 仅最近一页" : "")));

      if ((turn.headers || []).length > 0) {
        for (const header of turn.headers) {
          children.push(React.createElement("div", { className: "ksn-ledger-item", key: "h" + header.seq },
            React.createElement("div", { className: "ksn-ledger-head" },
              React.createElement("span", { className: "ksn-ledger-name" },
                (header.step == null ? "" : "第 " + header.step + " 步 · ") + "组装快照 seq " + header.seq),
              React.createElement("span", { className: "ksn-ledger-count" },
                header.reason + " · " + (header.provider || "—") + "/" + (header.model || "—") + " · 工具目录 " + header.toolCount + " 个" +
                (header.startsSeries ? " · 新序列" : "")))
          ));
        }
      } else if (turn.inheritedHeader) {
        const header = turn.inheritedHeader;
        children.push(React.createElement("div", { className: "ksn-modal-note", key: "inherited" },
          "本轮未见新组装快照；此前已记录 seq " + header.seq + " · " + header.reason +
          " · " + (header.provider || "—") + "/" + (header.model || "—")));
      } else if (turn.inheritedHeaderUnknown) {
        children.push(React.createElement("div", { className: "ksn-modal-note", key: "inherited-unknown" },
          "本轮未见新组装快照；窗口不完整，承接快照未知"));
      } else {
        children.push(React.createElement("div", { className: "ksn-modal-note", key: "headers-none" },
          "本轮没有已记录的组装快照"));
      }

      children.push(React.createElement("div", { className: "ksn-modal-note", key: "title" },
        traceTitleLabel(record.titleIndex)));
      if (record.titleIndex && (record.titleIndex.locators || []).length > 0) {
        children.push(React.createElement("div", { className: "ksn-ledger-item", key: "locators" },
          React.createElement("div", { className: "ksn-ledger-note" },
            (record.titleIndex.locators || []).map((locator) => locator.scope + "/" + locator.id).join("　"))));
      } else if (record.titleIndex && record.titleIndex.empty && record.titleIndex.state !== "legacy-mixed") {
        children.push(React.createElement("div", { className: "ksn-modal-note", key: "title-empty" },
          "专名标题段存在，但未识别到稳定 locator"));
      }

      if (!(turn.steps || []).length) {
        children.push(React.createElement("div", { className: "ksn-modal-note", key: "steps-none" },
          turn.endKind === "blocked" ? "本轮未进入步骤" : "本轮没有已记录的步骤"));
      }
      for (const step of (turn.steps || [])) {
        const attempts = (step.attempts || []).map((attempt) => attempt.kind + " seq " + attempt.seq).join("；");
        const reads = step.reads || [];
        children.push(React.createElement("div", { className: "ksn-ledger-item", key: "s" + step.step },
          React.createElement("div", { className: "ksn-ledger-head" },
            React.createElement("span", { className: "ksn-ledger-name" }, "第 " + step.step + " 步"),
            React.createElement("span", { className: "ksn-ledger-count" },
              step.endSeq == null ? "进行中" : "已结束")),
          React.createElement("div", { className: "ksn-ledger-note" },
            attempts ? "已结算模型事件：" + attempts : "尚无已结算模型事件"),
          React.createElement("div", { className: "ksn-ledger-note" },
            reads.length === 0
              ? "本轮没有已记录的原生 sticky_notes_read 调用"
              : reads.map((read) => {
                  const locator = read.scope && read.id ? read.scope + "/" + read.id : "定位参数不可用";
                  return locator + " · " + traceReadStatusLabel(read) + " · call seq " + read.callSeq;
                }).join("　"))
        ));
      }
      return React.createElement(React.Fragment, null, ...children);
    }

    function statsWarningsOf(stats) {
      return {
        staleBundle: Boolean(stats && stats.diskClientBuild && stats.diskClientBuild !== CLIENT_BUILD),
        ruleConflictsSkipped: Number(stats && stats.ruleConflictsSkipped) > 0 ? Number(stats.ruleConflictsSkipped) : 0,
        diskClientBuild: (stats && stats.diskClientBuild) || "",
        hostVersion: (stats && stats.hostVersion) || ""
      };
    }

    /**
     * 本轮记录（会话日志）独立窗口：复用既有固定模态骨架（固定高宽、正文内滚）。
     * 只读已授权会话的最近一页事件；与用量预估各自独立加载、独立失败、独立刷新；
     * 关窗即作废在途结果（load-gate + abort），上层不因正文条数或提示增减而跳动。
     */
    function TurnRecordModal(props) {
      return React.createElement("div", {
        className: "ksn-mask",
        onClick: props.onClose,
        onContextMenu: (event) => event.preventDefault()
      },
        React.createElement("div", {
          className: "ksn-modal ksn-modal-fixed",
          onClick: (event) => event.stopPropagation()
        },
          React.createElement("div", { className: "ksn-modal-head" },
            React.createElement("div", { className: "ksn-modal-title" }, "本轮记录（会话日志）"),
            React.createElement(HelpTip, {
              label: "本轮记录口径",
              id: "ksn-help-turn-record",
              text: "只显示已写入会话日志的组装/读取事实；不代表供应商收到，也不推断模型为何读取。请求头快照数不是请求数。仅原生 sticky_notes_read；run_code/PTC 内部子调用不在此列。步骤为空时，blocked 可能是在 pre-step 被拒；日志未记录候选原因。"
            })
          ),
          React.createElement("div", { className: "ksn-modal-body" },
            React.createElement(TraceRecordView, {
              record: props.record,
              loading: props.loading,
              error: props.error
            })
          ),
          React.createElement("div", { className: "ksn-modal-foot" },
            React.createElement("div", { className: "ksn-modal-actions between" },
              React.createElement("button", { type: "button", className: "ksn-edit-button", disabled: props.loading, onClick: props.onRefresh }, "刷新"),
              React.createElement("button", { type: "button", className: "ksn-edit-button", onClick: props.onClose }, "关闭")
            )
          )
        )
      );
    }

    /** 本会话注入用量弹窗（只读）：只显示当前会话相关的通道占用，不提供任何修改入口。 */
    function InjectionStatsModal(props) {
      const liveStats = props.stats && !props.loading && !props.error ? props.stats : null;
      const previousStats = props.previousStats || null;
      const showingPreviousStats = !liveStats && Boolean(previousStats);
      const displayStats = liveStats || previousStats || null;
      const statsKnown = Boolean(displayStats);
      const warnings = statsWarningsOf(displayStats);
      const staleBundle = warnings.staleBundle;
      const ruleConflictsSkipped = warnings.ruleConflictsSkipped;
      const diskClientBuild = warnings.diskClientBuild;
      const showingPreviousWarnings = showingPreviousStats && (staleBundle || ruleConflictsSkipped > 0);
      const warningParts = [];
      const warningHelp = [];
      if (staleBundle) {
        warningParts.push("旧版·硬刷新");
        warningHelp.push("当前页面还在跑旧 bundle（客户端 " + CLIENT_BUILD + " / 磁盘 " +
          (diskClientBuild || "—") + "），硬刷新（Ctrl+Shift+R）后重新打开本窗口。");
      }
      if (ruleConflictsSkipped > 0) {
        warningParts.push("冲突 " + ruleConflictsSkipped + " 条·去设置");
        warningHelp.push("另有 " + ruleConflictsSkipped +
          " 条因规则标签与「标题注入」冲突被挡在索引外。到对应便签的「设置」里用「标签」行的 ✕ 摘掉规则标签，或把加载方式改成能容纳正文的方式（固定注入 / 自动注入 / 禁用）。宿主只标不改，旧冲突数据不会自动晋升。");
      }
      let statusText = "";
      let statusCompactText = "";
      let statusTone = null;
      if (props.loading) {
        statusText = "读取中…";
        statusCompactText = "读取中";
      } else if (props.error) {
        statusText = warningParts.length > 0 ? "预估失败" : "预估失败，告警未知";
        statusCompactText = warningParts.length > 0 ? "失败" : "失败，告警未知";
        statusTone = "error";
      }
      const previousPrefix = showingPreviousStats
        ? "上次预估（" + (props.error ? "本次读取失败，尚未更新"
          : (props.loading ? "本次仍在读取，尚未更新" : "本次尚未更新")) + "）：\n"
        : "";
      const warningHelpText = (showingPreviousWarnings ? previousPrefix : "") + warningHelp.join("\n");
      const channelSummaries = ["fixed", "automatic", "title"].map((channel) => {
        const item = displayStats ? (displayStats[channel] || {}) : null;
        const scopes = item ? (item.scopes || []).filter((scope) => scope && scope.notes > 0) : [];
        return {
          channel: channel,
          name: MODE_LABELS[channel] || channel,
          countText: item
            ? "已用 " + (item.bytes || 0) + " / " + (item.cap > 0 ? "上限 " + item.cap : "不限") + " 字节 · " +
              (item.notes || 0) + " 条" + (item.skipped ? " · ⚠️ 跳过 " + item.skipped + " 条" : "")
            : "已用 — / 上限 — 字节 · — 条",
          scopeText: item
            ? (scopes.length > 0
                ? scopes.map((scope) => scope.label + " " + scope.notes + " 条/" + scope.bytes + " 字节").join("　")
                : "本会话没有内容进入这条通道")
            : "—"
        };
      });
      const statsMetaText = statsKnown
        ? "标题长度上限 " + ((displayStats.titleMaxBytes > 0) ? displayStats.titleMaxBytes + " 字节" : "不限") +
          "　规则标签 " + (presenceTagsOf(displayStats).length > 0 ? presenceTagsOf(displayStats).join("、") : "（未启用）") +
          "　局部预设 " + (displayStats.preset || "—")
        : "标题长度上限 —　规则标签 —　局部预设 —";
      const channelDetailText = statsKnown
        ? previousPrefix + channelSummaries.map((summary) =>
            summary.name + "：" + summary.countText + "；" + summary.scopeText).join("\n") + "\n" + statsMetaText
        : "尚无成功的预估结果；通道卡用「—」占位，不用 0 冒充已读取。";
      return React.createElement("div", {
        className: "ksn-mask",
        onClick: props.onClose,
        onContextMenu: (event) => event.preventDefault()
      },
        React.createElement("div", {
          className: "ksn-modal ksn-modal-fixed",
          onClick: (event) => event.stopPropagation()
        },
          React.createElement("div", { className: "ksn-modal-head" },
            React.createElement("div", { className: "ksn-modal-title" }, "本会话注入用量（只读）"),
            React.createElement(HelpTip, {
              label: "用量说明",
              id: "ksn-help-usage",
              text: "本窗口只读，没有修改入口。预估按当前磁盘便利贴与当前配置重算，不是历史请求记录。会话日志（本轮记录）在旁栏独立的「本轮记录」窗口查看。"
            })
          ),
          // 临时状态（读取中/失败、旧 bundle、规则冲突）共用同一条常驻状态栏，不插入正文流。
          React.createElement("div", { className: "ksn-modal-statusbar" },
            React.createElement("div", {
              className: "ksn-modal-status",
              role: "status",
              "aria-live": "polite"
            },
              statusText ? React.createElement("span", {
                className: "ksn-modal-status-state",
                "data-tone": statusTone || undefined
              },
                React.createElement("span", { className: "ksn-modal-status-wide" }, statusText),
                React.createElement("span", { className: "ksn-modal-status-narrow" }, statusCompactText)
              ) : null,
              showingPreviousWarnings ? React.createElement("span", { className: "ksn-modal-status-prev" },
                "上次预估") : null,
              warningParts.length > 0 ? React.createElement("span", {
                className: "ksn-modal-status-warn",
                "aria-label": "警告：" + warningParts.join("；")
              },
                React.createElement("span", { className: "ksn-modal-status-icon", "aria-hidden": "true" }, "⚠"),
                warningParts.map((part, index) => React.createElement("span", {
                  className: "ksn-modal-status-part",
                  key: index
                }, part))
              ) : null,
              warningParts.length > 0 ? React.createElement(HelpTip, {
                label: "警告与修复",
                id: "ksn-help-stats-warning",
                text: warningHelpText
              }) : null
            )
          ),
          React.createElement("div", { className: "ksn-modal-body" },
            React.createElement("div", { className: "ksn-subhead" },
              "按当前设置预估",
              React.createElement(HelpTip, {
                label: "预估口径",
                id: "ksn-help-estimate",
                text: "按当前磁盘便利贴与当前配置重算，不是历史请求记录。按生效加载方式统计：某作用域未允许的模式会回退到该作用域默认方式（用工具写入会被直接拒绝，回退只可能出现在绕过工具直接改文件的场景）；「已用」含通道标题与条间空行。"
              }),
              React.createElement(HelpTip, {
                label: "通道明细",
                id: "ksn-help-stats-details",
                text: channelDetailText
              }),
              showingPreviousStats ? React.createElement("span", { className: "ksn-stats-prev" }, "上次预估") : null
            ),
            React.createElement(React.Fragment, null,
              channelSummaries.map((summary) => React.createElement("div", {
                className: "ksn-ledger-item ksn-stats-card",
                key: summary.channel
              },
                React.createElement("div", { className: "ksn-ledger-head" },
                  React.createElement("span", { className: "ksn-ledger-name" }, summary.name),
                  React.createElement("span", { className: "ksn-ledger-count" }, summary.countText)
                ),
                React.createElement("div", { className: "ksn-ledger-note" }, summary.scopeText)
              )),
              React.createElement("div", { className: "ksn-modal-note ksn-stats-meta" }, statsMetaText)
            ),
          ),
          React.createElement("div", { className: "ksn-modal-foot" },
            React.createElement("div", { className: "ksn-modal-actions between" },
              React.createElement("button", { type: "button", className: "ksn-edit-button", disabled: props.loading, onClick: props.onRefresh }, "刷新"),
              React.createElement("div", { className: "ksn-modal-diagnostics" },
                "诊断",
                React.createElement(HelpTip, {
                  label: "诊断信息",
                  id: "ksn-help-diagnostics",
                  text: "客户端 " + CLIENT_BUILD + "　磁盘 " +
                    ((displayStats && displayStats.diskClientBuild) || "—") +
                    "　宿主 " + ((displayStats && displayStats.hostVersion) || "—")
                })
              ),
              React.createElement("button", { type: "button", className: "ksn-edit-button", onClick: props.onClose }, "关闭")
            )
          )
        )
      );
    }

    /**
     * 标签选择字段（共享控件）：已选 chips + 已注册标签下拉。
     * 设置弹层、正文编辑器、新建弹窗三处复用同一实现：同一 class、同一「至少 1 个」标签文案
     * （要求在动作前常驻可见），空态/无标签各有短文案。挂载处用 disabled 表达只读/锁定/忙；
     * availableTags 由挂载处按「已注册 − 已选」算好传入。chips 区 min-height 兜底单行高度。
     */
    function TagPickerField(props) {
      const disabled = props.disabled === true;
      const draftTags = props.draftTags || [];
      const availableTags = props.availableTags || [];
      return React.createElement("div", { className: "ksn-field" },
        React.createElement("div", { className: "ksn-flabel" },
          props.label || "标签 · 至少 1 个",
          React.createElement(HelpTip, {
            label: props.helpLabel || "标签说明",
            id: props.helpId || "ksn-help-tags",
            text: props.helpText || TAG_PICKER_HELP
          })
        ),
        React.createElement("div", { className: "ksn-tag-picked" },
          props.loading === true
            ? React.createElement("span", { className: "ksn-tag-empty" }, "读取中…")
            : draftTags.length === 0
              ? React.createElement("span", { className: "ksn-tag-empty" }, props.emptyText || "未选标签")
              : draftTags.map((tag) => React.createElement("span", { className: "ksn-tag-chip", key: tag },
                  React.createElement("span", { className: "ksn-tag-name" }, tag),
                  React.createElement("button", {
                    type: "button",
                    className: "ksn-tag-x",
                    title: "移除标签",
                    "aria-label": "移除标签 " + tag,
                    disabled: disabled,
                    onClick: () => props.onRemoveTag(tag)
                  }, "✕")
                ))
        ),
        React.createElement("select", {
          className: "ksn-tag-select",
          value: "",
          "aria-label": props.selectAriaLabel || "添加标签",
          disabled: disabled || availableTags.length === 0,
          onChange: (event) => { if (event.target.value) props.onAddTag(event.target.value); }
        },
          React.createElement("option", { value: "" },
            availableTags.length === 0
              ? (props.noTagsText || "没有可添加的已注册标签")
              : (props.selectPlaceholder || "添加已注册标签…")),
          availableTags.map((tag) => React.createElement("option", { value: tag, key: tag }, tag))
        )
      );
    }

    /** 便利贴设置弹层：改加载方式与标签。 */
    function SettingsModal(props) {
      const note = props.note;
      // 锁定的便利贴：设置弹窗只读展示，不提供修改入口。
      const locked = note.readOnly === true || props.writable === false;
      // 「编辑未保存状态」如实标注：预览按**草稿**算，所以它是「保存后的样子」，不是「现在的样子」。
      const draftDirty = props.draftMode !== note.loadMode
        || (props.draftTags || []).join(", ") !== (note.tags || []).join(", ")
        || String(props.draftPriority == null ? "" : props.draftPriority).trim()
          !== (note.priority == null ? "" : String(note.priority));
      // 标题只取列表里已保存的那份：编辑器的 draftTitle 可能是「按了编辑又没保存」留下的残值。
      const preview = buildTitleIndexPreview({
        scope: props.scope, id: note.id, title: note.title, tags: props.draftTags
      });
      // 规则标签 × 按需读取有两条后果：① 这样**保存**会被宿主当场拒（assertRuleTagModes）；
      // ② 磁盘上已有的旧冲突**不进标题索引**（宿主 V1.32 跳过，用量面板按 ruleConflictsSkipped 点名）。
      // 判据集合 = presenceRuleTags（内建「规矩」+ 配置追加；配置留空只取消额外标签）。
      // 真判始终在宿主核心里，界面这两条只是提前说 + 给出出路。
      const ruleHits = (props.draftTags || []).filter(function (tag) {
        return (props.ruleTagNames || []).indexOf(tag) >= 0;
      });
      const draftConflict = ruleHits.length > 0 && ON_DEMAND_LOAD_MODES.indexOf(props.draftMode) >= 0;
      // 这一行现在到底进不进索引：草稿冲突，或列表已标旧冲突且没被本次草稿改掉。
      const suppressed = props.draftMode === "title" && (draftConflict || note.ruleConflict === true);
      // 出路只报**该作用域真的允许**的方式：白名单里没留兼容模式时，就别承诺一条走不通的路。
      const compatibleModes = (props.modeChoices || []).filter(function (mode) {
        return ON_DEMAND_LOAD_MODES.indexOf(mode) < 0;
      });
      return React.createElement("div", {
        className: "ksn-mask",
        onClick: props.onClose,
        onContextMenu: (event) => event.preventDefault()
        },
        React.createElement("div", {
          className: "ksn-modal ksn-modal-fixed",
          onClick: (event) => event.stopPropagation()
        },
          React.createElement("div", { className: "ksn-modal-head" },
            React.createElement("div", { className: "ksn-modal-title" }, "便利贴设置 · " + note.title)
          ),
          React.createElement("div", { className: "ksn-modal-body" },
          React.createElement("div", { className: "ksn-field" },
            React.createElement("div", { className: "ksn-flabel" }, "加载方式"),
            props.modeChoices.length > 1
              ? React.createElement(React.Fragment, null,
                  React.createElement("div", { className: "ksn-mode-row" },
                    props.modeChoices.map((mode) => React.createElement("button", {
                      type: "button",
                      className: "ksn-mode-button",
                      "data-active": props.draftMode === mode,
                      key: mode,
                      onClick: () => props.onDraftMode(mode),
                      disabled: props.busy || locked
                    }, MODE_LABELS[mode]))
                  )
                )
              : React.createElement(React.Fragment, null,
                  React.createElement("div", { className: "ksn-mode-row" },
                    React.createElement("span", { className: "ksn-mode" }, MODE_LABELS[props.modeChoices[0] || note.loadMode] || note.loadMode)
                  ),
                  React.createElement("div", { className: "ksn-modal-note" },
                    props.allowOverrides
                      ? "仅允许这一种加载方式。"
                      : "此作用域不允许单条修改加载方式。")
                )
          ),
          // 规则标签冲突：紧跟「加载方式」出现，改标签或改方式都会即时重算（不额外发请求）。
          draftConflict ? React.createElement("div", { className: "ksn-conflict" },
            "保存会被拒：带规则标签「" + ruleHits.join("、") + "」的贴必须正文在场，「" + (MODE_LABELS[props.draftMode] || props.draftMode) +
            "」只给一行索引。用下方「标签」行的 ✕ 摘掉它" +
            (compatibleModes.length > 0
              ? "，或改为" + compatibleModes.map(function (mode) { return MODE_LABELS[mode] || mode; }).join(" / ") + "。"
              : "（该作用域当前没开放能容纳正文的加载方式）。") +
            (locked ? "这条现在是只读，先取消只读。" : ""),
            React.createElement(HelpTip, {
              label: "规则冲突说明",
              id: "ksn-help-draft-conflict",
              text: "带规则标签的便利贴是规则贴，正文必须在场；手动读取与标题注入都做不到，保存会被宿主拒绝。标题注入下它还会被挡在标题索引外（模型看不到这条）。旧冲突数据宿主只标不改；修好并保存后才会进索引。"
            })) : null,
          // 选了「标题注入」就给一行真预览：这一行是模型在上下文里看到的全部。
          props.draftMode === "title" ? React.createElement("div", { className: "ksn-field" },
            React.createElement("div", { className: "ksn-flabel" },
              suppressed ? "标题注入 · 这一行现在不进索引" : "标题注入 · 模型看到的就是这一行",
              React.createElement(HelpTip, {
                label: "索引行说明",
                id: "ksn-help-title-preview",
                text: "标题注入只注入这一行：只有定位参数、标题与标签进上下文，正文和标签备注都不进。标题取列表里已保存的那份（正文编辑器里未保存的标题改动不会进这里）。写法：标题写清「场景 + 适用边界」，要更细的区分再补具体标签（标签不强制，不建议用「经验」这类宽泛标签）。加载方式与标签按当前草稿即时重算，保存之后模型才会看到这一行。没有标题时索引行用 id 顶上（与注入同一口径）；没有标签时这一行只有标题段，尾巴不补「｜」。"
              })
            ),
            preview.known
              ? React.createElement("div", { className: "ksn-preview-line" + (suppressed ? " ksn-preview-muted" : "") }, preview.line)
              : React.createElement("div", { className: "ksn-preview-unknown" },
                  "这一行不给预览：" + preview.reason),
            draftDirty && preview.known ? React.createElement("div", { className: "ksn-edit-hint" }, "按未保存草稿") : null,
            suppressed && preview.known && draftConflict ? React.createElement("div", { className: "ksn-modal-note" },
              "上面这行是修好之后的样子，当前还没进索引。") : null,
            suppressed && preview.known && !draftConflict ? React.createElement("div", { className: "ksn-modal-note" },
              "旧冲突数据：宿主只标不改；保存后才会进索引。") : null
          ) : null,
          React.createElement(TagPickerField, {
            draftTags: props.draftTags,
            availableTags: props.availableTags,
            onAddTag: props.onAddTag,
            onRemoveTag: props.onRemoveTag,
            disabled: locked || props.busy,
            helpLabel: "标签说明",
            helpId: "ksn-help-tags"
          }),
          React.createElement("div", { className: "ksn-field" },
            React.createElement("div", { className: "ksn-flabel" },
              note.pinned ? "排序（已置顶，排序被锁定）" : "排序（数字越小越靠前，留空不排序）"),
            React.createElement("input", {
              className: "ksn-settings-input",
              value: props.draftPriority,
              onChange: (event) => props.onDraftPriority(event.target.value),
              placeholder: note.pinned ? "置顶中，排序不生效" : "例如：10",
              inputMode: "numeric",
              disabled: locked || Boolean(note.pinned)
            })
          ),
          React.createElement("div", { className: "ksn-modal-note" },
            "文件：" + props.dir + "/" + note.id + ".md")
          ),
          React.createElement("div", { className: "ksn-modal-foot" },
            props.error ? React.createElement("div", { className: "ksn-error" }, props.error) : null,
            React.createElement("div", { className: "ksn-modal-actions" },
              React.createElement("button", { type: "button", className: "ksn-edit-button", onClick: props.onClose, disabled: props.busy }, "取消"),
              React.createElement("button", { type: "button", className: "ksn-edit-button primary", onClick: props.onSave, disabled: props.busy || locked }, props.busy ? "保存中…" : "保存")
            )
          )
        )
      );
    }

    /**
     * 新建便利贴弹窗：复用既有固定模态骨架（.ksn-mask + .ksn-modal.ksn-modal-fixed），
     * 确认带 ≥1 个已选标签才调 createNote（宿主契约：tags 不合法前不落盘）。
     * 失败不关：宿主拒绝原文就地显示在 foot 既有错误位，已选标签保留；
     * 无可选标签时给「标签管理」轻量指引；取消始终可用（只在创建请求进行中禁用），不困住用户。
     */
    function CreateTagsModal(props) {
      const draftTags = props.draftTags || [];
      const availableTags = props.availableTags || [];
      const empty = draftTags.length === 0;
      return React.createElement("div", {
        className: "ksn-mask",
        onClick: props.onClose,
        onContextMenu: (event) => event.preventDefault()
        },
        React.createElement("div", {
          className: "ksn-modal ksn-modal-fixed",
          onClick: (event) => event.stopPropagation()
        },
          React.createElement("div", { className: "ksn-modal-head" },
            React.createElement("div", { className: "ksn-modal-title" }, "新建便利贴")
          ),
          React.createElement("div", { className: "ksn-modal-body" },
            React.createElement(TagPickerField, {
              draftTags: draftTags,
              availableTags: availableTags,
              onAddTag: props.onAddTag,
              onRemoveTag: props.onRemoveTag,
              disabled: props.busy === true,
              loading: props.loading === true,
              helpLabel: "新建标签说明",
              helpId: "ksn-help-create-tags"
            }),
            !props.loading && empty && availableTags.length === 0
              ? React.createElement("div", { className: "ksn-modal-note" },
                  "还没有任何已注册标签：先到「设置 → 便利贴 → 标签管理」注册标签，再回来新建。")
              : null
          ),
          React.createElement("div", { className: "ksn-modal-foot" },
            props.error ? React.createElement("div", { className: "ksn-error" }, props.error) : null,
            React.createElement("div", { className: "ksn-modal-actions" },
              React.createElement("button", { type: "button", className: "ksn-edit-button", onClick: props.onClose, disabled: props.busy }, "取消"),
              React.createElement("button", {
                type: "button",
                className: "ksn-edit-button primary",
                onClick: props.onConfirm,
                disabled: props.busy === true || empty
              }, props.busy ? "创建中…" : "创建")
            )
          )
        )
      );
    }

    // ── 设置页（settings.section）──────────────────────────────────────
    // 本版只立界面：值存内存、不落盘；写盘与读取待宿主端配置接口落地后接。
    // 单位说明：内容上限 = 字节（UTF-8），条数上限 = 条，标题层级 = 级；填 0 表示不限制。
    const SETTINGS_ROWS = [
      { group: "全局", key: "global.maxNoteBytes", label: "便利贴内容上限", unit: "字节" },
      { group: "全局", key: "global.maxTotalBytes", label: "便利贴合计上限", unit: "字节" },
      { group: "全局", key: "global.maxNotes", label: "便利贴条数上限", unit: "条" },
      { group: "全局", key: "global.maxHeadingDepth", label: "便利贴正文标题层级", unit: "级" },
      { group: "局部", key: "local.maxNoteBytes", label: "便利贴内容上限", unit: "字节" },
      { group: "局部", key: "local.maxTotalBytes", label: "便利贴合计上限", unit: "字节" },
      { group: "局部", key: "local.maxNotes", label: "便利贴条数上限", unit: "条" },
      { group: "局部", key: "local.maxHeadingDepth", label: "便利贴正文标题层级", unit: "级" },
      { group: "私有", key: "private.maxNoteBytes", label: "便利贴内容上限", unit: "字节" },
      { group: "私有", key: "private.maxTotalBytes", label: "便利贴合计上限", unit: "字节" },
      { group: "私有", key: "private.maxNotes", label: "便利贴条数上限", unit: "条" },
      { group: "私有", key: "private.maxHeadingDepth", label: "便利贴正文标题层级", unit: "级" },
      { group: "注入配置", key: "inject.fixed", label: "每次最多「固定注入」", unit: "字节" },
      { group: "注入配置", key: "inject.automatic", label: "每次最多「自动注入」", unit: "字节" },
      { group: "注入配置", key: "inject.title", label: "每次最多「标题注入」", unit: "字节" },
      { group: "标题", key: "title.maxBytes", label: "便利贴标题长度上限", unit: "字节" }
    ];
    const SETTINGS_GROUPS = ["全局", "局部", "私有", "注入配置", "标题"];

    function SettingsPage(props) {
      const rpc = props && props.rpc;
      const unwrap = props && props.unwrap;
      const [view, setView] = React.useState("config");
      const [values, setValues] = React.useState({});
      const [savedValues, setSavedValues] = React.useState({});
      const [tags, setTags] = React.useState(null);
      const [tagError, setTagError] = React.useState("");
      const [draftName, setDraftName] = React.useState("");
      const [draftNote, setDraftNote] = React.useState("");
      const [selectedTag, setSelectedTag] = React.useState(null);
      const [editNote, setEditNote] = React.useState("");
      const [blockedTag, setBlockedTag] = React.useState(null); // 引用不为 0、无法删除的标签
      const [confirmTag, setConfirmTag] = React.useState(null); // 引用为 0、待确认删除的标签
      const [replaceOpen, setReplaceOpen] = React.useState(false); // 「替换」弹窗
      const [replaceTo, setReplaceTo] = React.useState(""); // 替换目标（已注册标签下拉选）
      const [dupTag, setDupTag] = React.useState(null); // 重名：已存在同样标签
      const [configLoaded, setConfigLoaded] = React.useState(false); // 配置是否已从宿主端载入
      const [configStatus, setConfigStatus] = React.useState(""); // 配置页的状态行（保存中 / 已保存 / 失败原因）
      const [configSaving, setConfigSaving] = React.useState(false); // 配置保存请求进行中
      const [tagBusy, setTagBusy] = React.useState(false); // 远端调用进行中
      const [tagActionError, setTagActionError] = React.useState(""); // 远端报错原文
      const [updaterNotice, setUpdaterNotice] = React.useState(""); // 从设置页打开更新前的阻止/缺入口提示
      const tagList = tags || [];
      // 本地重名拦截只看**台账普通项**：系统项由宿主内建，注册它会拿到宿主那句准确的原因
      // （「是系统标签，定义内建，不参与台账注册」），别用「已存在同样标签」把它糊过去。
      const tagNames = tagList.filter(function (item) { return !isSystemTagItem(item); }).map(function (item) { return item.tag; });
      /** 统一走远端：成功后重拉列表（setTags(null) 触发 useEffect），失败把原因显示出来。 */
      function runTag(method, args, onOk) {
        if (!rpc) return;
        setTagBusy(true);
        setTagActionError("");
        Promise.resolve()
          .then(function () { return rpc[method](args); })
          .then(function () { setTags(null); if (onOk) onOk(); })
          .catch(function (error) { setTagActionError(String((error && error.message) || error)); })
          .then(function () { setTagBusy(false); });
      }
      function registerTag() {
        const name = draftName.trim();
        if (name === "") return;
        if (tagNames.indexOf(name) >= 0) { setDupTag(name); return; } // 本地先拦一道，省一次往返
        runTag("registerTag", { name: name, note: draftNote.trim() }, function () {
          setDraftName("");
          setDraftNote("");
        });
      }
      function removeTag(name) {
        runTag("deleteTag", { name: name }, function () {
          if (selectedTag === name) { setSelectedTag(null); setEditNote(""); }
        });
      }
      function saveTagNote(name) {
        runTag("updateTag", { name: name, note: editNote });
      }
      function replaceTag(from, to) {
        runTag("replaceTag", { from: from, to: to }, function () {
          setReplaceOpen(false);
          setBlockedTag(null);
        });
      }
      function setValue(key, next) {
        setValues(function (prev) {
          const copy = Object.assign({}, prev);
          copy[key] = next;
          return copy;
        });
      }
      // 进配置页时从宿主端载入全部配置（三作用域 + 注入上限 + 主题长度）。
      React.useEffect(function () {
        if (view !== "config" || configLoaded || !rpc) return undefined;
        let alive = true;
        (async function () {
          try {
            const raw = await rpc.getConfig({});
            const res = unwrap ? unwrap(raw) : raw;
            if (!alive) return;
            const next = {};
            const scopes = res.scopes || {};
            for (const scope of ["global", "local", "private"]) {
              const item = scopes[scope] || {};
              next[scope + ".maxNoteBytes"] = String(item.maxNoteBytes == null ? 0 : item.maxNoteBytes);
              next[scope + ".maxTotalBytes"] = String(item.maxTotalBytes == null ? 0 : item.maxTotalBytes);
              next[scope + ".maxNotes"] = String(item.maxNotes == null ? 0 : item.maxNotes);
              next[scope + ".maxHeadingDepth"] = String(item.maxHeadingDepth == null ? 0 : item.maxHeadingDepth);
            }
            const inject = res.inject || {};
            next["inject.fixed"] = String(inject.fixed == null ? 0 : inject.fixed);
            next["inject.automatic"] = String(inject.automatic == null ? 0 : inject.automatic);
            next["inject.title"] = String(inject.title == null ? 0 : inject.title);
            next["title.maxBytes"] = String(res.titleMaxBytes == null ? 0 : res.titleMaxBytes);
            setValues(next);
            setSavedValues(next);
            setConfigLoaded(true);
          } catch (error) {
            if (alive) setConfigStatus("读取失败：" + String((error && error.message) || error));
          }
        })();
        return function () { alive = false; };
      }, [view, configLoaded, rpc]);

      /** 保存配置：三作用域各三项 + 注入三项 + 主题一项（数值 0 = 不限）。 */
      function saveConfigNow() {
        if (!rpc) return;
        const snapshot = Object.assign({}, values);
        const num = (key) => Number(String(snapshot[key] == null ? "0" : snapshot[key]).replace(/[^0-9]/g, "") || 0);
        setConfigSaving(true);
        setConfigStatus("保存中…");
        Promise.resolve()
          .then(function () {
            return rpc.saveConfig({
              scopes: {
                global: { maxNoteBytes: num("global.maxNoteBytes"), maxTotalBytes: num("global.maxTotalBytes"), maxNotes: num("global.maxNotes"), maxHeadingDepth: num("global.maxHeadingDepth") },
                local: { maxNoteBytes: num("local.maxNoteBytes"), maxTotalBytes: num("local.maxTotalBytes"), maxNotes: num("local.maxNotes"), maxHeadingDepth: num("local.maxHeadingDepth") },
                private: { maxNoteBytes: num("private.maxNoteBytes"), maxTotalBytes: num("private.maxTotalBytes"), maxNotes: num("private.maxNotes"), maxHeadingDepth: num("private.maxHeadingDepth") }
              },
              inject: { fixed: num("inject.fixed"), automatic: num("inject.automatic"), title: num("inject.title") },
              titleMaxBytes: num("title.maxBytes")
            });
          })
          .then(function (res) { if (unwrap) unwrap(res); setSavedValues(snapshot); setConfigStatus("已保存"); setUpdaterNotice(""); })
          .catch(function (error) { setConfigStatus("保存失败：" + String((error && error.message) || error)); })
          .then(function () { setConfigSaving(false); });
      }

      // 进入标签管理时拉一次「已注册标签」（跨三个作用域聚合，宿主端只读扫描）。
      React.useEffect(function () {
        if (view !== "tags" || tags !== null || !rpc) return undefined;
        let alive = true;
        (async function () {
          try {
            const res = await rpc.listTags({});
            if (!alive) return;
            setTags(unwrap ? unwrap(res).tags || [] : (res && res.tags) || []);
          } catch (error) {
            if (!alive) return;
            setTagError(String((error && error.message) || error));
            setTags([]);
          }
        })();
        return function () { alive = false; };
      }, [view, tags, rpc]);

      if (view === "tags") {
        // 列表直接用宿主字段：listTags 永远把内建系统项放在第一位（{ tag, note, count, system: true }），
        // 台账里遗留的同名条目由宿主按内建定义去重 ⇒ 界面不再自己造行、也不再按名字硬编码。
        const chips = tags === null
          ? React.createElement("div", { className: "ksn-tag-empty" }, "读取中…")
          : (tags.length === 0
            ? React.createElement("div", { className: "ksn-tag-empty" }, tagError ? "读取失败：" + tagError : "还没有任何标签")
            : tags.map(function (item) {
              const active = item.tag === selectedTag;
              const system = isSystemTagItem(item);
              return React.createElement("span", {
                className: "ksn-tag-chip" + (active ? " active" : ""),
                key: item.tag,
                "data-system": system ? "true" : null,
                onClick: function () {
                  // 点 chip → 框下方展开该标签详情（备注在详情里看/改）。
                  setSelectedTag(active ? null : item.tag);
                  setEditNote(active ? "" : (item.note || ""));
                }
              },
                React.createElement("span", { className: "ksn-tag-name" }, item.tag),
                system ? React.createElement("span", { className: "ksn-tag-badge" }, "系统") : null,
                React.createElement("span", { className: "ksn-tag-chip-count" }, item.count),
                // 系统项不给删除入口（改名 / 合并 / 删除都不从台账动它）；
                // 「挂 / 摘到某条便利贴上」不受影响——那是便利贴设置里的动作，照常开放。
                system ? null : React.createElement("button", {
                  type: "button",
                  className: "ksn-tag-x",
                  title: "删除标签",
                  "aria-label": "删除标签 " + item.tag,
                  onClick: function (event) {
                    event.stopPropagation(); // 别把点 ✕ 当成选中
                    // 引用不为 0 → 「无法删除」窗（附替换入口）；为 0 → 确认删除窗。
                    if (Number(item.count) > 0) {
                      setBlockedTag(item.tag);
                      setReplaceTo("");
                    } else {
                      setConfirmTag(item.tag);
                    }
                  }
                }, "✕")
              );
            }));

        const body = [
          React.createElement("div", { className: "ksn-set-head", key: "head" },
            React.createElement("div", { className: "ksn-set-title" }, "标签管理"),
            React.createElement("button", {
              type: "button",
              className: "ksn-set-btn",
              onClick: function () { setView("config"); }
            }, "返回")
          ),
          tagActionError ? React.createElement("div", { className: "ksn-tag-error", key: "err" }, "操作失败：" + tagActionError) : null,
          React.createElement("div", { className: "ksn-tag-box", key: "box" }, chips)
        ];

        // 选中某个标签 → 详情卡片：姓名 + 备注（可编辑）+ 保存 / 删除 / 取消。
        if (selectedTag !== null) {
          const selectedItem = (tags || []).find(function (item) { return item.tag === selectedTag; }) || { tag: selectedTag };
          const systemSelected = isSystemTagItem(selectedItem);
          // 系统标签的定义内建在宿主代码里：注册 / 改备注 / 删除 / 替换都会被宿主挡下，
          // 所以界面一条入口都不给，备注只把宿主的定义文本读给用户看。
          const noteEditable = !systemSelected;
          body.push(React.createElement("div", { className: "ksn-tag-form", key: "detail" },
            React.createElement("div", { className: "ksn-set-group-title" },
              systemSelected ? "系统标签 · " + selectedTag : "编辑标签 · " + selectedTag),
            React.createElement("div", { className: "ksn-set-row" },
              React.createElement("label", { className: "ksn-set-label", htmlFor: "ksn-tag-edit-note" }, "备注"),
              React.createElement("input", {
                id: "ksn-tag-edit-note",
                className: "ksn-set-input ksn-tag-input",
                type: "text",
                placeholder: noteEditable ? "可选" : "系统标签的备注内建，改不了",
                value: editNote,
                disabled: !noteEditable,
                onChange: function (event) { setEditNote(String(event.target.value || "")); }
              })
            ),
            systemSelected ? React.createElement("div", { className: "ksn-set-hint" },
              "系统标签：不参与改名 / 合并 / 删除；在便利贴上挂 / 摘即可生效或退役。",
              React.createElement(HelpTip, {
                label: "系统标签说明",
                id: "ksn-help-system-tag",
                text: "系统标签的定义内建在宿主里，注册 / 改名 / 改备注 / 合并 / 删除都会被宿主拒绝。要让它生效或退役，请在「那条便利贴」上挂 / 摘它（被引用的条数就是上面那个数字）。"
              })) : null,
            React.createElement("div", { className: "ksn-set-row ksn-tag-actions" },
              systemSelected ? null : React.createElement("button", {
                type: "button",
                className: "ksn-set-btn danger",
                disabled: tagBusy, onClick: function () { removeTag(selectedTag); }
              }, "删除"),
              React.createElement("button", {
                type: "button",
                className: "ksn-set-btn",
                onClick: function () { setSelectedTag(null); setEditNote(""); }
              }, "取消"),
              noteEditable ? React.createElement("button", {
                type: "button",
                className: "ksn-set-btn primary",
                disabled: tagBusy, onClick: function () { saveTagNote(selectedTag); }
              }, "保存") : null
            )
          ));
        }

        // 注册区：姓名（标签名）+ 备注 + 注册。本版只立界面，点击不落盘、不连接。
        body.push(React.createElement("div", { className: "ksn-tag-form", key: "register" },          React.createElement("div", { className: "ksn-set-group-title" }, "注册标签"),
          React.createElement("div", { className: "ksn-set-row" },
            React.createElement("label", { className: "ksn-set-label", htmlFor: "ksn-tag-name" }, "姓名"),
            React.createElement("input", {
              id: "ksn-tag-name",
              className: "ksn-set-input ksn-tag-input",
              type: "text",
              placeholder: "标签名",
              value: draftName,
              onChange: function (event) { setDraftName(String(event.target.value || "")); }
            })
          ),
          React.createElement("div", { className: "ksn-set-row" },
            React.createElement("label", { className: "ksn-set-label", htmlFor: "ksn-tag-note" }, "备注"),
            React.createElement("input", {
              id: "ksn-tag-note",
              className: "ksn-set-input ksn-tag-input",
              type: "text",
              placeholder: "可选",
              value: draftNote,
              onChange: function (event) { setDraftNote(String(event.target.value || "")); }
            })
          ),
          React.createElement("div", { className: "ksn-set-row ksn-tag-actions" },
            React.createElement("button", {
              type: "button",
              className: "ksn-set-btn primary",
              disabled: draftName.trim() === "" || tagBusy,
              onClick: registerTag
            }, "注册")
          )
        ));

        return React.createElement("div", { className: "ksn-tag-view" }, body.concat(buildTagModals()));
      }

      /** 标签管理的弹窗：①重名 ②引用不为 0 无法删除（可转「替换」） ③替换 ④引用为 0 确认删除。 */
      function buildTagModals() {
        const modals = [];
        // 合并（替换）目标只列台账普通项：系统标签定义内建，不作合并目标（宿主也会当场拒）。
        const known = (tags || []).filter(function (item) { return !isSystemTagItem(item); }).map(function (item) { return item.tag; });
        const blockedCount = blockedTag === null
          ? 0
          : ((tags || []).find(function (item) { return item.tag === blockedTag; }) || {}).count || 0;

        if (dupTag !== null) {
          modals.push(React.createElement("div", {
            className: "ksn-tag-modal-mask",
            key: "dup",
            onClick: function () { setDupTag(null); }
          },
            React.createElement("div", { className: "ksn-tag-modal", onClick: function (event) { event.stopPropagation(); } },
              React.createElement("div", { className: "ksn-modal-title" }, "无法注册"),
              React.createElement("div", { className: "ksn-modal-note" }, "标签「" + dupTag + "」已注册；改名或直接使用即可。"),
              React.createElement("div", { className: "ksn-modal-actions between" },
                React.createElement("span", null, ""),
                React.createElement("button", {
                  type: "button",
                  className: "ksn-set-btn",
                  onClick: function () { setDupTag(null); }
                }, "知道了")
              )
            )
          ));
        }

        if (blockedTag !== null && !replaceOpen) {
          modals.push(React.createElement("div", {
            className: "ksn-tag-modal-mask",
            key: "blocked",
            onClick: function () { setBlockedTag(null); }
          },
            React.createElement("div", { className: "ksn-tag-modal", onClick: function (event) { event.stopPropagation(); } },
              React.createElement("div", { className: "ksn-modal-title" }, "无法删除"),
              React.createElement("div", { className: "ksn-modal-note" },
                "标签「" + blockedTag + "」当前被 " + blockedCount + " 条便利贴引用。"),
              React.createElement("div", { className: "ksn-modal-actions between" },
                React.createElement("button", {
                  type: "button",
                  className: "ksn-set-btn primary",
                  onClick: function () { setReplaceOpen(true); setReplaceTo(""); }
                }, "替换"),
                React.createElement("button", {
                  type: "button",
                  className: "ksn-set-btn",
                  onClick: function () { setBlockedTag(null); }
                }, "知道了")
              )
            )
          ));
        }

        if (confirmTag !== null) {
          modals.push(React.createElement("div", {
            className: "ksn-tag-modal-mask",
            key: "confirm",
            onClick: function () { setConfirmTag(null); }
          },
            React.createElement("div", { className: "ksn-tag-modal", onClick: function (event) { event.stopPropagation(); } },
              React.createElement("div", { className: "ksn-modal-title" }, "删除标签"),
              React.createElement("div", null, "确定删除“" + confirmTag + "”吗？"),
              React.createElement("div", { className: "ksn-modal-note" }, "该标签当前没有被任何便利贴引用。"),
              React.createElement("div", { className: "ksn-modal-actions between" },
                React.createElement("button", {
                  type: "button",
                  className: "ksn-set-btn danger",
                  onClick: function () { removeTag(confirmTag); setConfirmTag(null); }
                }, "删除"),
                React.createElement("button", {
                  type: "button",
                  className: "ksn-set-btn",
                  onClick: function () { setConfirmTag(null); }
                }, "取消")
              )
            )
          ));
        }

        if (blockedTag !== null && replaceOpen) {
          modals.push(React.createElement("div", {
            className: "ksn-tag-modal-mask",
            key: "replace",
            onClick: function () { setReplaceOpen(false); }
          },
            React.createElement("div", { className: "ksn-tag-modal", onClick: function (event) { event.stopPropagation(); } },
              React.createElement("div", { className: "ksn-modal-title" }, "替换标签"),
              React.createElement("div", { className: "ksn-tag-select-row" },
                React.createElement("select", {
                  className: "ksn-tag-select",
                  value: blockedTag,
                  disabled: true,
                  onChange: function () { /* 源标签固定为被删的那个 */ }
                },
                  React.createElement("option", { value: blockedTag }, blockedTag)
                ),
                React.createElement("div", { className: "ksn-tag-between" }, "被替换为"),
                React.createElement("select", {
                  className: "ksn-tag-select",
                  value: replaceTo,
                  onChange: function (event) { setReplaceTo(String(event.target.value || "")); }
                },
                  React.createElement("option", { value: "" }, "请选择已注册标签…"),
                  // 合并（替换）目标不含系统标签：台账侧不给它改名 / 合并 / 删除入口。
                  known.filter(function (name) { return name !== blockedTag; }).map(function (name) {
                    return React.createElement("option", { value: name, key: name }, name);
                  })
                )
              ),
              React.createElement("div", { className: "ksn-modal-note" },
                "系统标签不作合并目标；替换会改写引用该标签的便利贴。",
                React.createElement(HelpTip, {
                  label: "替换说明",
                  id: "ksn-help-replace-tag",
                  text: "只能选择台账里的普通标签；系统标签的定义内建，不能作为合并目标。替换会把引用源标签的便利贴改为目标标签。"
                })),
              React.createElement("div", { className: "ksn-modal-actions between" },
                React.createElement("button", {
                  type: "button",
                  className: "ksn-set-btn primary",
                  disabled: replaceTo === "",
                  onClick: function () { replaceTag(blockedTag, replaceTo); setReplaceOpen(false); setBlockedTag(null); }
                }, "替换"),
                React.createElement("button", {
                  type: "button",
                  className: "ksn-set-btn",
                  onClick: function () { setReplaceOpen(false); }
                }, "取消")
              )
            )
          ));
        }
        return modals;
      }

      const children = [
        React.createElement("div", { className: "ksn-set-head", key: "head" },
          React.createElement("div", { className: "ksn-set-title" }, "便利贴"),
          React.createElement("button", {
            type: "button",
            className: "ksn-set-btn primary",
            onClick: saveConfigNow
          }, "保存"),
          React.createElement("button", {
            type: "button",
            className: "ksn-set-btn",
            onClick: function () { setView("tags"); }
          }, "标签管理")
        ),
        React.createElement("div", { className: "ksn-set-hint", key: "hint" },
          "0 = 不限制",
          React.createElement(HelpTip, {
            label: "配置说明",
            id: "ksn-help-config",
            text: "填 0 表示不限制。改动写在 ~/.dsh/sticky-notes/<作用域>/config.yaml 与根 config.yaml，即时生效（注入上限下一次请求起生效）。"
          })),
        configStatus
          ? React.createElement("div", { className: "ksn-set-hint", key: "status" }, configStatus)
          : null
      ];
      for (const group of SETTINGS_GROUPS) {
        const rows = SETTINGS_ROWS.filter(function (row) { return row.group === group; });
        children.push(React.createElement("div", { className: "ksn-set-group", key: group },
          React.createElement("div", { className: "ksn-set-group-title" }, group),
          rows.map(function (row) {
            return React.createElement("div", { className: "ksn-set-row", key: row.key },
              React.createElement("label", { className: "ksn-set-label", htmlFor: "ksn-set-" + row.key }, row.label),
              React.createElement("input", {
                id: "ksn-set-" + row.key,
                className: "ksn-set-input",
                type: "text",
                inputMode: "numeric",
                placeholder: "0",
                value: values[row.key] == null ? "" : values[row.key],
                onChange: function (event) { setValue(row.key, String(event.target.value || "").replace(/[^0-9]/g, "")); }
              }),
              React.createElement("span", { className: "ksn-set-unit" }, row.unit)
            );
          })
        ));
      }
      /** 从设置页进入官方更新弹窗前，必须没有未保存输入/进行中写入；返回空串表示可以走。 */
      function settingsUpdaterBlockReason() {
        if (configSaving || tagBusy) return "正在保存，请稍候。";
        const configDirty = SETTINGS_ROWS.some(function (row) {
          const current = values[row.key] == null ? "" : String(values[row.key]);
          const saved = savedValues[row.key] == null ? "" : String(savedValues[row.key]);
          return current !== saved;
        });
        if (configDirty) return "有未保存的配置，请先保存。";
        const draftDirty = draftName.length > 0 || draftNote.length > 0;
        let editDirty = false;
        if (selectedTag !== null) {
          const item = (tags || []).find(function (entry) { return entry.tag === selectedTag; });
          editDirty = item === undefined ? true : editNote !== String(item.note || "");
        }
        if (draftDirty || editDirty) return "有未保存的标签草稿或备注，请先保存或取消。";
        return "";
      }
      function openUpdaterFromSettings() {
        if (!props || typeof props.closeSettings !== "function") {
          setUpdaterNotice("当前宿主未提供关闭设置入口，无法打开更新。");
          return;
        }
        const reason = settingsUpdaterBlockReason();
        if (reason !== "") {
          setUpdaterNotice(reason);
          return;
        }
        setUpdaterNotice("");
        props.closeSettings();
        if (props.updater && typeof props.updater.open === "function") props.updater.open();
      }
      // 更新：未配置来源时只留一行短状态 + 版本；配置了来源（更新配置 + 重建）后才出现官方入口。
      children.push(React.createElement("div", { className: "ksn-set-group", key: "updater" },
        React.createElement("div", { className: "ksn-set-row" },
          React.createElement("span", { className: "ksn-set-label" },
            props && props.updater ? "更新" : (props && props.updaterConfigured ? "更新不可用" : "未配置更新来源")),
          props && props.updaterVersion
            ? React.createElement("span", { className: "ksn-set-hint" }, "v" + props.updaterVersion)
            : null,
          props && props.updater
            ? React.createElement("button", {
                type: "button",
                className: "ksn-set-btn",
                onClick: openUpdaterFromSettings
              }, "更新…")
            : null
          ,
          React.createElement(HelpTip, {
            label: "更新说明",
            id: "ksn-help-updater",
            text: "更新来源是本机发布目录（绝对路径）；换机要改 update.config.json 并重建。默认不自动检查；点「更新…」才读目录。检查只做预览，不会安装；安装需你确认走官方流程。已有持久化来源清单时优先于这里的默认来源；同版本不算更新。旧的 0.1.24 无源包不能自行升级，需要手动安装 0.1.25。"
          })
        ),
        updaterNotice
          ? React.createElement("div", { className: "ksn-set-hint", role: "status", key: "updater-notice" }, updaterNotice)
          : null
      ));
      return React.createElement("div", { className: "ksn-set" }, children);
    }

    async function apply(ctx) {
      const disposeRemote = await ctx.remote.$mount(CONTRIBUTION);
      const slots = ctx.slots;
      // 客户端 remote 服务由网关注册，时机在 ctx.remote.$mount() 之后【异步】到达。
      // 旧写法「挂载后立刻 ctx.get()，查不到就 throw」在 dsh 0.1.7 下必然抢跑：
      // 客户端 fiber 变 FAILED ⇒ 页面报 "@vagrant/dsh-sticky-notes: failed"（表现为插件无法加载）。
      // 官方写法（官方客户端 UI 包同款，如 dsh-client-ui-chat 的 ctx.inject(["settings"], …)）：
      // 用 ctx.inject 声明对该服务的依赖，服务就绪即唤醒；它本身就是「等依赖」的语义，
      // 所以服务没到时本插件停在 pending，而不是 FAILED。
      let rpc = ctx.get("remote.stickyNotes");
      if (rpc === undefined) {
        await new Promise(function (resolve) {
          ctx.inject(["remote.stickyNotes"], function (scoped) {
            rpc = scoped.get("remote.stickyNotes");
            resolve();
          });
        });
      }
      if (rpc === undefined) {
        // 服务没到就【不注册界面、也不 throw】：throw 会让客户端 fiber 变 FAILED，
        // 页面就报 "@vagrant/dsh-sticky-notes: failed"。保持 pending 语义即可 ——
        // 上面已用 ctx.inject 声明依赖，服务到达时框架会重新唤醒本插件。
        return async function () { await disposeRemote(); };
      }
      // 只有配置了有效更新来源才接入官方客户端；空来源时完全不 mount（无 overlay、无入口、无检查）。
      // 打开弹窗/检查均沿用官方实现，本插件不自动触发；安装仍由官方 pluginManager 路径完成。
      let stickyUpdater = null;
      if (STICKY_UPDATER_CONFIGURED && typeof createEmbeddedUpdaterClient === "function") {
        try {
          const updater = createEmbeddedUpdaterClient(STICKY_UPDATER_CONFIG);
          const mountedUpdater = updater && typeof updater.mount === "function" ? updater.mount(ctx) : null;
          stickyUpdater = mountedUpdater && mountedUpdater.public ? mountedUpdater.public : null;
        } catch (error) {
          stickyUpdater = null;
        }
      }
      /** Remote 调用统一解包：失败抛错，调用方负责显示。 */
      // 挂载即自报构建指纹：**必须防御式**——旧宿主还没有这个方法时不能把界面打崩
      // （新客户端 + 未重启的旧宿主 正好是这种错配；render-smoke 抓到过这个崩法）。
      try {
        if (typeof rpc.reportClient === "function") {
          const reported = rpc.reportClient({ build: CLIENT_BUILD });
          if (reported && typeof reported.catch === "function") reported.catch(function () {});
        }
      } catch (error) { /* 自报失败不影响界面 */ }
      function unwrap(res) {
        if (!res || res.ok !== true) throw new Error(res && res.error ? res.error.message : "便利贴调用失败");
        return res.value || {};
      }

      function StickyNotesTab(props) {
        const sessionId = props && props.sessionId;
        const [scope, setScope] = React.useState("global");
        const [data, setData] = React.useState({});
        const [selectedByScope, setSelectedByScope] = React.useState({});
        const [searchOpen, setSearchOpen] = React.useState(false);
        const [query, setQuery] = React.useState("");
        const [contextMenu, setContextMenu] = React.useState(null);
        const [editing, setEditing] = React.useState(false);
        const [draftTitle, setDraftTitle] = React.useState("");
        const [draftBody, setDraftBody] = React.useState("");
        const [settingsOpen, setSettingsOpen] = React.useState(false);
        const [settingsFor, setSettingsFor] = React.useState(null);
        const [draftMode, setDraftMode] = React.useState("automatic");
        const [draftTags, setDraftTags] = React.useState("");
        const [registeredTags, setRegisteredTags] = React.useState([]); // 台账名单（严格模式的白名单）
        const [ruleTagNames, setRuleTagNames] = React.useState([]); // 在场规则标签：getConfig.presenceRuleTags（旧宿主回退 ruleTags）
        // 新建先选标签（宿主契约：createNote 在 args.tags ≥1 合法前不落盘）：
        // 「+」先开固定模态里的小型选择界面，确认才带 tags 建文件；失败不关、就地报错。
        const [createTagsOpen, setCreateTagsOpen] = React.useState(false);
        const [createTagDraft, setCreateTagDraft] = React.useState("");
        const [createTagError, setCreateTagError] = React.useState("");
        const [createTagsLoading, setCreateTagsLoading] = React.useState(false);
        const [draftPriority, setDraftPriority] = React.useState("");
        const [busy, setBusy] = React.useState(false);
        const [error, setError] = React.useState("");
        const [lightbox, setLightbox] = React.useState(null);
        const [statsOpen, setStatsOpen] = React.useState(false); // 本会话注入用量弹窗（只读）
        const [statsLoading, setStatsLoading] = React.useState(false);
        const [stats, setStats] = React.useState(null);
        const [statsError, setStatsError] = React.useState("");
        const [lastStatsSnapshot, setLastStatsSnapshot] = React.useState(null);
        const [turnLoading, setTurnLoading] = React.useState(false);
        const [turnRecord, setTurnRecord] = React.useState(null);
        const [turnError, setTurnError] = React.useState("");
        const [refreshNonce, setRefreshNonce] = React.useState(0);
        const [traceOpen, setTraceOpen] = React.useState(false); // 本轮记录（会话日志）独立窗口
        const statsGate = React.useRef(null);
        const turnGate = React.useRef(null);
        if (statsGate.current === null) statsGate.current = createLoadGate();
        if (turnGate.current === null) turnGate.current = createLoadGate();
        const sessionIdRef = React.useRef(sessionId);
        const statsOpenRef = React.useRef(statsOpen);
        const traceOpenRef = React.useRef(traceOpen);
        const lastStatsSessionRef = React.useRef(null);
        const statsSessionRef = React.useRef(null);
        const turnAbortRef = React.useRef(null);
        sessionIdRef.current = sessionId;
        statsOpenRef.current = statsOpen;
        traceOpenRef.current = traceOpen;

        const loadStats = React.useCallback(function () {
          const ticket = statsGate.current.begin(sessionId);
          statsSessionRef.current = null;
          setStatsLoading(true);
          setStatsError("");
          rpc.getInjectionStats({ sessionId }).then(function (res) {
            if (!statsGate.current.current(ticket, sessionIdRef.current) || !statsOpenRef.current) return;
            const value = unwrap(res);
            statsSessionRef.current = sessionId;
            setStats(value);
            setLastStatsSnapshot(Object.assign({ sessionId: sessionId }, value));
          }).catch(function (err) {
            if (!statsGate.current.current(ticket, sessionIdRef.current) || !statsOpenRef.current) return;
            statsSessionRef.current = null;
            setStatsError(String((err && err.message) || err));
            setStats(null);
          }).then(function () {
            if (!statsGate.current.current(ticket, sessionIdRef.current) || !statsOpenRef.current) return;
            setStatsLoading(false);
          });
        }, [rpc, sessionId]);

        const loadTurn = React.useCallback(function () {
          const ticket = turnGate.current.begin(sessionId);
          if (turnAbortRef.current !== null) turnAbortRef.current.abort();
          turnAbortRef.current = null;
          setTurnLoading(true);
          setTurnError("");
          setTurnRecord(null);
          if (!sessionId) {
            setTurnRecord({ available: false, reason: "no-session" });
            setTurnLoading(false);
            return;
          }
          const remoteSession = ctx.get("remote.session");
          if (remoteSession === undefined || typeof remoteSession.events !== "function") {
            setTurnRecord({ available: false, reason: "no-session-remote" });
            setTurnLoading(false);
            return;
          }
          const controller = new AbortController();
          turnAbortRef.current = controller;
          Promise.resolve().then(function () {
            return remoteSession.events({
              address: { kind: "session", sessionId },
              maxMessages: 200,
              turnWindow: { minMessages: 50, minTurns: 2 }
            }, controller.signal);
          }).then(function (res) {
            if (!turnGate.current.current(ticket, sessionIdRef.current) || !traceOpenRef.current) return;
            if (!res || res.ok !== true) throw new Error("session.events failed");
            setTurnRecord(buildTurnRecord(res.value));
          }).catch(function (err) {
            if (!turnGate.current.current(ticket, sessionIdRef.current) || !traceOpenRef.current) return;
            if (err && err.name === "AbortError") return;
            setTurnError("session.events failed");
            setTurnRecord(null);
          }).then(function () {
            if (!turnGate.current.current(ticket, sessionIdRef.current) || !traceOpenRef.current) return;
            setTurnLoading(false);
            if (turnAbortRef.current === controller) turnAbortRef.current = null;
          });
        }, [ctx, sessionId]);

        React.useEffect(function () {
          if (!statsOpen) {
            statsOpenRef.current = false;
            lastStatsSessionRef.current = null;
            setLastStatsSnapshot(null);
            statsSessionRef.current = null;
            statsGate.current.invalidate();
            return;
          }
          statsOpenRef.current = true;
          if (lastStatsSessionRef.current !== sessionId) {
            lastStatsSessionRef.current = sessionId;
            setLastStatsSnapshot(null);
          }
          statsSessionRef.current = null;
          setStats(null);
          setStatsError("");
          setStatsLoading(true);
          loadStats();
          return function () {
            statsOpenRef.current = false;
            statsGate.current.invalidate();
          };
        }, [statsOpen, sessionId, refreshNonce, loadStats]);

        // 本轮记录窗口独立读取：只在窗口开着时读已授权会话事件；与用量互不牵连，关窗/切会话作废在途结果。
        React.useEffect(function () {
          if (!traceOpen) {
            traceOpenRef.current = false;
            turnGate.current.invalidate();
            if (turnAbortRef.current !== null) turnAbortRef.current.abort();
            return;
          }
          traceOpenRef.current = true;
          setTurnRecord(null);
          setTurnError("");
          setTurnLoading(true);
          loadTurn();
          return function () {
            traceOpenRef.current = false;
            turnGate.current.invalidate();
            if (turnAbortRef.current !== null) turnAbortRef.current.abort();
          };
        }, [traceOpen, sessionId, refreshNonce, loadTurn]);

        const openStats = function () {
          setTraceOpen(false); // 任意时刻只显示一个弹窗
          setStatsOpen(true);
        };
        const openTrace = function () {
          setStatsOpen(false);
          setTraceOpen(true);
        };

        const current = data[scope];
        const notes = (current && current.notes) || [];
        const selectedId = selectedByScope[scope];
        const selected = notes.find((note) => note.id === selectedId) || notes[0] || null;
        const settingsNote = notes.find((note) => note.id === settingsFor) || selected;
        const writable = Boolean(current) && current.contentPolicy !== "read-only";

        const load = React.useCallback(async (targetScope, keepSelection) => {
          setBusy(true);
          setError("");
          try {
            const value = unwrap(await rpc.listNotes({ scope: targetScope, sessionId }));
            setData((prev) => Object.assign({}, prev, { [targetScope]: value }));
            if (!keepSelection) {
              setSelectedByScope((prev) => {
                const exists = (value.notes || []).some((note) => note.id === prev[targetScope]);
                if (exists) return prev;
                return Object.assign({}, prev, { [targetScope]: value.notes && value.notes[0] ? value.notes[0].id : null });
              });
            }
            return value;
          } catch (err) {
            setError(err && err.message ? err.message : String(err));
            return null;
          } finally {
            setBusy(false);
          }
        }, [sessionId]);

        React.useEffect(() => {
          setEditing(false);
          setSettingsOpen(false);
          load(scope, false);
        }, [scope, sessionId]);

        const stopEditing = () => { setEditing(false); setSettingsOpen(false); };
        const selectScope = (next) => { setScope(next); setQuery(""); setContextMenu(null); stopEditing(); };
        const selectNote = (id) => { setSelectedByScope((prev) => Object.assign({}, prev, { [scope]: id })); stopEditing(); };

        /** 拉一次已登记标签名单（含系统项——挂/摘到便利贴照常开放）。成功失败都如实上报，不吞错。 */
        const fetchRegisteredTags = async () => {
          try {
            const res = await rpc.listTags({});
            setRegisteredTags((unwrap(res).tags || []).map((item) => item.tag));
            return { ok: true };
          } catch (error) {
            return { ok: false, message: String((error && error.message) || error) };
          }
        };
        /** 编辑器与设置弹层共用的草稿增删；「至少 1 个」在摘除时用既有错误位拦下。 */
        const addDraftTag = (tag) => {
          const current = parseTagDraft(draftTags);
          if (current.indexOf(tag) < 0) setDraftTags(current.concat([tag]).join(", "));
        };
        const removeDraftTag = (tag) => {
          const current = parseTagDraft(draftTags);
          if (current.length <= 1) {
            setError("至少保留 1 个标签：每条便利贴必须有至少一个标签");
            return;
          }
          setDraftTags(current.filter((t) => t !== tag).join(", "));
        };

        const startEdit = () => {
          if (!selected || !writable || selected.readOnly) return;
          setSettingsOpen(false);
          setDraftTitle(selected.title);
          setDraftBody(selected.body || "");
          // 标签草稿同样从已保存值重播：编辑器就地补标签（旧无标签帖保存前的修复路径）。
          setDraftTags((selected.tags || []).join(", "));
          fetchRegisteredTags().then(function (result) {
            if (!result.ok) setError("标签名单读取失败：" + result.message);
          });
          setEditing(true);
        };

        const saveEdit = async () => {
          if (!selected || !writable || selected.readOnly) {
            if (!writable) setError("该作用域内容策略为 read-only，不允许修改");
            else if (selected && selected.readOnly) setError("该便利贴已设为只读，需先取消只读才能修改");
            return;
          }
          const tags = parseTagDraft(draftTags);
          // 「至少 1 个」就地拦（旧无标签帖正文保存的提示）：不发注定被拒的请求，标题/正文草稿原样保留。
          if (tags.length === 0) {
            setError("还差 1 个标签：先在正文上方的标签行选 1 个已注册标签（标题与正文不会丢）");
            return;
          }
          setBusy(true);
          setError("");
          try {
            unwrap(await rpc.saveNote({ scope, sessionId, id: selected.id, title: draftTitle, body: draftBody, tags }));
            setEditing(false);
            await load(scope, true);
          } catch (err) {
            setError(err && err.message ? err.message : String(err));
          } finally {
            setBusy(false);
          }
        };

        /** 新建弹窗：先选 ≥1 个已注册标签再确认；宿主契约——createNote 在 tags ≥1 前不写文件。 */
        const openCreateModal = () => {
          if (!writable) {
            setError("该作用域内容策略为 read-only，不允许修改");
            return;
          }
          setContextMenu(null);
          stopEditing();
          setCreateTagDraft("");
          setCreateTagError("");
          setCreateTagsLoading(true);
          setCreateTagsOpen(true);
          fetchRegisteredTags().then(function (result) {
            setCreateTagsLoading(false);
            if (!result.ok) setCreateTagError("标签名单读取失败：" + result.message);
          });
        };
        const addCreateTag = (tag) => {
          const current = parseTagDraft(createTagDraft);
          if (current.indexOf(tag) < 0) setCreateTagDraft(current.concat([tag]).join(", "));
        };
        const removeCreateTag = (tag) => {
          // 还没落盘：这里允许清到 0，创建按钮由「至少 1 个」约束；失败不关时已选保留。
          setCreateTagDraft(parseTagDraft(createTagDraft).filter((t) => t !== tag).join(", "));
        };

        const createNote = async () => {
          const tags = parseTagDraft(createTagDraft);
          if (!writable) {
            setError("该作用域内容策略为 read-only，不允许修改");
            setCreateTagsOpen(false);
            return;
          }
          if (tags.length === 0) return; // 创建按钮已禁用；守一道（宿主也不收 0 标签）
          setBusy(true);
          setCreateTagError("");
          try {
            const created = unwrap(await rpc.createNote({ scope, sessionId, tags }));
            // 落盘结果以宿主返回为准；拒绝时弹窗不关、已选保留，宿主错误就地显示在 foot。
            const finalTags = Array.isArray(created.tags) && created.tags.length ? created.tags.map(String) : tags;
            setCreateTagsOpen(false);
            setEditing(false);
            setSettingsOpen(false);
            setData((prev) => {
              const bucket = prev[scope] || {};
              const list = (bucket.notes || []).concat([{ id: created.id, title: created.title, loadMode: created.loadMode, tags: finalTags, bytes: null, body: created.body }]);
              return Object.assign({}, prev, { [scope]: Object.assign({}, bucket, { notes: list }) });
            });
            setSelectedByScope((prev) => Object.assign({}, prev, { [scope]: created.id }));
            setDraftTitle(created.title);
            setDraftBody(created.body || "");
            setDraftTags(finalTags.join(", "));
            setEditing(true);
          } catch (err) {
            setCreateTagError(err && err.message ? err.message : String(err));
          } finally {
            setBusy(false);
          }
        };

        const deleteNote = async (id) => {
          if (!writable) {
            setError("该作用域内容策略为 read-only，不允许修改");
            setContextMenu(null);
            return;
          }
          setBusy(true);
          setError("");
          try {
            unwrap(await rpc.deleteNote({ scope, sessionId, id }));
            setContextMenu(null);
            stopEditing();
            await load(scope, false);
          } catch (err) {
            setError(err && err.message ? err.message : String(err));
          } finally {
            setBusy(false);
          }
        };

        const openSettings = (noteId) => {
          const target = noteId ? notes.find((note) => note.id === noteId) : selected;
          if (!target) return;
          setEditing(false);
          setCreateTagsOpen(false); // 任意时刻只显示一个弹窗
          setSettingsFor(target.id);
          setDraftMode(target.loadMode);
          setDraftTags((target.tags || []).join(", "));
          // 打开设置时拉一次台账名单（严格模式的白名单）+ 当前规则标签集合（冲突提示的判据）。
          fetchRegisteredTags().then(function (result) {
            if (!result.ok) setError("标签名单读取失败：" + result.message);
          });
          (async function () {
            try {
              // getConfig 是既有方法（设置页在用），描述符也早已声明；宿主没发这些字段时
              // 就退回「不提示」——真判在宿主核心里，界面少一条预警不算错。
              // 在场集合优先 presenceRuleTags（含内建「规矩」，配置只追加），旧宿主回退 ruleTags。
              if (typeof rpc.getConfig === "function") setRuleTagNames(presenceTagsOf(unwrap(await rpc.getConfig({}))));
            } catch (error) {
              setRuleTagNames([]);
            }
          })();
          setDraftPriority(target.priority == null ? "" : String(target.priority));
          setSettingsOpen(true);
          setContextMenu(null);
        };

        /** 置顶 / 取消置顶：只翻转 pinned，其余字段让宿主端保持原值。 */
        const togglePin = async (noteId, pinned) => {
          if (!writable) {
            setError("该作用域内容策略为 read-only，不允许修改");
            return;
          }
          setBusy(true);
          setError("");
          try {
            unwrap(await rpc.saveNote({ scope, sessionId, id: noteId, pinned }));
            await load(scope, true);
          } catch (err) {
            setError(err && err.message ? err.message : String(err));
          } finally {
            setBusy(false);
          }
        };

        /**
         * 单条只读锁的开与关。
         * 模型工具的参数里没有 readOnly —— 模型既锁不上也解不开这条锁；
         * 它是用户对自己内容的保护，不是给模型用的开关。
         */
        const toggleReadOnly = async (noteId, readOnly) => {
          if (!writable) {
            setError("该作用域内容策略为 read-only，不允许修改");
            return;
          }
          setBusy(true);
          setError("");
          try {
            unwrap(await rpc.saveNote({ scope, sessionId, id: noteId, readOnly }));
            stopEditing();
            await load(scope, true);
          } catch (err) {
            setError(err && err.message ? err.message : String(err));
          } finally {
            setBusy(false);
          }
        };

        const saveSettings = async () => {
          if (!settingsNote) return;
          if (settingsNote.readOnly) {
            setError("该便利贴已设为只读，需先取消只读才能修改");
            return;
          }
          const priorityText = draftPriority.trim();
          if (!settingsNote.pinned && priorityText !== "" && !/^\d+$/.test(priorityText)) {
            setError("排序必须是非负整数（留空表示不排序）");
            return;
          }
          const tags = parseTagDraft(draftTags);
          // 「至少 1 个」就地拦（旧无标签帖在设置补标签时尤其常见）：不发注定被拒的请求。
          if (tags.length === 0) {
            setError("每条便利贴至少要有一个标签：在「标签」行添加后保存");
            return;
          }
          setBusy(true);
          setError("");
          try {
            unwrap(await rpc.saveNote({
              scope, sessionId, id: settingsNote.id,
              loadMode: draftMode,
              tags,
              // 置顶中不传 priority（宿主锁定该字段）；未置顶时按输入提交。
              priority: settingsNote.pinned ? undefined : (priorityText === "" ? "" : priorityText)
            }));
            setSettingsOpen(false);
            await load(scope, true);
          } catch (err) {
            setError(err && err.message ? err.message : String(err));
          } finally {
            setBusy(false);
          }
        };

        const normalizedQuery = query.trim().toLowerCase();
        const visibleNotes = normalizedQuery
          ? notes.filter((note) => (note.title + " " + (note.body || "")).toLowerCase().includes(normalizedQuery))
          : notes;
        const headerState = busy ? "同步中…" : (current ? current.notes.length + " 条" : "");

        return React.createElement("div", {
          className: "ksn-root",
          onClick: () => { if (contextMenu) setContextMenu(null); }
        },
          React.createElement("div", { className: "ksn-header" },
            React.createElement("span", { className: "ksn-header-icon" }, React.createElement(PinGlyph, { size: 17 })),
            React.createElement("span", { className: "ksn-header-title" }, "便利贴"),
            React.createElement("span", { className: "ksn-header-subtitle" }, current ? current.dir : ""),
            React.createElement("span", { className: "ksn-header-state" }, headerState)
          ),
          React.createElement("div", { className: "ksn-side" },
            React.createElement("div", { className: "ksn-scope-tabs" },
              Object.keys(SCOPE_LABELS).map((key) => React.createElement("button", {
                type: "button",
                className: "ksn-scope-button",
                "data-active": key === scope,
                onClick: () => selectScope(key),
                key
              }, SCOPE_LABELS[key]))
            ),
            React.createElement("div", { className: "ksn-scope-toolbar" },
              React.createElement("button", {
                type: "button",
                className: "ksn-tool-button",
                "data-active": searchOpen,
                title: searchOpen ? "关闭搜索" : "搜索便利贴",
                "aria-label": searchOpen ? "关闭搜索" : "搜索便利贴",
                onClick: () => { setSearchOpen((open) => !open); if (searchOpen) setQuery(""); }
              }, React.createElement(SearchGlyph, { size: 16 })),
              React.createElement("button", {
                type: "button",
                className: "ksn-tool-button",
                title: "新建便利贴",
                "aria-label": "新建便利贴",
                disabled: busy || !writable,
                onClick: openCreateModal
              }, React.createElement(PlusGlyph, { size: 16 })),
              React.createElement("button", {
                type: "button",
                className: "ksn-tool-button",
                "data-active": settingsOpen,
                title: "当前便利贴设置",
                "aria-label": "当前便利贴设置",
                disabled: busy || !selected || !writable,
                onClick: () => openSettings()
              }, React.createElement(GearGlyph, { size: 16 })),
              React.createElement("button", {
                type: "button",
                className: "ksn-tool-button",
                style: { marginLeft: "auto" },
                "data-active": traceOpen,
                title: "查看本轮记录（会话日志，只读）",
                "aria-label": "查看本轮记录（会话日志，只读）",
                onClick: openTrace
              }, React.createElement(LedgerGlyph, { size: 16 })),
              React.createElement("button", {
                type: "button",
                className: "ksn-tool-button",
                "data-active": statsOpen,
                title: "查看本会话注入用量（只读）",
                "aria-label": "查看本会话注入用量（只读）",
                onClick: openStats
              }, React.createElement(GaugeGlyph, { size: 16 }))
            ),
            searchOpen ? React.createElement("div", { className: "ksn-search-row" },
              React.createElement("input", {
                className: "ksn-search-input",
                value: query,
                onChange: (event) => setQuery(event.target.value),
                placeholder: "搜索当前作用域的便利贴…",
                autoFocus: true
              })
            ) : null,
            error ? React.createElement("div", { className: "ksn-error" }, error) : null,
            React.createElement("div", { className: "ksn-list" },
              busy && !current
                ? React.createElement("div", { className: "ksn-empty" }, "读取中…")
                : visibleNotes.length === 0
                  ? React.createElement("div", { className: "ksn-empty" }, normalizedQuery ? "没有匹配的便利贴" : "当前作用域还没有便利贴")
                  : visibleNotes.map((note) => React.createElement(NoteItem, {
                      note,
                      selectedId: selected ? selected.id : null,
                      onSelect: selectNote,
                      onContextMenu: (event, id) => {
                        setSelectedByScope((prev) => Object.assign({}, prev, { [scope]: id }));
                        setContextMenu({ x: event.clientX, y: event.clientY, noteId: id, confirm: false });
                      },
                      key: note.id
                    }))
            ),
            contextMenu ? React.createElement("div", {
              className: "ksn-context-menu",
              style: { left: contextMenu.x + "px", top: contextMenu.y + "px" },
              onClick: (event) => event.stopPropagation(),
              onContextMenu: (event) => event.preventDefault()
            },
              contextMenu.confirm
                ? React.createElement(React.Fragment, null,
                    React.createElement("div", { className: "ksn-menu-note" }, "确认删除这条便利贴？"),
                    React.createElement("button", { type: "button", onClick: () => deleteNote(contextMenu.noteId), disabled: busy || !writable || Boolean(notes.find((n) => n.id === contextMenu.noteId)?.readOnly) }, "删除"),
                    React.createElement("button", { type: "button", onClick: () => setContextMenu(null) }, "取消")
                  )
                : React.createElement(React.Fragment, null,
                    React.createElement("button", { type: "button", onClick: openCreateModal, disabled: busy || !writable }, "添加"),
                    React.createElement("button", {
                      type: "button",
                      disabled: busy || !writable,
                      onClick: () => {
                        setContextMenu(null);
                        const target = notes.find((note) => note.id === contextMenu.noteId);
                        if (!target) return;
                        togglePin(contextMenu.noteId, !target.pinned);
                      }
                    }, notes.find((note) => note.id === contextMenu.noteId)?.pinned ? "取消置顶" : "置顶"),
                    React.createElement("button", {
                      type: "button",
                      disabled: busy || !writable,
                      onClick: () => {
                        setContextMenu(null);
                        const target = notes.find((note) => note.id === contextMenu.noteId);
                        if (!target) return;
                        toggleReadOnly(contextMenu.noteId, !target.readOnly);
                      }
                    }, notes.find((note) => note.id === contextMenu.noteId)?.readOnly ? "取消只读" : "设置为只读"),
                    React.createElement("button", { type: "button", className: "danger", disabled: busy || !writable || Boolean(notes.find((n) => n.id === contextMenu.noteId)?.readOnly), onClick: () => setContextMenu(Object.assign({}, contextMenu, { confirm: true })) }, "删除"),
                    React.createElement("button", { type: "button", disabled: busy || !writable, onClick: () => openSettings(contextMenu.noteId) }, "设置")
                  )
            ) : null
          ),
          React.createElement("div", { className: "ksn-content" }, React.createElement(NoteBody, {
            note: selected,
            busy,
            writable,
            editing,
            draftTitle,
            draftBody,
            draftTags: parseTagDraft(draftTags),
            availableTags: registeredTags.filter((tag) => parseTagDraft(draftTags).indexOf(tag) < 0),
            onAddTag: addDraftTag,
            onRemoveTag: removeDraftTag,
            onDraftTitle: setDraftTitle,
            onDraftBody: setDraftBody,
            onEdit: startEdit,
            onSave: saveEdit,
            onCancel: stopEditing,
            onImageClick: setLightbox
          })),
          statsOpen ? React.createElement(InjectionStatsModal, {
            stats: statsSessionRef.current === sessionId ? stats : null,
            error: statsError,
            loading: statsLoading,
            previousStats: lastStatsSnapshot && lastStatsSnapshot.sessionId === sessionId ? lastStatsSnapshot : null,
            onRefresh: () => setRefreshNonce((n) => n + 1),
            onClose: () => {
              statsSessionRef.current = null;
              lastStatsSessionRef.current = null;
              setStats(null);
              setStatsError("");
              setStatsLoading(false);
              setLastStatsSnapshot(null);
              setStatsOpen(false);
            }
          }) : null,
          traceOpen ? React.createElement(TurnRecordModal, {
            record: turnRecord,
            loading: turnLoading,
            error: turnError,
            onRefresh: () => setRefreshNonce((n) => n + 1),
            onClose: () => {
              setTurnRecord(null);
              setTurnError("");
              setTurnLoading(false);
              setTraceOpen(false);
            }
          }) : null,
          lightbox ? React.createElement("div", {
            className: "ksn-mask",
            onClick: () => setLightbox(null),
            onContextMenu: (event) => event.preventDefault()
          },
            React.createElement("div", { className: "ksn-lightbox" },
              React.createElement("img", { className: "ksn-lightbox-img", src: lightbox.src, alt: lightbox.alt }),
              lightbox.alt ? React.createElement("div", { className: "ksn-lightbox-cap" }, lightbox.alt) : null,
              React.createElement("div", { className: "ksn-lightbox-cap" }, "点击任意位置关闭")
            )
          ) : null,
          settingsOpen && settingsNote ? React.createElement(SettingsModal, {
            note: settingsNote,
            // 预览要拼出「模型看到的那一行」，而定位参数里的 scope 就是当前标签页的作用域。
            scope,
            dir: current ? current.dir : "",
            busy,
            writable,
            error,
            modeChoices: (current && current.allowedLoadModes) || MODE_ORDER,
            allowOverrides: current ? current.allowNoteOverrides !== false : true,
            draftMode,
            draftTags: parseTagDraft(draftTags),
            availableTags: registeredTags.filter((tag) => parseTagDraft(draftTags).indexOf(tag) < 0),
            // 冲突预警的判据：宿主当前配置的规则标签集合（getConfig.ruleTags）。
            ruleTagNames,
            onAddTag: addDraftTag,
            onRemoveTag: removeDraftTag,
            draftPriority,
            onDraftMode: setDraftMode,
            onDraftTags: setDraftTags,
            onDraftPriority: setDraftPriority,
            onSave: saveSettings,
            onClose: () => { setSettingsOpen(false); setError(""); }
          }) : null,
          createTagsOpen ? React.createElement(CreateTagsModal, {
            busy,
            error: createTagError,
            loading: createTagsLoading,
            draftTags: parseTagDraft(createTagDraft),
            availableTags: registeredTags.filter((tag) => parseTagDraft(createTagDraft).indexOf(tag) < 0),
            onAddTag: addCreateTag,
            onRemoveTag: removeCreateTag,
            onConfirm: createNote,
            onClose: () => { setCreateTagsOpen(false); setCreateTagError(""); }
          }) : null
        );
      }

      function StickyNotesTitle() {
        return React.createElement("span", null, React.createElement(PinGlyph, { size: 14 }), " 便利贴");
      }

      const disposeType = ctx.sidebarRightTabs.register({
        id: TYPE_ID,
        kind: KIND,
        priority: "extension",
        title: () => "便利贴",
        guide: [{
          order: 20,
          title: () => "便利贴",
          description: () => "查看全局、局部和私有便利贴",
          icon: PinGlyph
        }]
      });
      ctx.effect(() => disposeType, "sticky-notes: tab type");

      slots.inject("sidebar.right.pane.tab", () => slots.register({
        name: "sidebar.right.pane.tab",
        key: TYPE_ID
      }, StickyNotesTab));

      slots.inject("sidebar.right.pane.tab.title", () => slots.register({
        name: "sidebar.right.pane.tab.title",
        key: TYPE_ID
      }, StickyNotesTitle));

      // ── 设置页：便利贴配置（V1.08 起）────────────────────────────────
      // 值暂存内存（不落盘）：本版只立 UI，写盘与读取随后端配置落地后再接。
      slots.inject("settings.section", () => slots.register({
        name: "settings.section",
        id: "sticky-notes",
        order: 60,
        label: function () { return "便利贴"; }
      }, function (sectionProps) {
        // settings.section owner props.close 是壳层提供的唯一离开入口（SettingsSectionOwnerProps）。
        return React.createElement(SettingsPage, {
          rpc: rpc,
          unwrap: unwrap,
          closeSettings: sectionProps && typeof sectionProps.close === "function" ? sectionProps.close : null,
          updater: stickyUpdater,
          updaterConfigured: STICKY_UPDATER_CONFIGURED,
          updaterVersion: STICKY_UPDATER_VERSION
        });
      }));

      return async function () {
        if (stickyUpdater && typeof stickyUpdater.dispose === "function") {
          try { stickyUpdater.dispose(); } catch (error) { /* 官方 mount 也会经 ctx.effect 清理 */ }
        }
        await disposeRemote();
      };
    }

    exports.inject = inject;
    exports.apply = apply;
    // Pure, side-effect-free surfaces for offline proof; not Remote methods.
    exports.buildTurnRecord = buildTurnRecord;
    exports.createLoadGate = createLoadGate;
    // 标题注入预览的纯函数面：tests/title-preview.mjs 拿它与宿主真算出的索引行逐字比对。
    exports.buildTitleIndexPreview = buildTitleIndexPreview;
