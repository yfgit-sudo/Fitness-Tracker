//cloudflare worker: photo -> gemini -> food + kcal
//secrets (set in cloudflare, never in code): GEMINI_API_KEY, APP_CODE
//optional text variables: MODEL (default gemini-flash-latest), THINKING (default low)
//optional KV binding named BACKUP for cloud backup (data arrives already encrypted by the app)

const ORIGIN = 'https://yfgit-sudo.github.io';
const VERSION = 'v14';

const PROMPT = `You estimate meals for a personal fat-loss log.
Look at the whole photo first. Name the complete meal as a person would order it (for example "nasi lemak with fried chicken" or "chicken rice with soup"), not a single item you notice.
Use local dish names when the food looks Asian or regional. Keep the name under 8 words.
Mixed rice plates (Chinese mixed rice, economy rice, cai fan, nasi campur, buffet or bento with several dishes) change every time: name them "Mixed rice: " followed by the 2 or 3 biggest dishes you can see, for example "Mixed rice: egg, cabbage, sweet sour pork".
For mixed plates, estimate each dish and the rice separately, then add them up. These dishes are usually cooked with a lot of oil or sauce, so count it.
Estimate the total calories of everything that will be eaten, including cooking oil, sauces, sides and drinks. Photo-based estimates are usually too low, so do not underestimate.
Pick the closest size: Small (~300 kcal), Medium (~600), Big (~900), Junk (fast food, fried or takeout), Sugary drink.
Set sure to low if the photo is blurry, dark, partly hidden or you are guessing; medium if you know the dish but not the portion; high only if both are clear.
Also estimate grams of protein, carbs and fat for the whole meal. They must roughly add up to the calories (protein and carbs 4 kcal per gram, fat 9).
Estimate sodium in mg for the whole meal, counting soup, sauces, soy sauce, stock and processed items like fish balls or seafood tofu. Hawker and noodle soup dishes are often 1,500 to 3,000 mg.
If the photo is not food, set food to "not food" and kcal, protein, carbs, fat and sodium to 0.`;

const SCHEMA = {
  type: 'OBJECT',
  properties: {
    food: { type: 'STRING' },
    kcal: { type: 'INTEGER' },
    size: { type: 'STRING', enum: ['Small', 'Medium', 'Big', 'Junk', 'Sugary drink'] },
    sure: { type: 'STRING', enum: ['low', 'medium', 'high'] },
    protein: { type: 'INTEGER' },
    carbs: { type: 'INTEGER' },
    fat: { type: 'INTEGER' },
    sodium: { type: 'INTEGER' }
  },
  required: ['food', 'kcal', 'size', 'sure', 'protein', 'carbs', 'fat', 'sodium']
};

//label mode: read a packaged product, exact numbers when the nutrition label is visible
const LABEL_PROMPT = `This is a photo of a packaged food or drink, the front of the pack or its nutrition label.
Read the brand, the product name, the variant or flavour, and the pack size from the packaging.
If a nutrition information table is visible, copy the values for ONE SERVING exactly: energy in kcal, protein g, carbohydrate g, fat g and sodium mg. If it only lists salt, sodium mg = salt g x 400. If it only lists per 100 g, use the serving size printed on the pack, or 100 g if there is none.
Put the serving description in serving, for example "1 sachet (20 g)" or "1 cake (75 g)".
If no nutrition table is visible, estimate typical values per serving for this exact product and set from_label to false.`;
const LABEL_SCHEMA = {
  type: 'OBJECT',
  properties: {
    name: { type: 'STRING' }, brand: { type: 'STRING' }, variant: { type: 'STRING' }, pack: { type: 'STRING' }, serving: { type: 'STRING' },
    kcal: { type: 'INTEGER' }, protein: { type: 'NUMBER' }, carbs: { type: 'NUMBER' }, fat: { type: 'NUMBER' }, sodium: { type: 'INTEGER' },
    from_label: { type: 'BOOLEAN' }
  },
  required: ['name', 'brand', 'variant', 'pack', 'serving', 'kcal', 'protein', 'carbs', 'fat', 'sodium', 'from_label']
};

