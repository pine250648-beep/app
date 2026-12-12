const $ = s => document.querySelector(s), $$ = s => [...document.querySelectorAll(s)];
const DB = {
  get(k, d) { try { const v = JSON.parse(localStorage.getItem(k)); return v ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch { return false; } }
};
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const SEV = { high: ['รุนแรง', '#ff2d55'], mid: ['ปานกลาง', '#ffc400'], low: ['น้อย', '#34c759'] };
const STATUS = ['รอตรวจสอบ', 'กำลังซ่อม', 'ซ่อมแล้ว'];
const NAV = ['map', 'data', 'stats', 'profile'];
let aiRes = null;
let me = Store.cloud ? null : DB.get('session', null), map, layer, filter = 'ทั้งหมด', range = 'all', photo = null, pos = null, sev = null, regMode = false;

/* ---------- ระบบสมาชิก (เก็บในเบราว์เซอร์ ไม่ปลอดภัยพอสำหรับใช้งานจริง) ---------- */
async function sha(t) {
  const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(t));
  return [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('');
}
function setMode(reg) {
  regMode = reg;
  $('#tLogin').classList.toggle('on', !reg); $('#tReg').classList.toggle('on', reg);
  $('#name').hidden = !reg; $('#goAuth').textContent = reg ? 'สมัครสมาชิก' : 'เข้าสู่ระบบ'; $('#err').textContent = '';
}
async function auth() {
  const email = $('#email').value.trim().toLowerCase(), pw = $('#pw').value, err = $('#err');
  if (!/^\S+@\S+\.\S+$/.test(email) || pw.length < 6) { err.textContent = 'กรอกอีเมลให้ถูกต้อง และรหัสผ่านอย่างน้อย 6 ตัว'; return; }
  if (Store.cloud) {   // บัญชีจริงบนเซิร์ฟเวอร์ (Supabase Auth)
    $('#goAuth').disabled = true; err.textContent = '';
    try {
      if (regMode) await Store.signUp(email, pw, $('#name').value.trim() || email.split('@')[0]); else await Store.signIn(email, pw);
    } catch (e) { err.textContent = e.message; $('#goAuth').disabled = false; return; }
    $('#goAuth').disabled = false; me = Store.email(); $('#pw').value = ''; await Store.refresh(); go('map'); return;
  }
  const users = DB.get('users', []), h = await sha(pw), u = users.find(x => x.email === email);
  if (regMode) {
    if (u) { err.textContent = 'อีเมลนี้สมัครไว้แล้ว'; return; }
    users.push({ email, h, name: $('#name').value.trim() || email.split('@')[0] }); DB.set('users', users);
  } else if (!u || u.h !== h) { err.textContent = 'อีเมลหรือรหัสผ่านไม่ถูกต้อง'; return; }
  me = email; DB.set('session', me); $('#pw').value = ''; go('map');
}

/* ---------- การนำทาง ---------- */
function go(name) {
  if (name !== 'scan' && mapInScan) mapTo($('#s-map'), $('.fab2'));
  if (name !== 'report') stopCam();
  if (name !== 'scan') stopScan();
  if (NAV.concat('report', 'scan').includes(name) && !me) name = 'login';
  $$('.screen').forEach(s => s.classList.toggle('on', s.id === 's-' + name));
  $('#nav').classList.toggle('on', NAV.includes(name));
  $$('#nav button').forEach(b => b.classList.toggle('cur', b.dataset.go === name));
  ({ map: renderMap, data: renderList, stats: renderStats, profile: renderProfile, report: openReport, scan: openScan })[name]?.();
}

/* ---------- แผนที่ ---------- */
const items = () => Store.items();
const DEPTH = Lib.DEPTH_TH, DCOL = ['#34c759', '#ffc400', '#ff8a00', '#c2002f'];
const dgLv = p => p.danger_level != null ? p.danger_level : (p.danger != null ? (p.danger >= 75 ? 3 : p.danger >= 50 ? 2 : p.danger >= 25 ? 1 : 0) : ({ low: 0, mid: 1, high: 2 }[p.sev] ?? 1));
const dgTxt = p => {
  const lv = dgLv(p);
  const lb = p.danger_label || p.dlabel || Lib.DANGER_TH[lv];
  return p.danger != null || p.danger_level != null
    ? `<b style="color:${DCOL[lv]}">อันตราย${lb}${p.danger != null ? ` (${p.danger}/100)` : ''}</b>`
    : '';
};
const szTxt = p => {
  const w = p.width_cm ?? p.width ?? p.size ?? null;
  const l = p.length_cm ?? p.length ?? null;
  const d = p.depth_cm ?? null;
  const parts = [];
  if (w != null || l != null || d != null) {
    parts.push(`ขนาด ~${w ?? '-'}×${l ?? '-'}×${d ?? '-'} ซม.`);
  } else if (p.size) {
    parts.push('กว้าง ~' + p.size + ' ซม.');
  }
  if (p.depth) parts.push('ลึก' + (DEPTH[p.depth] || p.depth));
  return parts.join(' · ');
};
function renderMap() {
  if (!map) {
    map = L.map('map').setView([15.5, 101], 6);
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap' }).addTo(map);
    layer = L.layerGroup().addTo(map);
    routeLayer = L.layerGroup().addTo(map);
    map.attributionControl.addAttribution('เส้นทาง: OSRM');
    map.on('click', e => { $('#qRes').hidden = true; setDest(e.latlng.lat, e.latlng.lng); });
    map.on('dragstart', () => { if (scanOn || nav.on) setFollow(false); });
    navigator.geolocation?.getCurrentPosition(p => map.setView([p.coords.latitude, p.coords.longitude], 14), () => {});
  }
  setTimeout(() => map.invalidateSize(), 50);
  layer.clearLayers();
  items().forEach(p => L.circleMarker([p.lat, p.lng], { radius: 10, color: '#fff', weight: 2, fillColor: p.status === STATUS[2] ? '#34c759' : SEV[p.sev][1], fillOpacity: p.status === STATUS[2] ? .45 : 1, bubblingMouseEvents: false })
    .bindPopup(`<b>ความรุนแรง: ${SEV[p.sev][0]}</b> ${dgTxt(p)}<br>สถานะ: ${esc(p.status)}${szTxt(p) ? '<br>' + szTxt(p) : ''}${p.auto_repair ? '<br><b style="color:#c2002f">ส่งแจ้งซ่อมอัตโนมัติแล้ว</b>' : (p.needs_repair && p.status !== STATUS[2] ? '<br><b style="color:#c62828">ควรซ่อม</b>' : '')}<br>${esc(p.note || '')}`).addTo(layer));
}
const ftimeout = (url, ms = 8000) => {
  const c = new AbortController(), t = setTimeout(() => c.abort(), ms);
  return fetch(url, { signal: c.signal }).finally(() => clearTimeout(t));
};
async function nominatim(q) {
  const r = await ftimeout('https://nominatim.openstreetmap.org/search?format=json&limit=5&accept-language=th&q=' + encodeURIComponent(q));
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return (await r.json()).map(x => ({ name: x.display_name, lat: +x.lat, lng: +x.lon }));
}
async function photon(q) {
  const r = await ftimeout('https://photon.komoot.io/api/?limit=5&q=' + encodeURIComponent(q));
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return ((await r.json()).features || []).map(f => ({
    name: [f.properties.name, f.properties.city || f.properties.state, f.properties.country].filter(Boolean).join(', '),
    lat: f.geometry.coordinates[1], lng: f.geometry.coordinates[0]
  }));
}
function qMsg(t) { const b = $('#qRes'); b.innerHTML = ''; const d = document.createElement('div'); d.textContent = t; b.appendChild(d); b.hidden = false; }
function showRes(list) {
  const box = $('#qRes'); box.innerHTML = '';
  list.forEach(x => {
    const b = document.createElement('button'); b.type = 'button'; b.textContent = x.name;
    b.onclick = () => { box.hidden = true; map.setView([x.lat, x.lng], 16); setDest(x.lat, x.lng, x.name.split(',')[0]); };
    box.appendChild(b);
  });
  box.hidden = !list.length;
}
async function search() {
  const q = $('#q').value.trim(); if (!q) return;
  const btn = $('#qGo'); btn.disabled = true; qMsg('กำลังค้นหา...');
  try {
    let res = [], err = '';
    try { res = await nominatim(q); } catch (e) { err = e.name === 'AbortError' ? 'หมดเวลา' : e.message; }
    if (!res.length) { try { res = await photon(q); } catch (e) { err = err || (e.name === 'AbortError' ? 'หมดเวลา' : e.message); } }
    if (res.length) showRes(res);
    else qMsg(err ? `ค้นหาไม่สำเร็จ (${err}) ตรวจสอบอินเทอร์เน็ตแล้วลองใหม่` : 'ไม่พบสถานที่นี้ ลองพิมพ์ชื่อให้เฉพาะเจาะจงขึ้น');
  } finally { btn.disabled = false; }
}

/* ---------- แจ้งหลุม ---------- */
function openReport() {
  startCam();
  photo = null; sev = null; pos = null; aiRes = null;
  $('#prev').hidden = true; $('#note').value = ''; delete $('#note').dataset.autoFilled; $('#aiMsg').textContent = ''; pickSev(null);
  $('#gps').textContent = 'กำลังหาตำแหน่ง...';
  navigator.geolocation ? navigator.geolocation.getCurrentPosition(
    p => { pos = { lat: p.coords.latitude, lng: p.coords.longitude }; $('#gps').textContent = `ตำแหน่ง: ${pos.lat.toFixed(5)}, ${pos.lng.toFixed(5)}`; },
    () => { $('#gps').textContent = 'ไม่ได้รับตำแหน่ง GPS กรุณาอนุญาตการเข้าถึงตำแหน่ง'; }, { enableHighAccuracy: true, timeout: 10000 })
    : $('#gps').textContent = 'อุปกรณ์นี้ไม่รองรับ GPS';
}
function pickSev(v) { sev = v; $$('#sevPick button').forEach(b => b.setAttribute('aria-checked', b.dataset.v === v)); }
function shrink(file) {
  return new Promise((ok, no) => {
    const img = new Image(), u = URL.createObjectURL(file);
    img.onload = () => {
      const k = Math.min(1, 640 / Math.max(img.width, img.height)), c = document.createElement('canvas');
      c.width = img.width * k; c.height = img.height * k; c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(u); ok(c.toDataURL('image/jpeg', 0.7));
    };
    img.onerror = no; img.src = u;
  });
}
let stream = null;
async function startCam() {
  stopCam(); $('#prev').hidden = true; $('#retake').hidden = true; photo = null;
  $('#cam').hidden = false; $('#shoot').hidden = false; $('#camMsg').textContent = 'กำลังเปิดกล้อง...';
  try {
    stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 } }, audio: false });
    $('#cam').srcObject = stream; $('#camMsg').textContent = 'เล็งกล้องไปที่หลุม แล้วกดถ่ายรูป';
  } catch {
    $('#cam').hidden = true; $('#shoot').hidden = true;
    $('#camMsg').textContent = 'เปิดกล้องไม่ได้ (ต้องใช้ HTTPS และอนุญาตการใช้กล้อง) หรือเลือกรูปจากเครื่องแทน';
  }
}
function stopCam() { stream?.getTracks().forEach(t => t.stop()); stream = null; }
function shoot() {
  const v = $('#cam'); if (!v.videoWidth) return;
  const k = Math.min(1, 640 / Math.max(v.videoWidth, v.videoHeight)), c = document.createElement('canvas');
  c.width = v.videoWidth * k; c.height = v.videoHeight * k; c.getContext('2d').drawImage(v, 0, 0, c.width, c.height);
  setPhoto(c.toDataURL('image/jpeg', 0.7));
}
async function onFile(e) {
  const f = e.target.files[0]; if (!f) return;
  try { setPhoto(await shrink(f)); } catch { alert('เปิดรูปนี้ไม่ได้'); }
}
async function setPhoto(d) {
  photo = d; stopCam(); $('#cam').hidden = true; $('#shoot').hidden = true; $('#retake').hidden = false;
  $('#prev').src = photo; $('#prev').hidden = false;
  const m = $('#aiMsg'); m.textContent = 'กำลังวิเคราะห์ด้วย AI...';
  aiRes = null;
  try {
    const r = await analyzeSeverity(photo);
    pickSev(r.severity);
    aiRes = {
      size: r.size_cm,
      width: r.width_cm,
      width_cm: r.width_cm,
      length_cm: r.length_cm,
      depth_cm: r.depth_cm,
      depth: r.depth,
      danger: r.danger,
      danger_level: r.danger_level,
      dlabel: r.danger_label,
      danger_label: r.danger_label,
      needs_repair: r.needs_repair,
      urgent: r.urgent,
      auto_repair: r.auto_repair,
      autoStatus: r.auto_repair ? STATUS[1] : null
    };
    const noteEl = $('#note');
    if (noteEl && (!noteEl.value.trim() || noteEl.dataset.autoFilled === '1')) {
      noteEl.value = `กว้าง ~${r.width_cm ?? '-'} × ยาว ~${r.length_cm ?? '-'} × ลึก ~${r.depth_cm ?? '-'} ซม.`;
      noteEl.dataset.autoFilled = '1';
    }
    const dimTxt = `กว้าง ~${r.width_cm ?? '-'} × ยาว ~${r.length_cm ?? '-'} × ลึก ~${r.depth_cm ?? '-'} ซม.`;
    const repairTxt = r.auto_repair ? ' · ส่งแจ้งซ่อมอัตโนมัติ (อันตรายมาก)' : (r.needs_repair ? ' · ควรซ่อม' : '');
    m.textContent = `AI ประเมิน: ${dimTxt} · อันตราย${r.danger_label} (${r.danger}/100)${repairTxt}`;
  }
  catch (x) {
    m.textContent = x.message === 'NO_POTHOLE' ? 'AI ไม่พบหลุมในรูปนี้ ลองถ่ายใกล้ขึ้นหรือเลือกระดับเอง' : 'วิเคราะห์ด้วย AI ไม่สำเร็จ กรุณาเลือกระดับเอง';
  }
}
async function submit() {
  if (!photo) return alert('กรุณาถ่ายหรือเลือกรูปหลุม');
  if (!pos) return alert('ยังไม่มีตำแหน่ง GPS');
  if (!sev) return alert('กรุณาเลือกระดับความรุนแรง');
  const b = $('#submit'); b.disabled = true;
  const statusToSave = aiRes?.autoStatus || STATUS[0];
  try { await Store.add({ user: me, photo, ...pos, sev, note: $('#note').value.trim(), status: statusToSave, ...(aiRes || {}) }); }
  catch { b.disabled = false; return alert('บันทึกไม่สำเร็จ (พื้นที่เก็บข้อมูลเต็ม)'); }
  b.disabled = false; go('map');
}

