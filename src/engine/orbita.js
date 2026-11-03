/**
 * ORBITA — tìm bản Orbita 135 kèm app và chuẩn bị profile GoLogin-native.
 * Trước khi mở, ghi khối 'gologin' vào Default/Preferences + orbita.config (cùng cơ chế
 * TTManager/GoLogin): Orbita tự spoof UA, UA-CH, WebGL, screen, timezone, canvas/audio
 * noise ở tầng engine, không inject JS. Orbita 152+ đòi profile token GoLogin nên chỉ
 * dùng bản 135 chạy offline.
 */

const crypto = require('crypto');
const fs = require('fs');
const https = require('https');
const path = require('path');

const IS_MAC = process.platform === 'darwin';
const MAX_OFFLINE_MAJOR = 135;
const TEMPLATE = require('./templates/gologin_fp_template.json');

const GPUS = [
  ['Google Inc. (Intel)', 'ANGLE (Intel, Intel(R) HD Graphics 520 Direct3D11 vs_5_0 ps_5_0, D3D11)'],
  ['Google Inc. (Intel)', 'ANGLE (Intel, Intel(R) HD Graphics 530 Direct3D11 vs_5_0 ps_5_0, D3D11)'],
  ['Google Inc. (Intel)', 'ANGLE (Intel, Intel(R) HD Graphics 620 Direct3D11 vs_5_0 ps_5_0, D3D11)'],
  ['Google Inc. (Intel)', 'ANGLE (Intel, Intel(R) UHD Graphics 620 Direct3D11 vs_5_0 ps_5_0, D3D11)'],
  ['Google Inc. (Intel)', 'ANGLE (Intel, Intel(R) UHD Graphics 630 Direct3D11 vs_5_0 ps_5_0, D3D11)'],
  ['Google Inc. (Intel)', 'ANGLE (Intel, Intel(R) UHD Graphics 730 Direct3D11 vs_5_0 ps_5_0, D3D11)'],
  ['Google Inc. (Intel)', 'ANGLE (Intel, Intel(R) UHD Graphics 770 Direct3D11 vs_5_0 ps_5_0, D3D11)'],
  ['Google Inc. (Intel)', 'ANGLE (Intel, Intel(R) Iris(R) Plus Graphics 640 Direct3D11 vs_5_0 ps_5_0, D3D11)'],
  ['Google Inc. (Intel)', 'ANGLE (Intel, Intel(R) Iris(R) Xe Graphics Direct3D11 vs_5_0 ps_5_0, D3D11)'],
  ['Google Inc. (Intel)', 'ANGLE (Intel, Intel(R) Arc(TM) A380 Graphics Direct3D11 vs_5_0 ps_5_0, D3D11)'],
  ['Google Inc. (Intel)', 'ANGLE (Intel, Intel(R) Arc(TM) A750 Graphics Direct3D11 vs_5_0 ps_5_0, D3D11)'],
  ['Google Inc. (Intel)', 'ANGLE (Intel, Intel(R) Arc(TM) A770 Graphics Direct3D11 vs_5_0 ps_5_0, D3D11)'],
  ['Google Inc. (NVIDIA)', 'ANGLE (NVIDIA, NVIDIA GeForce GT 730 Direct3D11 vs_5_0 ps_5_0, D3D11)'],
  ['Google Inc. (NVIDIA)', 'ANGLE (NVIDIA, NVIDIA GeForce GTX 750 Ti Direct3D11 vs_5_0 ps_5_0, D3D11)'],
  ['Google Inc. (NVIDIA)', 'ANGLE (NVIDIA, NVIDIA GeForce GTX 960 Direct3D11 vs_5_0 ps_5_0, D3D11)'],
  ['Google Inc. (NVIDIA)', 'ANGLE (NVIDIA, NVIDIA GeForce GTX 970 Direct3D11 vs_5_0 ps_5_0, D3D11)'],
  ['Google Inc. (NVIDIA)', 'ANGLE (NVIDIA, NVIDIA GeForce GTX 1050 Direct3D11 vs_5_0 ps_5_0, D3D11)'],
  ['Google Inc. (NVIDIA)', 'ANGLE (NVIDIA, NVIDIA GeForce GTX 1050 Ti Direct3D11 vs_5_0 ps_5_0, D3D11)'],
  ['Google Inc. (NVIDIA)', 'ANGLE (NVIDIA, NVIDIA GeForce GTX 1060 6GB Direct3D11 vs_5_0 ps_5_0, D3D11)'],
  ['Google Inc. (NVIDIA)', 'ANGLE (NVIDIA, NVIDIA GeForce GTX 1650 Direct3D11 vs_5_0 ps_5_0, D3D11)'],
  ['Google Inc. (NVIDIA)', 'ANGLE (NVIDIA, NVIDIA GeForce GTX 1660 Direct3D11 vs_5_0 ps_5_0, D3D11)'],
  ['Google Inc. (NVIDIA)', 'ANGLE (NVIDIA, NVIDIA GeForce GTX 1660 Ti Direct3D11 vs_5_0 ps_5_0, D3D11)'],
  ['Google Inc. (NVIDIA)', 'ANGLE (NVIDIA, NVIDIA GeForce RTX 2060 Direct3D11 vs_5_0 ps_5_0, D3D11)'],
  ['Google Inc. (NVIDIA)', 'ANGLE (NVIDIA, NVIDIA GeForce RTX 2070 Direct3D11 vs_5_0 ps_5_0, D3D11)'],
  ['Google Inc. (NVIDIA)', 'ANGLE (NVIDIA, NVIDIA GeForce RTX 2080 Direct3D11 vs_5_0 ps_5_0, D3D11)'],
  ['Google Inc. (NVIDIA)', 'ANGLE (NVIDIA, NVIDIA GeForce RTX 3050 Direct3D11 vs_5_0 ps_5_0, D3D11)'],
  ['Google Inc. (NVIDIA)', 'ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 Direct3D11 vs_5_0 ps_5_0, D3D11)'],
  ['Google Inc. (NVIDIA)', 'ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 Ti Direct3D11 vs_5_0 ps_5_0, D3D11)'],
  ['Google Inc. (NVIDIA)', 'ANGLE (NVIDIA, NVIDIA GeForce RTX 3070 Direct3D11 vs_5_0 ps_5_0, D3D11)'],
  ['Google Inc. (NVIDIA)', 'ANGLE (NVIDIA, NVIDIA GeForce RTX 3080 Direct3D11 vs_5_0 ps_5_0, D3D11)'],
  ['Google Inc. (NVIDIA)', 'ANGLE (NVIDIA, NVIDIA GeForce RTX 4060 Direct3D11 vs_5_0 ps_5_0, D3D11)'],
  ['Google Inc. (NVIDIA)', 'ANGLE (NVIDIA, NVIDIA GeForce RTX 4070 Direct3D11 vs_5_0 ps_5_0, D3D11)'],
  ['Google Inc. (NVIDIA)', 'ANGLE (NVIDIA, NVIDIA Quadro P620 Direct3D11 vs_5_0 ps_5_0, D3D11)'],
  ['Google Inc. (NVIDIA)', 'ANGLE (NVIDIA, NVIDIA Quadro P1000 Direct3D11 vs_5_0 ps_5_0, D3D11)'],
  ['Google Inc. (NVIDIA)', 'ANGLE (NVIDIA, NVIDIA T600 Direct3D11 vs_5_0 ps_5_0, D3D11)'],
  ['Google Inc. (AMD)', 'ANGLE (AMD, AMD Radeon R7 360 Series Direct3D11 vs_5_0 ps_5_0, D3D11)'],
  ['Google Inc. (AMD)', 'ANGLE (AMD, AMD Radeon RX 550 Series Direct3D11 vs_5_0 ps_5_0, D3D11)'],
  ['Google Inc. (AMD)', 'ANGLE (AMD, AMD Radeon RX 570 Series Direct3D11 vs_5_0 ps_5_0, D3D11)'],
  ['Google Inc. (AMD)', 'ANGLE (AMD, AMD Radeon RX 580 Series Direct3D11 vs_5_0 ps_5_0, D3D11)'],
  ['Google Inc. (AMD)', 'ANGLE (AMD, AMD Radeon RX 590 Series Direct3D11 vs_5_0 ps_5_0, D3D11)'],
  ['Google Inc. (AMD)', 'ANGLE (AMD, AMD Radeon RX 5600 XT Direct3D11 vs_5_0 ps_5_0, D3D11)'],
  ['Google Inc. (AMD)', 'ANGLE (AMD, AMD Radeon RX 5700 XT Direct3D11 vs_5_0 ps_5_0, D3D11)'],
  ['Google Inc. (AMD)', 'ANGLE (AMD, AMD Radeon RX 6600 Direct3D11 vs_5_0 ps_5_0, D3D11)'],
  ['Google Inc. (AMD)', 'ANGLE (AMD, AMD Radeon RX 6600 XT Direct3D11 vs_5_0 ps_5_0, D3D11)'],
  ['Google Inc. (AMD)', 'ANGLE (AMD, AMD Radeon RX 6700 XT Direct3D11 vs_5_0 ps_5_0, D3D11)'],
  ['Google Inc. (AMD)', 'ANGLE (AMD, AMD Radeon RX 7600 Direct3D11 vs_5_0 ps_5_0, D3D11)'],
  ['Google Inc. (AMD)', 'ANGLE (AMD, AMD Radeon(TM) Vega 8 Graphics Direct3D11 vs_5_0 ps_5_0, D3D11)'],
  ['Google Inc. (AMD)', 'ANGLE (AMD, AMD Radeon(TM) Vega 11 Graphics Direct3D11 vs_5_0 ps_5_0, D3D11)'],
];
const SCREENS = [
  [1280, 720, 1.0], [1366, 768, 1.0], [1440, 900, 1.0], [1536, 864, 1.25],
  [1600, 900, 1.0], [1680, 1050, 1.0], [1920, 1080, 1.0], [1920, 1200, 1.0],
  [2048, 1152, 1.0], [2256, 1504, 1.5], [2560, 1080, 1.0], [2560, 1440, 1.0],
  [2560, 1440, 1.25], [2560, 1600, 1.25], [2880, 1800, 1.5], [3200, 1800, 1.5],
  [3440, 1440, 1.0], [3840, 2160, 1.5], [3840, 2160, 2.0],
];
const MEMORY = [
  [2, 4], [4, 4], [4, 8], [6, 8], [8, 8], [8, 16],
  [10, 16], [12, 16], [12, 32], [16, 16], [16, 32], [20, 32],
];
const TOUCH = [0, 0, 10];
const LANG_BY_COUNTRY = {
  US: 'en-US', GB: 'en-GB', VN: 'vi-VN', JP: 'ja-JP', KR: 'ko-KR',
  CN: 'zh-CN', TW: 'zh-TW', DE: 'de-DE', FR: 'fr-FR', ES: 'es-ES',
  MX: 'es-MX', BR: 'pt-BR', PT: 'pt-PT', RU: 'ru-RU', TH: 'th-TH',
  ID: 'id-ID', SG: 'en-SG', MY: 'en-MY', PH: 'en-PH', IN: 'en-IN',
  IT: 'it-IT', NL: 'nl-NL', TR: 'tr-TR', AU: 'en-AU', CA: 'en-CA',
};
const SECURED = [
  'webGpu', 'webgl', 'webglParams', 'webRTC', 'webrtc', 'mediaDevices', 'plugins',
  'audioContext', 'canvasMode', 'canvasNoise', 'webgl_noice_enable', 'webglNoiceEnable',
  'webgl_noise_enable', 'client_rects_noise_enable', 'webgl_noise_value', 'webglNoiseValue',
  'getClientRectsNoice', 'get_client_rects_noise',
];

