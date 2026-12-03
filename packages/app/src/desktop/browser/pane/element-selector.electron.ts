import type { BrowserElementAttachment } from "@/attachments/types";

export type BrowserElementSelection = Omit<BrowserElementAttachment, "formatted" | "comment"> & {
  attributes?: Record<string, string>;
};

export type ElementSelectorMode = "annotate" | "screenshot";

export type ElementSelectorOutcome =
  | { type: "selected"; mode: ElementSelectorMode; selection: BrowserElementSelection }
  | { type: "cancelled" }
  | { type: "failed"; reason: "loading" | "timeout" | "unavailable" };

export type ElementSelectorStartResult = "started" | "loading" | "unavailable";

interface ElementSelectorWebview extends HTMLElement {
  isLoading?: () => boolean;
  executeJavaScript?: (code: string) => Promise<unknown>;
}

interface ElementSelectorSession {
  mode: ElementSelectorMode;
  token: string;
  webview: ElementSelectorWebview;
  onFinish: (outcome: ElementSelectorOutcome) => void;
  stopPolling?: () => void;
  timeoutId?: number;
}

export interface ElementSelectorController {
  start(input: {
    webview: ElementSelectorWebview;
    mode: ElementSelectorMode;
    onFinish: (outcome: ElementSelectorOutcome) => void;
  }): ElementSelectorStartResult;
  cancel(): void;
  stopForWebview(webview: ElementSelectorWebview): void;
}

const SELECTOR_TIMEOUT_MS = 30_000;

function executeWebviewJavaScript(webview: ElementSelectorWebview, code: string): Promise<unknown> {
  if (!webview.isConnected) {
    return Promise.resolve(null);
  }
  try {
    return webview.executeJavaScript?.(code) ?? Promise.resolve(null);
  } catch (error) {
    return Promise.reject(error);
  }
}

function ignoreWebviewJavaScriptError() {}

function destroyWebviewSelector(webview: ElementSelectorWebview, sessionToken: string): void {
  const token = JSON.stringify(sessionToken);
  void executeWebviewJavaScript(
    webview,
    `if (window.__openkalsSelector?.sessionToken === ${token}) window.__openkalsSelector.destroy();`,
  ).catch(ignoreWebviewJavaScriptError);
}

function clearWebviewSelector(webview: ElementSelectorWebview, sessionToken: string): void {
  const token = JSON.stringify(sessionToken);
  void executeWebviewJavaScript(
    webview,
    `if (window.__openkalsSelector?.sessionToken === ${token}) window.__openkalsSelector.destroy(); if (window.__openkalsSelectorResult?.__openkalsSessionToken === ${token}) window.__openkalsSelectorResult = null;`,
  ).catch(ignoreWebviewJavaScriptError);
}

function readSelectorInstallation(
  value: unknown,
  sessionToken: string,
): "installed" | "loading" | "unavailable" {
  if (value === null || typeof value !== "object") {
    return "unavailable";
  }
  if (Reflect.get(value, "sessionToken") !== sessionToken) {
    return "unavailable";
  }
  if (Reflect.get(value, "installed") === true) {
    return "installed";
  }
  return Reflect.get(value, "reason") === "document-loading" ? "loading" : "unavailable";
}

function stopSessionTimers(session: ElementSelectorSession): void {
  session.stopPolling?.();
  session.stopPolling = undefined;
  if (session.timeoutId !== undefined) {
    window.clearTimeout(session.timeoutId);
    session.timeoutId = undefined;
  }
}

function startSelectorResultPolling(input: {
  webview: ElementSelectorWebview;
  sessionToken: string;
  onResult: (selection: BrowserElementSelection | null) => void;
}): () => void {
  const { webview, sessionToken, onResult } = input;
  const token = JSON.stringify(sessionToken);
  let stopped = false;
  let timerId: number | undefined;

  const schedule = () => {
    if (!stopped) {
      timerId = window.setTimeout(poll, 200);
    }
  };
  const poll = () => {
    void (async () => {
      try {
        const raw = await executeWebviewJavaScript(
          webview,
          `JSON.stringify(window.__openkalsSelectorResult?.__openkalsSessionToken === ${token} ? window.__openkalsSelectorResult : null)`,
        );
        const result = typeof raw === "string" ? JSON.parse(raw) : null;
        if (!result) {
          schedule();
          return;
        }
        stopped = true;
        await executeWebviewJavaScript(
          webview,
          `if (window.__openkalsSelectorResult?.__openkalsSessionToken === ${token}) window.__openkalsSelectorResult = null;`,
        ).catch(ignoreWebviewJavaScriptError);
        const cancelled = result.__cancelled === true;
        delete result.__cancelled;
        delete result.__openkalsSessionToken;
        onResult(cancelled ? null : (result as BrowserElementSelection));
      } catch {
        schedule();
      }
    })();
  };

  schedule();
  return () => {
    stopped = true;
    if (timerId !== undefined) {
      window.clearTimeout(timerId);
    }
  };
}

