/** SKILL — mẫu kịch bản quảng cáo. Bấm "Dùng mẫu" → điền ô kịch bản và chuyển sang tab Kịch bản. */
(function () {
  'use strict';
  const { $, escapeHtml, goTab } = window.App;
  // Mỗi dòng = 1 cảnh ~10s, nhịp 0-2s/2-5s… trong dòng. GUARD giữ đúng sản phẩm.
  const GUARD = 'Giữ nguyên đúng sản phẩm trong ảnh: hình dáng, màu, logo, chữ trên bao bì không đổi, không bịa thêm.';
  const SKILLS = {
    'UGC review tự nhiên': ['0-2s: Người thật quay selfie cầm điện thoại, nói thẳng vào camera "mình mới thử cái này", ánh sáng phòng tự nhiên', '2-10s: Cầm sản phẩm lên khoe, xoay cho thấy rõ mặt trước/sau, nói cảm nhận chân thật, cử chỉ đời thường', '0-10s: Cận cảnh dùng thử, phản ứng hài lòng, chốt "mình recommend" rồi giơ sản phẩm vào khung hình. ' + GUARD],
    'Trước / Sau': ['0-3s: Cảnh TRƯỚC — vấn đề rõ ràng, ánh sáng xám, người nhìn mệt mỏi/bực bội', '3-10s: Dùng sản phẩm, cận cảnh thao tác, chuyển cảnh mượt', '0-10s: Cảnh SAU — kết quả thay đổi rõ, ánh sáng ấm sáng, người cười tự tin, sản phẩm ở giữa khung. ' + GUARD],
    'Unboxing ASMR': ['0-3s: Bàn gọn gàng, hộp đặt giữa khung, âm thanh giấy bìa/băng keo rõ nét, cận cảnh tay cắt băng keo', '3-10s: Mở hộp chậm, từng lớp giấy, lấy sản phẩm ra, gõ nhẹ lên bề mặt tạo tiếng ASMR', '0-10s: Cận macro chất liệu, chi tiết, đặt sản phẩm lên bàn cùng phụ kiện, ánh sáng mềm. ' + GUARD],
    'Vlog cầm tay': ['0-2s: Camera cầm tay rung nhẹ, đi trên phố/trong nhà, nói "hôm nay mình khoe cái này"', '2-10s: Quay cận sản phẩm đang dùng ngoài đời thật, cắt nhanh nhiều góc, ánh sáng tự nhiên', '0-10s: Quay lại mặt người nói, kết luận ngắn, giơ sản phẩm lên cạnh mặt. ' + GUARD],
    'Món ăn ASMR': ['0-3s: Cận cảnh món ăn bốc khói, âm thanh xèo xèo/giòn rụm, ánh sáng ấm', '3-10s: Cắt/gắp/rưới sốt chậm, texture lộ rõ, slow motion', '0-10s: Người cắn miếng đầu tiên, phản ứng ngon, cận cảnh sản phẩm/bao bì cuối khung. ' + GUARD],
    'Quy trình biến hình': ['0-3s: Nguyên liệu/tình trạng ban đầu bày trên bàn, góc top-down cố định', '3-10s: Timelapse từng bước xử lý, tay thao tác nhanh, chuyển cảnh match-cut', '0-10s: Thành phẩm hoàn chỉnh xoay chậm, ánh sáng studio, hiện sản phẩm cuối. ' + GUARD],
    'Timeline shot script': ['0-2s: HOOK — cú zoom nhanh vào sản phẩm kèm câu gây tò mò', '2-5s: VẤN ĐỀ — cảnh người gặp khó khăn quen thuộc', '5-8s: GIẢI PHÁP — sản phẩm xuất hiện, thao tác dùng đầu tiên', '8-10s: CTA — sản phẩm giữa khung, nói "bấm link để lấy ưu đãi". ' + GUARD]
  };
  const list = $('skill-list');
  list.innerHTML = Object.keys(SKILLS).map(k => `<div class="row" style="justify-content:space-between;gap:12px;padding:10px 0;border-bottom:1px solid var(--border,#333)">
    <div class="grow"><strong>${escapeHtml(k)}</strong><div style="opacity:.7;font-size:12px;margin-top:4px">${escapeHtml(SKILLS[k][0])}</div></div>
    <button class="btn" data-skill="${escapeHtml(k)}">Dùng mẫu</button></div>`).join('');
  list.addEventListener('click', e => {
    const k = e.target.dataset && e.target.dataset.skill;
    if (!k) return;
    document.querySelector('#tab-script .seg-btn[data-mode="script"]').click();
    $('input-scripts').value = SKILLS[k].join('\n');
    goTab('tab-script');
  });
})();
