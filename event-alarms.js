// --- 🔔 予定のアラーム（自分の予定・すするanki のグループ・すするanki の URL で購読したカレンダー・Googleカレンダー・すする帳簿）---
// 依存: date-utils.js (todayKey, addDaysToKey, parseDateKey, pad), recurrence.js (expandEventOccurrences), anki-feeds.js (ankiFeedOccurrences)
// ・何分前に鳴らすか（ほかの端末と同じ）：
//     rules  = { 予定のもと（source）の key: 分 }          … そのもとの予定は、みんなこの分だけ前に鳴らす（無い＝鳴らさない）
//     events = { 予定の key: 分（-1 ＝ この予定は鳴らさない）} … 1つの予定だけ、もとの設定とちがう分にする
//     allDay = 'HH:MM'                                       … 終日の予定は、この時刻を始まりとみる（「1日前」なら前の日のこの時刻）
//   localStorage の koukai-nisshi-ev-alarms と、ログインして同期がオンなら Firestore の susuru_anki_cal/{uid} の evAlarms（at の新しい方）
// ・この端末で鳴らすか（端末ごと。ほかの端末には送らない）：localStorage の koukai-nisshi-ev-alarms-device = { on, mute: { key: true } }
// ・鳴らすのは、タスクのアラームと同じしくみ（app-bridge.js の koukaiSetAlarms）：Android アプリは閉じていても、
//   iOS のアプリ（すするアプリ）は通知で、ブラウザは開いている間だけ
// ・予定のもとの key：own（航海日誌・すするanki の自分の予定）、group:グループ、sub:購読したカレンダー、gcal:カレンダー、kashikari

const EV_ALARM_KEY = 'koukai-nisshi-ev-alarms';
const EV_ALARM_DEVICE_KEY = 'koukai-nisshi-ev-alarms-device';
const EV_ALARM_DAYS = 14; // 14日先まで入れておく（開くたび・1時間ごとに入れ直す）
const EV_ALARM_CHOICES = [
  [0, '始まる時刻'], [5, '5分前'], [10, '10分前'], [15, '15分前'], [30, '30分前'],
  [60, '1時間前'], [120, '2時間前'], [180, '3時間前'], [1440, '1日前'], [2880, '2日前'],
];

function evAlarmLabel(m) {
  if (m === null || m === undefined || m < 0) return '鳴らさない';
  const c = EV_ALARM_CHOICES.find(([v]) => v === m);
  if (c) return c[1];
  if (m % 1440 === 0) return `${m / 1440}日前`;
  if (m % 60 === 0) return `${m / 60}時間前`;
  if (m > 60) return `${Math.floor(m / 60)}時間${m % 60}分前`;
  return `${m}分前`;
}

// 予定（カレンダーの1回ぶん occurrence）→ もとの key・名前
function evAlarmSource(occ) {
  const s = occ && occ.readOnly ? occ.source || {} : null;
  if (!s) return { key: 'own', icon: '⚓', name: '自分の予定（航海日誌・すするanki）' };
  if (s.kind === 'gcal') {
    const cal = (occ.gcal && occ.gcal.calId) || String(occ.masterId || '').replace(/^gc_/, '').replace(/_[^_]*$/, '');
    return { key: s.key || 'gcal:' + cal, icon: '📆', name: `${s.name || cal}（Googleカレンダー）`, color: s.color };
  }
  if (s.kind === 'sub') return { key: s.key || 'sub:' + (s.name || ''), icon: '🔗', name: `${s.name || 'カレンダー'}（すするanki のリンク）` };
  if (s.kind === 'group') return { key: s.key || 'group:' + (s.name || ''), icon: '👪', name: `${s.name || 'グループ'}（すするanki のグループ）` };
  if (s.kind === 'kashikari') return { key: 'kashikari', icon: '💰', name: 'すする帳簿' };
  return { key: (s.kind || 'other') + ':' + (s.name || ''), icon: '📌', name: s.name || 'ほかの予定' };
}
// 1つの予定の key（繰り返しの予定は、どの回も同じ）
const evAlarmEventKey = (occ) => {
  // Google の繰り返しの予定は、回ごとに id がちがうので、もとの予定（series）で見る
  const g = occ && occ.gcal;
  if (g && g.series && g.calId) return `gc_${g.calId}_${g.series}`;
  return String((occ && occ.masterId) || (occ && occ.id) || '');
};