const pick = arr => arr[Math.floor(Math.random() * arr.length)];
const readJson = file => {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
};
const writeJson = (file, data) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data));
  fs.renameSync(tmp, file);
};

// Thư mục chứa chrome.exe: bản kèm app (resources/ khi đóng gói, repo khi dev), rồi bản cài riêng.
function candidateDirs() {
  const dirs = [];
  if (process.resourcesPath) dirs.push(path.join(process.resourcesPath, 'orbita-browser'));
  dirs.push(path.join(__dirname, '..', '..', 'orbita-browser'));
  if (IS_MAC) {
    dirs.push('/Applications/Orbita.app/Contents/MacOS');
  } else {
    const env = process.env;
    if (env.LOCALAPPDATA) dirs.push(path.join(env.LOCALAPPDATA, 'OrbitaBrowser'));
    if (env.PROGRAMFILES) dirs.push(path.join(env.PROGRAMFILES, 'Orbita'));
    if (env['PROGRAMFILES(X86)']) dirs.push(path.join(env['PROGRAMFILES(X86)'], 'Orbita'));
  }
  return [...new Set(dirs.map(d => path.resolve(d)))];
}

const exeIn = dir => path.join(dir, IS_MAC ? 'Orbita' : 'chrome.exe');
const readVersion = dir => {
  try { return fs.readFileSync(path.join(dir, 'version'), 'utf8').trim(); } catch { return ''; }
};
// Bản không ghi version (Orbita Mac) coi như 135 để UA không thành Chrome/0.
const majorOf = version => {
  const n = parseInt(String(version || '').split('.')[0], 10);
  return n > 0 ? n : 135;
};

