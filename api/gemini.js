module.exports = async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ ok: false, error: 'Method Not Allowed' });
  }

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return res.status(500).json({
      ok: false,
      error: 'ยังไม่ได้ตั้งค่า GEMINI_API_KEY ใน Vercel > Environment Variables'
    });
  }

  // คำนวณวันที่ปัจจุบัน (เวลาประเทศไทย) และวันอาทิตย์รอบประชุมถัดไป
  function getThaiDateContext() {
    const now = new Date();
    const bkkNow = new Date(now.getTime() + 7 * 60 * 60 * 1000);
    const daysTh = ['อาทิตย์', 'จันทร์', 'อังคาร', 'พุธ', 'พฤหัสบดี', 'ศุกร์', 'เสาร์'];
    const monthsTh = ['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.'];

    const fmt = (d) => {
      const y = d.getUTCFullYear();
      const m = String(d.getUTCMonth() + 1).padStart(2, '0');
      const day = String(d.getUTCDate()).padStart(2, '0');
      const thStr = `วัน${daysTh[d.getUTCDay()]}ที่ ${d.getUTCDate()} ${monthsTh[d.getUTCMonth()]} ${y + 543}`;
      return { iso: `${y}-${m}-${day}`, th: thStr };
    };

    const today = fmt(bkkNow);
    const dow = bkkNow.getUTCDay(); // 0=Sun .. 6=Sat
    const daysToSun = (7 - dow) % 7; // จันทร์(+6) .. เสาร์(+1), อาทิตย์(+0)
    const nextSunDate = new Date(bkkNow.getTime() + daysToSun * 86400000);
    const nextSun = fmt(nextSunDate);
    return { today, nextSun };
  }

  try {
    const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
    const mode = body.mode || 'analyze';
    const { today, nextSun } = getThaiDateContext();

    const primaryModel = process.env.GEMINI_MODEL || 'gemini-3.1-flash-lite';
    const fallbackModels = [
      primaryModel,
      'gemini-3.1-flash-lite',
      'gemini-3.5-flash-lite',
      'gemini-3.6-flash',
      'gemini-3.8-flash'
    ].filter((m, idx, arr) => m && arr.indexOf(m) === idx);

    let parts = [];
    let wantJson = false;

    if (mode === 'compare') {
      const openAgenda = Array.isArray(body.openAgenda) ? body.openAgenda : [];
      const openNotes = Array.isArray(body.openNotes) ? body.openNotes : [];
      const meetingDay = body.meetingDay || 'วันอาทิตย์';

      if (openAgenda.length === 0 && openNotes.length === 0) {
        return res.status(200).json({ ok: true, summary: 'ยังไม่มีหัวข้อค้างหรือบันทึกส่วนตัวที่เปิดอยู่ให้เปรียบเทียบครับ' });
      }

      const prompt = [
        `วันที่ปัจจุบัน: ${today.th} (${today.iso}) | รอบประชุมถัดไป: ${nextSun.th} (${nextSun.iso})`,
        'คุณคือผู้ช่วยที่ปรึกษาธุรกิจร้านอาหาร (เครือ Mendori Ramen & Salmon\'s Day)',
        'ใช้วันที่ปัจจุบันเป็นเกณฑ์ในการแยกแยะว่าเหตุการณ์ใดผ่านมาแล้วและเหตุการณ์ใดกำลังจะถึง',
        'เปรียบเทียบข้อมูล 2 ฝั่งต่อไปนี้แยกตามสาขา ให้กระชับ อ่านง่าย พร้อมเข้าประชุม' + meetingDay + ':',
        '1. แต่ละสาขามีประเด็นเร่งด่วน 3–5 ข้ออะไรบ้างที่ต้องคุยก่อน',
        '2. มีเรื่องไหนใน "บันทึกส่วนตัว" ที่ ผจก. สาขา "ไม่ได้พูดถึง" (จุดบอดที่ต้องถามจี้)',
        '',
        'จัดรูปแบบให้อ่านง่ายด้วยหัวข้อ ### ชื่อสาขา, ตัวหนา **ประเด็นสำคัญ**, และรายการขีด -',
        '',
        '--- ฝั่ง A: Agenda จากสาขา ---',
        JSON.stringify(openAgenda),
        '',
        '--- ฝั่ง B: บันทึกส่วนตัวของ Admin ---',
        JSON.stringify(openNotes)
      ].join('\n');

      parts = [{ text: prompt }];
      wantJson = false;
    } else {
      const branch = String(body.branch || '').trim();
      const rawText = String(body.rawText || '').trim();
      const imgs = Array.isArray(body.imagesBase64) ? body.imagesBase64 : [];
      const qaHistory = Array.isArray(body.qaHistory) ? body.qaHistory : [];
      const meetingDay = body.meetingDay || 'วันอาทิตย์';

      if (!rawText && imgs.length === 0) {
        return res.status(400).json({ ok: false, error: 'กรุณาพิมพ์ข้อความหรืออัปโหลดรูปแคปจออย่างน้อย 1 อย่าง' });
      }

      const qaText = qaHistory.length > 0
        ? qaHistory.map((q, idx) => `คำถาม ${idx + 1}: ${q.question}\nคำตอบ ผจก.: ${q.answer}`).join('\n\n')
        : 'ยังไม่มีการถาม-ตอบเพิ่มเติม';

      const systemPrompt = [
        `วันที่ปัจจุบัน: ${today.th} (${today.iso}) | รอบประชุมถัดไป: ${nextSun.th} (${nextSun.iso})`,
        `คุณคือผู้ช่วยจัดการประชุมร้านอาหารสำหรับสาขา "${branch}" (เครือ Mendori Ramen & Salmon's Day)`,
        `อ่านข้อความหรือรูปแคปจอ แล้วสรุปเป็นหัวข้อ Agenda เพื่อใช้ประชุม${meetingDay}`,
        '',
        'กฎสำคัญเรื่องเวลา:',
        `- ใช้วันที่ปัจจุบัน (${today.th}) เป็นเกณฑ์เสมอ หากวันที่ในข้อความอยู่ก่อนวันนี้ให้ถือว่าเป็นเหตุการณ์ที่ผ่านมาแล้ว (อดีต) ห้ามเข้าใจผิดว่าเป็นอนาคต`,
        '',
        'จัดลง 3 หมวดนี้เท่านั้น:',
        '1. "ทำไปแล้ว" — สิ่งที่ดำเนินการเสร็จแล้วหรือผลลัพธ์ที่ได้',
        '2. "ปัญหา/เรื่องค้าง" — ปัญหาหน้างาน ของหมด อุปกรณ์เสีย เรื่องพนักงาน หรือเรื่องที่ยังไม่จบ',
        '3. "ช่วยตัดสินใจ" — เรื่องที่ต้องการความเห็นหรือการอนุมัติ',
        '',
        'กฎสำคัญ:',
        '- ต้องสรุปหัวข้อตั้งต้นใส่ใน items อย่างน้อย 1 ข้อเสมอแม้ข้อมูลยังไม่ครบ (เพื่อให้ ผจก. เห็นหัวข้อทันที)',
        '- priority เป็น "ด่วน" หรือ "ปกติ"',
        '- หากข้อมูลยังไม่ชัด ให้ถามเพิ่มใน follow_up_questions (สูงสุด 2 ข้อสั้น ๆ) ถ้าข้อมูลพอใช้ประชุมแล้วหรือตอบเพิ่มมาแล้วให้เป็น []',
        '',
        'ตอบเป็น JSON เท่านั้น:',
        '{"items":[{"category":"ทำไปแล้ว | ปัญหา/เรื่องค้าง | ช่วยตัดสินใจ","title":"หัวข้อสั้น ๆ","detail":"รายละเอียด","priority":"ด่วน | ปกติ"}],"follow_up_questions":["คำถามสั้น ๆ"],"note_from_ai":"สรุปสั้น ๆ 1 ประโยค"}'
      ].join('\n');

      parts = [
        { text: `${systemPrompt}\n\n--- ข้อความจาก ผจก. ---\n${rawText || '(ส่งเป็นรูปภาพ)'}\n\n--- คำถาม-ตอบเพิ่มเติม ---\n${qaText}` }
      ];

      imgs.slice(0, 5).forEach(img => {
        if (img && img.data && img.mimeType) {
          parts.push({ inlineData: { mimeType: img.mimeType, data: img.data } });
        }
      });
      wantJson = true;
    }

    let outText = '';
    let usedModel = '';
    let lastError = 'ไม่สามารถเชื่อมต่อ Gemini API ได้';

    for (const model of fallbackModels) {
      const started = Date.now();
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
      const thinkingLevel = model.includes('flash-lite') ? 'minimal' : 'low';
      const payload = {
        contents: [{ role: 'user', parts }],
        generationConfig: {
          temperature: 0.2,
          maxOutputTokens: 1024,
          thinkingConfig: { thinkingLevel }
        }
      };
      if (wantJson) payload.generationConfig.responseMimeType = 'application/json';

      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 8500);

      try {
        const gRes = await fetch(url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': apiKey
          },
          body: JSON.stringify(payload),
          signal: controller.signal
        });

        const gText = await gRes.text();
        const ms = Date.now() - started;

        if (gRes.ok) {
          const data = JSON.parse(gText);
          outText = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
          if (outText) {
            usedModel = model;
            console.log(`OK model=${model} ms=${ms}`);
            break;
          }
        } else {
          console.log(`FAIL model=${model} status=${gRes.status} ms=${ms}`);
          try {
            const errJson = JSON.parse(gText);
            lastError = `Gemini API (${model} HTTP ${gRes.status}): ${errJson?.error?.message || gText}`;
          } catch (_) {
            lastError = `Gemini API (${model} HTTP ${gRes.status})`;
          }
          if (gRes.status !== 503 && gRes.status !== 429 && gRes.status !== 400) break;
        }
      } catch (err) {
        const ms = Date.now() - started;
        console.log(`TIMEOUT/ERR model=${model} ms=${ms} err=${err.name}`);
        lastError = err.name === 'AbortError'
          ? `รุ่น ${model} ตอบช้าเกิน 8.5 วินาที`
          : (err.message || String(err));
      } finally {
        clearTimeout(timeoutId);
      }
    }

    if (!outText) {
      return res.status(502).json({ ok: false, error: lastError });
    }

    if (mode === 'compare') {
      return res.status(200).json({ ok: true, summary: outText, model: usedModel });
    }

    let parsed;
    try {
      parsed = JSON.parse(outText);
    } catch (_) {
      parsed = JSON.parse(outText.replace(/```json|```/g, '').trim());
    }

    return res.status(200).json({
      ok: true,
      model: usedModel,
      items: Array.isArray(parsed.items) ? parsed.items : [],
      follow_up_questions: Array.isArray(parsed.follow_up_questions) ? parsed.follow_up_questions : [],
      note_from_ai: parsed.note_from_ai || ''
    });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message || String(err) });
  }
};