/* ---------- แผนที่ตามตำแหน่ง (แบบ Google Maps) ---------- */
let meMark = null, follow = false, lastPos = null, mapInScan = false;
function mapTo(host, before) {            // ย้ายแผนที่เดียวกันไปแสดงในหน้าสแกน/หน้าแผนที่
  const m = $('#map'); mapInScan = host.id === 'scanMapHost';
  before ? host.insertBefore(m, before) : host.appendChild(m);
  setTimeout(() => map?.invalidateSize(), 80);
}
function showMe(c) {
  lastPos = c; if (!map) return;
  if (!meMark) meMark = L.circleMarker([c.lat, c.lng], { radius: 9, color: '#fff', weight: 3, fillColor: '#1a73e8', fillOpacity: 1, interactive: false }).addTo(map);
  else meMark.setLatLng([c.lat, c.lng]);
  if (follow) map.setView([c.lat, c.lng], Math.max(map.getZoom(), 16), { animate: true });
}
function setFollow(v) {
  follow = v; $$('.recenter').forEach(b => b.hidden = v || !(scanOn || nav.on));
  if (v && lastPos) showMe(lastPos);
}

/* ---------- สแกนขณะขับขี่ (ไม่ต้องกดถ่าย) ---------- */
const SCAN_MS = 500, SCAN_MAX = 20000, BUMP_G = 5, BUMP_HARD = 10, NEAR_M = 20, VOTE_GAP = 5 * 60 * 1000;
let bumpAt = 0, bumpMax = 0, scanOn = false, scanStream = null, scanTimer = null, watchId = null, wl = null, here = null, busy = false, frames = 0, found = 0;
const dist = (a, b, c, d) => { const R = 6371e3, r = Math.PI / 180, x = (c - a) * r, y = (d - b) * r * Math.cos((a + c) / 2 * r); return R * Math.hypot(x, y); };