function find() {
  const all = candidateDirs()
    .map(dir => ({ dir, exe: exeIn(dir), version: readVersion(dir) }))
    .filter(b => fs.existsSync(b.exe));
  if (!all.length) {
    throw new Error(`Không tìm thấy Orbita kèm app (${candidateDirs().join(' | ')}) — cài lại app hoặc đặt orbita-browser cạnh tool`);
  }
  const offline = all.filter(b => majorOf(b.version) <= MAX_OFFLINE_MAJOR);
  if (!offline.length) {
    throw new Error(`Orbita ${all[0].version} cần profile token GoLogin (chỉ chạy online). Dùng bản Orbita 135 kèm app.`);
  }
  return offline[0];
}

function newFp() {
  const [cores, memory] = pick(MEMORY);
  return {
    screen: [...pick(SCREENS)],
    gpu: Math.floor(Math.random() * GPUS.length),
    cores,
    memory,
    touch: pick(TOUCH),
    dnt: Math.random() < 0.5,
    canvas_noise: Number((0.3 + Math.random() * 0.6).toFixed(6)),
    audio_noise: 1e-8 + Math.random() * (1e-6 - 1e-8),
    client_noise: Number((2 + Math.random() * 13).toFixed(4)),
    webgl_noise: Number((20 + Math.random() * 70).toFixed(5)),
    uid: crypto.randomBytes(16).toString('hex'),
  };
}

