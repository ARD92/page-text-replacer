/* Shared helpers used by the content script, popup and options page. */
(function (global) {
  'use strict';

  const STORAGE_KEYS = { rules: 'rules', settings: 'settings' };
  const DEFAULT_SETTINGS = { enabled: true };

  function escapeRegex(s) {
    return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function uid() {
    return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  }

  /**
   * URL pattern rules (one or more, separated by commas or new lines):
   *   (empty)                -> every page
   *   example.com            -> URL contains "example.com"
   *   *://*.example.com/*    -> wildcard match against the full URL
   *   /^https:\/\/x\.com/i   -> regular expression
   */
  function urlMatches(pattern, url) {
    if (!pattern || !pattern.trim()) return true;
    const parts = pattern.split(/[\n,]+/).map((p) => p.trim()).filter(Boolean);
    if (parts.length === 0) return true;
    return parts.some((p) => {
      const last = p.lastIndexOf('/');
      if (p.length > 2 && p.startsWith('/') && last > 0) {
        try {
          return new RegExp(p.slice(1, last), p.slice(last + 1)).test(url);
        } catch (e) {
          return false;
        }
      }
      if (!p.includes('*') && !p.includes('://')) {
        return url.toLowerCase().includes(p.toLowerCase());
      }
      const re = new RegExp('^' + p.split('*').map(escapeRegex).join('.*') + '$', 'i');
      return re.test(url);
    });
  }

  /** Returns a global RegExp for the rule, or null if the pattern is invalid. */
  function buildRegex(rule) {
    if (!rule || !rule.find) return null;
    let source = rule.isRegex ? rule.find : escapeRegex(rule.find);
    if (rule.wholeWord) source = '\\b(?:' + source + ')\\b';
    const flags = 'g' + (rule.caseSensitive ? '' : 'i') + (rule.isRegex ? 'u' : '');
    try {
      return new RegExp(source, flags);
    } catch (e) {
      try {
        return new RegExp(source, flags.replace('u', ''));
      } catch (e2) {
        return null;
      }
    }
  }

  /** Regex rules support $1, $2, $& in the replacement; literal rules insert the text as-is. */
  function buildReplacer(rule) {
    const replacement = rule.replace == null ? '' : String(rule.replace);
    return rule.isRegex ? replacement : () => replacement;
  }

  function applyRule(rule, input) {
    const re = buildRegex(rule);
    if (!re) return { output: input, count: 0, error: 'Invalid pattern' };
    const text = String(input);
    const matches = text.match(re);
    const count = matches ? matches.length : 0;
    if (count === 0) return { output: text, count: 0, error: null };
    const output = text.replace(re, buildReplacer(rule));
    return { output, count, error: null };
  }

  function newRule(overrides) {
    return Object.assign(
      {
        id: uid(),
        name: '',
        enabled: true,
        urlPattern: '',
        mode: 'text', // "text" = display only (mask), "html" = really change the page HTML
        maskFields: true, // display mode: also mask input/textarea values on screen
        maskAttrs: true, // display mode: also mask link URLs (hover), tooltips, placeholders
        twoWay: false, // display mode: typing the replacement sends the original to the page
        selector: '', // html mode: optional CSS selector, empty = whole page
        find: '',
        replace: '',
        isRegex: false,
        caseSensitive: false,
        wholeWord: false,
        createdAt: Date.now()
      },
      overrides || {}
    );
  }

  async function getRules() {
    const data = await chrome.storage.local.get(STORAGE_KEYS.rules);
    return Array.isArray(data[STORAGE_KEYS.rules]) ? data[STORAGE_KEYS.rules] : [];
  }

  async function saveRules(rules) {
    await chrome.storage.local.set({ [STORAGE_KEYS.rules]: rules });
  }

  async function getSettings() {
    const data = await chrome.storage.local.get(STORAGE_KEYS.settings);
    return Object.assign({}, DEFAULT_SETTINGS, data[STORAGE_KEYS.settings] || {});
  }

  async function saveSettings(settings) {
    await chrome.storage.local.set({ [STORAGE_KEYS.settings]: settings });
  }

  global.PTR = {
    STORAGE_KEYS,
    escapeRegex,
    uid,
    urlMatches,
    buildRegex,
    buildReplacer,
    applyRule,
    newRule,
    getRules,
    saveRules,
    getSettings,
    saveSettings
  };
})(typeof window !== 'undefined' ? window : globalThis);
