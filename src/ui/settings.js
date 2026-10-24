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
  }

  // Lưu lên main; kèm theo các giá trị đang có trong form để bấm Lưu/Chọn thư mục đều nhất quán
  const save = patch => api.saveSettings({
    maxAttempts: Number($('set-attempts').value),
    imageTimeoutMin: Number($('set-img-min').value),
    videoTimeoutMin: Number($('set-vid-min').value),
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

  // Orbita kèm app: hiện version + đường dẫn (không dùng Chrome/Edge)
  (async () => {
    const info = $('set-browser-info'), note = $('set-browser-note');
    if (!info && !note) return;
    const browser = await api.getBrowser();
    if (browser?.error) {
      if (info) info.value = 'Không tìm thấy Orbita';
      if (note) note.textContent = `Lỗi: ${browser.error}`;
      return;
    }
    if (info) info.value = `${browser.label || 'Orbita'} ${browser.version || ''}`.trim();
    if (note) note.textContent = browser.path || '';
  })();
})();
