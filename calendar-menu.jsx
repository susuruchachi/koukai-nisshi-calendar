// --- 📚 横のメニュー：カレンダーの一覧（calendars.js）---
// カレンダーごとに 表示する/しない（この端末だけ）と、.ics の書き出し

function useCalVisTick() {
  const [, setN] = React.useState(0);
  React.useEffect(() => CalVis.subscribe(() => setN((n) => n + 1)), []);
}

function CalendarMenu({ events, feeds, onClose, onExport, onOpenSync }) {
  useCalVisTick();
  const hidden = CalVis.hidden();
  const cals = React.useMemo(() => calList(events, feeds), [events, feeds]);
  const hiddenCount = cals.filter((c) => hidden[c.key]).length;
  React.useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div className="fixed inset-0 z-50 flex" style={{ background: 'rgba(8,12,16,0.6)' }} onClick={onClose}>
      <aside
        className="cal-drawer h-full w-[85%] max-w-xs overflow-y-auto flex flex-col"
        style={{ background: 'var(--ink-panel)', color: 'var(--parchment)', borderRight: '1px solid var(--chart-line)', paddingTop: 'env(safe-area-inset-top)' }}
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-label="カレンダーの一覧"
      >
        <div className="flex items-center justify-between px-4 pt-4 pb-3" style={{ borderBottom: '1px solid var(--chart-line)' }}>
          <h2 className="font-display text-lg">📚 カレンダー</h2>
          <button onClick={onClose} className="p-1.5 rounded-md" style={{ border: '1px solid var(--chart-line)', background: 'transparent' }} aria-label="閉じる"><X size={16} /></button>
        </div>
        <p className="px-4 pt-3 text-[11px] leading-relaxed" style={{ color: 'var(--parchment-dim)' }}>
          チェックを外すと、そのカレンダーの予定を出しません（この端末だけ。★ 大事な予定・ウィジェットからも外します。アラームは 🔔 の画面で）。<Download size={11} style={{ display: 'inline', verticalAlign: '-1px' }} /> でカレンダーごとに .ics に書き出せます。
        </p>

        <div className="flex-1 px-2 py-2">
          {CAL_GROUPS.map(([kind, label]) => {
            const list = cals.filter((c) => c.kind === kind);
            if (!list.length) return null;
            return (
              <div key={kind} className="mb-2">
                <p className="px-2 pt-2 pb-1 text-[11px] font-mono" style={{ color: 'var(--brass)' }}>{label}</p>
                {list.map((c) => {
                  const on = !hidden[c.key];
                  return (
                    <div key={c.key} className="flex items-center gap-1 rounded-lg" style={{ opacity: on ? 1 : 0.55 }}>
                      <label className="flex-1 min-w-0 flex items-center gap-2.5 px-2 py-2 cursor-pointer">
                        <input type="checkbox" checked={on} onChange={(e) => CalVis.set(c.key, !e.target.checked)} style={{ accentColor: c.color || 'var(--brass)', width: 18, height: 18 }} aria-label={`${c.name}を表示`} />
                        {c.color ? <span style={{ color: c.color }} aria-hidden="true">●</span> : null}
                        <span className="text-sm truncate">{c.name}</span>
                        <span className="ml-auto text-[10px] font-mono shrink-0" style={{ color: 'var(--parchment-dim)' }}>{c.count}</span>
                      </label>
                      <button
                        onClick={() => onExport(c)}
                        disabled={!c.count}
                        className="shrink-0 p-2 rounded-md"
                        style={{ border: '1px solid var(--chart-line)', background: 'transparent', color: 'var(--brass-bright)', opacity: c.count ? 1 : 0.35 }}
                        aria-label={`${c.name}を .ics に書き出す`}
                        title=".ics に書き出す"
                      >
                        <Download size={14} />
                      </button>
                    </div>
                  );
                })}
              </div>
            );
          })}
          {cals.length === 1 && (
            <p className="px-2 py-2 text-[11px] leading-relaxed" style={{ color: 'var(--parchment-dim)' }}>
              Googleカレンダーや URL で購読したカレンダーは、「☁️」の画面でつなぐと、ここに出ます。
              <button onClick={onOpenSync} className="underline ml-1" style={{ background: 'transparent', color: 'var(--brass-bright)' }}>☁️ を開く</button>
            </p>
          )}
        </div>

        <div className="px-4 pb-5 pt-2" style={{ borderTop: '1px solid var(--chart-line)', paddingBottom: 'calc(1.25rem + env(safe-area-inset-bottom))' }}>
          {hiddenCount > 0 && (
            <button onClick={() => CalVis.showAll()} className="w-full text-xs py-2 rounded-lg mb-2" style={{ border: '1px solid var(--chart-line)', background: 'transparent', color: 'var(--brass-bright)' }}>
              ぜんぶ表示する（いま {hiddenCount} つ非表示）
            </button>
          )}
          <p className="text-[11px] leading-relaxed" style={{ color: 'var(--parchment-dim)' }}>
            書き出した .ics は、PC の Googleカレンダーの「設定」→「インポート / エクスポート」などで取り込めます。Googleカレンダー・購読したカレンダーは、いま読めている分（Google は2か月前〜1年先）を書き出します。
          </p>
        </div>
      </aside>
    </div>
  );
}
