# WhisMuse — Rebuild từ app gốc

Gốc: `D:/AI_TOOL/HAOHAO` (Electron app đã đóng gói, `resources/app.asar`)
Bản dựng lại: `D:/AI_TOOL/HAOHAO_REBUILD` — chạy được, giao diện y hệt app gốc.

## Cấu trúc

```
HAOHAO_REBUILD/
├── package.json          # electron 45 + electron-builder, scripts start/pack/dist
├── bin/                  # ffmpeg/ffprobe (chép từ resources/bin của app gốc)
└── src/                  # source rút từ app.asar, nguyên xi
    ├── main.js           # main process
    ├── preload.js        # bridge ipc → window.electronAPI
    ├── package.json      # edition=customer → ẩn tab API, không mở cổng 48900
    ├── engine/           # 15 module: chrome, muse-page, muse-runner, pool, proxy,
    │                     #   accounts, facebook-poster, crm-server, ladi-crawler,
    │                     #   product-ai, merge, scheduler, task-store, studio-store, config-manager
    └── ui/               # index.html, app.css, 10 module js, assets/icon + fox.png
```

## Chạy

```bash
cd D:/AI_TOOL/HAOHAO_REBUILD
npm start                 # = node node_modules/electron/cli.js .
```

Lệnh `electron` trong `node_modules/.bin` không chạy trực tiếp được trên máy này
(lỗi `command not found`), nên phải gọi qua `node node_modules electron/cli.js .`.
`npm start` đã tự làm việc đó.

## Đã kiểm chứng

- Cửa sổ `WhisMuse`, title `WhisMuse`, theme dark, logo cáo
- Đủ 9 nav: Studio · Tư liệu · Kịch bản · Thư viện · Tài khoản · LadiPage · Đăng FB Reels · API · Cài đặt
- `tab-api` ẩn đúng theo edition `customer`
- `app.css` nạp đủ 371 rules, cả 10 module js đều chạy
- IPC roundtrip ngon: `listTasks`, `getSettings`, `listAccounts`, `getStudio`,
  `listLibrary`, `getAppConfig`
- Studio layout: compose 320px · queue 440px · detail 340px
- `CONSOLE/PAGE ERRORS: NONE`

Một cảnh báo duy nhất trong log khi mở app:

```
[Main] Chrome lỗi: Không tìm thấy Google Chrome — cài Google Chrome rồi mở lại app
```

Đây là behavior thật của app, không phải lỗi build: engine `engine/chrome.js`
spawn Chrome thật (đường dẫn Mac `Applications/` hoặc Windows
`Program Files\Google\Chrome\Application\chrome.exe`) để điều khiển Muse qua CDP.
Máy này chưa cài Chrome nên thông báo đó hiện ra — cài Chrome là hết.