/* ---------- เสียงเตือนหลุม ---------- */
const warned = {}; let lastWarn = 0;
const WARN_M = 120, WARN_GAP = 5000, WARN_AGAIN = 3 * 60 * 1000;
const bearing = (a, b, c, d) => {
  const r = Math.PI / 180, y = Math.sin((d - b) * r) * Math.cos(c * r);
  const x = Math.cos(a * r) * Math.sin(c * r) - Math.sin(a * r) * Math.cos(c * r) * Math.cos((d - b) * r);
  return (Math.atan2(y, x) / r + 360) % 360;
};
function setVoice(on) {
  voiceOn = on; const t = 'เสียง: ' + (on ? 'เปิด' : 'ปิด');
  $('#navVoice').textContent = t; $('#scanVoice').textContent = t;
  if (!on) window.speechSynthesis?.cancel();
}
function warnPothole(id, sev, text) {     // เตือนหลุมแต่ละจุดซ้ำได้ทุก 3 นาที และเว้นอย่างน้อย 5 วินาทีระหว่างการเตือน
  const now = Date.now();
  if (now - lastWarn < WARN_GAP || now - (warned[id] || 0) < WARN_AGAIN) return;
  warned[id] = lastWarn = now;
  speak(text || `ระวังหลุมข้างหน้า ระดับ${SEV[sev][0]}`);
}
function checkKnown(c) {                  // เตือนเฉพาะหลุมที่เคยแจ้งไว้ ยังไม่ซ่อม และเป็นระดับอันตรายจริง/อันตรายมาก
  const fast = c.speed !== null && c.speed >= 1.5 && c.heading !== null && !Number.isNaN(c.heading);
  for (const p of items()) {
    if (p.status === STATUS[2]) continue;
    const lv = dgLv(p);
    if (lv < 2 && !p.needs_repair) continue;
    const d = dist(c.lat, c.lng, p.lat, p.lng);
    if (d > (fast ? WARN_M : 40)) continue;
    if (fast) { let df = Math.abs(bearing(c.lat, c.lng, p.lat, p.lng) - c.heading); if (df > 180) df = 360 - df; if (df > 60) continue; }
    const lb = p.danger_label || p.dlabel || Lib.DANGER_TH[lv];
    warnPothole(p.id, p.sev, fast ? `ข้างหน้าอีก ${Math.max(10, Math.round(d / 10) * 10)} เมตร มีหลุมอันตราย${lb}` : `บริเวณนี้มีหลุมอันตราย${lb}`);
    break;
  }
}

