// ══════════════════════════════════════════════════════════════════════════
// fusionSketchPalette.jsx — スケッチ中の方眼とスケッチ パレット（Fusion 360 と同じ）・2026-12-14
// ══════════════════════════════════════════════════════════════════════════
// 【なぜ作ったか・2026-12-14 ユーザー回答「全部Fusionに合わせる」1.2】
//   Fusion と配置図を並べて〔スケッチを作成〕→ XY → 長方形 → 〔スケッチを終了〕を撮って比べると、Fusion は平面を選ぶと
//   その平面に方眼（細い線と5本ごとの太い線）と目盛りの数字が出て、右に〔スケッチ パレット〕が出る。配置図はどれも無かった。
//
// 【方眼】sketchGridBuild は計算だけ（DOM を読まない）。App が「平面の点 → 3次元図の座標」の写し方と、窓の4隅から出した
//   光線が平面に当たる所（見えている範囲）を渡す。間隔は 1・2・5 × 10^n（メートル）から、細い線の間が画面で 目標画素 以上になる
//   一番細かいもの。太い線は5本ごと。数字は太い線に付け、原点を通る軸の上（軸が画面の外なら見えている端）に置く。
//   原点は 3平面が交わる点（敷地の真ん中の地面）を平面に落とした点＝面選びの3平面と同じ。
//   数字は原点からの長さ（3次元図の X・Y・Z の向き。Y の正は北＝グリッドの −y）。
//
// 【スケッチ パレット】Fusion と同じ並び（ステータス・フィーチャ オプション・オプション・〔スケッチを終了〕）。
//   いま動くのは〔ビュー正面〕（その平面を真正面から見る）・〔スケッチ グリッド〕（方眼を出す・隠す）・
//   フィーチャ オプションの長方形の種類（2点指定・中心）・〔スケッチを終了〕。ほかの欄は見せるが押せない
//   （2026-12-02 の決まり「まだ無い機能はボタンだけ」。チェックの印は今の配置図の動き＝プロファイル・点は出る、拘束・スナップは無い）。
//
// 旗: window.__SKETCH_GRID = false で方眼を出さない／window.__SKETCH_PALETTE = false でパレットを出さない（従来）
// 検査: checks/fusion_sketch_rect_live.cjs
// ══════════════════════════════════════════════════════════════════════════

// 細い線の間隔（メートル）を決める。1m あたり何画素か（画素/m）から、目標画素以上になる一番細かい 1・2・5 × 10^n
function sketchGridNiceStep(画素毎m, 目標画素) {
  if (!(画素毎m > 0)) return null;
  const 最小m = (目標画素 || 16) / 画素毎m;
  let n = Math.floor(Math.log10(最小m));
  for (let k = 0; k < 6; k++, n++) {
    for (const s of [1, 2, 5]) { const v = s * Math.pow(10, n); if (v >= 最小m * 0.999) return v; }
  }
  return null;
}

