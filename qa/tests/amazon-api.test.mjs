// Unit tests for "Connect Amazon" (web/api/amazon.js + web/api/_lib/spapi.js)
// against a fake Amazon (LWA + SP-API + report document) and a fake Supabase.
// No network, no keys. Run: node qa/tests/amazon-api.test.mjs
import { createRequire } from 'node:module';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
const require = createRequire(import.meta.url);

process.env.SUPABASE_URL = 'https://db.test';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'svc';
const KEYS = {
  SPAPI_APP_ID: 'amzn1.sp.solution.test', SPAPI_LWA_CLIENT_ID: 'amzn1.application-oa2-client.test',
  SPAPI_LWA_SECRET: 'shh', SPAPI_TOKEN_KEY: crypto.randomBytes(32).toString('base64'), SPAPI_DRAFT: '1'
};
const sp = require('../../web/api/_lib/spapi.js');
const handler = require('../../web/api/amazon.js');

let pass = 0, fail = 0;
const ok = (c, name) => { if (c) { pass++; console.log('  ok  ', name); } else { fail++; console.log('  FAIL', name); } };

// ---- fakes ------------------------------------------------------------------
const SETTLEMENT = 'settlement-id\tsettlement-start-date\ttotal-amount\n1234\t2026-11-01\t29582.35\n';
const db = { rows: {}, paid: { u1: true, u2: false } };
let calls = [];
let lwaRefreshFails = false;
globalThis.fetch = async (url, init = {}) => {
  url = String(url); calls.push(url);
  const json = (s, j) => ({ ok: s < 300, status: s, json: async () => j, arrayBuffer: async () => new ArrayBuffer(0) });
  if (url === 'https://db.test/auth/v1/user') {
    const t = (init.headers.Authorization || '').slice(7);
    return t === 'jwt-u1' ? json(200, { id: 'u1' }) : t === 'jwt-u2' ? json(200, { id: 'u2' }) : json(401, {});
  }
  if (url.startsWith('https://db.test/rest/v1/entitlements')) {
    const u = /user_id=eq\.(\w+)/.exec(url)[1];
    return json(200, db.paid[u] ? [{ plan: 'pro', expires_at: new Date(Date.now() + 864e5).toISOString() }] : []);
  }
  if (url.startsWith('https://db.test/rest/v1/amazon_connections')) {
    const m = init.method || 'GET';
    if (m === 'POST') { const b = JSON.parse(init.body); db.rows[b.user_id] = b; return json(201, {}); }
    const u = /user_id=eq\.(\w+)/.exec(url)[1];
    if (m === 'DELETE') { delete db.rows[u]; return json(204, {}); }
    if (m === 'PATCH') { if (db.rows[u]) Object.assign(db.rows[u], JSON.parse(init.body)); return json(204, {}); }
    return json(200, db.rows[u] ? [db.rows[u]] : []);
  }
  if (url === 'https://api.amazon.com/auth/o2/token') {
    const p = new URLSearchParams(init.body);
    if (p.get('client_secret') !== 'shh') return json(401, { error: 'invalid_client' });
    if (p.get('grant_type') === 'authorization_code')
      return p.get('code') === 'good-code' ? json(200, { access_token: 'acc', refresh_token: 'Atzr|REFRESH' }) : json(400, { error: 'invalid_grant' });
    if (lwaRefreshFails) return json(400, { error: 'invalid_grant' });
    return p.get('refresh_token') === 'Atzr|REFRESH' ? json(200, { access_token: 'acc2' }) : json(400, { error: 'invalid_grant' });
  }
  if (url.startsWith(sp.ENDPOINT + '/reports/2021-06-30/reports?')) {
    if (init.headers['x-amz-access-token'] !== 'acc2') return json(403, { errors: [{ code: 'Unauthorized' }] });
    const q = new URL(url).searchParams;
    ok(q.get('marketplaceIds') === sp.MARKETPLACE_IN && q.get('reportTypes') === sp.SETTLEMENT_TYPE, 'list asks for India settlement reports');
    return json(200, { reports: [
      { reportDocumentId: 'amzn1.spdoc.1.A', dataStartTime: '2026-10-18T00:00:00Z', dataEndTime: '2026-11-01T00:00:00Z' },
      { reportDocumentId: 'amzn1.spdoc.1.B', dataStartTime: '2026-11-01T00:00:00Z', dataEndTime: '2026-11-15T00:00:00Z' },
      { dataEndTime: '2026-11-20T00:00:00Z' }] });
  }
  if (url.startsWith(sp.ENDPOINT + '/reports/2021-06-30/documents/')) {
    const id = decodeURIComponent(url.split('/').pop());
    return json(200, id.endsWith('A') ? { url: 'https://s3.test/a' , compressionAlgorithm: 'GZIP' } : { url: 'https://s3.test/b' });
  }
  if (url === 'https://s3.test/a') { const b = zlib.gzipSync(Buffer.from(SETTLEMENT)); return { ok: true, status: 200, arrayBuffer: async () => b.buffer.slice(b.byteOffset, b.byteOffset + b.length) }; }
  if (url === 'https://s3.test/b') { const b = Buffer.from(SETTLEMENT); return { ok: true, status: 200, arrayBuffer: async () => b.buffer.slice(b.byteOffset, b.byteOffset + b.length) }; }
  throw new Error('unexpected fetch ' + url);
};

