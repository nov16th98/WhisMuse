/**
 * MUSE STUDIO PRO - Main Process (Electron for Mac)
 * Điều khiển Main Studio Window, Orbita chạy Muse (CDP) & CRM Server.
 */

const { app, BrowserWindow, ipcMain, shell, dialog, powerSaveBlocker } = require('electron');
const { execFile } = require('child_process');
const path = require('path');
const fs = require('fs');
const https = require('https');
const http = require('http');
const CrmServer = require('./engine/crm-server');
const { scrapeLadiPage } = require('./engine/ladi-crawler');
const { generateScriptsFromProduct } = require('./engine/product-ai');
const configManager = require('./engine/config-manager');
const TaskStore = require('./engine/task-store');
const { Chrome, resolveBrowser } = require('./engine/chrome');
const { MusePage } = require('./engine/muse-page');
const { ensureLogin } = require('./engine/muse-runner');
const { autoLogin } = require('./engine/muse-login');
const { isValidSecret } = require('./engine/totp');
const { AccountStore } = require('./engine/accounts');
const { parseProxy, parseList, checkProxy, pickProxy } = require('./engine/proxy');
const { chromeProxy } = require('./engine/socks-relay');
const { Pool } = require('./engine/pool');
const { StudioStore } = require('./engine/studio-store');
const merger = require('./engine/merge');
const { usable, pausedUntil } = require('./engine/scheduler');
const { fetchFacebookPages, verifyFacebookPageToken, publishFacebookReels } = require('./engine/facebook-poster');
const { exportProfiles, importProfiles } = require('./engine/profile-transfer');

let mainWindow = null;
let crmServer = null;
let taskStore = null;
let accountStore = null;
let pool = null;
let studioStore = null;
const pages = new Map(); // accountId → MusePage (mỗi tài khoản 1 Chrome, profile riêng)

// Bản cho khách (build kèm -c.extraMetadata.edition=customer): không có tab API, không mở cổng 48900
const CUSTOMER = require('./package.json').edition === 'customer';
const IS_MAC = process.platform === 'darwin';
// Thư mục lưu video mặc định: Mac ~/Movies/MuseStudioPro, Windows Videos\MuseStudioPro
const DEFAULT_OUTPUT = path.join(app.getPath('videos'), 'MuseStudioPro');
// Thư mục lưu đổi được trong Cài đặt (user_config.json: outputDir)
function outDir() {
  const dir = configManager.get().outputDir || DEFAULT_OUTPUT;
  try { fs.mkdirSync(dir, { recursive: true }); } catch (e) { console.warn('Không thể tạo thư mục lưu:', e.message); }
  return dir;
}
// Cài đặt chạy task: số lần thử, giới hạn phút ảnh/video
function runConfig() {
  const c = configManager.get();
  const n = (v, lo, hi, def) => Math.min(Math.max(parseInt(v, 10) || def, lo), hi);
  return { outputDir: outDir(), maxAttempts: n(c.maxAttempts, 1, 5, 2), limits: { image: n(c.imageTimeoutMin, 1, 60, 5), video: n(c.videoTimeoutMin, 5, 120, 30) } };
}

function createMainWindow() {
  mainWindow = new BrowserWindow({
    width: 1240,
    height: 840,
    minWidth: 1000,
    minHeight: 680,
    ...(IS_MAC ? { titleBarStyle: 'hiddenInset', vibrancy: 'under-window' }
      : { titleBarStyle: 'hidden', titleBarOverlay: { color: '#06160e', symbolColor: '#e8f0ea', height: 48 } }),
    backgroundColor: '#0a0f1d',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      additionalArguments: [`--mss-edition=${CUSTOMER ? 'customer' : 'pro'}`]
    }
  });

  mainWindow.loadFile(path.join(__dirname, 'ui', 'index.html'));

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