// 方眼の線と数字を作る。o = {
//   枠: {o,u,v,n}（グリッド空間・z もグリッド）, 原点: 平面の上の点（グリッド空間）, mpp: 1グリッドのメートル,
//   写す: (p) => {x,y}（グリッド空間の点 → 3次元図の座標。写せなければ null）, 隅: [{s,t}…]（窓の4隅の光線が平面に当たる所・原点からの長さ〔グリッド〕。当たらない隅は null）,
//   縮尺: 3次元図の座標1つが画面で何画素か, 目標画素, 長さの文字: (m) => 表示する文字, 最大本数 }
// 返す物: { 細:[[a,b]…], 太:[[a,b]…], 軸u:[a,b]|null, 軸v:[a,b]|null, 字:[{x,y,文,軸:'u'|'v'}], 間隔m } か null
function sketchGridBuild(o) {
  if (!o || !o.枠 || !o.原点 || typeof o.写す !== 'function') return null;
  const f = o.枠, P0 = o.原点, mpp = o.mpp || 0.1;
  const 点 = (s, t) => ({ x: P0.x + f.u.x * s + f.v.x * t, y: P0.y + f.u.y * s + f.v.y * t, z: P0.z + f.u.z * s + f.v.z * t });
  const a0 = o.写す(点(0, 0)), au = o.写す(点(1, 0)), av = o.写す(点(0, 1));
  if (!a0 || !au || !av) return null;
  const 縮 = o.縮尺 || 1;
  // 1グリッドが画面で何画素か（向きで縮むので u・v の短い方）
  const 画素毎g = Math.min(Math.hypot(au.x - a0.x, au.y - a0.y), Math.hypot(av.x - a0.x, av.y - a0.y)) * 縮;
  if (!(画素毎g > 1e-6)) return null;
  const 間隔m = sketchGridNiceStep(画素毎g / mpp, o.目標画素 || 16);
  if (!間隔m) return null;
  const 間 = 間隔m / mpp;   // グリッド
  // 見えている範囲（隅が当たらない＝空や地平の向きなら、当たった隅と原点のまわり 60 本ぶんに絞る）
  //   【2026-12-14】隅の光線が平面とほぼ平行（カメラが平面へ回っている途中）だと、当たる所が無限・非数になる。
  //   無限の点を範囲に入れると下の繰り返しが終わらずページが固まった（比較の動画を撮っていて見つけた）。有限の点だけを「当たった」とする
  const 有限 = (p) => !!p && Number.isFinite(p.s) && Number.isFinite(p.t);
  const 隅ら = (o.隅 || []).map(p => 有限(p) ? p : null);
  const 当 = 隅ら.filter(Boolean);
  let s0, s1, t0, t1;
  if (当.length >= 2) {
    s0 = Math.min(...当.map(p => p.s)); s1 = Math.max(...当.map(p => p.s));
    t0 = Math.min(...当.map(p => p.t)); t1 = Math.max(...当.map(p => p.t));
  } else { s0 = t0 = -30 * 間; s1 = t1 = 30 * 間; }
  if (隅ら.some(p => !p)) { const R = 60 * 間;
    s0 = Math.max(s0, -R + (当.length ? Math.min(...当.map(p => p.s)) : 0)); s1 = Math.min(s1, R + (当.length ? Math.max(...当.map(p => p.s)) : 0));
    t0 = Math.max(t0, -R + (当.length ? Math.min(...当.map(p => p.t)) : 0)); t1 = Math.min(t1, R + (当.length ? Math.max(...当.map(p => p.t)) : 0)); }
  const 最大 = o.最大本数 || 160;
  let 刻 = 間, 刻m = 間隔m;
  while (((s1 - s0) / 刻 > 最大 || (t1 - t0) / 刻 > 最大) && 刻 < 1e9) { 刻 *= 5; 刻m *= 5; }
  const 細 = [], 太 = [], 字 = [];
  const 線 = (s, t, s2, t2) => { const a = o.写す(点(s, t)), b = o.写す(点(s2, t2)); return (a && b) ? [a, b] : null; };
  const 符u = o.符u || 1, 符v = o.符v || 1;
  const 文 = (L) => (typeof o.長さの文字 === 'function') ? o.長さの文字(L) : String(+L.toFixed(3));
  const iS0 = Math.ceil(s0 / 刻), iS1 = Math.floor(s1 / 刻), iT0 = Math.ceil(t0 / 刻), iT1 = Math.floor(t1 / 刻);
  // 線の数が決まらない・多すぎるときは描かない（必ず終わる。上限は 最大本数 の2倍）
  if (![iS0, iS1, iT0, iT1].every(Number.isFinite) || iS1 - iS0 > 最大 * 2 || iT1 - iT0 > 最大 * 2) return null;
  const 軸の上 = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  for (let i = iS0; i <= iS1; i++) {
    const s = i * 刻; if (i === 0) continue;
    const L = 線(s, t0, s, t1); if (!L) continue;
    if (i % 5 === 0) { 太.push(L); const p = o.写す(点(s, 軸の上(0, t0, t1))); if (p) 字.push({ x: p.x, y: p.y, 文: 文(符u * i * 刻m), 軸: 'u' }); }
    else 細.push(L);
  }
  for (let i = iT0; i <= iT1; i++) {
    const t = i * 刻; if (i === 0) continue;
    const L = 線(s0, t, s1, t); if (!L) continue;
    if (i % 5 === 0) { 太.push(L); const p = o.写す(点(軸の上(0, s0, s1), t)); if (p) 字.push({ x: p.x, y: p.y, 文: 文(符v * i * 刻m), 軸: 'v' }); }
    else 細.push(L);
  }
  const 軸u = (t0 <= 0 && t1 >= 0) ? 線(s0, 0, s1, 0) : null;
  const 軸v = (s0 <= 0 && s1 >= 0) ? 線(0, t0, 0, t1) : null;
  return { 細, 太, 軸u, 軸v, 字, 間隔m: 刻m };
}

