// ที่เก็บข้อมูลหลุม: ใช้ Supabase (ฐานข้อมูลกลาง ทุกคนเห็นข้อมูลเดียวกัน) ถ้าตั้งค่าไว้
// ถ้ายังไม่ตั้งค่า จะถอยไปเก็บใน localStorage ของเครื่องนี้ (เหมือนเดิม)
const Store = (() => {
  const cloud = !!(window.CFG && CFG.URL && CFG.KEY && !/YOUR-/.test(CFG.URL + CFG.KEY) && window.supabase);
  const sb = cloud ? supabase.createClient(CFG.URL, CFG.KEY, { auth: { persistSession: true, autoRefreshToken: true } }) : null;
  const BUCKET = 'pothole-photos', TABLE = 'potholes_v2';
  const ls = {
    get(k, d) { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch { return false; } }
  };
  let cache = [], user = null, timer = null, onChange = () => { };
  const retry = [];

  const fromRow = r => ({
    id: r.id, user: r.user_email, photo: r.photo_url, lat: r.lat, lng: r.lng, sev: r.sev, note: r.note || '', status: r.status,
    at: Date.parse(r.created_at), size: r.size_cm, width: r.width_cm, depth: r.depth, danger: r.danger, dlabel: r.danger_label,
    needs_repair: r.needs_repair, bump: r.bump, auto: r.auto, clear: r.clear_passes || 0, count: r.detected_count || 1,
    lastSeen: r.last_seen && Date.parse(r.last_seen), lastVote: r.last_vote ? Date.parse(r.last_vote) : 0,
    repairedAt: r.repaired_at && Date.parse(r.repaired_at)
  });
  const iso = t => t ? new Date(t).toISOString() : null;
  const toRow = p => ({
    user_email: p.user || null, lat: p.lat, lng: p.lng, sev: p.sev, note: p.note || '', status: p.status,
    size_cm: p.size ?? null, width_cm: p.width ?? null, depth: p.depth ?? null, danger: p.danger ?? null, danger_label: p.dlabel ?? null,
    needs_repair: !!p.needs_repair, bump: !!p.bump, auto: !!p.auto, clear_passes: p.clear || 0, detected_count: p.count || 1,
    last_seen: iso(p.lastSeen || p.at), last_vote: iso(p.lastVote), repaired_at: iso(p.repairedAt)
  });
  const dataUrlToBlob = u => { const [h, b] = u.split(','), m = /:(.*?);/.exec(h)[1], bin = atob(b), a = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) a[i] = bin.charCodeAt(i); return new Blob([a], { type: m }); };

  async function refresh() {
    if (!cloud) { cache = ls.get('potholes', []); return; }
    const { data, error } = await sb.from(TABLE).select('*').order('created_at', { ascending: false }).limit(3000);
    if (error) { console.warn('โหลดข้อมูลไม่สำเร็จ', error.message); Store.error = error.message; return; }
    Store.error = '';
    const pending = cache.filter(p => p._pending);
    cache = pending.concat(data.map(fromRow));
    onChange();
  }
  async function init(cb) {
    onChange = cb || onChange;
    if (cloud) {
      const { data } = await sb.auth.getSession(); user = data.session?.user || null;
      sb.auth.onAuthStateChange((_e, s) => { user = s?.user || null; });
    }
    await refresh();
    clearInterval(timer); timer = setInterval(() => { flush(); refresh(); }, 45000);
  }
  async function upload(photo) {
    if (!photo || !photo.startsWith('data:')) return photo || null;
    const path = `${new Date().toISOString().slice(0, 10)}/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.jpg`;
    const { error } = await sb.storage.from(BUCKET).upload(path, dataUrlToBlob(photo), { contentType: 'image/jpeg' });
    if (error) throw error;
    return sb.storage.from(BUCKET).getPublicUrl(path).data.publicUrl;
  }
  // เพิ่มหลุมใหม่: แสดงทันที แล้วส่งขึ้นเซิร์ฟเวอร์ ถ้าส่งไม่ได้จะเก็บไว้ลองใหม่เอง
  async function add(p) {
    p.id = p.id || 'tmp-' + Date.now(); p.at = p.at || Date.now(); p.user = p.user || Store.email();
    if (!cloud) { cache.unshift(p); if (!ls.set('potholes', cache)) { cache.shift(); throw new Error('FULL'); } return p; }
    p._pending = true; cache.unshift(p); retry.push(p); return flush().then(() => p);
  }
  async function flush() {
    if (!cloud) return;
    for (const p of [...retry]) {
      try {
        const photo_url = await upload(p.photo);
        const { data, error } = await sb.from(TABLE).insert({ ...toRow(p), photo_url }).select().single();
        if (error) throw error;
        Object.assign(p, fromRow(data)); delete p._pending; retry.splice(retry.indexOf(p), 1);
      } catch (e) { console.warn('ส่งข้อมูลไม่สำเร็จ จะลองใหม่', e.message || e); Store.error = e.message || String(e); }
    }
  }
  async function save(p) {   // แก้ข้อมูลหลุมเดิม
    if (!cloud) return ls.set('potholes', cache);
    if (p._pending) return;
    const { error } = await sb.from(TABLE).update(toRow(p)).eq('id', p.id);
    if (error) { Store.error = error.message; console.warn(error.message); }
  }
  const authErr = e => /Invalid login/i.test(e.message) ? 'อีเมลหรือรหัสผ่านไม่ถูกต้อง' : /already registered/i.test(e.message) ? 'อีเมลนี้สมัครไว้แล้ว'
    : /confirm/i.test(e.message) ? 'ต้องยืนยันอีเมลก่อน (หรือปิด Confirm email ใน Supabase)' : e.message;
  async function signUp(email, pw, name) {
    const { data, error } = await sb.auth.signUp({ email, password: pw, options: { data: { name } } });
    if (error) throw new Error(authErr(error));
    if (!data.session) throw new Error('สมัครแล้ว ตรวจอีเมลเพื่อยืนยัน แล้วค่อยเข้าสู่ระบบ');
    user = data.user;
  }
  async function signIn(email, pw) {
    const { data, error } = await sb.auth.signInWithPassword({ email, password: pw });
    if (error) throw new Error(authErr(error)); user = data.user;
  }
  async function signOut() { if (cloud) await sb.auth.signOut(); user = null; }

  return {
    cloud, init, refresh, add, save, flush, signUp, signIn, signOut, error: '',
    items: () => cache, email: () => user?.email || null, name: () => user?.user_metadata?.name || '',
  };
})();