// 3 nút cửa sổ do Windows vẽ đè lên titlebar: nền và ký hiệu phải đổi theo theme,
// nếu không giao diện sáng sẽ lộ dải đen ở góc phải.
const TITLEBAR_OVERLAY = {
  light: { color: '#ffffff', symbolColor: '#0a1317' },
  dark: { color: '#06160e', symbolColor: '#e8f0ea' },
};
ipcMain.on('titlebar-theme', (_event, theme) => {
  if (process.platform !== 'win32' || !mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.setTitleBarOverlay({ ...(TITLEBAR_OVERLAY[theme] || TITLEBAR_OVERLAY.dark), height: 48 });
});

// Muse chạy trong Orbita (profile riêng từng tài khoản, fingerprint GoLogin), điều khiển qua CDP. Mở lười khi cần.
function pageFor(id) {
  // Tài khoản không còn (vừa xoá) → trang "đã xoá": mọi lệnh báo lỗi, không mở Orbita
  const acc = accountStore.get(id);
  if (!acc) return Object.assign(new MusePage(null), { removed: true });
  if (!pages.has(id)) {
    const chrome = new Chrome({
      profileDir: path.join(app.getPath('userData'), 'profiles', id),
      url: 'https://muse.ai',
      profileName: acc.name,
      resolveProxy: () => proxyFor(id),
    });
    // Tài khoản nhập từ máy khác: nạp cookie plaintext vào profile mới trước khi vào Muse
    chrome.beforeNavigate = () => restoreCookies(chrome, id);
    pages.set(id, new MusePage(chrome));
  }
  return pages.get(id);
}

// ---- Xuất/nhập profile: cookie đọc qua CDP (plaintext), nạp lại trước lần mở Muse đầu tiên ----
const pendingCookieFile = id => path.join(app.getPath('userData'), 'pending-cookies', `${id}.json`);

function cleanCookie(c) {
  if (!c || !c.name || !c.domain) return null;
  const out = { name: String(c.name), value: String(c.value ?? ''), domain: String(c.domain), path: String(c.path || '/'), secure: Boolean(c.secure), httpOnly: Boolean(c.httpOnly) };
  if (Number.isFinite(c.expires) && c.expires > 0) out.expires = c.expires;
  if (c.sameSite === 'Strict' || c.sameSite === 'Lax' || c.sameSite === 'None') out.sameSite = c.sameSite;
  return out;
}

async function restoreCookies(chrome, id) {
  const file = pendingCookieFile(id);
  if (!fs.existsSync(file)) return;
  let items;
  try { items = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { fs.rmSync(file, { force: true }); return; }
  const cookies = (Array.isArray(items) ? items : []).map(cleanCookie).filter(Boolean);
  if (!cookies.length) { fs.rmSync(file, { force: true }); return; }
  try {
    try { await chrome.cmd('Network.setCookies', { cookies }, chrome.sessionId); }
    catch { await chrome.cmd('Network.enable', {}, chrome.sessionId); await chrome.cmd('Network.setCookies', { cookies }, chrome.sessionId); }
    fs.rmSync(file, { force: true });
    console.log(`[Main] Đã khôi phục ${cookies.length} cookie cho tài khoản ${id}`);
  } catch (e) {
    console.warn(`[Main] Khôi phục cookie ${id} lỗi:`, e.message);
  }
}

async function readCookies(id) {
  const get = async chrome => (await chrome.cmd('Storage.getCookies')).cookies || [];
  if (!fs.existsSync(path.join(app.getPath('userData'), 'profiles', id))) return [];
  const existing = pages.get(id)?.chrome;
  if (existing?.running) return get(existing);
  if (existing && (existing.proc || existing.starting)) { await existing.start(); return get(existing); }
  const acc = accountStore.get(id);
  const chrome = new Chrome({
    profileDir: path.join(app.getPath('userData'), 'profiles', id),
    url: 'about:blank',
    profileName: acc?.name || '',
    skipPrepare: true,
  });
  try {
    await chrome.start();
    return await get(chrome);
  } finally {
    await chrome.close().catch(() => {});
  }
}

// Kho proxy dự phòng: tắt công tắc thì coi như kho trống
const poolText = () => (accountStore.settings.usePool ? accountStore.settings.proxies : '');
const poolScheme = () => (accountStore.settings.usePool ? accountStore.settings.proxyType || 'auto' : 'auto');
// Danh sách proxy đã lưu (bảng kho + kiểm tra) luôn đọc từ settings — công tắc chỉ quyết định có tự lấy proxy hay không
const savedProxies = () => parseList(accountStore.settings.proxies, accountStore.settings.proxyType || 'auto');
// PROXY — kết quả kiểm tra gần nhất: dòng proxy → { ok, ms, error, checkedAt }
const proxyHealth = new Map();
const deadProxies = () => new Set([...proxyHealth].filter(([, h]) => !h.ok).map(([line]) => line));
const testProxy = async p => { const h = { ...await checkProxy(p), checkedAt: Date.now() }; proxyHealth.set(p.line, h); pushStatus(); return h; };

// Mỗi lần mở Chrome của tài khoản: chọn proxy (giữ cố định), thử nhanh; chết → đánh dấu, tự chọn cái khác
async function proxyFor(id) {
  const acc = accountStore.get(id);
  if (!acc) return null;
  for (;;) {
    const { proxy, auto } = pickProxy(acc, accountStore.list(), poolText(), deadProxies(), poolScheme());
    if (!proxy) return null;
    if (!acc.proxy && auto !== acc.proxyAuto) accountStore.update(id, { proxyAuto: auto }); // lưu để tài khoản khác thấy proxy này đã có người dùng
    const h = await testProxy(proxy);
    if (h.ok) return chromeProxy(proxy); // socks5 có mật khẩu → Chrome dùng qua relay nội bộ
    if (acc.proxy) throw new Error(`Proxy ${proxy.host}:${proxy.port} của ${acc.name} không dùng được: ${h.error}`);
  }
}

// Proxy của tài khoản phải đổi (sửa danh sách / chọn khác / proxy chết) → đóng Chrome đang rảnh, lần dùng sau tự mở với proxy mới.
// ponytail: tài khoản đang chạy task thì để nguyên, đổi ở lần mở Chrome sau (hoặc bấm Kiểm tra proxy lại khi rảnh)
function reapplyProxies() {
  for (const [id, page] of pages) {
    const acc = accountStore.get(id);
    if (!acc || !page.chrome.proc || pool.busy(id) || logins.has(id)) continue;
    let want = null;
    try { want = pickProxy(acc, accountStore.list(), poolText(), deadProxies(), poolScheme()).proxy; } catch {}
    if ((want?.line || '') !== (page.chrome.proxy?.line || '')) page.chrome.close().catch(() => {});
  }
}

function sendUI(channel, data) {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, data);
}

// Trạng thái đăng nhập đang chạy — chỉ để hiện chip trên giao diện, không lưu vào tài khoản
const loginStatus = new Map();
function setLoginStatus(id, patch) {
  const cur = loginStatus.get(id) || {};
  if (cur.step === patch.step && cur.text === patch.text) return;
  const next = { ...cur, ...patch, at: Date.now() };
  loginStatus.set(id, next);
  sendUI('login-progress', { id, ...next });
  pushStatus();
}

// Email dùng để tự đăng nhập: ô email riêng, hoặc chính tên profile nếu tên là 1 email
// (vd "brianlewis6757@dpmstore.id.vn" → đọc mã ở hộp thư tinyhost.shop của domain đó).
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
// Link đọc mã OTP của web khác — phải có đủ email + key mới dùng được
function isOtpUrl(u) {
  try {
    const x = new URL(String(u));
    // lay2fa.xyz/<email>: email nằm ngay trong đường dẫn, không cần key
    if (/(^|\.)lay2fa\.xyz$/i.test(x.hostname)) return EMAIL_RE.test(decodeURIComponent(x.pathname.replace(/^\//, '')));
    return Boolean(x.searchParams.get('email') && x.searchParams.get('key'));
  } catch { return false; }
}
// Tên profile có thể là "email", "email|mã 2FA" hoặc "email|https://otp.../read?email=&key="
function nameCreds(name) {
  const s = String(name || '').trim();
  const m = /^([^\s@|]+@[^\s@|]+)\s*[|\t]\s*(\S+)$/.exec(s);
  if (m) {
    const email = m[1].toLowerCase();
    const rest = m[2];
    return /^https?:\/\//i.test(rest) ? { email, otpUrl: rest, totpSecret: '' } : { email, otpUrl: '', totpSecret: rest };
  }
  return { email: EMAIL_RE.test(s) ? s.toLowerCase() : '', otpUrl: '', totpSecret: '' };
}
const emailOf = a => String(a?.email || '').trim() || nameCreds(a?.name).email;
const otpUrlOf = a => { const u = String(a?.otpUrl || '').trim() || nameCreds(a?.name).otpUrl; return isOtpUrl(u) ? u : ''; };

function accountsView() {
  const running = {};
  for (const id of pool.running.values()) running[id] = (running[id] || 0) + 1;
  const settings = accountStore.settings, now = Date.now();
  // pausedUntil: đang nghỉ vì hết hạn mức tới lúc nào (0 = không nghỉ) → chip "Nghỉ – hết hạn mức (tới dd/mm)"
  // proxyNow: proxy Chrome đang mở thật sự dùng (host:port, không lộ mật khẩu)
  const proxyNow = id => { const c = pages.get(id)?.chrome; return c?.proc && c.proxy ? `${c.proxy.host}:${c.proxy.port}` : ''; };
  // proxyFixed: proxy riêng gõ ở ô Proxy của tài khoản → { label, error, health }
  const proxyFixed = a => {
    if (!a.proxy || a.proxy === 'none') return null;
    const p = parseProxy(a.proxy, poolScheme());
    return { label: p.error ? '' : `${p.host}:${p.port}`, error: p.error || '', health: proxyHealth.get(p.line) || null };
  };
  const accounts = accountStore.list().map(a => {
    const { totpSecret, otpUrl, ...safe } = a; // khoá 2FA + link OTP chỉ nằm ở main, không gửi sang giao diện/CRM
    const email = emailOf(a);
    return { ...safe, email, autoLogin: Boolean(email), pausedUntil: pausedUntil(a, settings, now), proxyNow: proxyNow(a.id), proxyFixed: proxyFixed(a) };
  });
  const proxies = savedProxies().map(p => ({ line: p.line, label: p.error ? p.line : `${p.host}:${p.port}`, error: p.error || '', health: proxyHealth.get(p.line) || null, scheme: p.scheme }));
  return { accounts, settings, running, proxies, logins: Object.fromEntries(loginStatus), blocked: blockedReason(), now };
}

// Lý do task đang chờ không chạy được (hiện trên thanh trên); '' = có tài khoản dùng được
function blockedReason() {
  const s = accountStore.settings, now = Date.now();
  const on = accountStore.list().filter(a => a.enabled);
  if (!on.length) return 'Chưa bật tài khoản nào';
  if (on.some(a => usable(a, s, now))) return '';
  if (on.every(a => a.loggedIn === false)) return 'Chưa đăng nhập Muse';
  const until = Math.min(...on.map(a => pausedUntil(a, s, now)).filter(Boolean));
  return Number.isFinite(until) ? `Hết hạn mức tới ${new Date(until).toLocaleDateString('vi-VN')}` : 'Hết hạn mức';
}

let pushQueued = false;
function pushStatus() {
  if (pushQueued) return;
  pushQueued = true;
  setImmediate(() => {
    pushQueued = false;
    const view = accountsView();
    const isConnected = view.accounts.some(a => a.enabled && a.loggedIn);
    sendUI('status-update', { isConnected });
    sendUI('accounts-update', view);
    crmServer?.updateStatus({
      isConnected,
      accounts: view.accounts.map(({ id, name, enabled, loggedIn, quota }) => ({ id, name, enabled, loggedIn, quota, running: view.running[id] || 0 }))
    });
  });
}

// Đăng nhập 1 tài khoản. Có email + khoá 2FA → tự lấy mã trong hộp thư/TOTP (engine/muse-login.js);
// không có → chờ người dùng đăng nhập tay như cũ. Nhiều lần gọi cùng lúc dùng chung 1 job.
const logins = new Map();
function loginAccount(id) {
  if (logins.has(id)) { pageFor(id).show().catch(() => {}); return logins.get(id); }
  const acc = accountStore.get(id);
  const email = emailOf(acc);
  const nameTotp = nameCreds(acc?.name).totpSecret.toUpperCase();
  const totp = acc?.totpSecret || (isValidSecret(nameTotp) ? nameTotp : '');
  const auto = Boolean(email);
  const job = (async () => {
    const finish = (step, text, tone) => {
      setLoginStatus(id, { step, text, tone: tone || 'live', auto });
      const cur = loginStatus.get(id);
      setTimeout(() => {
        if (!logins.has(id) && loginStatus.get(id) === cur) {
          loginStatus.delete(id);
          pushStatus();
        }
      }, step === 'done' ? 4000 : 8000);
    };
    try {
      // Tên profile có dán link OTP nhưng bị cắt/thiếu key → báo rõ thay vì gọi hộp thư rồi lỗi 401
      if (auto && /\|\s*https?:\/\//i.test(String(acc?.name || '')) && !otpUrlOf(acc)) {
        finish('error', 'Link đọc mã OTP trong tên profile bị cắt (thiếu email/key) — dán lại đủ dạng email|https://...', 'danger');
        return false;
      }
      setLoginStatus(id, { step: 'start', text: auto ? 'Đang tự đăng nhập…' : 'Đang chờ đăng nhập…', tone: 'live', auto });
      const ok = auto
        ? Boolean((await autoLogin(pageFor(id), {
            email,
            otpUrl: otpUrlOf(acc),
            totpSecret: totp,
            onStep: s => setLoginStatus(id, { ...s, auto }),
          }))?.ok)
        : await ensureLogin(pageFor(id));
      if (accountStore.get(id)) accountStore.update(id, { loggedIn: ok });
      if (ok) {
        await pageFor(id).hide().catch(() => {});
        await pool.refreshQuota(id);
        pool.pump();
        finish('done', auto ? 'Đã tự đăng nhập.' : 'Đã đăng nhập.', 'ok');
      } else {
        finish('timeout', 'Hết thời gian chờ đăng nhập.', 'warn');
      }
      return ok;
    } catch (e) {
      console.warn('[Main] Đăng nhập lỗi:', e.message);
      if (accountStore.get(id)) accountStore.update(id, { loggedIn: false });
      if (e?.interactive) await pageFor(id).show().catch(() => {});
      finish('error', e.message || 'Lỗi đăng nhập.', 'danger');
      return false;
    } finally {
      logins.delete(id);
    }
  })();
  logins.set(id, job);
  return job;
}

// Nhập nhiều tài khoản: tự đăng nhập lần lượt; 1 tài khoản lỗi thì dừng để không mở hàng loạt Chrome.
const autoQueue = [];
let autoQueueRunning = false;
function queueAutoLogin(id) {
  if (!autoQueue.includes(id)) autoQueue.push(id);
  runAutoQueue();
}
async function runAutoQueue() {
  if (autoQueueRunning) return;
  autoQueueRunning = true;
  try {
    while (autoQueue.length) {
      const id = autoQueue.shift();
      const acc = accountStore.get(id);
      if (!acc || !emailOf(acc) || acc.loggedIn === true) continue;
      const running = logins.get(id);
      const ok = running ? await running : await loginAccount(id);
      if (!ok) {
        autoQueue.length = 0;
        sendUI('login-progress', { id, step: 'queue-stopped', text: 'Đã dừng tự đăng nhập các tài khoản còn lại do lỗi.', tone: 'warn', auto: true });
        break;
      }
    }
  } finally {
    autoQueueRunning = false;
  }
}

// Mở app: Orbita chỉ chạy ẩn để dò phiên, không tự hiện cửa sổ. Tài khoản chưa đăng nhập → đóng Orbita ẩn,
// chờ người dùng bấm Đăng nhập mới mở trình duyệt (không bật cửa sổ mỗi lần mở tool).
async function startAccounts() {
  const on = accountStore.list().filter(a => a.enabled);
  // Dò ngầm trước (trang đang tải thì login() báo chưa) → chỉ kết luận sau khi hết lượt dò
  await Promise.all(on.map(async a => {
    const ok = await pool.checkLogin(a.id);
    if (ok) await pool.refreshQuota(a.id);
    else if (!logins.has(a.id)) await pageFor(a.id).chrome?.close().catch(() => {});
  }));
  pool.pump();
  setInterval(() => { pool.pump(); pushStatus(); }, 60e3); // bắt lúc hạn mức đặt lại
}

function handleVideoFinished(localPath, originalUrl) {
  const item = {
    localPath,
    filename: path.basename(localPath),
    originalUrl,
    timestamp: Date.now()
  };

  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('video-completed', item);
  }

  if (crmServer) {
    const list = crmServer.museStatus.completedVideos || [];
    crmServer.updateStatus({ completedVideos: [item, ...list] });
  }

}

// =========================================================================
// DÂY CHUYỀN TASK: Pool chạy song song trên các tài khoản (engine/pool.js)
// =========================================================================

// Tệp gửi kèm → {mimeType, dataBase64}. Ảnh/video hỏng → lỗi, không lặng lẽ gửi prompt chỉ có chữ.
// MIME theo đuôi tệp: Muse nhận ảnh JPG/PNG/WebP/GIF/BMP/HEIC và video MP4/WebM/MOV.
const MEDIA_MIME = {
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp',
  '.gif': 'image/gif', '.bmp': 'image/bmp', '.heic': 'image/heic', '.heif': 'image/heif',
  '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime',
};
const IMAGE_EXT = ['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp', 'heic', 'heif'];
const VIDEO_EXT = ['mp4', 'm4v', 'webm', 'mov'];
const MUSE_VIDEO_MAX_SECS = 120; // giới hạn video tham chiếu của Muse

// Thời lượng thật của video bằng ffprobe; không có ffprobe/không đọc được → 0 (để Muse tự quyết)
function mediaSeconds(ffprobe, file) {
  return new Promise(resolve => {
    if (!ffprobe) return resolve(0);
    execFile(ffprobe, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file], { windowsHide: true }, (err, out) => {
      const n = parseFloat(String(out || '').trim());
      resolve(err || !Number.isFinite(n) ? 0 : n);
    });
  });
}

async function loadImage(img) {
  const src = img.imageLocalPath || img.imageUrl || '(tệp)';
  if (img.imageLocalPath && fs.existsSync(img.imageLocalPath)) {
    const ext = path.extname(img.imageLocalPath).toLowerCase();
    const mimeType = MEDIA_MIME[ext];
    if (!mimeType) throw new Error(`Không nhận tệp ${ext || '(không rõ loại)'} — chỉ nhận ảnh JPG/PNG/WebP/GIF/BMP/HEIC và video MP4/WebM/MOV.`);
    if (mimeType.startsWith('video/')) {
      const secs = await mediaSeconds(bin('ffprobe'), img.imageLocalPath);
      if (secs > MUSE_VIDEO_MAX_SECS) throw new Error(`Video tham chiếu "${path.basename(img.imageLocalPath)}" dài ${Math.round(secs)}s — Muse chỉ nhận video ≤${MUSE_VIDEO_MAX_SECS}s. Cắt ngắn rồi thử lại.`);
    }
    return { mimeType, dataBase64: fs.readFileSync(img.imageLocalPath).toString('base64') };
  }
  const m = img.imageUrl && /^data:((?:image|video)\/[\w.+-]+);base64,(.*)$/s.exec((await fetchImageAsDataUrl(img.imageUrl)) || '');
  if (!m) throw new Error('Không tải được tệp tham chiếu: ' + src);
  return { mimeType: m[1], dataBase64: m[2] };
}

const pump = () => setImmediate(() => pool.pump());

// Task vào dự án đang mở (API/CRM cũng vậy), trừ khi chỉ rõ dự án có thật
function submitTask(input) {
  const st = studioStore.get();
  const project = st.projects.some(p => p.id === input.project) ? input.project : st.current;
  const task = taskStore.add({ ...input, project });
  pump();
  return task;
}

function cancelTask(id) {
  return pool.cancel(id);
}

function retryTask(id) {
  const task = taskStore.get(id);
  if (!task || task.status === 'queued' || task.status === 'processing') return task || null;
  taskStore.update(id, { status: 'queued', step: '', error: '', files: [], startedAt: 0, finishedAt: 0, sessionId: '', accountId: '', attempts: 0, held: false });
  pump();
  return task;
}

function removeTask(id) {
  cancelTask(id);
  return taskStore.remove(id);
}

// App lifecycle
// Tài khoản cũ tạo tay với tên dạng "email|mã 2FA" (trước khi có ô Nhập tài khoản):
// tách thành email + khoá TOTP để bật luồng tự đăng nhập, tên còn lại phần trước @.
function migrateCredentialNames() {
  let changed = 0;
  for (const a of accountStore.list()) {
    if (a.email && (a.totpSecret || a.otpUrl)) continue;
    const c = nameCreds(a.name);
    if (!c.email) continue;
    const patch = { email: c.email, name: c.email.split('@')[0] };
    if (c.otpUrl) {
      if (!isOtpUrl(c.otpUrl)) continue; // link bị cắt/thiếu key → giữ nguyên tên để người dùng dán lại
      patch.otpUrl = c.otpUrl;
    } else if (isValidSecret(c.totpSecret)) {
      patch.totpSecret = c.totpSecret.toUpperCase();
    } else continue;
    accountStore.update(a.id, patch);
    changed++;
  }
  if (changed) console.log('[Main] Đã tách ' + changed + ' tài khoản "email|2FA" / "email|link OTP" để tự đăng nhập.');
}

app.whenReady().then(() => {
  try {
    powerSaveBlocker.start('prevent-app-suspension');
  } catch (e) {}

  createMainWindow();

  taskStore = new TaskStore();
  accountStore = new AccountStore(app.getPath('userData'));
  migrateCredentialNames();
  studioStore = new StudioStore(app.getPath('userData'));
  studioStore.on('update', data => sendUI('studio-update', data));
  pool = new Pool({
    tasks: taskStore, accounts: accountStore, pageFor, config: runConfig, loadImage,
    skip: t => studioStore.pausedProjects().has(t.project || 'default'),
    onFiles: files => { for (const f of files) if (f.endsWith('.mp4')) handleVideoFinished(f, 'muse'); }
  });
  taskStore.on('update', task => {
    sendUI('task-update', { task, blocked: blockedReason() });
    pushStatus(); // số task đang chạy của từng tài khoản
  });
  accountStore.on('change', pushStatus);
  startAccounts().catch(e => console.error('[Main] Khởi động tài khoản lỗi:', e));

  // Khởi động Local API Server (CRM cũ + API v1). Job CRM vào chung hàng đợi task,
  // trước đây gửi thẳng vào ô chat Muse → chen ngang task đang chạy.
  if (!CUSTOMER) crmServer = new CrmServer(48900, {
    onJobReceived: (jobData) => {
      console.log('[Main] Nhận job từ CRM:', jobData.topicId);
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('crm-job-received', jobData);
      return submitTask({ prompt: jobData.prompt, source: 'crm', label: jobData.topicId || '' });
    },
    apiKey: () => apiKey(),
    tasks: {
      list: (status) => taskStore.list(status),
      get: (id) => taskStore.get(id),
      submit: (input) => submitTask({ ...input, source: 'api' }),
      cancel: cancelTask,
      retry: retryTask,
      remove: removeTask
    }
  });
  crmServer?.start();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createMainWindow();
  });
});

