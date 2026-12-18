(async function () {
  'use strict';
  const $ = (id) => document.getElementById(id);

  let rules = await PTR.getRules();
  let currentId = null;

  function toast(msg) {
    const t = $('toast');
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(toast._t);
    toast._t = setTimeout(() => t.classList.remove('show'), 1800);
  }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  // ---------- Global switch ----------
  const settings = await PTR.getSettings();
  $('globalEnabled').checked = settings.enabled !== false;
  $('globalEnabled').addEventListener('change', async (e) => {
    const s = await PTR.getSettings();
    s.enabled = e.target.checked;
    await PTR.saveSettings(s);
    toast(s.enabled ? 'All rules enabled' : 'All rules paused');
  });

  // ---------- Table ----------
  function renderTable() {
    const body = $('ruleRows');
    body.innerHTML = '';
    $('emptyState').style.display = rules.length ? 'none' : 'block';
    rules.forEach((r) => {
      const tr = document.createElement('tr');
      if (r.id === currentId) tr.className = 'selected';
      tr.innerHTML =
        '<td><label class="switch"><input type="checkbox"' + (r.enabled !== false ? ' checked' : '') + '><span></span></label></td>' +
        '<td>' + esc(r.name || '—') + '</td>' +
        '<td><div class="cell-text" title="' + esc(r.find) + '">' + esc(r.find) + '</div></td>' +
        '<td><div class="cell-text" title="' + esc(r.replace) + '">' + (r.replace ? esc(r.replace) : '<span class="muted">(remove)</span>') + '</div></td>' +
        '<td><div class="cell-text" title="' + esc(r.urlPattern) + '">' + (r.urlPattern ? esc(r.urlPattern) : '<span class="muted">All sites</span>') + '</div></td>' +
        '<td>' + (r.mode === 'html' ? '<span class="pill html">HTML</span> ' : '<span class="pill">Display</span> ') +
        (r.isRegex ? '<span class="pill regex">Regex</span>' : '') + (r.twoWay && r.mode !== 'html' ? ' <span class="pill">Two-way</span>' : '') + '</td>';

      const cb = tr.querySelector('input');
      cb.addEventListener('click', (e) => e.stopPropagation());
      cb.addEventListener('change', async () => {
        r.enabled = cb.checked;
        await PTR.saveRules(rules);
        if (r.id === currentId) $('fEnabled').checked = cb.checked;
      });
      tr.querySelector('.switch').addEventListener('click', (e) => e.stopPropagation());
      tr.addEventListener('click', () => loadIntoForm(r.id));
      body.appendChild(tr);
    });
  }

  // ---------- Form ----------
  function readForm() {
    return {
      name: $('fName').value.trim(),
      urlPattern: $('fUrl').value.trim(),
      mode: $('fMode').value,
      selector: $('fSelector').value.trim(),
      maskFields: $('fMaskFields').checked,
      maskAttrs: $('fMaskAttrs').checked,
      twoWay: $('fTwoWay').checked,
      find: $('fFind').value,
      replace: $('fReplace').value,
      isRegex: $('fRegex').checked,
      caseSensitive: $('fCase').checked,
      wholeWord: $('fWord').checked,
      enabled: $('fEnabled').checked
    };
  }

  function fillForm(r) {
    $('fName').value = r.name || '';
    $('fUrl').value = r.urlPattern || '';
    $('fMode').value = r.mode || 'text';
    $('fSelector').value = r.selector && r.selector !== 'body' ? r.selector : '';
    $('fMaskFields').checked = r.maskFields !== false;
    $('fMaskAttrs').checked = r.maskAttrs !== false;
    $('fTwoWay').checked = !!r.twoWay;
    $('fFind').value = r.find || '';
    $('fReplace').value = r.replace || '';
    $('fRegex').checked = !!r.isRegex;
    $('fCase').checked = !!r.caseSensitive;
    $('fWord').checked = !!r.wholeWord;
    $('fEnabled').checked = r.enabled !== false;
    updateModeUi();
    updatePreview();
  }

  function loadIntoForm(id) {
    const r = rules.find((x) => x.id === id);
    if (!r) return;
    currentId = id;
    $('editorTitle').textContent = 'Edit rule';
    $('deleteBtn').disabled = false;
    $('dupBtn').disabled = false;
    $('formError').textContent = '';
    fillForm(r);
    renderTable();
  }

  function newForm() {
    currentId = null;
    $('editorTitle').textContent = 'New rule';
    $('deleteBtn').disabled = true;
    $('dupBtn').disabled = true;
    $('formError').textContent = '';
    fillForm(PTR.newRule());
    renderTable();
    $('fFind').focus();
  }

  function updateModeUi() {
    const html = $('fMode').value === 'html';
    $('selectorField').style.display = html ? 'block' : 'none';
    $('displayOptions').style.display = html ? 'none' : 'block';
  }

  function updatePreview() {
    const data = readForm();
    const sample = $('fSample').value;
    $('formError').textContent = '';
    if (!data.find) {
      $('previewOut').textContent = sample;
      $('matchCount').textContent = '';
      return;
    }
    const res = PTR.applyRule(data, sample);
    if (res.error) {
      $('formError').textContent = 'The regular expression is not valid.';
      $('previewOut').textContent = sample;
      $('matchCount').textContent = '';
      return;
    }
    $('previewOut').textContent = res.output;
    $('matchCount').textContent = sample ? '(' + res.count + ' match' + (res.count === 1 ? '' : 'es') + ')' : '';
  }

  ['fFind', 'fReplace', 'fSample', 'fRegex', 'fCase', 'fWord'].forEach((id) => {
    $(id).addEventListener('input', updatePreview);
    $(id).addEventListener('change', updatePreview);
  });
  $('fMode').addEventListener('change', updateModeUi);

  $('saveBtn').addEventListener('click', async () => {
    const data = readForm();
    if (!data.find) { $('formError').textContent = 'The Find field is required.'; return; }
    if (!PTR.buildRegex(data)) { $('formError').textContent = 'The regular expression is not valid.'; return; }
    if (data.mode === 'html') {
      try { if (data.selector) document.querySelector(data.selector); } catch (e) { $('formError').textContent = 'The CSS selector is not valid.'; return; }
    }
    if (!data.name) data.name = data.find.length > 40 ? data.find.slice(0, 40) + '…' : data.find;

    if (currentId) {
      const idx = rules.findIndex((x) => x.id === currentId);
      rules[idx] = Object.assign({}, rules[idx], data, { updatedAt: Date.now() });
    } else {
      const r = PTR.newRule(data);
      rules.push(r);
      currentId = r.id;
    }
    await PTR.saveRules(rules);
    loadIntoForm(currentId);
    toast('Rule saved');
  });

  $('dupBtn').addEventListener('click', async () => {
    if (!currentId) return;
    const src = rules.find((x) => x.id === currentId);
    const copy = PTR.newRule(Object.assign({}, src, { id: PTR.uid(), name: (src.name || src.find) + ' (copy)', createdAt: Date.now() }));
    rules.push(copy);
    await PTR.saveRules(rules);
    loadIntoForm(copy.id);
    toast('Rule duplicated');
  });

  $('deleteBtn').addEventListener('click', async () => {
    if (!currentId) return;
    if (!confirm('Delete this rule?')) return;
    rules = rules.filter((x) => x.id !== currentId);
    await PTR.saveRules(rules);
    newForm();
    toast('Rule deleted');
  });

  $('newBtn').addEventListener('click', newForm);

  // ---------- Import / export ----------
  $('exportBtn').addEventListener('click', () => {
    const blob = new Blob([JSON.stringify({ version: 1, rules }, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'page-text-replacer-rules.json';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  });

  $('importBtn').addEventListener('click', () => $('importFile').click());
  $('importFile').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text());
      const incoming = Array.isArray(parsed) ? parsed : parsed.rules;
      if (!Array.isArray(incoming)) throw new Error('No rules array found');
      const existingIds = new Set(rules.map((r) => r.id));
      let added = 0;
      for (const raw of incoming) {
        if (!raw || typeof raw.find !== 'string' || !raw.find) continue;
        const r = PTR.newRule(raw);
        if (existingIds.has(r.id)) r.id = PTR.uid();
        rules.push(r);
        added++;
      }
      await PTR.saveRules(rules);
      renderTable();
      toast('Imported ' + added + ' rule(s)');
    } catch (err) {
      toast('Import failed: ' + err.message);
    }
  });

  // Keep in sync if rules change from the popup
  chrome.storage.onChanged.addListener(async (changes, area) => {
    if (area === 'local' && changes[PTR.STORAGE_KEYS.rules]) {
      rules = changes[PTR.STORAGE_KEYS.rules].newValue || [];
      renderTable();
    }
  });

  newForm();
})();
