// --- 🔔 予定のアラームの画面（event-alarms.js）---
// ・EvAlarmSettings：予定のもとごとに「何分前に鳴らすか」（ほかの端末と同じ）と「この端末で鳴らすか」（端末ごと）
// ・EvAlarmEventSheet：1つの予定だけ、何分前に鳴らすか（もとの設定とちがうとき）

function useEvAlarmsTick() {
  const [, setN] = React.useState(0);
  React.useEffect(() => EvAlarms.subscribe(() => setN((n) => n + 1)), []);
}

function evAlarmWhere() {
  if (window.KoukaiApp && window.KoukaiApp.setAlarms && window.KoukaiApp.takeDoneTasks) return 'android';
  if (window.KoukaiApp && window.KoukaiApp.setAlarms) return 'ios';
  if (window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.koukai) return 'ios-old';
  return 'browser';
}
const EV_ALARM_WHERE_TEXT = {
  android: 'この端末（Android アプリ）は、アプリを閉じていても時刻どおりに鳴ります。',
  ios: 'この端末（すするアプリ）は、通知で知らせます（アプリを閉じていても届きます）。',
  'ios-old': 'すするアプリを新しい版（0.04.76 から）にすると、この端末でも通知で知らせます。',
  browser: 'ブラウザでは、航海日誌を開いている間だけ鳴ります（閉じていても鳴らすには Android アプリ・すするアプリで）。',
};

// 何分前か選ぶ。value：数（分）・null（鳴らさない）・'inherit'（もとの設定のまま。inheritLabel があるときだけ）
function EvAlarmPicker({ value, onChange, inheritLabel, label }) {
  const [custom, setCustom] = React.useState(false);
  const [num, setNum] = React.useState('');
  const [unit, setUnit] = React.useState(1);
  const isNum = typeof value === 'number';
  const known = isNum && EV_ALARM_CHOICES.some(([v]) => v === value);
  const sel = custom ? 'custom' : value === 'inherit' ? 'inherit' : value === null || value === undefined ? 'off' : String(value);
  const pick = (v) => {
    if (v === 'custom') { setCustom(true); setNum(isNum && value > 0 ? String(value % 1440 === 0 ? value / 1440 : value % 60 === 0 ? value / 60 : value) : ''); setUnit(isNum && value > 0 ? (value % 1440 === 0 ? 1440 : value % 60 === 0 ? 60 : 1) : 1); return; }
    setCustom(false);
    onChange(v === 'inherit' ? 'inherit' : v === 'off' ? null : Number(v));
  };
  const apply = () => {
    const n = Math.round(Number(num) * unit);
    if (!(n >= 0) || n > 60 * 24 * 30) return;
    setCustom(false); onChange(n);
  };
  return (
    <div>
      <select value={sel} onChange={(e) => pick(e.target.value)} aria-label={label || '何分前に鳴らすか'} className="w-full px-2 py-1.5 rounded-lg text-sm" style={{ border: '1px solid var(--chart-line)', background: '#fff', color: 'var(--ink-deep)' }}>
        {inheritLabel !== undefined && <option value="inherit">いつもの設定（{inheritLabel}）</option>}
        <option value="off">鳴らさない</option>
        {EV_ALARM_CHOICES.map(([v, l]) => <option key={v} value={String(v)}>{l}</option>)}
        {isNum && !known && <option value={String(value)}>{evAlarmLabel(value)}</option>}
        <option value="custom">ほかの時間（自分で入れる）…</option>
      </select>
      {custom && (
        <div className="flex items-center gap-1.5 mt-1.5">
          <input type="number" inputMode="numeric" min="0" value={num} onChange={(e) => setNum(e.target.value)} aria-label="どのくらい前" className="w-20 px-2 py-1.5 rounded-lg text-sm font-mono" style={{ border: '1px solid var(--chart-line)', background: '#fff' }} autoFocus />
          <select value={unit} onChange={(e) => setUnit(Number(e.target.value))} aria-label="単位" className="px-2 py-1.5 rounded-lg text-sm" style={{ border: '1px solid var(--chart-line)', background: '#fff' }}>
            <option value={1}>分前</option><option value={60}>時間前</option><option value={1440}>日前</option>
          </select>
          <button type="button" onClick={apply} className="px-3 py-1.5 rounded-lg text-xs font-semibold" style={{ background: 'var(--ink-deep)', color: 'var(--parchment)' }}>決める</button>
          <button type="button" onClick={() => setCustom(false)} className="px-2 py-1.5 rounded-lg text-xs" style={{ border: '1px solid var(--chart-line)' }}>やめる</button>
        </div>
      )}
    </div>
  );
}

