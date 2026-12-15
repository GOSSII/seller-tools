// Vercel serverless function — owner admin panel (Phase 6). One action-based
// endpoint. EVERY action requires a valid JWT whose profile has is_admin=true,
// verified server-side (never trust the client). Data access uses the
// service_role key. Every action is audited into login_events.
//
// Actions (POST { action, ... }):
//   stats                                        → dashboard numbers + signups + visitors
//   list_users { q }                             → users (phone/plan/expiry/devices/last login);
//                                                  q = email fragment or mobile number
//   user_detail { user_id }                      → phone/entitlements/payments/logins/devices
//   grant { user_id, plan, days }                → insert entitlement (source 'admin')
//   invite { email, plan, days }                 → invite by email (or grant if they
//                                                  already have an account) + entitle
//   revoke { user_id }                           → expire active entitlements now
//   reset_devices { user_id }                    → delete devices + clear active session
//   set_device_limit { user_id, limit }          → update profiles.device_limit
//   clear_errors                                 → delete every row in client_errors
//   delete_user { user_id, confirm_email }       → erase the account for good
const { userFromToken, rest, bearer, auth } = require('./_lib/supa');

// Basic shape check — GoTrue does the real validation on invite.
function looksLikeEmail(e) {
  return typeof e === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(e.trim()) && e.length <= 254;
}

// ---- pure, unit-tested helpers --------------------------------------------
function grantDates(days, nowMs) {
  return {
    starts_at: new Date(nowMs).toISOString(),
    expires_at: new Date(nowMs + (days || 0) * 86400000).toISOString()
  };
}
function revenueThisMonthPaise(payments, nowMs) {
  const d = new Date(nowMs);
  const y = d.getUTCFullYear(), m = d.getUTCMonth();
  return (payments || []).filter(p => p.status === 'paid' && p.created_at).reduce((sum, p) => {
    const t = new Date(p.created_at);
    return (t.getUTCFullYear() === y && t.getUTCMonth() === m) ? sum + (p.amount_paise || 0) : sum;
  }, 0);
}
function signupsByDay(profiles, nowMs, nDays) {
  const out = [];
  const start = new Date(nowMs); start.setUTCHours(0, 0, 0, 0);
  const counts = {};
  (profiles || []).forEach(p => { if (p.created_at) counts[p.created_at.slice(0, 10)] = (counts[p.created_at.slice(0, 10)] || 0) + 1; });
  for (let i = nDays - 1; i >= 0; i--) {
    const day = new Date(start.getTime() - i * 86400000).toISOString().slice(0, 10);
    out.push({ d: day, count: counts[day] || 0 });
  }
  return out;
}
// The users search box takes an email fragment or a mobile number. Anything
// that is only digits once spaces, dashes, brackets and a + are dropped could
// be either ("rahul1990@…"), so it matches both — with a leading 91 dropped
// from 12 digits, since profiles store the bare 10. Only digits ever reach
// the or=() list, where a comma or bracket from user input would rewrite it.
function userSearchFilter(q) {
  q = String(q || '').trim();
  if (!q) return '';
  const digits = q.replace(/[\s\-()+]/g, '');
  if (/^\d{3,}$/.test(digits)) {
    const national = digits.length === 12 && digits.startsWith('91') ? digits.slice(2) : digits;
    return '&or=(phone.like.*' + national + '*,email.ilike.*' + digits + '*)';
  }
  return '&email=ilike.' + encodeURIComponent('%' + q + '%');
}
function isActive(ent, nowMs) {
  return (ent.plan === 'starter' || ent.plan === 'pro') && (!ent.expires_at || new Date(ent.expires_at).getTime() > nowMs);
}
function revenueByDay(payments, nowMs, nDays) {
  const out = [];
  const start = new Date(nowMs); start.setUTCHours(0, 0, 0, 0);
  const sums = {};
  (payments || []).forEach(p => {
    if (p.status === 'paid' && p.created_at) {
      const d = p.created_at.slice(0, 10);
      sums[d] = (sums[d] || 0) + (p.amount_paise || 0);
    }
  });
  for (let i = nDays - 1; i >= 0; i--) {
    const day = new Date(start.getTime() - i * 86400000).toISOString().slice(0, 10);
    out.push({ d: day, paise: sums[day] || 0 });
  }
  return out;
}
function revenuePrevMonthPaise(payments, nowMs) {
  const d = new Date(nowMs);
  let y = d.getUTCFullYear(), m = d.getUTCMonth() - 1;
  if (m < 0) { m = 11; y--; }
  return (payments || []).filter(p => p.status === 'paid' && p.created_at).reduce((sum, p) => {
    const t = new Date(p.created_at);
    return (t.getUTCFullYear() === y && t.getUTCMonth() === m) ? sum + (p.amount_paise || 0) : sum;
  }, 0);
}
// visits_daily rows → the panel's visitor numbers. Rows and "today" are IST
// calendar days. today/yesterday are that day's visitors; month and total are
// unique visitors, summed from the first-of-month / first-ever columns (see
// schema.sql) — adding up daily visitors would count a regular once per day.
const IST_OFFSET_MS = 5.5 * 3600000;
function visitorStats(rows, nowMs, nDays) {
  const dayOf = ms => new Date(ms + IST_OFFSET_MS).toISOString().slice(0, 10);
  const today = dayOf(nowMs), yesterday = dayOf(nowMs - 86400000);
  const month = today.slice(0, 7);
  const pm = new Date(month + '-01T00:00:00Z'); pm.setUTCMonth(pm.getUTCMonth() - 1);
  const prevMonth = pm.toISOString().slice(0, 7);
  const by = {};
  let total = 0, monthV = 0, prevMonthV = 0, since = null;
  (rows || []).forEach(r => {
    const d = String(r.day || '').slice(0, 10);
    if (!d) return;
    by[d] = r;
    total += r.first_ever || 0;
    if (!since || d < since) since = d;
    if (d.slice(0, 7) === month) monthV += r.month_new || 0;
    else if (d.slice(0, 7) === prevMonth) prevMonthV += r.month_new || 0;
  });
  const days = [];
  for (let i = (nDays || 30) - 1; i >= 0; i--) {
    const d = dayOf(nowMs - i * 86400000);
    days.push({ d, count: by[d] ? (by[d].visitors || 0) : 0 });
  }
  const t = by[today] || {}, y = by[yesterday] || {};
  return {
    today: t.visitors || 0, today_new: t.first_ever || 0, today_sessions: t.sessions || 0,
    yesterday: y.visitors || 0, month: monthV, prev_month: prevMonthV, prev_month_key: prevMonth,
    total, since, days
  };
}