app.on('before-quit', () => {
  taskStore?.flush();
  accountStore?.flush();
  for (const page of pages.values()) page.chrome.close();
});

app.on('window-all-closed', () => {
  if (crmServer) crmServer.stop();
  if (process.platform !== 'darwin') app.quit();
});

// =========================================================================
// IPC HANDLERS
// =========================================================================

// TÀI KHOẢN MUSE
const firstAccount = () => (accountStore.list().find(a => a.enabled) || accountStore.list()[0])?.id || '';
const ACCOUNT_FIELDS = ['name', 'enabled', 'threads', 'proxy'];

ipcMain.handle('accounts-list', () => accountsView());
ipcMain.handle('account-add', (_event, name) => {
  const acc = accountStore.add(name);
  loginAccount(acc.id); // mở Chrome mới để đăng nhập luôn
  return acc;
});
ipcMain.handle('account-update', (_event, id, patch = {}) => {
  const clean = Object.fromEntries(Object.entries(patch).filter(([k]) => ACCOUNT_FIELDS.includes(k)));
  const acc = accountStore.update(id, clean);
  if ('proxy' in clean) reapplyProxies();
  if (acc?.enabled && acc.loggedIn === null) pool.checkLogin(id).then(ok => ok && pool.refreshQuota(id)).finally(pump);
  pump();
  if (!acc) return null;
  const { totpSecret, otpUrl, ...safe } = acc; // không trả khoá 2FA / link OTP về giao diện
  return safe;
});
ipcMain.handle('account-remove', async (_event, id) => {
  if (!accountStore.get(id)) return { ok: false, error: 'Không có tài khoản này' };
  if (pool.busy(id)) return { ok: false, error: 'Tài khoản đang chạy task. Dừng task trước rồi xoá.' };
  if (logins.has(id)) return { ok: false, error: 'Tài khoản đang đăng nhập. Chờ xong rồi xoá.' };
  pool.releaseAccount(id);
  accountStore.remove(id);
  const page = pages.get(id);
  pages.delete(id);
  if (page) { page.removed = true; await page.chrome.close().catch(() => {}); }
  // Profile Chrome vào Thùng rác (lấy lại được nếu xoá nhầm)
  const dir = path.join(app.getPath('userData'), 'profiles', id);
  if (fs.existsSync(dir)) await shell.trashItem(dir).catch(e => console.warn('[Main] Không bỏ được profile vào Thùng rác:', e.message));
  pump();
  return { ok: true };
});
ipcMain.handle('account-login', (_event, id) => {
  const acc = accountStore.get(id);
  if (!acc) return { ok: false, error: 'Không có tài khoản này' };
  loginAccount(id);
  return { ok: true, auto: Boolean(emailOf(acc)) };
});
ipcMain.handle('account-show', (_event, id) => pageFor(id).show().then(() => true, () => false));
ipcMain.handle('account-logout', async (_event, id) => {
  if (pool.busy(id)) return { ok: false, error: 'Tài khoản đang chạy task. Dừng task trước.' };
  if (logins.has(id)) return { ok: false, error: 'Tài khoản đang đăng nhập. Chờ xong rồi đăng xuất.' };
  await pageFor(id).logout();
  accountStore.update(id, { loggedIn: false });
  return { ok: true };
});

