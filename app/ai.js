// ai.js — ตรวจจับหลุมในเครื่องด้วย YOLO (ONNX Runtime Web) ภาพไม่ถูกส่งออกนอกเครื่อง
// โมเดล: model/pothole.onnx (YOLOv8 ขนาด 640, 1 คลาส "Potholes")
// ผลลัพธ์: ขนาด (ซม.), ระดับความลึก (ประมาณจากเงา), คะแนนและระดับอันตราย
const MODEL_URL = 'model/pothole.onnx';
const MODEL_SIZE = 640;
const CONF_MIN = 0.25;
const IOU_MAX = 0.45;
const ORT_PATH = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.22.0/dist/';

let aiInfo = '';
let aiEp = '';
let sessP = null;
let cvs = null;

// ค่าติดตั้งกล้องบนรถ ปรับได้ที่ localStorage 'cam' (ความสูงกล้อง ม., มุมก้ม °, มุมมองแนวนอน °)
const camCfg = () => {
  try {
    return { camH: 1.2, tilt: 10, hfov: 65, ...JSON.parse(localStorage.getItem('cam') || '{}') };
  } catch {
    return { camH: 1.2, tilt: 10, hfov: 65 };
  }
};

function loadModel() {
  if (sessP) return sessP;
  if (typeof ort === 'undefined') {
    return Promise.reject(new Error('NO_ORT'));
  }
  ort.env.wasm.wasmPaths = ORT_PATH;
  sessP = (async () => {
    for (const ep of ['webgpu', 'wasm']) {
      try {
        const s = await ort.InferenceSession.create(MODEL_URL, { executionProviders: [ep] });
        aiEp = ep;
        return s;
      } catch (e) {
        console.warn('โหลดโมเดลด้วย', ep, 'ไม่สำเร็จ', e);
      }
    }
    throw new Error('NO_MODEL');
  })();
  sessP.catch(() => { sessP = null; });
  return sessP;
}

const loadImg = (src) => new Promise((ok, no) => {
  const i = new Image();
  i.onload = () => ok(i);
  i.onerror = no;
  i.src = src;
});

// ความสว่างเฉลี่ยในกรอบ (ส่วนกลาง 60%) เทียบกับวงแหวนรอบกรอบ
function depthFromPixels(img, b) {
  const W = img.width;
  const H = img.height;
  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const g = c.getContext('2d', { willReadFrequently: true });
  g.drawImage(img, 0, 0);

  const bw = b.x2 - b.x1;
  const bh = b.y2 - b.y1;
  const cl = (v, m) => Math.max(0, Math.min(m, Math.round(v)));
  const ix1 = cl(b.x1 + bw * 0.2, W);
  const ix2 = cl(b.x2 - bw * 0.2, W);
  const iy1 = cl(b.y1 + bh * 0.2, H);
  const iy2 = cl(b.y2 - bh * 0.2, H);
  const ox1 = cl(b.x1 - bw * 0.4, W);
  const ox2 = cl(b.x2 + bw * 0.4, W);
  const oy1 = cl(b.y1 - bh * 0.4, H);
  const oy2 = cl(b.y2 + bh * 0.4, H);

  if (ix2 - ix1 < 3 || iy2 - iy1 < 3) return Lib.depthLevel(0, 0, 0);

  const d = g.getImageData(ox1, oy1, ox2 - ox1, oy2 - oy1).data;
  const w = ox2 - ox1;
  let si = 0;
  let ni = 0;
  let sq = 0;
  let so = 0;
  let no = 0;

  for (let y = oy1; y < oy2; y++) {
    for (let x = ox1; x < ox2; x++) {
      const k = ((y - oy1) * w + (x - ox1)) * 4;
      const l = 0.299 * d[k] + 0.587 * d[k + 1] + 0.114 * d[k + 2];
      const inBox = x >= b.x1 && x <= b.x2 && y >= b.y1 && y <= b.y2;
      if (x >= ix1 && x < ix2 && y >= iy1 && y < iy2) {
        si += l;
        sq += l * l;
        ni++;
      } else if (!inBox) {
        so += l;
        no++;
      }
    }
  }

  if (!ni || !no) return Lib.depthLevel(0, 0, 0);
  const mi = si / ni;
  const sd = Math.sqrt(Math.max(0, sq / ni - mi * mi));
  return Lib.depthLevel(mi, so / no, sd);
}

