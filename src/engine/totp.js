/**
 * TOTP — mã 2FA 6 số sinh từ khoá base32 (RFC 6238: HMAC-SHA1, 30 giây).
 * Dùng cho bước "ứng dụng xác thực" khi đăng nhập Muse.
 */

const crypto = require('crypto');

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

// Khoá hay được dán kèm khoảng trắng/dấu gạch và chữ thường → chuẩn hoá trước khi giải mã
function normalizeSecret(secret) {
  return String(secret || '').replace(/[\s-]/g, '').replace(/=+$/, '').toUpperCase();
}

function decodeBase32(secret) {
  const clean = normalizeSecret(secret);
  if (!clean) throw new Error('Mã 2FA để trống.');
  let bits = 0;
  let value = 0;
  const out = [];
  for (const c of clean) {
    const idx = B32.indexOf(c);
    if (idx < 0) throw new Error('Mã 2FA không hợp lệ (chỉ gồm A–Z và 2–7).');
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

function isValidSecret(secret) {
  try {
    return decodeBase32(secret).length >= 5;
  } catch {
    return false;
  }
}

function codeAt(secret, at = Date.now(), { digits = 6, period = 30 } = {}) {
  const counter = BigInt(Math.floor(at / 1000 / period));
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64BE(counter);
  const hmac = crypto.createHmac('sha1', decodeBase32(secret)).update(buf).digest();
  const off = hmac[hmac.length - 1] & 0x0f;
  const bin = ((hmac[off] & 0x7f) << 24) | ((hmac[off + 1] & 0xff) << 16) | ((hmac[off + 2] & 0xff) << 8) | (hmac[off + 3] & 0xff);
  return String(bin % 10 ** digits).padStart(digits, '0');
}

// Giây còn lại của mã hiện tại — gần hết hạn thì chờ cửa sổ sau, tránh mã bị từ chối khi gõ xong
function secondsLeft(at = Date.now(), period = 30) {
  return period - (Math.floor(at / 1000) % period);
}

module.exports = { codeAt, secondsLeft, isValidSecret, normalizeSecret, decodeBase32 };
