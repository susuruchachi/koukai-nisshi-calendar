// --- 📆 Googleカレンダーと同期 ---
// ・航海日誌 ⇄ Google の「航海日誌」カレンダー（このアプリが作ったカレンダー）：航海日誌の予定を書き（直す・消すも）、
//   Google でその「航海日誌」カレンダーの予定を直す・足す・消すと、航海日誌にも届く（両方で変えたときは、あとで変えた方）。メインのカレンダーには書かない
// ・Google → 航海日誌：選んだカレンダー（メイン・家族と共有しているカレンダーなど）の予定を、カレンダー・ウィジェットに出す。
//   書きこめるカレンダー（自分のもの・編集できる共有）の予定は、航海日誌から直す・消すこともできる（繰り返しの予定は、その回だけ）
// ・許可（スコープ）：calendar.app.created（このアプリが作ったカレンダー）・calendar.calendarlist.readonly（カレンダーの一覧）・
//   calendar.events（予定を読む・直す。前は calendar.events.readonly だったので、許可をもらい直す）
// ・アクセストークン（1時間）：Android アプリはアプリが Google に頼む（KoukaiApp.gcalAuthorize。一度許可すれば、あとは画面なしで何度でも）。
//   ブラウザは Google Identity Services（はじめは許可の画面。1時間たったら「つなぎ直す」を押す）。
//   トークンはこの端末の中だけ（localStorage。期限まで。開き直しても、期限の間はつなぎ直さなくてよい）
//   スマホのブラウザは、ポップアップ（別のタブ）から結果が戻らず白い画面で止まることがあるので、ページごと Google に移って戻ってくる（redirect）。
//   戻り先（このページの URL）は、Google Cloud の Web client の「承認済みのリダイレクト URI」に入れておく
// ・iOS のアプリ（すするアプリ）：KoukaiApp.gcalAuthorize はアプリが iOS のログインの画面で Google に頼む（すするanki の ios/）。
//   Google からは、ブラウザと同じ戻り先（このページ）の #access_token=…&state=ios-… に戻ってきて、index.html のいちばん上の部分がアプリに渡す
//   IOS_CLIENT_ID（Google Cloud の「iOS」の OAuth クライアント）を入れると、アプリ（0.04.75 から）はリフレッシュトークンを覚えて、
//   1時間たっても画面を出さずに取り直す（開くたびにログインしなくてよい）
// ・同期するのは、アプリ・ページを開いている間（開いたとき・予定を変えたとき・5分ごと・アプリに戻ったとき・「今すぐ同期」）
// 依存（呼ばれるときに）: ics-export.js の buildRRule、date-utils.js の addDaysToKey・dateKey・pad、anki-feeds.js の ankiGuessType
(function () {
  const CLIENT_ID = '926791749187-pq139a7m09tnp8pupfineqp8ibruhu9v.apps.googleusercontent.com';
  // iOS のアプリ（すするアプリ）用：Google Cloud →「認証情報」→ OAuth クライアント ID（種類「iOS」・バンドル ID io.github.susuruchachi.susuruanki）
  const IOS_CLIENT_ID = '926791749187-jpai8j4utuhkpafbe9ngol4he377fa8l.apps.googleusercontent.com';
  window.__koukaiGcalIosClient = IOS_CLIENT_ID;
  const SCOPES = [
    'https://www.googleapis.com/auth/calendar.app.created',
    'https://www.googleapis.com/auth/calendar.calendarlist.readonly',
    'https://www.googleapis.com/auth/calendar.events',
  ];
  const API = 'https://www.googleapis.com/calendar/v3';
  const CAL_NAME = '航海日誌';
  const K = { on: 'koukai-nisshi-gcal-on', sel: 'koukai-nisshi-gcal-sel', cal: 'koukai-nisshi-gcal-calid', pushed: 'koukai-nisshi-gcal-sent',
    cache: 'koukai-nisshi-gcal-cache', token: 'koukai-nisshi-gcal-token', tokens: 'koukai-nisshi-gcal-tokens', cfg: 'koukai-nisshi-gcal-cfg', feedHash: 'koukai-nisshi-gcal-feedhash' };
  const ls = {
    get(k, d) { try { const v = localStorage.getItem(k); return v === null ? d : JSON.parse(v); } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} },
  };
  const tz = (() => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Tokyo'; } catch (e) { return 'Asia/Tokyo'; } })();

  let getEvents = () => [];
  let applyEvents = null; // VoyageLog の persist（Google で変わった予定を航海日誌に入れる）

  // ---------- 設定（いくつかの Google アカウント）----------
  // cfg = { on, accounts: [{ email, selected: [カレンダーid] }], at }。いちばん上のアカウントが「メイン」（「航海日誌」カレンダーを置く）
  // 航海日誌にログインしていれば、cfg は Firestore（susuru_anki_cal/{uid} の gcalCfg）にも置き、ほかの端末も同じ設定で同期する
  let cfg = ls.get(K.cfg, null);
  if (!cfg) cfg = { on: !!ls.get(K.on, false), accounts: [], at: 0, legacySel: ls.get(K.sel, null) }; // 前の版（アカウント1つ・メールアドレスを覚えていない）
  const mainEmail = () => (cfg.accounts[0] && cfg.accounts[0].email) || '';
  const rt = {}; // email → { calendars, needsAuth, error }（この端末だけ）
  const rtOf = (email) => (rt[email] = rt[email] || { calendars: (ls.get(K.cache, {}).cals || {})[email] || [], needsAuth: false, error: '' });

  const cache = ls.get(K.cache, {}) || {};
  const st = {
    on: !!cfg.on, needsAuth: false, busy: false, error: '', lastSync: cache.at || 0,
    accounts: [], feedItems: [], pushed: 0, calId: ls.get(K.cal, ''),
    failed: [], // Google に送れなかった予定 [{ title, message }]
    fromGoogle: 0, // 前の同期で Google から航海日誌に入れた数
    taskCal: null, taskCount: 0, // ✅「航海日誌 やること」カレンダー { account, id } と、その件数
    feedFrom: '', // 'here'（この端末で読んだ）・'shared'（ほかの端末が読んだ分）
  };
  let feed = cache.feed || [], feedAt = cache.feedAt || cache.at || 0;
  const listeners = new Set();
  function emit() {
    st.on = !!cfg.on;
    st.feedItems = st.on ? feed : [];
    st.pushed = Object.keys((ls.get(K.pushed, {}) || {}).items || {}).length;
    st.accounts = cfg.accounts.map((a, i) => ({ email: a.email, main: i === 0, selected: a.selected || [], ...rtOf(a.email) }));
    st.needsAuth = st.on && (st.accounts.some((a) => a.needsAuth) || (!cfg.accounts.length && !!cfg.on));
    const s = { ...st };
    listeners.forEach((fn) => { try { fn(s); } catch (e) {} });
  }
  function saveCfg() {
    cfg.at = Date.now();
    ls.set(K.cfg, cfg);
    shareCfg();
  }
  // ほかの端末へ（Firestore の方が古ければ）。航海日誌の同期がまだつながっていなければ、次の同期のときにもう一度
  function shareCfg() {
    const V = window.VoyageSync;
    if (!V || !V.putExtra || !V.extrasReady || !V.extrasReady() || !cfg.at) return;
    const r = V.getExtra('gcalCfg');
    if (r && r.at >= cfg.at) return;
    V.putExtra('gcalCfg', { on: !!cfg.on, accounts: cfg.accounts.map((a) => ({ email: a.email, selected: a.selected || [] })), at: cfg.at });
  }
  const isApp = () => !!(window.KoukaiApp && window.KoukaiApp.gcalAuthorize);

  // ---------- トークン（アカウントごと。この端末の中だけ：localStorage。期限（1時間）まで）----------
  // まだどのアカウントか分からないトークン（はじめて・アカウントを足すとき）は '?' に置き、カレンダーの一覧のメイン（＝メールアドレス）で見分ける
  // 前は sessionStorage（アプリ・タブを閉じると消える）だったので、開くたびに取り直していた
  let tokens = {};
  try { tokens = JSON.parse(localStorage.getItem(K.tokens) || '{}') || {}; } catch (e) {}
  try { const old = JSON.parse(sessionStorage.getItem(K.tokens) || '{}') || {}; Object.keys(old).forEach((k) => { if (!tokens[k] || tokens[k].exp < old[k].exp) tokens[k] = old[k]; }); sessionStorage.removeItem(K.tokens); } catch (e) {}
  try { const t = JSON.parse(sessionStorage.getItem(K.token) || 'null'); if (t && t.value && !tokens['?'] && !Object.keys(tokens).length) tokens['?'] = t; } catch (e) {}
  Object.keys(tokens).forEach((k) => { if (!tokens[k] || !(tokens[k].exp > Date.now())) delete tokens[k]; });
  const saveTokens = () => { try { localStorage.setItem(K.tokens, JSON.stringify(tokens)); } catch (e) {} };
  function keepToken(email, value, seconds) {
    tokens[email || '?'] = { value, exp: Date.now() + Math.max(60, (seconds || 3600) - 120) * 1000 };
    saveTokens();
  }
  function dropToken(email) { delete tokens[email || '?']; saveTokens(); }
  const validToken = (email) => { const t = tokens[email || '?']; return t && t.exp > Date.now() ? t.value : ''; };

  let nativeWait = null;
  // Android アプリ（・iOS のアプリ）から：value（トークン）, err, needsUi, email（アプリが分かるとき）
  window.__koukaiGcalToken = (value, err, needsUi, email) => {
    const w = nativeWait; nativeWait = null;
    if (!w) return;
    if (value) w.resolve({ value, email: email || '' }); else w.reject(Object.assign(new Error(err || 'Google に断られました'), { needsUi: !!needsUi }));
  };
  // アプリに頼むのは1つずつ（答えの受け口が1つなので）。同じアカウントの画面なしの頼みが重なったら、1つにまとめる
  let nativeChain = Promise.resolve();
  const nativeSame = {};
  function nativeToken(interactive, email, add) {
    const key = !interactive && !add ? 'q:' + (email || '') : '';
    if (key && nativeSame[key]) return nativeSame[key];
    const p = nativeChain.then(() => nativeAsk(interactive, email, add));
    nativeChain = p.catch(() => {});
    if (key) { nativeSame[key] = p; const off = () => { delete nativeSame[key]; }; p.then(off, off); }
    return p;
  }
  function nativeAsk(interactive, email, add) {
    return new Promise((resolve, reject) => {
      nativeWait = { resolve, reject };
      try {
        // アカウントを足す：アプリがアカウントを選ぶ画面を出す（1.10.0 から）。古いアプリは、いつものアカウント
        if (add && window.KoukaiApp.gcalAddAccount) window.KoukaiApp.gcalAddAccount(SCOPES.join(' '));
        else window.KoukaiApp.gcalAuthorize(SCOPES.join(' '), !!interactive, email || '');
      } catch (e) { nativeWait = null; reject(e); }
      // 許可の画面を出すとき（押したとき）は長めに待つ。画面なしは早めにあきらめる（あとでまた試す）
      const w = nativeWait;
      setTimeout(() => { if (nativeWait === w) { nativeWait = null; reject(new Error('Google から返事がありませんでした')); } }, interactive || add ? 300000 : 30000);
    });
  }

  let gisLoading = null;
  function loadGis() {
    if (window.google && google.accounts && google.accounts.oauth2) return Promise.resolve();
    if (gisLoading) return gisLoading;
    gisLoading = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = 'https://accounts.google.com/gsi/client'; s.async = true;
      s.onload = () => resolve(); s.onerror = () => { gisLoading = null; reject(new Error('Google の部品を読み込めませんでした')); };
      document.head.appendChild(s);
    });
    return gisLoading;
  }
  async function webToken(email, add) {
    await loadGis();
    return new Promise((resolve, reject) => {
      const client = google.accounts.oauth2.initTokenClient({
        client_id: CLIENT_ID, scope: SCOPES.join(' '), prompt: add ? 'select_account' : '', ...(email ? { hint: email } : {}),
        callback: (r) => {
          if (r && r.access_token) {
            if (!google.accounts.oauth2.hasGrantedAllScopes(r, ...SCOPES)) { reject(new Error('Googleカレンダーの許可が足りません（すべてにチェックを入れてください）')); return; }
            resolve({ value: r.access_token, seconds: Number(r.expires_in) || 3600 });
          } else reject(new Error((r && (r.error_description || r.error)) || 'Google に断られました'));
        },
        error_callback: (e) => reject(new Error((e && (e.message || e.type)) || 'Google の画面を開けませんでした')),
      });
      client.requestAccessToken();
    });
  }

  // ---- スマホのブラウザ：ページごと Google に移って、許可をもらって戻ってくる ----
  const isMobileBrowser = () => /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent || '') && !isApp();
  function returnUrl() { return location.origin + location.pathname.replace(/index\.html$/, ''); }
  function redirectForToken(email, add) {
    const state = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
    try { sessionStorage.setItem('koukai-nisshi-gcal-state', JSON.stringify({ state, email: email || '', add: !!add })); } catch (e) {}
    const q = new URLSearchParams({ client_id: CLIENT_ID, redirect_uri: returnUrl(), response_type: 'token', scope: SCOPES.join(' '), include_granted_scopes: 'true', state });
    if (add) q.set('prompt', 'select_account');
    else {
      // そのアカウント（はじめては、ログインしている航海日誌のアカウント）を先に選んでおく
      let hint = email;
      try { if (!hint) { const u = window.VoyageSync && window.VoyageSync.state().user; hint = u && u.email; } } catch (e) {}
      if (hint) q.set('login_hint', hint);
    }
    location.assign('https://accounts.google.com/o/oauth2/v2/auth?' + q.toString());
    return new Promise(() => {}); // ページが移るので、ここでは終わらない
  }
  // 戻ってきたとき：URL の #access_token=… を受け取る（合言葉 state が同じときだけ）。受け取ったら URL から消す。
  // どのアカウントかは、次の同期でカレンダーの一覧から見分ける（'?' に置く）
  let pendingAdd = false;
  (function takeRedirect() {
    if (!/access_token=|error=/.test(location.hash || '')) return;
    const h = new URLSearchParams(location.hash.slice(1));
    let want = null;
    try { const raw = sessionStorage.getItem('koukai-nisshi-gcal-state') || ''; want = raw.startsWith('{') ? JSON.parse(raw) : { state: raw }; sessionStorage.removeItem('koukai-nisshi-gcal-state'); } catch (e) {}
    try { history.replaceState(null, '', location.pathname + location.search); } catch (e) {}
    if (!want || !want.state || h.get('state') !== want.state) return;
    if (h.get('access_token')) {
      const granted = (h.get('scope') || '').split(' ');
      if (SCOPES.every((sc) => granted.includes(sc))) { keepToken('?', h.get('access_token'), Number(h.get('expires_in')) || 3600); cfg.on = true; pendingAdd = !!want.add || !cfg.accounts.length; }
      else st.error = 'Googleカレンダーの許可が足りません（すべてにチェックを入れてください）';
    } else st.error = h.get('error') === 'access_denied' ? 'Googleカレンダーの許可がもらえませんでした' : 'Google に断られました（' + h.get('error') + '）';
  })();

  // そのアカウントのトークン。interactive：ボタンを押したとき（許可の画面を出してよい）。add：アカウントを選ぶ画面から
  // 返す：{ value, email }（email はアプリが教えてくれたときだけ。分からなければ ''）
  async function fetchToken(email, interactive, add) {
    if (!add) { const v = validToken(email); if (v) return { value: v, email }; }
    if (isApp()) return nativeToken(interactive, email, add);
    if (!interactive) throw Object.assign(new Error('つなぎ直してください'), { needsUi: true });
    if (isMobileBrowser()) return redirectForToken(email, add);
    const r = await webToken(email, add);
    return { value: r.value, email: '', seconds: r.seconds };
  }
  // トークン → そのアカウントのメールアドレス（カレンダーの一覧のメイン）とカレンダーの一覧
  async function identify(value) {
    const items = [];
    let page = '';
    for (let g = 0; g < 5; g++) {
      const r = await fetch(`${API}/users/me/calendarList?maxResults=250${page ? '&pageToken=' + encodeURIComponent(page) : ''}`, { headers: { Authorization: 'Bearer ' + value } });
      if (r.status === 401 || r.status === 403) throw Object.assign(new Error('許可をもらい直してください'), { needsUi: true });
      const j = await r.json();
      if (!r.ok) throw new Error((j && j.error && j.error.message) || 'HTTP ' + r.status);
      (j.items || []).forEach((c) => items.push({ id: c.id, name: c.summaryOverride || c.summary || c.id, color: c.backgroundColor || '#7FB69E', primary: !!c.primary, owner: c.accessRole === 'owner', canEdit: c.accessRole === 'owner' || c.accessRole === 'writer' }));
      if (!j.nextPageToken) break; page = j.nextPageToken;
    }
    const prim = items.find((c) => c.primary);
    return { email: (prim && prim.id) || '', calendars: items };
  }
  // アカウントを足す（はじめてつなぐときも）。分かったアカウントの email を返す
  function addAccountWith(email, value, calendars, seconds) {
    keepToken(email, value, seconds || 3600);
    rtOf(email).calendars = calendars; rtOf(email).needsAuth = false; rtOf(email).error = '';
    if (!cfg.accounts.find((a) => a.email === email)) {
      const sel = cfg.legacySel && !cfg.accounts.length ? cfg.legacySel : calendars.filter((c) => c.primary).map((c) => c.id);
      cfg.accounts.push({ email, selected: sel });
      delete cfg.legacySel;
      saveCfg();
    }
    return email;
  }
  // トークンを、どのアカウントのものか見分けて、そのアカウントに置く
  async function adopt(tok, add) {
    const who = await identify(tok.value);
    if (!who.email) throw new Error('Google のアカウントが分かりませんでした');
    const known = cfg.accounts.find((a) => a.email === who.email);
    if (known || add || !cfg.accounts.length) addAccountWith(who.email, tok.value, who.calendars, tok.seconds);
    return who.email;
  }

  // ---------- Google Calendar API ----------
  // who：どのアカウントで（はじめはメイン）。トークンが無ければ、画面を出さずに取れるときだけ取る（アプリ）
  async function api(path, opts = {}, who, retried) {
    const email = who || mainEmail();
    let t = validToken(email);
    if (!t) {
      const tok = await fetchToken(email, false, false);
      keepToken(tok.email || email, tok.value, tok.seconds || 3600); t = tok.value;
    }
    const r = await fetch(API + path, {
      method: opts.method || 'GET',
      headers: { Authorization: 'Bearer ' + t, ...(opts.body ? { 'Content-Type': 'application/json' } : {}) },
      body: opts.body ? JSON.stringify(opts.body) : undefined,
    });
    if (r.status === 401) {
      dropToken(email);
      // 覚えていたトークンが（期限より早く）使えなくなった：アプリなら、画面を出さずにもう一度だけ取り直す
      if (!retried && isApp()) return api(path, opts, who, true);
      throw Object.assign(new Error('Google のログインが切れました'), { needsUi: true });
    }
    if (r.status === 403) {
      const j0 = await r.clone().json().catch(() => null);
      const reason = j0 && j0.error && ((j0.error.errors || [])[0] || {}).reason;
      // 前の許可（calendar.events.readonly）のままのとき：許可をもらい直す
      if (reason === 'insufficientPermissions' || /insufficient/i.test((j0 && j0.error && j0.error.message) || '')) { dropToken(email); throw Object.assign(new Error('許可をもらい直してください'), { needsUi: true }); }
    }
    if (r.status === 204) return null;
    const j = await r.json().catch(() => null);
    if (!r.ok) throw Object.assign(new Error((j && j.error && j.error.message) || ('HTTP ' + r.status)), { status: r.status });
    return j;
  }

  // 航海日誌の予定 id → Google の予定 id（Google は a〜v と 0〜9 しか使えないので、16進数にする）
  function gid(id) {
    let h = 'kn';
    for (const b of new TextEncoder().encode(String(id))) h += b.toString(16).padStart(2, '0');
    return h.slice(0, 1000);
  }
  function plusHour(t) { const [h, m] = t.split(':').map(Number); return `${String(Math.min(23, h + 1)).padStart(2, '0')}:${String(m).padStart(2, '0')}`; }

  // 航海日誌の予定 → Google の予定
  function toGoogle(ev) {
    const multi = ev.end && ev.end > ev.date;
    const rec = ev.recurrence && ev.recurrence.freq && ev.recurrence.freq !== 'none';
    const icons = typeof TYPE_ICONS !== 'undefined' ? TYPE_ICONS : {};
    const out = {
      summary: `${ev.star ? '★ ' : ''}${icons[ev.type] ? icons[ev.type] + ' ' : ''}${ev.title || '（名前なし）'}`,
      description: `${ev.notes ? ev.notes + '\n\n' : ''}${FOOTER}`,
      location: ev.location || '',
      status: 'confirmed', // 前に Google で消した予定でも、航海日誌にあれば元に戻す
      extendedProperties: { private: { koukaiId: String(ev.id) } },
    };
    const recurrence = [];
    const st0 = ev.startTime || '09:00';
    if (ev.allDay) {
      out.start = { date: ev.date };
      out.end = { date: addDaysToKey(multi ? ev.end : ev.date, 1) };
    } else {
      let et = ev.endTime || st0;
      // 何日か続く予定：繰り返すなら続けて1つ、繰り返さないなら「その期間の毎日その時刻」（すするanki と同じ）
      const endDate = multi && rec ? ev.end : ev.date;
      if (endDate === ev.date && et <= st0) et = plusHour(st0);
      out.start = { dateTime: `${ev.date}T${st0}:00`, timeZone: tz };
      out.end = { dateTime: `${endDate}T${et}:00`, timeZone: tz };
      if (multi && !rec) { recurrence.push(`RRULE:FREQ=DAILY;UNTIL=${ev.end.replace(/-/g, '')}T235959Z`); out.extendedProperties.private.koukaiSpan = '1'; }
    }
    if (rec && typeof buildRRule === 'function') {
      let r = buildRRule(ev.recurrence);
      if (r && !ev.allDay) r = r.replace(/UNTIL=(\d{8})(?![T\d])/, 'UNTIL=$1T235959Z');
      if (r) recurrence.push('RRULE:' + r);
    }
    const ex = (ev.excludedDates || []).filter(Boolean);
    if (ex.length && recurrence.length) {
      recurrence.push(ev.allDay ? `EXDATE;VALUE=DATE:${ex.map((d) => d.replace(/-/g, '')).join(',')}`
        : `EXDATE;TZID=${tz}:${ex.map((d) => d.replace(/-/g, '') + 'T' + st0.replace(':', '') + '00').join(',')}`);
    }
    if (recurrence.length) out.recurrence = recurrence;
    return out;
  }

  const FOOTER = '— 航海日誌の予定（Google で直しても、航海日誌に届きます）';
  // 航海日誌の予定 → Google に送る中身（くらべるための文字列）
  const bodyKey = (ev) => JSON.stringify(toGoogle(ev));
  const gidOf = (ev) => ev.gcalId || gid(ev.id);

  // ---------- Google の「航海日誌」カレンダーの予定 → 航海日誌の予定（Google で直されたとき）----------
  const ymd = (s) => `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
  function parseRecurrence(lines) {
    let rec = null; const ex = [];
    (lines || []).forEach((line) => {
      const i = line.indexOf(':'); if (i < 0) return;
      const head = line.slice(0, i).toUpperCase(), val = line.slice(i + 1);
      if (head === 'RRULE') {
        const r = {}; val.split(';').forEach((kv) => { const [k, v] = kv.split('='); r[(k || '').toUpperCase()] = v; });
        const freq = { DAILY: 'daily', WEEKLY: 'weekly', MONTHLY: 'monthly', YEARLY: 'yearly' }[r.FREQ];
        if (!freq) return;
        const days = r.BYDAY ? r.BYDAY.split(',').map((x) => ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'].indexOf(x.replace(/[^A-Z]/g, ''))).filter((x) => x >= 0) : [];
        rec = { freq, interval: Math.max(1, Number(r.INTERVAL) || 1), daysOfWeek: freq === 'weekly' ? days.sort() : [],
          endType: r.UNTIL ? 'until' : r.COUNT ? 'count' : 'never', endDate: r.UNTIL ? ymd(r.UNTIL) : null, endCount: r.COUNT ? Number(r.COUNT) : null };
      } else if (head.startsWith('EXDATE')) {
        val.split(',').forEach((v) => { if (/^\d{8}/.test(v)) ex.push(ymd(v)); });
      }
    });
    return { rec, ex };
  }
  // base：今の航海日誌の予定（あれば）。航海日誌だけにある項目（種類・予算など）は base のまま
  function fromGoogleOwn(item, base, cancelledDates) {
    const icons = typeof TYPE_ICONS !== 'undefined' ? TYPE_ICONS : {};
    let title = item.summary || '（名前なし）', star = false;
    if (title.startsWith('★ ')) { star = true; title = title.slice(2); }
    const type = base && base.type;
    if (type && icons[type] && title.startsWith(icons[type] + ' ')) title = title.slice(icons[type].length + 1);
    let notes = String(item.description || '').replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '');
    const fi = notes.lastIndexOf('— 航海日誌');
    if (fi >= 0) notes = notes.slice(0, fi);
    notes = notes.replace(/\s+$/, '');
    const ev = { ...(base || {}), title, notes, location: item.location || '', star };
    delete ev.end;
    const { rec, ex } = parseRecurrence(item.recurrence);
    const span = item.extendedProperties && item.extendedProperties.private && item.extendedProperties.private.koukaiSpan === '1';
    if (item.start.date) {
      ev.allDay = true; ev.date = item.start.date;
      const last = item.end && item.end.date ? addDaysToKey(item.end.date, -1) : ev.date;
      if (last > ev.date) ev.end = last;
      ev.startTime = (base && base.startTime) || '09:00'; ev.endTime = (base && base.endTime) || '10:00';
    } else {
      const a = localParts(item.start.dateTime), b = item.end && item.end.dateTime ? localParts(item.end.dateTime) : a;
      ev.allDay = false; ev.date = a.date; ev.startTime = a.time; ev.endTime = b.time;
      if (b.date > a.date) ev.end = b.date;
    }
    // 時刻のある、何日か続く予定（繰り返さない）は、Google では「毎日」にして送っている（koukaiSpan）。それなら元の形に戻す
    if (span && rec && rec.freq === 'daily' && rec.interval === 1 && rec.endDate && !ev.allDay) { ev.end = rec.endDate > ev.date ? rec.endDate : ''; ev.recurrence = null; }
    else ev.recurrence = rec;
    if (!ev.end) delete ev.end;
    ev.excludedDates = [...new Set([...ex, ...(cancelledDates || [])])].sort();
    return ev;
  }

  // Google の予定 → 見るだけの予定（すするanki の形。anki-feeds.js の ankiFeedOccurrences で出す）
  function localParts(dt) {
    const d = new Date(dt);
    return { date: `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`, time: `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}` };
  }
  function fromGoogle(item, cal, account) {
    if (!item || item.status === 'cancelled' || !item.start) return null;
    const title = item.summary || '（名前なし）';
    const ev = { title };
    if (item.start.date) {
      ev.date = item.start.date;
      const last = item.end && item.end.date ? addDaysToKey(item.end.date, -1) : ev.date;
      if (last > ev.date) ev.end = last;
    } else if (item.start.dateTime) {
      const s = localParts(item.start.dateTime), e = item.end && item.end.dateTime ? localParts(item.end.dateTime) : s;
      ev.date = s.date; ev.start = s.time;
      if (e.date === s.date) { if (e.time > s.time) ev.endTime = e.time; } else ev.end = e.date;
    } else return null;
    if (item.location) ev.place = item.location;
    if (item.description) ev.note = String(item.description).replace(/<[^>]+>/g, ' ').slice(0, 500);
    // 種類は名前から（何日か続くだけで「試験期間」にはしない。家族旅行などがあるため）
    ev.type = typeof ankiGuessType === 'function' ? ankiGuessType(title, false, !!item.recurringEventId, !!ev.start) : 'event';
    if (ev.end && /試験期間|考査/.test(title)) ev.type = 'exam';
    // 書きこめるカレンダーなら、航海日誌から直せる（繰り返しの予定は、その回だけ）
    ev.gcal = { calId: cal.id, eventId: item.id, recurring: !!item.recurringEventId, series: item.recurringEventId || '', editable: !!cal.canEdit, calName: cal.name, account: account || '' };
    return { id: `gc_${cal.id}_${item.id}`, ev, source: { kind: 'gcal', name: cal.name, color: cal.color, key: 'gcal:' + cal.id } };
  }

  // ---------- 同期 ----------
  async function ensureCalendar() {
    if (st.calId) {
      try { await api(`/calendars/${encodeURIComponent(st.calId)}`); return st.calId; } catch (e) { if (e.needsUi) throw e; st.calId = ''; }
    }
    // ほかの端末が作った「航海日誌」カレンダーがあれば、それを使う（2つ作らない）
    const own = rtOf(mainEmail()).calendars.find((c) => c.name === CAL_NAME && c.owner);
    let id = own && own.id;
    if (!id) {
      const made = await api('/calendars', { method: 'POST', body: { summary: CAL_NAME, description: '航海日誌（koukai-nisshi-calendar）の予定。航海日誌が自動で書きます', timeZone: tz } });
      id = made.id;
    }
    st.calId = id; ls.set(K.cal, id);
    return id;
  }

  async function loadCalendars(email) {
    let t = validToken(email);
    const cached = !!t;
    if (!t) { const tok = await fetchToken(email, false, false); t = tok.value; keepToken(email, t, tok.seconds || 3600); }
    let who;
    try { who = await identify(t); } catch (e) {
      // 覚えていたトークンが使えなくなった：アプリなら、画面を出さずにもう一度だけ取り直す
      if (!e.needsUi || !cached || !isApp()) throw e;
      dropToken(email);
      const tok = await fetchToken(email, false, false); t = tok.value; keepToken(email, t, tok.seconds || 3600);
      who = await identify(t);
    }
    if (who.email && who.email !== email) {
      // 古いアプリなどで、ちがうアカウントのトークンが来た：そのアカウントのものとして置き、このアカウントはつなぎ直し
      dropToken(email); keepToken(who.email, t, 3600);
      throw Object.assign(new Error('つなぎ直してください'), { needsUi: true });
    }
    rtOf(email).calendars = who.calendars;
  }

  // 1つずつ（4つまで同時に）
  async function pool(list, n, fn) {
    let i = 0; const errs = [];
    await Promise.all(Array.from({ length: Math.min(n, list.length) }, async () => {
      while (i < list.length) { const x = list[i++]; try { await fn(x); } catch (e) { if (e.needsUi) throw e; errs.push(e); } }
    }));
    return errs;
  }

  // 送った記録：{ calId, items: { Googleの予定id: { h: 送った中身, etag: Google の版, id: 航海日誌の予定id } } }
  // 「航海日誌」カレンダーが変わったら（消して作り直したなど）、記録を消して全部送り直す
  function sentFor(calId) {
    const m = ls.get(K.pushed, null);
    return m && m.calId === calId && m.items ? m : { calId, items: {} };
  }
  const saveSent = (m) => ls.set(K.pushed, m);
  function deletedIds() { try { return JSON.parse(localStorage.getItem('koukai-nisshi-deleted') || '{}') || {}; } catch (e) { return {}; } }

  // ① Google の「航海日誌」カレンダーで直された・足された・消された予定を、航海日誌に入れる
  async function pullOwn(calId, sent) {
    const items = [];
    let page = '';
    for (let g = 0; g < 8; g++) {
      const j = await api(`/calendars/${encodeURIComponent(calId)}/events?showDeleted=true&maxResults=2500${page ? '&pageToken=' + encodeURIComponent(page) : ''}`);
      items.push(...(j.items || []));
      if (!j.nextPageToken) break; page = j.nextPageToken;
    }
    // 繰り返しの予定の「この回だけ消した」（Google では消えた回）→ 除外日
    const cancelledOf = {};
    items.forEach((it) => {
      if (it.recurringEventId && it.status === 'cancelled' && it.originalStartTime) {
        const o = it.originalStartTime.date || localParts(it.originalStartTime.dateTime).date;
        (cancelledOf[it.recurringEventId] = cancelledOf[it.recurringEventId] || []).push(o);
      }
    });
    const events = (getEvents() || []).filter((e) => e && e.id && e.date);
    const byG = {}; events.forEach((e) => { byG[gidOf(e)] = e; });
    const dels = deletedIds();
    let next = null; const edit = () => (next = next || events.slice());
    let n = 0;
    for (const it of items) {
      if (it.recurringEventId) continue; // 1回だけ直した回は、元の繰り返しのまま（消した回は上の除外日）
      const rec = sent.items[it.id];
      const local = byG[it.id];
      const kid = it.extendedProperties && it.extendedProperties.private && it.extendedProperties.private.koukaiId;
      const gUpdated = Date.parse(it.updated || '') || 0;
      if (it.status === 'cancelled') {
        // Google で消された：航海日誌の方が新しく直していなければ、航海日誌からも消す
        if (local && rec && gUpdated > (local.at || 0)) {
          const k = edit().findIndex((e) => e.id === local.id); if (k >= 0) next.splice(k, 1);
          delete sent.items[it.id]; n++;
        }
        continue;
      }
      if (local) {
        // まだ送った記録が無い（はじめて・この版にしたすぐあと）→ 航海日誌の方を正として、②で送る
        if (!rec || rec.etag === it.etag) continue;
        const conv = fromGoogleOwn(it, local, cancelledOf[it.id]);
        if (bodyKey(conv) === bodyKey(local)) { sent.items[it.id] = { h: bodyKey(local), etag: it.etag, id: local.id }; continue; }
        const localChanged = rec.h !== bodyKey(local);
        if (!localChanged || gUpdated > (local.at || 0)) {
          const k = edit().findIndex((e) => e.id === local.id); if (k >= 0) next[k] = { ...conv, id: local.id };
          sent.items[it.id] = { h: bodyKey(next[k]), etag: it.etag, id: local.id }; n++;
        }
        continue;
      }
      // 航海日誌に無い予定
      if (kid && dels[kid]) {
        // 航海日誌で消した予定（ほかの端末で消して、Google にまだ残っている）→ Google からも消す
        try { await api(`/calendars/${encodeURIComponent(calId)}/events/${it.id}`, { method: 'DELETE' }); } catch (e) { if (e.needsUi) throw e; }
        delete sent.items[it.id];
        continue;
      }
      if (kid) continue; // ほかの端末が送った予定（航海日誌の同期でまだ届いていない）→ 届くのを待つ
      if (rec) continue; // 送ったことがある → 航海日誌で消された（下の送る段で Google からも消す）
      // Google の「航海日誌」カレンダーで足された予定 → 航海日誌の予定にする（Google の予定の id を gcalId に覚える）
      const id = typeof generateId === 'function' ? generateId() : 'g' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
      const ev = { ...fromGoogleOwn(it, null, cancelledOf[it.id]), id, gcalId: it.id, type: 'event' };
      edit().push(ev);
      sent.items[it.id] = { h: '', etag: it.etag, id }; // 航海日誌の id を Google にも書くため、次の段で送る
      n++;
    }
    saveSent(sent);
    if (next && applyEvents) await applyEvents(next);
    st.fromGoogle = n;
  }

  // ② 航海日誌の予定を Google の「航海日誌」カレンダーに送る（中身が変わったものだけ）。航海日誌で消したものは Google からも消す
  async function push(calId, sent) {
    const events = (getEvents() || []).filter((e) => e && e.id && e.date);
    const want = {};
    events.forEach((e) => { want[gidOf(e)] = e; });
    const ups = Object.entries(want).filter(([g, ev]) => !sent.items[g] || sent.items[g].h !== bodyKey(ev));
    let dels = Object.keys(sent.items).filter((g) => !want[g]);
    // 予定がまとめて消えたように見えるとき（アカウントを替えた直後など）は、Google から消さない
    if (dels.length > 3 && dels.length >= Object.keys(sent.items).length) dels = [];
    const cal = encodeURIComponent(calId);
    const failed = [];
    await pool(ups, 4, async ([g, ev]) => {
      const body = { ...toGoogle(ev), id: g };
      try {
        let r;
        const put = () => api(`/calendars/${cal}/events/${g}`, { method: 'PUT', body });
        const post = () => api(`/calendars/${cal}/events`, { method: 'POST', body });
        if (sent.items[g]) {
          // 送ったことがある → 直す（無ければ作る）
          try { r = await put(); } catch (e) { if (e.status !== 404) throw e; r = await post(); }
        } else {
          // はじめて → 作る（もうあれば直す：ほかの端末が送った・前に送った記録が消えた）
          try { r = await post(); } catch (e) { if (e.status !== 409) throw e; r = await put(); }
        }
        sent.items[g] = { h: bodyKey(ev), etag: r && r.etag, id: ev.id }; saveSent(sent);
      } catch (e) {
        if (e.needsUi) throw e;
        failed.push({ title: ev.title || '（名前なし）', date: ev.date, message: e.message || String(e) });
      }
    });
    await pool(dels, 4, async (g) => {
      try { await api(`/calendars/${cal}/events/${g}`, { method: 'DELETE' }); }
      catch (e) { if (e.needsUi) throw e; if (e.status !== 404 && e.status !== 410) { failed.push({ title: '（消した予定）', message: e.message }); return; } }
      delete sent.items[g]; saveSent(sent);
    });
    st.failed = failed;
  }

  // ③ 選んだカレンダーの予定を読む（書きこめるカレンダーの予定は、航海日誌から直せる）
  async function pull() {
    // どのアカウントにもつなげなかった（ほかの端末から設定が届いただけ・許可が切れた）→ 前に読んだ分・ほかの端末が読んだ分のまま
    if (!cfg.accounts.some((a) => !rtOf(a.email).needsAuth && !rtOf(a.email).error)) return;
    const now = new Date();
    const timeMin = new Date(now.getFullYear(), now.getMonth() - 2, 1).toISOString();
    const timeMax = new Date(now.getFullYear() + 1, now.getMonth() + 2, 1).toISOString();
    const next = [];
    for (const a of cfg.accounts) {
     const r0 = rtOf(a.email);
     if (r0.needsAuth) { feed.filter((x) => x.ev && x.ev.gcal && x.ev.gcal.account === a.email).forEach((x) => next.push(x)); continue; } // つなげなかったアカウントは、前に読んだ分のまま
     for (const id of a.selected || []) {
      const cal = r0.calendars.find((c) => c.id === id);
      if (!cal || id === st.calId || isTaskCal(cal)) continue; // やることはタスクとして出すので、予定には出さない
      let page = '';
      for (let g = 0; g < 4; g++) {
        const q = `singleEvents=true&orderBy=startTime&maxResults=2500&timeMin=${encodeURIComponent(timeMin)}&timeMax=${encodeURIComponent(timeMax)}${page ? '&pageToken=' + encodeURIComponent(page) : ''}`;
        const j = await api(`/calendars/${encodeURIComponent(id)}/events?${q}`, {}, a.email);
        (j.items || []).forEach((it) => { const f = fromGoogle(it, cal, a.email); if (f) next.push(f); });
        if (!j.nextPageToken) break; page = j.nextPageToken;
      }
     }
    }
    feed = next; feedAt = Date.now(); st.feedFrom = 'here';
    shareFeed();
  }

  // ---------- ✅ やること ⇄ Google の「航海日誌 やること」カレンダー ----------
  // Claude などが、このカレンダーに終日の予定を1つ足す → 航海日誌のタスクになる。航海日誌で完了にする → 予定の名前の頭に「✅ 」が付く
  // ・どのアカウントのカレンダーかは、名前で見分ける（設定は増やさない）。読むのは7日前〜14日先だけ。日付と名前だけ見る（時刻は見ない）
  // ・送るのは、このカレンダーから来たタスク（id が 'gt_' ＋ Google の予定の id）だけ。航海日誌で自分が足したタスクは送らない
  // ・タスクの id も at も Google の予定から決まるので、何台で読んでも同じになり、二重にならない
  // ・名前・日付・完了がちがうときだけ書く。書いたあとも同じにならない予定は、開いている間はもう書かない（書き続けないため）
  const TASK_CAL = '航海日誌 やること';
  const isTaskCal = (c) => !!c && c.name === TASK_CAL;
  const DONE_MARK = /^[\s]*(?:✅|☑|✔)\uFE0F?\s*/;
  let getTasks = null, applyTasks = null;
  const taskStuck = new Set();
  function findTaskCal() {
    for (const a of cfg.accounts) {
      if (rtOf(a.email).needsAuth || rtOf(a.email).error) continue;
      const c = rtOf(a.email).calendars.find((x) => isTaskCal(x) && x.canEdit);
      if (c) return { account: a.email, id: c.id };
    }
    return null;
  }
  const taskTitle = (s) => String(s || '').replace(DONE_MARK, '').trim() || '（名前なし）';
  function readTaskEvent(it) {
    const timed = !it.start.date;
    return { title: taskTitle(it.summary), done: DONE_MARK.test(it.summary || ''), due: timed ? localParts(it.start.dateTime).date : it.start.date, timed };
  }
  const taskKey = (t, timed) => JSON.stringify([taskTitle(t.title), !!t.done, timed ? '' : t.due || '']);
  async function syncTasks() {
    const cal = getTasks && applyTasks ? findTaskCal() : null;
    st.taskCal = cal;
    if (!cal) return;
    const path = `/calendars/${encodeURIComponent(cal.id)}/events`;
    const d = new Date(), day = (n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n).toISOString();
    const items = [];
    let page = '';
    for (let g = 0; g < 4; g++) {
      const j = await api(`${path}?singleEvents=true&showDeleted=true&maxResults=250&timeMin=${encodeURIComponent(day(-7))}&timeMax=${encodeURIComponent(day(15))}${page ? '&pageToken=' + encodeURIComponent(page) : ''}`, {}, cal.account);
      items.push(...(j.items || []));
      if (!j.nextPageToken) break; page = j.nextPageToken;
    }
    // ① Google → 航海日誌
    const edits = {}, sends = [], removes = [];
    const now = getTasks();
    for (const it of items) {
      const id = 'gt_' + it.id, t = now[id], at = Date.parse(it.updated || '') || 1;
      if (it.status === 'cancelled') { if (t && !t.deleted) edits[id] = { deleted: true, at: Math.max(at, (t.at || 0) + 1) }; continue; }
      if (!it.start) continue;
      if (t && t.deleted) { removes.push(it.id); continue; } // 航海日誌で消した → Google からも消す
      const g = readTaskEvent(it);
      let cur = t;
      if (!t) {
        const notes = String(it.description || '').replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '').trim();
        cur = edits[id] = { title: g.title, due: g.due, dueTime: '', done: g.done, doneAt: g.done ? at : 0, alarm: null, notes, goalId: '', at };
      } else if ((taskKey(t, g.timed) !== taskKey(g, g.timed) || t.due !== g.due) && at > (t.at || 0)) {
        // Google の方が新しい。ただし航海日誌で付けた完了は消さない（送る前に名前が直されたときのため）
        const done = !!t.done || g.done;
        cur = { ...t, title: g.title, due: g.due, done, doneAt: done ? t.doneAt || at : 0, at };
        if (taskKey(cur, g.timed) !== taskKey(t, g.timed) || cur.due !== t.due) edits[id] = cur;
      }
      const key = taskKey(cur, g.timed);
      if (key !== taskKey(g, g.timed) && !taskStuck.has(id + key)) sends.push({ it, id, cur, key, timed: g.timed });
    }
    const put = (map) => {
      if (!Object.keys(map).length) return;
      const next = { ...getTasks() };
      Object.entries(map).forEach(([id, v]) => { next[id] = v; });
      applyTasks(next);
    };
    put(edits);
    // ② 航海日誌 → Google（完了・名前・日付がちがうものだけ）
    const after = {};
    await pool(sends, 4, async ({ it, id, cur, key, timed }) => {
      const body = { summary: (cur.done ? '✅ ' : '') + taskTitle(cur.title) };
      if (!timed && cur.due && cur.due !== it.start.date) { body.start = { date: cur.due }; body.end = { date: addDaysToKey(cur.due, 1) }; }
      const r = await api(`${path}/${encodeURIComponent(it.id)}`, { method: 'PATCH', body }, cal.account);
      if (!r || !r.start || taskKey(readTaskEvent(r), timed) !== key) { taskStuck.add(id + key); return; }
      // 端末の時計がずれていても、次に変えた分が古いとみなされないように、Google の時刻に合わせておく（1回だけ）
      const t = getTasks()[id], at = Date.parse(r.updated || '') || 0;
      if (!t || t.deleted) return;
      if (t.at === cur.at) { if (at > t.at) after[id] = { ...t, at }; }
      else if (at >= t.at) after[id] = { ...t, at: at + 1 }; // 送っている間にまた変えた（すぐ完了を戻したなど）→ その変えた分を新しい方にして、次の同期で送る
    });
    put(after);
    await pool(removes, 4, async (gidv) => {
      try { await api(`${path}/${encodeURIComponent(gidv)}`, { method: 'DELETE' }, cal.account); } catch (e) { if (e.needsUi || (e.status !== 404 && e.status !== 410)) throw e; }
    });
    st.taskCount = items.filter((x) => x.status !== 'cancelled').length;
  }
  // ボタンから：そのアカウントに「航海日誌 やること」カレンダーを作る（もうあれば作らない）
  let creatingTaskCal = null; // 続けて押しても、2つ作らない
  function createTaskCalendar(email) {
    if (!creatingTaskCal) creatingTaskCal = makeTaskCalendar(email).finally(() => { creatingTaskCal = null; });
    return creatingTaskCal;
  }
  async function makeTaskCalendar(email) {
    await ensureTokenFor(email);
    await loadCalendars(email);
    if (!rtOf(email).calendars.some(isTaskCal)) {
      await api('/calendars', { method: 'POST', body: { summary: TASK_CAL, description: '航海日誌のやること。終日の予定を足すと航海日誌のタスクになり、完了にすると名前の頭に ✅ が付きます', timeZone: tz } }, email);
    }
    return sync(false);
  }

  const saveCache = () => ls.set(K.cache, { at: st.lastSync, feed, feedAt, cals: Object.fromEntries(cfg.accounts.map((a) => [a.email, rtOf(a.email).calendars])) });

  // ほかの端末にも、読んだ Google の予定を渡す（gzip して Firestore の gcalFeed に。中身が変わったときだけ）
  async function shareFeed() {
    try {
      if (!window.VoyageSync || !window.VoyageSync.putExtra || typeof CompressionStream === 'undefined') return;
      const json = JSON.stringify(feed);
      let h = 0; for (let k = 0; k < json.length; k++) h = (h * 31 + json.charCodeAt(k)) | 0;
      if (ls.get(K.feedHash, null) === h) return;
      const gz = new Uint8Array(await new Response(new Blob([json]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer());
      if (gz.length > 600000) return; // 大きすぎる（Firestore の1つの文書は1MBまで）
      if (window.VoyageSync.putExtra('gcalFeed', { at: feedAt, n: feed.length, gz: window.VoyageSync.blob(gz) })) ls.set(K.feedHash, h);
    } catch (e) {}
  }
  async function takeSharedFeed(v) {
    try {
      if (!v || !v.gz || !(v.at > feedAt)) return;
      const u8 = typeof v.gz.toUint8Array === 'function' ? v.gz.toUint8Array() : v.gz;
      const json = await new Response(new Blob([u8]).stream().pipeThrough(new DecompressionStream('gzip'))).text();
      const items = JSON.parse(json);
      if (!Array.isArray(items) || !(v.at > feedAt)) return;
      feed = items; feedAt = v.at; st.feedFrom = 'shared';
      saveCache(); emit();
    } catch (e) {}
  }

  let running = null, again = false;
  async function sync(interactive) {
    if (!cfg.on) return;
    if (running) { again = true; return running; }
    running = (async () => {
      st.busy = true; st.error = ''; emit();
      shareCfg();
      try {
        // スマホのブラウザで Google から戻ってきたトークン・前の版のトークン：どのアカウントか見分ける
        if (validToken('?')) {
          const t = tokens['?']; dropToken('?');
          try { await adopt({ value: t.value, seconds: Math.round((t.exp - Date.now()) / 1000) + 120 }, pendingAdd); } catch (e) { if (!e.needsUi) throw e; }
          pendingAdd = false;
        }
        // まだアカウントが無い（はじめて・前の版）：トークンをもらって、どのアカウントか見分ける
        if (!cfg.accounts.length) {
          const tok = await fetchToken('', interactive, interactive && !isApp());
          await adopt(tok, true);
        }
        // アカウントごとに、カレンダーの一覧を読む（つなげないアカウントは、つなぎ直しの印を付けて、ほかのアカウントは続ける）
        let asked = false;
        for (const a of cfg.accounts) {
          const r0 = rtOf(a.email);
          try {
            if (interactive && r0.needsAuth && !asked && !validToken(a.email)) {
              asked = true; // 許可の画面は、1回に1つのアカウントだけ（ブラウザは1回押すごとに1つしか開けないため）
              const tok = await fetchToken(a.email, true, false);
              const got = await adopt(tok, false);
              if (got !== a.email) { r0.error = `${got} のアカウントが選ばれました。${a.email} を選んでください`; continue; }
            }
            await loadCalendars(a.email);
            r0.needsAuth = false; r0.error = '';
          } catch (e) {
            if (e.needsUi) { r0.needsAuth = true; r0.error = ''; } else r0.error = e.message || String(e);
          }
        }
        // メインのアカウント：「航海日誌」カレンダーと、両方向の同期
        const main = mainEmail();
        if (main && !rtOf(main).needsAuth && !rtOf(main).error) {
          const calId = await ensureCalendar();
          const sent = sentFor(calId);
          await pullOwn(calId, sent);
          await push(calId, sent);
        }
        // やることが読めなくても、予定の同期は続ける
        try { await syncTasks(); st.taskError = ''; } catch (e) { st.taskError = e.needsUi ? 'つなぎ直してください' : e.message || String(e); }
        await pull();
        st.lastSync = Date.now();
        saveCache();
      } catch (e) {
        if (e.needsUi) { if (cfg.accounts[0]) rtOf(cfg.accounts[0].email).needsAuth = true; st.error = ''; } else st.error = e.message || String(e);
      } finally {
        st.busy = false; running = null; emit();
        if (again) { again = false; setTimeout(() => sync(false), 500); }
      }
    })();
    return running;
  }

  // ---------- 航海日誌から、Google のほかのカレンダーの予定を直す・消す ----------
  // f：{ calId, eventId, title, date, end, allDay, startTime, endTime, location, notes }（繰り返しの予定は、その回の eventId なので、その回だけ）
  async function ensureTokenFor(email) {
    if (validToken(email)) return;
    const tok = await fetchToken(email, true, false);
    keepToken(tok.email || email, tok.value, tok.seconds || 3600);
  }
  async function saveGoogleEvent(f) {
    await ensureTokenFor(f.account || mainEmail());
    const multi = f.end && f.end > f.date;
    const body = { summary: f.title || '（名前なし）', location: f.location || '', description: f.notes || '' };
    if (f.allDay) { body.start = { date: f.date }; body.end = { date: addDaysToKey(multi ? f.end : f.date, 1) }; }
    else {
      const st0 = f.startTime || '09:00'; let et = f.endTime || st0; const endDate = multi ? f.end : f.date;
      if (endDate === f.date && et <= st0) et = plusHour(st0);
      body.start = { dateTime: `${f.date}T${st0}:00`, timeZone: tz }; body.end = { dateTime: `${endDate}T${et}:00`, timeZone: tz };
    }
    await api(`/calendars/${encodeURIComponent(f.calId)}/events/${encodeURIComponent(f.eventId)}`, { method: 'PATCH', body }, f.account || mainEmail());
    await pull(); saveCache(); emit();
  }
  // 新しい予定を、選んだ Googleカレンダー（メインや家族のカレンダーなど）に直接足す（航海日誌には入れず、Google の予定として持つ）
  // f = { account, calId, ev }（ev は航海日誌の予定の形。繰り返しも送る。★・種類の絵文字・航海日誌の印は付けない）
  async function createGoogleEvent(f) {
    const who = f.account || mainEmail();
    await ensureTokenFor(who);
    const body = toGoogle({ ...f.ev, id: 'new', star: false, type: '' });
    body.description = f.ev.notes || '';
    delete body.extendedProperties; delete body.status;
    const made = await api(`/calendars/${encodeURIComponent(f.calId)}/events`, { method: 'POST', body }, who);
    await pull(); saveCache(); emit();
    return made;
  }
  // Google の予定を、ほかの Googleカレンダーに移す（src = 予定の gcal { account, calId, eventId }、dest = { account, calId }）
  // 同じアカウントなら Google の「移動」。ちがうアカウントなら、写して足してから元を消す
  async function moveGoogleEvent(src, dest) {
    const from = src.account || mainEmail(), to = dest.account || mainEmail();
    const enc = encodeURIComponent;
    await ensureTokenFor(from);
    if (from === to) {
      await api(`/calendars/${enc(src.calId)}/events/${enc(src.eventId)}/move?destination=${enc(dest.calId)}`, { method: 'POST' }, from);
    } else {
      await ensureTokenFor(to);
      const it = await api(`/calendars/${enc(src.calId)}/events/${enc(src.eventId)}`, {}, from);
      const body = { summary: it.summary || '', description: it.description || '', location: it.location || '', start: it.start, end: it.end };
      if (it.recurrence) body.recurrence = it.recurrence;
      await api(`/calendars/${enc(dest.calId)}/events`, { method: 'POST', body }, to);
      try { await api(`/calendars/${enc(src.calId)}/events/${enc(src.eventId)}`, { method: 'DELETE' }, from); }
      catch (e) { if (e.status !== 404 && e.status !== 410) throw e; }
    }
    feed = feed.filter((x) => !(x.ev && x.ev.gcal && x.ev.gcal.eventId === src.eventId && x.ev.gcal.calId === src.calId));
    feedAt = Date.now();
    await pull(); saveCache(); shareFeed(); emit();
  }
  // 予定を足せる Googleカレンダー（書きこめるもの。「航海日誌」カレンダーはのぞく）：[{ account, calId, name, color, primary, shown }]
  function writableCalendars() {
    const out = [];
    cfg.accounts.forEach((a) => (rtOf(a.email).calendars || []).forEach((c) => {
      if (!c.canEdit || c.id === st.calId || c.name === '航海日誌' || isTaskCal(c)) return;
      out.push({ account: a.email, calId: c.id, name: c.name, color: c.color, primary: !!c.primary, shown: (a.selected || []).includes(c.id) });
    }));
    return out;
  }
  async function deleteGoogleEvent(f) {
    await ensureTokenFor(f.account || mainEmail());
    try { await api(`/calendars/${encodeURIComponent(f.calId)}/events/${encodeURIComponent(f.eventId)}`, { method: 'DELETE' }, f.account || mainEmail()); }
    catch (e) { if (e.status !== 404 && e.status !== 410) throw e; }
    feed = feed.filter((x) => !(x.ev && x.ev.gcal && x.ev.gcal.eventId === f.eventId && x.ev.gcal.calId === f.calId));
    feedAt = Date.now(); shareFeed(); saveCache(); emit();
  }

  // ---------- ほかの端末と、設定・読んだ予定を分け合う（sync.js の Firestore。ログインしていて同期がオンのとき）----------
  function hookShared() {
    if (!window.VoyageSync || !window.VoyageSync.onExtra) return false;
    window.VoyageSync.onExtra('gcalCfg', (v) => {
      if (!v || !(v.at > (cfg.at || 0)) || !Array.isArray(v.accounts)) return;
      const wasOn = cfg.on;
      cfg = { on: !!v.on, accounts: v.accounts.filter((a) => a && a.email).map((a) => ({ email: a.email, selected: a.selected || [] })), at: v.at };
      ls.set(K.cfg, cfg);
      emit();
      if (cfg.on) setTimeout(() => sync(false), wasOn ? 1500 : 500);
    });
    window.VoyageSync.onExtra('gcalFeed', (v) => {
      // この端末でつなげていないアカウントの分・ほかの端末があとで読んだ分を出す
      if (v && v.at > feedAt) takeSharedFeed(v);
    });
    return true;
  }
  if (!hookShared()) window.addEventListener('load', hookShared);

  let pushTimer = null;
  window.KoukaiGcal = {
    subscribe(fn) { listeners.add(fn); emit(); fn({ ...st, feedItems: st.on ? feed : [] }); return () => listeners.delete(fn); },
    state: () => ({ ...st }),
    // VoyageLog から：今の予定を読む関数と、Google で変わった予定を入れる関数（persist）
    attach(fn, applyFn) { getEvents = fn; if (applyFn) applyEvents = applyFn; if (cfg.on) setTimeout(() => sync(false), 1500); },
    changed() { if (!cfg.on) return; clearTimeout(pushTimer); pushTimer = setTimeout(() => sync(false), 4000); },
    // ✅ やること：VoyageLog から、今のタスクを読む関数と入れる関数。taskChanged は、画面でタスクを変えたとき（Google から来たタスクだけ）
    attachTasks(fn, applyFn) { getTasks = fn; applyTasks = applyFn; },
    taskChanged(id) { if (!cfg.on || !st.taskCal || !String(id).startsWith('gt_')) return; clearTimeout(pushTimer); pushTimer = setTimeout(() => sync(false), 800); },
    createTaskCalendar, isTaskCal,
    // つなぐ（ボタンから：許可の画面を出す）・切る
    connect() { cfg.on = true; saveCfg(); emit(); return sync(true); },
    disconnect() { cfg.on = false; saveCfg(); st.error = ''; Object.keys(tokens).forEach(dropToken); emit(); },
    syncNow() { return sync(true); },
    // ほかの Google アカウントを足す（アカウントを選ぶ画面）
    async addAccount() {
      cfg.on = true;
      const tok = await fetchToken('', true, true);
      const before = cfg.accounts.length;
      const email = await adopt(tok, true);
      emit();
      sync(false);
      return { email, added: cfg.accounts.length > before };
    },
    removeAccount(email) {
      if (email === mainEmail()) return;
      cfg.accounts = cfg.accounts.filter((a) => a.email !== email); dropToken(email); delete rt[email];
      feed = feed.filter((x) => !(x.ev && x.ev.gcal && x.ev.gcal.account === email)); feedAt = Date.now();
      saveCfg(); saveCache(); shareFeed(); emit();
    },
    setSelected(email, ids) {
      const a = cfg.accounts.find((x) => x.email === email); if (!a) return;
      a.selected = ids; saveCfg(); emit(); return sync(false);
    },
    saveGoogleEvent, deleteGoogleEvent, createGoogleEvent, moveGoogleEvent, writableCalendars,
    _toGoogle: toGoogle, _fromGoogle: fromGoogle, _fromGoogleOwn: fromGoogleOwn, _gid: gid,
  };

  // 開いている間は5分ごと（Google で直した分が届くように）。アプリに戻ったときも（前の同期から2分たっていれば）
  setInterval(() => { if (cfg.on && document.visibilityState === 'visible') sync(false); }, 5 * 60000);
  document.addEventListener('visibilitychange', () => {
    if (cfg.on && document.visibilityState === 'visible' && Date.now() - st.lastSync > 2 * 60000) sync(false);
  });
  emit();
})();
