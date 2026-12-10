// --- すするanki と同期（Firebase）---
// すするanki のカレンダーと、同じアカウント（Google・メール）で予定を同期する。
// ・Firestore の susuru_anki_cal/{uid} = { events: { id: 予定 }, updatedAt } を、両方のアプリが読み書きする
// ・予定の形はこのアプリの形（title, date, allDay, startTime, endTime, location, notes, recurrence, excludedDates）に、
//   at（変えた時刻）と、すするanki の分（type：テスト・授業など、end：何日か続く予定の最後の日）を足したもの
// ・新しく変えた方（at が大きい方）を使う。消した予定は { deleted: true, at } で知らせる
// ・ログインすると同期する（はじめからオン。「同期する」を外した端末は、この端末の中だけ）。同じアカウントのほかの端末（スマホ・パソコン・アプリ）にも届く
// ・オフラインで変えた分は Firestore がこの端末に覚えておき（enablePersistence）、つながったら送る。ページを閉じても、次に開いたときに at で比べて送り直す
// ・この端末のデータがどのアカウントのものかを覚えておき（koukai-nisshi-owner）、別のアカウントでログインしたら、前の人の予定・日記を混ぜない
// ・タスク・目標（planner.js）も、同じ文書の tasks / goals = { id: 中身（消したものは { deleted: true, at }）} に、1つずつ新しい方を使って入れる（attachMap）
// ・できた事日記（diary.js）も、同じ文書の diary = { 'YYYY-MM-DD': { items, anki, at } } に入れる（日ごとに新しい方を使う）
//   すするanki は events しか読まないので、diary を足してもすするanki には影響しない
// ・すする学習（すするanki の study/）の毎日の学習時間 study = { 日付: { ms, subjects } }（すする学習が書く。こちらは読むだけで、できた事日記に出す）
// ・すするanki の毎日の記録 susuru_anki_logs/{日付}_{uid} = { answered: 解いた数, correct: 正解した数 }（すするanki が1問ごとに書く・本人は読める）を
//   読んで、できた事日記の「すするanki でできた単語」に使う（ログインしていれば、同期がオフでも読む。こちらからは書かない）
// ・すするanki の「見るだけ」の予定（anki-feeds.js）：URL で購読したカレンダー（susuru_anki_ical：本人だけ読める・.ics を gzip したもの）と
//   グループの予定（susuru_anki_groups の events：メンバーなら読める）も読んで出す。ログインしていて「出す」がオン（はじめはオン）のとき。こちらからは書かない
(function () {
  const FIREBASE_CONFIG = {
    apiKey: 'AIzaSyAGoYBRoupEFHng_cXoiHmZf9eAlX8ZCHA', authDomain: 'susuruanki.firebaseapp.com',
    projectId: 'susuruanki', storageBucket: 'susuruanki.firebasestorage.app',
    messagingSenderId: '926791749187', appId: '1:926791749187:web:2a96a39d61cbb4d3c7cef6',
  };
  const ON_KEY = 'koukai-nisshi-sync';
  const DEL_KEY = 'koukai-nisshi-deleted';
  const OWNER_KEY = 'koukai-nisshi-owner';
  // budget・income：予定にかかりそうなお金・入るお金（すする帳簿と連携。すするanki は使わない）
  const SHARED = ['title', 'date', 'allDay', 'startTime', 'endTime', 'location', 'notes', 'recurrence', 'excludedDates', 'type', 'end', 'star', 'gcalId', 'budget', 'income', 'bigExam'];

  let auth = null, db = null, user = null, unsub = null, remote = {}, remoteDiary = {}, ready = false, lastError = '';
  let lastSyncAt = 0, pending = false, online = typeof navigator === 'undefined' || navigator.onLine !== false;
  let getLocal = () => [], applyLocal = () => {};
  let getDiary = null, applyDiary = () => {};
  let ankiLogs = {}, ankiUnsub = null, ankiToday = '';
  let studyDays = {}; // ★ すする学習（すするanki の study/）が書く、毎日の学習時間 study = { 'YYYY-MM-DD': { ms, subjects: { 科目: ms } } }。読むだけ
  const FEEDS_ON_KEY = 'koukai-nisshi-feeds-on', FEEDS_CACHE = 'koukai-nisshi-feeds';
  let feedSubs = {}, feedGroups = [], feedUnsubs = [], feedError = '', feedUid = '';
  try { const c = JSON.parse(localStorage.getItem(FEEDS_CACHE) || '{}') || {}; feedSubs = c.subs || {}; feedGroups = c.groups || []; feedUid = c.uid || ''; } catch (e) {}
  let feedList = [];
  const ankiAsked = new Set();
  const listeners = new Set();

  const isOn = () => { try { return localStorage.getItem(ON_KEY) !== '0'; } catch (e) { return true; } };
  const loadDels = () => { try { return JSON.parse(localStorage.getItem(DEL_KEY) || '{}') || {}; } catch (e) { return {}; } };
  const saveDels = (d) => { try { localStorage.setItem(DEL_KEY, JSON.stringify(d)); } catch (e) {} };
  const clean = (o) => JSON.parse(JSON.stringify(o)); // undefined を消す（Firestore は undefined を書けない）

  function state() {
    return {
      available: !!db, on: isOn(), ready, error: lastError,
      user: user ? { name: user.displayName || user.email || '', email: user.email || '' } : null,
      count: Object.values(remote).filter((x) => x && !x.deleted).length,
      diaryDays: Object.values(remoteDiary).filter((x) => x && ((x.items || []).some((t) => t && String(t).trim()) || (x.note && String(x.note).trim()) || (x.anki !== null && x.anki !== undefined))).length,
      taskCount: Object.values((maps.tasks || {}).remote || {}).filter((x) => x && !x.deleted).length,
      goalCount: Object.values((maps.goals || {}).remote || {}).filter((x) => x && !x.deleted).length,
      lastSyncAt, pending, online,
      ankiLogs,
      studyDays,
      feedsOn: feedsOn(),
      feeds: feedsOn() && user ? feedList : [],
      feedInfo: {
        subs: Object.values(feedSubs).map((x) => ({ name: x.name, n: (x.list || []).length, fetchedAt: x.fetchedAt || 0, err: x.err || '' })),
        groups: feedGroups.map((g) => ({ name: g.name, n: Object.values(g.events || {}).filter((e) => e && !e.deleted && e.date).length })),
        error: feedError,
      },
    };
  }
  function emit() { const s = state(); listeners.forEach((fn) => { try { fn(s); } catch (e) {} }); }

  function toShared(ev) {
    const o = {};
    SHARED.forEach((k) => { if (ev[k] !== undefined) o[k] = ev[k]; });
    o.at = ev.at || 1;
    return clean(o);
  }
  function fromShared(id, r) {
    const ev = { ...r, id };
    delete ev.deleted;
    if (ev.allDay === undefined) ev.allDay = !ev.startTime;
    if (!ev.startTime) ev.startTime = '09:00';
    if (!ev.endTime) ev.endTime = ev.startTime;
    ev.location = ev.location || '';
    ev.notes = ev.notes || '';
    ev.recurrence = ev.recurrence && ev.recurrence.freq && ev.recurrence.freq !== 'none' ? ev.recurrence : null;
    ev.excludedDates = ev.excludedDates || [];
    return ev;
  }

  // 向こうの方が新しい予定をこちらに入れて、こちらの方が新しい予定を向こうに書く
  function merge() {
    const local = getLocal();
    const next = local.slice();
    const dels = loadDels();
    let changed = false;
    Object.entries(remote).forEach(([id, r]) => {
      if (!r) return;
      const i = next.findIndex((e) => e.id === id);
      const lAt = i >= 0 ? (next[i].at || 0) : (dels[id] || 0);
      if ((r.at || 0) <= lAt) return;
      if (r.deleted) { if (i >= 0) { next.splice(i, 1); changed = true; } dels[id] = r.at; }
      else { const ev = fromShared(id, r); if (i >= 0) next[i] = ev; else next.push(ev); delete dels[id]; changed = true; }
    });
    saveDels(dels);
    if (changed) applyLocal(next);
    push(next);
  }
  function push(list) {
    if (!ready || !user || !isOn() || !db) return;
    const up = {};
    (list || getLocal()).forEach((ev) => {
      const r = remote[ev.id];
      if (r && (r.at || 0) >= (ev.at || 1)) return;
      up[ev.id] = toShared(ev);
    });
    Object.entries(loadDels()).forEach(([id, at]) => {
      const r = remote[id];
      if (r && !r.deleted && (r.at || 0) < at) up[id] = { deleted: true, at };
    });
    if (!Object.keys(up).length) return;
    db.collection('susuru_anki_cal').doc(user.uid).set({ events: up, updatedAt: Date.now() }, { merge: true })
      .catch((e) => { lastError = e.code || e.message; emit(); });
  }
  // できた事日記：向こうの方が新しい日をこちらに入れて、こちらの方が新しい日を向こうに書く
  function mergeDiary() {
    if (!getDiary) return;
    const local = getDiary();
    const next = { ...local };
    let changed = false;
    Object.entries(remoteDiary).forEach(([day, r]) => {
      if (!r || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return;
      if ((r.at || 0) <= ((next[day] && next[day].at) || 0)) return;
      next[day] = r; changed = true;
    });
    if (changed) applyDiary(next);
    pushDiary(next);
  }
  function pushDiary(map) {
    if (!ready || !user || !isOn() || !db || !getDiary) return;
    const up = {};
    Object.entries(map || getDiary()).forEach(([day, e]) => {
      if (!e || !e.at) return;
      const r = remoteDiary[day];
      if (r && (r.at || 0) >= e.at) return;
      up[day] = clean({ items: e.items || [], anki: e.anki === undefined ? null : e.anki, ankiAuto: e.ankiAuto, note: e.note || '', at: e.at });
    });
    if (!Object.keys(up).length) return;
    db.collection('susuru_anki_cal').doc(user.uid).set({ diary: up, updatedAt: Date.now() }, { merge: true })
      .catch((e) => { lastError = e.code || e.message; emit(); });
  }

  // すするanki の毎日の記録：今日の分はずっと見ておき（解くたびに増える）、ほかの日は頼まれたら1回読む
  function localDay() {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }
  function setAnkiLog(day, data) {
    const v = data ? { answered: data.answered || 0, correct: data.correct || 0 } : { answered: 0, correct: 0 };
    const o = ankiLogs[day];
    if (o && o.answered === v.answered && o.correct === v.correct) return;
    ankiLogs = { ...ankiLogs, [day]: v };
    emit();
  }
  function watchAnkiToday() {
    if (!user || !db) return;
    const day = localDay();
    if (ankiUnsub && ankiToday === day) return;
    if (ankiUnsub) { try { ankiUnsub(); } catch (e) {} }
    ankiToday = day;
    ankiUnsub = db.collection('susuru_anki_logs').doc(`${day}_${user.uid}`)
      .onSnapshot((snap) => setAnkiLog(day, snap.exists ? snap.data() : null), () => {});
  }
  function stopAnki() {
    if (ankiUnsub) { try { ankiUnsub(); } catch (e) {} ankiUnsub = null; }
    ankiToday = ''; ankiLogs = {}; ankiAsked.clear();
  }
  function askAnkiDay(day) {
    if (!user || !db || !/^\d{4}-\d{2}-\d{2}$/.test(day || '')) return;
    if (day === localDay()) { watchAnkiToday(); return; }
    if (ankiAsked.has(day) || day > localDay()) return;
    ankiAsked.add(day);
    db.collection('susuru_anki_logs').doc(`${day}_${user.uid}`).get()
      .then((snap) => setAnkiLog(day, snap.exists ? snap.data() : null), () => { ankiAsked.delete(day); });
  }

  // すするanki の見るだけの予定（URL で購読したカレンダー・グループの予定）
  function feedsOn() { try { return localStorage.getItem(FEEDS_ON_KEY) !== '0'; } catch (e) { return true; } }
  function rebuildFeeds(save) {
    const list = [];
    Object.entries(feedSubs).forEach(([sid, x]) => (x.list || []).forEach((it) => list.push({ id: `s${sid}_${it.id}`, ev: it.ev, source: { kind: 'sub', name: x.name || 'カレンダー', key: 'sub:' + sid } })));
    if (typeof ankiGroupFeedList === 'function') ankiGroupFeedList(feedGroups).forEach((it) => list.push(it));
    feedList = list;
    if (save && user) { try { localStorage.setItem(FEEDS_CACHE, JSON.stringify({ uid: user.uid, subs: feedSubs, groups: feedGroups })); } catch (e) {} }
    emit();
  }
  async function gunzipText(u8) {
    if (typeof DecompressionStream === 'undefined') throw new Error('この端末では読めません');
    return new Response(new Blob([u8]).stream().pipeThrough(new DecompressionStream('gzip'))).text();
  }
  function stopFeeds() { feedUnsubs.forEach((u) => { try { u(); } catch (e) {} }); feedUnsubs = []; }
  let feedWait = null;
  function startFeeds() {
    stopFeeds();
    feedError = '';
    if (feedWait) { clearTimeout(feedWait); feedWait = null; }
    if (!user || !db || !feedsOn()) { emit(); return; }
    // anki-feeds.js（text/babel）は、このファイルより後に読み込まれるので、できるまで待つ
    if (typeof ankiParseIcs !== 'function' || typeof ankiGroupFeedList !== 'function') { feedWait = setTimeout(startFeeds, 200); return; }
    const uid = user.uid;
    feedUnsubs.push(db.collection('susuru_anki_ical').where('uid', '==', uid).onSnapshot(async (snap) => {
      const next = {};
      for (const d of snap.docs) {
        const x = d.data(), sid = x.sid || d.id, old = feedSubs[sid];
        // 前に読んだものから変わっていなければ、そのまま使う
        if (old && old.fetchedAt === (x.fetchedAt || 0) && old.list) { next[sid] = { ...old, name: x.name || old.name }; continue; }
        const item = { name: x.name || 'カレンダー', fetchedAt: x.fetchedAt || 0, list: old ? old.list : [], err: '' };
        if (x.gz) {
          try {
            const u8 = typeof x.gz.toUint8Array === 'function' ? x.gz.toUint8Array() : x.gz;
            item.list = ankiParseIcs(await gunzipText(u8));
          } catch (e) { item.err = e.message || String(e); }
        } else item.err = x.err || 'まだ読めていません（すするanki で開くと読みます）';
        next[sid] = item;
      }
      if (!user || user.uid !== uid) return;
      feedSubs = next; rebuildFeeds(true);
    }, (e) => { feedError = e.code || e.message; emit(); }));
    feedUnsubs.push(db.collection('susuru_anki_groups').where('members', 'array-contains', uid).onSnapshot((snap) => {
      feedGroups = snap.docs.map((d) => { const g = d.data(); return { id: d.id, name: g.name || 'グループ', events: g.events || {} }; });
      rebuildFeeds(true);
    }, (e) => { feedError = e.code || e.message; emit(); }));
  }

  // ---- タスク・目標：{ id: 中身 } を1つずつ（at の大きい方）まぜる ----
  const MAP_NAMES = ['tasks', 'goals'];
  const maps = {}; // name → { get, apply, remote }
  MAP_NAMES.forEach((n) => { maps[n] = { get: null, apply: () => {}, remote: {} }; });
  function mergeMap(name) {
    const m = maps[name]; if (!m.get) return;
    const local = m.get(); const next = { ...local }; let changed = false;
    Object.entries(m.remote).forEach(([id, r]) => {
      if (!r || typeof r !== 'object') return;
      if ((r.at || 0) <= ((next[id] && next[id].at) || 0)) return;
      next[id] = r; changed = true;
    });
    if (changed) m.apply(next);
    pushMap(name, next);
  }
  function pushMap(name, map) {
    const m = maps[name];
    if (!ready || !user || !isOn() || !db || !m.get) return;
    const up = {};
    Object.entries(map || m.get()).forEach(([id, v]) => {
      if (!v || !v.at) return;
      const r = m.remote[id];
      if (r && (r.at || 0) >= v.at) return;
      const o = { ...v }; delete o.id;
      up[id] = clean(o);
    });
    if (!Object.keys(up).length) return;
    db.collection('susuru_anki_cal').doc(user.uid).set({ [name]: up, updatedAt: Date.now() }, { merge: true })
      .catch((e) => { lastError = e.code || e.message; emit(); });
  }

  // ---- そのほかの設定など（Googleカレンダーの設定 gcalCfg・読んだ予定 gcalFeed）：文書の1つの項目を、まるごと入れかえる ----
  const EXTRA_NAMES = ['gcalCfg', 'gcalFeed', 'evAlarms', 'bigExams']; // evAlarms：予定のアラーム（event-alarms.js）
  const extras = {}, extraFns = {};
  function noteExtra(name, v) {
    const old = extras[name];
    if (v === undefined || (old && v && old.at === v.at)) return;
    extras[name] = v;
    (extraFns[name] || []).forEach((fn) => { try { fn(v); } catch (e) {} });
  }

  function start() {
    if (unsub) { try { unsub(); } catch (e) {} unsub = null; }
    ready = false; remote = {}; remoteDiary = {}; studyDays = {}; lastError = '';
    MAP_NAMES.forEach((n) => { maps[n].remote = {}; });
    if (!user || !isOn() || !db) { emit(); return; }
    const uid = user.uid;
    let first = true;
    // includeMetadataChanges：送った分がサーバーに届いたとき（pending が消えたとき）にも知らせてもらう
    unsub = db.collection('susuru_anki_cal').doc(uid).onSnapshot({ includeMetadataChanges: true }, (snap) => {
      if (!user || user.uid !== uid) return;
      remote = (snap.exists && snap.data().events) || {};
      remoteDiary = (snap.exists && snap.data().diary) || {};
      studyDays = (snap.exists && snap.data().study) || {};
      MAP_NAMES.forEach((n) => { maps[n].remote = (snap.exists && snap.data()[n]) || {}; });
      EXTRA_NAMES.forEach((n) => noteExtra(n, snap.exists ? snap.data()[n] : undefined));
      const meta = snap.metadata || {};
      pending = !!meta.hasPendingWrites;
      if (!meta.fromCache && !pending) lastSyncAt = Date.now();
      ready = true; lastError = '';
      if (first) {
        first = false;
        // 前に別のアカウントで同期していたデータなら、そのアカウントの分は混ぜずに、このアカウントのデータにする
        let owner = '';
        try { owner = localStorage.getItem(OWNER_KEY) || ''; } catch (e) {}
        if (owner && owner !== uid) {
          saveDels({});
          applyLocal([]);
          if (getDiary) applyDiary({});
          MAP_NAMES.forEach((n) => { if (maps[n].get) maps[n].apply({}); });
        }
        try { localStorage.setItem(OWNER_KEY, uid); } catch (e) {}
      }
      merge(); mergeDiary(); MAP_NAMES.forEach(mergeMap); emit();
      // すする帳簿の連携コード：この端末で入れたばかり（まだアカウントに書いていない）なら書く。そうでなければアカウントのものを使う
      if (!meta.fromCache && window.KashikariLink) {
        const kc = snap.exists ? snap.data().kashikari : undefined;
        let dirty = false; try { dirty = localStorage.getItem(KASHIKARI_DIRTY) === '1'; } catch (e) {}
        const local = window.KashikariLink.state().code;
        if (dirty || (kc === undefined && local)) setKashikari(local);
        else if (typeof kc === 'string') window.KashikariLink.adopt(kc);
      }
    }, (e) => { ready = false; lastError = e.code || e.message; emit(); });
    emit();
  }

  // Android アプリ：ブラウザでログインして戻ってきたら、アプリが受け取ったトークンでログインする
  // （アプリが裏で閉じられて開き直したときも、ページを開いたときにここで受け取る）
  function takeNativeLogin() {
    const A = window.KoukaiApp;
    if (!A || !A.takeLogin || !auth) return;
    let t = null;
    try { t = JSON.parse(A.takeLogin() || 'null'); } catch (e) { t = null; }
    if (!t) return;
    const wait = window.__koukaiNativeLogin; window.__koukaiNativeLogin = null;
    if (!t.idToken) {
      if (!wait) return;
      const err = new Error(t.kind === 'cancel'
        ? `ログインしませんでした。アカウントを選んだのに戻ってきたときは「ブラウザでログイン」を試してください（${t.error || ''}）`
        : `アカウントを選ぶ画面でログインできませんでした。「ブラウザでログイン」を試してください（${t.error || ''}）`);
      err.code = t.kind === 'cancel' ? 'app/cancelled' : 'app/sign-in-failed';
      wait.reject(err);
      return;
    }
    auth.signInWithCredential(firebase.auth.GoogleAuthProvider.credential(t.idToken, t.accessToken || null))
      .then((r) => { if (wait) wait.resolve(r); },
        (e) => { if (wait) wait.reject(e); else { lastError = e.code || e.message; emit(); } });
  }
  window.__koukaiLoginArrived = takeNativeLogin;

  function init() {
    if (!window.firebase || !firebase.initializeApp) return;
    try {
      if (!firebase.apps.length) firebase.initializeApp(FIREBASE_CONFIG);
      auth = firebase.auth(); db = firebase.firestore();
      // オフラインで変えた分を、ページを閉じても覚えておく（ほかのタブとも分け合う）。使えない端末では、いつもの（メモリーの中）まま
      try { if (db.enablePersistence) db.enablePersistence({ synchronizeTabs: true }).catch(() => {}); } catch (e) {}
      window.addEventListener('online', () => { online = true; emit(); });
      window.addEventListener('offline', () => { online = false; emit(); });
      auth.onAuthStateChanged((u) => {
        user = u; stopAnki(); if (u) watchAnkiToday();
        // 別のアカウントになった・ログアウトしたら、前の人の見るだけの予定は消す
        if (!u || feedUid !== u.uid) { feedSubs = {}; feedGroups = []; feedUid = u ? u.uid : ''; try { localStorage.removeItem(FEEDS_CACHE); } catch (e) {} }
        startFeeds(); rebuildFeeds(false); start();
      });
      // 日付が変わったら、新しい今日の記録を見る（アプリを開いたままでも）
      setInterval(() => { if (user && ankiToday && ankiToday !== localDay()) watchAnkiToday(); }, 60000);
      auth.getRedirectResult().catch(() => {});
      takeNativeLogin();
    } catch (e) { lastError = e.message; }
  }

  // すする帳簿の連携コードをアカウントに覚える（ログインしていなければ、次にログインしたときに書く）
  const KASHIKARI_DIRTY = 'koukai-nisshi-kashikari-dirty';
  function setKashikari(code) {
    if (!user || !db || !isOn()) { try { localStorage.setItem(KASHIKARI_DIRTY, '1'); } catch (e) {} return; }
    db.collection('susuru_anki_cal').doc(user.uid).set({ kashikari: code || '', updatedAt: Date.now() }, { merge: true })
      .then(() => { try { localStorage.removeItem(KASHIKARI_DIRTY); } catch (e) {} }, () => { try { localStorage.setItem(KASHIKARI_DIRTY, '1'); } catch (e) {} });
  }

  window.VoyageSync = {
    setKashikari,
    // アプリ（VoyageLog.jsx）から：今の予定を読む関数と、予定を入れかえる関数
    attach(getFn, applyFn) { getLocal = getFn; applyLocal = applyFn; if (ready) merge(); },
    // 保存の前に呼ぶ：変わった予定に at を付け、消えた予定を覚える。at を付けた一覧を返す
    stamp(prev, next) {
      const prevById = Object.fromEntries((prev || []).map((e) => [e.id, e]));
      const now = Date.now();
      const out = next.map((ev) => {
        const p = prevById[ev.id];
        const same = p && JSON.stringify({ ...p, at: 0 }) === JSON.stringify({ ...ev, at: 0 });
        return same ? ev : { ...ev, at: now };
      });
      const ids = new Set(next.map((e) => e.id));
      const dels = loadDels();
      (prev || []).forEach((e) => { if (!ids.has(e.id)) dels[e.id] = now; });
      saveDels(dels);
      return out;
    },
    push,
    // できた事日記（diary.js）：今の日記を読む関数と、日記を入れかえる関数
    attachDiary(getFn, applyFn) { getDiary = getFn; applyDiary = applyFn; if (ready) mergeDiary(); },
    // タスク・目標（planner.js）：name は 'tasks' か 'goals'
    attachMap(name, getFn, applyFn) { const m = maps[name]; if (!m) return; m.get = getFn; m.apply = applyFn; if (ready) mergeMap(name); },
    pushMap(name, map) { if (maps[name]) pushMap(name, map); },
    // gcal.js から：Googleカレンダーの設定・読んだ予定を、ほかの端末と分け合う（{ at, ... } の形。at の新しい方）
    onExtra(name, fn) { (extraFns[name] = extraFns[name] || []).push(fn); if (extras[name] !== undefined) { try { fn(extras[name]); } catch (e) {} } },
    putExtra(name, value) {
      if (!EXTRA_NAMES.includes(name) || !ready || !user || !isOn() || !db) return false;
      extras[name] = value;
      db.collection('susuru_anki_cal').doc(user.uid).set({ [name]: value, updatedAt: Date.now() }, { mergeFields: [name, 'updatedAt'] })
        .catch((e) => { lastError = e.code || e.message; emit(); });
      return true;
    },
    blob(u8) { return firebase.firestore.Blob.fromUint8Array(u8); },
    getExtra(name) { return extras[name]; },
    extrasReady() { return !!(ready && user && isOn() && db); },
    pushDiary,
    // すするanki のその日の記録（{ answered, correct }）を読む。届いたら subscribe の state.ankiLogs に入る
    askAnkiDay,
    subscribe(fn) { listeners.add(fn); fn(state()); return () => listeners.delete(fn); },
    state,
    setOn(on) { try { localStorage.setItem(ON_KEY, on ? '1' : '0'); } catch (e) {} start(); },
    // すするanki の見るだけの予定（URL で購読・グループ）を出すか
    setFeedsOn(on) { try { localStorage.setItem(FEEDS_ON_KEY, on ? '1' : '0'); } catch (e) {} startFeeds(); },
    async signInGoogle() {
      if (!auth) throw new Error('Firebase を読み込めませんでした');
      // Android アプリ（WebView）の中では Google がログインを許さないので、アプリがアカウントを選ぶ画面を出す
      // （1.0.0 のアプリの googleSignIn は、ブラウザでログインして戻ってくる app-login.html）
      if (window.KoukaiApp && window.KoukaiApp.googleSignIn) {
        return new Promise((resolve, reject) => {
          window.__koukaiNativeLogin = { resolve, reject };
          window.KoukaiApp.googleSignIn();
        });
      }
      const p = new firebase.auth.GoogleAuthProvider();
      p.setCustomParameters({ prompt: 'select_account' });
      try { await auth.signInWithPopup(p); }
      catch (e) {
        if (/popup|operation-not-supported|web-storage/.test(e.code || '')) return auth.signInWithRedirect(p);
        throw e;
      }
    },
    // Android アプリ：アカウントを選ぶ画面でうまくいかないときに、ブラウザでログインして戻ってくる（app-login.html）
    canBrowserSignIn() { return !!(window.KoukaiApp && window.KoukaiApp.googleSignInBrowser); },
    async signInGoogleBrowser() {
      if (!auth) throw new Error('Firebase を読み込めませんでした');
      return new Promise((resolve, reject) => {
        window.__koukaiNativeLogin = { resolve, reject };
        window.KoukaiApp.googleSignInBrowser();
      });
    },
    async signInEmail(email, pw) { if (!auth) throw new Error('Firebase を読み込めませんでした'); return auth.signInWithEmailAndPassword(email, pw); },
    async signOut() {
      if (auth) await auth.signOut();
      try { if (window.KoukaiApp && window.KoukaiApp.signOutGoogle) window.KoukaiApp.signOutGoogle(); } catch (e) {}
    },
  };
  init();
})();
