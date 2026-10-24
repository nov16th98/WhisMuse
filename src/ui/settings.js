/**
 * CÀI ĐẶT — thư mục lưu, số lần thử, giới hạn phút ảnh/video. (Token FB + Fanpage nằm ở fb.js.)
 */
(function () {
  'use strict';
  const { api, $, toast } = window.App;
  if (!api) return;

  function fill(s) {
    if (!s) return;
    $('set-out').value = s.outputDir || '';
    $('set-attempts').value = s.maxAttempts ?? '';
    $('set-img-min').value = s.imageTimeoutMin ?? s.limits?.image ?? '';
    $('set-vid-min').value = s.videoTimeoutMin ?? s.limits?.video ?? '';
    const sel = $('set-browser'); if (sel && s.browser) sel.value = ['auto', 'chrome', 'orbita', 'edge', 'chromium'].includes(s.browser) ? s.browser : 'auto';
  }

  // Lưu lên main; kèm theo các giá trị đang có trong form để bấm Lưu/Chọn thư mục đều nhất quán
  const save = patch => api.saveSettings({
    maxAttempts: Number($('set-attempts').value),
    imageTimeoutMin: Number($('set-img-min').value),
    videoTimeoutMin: Number($('set-vid-min').value),
    browser: $('set-browser')?.value || 'auto',
    ...patch,
  });
  // Chọn thư mục xong là lưu luôn + áp dụng ngay — không cần bấm Lưu
  $('set-out-pick').addEventListener('click', async () => {
    const dir = await api.selectFolder();
    if (!dir || dir === $('set-out').value) return;
    $('set-out').value = dir;
    fill(await save({ outputDir: dir }));
    toast(`Đã chuyển thư mục lưu sang ${dir}`, 'ok');
  });
  $('btn-settings-open-finder').addEventListener('click', () => api.openOutputFolder());
  $('set-save').addEventListener('click', async () => {
    fill(await save());
    toast('Đã lưu cài đặt.', 'ok');
  });

  document.addEventListener('app:tab', e => { if (e.detail === 'tab-settings') api.getSettings().then(fill); });
  api.getSettings().then(fill);

  // Trình duyệt: nạp danh sách đã cài (Chrome, Edge, Orbita…) + cái đang chọn
  (async () => {
    const sel = $('set-browser'); if (!sel) return;
    const note = $('set-browser-note');
    const [installed, current] = await Promise.all([api.listBrowsers(), api.getBrowser()]);
    const labels = { chrome: 'Google Chrome', orbita: 'Orbita', edge: 'Microsoft Edge', chromium: 'Chromium' };
    for (const b of installed) {
      const o = document.createElement('option');
      o.value = b.id; o.textContent = `${labels[b.id] || b.label} — đã cài (${b.path})`;
      sel.appendChild(o);
    }
    sel.value = current?.id && [...sel.options].some(o => o.value === current.id) ? current.id : 'auto';
    if (note) note.textContent = current?.error
      ? `Lỗi: ${current.error}`
      : (installed.length ? `Đang dùng: ${labels[current.id] || current.label || current.id || 'Tự động'} (${installed.length} trình duyệt đã cài)` : 'Chưa cài trình duyệt Chromium nào — cài Chrome, Edge hoặc Orbita');
    sel.addEventListener('change', () => { if (note) note.textContent = 'Bấm Lưu để áp dụng trình duyệt này.'; });
  })();
})();
