# Security and incident plan: Amazon data (SP-API)

Owner: Gossi Studio (Seller Tools India). Applies to the "Connect Amazon"
feature (web/api/amazon.js, web/api/_lib/spapi.js). Written 4 Dec 2026.
Read again every 6 months, and whenever Amazon updates its Data
Protection Policy.

## 1. What Amazon data we hold
| Data | Where | Protection | Kept until |
|---|---|---|---|
| Selling Partner ID | Supabase table `amazon_connections` | RLS on, no policies: only the server can read it | Disconnect or account deletion |
| LWA refresh token | same row, `refresh_token_enc` | AES-256-GCM in our code, random 12-byte IV, auth tag; key `SPAPI_TOKEN_KEY` only in Vercel env | Disconnect, account deletion, or Amazon revoking it |
| LWA access token | server memory, for one request | never saved or logged | about 1 hour (expires) |
| Settlement report contents | passed straight through to the seller's browser | never saved or logged | not kept |

No buyer PII is requested. The profile asks only for unrestricted roles:
Finance and Accounting, Amazon Fulfillment, Inventory and Order Tracking,
Pricing, Product Listing, Brand Analytics and Selling Partner Insights. The
code built so far (Phase 1) calls only the Reports API (getReports,
getReportDocument) for settlement reports. Each later phase adds its calls
here, and keeps the rule: pass data through, store nothing but the token.

## 2. Controls
- **Transport:** HTTPS only, with HSTS (max-age 2 years) on the site. Amazon calls use HTTPS.
- **Edge:** Vercel's managed firewall and DDoS protection sit in front of all routes.
- **Authentication:** every /api/amazon action except `callback` needs a valid Supabase login. Connect and reports also need a live paid plan.
- **OAuth state:** HMAC-SHA256 signed, expires after 15 minutes, and bound to the browser by an HttpOnly, Secure, SameSite=Lax nonce cookie. A link started in one browser cannot be finished in another, so one seller's Amazon cannot be attached to another user's account.
- **Secrets:** `SPAPI_LWA_SECRET` and `SPAPI_TOKEN_KEY` are set only in Vercel → Project → Environment Variables (Production). They are never committed, never sent to the browser, and never logged.
- **Admin accounts:** Vercel, Supabase, GitHub, the Google account gossiistudio@gmail.com and Seller Central use 2-step verification. Only the owner has access.
- **Least privilege:** no restricted roles. Each feature calls only the API paths it needs; Phase 1 calls only the Reports API.
- **Change control:** every change goes through a GitHub pull request with tests (qa/tests/amazon-api.test.mjs covers tampering, a stolen or expired state, revoked tokens, plan checks and path checks).
- **Logging:** Vercel function logs (request path, status, timing). Our error log keeps messages for 30 days. Tokens and report contents are never put in logs or error messages.

## 3. Key rotation
- `SPAPI_TOKEN_KEY` (token encryption): if exposed, set a new value in Vercel and redeploy. Old tokens then fail to decrypt, are deleted on next use, and sellers are asked to connect again.
- `SPAPI_LWA_SECRET`: rotate in the Solution Provider Portal (app → LWA credentials), update in Vercel, redeploy. Amazon also requires a rotation every 180 days.

## 4. Incident response
An incident is any known or suspected unauthorised access to the
`amazon_connections` table, the Vercel environment variables, the LWA
credentials, or any Amazon data in transit.

1. **Contain (first hour):** remove `SPAPI_APP_ID` in Vercel and redeploy. This switches the whole feature off (`enabled()` is false), so no Amazon calls can be made. Rotate the LWA secret and `SPAPI_TOKEN_KEY`. If the database may be exposed, delete all rows: `delete from public.amazon_connections;`.
2. **Tell Amazon within 24 hours of finding it:** email security@amazon.com with what happened, when, what data, how many sellers, and what has been done.
3. **Tell affected sellers** by email: what happened, and that they should remove the app in Seller Central (Apps & Services → Manage Your Apps).
4. **Fix and record:** find the cause, fix it with a reviewed PR, and write a dated note under docs/incidents/.
5. **Turn back on** only when the cause is fixed. Sellers connect again.

## 5. Seller requests
- **Disconnect:** a button on every settlement tool. It deletes the row at once.
- **Delete account:** email gossiistudio@gmail.com. Deleting the auth user cascades to `amazon_connections`.
- **Privacy policy:** sellertoolsindia.com/privacy, section 3, "Connecting your Amazon account".
