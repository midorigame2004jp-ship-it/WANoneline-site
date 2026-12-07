// ══════════════════════════════════════════════════════════════════════════
// fusionBrowser.jsx — 3次元図のブラウザ（Fusion 360 と同じ・左上の一覧）・段U-4・2026-12-03
// ══════════════════════════════════════════════════════════════════════════
// 【なぜ作ったか・2026-12-01 ユーザー裁定】「3次元図＝Fusion 360 相当」。Fusion の左上の一覧
//   （原点・作業平面・スケッチ・ボディ）と同じ物を置き、目のアイコンで3次元図に出す／出さないを切り替える。
//   配置図にしかない「建屋」の組も並べる。
//
// 【中身は App が渡す】ここは並べて描くだけ。一覧・目の状態・押したときの動きは c 1つ。
//   c = { 開, 開閉, 畳み:{組の鍵:true}, 畳む(組の鍵),
//         組: [{ 鍵, 名, 項目: [{ 鍵, 名, 見える, 目(), 押す()|null, 消す()|null, 選, 説明 }] }] }
//   画面の印：data-fusion-browser・data-browser-group・data-browser-item・data-browser-eye（data-visible）・data-browser-del
//
// 【検査】checks/fusion_browser_live.cjs
// ══════════════════════════════════════════════════════════════════════════

// 目のアイコン（開いた目／閉じた目）。絵は独自に描く（Autodesk の絵は写さない）
function FusionBrowserEye({ 見える }) {
  return (<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke={見える ? '#334155' : '#94A3B8'}
    strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M2 12s3.6-6.5 10-6.5S22 12 22 12s-3.6 6.5-10 6.5S2 12 2 12z" />
    {見える ? <circle cx="12" cy="12" r="3" /> : <path d="M4 4l16 16" />}
  </svg>);
}

function FusionBrowser({ c }) {
  if (!c) return null;
  // 図の入力（点を置く・回す・面を掴む）に届かせない。カメラ側は [data-fusion-browser] を見て譲る
  const 止 = (e) => { e.stopPropagation(); };
  const 畳み = c.畳み || {};
  const 行の高さ = 20;
  return (<div data-fusion-browser data-browser-open={c.開 ? '1' : '0'} data-bld-window="fusion-browser"
    onMouseDown={止} onMouseUp={止} onClick={止} onDoubleClick={止} onContextMenu={止} onMouseMove={止} onWheel={止}
    style={{ position: 'absolute', left: 8, top: 8, zIndex: 41, width: c.開 ? 210 : 'auto',
      maxHeight: 'calc(100% - 16px)', display: 'flex', flexDirection: 'column',
      background: 'rgba(255,255,255,0.96)', border: '1px solid #CBD5E1', borderRadius: 5,
      boxShadow: '0 4px 12px rgba(15,23,42,0.14)', fontFamily: "'Segoe UI', 'Noto Sans JP', sans-serif",
      fontSize: 11, color: '#1E293B', userSelect: 'none', cursor: 'default' }}>
    <div data-browser-head onClick={(e) => { e.stopPropagation(); c.開閉(); }}
      title={c.開 ? 'ブラウザを畳む' : 'ブラウザを開く'}
      style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '4px 8px', cursor: 'pointer',
        background: '#F1F5F9', borderRadius: c.開 ? '4px 4px 0 0' : 4, fontWeight: 700, flexShrink: 0 }}>
      <span style={{ fontSize: 9, color: '#64748B', width: 8 }}>{c.開 ? '▾' : '▸'}</span>
      <span>ブラウザ</span>
    </div>
    {c.開 && (<div data-browser-body style={{ overflowY: 'auto', flex: '1 1 auto', minHeight: 0, padding: '2px 0 4px' }}>
      {(c.組 || []).map(g => {
        const 閉 = !!畳み[g.鍵];
        return (<div key={g.鍵} data-browser-group={g.鍵}>
          <div onClick={(e) => { e.stopPropagation(); c.畳む(g.鍵); }}
            style={{ display: 'flex', alignItems: 'center', gap: 5, height: 行の高さ, padding: '0 8px',
              cursor: 'pointer', color: '#475569', fontWeight: 700 }}>
            <span style={{ fontSize: 9, width: 8 }}>{閉 ? '▸' : '▾'}</span>
            <span style={{ flex: 1 }}>{g.名}</span>
            <span style={{ fontSize: 10, color: '#94A3B8', fontWeight: 400 }}>{(g.項目 || []).length}</span>
          </div>
          {!閉 && (g.項目 || []).length === 0 && (<div style={{ padding: '0 8px 2px 27px', color: '#94A3B8', fontSize: 10 }}>
            {g.空 || 'まだありません'}</div>)}
          {!閉 && (g.項目 || []).map(it => (
            <div key={it.鍵} data-browser-item={it.鍵} data-selected={it.選 ? '1' : '0'} title={it.説明 || ''}
              style={{ display: 'flex', alignItems: 'center', gap: 4, height: 行の高さ, padding: '0 6px 0 18px',
                background: it.選 ? '#DBEAFE' : 'transparent' }}>
              <button data-browser-eye={it.鍵} data-visible={it.見える ? '1' : '0'}
                title={it.見える ? '3次元図に出さない' : '3次元図に出す'}
                onClick={(e) => { e.stopPropagation(); it.目(); }}
                style={{ border: 'none', background: 'transparent', padding: 1, cursor: 'pointer', display: 'inline-flex' }}>
                <FusionBrowserEye 見える={it.見える} /></button>
              <span data-browser-name={it.鍵} data-pickable={it.押す ? '1' : '0'}
                onClick={it.押す ? ((e) => { e.stopPropagation(); it.押す(); }) : undefined}
                style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                  cursor: it.押す ? 'pointer' : 'default', color: it.見える ? '#1E293B' : '#94A3B8' }}>{it.名}</span>
              {it.消す && (<button data-browser-del={it.鍵} title="消す（Ctrl+Z で戻せます）"
                onClick={(e) => { e.stopPropagation(); it.消す(); }}
                style={{ border: 'none', background: 'transparent', color: '#94A3B8', cursor: 'pointer',
                  fontSize: 12, lineHeight: 1, padding: '0 2px' }}>×</button>)}
            </div>))}
        </div>);
      })}
    </div>)}
  </div>);
}
