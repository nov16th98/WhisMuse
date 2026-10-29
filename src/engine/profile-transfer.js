/**
 * PROFILE TRANSFER — xuất/nhập tài khoản kèm profile Orbita (giữ phiên đăng nhập Muse) và proxy.
 * File xuất là 1 zip: manifest.json + profiles/<id>/... + cookies/<id>.json.
 * Cookie Chrome trên Windows mã hoá theo máy (DPAPI) nên copy profile thôi không đủ;
 * cookie đọc qua CDP là plaintext, khi nhập sẽ nạp lại qua CDP trước lần mở Muse đầu tiên.
 */

const { execFile } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const FORMAT = 'whismuse-profiles';
const VERSION = 1;
const TAR = process.platform === 'win32' && fs.existsSync(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe'))
  ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe')
  : 'tar';

// Cache thuần, không cần cho phiên đăng nhập — bỏ để file xuất nhẹ và nhanh
const SKIP_DIRS = new Set([
  'Cache', 'Code Cache', 'GPUCache', 'ShaderCache', 'GrShaderCache', 'GraphiteDawnCache',
  'DawnGraphiteCache', 'DawnWebGPUCache', 'GPUPersistentCache', 'Crashpad', 'BrowserMetrics',
  'component_crx_cache', 'CacheStorage', 'ScriptCache',
]);
// Local State: chứa khoá mã hoá cookie của MÁY NGUỒN (DPAPI) — để nguyên sẽ hỏng cookie ở máy đích.
// Login Data: mật khẩu đã lưu cũng mã hoá theo máy nguồn, vô dụng khi chuyển máy.
const SKIP_FILES = new Set(['Local State', 'chrome_debug.log', 'DevToolsActivePort', 'CrashpadMetrics-active.pma', 'SingletonLock', 'SingletonSocket', 'SingletonCookie', 'LOCK']);
const SKIP_PREFIX = ['Login Data'];

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

function isSkipped(src, root) {
  const rel = path.relative(root, src);
  if (!rel) return false;
  const base = rel.split(path.sep).pop();
  return SKIP_DIRS.has(base) || SKIP_FILES.has(base) || SKIP_PREFIX.some(pre => base.startsWith(pre));
}

// Copy chịu lỗi: file đang bị trình duyệt khoá thì bỏ qua, không làm hỏng cả bản xuất
function copyProfile(src, dst, root, errors) {
  fs.mkdirSync(dst, { recursive: true });
  let entries;
  try { entries = fs.readdirSync(src, { withFileTypes: true }); } catch (e) { errors.push(path.relative(root, src) + ': ' + e.message); return; }
  for (const ent of entries) {
    const s = path.join(src, ent.name), d = path.join(dst, ent.name);
    if (isSkipped(s, root)) continue;
    try {
      if (ent.isDirectory()) copyProfile(s, d, root, errors);
      else if (ent.isFile()) fs.copyFileSync(s, d);
      else if (ent.isSymbolicLink()) fs.symlinkSync(fs.readlinkSync(s), d);
    } catch (e) {
      errors.push(path.relative(root, s) + ': ' + e.message);
    }
  }
}

function runTar(args, opts = {}) {
  return new Promise((resolve, reject) => {
    execFile(TAR, args, { windowsHide: true, maxBuffer: 32 * 1024 * 1024, ...opts }, (err, stdout, stderr) => {
      if (err) return reject(new Error(String(stderr || err.message).trim() || 'Không chạy được tar'));
      resolve(String(stdout || ''));
    });
  });
}

async function exportProfiles({ dest, userData, accounts, settings, readCookies, appVersion = '', log = () => {} }) {
  const staging = fs.mkdtempSync(path.join(os.tmpdir(), 'whismuse-export-'));
  try {
    fs.mkdirSync(path.join(staging, 'profiles'), { recursive: true });
    fs.mkdirSync(path.join(staging, 'cookies'), { recursive: true });
    const rows = [];
    let cookieCount = 0, cookieErrors = 0, loginCount = 0, fileErrors = 0;
    for (const acc of accounts) {
      const src = path.join(userData, 'profiles', acc.id);
      if (fs.existsSync(src)) {
        const errors = [];
        copyProfile(src, path.join(staging, 'profiles', acc.id), src, errors);
        fileErrors += errors.length;
        errors.slice(0, 5).forEach(msg => log(`[Profile] Bỏ qua ${acc.name}/${msg}`));
      }
      try {
        const cookies = await readCookies(acc);
        if (Array.isArray(cookies)) {
          fs.writeFileSync(path.join(staging, 'cookies', acc.id + '.json'), JSON.stringify(cookies));
          cookieCount += cookies.length;
        } else cookieErrors++;
      } catch (e) {
        cookieErrors++;
        log(`[Profile] Không đọc được cookie ${acc.name}: ${e.message}`);
      }
      if (acc.loggedIn === true) loginCount++;
      rows.push({
        id: acc.id, name: acc.name, enabled: acc.enabled !== false, threads: acc.threads || 1,
        proxy: acc.proxy || '', proxyAuto: acc.proxyAuto || '', loggedIn: acc.loggedIn === true,
        // đăng nhập tự động: email + khoá 2FA + link đọc mã OTP (file xuất là file mật, đừng chia sẻ)
        email: acc.email || '', totpSecret: acc.totpSecret || '', otpUrl: acc.otpUrl || '',
      });
    }
    fs.writeFileSync(path.join(staging, 'manifest.json'), JSON.stringify({
      format: FORMAT, version: VERSION, exportedAt: Date.now(), platform: process.platform, appVersion,
      settings: { proxies: String(settings?.proxies || ''), proxyType: settings?.proxyType || 'auto', usePool: Boolean(settings?.usePool) },
      accounts: rows,
    }, null, 1));
    fs.rmSync(dest, { force: true });
    await runTar(['-a', '-c', '-f', dest, '-C', staging, '.']);
    return { accounts: rows.length, loggedIn: loginCount, cookies: cookieCount, cookieErrors, fileErrors, bytes: fs.statSync(dest).size };
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
}

async function importProfiles({ file, userData, resolveId }) {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'whismuse-import-'));
  try {
    const names = (await runTar(['-tf', file])).split(/\r?\n/).filter(Boolean);
    for (const name of names) {
      const norm = name.replace(/\\/g, '/');
      if (norm.startsWith('/') || /^[A-Za-z]:/.test(norm) || norm.split('/').includes('..')) {
        throw new Error('File nén không hợp lệ (đường dẫn lạ).');
      }
    }
    await runTar(['-xf', file, '-C', work]);
    const manifestFile = path.join(work, 'manifest.json');
    if (!fs.existsSync(manifestFile)) throw new Error('File không phải bản xuất profile của WhisMuse (thiếu manifest.json).');
    let manifest;
    try { manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8')); } catch { throw new Error('manifest.json trong file bị hỏng.'); }
    if (manifest?.format !== FORMAT) throw new Error('File không phải bản xuất profile của WhisMuse.');
    if (Number(manifest.version) > VERSION) throw new Error('Bản xuất thuộc phiên bản app mới hơn — cập nhật app rồi nhập lại.');
    const list = Array.isArray(manifest.accounts) ? manifest.accounts : [];
    const out = [];
    let cookies = 0;
    for (const row of list) {
      const srcId = String(row?.id || '');
      if (!ID_RE.test(srcId)) continue;
      const id = resolveId(srcId);
      const srcProfile = path.join(work, 'profiles', srcId);
      if (fs.existsSync(srcProfile)) fs.cpSync(srcProfile, path.join(userData, 'profiles', id), { recursive: true });
      const cookieFile = path.join(work, 'cookies', srcId + '.json');
      if (fs.existsSync(cookieFile)) {
        try {
          const items = JSON.parse(fs.readFileSync(cookieFile, 'utf8'));
          if (Array.isArray(items) && items.length) {
            fs.mkdirSync(path.join(userData, 'pending-cookies'), { recursive: true });
            fs.writeFileSync(path.join(userData, 'pending-cookies', id + '.json'), JSON.stringify(items));
            cookies += items.length;
          }
        } catch {}
      }
      out.push({
        id, name: String(row.name || `Tài khoản ${out.length + 1}`).slice(0, 300), enabled: row.enabled !== false,
        threads: row.threads, proxy: String(row.proxy || ''), proxyAuto: String(row.proxyAuto || ''),
        email: String(row.email || '').slice(0, 200), totpSecret: String(row.totpSecret || '').slice(0, 200),
        otpUrl: String(row.otpUrl || '').slice(0, 500),
      });
    }
    if (!out.length) throw new Error('Bản xuất không có tài khoản hợp lệ.');
    return { accounts: out, settings: manifest.settings || {}, cookies, exportedAt: Number(manifest.exportedAt) || 0 };
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

module.exports = { exportProfiles, importProfiles, FORMAT, VERSION };
