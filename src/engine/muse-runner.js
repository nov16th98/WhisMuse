/**
 * MUSE RUNNER — chạy 1 task trên trang Muse (MusePage): gửi lệnh → lưu sessionId → dò phiên → tải file.
 * Không phụ thuộc Electron: `page`, đồng hồ và cách đọc ảnh truyền vào (test bằng page giả).
 */

const fs = require('fs');
const path = require('path');
const museApi = require('./muse-api');

const RATIO_LABEL = { '9:16': '9:16 dọc', '16:9': '16:9 ngang', '1:1': '1:1 vuông', '4:3': '4:3 ngang', '3:4': '3:4 dọc' };
// Giới hạn thật của Muse (config upload của client): 40MB/tệp, 10 tệp/lần, video ≤120s.
// Send inline còn bị chặn tổng payload ~16MB/request (client trả send_failed nếu vượt) → chặn trước với lỗi rõ ràng.
const MUSE_MAX_FILE = 41943040; // 0x2800000
const MUSE_MAX_FILES = 10;
const MUSE_MAX_INLINE = 0xffd100; // tổng byte + 3×tên tệp + 3×count + 65536, đúng công thức client Muse
const MAX_POLL_ERRORS = 5; // dò lỗi liên tiếp quá chừng này (~20s) thì bỏ cuộc
const EXT = { 'video/mp4': 'mp4', 'video/webm': 'webm', 'video/quicktime': 'mov', 'image/webp': 'webp', 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/bmp': 'bmp', 'image/heic': 'heic', 'image/heif': 'heif' };
const realSleep = ms => new Promise(r => setTimeout(r, ms));
// Lỗi do Muse trả lời (không ra file / quá giờ) — khác lỗi đường truyền: thử lại bằng chat mới mới có ích
const museError = msg => Object.assign(new Error(msg), { museResult: true });
const mb = n => `${(n / 1048576).toFixed(1)}MB`;

// Chặn trước khi gửi: quá số tệp / quá 40MB mỗi tệp / vượt payload inline ~16MB của Muse.
// Tên tệp dài 3 byte mỗi ký tự vì client Muse cộng 3×độ dài tên (UTF-8) vào tổng.
function assertAttachments(atts) {
  if (atts.length > MUSE_MAX_FILES) throw new Error(`Gửi kèm ${atts.length} tệp — Muse chỉ nhận ${MUSE_MAX_FILES} tệp mỗi lệnh. Bớt tệp rồi thử lại.`);
  let total = 3 * atts.length + 65536;
  for (const a of atts) {
    const bytes = Buffer.byteLength(a.dataBase64, 'base64');
    total += bytes + 3 * Buffer.byteLength(a.filename);
    if (bytes > MUSE_MAX_FILE) throw new Error(`Tệp "${a.filename}" ${mb(bytes)} vượt 40MB/tệp của Muse. Nén nhỏ hơn hoặc cắt video ngắn lại.`);
  }
  if (total > MUSE_MAX_INLINE) throw new Error(`Tổng tệp gửi kèm ~${mb(total)} vượt ~16MB mỗi lệnh của Muse. Bớt tệp, nén ảnh/GIF hoặc cắt video ngắn lại (Muse nhận ≤10 tệp, 40MB/tệp, video ≤120s).`);
}

function buildMessage({ kind, ratio, prompt }) {
  const head = (kind === 'image' ? 'Tạo ảnh' : 'Tạo video') + (RATIO_LABEL[ratio] ? ` · tỷ lệ ${RATIO_LABEL[ratio]}` : '');
  return `${head}\n${prompt}`;
}

// Chưa đăng nhập → hiện Chrome cho người dùng đăng nhập, xong thì ẩn. Hết giờ → false (Chrome vẫn mở để đăng nhập tiếp).
// Trang đang tải → login() lỗi → coi như chưa đăng nhập, dò tiếp.
async function ensureLogin(page, { sleep = realSleep, now = Date.now, waitMs = 15 * 60e3, pollMs = 5000 } = {}) {
  const loggedIn = async () => Boolean((await page.login().catch(() => null))?.loggedIn);
  if (await loggedIn()) return true;
  await page.show();
  const start = now();
  // Người dùng đóng Chrome đăng nhập (đóng cửa sổ / thoát Chrome) = bỏ đăng nhập → dừng, không mở lại Chrome
  while (now() - start < waitMs && !page.removed && page.chrome?.running !== false) {
    await sleep(pollMs);
    if (await loggedIn()) {
      await page.hide();
      return true;
    }
  }
  return false;
}

// Trả đường dẫn file đã lưu; null nếu task bị huỷ giữa chừng; throw Error khi lỗi.
async function runTask(task, { page, accountId = '', update, isLive, outputDir, loadImage, limits = { image: 5, video: 30 }, sleep = realSleep, now = Date.now, pollMs = 4000 }) {
  const what = task.kind === 'image' ? 'ảnh' : 'video';
  if (museApi.enabled()) {
    try {
      const files = await museApi.run(task, { outputDir, loadImage, update, isLive, timeoutMin: Math.max(limits.video, task.timeoutMin || 0) });
      if (files) return files;
    } catch (e) {
      update({ step: `API lỗi, chuyển browser: ${e.message}` });
    }
  }
  let sid = task.sessionId;
  let inThread = false;

  if (!sid) {
    const atts = [];
    for (const [k, img] of task.images.entries()) {
      const { mimeType, dataBase64 } = await loadImage(img);
      const ext = EXT[mimeType] || mimeType.split('/')[1] || 'bin';
      atts.push({
        filename: `anh_${k + 1}.${ext}`, mimeType, dataBase64,
        category: mimeType.startsWith('video/') ? 'video' : 'image',
      });
    }
    assertAttachments(atts);
    update({ step: 'Gửi lệnh' });
    // Có chat cũ (vd. chat vừa vẽ storyboard) trên đúng tài khoản → gửi tiếp vào đó; không được thì mở chat mới.
    // Vẫn gắn ảnh: chat cũ có lạc sang chat khác thì Muse vẫn đủ ảnh.
    const thread = task.thread && (!task.pin || task.pin === accountId) ? task.thread.split('/').pop() : '';
    let sent = thread ? await page.send(buildMessage(task), atts, thread).catch(e => ({ ok: false, reason: e.message })) : null;
    inThread = Boolean(sent?.ok && sent.sessionId);
    // Không vào được chat storyboard → ghi lý do lại (xem ở task) rồi mở chat mới
    if (thread && !inThread) update({ threadError: `Không gửi được vào chat storyboard (${sent?.reason || 'không rõ lý do'}), làm ở chat mới` });
    if (!inThread) sent = await page.send(buildMessage(task), atts);
    if (!sent?.ok || !sent.sessionId) {
      const reason = sent?.reason || 'không rõ lý do';
      // send_failed trần không nói gì: client Muse gộp cả refusal (kiểm duyệt) lẫn inline_too_large vào đó
      const hint = /^send_failed\b/.test(reason)
        ? ' — Muse từ chối cả lệnh lẫn tệp: thường do tổng tệp >16MB, video >120s, hoặc prompt bị kiểm duyệt'
        : '';
      throw new Error(`Muse không nhận lệnh: ${reason}${hint}`);
    }
    sid = sent.sessionId;
    update({ sessionId: sid, step: 'Muse đang làm' });
  }

  // Tính giờ từ lúc task bắt đầu → mở lại app vẫn giữ đúng hạn
  const limitMin = Math.max(limits[task.kind === 'image' ? 'image' : 'video'], task.timeoutMin || 0);
  let status;
  // Gửi tiếp vào chat cũ: phiên đang "xong" từ lượt trước → chờ thấy nó chạy lại (tối đa 30s) mới tính là xong
  let seen = !inThread;
  const sentAt = now();
  for (let errors = 0; ;) {
    await sleep(pollMs);
    if (!isLive()) return null;
    try {
      status = await page.status(sid);
      errors = 0;
    } catch (e) {
      if (++errors >= MAX_POLL_ERRORS) throw e;
      status = 'running';
    }
    if (status === 'running') seen = true;
    else if (seen || now() - sentAt > 30e3) break;
    else continue;
    if (now() - task.startedAt > limitMin * 60e3) {
      await page.cancel(sid).catch(() => {});
      throw museError(`Quá ${limitMin} phút Muse chưa làm xong.`);
    }
  }
  if (!isLive()) return null;

  const { files, text } = await page.result(sid);
  let wanted = files.filter(f => f.mime.startsWith(task.kind === 'image' ? 'image/' : 'video/'));
  if (task.kind === 'image') wanted = wanted.slice(0, task.expect || 1);
  if (!wanted.length) {
    throw museError(text ? `Muse không tạo ${what}. Muse trả lời: "${text}"` : `Muse không trả về ${what} (phiên ${status || 'không thấy'}).`);
  }

  update({ step: 'Tải file' });
  const dir = task.kind === 'image' ? path.join(outputDir, 'storyboard') : outputDir;
  fs.mkdirSync(dir, { recursive: true });
  const saved = [];
  for (const [k, f] of wanted.entries()) {
    const buf = await page.readFile(f.path);
    if (buf.length !== f.byteLen) throw new Error(`Tải file lỗi: ${buf.length}/${f.byteLen} byte`);
    const file = path.join(dir, `Muse_${Date.now()}_${k + 1}.${EXT[f.mime] || f.mime.split('/')[1]}`);
    fs.writeFileSync(file, buf);
    saved.push(file);
  }
  return saved;
}

// Sau lỗi, task (bản mới nhất trong store) → patch. Đã gửi mà lỗi đường truyền → giữ phiên, dò lại, không gửi lại
// (tránh tốn thêm 1 lượt Muse và bỏ rơi video đã xong). Lỗi khác còn lượt → gửi lại bằng chat mới.
function failurePatch(task, e, now = Date.now(), maxAttempts = 2) {
  if (task.attempts >= maxAttempts) return { status: 'failed', error: e.message, finishedAt: now };
  if (task.sessionId && !e.museResult) return { attempts: task.attempts + 1, error: `Lỗi lần ${task.attempts}, đang dò lại phiên: ${e.message}` };
  return { status: 'queued', sessionId: '', error: `Lỗi lần ${task.attempts}, đang thử lại: ${e.message}` };
}

module.exports = { buildMessage, ensureLogin, runTask, failurePatch, assertAttachments, RATIO_LABEL, MUSE_MAX_FILE, MUSE_MAX_FILES, MUSE_MAX_INLINE };