function scanMsg(t, s) { $('#scanMsg').textContent = t; if (s !== undefined) $('#scanStat').textContent = s; }
function openScan() { renderMap(); mapTo($('#scanMapHost')); scanMsg('พร้อมสแกน', 'ติดตั้งมือถือกับที่ยึดให้มั่นคง และอย่าแตะหน้าจอขณะขับขี่'); setScanBtn(false); }
function setScanBtn(on) { const b = $('#scanBtn'); b.textContent = on ? 'หยุดสแกน' : 'เริ่มสแกน'; b.classList.toggle('stop', on); }
function onMotion(e) {
  const m = e.acceleration; if (!m || m.x === null) return;
  const v = Math.hypot(m.x, m.y, m.z);
  if (v >= BUMP_G) {
    bumpAt = Date.now(); bumpMax = Math.max(bumpMax, v);
    // สะเทือนทันทีหลังบันทึกหลุม = หลุมลึกกว่าที่กล้องเห็น คำนวณระดับอันตรายใหม่
    if (lastAuto && bumpAt - lastAuto.t < 4000 && !lastAuto.done) {
      const p = lastAuto.p, dg = Lib.danger({ sizeCm: p.size, depth: p.depth, jolt: v >= BUMP_HARD ? 'hard' : 'soft', count: p.count });
      const autoRepair = dg.urgent;
      if (dg.score > p.danger || autoRepair) {
        Object.assign(p, {
          danger: Math.max(dg.score, p.danger || 0),
          danger_level: dg.level,
          dlabel: dg.label,
          danger_label: dg.label,
          sev: dg.sev,
          needs_repair: dg.needsRepair,
          urgent: dg.urgent,
          auto_repair: p.auto_repair || autoRepair,
          status: autoRepair && p.status === STATUS[0] ? STATUS[1] : p.status,
          bump: true
        });
        lastAuto.done = true; Store.save(p); renderMap();
      }
    }
  }
}
async function askMotion() {
  try {
    if (typeof DeviceMotionEvent !== 'undefined' && DeviceMotionEvent.requestPermission && await DeviceMotionEvent.requestPermission() !== 'granted') return;
    window.addEventListener('devicemotion', onMotion);
  } catch {}
}
async function startScan() {
  speak('เริ่มสแกน');       // ปลดล็อกเสียงบน iPhone (ต้องเกิดจากการกดปุ่ม)
  const mp = askMotion();   // iOS ต้องขอสิทธิ์เซ็นเซอร์ตอนผู้ใช้กดปุ่มเท่านั้น
  if (!navigator.geolocation) return scanMsg('อุปกรณ์นี้ไม่รองรับ GPS');
  try {
    scanStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 } }, audio: false });
  } catch { return scanMsg('เปิดกล้องไม่ได้ (ต้องใช้ HTTPS และอนุญาตการใช้กล้อง)'); }
  $('#scanCam').srcObject = scanStream; await mp;
  scanOn = true; frames = 0; found = 0; setScanBtn(true); setFollow(true);
  watchId = navigator.geolocation.watchPosition(
    p => { here = { lat: p.coords.latitude, lng: p.coords.longitude, acc: p.coords.accuracy, speed: p.coords.speed, heading: p.coords.heading }; showMe(here); },
    () => scanMsg('ไม่ได้รับตำแหน่ง GPS'),
    { enableHighAccuracy: true, maximumAge: 1000 }
  );
  lockScreen(); scanMsg('กำลังสแกน...', 'รอสัญญาณ GPS');
  scanTimer = setInterval(tick, SCAN_MS);
}
function stopScan() {
  if (!scanOn && !scanStream) return;
  window.removeEventListener('devicemotion', onMotion); scanOn = false; clearInterval(scanTimer); scanTimer = null;
  scanStream?.getTracks().forEach(t => t.stop()); scanStream = null;
  if (watchId !== null) navigator.geolocation.clearWatch(watchId); watchId = null;
  wl?.release?.().catch(() => {}); wl = null; setScanBtn(false); if (!nav.on) setFollow(false);
  scanMsg('หยุดสแกนแล้ว', `ตรวจ ${frames} ภาพ พบหลุมใหม่ ${found} จุด`);
}
async function lockScreen() { try { wl = await navigator.wakeLock?.request('screen'); } catch {} }
document.addEventListener('visibilitychange', () => { if (scanOn && document.visibilityState === 'visible') lockScreen(); });
async function tick() {
  if (!scanOn || busy) return;
  if (frames >= SCAN_MAX) { stopScan(); return scanMsg('ครบจำนวนภาพต่อรอบแล้ว', `ตรวจ ${frames} ภาพ พบหลุมใหม่ ${found} จุด`); }
  if (!here || here.acc > 40) return scanMsg('กำลังสแกน...', 'รอสัญญาณ GPS ที่แม่นยำพอ');
  checkKnown(here);
  if (here.speed !== null && here.speed < 1.5) return scanMsg('หยุดนิ่ง พักสแกน', `ตรวจ ${frames} ภาพ พบหลุมใหม่ ${found} จุด`);
  const v = $('#scanCam'); if (!v.videoWidth) return;
  const k = Math.min(1, 640 / Math.max(v.videoWidth, v.videoHeight)), c = document.createElement('canvas');
  c.width = v.videoWidth * k; c.height = v.videoHeight * k; c.getContext('2d').drawImage(v, 0, 0, c.width, c.height);
  const img = c.toDataURL('image/jpeg', 0.6), at = { ...here };
  busy = true; frames++;
  const jolt = Date.now() - bumpAt < 2500 ? (bumpMax >= BUMP_HARD ? 'hard' : 'soft') : null;
  try { handleScan(await analyzeFrame(img, { geo: true, jolt }), img, at, jolt); }
  catch (e) { e.message === 'NO_MODEL' ? scanMsg('ไม่พบหรือโหลดโมเดลไม่ได้', 'วางไฟล์ model/pothole.onnx ไว้ข้าง index.html') : scanMsg('ตรวจจับไม่สำเร็จ', e.message); }
  finally { busy = false; }
}
let lastAuto = null;
function handleScan(r, img, at, jolt) {
  const all = items(), now = Date.now();
  const hd = at.heading != null && !Number.isNaN(at.heading) && (at.speed || 0) > 1.5 ? at.heading : null;
  const loc = (r.pothole && hd != null && r.dist_m) ? Lib.project(at, hd, Math.min(r.dist_m, 25)) : { lat: at.lat, lng: at.lng };
  let near = null, nd = NEAR_M;
  all.forEach(p => { const d = dist(loc.lat, loc.lng, p.lat, p.lng); if (d <= nd) { near = p; nd = d; } });
  let msg = 'ไม่พบหลุม';
  const bump = !!jolt;
  if (r.pothole && r.confidence >= (bump ? 0.4 : 0.6)) {
    const dimPart = (r.width_cm != null || r.length_cm != null || r.depth_cm != null)
      ? `~${r.width_cm ?? '-'}×${r.length_cm ?? '-'}×${r.depth_cm ?? '-'} ซม. `
      : (r.size_cm ? `ขนาดประมาณ ${r.size_cm} ซม. ` : '');
    const detail = `${dimPart}ลึก${DEPTH[r.depth]} อันตราย${r.danger_label}`;
    const autoRepair = Boolean(r.auto_repair || r.urgent || r.danger_level === 3);

    if (near) {
      near.count = (near.count || 1) + 1; near.lastSeen = now; near.clear = 0;
      const reopen = near.status === STATUS[2];
      if (reopen) { near.status = autoRepair ? STATUS[1] : STATUS[0]; near.repairedAt = null; }
      else if (autoRepair && near.status === STATUS[0]) { near.status = STATUS[1]; }
      if (r.danger > (near.danger ?? -1)) {
        Object.assign(near, {
          danger: r.danger,
          danger_level: r.danger_level,
          dlabel: r.danger_label,
          danger_label: r.danger_label,
          sev: r.severity,
          needs_repair: r.needs_repair,
          urgent: r.urgent,
          auto_repair: near.auto_repair || autoRepair,
          depth: r.depth
        });
      }
      if (r.width_cm != null) { near.width_cm = Math.max(near.width_cm || 0, r.width_cm); near.width = near.width_cm; }
      if (r.length_cm != null) { near.length_cm = Math.max(near.length_cm || 0, r.length_cm); }
      if (r.depth_cm != null) { near.depth_cm = Math.max(near.depth_cm || 0, r.depth_cm); }
      if (r.size_cm && r.size_cm > (near.size || 0)) near.size = r.size_cm;
      Store.save(near);
      msg = reopen ? 'หลุมที่เคยซ่อมแล้วกลับมาเสียอีก' : `พบหลุมเดิม (เจอ ${near.count} ครั้ง) ${detail}${autoRepair ? ' · ส่งแจ้งซ่อมอัตโนมัติ' : ''}`;
      if (r.danger_level >= 2 || r.needs_repair || reopen) {
        warnPothole(near.id, near.sev, reopen ? 'หลุมที่เคยซ่อมแล้วกลับมาเสียอีก' : `ระวังหลุมอันตราย${r.danger_label}`);
      }
    } else {
      const p = {
        user: me,
        photo: img,
        lat: loc.lat,
        lng: loc.lng,
        sev: r.severity,
        size: r.size_cm,
        width: r.width_cm,
        width_cm: r.width_cm,
        length_cm: r.length_cm,
        depth_cm: r.depth_cm,
        depth: r.depth,
        danger: r.danger,
        danger_level: r.danger_level,
        dlabel: r.danger_label,
        danger_label: r.danger_label,
        needs_repair: r.needs_repair,
        urgent: r.urgent,
        auto_repair: autoRepair,
        bump,
        note: 'โมเดลตรวจพบขณะสแกน' + (bump ? ' (รถสั่นสะเทือน)' : '') + (autoRepair ? ' · ส่งแจ้งซ่อมอัตโนมัติ' : ''),
        status: autoRepair ? STATUS[1] : STATUS[0],
        auto: true,
        count: 1,
        lastSeen: now,
        at: now
      };
      Store.add(p).catch(() => { stopScan(); scanMsg('พื้นที่เก็บข้อมูลเต็ม หยุดสแกน'); });
      lastAuto = { p, t: now }; found++;
      msg = `พบหลุมใหม่ ${detail}${autoRepair ? ' · ส่งแจ้งซ่อมอัตโนมัติ' : (r.needs_repair ? ' · ควรซ่อม' : '')}`;
      if (r.danger_level >= 2 || r.needs_repair) {
        warnPothole(p.id, r.severity, `พบหลุมอันตราย${r.danger_label} ${dimPart}${autoRepair ? 'ส่งแจ้งซ่อมอัตโนมัติแล้ว' : ''}`);
      }
    }
    renderMap();
  } else if (near && nd <= 15 && near.status !== STATUS[2]) {
    near.clear = (near.clear || 0) + 1;
    near.lastVote = now;
    near.status = STATUS[2];
    near.repairedAt = now;
    msg = 'ไม่พบหลุม เปลี่ยนสถานะเป็น "ซ่อมแล้ว" ทันที';
    Store.save(near);
    renderMap();
    if (document.querySelector('.screen.on')?.id === 's-data') renderList();
  }
  scanMsg('กำลังสแกน...', `${msg} · ตรวจ ${frames} ภาพ พบใหม่ ${found} จุด · ${aiInfo}`);
}