// NHẬP TÀI KHOẢN TỰ ĐĂNG NHẬP — mỗi dòng "email|mã 2FA[|tên]"
function parseCredentialRows(text) {
  const rows = new Map();
  const errors = [];
  String(text || '').split(/\r?\n/).forEach((line, i) => {
    const s = line.trim();
    if (!s || s.startsWith('#')) return;
    const [emailRaw, secretRaw, nameRaw] = s.split(/\s*[|\t]\s*/);
    const email = String(emailRaw || '').trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      errors.push(`Dòng ${i + 1}: email không hợp lệ.`);
      return;
    }
    // email|link đọc mã OTP (lay2fa.xyz/<email> hoặc link web OTP khác) thay cho khoá 2FA
    if (/^https?:\/\//i.test(secretRaw || '')) {
      if (!isOtpUrl(secretRaw)) {
        errors.push(`Dòng ${i + 1}: link đọc mã không đúng (dạng https://lay2fa.xyz/<email>).`);
        return;
      }
      rows.set(email, { email, otpUrl: secretRaw, totpSecret: '', name: String(nameRaw || '').trim() || email.split('@')[0] });
      return;
    }
    if (!isValidSecret(secretRaw)) {
      errors.push(`Dòng ${i + 1}: mã 2FA không hợp lệ (chỉ gồm A–Z và 2–7).`);
      return;
    }
    rows.set(email, { email, totpSecret: secretRaw, name: String(nameRaw || '').trim() || email.split('@')[0] });
  });
  if (rows.size > 100) errors.push('Chỉ nhập tối đa 100 tài khoản mỗi lần.');
  return { rows: [...rows.values()].slice(0, 100), errors };
}

