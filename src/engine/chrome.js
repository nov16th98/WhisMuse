/**
 * ORBITA — mở Orbita 135 kèm app (nhân Chromium, không headless) với profile riêng và điều khiển qua CDP.
 * Orbita không hỗ trợ --remote-debugging-pipe → mở --remote-debugging-port trên 127.0.0.1 rồi nói chuyện WebSocket.
 * Trước khi mở, ghi prefs GoLogin (orbita.js) để Orbita spoof UA/WebGL/screen/timezone ở tầng engine.
 * Không dùng Google Chrome/Edge.
 */

const { spawn, execFile } = require('child_process');
const { EventEmitter } = require('events');
const fs = require('fs');
const http = require('http');
const net = require('net');
const path = require('path');
const orbita = require('./orbita');

const IS_MAC = process.platform === 'darwin';
const IS_WIN = process.platform === 'win32';
// Windows không có "ẩn app" như Mac → đẩy cửa sổ ra ngoài màn hình (vẫn chạy JS bình thường, không bị thu nhỏ)
const OFF = { left: -32000, top: -32000 };
const sleep = ms => new Promise(r => setTimeout(r, ms));
// Đẩy ra ngoài màn hình vẫn để lại nút trên taskbar (nhất là cửa sổ phiên cũ Chrome tự khôi phục) → SW_HIDE mới ẩn thật
const SW_HIDE = 0, SW_SHOWNA = 8;
const PS_EXE = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const PS_WIN = `Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public class OrbitaWin {
  delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc cb, IntPtr l);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr h, int idx);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
  public struct RECT { public int L, T, R, B; }
  public static void Do(uint pid, int cmd) {
    EnumWindows((h, l) => {
      uint p; GetWindowThreadProcessId(h, out p);
      if (p == pid && (GetWindowLong(h, -16) & 0x00C00000) == 0x00C00000) ShowWindow(h, cmd);
      return true;
    }, IntPtr.Zero);
  }
  public static int DoAt(uint pid, int cmd, int left, int top, int width, int height) {
    int n = 0;
    EnumWindows((h, l) => {
      uint p; GetWindowThreadProcessId(h, out p);
      if (p == pid && (GetWindowLong(h, -16) & 0x00C00000) == 0x00C00000) {
        RECT r; GetWindowRect(h, out r);
        if (Math.Abs(r.L - left) <= 2 && Math.Abs(r.T - top) <= 2 && Math.Abs((r.R - r.L) - width) <= 2 && Math.Abs((r.B - r.T) - height) <= 2) { ShowWindow(h, cmd); n++; }
      }
      return true;
    }, IntPtr.Zero);
    return n;
  }
}
'@
`;
function psWindows(pid, cmd, guardMs = 0) {
  let script = `${PS_WIN}[OrbitaWin]::Do(${Number(pid)}, ${cmd})`;
  if (guardMs) {
    script += `\n$end = [DateTime]::Now.AddMilliseconds(${guardMs}); while ([DateTime]::Now -lt $end) { Start-Sleep -Milliseconds 250; [OrbitaWin]::Do(${Number(pid)}, ${SW_HIDE}) }`;
  }
  return execFile(PS_EXE, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
    { windowsHide: true, timeout: guardMs + 10e3 }, () => {});
}
function psShowAt(pid, { left, top, width, height }) {
  const script = `${PS_WIN}$n = [OrbitaWin]::DoAt(${Number(pid)}, ${SW_SHOWNA}, ${left}, ${top}, ${width}, ${height}); Write-Output $n`;
  return new Promise(resolve => {
    execFile(PS_EXE, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
      { windowsHide: true, timeout: 10e3 }, (err, stdout) => resolve(parseInt(String(stdout).trim(), 10) || 0));
  });
}
// Ẩn/hiện cả app Orbita theo PID (như Cmd+H): không cửa sổ, không thu nhỏ xuống Dock, JS vẫn chạy (đã có cờ chống throttle)
const appProc = (pid, act, done) => execFile('osascript', ['-l', 'JavaScript', '-e',
  `ObjC.import('AppKit'); const app = $.NSRunningApplication.runningApplicationWithProcessIdentifier(${pid}); app.${act}`], done);
