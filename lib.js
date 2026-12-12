// ฟังก์ชันคำนวณล้วน ๆ (ไม่แตะ DOM) ใช้ทั้งในเบราว์เซอร์และทดสอบด้วย Node
(function (root) {
  const R = 6371000, rad = d => d * Math.PI / 180, deg = r => r * 180 / Math.PI;

  function haversine(a, b) {
    const dφ = rad(b.lat - a.lat), dλ = rad(b.lng - a.lng);
    const h = Math.sin(dφ / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dλ / 2) ** 2;
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
  }
  function bearing(a, b) {
    const φ1 = rad(a.lat), φ2 = rad(b.lat), dλ = rad(b.lng - a.lng);
    const y = Math.sin(dλ) * Math.cos(φ2);
    const x = Math.cos(φ1) * Math.sin(φ2) - Math.sin(φ1) * Math.cos(φ2) * Math.cos(dλ);
    return (deg(Math.atan2(y, x)) + 360) % 360;
  }
  // ผลต่างมุมแบบมีเครื่องหมาย -180..180
  const angDiff = (a, b) => ((a - b + 540) % 360) - 180;
  function project(p, brg, dist) {
    const φ1 = rad(p.lat), λ1 = rad(p.lng), θ = rad(brg), δ = dist / R;
    const φ2 = Math.asin(Math.sin(φ1) * Math.cos(δ) + Math.cos(φ1) * Math.sin(δ) * Math.cos(θ));
    const λ2 = λ1 + Math.atan2(Math.sin(θ) * Math.sin(δ) * Math.cos(φ1), Math.cos(δ) - Math.sin(φ1) * Math.sin(φ2));
    return { lat: deg(φ2), lng: ((deg(λ2) + 540) % 360) - 180 };
  }
  // ระยะจากจุดถึงเส้นทาง (หน่วยเมตร) ใช้ประมาณแบบ equirectangular พอสำหรับระยะสั้น
  function distToPath(p, path) {
    let best = Infinity;
    const kx = Math.cos(rad(p.lat)) * 111320, ky = 110540;
    for (let i = 0; i < path.length - 1; i++) {
      const ax = (path[i].lng - p.lng) * kx, ay = (path[i].lat - p.lat) * ky;
      const bx = (path[i + 1].lng - p.lng) * kx, by = (path[i + 1].lat - p.lat) * ky;
      const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
      const t = l2 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / l2)) : 0;
      best = Math.min(best, Math.hypot(ax + t * dx, ay + t * dy));
    }
    return best;
  }

  // ---------- YOLO ----------
  function letterbox(w, h, S) {
    const r = Math.min(S / w, S / h), nw = Math.round(w * r), nh = Math.round(h * r);
    return { r, nw, nh, dx: Math.floor((S - nw) / 2), dy: Math.floor((S - nh) / 2), S };
  }
  function iou(a, b) {
    const x1 = Math.max(a.x1, b.x1), y1 = Math.max(a.y1, b.y1), x2 = Math.min(a.x2, b.x2), y2 = Math.min(a.y2, b.y2);
    const i = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
    const u = (a.x2 - a.x1) * (a.y2 - a.y1) + (b.x2 - b.x1) * (b.y2 - b.y1) - i;
    return u > 0 ? i / u : 0;
  }
  function nms(dets, thr) {
    const s = [...dets].sort((a, b) => b.score - a.score), out = [];
    for (const d of s) if (out.every(o => iou(o, d) < thr)) out.push(d);
    return out;
  }
  // รองรับเอาต์พุตของ YOLOv8/YOLO11: [1, 4+nc, N] (หรือ [1, N, 4+nc])
  // คืนกล่องในพิกัดของภาพต้นฉบับ (W×H)
  function decode(data, dims, o) {
    const { lb, W, H, conf = 0.45, iouThr = 0.5 } = o;
    let C, N, get;
    if (dims[1] <= dims[2]) { C = dims[1]; N = dims[2]; get = (i, c) => data[c * N + i]; }
    else { N = dims[1]; C = dims[2]; get = (i, c) => data[i * C + c]; }
    const dets = [];
    for (let i = 0; i < N; i++) {
      let score = 0, cls = 0;
      for (let c = 4; c < C; c++) { const v = get(i, c); if (v > score) { score = v; cls = c - 4; } }
      if (score < conf) continue;
      const cx = get(i, 0), cy = get(i, 1), w = get(i, 2), h = get(i, 3);
      const clamp = (v, m) => Math.max(0, Math.min(m, v));
      dets.push({
        x1: clamp((cx - w / 2 - lb.dx) / lb.r, W), y1: clamp((cy - h / 2 - lb.dy) / lb.r, H),
        x2: clamp((cx + w / 2 - lb.dx) / lb.r, W), y2: clamp((cy + h / 2 - lb.dy) / lb.r, H), score, cls
      });
    }
    return nms(dets, iouThr).filter(d => d.x2 - d.x1 > 4 && d.y2 - d.y1 > 4);
  }

  // ---------- ประมาณขนาดหลุมจากกล้องตัวเดียว ----------
  // สมมติพื้นถนนราบ กล้องสูง camH เมตร ก้มลง tilt องศา มุมมองแนวนอน hfov องศา
  // ผลเป็นค่าประมาณ ±30-50% ใช้จัดระดับหยาบ ๆ เท่านั้น
  function estimateSize(box, W, H, cam) {
    const fx = (W / 2) / Math.tan(rad(cam.hfov) / 2);
    const phi = y => rad(cam.tilt) + Math.atan((y - H / 2) / fx); // มุมก้มของรังสีลงพื้น
    const pn = phi(box.y2);
    if (pn < rad(1.5)) return null; // อยู่เหนือเส้นขอบฟ้า/ไกลเกินไป
    const near = cam.camH / Math.tan(pn);
    const pf = phi(box.y1);
    const far = pf > rad(1.5) ? cam.camH / Math.tan(pf) : null;
    const pm = phi((box.y1 + box.y2) / 2);
    const slant = cam.camH / Math.sin(Math.max(pm, rad(1.5)));
    const widthCm = (box.x2 - box.x1) * slant / fx * 100;
    const lengthCm = far ? Math.max(0, far - near) * 100 : null;
    // ความยาวจากมุมก้มไวต่อความคลาดเคลื่อน จึงจำกัดไม่ให้เกิน 1.8 เท่าของความกว้าง
    const sizeCm = Math.max(widthCm, Math.min(lengthCm || 0, widthCm * 1.8));
    return { near, far, widthCm, lengthCm, sizeCm };
  }
  function classify(sizeCm, t) {
    t = t || { med: 20, high: 40 };
    if (sizeCm == null) return { severity: 'low', needsRepair: false };
    const severity = sizeCm >= t.high ? 'high' : sizeCm >= t.med ? 'medium' : 'low';
    return { severity, needsRepair: sizeCm >= t.high };
  }

  // ---------- ความลึก (ประมาณจากเงา) และระดับอันตราย ----------
  // กล้องตัวเดียววัดความลึกจริงไม่ได้ จึงประมาณเป็นระดับจาก "ความมืดและความต่างของขอบ" ภายในกรอบหลุม
  // เทียบกับพื้นถนนรอบ ๆ (หลุมลึกมักมีเงามืดและขอบคมกว่า) ร่วมกับแรงสะเทือนจากเซนเซอร์เมื่อขับผ่าน
  // inside/ring = ความสว่างเฉลี่ย 0-255, edge = ค่าเบี่ยงเบนมาตรฐานของความสว่างภายในกรอบ
  function depthLevel(inside, ring, edge) {
    if (!(ring > 0)) return { index: 0, level: 'shallow' };
    const dark = Math.max(0, Math.min(1, (1 - inside / ring) / 0.5));       // มืดกว่ารอบข้างแค่ไหน
    const tex = Math.max(0, Math.min(1, ((edge || 0) / ring - 0.08) / 0.3)); // ความต่างภายในกรอบ
    const index = 0.7 * dark + 0.3 * tex;
    return { index, level: index >= 0.55 ? 'deep' : index >= 0.25 ? 'medium' : 'shallow' };
  }
  const DEPTH_TH = { shallow: 'ตื้น', medium: 'ปานกลาง', deep: 'ลึก' };
  const DANGER_TH = ['ต่ำ', 'ปานกลาง', 'สูง', 'อันตรายมาก'];

  // คะแนนอันตราย 0-100 จาก ขนาด + ความลึก + แรงสะเทือน + จำนวนครั้งที่มีคนเจอ
  function danger(o) {
    const size = o.sizeCm == null ? 25 : o.sizeCm; // ไม่รู้ขนาดให้ค่ากลาง ๆ
    let s = size >= 60 ? 55 : size >= 40 ? 42 : size >= 20 ? 24 : 10;
    s += { shallow: 0, medium: 15, deep: 30 }[o.depth || 'shallow'];
    if (o.jolt === 'hard') s += 15; else if (o.jolt === 'soft') s += 6;
    s += Math.min(10, ((o.count || 1) - 1) * 3);
    s = Math.min(100, Math.round(s));
    const lv = s >= 75 ? 3 : s >= 50 ? 2 : s >= 25 ? 1 : 0;
    return { score: s, level: lv, label: DANGER_TH[lv], sev: lv >= 2 ? 'high' : lv === 1 ? 'mid' : 'low', needsRepair: lv >= 2, urgent: lv === 3 };
  }

  // ประเมินระดับอันตราย เงื่อนไขการแจ้งเตือน และสถานะการซ่อมตามเกณฑ์ภาพอ้างอิง (ซม.)
  // 0: น้อย (ไม่เตือน), 1: ปานกลาง (ไม่เตือนดัง), 2: อันตราย (เตือน · เร่งซ่อม), 3: อันตรายมาก (เตือนเร่งด่วน · ส่งแจ้งซ่อมอัตโนมัติ)
  function assessPothole({ widthCm = null, lengthCm = null, depthCm = null, depthIndex = 0, jolt = null, count = 1 } = {}) {
    const maxSpanCm = Math.max(widthCm || 0, lengthCm || 0);
    const effDepthCm = depthCm != null
      ? depthCm
      : (1.5 + Math.max(0, Math.min(1, depthIndex || 0)) * 10.5);

    let level = 0;
    if (effDepthCm >= 7.0 || maxSpanCm >= 38 || jolt === 'hard') {
      level = 3;
    } else if (effDepthCm >= 3.5 || maxSpanCm >= 22 || (jolt === 'soft' && (effDepthCm >= 2.5 || maxSpanCm >= 16))) {
      level = 2;
    } else if (effDepthCm >= 2.5 || maxSpanCm >= 16) {
      level = 1;
    } else {
      level = 0;
    }

    if (count >= 4 && level > 0 && level < 3) level += 1;

    return {
      level,
      label: DANGER_TH[level],
      shouldAlert: level >= 2,
      needsRepair: level >= 2,
      urgentRepair: level === 3,
      autoRepair: level === 3
    };
  }

  // รวมข้อมูล กว้าง × ยาว × ลึก (ซม.) ทั้งค่าประมาณและค่าที่วัดจริง + ธงส่งแจ้งซ่อมอัตโนมัติ
  function detailedPotholeMetrics(input = {}) {
    const widthCm = input.actual_width_cm ?? input.actualWidthCm ?? input.width_cm ?? input.widthCm ?? null;
    const lengthCm = input.actual_length_cm ?? input.actualLengthCm ?? input.length_cm ?? input.lengthCm ?? null;

    let depthCm = input.actual_depth_cm ?? input.actualDepthCm ?? input.depth_cm ?? input.depthCm ?? null;
    let isDepthEstimated = false;
    if (depthCm == null) {
      const idx = typeof input.depthIndex === 'number' ? input.depthIndex : (typeof input.depth_index === 'number' ? input.depth_index : 0);
      depthCm = Number((1.5 + Math.max(0, Math.min(1, idx)) * 10.5).toFixed(1));
      isDepthEstimated = true;
    }

    const base = assessPothole({
      widthCm,
      lengthCm,
      depthCm,
      depthIndex: input.depthIndex ?? input.depth_index ?? 0,
      jolt: input.jolt ?? null,
      count: input.count ?? input.reports_count ?? 1
    });

    const isVeryDangerous = base.level === 3 || base.urgentRepair === true;

    return {
      ...base,
      widthCm: widthCm != null ? Number(Number(widthCm).toFixed(1)) : null,
      lengthCm: lengthCm != null ? Number(Number(lengthCm).toFixed(1)) : null,
      depthCm: depthCm != null ? Number(Number(depthCm).toFixed(1)) : null,
      isDepthEstimated,
      isMeasured: (input.actual_width_cm != null || input.actualWidthCm != null || input.actual_length_cm != null || input.actualLengthCm != null || input.actual_depth_cm != null || input.actualDepthCm != null),
      autoRepair: isVeryDangerous,
      recommendedStatus: isVeryDangerous ? 'กำลังซ่อม' : (input.status || 'รอตรวจสอบ')
    };
  }

  const api = {
    depthLevel,
    danger,
    assessPothole,
    detailedPotholeMetrics,
    DEPTH_TH,
    DANGER_TH,
    haversine,
    bearing,
    angDiff,
    project,
    distToPath,
    letterbox,
    iou,
    nms,
    decode,
    estimateSize,
    classify
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.Lib = api;
})(typeof window !== 'undefined' ? window : globalThis);