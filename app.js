'use strict';
const $ = id => document.getElementById(id);
const PREFIX = 'tuk-khalone-';
const CHUNK = 64 * 1024, HIGH = 4 * 1024 * 1024, LOW = 1024 * 1024, PACK = 8 * 1024 * 1024;

/* ---------- 상태 ---------- */
let peer, code = '', secret = '', conn = null, approved = false, linkTimer = 0, retryTimer = 0;
let queue = [], sending = null, receiving = null, nextId = 1, wake = null;
const outgoing = new Map();
const received = [];

const myName = (() => {
  const u = navigator.userAgent;
  if (/iPhone/.test(u)) return 'iPhone';
  if (/iPad/.test(u) || (/Macintosh/.test(u) && navigator.maxTouchPoints > 1)) return 'iPad';
  if (/Android/.test(u)) return /Mobile/.test(u) ? '안드로이드폰' : '안드로이드 태블릿';
  if (/Windows/.test(u)) return 'Windows PC';
  if (/Macintosh/.test(u)) return 'Mac';
  if (/CrOS/.test(u)) return '크롬북';
  return 'PC';
})();
$('myName').textContent = myName;

function setState(s) {
  document.body.dataset.state = s;
  const on = s === 'on';
  $('pair').hidden = on || !$('ask').hidden;
  $('leave').hidden = s === 'idle';
  $('textForm').hidden = !on;
  $('dropTitle').textContent = on ? '파일 고르기' : '보낼 파일 고르기';
  $('dropHint').textContent = on ? '여러 개를 한꺼번에 골라도 돼요' : '미리 골라 두면 연결되는 즉시 보내요';
}
function say(msg, bad) { $('status').textContent = msg; $('status').className = bad ? 'bad' : ''; }

/* ---------- 연결 준비 ---------- */
function peerOptions() {
  // 로컬 테스트용: localhost 에서만 ?port= 로 자체 신호 서버를 쓴다
  const port = new URLSearchParams(location.search).get('port');
  if (port && /^(localhost|127\.0\.0\.1)$/.test(location.hostname))
    return { host: location.hostname, port: +port, path: '/', secure: false };
  return {};
}
const rand = n => crypto.getRandomValues(new Uint32Array(1))[0] % n;