// cropper_daily rows → Label Cropper usage for the panel (IST days, like
// visitorStats). sellers = unique browsers that cropped (first_ever summed).
function cropperStats(rows, nowMs, nDays) {
  const dayOf = ms => new Date(ms + IST_OFFSET_MS).toISOString().slice(0, 10);
  const today = dayOf(nowMs), month = today.slice(0, 7);
  const by = {};
  const t = { sellers: 0, month: 0, pdfs: 0, labels: 0, amazon: 0, flipkart: 0, meesho: 0, other: 0 };
  let since = null;
  (rows || []).forEach(r => {
    const d = String(r.day || '').slice(0, 10);
    if (!d) return;
    by[d] = r;
    if (!since || d < since) since = d;
    t.sellers += r.first_ever || 0;
    if (d.slice(0, 7) === month) t.month += r.month_new || 0;
    ['pdfs', 'labels', 'amazon', 'flipkart', 'meesho', 'other'].forEach(k => { t[k] += Number(r[k]) || 0; });
  });
  const days = [];
  for (let i = (nDays || 30) - 1; i >= 0; i--) {
    const d = dayOf(nowMs - i * 86400000);
    days.push({ d, count: by[d] ? (by[d].sellers || 0) : 0 });
  }
  const td = by[today] || {};
  return Object.assign(t, { today: td.sellers || 0, today_new: td.first_ever || 0, today_pdfs: td.pdfs || 0,
    today_labels: Number(td.labels) || 0, since, days });
}

