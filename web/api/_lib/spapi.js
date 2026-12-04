// Amazon Selling Partner API (SP-API) helpers for "Connect Amazon".
//
// Phase 1 only reads SETTLEMENT reports (finance data, no buyer names or
// addresses). The seller approves us once in Seller Central (website
// authorization workflow); we keep only their refresh token, encrypted, and
// fetch each report on request, passing it straight to their browser without
// storing it.
//
// Env (server only) — the feature is OFF until all of the first four are set:
//   SPAPI_APP_ID          amzn1.sp.solution.…  (Solution Provider Portal → app)
//   SPAPI_LWA_CLIENT_ID   amzn1.application-oa2-client.…  (LWA credentials)
//   SPAPI_LWA_SECRET      LWA client secret
//   SPAPI_TOKEN_KEY       32 random bytes, base64 (openssl rand -base64 32)
//   SPAPI_DRAFT=1         while the app is a draft (adds version=beta)
//   SPAPI_REDIRECT_URI    default https://sellertoolsindia.com/api/amazon?a=callback
//
// Since Oct 2023 SP-API calls need only the LWA access token in the
// x-amz-access-token header: no AWS IAM user and no SigV4 signing.
const crypto = require('crypto');
const zlib = require('zlib');

const MARKETPLACE_IN = 'A21TJRUUN4KGV';           // amazon.in
const ENDPOINT = 'https://sellingpartnerapi-eu.amazon.com'; // India is served from EU
const CONSENT = 'https://sellercentral.amazon.in/apps/authorize/consent';
const LWA_TOKEN = 'https://api.amazon.com/auth/o2/token';
const SETTLEMENT_TYPE = 'GET_V2_SETTLEMENT_REPORT_DATA_FLAT_FILE_V2';
const UA = 'SellerToolsIndia/1.0 (Language=JavaScript)';
const STATE_TTL_MS = 15 * 60 * 1000;

function cfg() {
  const e = process.env;
  return {
    appId: e.SPAPI_APP_ID || '',
    clientId: e.SPAPI_LWA_CLIENT_ID || '',
    secret: e.SPAPI_LWA_SECRET || '',
    tokenKey: e.SPAPI_TOKEN_KEY || '',
    draft: e.SPAPI_DRAFT === '1',
    redirect: e.SPAPI_REDIRECT_URI || 'https://sellertoolsindia.com/api/amazon?a=callback'
  };
}
function enabled() {
  const c = cfg();
  return !!(c.appId && c.clientId && c.secret && keyBytes());
}

// ---- encryption at rest (AES-256-GCM) --------------------------------------
function keyBytes() {
  const k = Buffer.from(cfg().tokenKey, 'base64');
  return k.length === 32 ? k : null;
}
// "v1.<iv>.<tag>.<ciphertext>" (base64url). A new random IV every time.
function encrypt(plain) {
  const key = keyBytes(); if (!key) throw new Error('no_token_key');
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([c.update(String(plain), 'utf8'), c.final()]);
  return ['v1', iv.toString('base64url'), c.getAuthTag().toString('base64url'), ct.toString('base64url')].join('.');
}
function decrypt(box) {
  const key = keyBytes(); if (!key) throw new Error('no_token_key');
  const [v, iv, tag, ct] = String(box || '').split('.');
  if (v !== 'v1' || !iv || !tag || !ct) throw new Error('bad_box');
  const d = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url'));
  d.setAuthTag(Buffer.from(tag, 'base64url'));
  return Buffer.concat([d.update(Buffer.from(ct, 'base64url')), d.final()]).toString('utf8');
}

