// --- ★ 大事な予定（あと何日）---
// 依存: date-utils.js (todayKey, addDaysToKey, parseDateKey), recurrence.js (expandEventOccurrences, eventSpanDays), anki-feeds.js (ankiFeedOccurrences)
// ・予定の star: true が「★ 重要な予定」。すするanki とも同期する（sync.js の SHARED・すするanki の calToShared/calFromShared）
// ・その予定のこれからの回（繰り返しなら、いちばん近い回。何日か続く予定の途中なら「期間中」）を、近い順に並べる
// ・ウィジェットには、1つの予定につき3回ぶんまで渡す（日付が変わって1回目が終わっても、ウィジェットが次の回を出せるように）
// ・🎓 重要な試験（入試・共通テストなど）：自分の予定は bigExam: true（すするanki とも同期する）。見るだけの予定（Google・すするanki のリンクなど）は
//   BigExams（ほかの端末と同じ：Firestore の bigExams）に印を付ける。★ を付けていなくても「★ 大事な予定」に出て、いつもいちばん上（試験の中は日付順）

// 見るだけの予定の「重要な試験」の印：{ events: { 予定の key: 1 }, at }（localStorage・Firestore の bigExams）
const BigExams = (function () {
  const KEY = 'koukai-nisshi-bigexams';
  let cfg = { events: {}, at: 0 };
  try { const v = JSON.parse(localStorage.getItem(KEY) || 'null'); if (v && v.events) cfg = v; } catch (e) {}
  const fns = new Set();
  const emit = () => fns.forEach((f) => { try { f(); } catch (e) {} });
  function share() {
    const V = window.VoyageSync;
    if (!V || !V.putExtra || !V.extrasReady || !V.extrasReady() || !cfg.at) return;
    const r = V.getExtra('bigExams');
    if (r && r.at >= cfg.at) return;
    V.putExtra('bigExams', { events: cfg.events, at: cfg.at });
  }
  function hook() {
    const V = window.VoyageSync;
    if (!V || !V.onExtra) return false;
    V.onExtra('bigExams', (v) => {
      if (v && v.at > cfg.at && v.events) { cfg = { events: v.events, at: v.at }; try { localStorage.setItem(KEY, JSON.stringify(cfg)); } catch (e) {} emit(); }
      else share();
    });
    if (V.subscribe) V.subscribe(() => setTimeout(share, 0));
    return true;
  }
  if (!hook()) window.addEventListener('load', hook);
  return {
    subscribe(f) { fns.add(f); return () => fns.delete(f); },
    has: (key) => !!cfg.events[key],
    set(key, on) {
      const e = { ...cfg.events }; if (on) e[key] = 1; else delete e[key];
      cfg = { events: e, at: Date.now() };
      try { localStorage.setItem(KEY, JSON.stringify(cfg)); } catch (e2) {}
      share(); emit();
    },
  };
})();
// 見るだけの予定の key（Google の繰り返しの予定は、もとの予定で。event-alarms.js の evAlarmEventKey と同じ）
function starFeedKey(id, ev) {
  const g = ev && ev.gcal;
  return g && g.series && g.calId ? `gc_${g.calId}_${g.series}` : String(id || '');
}
// その予定（カレンダーの1回ぶん occurrence・自分の予定）は「重要な試験」か
function isBigExam(occ) {
  if (!occ) return false;
  if (!occ.readOnly) return !!occ.bigExam;
  return BigExams.has(starFeedKey(occ.masterId || occ.id, occ));
}

const STAR_HORIZON_DAYS = 400; // 1年ちょっと先まで見る（毎年の予定も次の回が見つかるように）

// [{ id, n: 名前, i: 印, d: その回のはじめの日, e2: 最後の日（1日だけなら ''）, s: 開始時刻（終日なら ''）, ro: 見るだけの予定か, x: 重要な試験なら 1 }]
// 並び：重要な試験（日付順）→ ほかの ★（日付順）
function starInstances(events, feeds, today, perEvent) {
  const t = today || todayKey();
  const from = addDaysToKey(t, -400), to = addDaysToKey(t, STAR_HORIZON_DAYS);
  const icons = typeof TYPE_ICONS !== 'undefined' ? TYPE_ICONS : {};
  const out = [], count = {}, seen = new Set();
  const take = (o, ro, x) => {
    const d = o.instanceDate || o.occurrenceDate;
    const last = o.spanEnd && o.spanEnd > d ? o.spanEnd : d;
    if (last < t) return;
    const key = o.masterId + '|' + d;
    if (seen.has(key)) return;
    if ((count[o.masterId] || 0) >= perEvent) return;
    seen.add(key); count[o.masterId] = (count[o.masterId] || 0) + 1;
    out.push({ id: o.masterId, n: o.title || '', i: x ? '🎓' : icons[o.type] || '', d, e2: last > d ? last : '', s: o.allDay ? '' : (o.startTime || ''), ro: !!ro, ...(x ? { x: 1 } : {}) });
  };
  (events || []).filter((e) => e && (e.star || e.bigExam)).forEach((ev) => {
    // 何日か続く予定の途中も拾えるように、日数ぶん前から見る
    const span = typeof eventSpanDays === 'function' ? eventSpanDays(ev) : 0;
    let occ = [];
    try { occ = expandEventOccurrences(ev, addDaysToKey(t, -span), to); } catch (e) { occ = []; }
    occ.sort((a, b) => a.occurrenceDate.localeCompare(b.occurrenceDate)).forEach((o) => take(o, false, !!ev.bigExam));
  });
  const starFeeds = (feeds || []).filter((f) => f && f.ev && (f.ev.star || BigExams.has(starFeedKey(f.id, f.ev))));
  if (starFeeds.length && typeof ankiFeedOccurrences === 'function') {
    ankiFeedOccurrences(starFeeds, from, to).sort((a, b) => a.occurrenceDate.localeCompare(b.occurrenceDate)).forEach((o) => take(o, true, isBigExam(o)));
  }
  return out.sort((a, b) => (b.x || 0) - (a.x || 0) || a.d.localeCompare(b.d) || (a.s || '').localeCompare(b.s || ''));
}

// 画面の一覧：1つの予定につき、いちばん近い回だけ
function starUpcoming(events, feeds, today) {
  return starInstances(events, feeds, today, 1);
}

// 「あと何日」の言い方（ウィジェットの StarWidget.java と同じ）
function starLeftText(item, today) {
  const t = today || todayKey();
  const days = (a, b) => { const x = parseDateKey(a), y = parseDateKey(b); return Math.round((new Date(y.year, y.month, y.day) - new Date(x.year, x.month, x.day)) / 86400000); };
  if (item.d <= t && item.e2 && item.e2 >= t) return item.d === t ? '今日から' : '期間中';
  const n = days(t, item.d);
  return n <= 0 ? '今日' : n === 1 ? '明日' : `あと${n}日`;
}