ipcMain.handle('accounts-import-credentials', (_event, text) => {
  if (typeof text !== 'string' || text.length > 200000) return { ok: false, error: 'Dữ liệu nhập quá lớn.' };
  const { rows, errors } = parseCredentialRows(text);
  if (!rows.length) return { ok: false, error: errors[0] || 'Không có dòng tài khoản hợp lệ.' };
  const added = [];
  const updated = [];
  for (const row of rows) {
    const existing = accountStore.list().find(a => emailOf(a) === row.email);
    if (existing) {
      accountStore.update(existing.id, { email: row.email, totpSecret: row.totpSecret, ...(row.otpUrl ? { otpUrl: row.otpUrl } : {}) });
      updated.push(existing.id);
    } else {
      const acc = accountStore.add(row.name);
      accountStore.update(acc.id, { email: row.email, totpSecret: row.totpSecret, ...(row.otpUrl ? { otpUrl: row.otpUrl } : {}) });
      added.push(acc.id);
    }
  }
  pushStatus();
  for (const id of [...added, ...updated]) {
    const acc = accountStore.get(id);
    if (acc && acc.loggedIn !== true) queueAutoLogin(id);
  }
  return { ok: true, added: added.length, updated: updated.length, errors, view: accountsView() };
});
ipcMain.handle('accounts-settings', (_event, patch) => {
  const s = accountStore.setSettings(patch || {});
  if ('proxies' in (patch || {}) || 'usePool' in (patch || {})) reapplyProxies();
  pump();
  return s;
});
ipcMain.handle('proxies-check', async () => {
  // kho proxy + proxy riêng của từng tài khoản (luôn kiểm tra cả danh sách đã lưu, kể cả khi công tắc kho đang tắt)
  const scheme = accountStore.settings.proxyType || 'auto';
  const own = accountStore.list().filter(a => a.proxy && a.proxy !== 'none').map(a => parseProxy(a.proxy, scheme)).filter(p => !p.error);
  const all = [...new Map([...savedProxies(), ...own].map(p => [p.line, p])).values()];
  const good = all.filter(p => !p.error);
  if (good.length) await Promise.all(good.map(testProxy));
  reapplyProxies();
  pump();
  const alive = good.filter(p => proxyHealth.get(p.line)?.ok).length;
  return { ...accountsView(), proxyCheck: { total: all.length, alive, dead: good.length - alive, invalid: all.length - good.length } };
});
// Lấy nhanh 1 proxy còn sống, ít tài khoản dùng nhất từ danh sách → gán thẳng vào ô Proxy của tài khoản
ipcMain.handle('proxy-pick', async (_event, id) => {
  const acc = accountStore.get(id);
  if (!acc) return { ok: false, error: 'Không có tài khoản này' };
  const scheme = accountStore.settings.proxyType || 'auto';
  const list = savedProxies().filter(p => !p.error);
  if (!list.length) return { ok: false, error: 'Danh sách proxy trống — dán proxy vào ô "Danh sách proxy" trước.' };
  const unknown = list.filter(p => !proxyHealth.has(p.line));
  if (unknown.length) await Promise.all(unknown.map(testProxy));
  let proxy = null;
  try { proxy = pickProxy({ ...acc, proxy: '' }, accountStore.list(), accountStore.settings.proxies, deadProxies(), scheme).proxy; }
  catch (e) { return { ok: false, error: e.message }; }
  if (!proxy) return { ok: false, error: 'Không có proxy nào dùng được trong danh sách.' };
  accountStore.update(id, { proxy: proxy.line });
  reapplyProxies();
  pump();
  return { ok: true, proxy: proxy.host + ':' + proxy.port, view: accountsView() };
});