if (typeof window !== 'undefined') window.__sketchGridBuildForCheck = sketchGridBuild;   // 検査用（製品は読まない）

// ════ スケッチ パレット ════
//   c = { 開, 開閉, 正面, グリッド, グリッド切替, 長方形の種類: 'rect'|'rectC'|null, 長方形を選ぶ(k), 終了, 終了の可否 }
function FusionSketchPalette({ c }) {
  const [畳み, set畳み] = React.useState({ 状態: false, 形: false, 設定: false });
  if (!c) return null;
  const 押せない = 'いまは切り替えられません（まだ入っていません）';
  const 行 = (名, 中身, 鍵) => (<div key={鍵 || 名} data-sketch-palette-row={鍵 || 名}
    style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '3px 10px', fontSize: 12, color: '#1E293B' }}>
    <span>{名}</span>{中身}</div>);
  const チェック = (鍵, 値, 切替) => (<input type="checkbox" data-sketch-palette-check={鍵} checked={!!値} disabled={!切替}
    title={切替 ? '' : 押せない} onChange={() => { if (切替) 切替(); }}
    style={{ margin: 0, cursor: 切替 ? 'pointer' : 'default', opacity: 切替 ? 1 : 0.55 }} />);
  const 見出し = (鍵, 名) => (<div data-sketch-palette-section={鍵} onClick={() => set畳み(p => Object.assign({}, p, { [鍵]: !p[鍵] }))}
    style={{ display: 'flex', alignItems: 'center', gap: 4, padding: '4px 8px', fontSize: 12, fontWeight: 700, color: '#334155',
      cursor: 'pointer', borderTop: '1px solid #E2E8F0' }}>
    <span style={{ fontSize: 9 }}>{畳み[鍵] ? '▸' : '▾'}</span>{名}</div>);
  const 種 = c.長方形の種類;
  const 種のボタン = (k, 名, 可) => (<button key={k} data-sketch-palette-rect={k} aria-pressed={種 === k ? 'true' : 'false'} disabled={!可}
    title={可 ? 名 : 名 + '（' + 押せない + '）'} onClick={(e) => { e.stopPropagation(); if (可 && c.長方形を選ぶ) c.長方形を選ぶ(k); }}
    style={{ width: 26, height: 22, padding: 0, display: 'grid', placeItems: 'center', borderRadius: 3,
      border: '1px solid ' + (種 === k ? '#2563EB' : '#CBD5E1'), background: 種 === k ? '#DBEAFE' : '#FFFFFF',
      color: 可 ? '#1E293B' : '#94A3B8', cursor: 可 ? 'pointer' : 'default' }}>
    <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.6">
      {k === 'rect' && <rect x="4" y="6" width="16" height="12" />}
      {k === 'rect3' && <path d="M3 14l11-8 5 7-11 8z" />}
      {k === 'rectC' && <g><rect x="4" y="6" width="16" height="12" /><circle cx="12" cy="12" r="1.4" fill="currentColor" /></g>}
    </svg></button>);
  return (<div data-sketch-palette data-sketch-palette-open={c.開 ? '1' : '0'}
    onMouseDown={(e) => e.stopPropagation()} onClick={(e) => e.stopPropagation()} onWheel={(e) => e.stopPropagation()}
    onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); }}
    style={{ position: 'absolute', right: 8, top: 96, zIndex: 43, width: 208, background: 'rgba(248,250,252,0.97)',
      border: '1px solid #CBD5E1', borderRadius: 4, boxShadow: '0 4px 14px rgba(15,23,42,0.16)', userSelect: 'none',
      fontFamily: "'Segoe UI', 'Noto Sans JP', sans-serif", maxHeight: 'calc(100% - 140px)', overflowY: 'auto' }}>
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '4px 8px', background: '#E2E8F0' }}>
      <span style={{ fontSize: 12, fontWeight: 700, color: '#1E293B' }}>スケッチ パレット</span>
      <button data-sketch-palette-toggle onClick={(e) => { e.stopPropagation(); if (c.開閉) c.開閉(); }} title={c.開 ? '畳む' : '開く'}
        style={{ border: 'none', background: 'transparent', cursor: 'pointer', fontSize: 13, lineHeight: 1, color: '#334155' }}>{c.開 ? '−' : '+'}</button>
    </div>
    {c.開 && (<>
      {見出し('状態', 'ステータス')}
      {!畳み.状態 && 行('拘束', <span style={{ fontSize: 11, color: '#64748B' }} title={押せない}>まだありません</span>, '拘束の状態')}
      {種 && 見出し('形', 'フィーチャ オプション')}
      {種 && !畳み.形 && 行('長方形', <span style={{ display: 'flex', gap: 3 }}>{種のボタン('rect', '2点指定の長方形', true)}{種のボタン('rect3', '3点指定の長方形', false)}{種のボタン('rectC', '中心の長方形', true)}</span>, '長方形の種類')}
      {見出し('設定', 'オプション')}
      {!畳み.設定 && (<>
        {行('線種', <span style={{ fontSize: 11, color: '#94A3B8' }} title={押せない}>—</span>, '線種')}
        {行('ビュー正面', <button data-sketch-palette-lookat onClick={(e) => { e.stopPropagation(); if (c.正面) c.正面(); }}
          title="スケッチの平面を真正面から見ます"
          style={{ border: '1px solid #CBD5E1', borderRadius: 3, background: '#FFFFFF', cursor: 'pointer', padding: '1px 6px', fontSize: 11 }}>正面</button>, 'ビュー正面')}
        {行('スケッチ グリッド', チェック('grid', c.グリッド, c.グリッド切替), 'スケッチ グリッド')}
        {行('スナップ', チェック('snap', false, null), 'スナップ')}
        {行('スライス', チェック('slice', false, null), 'スライス')}
        {行('プロファイル', チェック('profile', true, null), 'プロファイル')}
        {行('ポイント数', チェック('points', true, null), 'ポイント数')}
        {行('寸法', チェック('dims', true, null), '寸法')}
        {行('拘束', チェック('constraints', false, null), '拘束')}
        {行('投影されたジオメトリ', チェック('projected', false, null), '投影されたジオメトリ')}
        {行('構築ジオメトリ', チェック('construction', false, null), '構築ジオメトリ')}
        {行('3D スケッチ', チェック('sketch3d', false, null), '3D スケッチ')}
      </>)}
      <div style={{ padding: '6px 8px', borderTop: '1px solid #E2E8F0', display: 'flex', justifyContent: 'flex-end' }}>
        <button data-sketch-palette-finish disabled={c.終了の可否 === false} onClick={(e) => { e.stopPropagation(); if (c.終了) c.終了(); }}
          style={{ border: '1px solid #94A3B8', borderRadius: 3, background: '#FFFFFF', cursor: 'pointer', padding: '3px 10px', fontSize: 12 }}>スケッチを終了</button>
      </div>
    </>)}
  </div>);
}
