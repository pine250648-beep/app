# ตั้งค่าฐานข้อมูลกลาง (Supabase ฟรี)
1. สมัคร supabase.com → New project
2. SQL Editor → วางเนื้อหา `supabase_setup.sql` → Run
3. Authentication → Providers → Email → ปิด "Confirm email" (จะสมัครแล้วใช้ได้ทันที)
4. Project Settings → API → คัดลอก Project URL และ anon public key ใส่ใน `config.js`
5. อัปโหลดทั้งโฟลเดอร์ขึ้น HTTPS (GitHub Pages / Vercel / Netlify) — กล้องและ GPS ใช้ได้เฉพาะ HTTPS

ถ้ายังไม่ใส่ config.js แอปจะเก็บข้อมูลในเครื่องเท่านั้น (คนอื่นไม่เห็น)

# ปรับค่ากล้อง (ทำให้ขนาดแม่นขึ้น)
ในคอนโซล/หน้า debug: localStorage.setItem('cam', JSON.stringify({camH:1.2, tilt:10, hfov:65}))
camH = ความสูงกล้องจากพื้น (ม.), tilt = มุมก้มลง (องศา), hfov = มุมมองแนวนอนของกล้องหลัง (องศา)