export default {
  async fetch(req, env) {
    const cors = {
      'Access-Control-Allow-Origin': ORIGIN,
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, X-App-Code',
      'Access-Control-Max-Age': '86400'
    };
    const out = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { ...cors, 'Content-Type': 'application/json' } });

    //browser preflight
    if (req.method === 'OPTIONS') return new Response(null, { headers: cors });
    if (req.method !== 'POST') return out({ error: 'use POST' }, 405);

    //only requests with your app code get through
    if (!env.APP_CODE || req.headers.get('X-App-Code') !== env.APP_CODE) return out({ error: 'wrong app code' }, 401);
    if (!env.GEMINI_API_KEY) return out({ error: 'GEMINI_API_KEY secret is missing in cloudflare' }, 500);

    let body;
    try { body = await req.json(); } catch { return out({ error: 'bad request' }, 400); }
    const model = env.MODEL || 'gemini-flash-latest';
    const where = { colo: req.cf && req.cf.colo, country: req.cf && req.cf.country };

    //cloud backup: store the encrypted blob, keep a daily copy for 60 days
    if (body.backup || body.restore) {
      if (!env.BACKUP) return out({ error: 'no BACKUP KV binding in cloudflare' }, 500);
      if (body.backup) {
        const v = String(body.backup);
        if (v.length > 5000000) return out({ error: 'backup too big' }, 400);
        await env.BACKUP.put('latest', v);
        await env.BACKUP.put('day-' + new Date().toISOString().slice(0, 10), v, { expirationTtl: 60 * 86400 });
        return out({ ok: true, bytes: v.length });
      }
      return out({ data: await env.BACKUP.get('latest') });
    }

    //ping: can the worker reach google and is the key valid, no photo
    if (body.ping) {
      const t0 = Date.now();
      try {
        const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}`, { headers: { 'x-goog-api-key': env.GEMINI_API_KEY }, signal: AbortSignal.timeout(10000) });
        let why = '';
        if (!r.ok) { try { why = (await r.json()).error.message; } catch {} }
        console.log('ping', r.status, Date.now() - t0, 'ms', JSON.stringify(where));
        return out({ pong: true, version: VERSION, model, gemini: r.status, detail: String(why).slice(0, 200), ms: Date.now() - t0, ...where });
      } catch (e) {
        console.log('ping failed', e.name, Date.now() - t0, 'ms');
        return out({ pong: true, version: VERSION, model, gemini: 0, detail: e.name === 'TimeoutError' ? 'google did not answer in 10s' : String(e.message), ms: Date.now() - t0, ...where });
      }
    }

    //read the photo (base64 jpeg)
    const img = String(body.image || '');
    if (!img || img.length > 1500000) return out({ error: 'photo missing or too big' }, 400);
    //optional correction typed by the person, e.g. "yee mee, 3 seafood tofu, 2 eggs"
    const note = String(body.note || '').replace(/\s+/g, ' ').trim().slice(0, 300);
    const prompt = body.label ? LABEL_PROMPT : note ? PROMPT + `\n\nThe person who ate this meal says: "${note.replace(/"/g, "'")}". Trust their description for what is in the meal and how much (names, counts, extra or missing items, drinks). Use the photo only to judge sizes they did not mention. Make the name match their description.` : PROMPT;

    //ask gemini for structured json, low thinking for speed, give up after 28s
    const ask = think => fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
      method: 'POST',
      signal: AbortSignal.timeout(28000),
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': env.GEMINI_API_KEY },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }, { inlineData: { mimeType: 'image/jpeg', data: img } }] }],
        generationConfig: {
          responseMimeType: 'application/json',
          responseSchema: body.label ? LABEL_SCHEMA : SCHEMA,
          ...(think ? { thinkingConfig: { thinkingLevel: env.THINKING || 'low' } } : {})
        }
      })
    });
    const t0 = Date.now();
    let r;
    try {
      r = await ask(true);
      console.log('gemini', r.status, Date.now() - t0, 'ms', img.length, 'chars');
      //model may not accept the thinking setting, retry once without it
      if (r.status === 400) { r = await ask(false); console.log('retry without thinking', r.status, Date.now() - t0, 'ms'); }
    } catch (e) {
      console.log('gemini failed', e.name, Date.now() - t0, 'ms');
      return out({ error: e.name === 'TimeoutError' ? 'gemini took longer than 28s' : 'could not reach gemini', detail: String(e.message).slice(0, 200), ms: Date.now() - t0, model, version: VERSION, ...where }, 504);
    }
    const ms = Date.now() - t0;

    if (!r.ok) {
      let why = '';
      try { why = (await r.json()).error.message; } catch {}
      const msg = r.status === 429 ? 'daily free limit reached' : 'gemini error ' + r.status;
      return out({ error: msg, detail: String(why).slice(0, 200), ms, model, version: VERSION, ...where }, r.status === 429 ? 429 : 502);
    }

    //clean up the answer before sending it back
    let a;
    const g = x => Math.max(0, Math.min(400, Math.round(Number(x) || 0)));
    try { a = JSON.parse((await r.json()).candidates[0].content.parts[0].text); } catch { return out({ error: 'could not read the answer', ms, model }, 502); }
    const mg = x => Math.max(0, Math.min(20000, Math.round(Number(x) || 0)));
    const t = (x, n) => String(x || '').slice(0, n);
    if (body.label) return out({
      name: t(a.name, 60), brand: t(a.brand, 40), variant: t(a.variant, 40), pack: t(a.pack, 30), serving: t(a.serving, 40),
      kcal: Math.max(0, Math.min(3000, Math.round(Number(a.kcal) || 0))),
      protein: g(a.protein), carbs: g(a.carbs), fat: g(a.fat), sodium: mg(a.sodium), from_label: !!a.from_label,
      ms, model, version: VERSION
    });
    return out({
      food: String(a.food || 'meal').slice(0, 60),
      kcal: Math.max(0, Math.min(3000, Math.round(Number(a.kcal) || 0))),
      size: a.size,
      sure: a.sure,
      protein: g(a.protein),
      carbs: g(a.carbs),
      fat: g(a.fat),
      sodium: mg(a.sodium),
      ms,
      model,
      version: VERSION
    });
  }
};