function call({ a, method = 'GET', jwt, query = {}, cookie = '' }) {
  return new Promise(resolve => {
    const res = { statusCode: 200, headers: {}, body: undefined,
      setHeader(k, v) { this.headers[k.toLowerCase()] = v; },
      status(s) { this.statusCode = s; return this; },
      json(j) { this.body = j; resolve(this); return this; },
      end(b) { this.body = b; resolve(this); return this; } };
    const req = { method, query: Object.assign({ a }, query), headers: { cookie } };
    if (jwt) req.headers.authorization = 'Bearer ' + jwt;
    handler(req, res).catch(e => { res.body = { thrown: e.message }; resolve(res); });
  });
}

// ---- 1. feature off without keys ---------------------------------------------
console.log('\nConnect Amazon: server');
ok(!sp.enabled(), 'off with no SP-API keys');
let r = await call({ a: 'status', jwt: 'jwt-u1' });
ok(r.statusCode === 200 && r.body.enabled === false, 'status says enabled:false when off');
r = await call({ a: 'callback' });
ok(r.statusCode === 302 && /amazon=off$/.test(r.headers.location), 'callback while off goes back with amazon=off');
Object.assign(process.env, KEYS);
ok(sp.enabled(), 'on once the four keys are set');

// ---- 2. crypto ---------------------------------------------------------------
const box = sp.encrypt('Atzr|secret');
ok(box.startsWith('v1.') && !box.includes('secret'), 'refresh token is stored encrypted');
ok(sp.decrypt(box) === 'Atzr|secret', 'and decrypts back');
ok(sp.encrypt('x') !== sp.encrypt('x'), 'fresh IV every time');
const parts = box.split('.'); parts[3] = parts[3].slice(0, -2) + (parts[3].endsWith('A') ? 'BB' : 'AA');
let threw = false; try { sp.decrypt(parts.join('.')); } catch (e) { threw = true; }
ok(threw, 'tampered ciphertext is rejected');

// ---- 3. state ----------------------------------------------------------------
const s1 = sp.makeState('u1');
ok(sp.readState(s1.state, s1.nonce)?.u === 'u1', 'state round-trips with the browser nonce');
ok(sp.readState(s1.state, 'other') === null, 'state from another browser is refused');
ok(sp.readState(s1.state, s1.nonce, Date.now() + 16 * 60000) === null, 'state older than 15 min is refused');
const [b1, sig1] = s1.state.split('.');
const forged = Buffer.from(JSON.stringify({ u: 'u2', n: s1.nonce, e: Date.now() + 6e5 })).toString('base64url') + '.' + sig1;
ok(sp.readState(forged, s1.nonce) === null, 'a state for another user with a reused signature is refused');
const cu = new URL(sp.consentUrl(s1.state));
ok(cu.origin === 'https://sellercentral.amazon.in' && cu.searchParams.get('application_id') === KEYS.SPAPI_APP_ID
  && cu.searchParams.get('version') === 'beta' && cu.searchParams.get('state') === s1.state, 'consent URL: amazon.in, app id, beta while draft');