function start() {
  clearTimeout(retryTimer);
  if (peer) { const old = peer; peer = null; old.destroy(); }
  code = String(rand(1e6)).padStart(6, '0');
  secret = Array.from(crypto.getRandomValues(new Uint8Array(12)), b => b.toString(16).padStart(2, '0')).join('');
  const p = peer = new Peer(PREFIX + code, peerOptions());
  p.on('open', () => {
    if (p !== peer) return;
    showCode();
    if (!conn) { say('연결을 기다리고 있어요'); joinFromHash(); }
  });
  p.on('connection', c => { if (p === peer) incoming(c); });
  p.on('disconnected', () => {
    if (p !== peer) return;
    clearTimeout(retryTimer);
    retryTimer = setTimeout(() => { if (p === peer && !p.destroyed && p.disconnected) p.reconnect(); }, 2000);
  });
  p.on('error', e => {
    if (p !== peer) return;
    if (e.type === 'unavailable-id') return start();
    if (e.type === 'peer-unavailable') return drop('그 번호의 기기를 찾지 못했어요. 상대 화면의 번호를 다시 확인해 주세요.');
    if (e.type === 'browser-incompatible') return say('이 브라우저에서는 쓸 수 없어요. 최신 Chrome이나 Safari로 열어 주세요.', true);
    if (conn) return;
    say('연결 서버에 닿지 못했어요. 인터넷을 확인해 주세요. 잠시 뒤 다시 시도할게요.', true);
    if (p.destroyed) { clearTimeout(retryTimer); retryTimer = setTimeout(start, 5000); }
  });
}
function link() { return location.origin + location.pathname + location.search + '#' + code + '-' + secret; }
function showCode() {
  $('code').textContent = code.slice(0, 3) + ' ' + code.slice(3);
  const q = qrcode(0, 'M');
  q.addData(link()); q.make();
  $('qr').innerHTML = q.createSvgTag({ cellSize: 4, margin: 0, scalable: true });
}
function joinFromHash() {
  const m = location.hash.match(/^#(\d{6})-([0-9a-f]{24})$/);
  if (!m) return;
  history.replaceState(null, '', location.pathname + location.search);
  join(m[1], m[2]);
}

/* ---------- 연결 ---------- */
function join(target, key) {
  if (conn) return;
  if (target === code) return say('이 기기의 번호예요. 다른 기기에 보이는 번호를 입력해 주세요.', true);
  if (!peer || !peer.open) return say('아직 준비 중이에요. 잠시 뒤 다시 눌러 주세요.', true);
  const c = peer.connect(PREFIX + target, { serialization: 'raw', reliable: true });
  if (!c) return say('연결하지 못했어요. 다시 시도해 주세요.', true);
  conn = c; approved = false;
  setState('linking'); say('연결하는 중…');
  linkTimer = setTimeout(() => drop('연결하지 못했어요. 두 기기를 같은 와이파이에 연결한 뒤 다시 시도해 주세요.'), 25000);
  c.on('open', () => {
    if (c !== conn) return;
    clearTimeout(linkTimer);
    say('상대 기기에서 “연결하기”를 눌러 주세요');
    tell({ t: 'hello', name: myName, key: key || '' });
  });
  wire(c);
}
function incoming(c) {
  if (conn) { c.on('open', () => { c.dataChannel.send(JSON.stringify({ t: 'busy' })); setTimeout(() => c.close(), 500); }); return; }
  conn = c; approved = false;
  setState('linking'); say('연결하는 중…');
  linkTimer = setTimeout(() => drop('연결하지 못했어요. 두 기기를 같은 와이파이에 연결한 뒤 다시 시도해 주세요.'), 25000);
  c.on('open', () => { if (c === conn) clearTimeout(linkTimer); });
  c.host = true;
  wire(c);
}
function wire(c) {
  c.on('data', d => { if (c === conn) typeof d === 'string' ? onMessage(d) : onChunk(d); });
  c.on('close', () => { if (c === conn) drop('연결이 끊겼어요. 다시 연결해 주세요.'); });
  c.on('error', () => { if (c === conn) drop('연결이 끊겼어요. 다시 연결해 주세요.'); });
}
function tell(o) {
  const dc = conn && conn.dataChannel;
  if (dc && dc.readyState === 'open') dc.send(JSON.stringify(o));
}
function connected(name) {
  approved = true;
  $('ask').hidden = true;
  $('yourName').textContent = name;
  conn.dataChannel.bufferedAmountLowThreshold = LOW;
  setState('on'); say('연결됐어요');
  pump();
}
function drop(msg) {
  const c = conn;
  conn = null; approved = false;
  clearTimeout(linkTimer);
  $('ask').hidden = true;
  $('yourName').textContent = '다른 기기';
  for (const it of outgoing.values()) if (it.state === 'wait' || it.state === 'move') { it.state = 'fail'; draw(it, '보내지 못했어요'); }
  outgoing.clear(); queue = queue.filter(it => it.state === 'ready');
  if (receiving) { receiving.state = 'fail'; draw(receiving, '받다가 끊겼어요'); receiving = null; }
  if (c) setTimeout(() => c.close(), 200);
  setState('idle'); say(msg || '연결을 끊었어요', !!msg);
  awake();
  start0();
}
// 번호와 비밀키는 한 번 쓰면 새로 만든다. 안내 문구는 유지한다.
function start0() {
  const s = $('status').textContent, k = $('status').className;
  setTimeout(() => {
    if (conn) return;
    start();
    peer.once('open', () => { if (!conn && k) { $('status').textContent = s; $('status').className = k; } });
  }, 400);
}

$('yes').onclick = () => { if (conn) { tell({ t: 'ok', name: myName }); connected($('askName').textContent); } };
$('no').onclick = () => { tell({ t: 'no' }); drop(); };
$('leave').onclick = () => { tell({ t: 'bye' }); drop(); };
$('join').onsubmit = e => {
  e.preventDefault();
  const v = $('codeIn').value.replace(/\D/g, '');
  if (v.length !== 6) return say('번호 6자리를 모두 입력해 주세요', true);
  $('codeIn').value = ''; $('codeIn').blur();
  join(v);
};
$('codeIn').oninput = e => {
  const v = e.target.value.replace(/\D/g, '').slice(0, 6);
  e.target.value = v.length > 3 ? v.slice(0, 3) + ' ' + v.slice(3) : v;
};
$('copyLink').onclick = () => copy(link(), $('copyLink'));
async function copy(text, btn) {
  const old = btn.textContent;
  try { await navigator.clipboard.writeText(text); btn.textContent = '복사했어요'; }
  catch { btn.textContent = '복사하지 못했어요'; }
  setTimeout(() => btn.textContent = old, 1500);
}

/* ---------- 주고받는 규칙 ---------- */
function onMessage(raw) {
  let m; try { m = JSON.parse(raw); } catch { return; }
  if (!m || typeof m !== 'object') return;
  if (!approved) {
    if (conn.host && m.t === 'hello') {
      const name = String(m.name || '다른 기기').slice(0, 30);
      if (m.key === secret) { tell({ t: 'ok', name: myName }); return connected(name); }
      $('askName').textContent = name; $('ask').hidden = false;
      setState('linking'); say('연결 요청이 왔어요'); $('yes').focus();
    } else if (!conn.host && m.t === 'ok') connected(String(m.name || '다른 기기').slice(0, 30));
    else if (m.t === 'no') drop('상대 기기에서 연결을 거절했어요.');
    else if (m.t === 'busy') drop('상대 기기가 이미 다른 기기와 연결돼 있어요.');
    else if (m.t === 'bye') drop('상대 기기에서 연결을 취소했어요.');
    return;
  }
  if (m.t === 'file') {
    receiving = { id: m.id, name: String(m.name || '파일').slice(0, 255), size: Math.max(0, +m.size || 0), type: String(m.type || ''), dir: 'in', state: 'move', done: 0, parts: [], packs: [], packed: 0, t0: performance.now() };
    draw(receiving); awake();
  } else if (m.t === 'end' && receiving && m.id === receiving.id) finish();
  else if (m.t === 'cancel' && receiving && m.id === receiving.id) { receiving.state = 'fail'; draw(receiving, '취소됐어요'); receiving = null; awake(); }
  else if (m.t === 'stop' && outgoing.has(m.id)) { cancelOut(outgoing.get(m.id)); }
  else if (m.t === 'got' && outgoing.has(m.id)) { const it = outgoing.get(m.id); outgoing.delete(m.id); it.state = 'done'; draw(it); awake(); }
  else if (m.t === 'text') addText(String(m.body || ''), 'in');
  else if (m.t === 'bye') drop('상대 기기에서 연결을 끊었어요.');
}
function onChunk(buf) {
  const r = receiving;
  if (!approved || !r) return;
  r.parts.push(buf); r.done += buf.byteLength; r.packed += buf.byteLength;
  // 큰 파일도 메모리를 덜 쓰도록 조각을 Blob 으로 묶는다
  if (r.packed >= PACK) { r.packs.push(new Blob(r.parts)); r.parts = []; r.packed = 0; }
  tick(r);
}
function finish() {
  const r = receiving; receiving = null;
  if (r.done !== r.size) { r.state = 'fail'; r.packs = r.parts = []; draw(r, '파일이 온전히 오지 않았어요'); tell({ t: 'stop', id: r.id }); return awake(); }
  r.file = new File([...r.packs, ...r.parts], r.name, { type: r.type });
  r.packs = r.parts = []; r.state = 'done';
  received.push(r); tell({ t: 'got', id: r.id });
  draw(r); awake();
  $('saveAll').hidden = received.length < 2;
}

/* ---------- 보내기 ---------- */
function addFiles(files) {
  for (const file of files) {
    const it = { id: nextId++, file, name: file.name, size: file.size, type: file.type, dir: 'out', state: 'ready', done: 0 };
    queue.push(it); draw(it);
  }
  pump();
}
async function pump() {
  if (sending || !approved) return;
  const it = queue.shift();
  if (!it) return;
  const c = conn, dc = c.dataChannel, alive = () => conn === c && dc.readyState === 'open' && it.state === 'move';
  sending = it; it.state = 'move'; it.done = 0; it.t0 = performance.now();
  outgoing.set(it.id, it); draw(it); awake();
  try {
    tell({ t: 'file', id: it.id, name: it.name, size: it.size, type: it.type });
    for (let at = 0; at < it.size && alive();) {
      const big = await it.file.slice(at, at + CHUNK * 16).arrayBuffer();
      if (!big.byteLength) throw new Error('read');
      for (let o = 0; o < big.byteLength && alive(); o += CHUNK) {
        while (dc.bufferedAmount > HIGH && alive()) await drained(dc);
        if (!alive()) break;
        dc.send(big.slice(o, o + CHUNK));
        it.done = Math.max(0, at + Math.min(o + CHUNK, big.byteLength) - dc.bufferedAmount);
        tick(it);
      }
      at += big.byteLength;
    }
    if (alive()) { tell({ t: 'end', id: it.id }); it.state = 'wait'; draw(it); }
  } catch {
    if (conn === c) { tell({ t: 'cancel', id: it.id }); outgoing.delete(it.id); it.state = 'fail'; draw(it, '파일을 읽지 못했어요'); }
  }
  sending = null; awake(); pump();
}
const drained = dc => new Promise(r => {
  const f = () => { dc.removeEventListener('bufferedamountlow', f); clearTimeout(t); r(); };
  const t = setTimeout(f, 300); dc.addEventListener('bufferedamountlow', f);
});
function cancelOut(it) {
  if (it.state === 'move') tell({ t: 'cancel', id: it.id });
  queue = queue.filter(q => q !== it); outgoing.delete(it.id);
  it.state = 'fail'; draw(it, '취소됐어요'); awake();
}

$('pick').onchange = e => { addFiles([...e.target.files]); e.target.value = ''; };
let over = 0;
const hasFiles = e => e.dataTransfer && [...e.dataTransfer.types].includes('Files');
addEventListener('dragenter', e => { if (hasFiles(e)) { over++; document.body.classList.add('over'); } });
addEventListener('dragleave', e => { if (hasFiles(e) && --over <= 0) { over = 0; document.body.classList.remove('over'); } });
addEventListener('dragover', e => { if (hasFiles(e)) e.preventDefault(); });
addEventListener('drop', async e => {
  if (!hasFiles(e)) return;
  e.preventDefault(); over = 0; document.body.classList.remove('over');
  const plain = [...e.dataTransfer.files];
  const entries = [...e.dataTransfer.items].map(i => i.webkitGetAsEntry && i.webkitGetAsEntry()).filter(Boolean);
  if (!entries.some(x => x.isDirectory)) return addFiles(plain);
  const out = [];
  const walk = async x => {
    if (x.isFile) return out.push(await new Promise((a, b) => x.file(a, b)));
    const rd = x.createReader();
    for (;;) { const l = await new Promise((a, b) => rd.readEntries(a, b)); if (!l.length) break; for (const y of l) await walk(y); }
  };
  for (const x of entries) await walk(x).catch(() => {});
  addFiles(out);
});
addEventListener('paste', e => { const f = [...(e.clipboardData?.files || [])]; if (f.length) { e.preventDefault(); addFiles(f); } });

$('textForm').onsubmit = e => {
  e.preventDefault();
  const v = $('textIn').value;
  if (!v.trim() || !approved) return;
  if (v.length > 50000) return say('글이 너무 길어요. 5만 자까지 보낼 수 있어요.', true);
  tell({ t: 'text', body: v }); addText(v, 'out'); $('textIn').value = ''; $('textIn').style.height = '';
};
$('textIn').oninput = e => { e.target.style.height = 'auto'; e.target.style.height = e.target.scrollHeight + 3 + 'px'; };
$('textIn').onkeydown = e => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && matchMedia('(pointer:fine)').matches) { e.preventDefault(); $('textForm').requestSubmit(); } };