/* ---------- นำทาง (OSRM ฟรี ใช้แบบรถยนต์) ---------- */
let routeLayer, destMarker = null, dest = null, voiceOn = true, navWatch = null, navBusy = false;
const nav = { on: false, coords: [], steps: [], man: [], i: 0, said: {}, off: 0, last: 0, warn: '' };
const OSRM = 'https://router.project-osrm.org/route/v1/driving/';
const SKIP = new Set(['depart', 'new name', 'notification', 'exit roundabout', 'exit rotary', 'continue']);
const MOD = { left: 'เลี้ยวซ้าย', 'slight left': 'เบี่ยงซ้าย', 'sharp left': 'เลี้ยวซ้ายหักศอก', right: 'เลี้ยวขวา', 'slight right': 'เบี่ยงขวา', 'sharp right': 'เลี้ยวขวาหักศอก', straight: 'ตรงไป', uturn: 'กลับรถ' };
const fmt = m => m >= 1000 ? (m / 1000).toFixed(1) + ' กม.' : Math.max(10, Math.round(m / 10) * 10) + ' ม.';
const sleep = ms => new Promise(r => setTimeout(r, ms));
function thai(s) {
  const m = s.maneuver, t = m.type, md = m.modifier || '', road = s.name ? ' เข้าถนน ' + s.name : '';
  if (t === 'arrive') return 'ถึงจุดหมาย';
  if (t === 'roundabout' || t === 'rotary') return 'เข้าวงเวียน ออกทางออกที่ ' + (m.exit || 'ถัดไป') + road;
  if (t === 'fork') return (md.includes('left') ? 'ชิดซ้ายที่ทางแยก' : md.includes('right') ? 'ชิดขวาที่ทางแยก' : 'ตรงไปที่ทางแยก') + road;
  if (t === 'merge') return 'รวมเข้าถนน' + (s.name ? ' ' + s.name : '');
  if (t === 'on ramp') return 'ขึ้นทางลาด' + road;
  if (t === 'off ramp') return 'ลงทางลาด' + road;
  return (MOD[md] || 'ตรงไป') + road;
}
function speak(t) {
  const s = window.speechSynthesis; if (!voiceOn || !s) return;
  const u = new SpeechSynthesisUtterance(t); u.lang = 'th-TH'; s.cancel(); s.speak(u);
}
function navMsg(main, sub) {
  $('#navMain').textContent = main; $('#navSub').textContent = sub || ''; $('#navScan').textContent = main; $('#navBar').hidden = false;
}
async function getRoute(a, b) {
  const q = `${a.lng},${a.lat};${b.lng},${b.lat}?steps=true&geometries=geojson&overview=full&generate_hints=false`;
  let avoided = true, j = null;
  try { const r = await fetch(OSRM + q + '&exclude=motorway'); if (r.ok) j = await r.json(); } catch {}
  if (!j || j.code !== 'Ok') {          // เซิร์ฟเวอร์ไม่รองรับการเลี่ยงทางด่วน ลองแบบปกติ (ห่างกัน >1 วินาทีตามกติกาเซิร์ฟเวอร์)
    avoided = false; await sleep(1100);
    const r = await fetch(OSRM + q); if (!r.ok) throw new Error('HTTP ' + r.status);
    j = await r.json();
  }
  if (j.code !== 'Ok') throw new Error(j.code);
  return { route: j.routes[0], avoided };
}
function loadRoute(route) {
  nav.coords = route.geometry.coordinates.map(q => [q[1], q[0]]);
  nav.steps = route.legs.flatMap(l => l.steps);
  nav.man = nav.steps.map((s, k) => ({ s, k })).filter(x => !SKIP.has(x.s.maneuver.type));
  nav.i = 0; nav.said = {}; nav.off = 0;
  routeLayer.clearLayers();
  L.polyline(nav.coords, { color: '#1a73e8', weight: 6, opacity: 0.85 }).addTo(routeLayer);
}
function setDest(lat, lng, label) {
  dest = { lat, lng };
  if (destMarker) destMarker.remove();
  const box = document.createElement('div'), t = document.createElement('div'), b = document.createElement('button');
  t.textContent = label || 'จุดหมายที่เลือก'; b.textContent = 'นำทางไปที่นี่'; b.className = 'go'; b.style.marginTop = '6px';
  b.onclick = () => { destMarker.closePopup(); startNav(lat, lng); };
  box.append(t, b);
  destMarker = L.circleMarker([lat, lng], { radius: 11, color: '#fff', weight: 3, fillColor: '#6a1b9a', fillOpacity: 1 }).addTo(map).bindPopup(box).openPopup();
}
async function startNav(lat, lng) {
  speak('เริ่มนำทาง');                   // ต้องเรียกตอนผู้ใช้กดปุ่ม เพื่อให้ iPhone อนุญาตเสียง
  stopNav(); dest = { lat, lng }; navMsg('กำลังหาตำแหน่งและเส้นทาง...', '');
  let a;
  try {
    a = await new Promise((ok, no) => navigator.geolocation.getCurrentPosition(p => ok({ lat: p.coords.latitude, lng: p.coords.longitude }), no, { enableHighAccuracy: true, timeout: 15000 }));
  } catch { return navMsg('ไม่ได้รับตำแหน่ง GPS', 'อนุญาตการเข้าถึงตำแหน่งแล้วลองใหม่'); }
  try {
    const { route, avoided } = await getRoute(a, dest);
    loadRoute(route); map.fitBounds(L.latLngBounds(nav.coords), { padding: [30, 30] });
    nav.on = true; nav.last = Date.now(); nav.warn = avoided ? '' : ' · เลี่ยงทางด่วนไม่ได้ ตรวจเส้นทางเอง';
    setFollow(true);
    if (!wl) lockScreen();
    navWatch = navigator.geolocation.watchPosition(onFix, () => {}, { enableHighAccuracy: true, maximumAge: 1000 });
    navMsg(thai(nav.man[0].s), `ระยะทางรวม ${fmt(route.distance)}${nav.warn}`);
  } catch (e) { navMsg('หาเส้นทางไม่สำเร็จ', e.message); }
}
function onFix(p) {
  if (!nav.on || p.coords.accuracy > 100) return;
  const c = { lat: p.coords.latitude, lng: p.coords.longitude }, last = nav.man.length - 1;
  showMe(c);
  checkKnown({ lat: c.lat, lng: c.lng, heading: p.coords.heading, speed: p.coords.speed });
  const tg = () => nav.man[nav.i].s.maneuver.location;
  let d = dist(c.lat, c.lng, tg()[1], tg()[0]);
  if (nav.i === last && d < 30) return finishNav();
  while (d < 25 && nav.i < last) { nav.i++; nav.said = {}; d = dist(c.lat, c.lng, tg()[1], tg()[0]); }
  const t = nav.man[nav.i], txt = thai(t.s);
  let rem = d; for (let k = t.k; k < nav.steps.length; k++) rem += nav.steps[k].distance;
  navMsg(`${txt} · ${fmt(d)}`, `เหลืออีก ~${fmt(rem)}${nav.warn}`);
  if (d <= 300 && d > 80 && !nav.said.far) { nav.said.far = 1; speak(`อีก ${Math.round(d / 50) * 50} เมตร ${txt}`); }
  if (d <= 80 && !nav.said.near) { nav.said.near = 1; nav.said.far = 1; speak(txt); }
  let min = 1e9; for (const q of nav.coords) { const x = dist(c.lat, c.lng, q[0], q[1]); if (x < min) min = x; }
  if (min > 60) { if (++nav.off >= 3 && Date.now() - nav.last > 15000) { nav.off = 0; reroute(c); } } else nav.off = 0;
}
async function reroute(c) {
  if (navBusy) return; navBusy = true; speak('กำลังหาเส้นทางใหม่');
  try { const { route } = await getRoute(c, dest); loadRoute(route); nav.last = Date.now(); speak('คำนวณเส้นทางใหม่แล้ว'); }
  catch { navMsg('หาเส้นทางใหม่ไม่สำเร็จ', 'ยังใช้เส้นทางเดิม'); }
  finally { navBusy = false; }
}
function finishNav() {
  stopNav(); speak('ถึงจุดหมายแล้ว'); navMsg('ถึงจุดหมายแล้ว', '');
  setTimeout(() => { if (!nav.on) { $('#navBar').hidden = true; $('#navScan').textContent = ''; } }, 8000);
}
function stopNav() {
  nav.on = false; if (navWatch !== null) navigator.geolocation.clearWatch(navWatch); navWatch = null;
  routeLayer?.clearLayers(); $('#navBar').hidden = true; $('#navScan').textContent = '';
  window.speechSynthesis?.cancel();
  if (!scanOn) { wl?.release?.().catch(() => {}); wl = null; setFollow(false); }
}

