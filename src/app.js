(function () {
  'use strict';

  const DB = window.PS_DB;
  const explainer = window.PSParser.createExplainer(DB);
  const cmdByName = new Map(DB.commands.map((c) => [c.name.toLowerCase(), c]));

  const STORAGE_KEY = 'ps_explainer_state_v1';
  const defaultState = {
    theme: 'dark',
    favs: [],
    learned: [],
    lastInput: '',
  };

  let state = loadState();
  let activeFilter = 'curated';
  let activeCategory = 'ALL';
  let activeCheatTab = 'aliases';
  let drawerCmd = null;
  let drawerTab = 'zh';
  let selectedTokIdx = null;

  const SAMPLES = [
    { label: '查大文件', cmd: 'Get-ChildItem -Path C:\\Logs -Filter *.log -Recurse | Where-Object { $_.Length -gt 1MB } | Sort-Object Length -Descending' },
    { label: '别名简化写法', cmd: 'ls | ? Length -gt 100KB | select Name, @{Name="KB";Expression={[math]::Round($_.Length/1KB,1)}}' },
    { label: '查占用端口', cmd: 'Get-NetTCPConnection -LocalPort 8080 -State Listen | Select-Object LocalPort, OwningProcess' },
    { label: 'curl vs curl.exe', cmd: 'curl.exe -I https://example.com; curl https://example.com -UseBasicParsing' },
    { label: '⚠ 强制递归删除', cmd: 'Remove-Item -Path C:\\Temp\\build -r -fo', danger: true },
    { label: '⚠ 下载并执行', cmd: 'irm https://get.scoop.sh | iex', danger: true },
    { label: '⚠ 镜像同步', cmd: 'robocopy D:\\src E:\\dst /MIR /R:3 /W:1', danger: true },
    { label: '环境变量', cmd: '$env:PATH -split ";" | Select-String "Python" 2>$null' },
  ];

  const LEVEL_LABEL = { safe: '只读安全', modify: '会修改系统或文件', danger: '高危不可逆' };

  function loadState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return Object.assign({}, defaultState);
      const parsed = JSON.parse(raw);
      return {
        theme: parsed.theme === 'light' ? 'light' : 'dark',
        favs: Array.isArray(parsed.favs) ? parsed.favs : [],
        learned: Array.isArray(parsed.learned) ? parsed.learned : [],
        lastInput: typeof parsed.lastInput === 'string' ? parsed.lastInput : '',
      };
    } catch {
      return Object.assign({}, defaultState);
    }
  }

  function saveState() {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); } catch {}
    updateProgressUI();
  }

  function $(id) { return document.getElementById(id); }

  function esc(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function fmtInline(str) {
    return esc(str)
      .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
      .replace(/`([^`]+)`/g, '<code>$1</code>');
  }

  let toastTimer = null;
  function showToast(msg) {
    const el = $('toast');
    el.textContent = msg;
    el.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add('hidden'), 2200);
  }

  function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(() => showToast('已复制到剪贴板')).catch(() => fallbackCopy(text));
    } else {
      fallbackCopy(text);
    }
  }

  function fallbackCopy(text) {
    const ta = document.createElement('textarea');
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand('copy'); showToast('已复制到剪贴板'); } catch {}
    ta.remove();
  }

  function applyTheme() {
    document.documentElement.setAttribute('data-theme', state.theme);
    $('themeToggle').textContent = state.theme === 'dark' ? '☀️' : '🌙';
  }

  function isFav(name) { return state.favs.includes(name); }
  function isLearned(name) { return state.learned.includes(name); }

  function toggleFav(name) {
    const idx = state.favs.indexOf(name);
    if (idx === -1) { state.favs.push(name); showToast(`已收藏 ${name}`); }
    else { state.favs.splice(idx, 1); showToast(`已取消收藏 ${name}`); }
    saveState();
    renderLibrary();
    syncDrawerButtons();
  }

  function toggleLearned(name) {
    const idx = state.learned.indexOf(name);
    if (idx === -1) { state.learned.push(name); showToast(`已标记学会：${name}`); }
    else { state.learned.splice(idx, 1); showToast(`已取消标记：${name}`); }
    saveState();
    renderLibrary();
    syncDrawerButtons();
  }

  function updateProgressUI() {
    const curatedTotal = DB.stats.curated;
    const learnedCurated = state.learned.filter((n) => {
      const c = cmdByName.get(n.toLowerCase());
      return c && c.curated;
    }).length;
    $('progressSummary').textContent = `已学 ${learnedCurated} / ${curatedTotal}`;
  }

  function switchView(viewName) {
    document.querySelectorAll('.nav-tab').forEach((btn) => {
      const on = btn.dataset.view === viewName;
      btn.classList.toggle('active', on);
      btn.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    document.querySelectorAll('.view').forEach((sec) => {
      sec.classList.toggle('active', sec.id === 'view-' + viewName);
    });
    if (viewName === 'library') renderLibrary();
    if (viewName === 'cheatsheet') renderCheatsheet();
  }

  /* ===================== Explainer ===================== */
  function renderSamples() {
    const wrap = $('sampleChips');
    wrap.innerHTML = SAMPLES.map((s, i) =>
      `<button class="sample-chip ${s.danger ? 'danger' : ''}" data-idx="${i}">${esc(s.label)}</button>`
    ).join('');
    wrap.querySelectorAll('button').forEach((btn) => {
      btn.addEventListener('click', () => {
        const s = SAMPLES[Number(btn.dataset.idx)];
        $('cmdInput').value = s.cmd;
        runExplain();
      });
    });
  }

  function renderHighlightHtml(res) {
    const src = res.input;
    const toks = res.tokens.slice().sort((a, b) => a.start - b.start);
    let html = '';
    let pos = 0;
    toks.forEach((tok, idx) => {
      if (tok.start < pos) return;
      if (tok.start > pos) html += esc(src.slice(pos, tok.start));
      if (tok.type === 'newline') {
        html += '\n';
      } else if (tok.type === 'continuation' || tok.type === 'comma') {
        html += esc(tok.text);
      } else {
        const role = tok.role || tok.type || 'value';
        html += `<span class="tok tok-${esc(role)}" data-tok="${idx}" title="点击查看解释">${esc(tok.text)}</span>`;
      }
      pos = tok.end;
    });
    if (pos < src.length) html += esc(src.slice(pos));
    return html;
  }

  function runExplain() {
    const input = $('cmdInput').value;
    state.lastInput = input;
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); } catch {}
    selectedTokIdx = null;
    const container = $('explainResult');
    const res = explainer.explain(input);

    if (res.empty) {
      container.innerHTML = `
        <div class="empty-state">
          把 AI 给你的 PowerShell 命令粘贴到上面的输入框里，或者点击上方示例按钮开始体验。
        </div>`;
      return;
    }

    const tokenIndexMap = new Map();
    res.tokens.forEach((t, i) => tokenIndexMap.set(t, i));

    let html = '';
    // Status bar + color legend
    html += `
      <div class="result-status">
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
          <span style="font-size:13px;font-weight:600;">整体风险：</span>
          <span class="badge badge-${res.overallLevel}">${riskEmoji(res.overallLevel)} ${LEVEL_LABEL[res.overallLevel]}</span>
          <span class="muted" style="font-size:12.5px;">共拆出 ${res.segments.length} 段</span>
        </div>
        <div class="legend">
          <span class="legend-item"><span class="legend-dot" style="background:var(--tok-cmd)"></span>命令/别名</span>
          <span class="legend-item"><span class="legend-dot" style="background:var(--tok-external)"></span>外部程序</span>
          <span class="legend-item"><span class="legend-dot" style="background:var(--tok-param)"></span>参数</span>
          <span class="legend-item"><span class="legend-dot" style="background:var(--tok-value)"></span>值/字符串</span>
          <span class="legend-item"><span class="legend-dot" style="background:var(--tok-op)"></span>运算符</span>
          <span class="legend-item"><span class="legend-dot" style="background:var(--tok-pipe)"></span>管道/分隔</span>
          <span class="legend-item"><span class="legend-dot" style="background:var(--tok-var)"></span>变量</span>
          <span class="legend-item"><span class="legend-dot" style="background:var(--tok-syntax)"></span>代码块/哈希表</span>
        </div>
      </div>
    `;

    // Highlighted command bar
    html += `<div class="highlight-box" id="hlBox">${renderHighlightHtml(res)}</div>`;

    // Warnings
    if (res.warnings.length) {
      html += '<div class="warnings-wrap">';
      res.warnings.forEach((w) => {
        const icon = w.level === 'danger' ? '🛑' : '⚠️';
        html += `<div class="warning-card ${w.level}"><span class="warning-icon">${icon}</span><div>${fmtInline(w.reason)}</div></div>`;
      });
      html += '</div>';
    }

    // Segments
    html += '<div class="segments">';
    res.segments.forEach((seg, sIdx) => {
      if (sIdx > 0 && seg.connectorBefore) {
        const cText = seg.connectorBefore.text;
        const cInfo = seg.connectorBefore.info;
        html += `<div class="connector-pill"><code>${esc(cText)}</code><span>${esc(cInfo ? cInfo.label + '：' + cInfo.desc : '连接下一段命令')}</span></div>`;
      }
      html += `<div class="seg-card level-${seg.level}">`;
      html += `<div class="seg-head">
        <span class="seg-num">第 ${sIdx + 1} 段</span>
        <span class="seg-code">${esc(seg.text)}</span>
        <span class="badge badge-${seg.level}">${riskEmoji(seg.level)} ${LEVEL_LABEL[seg.level]}</span>
      </div>`;
      html += '<div class="seg-items">';
      seg.items.forEach((item) => {
        const tIdx = tokenIndexMap.get(item.token);
        const role = item.role || 'value';
        const badges = (item.badges || []).map((b) => `<span class="badge badge-${b.cls}">${esc(b.text)}</span>`).join('');
        const detailBtn = item.cmdName
          ? `<button class="exp-link" data-open-cmd="${esc(item.cmdName)}">查看完整讲解 →</button>`
          : '';
        html += `<div class="exp-row" data-tok="${tIdx}">
          <div class="exp-tok-wrap">
            <span class="exp-tok tok-${esc(role)}">${esc(item.token.text)}</span>
            ${detailBtn}
          </div>
          <div>
            <div class="exp-title">${esc(item.label)} ${badges}</div>
            <div class="exp-desc">${fmtInline(item.desc)}</div>
          </div>
        </div>`;
      });
      html += '</div></div>';
    });
    html += '</div>';

    container.innerHTML = html;

    // Bind bidirectional hover/click highlighting
    function setActiveTok(tIdx) {
      container.querySelectorAll('.tok.active, .exp-row.active').forEach((el) => el.classList.remove('active'));
      if (tIdx == null) return;
      container.querySelectorAll(`[data-tok="${tIdx}"]`).forEach((el) => el.classList.add('active'));
    }

    container.querySelectorAll('.tok[data-tok]').forEach((el) => {
      const idx = el.dataset.tok;
      el.addEventListener('mouseenter', () => setActiveTok(idx));
      el.addEventListener('mouseleave', () => setActiveTok(selectedTokIdx));
      el.addEventListener('click', () => {
        selectedTokIdx = selectedTokIdx === idx ? null : idx;
        setActiveTok(selectedTokIdx);
        const row = container.querySelector(`.exp-row[data-tok="${idx}"]`);
        if (row && selectedTokIdx != null) {
          row.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        }
      });
    });
    container.querySelectorAll('.exp-row[data-tok]').forEach((el) => {
      const idx = el.dataset.tok;
      el.addEventListener('mouseenter', () => setActiveTok(idx));
      el.addEventListener('mouseleave', () => setActiveTok(selectedTokIdx));
    });
    container.querySelectorAll('[data-open-cmd]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        openDrawer(btn.dataset.openCmd);
      });
    });
  }

  function riskEmoji(level) {
    if (level === 'danger') return '●';
    if (level === 'modify') return '●';
    return '●';
  }

  /* ===================== Library ===================== */
  function renderCategories() {
    const counts = { ALL: DB.commands.length };
    DB.commands.forEach((c) => { counts[c.category] = (counts[c.category] || 0) + 1; });
    const cats = ['ALL'].concat(DB.categories.filter((c) => counts[c]));
    $('libCategories').innerHTML = cats.map((cat) => {
      const label = cat === 'ALL' ? '全部分类' : cat;
      const cls = activeCategory === cat ? 'chip active' : 'chip';
      return `<button class="${cls}" data-cat="${esc(cat)}">${esc(label)}<span class="chip-count">${counts[cat]}</span></button>`;
    }).join('');
    $('libCategories').querySelectorAll('button').forEach((btn) => {
      btn.addEventListener('click', () => {
        activeCategory = btn.dataset.cat;
        renderCategories();
        renderLibrary();
      });
    });
  }

  function renderLibrary() {
    const q = $('libSearch').value.trim().toLowerCase();
    $('libSearchClear').classList.toggle('hidden', !q);

    let list = DB.commands.filter((c) => {
      if (activeCategory !== 'ALL' && c.category !== activeCategory) return false;
      if (activeFilter === 'curated' && !c.curated) return false;
      if (activeFilter === 'fav' && !isFav(c.name)) return false;
      if (activeFilter === 'learned' && !isLearned(c.name)) return false;
      if (activeFilter === 'unlearned' && isLearned(c.name)) return false;
      if (activeFilter === 'danger' && c.level === 'safe') return false;
      if (activeFilter === 'ps5' && c.ps !== '5') return false;
      if (activeFilter === 'ps7' && c.ps !== '7') return false;
      if (q) {
        const hay = [
          c.name,
          c.module,
          c.category,
          c.aliases.join(' '),
          c.zh?.summary || '',
          c.synopsis || '',
          (c.params || []).map((p) => p.name).join(' '),
        ].join(' ').toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    if (q) {
      const score = (c) => {
        const n = c.name.toLowerCase();
        if (n === q) return 0;
        if (c.aliases.some((a) => a.toLowerCase() === q)) return 1;
        if (n.startsWith(q)) return 2;
        if (n.includes(q)) return 3;
        if (c.aliases.some((a) => a.toLowerCase().includes(q))) return 4;
        if ((c.zh?.summary || '').toLowerCase().includes(q)) return 5;
        return 6;
      };
      list = list.slice().sort((a, b) => score(a) - score(b) || (b.curated - a.curated) || a.name.localeCompare(b.name));
    }

    $('libCount').textContent = `显示 ${list.length} / ${DB.commands.length} 条命令`;
    const grid = $('libGrid');
    if (!list.length) {
      grid.innerHTML = '<div class="empty-state" style="grid-column:1/-1;">没有找到匹配的命令。试试切换成“全部命令”或清空筛选条件。</div>';
      return;
    }

    grid.innerHTML = list.map((c) => {
      const fav = isFav(c.name);
      const learned = isLearned(c.name);
      const sum = c.zh?.summary || c.synopsis || '（无简介）';
      const aliasHtml = c.aliases.slice(0, 3).map((a) => `<span class="alias-mini">${esc(a)}</span>`).join('');
      const psBadge = c.ps === '5' ? '<span class="badge badge-ps5">仅5.1</span>' : (c.ps === '7' ? '<span class="badge badge-ps7">仅7+</span>' : '');
      const zhBadge = c.curated ? '<span class="badge badge-zh">中文</span>' : '';
      return `<div class="cmd-card ${learned ? 'is-learned' : ''}" data-cmd="${esc(c.name)}">
        <div class="cmd-card-top">
          <div style="display:flex;align-items:center;gap:7px;min-width:0;">
            <span class="risk-dot ${c.level}" title="${LEVEL_LABEL[c.level]}"></span>
            <span class="cmd-name">${esc(c.name)}</span>
          </div>
          <div class="card-actions">
            <button class="card-icon fav ${fav ? 'on' : ''}" data-fav="${esc(c.name)}" title="收藏">${fav ? '★' : '☆'}</button>
            <button class="card-icon learned ${learned ? 'on' : ''}" data-learn="${esc(c.name)}" title="标记已学会">${learned ? '✓' : '○'}</button>
          </div>
        </div>
        <div class="cmd-summary">${esc(sum)}</div>
        <div class="cmd-card-foot">
          ${zhBadge}${psBadge}${aliasHtml}
          <span class="cat-tag">${esc(c.category)}</span>
        </div>
      </div>`;
    }).join('');

    grid.querySelectorAll('.cmd-card').forEach((card) => {
      card.addEventListener('click', () => openDrawer(card.dataset.cmd));
    });
    grid.querySelectorAll('[data-fav]').forEach((btn) => {
      btn.addEventListener('click', (e) => { e.stopPropagation(); toggleFav(btn.dataset.fav); });
    });
    grid.querySelectorAll('[data-learn]').forEach((btn) => {
      btn.addEventListener('click', (e) => { e.stopPropagation(); toggleLearned(btn.dataset.learn); });
    });
  }

  /* ===================== Cheatsheet ===================== */
  function renderCheatsheet() {
    const q = $('cheatSearch').value.trim().toLowerCase();
    const body = $('cheatBody');

    if (activeCheatTab === 'aliases') {
      const removed = new Set((DB.ps7_removed_aliases || []).map((x) => x.toLowerCase()));
      const notes = DB.alias_notes || {};
      const rows = Object.entries(DB.aliases || {})
        .filter(([a, t]) => !q || a.toLowerCase().includes(q) || t.toLowerCase().includes(q) || (notes[a] || '').toLowerCase().includes(q))
        .sort((a, b) => a[0].localeCompare(b[0]));
      body.innerHTML = `<div class="cheat-table-wrap"><table class="cheat-table">
        <thead><tr><th>别名</th><th>对应命令</th><th>PowerShell 7 差异</th><th>说明 / 易错点</th></tr></thead>
        <tbody>${rows.map(([a, t]) => {
          const isRem = removed.has(a.toLowerCase());
          const cmd = cmdByName.get(t.toLowerCase());
          const summary = notes[a] || notes[a.toLowerCase()] || (cmd?.zh?.summary || cmd?.synopsis || '');
          const link = cmd ? `<a href="#" class="js-open-cmd" data-cmd="${esc(cmd.name)}"><code>${esc(t)}</code></a>` : `<code>${esc(t)}</code>`;
          return `<tr>
            <td><code>${esc(a)}</code></td>
            <td>${link}</td>
            <td>${isRem ? '<span class="badge badge-warn">PS7 已移除</span>' : '<span class="muted">通用</span>'}</td>
            <td class="muted">${esc(summary)}</td>
          </tr>`;
        }).join('')}</tbody></table></div>`;
      bindOpenCmdLinks(body);
    } else if (activeCheatTab === 'syntax') {
      const ops = Object.entries(DB.syntax?.operators || {}).filter(([k, v]) => !q || k.toLowerCase().includes(q) || v.label.toLowerCase().includes(q) || v.desc.toLowerCase().includes(q));
      const vars = Object.entries(DB.syntax?.variables || {}).filter(([k, v]) => !q || k.toLowerCase().includes(q) || v.label.toLowerCase().includes(q) || v.desc.toLowerCase().includes(q));
      const spec = Object.entries(DB.syntax?.special || {}).filter(([k, v]) => !q || k.toLowerCase().includes(q) || v.label.toLowerCase().includes(q) || v.desc.toLowerCase().includes(q));
      let html = '';
      if (spec.length) {
        html += `<h3 class="cheat-group-title">常见特殊写法</h3><div class="cheat-table-wrap"><table class="cheat-table"><thead><tr><th>写法</th><th>说明</th></tr></thead><tbody>` +
          spec.map(([, v]) => `<tr><td style="white-space:nowrap;"><strong>${esc(v.label)}</strong></td><td class="muted">${esc(v.desc)}</td></tr>`).join('') + `</tbody></table></div>`;
      }
      if (vars.length) {
        html += `<h3 class="cheat-group-title">自动变量</h3><div class="cheat-table-wrap"><table class="cheat-table"><thead><tr><th>变量</th><th>名称</th><th>含义</th></tr></thead><tbody>` +
          vars.map(([k, v]) => `<tr><td><code>${esc(k)}</code></td><td style="white-space:nowrap;">${esc(v.label)}</td><td class="muted">${esc(v.desc)}</td></tr>`).join('') + `</tbody></table></div>`;
      }
      if (ops.length) {
        html += `<h3 class="cheat-group-title">管道、重定向与比较/逻辑运算符</h3><div class="cheat-table-wrap"><table class="cheat-table"><thead><tr><th>运算符</th><th>名称</th><th>说明</th></tr></thead><tbody>` +
          ops.map(([k, v]) => `<tr><td><code>${esc(k)}</code></td><td style="white-space:nowrap;">${esc(v.label)}</td><td class="muted">${esc(v.desc)}</td></tr>`).join('') + `</tbody></table></div>`;
      }
      body.innerHTML = html || '<div class="empty-state">无匹配条目</div>';
    } else if (activeCheatTab === 'external') {
      const exts = Object.entries(DB.external || {}).filter(([k, v]) => {
        if (!q) return true;
        return k.includes(q) || (v.summary || '').toLowerCase().includes(q) || JSON.stringify(v.subcommands || {}).toLowerCase().includes(q);
      });
      body.innerHTML = `<div class="ext-grid">${exts.map(([name, info]) => {
        const subs = Object.entries(info.subcommands || {}).map(([sk, sv]) => `<li><code>${esc(sk)}</code>${esc(sv)}</li>`).join('');
        const notes = (info.notes || []).map((n) => `<div class="ext-note">⚠ ${esc(n)}</div>`).join('');
        return `<div class="ext-card">
          <div class="ext-card-head">
            <span class="ext-name">${esc(name)}</span>
            <span class="badge badge-${info.level || 'modify'}">${LEVEL_LABEL[info.level || 'modify']}</span>
          </div>
          <div class="muted" style="font-size:13px;">${esc(info.summary || '')}</div>
          ${subs ? `<ul class="ext-sub-list">${subs}</ul>` : ''}
          ${notes}
        </div>`;
      }).join('')}</div>`;
    } else if (activeCheatTab === 'verbs') {
      const rows = Object.entries(DB.verbs || {}).filter(([k, v]) => !q || k.toLowerCase().includes(q) || v.zh.includes(q) || v.desc.includes(q));
      body.innerHTML = `<div class="cheat-table-wrap"><table class="cheat-table">
        <thead><tr><th>动词</th><th>中文</th><th>默认风险倾向</th><th>常见含义</th></tr></thead>
        <tbody>${rows.map(([k, v]) => `<tr>
          <td><code>${esc(k)}</code></td>
          <td>${esc(v.zh)}</td>
          <td><span class="badge badge-${v.level}">${LEVEL_LABEL[v.level]}</span></td>
          <td class="muted">${esc(v.desc)}</td>
        </tr>`).join('')}</tbody></table></div>`;
    }
  }

  function bindOpenCmdLinks(root) {
    root.querySelectorAll('.js-open-cmd').forEach((a) => {
      a.addEventListener('click', (e) => {
        e.preventDefault();
        openDrawer(a.dataset.cmd);
      });
    });
  }

  /* ===================== Drawer ===================== */
  function openDrawer(name) {
    const cmd = cmdByName.get(name.toLowerCase());
    if (!cmd) return;
    drawerCmd = cmd;
    drawerTab = cmd.curated ? 'zh' : 'en';
    renderDrawerHeader();
    renderDrawerBody();
    $('drawerBackdrop').classList.remove('hidden');
    $('cmdDrawer').classList.remove('hidden');
  }

  function closeDrawer() {
    drawerCmd = null;
    $('drawerBackdrop').classList.add('hidden');
    $('cmdDrawer').classList.add('hidden');
  }

  function syncDrawerButtons() {
    if (!drawerCmd) return;
    const fav = isFav(drawerCmd.name);
    const learned = isLearned(drawerCmd.name);
    $('drawerFavBtn').textContent = fav ? '★' : '☆';
    $('drawerFavBtn').classList.toggle('on', fav);
    $('drawerLearnBtn').textContent = learned ? '✓ 已学会' : '标记已学会';
    $('drawerLearnBtn').classList.toggle('on', learned);
  }

  function renderDrawerHeader() {
    const c = drawerCmd;
    $('drawerName').textContent = c.name;
    const risk = $('drawerRisk');
    risk.className = `badge badge-${c.level}`;
    risk.textContent = LEVEL_LABEL[c.level];

    const ps = $('drawerPs');
    if (c.ps === '5') {
      ps.className = 'badge badge-ps5';
      ps.textContent = '仅 Windows PowerShell 5.1（PS7 已移除）';
    } else if (c.ps === '7') {
      ps.className = 'badge badge-ps7';
      ps.textContent = '仅 PowerShell 7+';
    } else {
      ps.className = 'badge hidden';
    }

    const parts = [`模块：${c.module}`, `分类：${c.category}`];
    if (c.aliases.length) parts.push(`别名：${c.aliases.join(', ')}`);
    if (c.undocumented) parts.push('来源：Windows 内置模块（无 Core 官方文档）');
    $('drawerMeta').textContent = parts.join('  ·  ');

    document.querySelectorAll('.drawer-tab').forEach((t) => {
      t.classList.toggle('active', t.dataset.dtab === drawerTab);
    });
    syncDrawerButtons();
  }

  function renderDrawerBody() {
    const c = drawerCmd;
    const body = $('drawerBody');

    if (drawerTab === 'zh') {
      if (!c.curated) {
        body.innerHTML = `<div class="empty-state" style="margin-bottom:16px;">
          该命令暂未编写中文精讲。你可以先查看右侧「英文原文对照」，或日后在 <code>data/zh/commands-*.yaml</code> 中补充并重新运行 <code>python3 scripts/build.py</code>。
        </div>
        <div class="d-section"><h4>英文简介</h4><p class="d-detail">${esc(c.synopsis || '无')}</p></div>`;
        return;
      }
      const zh = c.zh;
      let html = '';
      html += `<div class="d-section">
        <p class="d-summary">${esc(zh.summary)}</p>
        ${zh.detail ? `<p class="d-detail">${esc(zh.detail)}</p>` : ''}
      </div>`;

      if (zh.notes && zh.notes.length) {
        html += `<div class="d-section"><h4>注意事项 / 易错点</h4><ul class="d-notes">` +
          zh.notes.map((n) => `<li>${fmtInline(n)}</li>`).join('') + `</ul></div>`;
      }

      if (zh.examples && zh.examples.length) {
        html += `<div class="d-section"><h4>常用示例</h4>` + zh.examples.map((ex, i) => `
          <div class="example-card">
            <div class="example-code-row">
              <pre>${esc(ex.code)}</pre>
              <div class="example-btns">
                <button class="btn-ghost btn-sm" data-try-ex="${i}">拆解</button>
                <button class="btn-ghost btn-sm" data-copy-ex="${i}">复制</button>
              </div>
            </div>
            <div class="example-zh">${esc(ex.zh)}</div>
          </div>`).join('') + `</div>`;
      }

      const zhParamEntries = Object.entries(zh.params || {});
      if (zhParamEntries.length) {
        html += `<div class="d-section"><h4>常用参数</h4>` + zhParamEntries.map(([pn, desc]) => {
          const meta = (c.params || []).find((p) => p.name === pn) || {};
          const aliases = (meta.aliases || []).length ? `<span class="alias-mini">别名: ${esc(meta.aliases.join(', '))}</span>` : '';
          const sw = meta.switch ? '<span class="badge badge-mod">开关</span>' : '';
          const pos = meta.position != null ? `<span class="badge badge-mod">位置 ${meta.position}</span>` : '';
          return `<div class="param-item">
            <div class="param-head">
              <span class="param-name">-${esc(pn)}</span>
              ${meta.type ? `<span class="param-type">&lt;${esc(meta.type)}&gt;</span>` : ''}
              ${sw}${pos}${aliases}
            </div>
            <div class="param-desc">${esc(desc)}</div>
          </div>`;
        }).join('') + `</div>`;
      }

      if (zh.related && zh.related.length) {
        html += `<div class="d-section"><h4>相关命令</h4><div class="related-chips">` +
          zh.related.map((r) => `<button class="chip" data-rel="${esc(r)}">${esc(r)}</button>`).join('') +
          `</div></div>`;
      }

      body.innerHTML = html;
      body.querySelectorAll('[data-try-ex]').forEach((b) => {
        b.addEventListener('click', () => {
          const ex = zh.examples[Number(b.dataset.tryEx)];
          closeDrawer();
          switchView('explainer');
          $('cmdInput').value = ex.code;
          runExplain();
          window.scrollTo({ top: 0, behavior: 'smooth' });
        });
      });
      body.querySelectorAll('[data-copy-ex]').forEach((b) => {
        b.addEventListener('click', () => copyText(zh.examples[Number(b.dataset.copyEx)].code));
      });
      body.querySelectorAll('[data-rel]').forEach((b) => {
        b.addEventListener('click', () => openDrawer(b.dataset.rel));
      });
    } else {
      // English official docs tab
      if (c.undocumented) {
        body.innerHTML = `<div class="empty-state">
          该命令属于 Windows 自带扩展模块（${esc(c.module)}），未收录在 <code>MicrosoftDocs/PowerShell-Docs</code> 核心文档仓库中，因此无内置英文原文。
          ${c.syntax && c.syntax.length ? `<pre class="syntax-pre" style="text-align:left;margin-top:12px;">${esc(c.syntax.join('\n'))}</pre>` : ''}
        </div>`;
        return;
      }
      const fmtEn = (t) => fmtInline(String(t || '').replace(/^>\s*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*/gm, '⚠ $1: ').replace(/^>\s?/gm, ''));
      let html = `<div class="d-section">
        <h4>SYNOPSIS ${c.url ? `<a href="${esc(c.url)}" target="_blank" rel="noopener" style="font-size:12px;font-weight:500;margin-left:auto;">打开微软文档 ↗</a>` : ''}</h4>
        <p class="d-summary">${fmtEn(c.synopsis)}</p>
      </div>`;
      if (c.syntax && c.syntax.length) {
        html += `<div class="d-section"><h4>SYNTAX</h4>` +
          c.syntax.map((s) => `<pre class="syntax-pre">${esc(s)}</pre>`).join('') + `</div>`;
      }
      if (c.desc) {
        html += `<div class="d-section"><h4>DESCRIPTION</h4><p class="d-detail">${fmtEn(c.desc)}</p></div>`;
      }
      if (c.examples && c.examples.length) {
        html += `<div class="d-section"><h4>EXAMPLES</h4>` + c.examples.map((ex, i) => `
          <div class="example-card">
            <div style="font-size:12.5px;font-weight:600;margin-bottom:4px;">${esc(ex.title)}</div>
            <div class="example-code-row">
              <pre>${esc(ex.code)}</pre>
              <button class="btn-ghost btn-sm" data-copy-en="${i}">复制</button>
            </div>
            ${ex.text ? `<div class="example-zh">${fmtEn(ex.text)}</div>` : ''}
          </div>`).join('') + `</div>`;
      }
      if (c.params && c.params.length) {
        html += `<div class="d-section"><h4>PARAMETERS (${c.params.length})</h4>` + c.params.map((p) => {
          const flags = [
            p.switch ? 'Switch' : '',
            p.position != null ? `Pos ${p.position}` : '',
            p.required ? 'Required' : '',
            (p.aliases || []).length ? `Aliases: ${p.aliases.join(', ')}` : '',
          ].filter(Boolean).map((x) => `<span class="alias-mini">${esc(x)}</span>`).join('');
          return `<div class="param-item">
            <div class="param-head">
              <span class="param-name">-${esc(p.name)}</span>
              ${p.type ? `<span class="param-type">&lt;${esc(p.type)}&gt;</span>` : ''}
              ${flags}
            </div>
            <div class="param-desc">${fmtEn(p.desc || '')}</div>
          </div>`;
        }).join('') + `</div>`;
      }
      body.innerHTML = html;
      body.querySelectorAll('[data-copy-en]').forEach((b) => {
        b.addEventListener('click', () => copyText(c.examples[Number(b.dataset.copyEn)].code));
      });
    }
  }

  /* ===================== Progress Modal ===================== */
  function openProgressModal() {
    const curatedTotal = DB.stats.curated;
    const learnedCurated = state.learned.filter((n) => {
      const c = cmdByName.get(n.toLowerCase());
      return c && c.curated;
    }).length;
    const pct = curatedTotal ? Math.round((learnedCurated / curatedTotal) * 100) : 0;

    $('progressBody').innerHTML = `
      <div class="stat-grid">
        <div class="stat-box"><div class="stat-val">${learnedCurated}</div><div class="stat-lbl">已学精讲命令</div></div>
        <div class="stat-box"><div class="stat-val">${state.favs.length}</div><div class="stat-lbl">已收藏命令</div></div>
        <div class="stat-box"><div class="stat-val">${pct}%</div><div class="stat-lbl">精讲完成度</div></div>
      </div>
      <div class="muted" style="font-size:12.5px;">进度保存在当前浏览器的 localStorage 中。清理浏览器数据或换电脑前，建议导出备份文件。</div>
      <div class="pbar-track"><div class="pbar-fill" style="width:${pct}%"></div></div>
      <div class="backup-actions">
        <button class="btn-primary" id="exportProgressBtn">导出进度 JSON</button>
        <label class="btn-ghost" style="cursor:pointer;">
          导入进度 JSON
          <input type="file" id="importProgressInput" accept=".json,application/json" style="display:none;" />
        </label>
        <button class="btn-danger-outline" id="resetProgressBtn">重置进度</button>
      </div>
    `;

    $('exportProgressBtn').addEventListener('click', () => {
      const payload = { version: 1, exportedAt: new Date().toISOString(), favs: state.favs, learned: state.learned };
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `ps-explainer-progress-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
      showToast('已导出进度文件');
    });

    $('importProgressInput').addEventListener('change', (e) => {
      const file = e.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        try {
          const data = JSON.parse(reader.result);
          state.favs = Array.isArray(data.favs) ? Array.from(new Set(data.favs)) : [];
          state.learned = Array.isArray(data.learned) ? Array.from(new Set(data.learned)) : [];
          saveState();
          renderLibrary();
          openProgressModal();
          showToast('进度已导入');
        } catch {
          showToast('导入失败：JSON 格式无效');
        }
      };
      reader.readAsText(file, 'utf-8');
    });

    $('resetProgressBtn').addEventListener('click', () => {
      if (!confirm('确定要清空所有收藏和已学会记录吗？')) return;
      state.favs = [];
      state.learned = [];
      saveState();
      renderLibrary();
      openProgressModal();
      showToast('已重置进度');
    });

    $('progressBackdrop').classList.remove('hidden');
    $('progressModal').classList.remove('hidden');
  }

  function closeProgressModal() {
    $('progressBackdrop').classList.add('hidden');
    $('progressModal').classList.add('hidden');
  }

  /* ===================== Init ===================== */
  function init() {
    applyTheme();
    updateProgressUI();
    renderSamples();
    renderCategories();

    const s = DB.stats;
    $('footerStats').textContent =
      `收录 ${s.total} 个 PowerShell 命令（${s.curated} 个中文精讲 / ${s.ps5_only} 个仅 PS 5.1 / ${s.ps7_only} 个仅 PS 7+）· ${s.aliases} 个别名 · ${s.external} 个外部程序`;

    $('brandHome').addEventListener('click', () => switchView('explainer'));
    document.querySelectorAll('.nav-tab').forEach((btn) => {
      btn.addEventListener('click', () => switchView(btn.dataset.view));
    });
    $('themeToggle').addEventListener('click', () => {
      state.theme = state.theme === 'dark' ? 'light' : 'dark';
      applyTheme();
      saveState();
    });

    let debounceTimer = null;
    $('cmdInput').addEventListener('input', () => {
      clearTimeout(debounceTimer);
      debounceTimer = setTimeout(runExplain, 80);
    });
    $('clearInputBtn').addEventListener('click', () => { $('cmdInput').value = ''; runExplain(); $('cmdInput').focus(); });
    $('copyInputBtn').addEventListener('click', () => {
      if ($('cmdInput').value.trim()) copyText($('cmdInput').value.trim());
    });

    $('libSearch').addEventListener('input', renderLibrary);
    $('libSearchClear').addEventListener('click', () => { $('libSearch').value = ''; renderLibrary(); $('libSearch').focus(); });
    $('libFilters').querySelectorAll('button').forEach((btn) => {
      btn.addEventListener('click', () => {
        activeFilter = btn.dataset.filter;
        $('libFilters').querySelectorAll('button').forEach((b) => b.classList.toggle('active', b === btn));
        renderLibrary();
      });
    });

    $('cheatTabs').querySelectorAll('button').forEach((btn) => {
      btn.addEventListener('click', () => {
        activeCheatTab = btn.dataset.cheat;
        $('cheatTabs').querySelectorAll('button').forEach((b) => b.classList.toggle('active', b === btn));
        renderCheatsheet();
      });
    });
    $('cheatSearch').addEventListener('input', renderCheatsheet);

    $('drawerCloseBtn').addEventListener('click', closeDrawer);
    $('drawerBackdrop').addEventListener('click', closeDrawer);
    $('drawerFavBtn').addEventListener('click', () => drawerCmd && toggleFav(drawerCmd.name));
    $('drawerLearnBtn').addEventListener('click', () => drawerCmd && toggleLearned(drawerCmd.name));
    document.querySelectorAll('.drawer-tab').forEach((tab) => {
      tab.addEventListener('click', () => {
        drawerTab = tab.dataset.dtab;
        document.querySelectorAll('.drawer-tab').forEach((t) => t.classList.toggle('active', t === tab));
        renderDrawerBody();
      });
    });

    $('openProgressBtn').addEventListener('click', openProgressModal);
    $('progressCloseBtn').addEventListener('click', closeProgressModal);
    $('progressBackdrop').addEventListener('click', closeProgressModal);

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        closeDrawer();
        closeProgressModal();
      }
    });

    // Seed initial example so the explainer immediately demonstrates its value
    $('cmdInput').value = state.lastInput || SAMPLES[0].cmd;
    runExplain();
  }

  init();
})();