ipcMain.handle('accounts-check-quota', async (_event, id) => {
  const ids = id ? [id] : accountStore.list().filter(a => a.enabled && a.loggedIn).map(a => a.id);
  await Promise.all(ids.map(i => pool.refreshQuota(i)));
  pump();
  return accountsView();
});
ipcMain.handle('accounts-check-login', async () => {
  await Promise.all(accountStore.list().filter(a => a.enabled).map(a => pool.checkLogin(a.id, 2)));
  pump();
  return accountsView();
});

// XUẤT / NHẬP PROFILE — mang tài khoản đã đăng nhập + proxy sang máy khác
let profileTransfer = false;
async function runTransfer(job) {
  if (profileTransfer) return { ok: false, error: 'Đang xuất/nhập profile — chờ xong rồi bấm lại.' };
  profileTransfer = true;
  try { return await job(); } finally { profileTransfer = false; }
}

ipcMain.handle('profiles-export', () => runTransfer(async () => {
  const d = new Date(), p = n => String(n).padStart(2, '0');
  const stamp = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
  const r = await dialog.showSaveDialog(mainWindow, {
    title: 'Xuất profile tài khoản',
    defaultPath: path.join(app.getPath('documents'), `WhisMuse-profile-${stamp}.zip`),
    filters: [{ name: 'WhisMuse profile (*.zip)', extensions: ['zip'] }],
  });
  if (r.canceled || !r.filePath) return { canceled: true };
  try {
    const summary = await exportProfiles({
      dest: r.filePath,
      userData: app.getPath('userData'),
      accounts: accountStore.list(),
      settings: accountStore.settings,
      readCookies: acc => readCookies(acc.id),
      appVersion: app.getVersion(),
      log: msg => console.log(msg),
    });
    return { ok: true, ...summary, path: r.filePath };
  } catch (e) {
    console.warn('[Main] Xuất profile lỗi:', e);
    return { ok: false, error: e.message };
  }
}));

ipcMain.handle('profiles-import', () => runTransfer(async () => {
  const r = await dialog.showOpenDialog(mainWindow, {
    title: 'Nhập profile tài khoản',
    properties: ['openFile'],
    filters: [{ name: 'WhisMuse profile (*.zip)', extensions: ['zip'] }],
  });
  if (r.canceled || !r.filePaths?.[0]) return { canceled: true };
  try {
    const profileRoot = path.join(app.getPath('userData'), 'profiles');
    const used = new Set(accountStore.list().map(a => a.id));
    // Giữ nguyên id nếu máy này chưa có; trùng thì cấp id mới để không đè profile đang dùng
    const resolveId = orig => {
      let id = orig;
      if (!used.has(id) && !fs.existsSync(path.join(profileRoot, id))) { used.add(id); return id; }
      do { id = 'acc_' + require('crypto').randomBytes(4).toString('hex'); } while (used.has(id) || fs.existsSync(path.join(profileRoot, id)));
      used.add(id);
      return id;
    };
    const res = await importProfiles({ file: r.filePaths[0], userData: app.getPath('userData'), resolveId });
    const lines = s => String(s || '').split(/\r?\n/).map(x => x.trim()).filter(Boolean);
    const before = lines(accountStore.settings.proxies);
    const imported = lines(res.settings?.proxies);
    const merged = [...new Set([...before, ...imported])];
    const patch = { proxies: merged.join('\n') };
    // Máy đích chưa có kho proxy → dùng luôn loại proxy/công tắc của bản xuất
    if (!before.length && imported.length) {
      patch.proxyType = ['auto', 'http', 'https', 'socks5'].includes(res.settings?.proxyType) ? res.settings.proxyType : 'auto';
      patch.usePool = res.settings?.usePool !== false;
    }
    accountStore.setSettings(patch);
    const added = accountStore.importMany(res.accounts);
    pushStatus();
    pump();
    // Dò phiên ngay: lần mở đầu tiên sẽ nạp cookie đã nhập trước khi vào Muse
    for (const acc of added.filter(a => a.enabled)) {
      pool.checkLogin(acc.id).then(ok => ok && pool.refreshQuota(acc.id)).catch(() => {}).finally(() => pump());
    }
    return { ok: true, accounts: added.length, cookies: res.cookies, proxies: merged.length - before.length, view: accountsView() };
  } catch (e) {
    console.warn('[Main] Nhập profile lỗi:', e);
    return { ok: false, error: e.message };
  }
}));

// Tương thích nút cũ: tài khoản đầu tiên
// Đã đăng nhập → hiện Chrome để xem; chưa → hiện tới khi đăng nhập xong
ipcMain.handle('open-muse-login', () => {
  const id = firstAccount();
  if (!id) return false;
  if (accountStore.get(id).loggedIn) pageFor(id).show().catch(() => {}); else loginAccount(id);
  return true;
});
ipcMain.handle('check-muse-status', async () => { const id = firstAccount(); return id ? pool.checkLogin(id, 2) : false; });

ipcMain.handle('open-output-folder', () => {
  shell.openPath(outDir());
  return true;
});

ipcMain.handle('get-app-config', () => {
  return {
    outputDir: outDir(),
    version: '1.0.0',
    crmEndpoint: 'http://127.0.0.1:48900'
  };
});

// Khoá API v1: tạo 1 lần, lưu trong user_config.json.
function apiKey(regenerate = false) {
  let key = configManager.get().apiKey;
  if (!key || regenerate) {
    key = 'msk_' + require('crypto').randomBytes(20).toString('hex');
    configManager.save({ apiKey: key });
  }
  return key;
}

function fetchImageAsDataUrl(imgUrl) {
  if (!imgUrl) return Promise.resolve(null);
  if (imgUrl.startsWith('data:')) return Promise.resolve(imgUrl);
  return new Promise((resolve) => {
    try {
      const client = imgUrl.startsWith('https') ? https : http;
      // CDN hay chặn request không có User-Agent; redirect có thể là đường dẫn tương đối.
      client.get(imgUrl, { headers: { 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130 Safari/537.36' }, timeout: 20000 }, (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume();
          fetchImageAsDataUrl(new URL(res.headers.location, imgUrl).href).then(resolve);
          return;
        }
        if (res.statusCode !== 200) {
          console.warn('[Main] Tải ảnh thất bại HTTP', res.statusCode, imgUrl);
          res.resume();
          resolve(null);
          return;
        }
        const contentType = res.headers['content-type'] || 'image/jpeg';
        if (contentType.includes('text/html')) {
          console.warn('[Main] Tải ảnh trả về text/html thay vì image:', imgUrl);
          res.resume();
          resolve(null);
          return;
        }
        const chunks = [];
        res.on('data', chunk => chunks.push(chunk));
        res.on('end', () => {
          const buffer = Buffer.concat(chunks);
          const dataUrl = `data:${contentType};base64,${buffer.toString('base64')}`;
          resolve(dataUrl);
        });
      }).on('timeout', function() {
        this.destroy(new Error('timeout'));
      }).on('error', (err) => {
        console.warn('[Main] Lỗi tải ảnh remote:', err.message);
        resolve(null);
      });
    } catch (e) {
      resolve(null);
    }
  });
}