// Subscription statuses that mean "will charge again on its own".
const SUB_RENEWING = ['authenticated', 'active', 'pending'];
function subStatusOf(subs, userId) {
  // Most meaningful live status for a user, or null.
  const mine = (subs || []).filter(s => s.user_id === userId);
  const pick = order => order.map(st => mine.find(s => s.status === st)).find(Boolean);
  const s = pick(['active', 'authenticated', 'pending', 'cancel_requested', 'halted', 'paused']);
  return s ? s.status : null;
}

// Audit IP. Take Vercel's own header first, and otherwise the LAST X-Forwarded-For
// hop: the first entry is whatever the caller sent, so trusting it lets anyone
// attribute their actions to an IP of their choosing.
function clientIp(req) {
  const v = (req.headers['x-vercel-forwarded-for'] || '').toString();
  if (v) return v.split(',').pop().trim();
  const xf = (req.headers['x-forwarded-for'] || '').toString();
  return xf ? xf.split(',').pop().trim() : ((req.headers['x-real-ip'] || '').toString() || null);
}
async function jsonOf(r) { try { return await r.json(); } catch (e) { return null; } }

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  try {
    if (req.method !== 'POST') return res.status(405).json({ error: 'method_not_allowed' });
    if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
      return res.status(500).json({ error: 'server_misconfigured' });
    }
    const token = bearer(req);
    if (!token) return res.status(401).json({ error: 'auth_required' });
    const user = await userFromToken(token);
    if (!user) return res.status(401).json({ error: 'auth_required' });

    // Admin check — server-authoritative.
    const pr = await rest('GET', '/profiles?select=is_admin&id=eq.' + encodeURIComponent(user.id) + '&limit=1');
    const prof = pr.ok ? ((await pr.json())[0] || {}) : {};
    if (!prof.is_admin) return res.status(403).json({ error: 'forbidden' });

    const body = (typeof req.body === 'string' ? (() => { try { return JSON.parse(req.body); } catch (e) { return {}; } })() : (req.body || {}));
    const action = body.action;
    const now = Date.now();
    const audit = (a) => rest('POST', '/login_events', {
      user_id: user.id, ip: clientIp(req), user_agent: (req.headers['user-agent'] || ''),
      device_hash: 'admin-action:' + a, kicked_previous: false
    }).catch(() => {});

    if (action === 'stats') {
      const [pRes, eRes, payRes, prRes, ceRes, subRes, visRes, crRes, ctrRes] = await Promise.all([
        rest('GET', '/profiles?select=id,created_at&order=created_at.desc&limit=2000'),
        rest('GET', '/entitlements?select=user_id,plan,expires_at&limit=5000'),
        rest('GET', '/payments?select=user_id,plan,period,amount_paise,status,created_at&status=eq.paid&order=created_at.desc&limit=5000'),
        rest('GET', '/presence?select=user_id,route,started_at,last_seen_at&order=last_seen_at.desc&limit=2000'),
        // client_errors may not exist until schema.sql is re-run — degrade, don't 500
        rest('GET', '/client_errors?select=at,route,message,source,line&order=at.desc&limit=50').catch(() => null),
        rest('GET', '/subscriptions?select=user_id,status&limit=5000').catch(() => null),
        // visits_daily too — missing until schema.sql is re-run
        rest('GET', '/visits_daily?select=day,visitors,month_new,first_ever,sessions&order=day.desc&limit=1000').catch(() => null),
        // cropper_daily — missing until schema.sql is re-run
        rest('GET', '/cropper_daily?select=*&order=day.desc&limit=1000').catch(() => null),
        rest('GET', '/counters?select=value&key=eq.label_cropper&limit=1').catch(() => null)
      ]);
      const profiles = (await jsonOf(pRes)) || [], ents = (await jsonOf(eRes)) || [], pays = (await jsonOf(payRes)) || [];
      const presence = (await jsonOf(prRes)) || [];
      const subs = (subRes && subRes.ok ? (await jsonOf(subRes)) : null) || [];
      const paidUsers = new Set(ents.filter(e => isActive(e, now)).map(e => e.user_id));

      // Live plan per paid user (highest live plan wins: pro > starter).
      const livePlan = {};
      ents.forEach(e => {
        if (!isActive(e, now)) return;
        const cur = livePlan[e.user_id];
        if (!cur || (e.plan === 'pro' && cur.plan !== 'pro')) livePlan[e.user_id] = e;
      });
      const planCounts = { free: Math.max(0, profiles.length - paidUsers.size), starter: 0, pro: 0 };
      Object.values(livePlan).forEach(e => { if (planCounts[e.plan] != null) planCounts[e.plan]++; });

      // Auto-renewal buckets.
      const renewing = new Set(subs.filter(s => SUB_RENEWING.includes(s.status)).map(s => s.user_id));
      const subCounts = {
        active: subs.filter(s => ['authenticated', 'active', 'pending'].includes(s.status)).length,
        paused: subs.filter(s => ['halted', 'paused'].includes(s.status)).length,
        ending: subs.filter(s => s.status === 'cancel_requested').length
      };

      // Follow-up lists need last logins + emails for the (few) paid users.
      const paidIds = [...paidUsers].slice(0, 100);
      let paidLogins = [], paidEmails = {};
      if (paidIds.length) {
        const inList = '(' + paidIds.map(encodeURIComponent).join(',') + ')';
        const [lg, em] = await Promise.all([
          rest('GET', '/login_events?select=user_id,at&user_id=in.' + inList + '&device_hash=not.like.admin-action:*&order=at.desc&limit=2000'),
          rest('GET', '/profiles?select=id,email&id=in.' + inList)
        ]);
        paidLogins = (await jsonOf(lg)) || [];
        ((await jsonOf(em)) || []).forEach(p => { paidEmails[p.id] = p.email; });
      }
      const lastLoginAt = {};
      paidLogins.forEach(l => { if (!lastLoginAt[l.user_id]) lastLoginAt[l.user_id] = l.at; });

      // Expiring within 7 days and won't renew on their own.
      const expiringSoon = Object.values(livePlan).filter(e => {
        if (!e.expires_at || renewing.has(e.user_id)) return false;
        const left = new Date(e.expires_at).getTime() - now;
        return left > 0 && left < 7 * 86400000;
      }).map(e => ({
        user_id: e.user_id, email: paidEmails[e.user_id] || null, plan: e.plan, expires_at: e.expires_at,
        days_left: Math.ceil((new Date(e.expires_at).getTime() - now) / 86400000),
        sub_status: subStatusOf(subs, e.user_id)
      })).sort((a, b) => a.days_left - b.days_left).slice(0, 10);

      // Paying users who stopped logging in (14+ days quiet).
      const quietPaid = paidIds.filter(id => {
        const at = lastLoginAt[id];
        return !at || (now - new Date(at).getTime() > 14 * 86400000);
      }).map(id => ({
        user_id: id, email: paidEmails[id] || null, plan: livePlan[id] ? livePlan[id].plan : null,
        expires_at: livePlan[id] ? livePlan[id].expires_at : null,
        days_quiet: lastLoginAt[id] ? Math.floor((now - new Date(lastLoginAt[id]).getTime()) / 86400000) : null
      })).sort((a, b) => (b.days_quiet || 999) - (a.days_quiet || 999)).slice(0, 10);

      // Recent payments with emails.
      const recentPays = pays.slice(0, 8);
      const payIds = [...new Set(recentPays.map(p => p.user_id).filter(Boolean))].filter(id => !(id in paidEmails));
      if (payIds.length) {
        const em2 = await jsonOf(await rest('GET', '/profiles?select=id,email&id=in.(' + payIds.map(encodeURIComponent).join(',') + ')'));
        (em2 || []).forEach(p => { paidEmails[p.id] = p.email; });
      }

      // Presence: online = heartbeat in the last 2 minutes (client pings each
      // minute). Session length = last_seen - started, per tab-session.
      const nowMs = now; // `now` is already an epoch-ms number (Date.now())
      const durMin = r => Math.max(0, (new Date(r.last_seen_at) - new Date(r.started_at)) / 60000);
      const online = presence.filter(r => nowMs - new Date(r.last_seen_at).getTime() < 2 * 60000);
      const day = presence.filter(r => nowMs - new Date(r.started_at).getTime() < 24 * 3600000);
      const avgSessionMin = day.length ? day.reduce((s, r) => s + durMin(r), 0) / day.length : 0;

      // Resolve emails for logged-in online visitors.
      const ids = [...new Set(online.map(r => r.user_id).filter(Boolean))].slice(0, 50);
      let emails = {};
      if (ids.length) {
        const inList = '(' + ids.map(encodeURIComponent).join(',') + ')';
        const em = await jsonOf(await rest('GET', '/profiles?select=id,email&id=in.' + inList));
        (em || []).forEach(p => { emails[p.id] = p.email; });
      }
      const onlineList = online.slice(0, 50).map(r => ({
        email: r.user_id ? (emails[r.user_id] || null) : null,
        route: r.route || '', mins: Math.round(durMin(r) * 10) / 10
      }));

      // Production JS errors (Phase 8). errors_available:false = table missing,
      // which the panel renders as "re-run schema.sql", not as zero errors.
      let errorsAvailable = false, recentErrors = [], errors24h = 0;
      if (ceRes && ceRes.ok) {
        errorsAvailable = true;
        recentErrors = (await jsonOf(ceRes)) || [];
        errors24h = recentErrors.filter(e => now - new Date(e.at).getTime() < 24 * 3600000).length;
        recentErrors = recentErrors.slice(0, 15);
      }

      // Visitors. One row per day, so the first page covers ~2.7 years; the
      // all-time total needs every row, which PostgREST hands out 1000 at a time.
      let visitsAvailable = false, visitors = null;
      if (visRes && visRes.ok) {
        visitsAvailable = true;
        let visRows = (await jsonOf(visRes)) || [];
        for (let page = 1, last = visRows.length; last === 1000 && page < 20; page++) {
          const more = await rest('GET', '/visits_daily?select=day,visitors,month_new,first_ever,sessions&order=day.desc&limit=1000&offset=' + (page * 1000));
          const got = more.ok ? ((await jsonOf(more)) || []) : [];
          visRows = visRows.concat(got); last = got.length;
        }
        visitors = visitorStats(visRows, now, 30);
      }

      // Label Cropper usage (one row per day, ~2.7 years per page).
      let cropper = null;
      if (crRes && crRes.ok) cropper = cropperStats((await jsonOf(crRes)) || [], now, 30);
      const ctr = ctrRes && ctrRes.ok ? ((await jsonOf(ctrRes)) || [])[0] : null;
      const labelCounter = ctr ? Number(ctr.value) || 0 : null;

      // Top routes in the last 24h (by session count).
      const routeCounts = {};
      day.forEach(r => { const rt = r.route || '—'; routeCounts[rt] = (routeCounts[rt] || 0) + 1; });
      const topRoutes = Object.entries(routeCounts).sort((a, b) => b[1] - a[1]).slice(0, 5)
        .map(([route, count]) => ({ route, count }));

      await audit('stats');
      return res.status(200).json({
        users_total: profiles.length,
        paid_count: paidUsers.size,
        revenue_month_paise: revenueThisMonthPaise(pays, now),
        revenue_prev_month_paise: revenuePrevMonthPaise(pays, now),
        revenue_total_paise: pays.reduce((s, p) => s + (p.amount_paise || 0), 0),
        payments_total: pays.length,
        revenue_days: revenueByDay(pays, now, 30),
        plan_counts: planCounts,
        sub_counts: subCounts,
        expiring_soon: expiringSoon,
        quiet_paid: quietPaid,
        recent_payments: recentPays.map(p => ({
          created_at: p.created_at, plan: p.plan, period: p.period,
          amount_paise: p.amount_paise, email: paidEmails[p.user_id] || null
        })),
        top_routes: topRoutes,
        signups: signupsByDay(profiles, now, 30),
        online_now: online.length,
        sessions_24h: day.length,
        avg_session_min: Math.round(avgSessionMin * 10) / 10,
        online_list: onlineList,
        visits_available: visitsAvailable,
        visitors,
        cropper_available: !!cropper,
        cropper,
        label_counter: labelCounter,
        errors_available: errorsAvailable,
        errors_24h: errors24h,
        recent_errors: recentErrors
      });
    }

    if (action === 'list_users') {
      const q = String(body.q || '').trim();
      const pRes = await rest('GET', '/profiles?select=id,email,name,phone,is_admin,device_limit,created_at&order=created_at.desc&limit=50' + userSearchFilter(q));
      const profiles = (await jsonOf(pRes)) || [];
      const ids = profiles.map(p => p.id);
      let ents = [], devs = [], logins = [], subs = [], pays = [];
      if (ids.length) {
        const inList = '(' + ids.map(encodeURIComponent).join(',') + ')';
        const [e, d, l, s, pay] = await Promise.all([
          rest('GET', '/entitlements?select=user_id,plan,source,expires_at,created_at&user_id=in.' + inList + '&order=created_at.desc&limit=1000'),
          rest('GET', '/devices?select=user_id&user_id=in.' + inList + '&limit=2000'),
          rest('GET', '/login_events?select=user_id,at&user_id=in.' + inList + '&device_hash=not.like.admin-action:*&order=at.desc&limit=2000'),
          rest('GET', '/subscriptions?select=user_id,status&user_id=in.' + inList + '&limit=1000').catch(() => null),
          rest('GET', '/payments?select=user_id,amount_paise&status=eq.paid&user_id=in.' + inList + '&limit=2000')
        ]);
        ents = (await jsonOf(e)) || []; devs = (await jsonOf(d)) || []; logins = (await jsonOf(l)) || [];
        subs = (s && s.ok ? (await jsonOf(s)) : null) || []; pays = (await jsonOf(pay)) || [];
      }
      await audit('list_users' + (q ? ':q=' + q.slice(0, 40) : ''));
      const rows = profiles.map(p => {
        const myEnt = ents.filter(x => x.user_id === p.id);
        const actives = myEnt.filter(x => isActive(x, now));
        const live = actives.find(x => x.plan === 'pro') || actives[0];
        const lastLogin = logins.filter(x => x.user_id === p.id)[0];
        return {
          id: p.id, email: p.email, name: p.name, phone: p.phone || null, is_admin: p.is_admin, device_limit: p.device_limit,
          plan: live ? live.plan : 'free', expires_at: live ? live.expires_at : null,
          devices: devs.filter(x => x.user_id === p.id).length,
          last_login: lastLogin ? lastLogin.at : null,
          sub_status: subStatusOf(subs, p.id),
          paid_paise: pays.filter(x => x.user_id === p.id).reduce((sum, x) => sum + (x.amount_paise || 0), 0),
          // Comped: the live plan came from an admin grant/invite, not a payment.
          comped: !!(live && live.source === 'admin')
        };
      });
      return res.status(200).json({ users: rows });
    }

    if (action === 'user_detail') {
      const uid = String(body.user_id || '');
      if (!uid) return res.status(400).json({ error: 'user_id_required' });
      const enc = encodeURIComponent(uid);
      const [e, pay, l, d, p] = await Promise.all([
        rest('GET', '/entitlements?select=plan,source,starts_at,expires_at,created_at,payment_id&user_id=eq.' + enc + '&order=created_at.desc&limit=50'),
        rest('GET', '/payments?select=created_at,plan,period,amount_paise,status,razorpay_payment_id&user_id=eq.' + enc + '&order=created_at.desc&limit=50'),
        rest('GET', '/login_events?select=at,user_agent,device_hash,kicked_previous&user_id=eq.' + enc + '&device_hash=not.like.admin-action:*&order=at.desc&limit=20'),
        rest('GET', '/devices?select=label,device_hash,first_seen,last_seen&user_id=eq.' + enc + '&order=last_seen.desc&limit=50'),
        rest('GET', '/profiles?select=email,name,phone,is_admin,device_limit,active_session_id&id=eq.' + enc + '&limit=1')
      ]);
      const profile = ((await jsonOf(p)) || [])[0] || {};
      // user_metadata is where the number is actually written; profiles.phone
      // is a mirror that stays empty until schema.sql's trigger is re-run.
      // One user, one call — so read the source rather than show a blank.
      if (!profile.phone) {
        const au = await auth('GET', '/admin/users/' + enc).catch(() => null);
        const aj = au && au.ok ? await jsonOf(au) : null;
        const ph = aj && aj.user_metadata && aj.user_metadata.phone;
        if (ph) profile.phone = String(ph);
      }
      // This returns a customer's email, phone, payments and login history —
      // the most sensitive read in the system. It must leave a trace.
      await audit('user_detail:' + uid);
      return res.status(200).json({
        profile,
        entitlements: (await jsonOf(e)) || [],
        payments: (await jsonOf(pay)) || [],
        login_events: (await jsonOf(l)) || [],
        devices: (await jsonOf(d)) || []
      });
    }

    if (action === 'grant') {
      const uid = String(body.user_id || ''); const plan = body.plan; const days = parseInt(body.days, 10);
      // Cap at ~13 months: long enough for any yearly comp, short enough that a
      // typo can't mint a decade of free Pro that looks like a normal grant.
      if (!uid || (plan !== 'starter' && plan !== 'pro') || !(days > 0 && days <= 400)) return res.status(400).json({ error: 'bad_input' });
      const dt = grantDates(days, now);
      const r = await rest('POST', '/entitlements', { user_id: uid, plan, source: 'admin', starts_at: dt.starts_at, expires_at: dt.expires_at });
      await audit('grant:' + plan + ':' + days + ':' + uid + (r.ok ? '' : ':FAILED'));
      if (!r.ok) return res.status(502).json({ error: 'db_error' });
      return res.status(200).json({ ok: true, expires_at: dt.expires_at });
    }

    // Invite someone to use the paid tools free: give an existing account the
    // plan, or send a Supabase invite email to a new one and entitle it the
    // moment the account exists. Same grant machinery, keyed by email so the
    // owner never has to look up a user id.
    if (action === 'invite') {
      const email = String(body.email || '').trim().toLowerCase();
      const plan = body.plan === 'starter' ? 'starter' : 'pro';   // default: everything
      const days = parseInt(body.days, 10);
      if (!looksLikeEmail(email) || !(days > 0 && days <= 400)) return res.status(400).json({ error: 'bad_input' });

      // Already a user? Then this is just a grant.
      let uid = null, created = false;
      const exRes = await rest('GET', '/profiles?select=id&email=eq.' + encodeURIComponent(email) + '&limit=1');
      if (!exRes.ok) return res.status(502).json({ error: 'db_error' });
      const ex = (await exRes.json()) || [];
      if (ex[0] && ex[0].id) uid = ex[0].id;

      if (!uid) {
        const inv = await auth('POST', '/invite', { email });
        const j = await jsonOf(inv);
        if (!inv.ok || !j || !j.id) {
          await audit('invite:' + email + ':FAILED');
          // Most common cause is Supabase's default SMTP rate limit; say so
          // rather than making the owner guess.
          return res.status(502).json({
            error: 'invite_failed',
            detail: (j && (j.msg || j.message || j.error_description)) || 'Could not send the invite email.'
          });
        }
        uid = j.id; created = true;
      }

      const dt = grantDates(days, now);
      const g = await rest('POST', '/entitlements', {
        user_id: uid, plan, source: 'admin', starts_at: dt.starts_at, expires_at: dt.expires_at
      });
      await audit('invite:' + email + ':' + plan + ':' + days + (g.ok ? (created ? ':NEW' : ':EXISTING') : ':GRANT_FAILED'));
      if (!g.ok) return res.status(502).json({ error: 'db_error' });
      return res.status(200).json({ ok: true, created, plan, expires_at: dt.expires_at, email });
    }

    if (action === 'revoke') {
      const uid = String(body.user_id || ''); if (!uid) return res.status(400).json({ error: 'user_id_required' });
      const nowIso = new Date(now).toISOString();
      const r = await rest('PATCH',
        '/entitlements?user_id=eq.' + encodeURIComponent(uid) + '&or=(expires_at.gt.' + encodeURIComponent(nowIso) + ',expires_at.is.null)',
        { expires_at: nowIso });
      await audit('revoke:' + uid + (r.ok ? '' : ':FAILED'));
      if (!r.ok) return res.status(502).json({ error: 'db_error' });
      return res.status(200).json({ ok: true });
    }

    // Erase an account for good. Every user table cascades from auth.users, so
    // this also destroys the profile, entitlements, PAYMENTS, login history,
    // devices and subscriptions — and the dashboard's revenue drops by whatever
    // that user paid. Nothing here is recoverable, so the caller has to echo
    // back the email the panel showed: a stale row or a mistyped id then fails
    // closed instead of deleting a stranger who happens to sit at that uuid.
    if (action === 'delete_user') {
      const uid = String(body.user_id || '');
      if (!uid) return res.status(400).json({ error: 'user_id_required' });
      // Deleting yourself revokes your own admin in one click and leaves no way
      // back into this panel — that one has to be done from Supabase.
      if (uid === user.id) return res.status(400).json({ error: 'cannot_delete_self' });

      const who = await rest('GET', '/profiles?select=email&id=eq.' + encodeURIComponent(uid) + '&limit=1');
      const row = ((await jsonOf(who)) || [])[0];
      if (!who.ok || !row) return res.status(404).json({ error: 'user_not_found' });
      const email = String(row.email || '');
      if (String(body.confirm_email || '').trim().toLowerCase() !== email.trim().toLowerCase()) {
        return res.status(400).json({ error: 'email_mismatch' });
      }

      const del = await auth('DELETE', '/admin/users/' + encodeURIComponent(uid));
      // Audit rows are keyed to the ADMIN's user_id, so this line survives the
      // cascade that wipes everything belonging to the deleted account. Keep the
      // email in it: the uuid stops resolving to anything the moment it is gone.
      await audit('delete_user:' + email + ':' + uid + (del.ok ? '' : ':FAILED'));
      if (!del.ok) return res.status(502).json({ error: 'delete_failed' });
      return res.status(200).json({ ok: true, email });
    }

    if (action === 'reset_devices') {
      const uid = String(body.user_id || ''); if (!uid) return res.status(400).json({ error: 'user_id_required' });
      const dR = await rest('DELETE', '/devices?user_id=eq.' + encodeURIComponent(uid));
      const pR = await rest('PATCH', '/profiles?id=eq.' + encodeURIComponent(uid), { active_session_id: null });
      const okBoth = dR.ok && pR.ok;
      await audit('reset_devices:' + uid + (okBoth ? '' : ':FAILED'));
      // Reporting success on a failed write would tell the owner an
      // unauthorised device was kicked when it wasn't.
      if (!okBoth) return res.status(502).json({ error: 'db_error' });
      return res.status(200).json({ ok: true });
    }

    if (action === 'clear_errors') {
      const r = await rest('DELETE', '/client_errors?at=gte.1970-01-01');
      await audit('clear_errors' + (r.ok ? '' : ':FAILED'));
      if (!r.ok) return res.status(502).json({ error: 'db_error' });
      return res.status(200).json({ ok: true });
    }

    if (action === 'set_device_limit') {
      const uid = String(body.user_id || ''); const limit = parseInt(body.limit, 10);
      if (!uid || !(limit >= 1 && limit <= 50)) return res.status(400).json({ error: 'bad_input' });
      const r = await rest('PATCH', '/profiles?id=eq.' + encodeURIComponent(uid), { device_limit: limit });
      await audit('set_device_limit:' + limit + ':' + uid + (r.ok ? '' : ':FAILED'));
      if (!r.ok) return res.status(502).json({ error: 'db_error' });
      return res.status(200).json({ ok: true });
    }

    return res.status(400).json({ error: 'unknown_action' });
  } catch (e) {
    return res.status(500).json({ error: 'server_error' });
  }
};

module.exports.grantDates = grantDates;
module.exports.revenueThisMonthPaise = revenueThisMonthPaise;
module.exports.signupsByDay = signupsByDay;
module.exports.revenueByDay = revenueByDay;
module.exports.revenuePrevMonthPaise = revenuePrevMonthPaise;
module.exports.subStatusOf = subStatusOf;
module.exports.userSearchFilter = userSearchFilter;
module.exports.visitorStats = visitorStats;
module.exports.cropperStats = cropperStats;
