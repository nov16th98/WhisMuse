/**
 * MUSE AUTO LOGIN — đăng nhập Muse bằng email + mã TOTP:
 *   muse.ai → email → mã 6 số trong hộp thư fviainboxes.com → chọn 2FA "ứng dụng xác thực"
 *   → điền mã TOTP → (Meta có thể bắt xác nhận "Confirm you're human") → muse.ai có phiên.
 * Không tự giải CAPTCHA/Turnstile: gặp checkpoint thì mở cửa sổ Orbita cho người dùng bấm xác nhận,
 * sau đó tự dò tiếp. Mọi bước nhận diện theo chữ trên trang (Việt/Anh), không phụ thuộc URL cố định.
 */

const { codeAt, secondsLeft, isValidSecret } = require('./totp');
const { waitForLoginCode } = require('./inbox');

const sleep = ms => new Promise(r => setTimeout(r, ms));

// Chạy TRONG trang — trả về ảnh chụp những gì cần để quyết định bước kế tiếp
function pageSnap() {
  const vis = el => Boolean(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
  const rowText = el => {
    const row = el.closest('label') || el.parentElement?.parentElement || el.parentElement;
    return ((row && row.innerText) || '').trim().slice(0, 200);
  };
  const inputs = [...document.querySelectorAll('input, textarea')].slice(0, 30).map(el => ({
    type: (el.type || 'text').toLowerCase(),
    ph: el.placeholder || '',
    value: el.value || '',
    maxLength: el.maxLength || 0,
    checked: Boolean(el.checked),
    disabled: Boolean(el.disabled),
    visible: vis(el),
    row: rowText(el),
  }));
  const radios = [...document.querySelectorAll('input[type=radio]')].slice(0, 10).map(el => ({
    checked: Boolean(el.checked),
    visible: vis(el),
    value: el.value || '',
    row: rowText(el),
  }));
  const buttons = [...document.querySelectorAll('button, [role=button], a')].slice(0, 80).map(el => ({
    text: String(el.innerText || el.getAttribute('aria-label') || '').trim().slice(0, 80),
    type: String(el.getAttribute('type') || '').toLowerCase(),
    disabled: Boolean(el.disabled) || el.getAttribute('aria-disabled') === 'true',
    visible: vis(el),
  })).filter(b => b.text);
  return {
    href: location.href,
    host: location.hostname,
    title: document.title,
    text: document.body ? document.body.innerText.slice(0, 5000) : '',
    inputs, radios, buttons,
    iframes: [...document.querySelectorAll('iframe')].map(f => f.src || '').slice(0, 8),
  };
}

// Điền giá trị qua setter gốc để React nhận như người dùng gõ. Hỗ trợ ô OTP chia 6 hộp.
function pageFill(value) {
  const vis = el => Boolean(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
  const skip = ['checkbox', 'radio', 'hidden', 'submit', 'button', 'file'];
  const inputs = [...document.querySelectorAll('input, textarea')]
    .filter(el => vis(el) && !el.disabled && !skip.includes((el.type || 'text').toLowerCase()));
  if (!inputs.length) return 'missing';
  const set = (el, v) => {
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    el.focus();
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, String(v));
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  };
  if (inputs.length >= 6 && inputs.slice(0, 6).every(el => el.maxLength === 1)) {
    [...String(value)].slice(0, 6).forEach((ch, i) => set(inputs[i], ch));
    return inputs.slice(0, 6).map(el => el.value).join('');
  }
  set(inputs[0], value);
  return inputs[0].value;
}

function pageClickSubmit() {
  const vis = el => Boolean(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
  const all = [...document.querySelectorAll('button, [role=button]')]
    .filter(el => vis(el) && !el.disabled && el.getAttribute('aria-disabled') !== 'true');
  const label = el => String(el.innerText || '').trim();
  const primary = /^(tiếp tục|continue|next|tiếp|xác nhận|confirm|đăng nhập|log in|sign in|gửi mã|submit)$/i;
  const submits = all.filter(el => String(el.getAttribute('type') || '').toLowerCase() === 'submit');
  const el = submits.find(x => primary.test(label(x))) || submits[0] || all.find(x => primary.test(label(x)));
  if (!el) return '';
  el.click();
  return label(el).slice(0, 60) || 'submit';
}

// Bấm nút/link chứa 1 trong các chữ cho trước (xuyên qua shadow DOM)
function pageClickText(wanted) {
  const vis = el => Boolean(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
  const want = wanted.map(s => String(s).toLowerCase());
  const find = root => {
    for (const el of root.querySelectorAll('button, a, [role=button], [role=link]')) {
      if (el.shadowRoot) {
        const r = find(el.shadowRoot);
        if (r) return r;
      }
      if (!vis(el) || el.disabled) continue;
      const t = `${el.innerText || ''} ${el.getAttribute('aria-label') || ''}`.trim().toLowerCase();
      if (want.some(w => t.includes(w))) return el;
    }
    return null;
  };
  const el = find(document);
  if (!el) return '';
  el.click();
  return String(el.innerText || el.getAttribute('aria-label') || '').trim().slice(0, 80);
}

function pageClickRemember() {
  const vis = el => Boolean(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
  const want = /nhớ thiết bị|remember (this )?device|trust this device/i;
  const box = [...document.querySelectorAll('input[type=checkbox]')].filter(vis).find(el => {
    const row = el.closest('label') || el.parentElement?.parentElement || el.parentElement;
    return want.test(`${(row && row.innerText) || ''} ${el.getAttribute('aria-label') || ''}`);
  });
  if (!box || box.checked) return false;
  box.click();
  return Boolean(box.checked);
}

// Chọn phương thức "2FA (Ứng dụng xác thực)" — thường là lựa chọn đầu tiên, ưu tiên theo chữ
function pagePickAuthenticator() {
  const vis = el => Boolean(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
  const radios = [...document.querySelectorAll('input[type=radio]')].filter(vis);
  if (!radios.length) return { ok: false };
  const row = el => {
    const box = el.closest('label') || el.closest('div') || el.parentElement;
    return `${(box && box.innerText) || ''} ${el.getAttribute('aria-label') || ''}`.trim();
  };
  const hit = radios.find(el => /ứng dụng xác thực|authenticator|authentication app|2fa|two-factor|xác thực hai yếu tố/i.test(row(el)))
    || radios.find(el => /totp/i.test(el.value))
    || radios[0];
  hit.click();
  return { ok: true, text: row(hit).slice(0, 160), checked: Boolean(hit.checked) };
}

function pageClickResend() {
  const vis = el => Boolean(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
  const want = /gửi lại|resend|gửi mã mới/i;
  const el = [...document.querySelectorAll('button, a, [role=button], [role=link]')]
    .filter(x => vis(x) && !x.disabled)
    .find(x => want.test(String(x.innerText || x.getAttribute('aria-label') || '')));
  if (!el) return '';
  el.click();
  return String(el.innerText || '').trim().slice(0, 60);
}

const SNAP = `(${pageSnap.toString()})()`;
const script = (fn, ...args) => `(${fn.toString()})(${args.map(a => JSON.stringify(a)).join(',')})`;

const isCheckpoint = s => /checkpoints/i.test(s.href)
  || /confirm you'?re human|xác nhận bạn là (con )?người/i.test(s.text)
  || s.iframes.some(src => /recaptcha|hcaptcha|turnstile/i.test(src));
const isEmailCode = s => /nhập mã để đăng nhập|enter the (login )?code|mã đăng nhập|we sent (a|the) code|kiểm tra email|check your email/i.test(s.text);
const isEmailForm = s => /đăng nhập hoặc tạo tài khoản|log in or (create|sign up)|sign in to|email (hoặc số điện thoại|or mobile number)/i.test(s.text);
const isSuggest = s => /dùng tài khoản khác|use another account/i.test(s.text);
const isMethod = s => /phương thức xác thực|chọn cách xác nhận|authentication method|how do you want to (confirm|verify)|two-factor authentication|xác thực hai yếu tố/i.test(s.text)
  && s.radios.some(r => r.visible);
const isTotp = s => /đi đến ứng dụng xác thực|mã xác nhận|mã từ ứng dụng|authenticator app|authentication code|6-digit code/i.test(s.text);
const isPassword = s => !isTotp(s) && /mật khẩu|password/i.test(s.text)
  && s.inputs.some(i => i.visible && i.type === 'password');
const textInput = s => s.inputs.find(i => i.visible && !i.disabled && !['checkbox', 'radio', 'hidden', 'submit', 'button', 'file'].includes(i.type));

/**
 * Chạy tới khi đăng nhập xong (hoặc lỗi). `page` là MusePage của tài khoản.
 * onStep({ step, text, tone }) được gọi khi trạng thái đổi — main dùng để hiện chip/toast.
 * Lỗi có `interactive = true` nghĩa là cần mở cửa sổ cho người dùng xử lý.
 */
async function autoLogin(page, {
  email,
  totpSecret,
  otpUrl = '',
  onStep = () => {},
  totalMs = 10 * 60e3,
  checkpointMs = 10 * 60e3,
  inboxTimeoutMs = 120e3,
  pollMs = 2000,
} = {}) {
  if (!email) throw new Error('Tài khoản chưa có email đăng nhập — điền email vào tên profile (vd ten@domain.com).');
  if (totpSecret && !isValidSecret(totpSecret)) throw new Error('Mã 2FA TOTP không hợp lệ (chỉ gồm A–Z và 2–7).');
  const chrome = page.chrome;
  if (!chrome) throw new Error('Tài khoản đã bị xoá.');
  await page.ready();

  let lastNotice = '';
  const notify = (step, text, tone = 'live') => {
    const key = `${step}|${text}`;
    if (key === lastNotice) return;
    lastNotice = key;
    onStep({ step, text, tone });
  };
  const fail = (message, interactive = false) => {
    const err = new Error(message);
    err.interactive = interactive;
    throw err;
  };
  const read = () => chrome.evaluate(SNAP).catch(() => null);
  const isLoggedIn = async () => {
    try { return Boolean((await page.login())?.loggedIn); } catch { return false; }
  };

  const started = Date.now();
  let deadline = started + totalMs;
  let lastAction = 0;
  let checkpointSince = 0;
  let manual = false;
  let unknownSince = 0;
  let lastHref = '';
  let emailTries = 0;
  let codeTries = 0;
  let methodTries = 0;
  let totpTries = 0;
  let loginClicks = 0;
  let continueClicks = 0;
  let resendTries = 0;
  let lastTotp = '';
  let mailAfter = started - 90e3;

  if (await isLoggedIn()) return { ok: true, already: true };
  notify('start', 'Đang tự đăng nhập…');

  while (Date.now() < deadline) {
    if (page.removed) fail('Tài khoản đã bị xoá.');
    if (!chrome.proc) fail('Trình duyệt đã bị đóng — bấm Đăng nhập để mở lại.', true);

    const s = await read();
    if (!s) {
      await sleep(1200);
      continue;
    }
    const now = Date.now();
    if (s.href !== lastHref) {
      lastHref = s.href;
      unknownSince = 0;
    }

    // Meta chặn bằng CAPTCHA: mở cửa sổ, KHÔNG tự giải — người dùng bấm xác nhận rồi app dò tiếp
    if (isCheckpoint(s)) {
      if (!checkpointSince) {
        checkpointSince = now;
        deadline = Math.max(deadline, now + checkpointMs);
        notify('checkpoint', 'Meta yêu cầu xác nhận bạn là người — bấm xác nhận trong cửa sổ Orbita.', 'warn');
        await page.show().catch(() => {});
      }
      if (now - checkpointSince > checkpointMs) fail('Quá thời gian chờ xác nhận CAPTCHA.', true);
      await sleep(2500);
      continue;
    }
    checkpointSince = 0;

    // Đã về Muse và có phiên → xong
    if (s.host === 'muse.ai' && await isLoggedIn()) {
      await page.hide().catch(() => {});
      return { ok: true, already: false };
    }

    if (manual) {
      await sleep(2500);
      continue;
    }

    const input = textInput(s);

    if (isPassword(s)) fail('Tài khoản yêu cầu mật khẩu, không dùng được 2FA TOTP.', true);

    // Trang nhập mã gửi qua email
    if (isEmailCode(s) && input) {
      if (now - lastAction < 7000) {
        await sleep(pollMs);
        continue;
      }
      if (codeTries >= 4) fail('Meta không chấp nhận mã đăng nhập sau 4 lần thử.', true);
      // Mã bị từ chối 2 lần → xin mã mới (Meta hay dùng lại mã cũ, nhưng thử vẫn hơn chờ)
      if (codeTries >= 2 && resendTries < 2 && now - lastAction > 12e3) {
        const clicked = await chrome.evaluate(script(pageClickResend)).catch(() => '');
        if (clicked) {
          resendTries++;
          lastAction = now;
          mailAfter = now - 1000;
          notify('code', 'Đang yêu cầu mã đăng nhập mới…');
          await sleep(6000);
          continue;
        }
      }
      notify('code', 'Đang lấy mã đăng nhập trong hộp thư…');
      let code = null;
      try {
        code = await waitForLoginCode(email, { otpUrl, after: mailAfter, timeoutMs: inboxTimeoutMs, pollMs: 3000 });
      } catch (e) {
        fail(`Không đọc được hộp thư fviainboxes: ${e.message}`);
      }
      if (!code) fail('Không thấy mã đăng nhập trong hộp thư. Kiểm tra email fviainboxes còn dùng được không.');
      const again = await read();
      if (!again || !isEmailCode(again) || !textInput(again)) continue;
      await chrome.evaluate(script(pageClickRemember)).catch(() => {});
      const filled = await chrome.evaluate(script(pageFill, code)).catch(() => 'missing');
      if (filled === 'missing') {
        await sleep(1000);
        continue;
      }
      await sleep(350);
      await chrome.evaluate(script(pageClickSubmit)).catch(() => {});
      codeTries++;
      lastAction = Date.now();
      await sleep(6000);
      continue;
    }

    // Trang chọn tài khoản gợi ý: bấm đúng thẻ chứa email
    if (isSuggest(s) && s.text.toLowerCase().includes(email.toLowerCase())) {
      if (now - lastAction < 6000) {
        await sleep(pollMs);
        continue;
      }
      notify('account', `Chọn tài khoản ${email}…`);
      await chrome.evaluate(script(pageClickText, [email])).catch(() => '');
      lastAction = Date.now();
      await sleep(5000);
      continue;
    }

    // Chọn phương thức 2FA: "Ứng dụng xác thực" (TOTP)
    if (isMethod(s)) {
      if (now - lastAction < 6000) {
        await sleep(pollMs);
        continue;
      }
      if (methodTries >= 2) fail('Không chọn được phương thức 2FA bằng ứng dụng xác thực.', true);
      notify('method', 'Chọn 2FA bằng ứng dụng xác thực…');
      const picked = await chrome.evaluate(script(pagePickAuthenticator)).catch(() => null);
      if (!picked?.ok) {
        await sleep(1500);
        continue;
      }
      await sleep(350);
      await chrome.evaluate(script(pageClickSubmit)).catch(() => {});
      methodTries++;
      lastAction = Date.now();
      await sleep(7000);
      continue;
    }

    // Trang nhập mã từ ứng dụng xác thực
    if (isTotp(s) && input) {
      if (!totpSecret) fail('Muse đang hỏi mã 2FA nhưng tài khoản chưa có khoá TOTP — nhập "email|mã 2FA" hoặc đăng nhập tay.', true);
      if (now - lastAction < 9000) {
        await sleep(pollMs);
        continue;
      }
      if (totpTries >= 3) fail('Meta không chấp nhận mã 2FA TOTP — kiểm tra lại khoá 2FA của tài khoản.', true);
      notify('totp', 'Điền mã 2FA TOTP…');
      if (secondsLeft() < 5) await sleep((secondsLeft() + 1) * 1000);
      let code = codeAt(totpSecret);
      if (code === lastTotp) {
        await sleep((secondsLeft() + 1) * 1000);
        code = codeAt(totpSecret);
      }
      const again = await read();
      if (!again || !isTotp(again) || !textInput(again)) continue;
      const filled = await chrome.evaluate(script(pageFill, code)).catch(() => 'missing');
      if (filled === 'missing') {
        await sleep(1000);
        continue;
      }
      await sleep(350);
      await chrome.evaluate(script(pageClickSubmit)).catch(() => {});
      lastTotp = code;
      totpTries++;
      lastAction = Date.now();
      await sleep(8000);
      continue;
    }

    // Trang nhập email
    if (isEmailForm(s) && input) {
      if (now - lastAction < 6000) {
        await sleep(pollMs);
        continue;
      }
      if (emailTries >= 3) fail('Không gửi được email đăng nhập sau 3 lần thử.', true);
      notify('email', `Điền email ${email}…`);
      const again = await read();
      if (!again || !isEmailForm(again) || !textInput(again)) continue;
      const filled = await chrome.evaluate(script(pageFill, email)).catch(() => 'missing');
      if (filled === 'missing') {
        await sleep(1000);
        continue;
      }
      await sleep(400);
      await chrome.evaluate(script(pageClickSubmit)).catch(() => {});
      emailTries++;
      lastAction = Date.now();
      await sleep(6000);
      continue;
    }

    // Muse chưa đăng nhập: bấm nút Đăng nhập để vào trang xác thực của Meta
    if (s.host === 'muse.ai' && loginClicks < 5) {
      if (now - lastAction < 6000) {
        await sleep(pollMs);
        continue;
      }
      const clicked = await chrome.evaluate(script(pageClickText, ['đăng nhập', 'log in', 'sign in'])).catch(() => '');
      if (clicked) {
        notify('open', 'Mở trang đăng nhập…');
        loginClicks++;
        lastAction = Date.now();
        await sleep(5000);
        continue;
      }
    }

    // Trang Meta trung gian chỉ có nút Continue/Tiếp tục (không có ô nhập)
    const cont = !input && s.host.endsWith('meta.com')
      && s.buttons.some(b => b.visible && !b.disabled && /^(continue|tiếp tục|tiếp)$/i.test(b.text));
    if (cont && continueClicks < 4) {
      if (now - lastAction < 9000) {
        await sleep(pollMs);
        continue;
      }
      notify('continue', 'Tiếp tục…');
      await chrome.evaluate(script(pageClickText, ['continue', 'tiếp tục'])).catch(() => '');
      continueClicks++;
      lastAction = Date.now();
      await sleep(6000);
      continue;
    }

    // Không nhận ra màn hình lạ: mở cửa sổ để người dùng làm tay, vẫn dò phiên
    if (!unknownSince) unknownSince = now;
    if (now - unknownSince > 45e3) {
      manual = true;
      deadline = Math.max(deadline, now + 10 * 60e3);
      notify('manual', 'Chưa nhận ra bước đăng nhập — hoàn tất trong cửa sổ Orbita, app tự nhận khi xong.', 'warn');
      await page.show().catch(() => {});
    }
    await sleep(pollMs);
  }
  fail('Hết thời gian đăng nhập tự động.', true);
}

module.exports = { autoLogin, pageSnap, pageFill, pageClickSubmit };