// Fingerprint cố định theo profile: mở lại nhiều lần vẫn cùng máy, cùng WebGL/screen.
function loadFp(profileDir) {
  const file = path.join(profileDir, 'orbita-fp.json');
  const fp = readJson(file);
  if (fp && Array.isArray(fp.screen) && fp.screen.length >= 2) return fp;
  const fresh = newFp();
  writeJson(file, fresh);
  return fresh;
}

const geoCache = new Map();
const sleep = ms => new Promise(r => setTimeout(r, ms));

function getJson(url, timeout = 4000) {
  return new Promise(resolve => {
    let done = false;
    const finish = v => { if (!done) { done = true; resolve(v); } };
    let req;
    try {
      req = https.get(url, { headers: { 'User-Agent': 'Mozilla/5.0' } }, res => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', d => { body += d; });
        res.on('end', () => { try { finish(JSON.parse(body)); } catch { finish({}); } });
      });
    } catch {
      return finish({});
    }
    req.setTimeout(timeout, () => { req.destroy(); finish({}); });
    req.on('error', () => finish({}));
  });
}

function geoFrom(data) {
  const d = data || {};
  const [lat, lon] = String(d.loc || '').split(',').map(Number);
  return {
    country: String(d.country || '').toUpperCase(),
    tz: String(d.timezone || ''),
    city: String(d.city || ''),
    lat: Number.isFinite(lat) ? lat : null,
    lon: Number.isFinite(lon) ? lon : null,
  };
}

