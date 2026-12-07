// ══════════════════════════════════════════════════════════════════════════
// fusionCommandDialog.jsx — 押し出し・回転などの設定窓（Fusion 360 と同じ）・段U-3・2026-12-02
// ══════════════════════════════════════════════════════════════════════════
// 【なぜ作ったか・2026-12-01 ユーザー裁定】「押し出しなども Fusion 360 の操作感と同じにする」。
//   押し出し・回転・スイープ・らせんを押すと、3次元図の右に設定窓が出る。形の面をクリックしたとき（プレス/プル）も同じ窓が出る。図にはその場で下見が出て、
//   OK（Enter）で確定・キャンセル（Esc）で何も残らない。取り消しの帳簿には OK の1回で1段だけ積む。
//   いまは古い行の数値欄と〔✓ 終える〕が同じ役をしている（古い行は段U-5で外す）。
//
// 【台帳1つから作る】どのコマンドでどの欄をどの順に出すかは下の FUSION_DIALOGS の行だけ。
//   欄の名前は語彙表 BC_WORDS.設定・設定の選択肢（src/buildingDrawCore.js）から引く。
//   欄の値・書き手・押せるかは App が渡す c.欄 1つ（古い行の数値欄・矢印の横の数値の箱が**同じ書き手**を呼ぶ）。
//   ここには新しい作図の仕組みを作らない。下見は「いまの作り直し」がそのまま担う（形は記録の上で作り直される）。
//
// 【検査】checks/fusion_dialog_live.cjs
// ══════════════════════════════════════════════════════════════════════════

// コマンド（いまの操作の id）→ 出す欄の並び（Fusion 360 の設定窓と同じ順）
//   cmd は語彙表 BC_WORDS.コマンド の鍵（窓の見出しの名前）
const FUSION_DIALOGS = {
  twist:   { cmd: 'solid.extrude', 絵: 'extrude',
             欄: ['profile', 'profW', 'profH', 'profCap', 'profT', 'baseZ', 'start', 'direction', 'extent', 'distance', 'taper', 'twist', 'operation'] },
  revolve: { cmd: 'solid.revolve', 絵: 'revolve',
             欄: ['profile', 'profW', 'profH', 'profCap', 'profT', 'baseZ', 'axis', 'type', 'angle', 'turnDir', 'operation'] },
  // 断面の型の寸法（profW・profH・profCap・profT）は断面の型を選んだときだけ出る（欄の 隠す）。段U-5 で古い行から移した
  path:    { cmd: 'solid.sweep', 絵: 'sweep',
             欄: ['profile', 'profW', 'profH', 'profCap', 'profT', 'path', 'orient', 'roll', 'anchor', 'bulge', 'nextZ', 'pathZ', 'operation'] },
  helix:   { cmd: 'solid.coil', 絵: 'coil',
             欄: ['profile', 'profW', 'profH', 'profCap', 'profT', 'baseZ', 'axis', 'turn', 'rise', 'taper', 'operation'] },
  // プレス/プル（形の面をクリックすると出る・2026-12-02）。面は1つだけ（いまの矢印と同じ）
  pushpull: { cmd: 'mod.presspull', 絵: 'presspull',
             欄: ['faces', 'offset'] },
  // オフセット平面（〔構築 ▾ オフセット平面〕・段U-4・2026-12-03）。元の平面か面を図でクリックし、距離を決める
  offsetPlane: { cmd: 'plane.offset', 絵: 'offplane',
             欄: ['plane', 'planeDist'] },
  // 輪郭のオフセット（スケッチのタブ〔修正 ▾ オフセット〕・段1-c・2026-12-07）。閉じた輪郭を外か内へ同じ距離だけずらす
  sketchOffset: { cmd: 'sk.offset', 絵: 'offset',
             欄: ['outline', 'offsetDist'] },
};
if (typeof window !== 'undefined') window.__FUSION_DIALOGS = FUSION_DIALOGS;   // 検査用（製品は読まない）

const fusionFieldName = (k) => {
  const W = (typeof BC_WORDS !== 'undefined' && BC_WORDS && BC_WORDS.設定) || {};
  return W[k] || k;
};
const fusionChoiceName = (k) => {
  const W = (typeof BC_WORDS !== 'undefined' && BC_WORDS && BC_WORDS.設定の選択肢) || {};
  return W[k] || k;
};

