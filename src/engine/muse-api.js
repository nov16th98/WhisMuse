const fs = require('fs');
const path = require('path');

const sleep = ms => new Promise(r => setTimeout(r, ms));
const enabled = () => Boolean(process.env.MUSE_API_BASE && process.env.MUSE_API_KEY);

async function imageData(img, loadImage) {
  const { mimeType, dataBase64 } = await loadImage(img);
  return `data:${mimeType};base64,${dataBase64}`;
}

async function json(url, options = {}) {
  const res = await fetch(url, options);
  const text = await res.text();
  let body;
  try { body = JSON.parse(text); } catch { body = {}; }
  if (!res.ok) throw new Error(body.detail || body.error || `Muse API HTTP ${res.status}`);
  return body;
}

async function run(task, { outputDir, loadImage, update, isLive, timeoutMin = 30 }) {
  if (!enabled()) return null;
  const base = process.env.MUSE_API_BASE.replace(/\/$/, '');
  const headers = { Authorization: `Bearer ${process.env.MUSE_API_KEY}`, 'Content-Type': 'application/json' };
  const images = [];
  for (const img of (task.images || [])) images.push({ url: await imageData(img, loadImage) });
  update({ step: 'Gửi Muse API' });
  const payload = { prompt: task.prompt, duration: Math.min(10, parseInt(task.duration || task.timeoutSec || 10, 10) || 10), size: task.ratio || '9:16', images };
  const body = task.kind === 'image'
    ? await json(`${base}/v1/images/generations`, { method: 'POST', headers, body: JSON.stringify({ ...payload, response_format: 'url' }) })
    : await json(`${base}/v1/videos`, { method: 'POST', headers, body: JSON.stringify(payload) });
  const id = body.id || body.task_id;
  let result = body;
  const deadline = Date.now() + Math.max(1, timeoutMin) * 60e3;
  while (task.kind === 'video' && id && !['succeeded', 'completed', 'failed', 'error'].includes(String(result.status).toLowerCase())) {
    if (!isLive()) return null;
    if (Date.now() > deadline) throw new Error('Muse API quá thời gian chờ');
    await sleep(3000);
    result = await json(`${base}/v1/videos/${id}`, { headers });
    update({ step: `Muse API ${result.progress || 0}%` });
  }
  if (['failed', 'error'].includes(String(result.status).toLowerCase())) throw new Error(result.error || 'Muse API tạo media thất bại');
  const data = result.result?.url || result.data?.[0]?.url || result.url || result.result?.data?.[0];
  if (!data) throw new Error('Muse API không trả URL media');
  update({ step: 'Tải file từ Muse API' });
  const media = await fetch(data.startsWith('http') ? data : `${base}${data}`);
  if (!media.ok) throw new Error(`Tải media lỗi HTTP ${media.status}`);
  const buf = Buffer.from(await media.arrayBuffer());
  const dir = task.kind === 'image' ? path.join(outputDir, 'storyboard') : outputDir;
  fs.mkdirSync(dir, { recursive: true });
  const ext = task.kind === 'image' ? 'webp' : 'mp4';
  const file = path.join(dir, `Muse_${Date.now()}_1.${ext}`);
  fs.writeFileSync(file, buf);
  return [file];
}

module.exports = { enabled, run };