// Quốc gia/timezone theo IP proxy (ipinfo), cache 6 giờ; lỗi mạng dùng lại kết quả cũ.
async function geoFor(proxyHost) {
  const key = proxyHost || '__host__';
  const hit = geoCache.get(key);
  if (hit && Date.now() - hit.at < (hit.geo.country ? 6 * 3600e3 : 10 * 60e3)) return hit.geo;
  const url = proxyHost ? `https://ipinfo.io/${encodeURIComponent(proxyHost)}/json` : 'https://ipinfo.io/json';
  const geo = geoFrom(await getJson(url));
  geoCache.set(key, { at: Date.now(), geo });
  return geo;
}

function languageFor(geo) {
  const raw = LANG_BY_COUNTRY[geo.country] || 'en-US';
  const first = raw.split(',')[0] || 'en-US';
  const base = first.split('-')[0];
  return { first, header: `${first},${base};q=0.9`, list: `${first},${base}` };
}

function timezoneFor(geo) {
  if (geo.tz) return geo.tz;
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Ho_Chi_Minh'; } catch { return 'Asia/Ho_Chi_Minh'; }
}

function setGeolocation(g, geo) {
  const enabled = geo.lat != null && geo.lon != null;
  const base = { accuracy: 100, latitude: geo.lat || 0, longitude: geo.lon || 0 };
  g.geoLocation = { ...base };
  g.geolocation = {
    ...base,
    customize: true,
    enabled,
    fillBasedOnIp: enabled,
    mode: enabled ? 'noise' : 'prompt',
  };
}

