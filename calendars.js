// --- 📚 カレンダーの一覧（横のメニュー）：カレンダーごとの表示オン/オフと、カレンダーごとの .ics 書き出し ---
// 依存: date-utils.js, ics-export.js, event-alarms.js（evAlarmSource：予定のもとの key をアラームと同じにする）
// ・カレンダー = 自分の予定（'own'）・Googleカレンダーの1つ（'gcal:…'）・URL で購読したカレンダー（'sub:…'）・グループ（'group:…'）・すする帳簿（'kashikari'）
// ・表示オフは、この端末だけ（localStorage）。カレンダーと ★ 大事な予定・ウィジェットから外す。アラームは今までどおり（🔔 の画面で止める）

const CAL_HIDDEN_KEY = 'koukai-hidden-cals';

const CalVis = (function () {
  let hidden = {};
  try { const v = JSON.parse(localStorage.getItem(CAL_HIDDEN_KEY) || 'null'); if (v && typeof v === 'object') hidden = v; } catch (e) {}
  const listeners = new Set();
  const save = () => { try { localStorage.setItem(CAL_HIDDEN_KEY, JSON.stringify(hidden)); } catch (e) {} };
  const emit = () => listeners.forEach((fn) => { try { fn(); } catch (e) {} });
  return {
    hidden: () => hidden,
    isHidden: (key) => !!hidden[key],
    set(key, hide) {
      const next = { ...hidden };
      if (hide) next[key] = true; else delete next[key];
      hidden = next; save(); emit();
    },
    showAll() { hidden = {}; save(); emit(); },
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
  };
})();

// 見るだけの予定（feeds の1つ）のカレンダーの key
function calKeyOfFeed(f) {
  return evAlarmSource({ readOnly: true, source: (f && f.source) || {}, masterId: f && f.id, gcal: (f && f.ev && f.ev.gcal) || null }).key;
}

const CAL_GROUPS = [
  ['own', '⚓ 自分の予定'],
  ['gcal', '📆 Googleカレンダー'],
  ['sub', '🔗 URL で購読したカレンダー'],
  ['group', '👪 すするanki のグループ'],
  ['kashikari', '💰 すする帳簿'],
  ['other', '📌 ほか'],
];

// カレンダーの一覧：[{ key, kind, name, color, count }]（自分の予定がいちばん上）
function calList(events, feeds) {
  const own = { key: 'own', kind: 'own', name: '航海日誌・すするanki', count: (events || []).filter((e) => e && !e.deleted).length };
  const map = new Map();
  (feeds || []).forEach((f) => {
    if (!f || !f.ev) return;
    const key = calKeyOfFeed(f);
    let c = map.get(key);
    if (!c) {
      const s = f.source || {};
      const kind = ['gcal', 'sub', 'group', 'kashikari'].includes(s.kind) ? s.kind : 'other';
      c = { key, kind, name: s.name || (kind === 'kashikari' ? 'すする帳簿' : 'カレンダー'), color: s.color || '', count: 0 };
      map.set(key, c);
    }
    c.count++;
  });
  const order = CAL_GROUPS.map(([k]) => k);
  const rest = [...map.values()].sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind) || a.name.localeCompare(b.name, 'ja'));
  return [own, ...rest];
}

// 表示オンのものだけ
function calVisibleFeeds(feeds, hidden) {
  if (!hidden || !Object.keys(hidden).length) return feeds;
  return (feeds || []).filter((f) => !hidden[calKeyOfFeed(f)]);
}

// 見るだけの予定（すするanki の形）→ 航海日誌の予定の形（ics-export.js の eventToVEVENT が読む形）
function calFeedToEvent(f) {
  const e = f.ev || {};
  const id = String(f.id || '').replace(/[^A-Za-z0-9._-]/g, '-');
  let recurrence = null;
  if (e.rec && e.rec.freq && e.rec.freq !== 'none') recurrence = e.rec;
  else if (e.repeat === 'weekly' || e.repeat === 'biweekly') {
    const days = e.days && e.days.length ? e.days.map(Number) : [parseDateKeyToDow(e.date)];
    recurrence = { freq: 'weekly', interval: e.repeat === 'biweekly' ? 2 : 1, daysOfWeek: days, endType: e.until ? 'until' : 'never', endDate: e.until || '' };
  }
  return {
    id, title: e.title || '（名前なし）', date: e.date, end: e.end && e.end > e.date ? e.end : '',
    allDay: !e.start, startTime: e.start || '', endTime: e.endTime || e.start || '',
    location: e.place || '', notes: e.note || '', recurrence, excludedDates: e.skip || [],
  };
}
function parseDateKeyToDow(k) { const { year, month, day } = parseDateKey(k); return new Date(year, month, day).getDay(); }

// 1つのカレンダーを .ics にする：{ ics, count, filename }
function calBuildExport(cal, events, feeds) {
  let list;
  if (cal.key === 'own') list = (events || []).filter((e) => e && !e.deleted);
  else list = (feeds || []).filter((f) => f && f.ev && f.ev.date && !f.ev.deleted && calKeyOfFeed(f) === cal.key).map(calFeedToEvent);
  const now = new Date();
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}`;
  const base = cal.key === 'own' ? '航海日誌' : cal.name;
  const safe = String(base).replace(/[\\/:*?"<>|\n\r\t]/g, '_').trim().slice(0, 60) || 'カレンダー';
  return { ics: buildICS(list, base), count: list.length, filename: `${safe}_${stamp}.ics` };
}