function buildElementSelectorScript(sessionToken: string): string {
  const token = JSON.stringify(sessionToken);
  return `
    (function() {
      var sessionToken = ${token};
      if (document.readyState === 'loading' || !document.head || !document.documentElement) {
        return { installed: false, reason: 'document-loading', sessionToken: sessionToken };
      }
      if (window.__openkalsSelector) { window.__openkalsSelector.destroy(); }
      window.__openkalsSelectorResult = null;
      var style = document.createElement('style');
      style.textContent = [
        '.__openkals-select-mode .__openkals-hover-rect { position: fixed; z-index: 2147483646; pointer-events: none !important; box-sizing: border-box; border: 2px solid #FAFDF7; outline: 2px solid #14120D; }',
        '.__openkals-select-mode, .__openkals-select-mode * { cursor: crosshair !important; pointer-events: auto !important; user-select: none !important; }',
        '.__openkals-select-mode *, .__openkals-select-mode *::before, .__openkals-select-mode *::after { animation: none !important; transition: none !important; }',
        '.__openkals-select-mode iframe, .__openkals-select-mode video, .__openkals-select-mode audio { pointer-events: none !important; }',
        '.__openkals-select-mode .__openkals-hover-label * { pointer-events: none !important; }',
        '.__openkals-select-mode .__openkals-hover-label { position: fixed; z-index: 2147483647; pointer-events: none !important; max-width: 360px; padding: 4px 8px; border: 1px solid #FAFDF7; border-radius: 0; background: #14120D; color: #FAFDF7; font: 500 11px/1.45 ui-monospace,SFMono-Regular,Menlo,monospace; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }',
        '.__openkals-hover-label .__openkals-tag, .__openkals-hover-label .__openkals-id, .__openkals-hover-label .__openkals-cls, .__openkals-hover-label .__openkals-comp { color: #FAFDF7; }',
        '.__openkals-hover-label .__openkals-dim { color: #D2CDBD; margin-left: 6px; }',
        '.__openkals-hover-label .__openkals-comp { margin-left: 6px; }',
      ].join('\\n');
      document.head.appendChild(style);
      document.documentElement.classList.add('__openkals-select-mode');
      var hoverRect = document.createElement('div');
      hoverRect.className = '__openkals-hover-rect';
      hoverRect.style.display = 'none';
      document.documentElement.appendChild(hoverRect);
      var hoverLabel = document.createElement('div');
      hoverLabel.className = '__openkals-hover-label';
      hoverLabel.style.display = 'none';
      document.documentElement.appendChild(hoverLabel);
      var last = null;
      var lastPointerY = 0;
      function escapeHtml(value) {
        return String(value).replace(/[&<>"]/g, function(ch) {
          return ch === '&' ? '&amp;' : ch === '<' ? '&lt;' : ch === '>' ? '&gt;' : '&quot;';
        });
      }
      function describeElement(el) {
        var tag = el.tagName ? el.tagName.toLowerCase() : 'node';
        var parts = ['<span class="__openkals-tag">' + escapeHtml(tag) + '</span>'];
        if (el.id) {
          parts.push('<span class="__openkals-id">#' + escapeHtml(el.id) + '</span>');
        }
        if (el.classList && el.classList.length) {
          var cls = Array.prototype.slice.call(el.classList, 0, 2)
            .filter(function(c) { return c.indexOf('__openkals') !== 0; })
            .map(function(c) { return '.' + escapeHtml(c); })
            .join('');
          if (cls) parts.push('<span class="__openkals-cls">' + cls + '</span>');
        }
        var comp = getReactSource(el);
        if (comp && comp.componentName) {
          parts.push('<span class="__openkals-comp">&lt;' + escapeHtml(comp.componentName) + '&gt;</span>');
        }
        var rect = el.getBoundingClientRect();
        parts.push('<span class="__openkals-dim">' + Math.round(rect.width) + '×' + Math.round(rect.height) + '</span>');
        return { html: parts.join(''), rect: rect };
      }
      function positionLabel(rect, e) {
        var lw = hoverLabel.offsetWidth || 0;
        var lh = hoverLabel.offsetHeight || 0;
        var top = rect.top - lh - 6;
        if (top < 4) top = rect.bottom + 6;
        if (top + lh > window.innerHeight - 4) top = Math.max(4, e.clientY - lh - 6);
        var left = rect.left;
        if (left + lw > window.innerWidth - 4) left = Math.max(4, window.innerWidth - lw - 4);
        if (left < 4) left = 4;
        hoverLabel.style.top = Math.round(top) + 'px';
        hoverLabel.style.left = Math.round(left) + 'px';
      }
      function onMove(e) {
        e.preventDefault();
        e.stopPropagation();
        var el = e.target;
        last = el;
        lastPointerY = e.clientY;
        positionHover();
      }
      function positionHover() {
        if (!last || !last.isConnected) {
          hoverRect.style.display = 'none';
          hoverLabel.style.display = 'none';
          return;
        }
        try {
          var info = describeElement(last);
          hoverRect.style.left = info.rect.left + 'px';
          hoverRect.style.top = info.rect.top + 'px';
          hoverRect.style.width = info.rect.width + 'px';
          hoverRect.style.height = info.rect.height + 'px';
          hoverRect.style.display = 'block';
          hoverLabel.innerHTML = info.html;
          hoverLabel.style.display = 'block';
          positionLabel(info.rect, { clientY: lastPointerY });
        } catch (err) {
          hoverRect.style.display = 'none';
          hoverLabel.style.display = 'none';
        }
      }
      function buildSelector(el) {
        if (el.id) return '#' + el.id;
        var path = [];
        while (el && el.nodeType === 1) {
          var seg = el.tagName.toLowerCase();
          if (el.id) { path.unshift('#' + el.id); break; }
          var sib = el, nth = 1;
          while (sib = sib.previousElementSibling) { if (sib.tagName === el.tagName) nth++; }
          if (nth > 1) seg += ':nth-of-type(' + nth + ')';
          path.unshift(seg);
          el = el.parentElement;
        }
        return path.join(' > ');
      }
      function getReactSource(el) {
        var keys = Object.keys(el);
        for (var i = 0; i < keys.length; i++) {
          if (keys[i].startsWith('__reactFiber$') || keys[i].startsWith('__reactInternalInstance$')) {
            var fiber = el[keys[i]];
            while (fiber) {
              if (fiber._debugSource) {
                return {
                  fileName: fiber._debugSource.fileName || null,
                  lineNumber: fiber._debugSource.lineNumber || null,
                  columnNumber: fiber._debugSource.columnNumber || null,
                  componentName: (fiber.type && (typeof fiber.type === 'string' ? fiber.type : fiber.type.displayName || fiber.type.name)) || null
                };
              }
              if (fiber._debugOwner) { fiber = fiber._debugOwner; }
              else if (fiber.return) { fiber = fiber.return; }
              else break;
            }
          }
        }
        return null;
      }
      function getParentChain(el, depth) {
        var chain = [];
        var cur = el.parentElement;
        for (var i = 0; i < (depth || 5) && cur; i++) {
          var desc = cur.tagName.toLowerCase();
          if (cur.id) desc += '#' + cur.id;
          if (cur.className && typeof cur.className === 'string') { var cls = cur.className.trim().replace(/  +/g, ' ').split(' ').slice(0,2).join('.'); if (cls) desc += '.' + cls; }
          chain.push(desc);
          cur = cur.parentElement;
        }
        return chain;
      }
      function getChildSummary(el, max) {
        var kids = [];
        for (var i = 0; i < Math.min(el.children.length, max || 8); i++) {
          var c = el.children[i];
          var desc = c.tagName.toLowerCase();
          if (c.id) desc += '#' + c.id;
          kids.push(desc);
        }
        if (el.children.length > (max || 8)) kids.push('...(' + el.children.length + ' total)');
        return kids;
      }
      function getRelevantStyles(el) {
        var cs = window.getComputedStyle(el);
        var pick = ['display','position','width','height','color','background-color','font-size','font-family','padding','margin','border','flex','grid-template-columns','gap','overflow','opacity','z-index'];
        var out = {};
        pick.forEach(function(p) {
          var v = cs.getPropertyValue(p);
          if (v && v !== 'none' && v !== 'normal' && v !== 'auto' && v !== '0px' && v !== 'rgba(0, 0, 0, 0)') out[p] = v;
        });
        return out;
      }
      function onClick(e) {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        var el = e.target;
        hoverRect.style.display = 'none';
        hoverLabel.style.display = 'none';
        var attrs = {};
        for (var i = 0; i < el.attributes.length; i++) {
          attrs[el.attributes[i].name] = el.attributes[i].value;
        }
        var rect = el.getBoundingClientRect();
        var result = {
          tag: el.tagName.toLowerCase(),
          text: (el.innerText || '').substring(0, 500),
          selector: buildSelector(el),
          attributes: attrs,
          url: location.href,
          outerHTML: el.outerHTML.substring(0, 2000),
          computedStyles: getRelevantStyles(el),
          __openkalsSessionToken: sessionToken,
          boundingRect: { x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.width), height: Math.round(rect.height) },
          reactSource: getReactSource(el),
          parentChain: getParentChain(el, 5),
          children: getChildSummary(el, 8)
        };
        destroy();
        window.__openkalsSelectorResult = result;
      }
      function onKey(e) {
        if (e.key === 'Escape') {
          destroy();
          window.__openkalsSelectorResult = { __cancelled: true, __openkalsSessionToken: sessionToken };
        }
      }
      function blockEvent(e) {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
      }
      function destroy() {
        document.removeEventListener('mousemove', onMove, true);
        document.removeEventListener('scroll', positionHover, true);
        window.removeEventListener('resize', positionHover);
        document.removeEventListener('click', onClick, true);
        document.removeEventListener('keydown', onKey, true);
        document.removeEventListener('mousedown', blockEvent, true);
        document.removeEventListener('mouseup', blockEvent, true);
        document.removeEventListener('pointerdown', blockEvent, true);
        document.removeEventListener('pointerup', blockEvent, true);
        document.removeEventListener('touchstart', blockEvent, true);
        document.removeEventListener('touchend', blockEvent, true);
        document.removeEventListener('focus', blockEvent, true);
        document.removeEventListener('submit', blockEvent, true);
        document.documentElement.classList.remove('__openkals-select-mode');
        if (hoverRect.parentNode) hoverRect.parentNode.removeChild(hoverRect);
        if (hoverLabel.parentNode) hoverLabel.parentNode.removeChild(hoverLabel);
        style.remove();
        window.__openkalsSelector = null;
      }
      document.addEventListener('mousemove', onMove, true);
      document.addEventListener('scroll', positionHover, true);
      window.addEventListener('resize', positionHover);
      document.addEventListener('click', onClick, true);
      document.addEventListener('keydown', onKey, true);
      document.addEventListener('mousedown', blockEvent, true);
      document.addEventListener('mouseup', blockEvent, true);
      document.addEventListener('pointerdown', blockEvent, true);
      document.addEventListener('pointerup', blockEvent, true);
      document.addEventListener('touchstart', blockEvent, true);
      document.addEventListener('touchend', blockEvent, true);
      document.addEventListener('focus', blockEvent, true);
      document.addEventListener('submit', blockEvent, true);
      window.__openkalsSelector = { destroy: destroy, sessionToken: sessionToken };
      return { installed: true, sessionToken: sessionToken };
    })()
  `;
}