const EvAlarms = (function () {
  const read = (k, d) => { try { const v = JSON.parse(localStorage.getItem(k) || 'null'); return v && typeof v === 'object' ? v : d; } catch (e) { return d; } };
  const write = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} };
  const norm = (c) => ({ rules: (c && c.rules) || {}, events: (c && c.events) || {}, allDay: (c && /^\d{2}:\d{2}$/.test(c.allDay || '') && c.allDay) || '09:00', at: (c && c.at) || 0 });
  let cfg = norm(read(EV_ALARM_KEY, null));
  let dev = { on: true, mute: {}, ...read(EV_ALARM_DEVICE_KEY, {}) };
  const fns = new Set();
  const emit = () => fns.forEach((f) => { try { f(); } catch (e) {} });

  function share() {
    const V = window.VoyageSync;
    if (!V || !V.putExtra || !V.extrasReady || !V.extrasReady() || !cfg.at) return;
    const r = V.getExtra('evAlarms');
    if (r && r.at >= cfg.at) return;
    V.putExtra('evAlarms', { rules: cfg.rules, events: cfg.events, allDay: cfg.allDay, at: cfg.at });
  }
  function save() { cfg.at = Date.now(); write(EV_ALARM_KEY, cfg); share(); emit(); }
  function hook() {
    const V = window.VoyageSync;
    if (!V || !V.onExtra) return false;
    V.onExtra('evAlarms', (v) => {
      if (v && v.at > cfg.at) { cfg = norm(v); write(EV_ALARM_KEY, cfg); emit(); }
      else share(); // この端末の方が新しい（オフラインのときに変えた）：送る
    });
    // ログインしたとき・同期をオンにしたとき：まだ届いていなければ送る
    if (V.subscribe) V.subscribe(() => setTimeout(share, 0));
    return true;
  }
  if (!hook()) window.addEventListener('load', hook);

  return {
    subscribe(f) { fns.add(f); return () => fns.delete(f); },
    cfg: () => cfg,
    device: () => dev,
    // もとの設定（分。null で鳴らさない）
    setRule(key, m) { const r = { ...cfg.rules }; if (m === null || m === undefined) delete r[key]; else r[key] = m; cfg = { ...cfg, rules: r }; save(); },
    // 1つの予定だけ（undefined：もとの設定のまま　null：鳴らさない　数：その分だけ前）
    setEvent(key, m) { const e = { ...cfg.events }; if (m === undefined) delete e[key]; else e[key] = m === null ? -1 : m; cfg = { ...cfg, events: e }; save(); },
    setAllDay(t) { if (/^\d{2}:\d{2}$/.test(t)) { cfg = { ...cfg, allDay: t }; save(); } },
    setDeviceOn(on) { dev = { ...dev, on: !!on }; write(EV_ALARM_DEVICE_KEY, dev); emit(); },
    setDeviceMute(key, mute) { const m = { ...dev.mute }; if (mute) m[key] = true; else delete m[key]; dev = { ...dev, mute: m }; write(EV_ALARM_DEVICE_KEY, dev); emit(); },
    // その予定は何分前に鳴らすか：{ m: 分か null, own: 1つの予定だけの設定か }
    minutesFor(occ) {
      const ek = evAlarmEventKey(occ);
      if (Object.prototype.hasOwnProperty.call(cfg.events, ek)) { const v = cfg.events[ek]; return { m: v < 0 ? null : v, own: true }; }
      const r = cfg.rules[evAlarmSource(occ).key];
      return { m: r === undefined ? null : r, own: false };
    },
  };
})();