// ---- OAuth state: signed, short-lived, tied to one user and one browser -----
// The MAC key is derived from the token key so no extra secret is needed.
function macKey() {
  const key = keyBytes(); if (!key) throw new Error('no_token_key');
  return crypto.createHmac('sha256', key).update('spapi-oauth-state').digest();
}
function makeState(userId, nowMs) {
  const nonce = crypto.randomBytes(16).toString('base64url');
  const body = Buffer.from(JSON.stringify({ u: userId, n: nonce, e: (nowMs || Date.now()) + STATE_TTL_MS })).toString('base64url');
  const sig = crypto.createHmac('sha256', macKey()).update(body).digest('base64url');
  return { state: body + '.' + sig, nonce };
}
// Returns {u, n} or null. `cookieNonce` must match: a link started in one
// browser cannot be finished in another (stops login-CSRF account mix-ups).
function readState(state, cookieNonce, nowMs) {
  const [body, sig] = String(state || '').split('.');
  if (!body || !sig) return null;
  const want = crypto.createHmac('sha256', macKey()).update(body).digest();
  const got = Buffer.from(sig, 'base64url');
  if (got.length !== want.length || !crypto.timingSafeEqual(got, want)) return null;
  let j; try { j = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')); } catch (e) { return null; }
  if (!j || !j.u || !j.n || !(j.e > (nowMs || Date.now()))) return null;
  if (!cookieNonce || cookieNonce !== j.n) return null;
  return { u: j.u, n: j.n };
}

function consentUrl(state) {
  const c = cfg();
  const q = new URLSearchParams({ application_id: c.appId, state, redirect_uri: c.redirect });
  if (c.draft) q.set('version', 'beta');
  return CONSENT + '?' + q.toString();
}

// ---- Login with Amazon tokens ----------------------------------------------
async function lwa(params) {
  const c = cfg();
  const body = new URLSearchParams(Object.assign({ client_id: c.clientId, client_secret: c.secret }, params));
  const r = await fetch(LWA_TOKEN, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' },
    body: body.toString()
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { const e = new Error('lwa_' + (j.error || r.status)); e.status = r.status; e.code = j.error; throw e; }
  return j;
}
const exchangeCode = code => lwa({ grant_type: 'authorization_code', code, redirect_uri: cfg().redirect });
const accessFromRefresh = refresh => lwa({ grant_type: 'refresh_token', refresh_token: refresh }).then(j => j.access_token);

// ---- SP-API calls -----------------------------------------------------------
async function sp(access, path) {
  const r = await fetch(ENDPOINT + path, { headers: { 'x-amz-access-token': access, 'user-agent': UA, accept: 'application/json' } });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) {
    const msg = (j.errors && j.errors[0] && (j.errors[0].code || j.errors[0].message)) || r.status;
    const e = new Error('spapi_' + msg); e.status = r.status; throw e;
  }
  return j;
}

// Settlement reports Amazon generated on its own (about every 2 weeks). The
// Reports API only lists the last 90 days; older ones stay a manual download.
async function listSettlements(access, nowMs) {
  const since = new Date((nowMs || Date.now()) - 89 * 86400000).toISOString();
  let q = '/reports/2021-06-30/reports?' + new URLSearchParams({
    reportTypes: SETTLEMENT_TYPE, processingStatuses: 'DONE', marketplaceIds: MARKETPLACE_IN,
    pageSize: '100', createdSince: since
  }).toString();
  const out = [];
  for (let page = 0; page < 3 && q; page++) {          // at most 3 calls
    const j = await sp(access, q);
    for (const r of j.reports || []) {
      if (!r.reportDocumentId) continue;
      out.push({ id: r.reportDocumentId, start: r.dataStartTime || null, end: r.dataEndTime || null, created: r.createdTime || null });
    }
    q = j.nextToken ? '/reports/2021-06-30/reports?' + new URLSearchParams({ nextToken: j.nextToken }).toString() : '';
  }
  out.sort((a, b) => String(b.end || b.created).localeCompare(String(a.end || a.created)));
  return out;
}

// The document body, gzip-compressed (Amazon's own gzip when it sent one,
// else we compress). The API answers it with Content-Encoding: gzip so even
// a large report stays far under the function's response size limit.
async function settlementGzip(access, docId) {
  if (!/^[A-Za-z0-9._:-]{6,200}$/.test(String(docId || ''))) { const e = new Error('bad_id'); e.status = 400; throw e; }
  const meta = await sp(access, '/reports/2021-06-30/documents/' + encodeURIComponent(docId));
  if (!meta.url) { const e = new Error('no_url'); e.status = 502; throw e; }
  const r = await fetch(meta.url);
  if (!r.ok) { const e = new Error('doc_' + r.status); e.status = 502; throw e; }
  const buf = Buffer.from(await r.arrayBuffer());
  if (String(meta.compressionAlgorithm || '').toUpperCase() === 'GZIP') return buf;
  return zlib.gzipSync(buf);
}

module.exports = {
  MARKETPLACE_IN, ENDPOINT, SETTLEMENT_TYPE, cfg, enabled, encrypt, decrypt,
  makeState, readState, consentUrl, exchangeCode, accessFromRefresh, listSettlements, settlementGzip
};
