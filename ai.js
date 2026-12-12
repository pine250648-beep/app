// ตรวจจับหลุมในเครื่องด้วย YOLO (ONNX Runtime Web) ภาพไม่ถูกส่งออกนอกเครื่อง
// โมเดล: model/pothole.onnx (YOLOv8 ขนาด 640, 1 คลาส "Potholes") ตรวจแล้วเข้ากันได้
// ผลลัพธ์: กว้าง × ยาว × ลึก (ซม.), ระดับความลึก, ระดับอันตราย และสถานะส่งแจ้งซ่อมอัตโนมัติ
const MODEL_URL = 'model/pothole.onnx', MODEL_SIZE = 640, CONF_MIN = 0.25, IOU_MAX = 0.45;
const ORT_PATH = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.22.0/dist/';
let aiInfo = '', aiEp = '', sessP = null, cvs = null;

// ค่าติดตั้งกล้องบนรถ ปรับได้ที่ localStorage 'cam' (ความสูงกล้อง ม., มุมก้ม °, มุมมองแนวนอน °)
const camCfg = () => { try { return { camH: 1.2, tilt: 10, hfov: 65, ...JSON.parse(localStorage.getItem('cam') || '{}') }; } catch { return { camH: 1.2, tilt: 10, hfov: 65 }; } };

function loadModel() {
  if (sessP) return sessP;
  ort.env.wasm.wasmPaths = ORT_PATH;
  sessP = (async () => {
    for (const ep of ['webgpu', 'wasm']) {
      try { const s = await ort.InferenceSession.create(MODEL_URL, { executionProviders: [ep] }); aiEp = ep; return s; }
      catch (e) { console.warn('โหลดโมเดลด้วย', ep, 'ไม่สำเร็จ', e); }
    }
    throw new Error('NO_MODEL');
  })();
  sessP.catch(() => { sessP = null; });
  return sessP;
}
const loadImg = src => new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = no; i.src = src; });

// ความสว่างเฉลี่ยในกรอบ (ส่วนกลาง 60%) เทียบกับวงแหวนรอบกรอบ
function depthFromPixels(img, b) {
  const W = img.width, H = img.height, c = document.createElement('canvas'); c.width = W; c.height = H;
  const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(img, 0, 0);
  const bw = b.x2 - b.x1, bh = b.y2 - b.y1, cl = (v, m) => Math.max(0, Math.min(m, Math.round(v)));
  const ix1 = cl(b.x1 + bw * .2, W), ix2 = cl(b.x2 - bw * .2, W), iy1 = cl(b.y1 + bh * .2, H), iy2 = cl(b.y2 - bh * .2, H);
  const ox1 = cl(b.x1 - bw * .4, W), ox2 = cl(b.x2 + bw * .4, W), oy1 = cl(b.y1 - bh * .4, H), oy2 = cl(b.y2 + bh * .4, H);
  if (ix2 - ix1 < 3 || iy2 - iy1 < 3) return Lib.depthLevel(0, 0, 0);
  const d = g.getImageData(ox1, oy1, ox2 - ox1, oy2 - oy1).data, w = ox2 - ox1;
  let si = 0, ni = 0, sq = 0, so = 0, no = 0;
  for (let y = oy1; y < oy2; y++) for (let x = ox1; x < ox2; x++) {
    const k = ((y - oy1) * w + (x - ox1)) * 4, l = .299 * d[k] + .587 * d[k + 1] + .114 * d[k + 2];
    const inBox = x >= b.x1 && x <= b.x2 && y >= b.y1 && y <= b.y2;
    if (x >= ix1 && x < ix2 && y >= iy1 && y < iy2) { si += l; sq += l * l; ni++; }
    else if (!inBox) { so += l; no++; }
  }
  if (!ni || !no) return Lib.depthLevel(0, 0, 0);
  const mi = si / ni, sd = Math.sqrt(Math.max(0, sq / ni - mi * mi));
  return Lib.depthLevel(mi, so / no, sd);
}

// ประมาณ กว้าง × ยาว (ซม.) กรณีถ่ายระยะใกล้ที่ไม่ได้เปิด opt.geo โดยอิงสัดส่วนกรอบหลุมต่อขนาดภาพ
function approxCloseUpSpanCm(b, W, H) {
  const bwFrac = Math.max(0.02, Math.min(1, (b.x2 - b.x1) / Math.max(1, W)));
  const bhFrac = Math.max(0.02, Math.min(1, (b.y2 - b.y1) / Math.max(1, H)));
  return {
    widthCm: Math.round(10 + bwFrac * 60),
    lengthCm: Math.round(10 + bhFrac * 55)
  };
}