const appCall = (pid, act) => new Promise(r => appProc(pid, act, () => r()));
// Chạy run loop thay vì delay(): app.hidden chỉ cập nhật khi run loop chạy
const TICK = '$.NSRunLoop.currentRunLoop.runUntilDate($.NSDate.dateWithTimeIntervalSinceNow(0.25))';
// Orbita ẩn/thu nhỏ: trang tải mới không chạy requestAnimationFrame + báo hidden → Muse (Next.js) không dựng xong, mất client chat.
// Nạp trước mỗi trang: báo luôn "visible", rAF không chạy thì setTimeout 16ms thay.
const VISIBLE_SHIM = `(() => {
  Object.defineProperty(Document.prototype, 'visibilityState', { get: () => 'visible', configurable: true });
  Object.defineProperty(Document.prototype, 'hidden', { get: () => false, configurable: true });
  const raf = window.requestAnimationFrame.bind(window), caf = window.cancelAnimationFrame.bind(window);
  const t = new Map(); let seq = 0;
  window.requestAnimationFrame = cb => {
    const id = ++seq; let done = false;
    const run = ts => { if (done) return; done = true; t.delete(id); cb(ts); };
    t.set(id, [raf(run), setTimeout(() => run(performance.now()), 16)]);
    return id;
  };
  window.cancelAnimationFrame = id => { const v = t.get(id); if (v) { caf(v[0]); clearTimeout(v[1]); t.delete(id); } };
})();`;

function resolveBrowser() {
  const found = orbita.find();
  return { id: 'orbita', label: 'Orbita', path: found.exe, dir: found.dir, version: found.version };
}

// Cổng trống trên localhost cho CDP (đóng listener ngay trước khi Orbita mở)
function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

function httpJson(url, timeout = 1500) {
  return new Promise(resolve => {
    let done = false;
    const finish = v => { if (!done) { done = true; resolve(v); } };
    let req;
    try {
      req = http.get(url, res => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', d => { body += d; });
        res.on('end', () => { try { finish(JSON.parse(body)); } catch { finish(null); } });
      });
    } catch {
      return finish(null);
    }
    req.setTimeout(timeout, () => { req.destroy(); finish(null); });
    req.on('error', () => finish(null));
  });
}

