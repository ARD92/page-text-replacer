(async function () {
  'use strict';
  const $ = (id) => document.getElementById(id);

  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const url = (tab && tab.url) || '';
  let host = '';
  try { host = new URL(url).hostname; } catch (e) { /* chrome:// or blank */ }
  const supported = /^(https?|file):/.test(url);

  $('site').textContent = supported ? url : 'Rules cannot run on this page (browser internal page).';

  // Global switch
  const settings = await PTR.getSettings();
  $('globalEnabled').checked = settings.enabled !== false;
  $('globalEnabled').addEventListener('change', async (e) => {
    const s = await PTR.getSettings();
    s.enabled = e.target.checked;
    await PTR.saveSettings(s);
    renderRules();
  });

  // Per-site pause (useful if a rule ever interferes with a site)
  async function renderPause() {
    const s = await PTR.getSettings();
    const paused = (s.disabledSites || []).includes(host);
    $('pauseSite').textContent = paused ? 'Resume on ' + host : 'Pause on ' + (host || 'this site');
    $('pauseSite').disabled = !supported || !host;
    return paused;
  }
  $('pauseSite').addEventListener('click', async () => {
    const s = await PTR.getSettings();
    const list = new Set(s.disabledSites || []);
    if (list.has(host)) list.delete(host); else list.add(host);
    s.disabledSites = Array.from(list);
    await PTR.saveSettings(s);
    if (tab) chrome.tabs.reload(tab.id); // reload restores the original page when pausing
    window.close();
  });
  renderPause();

  // Live replacement count from the page
  if (supported && tab) {
    chrome.tabs.sendMessage(tab.id, { type: 'ptr-get-count' }, (res) => {
      if (chrome.runtime.lastError || !res) return;
      if (res.count > 0) $('stats').textContent = res.count + ' replacement(s) made on this page.';
    });
  }

  function scopePattern(scope) {
    if (scope === 'all') return '';
    if (scope === 'page') return url.split('#')[0];
    return host ? '*://' + host + '/*' : '';
  }

  $('qAdd').addEventListener('click', async () => {
    $('qError').textContent = '';
    const find = $('qFind').value;
    if (!find) { $('qError').textContent = 'Enter the text to find.'; return; }
    const rule = PTR.newRule({
      name: find.length > 40 ? find.slice(0, 40) + '…' : find,
      urlPattern: scopePattern($('qScope').value),
      mode: $('qHtml').checked ? 'html' : 'text',
      find,
      replace: $('qReplace').value,
      isRegex: $('qRegex').checked,
      caseSensitive: $('qCase').checked,
      wholeWord: $('qWord').checked,
      twoWay: $('qTwoWay').checked
    });
    if (!PTR.buildRegex(rule)) { $('qError').textContent = 'The regular expression is not valid.'; return; }
    const rules = await PTR.getRules();
    rules.push(rule);
    await PTR.saveRules(rules); // content script picks this up immediately
    $('qFind').value = '';
    $('qReplace').value = '';
    renderRules();
  });

  $('reload').addEventListener('click', () => { if (tab) chrome.tabs.reload(tab.id); window.close(); });
  $('manage').addEventListener('click', () => chrome.runtime.openOptionsPage());

  async function renderRules() {
    const container = $('rules');
    container.innerHTML = '';
    const rules = await PTR.getRules();
    const matching = supported ? rules.filter((r) => PTR.urlMatches(r.urlPattern, url)) : [];
    if (!matching.length) {
      container.innerHTML = '<div class="empty">No rules match this page yet.</div>';
      return;
    }
    for (const r of matching) {
      const item = document.createElement('div');
      item.className = 'rule-item';

      const sw = document.createElement('label');
      sw.className = 'switch';
      sw.innerHTML = '<input type="checkbox"><span></span>';
      const cb = sw.querySelector('input');
      cb.checked = r.enabled !== false;
      cb.addEventListener('change', async () => {
        const all = await PTR.getRules();
        const target = all.find((x) => x.id === r.id);
        if (target) { target.enabled = cb.checked; await PTR.saveRules(all); }
      });

      const text = document.createElement('div');
      text.className = 'rule-text';
      text.title = r.find + ' → ' + (r.replace || '(remove)');
      text.textContent = r.find + ' → ' + (r.replace || '(remove)');

      item.appendChild(sw);
      item.appendChild(text);
      if (r.mode === 'html') item.insertAdjacentHTML('beforeend', '<span class="pill html">HTML</span>');
      if (r.isRegex) item.insertAdjacentHTML('beforeend', '<span class="pill regex">Regex</span>');
      container.appendChild(item);
    }
  }

  renderRules();
})();