// ---- 4. the flow ---------------------------------------------------------------
r = await call({ a: 'status' });
ok(r.statusCode === 401, 'status needs login');
r = await call({ a: 'status', jwt: 'jwt-u1' });
ok(r.body.enabled && r.body.connected === false, 'not connected at first');
r = await call({ a: 'connect', method: 'POST', jwt: 'jwt-u2' });
ok(r.statusCode === 402, 'connect needs a paid plan');
r = await call({ a: 'connect', method: 'GET', jwt: 'jwt-u1' });
ok(r.statusCode === 400, 'connect must be POST');
r = await call({ a: 'connect', method: 'POST', jwt: 'jwt-u1' });
const cookie = (r.headers['set-cookie'] || '');
ok(r.statusCode === 200 && /^https:\/\/sellercentral\.amazon\.in\//.test(r.body.url), 'connect returns the consent URL');
ok(/HttpOnly/.test(cookie) && /Secure/.test(cookie) && /SameSite=Lax/.test(cookie), 'nonce cookie is HttpOnly, Secure, Lax');
const state = new URL(r.body.url).searchParams.get('state');
const nonceCookie = cookie.split(';')[0];

r = await call({ a: 'callback', query: { state, spapi_oauth_code: 'good-code', selling_partner_id: 'A1SELLER99' } });
ok(/amazon=expired$/.test(r.headers.location) && !db.rows.u1, 'callback without the browser cookie is refused');
r = await call({ a: 'callback', query: { state, spapi_oauth_code: 'bad-code', selling_partner_id: 'A1SELLER99' }, cookie: nonceCookie });
ok(/amazon=failed$/.test(r.headers.location) && !db.rows.u1, 'a bad code stores nothing');
r = await call({ a: 'callback', query: { error: 'access_denied' }, cookie: nonceCookie });
ok(/amazon=denied$/.test(r.headers.location), 'seller saying no goes back with amazon=denied');
r = await call({ a: 'callback', query: { state, spapi_oauth_code: 'good-code', selling_partner_id: 'A1SELLER99' }, cookie: nonceCookie });
ok(r.statusCode === 302 && r.headers.location === 'https://sellertoolsindia.com/settlement-analyzer?amazon=connected', 'callback stores and goes back connected');
ok(db.rows.u1 && db.rows.u1.refresh_token_enc.startsWith('v1.') && !JSON.stringify(db.rows.u1).includes('REFRESH'), 'only the encrypted refresh token reaches the database');
ok(/Max-Age=0/.test(r.headers['set-cookie']), 'nonce cookie is cleared');

r = await call({ a: 'status', jwt: 'jwt-u1' });
ok(r.body.connected && r.body.seller === 'A1S…R99' && r.body.renew_by, 'status: connected, seller id masked, renew date');

r = await call({ a: 'settlements', jwt: 'jwt-u1' });
ok(r.statusCode === 200 && r.body.reports.length === 2 && r.body.reports[0].id === 'amzn1.spdoc.1.B', 'lists settlements, newest first, skips ones without a document');
ok(db.rows.u1.last_used_at, 'last used time is recorded');

for (const id of ['amzn1.spdoc.1.A', 'amzn1.spdoc.1.B']) {
  r = await call({ a: 'report', jwt: 'jwt-u1', query: { id } });
  ok(r.statusCode === 200 && r.headers['content-encoding'] === 'gzip' && zlib.gunzipSync(r.body).toString() === SETTLEMENT,
    'report ' + id.slice(-1) + ' comes back gzip and unchanged');
}
r = await call({ a: 'report', jwt: 'jwt-u1', query: { id: '../../etc' } });
ok(r.statusCode === 400, 'odd report ids are refused');
r = await call({ a: 'report', jwt: 'jwt-u2', query: { id: 'amzn1.spdoc.1.A' } });
ok(r.statusCode === 402, 'reports need a paid plan');

lwaRefreshFails = true;
r = await call({ a: 'settlements', jwt: 'jwt-u1' });
ok(r.statusCode === 409 && r.body.error === 'reconnect' && !db.rows.u1, 'a revoked approval forgets the token and asks to reconnect');
lwaRefreshFails = false;

db.rows.u1 = { user_id: 'u1', selling_partner_id: 'A1', refresh_token_enc: sp.encrypt('Atzr|REFRESH'), connected_at: new Date().toISOString() };
r = await call({ a: 'disconnect', method: 'POST', jwt: 'jwt-u1' });
ok(r.statusCode === 200 && !db.rows.u1, 'disconnect forgets the token');
r = await call({ a: 'settlements', jwt: 'jwt-u1' });
ok(r.statusCode === 409 && r.body.error === 'not_connected', 'not connected → 409');

const amazonCalls = calls.filter(u => u.startsWith(sp.ENDPOINT));
ok(amazonCalls.every(u => u.startsWith('https://sellingpartnerapi-eu.amazon.com/reports/2021-06-30/')), 'only the Reports API is called (finance data only)');

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
