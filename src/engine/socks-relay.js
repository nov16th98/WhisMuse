/**
 * SOCKS5 RELAY — Chrome không dùng được socks5 có user/pass (Chromium không hỗ trợ đăng nhập SOCKS5).
 * Dựng 1 SOCKS5 server nội bộ trên 127.0.0.1 (cổng ngẫu nhiên, không cần đăng nhập) rồi nối tiếp
 * sang SOCKS5 upstream có user/pass → Chrome chỉ cần --proxy-server=socks5://127.0.0.1:PORT
 * Mỗi proxy upstream 1 relay, dùng lại cho các lần mở sau.
 */
const net = require('net');

const relays = new Map(); // 'host:port:user:pass' → Promise<{ port, server }>

// Đọc đúng n byte ở chế độ paused (read() giữ nguyên dữ liệu thừa trong buffer) —
// đọc xong thì pipe thẳng, không phải tự đệm tay nên không mất byte nào.
function attachReader(sock) {
  let err = null;
  const onErr = e => { err = err || e; };
  const onEnd = () => { err = err || new Error('Đóng kết nối'); };
  sock.on('error', onErr);
  sock.on('end', onEnd);
  sock.on('close', onEnd);
  return {
    async read(n) {
      for (;;) {
        if (err) throw err;
        const b = sock.read(n);
        if (b && b.length === n) return b;
        await new Promise(resolve => {
          const go = () => { sock.removeListener('readable', go); sock.removeListener('close', go); resolve(); };
          sock.once('readable', go);
          sock.once('close', go);
        });
      }
    },
    detach() {
      sock.removeListener('end', onEnd);
      sock.removeListener('close', onEnd);
      sock.removeListener('error', onErr);
      sock.on('error', () => sock.destroy());
    },
  };
}

// Nối tới SOCKS5 upstream (có đăng nhập) rồi mở đường tới đúng đích mà Chrome yêu cầu
async function dialUpstream(up, atyp, addr, port) {
  const s = net.connect(up.port, up.host);
  await new Promise((res, rej) => { s.once('connect', res); s.once('error', rej); });
  const r = attachReader(s);
  try {
    s.write(Buffer.from(up.username ? [5, 2, 0, 2] : [5, 1, 0]));
    let rep = await r.read(2);
    if (rep[0] !== 5) throw new Error('Upstream không phải SOCKS5');
    if (rep[1] === 2) {
      const u = Buffer.from(up.username || ''), p = Buffer.from(up.password || '');
      s.write(Buffer.concat([Buffer.from([1, u.length]), u, Buffer.from([p.length]), p]));
      rep = await r.read(2);
      if (rep[1] !== 0) throw new Error('Sai user/pass proxy');
    } else if (rep[1] !== 0) throw new Error('Upstream đòi đăng nhập kiểu khác');
    s.write(Buffer.concat([Buffer.from([5, 1, 0, atyp]), addr, Buffer.from([port >> 8, port & 255])]));
    const head = await r.read(4);
    if (head[1] !== 0) throw new Error(head[1] === 3 ? 'Proxy chặn đích này' : 'SOCKS5 lỗi ' + head[1]);
    if (head[3] === 1) await r.read(6);
    else if (head[3] === 4) await r.read(18);
    else if (head[3] === 3) { const l = await r.read(1); await r.read(l[0] + 2); }
    r.detach();
    return s;
  } catch (e) { s.destroy(); throw e; }
}

function serveClient(client, up) {
  const r = attachReader(client);
  (async () => {
    const head = await r.read(2);
    if (head[0] !== 5) throw new Error('Không phải SOCKS5');
    await r.read(head[1]);
    client.write(Buffer.from([5, 0]));
    const req = await r.read(4);
    if (req[0] !== 5 || req[1] !== 1) throw new Error('Chỉ hỗ trợ CONNECT');
    const atyp = req[3];
    let addr;
    if (atyp === 1) addr = await r.read(4);
    else if (atyp === 4) addr = await r.read(16);
    else if (atyp === 3) { const l = await r.read(1); addr = Buffer.concat([l, await r.read(l[0])]); }
    else throw new Error('Địa chỉ không hỗ trợ');
    const port = (await r.read(2)).readUInt16BE(0);
    const upstream = await dialUpstream(up, atyp, addr, port);
    r.detach();
    client.write(Buffer.from([5, 0, 0, 1, 0, 0, 0, 0, 0, 0]));
    client.pipe(upstream);
    upstream.pipe(client);
    upstream.on('close', () => client.destroy());
    client.on('close', () => upstream.destroy());
  })().catch(() => {
    try { client.end(Buffer.from([5, 1, 0, 1, 0, 0, 0, 0, 0, 0])); } catch {}
  });
}

// relayFor(proxy đã parse) → { port, server: 'socks5://127.0.0.1:PORT' }
function relayFor(up) {
  const key = `${up.host}:${up.port}:${up.username}:${up.password}`;
  let p = relays.get(key);
  if (p) return p;
  p = new Promise((resolve, reject) => {
    const srv = net.createServer(sock => serveClient(sock, up));
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      srv.unref();
      resolve({ port: srv.address().port, server: `socks5://127.0.0.1:${srv.address().port}` });
    });
  });
  relays.set(key, p);
  p.catch(() => relays.delete(key));
  return p;
}

// Proxy đã parse → dạng Chrome dùng được: socks5 có mật khẩu thì đi qua relay nội bộ
async function chromeProxy(p) {
  if (!p || p.error || p.scheme !== 'socks5' || !p.username) return p;
  const r = await relayFor(p);
  return { ...p, server: r.server, username: '', password: '' };
}

module.exports = { relayFor, chromeProxy };