// 予定のもとの一覧（設定の画面用）：自分の予定 ＋ 今ある見るだけの予定のもと ＋ 鳴らす設定が残っているもの
function evAlarmSources(feeds) {
  const out = [evAlarmSource(null)], seen = new Set(['own']);
  (feeds || []).forEach((f) => {
    if (!f || !f.ev) return;
    const s = evAlarmSource({ readOnly: true, source: f.source, masterId: f.id, gcal: f.ev.gcal || null });
    if (!seen.has(s.key)) { seen.add(s.key); out.push(s); }
  });
  Object.keys(EvAlarms.cfg().rules).forEach((k) => { if (!seen.has(k)) { seen.add(k); out.push({ key: k, icon: '❔', name: `${k.replace(/^[a-z]+:/, '')}（今は予定がありません）`, gone: true }); } });
  return out;
}

// これから鳴らすアラーム（app-bridge.js の koukaiSetAlarms の形）：[{ id, at, title, body, kind: 'event', date }]
function evAlarmList(events, feeds, nowMs) {
  const dev = EvAlarms.device(), cfg = EvAlarms.cfg();
  if (!dev.on) return [];
  const hasRule = Object.keys(cfg.rules).length || Object.values(cfg.events).some((v) => v >= 0);
  if (!hasRule) return [];
  const now = nowMs || Date.now(), until = now + EV_ALARM_DAYS * 86400000;
  // 「2日前」なども拾えるように、少し先まで予定を見る
  const maxM = Math.max(0, ...Object.values(cfg.rules), ...Object.values(cfg.events));
  const from = todayKey(), to = addDaysToKey(from, EV_ALARM_DAYS + Math.ceil(maxM / 1440) + 1);
  const occs = [];
  (events || []).forEach((ev) => { try { expandEventOccurrences(ev, from, to).forEach((o) => occs.push(o)); } catch (e) {} });
  try { ankiFeedOccurrences(feeds || [], from, to).forEach((o) => occs.push(o)); } catch (e) {}
  const icons = typeof TYPE_ICONS !== 'undefined' ? TYPE_ICONS : {};
  const out = [], seen = new Set();
  occs.forEach((o) => {
    const day = o.instanceDate || o.occurrenceDate;
    if (o.occurrenceDate !== day) return; // 何日か続く予定は、はじめの日だけ
    const src = evAlarmSource(o);
    if (dev.mute[src.key]) return;
    const { m } = EvAlarms.minutesFor(o);
    if (m === null || m === undefined) return;
    const p = parseDateKey(day), hm = (o.allDay || !o.startTime ? cfg.allDay : o.startTime).split(':').map(Number);
    const start = new Date(p.year, p.month, p.day, hm[0] || 0, hm[1] || 0).getTime();
    const at = start - m * 60000;
    if (at <= now - 60000 || at > until) return;
    const id = `ev:${evAlarmEventKey(o)}@${day}`;
    if (seen.has(id)) return; seen.add(id);
    const when = `${p.month + 1}/${p.day} ${o.allDay ? '終日' : o.startTime + (o.endTime && o.endTime !== o.startTime ? '〜' + o.endTime : '')}`;
    out.push({
      id, at, kind: 'event', date: day,
      title: `🔔 ${icons[o.type] ? icons[o.type] + ' ' : ''}${o.title || '（名前なし）'}`,
      body: `${when}（${m ? evAlarmLabel(m) : '今から'}）${o.location ? '・📍 ' + o.location : ''}${src.key === 'own' ? '' : '・' + src.icon + ' ' + (o.source && o.source.name || '')}`,
    });
  });
  return out.sort((a, b) => a.at - b.at).slice(0, 100);
}