/* ---------- 목록 ---------- */
const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
const size = b => { const u = ['B', 'KB', 'MB', 'GB']; let i = 0; while (b >= 1000 && i < 3) { b /= 1000; i++; } return (i && b < 100 ? b.toFixed(1) : Math.round(b)) + u[i]; };
const button = (label, fn, main) => { const b = el('button', main ? 'main' : 'quiet', label); b.type = 'button'; b.onclick = () => fn(b); return b; };

function draw(it, note) {
  if (!it.li) {
    it.li = el('li', it.dir); it.li.append(el('span', 'dot'), el('div'), el('div', 'act'));
    it.sub = el('span', 's'); it.li.children[1].append(el('span', 't', it.name), it.sub);
    $('list').prepend(it.li);
  }
  const act = it.li.querySelector('.act'); act.textContent = '';
  it.bar?.remove(); it.bar = null;
  const s = size(it.size), stop = () => it.dir === 'out' ? cancelOut(it) : tell({ t: 'stop', id: it.id });
  if (it.state === 'move') {
    it.bar = el('progress'); it.bar.max = it.size || 1; it.bar.value = it.done; it.bar.setAttribute('aria-label', it.name);
    it.li.append(it.bar); act.append(button('취소', stop)); it.last = 0; tick(it);
  } else if (it.state === 'ready') { it.sub.textContent = s + ' · 차례를 기다려요'; act.append(button('빼기', () => { queue = queue.filter(q => q !== it); it.li.remove(); })); }
  else if (it.state === 'wait') it.sub.textContent = s + ' · 거의 다 됐어요';
  else if (it.state === 'fail') {
    it.sub.textContent = s + ' · ' + note;
    if (it.dir === 'out') act.append(button('다시 보내기', () => { it.li.remove(); addFiles([it.file]); }));
  } else {
    it.sub.textContent = s + (it.dir === 'out' ? ' · 보냈어요' : ' · 받았어요');
    if (it.dir === 'in') {
      if (/^image\//.test(it.type) && it.size < 3e7) {
        const im = el('img', 'dot'); im.alt = ''; im.onerror = () => im.replaceWith(el('span', 'dot')); im.src = url(it);
        it.li.firstChild.replaceWith(im);
      }
      // 휴대폰에서는 공유 창을 통해 사진첩이나 다른 앱에 저장할 수 있다
      if (matchMedia('(pointer:coarse)').matches && navigator.canShare?.({ files: [it.file] }))
        act.append(button('공유', () => navigator.share({ files: [it.file] }).catch(() => {})));
      act.append(button('저장', () => save(it), true));
    }
  }
}
function tick(it) {
  const now = performance.now();
  if (!it.bar || now - it.last < 120) return;
  it.last = now; it.bar.value = it.done;
  const sec = (now - it.t0) / 1000, speed = sec > .5 ? ' · 초당 ' + size(it.done / sec) : '';
  it.sub.textContent = `${size(it.done)} / ${size(it.size)}${speed}`;
}
const url = it => it.url ||= URL.createObjectURL(it.file);
function save(it) { const a = el('a'); a.href = url(it); a.download = it.name; document.body.append(a); a.click(); a.remove(); it.saved = true; }
$('saveAll').onclick = async () => { for (const it of received) { save(it); await new Promise(r => setTimeout(r, 350)); } };