export function createElementSelectorController(): ElementSelectorController {
  let currentSession: ElementSelectorSession | null = null;
  let sessionCounter = 0;

  const finish = (
    session: ElementSelectorSession,
    outcome: ElementSelectorOutcome,
    guestCleanup: "clear" | "destroy" | null,
  ): boolean => {
    stopSessionTimers(session);
    if (currentSession !== session) {
      return false;
    }
    currentSession = null;
    if (guestCleanup === "clear") {
      clearWebviewSelector(session.webview, session.token);
    } else if (guestCleanup === "destroy") {
      destroyWebviewSelector(session.webview, session.token);
    }
    session.onFinish(outcome);
    return true;
  };

  return {
    start({ webview, mode, onFinish }) {
      if (!webview.isConnected) {
        return "unavailable";
      }
      if (webview.isLoading?.()) {
        return "loading";
      }

      if (currentSession) {
        finish(currentSession, { type: "cancelled" }, "clear");
      }

      sessionCounter += 1;
      const session: ElementSelectorSession = {
        mode,
        token: `${sessionCounter}:${crypto.randomUUID()}`,
        webview,
        onFinish,
      };
      currentSession = session;
      session.timeoutId = window.setTimeout(() => {
        finish(session, { type: "failed", reason: "timeout" }, "destroy");
      }, SELECTOR_TIMEOUT_MS);

      void executeWebviewJavaScript(webview, buildElementSelectorScript(session.token))
        .then((installation) => {
          const installationState = readSelectorInstallation(installation, session.token);
          if (currentSession !== session) {
            if (installationState === "installed") {
              destroyWebviewSelector(webview, session.token);
            }
            return undefined;
          }
          if (installationState !== "installed") {
            finish(session, { type: "failed", reason: installationState }, null);
            return undefined;
          }
          session.stopPolling = startSelectorResultPolling({
            webview,
            sessionToken: session.token,
            onResult: (selection) => {
              finish(
                session,
                selection
                  ? { type: "selected", mode: session.mode, selection }
                  : { type: "cancelled" },
                null,
              );
            },
          });
          return undefined;
        })
        .catch(() => {
          finish(session, { type: "failed", reason: "unavailable" }, "destroy");
          return undefined;
        });

      return "started";
    },
    cancel() {
      if (currentSession) {
        finish(currentSession, { type: "cancelled" }, "clear");
      }
    },
    stopForWebview(webview) {
      if (currentSession?.webview === webview) {
        finish(currentSession, { type: "cancelled" }, "destroy");
      }
    },
  };
}