function applyPrefs(profileDir, { id, name, fp }, geo, version) {
  const major = majorOf(version);
  fp.major = major;
  const { first, header, list } = languageFor(geo);
  const tz = timezoneFor(geo);
  const ua = `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36`;
  const [vendor, renderer] = GPUS[Number(fp.gpu || 0) % GPUS.length];
  const screen = [...(fp.screen || [1920, 1080, 1])];
  while (screen.length < 3) screen.push(1);
  const [screenW, screenH, dpr] = [Number(screen[0]) || 1920, Number(screen[1]) || 1080, Number(screen[2]) || 1];
  const cores = Number(fp.cores) || 4;
  const memory = Number(fp.memory) || 8;
  const canvasNoise = Number(fp.canvas_noise) || 0.5;
  const audioNoise = Number(fp.audio_noise) || 1e-7;
  const clientNoise = Number(fp.client_noise) || 5;
  const webglNoise = Number(fp.webgl_noise) || 50;

  const g = JSON.parse(JSON.stringify(TEMPLATE));
  g.profile_id = String(id || '');
  g.name = String(name || '');
  g.userAgent = ua;
  g.devicePixelRatio = dpr;
  g.screenWidth = screenW;
  g.screenHeight = screenH;
  g.hardwareConcurrency = cores;
  g.deviceMemory = memory * 1024;
  g.doNotTrack = Boolean(fp.dnt);
  g.language = header;
  g.languages = list;
  g.langHeader = header;
  g.timezone = { id: tz };
  g.browserType = 'chrome';
  g.os = 'win';
  g.is_m1 = false;
  g.startUrl = 'about:blank';
  g.proxy = { mode: 'none' };
  g.proxyEnabled = false;
  g.extensions = { enabled: true, names: [], preloadCustom: true };
  g.chromeExtensions = [];
  g.userChromeExtensions = [];
  g.navigator = {
    ...(g.navigator || {}),
    platform: 'Win32',
    maxTouchPoints: Number(fp.touch) || 0,
    resolution: `${screenW}x${screenH}`,
    language: header,
    languages: list,
    userAgent: ua,
    deviceMemory: memory,
    hardwareConcurrency: cores,
    doNotTrack: Boolean(fp.dnt),
  };
  g.webGLMetadata = { mode: 'mask', vendor, renderer };
  const meta = { vendor, renderer, mode: true };
  g.webGl = { metadata: meta };
  g.webgl = { metadata: { ...meta } };
  g.canvas = { mode: 'noise', noise: canvasNoise };
  g.canvasMode = 'noise';
  g.canvasNoise = canvasNoise;
  g.clientRects = { mode: true, noise: clientNoise };
  g.client_rects_noise_enable = true;
  g.getClientRectsNoice = clientNoise;
  g.get_client_rects_noise = clientNoise;
  g.webGL = { mode: 'noise', noise: webglNoise, getClientRectsNoise: clientNoise };
  // Orbita 135 đọc mấy cờ này dạng boolean; để chuỗi 'noise' làm renderer crash
  // (pixelscan/iphey → STATUS_BREAKPOINT) — giống gologin_prefs.py của TTManager.
  for (const key of ['webgl_noice_enable', 'webglNoiceEnable', 'webgl_noise_enable']) g[key] = major >= 135 ? true : 'noise';
  g.webgl_noise_value = webglNoise;
  g.webglNoiseValue = webglNoise;
  g.audioContext = { enable: true, noiseValue: audioNoise };
  setGeolocation(g, geo);
  if (major >= 135) {
    // Orbita 135 bỏ override media/WebRTC kiểu cũ — còn để trong prefs là crash khi trang đọc WebRTC
    for (const key of ['mediaDevices', 'webRTC', 'webRtc']) delete g[key];
  } else {
    g.mediaDevices = {
      ...(g.mediaDevices || {}),
      enable: true, enableMasking: true, uid: fp.uid || '',
      audioInputs: 3, audioOutputs: 0, videoInputs: 1,
    };
    for (const key of ['webRTC', 'webRtc']) {
      g[key] = {
        ...(g[key] || {}),
        customize: true, enabled: true, fillBasedOnIp: true, fill_based_on_ip: true,
        localIpMasking: true, local_ip_masking: true, mode: 'noise',
      };
      for (const ipKey of ['publicIp', 'publicIP', 'public_ip']) {
        if (ipKey in g[key]) g[key][ipKey] = null;
      }
    }
  }
  g.mobile = { enable: false, width: screenW, height: screenH, device_scale_factor: dpr };
  // Orbita 135 đọc fonts dạng chuỗi JSON, không phải object
  const fonts = { ...(g.fonts || {}), enableMasking: true };
  g.fonts = major >= 135 ? JSON.stringify(fonts) : fonts;
  g.plugins = { all_enable: true, flash_enable: true };
  g.storage = { bookmarks: true, enable: true, extensions: true, history: true, local: true, passwords: true, session: true };

  const prefFile = path.join(profileDir, 'Default', 'Preferences');
  const prefs = readJson(prefFile) || {};
  prefs.gologin = g;
  // Profile xuất từ máy khác mang theo proxy cũ (vd. relay 127.0.0.1:<cổng máy cũ>) → máy mới ERR_PROXY_CONNECTION_FAILED. Proxy luôn do cờ --proxy-server quyết định.
  delete prefs.proxy;
  // Tắt bong bóng lưu mật khẩu của Chromium (che form đăng nhập/2FA)
  prefs.credentials_enable_service = false;
  prefs.credentials_enable_autosignin = false;
  prefs.profile = { ...(prefs.profile || {}), password_manager_enabled: false };
  prefs.intl = { ...(prefs.intl || {}), selected_languages: list };
  writeJson(prefFile, prefs);

  const secured = Object.fromEntries(SECURED.filter(k => k in g).map(k => [k, g[k]]));
  writeJson(path.join(profileDir, 'orbita.config'), {
    intl: { accept_languages: list, selected_languages: list, app_locale: first, forced_languages: [first] },
    gologin: { profile_token: '', ...secured },
  });
  return { fp, language: first, timezone: tz };
}

// Gọi trước mỗi lần mở Orbita: tạo fingerprint lần đầu, rồi ghi lại prefs theo proxy hiện tại.
async function prepare(profileDir, { id, name, proxyHost, version }) {
  fs.mkdirSync(profileDir, { recursive: true });
  const geo = await geoFor(proxyHost);
  const fp = loadFp(profileDir);
  const applied = applyPrefs(profileDir, { id, name, fp }, geo, version);
  return { ...applied, geo };
}

module.exports = { find, prepare, geoFor, readVersion, majorOf, candidateDirs };