function addText(body, dir) {
  const li = el('li', dir + ' text'), mid = el('div'), t = el('span', 't'), act = el('div', 'act');
  body.split(/(https?:\/\/[^\s<>"']+)/).forEach((s, i) => {
    if (i % 2) { const a = el('a', '', s); a.href = s; a.target = '_blank'; a.rel = 'noopener noreferrer'; a.style.color = 'inherit'; t.append(a); } else t.append(s);
  });
  mid.append(t); act.append(button('복사', b => copy(body, b))); li.append(el('span', 'dot'), mid, act);
  $('list').prepend(li);
}

/* ---------- 화면 꺼짐·실수 방지 ---------- */
const busy = () => !!(sending || receiving || outgoing.size);
async function awake() {
  if (busy() && !wake && navigator.wakeLock) {
    wake = navigator.wakeLock.request('screen').catch(() => null);
    const w = await wake; if (!w) wake = null; else w.addEventListener('release', () => { wake = null; });
  } else if (!busy() && wake) { const w = await wake; w?.release().catch(() => {}); }
}
addEventListener('beforeunload', e => { if (busy() || received.some(r => !r.saved)) e.preventDefault(); });
addEventListener('pagehide', () => tell({ t: 'bye' }));
addEventListener('pageshow', e => { if (e.persisted) location.reload(); });
document.addEventListener('visibilitychange', () => {
  if (document.hidden) return;
  awake();
  if (peer && peer.disconnected && !peer.destroyed) peer.reconnect();
});
addEventListener('hashchange', () => { if (!conn && peer?.open) joinFromHash(); });

setState('idle');
if (window.Peer && window.qrcode) start(); else say('페이지를 다 불러오지 못했어요. 새로고침해 주세요.', true);