// ════ 設定窓 ════
//   c … App が渡す {操作, 欄, OKの可否, OK, キャンセル}
//     欄[鍵] = { 種:'数'|'選ぶ'|'表示', 値, 打つ(文字) | 選ぶ(鍵), 選択肢:[{鍵,可,理由}], 単位, 刻み, 最小, 最大,
//               文, ボタン:{名,押す}, 隠す, 説明 }
function FusionCommandDialog({ c }) {
  const rootRef = React.useRef(null);
  const cRef = React.useRef(c); cRef.current = c;
  const def = FUSION_DIALOGS[c.操作];

  // Esc でキャンセル（Fusion と同じ）。設定窓の外の入力欄（矢印の横の数値の箱など）で打っている Esc は譲る
  React.useEffect(() => {
    const f = (e) => {
      if (e.key !== 'Escape' || e.repeat) return;
      const t = e.target;
      const 欄か = !!(t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName || '')));
      if (欄か && !(rootRef.current && rootRef.current.contains(t))) return;
      e.preventDefault(); e.stopPropagation();
      cRef.current.キャンセル();
    };
    window.addEventListener('keydown', f, true);
    return () => window.removeEventListener('keydown', f, true);
  }, []);

  if (!def) return null;
  const 可否 = c.OKの可否 || { 可: false, 理由: '' };
  // 図の入力（点を置く・回す・面を掴む）に届かせない。カメラ側は [data-fusion-dialog] を見て譲る
  const 止 = (e) => { e.stopPropagation(); };
  // 欄の中の Enter＝OK／Esc＝キャンセル（値は打つたびに入っているので、Enter は確定だけ）
  const 欄のキー = (e) => {
    const n = e.nativeEvent || {};
    if (n.isComposing || e.keyCode === 229) return;
    if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); if (可否.可) cRef.current.OK(); }
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); cRef.current.キャンセル(); }
  };
  const 数の欄 = (typeof NumInput === 'function') ? NumInput : 'input';

  const 行 = (k) => {
    const f = c.欄 && c.欄[k];
    if (!f || f.隠す) return null;
    // 見出しは語彙表の名前。断面の型によって意味が変わる欄（幅⇔直径など）は欄の 名 で上書きする
    const 見出し = (<span style={{ flex: '0 0 92px', color: '#475569', fontSize: 11 }}>{f.名 || fusionFieldName(k)}</span>);
    let 中身 = null;
    if (f.種 === '数の列') {
      // 打った点の高さ（通りの点ごとに1つ）。点が無いときは案内の文だけ（段U-5 で古い行から移した）
      const 列 = f.値 || [];
      中身 = (<span style={{ display: 'inline-flex', flexWrap: 'wrap', alignItems: 'center', gap: 3, flex: 1, minWidth: 0 }}>
        {列.length === 0 && <span data-fusion-field={k} style={{ fontSize: 11, color: '#94A3B8' }}>{f.空 || ''}</span>}
        {列.map((v, i) => (<span key={i} style={{ display: 'inline-flex', alignItems: 'center', gap: 1 }}>
          <span style={{ fontSize: 10, color: '#94A3B8' }}>{i + 1}</span>
          {React.createElement(数の欄, { type: 'number', 'data-fusion-field': k, 'data-fusion-index': i, value: v,
            step: f.刻み, min: f.最小, max: f.最大, title: f.説明 || '',
            onChange: (e) => f.打つ(i, e.target.value), onKeyDown: 欄のキー,
            style: { width: 46, fontSize: 11, padding: '1px 3px', border: '1px solid #CBD5E1', borderRadius: 3 } })}
        </span>))}
        {列.length > 0 && <span style={{ fontSize: 11, color: '#64748B' }}>{f.単位 || ''}</span>}
      </span>);
    } else if (f.種 === '数') {
      中身 = (<span style={{ display: 'inline-flex', alignItems: 'center', gap: 3, flex: 1 }}>
        {React.createElement(数の欄, { type: 'number', 'data-fusion-field': k, value: f.値,
          step: f.刻み, min: f.最小, max: f.最大, title: f.説明 || '',
          onChange: (e) => f.打つ(e.target.value), onKeyDown: 欄のキー,
          style: { width: 76, fontSize: 12, padding: '2px 4px', border: '1px solid #CBD5E1', borderRadius: 3 } })}
        {f.単位の選択
          // 長さの欄は単位をその場で選べる（m・cm・mm）。どの長さの欄で選んでも同じ設定が変わる（歯車の設定と同じ値）
          ? (<select data-fusion-unit={k} value={f.単位の選択.値} title="長さの単位（歯車の設定と同じ）"
              onChange={(e) => f.単位の選択.選ぶ(e.target.value)} onKeyDown={欄のキー}
              style={{ fontSize: 11, padding: '1px 2px', border: '1px solid #CBD5E1', borderRadius: 3, color: '#334155' }}>
              {f.単位の選択.選択肢.map(o => <option key={o.鍵} value={o.鍵}>{o.名}</option>)}
            </select>)
          : <span style={{ fontSize: 11, color: '#64748B' }}>{f.単位 || ''}</span>}
      </span>);
    } else if (f.種 === '選ぶ') {
      中身 = (<select data-fusion-field={k} value={f.値} title={f.説明 || ''}
        onChange={(e) => { const o = (f.選択肢 || []).find(x => x.鍵 === e.target.value);
          if (o && o.可 !== false) f.選ぶ(e.target.value); }}
        onKeyDown={欄のキー}
        style={{ flex: 1, minWidth: 0, fontSize: 12, padding: '2px 3px', border: '1px solid #CBD5E1', borderRadius: 3 }}>
        {(f.選択肢 || []).map(o => (<option key={o.鍵} value={o.鍵} disabled={o.可 === false}
          title={o.理由 || ''}>{(o.名 || fusionChoiceName(o.鍵)) + (o.可 === false && o.段 ? '（' + o.段 + '）' : '')}</option>))}
      </select>);
    } else {
      中身 = (<span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, flex: 1, minWidth: 0 }}>
        <span data-fusion-field={k} data-fusion-field-ok={f.良い ? '1' : '0'}
          style={{ fontSize: 12, color: f.良い ? '#1E293B' : '#B45309', lineHeight: 1.35 }}>{f.文}</span>
        {f.ボタン && (<button data-fusion-field-btn={k} onClick={(e) => { e.stopPropagation(); f.ボタン.押す(); }}
          style={{ border: '1px solid #CBD5E1', borderRadius: 3, background: '#F1F5F9', fontSize: 11,
            padding: '1px 6px', cursor: 'pointer', whiteSpace: 'nowrap' }}>{f.ボタン.名}</button>)}
      </span>);
    }
    return (<div key={k} data-fusion-row={k}
      style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '2px 0', borderTop: '1px solid #F1F5F9' }}>
      {見出し}{中身}</div>);
  };

  return (<div ref={rootRef} data-fusion-dialog={c.操作} data-bld-window="fusion-dialog"
    onMouseDown={止} onMouseUp={止} onClick={止} onDoubleClick={止} onContextMenu={止} onMouseMove={止} onWheel={止}
    style={{ position: 'absolute', top: 8, right: 124, width: 252, zIndex: 60, maxHeight: 'calc(100% - 16px)',
      // 見出しと OK・キャンセルの行はいつも見える。欄だけを中で送る（図が低いときでも OK を押せる）
      display: 'flex', flexDirection: 'column', overflow: 'hidden',
      background: '#FFFFFF', border: '1px solid #94A3B8', borderRadius: 5,
      boxShadow: '0 8px 22px rgba(15,23,42,0.22)', fontFamily: "'Segoe UI', 'Noto Sans JP', sans-serif",
      userSelect: 'none', cursor: 'default' }}>
    <div style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '5px 10px', background: '#1E293B',
      color: '#F8FAFC', borderRadius: '4px 4px 0 0', fontSize: 12, fontWeight: 700, flexShrink: 0 }}>
      {typeof FusionIcon === 'function' && <FusionIcon name={def.絵} size={16} />}
      <span data-fusion-dialog-title style={{ flex: 1 }}>{(typeof fusionCmdName === 'function') ? fusionCmdName(def.cmd) : def.cmd}</span>
    </div>
    <div data-fusion-dialog-body style={{ padding: '0 10px 4px', overflowY: 'auto', flex: '1 1 auto', minHeight: 0 }}>
      {def.欄.map(行)}</div>
    {!可否.可 && 可否.理由 && (<div data-fusion-dialog-why
      style={{ margin: '0 10px 4px', fontSize: 11, color: '#92400E', background: '#FEF3C7', flexShrink: 0,
        border: '1px solid #FCD34D', borderRadius: 3, padding: '3px 6px', lineHeight: 1.35 }}>{可否.理由}</div>)}
    <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6, padding: '5px 10px 6px',
      borderTop: '1px solid #E2E8F0', flexShrink: 0 }}>
      <button data-fusion-dialog-ok disabled={!可否.可} title={可否.可 ? 'Enter でも確定します' : 可否.理由}
        onClick={(e) => { e.stopPropagation(); if (可否.可) c.OK(); }}
        style={{ minWidth: 64, border: '1px solid ' + (可否.可 ? '#1D4ED8' : '#CBD5E1'), borderRadius: 4,
          background: 可否.可 ? '#2563EB' : '#F1F5F9', color: 可否.可 ? '#FFFFFF' : '#94A3B8',
          fontSize: 12, fontWeight: 700, padding: '4px 10px', cursor: 可否.可 ? 'pointer' : 'not-allowed' }}>
        {fusionFieldName('ok')}</button>
      <button data-fusion-dialog-cancel title="作った形を消して閉じます（Esc でも同じ）。スケッチは残ります"
        onClick={(e) => { e.stopPropagation(); c.キャンセル(); }}
        style={{ minWidth: 64, border: '1px solid #CBD5E1', borderRadius: 4, background: '#FFFFFF',
          color: '#334155', fontSize: 12, fontWeight: 700, padding: '4px 10px', cursor: 'pointer' }}>
        {fusionFieldName('cancel')}</button>
    </div>
  </div>);
}