// Task: UI và API dùng chung 1 hàng đợi
ipcMain.handle('task-submit', (_event, input) => submitTask({ ...input, source: 'ui' }));
ipcMain.handle('task-list', () => ({ tasks: taskStore.list(), blocked: blockedReason() }));
ipcMain.handle('task-cancel', (_event, id) => cancelTask(id));
ipcMain.handle('task-retry', (_event, id) => retryTask(id));
ipcMain.handle('task-remove', (_event, id) => removeTask(id));
ipcMain.handle('task-resume', () => { pump(); return true; });
// Chạy các task đã chọn: task "chỉ thêm vào hàng đợi" thì bỏ cờ giữ, task lỗi/huỷ thì chạy lại
ipcMain.handle('task-run', (_event, ids = []) => {
  for (const id of ids) {
    const t = taskStore.get(id);
    if (t?.status === 'queued' && t.held) taskStore.update(id, { held: false });
    else if (t && t.status !== 'queued' && t.status !== 'processing') retryTask(id);
  }
  pump();
  return true;
});
ipcMain.handle('task-stop-all', () => {
  taskStore.list().filter(t => t.status === 'queued' || t.status === 'processing').forEach(t => cancelTask(t.id));
  return true;
});
ipcMain.handle('task-clear-finished', () => {
  taskStore.list().filter(t => t.status !== 'queued' && t.status !== 'processing').forEach(t => taskStore.remove(t.id));
  return true;
});
ipcMain.handle('reveal-file', (_event, p) => { if (p && fs.existsSync(p)) shell.showItemInFolder(p); return true; });
ipcMain.handle('get-api-key', (_event, regenerate) => apiKey(regenerate));

// Hàng đợi video của màn Tạo video: lưu ra file để tắt app không mất lô đang làm
const queueFile = () => path.join(app.getPath('userData'), 'queue.json');
// Chưa có file → null; file hỏng → {error} để giao diện KHÔNG ghi đè (giữ file cho người dùng/khôi phục)
ipcMain.handle('queue-load', () => {
  if (!fs.existsSync(queueFile())) return null;
  try { return JSON.parse(fs.readFileSync(queueFile(), 'utf8')); } catch (e) { return { error: e.message }; }
});
// File lớn (có ảnh base64): ghi file tạm rồi đổi tên → tắt app giữa chừng không làm cụt file hàng đợi
ipcMain.handle('queue-save', (_event, data) => {
  const tmp = queueFile() + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data));
  fs.renameSync(tmp, queueFile());
  return true;
});

// multi = true: chọn nhiều tệp 1 lần, trả về mảng.
// opts.video = true: cho chọn cả video tham chiếu (MP4/WebM/MOV); video trả đường dẫn, không nhồi base64 qua IPC.
ipcMain.handle('select-image-file', async (_event, multi = false, opts = {}) => {
  const allowVideo = opts?.video === true;
  const exts = allowVideo ? [...IMAGE_EXT, ...VIDEO_EXT] : IMAGE_EXT;
  const result = await dialog.showOpenDialog(mainWindow, {
    title: allowVideo ? 'Chọn ảnh/GIF/video tham chiếu (video ≤120s, tổng tệp ≤16MB mỗi lệnh gửi)' : 'Chọn ảnh sản phẩm (từ máy tính hoặc AirDrop điện thoại)',
    filters: [
      { name: allowVideo ? 'Ảnh & video' : 'Image Files', extensions: exts },
      { name: 'Ảnh', extensions: IMAGE_EXT },
      ...(allowVideo ? [{ name: 'Video', extensions: VIDEO_EXT }] : []),
    ],
    properties: multi ? ['openFile', 'multiSelections'] : ['openFile']
  });
  if (result.canceled || !result.filePaths?.length) return multi ? [] : null;
  const files = result.filePaths.map(filePath => {
    const ext = path.extname(filePath).toLowerCase();
    const mimeType = MEDIA_MIME[ext] || 'image/jpeg';
    const isVideo = mimeType.startsWith('video/');
    let size = 0;
    try { size = fs.statSync(filePath).size; } catch {}
    return {
      filePath, filename: path.basename(filePath), mimeType, isVideo, size,
      dataUrl: isVideo ? '' : `data:${mimeType};base64,${fs.readFileSync(filePath).toString('base64')}`
    };
  });
  return multi ? files : files[0];
});

// Ghép các video cảnh thành 1 file bằng ffmpeg: ưu tiên bản đóng gói kèm app (resources/bin), rồi repo khi chạy dev, rồi Homebrew (app mở từ Finder không có PATH). % gửi qua 'merge-progress'.
const bin = n => [path.join(process.resourcesPath, 'bin'), path.join(__dirname, '..', 'bin'), '/opt/homebrew/bin', '/usr/local/bin']
  .map(d => path.join(d, IS_MAC ? n : n + '.exe')).find(p => fs.existsSync(p));
const NO_FFMPEG = IS_MAC ? 'Chưa cài ffmpeg. Chạy: brew install ffmpeg' : 'Thiếu ffmpeg trong thư mục cài app — cài lại app';
ipcMain.handle('merge-videos', async (_event, paths = [], name = '') => {
  const ffmpeg = bin('ffmpeg');
  if (!ffmpeg) return { success: false, error: NO_FFMPEG };
  const files = paths.filter(p => typeof p === 'string' && fs.existsSync(p));
  if (files.length < 2) return { success: false, error: 'Cần ít nhất 2 video' };
  const r = await merger.merge({
    ffmpeg, ffprobe: bin('ffprobe'), files, out: merger.safeName(outDir(), name), tmpDir: app.getPath('temp'),
    onProgress: pct => sendUI('merge-progress', pct)
  });
  if (r.success) handleVideoFinished(r.path, 'merged');
  return r;
});

// Nhạc nền: bài nhạc người dùng tự bỏ vào thư mục "Nhạc nền" trong thư mục lưu video; mỗi video bốc ngẫu nhiên 1 bài.
const musicDir = () => { const d = path.join(outDir(), 'Nhạc nền'); fs.mkdirSync(d, { recursive: true }); return d; };
ipcMain.handle('open-music-folder', () => { shell.openPath(musicDir()); return merger.musicFiles(musicDir()).length; });
ipcMain.handle('add-music', async (_event, video) => {
  const ffmpeg = bin('ffmpeg'), ffprobe = bin('ffprobe');
  if (!ffmpeg || !ffprobe) return { success: false, error: NO_FFMPEG };
  if (typeof video !== 'string' || !fs.existsSync(video)) return { success: false, error: 'Không thấy file video' };
  const songs = merger.musicFiles(musicDir());
  if (!songs.length) return { success: false, error: 'Thư mục "Nhạc nền" chưa có bài nào (mp3/m4a/wav). Bỏ nhạc vào rồi bấm "Thử lại".' };
  const music = songs[Math.floor(Math.random() * songs.length)];
  const r = await merger.addMusic({ ffmpeg, ffprobe, video, music, out: merger.safeName(path.dirname(video), path.basename(video, path.extname(video)) + ' - nhạc nền') });
  if (r.success) handleVideoFinished(r.path, 'music');
  return r;
});

