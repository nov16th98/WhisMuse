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
  let view = { accounts: [], settings: {}, running: {}, proxies: [], logins: {} };
  // Chip ngắn cho dòng tài khoản; tooltip giữ câu đầy đủ do main gửi
  const LOGIN_LABEL = {
    start: 'Đang đăng nhập', email: 'Điền email', code: 'Lấy mã email', account: 'Chọn tài khoản',
    method: 'Chọn 2FA', totp: 'Điền mã 2FA', checkpoint: 'Chờ CAPTCHA', manual: 'Đăng nhập tay',
    continue: 'Tiếp tục', open: 'Mở đăng nhập', done: 'Đã đăng nhập', timeout: 'Hết giờ', error: 'Đăng nhập lỗi',
  };
  // [tone, chữ ngắn, chữ đầy đủ] của 1 tài khoản — dùng cho chip thanh trên và dòng trong tab
  function state(a) {
    const lg = view.logins?.[a.id];
    if (lg) return [lg.tone || 'live', LOGIN_LABEL[lg.step] || 'Đang đăng nhập', lg.text || ''];
    const n = view.running[a.id] || 0;
    if (!a.enabled) return ['muted', 'Tắt'];
    if (a.loggedIn === false) return ['warn', 'Chưa đăng nhập'];
    if (n) return ['live', `Đang chạy ${n}`];
    if (a.pausedUntil) return ['danger', `Nghỉ – hạn mức${a.pausedUntil < 9e15 ? ` (tới ${fmtDate(a.pausedUntil)})` : ''}`];
    return ['ok', 'Rảnh'];
  }

  // Thanh trên: 1 nút tóm tắt, bấm mở danh sách từng tài khoản
  function renderChips() {
    const st = view.accounts.map(state);
    const run = st.filter(([t]) => t === 'live').length, ready = st.filter(([t]) => t === 'ok').length;
    const [tone, text] = run ? ['live', `${run} đang chạy`] : ready ? ['ok', `${ready}/${st.length} rảnh`] : ['warn', 'không có TK rảnh'];
    $('acc-sum').innerHTML = `${chip(tone, `Tài khoản: ${text}`)}<svg class="acc-menu-caret" viewBox="0 0 12 12" width="12" height="12"><path d="M3 4.5l3 3 3-3" fill="none" stroke="currentColor" stroke-width="1.6"/></svg>`;
    $('acc-chips').innerHTML = view.accounts.map((a, i) => chip(st[i][0], `${a.name}: ${st[i][1]}`, `${a.name}: ${st[i][2] || st[i][1]}`)).join('');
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

  // Nhãn ngắn của dòng proxy trong danh sách đã lưu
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

  function renderList() {
    list.innerHTML = view.accounts.map(a => {
      const [tone, text, full] = state(a);
      const busy = Boolean(view.running[a.id]);
      const logging = Boolean(view.logins?.[a.id]);
      return `
      <div class="card acc-row" data-id="${escapeHtml(a.id)}">
        <label class="switch" title="Bật / tắt tài khoản"><input type="checkbox" data-f="enabled"${a.enabled ? ' checked' : ''}><span></span></label>
        <div class="acc-nm-box">
          <input class="input acc-nm" data-f="name" value="${escapeHtml(a.name)}" title="Sửa tên">
          ${a.email ? `<span class="small muted acc-email" title="${escapeHtml(a.email)}${a.autoLogin ? ' · tự đăng nhập bằng mã email + 2FA TOTP' : ''}">${escapeHtml(a.email)}</span>` : ''}
        </div>
        <span class="small">${chip(tone, text, full)}</span>
        ${quotaHtml(a.quota)}
        <select class="select" data-f="threads" title="Số luồng của tài khoản này">${[1, 2, 3, 4, 5].map(n => `<option value="${n}"${n === a.threads ? ' selected' : ''}>${n} luồng</option>`).join('')}</select>
        <div class="acc-acts">
          ${a.loggedIn || logging ? '<button class="btn-ghost btn-sm" data-act="show">Hiện trình duyệt</button>'
            : `<button class="btn btn-sm" data-act="login" title="${a.autoLogin ? 'Tự lấy mã email trong hộp thư và điền mã 2FA TOTP' : 'Mở trình duyệt để đăng nhập Muse'}">${a.autoLogin ? 'Tự đăng nhập' : 'Đăng nhập'}</button>`}
          <button class="btn-ghost btn-sm" data-act="quota"${a.loggedIn ? '' : ' disabled'}>Hạn mức</button>
          <button class="btn-ghost btn-sm" data-act="logout"${a.loggedIn && !busy && !logging ? '' : ' disabled'}>Đăng xuất</button>
          <button class="btn-danger btn-sm" data-act="remove"${busy || logging ? ' disabled' : ''}>Xoá</button>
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
    setBlocked(view.blocked);
    // Đang sửa tên / proxy thì để sau khi rời ô mới vẽ lại
    if (list.contains(document.activeElement) && ['name', 'proxy'].includes(document.activeElement.dataset.f)) { pending = true; return; }
    renderList();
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
    if (act === 'login') {
      btn.disabled = true;
      const r = await api.loginAccount(id);
      btn.disabled = false;
      if (!r?.ok) return toast(r?.error || 'Không bắt đầu được đăng nhập.', 'danger');
      toast(r.auto
        ? `Đang tự đăng nhập ${acc.name}: lấy mã trong hộp thư rồi điền mã 2FA. Cần xác nhận CAPTCHA thì cửa sổ sẽ tự mở.`
        : `Đã mở trình duyệt của ${acc.name}. Đăng nhập Muse trong cửa sổ đó.`, 'info');
    }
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
  // Xuất/nhập profile: mang tài khoản đã đăng nhập + proxy sang máy khác
  const fmtBytes = n => !n ? '' : n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`;
  const withBusy = async (btn, fn) => {
    const label = btn.textContent;
    btn.disabled = true;
    btn.textContent = 'Đang xử lý…';
    try { return await fn(); } finally { btn.disabled = false; btn.textContent = label; }
  };
  $('acc-export').addEventListener('click', async e => {
    const r = await withBusy(e.currentTarget, () => api.exportProfiles());
    if (r?.canceled) return;
    if (!r?.ok) return toast(r?.error || 'Không xuất được profile.', 'danger');
    const warn = r.cookieErrors ? ` · ${r.cookieErrors} tài khoản lỗi đọc cookie` : '';
    toast(`Đã xuất ${r.accounts} tài khoản (${r.loggedIn} đang đăng nhập), ${r.cookies} cookie${warn}, ${fmtBytes(r.bytes)}: ${r.path} — file chứa phiên đăng nhập & proxy, giữ cẩn thận.`, r.cookieErrors ? 'warn' : 'ok');
  });
  $('acc-import').addEventListener('click', async e => {
    if (!confirm('Nhập tài khoản + phiên đăng nhập + proxy từ file xuất ở máy khác? Tài khoản đang có trên máy này được giữ nguyên.')) return;
    const r = await withBusy(e.currentTarget, () => api.importProfiles());
    if (r?.canceled) return;
    if (!r?.ok) return toast(r?.error || 'Không nhập được profile.', 'danger');
    if (r.view) render(r.view);
    toast(`Đã nhập ${r.accounts} tài khoản${r.cookies ? `, ${r.cookies} cookie` : ''}${r.proxies ? `, thêm ${r.proxies} proxy` : ''}. Đang kiểm tra phiên đăng nhập…`, 'ok');
  });

  // Nhập tài khoản tự đăng nhập: mỗi dòng "email|mã 2FA[|tên]"
  const credDlg = $('acc-cred-dlg'), credInput = $('acc-cred-input'), credErr = $('acc-cred-err');
  $('acc-cred-import').addEventListener('click', () => {
    credInput.value = '';
    credErr.hidden = true;
    credDlg.showModal();
    credInput.focus();
  });
  $('acc-cred-cancel').addEventListener('click', () => credDlg.close());
  $('acc-cred-ok').addEventListener('click', async e => {
    const btn = e.currentTarget;
    const text = credInput.value.trim();
    if (!text) { credErr.textContent = 'Dán danh sách email|mã 2FA trước đã.'; credErr.hidden = false; return; }
    btn.disabled = true;
    try {
      const r = await api.importCredentialAccounts(text);
      if (!r?.ok) { credErr.textContent = r?.error || 'Không nhập được.'; credErr.hidden = false; return; }
      credDlg.close();
      if (r.view) render(r.view);
      const count = `${r.added} tài khoản mới${r.updated ? `, cập nhật ${r.updated}` : ''}`;
      if (r.errors?.length) toast(`Đã nhập ${count} · ${r.errors.length} dòng lỗi: ${r.errors.slice(0, 3).join(' · ')}`, 'warn');
      else toast(`Đã nhập ${count}. Đang tự đăng nhập lần lượt…`, 'ok');
    } finally { btn.disabled = false; }
  });

  // Tiến trình đăng nhập tự động: chỉ toast ở các mốc cần người dùng biết
  api.onLoginProgress(p => {
    if (!p) return;
    const name = view.accounts.find(a => a.id === p.id)?.name || 'Tài khoản';
    if (p.step === 'checkpoint' || p.step === 'manual') toast(`${name}: ${p.text}`, 'warn');
    else if (p.step === 'queue-stopped') toast(p.text, 'warn');
    else if (p.step === 'error') toast(`${name}: ${p.text}`, 'danger');
    else if (p.step === 'timeout') toast(`${name}: ${p.text}`, 'warn');
    else if (p.step === 'done' && p.auto) toast(`${name}: ${p.text}`, 'ok');
  });

  api.onAccountsUpdate(render);
  document.addEventListener('app:tab', e => { if (e.detail === 'tab-accounts') api.listAccounts().then(render); });
  api.listAccounts().then(render);
})();