// Chrome/Orbita tạo cả cây process con → Windows phải taskkill /T, không chỉ kill process chính
function killTree(proc) {
  if (!proc || proc.exitCode !== null || proc.killed) return;
  if (process.platform === 'win32') {
    execFile('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { windowsHide: true }, () => {});
    return;
  }
  try { proc.kill('SIGTERM'); } catch {}
  setTimeout(() => { try { proc.kill('SIGKILL'); } catch {} }, 1500).unref();
}

class Chrome extends EventEmitter {
  // proxy = { server: 'http://ip:port' | 'socks5://ip:port', host, username, password } — có user/pass thì trả lời đăng nhập proxy qua CDP Fetch
  // resolveProxy = async () => proxy | null: hỏi lại mỗi lần mở Orbita (đổi proxy chỉ cần đóng Orbita, lần sau tự mở với proxy mới)
  // profileName = tên tài khoản, ghi vào prefs GoLogin để profile có tên hiển thị
  // beforeNavigate = async () => {}: chèn trước khi vào Muse (nạp cookie nhập từ máy khác)
  // skipPrepare = true: chỉ mở profile để đọc dữ liệu, không ghi prefs GoLogin/fingerprint
  constructor({ profileDir, url, profileName = '', proxy = null, resolveProxy = null, beforeNavigate = null, skipPrepare = false }) {
    super();
    Object.assign(this, { profileDir, url, profileName, proxy, resolveProxy, beforeNavigate, skipPrepare });
    this.browser = 'Orbita';
    this.proc = null;
    this.ws = null;
    this.sessionId = '';
    this.seq = 0;
    this.pending = new Map();
    this.closing = false;
  }

  // Sẵn sàng = Orbita chạy VÀ đang gắn vào 1 tab. Mac: đóng cửa sổ thì Orbita vẫn chạy nhưng mất tab.
  get running() {
    return Boolean(this.proc && this.sessionId);
  }

  // Gọi chồng nhau (lúc khởi động) → dùng chung 1 lần mở
  start() {
    return (this.starting ||= this.launch().finally(() => { this.starting = null; }));
  }

  async launch() {
    if (this.proc && this.ws) return this.attach();
    if (this.proc) await this.close();
    const found = resolveBrowser();
    fs.mkdirSync(this.profileDir, { recursive: true });
    if (this.resolveProxy) this.proxy = await this.resolveProxy();
    const prep = this.skipPrepare ? {} : await orbita.prepare(this.profileDir, {
      id: path.basename(this.profileDir),
      name: this.profileName,
      proxyHost: this.proxy?.host || '',
      version: found.version,
    });
    const port = await freePort();
    const proc = spawn(found.path, [
      `--user-data-dir=${this.profileDir}`,
      `--remote-debugging-port=${port}`,
      '--remote-debugging-address=127.0.0.1',
      '--remote-allow-origins=*',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-background-mode',
      '--disable-crashpad',
      `--lang=${prep.language || 'en-US'}`,
      '--disable-blink-features=AutomationControlled',
      // Orbita thu nhỏ vẫn phải chạy JS bình thường để dò phiên Muse
      '--disable-background-timer-throttling',
      '--disable-renderer-backgrounding',
      '--disable-backgrounding-occluded-windows',
      ...(this.proxy ? [
        '--webrtc-ip-handling-policy=disable_non_proxied_udp',
        '--force-webrtc-ip-handling-policy',
        `--proxy-server=${this.proxy.server}`,
      ] : []),
      ...(IS_MAC ? [] : [`--window-position=${OFF.left},${OFF.top}`]), // mở sẵn ngoài màn hình, không nháy
      'about:blank', // mở trang trắng, gắn VISIBLE_SHIM rồi mới vào Muse
    ], {
      cwd: found.dir,
      stdio: 'ignore',
      windowsHide: true,
      env: { ...process.env, ...(prep.timezone ? { TZ: prep.timezone } : {}) },
    });
    this.proc = proc;
    proc.once('exit', () => this.onExit(proc));

    try {
      await this.connect(await this.waitCdp(port, proc));
      // Proxy có mật khẩu: bắt yêu cầu đăng nhập proxy ở cấp trình duyệt (mọi tab) rồi trả user/pass
      if (this.proxy?.username) await this.cmd('Fetch.enable', { handleAuthRequests: true, patterns: [{ urlPattern: '*' }] });
      await this.attach();
      // Cửa sổ phiên cũ Chrome khôi phục lúc mở có thể xuất hiện muộn → canh ẩn thêm 10s (show() sẽ dừng canh)
      if (IS_WIN) this.guard = psWindows(proc.pid, SW_HIDE, 10e3);
      await this.hide().catch(() => {}); // mở xong ẩn ngay; cần đăng nhập thì show()
      // Orbita mới mở đôi khi tự hiện lại ~1–2s sau (dựng cửa sổ đầu) → canh 10s, hiện lại thì ẩn lại; show() dừng canh
      if (IS_MAC) this.guard = appProc(proc.pid, `hide; for (let i = 0; i < 40; i++) { ${TICK}; if (!app.hidden) app.hide; }`, () => {});
      if (this.beforeNavigate) await this.beforeNavigate().catch(e => console.warn('[Chrome] beforeNavigate lỗi:', e.message));
      await this.cmd('Page.navigate', { url: this.url }, this.sessionId);
    } catch (e) {
      await this.close();
      throw e;
    }
  }

  // Chờ Orbita mở cổng CDP; Orbita thoát sớm (profile bị khoá, thiếu file...) → báo ngay
  async waitCdp(port, proc) {
    const deadline = Date.now() + 30e3;
    while (Date.now() < deadline) {
      if (proc.exitCode !== null) throw new Error(`Orbita thoát sớm (mã ${proc.exitCode}) — kiểm tra profile hoặc thử đóng Orbita đang chạy`);
      const info = await httpJson(`http://127.0.0.1:${port}/json/version`);
      if (info?.webSocketDebuggerUrl) return info.webSocketDebuggerUrl;
      await sleep(250);
    }
    throw new Error('Orbita không mở cổng CDP sau 30s');
  }

  connect(url) {
    return new Promise((resolve, reject) => {
      let settled = false;
      let ws;
      try { ws = new WebSocket(url); } catch (e) { return reject(e); }
      const timer = setTimeout(() => fail(new Error('Không kết nối được CDP của Orbita (quá 10s)')), 10e3);
      const fail = e => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        try { ws.close(); } catch {}
        reject(e);
      };
      ws.addEventListener('open', () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.ws = ws;
        ws.addEventListener('message', ev => this.onMessage(ev));
        ws.addEventListener('close', () => this.onWsClose(ws));
        ws.addEventListener('error', () => {}); // close sẽ theo sau
        resolve();
      });
      ws.addEventListener('error', () => fail(new Error('Không kết nối được CDP của Orbita')));
    });
  }

  onMessage(ev) {
    let msg;
    try { msg = JSON.parse(typeof ev.data === 'string' ? ev.data : Buffer.from(ev.data).toString('utf8')); } catch { return; }
    // Tab Muse bị đóng → bỏ phiên tab, lần gọi sau start() gắn lại
    if (msg.method === 'Target.detachedFromTarget' && msg.params?.sessionId === this.sessionId) this.sessionId = '';
    if (msg.method?.startsWith('Fetch.')) this.onFetch(msg);
    const p = msg.id != null && this.pending.get(msg.id);
    if (!p) return;
    this.pending.delete(msg.id);
    msg.error ? p.reject(new Error(msg.error.message)) : p.resolve(msg.result);
  }

  onWsClose(ws) {
    if (this.ws !== ws) return;
    this.ws = null;
    this.sessionId = '';
    for (const p of this.pending.values()) p.reject(new Error('Orbita đã đóng'));
    this.pending.clear();
    if (!this.closing && this.proc) killTree(this.proc);
  }

  // Gắn vào tab muse.ai (hoặc tab đầu tiên); không còn tab nào → mở tab mới
  async attach() {
    let target;
    for (let k = 0; k < 10 && !target; k++) {
      const { targetInfos } = await this.cmd('Target.getTargets');
      const pages = targetInfos.filter(t => t.type === 'page');
      target = pages.find(t => t.url.includes('muse.ai')) || pages[0];
      if (!target) await sleep(200);
    }
    const targetId = target ? target.targetId : (await this.cmd('Target.createTarget', { url: this.url })).targetId;
    const { sessionId } = await this.cmd('Target.attachToTarget', { targetId, flatten: true });
    await this.cmd('Page.enable', {}, sessionId); // thiếu Page.enable thì script nạp trước không chạy
    await this.cmd('Page.addScriptToEvaluateOnNewDocument', { source: VISIBLE_SHIM }, sessionId);
    Object.assign(this, { targetId, sessionId });
  }

  onFetch({ method, params, sessionId }) {
    const { requestId } = params;
    const reply = method === 'Fetch.authRequired'
      ? this.cmd('Fetch.continueWithAuth', { requestId, authChallengeResponse: params.authChallenge.source === 'Proxy'
        ? { response: 'ProvideCredentials', username: this.proxy.username, password: this.proxy.password || '' }
        : { response: 'Default' } }, sessionId)
      : this.cmd('Fetch.continueRequest', { requestId }, sessionId);
    reply.catch(() => {});
  }

  onExit(proc) {
    if (this.proc !== proc) return;
    this.guard?.kill();
    this.guard = null;
    this.proc = null;
    this.sessionId = '';
    this.ws = null;
    for (const p of this.pending.values()) p.reject(new Error('Orbita đã đóng'));
    this.pending.clear();
    this.emit('exit');
  }

  // Lệnh CDP; sessionId = lệnh cho tab Muse, không có = lệnh cho cả trình duyệt
  // Quá timeoutMs không trả lời (trang treo) → lỗi, không chờ mãi
  cmd(method, params = {}, sessionId, timeoutMs = 60e3) {
    if (!this.ws || this.ws.readyState !== 1) return Promise.reject(new Error('Orbita đã đóng'));
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Orbita không trả lời ${method} (quá ${timeoutMs / 1000}s)`));
      }, timeoutMs);
      const done = f => v => { clearTimeout(timer); f(v); };
      this.pending.set(id, { resolve: done(resolve), reject: done(reject) });
      this.ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
  }

  async evaluate(expression, timeoutMs) {
    if (this.ws && !this.sessionId) throw new Error('Orbita mất tab Muse');
    const r = await this.cmd('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, this.sessionId, timeoutMs);
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
  }

  // Về cửa sổ thường rồi mới đặt vị trí (Chromium không cho đổi vị trí khi đang thu nhỏ/phóng to)
  async setWindow(bounds) {
    const { windowId } = await this.cmd('Browser.getWindowForTarget', { targetId: this.targetId });
    await this.cmd('Browser.setWindowBounds', { windowId, bounds: { windowState: 'normal' } });
    if (bounds) await this.cmd('Browser.setWindowBounds', { windowId, bounds });
  }

  // Win32 chỉ ẩn được cửa sổ đang có; chờ PowerShell nạp xong để show() chắc chắn thấy cửa sổ hiện lại
  winShow(visible) {
    if (!IS_WIN || !this.proc) return Promise.resolve();
    return new Promise(resolve => {
      let done = false;
      const finish = () => { if (!done) { done = true; resolve(); } };
      const p = psWindows(this.proc.pid, visible ? SW_SHOWNA : SW_HIDE);
      p.once('exit', finish);
      p.once('error', finish);
      setTimeout(finish, 3000).unref();
    });
  }

  // Chỉ hiện cửa sổ Muse (khớp đúng vị trí vừa đặt); cửa sổ phiên cũ vẫn ẩn, không lọt lên taskbar
  async winShowTarget(bounds) {
    if (!IS_WIN || !this.proc) return;
    const n = await psShowAt(this.proc.pid, bounds);
    if (!n) await this.winShow(true); // không khớp được (DPI lạ...) → hiện tất cả để còn đăng nhập được
  }

  async show() {
    this.guard?.kill();
    const bounds = IS_MAC ? null : { left: 80, top: 40, width: 1200, height: 860 };
    if (IS_MAC) await appCall(this.proc.pid, 'unhide');
    await this.setWindow(bounds);
    if (IS_WIN) await this.winShowTarget(bounds);
    await this.cmd('Target.activateTarget', { targetId: this.targetId });
    if (IS_MAC) await appCall(this.proc.pid, 'activateWithOptions(2)'); // 2 = bỏ qua app khác, đưa Orbita lên trước
  }

  // Mac: Orbita vừa mở chưa khởi động xong thì lệnh hide bị bỏ qua → thử lại tới khi ẩn được (tối đa ~10s)
  async hide() {
    if (!this.proc) return;
    if (IS_MAC) return appCall(this.proc.pid, `hide; for (let i = 0; i < 40 && !app.hidden; i++) { ${TICK}; app.hide; }`);
    await this.setWindow(OFF);
    await this.winShow(false);
  }

  async clearSiteData(origin) {
    await this.cmd('Storage.clearDataForOrigin', { origin, storageTypes: 'all' });
    await this.cmd('Page.navigate', { url: this.url }, this.sessionId);
  }

  async close() {
    const proc = this.proc;
    this.closing = true;
    try {
      if (this.ws) await this.cmd('Browser.close').catch(() => {});
      if (!proc) return;
      const exited = new Promise(r => proc.exitCode !== null ? r() : proc.once('exit', r));
      const timer = setTimeout(() => killTree(proc), 3000);
      await Promise.race([exited, sleep(8000)]);
      clearTimeout(timer);
      killTree(proc);
    } finally {
      this.guard?.kill();
      this.guard = null;
      if (this.proc === proc) this.proc = null;
      this.sessionId = '';
      try { this.ws?.close(); } catch {}
      this.ws = null;
      this.closing = false;
    }
  }
}

module.exports = { Chrome, resolveBrowser };
