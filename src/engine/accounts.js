/**
 * ACCOUNT STORE — các tài khoản Muse + cài đặt chạy song song, lưu ở userData/accounts.json.
 * Mỗi tài khoản 1 Chrome riêng, profile userData/profiles/<id>. 'default' là profile của Đợt 1.
 */

const { EventEmitter } = require('events');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

const DEFAULT_SETTINGS = { maxAccounts: 2, totalThreads: 2, mode: 'rotate', useTopup: true, keepGoing: false, proxies: '', proxyType: 'auto', usePool: false };
const clamp = (v, lo, hi, def) => Math.min(Math.max(parseInt(v, 10) || def, lo), hi);

function cleanSettings(s = {}) {
  return {
    maxAccounts: clamp(s.maxAccounts ?? DEFAULT_SETTINGS.maxAccounts, 1, 20, 1),
    totalThreads: clamp(s.totalThreads ?? DEFAULT_SETTINGS.totalThreads, 1, 50, 1),
    mode: s.mode === 'sequential' ? 'sequential' : 'rotate',
    useTopup: s.useTopup ?? DEFAULT_SETTINGS.useTopup,
    keepGoing: s.keepGoing ?? DEFAULT_SETTINGS.keepGoing,
    proxies: String(s.proxies ?? '').slice(0, 20000), // mỗi dòng 1 proxy, xem engine/proxy.js
    usePool: Boolean(s.usePool ?? String(s.proxies ?? '').trim()), // công tắc kho proxy dự phòng; bản cũ đã có danh sách → coi như bật
    proxyType: ['auto', 'http', 'https', 'socks5'].includes(s.proxyType) ? s.proxyType : 'auto', // loại proxy áp dụng cho cả kho
  };
}

function cleanAccount(a) {
  return {
    id: a.id, name: String(a.name || a.id).slice(0, 300), enabled: a.enabled !== false,
    threads: clamp(a.threads ?? 1, 1, 5, 1), loggedIn: a.loggedIn ?? null, quota: a.quota || null, lastUsedAt: a.lastUsedAt || 0,
    // proxy: '' = tự chọn trong danh sách, 'none' = không dùng, còn lại = 1 dòng proxy cố định; proxyAuto = proxy đang được tự chọn (giữ cố định)
    proxy: String(a.proxy || '').slice(0, 300), proxyAuto: String(a.proxyAuto || '').slice(0, 300),
    // email + khoá 2FA TOTP để tự đăng nhập; khoá chỉ ở main, không gửi sang giao diện
    email: String(a.email || '').trim().toLowerCase().slice(0, 200),
    totpSecret: String(a.totpSecret || '').replace(/[\s-]/g, '').toUpperCase().slice(0, 200),
    // link đọc mã OTP của web khác (vd https://otp.haiproxy.top/read?email=...&key=...)
    otpUrl: String(a.otpUrl || '').trim().slice(0, 500)
  };
}

class AccountStore extends EventEmitter {
  constructor(dir) {
    super();
    this.file = path.join(dir, 'accounts.json');
    let data = {};
    try { data = JSON.parse(fs.readFileSync(this.file, 'utf8')) || {}; } catch {}
    this.settings = cleanSettings(data.settings);
    this.accounts = (Array.isArray(data.accounts) ? data.accounts : []).filter(a => a && typeof a.id === 'string' && a.id).map(cleanAccount);
    if (!this.accounts.length) this.accounts = [cleanAccount({ id: 'default', name: 'Tài khoản 1' })];
  }

  changed() {
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => this.flush(), 200);
    this.emit('change');
  }

  flush() {
    clearTimeout(this.saveTimer);
    const tmp = this.file + '.tmp';
    try {
      fs.writeFileSync(tmp, JSON.stringify({ settings: this.settings, accounts: this.accounts }, null, 1));
      fs.renameSync(tmp, this.file);
    } catch (e) {
      console.error('[AccountStore] Không ghi được accounts.json:', e.message);
    }
  }

  list() { return this.accounts; }
  get(id) { return this.accounts.find(a => a.id === id); }

  add(name) {
    const acc = cleanAccount({ id: 'acc_' + crypto.randomBytes(4).toString('hex'), name: String(name || '').trim() || `Tài khoản ${this.accounts.length + 1}` });
    this.accounts.push(acc);
    this.changed();
    return acc;
  }

  // Nhập từ file xuất profile: loggedIn để null cho app tự dò lại sau khi nạp cookie
  importMany(rows = []) {
    const added = rows.map(r => cleanAccount({ id: r.id, name: r.name, enabled: r.enabled, threads: r.threads, proxy: r.proxy, proxyAuto: r.proxyAuto, email: r.email, totpSecret: r.totpSecret, otpUrl: r.otpUrl }));
    if (added.length) {
      this.accounts.push(...added);
      this.changed();
    }
    return added;
  }

  update(id, patch) {
    const i = this.accounts.findIndex(a => a.id === id);
    if (i < 0) return null;
    this.accounts[i] = cleanAccount({ ...this.accounts[i], ...patch, id });
    this.changed();
    return this.accounts[i];
  }

  remove(id) {
    if (!this.get(id)) return false;
    this.accounts = this.accounts.filter(a => a.id !== id);
    this.changed();
    return true;
  }

  setSettings(patch) {
    this.settings = cleanSettings({ ...this.settings, ...patch });
    this.changed();
    return this.settings;
  }
}

module.exports = { AccountStore, DEFAULT_SETTINGS };