/* ---------- ข้อมูล / สถิติ / โปรไฟล์ ---------- */
function renderList() {
  const rows = items().filter(p => filter === 'ทั้งหมด' || p.status === filter);
  $('#list').innerHTML = rows.length ? rows.map(p => `<div class="card">${p.photo ? `<img src="${esc(p.photo)}" alt="รูปหลุม">` : '<div class="ph"></div>'}
    <div><span class="dot" style="background:${SEV[p.sev][1]}"></span>ระดับ${SEV[p.sev][0]}${p.auto ? ' · AI สแกน' : ''}<br>${szTxt(p) ? szTxt(p) + '<br>' : ''}${dgTxt(p) ? dgTxt(p) + (p.auto_repair ? ' · <b style="color:#c2002f">ส่งแจ้งซ่อมอัตโนมัติแล้ว</b>' : (p.needs_repair && p.status !== STATUS[2] ? ' · <b>ควรซ่อม</b>' : '')) + '<br>' : ''}${new Date(p.at).toLocaleString('th-TH')}<br>${esc(p.note || '-')}<br>
    <select data-id="${p.id}" aria-label="สถานะ">${STATUS.map(s => `<option${s === p.status ? ' selected' : ''}>${s}</option>`).join('')}</select></div></div>`).join('')
    : '<p class="empty">ยังไม่มีรายการ</p>';
}
function renderStats() {
  const lim = range === 'all' ? 0 : Date.now() - range * 864e5, rows = items().filter(p => p.at >= lim), n = rows.length;
  const bar = (label, c, col) => `<div class="bar"><b>${label}</b><div style="width:${n ? c / n * 60 : 0}%${col ? ';background:' + col : ''}"></div>${c}</div>`;
  $('#chart').innerHTML = `<div>แจ้งทั้งหมด ${n} รายการ</div>` + Object.entries(SEV).map(([k, v]) => bar(v[0], rows.filter(p => p.sev === k).length, v[1])).join('')
    + '<div>ตามสถานะ</div>' + STATUS.map(s => bar(s, rows.filter(p => p.status === s).length)).join('');
}
function renderProfile() {
  const u = DB.get('users', []).find(x => x.email === me);
  $('#pName').textContent = Store.cloud ? Store.name() : (u?.name || ''); $('#pMail').textContent = me || '';
}