// opt.geo = true เมื่อเป็นภาพจากกล้องหน้ารถ (คำนวณขนาดจากเรขาคณิตได้); opt.jolt = 'soft' | 'hard' | null
async function analyzeFrame(dataUrl, opt = {}) {
  const [sess, img] = await Promise.all([loadModel(), loadImg(dataUrl)]);
  const S = MODEL_SIZE;
  const lb = Lib.letterbox(img.width, img.height, S);

  cvs = cvs || Object.assign(document.createElement('canvas'), { width: S, height: S });
  const g = cvs.getContext('2d', { willReadFrequently: true });
  g.fillStyle = 'rgb(114,114,114)';
  g.fillRect(0, 0, S, S);
  g.drawImage(img, lb.dx, lb.dy, lb.nw, lb.nh);

  const d = g.getImageData(0, 0, S, S).data;
  const n = S * S;
  const f = new Float32Array(3 * n);
  for (let i = 0; i < n; i++) {
    f[i] = d[i * 4] / 255;
    f[n + i] = d[i * 4 + 1] / 255;
    f[2 * n + i] = d[i * 4 + 2] / 255;
  }

  const t0 = performance.now();
  const out = await sess.run({ [sess.inputNames[0]]: new ort.Tensor('float32', f, [1, 3, S, S]) });
  const o = out[sess.outputNames[0]];
  const dets = Lib.decode(o.data, o.dims, { lb, W: img.width, H: img.height, conf: CONF_MIN, iouThr: IOU_MAX });
  aiInfo = `${aiEp} ${Math.round(performance.now() - t0)}ms`;

  const b = dets[0];
  if (!b) return { pothole: false, confidence: 0, severity: null, size_cm: null };

  const est = opt.geo ? Lib.estimateSize(b, img.width, img.height, camCfg()) : null;
  const size_cm = est ? Math.round(est.sizeCm) : null;
  const dp = depthFromPixels(img, b);
  const dg = Lib.danger({ sizeCm: size_cm, depth: dp.level, jolt: opt.jolt, count: opt.count });

  // ถ้าไม่มีขนาดจริง (เช่นรูปถ่ายใกล้) ใช้สัดส่วนกรอบต่อภาพเป็นตัวช่วยจัดระดับ
  if (size_cm == null) {
    const ratio = ((b.x2 - b.x1) * (b.y2 - b.y1)) / (img.width * img.height);
    if (ratio >= 0.08 && dg.level < 2) {
      Object.assign(dg, { level: 2, label: Lib.DANGER_TH[2], sev: 'high', needsRepair: true });
    }
  }

  return {
    pothole: true,
    confidence: b.score,
    box: b,
    severity: dg.sev,
    size_cm,
    width_cm: est ? Math.round(est.widthCm) : null,
    dist_m: est ? est.near : null,
    depth: dp.level,
    depth_idx: +dp.index.toFixed(2),
    danger: dg.score,
    danger_level: dg.level,
    danger_label: dg.label,
    needs_repair: dg.needsRepair,
    urgent: dg.urgent
  };
}

async function analyzeSeverity(dataUrl) {
  const j = await analyzeFrame(dataUrl);
  if (!j.pothole) throw new Error('NO_POTHOLE');
  return j;
}

// ใช้เฉพาะผลจากกล้อง (ai.js) เท่านั้น ไม่นำแรงสั่นสะเทือนมาคำนวณหรือเตือน
function createLeadTimeAlertEngine({
  minConf = 0.5,
  needFrames = 2,
  windowMs = 1200,
  cooldownMs = 10000
} = {}) {
  let streak = 0;
  let lastSeenAt = 0;
  let lastAlertAt = 0;

  return function onCameraFrame(det, now = Date.now()) {
    if (!det || !det.pothole || det.confidence < minConf) {
      streak = 0;
      return { warn: false, reason: 'NO_VISION' };
    }

    streak = (now - lastSeenAt <= windowMs) ? streak + 1 : 1;
    lastSeenAt = now;

    const canWarn = streak >= needFrames && (now - lastAlertAt >= cooldownMs);
    if (canWarn) {
      lastAlertAt = now;
      streak = 0;
      return {
        warn: true,
        message: det.severity === 'high' ? 'ระวังหลุมใหญ่ข้างหน้า' : 'ข้างหน้ามีหลุม',
        confidence: det.confidence
      };
    }

    return { warn: false, streak, reason: 'VERIFYING' };
  };
}