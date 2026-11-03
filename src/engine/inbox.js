/**
 * INBOX — đọc mã đăng nhập Muse trong hộp thư tạm.
 * Tự chọn dịch vụ theo domain của email:
 *  - fviainboxes.com: /messages?username=&domain= (Turnstile đang tắt), tiêu đề "Use code 123456 to log in"
 *  - còn lại: API công khai tinyhost.shop /api/email/{domain}/{user}/ (không cần token)
 * Chỉ lấy 6 số trong tiêu đề (hoặc thân thư), không cần đăng nhập hộp thư.
 */

const https = require('https');

const BASE_FVIA = 'https://fviainboxes.com';
const BASE_TINYHOST = 'https://tinyhost.shop';
const CODE_LIFETIME_MS = 12 * 60e3; // mã Meta sống ~10 phút; rộng tay một chút vì đồng hồ máy có thể lệch
const TINYHOST_TZ = '+07:00'; // tinyhost trả giờ địa phương VN, không kèm múi giờ
const sleep = ms => new Promise(r => setTimeout(r, ms));

function requestJson(url, timeoutMs = 15e3) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, {
      headers: {
        accept: 'application/json',
        'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/135.0.0.0 Safari/537.36',
      },
      timeout: timeoutMs,
    }, res => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', d => { body += d; });
      res.on('end', () => {
        if (res.statusCode < 200 || res.statusCode >= 300) {
          const hint = res.statusCode === 401 || res.statusCode === 403
            ? ' — hộp thư có thể đang chặn/ bật Turnstile, mở web hộp thư để xác nhận rồi thử lại'
            : '';
          reject(new Error(`Hộp thư trả lỗi HTTP ${res.statusCode}${hint}.`));
          return;
        }
        try {
          resolve(JSON.parse(body));
        } catch {
          reject(new Error('Hộp thư trả dữ liệu không phải JSON.'));
        }
      });
    });
    req.on('timeout', () => req.destroy(new Error('Hộp thư không phản hồi (quá 15s).')));
    req.on('error', reject);
  });
}

function splitEmail(email) {
  const m = /^([^@\s]+)@([^@\s]+)$/.exec(String(email || '').trim());
  if (!m) throw new Error(`Email không hợp lệ: ${email}`);
  return { user: m[1], domain: m[2].toLowerCase() };
}

// Mã đăng nhập nằm ngay trong tiêu đề thư của Meta; thư khác thì dò trong thân
function codeFromText(text) {
  const hit = /\b(\d{6})\b/.exec(String(text || ''));
  return hit ? hit[1] : null;
}

// tinyhost: { emails: [{ id, subject, date: '2026-10-29T07:46:59', body, html_body }] }
async function listTinyhost(email) {
  const { user, domain } = splitEmail(email);
  const data = await requestJson(`${BASE_TINYHOST}/api/email/${encodeURIComponent(domain)}/${encodeURIComponent(user)}/?page=1&limit=20`);
  if (!Array.isArray(data?.emails)) {
    throw new Error(data?.detail ? `Hộp thư báo: ${data.detail}` : 'Hộp thư tinyhost trả dữ liệu không hợp lệ.');
  }
  return data.emails.map(m => ({
    code: codeFromText(m.subject) || codeFromText(m.body),
    at: Date.parse(`${String(m.date || '').replace(' ', 'T')}${TINYHOST_TZ}`) || 0,
  }));
}

// fviainboxes: { result: [{ subject, createdAt (giây) }] }
async function listFviainboxes(email) {
  const { user, domain } = splitEmail(email);
  const data = await requestJson(`${BASE_FVIA}/messages?username=${encodeURIComponent(user)}&domain=${encodeURIComponent(domain)}`);
  if (!Array.isArray(data?.result)) {
    throw new Error(data?.error ? `Hộp thư báo: ${data.error}` : 'Hộp thư trả dữ liệu không hợp lệ.');
  }
  return data.result.map(m => ({ code: codeFromText(m.subject), at: (Number(m.createdAt) || 0) * 1000 }));
}

