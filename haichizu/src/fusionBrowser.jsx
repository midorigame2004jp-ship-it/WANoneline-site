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
//   【消し方は3つ・2026-12-09 ユーザー報告「一回作ったら消す方法ないし」】行の右の × が小さく薄くて見つからなかった。
//     ① 行の右の 🗑（カーソルを当てると赤）② 行を押して選び Delete キー ③ 行を右クリック →〔消す〕。どれも同じ 消す() を呼ぶ（Ctrl+Z で戻せる）
//     印：data-browser-selected（選んだ行）・data-browser-menu（右クリックの小窓）・data-browser-menu-del
//   【スケッチへ戻る入口は Fusion と同じ・2026-12-12 ユーザー指摘「その操作方法はfusion360と同じかって。違うだろ」】
//     スケッチの行は目（電球）と名前（スケッチ1…）だけ。〔スケッチを編集〕は右クリックの小窓か名前のダブルクリック。
//     行の ✎ は Fusion に無いので出さない（項目の 編集ボタン が true のときだけ出す＝旗 __SKETCH_EDIT_LIKE_FUSION=false の比べる用）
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
  const [選んだ, set選んだ] = React.useState(null);   // 消せる行を押して選んだ鍵（Delete キーで消す）
  const [小窓, set小窓] = React.useState(null);      // 右クリックの小窓 { 鍵, x, y }
  // 名前を直している行の鍵（右クリック〔名前を変更〕・スケッチ以外は名前のダブルクリックでも・Fusion と同じ・2026-12-13 差5）
  const [名前直し, set名前直し] = React.useState(null);
  const rootRef = React.useRef(null);
  const 止め方 = use部品の止め方(rootRef);   // 入力の止め方は1つ（2026-12-13 土台3・src/fusionCommandDialog.jsx）
  const 項目を探す = (鍵) => { for (const g of ((c && c.組) || [])) for (const it of (g.項目 || [])) if (it.鍵 === 鍵) return it; return null; };
  const 項目を探すRef = React.useRef(項目を探す); 項目を探すRef.current = 項目を探す;
  const 選んだRef = React.useRef(null); 選んだRef.current = 選んだ;
  // Delete・Backspace で選んだ行を消す。Esc で選びを外す。文字を打つ欄にいるときは何もしない。
  //   図の Delete（建屋を消す）より先に受けて止める（選んだ行があるときだけ）
  React.useEffect(() => {
    const f = (e) => {
      const 鍵 = 選んだRef.current; if (!鍵) return;
      const t = e.target; if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
      if (e.key === 'Escape') { set選んだ(null); set小窓(null); return; }
      if (e.key !== 'Delete' && e.key !== 'Backspace') return;
      const it = 項目を探すRef.current(鍵); if (!it || !it.消す) { set選んだ(null); return; }
      e.preventDefault(); e.stopImmediatePropagation(); it.消す(); set選んだ(null); set小窓(null);
    };
    window.addEventListener('keydown', f, true);
    return () => window.removeEventListener('keydown', f, true);
  }, []);
  // ブラウザの外を押したら選びと小窓を外す
  React.useEffect(() => {
    if (!選んだ && !小窓) return;
    const f = (e) => { if (rootRef.current && !rootRef.current.contains(e.target)) { set選んだ(null); set小窓(null); } };
    window.addEventListener('pointerdown', f, true);
    return () => window.removeEventListener('pointerdown', f, true);
  }, [選んだ, 小窓]);
  if (!c) return null;
  // 図の入力（点を置く・回す・面を掴む）に届かせないのは use部品の止め方（上の 止め方）。カメラ側は [data-fusion-browser] を見て譲る
  const 畳み = c.畳み || {};
  const 行の高さ = 20;
  return (<div ref={rootRef} data-fusion-browser data-browser-open={c.開 ? '1' : '0'} data-bld-window="fusion-browser"
    onMouseDown={止め方.onMouseDown} onMouseUp={止め方.onMouseUp} onClick={止め方.onClick} onDoubleClick={止め方.onDoubleClick} onContextMenu={止め方.onContextMenu} onMouseMove={止め方.onMouseMove} onWheel={止め方.onWheel}
    // 【左下の案内の1行を覆わない・2026-12-12】ブラウザ（重なり順 41）が窓の下端近くまで伸び、左下の案内（重なり順 20）の頭を隠していた
    //   （〔スケッチを終了〕の後の「〔スケッチを編集〕で戻る」が読めなかった）。下端は案内の2行ぶん空けて止め、中は自分で巻く。
    //   旗 window.__SKETCH_FINISHED_REACH = false で従来（下端の 8px まで伸びる）
    style={{ position: 'absolute', left: 8, top: 8, zIndex: 41, width: c.開 ? 210 : 'auto',
      maxHeight: (typeof window !== 'undefined' && window.__SKETCH_FINISHED_REACH === false) ? 'calc(100% - 16px)' : 'calc(100% - 64px)',
      display: 'flex', flexDirection: 'column',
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
            <div key={it.鍵} data-browser-item={it.鍵} data-selected={it.選 ? '1' : '0'} data-browser-selected={選んだ === it.鍵 ? '1' : '0'}
              title={(it.説明 || '') + (it.消す ? (it.説明 ? '\n' : '') + '消す：右の 🗑・行を押して Delete キー・右クリック' : '')}
              onClick={it.消す && !it.押す ? ((e) => { e.stopPropagation(); set選んだ(it.鍵); set小窓(null); }) : undefined}
              onContextMenu={(it.消す || it.編集 || it.名前を変える || it.目) ? ((e) => { e.preventDefault(); e.stopPropagation(); set選んだ(it.鍵);
                const r = rootRef.current ? rootRef.current.getBoundingClientRect() : { left: 0, top: 0 };
                set小窓({ 鍵: it.鍵, x: e.clientX - r.left, y: e.clientY - r.top }); }) : undefined}
              style={{ display: 'flex', alignItems: 'center', gap: 4, height: 行の高さ, padding: '0 6px 0 18px',
                background: 選んだ === it.鍵 ? '#E0E7FF' : (it.選 ? '#DBEAFE' : 'transparent'),
                outline: 選んだ === it.鍵 ? '1px solid #6366F1' : 'none', outlineOffset: -1 }}>
              {it.目 ? (<button data-browser-eye={it.鍵} data-visible={it.見える ? '1' : '0'}
                title={it.見える ? '3次元図に出さない' : '3次元図に出す'}
                onClick={(e) => { e.stopPropagation(); it.目(); }}
                style={{ border: 'none', background: 'transparent', padding: 1, cursor: 'pointer', display: 'inline-flex' }}>
                <FusionBrowserEye 見える={it.見える} /></button>)
                : (<span aria-hidden="true" style={{ width: 16, flex: '0 0 16px' }} />)}
              {/* 名前のダブルクリックで〔スケッチを編集〕（Fusion 360 と同じ・2026-12-12） */}
              {名前直し === it.鍵 && it.名前を変える ? (<input data-browser-rename={it.鍵} autoFocus defaultValue={it.名}
                onFocus={(e) => e.target.select()}
                onKeyDown={(e) => { e.stopPropagation();
                  if (e.key === 'Enter') { const v = e.target.value.trim(); if (v && v !== it.名) it.名前を変える(v); set名前直し(null); }
                  else if (e.key === 'Escape') set名前直し(null); }}
                onBlur={(e) => { const v = e.target.value.trim(); if (v && v !== it.名) it.名前を変える(v); set名前直し(null); }}
                style={{ flex: 1, minWidth: 0, fontSize: 11, padding: '0 2px', border: '1px solid #2563EB', borderRadius: 2 }} />) :
              <span data-browser-name={it.鍵} data-pickable={it.押す ? '1' : '0'}
                onClick={it.押す ? ((e) => { e.stopPropagation(); it.押す(e); }) : undefined}
                onDoubleClick={it.編集 ? ((e) => { e.stopPropagation(); it.編集(); })
                  : it.名前を変える ? ((e) => { e.stopPropagation(); set名前直し(it.鍵); }) : undefined}
                style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                  cursor: it.押す ? 'pointer' : 'default', color: it.見える ? '#1E293B' : '#94A3B8' }}>{it.名}</span>}
              {/* 行の鉛筆（✎）は Fusion に無いので出さない（編集は右クリック・ダブルクリック・2026-12-12）。App が 編集ボタン で決める */}
              {it.編集 && it.編集ボタン && (<button data-browser-edit={it.鍵} title="スケッチを編集（線を直して〔スケッチを終了〕で建屋に反映）" aria-label="スケッチを編集"
                onClick={(e) => { e.stopPropagation(); it.編集(); }}
                onMouseEnter={(e) => { e.currentTarget.style.background = '#DBEAFE'; e.currentTarget.style.borderColor = '#2563EB'; }}
                onMouseLeave={(e) => { e.currentTarget.style.background = '#FFFFFF'; e.currentTarget.style.borderColor = '#CBD5E1'; }}
                style={{ border: '1px solid #CBD5E1', borderRadius: 3, background: '#FFFFFF', cursor: 'pointer',
                  lineHeight: 0, padding: 1, display: 'inline-flex' }}>
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="#2563EB" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M4 20h4L19 9l-4-4L4 16z" /><path d="M13 7l4 4" /></svg></button>)}
              {it.消す && (<button data-browser-del={it.鍵} title="消す（Ctrl+Z で戻せます）" aria-label="消す"
                onClick={(e) => { e.stopPropagation(); it.消す(); set選んだ(null); set小窓(null); }}
                onMouseEnter={(e) => { e.currentTarget.style.background = '#FEE2E2'; e.currentTarget.style.borderColor = '#DC2626'; }}
                onMouseLeave={(e) => { e.currentTarget.style.background = '#FFFFFF'; e.currentTarget.style.borderColor = '#CBD5E1'; }}
                style={{ border: '1px solid #CBD5E1', borderRadius: 3, background: '#FFFFFF', cursor: 'pointer',
                  lineHeight: 0, padding: 1, display: 'inline-flex' }}>
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="#DC2626" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6" /></svg></button>)}
            </div>))}
        </div>);
      })}
    </div>)}
    {小窓 && (() => { const it = 項目を探す(小窓.鍵); if (!it) return null;
      return (<div data-browser-menu={小窓.鍵} style={{ position: 'absolute', left: 小窓.x, top: 小窓.y, zIndex: 50, minWidth: 120,
        background: '#FFFFFF', border: '1px solid #CBD5E1', borderRadius: 4, boxShadow: '0 4px 12px rgba(15,23,42,0.18)', padding: '3px 0' }}>
        {it.編集 && (<div data-browser-menu-edit onClick={(e) => { e.stopPropagation(); it.編集(); set選んだ(null); set小窓(null); }}
          style={{ padding: '4px 10px', cursor: 'pointer', color: '#1D4ED8', fontWeight: 700 }}>{it.編集名 || 'スケッチを編集'}</div>)}
        {it.目 && (<div data-browser-menu-eye onClick={(e) => { e.stopPropagation(); it.目(); set小窓(null); }}
          style={{ padding: '4px 10px', cursor: 'pointer' }}>{it.見える ? '表示しない' : '表示する'}</div>)}
        {it.名前を変える && (<div data-browser-menu-rename onClick={(e) => { e.stopPropagation(); set小窓(null); set名前直し(it.鍵); }}
          style={{ padding: '4px 10px', cursor: 'pointer' }}>名前を変更</div>)}
        {it.消す && (<div data-browser-menu-del onClick={(e) => { e.stopPropagation(); if (it.消す) it.消す(); set選んだ(null); set小窓(null); }}
          style={{ padding: '4px 10px', cursor: 'pointer', color: '#B91C1C', fontWeight: 700 }}>削除（Delete）</div>)}
      </div>); })()}
  </div>);
}
