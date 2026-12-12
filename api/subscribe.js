// Vercel serverless function: POST /api/subscribe
// Adds an email address to the Kit (kit.com) mailing list form.
//
// Secrets come ONLY from environment variables set in Vercel:
//   KIT_API_KEY  - Kit v4 API key (sent as X-Kit-Api-Key)
//   KIT_FORM_ID  - numeric Kit form id
// Never hard-code them here or in any other committed file.
//
// Kit v4 flow (developers.kit.com):
//   1. POST /v4/subscribers {email_address}           -> 201 created / 200 already exists
//   2. POST /v4/forms/{form_id}/subscribers/{id} {referrer}
//                                                     -> 201 added / 200 already on form
// Responses to the browser are always generic: {ok:true} or {ok:false}.

const KIT_BASE = 'https://api.kit.com/v4';
const FALLBACK_REFERRER = 'https://satjajurc.com/contact.html';
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function fail(res, status) {
  res.status(status).json({ ok: false });
}

function parseBody(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  if (typeof req.body === 'string') {
    try { return JSON.parse(req.body); } catch (e) { return null; }
  }
  return null;
}

function pickReferrer(req) {
  const ref = req.headers && req.headers.referer;
  if (typeof ref === 'string' && ref.length <= 2048 && /^https?:\/\//i.test(ref)) return ref;
  return FALLBACK_REFERRER;
}

async function kitPost(path, apiKey, payload) {
  const r = await fetch(KIT_BASE + path, {
    method: 'POST',
    headers: {
      'X-Kit-Api-Key': apiKey,
      'Content-Type': 'application/json',
      'Accept': 'application/json'
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(8000)
  });
  let data = null;
  try { data = await r.json(); } catch (e) { /* non-JSON body: ignore */ }
  return { status: r.status, data: data };
}

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');

  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return fail(res, 405);
  }

  const body = parseBody(req);
  if (!body) return fail(res, 400);

  // Honeypot: real visitors never see or fill this field. Pretend success
  // so bots get no signal, but don't contact Kit.
  if (typeof body.website === 'string' && body.website.trim() !== '') {
    return res.status(200).json({ ok: true });
  }

  const email = typeof body.email === 'string' ? body.email.trim() : '';
  if (!email || email.length > 254 || !EMAIL_RE.test(email)) {
    return fail(res, 400);
  }

  const apiKey = process.env.KIT_API_KEY;
  const formId = process.env.KIT_FORM_ID;
  if (!apiKey || !formId || !/^\d+$/.test(formId)) {
    console.error('subscribe: KIT_API_KEY or KIT_FORM_ID missing/invalid in environment');
    return fail(res, 500);
  }

  try {
    // 1. Create (or fetch existing) subscriber.
    const created = await kitPost('/subscribers', apiKey, { email_address: email });
    const subscriberId = created.data && created.data.subscriber && created.data.subscriber.id;
    if ((created.status !== 200 && created.status !== 201) || !subscriberId) {
      console.error('subscribe: create subscriber failed, status ' + created.status);
      return fail(res, 502);
    }

    // 2. Add subscriber to the form.
    const added = await kitPost(
      '/forms/' + formId + '/subscribers/' + encodeURIComponent(subscriberId),
      apiKey,
      { referrer: pickReferrer(req) }
    );
    if (added.status === 200 || added.status === 201) {
      return res.status(200).json({ ok: true });
    }
    if (added.status === 404) {
      // Kit uses 404 for an unknown form id (or subscriber id). Most likely
      // KIT_FORM_ID is the editor-URL id rather than the API form id.
      console.error('subscribe: add to form returned 404 (form or subscriber not found; check KIT_FORM_ID)');
    } else {
      console.error('subscribe: add to form failed, status ' + added.status);
    }
    return fail(res, 502);
  } catch (err) {
    console.error('subscribe: request to Kit failed (' + (err && err.name ? err.name : 'error') + ')');
    return fail(res, 502);
  }
};