// Tư liệu (nhân vật, mẫu prompt, người mẫu, ảnh luân phiên) + dự án
ipcMain.handle('studio-get', () => studioStore.get());
ipcMain.handle('studio-save', (_event, patch = {}) => {
  const { characters, templates, model, rotate } = patch;
  return studioStore.save(Object.fromEntries(Object.entries({ characters, templates, model, rotate }).filter(([, v]) => v !== undefined)));
});
ipcMain.handle('studio-add-image', (_event, src) => studioStore.addImage(src));
ipcMain.handle('project-add', (_event, name) => studioStore.addProject(name));
ipcMain.handle('project-update', (_event, id, patch) => { studioStore.updateProject(id, patch); pump(); return studioStore.get(); });
ipcMain.handle('project-current', (_event, id) => { studioStore.setCurrent(id); return studioStore.get(); });
// Xoá dự án: huỷ + xoá task của nó (file đã tải giữ nguyên)
ipcMain.handle('project-remove', (_event, id) => {
  if (!studioStore.removeProject(id)) return false;
  taskStore.list().filter(t => t.project === id).forEach(t => removeTask(t.id));
  return true;
});

ipcMain.handle('fetch-image-base64', async (_event, url) => {
  return await fetchImageAsDataUrl(url);
});

// Giữ trang vừa quét để đổi tuỳ chọn (vd. không đọc giá) thì sinh lại kịch bản ngay, không quét lại.
let lastLadi = null;
ipcMain.handle('scrape-and-analyze-ladi', async (_event, url, opts = {}) => {
  try {
    const rawData = opts.reuse && lastLadi && lastLadi.url === url ? lastLadi.raw : await scrapeLadiPage(url);
    lastLadi = { url, raw: rawData };
    const analyzed = generateScriptsFromProduct(rawData, opts);
    return { success: true, data: analyzed };
  } catch (err) {
    console.error('[Main] Lỗi phân tích LadiPage:', err);
    return { success: false, error: err.message };
  }
});

// CÀI ĐẶT & FACEBOOK POSTER IPC HANDLERS
ipcMain.handle('get-user-config', () => {
  return configManager.get();
});

ipcMain.handle('save-user-config', (_event, cfg) => {
  return configManager.save(cfg);
});

ipcMain.handle('fetch-fb-pages', async (_event, token) => {
  try {
    const pages = await fetchFacebookPages(token);
    return { success: true, data: pages };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

ipcMain.handle('verify-fb-token', async (_event, { pageId, token }) => {
  try {
    const info = await verifyFacebookPageToken(pageId, token);
    return { success: true, data: info };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

ipcMain.handle('publish-fb-reels', async (_event, { filePath, caption, pageId, token }) => {
  try {
    const res = await publishFacebookReels(filePath, caption, pageId, token);
    return { success: true, data: res };
  } catch (err) {
    console.error('[Main] Lỗi đăng bài Facebook:', err);
    return { success: false, error: err.message };
  }
});

ipcMain.handle('logout-muse', async () => {
  const id = firstAccount();
  if (!id) return true;
  await pageFor(id).logout();
  accountStore.update(id, { loggedIn: false });
  return true;
});

ipcMain.handle('select-video-file', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: 'Chọn file video MP4 để đăng lên Facebook Reels',
    defaultPath: outDir(),
    filters: [
      { name: 'Video Files (*.mp4, *.mov)', extensions: ['mp4', 'mov', 'm4v', 'webm'] }
    ],
    properties: ['openFile']
  });
  if (!result.canceled && result.filePaths && result.filePaths.length > 0) {
    return result.filePaths[0];
  }
  return null;
});

// Thư viện: video ở thư mục lưu + ảnh ở storyboard/, mới nhất trước
ipcMain.handle('list-library', () => {
  const read = (dir, re, kind) => {
    try {
      return fs.readdirSync(dir).filter(f => re.test(f)).map(filename => {
        const localPath = path.join(dir, filename), st = fs.statSync(localPath);
        return { kind, filename, localPath, timestamp: st.mtimeMs, size: st.size };
      });
    } catch { return []; }
  };
  return [...read(outDir(), /\.(mp4|mov|webm|m4v)$/i, 'video'), ...read(path.join(outDir(), 'storyboard'), /\.(png|jpe?g|webp)$/i, 'image')]
    .sort((a, b) => b.timestamp - a.timestamp);
});
// Bỏ vào Thùng rác (chỉ file nằm trong thư mục lưu)
ipcMain.handle('trash-files', async (_event, paths = []) => {
  const root = path.resolve(outDir()) + path.sep;
  let n = 0;
  for (const p of paths) {
    if (typeof p !== 'string' || !path.resolve(p).startsWith(root)) continue;
    await shell.trashItem(p).then(() => n++, e => console.warn('[Main] Không xoá được', p, e.message));
  }
  return n;
});
// Cài đặt chung (user_config.json)
const SETTING_KEYS = ['outputDir', 'maxAttempts', 'imageTimeoutMin', 'videoTimeoutMin'];
ipcMain.handle('get-settings', () => {
  const raw = configManager.get();
  const present = Object.fromEntries(SETTING_KEYS.filter(k => raw[k] != null).map(k => [k, raw[k]]));
  return { ...runConfig(), ...present, outputDir: outDir() };
});
ipcMain.handle('save-settings', (_event, patch = {}) => {
  configManager.save(Object.fromEntries(Object.entries(patch).filter(([k]) => SETTING_KEYS.includes(k))));
  return runConfig();
});
ipcMain.handle('select-folder', async () => {
  const r = await dialog.showOpenDialog(mainWindow, { properties: ['openDirectory', 'createDirectory', 'promptToCreate'], defaultPath: outDir(), title: 'Chọn thư mục lưu video' });
  return r.canceled ? null : r.filePaths[0];
});
// Orbita kèm app (không dùng Chrome/Edge): đường dẫn + version cho màn Cài đặt
ipcMain.handle('get-browser', () => {
  try { return resolveBrowser(); } catch (e) { return { id: 'orbita', label: 'Orbita', error: e.message }; }
});

ipcMain.handle('get-library-videos', async () => {
  try {
    if (!fs.existsSync(outDir())) return [];
    const files = fs.readdirSync(outDir());
    const videoFiles = files
      .filter(f => /\.(mp4|mov|webm|m4v)$/i.test(f))
      .map(filename => {
        const fullPath = path.join(outDir(), filename);
        const stat = fs.statSync(fullPath);
        return {
          filename,
          localPath: fullPath,
          timestamp: stat.mtimeMs,
          size: stat.size
        };
      })
      .sort((a, b) => b.timestamp - a.timestamp);
    return videoFiles;
  } catch (err) {
    console.error('Lỗi đọc thư mục video:', err);
    return [];
  }
});

