/*
 * Page Text Replacer — content script.
 *
 * Two rule modes:
 *
 * 1. DISPLAY mode (mode "text", the default) — masks what is SHOWN, never what the page USES.
 *    - Visible text, the tab title and <option> labels are changed in place.
 *    - Input / textarea values are masked on screen with a click-through overlay drawn
 *      over the field. The field's real value is never changed, so typing, search,
 *      filtering and forms always work with the real data.
 *    - Link URLs (href) show the replacement on hover, but the real URL is restored
 *      during click, middle-click, keyboard activation, right-click and drag, so links
 *      always go to the real destination.
 *    - Tooltips (title), placeholders and alt text are masked.
 *
 * 2. HTML mode (mode "html") — really edits the page: attributes such as href are
 *    changed for good (links go to the new URL) and the replacement may contain tags.
 *
 * In both modes nothing is ever done to <script>, <style> or inline handlers (onclick...),
 * and existing elements are kept, so event listeners and frameworks keep working.
 */
(function () {
  'use strict';
  if (window.__ptrLoaded) return;
  window.__ptrLoaded = true;

  const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEXTAREA', 'TEMPLATE', 'INPUT', 'SELECT']);
  const ATTR_SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'TEMPLATE']);
  const DISPLAY_ATTRS = ['title', 'placeholder', 'alt'];
  const FIELD_SELECTOR = [
    'input:not([type])', 'input[type="text"]', 'input[type="search"]', 'input[type="email"]',
    'input[type="url"]', 'input[type="tel"]', 'input[type="button"]', 'input[type="submit"]',
    'input[type="reset"]', 'textarea'
  ].join(',');
  const MAX_STRUCTURAL_PASSES = 10;
  const HOLD_CLICK_MS = 300;
  const HOLD_MENU_MS = 15000;

  // Rules
  let textRules = [];
  let attrRules = [];
  let fieldRules = [];
  let htmlRules = [];
  let reverseRules = []; // two-way rules: typed replacement text -> original, in the real field value

  // State
  let seenText = new WeakMap();      // text node -> value after last display pass
  let attrMask = new WeakMap();      // element -> Map(attr -> { real, masked, hold })
  let structuralPasses = 0;
  let total = 0;
  let observer = null;
  let pendingNodes = new Set();
  let pendingAttrEls = new Set();
  let flushTimer = null;

  // ================================================================ setup

  async function loadRules() {
    const [rules, settings] = await Promise.all([PTR.getRules(), PTR.getSettings()]);
    const pausedHere = (settings.disabledSites || []).includes(location.hostname);
    const active = settings.enabled === false || pausedHere
      ? []
      : rules.filter((r) => r.enabled !== false && r.find && PTR.urlMatches(r.urlPattern, location.href));

    const compile = (r) => ({
      rule: r,
      re: PTR.buildRegex(r),
      repl: PTR.buildReplacer(r),
      spansMarkup: /[<>]/.test(r.find),
      seenText: new WeakMap(),
      seenAttr: new WeakMap()
    });
    textRules = active.filter((r) => r.mode !== 'html').map(compile).filter((c) => c.re);
    attrRules = textRules.filter((c) => c.rule.maskAttrs !== false);
    fieldRules = textRules.filter((c) => c.rule.maskFields !== false);
    htmlRules = active.filter((r) => r.mode === 'html').map(compile).filter((c) => c.re);

    // Two-way: what the user types as the replacement is converted back to the original,
    // so the page (and any backend such as a chatbot) receives the real value.
    reverseRules = active
      .filter((r) => r.mode !== 'html' && r.twoWay && !r.isRegex && r.replace)
      .map((r) => compile({
        find: r.replace,
        replace: r.find,
        isRegex: false,
        caseSensitive: !!r.caseSensitive,
        wholeWord: !!r.wholeWord
      }))
      .filter((c) => c.re);
  }

  function hasRules() {
    return textRules.length > 0 || htmlRules.length > 0;
  }

  // ================================================================ helpers

  function replaceOne(str, c) {
    c.re.lastIndex = 0;
    const m = str.match(c.re);
    if (!m) return null;
    return { out: str.replace(c.re, c.repl), count: m.length };
  }

  function replaceAll(str, list) {
    let out = str;
    let count = 0;
    for (const c of list) {
      const r = replaceOne(out, c);
      if (r) { out = r.out; count += r.count; }
    }
    return count && out !== str ? { out, count } : null;
  }

  function isSkippable(el) {
    return !el || SKIP_TAGS.has(el.tagName) || el.isContentEditable;
  }

  function escapeHtml(s) {
    return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/ /g, '&nbsp;');
  }

  function collectTextNodes(root) {
    if (root.nodeType === Node.TEXT_NODE) return [root];
    if (root.nodeType !== Node.ELEMENT_NODE && root.nodeType !== Node.DOCUMENT_NODE) return [];
    if (root.nodeType === Node.ELEMENT_NODE && isSkippable(root)) return [];
    const out = [];
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode: (n) => (isSkippable(n.parentElement) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT)
    });
    let n;
    while ((n = walker.nextNode())) out.push(n);
    return out;
  }

  function elementsIn(root) {
    if (root.nodeType !== Node.ELEMENT_NODE) return [];
    const list = [root];
    root.querySelectorAll('*').forEach((e) => list.push(e));
    return list;
  }

  // ================================================================ DISPLAY: text

  function displayText(node) {
    const value = node.nodeValue;
    if (!value || !value.trim() || seenText.get(node) === value) return;
    const parent = node.parentElement;
    if (isSkippable(parent)) return;
    const r = replaceAll(value, textRules);
    if (r) {
      // An <option> without a value attribute submits its label; pin the real value first.
      if (parent.tagName === 'OPTION' && !parent.hasAttribute('value')) {
        parent.setAttribute('value', parent.value);
      }
      node.nodeValue = r.out; // same node: frameworks and listeners are unaffected
      total += r.count;
    }
    seenText.set(node, r ? r.out : value);
  }

  function replaceTitle() {
    if (!textRules.length || !document.title) return;
    const r = replaceAll(document.title, textRules);
    if (r) { document.title = r.out; total += r.count; }
  }

  // ================================================================ DISPLAY: attributes

  function getMask(el, name) {
    const m = attrMask.get(el);
    return m ? m.get(name) : undefined;
  }

  function setMask(el, name, entry) {
    let m = attrMask.get(el);
    if (!m) { m = new Map(); attrMask.set(el, m); }
    m.set(name, entry);
  }

  function displayAttrs(el) {
    if (!attrRules.length || ATTR_SKIP_TAGS.has(el.tagName)) return;
    const names = DISPLAY_ATTRS.slice();
    if ((el.tagName === 'A' || el.tagName === 'AREA') && el.hasAttribute('href')) names.push('href');
    for (const name of names) {
      if (!el.hasAttribute(name)) continue;
      const cur = el.getAttribute(name);
      const entry = getMask(el, name);
      if (entry) {
        if (cur === entry.masked) continue;
        if (entry.hold && cur === entry.real) continue; // real value temporarily restored for a click
      }
      const r = replaceAll(cur, attrRules);
      if (r) {
        el.setAttribute(name, r.out);
        setMask(el, name, { real: cur, masked: r.out, hold: false });
        total += r.count;
      } else {
        setMask(el, name, { real: cur, masked: cur, hold: false });
      }
    }
  }

  /** Puts the real href back while the browser or page acts on the link. */
  function holdRealHref(el, ms) {
    const entry = getMask(el, 'href');
    if (!entry || entry.real === entry.masked) return;
    entry.hold = true;
    if (el.getAttribute('href') !== entry.real) {
      pauseObserver(() => el.setAttribute('href', entry.real));
    }
    clearTimeout(entry.timer);
    entry.timer = setTimeout(() => {
      entry.hold = false;
      if (el.isConnected && el.getAttribute('href') === entry.real) {
        pauseObserver(() => el.setAttribute('href', entry.masked));
      }
    }, ms);
  }

  function linkFromEvent(e) {
    const path = e.composedPath ? e.composedPath() : [e.target];
    for (const n of path) {
      if (n && (n.tagName === 'A' || n.tagName === 'AREA')) return n;
    }
    return null;
  }

  function onLinkEvent(e) {
    if (!attrRules.length) return;
    const a = linkFromEvent(e);
    if (!a) return;
    holdRealHref(a, e.type === 'contextmenu' ? HOLD_MENU_MS : HOLD_CLICK_MS);
  }

  // ================================================================ DISPLAY: form fields
  //
  // The input's value is NEVER changed. Frameworks such as React rewrite the value on
  // every render, and the app must keep using the real data. Instead, the input's own
  // text is made transparent and the replaced text is drawn on top of it, in the same
  // font and position, inside a click-through overlay. The caret stays visible.

  const MASK_ATTR = 'data-ptr-mask';
  let overlayHost = null;
  let overlayShadow = null;
  let maskStyleEl = null;
  let fieldState = new WeakMap(); // input -> { lastValue, masked, overlay, inner, origColor }
  let trackedFields = new Set();
  let fieldLoopRunning = false;
  let fieldScanTimer = null;

  function isFieldCandidate(el) {
    return !!(el && el.matches && el.matches(FIELD_SELECTOR) && !el.isContentEditable);
  }

  function ensureOverlayHost() {
    if (!maskStyleEl || !maskStyleEl.isConnected) {
      maskStyleEl = document.createElement('style');
      maskStyleEl.textContent =
        '[' + MASK_ATTR + ']{color:transparent!important;-webkit-text-fill-color:transparent!important;text-shadow:none!important}' +
        '[' + MASK_ATTR + ']::placeholder{color:transparent!important;-webkit-text-fill-color:transparent!important}';
      document.documentElement.appendChild(maskStyleEl);
    }
    if (!overlayHost || !overlayHost.isConnected) {
      overlayHost = document.createElement('ptr-overlay');
      overlayHost.setAttribute('style',
        'all:initial!important;position:fixed!important;inset:0!important;pointer-events:none!important;' +
        'z-index:2147483647!important;display:block!important;contain:strict!important;');
      overlayShadow = overlayHost.attachShadow({ mode: 'closed' });
      // Outside <body>, so the page's own framework never sees it.
      document.documentElement.appendChild(overlayHost);
    }
    return overlayShadow;
  }

  function createOverlay(el, st) {
    const shadow = ensureOverlayHost();
    const box = document.createElement('div');
    box.style.cssText = 'position:fixed;overflow:hidden;pointer-events:none;display:flex;box-sizing:border-box;margin:0;padding:0;border:0;background:transparent;';
    const inner = document.createElement('span');
    inner.style.cssText = 'display:block;flex:none;pointer-events:none;';
    box.appendChild(inner);
    shadow.appendChild(box);
    st.overlay = box;
    st.inner = inner;
  }

  function removeOverlay(el, st) {
    if (st.overlay) { st.overlay.remove(); st.overlay = null; st.inner = null; }
    if (el.hasAttribute(MASK_ATTR)) {
      el.removeAttribute(MASK_ATTR);
      el.style.removeProperty('caret-color');
    }
  }

  function isVisibleOnTop(el, rect) {
    if (rect.width < 2 || rect.height < 2) return false;
    const x = Math.min(Math.max(rect.left + Math.min(8, rect.width / 2), 0), innerWidth - 1);
    const y = Math.min(Math.max(rect.top + rect.height / 2, 0), innerHeight - 1);
    if (rect.bottom < 0 || rect.top > innerHeight || rect.right < 0 || rect.left > innerWidth) return false;
    const top = document.elementFromPoint(x, y); // ignores our click-through overlay
    return !!top && (top === el || el.contains(top) || (top.shadowRoot && top.contains(el)));
  }

  function px(v) { return parseFloat(v) || 0; }

  function positionOverlay(el, st) {
    const rect = el.getBoundingClientRect();
    if (!isVisibleOnTop(el, rect)) { st.overlay.style.display = 'none'; return; }
    const cs = getComputedStyle(el);
    const left = rect.left + px(cs.borderLeftWidth) + px(cs.paddingLeft);
    const top = rect.top + px(cs.borderTopWidth) + px(cs.paddingTop);
    const width = rect.width - px(cs.borderLeftWidth) - px(cs.borderRightWidth) - px(cs.paddingLeft) - px(cs.paddingRight);
    const height = rect.height - px(cs.borderTopWidth) - px(cs.borderBottomWidth) - px(cs.paddingTop) - px(cs.paddingBottom);
    const isArea = el.tagName === 'TEXTAREA';
    const align = cs.textAlign;
    const box = st.overlay;
    box.style.display = 'flex';
    box.style.left = left + 'px';
    box.style.top = top + 'px';
    box.style.width = Math.max(0, width) + 'px';
    box.style.height = Math.max(0, height) + 'px';
    box.style.alignItems = isArea ? 'flex-start' : 'center';
    box.style.justifyContent = (align === 'center') ? 'center' : (align === 'right' || align === 'end') ? 'flex-end' : 'flex-start';

    const inner = st.inner;
    inner.style.font = cs.font;
    inner.style.letterSpacing = cs.letterSpacing;
    inner.style.wordSpacing = cs.wordSpacing;
    inner.style.textTransform = cs.textTransform;
    inner.style.fontFeatureSettings = cs.fontFeatureSettings;
    inner.style.lineHeight = isArea ? cs.lineHeight : 'normal';
    inner.style.color = st.origColor;
    inner.style.whiteSpace = isArea ? 'pre-wrap' : 'pre';
    inner.style.width = isArea ? Math.max(0, width) + 'px' : 'auto';
    inner.style.wordBreak = isArea ? 'break-word' : 'normal';
    inner.style.transform = 'translate(' + (-el.scrollLeft) + 'px,' + (-el.scrollTop) + 'px)';
    if (inner.textContent !== st.masked) inner.textContent = st.masked;
  }

  function updateField(el) {
    let st = fieldState.get(el);
    if (!st) { st = { lastValue: null, masked: null, overlay: null, inner: null, origColor: '' }; fieldState.set(el, st); }
    const value = el.value;
    if (value !== st.lastValue) {
      st.lastValue = value;
      const r = value ? replaceAll(value, fieldRules) : null;
      if (r && !st.masked) total += r.count;
      st.masked = r ? r.out : null;
    }
    if (!st.masked) { removeOverlay(el, st); return; }

    if (!el.hasAttribute(MASK_ATTR)) {
      const cs = getComputedStyle(el);
      st.origColor = cs.webkitTextFillColor && cs.webkitTextFillColor !== 'rgba(0, 0, 0, 0)' ? cs.webkitTextFillColor : cs.color;
      el.style.setProperty('caret-color', cs.caretColor === 'auto' ? st.origColor : cs.caretColor, 'important');
      pauseObserver(() => el.setAttribute(MASK_ATTR, ''));
    }
    if (!st.overlay) createOverlay(el, st);
    positionOverlay(el, st);
  }

  function scanFields() {
    if (!fieldRules.length) return;
    document.querySelectorAll(FIELD_SELECTOR).forEach((el) => trackedFields.add(el));
  }

  /** Runs every frame, before paint, so the real value never flashes on screen. */
  function fieldLoop() {
    if (!fieldRules.length) { fieldLoopRunning = false; return; }
    for (const el of trackedFields) {
      if (!el.isConnected) {
        const st = fieldState.get(el);
        if (st) removeOverlay(el, st);
        trackedFields.delete(el);
        continue;
      }
      try { updateField(el); } catch (e) { /* never break the page */ }
    }
    requestAnimationFrame(fieldLoop);
  }

  function startFieldMasking() {
    scanFields();
    if (!fieldScanTimer) fieldScanTimer = setInterval(scanFields, 1000);
    if (!fieldLoopRunning) { fieldLoopRunning = true; requestAnimationFrame(fieldLoop); }
  }

  function stopFieldMasking() {
    clearInterval(fieldScanTimer);
    fieldScanTimer = null;
    for (const el of trackedFields) {
      const st = fieldState.get(el);
      if (st) removeOverlay(el, st);
    }
    trackedFields = new Set();
    fieldState = new WeakMap();
  }

  // ================================================================ HTML mode

  function htmlAttrs(el, c) {
    if (ATTR_SKIP_TAGS.has(el.tagName)) return;
    let seen = c.seenAttr.get(el);
    for (const attr of Array.from(el.attributes)) {
      const name = attr.name;
      if (/^on/i.test(name)) continue; // never alter inline JavaScript
      const value = attr.value;
      if (seen && seen.get(name) === value) continue;
      const r = replaceOne(value, c);
      let finalValue = value;
      if (r && r.out !== value) {
        try { el.setAttribute(name, r.out); finalValue = r.out; total += r.count; } catch (e) { /* ignore */ }
      }
      if (!seen) { seen = new Map(); c.seenAttr.set(el, seen); }
      seen.set(name, finalValue);
    }
  }

  function htmlText(node, c) {
    const value = node.nodeValue;
    if (!value || !value.trim() || c.seenText.get(node) === value) return;
    if (isSkippable(node.parentElement)) return;
    const r = replaceOne(escapeHtml(value), c);
    if (!r) { c.seenText.set(node, value); return; }

    let frag;
    try {
      const tpl = document.createElement('template');
      tpl.innerHTML = r.out;
      frag = tpl.content;
    } catch (e) { c.seenText.set(node, value); return; }

    const first = frag.firstChild;
    if (first && first.nodeType === Node.TEXT_NODE) { node.nodeValue = first.nodeValue; frag.removeChild(first); }
    else node.nodeValue = '';
    c.seenText.set(node, node.nodeValue);

    const w = document.createTreeWalker(frag, NodeFilter.SHOW_ALL);
    let n;
    while ((n = w.nextNode())) {
      if (n.nodeType === Node.TEXT_NODE) c.seenText.set(n, n.nodeValue);
      else if (n.nodeType === Node.ELEMENT_NODE) {
        const m = new Map();
        for (const a of Array.from(n.attributes)) m.set(a.name, a.value);
        c.seenAttr.set(n, m);
      }
    }
    if (frag.childNodes.length) node.after(frag);
    total += r.count;
  }

  function htmlTree(root, c) {
    if (root.nodeType === Node.TEXT_NODE) { htmlText(root, c); return; }
    if (root.nodeType !== Node.ELEMENT_NODE) return;
    elementsIn(root).forEach((el) => htmlAttrs(el, c));
    collectTextNodes(root).forEach((t) => htmlText(t, c));
  }

  function htmlStructural(scope, c) {
    if (!c.spansMarkup || structuralPasses >= MAX_STRUCTURAL_PASSES) return;
    c.re.lastIndex = 0;
    if (!c.re.test(scope.innerHTML)) return;
    let el = scope;
    descend: for (;;) {
      for (const child of el.children) {
        c.re.lastIndex = 0;
        if (c.re.test(child.outerHTML)) { el = child; continue descend; }
      }
      break;
    }
    try {
      const inner = replaceOne(el.innerHTML, c);
      if (inner) { el.innerHTML = inner.out; total += inner.count; structuralPasses++; return; }
      if (el !== scope && el.parentNode) {
        const outer = replaceOne(el.outerHTML, c);
        if (outer) { el.outerHTML = outer.out; total += outer.count; structuralPasses++; }
      }
    } catch (e) { /* page blocks HTML parsing */ }
  }

  function scopesFor(c) {
    try { return Array.from(document.querySelectorAll(c.rule.selector || 'body')); } catch (e) { return []; }
  }

  function htmlApply(roots) {
    for (const c of htmlRules) {
      for (const scope of scopesFor(c)) {
        if (!roots) htmlTree(scope, c);
        else {
          for (const n of roots) {
            if (!n.isConnected) continue;
            if (scope === n || scope.contains(n)) htmlTree(n, c);
            else if (n.nodeType === Node.ELEMENT_NODE && n.contains(scope)) htmlTree(scope, c);
          }
        }
        htmlStructural(scope, c);
      }
    }
  }

  function htmlAttrsOnly(els) {
    if (!els.length) return;
    for (const c of htmlRules) {
      const scopes = scopesFor(c);
      for (const el of els) if (scopes.some((s) => s === el || s.contains(el))) htmlAttrs(el, c);
    }
  }

  // ================================================================ orchestration

  function displayTree(root) {
    if (!textRules.length || !root) return;
    collectTextNodes(root).forEach(displayText);
    if (attrRules.length) elementsIn(root).forEach(displayAttrs);
    if (fieldRules.length) {
      elementsIn(root).forEach((el) => { if (isFieldCandidate(el)) trackedFields.add(el); });
    }
  }

  function pauseObserver(fn) {
    if (observer) observer.disconnect();
    try { fn(); } catch (e) { /* never let a rule error break the page */ }
    finally { if (observer) startObserving(); }
  }

  function fullPass() {
    pauseObserver(() => {
      if (htmlRules.length) htmlApply(null);
      displayTree(document.body || document.documentElement);
      replaceTitle();
    });
    reportCount();
  }

  function flush() {
    flushTimer = null;
    const nodes = Array.from(pendingNodes).filter((n) => n.isConnected);
    const attrEls = Array.from(pendingAttrEls).filter((n) => n.isConnected);
    pendingNodes = new Set();
    pendingAttrEls = new Set();
    if (!nodes.length && !attrEls.length) return;
    pauseObserver(() => {
      if (htmlRules.length) { htmlApply(nodes); htmlAttrsOnly(attrEls); }
      nodes.forEach(displayTree);
      if (attrRules.length) attrEls.forEach(displayAttrs);
      replaceTitle();
    });
    reportCount();
  }

  function onMutations(mutations) {
    for (const m of mutations) {
      if (m.type === 'characterData') pendingNodes.add(m.target);
      else if (m.type === 'attributes') { if (m.attributeName !== MASK_ATTR) pendingAttrEls.add(m.target); }
      else m.addedNodes.forEach((n) => pendingNodes.add(n));
    }
    if (!flushTimer) flushTimer = setTimeout(flush, 30);
  }

  function startObserving() {
    if (!hasRules()) return;
    observer = observer || new MutationObserver(onMutations);
    const watchAttrs = htmlRules.length > 0 || attrRules.length > 0;
    observer.observe(document.documentElement, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: watchAttrs
    });
  }

  function reportCount() {
    if (window !== window.top) return;
    try { chrome.runtime.sendMessage({ type: 'ptr-count', count: total }); } catch (e) { /* ignore */ }
  }

  // ================================================================ event wiring

  // Links: real URL during activation, masked URL on hover.
  ['click', 'auxclick', 'contextmenu', 'dragstart'].forEach((type) => {
    window.addEventListener(type, onLinkEvent, true);
  });
  window.addEventListener('keydown', (e) => {
    if (!attrRules.length || e.key !== 'Enter') return;
    const a = document.activeElement;
    if (a && (a.tagName === 'A' || a.tagName === 'AREA')) holdRealHref(a, HOLD_CLICK_MS);
  }, true);

  // Two-way rules: runs in the capture phase on window, before the page's own input
  // handlers (React, Angular, Vue), so the app only ever sees the original value.
  function reverseTypedValue(el) {
    if (!reverseRules.length || !isFieldCandidate(el)) return;
    const value = el.value;
    const r = replaceAll(value, reverseRules);
    if (!r) return;
    let caret = null;
    try { caret = el.selectionStart; } catch (e) { /* not selectable */ }
    let newCaret = null;
    if (caret != null) {
      const before = replaceAll(value.slice(0, caret), reverseRules);
      newCaret = before ? before.out.length : caret;
    }
    el.value = r.out;
    if (newCaret != null) { try { el.setSelectionRange(newCaret, newCaret); } catch (e) { /* ignore */ } }
  }
  window.addEventListener('input', (e) => {
    if (e.isComposing) return;
    reverseTypedValue(e.target);
  }, true);
  window.addEventListener('compositionend', (e) => reverseTypedValue(e.target), true);

  // ================================================================ lifecycle

  async function applyAll() {
    await loadRules();
    if (!hasRules()) { stopFieldMasking(); reportCount(); return; }
    fullPass();
    startObserving();
    if (fieldRules.length) startFieldMasking(); else stopFieldMasking();
  }

  chrome.storage.onChanged.addListener(async (changes, area) => {
    if (area !== 'local') return;
    if (!changes[PTR.STORAGE_KEYS.rules] && !changes[PTR.STORAGE_KEYS.settings]) return;
    if (observer) observer.disconnect();
    seenText = new WeakMap();
    structuralPasses = 0;
    stopFieldMasking();
    await applyAll();
  });

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (msg && msg.type === 'ptr-get-count') {
      sendResponse({ count: total, textRules: textRules.length, htmlRules: htmlRules.length });
    }
  });

  applyAll();
})();
