//cloudflare worker: photo -> gemini -> food + kcal
//secrets (set in cloudflare, never in code): GEMINI_API_KEY, APP_CODE
//optional text variable: MODEL (default gemini-flash-latest)

const ORIGIN = 'https://yfgit-sudo.github.io';

const PROMPT = `You estimate meals for a personal fat-loss log.
Identify the food in the photo and estimate the total calories of everything visible, including cooking oil, sauces and drinks.
Photo-based estimates are usually too low, so do not underestimate.
Pick the closest size: Small (~300 kcal), Medium (~600), Big (~900), Junk (fast food, fried or takeout), Sugary drink.
If the photo is not food, set food to "not food" and kcal to 0.`;

const SCHEMA = {
  type: 'OBJECT',
  properties: {
    food: { type: 'STRING' },
    kcal: { type: 'INTEGER' },
    size: { type: 'STRING', enum: ['Small', 'Medium', 'Big', 'Junk', 'Sugary drink'] },
    sure: { type: 'STRING', enum: ['low', 'medium', 'high'] }
  },
  required: ['food', 'kcal', 'size', 'sure']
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

    //read the photo (base64 jpeg)
    let body;
    try { body = await req.json(); } catch { return out({ error: 'bad request' }, 400); }
    const img = String(body.image || '');
    if (!img || img.length > 1500000) return out({ error: 'photo missing or too big' }, 400);

    //ask gemini for structured json
    const model = env.MODEL || 'gemini-flash-latest';
    const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': env.GEMINI_API_KEY },
      body: JSON.stringify({
        contents: [{ parts: [{ text: PROMPT }, { inlineData: { mimeType: 'image/jpeg', data: img } }] }],
        generationConfig: { responseMimeType: 'application/json', responseSchema: SCHEMA }
      })
    });
    if (r.status === 429) return out({ error: 'daily free limit reached' }, 429);
    if (!r.ok) return out({ error: 'gemini error ' + r.status }, 502);

    //clean up the answer before sending it back
    let a;
    try { a = JSON.parse((await r.json()).candidates[0].content.parts[0].text); } catch { return out({ error: 'could not read the answer' }, 502); }
    return out({
      food: String(a.food || 'meal').slice(0, 60),
      kcal: Math.max(0, Math.min(3000, Math.round(Number(a.kcal) || 0))),
      size: a.size,
      sure: a.sure
    });
  }
};