// Web đọc mã riêng (vd otp.haiproxy.top): URL dán kèm sau email trong tên profile
// https://otp.haiproxy.top/read?email=...&key=... → API thật là /otp?email=...&key=...
async function listOtpPage(url) {
  let u;
  try { u = new URL(String(url)); } catch { throw new Error('Link đọc mã OTP không hợp lệ.'); }
  const api = new URL('/otp', u.origin);
  const email = u.searchParams.get('email') || '';
  const key = u.searchParams.get('key') || '';
  if (email) api.searchParams.set('email', email);
  if (key) api.searchParams.set('key', key);
  const d = await requestJson(api.toString());
  if (d?.error) throw new Error(`Web đọc mã báo: ${d.error}`);
  const otp = String(d?.otp || '').trim();
  const code = /^\d{4,8}$/.test(otp) ? otp : codeFromText(otp) || codeFromText(d?.subject);
  if (!code) return [];
  return [{ code, at: Date.parse(d.receivedAt) || Date.now() }];
}

// lay2fa.xyz/<email>: trang web bọc tinyhost; API công khai /api/tempmail/inbox/{domain}/{user}
// → { emails: [{ subject: "Dùng mã 152950 để đăng nhập", date: '2026-11-03 03:18:12', ... }] }
// date không kèm múi giờ nhưng là giờ UTC (khác tinyhost); arrived_at (ms) chính xác hơn nên ưu tiên.
async function listLay2fa(url) {
  let email;
  try { email = decodeURIComponent(new URL(String(url)).pathname.replace(/^\//, '')); } catch { throw new Error('Link đọc mã OTP không hợp lệ.'); }
  const { user, domain } = splitEmail(email);
  const data = await requestJson(`https://lay2fa.xyz/api/tempmail/inbox/${encodeURIComponent(domain)}/${encodeURIComponent(user)}?page=1&limit=20`);
  if (!Array.isArray(data?.emails)) throw new Error(data?.error ? `lay2fa báo: ${data.error}` : 'lay2fa trả dữ liệu không hợp lệ.');
  return data.emails.map(m => ({
    code: codeFromText(m.subject) || codeFromText(m.body),
    at: Number(m.arrived_at) || Date.parse(`${String(m.date || '').replace(' ', 'T')}Z`) || 0,
  }));
}

// Có link OTP riêng thì đọc ở đó; không thì theo domain: fviainboxes.com hoặc tinyhost.shop
function listMessages(email, { otpUrl = '' } = {}) {
  if (/^https?:\/\/([^/]+\.)?lay2fa\.xyz\//i.test(otpUrl)) return listLay2fa(otpUrl);
  if (otpUrl) return listOtpPage(otpUrl);
  const { domain } = splitEmail(email);
  return /(^|\.)fviainboxes\.com$/.test(domain) ? listFviainboxes(email) : listTinyhost(email);
}

/**
 * Chờ mã mới trong hộp thư.
 * - Ưu tiên thư có thời gian >= after (mã vừa được Meta gửi cho lần đăng nhập này).
 * - Chưa có thư mới sau fallbackAfterMs thì dùng mã mới nhất còn hạn (Meta hay dùng lại mã cũ
 *   trong 10 phút, nên lần thử lại không phải chờ thêm).
 */
async function waitForLoginCode(email, {
  otpUrl = '',
  after = 0,
  timeoutMs = 120e3,
  pollMs = 3000,
  fallbackAfterMs = 20e3,
  now = Date.now,
} = {}) {
  const started = now();
  let newest = null;
  let lastError = null;
  while (now() - started < timeoutMs) {
    try {
      const list = await listMessages(email, { otpUrl });
      const candidates = list
        .filter(m => m.code && m.at >= now() - CODE_LIFETIME_MS)
        .sort((a, b) => b.at - a.at);
      if (candidates[0]) newest = candidates[0];
      const fresh = candidates.find(m => m.at >= after);
      if (fresh) return fresh.code;
      if (newest && now() - started >= fallbackAfterMs) return newest.code;
    } catch (e) {
      lastError = e;
    }
    await sleep(pollMs);
  }
  if (newest) return newest.code;
  throw lastError || new Error('Không thấy mã đăng nhập trong hộp thư.');
}

module.exports = { listMessages, waitForLoginCode, codeFromText, splitEmail };
