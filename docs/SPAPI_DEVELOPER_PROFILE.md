# SP-API public developer profile: answers to paste

For board task t229, filled in by the owner in the Solution Provider Portal
(sellercentral.amazon.in → Partner Network → Develop Apps). Free-text
answers must be under 500 characters each. If Amazon asks follow-up
questions in the case, reply within 5 days or the case is closed.

Source of the form steps: developer-docs.amazon/sp-api/docs/register-as-a-public-developer
(checked 4 Dec 2026).

## 1. Contact information
- Organization name: Gossi Studio
- Website: https://sellertoolsindia.com  (must be public: it is)
- Country: India
- Primary contact: the owner, with gossiistudio@gmail.com

## 2. Data access
- Choose: **Public Developer** ("I build and offer publicly available applications that are used by other sellers").

## 3. Roles (tick these 7; none of them is restricted)
- **Finance and Accounting**: settlement reports (Phase 1, built)
- **Amazon Fulfillment**: FBA returns, inventory ledger, reimbursements, stranded stock, storage fees
- **Inventory and Order Tracking**: orders and the All Orders report, without buyer name or address (RTO Radar, StockBook sync)
- **Pricing**: exact Amazon fee per ASIN (Product Fees API) and competitor prices, for the free calculators
- **Product Listing**: the seller's own listings (Listing Checker)
- **Brand Analytics**: sales and traffic stats, search terms (only for sellers with Brand Registry)
- **Selling Partner Insights**: account and performance information

Do NOT tick for now: **Tax Remittance** (GST MTR reports) and **Direct-to-Consumer Shipping** (buyer addresses, labels straight from Amazon). Both are restricted and bring a 3-stage review with a security audit. Add them later, once the first approval is in.

Amazon **Ads** data is not in SP-API. It needs a separate sign-up for the Amazon Ads API (advertising.amazon.com). That's a later step.

## 4. Use case (paste, 447 characters)

Seller Tools India (sellertoolsindia.com) gives Indian Amazon sellers reports on their own business. For a seller who connects, we read: settlement and FBA reports (fees, refunds, returns, storage, reimbursements), orders and inventory without buyer details, fee and price estimates, listings, and sales and traffic stats. Reports go straight to the seller's browser and are not stored. We keep only an encrypted token and never request buyer PII.

## 5. Security controls (short answers; each under 500 characters)

The portal's exact questions are not published, so match each question to the nearest answer below.

**Network protection / firewall.** The site and API run on Vercel, which puts its managed edge firewall and DDoS protection in front of every request. Only HTTPS is accepted. The database (Supabase) is reached only from our server functions, using a service key kept in environment variables.

**Access control.** Only the owner has admin access to hosting, the database, source code and the Amazon account. Every admin account uses 2-step verification. Server keys sit in Vercel's encrypted environment variables, never in the code. Database rows are protected by row-level security; the Amazon token table has no browser access at all.

**Encryption in transit.** All traffic uses HTTPS (TLS 1.2+), with HSTS on the site. Calls to Amazon (LWA and SP-API) also go over HTTPS.

**Encryption at rest.** The LWA refresh token is encrypted in our code with AES-256-GCM (a random IV per value) before it is saved. The key is held in Vercel's environment variables, apart from the database. The database itself is also encrypted at rest by Supabase (AES-256).

**Data retention and deletion.** We store only the seller's Selling Partner ID and the encrypted refresh token. Report contents are never stored: they are passed from Amazon straight to the seller's browser. Pressing Disconnect, or deleting the account, deletes the token at once. Tokens Amazon revokes are deleted on the next use.

**PII.** We do not request or store buyer PII, and we ask for no restricted role. The reports we read hold order IDs, SKUs, quantities and amounts, not buyer names or addresses.

**Logging and monitoring.** Vercel keeps request logs for the API functions. Our own code reports errors to an internal log, kept for 30 days. Tokens and report contents are never written to logs.

**Vulnerability management.** Dependencies and the code are kept up to date. Each change goes through a pull request with automated tests before it is deployed. The token code has its own unit tests (tampering, a stolen state, revoked tokens).

**Incident response.** There is a written plan (docs/SPAPI_SECURITY.md). If we find or suspect an incident touching Amazon data, we contain it (rotate keys, revoke tokens), and we email security@amazon.com within 24 hours.

## 6. Policies
Read and accept the Acceptable Use Policy, the Data Protection Policy and the
Solution Provider Agreement. Only the account owner can accept them.

## Before you press Register: check these are true
- [ ] 2-step verification is ON for Vercel, Supabase, GitHub, the Google account gossiistudio@gmail.com and Amazon Seller Central.
- [ ] Only you have access to those accounts.
