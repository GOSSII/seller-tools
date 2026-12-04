// Vercel serverless function — "Connect Amazon" (SP-API Phase 1).
//
// One function for every step, picked by ?a= (keeps the project's function
// count low):
//   GET  ?a=status        → {enabled, connected, seller, connected_at, renew_by}
//   POST ?a=connect       → {url}  Seller Central consent page (paid plan)
//   GET  ?a=callback      ← Amazon redirects here after the seller approves
//   POST ?a=disconnect    → forget the stored token
//   GET  ?a=settlements   → {reports:[{id,start,end}]}   (paid plan)
//   GET  ?a=report&id=…   → the settlement flat file, gzip  (paid plan)
//   GET  ?a=health        → {ok:true}  (/api/health is rewritten to this)
//
// Nothing from a report is stored: it is fetched from Amazon and passed
// straight to the seller's browser, where the tools parse it as before.
// Only the refresh token is kept, AES-256-GCM encrypted (see _lib/spapi.js).
//
// Table: public.amazon_connections (web/db/schema.sql) — RLS on, no
// policies, so only this service-role code can read it.
const { userFromToken, rest, bearer } = require('./_lib/supa');
const sp = require('./_lib/spapi');

const SITE = 'https://sellertoolsindia.com';
const BACK = '/settlement-analyzer';
const COOKIE = 'amz_n';

function cookieOf(req, name) {
  const all = String((req.headers && req.headers.cookie) || '');
  for (const part of all.split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return '';
}
function setNonceCookie(res, value, maxAge) {
  // Lax: sent on the top-level redirect back from Seller Central.
  res.setHeader('Set-Cookie', `${COOKIE}=${encodeURIComponent(value)}; Path=/api/amazon; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Lax`);
}
function back(res, outcome) {
  res.statusCode = 302;
  res.setHeader('Location', SITE + BACK + '?amazon=' + outcome);
  res.end();
}

// A live Starter/Pro row (same rules as /api/entitlement, minus sessions).
async function isPaid(userId) {
  const r = await rest('GET', '/entitlements?select=plan,starts_at,expires_at&user_id=eq.'
    + encodeURIComponent(userId) + '&order=expires_at.desc.nullsfirst&limit=100');
  if (!r.ok) return null; // unknown
  const now = Date.now();
  return (await r.json()).some(x => (x.plan === 'starter' || x.plan === 'pro')
    && (!x.expires_at || new Date(x.expires_at).getTime() > now)
    && (!x.starts_at || new Date(x.starts_at).getTime() <= now));
}
async function connection(userId) {
  const r = await rest('GET', '/amazon_connections?select=selling_partner_id,refresh_token_enc,connected_at&user_id=eq.'
    + encodeURIComponent(userId) + '&limit=1');
  if (!r.ok) { const e = new Error('db'); e.status = 503; throw e; }
  const rows = await r.json();
  return rows && rows[0] || null;
}
const forget = userId => rest('DELETE', '/amazon_connections?user_id=eq.' + encodeURIComponent(userId));
const mask = id => id ? String(id).slice(0, 3) + '…' + String(id).slice(-3) : '';

// Access token for a stored connection; a revoked/expired approval
// (invalid_grant) forgets the row so the page asks to connect again.
async function accessFor(userId) {
  const c = await connection(userId);
  if (!c) { const e = new Error('not_connected'); e.status = 409; throw e; }
  try {
    const t = await sp.accessFromRefresh(sp.decrypt(c.refresh_token_enc));
    rest('PATCH', '/amazon_connections?user_id=eq.' + encodeURIComponent(userId), { last_used_at: new Date().toISOString() }).catch(() => {});
    return t;
  } catch (e) {
    if (e.code === 'invalid_grant' || e.message === 'bad_box') { await forget(userId); const x = new Error('reconnect'); x.status = 409; throw x; }
    throw e;
  }
}

async function callback(req, res) {
  const q = req.query || {};
  if (q.error || !q.spapi_oauth_code) return back(res, 'denied');
  const st = sp.readState(q.state, cookieOf(req, COOKIE));
  setNonceCookie(res, '', 0);
  if (!st) return back(res, 'expired');
  try {
    const tok = await sp.exchangeCode(String(q.spapi_oauth_code));
    if (!tok.refresh_token) return back(res, 'failed');
    const w = await rest('POST', '/amazon_connections?on_conflict=user_id', {
      user_id: st.u,
      selling_partner_id: String(q.selling_partner_id || '').slice(0, 64),
      refresh_token_enc: sp.encrypt(tok.refresh_token),
      connected_at: new Date().toISOString(),
      last_used_at: null
    }, { Prefer: 'resolution=merge-duplicates,return=minimal' });
    return back(res, w.ok ? 'connected' : 'failed');
  } catch (e) {
    return back(res, 'failed');
  }
}

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const a = String((req.query && req.query.a) || '');
  // /api/health is rewritten here (vercel.json) so it does not take a function
  // slot of its own: the free plan allows 12. Same answer as the old file.
  if (a === 'health') return res.status(200).json({ ok: true });
  try {
    if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) return res.status(500).json({ error: 'server_misconfigured' });
    if (!sp.enabled()) {
      if (a === 'callback') return back(res, 'off');
      return res.status(200).json({ enabled: false });
    }
    if (a === 'callback') { if (req.method !== 'GET') return res.status(405).end(); return await callback(req, res); }

    const user = await userFromToken(bearer(req));
    if (!user) return res.status(401).json({ error: 'login' });

    if (a === 'status' && req.method === 'GET') {
      const c = await connection(user.id);
      if (!c) return res.status(200).json({ enabled: true, connected: false });
      const renew = new Date(new Date(c.connected_at).getTime() + 365 * 86400000).toISOString();
      return res.status(200).json({ enabled: true, connected: true, seller: mask(c.selling_partner_id), connected_at: c.connected_at, renew_by: renew });
    }
    if (a === 'disconnect' && req.method === 'POST') {
      const r = await forget(user.id);
      return res.status(r.ok ? 200 : 503).json({ ok: r.ok });
    }

    const paid = await isPaid(user.id);
    if (paid === null) return res.status(503).json({ error: 'unavailable' });
    if (!paid) return res.status(402).json({ error: 'plan' });

    if (a === 'connect' && req.method === 'POST') {
      const { state, nonce } = sp.makeState(user.id);
      setNonceCookie(res, nonce, 900);
      return res.status(200).json({ url: sp.consentUrl(state) });
    }
    if (a === 'settlements' && req.method === 'GET') {
      const reports = await sp.listSettlements(await accessFor(user.id));
      return res.status(200).json({ reports });
    }
    if (a === 'report' && req.method === 'GET') {
      const gz = await sp.settlementGzip(await accessFor(user.id), req.query.id);
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.setHeader('Content-Encoding', 'gzip');
      res.setHeader('Content-Length', String(gz.length));
      res.statusCode = 200;
      return res.end(gz);
    }
    return res.status(400).json({ error: 'bad_action' });
  } catch (e) {
    const s = e.status === 409 || e.status === 400 ? e.status : (e.status === 429 ? 429 : 502);
    return res.status(s).json({ error: e.message === 'reconnect' || e.message === 'not_connected' ? e.message : (s === 429 ? 'busy' : 'amazon') });
  }
};
