# WhisMuse — Muse Studio Pro

Ứng dụng Electron desktop điều khiển Muse, quản lý tài khoản và hàng đợi video.

## Cấu trúc

```
WhisMuse/
├── package.json          # electron 45 + electron-builder, scripts start/pack/dist
├── bin/                  # ffmpeg/ffprobe (chép từ resources/bin của app gốc)
└── src/                  # source ứng dụng
    ├── main.js           # main process
    ├── preload.js        # bridge ipc → window.electronAPI
    ├── package.json      # edition=customer → ẩn tab API, không mở cổng 48900
    ├── engine/           # chrome (Orbita + CDP), orbita (prefs GoLogin), muse-page,
    │                     #   muse-runner, pool, proxy, accounts, facebook-poster, crm-server,
    │                     #   ladi-crawler, product-ai, merge, scheduler, task-store,
    │                     #   studio-store, config-manager
    │                     #   templates/gologin_fp_template.json
    └── ui/               # index.html, app.css, 10 module js, assets/icon + fox.png
```

## Chạy

```bash
npm start                 # = node node_modules/electron/cli.js .
```

Mở không hiện cửa sổ cmd: double-click `WhisMuse.vbs` (gọi `start.bat` ẩn).

## Build Windows portable

```bash
npm run dist              # tạo release/WhisMuse <version>.exe, chạy trực tiếp
```

`bin/ffmpeg.exe`, `bin/ffprobe.exe` và Orbita được đóng gói vào file portable.

Lệnh `electron` trong `node_modules/.bin` không chạy trực tiếp được trên máy này
(lỗi `command not found`), nên phải gọi qua `node node_modules electron/cli.js .`.
`npm start` đã tự làm việc đó.

## Đã kiểm chứng

- Cửa sổ `WhisMuse`, title `WhisMuse`, theme dark, logo cáo
- Đủ 9 nav: Studio · Tư liệu · Kịch bản · Thư viện · Tài khoản · LadiPage · Đăng FB Reels · API · Cài đặt
- `tab-api` ẩn đúng theo edition `customer`
- `app.css` nạp đủ 371 rules, cả 10 module js đều chạy
- IPC roundtrip ngon: `listTasks`, `getSettings`, `listAccounts`, `getStudio`,
  `listLibrary`, `getAppConfig`, `getUserConfig`, `queueLoad`, `getBrowser`
- Studio layout: compose 320px · queue 440px · detail 340px
- `CONSOLE/PAGE ERRORS: NONE` (kiểm tra bằng Electron + CDP, userData tạm)

## Trình duyệt: Orbita 135 (không dùng Chrome/Edge)

App chỉ điều khiển `orbita-browser/chrome.exe` kèm trong tool (hoặc bản cài
`%LOCALAPPDATA%/OrbitaBrowser`). Orbita 135 không hỗ trợ `--remote-debugging-pipe`
nên `engine/chrome.js` mở `--remote-debugging-port` trên `127.0.0.1` rồi nói
chuyện CDP qua WebSocket.

Trước mỗi lần mở profile, `engine/orbita.js` ghi khối `gologin` vào
`Default/Preferences` (và `orbita.config`) theo cơ chế GoLogin/TTManager:
fingerprint cố định trong `orbita-fp.json`, UA/UA-CH, WebGL, screen/DPR, số core,
RAM, ngôn ngữ + timezone theo IP proxy (ipinfo), canvas/audio/clientRects noise,
WebRTC và geolocation. Orbita spoof ở tầng engine, không inject JS.

Orbita 152+ đòi profile token GoLogin (chỉ chạy online) → app chặn và báo dùng
bản 135. `package.json` đóng gói sẵn `orbita-browser` vào `extraResources`.
