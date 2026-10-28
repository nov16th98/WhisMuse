/**
 * TÀI KHOẢN — danh sách tài khoản Muse (mỗi cái 1 Chrome), cài đặt chia việc, chip trạng thái trên thanh trên.
 * Main gửi lại toàn bộ danh sách qua accounts-update mỗi khi có gì đổi.
 */
(function () {
  'use strict';
  const { api, $, escapeHtml, fmtDate, fmtTime, chip, toast, setBlocked } = window.App;
  if (!api) return;

  const list = $('acc-list');
  const accMax = $('acc-max');
  const accTotal = $('acc-total');
  const accMode = $('acc-mode');
  const accTopup = $('acc-topup');
  const accKeep = $('acc-keep');
  const accProxies = $('acc-proxies');
  const accPool = $('acc-pool');
  const accProxyType = $('acc-proxy-type');
  let view = { accounts: [], settings: {}, running: {}, proxies: [] };
  // [tone, chữ] của 1 tài khoản — dùng cho chip thanh trên và dòng trong tab
  function state(a) {
    const n = view.running[a.id] || 0;
    if (!a.enabled) return ['muted', 'Tắt'];
    if (a.loggedIn === false) return ['warn', 'Chưa đăng nhập'];
    if (n) return ['live', `Đang chạy ${n}`];
    if (a.pausedUntil) return ['danger', `Nghỉ – hết hạn mức${a.pausedUntil < 9e15 ? ` (tới ${fmtDate(a.pausedUntil)})` : ''}`];
    return ['ok', 'Rảnh'];
  }

  // Thanh trên: 1 nút tóm tắt, bấm mở danh sách từng tài khoản
  function renderChips() {
    const st = view.accounts.map(state);
    const run = st.filter(([t]) => t === 'live').length, ready = st.filter(([t]) => t === 'ok').length;
    const [tone, text] = run ? ['live', `${run} đang chạy`] : ready ? ['ok', `${ready}/${st.length} rảnh`] : ['warn', 'không có TK rảnh'];
    $('acc-sum').innerHTML = `${chip(tone, `Tài khoản: ${text}`)}<svg class="acc-menu-caret" viewBox="0 0 12 12" width="12" height="12"><path d="M3 4.5l3 3 3-3" fill="none" stroke="currentColor" stroke-width="1.6"/></svg>`;
    $('acc-chips').innerHTML = view.accounts.map((a, i) => chip(st[i][0], `${a.name}: ${st[i][1]}`, `${a.name}: ${st[i][1]}`)).join('');
  }
  const accMenu = $('acc-menu');
  document.addEventListener('click', e => { if (accMenu.open && !accMenu.contains(e.target)) accMenu.open = false; });
  $('acc-menu-manage').addEventListener('click', () => { accMenu.open = false; window.App.goTab('tab-accounts'); });

  // Số API (topupBalance) khác đơn vị số Muse hiện: 40.000.000 ↔ "còn 1 tỷ token" trên trang Muse → nhân 25.
  // ponytail: tỷ lệ suy từ 1 ảnh chụp, Muse đổi đơn vị thì sửa hằng số này.
  const TOKEN_PER_UNIT = 25;
  const fmtTokens = n => new Intl.NumberFormat('vi', { notation: 'compact', compactDisplay: 'long', maximumFractionDigits: 2 }).format(n * TOKEN_PER_UNIT);

  // Hạn mức gọn 1 dòng: thanh mảnh + % · đặt lại · token; chi tiết ở tooltip
  function quotaHtml(q) {
    if (!q) return '<div class="muted small">Chưa có số liệu hạn mức</div>';
    const tone = q.pct >= 100 ? 'danger' : q.pct >= 80 ? 'warn' : '';
    const token = q.topupLeft != null ? `token ${fmtTokens(q.topupBalance)} (${Math.round(q.topupLeft * 100)}%)` : '';
    const tip = [q.tier, q.resetsAt && `Đặt lại ${fmtDate(q.resetsAt)}`, token && `Token bổ sung còn ${fmtTokens(q.topupBalance)}`, `kiểm tra ${fmtTime(q.checkedAt)}`].filter(Boolean).join(' · ');
    return `<div class="acc-q" title="${escapeHtml(tip)}">
      <div class="quota-bar"><i style="width:${Math.min(100, Math.max(0, q.pct))}%"${tone ? ` data-tone="${tone}"` : ''}></i></div>
      <div class="small"><strong>${Math.round(q.pct)}%</strong><span class="muted">${q.resetsAt ? ` · đặt lại ${fmtDate(q.resetsAt)}` : ''}${token ? ` · ${token}` : ''}</span></div></div>`;
  }

  // Dòng proxy tài khoản đang được gán (cố định hoặc tự chọn)
  const proxyOf = a => (a.proxy === 'none' ? '' : a.proxy || a.proxyAuto || '');
  const labelOf = line => view.proxies.find(p => p.line === line)?.label || line.replace(/^.*@/, '').split(':').slice(0, 2).join(':');
  // Ô proxy riêng của tài khoản: gõ/dán proxy hoặc chọn từ kho; trống = tự lấy từ kho (kho trống = không proxy)
  function proxyRow(a) {
    const pool = view.proxies.filter(p => !p.error);
    const f = a.proxyFixed, h = f?.health;
    const [tone, text] = a.proxy === 'none' ? ['muted', 'không dùng proxy']
      : f ? (f.error ? ['danger', f.error] : !h ? ['muted', 'chưa kiểm tra'] : h.ok ? ['ok', `sống · ${h.ms}ms`] : ['danger', `chết · ${h.error}`])
      : pool.length ? ['muted', `tự lấy từ kho${a.proxyAuto ? `: ${labelOf(a.proxyAuto)}` : ''}`] : ['muted', 'không dùng proxy'];
    const val = a.proxy === 'none' ? '' : a.proxy || '';
    const ph = pool.length ? 'Trống = tự lấy từ kho proxy · bấm để chọn' : 'ip:port hoặc ip:port:user:pass — trống = không dùng proxy';
    return `
        <div class="acc-proxy-row">
          <span class="muted small">Proxy</span>
          <input class="input mono" data-f="proxy" list="acc-proxy-pool" value="${escapeHtml(val)}" placeholder="${escapeHtml(ph)}" spellcheck="false" autocomplete="off"
            title="Proxy riêng của tài khoản này — đổi thì trình duyệt (nếu đang rảnh) mở lại với proxy mới">
          <button class="btn-ghost btn-sm" data-act="proxy-check">Kiểm tra</button>
          <button class="btn-ghost btn-sm" data-act="proxy-pick"${pool.length ? '' : ' disabled'} title="Tự lấy 1 proxy còn sống, ít tài khoản dùng nhất trong danh sách">Lấy từ kho</button>
          <span class="small">${chip(tone, text)}${a.proxyNow ? ` <span class="muted">· đang qua ${escapeHtml(a.proxyNow)}</span>` : ''}</span>
        </div>`;
  }

  function renderProxies() {
    $('acc-proxy-status').innerHTML = view.proxies.map(p => {
      const h = p.health, users = view.accounts.filter(a => proxyOf(a) === p.line).map(a => escapeHtml(a.name)).join(', ');
      const [tone, text] = p.error ? ['danger', p.error] : !h ? ['muted', 'chưa kiểm tra'] : h.ok ? ['ok', `sống · ${h.ms}ms`] : ['danger', `chết · ${h.error}`];
      return `<span>${chip(tone, `${p.label}: ${text}`)}${users ? ` <span class="muted">→ ${users}</span>` : ''}</span>`;
    }).join('');
  }
  // Bảng proxy đã lưu: dòng · loại · trạng thái · tài khoản đang dùng · gán/xoá
  function renderProxyTable() {
    const box = $('acc-proxy-list');
    if (!box) return;
    const rows = view.proxies || [];
    if (!rows.length) { box.innerHTML = '<div class="small muted" style="padding:10px 12px">Chưa có proxy nào trong kho — dán danh sách proxy ở ô phía trên.</div>'; return; }
    box.innerHTML = `<table><thead><tr><th>Proxy</th><th>Loại</th><th>Trạng thái</th><th>Đang dùng</th><th></th></tr></thead><tbody>${rows.map(p => {
      const h = p.health, users = view.accounts.filter(a => proxyOf(a) === p.line).map(a => escapeHtml(a.name)).join(', ');
      const [tone, text] = p.error ? ['danger', p.error] : !h ? ['muted', 'chưa kiểm tra'] : h.ok ? ['ok', `sống · ${h.ms}ms`] : ['danger', `chết · ${h.error}`];
      return `<tr data-line="${escapeHtml(p.line)}">
        <td class="pt-line" title="${escapeHtml(p.line)}">${escapeHtml(p.label)}</td>
        <td>${escapeHtml((p.scheme || 'http').toUpperCase())}</td>
        <td>${chip(tone, text)}</td>
        <td>${users ? `<span class="muted">${users}</span>` : '<span class="muted">—</span>'}</td>
        <td class="pt-acts"><button class="btn-ghost btn-sm" data-pact="assign">Gán</button> <button class="btn-danger btn-sm" data-pact="del">Xoá</button></td>
      </tr>`;
    }).join('')}</tbody></table>`;
  }

  function renderList() {
    list.innerHTML = view.accounts.map(a => {
      const [tone, text] = state(a);
      const busy = Boolean(view.running[a.id]);
      return `
      <div class="card acc-row" data-id="${escapeHtml(a.id)}">
        <label class="switch" title="Bật / tắt tài khoản"><input type="checkbox" data-f="enabled"${a.enabled ? ' checked' : ''}><span></span></label>
        <input class="input acc-nm" data-f="name" value="${escapeHtml(a.name)}" title="Sửa tên">
        <span class="small">${chip(tone, text)}</span>
        ${quotaHtml(a.quota)}
        <select class="select" data-f="threads" title="Số luồng của tài khoản này">${[1, 2, 3, 4, 5].map(n => `<option value="${n}"${n === a.threads ? ' selected' : ''}>${n} luồng</option>`).join('')}</select>
        <div class="acc-acts">
          ${a.loggedIn ? '<button class="btn-ghost btn-sm" data-act="show">Hiện trình duyệt</button>' : '<button class="btn btn-sm" data-act="login">Đăng nhập</button>'}
          <button class="btn-ghost btn-sm" data-act="quota"${a.loggedIn ? '' : ' disabled'}>Hạn mức</button>
          <button class="btn-ghost btn-sm" data-act="logout"${a.loggedIn && !busy ? '' : ' disabled'}>Đăng xuất</button>
          <button class="btn-danger btn-sm" data-act="remove"${busy || view.accounts.length < 2 ? ' disabled' : ''}>Xoá</button>
        </div>${proxyRow(a)}
      </div>`;
    }).join('');
  }

  // Ô đang gõ không bị ghi đè khi main gửi cập nhật
  const typing = el => document.activeElement === el;
  function renderSettings() {
    const s = view.settings;
    if (!typing(accMax)) accMax.value = s.maxAccounts ?? '';
    if (!typing(accTotal)) accTotal.value = s.totalThreads ?? '';
    accMode.querySelectorAll('.seg-btn').forEach(b => b.classList.toggle('active', b.dataset.mode === s.mode));
    accTopup.checked = Boolean(s.useTopup);
    accKeep.checked = Boolean(s.keepGoing);
    accPool.checked = Boolean(s.usePool);
    if (!typing(accProxies)) accProxies.value = s.proxies ?? '';
    if (accProxyType) accProxyType.value = ['auto', 'http', 'https', 'socks5'].includes(s.proxyType) ? s.proxyType : 'auto';
  }

  let pending = false;
  function render(v) { if (v) view = v;
    renderChips();
    renderSettings();
    renderProxies();
    setBlocked(view.blocked);
    // Đang sửa tên / proxy thì để sau khi rời ô mới vẽ lại
    if (list.contains(document.activeElement) && ['name', 'proxy'].includes(document.activeElement.dataset.f)) { pending = true; return; }
    renderList();
    renderProxyTable();
  }
  list.addEventListener('focusout', () => { if (pending) { pending = false; setTimeout(renderList); } });

  list.addEventListener('change', async e => {
    const f = e.target.dataset.f;
    const id = e.target.closest('[data-id]')?.dataset.id;
    if (!f || !id) return;
    const value = f === 'enabled' ? e.target.checked : f === 'threads' ? Number(e.target.value) : e.target.value.trim();
    if (f === 'name' && !value) return render();
    await api.updateAccount(id, { [f]: value });
  });

  list.addEventListener('click', async e => {
    const btn = e.target.closest('[data-act]');
    if (!btn) return;
    const id = btn.closest('[data-id]').dataset.id;
    const acc = view.accounts.find(a => a.id === id);
    const act = btn.dataset.act;
    if (act === 'proxy-pick') {
      btn.disabled = true;
      try {
        const r = await api.pickProxyFor(id);
        if (!r?.ok) return toast(r?.error || 'Không lấy được proxy.', 'danger');
        toast('Đã lấy proxy ' + r.proxy + ' cho ' + acc.name + '.', 'ok');
        render(r.view);
      } finally { btn.disabled = false; }
    }
    if (act === 'proxy-check') {
      btn.disabled = true;
      await api.updateAccount(id, { proxy: btn.parentElement.querySelector('[data-f="proxy"]').value.trim() }); // vừa gõ chưa rời ô thì lưu trước
      return render(await api.checkProxies());
    }
    if (act === 'login') { await api.loginAccount(id); toast(`Đã mở trình duyệt của ${acc.name}. Đăng nhập Muse trong cửa sổ đó.`, 'info'); }
    if (act === 'show' && !await api.showAccount(id)) toast('Không mở được trình duyệt của tài khoản này.', 'danger');
    if (act === 'quota') { btn.disabled = true; render(await api.checkQuota(id)); }
    if (act === 'logout') {
      if (!confirm(`Đăng xuất ${acc.name}? Muốn dùng lại phải đăng nhập lại.`)) return;
      const r = await api.logoutAccount(id);
      toast(r?.ok ? `Đã đăng xuất ${acc.name}.` : r?.error || 'Không đăng xuất được.', r?.ok ? 'ok' : 'danger');
    }
    if (act === 'remove') {
      if (!confirm(`Xoá ${acc.name}? Phiên đăng nhập trình duyệt của tài khoản này sẽ được đưa vào Thùng rác.`)) return;
      const r = await api.removeAccount(id);
      toast(r?.ok ? `Đã xoá ${acc.name}.` : r?.error || 'Không xoá được.', r?.ok ? 'ok' : 'danger');
    }
  });

  const saveSettings = patch => api.saveAccountSettings(patch).then(() => api.listAccounts()).then(render); // cài đặt đổi → tải lại view (proxies tính theo usePool)
  accMax.addEventListener('change', () => saveSettings({ maxAccounts: Number(accMax.value) }));
  accTotal.addEventListener('change', () => saveSettings({ totalThreads: Number(accTotal.value) }));
  accMode.addEventListener('click', e => { const b = e.target.closest('[data-mode]'); if (b) saveSettings({ mode: b.dataset.mode }); });
  accPool.addEventListener('change', () => saveSettings({ usePool: accPool.checked })); // công tắc kho proxy dự phòng
  accTopup.addEventListener('change', () => saveSettings({ useTopup: accTopup.checked }));
  accKeep.addEventListener('change', () => saveSettings({ keepGoing: accKeep.checked }));
  if (accProxyType) accProxyType.addEventListener('change', () => saveSettings({ proxyType: accProxyType.value }).then(() => api.listAccounts()).then(render));
  accProxies.addEventListener('change', () => saveSettings({ proxies: accProxies.value }).then(() => api.listAccounts()).then(render));

  // Khoá nút tới khi thêm xong: bấm 2 lần không ra 2 tài khoản / 2 Chrome
  $('acc-add').addEventListener('click', async e => {
    const btn = e.currentTarget;
    btn.disabled = true;
    try {
      const acc = await api.addAccount(`Tài khoản ${view.accounts.length + 1}`);
      toast(`Đã thêm ${acc?.name || 'tài khoản'}. Trình duyệt mới đã mở, đăng nhập Muse trong đó.`, 'ok');
    } finally { btn.disabled = false; }
  });
  const busyBtn = async (btn, fn) => { btn.disabled = true; try { render(await fn()); } finally { btn.disabled = false; } };
  $('acc-check-login').addEventListener('click', e => busyBtn(e.currentTarget, () => api.checkLogins()));
  $('acc-check-quota').addEventListener('click', e => busyBtn(e.currentTarget, () => api.checkQuota()));
  $('acc-proxy-check').addEventListener('click', e => busyBtn(e.currentTarget, async () => {
    await saveSettings({ proxies: accProxies.value, ...(accProxyType ? { proxyType: accProxyType.value } : {}) }); // vừa gõ chưa rời ô thì lưu trước
    const v = await api.checkProxies();
    const c = v?.proxyCheck;
    if (!c || !c.total) toast('Chưa có proxy nào để kiểm tra — dán proxy vào ô "Danh sách proxy" rồi bấm lại.', 'warn');
    else toast('Đã kiểm tra ' + c.checked + '/' + c.total + ' proxy: ' + c.alive + ' sống, ' + c.dead + ' chết' + (c.invalid ? ', ' + c.invalid + ' sai định dạng' : '') + '.', c.alive ? 'ok' : 'danger');
    return v;
  }));
  // Bảng proxy: Gán vào tài khoản / Xoá khỏi kho
  $('acc-proxy-list').addEventListener('click', async e => {
    const btn = e.target.closest('[data-pact]');
    if (!btn) return;
    const line = btn.closest('[data-line]')?.dataset.line;
    if (!line) return;
    if (btn.dataset.pact === 'del') {
      const keep = (view.proxies || []).map(p => p.line).filter(l => l !== line).join('\n');
      await saveSettings({ proxies: keep });
      render(await api.listAccounts());
      return toast('Đã xoá proxy khỏi kho.', 'ok');
    }
    if (btn.dataset.pact === 'assign') {
      const acc = (view.accounts || []).find(a => a.enabled) || view.accounts[0];
      if (!acc) return toast('Không có tài khoản để gán.', 'danger');
      await api.updateAccount(acc.id, { proxy: line });
      render(await api.listAccounts());
      toast(`Đã gán proxy cho ${acc.name}.`, 'ok');
    }
  });

  api.onAccountsUpdate(render);
  document.addEventListener('app:tab', e => { if (e.detail === 'tab-accounts') api.listAccounts().then(render); });
  api.listAccounts().then(render);
})();