function EvAlarmSettings({ events, feeds, onClose }) {
  useEvAlarmsTick();
  const cfg = EvAlarms.cfg(), dev = EvAlarms.device();
  const sources = evAlarmSources(feeds);
  const upcoming = React.useMemo(() => evAlarmList(events, feeds).slice(0, 8), [events, feeds, cfg, dev]);
  const singles = Object.entries(cfg.events);
  // 1つずつ設定した予定の名前（今ある予定から）
  const names = React.useMemo(() => {
    const m = {};
    (events || []).forEach((e) => { m[e.id] = e.title; });
    (feeds || []).forEach((f) => { if (f && f.ev) m[evAlarmEventKey({ masterId: f.id, gcal: f.ev.gcal })] = f.ev.title; });
    return m;
  }, [events, feeds]);
  const fmt = (ms) => { const d = new Date(ms); return `${d.getMonth() + 1}/${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())}`; };
  return (
    <div className="fixed inset-0 flex items-end sm:items-center justify-center z-50" style={{ background: 'rgba(8,12,16,0.6)' }} onClick={onClose}>
      <div className="w-full sm:max-w-sm rounded-t-2xl sm:rounded-2xl p-5 max-h-[92vh] overflow-y-auto" style={{ background: 'var(--parchment)', color: 'var(--ink-deep)' }} onClick={(e) => e.stopPropagation()} role="dialog" aria-label="予定のアラーム">
        <div className="flex items-center justify-between mb-2">
          <h2 className="font-display text-lg">🔔 予定のアラーム</h2>
          <button onClick={onClose} aria-label="閉じる" className="p-1" style={{ background: 'transparent', color: 'var(--ink-deep)' }}><X size={18} /></button>
        </div>
        <p className="text-xs mb-3 leading-relaxed" style={{ opacity: 0.75 }}>
          予定が始まる前に鳴らします。<b>何分前か</b>は、ログインして同期していれば<b>ほかの端末にも届きます</b>。
          <b>この端末で鳴らすか</b>は、端末ごとに決められます。1つの予定だけ変えるときは、その予定の 🔔 を押します。
        </p>

        <label className="flex items-center gap-2 text-sm font-medium rounded-lg px-3 py-2.5 mb-1" style={{ background: dev.on ? 'var(--brass)' : '#fff', border: '1px solid var(--chart-line)' }}>
          <input type="checkbox" checked={dev.on} onChange={(e) => { EvAlarms.setDeviceOn(e.target.checked); if (e.target.checked) koukaiAskNotifPermission(); }} />
          この端末で予定のアラームを鳴らす
        </label>
        <p className="text-[11px] mb-3" style={{ opacity: 0.7 }}>{EV_ALARM_WHERE_TEXT[evAlarmWhere()]}</p>

        <h3 className="text-xs font-semibold mb-1.5">予定のもとごとに（何分前に鳴らすか）</h3>
        <ul className="space-y-2 mb-3">
          {sources.map((s) => {
            const r = cfg.rules[s.key];
            return (
              <li key={s.key} className="rounded-lg p-2.5" style={{ background: '#fff', border: '1px solid var(--chart-line)', opacity: s.gone ? 0.7 : 1 }} aria-label={`アラーム ${s.name}`}>
                <p className="text-xs font-medium mb-1.5 flex items-center gap-1">
                  {s.color ? <span style={{ color: s.color }}>●</span> : <span>{s.icon}</span>} <span className="truncate">{s.name}</span>
                </p>
                <EvAlarmPicker value={r === undefined ? null : r} onChange={(v) => { EvAlarms.setRule(s.key, v); if (v !== null) koukaiAskNotifPermission(); }} label={`${s.name} を何分前に鳴らすか`} />
                <label className="flex items-center gap-1.5 text-[11px] mt-1.5" style={{ opacity: dev.on ? 1 : 0.5 }}>
                  <input type="checkbox" disabled={!dev.on} checked={!dev.mute[s.key]} onChange={(e) => EvAlarms.setDeviceMute(s.key, !e.target.checked)} />
                  この端末で鳴らす
                </label>
              </li>
            );
          })}
        </ul>

        <label className="flex items-center justify-between gap-2 text-xs mb-3">
          <span>終日の予定は、この時刻を始まりとみる</span>
          <input type="time" value={cfg.allDay} onChange={(e) => EvAlarms.setAllDay(e.target.value)} className="px-2 py-1 rounded-lg text-sm font-mono" style={{ border: '1px solid var(--chart-line)', background: '#fff' }} aria-label="終日の予定の時刻" />
        </label>

        {singles.length > 0 && (
          <>
            <h3 className="text-xs font-semibold mb-1.5">1つずつ変えた予定</h3>
            <ul className="space-y-1 mb-3">
              {singles.map(([k, v]) => (
                <li key={k} className="flex items-center justify-between gap-2 text-xs rounded-md px-2.5 py-1.5" style={{ background: '#fff', border: '1px solid var(--chart-line)' }}>
                  <span className="truncate">{names[k] || '（今は見つからない予定）'}</span>
                  <span className="shrink-0 flex items-center gap-1.5">
                    <span className="font-mono">{evAlarmLabel(v)}</span>
                    <button onClick={() => EvAlarms.setEvent(k, undefined)} className="px-1.5 py-0.5 rounded text-[11px]" style={{ border: '1px solid var(--chart-line)' }} aria-label={`${names[k] || ''} をいつもの設定に戻す`}>戻す</button>
                  </span>
                </li>
              ))}
            </ul>
          </>
        )}

        <h3 className="text-xs font-semibold mb-1.5">これから鳴るアラーム（この端末）</h3>
        {upcoming.length ? (
          <ul className="space-y-1 mb-2" aria-label="これから鳴るアラーム">
            {upcoming.map((a) => (
              <li key={a.id} className="text-xs rounded-md px-2.5 py-1.5" style={{ background: '#fff', border: '1px solid var(--chart-line)' }}>
                <span className="font-mono mr-1.5">{fmt(a.at)}</span>{a.title.replace(/^🔔 /, '')}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-xs mb-2" style={{ opacity: 0.7 }}>{dev.on ? '14日先までに鳴るアラームはありません。' : 'この端末では鳴らしません。'}</p>
        )}
        <button onClick={onClose} className="w-full py-2 rounded-lg text-sm mt-2" style={{ border: '1px solid var(--chart-line)' }}>閉じる</button>
      </div>
    </div>
  );
}

// 1つの予定だけ
function EvAlarmEventSheet({ ev, onClose, onOpenSettings }) {
  useEvAlarmsTick();
  const key = evAlarmEventKey(ev), src = evAlarmSource(ev), cfg = EvAlarms.cfg(), dev = EvAlarms.device();
  const own = Object.prototype.hasOwnProperty.call(cfg.events, key);
  const rule = cfg.rules[src.key];
  const value = own ? (cfg.events[key] < 0 ? null : cfg.events[key]) : 'inherit';
  return (
    <div className="fixed inset-0 flex items-end sm:items-center justify-center z-50" style={{ background: 'rgba(8,12,16,0.6)' }} onClick={onClose}>
      <div className="w-full sm:max-w-sm rounded-t-2xl sm:rounded-2xl p-5" style={{ background: 'var(--parchment)', color: 'var(--ink-deep)' }} onClick={(e) => e.stopPropagation()} role="dialog" aria-label="この予定のアラーム">
        <div className="flex items-center justify-between mb-2">
          <h2 className="font-display text-base truncate">🔔 {ev.title}</h2>
          <button onClick={onClose} aria-label="閉じる" className="p-1" style={{ background: 'transparent', color: 'var(--ink-deep)' }}><X size={18} /></button>
        </div>
        <p className="text-[11px] mb-2" style={{ opacity: 0.75 }}>{src.icon} {src.name}{ev.isRecurring ? '・繰り返しの予定は、どの回も同じ' : ''}</p>
        <EvAlarmPicker value={value} inheritLabel={evAlarmLabel(rule === undefined ? null : rule)} onChange={(v) => { EvAlarms.setEvent(key, v === 'inherit' ? undefined : v); if (v !== null && v !== 'inherit') koukaiAskNotifPermission(); }} label="この予定を何分前に鳴らすか" />
        {(!dev.on || dev.mute[src.key]) && (
          <p className="text-[11px] mt-2" style={{ color: 'var(--danger)' }}>この端末では、{!dev.on ? '予定のアラームを' : 'この予定のもとのアラームを'}鳴らさない設定です（ほかの端末では鳴ります）。</p>
        )}
        <div className="flex gap-2 mt-4">
          <button onClick={onOpenSettings} className="flex-1 py-2 rounded-lg text-xs" style={{ border: '1px solid var(--chart-line)' }}>もとごとの設定・この端末</button>
          <button onClick={onClose} className="flex-1 py-2 rounded-lg text-sm font-medium" style={{ background: 'var(--ink-deep)', color: 'var(--parchment)' }}>閉じる</button>
        </div>
      </div>
    </div>
  );
}