// opt.geo = true เมื่อเป็นภาพจากกล้องหน้ารถ (คำนวณขนาดจากเรขาคณิตได้) ; opt.jolt = 'soft' | 'hard' | null
async function analyzeFrame(dataUrl, opt = {}) {
  const [sess, img] = await Promise.all([loadModel(), loadImg(dataUrl)]);
  const S = MODEL_SIZE, lb = Lib.letterbox(img.width, img.height, S);
  cvs = cvs || Object.assign(document.createElement('canvas'), { width: S, height: S });
  const g = cvs.getContext('2d', { willReadFrequently: true });
  g.fillStyle = 'rgb(114,114,114)'; g.fillRect(0, 0, S, S); g.drawImage(img, lb.dx, lb.dy, lb.nw, lb.nh);
  const d = g.getImageData(0, 0, S, S).data, n = S * S, f = new Float32Array(3 * n);
  for (let i = 0; i < n; i++) { f[i] = d[i * 4] / 255; f[n + i] = d[i * 4 + 1] / 255; f[2 * n + i] = d[i * 4 + 2] / 255; }
  const t0 = performance.now();
  const out = await sess.run({ [sess.inputNames[0]]: new ort.Tensor('float32', f, [1, 3, S, S]) });
  const o = out[sess.outputNames[0]];
  const dets = Lib.decode(o.data, o.dims, { lb, W: img.width, H: img.height, conf: CONF_MIN, iouThr: IOU_MAX });
  aiInfo = `${aiEp} ${Math.round(performance.now() - t0)}ms`;
  const b = dets[0];
  if (!b) return { pothole: false, confidence: 0, severity: null, size_cm: null, width_cm: null, length_cm: null, depth_cm: null };

  const est = opt.geo ? Lib.estimateSize(b, img.width, img.height, camCfg()) : null;
  const closeSpan = !est ? approxCloseUpSpanCm(b, img.width, img.height) : { widthCm: null, lengthCm: null };
  const width_cm = est ? Math.round(est.widthCm) : closeSpan.widthCm;
  const length_cm = est && est.lengthCm != null ? Math.round(est.lengthCm) : closeSpan.lengthCm;

  const dp = depthFromPixels(img, b);
  const detailed = Lib.detailedPotholeMetrics({
    width_cm,
    length_cm,
    depthIndex: dp.index,
    jolt: opt.jolt || null,
    count: opt.count || 1
  });

  const size_cm = est ? Math.round(est.sizeCm) : Math.max(width_cm, length_cm);
  const depth_cm = detailed.depthCm;
  const dg = Lib.danger({ sizeCm: size_cm, depth: dp.level, jolt: opt.jolt, count: opt.count });

  // ใช้ระดับความอันตรายจากขนาด กว้าง×ยาว×ลึก (ซม.) + แรงสะเทือนตามเกณฑ์หลัก
  const finalLevel = detailed.level;
  const finalLabel = Lib.DANGER_TH[finalLevel];
  const finalUrgent = finalLevel === 3;
  const finalNeedsRepair = finalLevel >= 2;
  const finalSev = finalLevel >= 2 ? 'high' : (finalLevel === 1 ? 'mid' : 'low');
  const autoDispatchRepair = finalUrgent;

  const summary_text =
    `กว้าง ~${width_cm} ซม. × ยาว ~${length_cm} ซม. × ลึก ~${depth_cm} ซม. | ระดับ: ${finalLabel}` +
    (autoDispatchRepair ? ' (ส่งแจ้งซ่อมอัตโนมัติ)' : '');

  return {
    pothole: true,
    confidence: b.score,
    box: b,
    severity: finalSev,
    size_cm,
    width_cm,
    length_cm,
    depth_cm,
    size_estimated: !est,
    depth_estimated: detailed.isDepthEstimated,
    dist_m: est ? est.near : null,
    depth: dp.level,
    depth_label: Lib.DEPTH_TH[dp.level] || dp.level,
    depth_idx: +dp.index.toFixed(2),
    danger: dg.score,
    danger_level: finalLevel,
    danger_label: finalLabel,
    needs_repair: finalNeedsRepair,
    urgent: finalUrgent,
    auto_repair: autoDispatchRepair,
    recommended_status: autoDispatchRepair ? 'กำลังซ่อม' : 'รอตรวจสอบ',
    summary_text
  };
}

async function analyzeSeverity(dataUrl) {
  const j = await analyzeFrame(dataUrl);
  if (!j.pothole) throw new Error('NO_POTHOLE');
  return j;
}