/* ---------- ผูกเหตุการณ์ ---------- */
document.addEventListener('click', e => {
  const g = e.target.closest('[data-go]'); if (g) return go(g.dataset.go);
  const c = e.target.closest('#fChips button'); if (c) { filter = c.textContent; $$('#fChips button').forEach(b => b.classList.toggle('on', b === c)); renderList(); }
  const r = e.target.closest('#rChips button'); if (r) { range = r.dataset.r; $$('#rChips button').forEach(b => b.classList.toggle('on', b === r)); renderStats(); }
  const s = e.target.closest('#sevPick button'); if (s) pickSev(s.dataset.v);
  if (e.target.closest('.recenter')) setFollow(true);
});
$('#list').addEventListener('change', e => {
  const all = items(), p = all.find(x => x.id == e.target.dataset.id);
  if (p) { p.status = e.target.value; p.clear = 0; p.repairedAt = p.status === STATUS[2] ? Date.now() : null; Store.save(p); }
});
$('#tLogin').onclick = () => setMode(false); $('#tReg').onclick = () => setMode(true);
$('#shoot').onclick = shoot; $('#retake').onclick = startCam; $('#goAuth').onclick = auth; $('#file').onchange = onFile; $('#submit').onclick = submit;
$('#sform').onsubmit = e => { e.preventDefault(); search(); };
$('#scanCam').onclick = () => $('#scanCam').classList.toggle('big');
$('#logout').onclick = async () => { stopNav(); await Store.signOut(); me = null; localStorage.removeItem('session'); go('start'); };
$('#navStop').onclick = stopNav;
$('#navVoice').onclick = $('#scanVoice').onclick = () => setVoice(!voiceOn);
$('#scanBtn').onclick = () => scanOn ? stopScan() : startScan();
Store.init(() => { const on = document.querySelector('.screen.on')?.id; if (on === 's-map') renderMap(); else if (on === 's-stats') renderStats(); else if (on === 's-data' && !document.activeElement?.matches('select')) renderList(); })
  .catch(console.warn).finally(() => { if (Store.cloud) me = Store.email(); go(me ? 'map' : 'start'); });