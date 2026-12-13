// ===== 国土地理院の窓 =====
// 2026-11-22 新設。ユーザー要望:
//   「新たにウインドウを設ける。そのウインドウ内に『地面を作る』ボタンを設け、押すと
//    国土地理院のDEMを取得し3次元図にも反映する。3次元図と国土地理院の座標をリンクさせる
//    必要があり、『3次元範囲を設定』で2点で作った四角をフィールドとする」
//
// 【設計】
// ・地図はライブラリを足さず、地理院タイル（std）を <img> で並べるだけ。Cesium に依存しない
//   （2026-09-23 裁定「Cesium が使えなくても機能を失わない」）。
// ・タイルの座標計算・標高の読み取りは src/gsiTiles.js（葉）1か所。ここには式を書き写さない。
// ・「3次元範囲を設定」は commitFieldPolygon（cesiumUtils.js）を呼ぶだけ。
//   原点と縮尺を決める式は fieldFrameFromPolygon 1か所で、Cesium の多角形と同じ道を通る。
// ・「地面を作る」は terrain.js の parseTerrainJSON が受ける形を作って onTerrain へ渡す。
//   3次元図は既存の terrainMesh の経路でそのまま描く（描き手を増やさない）。

// ===== 色を選ぶ小窓（自前・2026-12-03 ユーザー要望「建物の8色選択は、画像の256色の時に合わせて下に表示するようにして」）=====
// ブラウザの色選び（<input type=color> の窓）には部品を足せないので、同じ部品（色の面・色相の帯・スポイト・RGB）を自前で作り、
// その下に決まった色（既定の色＋建物の色の8色）を並べる。外部の部品は使わない。
// 色は動かしている間も今の色として渡す（ブラウザの色選びと同じ）。決まった色を押すと、その色にして閉じる。外を押す・Esc で閉じる。
const _cpHex2rgb = (h) => { const m = /^#?([0-9a-f]{6})$/i.exec(String(h || '').trim()); if (!m) return null; const n = parseInt(m[1], 16); return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 }; };
const _cpRgb2hex = (r, g, b) => '#' + [r, g, b].map(v => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('').toUpperCase();
const _cpRgb2hsv = (r, g, b) => { r /= 255; g /= 255; b /= 255; const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
  let h = 0; if (d) { if (mx === r) h = ((g - b) / d) % 6; else if (mx === g) h = (b - r) / d + 2; else h = (r - g) / d + 4; h *= 60; if (h < 0) h += 360; }
  return { h, s: mx ? d / mx : 0, v: mx }; };
const _cpHsv2rgb = (h, s, v) => { const c = v * s, x = c * (1 - Math.abs(((h / 60) % 2) - 1)), m = v - c;
  const [r, g, b] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
  return { r: (r + m) * 255, g: (g + m) * 255, b: (b + m) * 255 }; };
// ── 国土地理院の窓の道具の帯のボタン（2026-12-03・見た目は主／副／消すの3種類だけ）──
//   属性をまとめて渡す {...} は使わない（変換後に補助関数が App.jsx と二重に出来て読み込みが止まる）
function GsiTbBtn({ gsi, neu, v, o, disabled, onClick, style, compact, expanded, children }) {
  const x = o || {};
  if (!neu) return (
    <button data-gsi-btn={gsi} title={x.title} disabled={disabled} onClick={onClick}
      style={Object.assign({ background: x.old || 'rgba(100,116,139,0.9)', color: '#fff', border: 'none', borderRadius: 3,
        padding: '3px 10px', cursor: 'pointer', fontSize: 12, fontFamily: 'sans-serif' }, style || {})}>{children}</button>);
  return (
    <button data-gsi-btn={gsi} className="gsi-tb-btn" data-v={v} data-mode={x.mode || undefined}
      aria-pressed={x.pressed == null ? undefined : !!x.pressed} aria-expanded={expanded == null ? undefined : !!expanded}
      aria-haspopup={expanded == null ? undefined : 'menu'} aria-label={compact ? x.title : undefined} data-compact={compact ? '1' : undefined}
      title={x.title} disabled={disabled} onClick={onClick} style={style}>{children}</button>);
}
// 新しい帯は中に1段かませる（行の頭に来た区切り線を切り取るため左へずらす）。従来はそのまま
function GsiTbRow({ neu, children }) { return neu ? <div className="gsi-tb-row">{children}</div> : <>{children}</>; }
// 道具の帯のアイコン（14px・線の色は文字と同じ）
function gsiTbIcon(name) {
  const h = React.createElement;
  const 枠 = (w, kids) => h('svg', { width: w, height: w, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.6,
    strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true, style: { flex: 'none' } }, ...kids);
  const 点 = (cx, cy, r) => h('circle', { cx, cy, r, fill: 'currentColor', stroke: 'none' });
  if (name === 'range') return 枠(14, [h('rect', { x: 2.5, y: 2.5, width: 11, height: 11, rx: 1, strokeDasharray: '2.6 2' }), 点(2.5, 2.5, 1.3), 点(13.5, 13.5, 1.3)]);
  if (name === 'ground') return 枠(14, [h('path', { d: 'M1.5 13.5 L6 6 L8.5 9.5 L10.5 7 L14.5 13.5 Z' })]);
  if (name === 'building') return 枠(14, [h('rect', { x: 3, y: 2.5, width: 7, height: 11 }), h('path', { d: 'M10 6.5 h3 v7 h-3' }), h('path', { d: 'M5 5 h1 M7.5 5 h1 M5 7.5 h1 M7.5 7.5 h1 M5 10 h1 M7.5 10 h1' })]);
  if (name === 'eye') return 枠(14, [h('path', { d: 'M1.5 8 C3.5 4.5 12.5 4.5 14.5 8 C12.5 11.5 3.5 11.5 1.5 8 Z' }), h('circle', { cx: 8, cy: 8, r: 2 })]);
  if (name === 'eyeoff') return 枠(14, [h('path', { d: 'M1.5 8 C3.5 4.5 12.5 4.5 14.5 8 C12.5 11.5 3.5 11.5 1.5 8 Z', opacity: 0.55 }), h('path', { d: 'M2.5 13.5 L13.5 2.5' })]);
  if (name === 'palette') return 枠(14, [h('path', { d: 'M8 1.8 C4.3 1.8 1.8 4.6 1.8 7.9 C1.8 11.4 4.6 14.2 7.6 14.2 C8.8 14.2 9.2 13.4 8.8 12.5 C8.3 11.4 9 10.4 10.2 10.4 H11.6 C13.2 10.4 14.2 9.3 14.2 7.8 C14.2 4.5 11.4 1.8 8 1.8 Z' }), 点(5, 7.5, 0.9), 点(7.5, 4.8, 0.9), 点(10.8, 6.3, 0.9)]);
  if (name === 'trash') return 枠(14, [h('path', { d: 'M2.5 4.5 h11 M6 4.5 V3 h4 v1.5 M4 4.5 l0.7 9 h6.6 l0.7 -9' }), h('path', { d: 'M6.8 7 v4.5 M9.2 7 v4.5' })]);
  if (name === 'caret') return 枠(10, [h('path', { d: 'M4 6 L8 10 L12 6' })]);
  return null;
}

function ColorPickPop({ value, onChange, presets, defaultColor, anchor, onClose, keyName }) {
  const rgb0 = _cpHex2rgb(value) || { r: 168, g: 178, b: 189 };
  const [hsv, setHsv] = React.useState(() => _cpRgb2hsv(rgb0.r, rgb0.g, rgb0.b));
  const _今の色 = _cpHsv2rgb(hsv.h, hsv.s, hsv.v);
  const 今 = _cpRgb2hex(_今の色.r, _今の色.g, _今の色.b);
  // 外から色が変わった（↺・決まった色）ときは合わせる（色相は保てる限り保つ）
  React.useEffect(() => { const c = _cpHex2rgb(value); if (c && _cpRgb2hex(c.r, c.g, c.b) !== 今) { const n = _cpRgb2hsv(c.r, c.g, c.b); setHsv(o => ({ h: n.s ? n.h : o.h, s: n.s, v: n.v })); } }, [value]);
  const 渡す = (n) => { setHsv(n); const c = _cpHsv2rgb(n.h, n.s, n.v); if (typeof onChange === 'function') onChange(_cpRgb2hex(c.r, c.g, c.b)); };
  const 箱 = React.useRef(null);
  React.useEffect(() => {
    const 外 = (e) => { if (箱.current && !箱.current.contains(e.target) && !(e.target.closest && e.target.closest('[data-color-pick-opener]'))) onClose(); };
    const 鍵 = (e) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('mousedown', 外, true); document.addEventListener('keydown', 鍵, true);
    return () => { document.removeEventListener('mousedown', 外, true); document.removeEventListener('keydown', 鍵, true); };
  }, [onClose]);
  const 掴む = (ev, 計算) => {
    ev.preventDefault(); ev.stopPropagation();
    const el = ev.currentTarget, r = el.getBoundingClientRect();
    const 動 = (e) => 計算((e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height);
    動(ev);
    const 上 = () => { window.removeEventListener('pointermove', 動); window.removeEventListener('pointerup', 上); };
    window.addEventListener('pointermove', 動); window.addEventListener('pointerup', 上);
  };
  const 切る = (v) => Math.max(0, Math.min(1, v));
  const c = _cpHsv2rgb(hsv.h, hsv.s, hsv.v), R = Math.round(c.r), G = Math.round(c.g), B = Math.round(c.b);
  const 並 = [...new Set([...(defaultColor ? [defaultColor] : []), ...(Array.isArray(presets) ? presets : [])].map(x => String(x).toUpperCase()))];
  const W = 240, H = 140;
  const 置き = anchor ? { left: Math.max(4, Math.min(anchor.left, (typeof window !== 'undefined' ? window.innerWidth : 1200) - W - 24)),
    top: (anchor.bottom + 4 + 330 > (typeof window !== 'undefined' ? window.innerHeight : 800)) ? Math.max(4, anchor.top - 334) : anchor.bottom + 4 } : { left: 100, top: 100 };
  const 数 = (ch, v) => (
    <label style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 2, fontSize: 11, color: '#334155' }}>
      <input data-color-pick-rgb={ch} type="number" min={0} max={255} value={v}
        style={{ width: 50, fontSize: 13, padding: '3px 2px', textAlign: 'center', border: '1px solid #cbd5e1', borderRadius: 4 }}
        onChange={(e) => { const n = Math.max(0, Math.min(255, parseInt(e.target.value, 10) || 0)); const q = { r: R, g: G, b: B, [ch]: n }; const h2 = _cpRgb2hsv(q.r, q.g, q.b); 渡す({ h: h2.s ? h2.h : hsv.h, s: h2.s, v: h2.v }); }} />
      {ch.toUpperCase()}
    </label>);
  const 中身 = (
    <div ref={箱} data-color-pick={keyName || '1'} onMouseDown={(e) => e.stopPropagation()}
      style={{ position: 'fixed', left: 置き.left, top: 置き.top, zIndex: 100000, width: W + 20, background: '#fff', borderRadius: 8, padding: 10,
        boxShadow: '0 6px 24px rgba(0,0,0,0.35)', border: '1px solid #cbd5e1', fontFamily: "'Segoe UI',sans-serif", userSelect: 'none' }}>
      {/* 色の面（横＝鮮やかさ・縦＝明るさ） */}
      <div data-color-pick-sv="1" onPointerDown={(e) => 掴む(e, (x, y) => 渡す({ h: hsv.h, s: 切る(x), v: 1 - 切る(y) }))}
        style={{ position: 'relative', width: W, height: H, borderRadius: 4, cursor: 'crosshair', touchAction: 'none',
          background: 'linear-gradient(to top, #000, rgba(0,0,0,0)), linear-gradient(to right, #fff, hsl(' + hsv.h + ',100%,50%))' }}>
        <div style={{ position: 'absolute', left: hsv.s * W - 7, top: (1 - hsv.v) * H - 7, width: 14, height: 14, borderRadius: '50%',
          border: '2px solid #fff', boxShadow: '0 0 0 1px rgba(0,0,0,0.6)', pointerEvents: 'none' }} />
      </div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: 10 }}>
        {typeof window !== 'undefined' && 'EyeDropper' in window && (
          <button data-color-pick-eye="1" title="画面の色を拾う（スポイト）"
            style={{ width: 26, height: 26, border: 'none', background: 'none', cursor: 'pointer', padding: 0 }}
            onClick={() => { try { new window.EyeDropper().open().then(r => { const q = _cpHex2rgb(r && r.sRGBHex); if (q) { const h2 = _cpRgb2hsv(q.r, q.g, q.b); 渡す({ h: h2.s ? h2.h : hsv.h, s: h2.s, v: h2.v }); } }).catch(() => {}); } catch (_) {} }}>
            <svg width="20" height="20" viewBox="0 0 24 24"><path d="M20.7 5.6l-2.3-2.3a1 1 0 0 0-1.4 0l-3.1 3.1-1.9-1.9-1.4 1.4 1.4 1.4L4 15.3V20h4.7l8-8 1.4 1.4 1.4-1.4-1.9-1.9 3.1-3.1a1 1 0 0 0 0-1.4zM7.9 18H6v-1.9l7.9-7.9 1.9 1.9L7.9 18z" fill="#334155"/></svg>
          </button>)}
        <div data-color-pick-now={今} style={{ width: 30, height: 30, borderRadius: '50%', background: 今, border: '1px solid #94a3b8', flex: 'none' }} />
        {/* 色相の帯 */}
        <div data-color-pick-hue="1" onPointerDown={(e) => 掴む(e, (x) => 渡す({ h: 切る(x) * 359.9, s: hsv.s, v: hsv.v }))}
          style={{ position: 'relative', flex: 1, height: 12, borderRadius: 6, cursor: 'pointer', touchAction: 'none',
            background: 'linear-gradient(to right, #f00 0%, #ff0 17%, #0f0 33%, #0ff 50%, #00f 67%, #f0f 83%, #f00 100%)' }}>
          <div style={{ position: 'absolute', left: 'calc(' + (hsv.h / 360 * 100) + '% - 7px)', top: -1, width: 14, height: 14, borderRadius: '50%',
            border: '2px solid #fff', boxShadow: '0 0 0 1px rgba(0,0,0,0.6)', background: 'hsl(' + hsv.h + ',100%,50%)', pointerEvents: 'none', boxSizing: 'border-box' }} />
        </div>
      </div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginTop: 10 }}>
        {数('r', R)}{数('g', G)}{数('b', B)}
        <label style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 2, fontSize: 11, color: '#334155' }}>
          <input data-color-pick-hex="1" key={今} defaultValue={今}
            style={{ width: 70, fontSize: 13, padding: '3px 2px', textAlign: 'center', border: '1px solid #cbd5e1', borderRadius: 4 }}
            onInput={(e) => { const q = _cpHex2rgb(e.target.value); if (q) { const h2 = _cpRgb2hsv(q.r, q.g, q.b); 渡す({ h: h2.s ? h2.h : hsv.h, s: h2.s, v: h2.v }); } }} />
          16進
        </label>
      </div>
      {/* 決まった色（既定の色＋建物の色の8色） */}
      {並.length > 0 && (
        <div data-color-pick-swatches="1" style={{ borderTop: '1px solid #e2e8f0', marginTop: 10, paddingTop: 8 }}>
          <div style={{ fontSize: 11, color: '#475569', marginBottom: 5 }}>決まった色</div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(9, 1fr)', gap: 4 }}>
            {並.map(x => {
              const 選 = x === 今, 既 = defaultColor && String(defaultColor).toUpperCase() === x;
              return (
                <button key={x} data-color-pick-swatch={x} title={x + (既 ? '（既定）' : '')}
                  style={{ height: 22, background: x, cursor: 'pointer', borderRadius: 4, padding: 0, boxSizing: 'border-box',
                    border: 選 ? '2px solid #f97316' : '1px solid #94a3b8', outline: 既 ? '1px dashed #64748b' : 'none', outlineOffset: 1 }}
                  onClick={() => { if (typeof onChange === 'function') onChange(x); onClose(); }} />);
            })}
          </div>
        </div>)}
    </div>);
  return (typeof ReactDOM !== 'undefined' && ReactDOM.createPortal && typeof document !== 'undefined') ? ReactDOM.createPortal(中身, document.body) : 中身;
}

// ══ 地理院の読み取り結果（緯度経度）を図の形にする・2026-12-13 切り出し（中身は 建物を取り込む の従来のまま）══
//   広い範囲（docs/WIDE_RANGE_SPEC.md）で、見えている所のタイルだけを読んで図に入れるときも同じこれを使う（形の作り方を2つ持たない）。
//   r … gsiLoadBuildings の戻り／譲る … gsiMakeYielder の戻り（無ければ譲らない）／onStep(i, n) … 進み具合
//   返す: { items（図の座標）, 範囲の外, 切り取った, 芯ら }
async function gsiResultToGrid(r, 譲る, onStep) {
  if (typeof 譲る !== 'function') 譲る = async () => false;
  const _範囲の形 = () => { const p = (typeof getSavedFieldPolygon === 'function') ? getSavedFieldPolygon() : null; return p && p.length >= 3 ? p : null; };
  const _中 = (P, q) => { let c = false; for (let i = 0, j = P.length - 1; i < P.length; j = i++) { const a = P[i], b = P[j];
    if ((a.lat > q.lat) !== (b.lat > q.lat) && q.lng < (b.lng - a.lng) * (q.lat - a.lat) / (b.lat - a.lat) + a.lng) c = !c; } return c; };
  const _グ = (a) => a.map(q => { const g = geoToGrid(q.lat, q.lng); return { x: g.x, y: g.y }; });
  // 【範囲の中だけ取り込む・2026-11-28】範囲（フィールドの形）が四角でなくても、その中だけにする。
  //   建物＝重心が形の中／地面に塗る面（道路・水面）＝少しでも形にかかるもの（はみ出した分は描くときに形で切る）。
  //   旗 window.__GSI_IMPORT_IN_FIELD = false で従来（図面の四角の中を全部）
  let 範囲の外 = 0;
  const _形 = !(typeof window !== 'undefined' && window.__GSI_IMPORT_IN_FIELD === false) ? _範囲の形() : null;
  const _採る = (it) => {
    if (!_形) return true;
    const 点 = it.ring || it.輪 || it.中心線 || [];
    if (!点.length) return true;
    if (it.塗る) return 点.some(q => _中(_形, q));
    let la = 0, lo = 0; for (const q of 点) { la += q.lat; lo += q.lng; }
    return _中(_形, { lat: la / 点.length, lng: lo / 点.length });
  };
  // 【範囲の線をまたぐ建物は描写範囲で切り取る・2026-11-28 ユーザー裁定「描写範囲に従い建物を切り取って表現してくれ」】
  //   従来は「重心が範囲の中なら形のまま取り込む」ので、範囲の外へはみ出して描かれていた。
  //   建物の足元の形を描写範囲（範囲の形／四角なら図面の四角＝ cesiumUtils.js の drawAreaPolygonGrid）と重なる部分だけにする。
  //   重なりが2つに分かれたら2つの建物にする。重なりが無ければ取り込まない。
  //   旗 window.__GSI_CLIP_BUILDINGS_TO_AREA = false で従来（重心で決めて形は切らない）
  const _切る = !(typeof window !== 'undefined' && window.__GSI_CLIP_BUILDINGS_TO_AREA === false)
    && typeof drawAreaPolygonGrid === 'function' && typeof clipPolygonByPolygon === 'function';
  const _描写範囲 = _切る ? drawAreaPolygonGrid() : null;
  let 切り取った = 0;
  const _建物か = (it) => !it.塗る && Array.isArray(it.ring) && it.ring.length >= 3;
  const _中の = [];
  if (onStep) onStep(0, r.items.length);
  let _何件目 = 0;
  for (const it of r.items) {
    if (await 譲る() && onStep) onStep(_何件目, r.items.length);
    _何件目++;
    if (_切る && _建物か(it)) {
      const G = _グ(it.ring);
      // 建物の中庭（穴）も図の座標へ（2026-12-08）。切り取った片には、その片の中に丸ごと入る穴だけ付ける
      //   （範囲の線をまたぐ穴は扱えないので付けない＝その部分は埋める）
      const _穴G = Array.isArray(it.穴) ? it.穴.map(_グ).filter(H => H.length >= 3) : [];
      const _中か = (P, q) => { let c = false; for (let i = 0, j = P.length - 1; i < P.length; j = i++) { const a = P[i], b = P[j];
        if ((a.y > q.y) !== (b.y > q.y) && q.x < (b.x - a.x) * (q.y - a.y) / (b.y - a.y) + a.x) c = !c; } return c; };
      const _穴の内 = (片) => _穴G.filter(H => H.every(q => _中か(片, q)));
      // ★頂点が全部中でも、凹んだ範囲（L字など）では辺がくぼみを横切ることがあるので、必ず重なりを計算する
      const 片ら = clipPolygonByPolygon(G, _描写範囲);
      if (!片ら.length) { 範囲の外++; continue; }
      const _面積 = (P) => { let a = 0; for (let k = 0; k < P.length; k++) { const p = P[k], q = P[(k + 1) % P.length]; a += p.x * q.y - q.x * p.y; } return Math.abs(a / 2); };
      if (片ら.length === 1 && Math.abs(_面積(片ら[0]) - _面積(G)) <= 1e-6 * Math.max(1, _面積(G))) { _中の.push(Object.assign({}, it, { _G: G, _穴: _穴G })); continue; }
      切り取った++;
      片ら.forEach((片, k) => _中の.push(Object.assign({}, it, { _G: 片, _穴: _穴の内(片), key: it.key + (片ら.length > 1 ? '#' + (k + 1) : '#切'),
        srcAdd: Object.assign({}, it.srcAdd || {}, { 範囲で切った: true }) })));
      continue;
    }
    if (_採る(it)) _中の.push(it); else 範囲の外++;
  }
  const items = _中の.map(it => {
    const 他 = Object.assign({}, it); delete 他.ring; delete 他.中心線;
    // 【塗る面は中心線＋幅で運ぶ・2026-11-24】輪（ring）を持たないので points も作らない。
    //   帯は描く側（地面の canvas・平面図）が地面の起伏に乗せて作る。
    if (it.塗る && Array.isArray(it.中心線)) return Object.assign(他, { 中心線: _グ(it.中心線) });
    // 【交差点の角は形（輪）で運ぶ・2026-11-27】道路縁の線から取った隅切りの面
    // 島（穴）も同じ変換でグリッドへ（2026-11-28）
    if (it.塗る && Array.isArray(it.輪)) return Object.assign(他, { 輪: _グ(it.輪) },
      Array.isArray(it.穴) && it.穴.length ? { 穴: it.穴.map(_グ) } : {});
    delete 他._G; delete 他._穴; delete 他.穴;
    // 建物の中庭（穴）: 範囲で切ったときは切った片の中の穴（_穴）。切らない経路では緯度経度の穴をそのまま図の座標へ
    const _穴ら = Array.isArray(it._穴) ? it._穴 : (Array.isArray(it.穴) ? it.穴.map(_グ).filter(H => H.length >= 3) : []);
    return Object.assign(他, { points: it._G || _グ(it.ring || []) }, _穴ら.length ? { 穴: _穴ら } : {});
  });
  // 【道路の芯（高さの計算用）・2026-12-04】塗る物ではないので件数・上限には数えず、取り込みの最後に一緒に渡す。
  //   範囲の外の線も落とさない（範囲にかかる縁の線の面が、範囲の外の中心線の高さを使う）。範囲の外の地面は描く側がデータ無しとして扱う
  const 芯ら = (Array.isArray(r.道路の芯線) ? r.道路の芯線 : [])
    .map(it => Object.assign({}, it, { 芯線: _グ(it.芯線) }));
  return { items, 範囲の外, 切り取った, 芯ら };
}

function GsiMapPanel({ bldNameMode, bldNameLevels, onTerrain, terrain, gridN, demSource, onClose, onBuildings, onRemoveBuildings, onWideRangeStart, baseMap, importMax, focusReq,
                       impColorKinds, impColors, impColorDefaults, onImpColors, onRecolorImported, mapBuildings,
                       focusMarkClear, selectedBldId, showBldBadges, onSelectBld, onHoverBld, onFocusBld, onDeleteBld, impColorPresets }) {
  const boxRef = React.useRef(null);
  const [size, setSize] = React.useState({ w: 480, h: 320 });
  const [view, setView] = React.useState(() => {
    const poly = (typeof getSavedFieldPolygon === 'function') ? getSavedFieldPolygon() : null;
    if (poly && poly.length >= 3) {
      const lats = poly.map(p => p.lat), lngs = poly.map(p => p.lng);
      return { lat: (Math.min(...lats) + Math.max(...lats)) / 2, lng: (Math.min(...lngs) + Math.max(...lngs)) / 2, z: 16, rot: 0 };
    }
    const o = (typeof GEO_ORIGIN !== 'undefined' && GEO_ORIGIN) ? GEO_ORIGIN : { lat: 33.275, lng: 131.667 };
    return { lat: o.lat, lng: o.lng, z: 15, rot: 0 };
  });
  // 地図を回している間の控え（中ボタン／Ctrl＋左ボタンのドラッグ）{ a0: 押した点の角度, rot0 }
  const rotRef = React.useRef(null);
  // Alt を押している間は直角に吸い付かない（印も出さない）。描き直しのために持つ
  const [alt, setAlt] = React.useState(false);
  const [shift, setShift] = React.useState(false);   // Shift を押している間は画面の垂直・水平に寄せる（点をつなぐとき）
  const [pickMode, setPickMode] = React.useState(false);
  // 【範囲の指定・2026-11-28 ユーザー要望】ドラッグ＝四角で囲む（離したら確認）／クリック＝点をつないでいき、
  //   始点をクリックすると閉じた形（建物を点で結んで作るときと同じ）。地面と建物の取り込みもその範囲の中だけ。
  const [pts, setPts] = React.useState([]);          // クリックでつないだ点 [{lat,lng}]
  const [hover, setHover] = React.useState(null);     // 範囲指定中のカーソル位置
  const [四角, set四角] = React.useState(null);       // ドラッグ中の四角 { a, b }（緯度経度）
  const pickRef = React.useRef(null);                  // 押した点 { sx, sy, p, 動いた }
  const 範囲の案内 = 'ドラッグで四角を囲む／クリックで点をつなぎ、始点をクリックか右クリックで閉じる（直角・始点に吸い付く・Shift で垂直水平・Alt で吸い付かない／Backspace で1点戻す・Esc でやめる）';
  const [busy, setBusy] = React.useState(null);       // 取得中の進捗の文字
  const [msg, setMsg] = React.useState('');
  // 【長い知らせはたたむ・2026-12-02 ユーザー報告「取り込んだ結果の下の文字ずっと出てて邪魔」】
  //   取り込みの結果は数行にわたり、地図の下を出しっぱなしで狭めていた。長い知らせは1行にたたみ（はみ出す分は「…」）、
  //   「詳しく」で全文（高さに上限・はみ出す分は送り）、「×」で消す。新しい知らせが来たらたたんだ状態から。
  //   旗 window.__GSI_MSG_FOLD = false で従来（全文を出しっぱなし）
  const [msgOpen, setMsgOpen] = React.useState(false);
  // 【取り込む建物の色・2026-12-02】「建物の色」で開く欄。色の表は App が持つ（取り込みで使う・このPCに残す）
  const [colorOpen, setColorOpen] = React.useState(false);
  // 「消す ▾」の小メニュー（2026-12-03）。開いている間は、外を押す・Esc で閉じる
  const [消す開, set消す開] = React.useState(false);
  const 消すRef = React.useRef(null);
  React.useEffect(() => {
    if (!消す開) return undefined;
    const 外 = (e) => { const el = 消すRef.current; if (el && !el.contains(e.target)) set消す開(false); };
    const 鍵 = (e) => { if (e.key === 'Escape') set消す開(false); };
    document.addEventListener('mousedown', 外, true);
    window.addEventListener('keydown', 鍵, true);
    return () => { document.removeEventListener('mousedown', 外, true); window.removeEventListener('keydown', 鍵, true); };
  }, [消す開]);
  const [recolorAll, setRecolorAll] = React.useState(false);
  // 【決まった色からも選べる・2026-12-02 ユーザー指摘「16進数だけでなくこの8色も選べるべきではないか」】
  //   各色の「▾」で色見本（建物の色の8色＋その種類の既定の色）を出し、押すとその色にする。開いている種類を1つ持つ
  const [色見本, set色見本] = React.useState(null);
  // 【色を選ぶ小窓・2026-12-03】色の四角を押すと自前の色選び（色の面・色相・RGB・スポイト）＋その下に決まった色。
  //   旗 window.__GSI_COLOR_PICKER_OWN = false で従来（ブラウザの色選び＋「▾」で決まった色）
  const _自前の色選び = !(typeof window !== 'undefined' && window.__GSI_COLOR_PICKER_OWN === false);
  const [色選び, set色選び] = React.useState(null);   // { key, anchor: 押した四角の位置 }
  const _色選びを閉じる = React.useCallback(() => set色選び(null), []);
  React.useEffect(() => { if (!colorOpen) set色選び(null); }, [colorOpen]);
  React.useEffect(() => { setMsgOpen(false); }, [msg]);
  // 【📷の寄せ先へ地図を動かす・2026-12-02】寄せ先（App の requestGsiFocus が作る）が来たら、その点を地図の真ん中にする。
  //   倍率は「対象が窓の短辺の7割に収まる一番細かい段」（ほかの窓の寄せ方と同じ考え。上限は地図の18段）。
  //   対象の大きさが分からない（0）ときは段を変えない。回している向き（rot）はそのまま。
  // 【瞬間移動でなく動きを付ける・2026-12-02 ユーザー要望「カメラ移動のエフェクトが欲しい。今は瞬間移動」】
  //   今の場所から寄せ先まで、中心を滑らかに動かしながら倍率も変える（遠いときは一度引いてから寄る＝両方が窓に収まる段まで下げる）。
  //   地図のタイルは整数の段でしか描けないので、途中は「近い整数の段＋拡大縮小（CSS の scale）」で描く。
  //   地図を押す・ホイールを回すと途中でやめる（その場で止まる）。旗 window.__GSI_FOCUS_FLY = false で従来（瞬間移動）
  // 【寄せ先に印・2026-12-02 ユーザー指示「印をつける」】点に赤い丸（最初は波紋）、対象に大きさがあれば外形を赤い線で囲む。次の📷まで残す
  const sizeRef = React.useRef(size); sizeRef.current = size;
  const viewRef = React.useRef(view); viewRef.current = view;
  const [飛倍, set飛倍] = React.useState(1);
  const 飛Ref = React.useRef(null);
  const 飛ぶのをやめる = () => { if (飛Ref.current) { cancelAnimationFrame(飛Ref.current); 飛Ref.current = null; set飛倍(1); } };
  React.useEffect(() => () => { if (飛Ref.current) cancelAnimationFrame(飛Ref.current); }, []);
  const [寄せ印, set寄せ印] = React.useState(null);   // { lat, lng, corners, seq }
  // 選んでいるものが変わったら印を消す（判断は App：📷で寄せた物を今も選んでいるか・2026-12-02）
  React.useEffect(() => { if (focusMarkClear) set寄せ印(null); }, [focusMarkClear]);
  React.useEffect(() => {
    if (!focusReq || !Number.isFinite(focusReq.lat) || !Number.isFinite(focusReq.lng)) return;
    const 短 = Math.max(100, Math.min(sizeRef.current.w, sizeRef.current.h));
    const v0 = viewRef.current;
    let nz = v0.z;
    if (focusReq.halfM > 0) {
      const 要る = (focusReq.halfM * 2) / 0.7;                       // 窓の短辺に入れたい長さ（m）
      const mAt = (zz) => 156543.03392 * Math.cos(focusReq.lat * Math.PI / 180) / Math.pow(2, zz);  // 1画素のm
      let best = 5;
      for (let zz = 18; zz >= 5; zz--) { if (mAt(zz) * 短 >= 要る) { best = zz; break; } }
      nz = Math.max(5, Math.min(18, best));
    }
    set寄せ印({ lat: focusReq.lat, lng: focusReq.lng, corners: Array.isArray(focusReq.corners) ? focusReq.corners : null, seq: focusReq.seq });
    if (typeof window !== 'undefined') window.__gsiFocusLog = (window.__gsiFocusLog || []).concat([{ lat: focusReq.lat, lng: focusReq.lng, halfM: focusReq.halfM }]).slice(-20);
    飛ぶのをやめる();
    const 着 = { lat: focusReq.lat, lng: focusReq.lng, z: nz };
    if (typeof window !== 'undefined' && window.__GSI_FOCUS_FLY === false) { setView(v => ({ ...v, ...着 })); return; }
    // 動かす量は z=0 のタイルの座標（メルカトル）で持つ
    const X0 = gsiLngToTileX(v0.lng, 0), Y0 = gsiLatToTileY(v0.lat, 0);
    const X1 = gsiLngToTileX(着.lng, 0), Y1 = gsiLatToTileY(着.lat, 0);
    const z0 = v0.z, z1 = 着.z;
    const d0 = Math.hypot(X1 - X0, Y1 - Y0) * GSI_TILE_SIZE;            // z=0 での画素の距離
    const z収 = d0 > 1e-9 ? Math.log2(1.2 * 短 / d0) : 99;                // 両方が窓に収まる段
    const z低 = Math.max(5, Math.min(z0, z1, z収));
    const 窪 = Math.max(0, Math.min(z0, z1) - z低);
    const 時間 = 650 + Math.min(650, 窪 * 110);
    const t0 = performance.now();
    const 緩 = (t) => t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
    const 歩 = (now) => {
      const t = Math.min(1, (now - t0) / 時間), e = 緩(t);
      if (t >= 1) { 飛Ref.current = null; setView(v => ({ ...v, ...着 })); set飛倍(1); return; }
      const zf = z0 + (z1 - z0) * e - 窪 * Math.sin(Math.PI * e);
      const zi = Math.max(5, Math.min(18, Math.round(zf)));
      const X = X0 + (X1 - X0) * e, Y = Y0 + (Y1 - Y0) * e;
      setView(v => ({ ...v, lat: gsiTileYToLat(Y, 0), lng: gsiTileXToLng(X, 0), z: zi }));
      set飛倍(Math.pow(2, zf - zi));
      if (typeof window !== 'undefined') window.__gsiFlyFrames = (window.__gsiFlyFrames || 0) + 1;
      飛Ref.current = requestAnimationFrame(歩);
    };
    飛Ref.current = requestAnimationFrame(歩);
  }, [focusReq && focusReq.seq]);
  // 取り込み対象が上限より多いときの確認（すべて読み込む／上限まで／やめる）。{ items, 情報, 超え: [{名, 数}], 上限 }
  const [取り込み確認, set取り込み確認] = React.useState(null);
  const dragRef = React.useRef(null);

  // 窓の大きさに合わせる
  React.useEffect(() => {
    const el = boxRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      const r = el.getBoundingClientRect();
      setSize({ w: Math.max(80, Math.round(r.width)), h: Math.max(80, Math.round(r.height)) });
    });
    ro.observe(el);
    const r0 = el.getBoundingClientRect();
    setSize({ w: Math.max(80, Math.round(r0.width)), h: Math.max(80, Math.round(r0.height)) });
    return () => ro.disconnect();
  }, []);

  const z = view.z;
  const 半W = size.w / 2, 半H = size.h / 2;
  const cx = gsiLngToTileX(view.lng, z);
  const cy = gsiLatToTileY(view.lat, z);

  // 【地図の回転・2026-11-28 ユーザー要望「国土地理院のマップは回転できないのか。北が上となっており形状によって範囲設定が難しい」】
  //   rot は地図を画面の上で時計回りに回す角度（度）。窓の真ん中を中心に回す。
  //   タイルは「北が上」の並びのまま、入れ物ごと CSS で回す。線・点（SVG）は下の 画面へ が回した位置を返す。
  //   変換はこの2つ（画面から・画面へ）だけ。押す・動かす・ホイール・範囲の確定は全部これを通る。
  const 回転 = Math.round(((view.rot || 0) % 360 + 360) % 360 * 10) / 10;
  const _角 = 回転 * Math.PI / 180, _cA = Math.cos(_角), _sA = Math.sin(_角);
  // 北が上の地図の中の座標 → 回した画面の座標（CSS の rotate と同じ向き）
  const _回す = (x, y) => { const dx = x - 半W, dy = y - 半H; return { x: 半W + dx * _cA - dy * _sA, y: 半H + dx * _sA + dy * _cA }; };
  // 画面の上の動き（ベクトル）→ 北が上の地図の中の動き
  const _戻すV = (dx, dy) => ({ x: dx * _cA + dy * _sA, y: -dx * _sA + dy * _cA });
  // 画面 ⇄ 緯度経度（この窓の中だけの変換。図面のグリッドとは別物）
  const 画面から = (sx, sy) => {
    const m = _戻すV(sx - 半W, sy - 半H);
    return { lat: gsiTileYToLat(cy + m.y / GSI_TILE_SIZE, z), lng: gsiTileXToLng(cx + m.x / GSI_TILE_SIZE, z) };
  };
  const 画面へ = (lat, lng) => _回す(
    (gsiLngToTileX(lng, z) - cx) * GSI_TILE_SIZE + 半W,
    (gsiLatToTileY(lat, z) - cy) * GSI_TILE_SIZE + 半H);

  // 観測（製品は読まない）: 検査が画面と緯度経度の変換・回転・つないだ点を読む
  React.useEffect(() => { if (typeof window !== 'undefined') window.__gsiMapForCheck = { 画面から, 画面へ, 回転, pts, w: size.w, h: size.h,
    建物を探す, ホバー: ホバー建物, 印: 寄せ印 ? { lat: 寄せ印.lat, lng: 寄せ印.lng } : null, 名前の画面pxm: 名前ら ? 名前ら.ppm : null }; });
  // 並べるタイル（回しても窓の隅まで埋まるよう、真ん中から対角線の半分まで並べる）
  const タイルら = [];
  {
    const 半R = 回転 ? Math.hypot(半W, 半H) : null;
    const rx = 回転 ? 半R : 半W, ry = 回転 ? 半R : 半H;
    const x0 = Math.floor(cx - rx / GSI_TILE_SIZE), x1 = Math.floor(cx + rx / GSI_TILE_SIZE);
    const y0 = Math.floor(cy - ry / GSI_TILE_SIZE), y1 = Math.floor(cy + ry / GSI_TILE_SIZE);
    const 枚 = Math.pow(2, z);
    for (let ty = y0; ty <= y1; ty++) {
      if (ty < 0 || ty >= 枚) continue;
      for (let tx = x0; tx <= x1; tx++) {
        const wx = ((tx % 枚) + 枚) % 枚;
        タイルら.push({
          key: z + '/' + tx + '/' + ty,
          // 【地図の種類は歯車で選ぶ・2026-11-24】表は gsiTiles.js の GSI_BASEMAPS 1か所
          url: gsiTileUrl((typeof gsiBaseMapId === 'function') ? gsiBaseMapId(baseMap) : 'std', z, wx, ty),
          left: (tx - cx) * GSI_TILE_SIZE + 半W,
          top: (ty - cy) * GSI_TILE_SIZE + 半H,
        });
      }
    }
  }

  const タイルの重ね = (typeof window !== 'undefined' && window.__GSI_TILE_OVERLAP === false) ? 0 : 1;

  // ══ 図面の建物を地図の上に描く・2026-12-02 ユーザー指示「国土地理院でも建物を表示できるようにしろ」 ══
  //   3次元図などと同じ建物（手で描いた建屋・取り込んだ建物）を、建物の色で地図の上に重ねる。表示するかは「建物を表示」で切り替える（このPCに残る）。
  //   図面の座標→緯度経度は gridToGeo（Cesium・📷と同じ式）。緯度経度は建物が変わったときだけ求め（z=0 のタイル座標で持つ）、
  //   描くたびは「段を掛けて真ん中を引く」だけ。数千件あるので SVG でなく canvas 1枚に描く。窓の外の建物は飛ばす。
  //   旗 window.__GSI_SHOW_BUILDINGS = false でボタンも絵も出さない（従来）
  const _建物を描ける = !(typeof window !== 'undefined' && window.__GSI_SHOW_BUILDINGS === false) && typeof gridToGeo === 'function';
  // 【描き直しのたびに全部の建物を描き直さない・2026-12-07 ユーザー指示「建物の数増えても重くならないようにしろ」】
  //   この窓は配置図のほかの窓を操作する（作図で点を打つ等）たびに作り直される。建物の絵と名前の候補は、地図の位置・倍率・回転・
  //   建物・選択・マウスの下が変わったときだけ作る（実測: 1万棟で作り直し1回あたり 約2〜3ms を毎回使っていた）。
  //   旗 window.__GSI_BLD_DRAW_DEPS = false で従来（毎回）
  const _毎回 = (typeof window !== 'undefined' && window.__GSI_BLD_DRAW_DEPS === false) ? {} : 0;
  const [建物表示, set建物表示] = React.useState(() => { try { return localStorage.getItem('wanol_gsi_show_bld') !== '0'; } catch (_) { return true; } });
  const 建物の形 = React.useMemo(() => {
    if (!_建物を描ける || !Array.isArray(mapBuildings)) return [];
    const 出 = [];
    for (const b of mapBuildings) {
      if (!b || !Array.isArray(b.blocks)) continue;
      for (const blk of b.blocks) {
        const P = blk && blk.points;
        if (!Array.isArray(P) || P.length < 3) continue;
        const xy = new Float64Array(P.length * 2);
        let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, ok = true;
        for (let i = 0; i < P.length; i++) {
          const g = gridToGeo(P[i].x, P[i].y);
          if (!g || !Number.isFinite(g.lat) || !Number.isFinite(g.lng)) { ok = false; break; }
          const X = gsiLngToTileX(g.lng, 0), Y = gsiLatToTileY(g.lat, 0);
          xy[i * 2] = X; xy[i * 2 + 1] = Y;
          if (X < x0) x0 = X; if (X > x1) x1 = X; if (Y < y0) y0 = Y; if (Y > y1) y1 = Y;
        }
        // 中庭（穴）・2026-12-08: 同じ変換で持っておき、描くとき evenodd で抜く（読むのは blockHolesOf 1つ）
        const _H = (typeof blockHolesOf === 'function') ? blockHolesOf(blk) : null;
        const 穴xy = [];
        if (ok && _H) for (const h of _H) {
          const a = new Float64Array(h.length * 2); let ok2 = true;
          for (let i = 0; i < h.length; i++) { const g = gridToGeo(h[i].x, h[i].y); if (!g || !Number.isFinite(g.lat)) { ok2 = false; break; }
            a[i * 2] = gsiLngToTileX(g.lng, 0); a[i * 2 + 1] = gsiLatToTileY(g.lat, 0); }
          if (ok2) 穴xy.push(a);
        }
        // 【円は円で描く・2026-12-10 ユーザー回答「円で描く」】円のブロック（記録に shape の円・点列がその円のまま）は、
        //   点列（48角形）でなく本当の円で塗って枠を引く（平面図と同じ判定 _bldCircleOf・旗 window.__BLD_CIRCLE_AS_ARC = false で従来）。
        //   地図の座標（メルカトル）は狭い範囲では形を保つので、円は円のまま。中心と、中心から半径ぶん離れた点の距離を半径にする。
        //   当てたかの判定・名前の付け根は今までどおり点列
        let 円 = null;
        const _c = (!穴xy.length && typeof _bldCircleOf === 'function') ? _bldCircleOf(blk) : null;
        if (ok && _c) {
          const g0 = gridToGeo(_c.cx, _c.cy), g1 = gridToGeo(_c.cx + _c.r, _c.cy);
          if (g0 && g1 && Number.isFinite(g0.lat) && Number.isFinite(g1.lat)) {
            const X = gsiLngToTileX(g0.lng, 0), Y = gsiLatToTileY(g0.lat, 0);
            const R = Math.hypot(gsiLngToTileX(g1.lng, 0) - X, gsiLatToTileY(g1.lat, 0) - Y);
            if (R > 0) 円 = { X, Y, R };
          }
        }
        if (ok) 出.push({ xy, x0, y0, x1, y1, color: b.color || '#94a3b8', id: b.id, label: b.label || '', ...(穴xy.length ? { 穴xy } : {}), ...(円 ? { 円 } : {}) });
      }
    }
    return 出;
  }, [mapBuildings, _建物を描ける]);
  const 建物canvasRef = React.useRef(null);
  // 【地図の建物を選ぶ・2026-12-02 ユーザー要望「クリックしたらカメラマークが出るようにしてほしい。ほかのウインドウで出来ていることが同様にできてほしい」】
  //   カーソルを乗せると光り、押すと選ぶ（ほかの窓と同じ「選んでいる建物」1つ＝ App の _selectBuilding）。選んだ建物の上に「×」「📷」。
  //   何も無い所を押すと選択を外す（ほかの窓の背景クリックと同じ）。どの建物の上かは描いた形（z=0 のタイル座標）で判定する
  const [ホバー建物, setホバー建物] = React.useState(null);
  const _選べる = _建物を描ける && 建物表示 && typeof onSelectBld === 'function';
  const 建物を探す = (sx, sy) => {
    if (!_選べる) return null;
    const m = _戻すV(sx - 半W, sy - 半H);
    const k = Math.pow(2, z);
    const X = (cx + m.x / GSI_TILE_SIZE) / k, Y = (cy + m.y / GSI_TILE_SIZE) / k;
    for (let n = 建物の形.length - 1; n >= 0; n--) {      // 後から描いた物（上）を先に
      const f = 建物の形[n];
      if (X < f.x0 || X > f.x1 || Y < f.y0 || Y > f.y1) continue;
      const xy = f.xy; let 中 = false;
      for (let i = 0, j = xy.length - 2; i < xy.length; j = i, i += 2) {
        const yi = xy[i + 1], yj = xy[j + 1];
        if ((yi > Y) !== (yj > Y) && X < (xy[j] - xy[i]) * (Y - yi) / (yj - yi) + xy[i]) 中 = !中;
      }
      if (中) return f.id;
    }
    return null;
  };
  const ホバーにする = (id) => { if (id !== ホバー建物) { setホバー建物(id); if (typeof onHoverBld === 'function') onHoverBld(id); } };
  // 【ドラッグで地図を動かしている間は描き直さず、絵をずらすだけ・2026-12-12 ユーザー報告「国土地理院ウインドウの中をドラッグしてカメラ移動しようとしたら
  //   おいてるアイコンが遅れてついてきて重い。どうにかしろ」】
  //   従来は地図が1歩動くたびに（中心が変わるたびに）全部の建物を描き直していた（実測 30歩で30回）。しかも描き直しは画面を塗った後に走る
  //   （useEffect）ので、建物の絵だけ1コマ遅れて見えた。
  //   直し方: 絵は窓より一回り大きく（上下左右に 余白＝窓の長い辺の半分）描いておき、中心が動いた分は「地図のタイルと同じ描き直しの中で」
  //   絵の置き場所（left/top）をずらすだけにする（タイルと同じコマで動く＝遅れない）。ずれが余白の6割を超えたとき・倍率・回転・建物・選択・
  //   マウスの下が変わったときだけ描き直す。描き直すときは画面を塗る前（useLayoutEffect）に済ませる。
  //   旗 window.__GSI_BLD_CANVAS_SHIFT = false で従来（毎回描き直す・塗った後）
  const _絵ずらし = !(typeof window !== 'undefined' && window.__GSI_BLD_CANVAS_SHIFT === false);
  const 絵の余白 = _絵ずらし ? Math.round(Math.max(size.w, size.h) / 2) : 0;
  const 絵の控えRef = React.useRef(null);   // 描いたときの { cx, cy, z, 回転, w, h }
  // いまの中心が描いたときの中心からどれだけずれたか（画面の画素・回した向き）。同じ倍率・回転・大きさのときだけ
  const _絵のずれ = (() => {
    const c = 絵の控えRef.current;
    if (!_絵ずらし || !c || c.z !== z || c.回転 !== 回転 || c.w !== size.w || c.h !== size.h) return null;
    const dx = (c.cx - cx) * GSI_TILE_SIZE, dy = (c.cy - cy) * GSI_TILE_SIZE;
    return { x: dx * _cA - dy * _sA, y: dx * _sA + dy * _cA };
  })();
  // 中心以外の描き直しのきっかけ（これが変わったら必ず描き直す）。建物の形は配列そのものの同一性で見る
  const _絵の形版Ref = React.useRef({ 形: null, 版: 0 });
  if (_絵の形版Ref.current.形 !== 建物の形) _絵の形版Ref.current = { 形: 建物の形, 版: _絵の形版Ref.current.版 + 1 };
  const _絵の鍵 = [建物表示 ? 1 : 0, _絵の形版Ref.current.版, selectedBldId || '', ホバー建物 || '', typeof _毎回 === 'object' ? Math.random() : 0].join('|');
  const _絵の効果 = _絵ずらし ? React.useLayoutEffect : React.useEffect;
  _絵の効果(() => {
    const cv = 建物canvasRef.current; if (!cv) return;
    const dpr = (typeof window !== 'undefined' && window.devicePixelRatio) || 1;
    const M = 絵の余白;
    // 中心が動いただけで、ずれが余白の6割以内なら描き直さない（置き場所は描き直しの中でずらしてある）
    if (_絵ずらし && _絵のずれ && 絵の控えRef.current && 絵の控えRef.current.鍵 === _絵の鍵
        && Math.abs(_絵のずれ.x) <= M * 0.6 && Math.abs(_絵のずれ.y) <= M * 0.6) return;
    const W = size.w + 2 * M, H = size.h + 2 * M;
    if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) { cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); }
    // 描き直した絵はずらさずに置く（次の描き直しで React が同じ値を書く）
    if (_絵ずらし) { cv.style.left = (-M) + 'px'; cv.style.top = (-M) + 'px'; 絵の控えRef.current = { cx, cy, z, 回転, w: size.w, h: size.h, 鍵: _絵の鍵 }; }
    const ctx = cv.getContext('2d');
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, cv.width, cv.height);
    if (!建物表示 || !建物の形.length) { if (typeof window !== 'undefined') window.__gsiBldDrawn = 0; return; }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    // 余白の分だけ右下へ（絵の左上＝窓の左上から −M）
    if (M) ctx.translate(M, M);
    const k = Math.pow(2, z) * GSI_TILE_SIZE;
    const 余 = (回転 ? Math.hypot(半W, 半H) : Math.max(半W, 半H)) + M * (回転 ? Math.SQRT2 : 1);
    const 左 = cx * GSI_TILE_SIZE - 余, 右 = cx * GSI_TILE_SIZE + 余, 上 = cy * GSI_TILE_SIZE - 余, 下 = cy * GSI_TILE_SIZE + 余;
    // 回した画面へ（CSS の rotate と同じ向き。画面へ と同じ式を配列向けに）
    ctx.translate(半W, 半H); if (回転) ctx.rotate(_角); ctx.translate(-半W, -半H);
    ctx.lineWidth = 1; ctx.lineJoin = 'round';
    let 描いた = 0, 円で描いた = 0;
    for (const f of 建物の形) {
      if (f.x1 * k < 左 || f.x0 * k > 右 || f.y1 * k < 上 || f.y0 * k > 下) continue;
      ctx.beginPath();
      const xy = f.xy;
      if (f.円) { ctx.arc(f.円.X * k - cx * GSI_TILE_SIZE + 半W, f.円.Y * k - cy * GSI_TILE_SIZE + 半H, f.円.R * k, 0, Math.PI * 2); 円で描いた++; }
      else for (let i = 0; i < xy.length; i += 2) {
        const px = xy[i] * k - cx * GSI_TILE_SIZE + 半W, py = xy[i + 1] * k - cy * GSI_TILE_SIZE + 半H;
        if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
      }
      ctx.closePath();
      if (f.穴xy) for (const h of f.穴xy) {   // 中庭（穴）は evenodd で抜き、縁にも線を引く
        for (let i = 0; i < h.length; i += 2) { const px = h[i] * k - cx * GSI_TILE_SIZE + 半W, py = h[i + 1] * k - cy * GSI_TILE_SIZE + 半H;
          if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py); }
        ctx.closePath();
      }
      const 選 = selectedBldId && f.id === selectedBldId, 乗 = ホバー建物 && f.id === ホバー建物;
      ctx.globalAlpha = 選 || 乗 ? 0.75 : 0.55; ctx.fillStyle = f.color; ctx.fill(f.穴xy ? 'evenodd' : 'nonzero');
      ctx.globalAlpha = 0.95;
      if (選) { ctx.lineWidth = 3; ctx.strokeStyle = '#f97316'; }
      else if (乗) { ctx.lineWidth = 2; ctx.strokeStyle = '#38bdf8'; }
      else { ctx.lineWidth = 1; ctx.strokeStyle = '#1e293b'; }
      ctx.stroke();
      描いた++;
    }
    ctx.globalAlpha = 1; ctx.lineWidth = 1;
    if (typeof window !== 'undefined') { window.__gsiBldDrawn = 描いた; window.__gsiBldCircles = 円で描いた; }
  }, [size.w, size.h, 建物表示, 建物の形, z, cx, cy, 回転, selectedBldId, ホバー建物, _毎回, 絵の余白]);

  // 【地図の建物の名前・2026-12-03 ユーザー要望「カーソルあてたときに建物名も出して。3次元図と同じ仕様」】
  //   出すかと大きさは3次元図・平面図と同じ1つの規則（pdcLabelMetrics・この地図の画面px/m）。近いときは全部、
  //   遠いときはカーソルを当てた建物と選んでいる建物だけ（ホバー・選択は必ず出す＝3次元図と同じ）。文字は画面に正対（回転させない）。
  //   置き場は建物の真ん中（重心）。文字は入力を取らない（当てた・押したの判定は今までどおり建物の形で行う）。寄せている途中は出さない。
  //   旗 window.__GSI_BLD_NAMES = false で出さない（従来）
  // じわっと出し入れの控え（この地図の分）と、消えていく名前を片付ける描き直し（2026-12-09）
  const 名前の出入りRef = React.useRef(new Map()), 名前の出入り予約Ref = React.useRef(0);
  const [名前の出入り版, set名前の出入り版] = React.useState(0);
  // 【ドラッグで地図を動かしている間は名前を選び直さず、ずらすだけ・2026-12-12 ユーザー報告「おいてるアイコンが遅れてついてきて重い」】
  //   名前の候補は全部の建物の点を画面へ写して作る（1万件で1歩あたり約7ms）。ドラッグで中心が動くだけのときは、選び直すのを
  //   0.15秒に1回（3次元図の名前と同じ間隔）にし、その間は前に選んだ名前を建物の絵と同じだけずらす。止まったら選び直す。
  //   旗 window.__GSI_BLD_NAMES_SHIFT = false で従来（毎歩選び直す）
  const 名前の控えRef = React.useRef(null);   // { cx, cy, z, 回転, w, h, t }
  const [名前の選び直し版, set名前の選び直し版] = React.useState(0);
  const 名前の選び直し予約Ref = React.useRef(0);
  const _名前の中心 = (() => {
    const c = 名前の控えRef.current, d = dragRef.current;
    const 使い回す = !(typeof window !== 'undefined' && window.__GSI_BLD_NAMES_SHIFT === false) && c && d && d.動いた
      && c.z === z && c.回転 === 回転 && c.w === size.w && c.h === size.h && (performance.now() - c.t) < 150;
    if (使い回す) {
      if (!名前の選び直し予約Ref.current) 名前の選び直し予約Ref.current = setTimeout(() => { 名前の選び直し予約Ref.current = 0; set名前の選び直し版(v => v + 1); }, 160);
      const dx = (c.cx - cx) * GSI_TILE_SIZE, dy = (c.cy - cy) * GSI_TILE_SIZE;
      return { cx: c.cx, cy: c.cy, ずれ: { x: dx * _cA - dy * _sA, y: dx * _sA + dy * _cA } };
    }
    名前の控えRef.current = { cx, cy, z, 回転, w: size.w, h: size.h, t: performance.now() };
    return { cx, cy, ずれ: null };
  })();
  const 名前ら = React.useMemo(() => {
    const cx = _名前の中心.cx, cy = _名前の中心.cy;   // 選んだときの中心（ドラッグ中はしばらく前の中心のまま）
    if (typeof window !== 'undefined' && window.__GSI_BLD_NAMES === false) return null;
    if (!_建物を描ける || !建物表示 || !建物の形.length || 飛倍 !== 1 || typeof pdcLabelMetrics !== 'function') return null;
    const 緯 = Math.atan(Math.sinh(Math.PI * (1 - 2 * cy / Math.pow(2, z))));
    const ppm = Math.pow(2, z) * GSI_TILE_SIZE / (40075016.686 * Math.cos(緯));
    // 【3つの図で同じ見え方・2026-12-03】3次元図・平面図と同じ pdcBldNamePick で決める（当てた建物・選んだ建物は必ず。
    //   設定「寄ったら出す」なら、文字が建物に収まるほど寄った建物を、大きい建物から、文字どうしが重ならない分だけ）。旗を切ると §72 の作り
    if (!(typeof window !== 'undefined' && window.__BLD_NAME_UNIFIED === false) && typeof pdcBldNamePick === 'function') {
      const k = Math.pow(2, z) * GSI_TILE_SIZE;
      const 集 = new Map();
      for (const f of 建物の形) {
        let a = 集.get(f.id); if (!a) { a = { id: f.id, label: f.label, sx: 0, sy: 0, n: 0, x0: Infinity, x1: -Infinity, y0: Infinity, y1: -Infinity, u0: Infinity, u1: -Infinity, v0: Infinity, v1: -Infinity, 環: null }; 集.set(f.id, a); }
        // 付け根を決める輪（いちばん点の多い輪＝外周）。画面の座標で控える（2026-12-08・pdcBldNameAnchor）
        const _環 = (!a.環 || f.xy.length / 2 > a.環.length) ? [] : null;
        for (let i = 0; i < f.xy.length; i += 2) {
          const q = _回す(f.xy[i] * k - cx * GSI_TILE_SIZE + 半W, f.xy[i + 1] * k - cy * GSI_TILE_SIZE + 半H);
          a.sx += q.x; a.sy += q.y; a.n++;
          if (_環) _環.push(q);
          if (q.x < a.x0) a.x0 = q.x; if (q.x > a.x1) a.x1 = q.x; if (q.y < a.y0) a.y0 = q.y; if (q.y > a.y1) a.y1 = q.y;
          // 地図を回す前の外枠（揃える規則では、回しても変わらない建物の実際の大きさで比べる）
          const u = f.xy[i] * k, v = f.xy[i + 1] * k;
          if (u < a.u0) a.u0 = u; if (u > a.u1) a.u1 = u; if (v < a.v0) a.v0 = v; if (v > a.v1) a.v1 = v;
        }
        if (_環) a.環 = _環;
      }
      const 候 = [];
      // 【大きさは無視して距離で決める・2026-12-09 ユーザー裁定】どの建物も同じ大きさ（基準の長さ×この地図の画面px/m）で比べ、画面の真ん中に近い建物から置く
      // 【地図と同じ作り・2026-12-09】ます目の段で少しずつ出す（段の表は3次元図・平面図と同じ物を App から受け取る）
      const 網 = !!bldNameLevels && typeof pdcBldNameUniformOn === 'function' && pdcBldNameUniformOn() && typeof pdcBldNameGridOn === 'function' && pdcBldNameGridOn();
      const 今の段 = 網 ? pdcBldNameLevelAt(ppm) : -1;
      const 距 = !網 && typeof pdcBldNameUniformOn === 'function' && pdcBldNameUniformOn() && typeof pdcBldNameByDistanceOn === 'function' && pdcBldNameByDistanceOn();
      const 基準の大きさ = 距 ? PDC_LABEL.NAME_REF_M * ppm : 0;
      for (const a of 集.values()) {
        if (!a.n || !a.label || a.x1 < -60 || a.y1 < -20 || a.x0 > size.w + 60 || a.y0 > size.h + 20) continue;
        const sz = (typeof pdcBldNameUniformOn === 'function' && pdcBldNameUniformOn()) ? Math.max(a.u1 - a.u0, a.v1 - a.v0) : Math.max(a.x1 - a.x0, a.y1 - a.y0);
        // 付け根は形の中の点（3次元図・平面図と同じ関数）。旗を切ると従来（点の平均）
        const _付 = (a.環 && typeof pdcBldNameAnchor === 'function' && typeof pdcBldNameAnchorOn === 'function' && pdcBldNameAnchorOn()) ? pdcBldNameAnchor(a.環) : null;
        const _x = _付 ? _付.x : a.sx / a.n, _y = _付 ? _付.y : a.sy / a.n;
        const _dx = _x - size.w / 2, _dy = _y - size.h / 2, 距離 = _dx * _dx + _dy * _dy;
        if (網) { const 始 = bldNameLevels.has(a.id) ? bldNameLevels.get(a.id) : 99;
          候.push({ id: a.id, label: a.label, x: _x, y: _y, size: 0, ok: pdcBldNameEligible(a.id, 始, 今の段), order: 始, order2: pdcHash01(String(a.id) + '#段'), 距離: 始 + pdcHash01(String(a.id) + '#段'), 段: 始 }); }
        else if (距) 候.push({ id: a.id, label: a.label, x: _x, y: _y, size: 基準の大きさ, order: 距離, 距離 });
        else 候.push({ id: a.id, label: a.label, x: _x, y: _y, size: sz, order: -sz, 距離 });
      }
      const lm = pdcLabelMetrics(1, 1, true, {});
      const _st = {};
      let 出 = pdcBldNamePick(候, { mode: bldNameMode == null ? 1 : bldNameMode, hoverId: ホバー建物, selectedId: selectedBldId, fontPx: lm.fs, stats: _st,
        prevDir: (id) => { const r = 名前の出入りRef.current.get(id); return r && r.item ? r.item.dir : null; } });
      if (typeof window !== 'undefined') window.__gsiBldNameStats = _st;   // 観測（製品は読まない）
      // じわっと出し入れ（3次元図・平面図と同じ pdcNameFadeTrack）。消えていく名前の位置は今の候補から引く（画面の外なら消す）
      if (typeof pdcNameFadeOn === 'function' && pdcNameFadeOn()) {
        pdcEnsureNameFadeCss();
        const 位置 = new Map(候.map(c => [c.id, c]));
        const fr = pdcNameFadeTrack(名前の出入りRef.current, 出, performance.now(), (id) => { const c = 位置.get(id); return c ? { x: c.x, y: c.y } : null; });
        出 = fr.list;
        if (fr.残り && !名前の出入り予約Ref.current) 名前の出入り予約Ref.current = setTimeout(() => { 名前の出入り予約Ref.current = 0; set名前の出入り版(v => v + 1); }, PDC_NAME_FADE_MS + 30);
      }
      return { ppm, 字: 出.map(it => ({ id: it.id, label: it.label, x: it.x, y: it.y, lm, 選: it.id === selectedBldId, 乗: it.id === ホバー建物, 出入り: it.出入り })) };
    }
    const 全部 = pdcLabelMetrics(1, 1, false, { pxPerMeter: ppm });
    const 固定 = new Set([ホバー建物, selectedBldId].filter(Boolean));
    if (!全部.show && !固定.size) return { ppm, 字: [] };
    const k = Math.pow(2, z) * GSI_TILE_SIZE;
    const 集 = new Map();   // 建物ごとに全部の棟の点の重心
    for (const f of 建物の形) {
      if (!全部.show && !固定.has(f.id)) continue;
      let a = 集.get(f.id); if (!a) { a = { id: f.id, label: f.label, x: 0, y: 0, n: 0 }; 集.set(f.id, a); }
      for (let i = 0; i < f.xy.length; i += 2) { a.x += f.xy[i] * k - cx * GSI_TILE_SIZE + 半W; a.y += f.xy[i + 1] * k - cy * GSI_TILE_SIZE + 半H; a.n++; }
    }
    const 字 = [];
    for (const a of 集.values()) {
      if (!a.n || !a.label) continue;
      const q = _回す(a.x / a.n, a.y / a.n);
      if (q.x < -60 || q.y < -20 || q.x > size.w + 60 || q.y > size.h + 20) continue;
      const lm = 全部.show ? 全部 : pdcLabelMetrics(1, 1, true, { pxPerMeter: ppm });
      字.push({ id: a.id, label: a.label, x: q.x, y: q.y, lm, 選: a.id === selectedBldId, 乗: a.id === ホバー建物 });
      if (字.length >= 400) break;
    }
    return { ppm, 字 };
  }, [建物の形, z, _名前の中心.cx, _名前の中心.cy, size.w, size.h, 回転, 建物表示, 飛倍, _建物を描ける, bldNameMode, bldNameLevels, ホバー建物, selectedBldId, _毎回, 名前の出入り版, 名前の選び直し版]);
  // いまのフィールド（図面の範囲）を枠で出す
  const 枠 = (() => {
    const poly = (typeof getSavedFieldPolygon === 'function') ? getSavedFieldPolygon() : null;
    if (!poly || poly.length < 3) return null;
    return poly.map(p => 画面へ(p.lat, p.lng));
  })();

  // 図面全体（TW×TH）が地球上のどこに当たるか＝地面を取る範囲。gridToGeo が正
  // 図面の4隅（左上・右上・右下・左下）。図面を回していれば（範囲を回した地図で決めた）4隅も回っている
  const 図面の隅 = () => {
    if (typeof gridToGeo !== 'function' || typeof TW === 'undefined' || typeof TH === 'undefined') return null;
    return [gridToGeo(0, 0), gridToGeo(TW, 0), gridToGeo(TW, TH), gridToGeo(0, TH)];
  };
  // 地面・建物を取る範囲＝図面の4隅が入る緯度経度の四角（回していなければ図面そのもの）
  const 図面の範囲 = () => {
    const 隅 = 図面の隅();
    if (!隅) return null;
    const lats = 隅.map(p => p.lat), lngs = 隅.map(p => p.lng);
    return { west: Math.min(...lngs), south: Math.min(...lats), east: Math.max(...lngs), north: Math.max(...lats) };
  };
  const 図面の枠 = (() => {
    const 隅 = 図面の隅();
    return 隅 ? 隅.map(p => 画面へ(p.lat, p.lng)) : null;
  })();

  // ── 建物を取り込む・2026-11-23 ──
  // 【ラスタの画像解析はしない】標準地図は基本測量成果で、しかも総描（デフォルメ）されている。
  //   ベクトルタイル（基本測量成果ではないと国土地理院が明記）を読むのが正しい。
  // 【変換は geoToGrid 1つ】ベクトルタイル側は緯度経度のまま返す。ここでグリッドへ直す。
  const 建物を取り込む = async () => {
    const b = 図面の範囲();
    if (!b) { setMsg('図面の範囲が決まっていません（先に「3次元範囲を設定」）'); return; }
    if (typeof gsiLoadBuildings !== 'function') { setMsg('ベクトルタイルの読み取りが読み込まれていません'); return; }
    if (typeof geoToGrid !== 'function') { setMsg('座標の変換が読み込まれていません'); return; }
    // 【範囲が広いとき・2026-12-13】範囲の中を全部は取り込まず、3次元図で見ている所のタイルの建物から順に出す（docs/WIDE_RANGE_SPEC.md）。
    //   狭い範囲は今まで通り（下へ進む）。旗 window.__WIDE_RANGE = false で使わない
    if (typeof onWideRangeStart === 'function' && typeof wideRangeIsWide === 'function' && wideRangeIsWide(_範囲の形() || [])) {
      const w = onWideRangeStart();
      if (w) {
        setMsg('範囲が広い（約 ' + Math.round(w.面積km2).toLocaleString() + ' km²・タイル ' + w.タイル.toLocaleString() + ' 枚）ので、全部は取り込まず、'
          + '3次元図で見ている所の建物から順に出します（寄ると出て、離れると外れます。手で変えた建物は残ります）');
        return;
      }
    }
    // 【進み具合を見せる・2026-11-30】busy に true を入れると表示欄が空になり、タイルの進み具合（onProgress）が
    //   一度も見えていなかった（表示欄は busy があれば busy を出す）。busy に文字を入れる。
    setBusy('建物を取り寄せています…'); setMsg(''); set取り込み確認(null);
    // 【途中で画面へ譲る・2026-11-30】形の変換（緯度経度→図面・範囲で切る）も1つの仕事で続けない
    const 譲る = (typeof gsiMakeYielder === 'function') ? gsiMakeYielder() : (async () => false);
    try {
      // 【まず全部数える・2026-11-28 ユーザー要望「読み込み対象の数が上限よりも多いという趣旨と、すべて読み込むかどうかのボタンを出す」】
      //   上限で途中止めにすると「本当は何件あるか」が分からない。読み取りは上限なしで行い（安全のため1種類 10万件で止める）、
      //   取り込む前に上限と比べて、多ければ聞く。
      const r = await gsiLoadBuildings(b, {
        上限: 100000,
        onProgress: (i, n, c) => setBusy('建物を取り寄せています　タイル ' + i + '/' + n + '…（' + c + ' 件）'),
      });
      // 【ring 以外は機械的に運ぶ・2026-11-24】
      //   以前は { key, ftCode, 種別, points } と**書き写していた**ので、gsiTiles.js が
      //   高さ・色・意図（中心線・幅員区分）を渡すようにしても**ここで落ちていた**。
      //   足したものを書き忘れない形にする（solidModel の _作図の入力 と同じ作法）。
      const _形結果 = await gsiResultToGrid(r, 譲る, (i, n) => setBusy('形を図面に合わせています… ' + i + '/' + n));
      const { items, 範囲の外, 切り取った, 芯ら } = _形結果;
      const 情報 = { r, 範囲の外, 切り取った, 芯ら };
      // 上限と比べる（1つの種類＝レイヤごと）
      // 検査用の口（製品は使わない）: window.__GSI_IMPORT_MAX_OVERRIDE に数を入れると上限をそれにする
      const _試 = (typeof window !== 'undefined' && Number.isFinite(window.__GSI_IMPORT_MAX_OVERRIDE)) ? window.__GSI_IMPORT_MAX_OVERRIDE : null;
      const 上限 = _試 != null ? _試 : ((Number.isFinite(importMax) || importMax === Infinity) ? importMax : 2000);
      const 数え = {};
      for (const it of items) 数え[it.layer] = (数え[it.layer] || 0) + 1;
      const 超え = Object.keys(数え).filter(k => 数え[k] > 上限).map(k => ({ 層: k, 名: _層の名前(k), 数: 数え[k] }));
      if (超え.length && !(typeof window !== 'undefined' && window.__GSI_IMPORT_ASK_OVER_MAX === false)) {
        set取り込み確認({ items, 情報, 超え, 上限, 合計: items.length });
        setMsg('');
        return;
      }
      await _置く前に知らせる(items.length);
      _取り込みを仕上げる(items, 情報, null);
    } catch (e) { setMsg('取り込みに失敗: ' + (e && e.message)); }
    finally { setBusy(null); }
  };
  // 【図に置く前に知らせを描かせる・2026-11-30】図に置く（App の importMapBuildings → 建物の部品を作る）のは
  //   途中で譲れない1つの仕事なので、その前に「図に置いています」を画面に出しておく（描かれてから始める）。
  const _置く前に知らせる = async (n) => {
    setBusy('図に置いています（' + n.toLocaleString() + ' 件）…');
    // 窓が裏に回っていると requestAnimationFrame が来ないので、0.12 秒で見切る
    await new Promise((ok) => { let 済 = false; const 次 = () => { if (!済) { 済 = true; setTimeout(ok, 0); } };
      requestAnimationFrame(次); setTimeout(次, 120); });
  };
  // 層の名前（知らせに出す）
  // 取り込みの表（GSI_IMPORT_LAYERS）の 名 を使う（層を足しても書き足さない）。建物・構造物は表に名が無いのでここで
  const _層の名前 = (k) => ({ building: '建物', structurea: '構造物（タンクなど）' })[k]
    || ((typeof GSI_IMPORT_LAYERS !== 'undefined' && GSI_IMPORT_LAYERS[k] && GSI_IMPORT_LAYERS[k].名) || k);
  // 上限まで: 1つの種類ごとに、図面の真ん中に近い順に上限の数だけ残す（取り寄せた順＝北西から並ぶので、順に切ると片寄る）
  const _上限まで = (items, 上限) => {
    const cx = (typeof TW !== 'undefined' ? TW : 0) / 2, cy = (typeof TH !== 'undefined' ? TH : 0) / 2;
    const 中心 = (it) => { const P = it.points || it.輪 || it.中心線 || []; if (!P.length) return 0;
      let x = 0, y = 0; for (const q of P) { x += q.x; y += q.y; } x /= P.length; y /= P.length; return (x - cx) * (x - cx) + (y - cy) * (y - cy); };
    const 層ごと = {};
    items.forEach((it, i) => { (層ごと[it.layer] = 層ごと[it.layer] || []).push({ it, i, d: 中心(it) }); });
    const 残す = new Set();
    for (const k of Object.keys(層ごと)) { const a = 層ごと[k].sort((p, q) => p.d - q.d); a.slice(0, 上限).forEach(e => 残す.add(e.i)); }
    return items.filter((_, i) => 残す.has(i));
  };
  const 確認に答える = async (どれ) => {
    const c = 取り込み確認; if (!c) return;
    set取り込み確認(null);
    if (どれ === 'やめる') { setMsg('取り込みをやめました（読み込み対象 ' + c.合計 + ' 件）'); return; }
    const 選んだ = どれ === 'すべて' ? c.items : _上限まで(c.items, c.上限);
    try {
      await _置く前に知らせる(選んだ.length);
      _取り込みを仕上げる(選んだ, c.情報, どれ === 'すべて' ? null : { 上限: c.上限, 落とした: c.items.length - 選んだ.length });
    } finally { setBusy(null); }
  };
  // 取り込んで知らせを作る（上限の確認の後もここ1か所）
  const _取り込みを仕上げる = (items, 情報, 上限で削った) => {
    const { r, 範囲の外, 切り取った } = 情報;
    try {
      const res = (typeof onBuildings === 'function') ? onBuildings(items.concat(情報.芯ら || [])) : null;
      const 内訳 = {};
      for (const it of items) 内訳[it.種別] = (内訳[it.種別] || 0) + 1;
      const 明細 = Object.keys(内訳).map(k => k + ' ' + 内訳[k]).join('・');
      const 行 = [];
      行.push('取り込み ' + ((res ? res.足した : items.length) + (res && res.塗り ? res.塗り : 0)) + ' 件'
        + (明細 ? '（' + 明細 + '）' : ''));
      if (res && res.塗り) 行.push('そのうち ' + res.塗り + ' 件は**地面に塗る面**です（厚みを持たせず、地面の起伏に沿って色を置きます）');
      // 【地面に乗せたかを言う・2026-11-27】地面がある状態で取り込むと「乗せますか？」と聞く（App の importMapBuildings）
      if (res && res.地面に乗せた) 行.push(res.地面に乗せた + ' 件は地面の上に乗せました');
      if (res && res.地面に乗せなかった) 行.push(res.地面に乗せなかった + ' 件は地面に乗せず、高さ 0m の基準面に置きました');
      if (res && res.重複) 行.push('すでにある ' + res.重複 + ' 件は足していません');
      if (res && res.重なり) 行.push('手で作った建屋と重なる ' + res.重なり + ' 件は足していません');
      if (範囲の外) 行.push('範囲の形の外の ' + 範囲の外 + ' 件は取り込んでいません');
      if (切り取った) 行.push('範囲の線をまたぐ建物 ' + 切り取った + ' 件は範囲の中の部分だけに切り取りました');
      if (r.穴) 行.push('中庭などの穴 ' + r.穴 + ' 件は落としました');
      // 【道路の縁の線は取らない・2026-11-27】道路は中心線だけを帯にする（gsiTiles.js の GSI_IMPORT_LAYERS の ft範囲）
      // 【道路の面・2026-11-27】道路の縁の線で囲まれた形をそのまま面にした数（交差点も縁の線どおり）
      if (r.道路の面) 行.push('道路は道路の縁の線で囲まれた形をそのまま面にしました（' + r.道路の面 + ' 面・中心線 ' + (r.面に置き換えた線 || 0)
        + ' 本ぶん）。縁の線で閉じない道路だけ中心線の帯です');
      if (r.交差点の角) 行.push('交差点の角 ' + r.交差点の角 + ' か所は道路の縁の線から隅切りの形を取りました');
      if (r.道路の島 || r.水面の島) 行.push('島 ' + ((r.道路の島 || 0) + (r.水面の島 || 0)) + ' か所（道路の中 ' + (r.道路の島 || 0) + '・水面の中 ' + (r.水面の島 || 0) + '）は塗らずに抜きました');
      // 【道路の縁は「道路の縁」として取り込む・2026-12-01】旗 __GSI_ROAD_EDGES=false（取らない）なら従来の言い方
      if (r.範囲外の種類 && !r.道路の面) 行.push(((typeof globalThis !== 'undefined' && globalThis.__GSI_ROAD_EDGES === false)
        ? '道路の縁の線など ' + r.範囲外の種類 + ' 本は取り込んでいません（道路は中心線だけを帯にします）'
        : 'トンネル内の道路の線・分離帯など ' + r.範囲外の種類 + ' 本は取り込んでいません（地上に見えない線です）'));
      if (r.トンネル) 行.push('トンネルの道路 ' + r.トンネル + ' 本は地面に塗っていません（山の中を通る道路なので）');
      // 【鉄道・2026-12-06】トンネル・地下の区間は塗らず、3次元図・平面図ではトンネルの高さの破線で示す。索道は地面に無いので取らない
      if (r.鉄道のトンネル) 行.push('鉄道のトンネル・地下 ' + r.鉄道のトンネル + ' 本は地面に塗っていません（破線で通る道を示します）');
      if (r.取らなかった鉄道) 行.push('索道（ロープウェイなど） ' + r.取らなかった鉄道 + ' 本は地面に無いので取り込んでいません');
      if (r.切れ) 行.push('タイルの境目で切れた形 ' + r.切れ + ' 件（端がまっすぐに見えます）');
      if (res && res.交差) 行.push('形が自分と交わっていた ' + res.交差 + ' 件は落としました');
      if (res && res.円に戻した) 行.push('形が崩れていたタンク ' + res.円に戻した + ' 件は本来の円に戻して円柱にしました');
      if (res && res.まとめた) 行.push('タイルの境目で切れて届いた同じタンクのかけら ' + res.まとめた + ' 件は、そのタンクの円柱にまとめました（同じ所に円柱を2本重ねない）');
      if (r.上限超過) 行.push('読み取りの安全上限（1種類 10万件）に達したので途中で止めました（範囲を狭めてください）');
      if (上限で削った) 行.push('上限（1種類 ' + 上限で削った.上限.toLocaleString() + ' 件）を超えた ' + 上限で削った.落とした + ' 件は取り込んでいません（図面の真ん中に近いものから残しました。上限は歯車で変えられます）');
      // 【高さの知らせは「実データの高さを持たないもの」だけに言う・2026-11-24】
      //   道路は 0.12m の板なので『高さは仮の10m』は嘘になる（Codex監査の指摘）。
      // 【地面に塗る面（道路・交差点の角）は高さを持たないので数えない・2026-11-27】
      const _仮の高さ = items.filter(it => !it.塗る && !(typeof it.height === "number" && it.height > 0)).length;
      if (_仮の高さ) 行.push('そのうち ' + _仮の高さ + ' 件は高さが分からないので仮の '
        + (typeof NEW_BLD_H_M !== 'undefined' ? NEW_BLD_H_M : 10) + 'm です。建物エディタで直してください');
      // 道路は幅員**区分**からの推定（実幅員は配信されていない）。ずれる幅を数で言う
      // 【幅の出所を分けて言う・2026-11-27】道路の縁の線から実際の幅を測れた道路と、測れず幅員区分の幅を使った道路
      const _実測 = items.filter(it => it.srcAdd && it.srcAdd.幅の出所 === '道路の縁の線から実測').length;
      // 幅員区分（幅の表）を持つ層だけ数える（2026-12-01: 水際の線・道路の縁などは幅が表示用の決め打ちなので「推定」に入れない。
      //   2026-11-30 に水の線を足したときから、それらまで「縁の線が無いので推定」に数えていた）
      const _幅の表あり = (it) => !!(typeof GSI_IMPORT_LAYERS !== 'undefined' && GSI_IMPORT_LAYERS[it.layer] && GSI_IMPORT_LAYERS[it.layer].幅の表);
      const _幅推定 = items.filter(it => it.srcAdd && it.srcAdd.幅m && it.srcAdd.幅の出所 !== '道路の縁の線から実測' && _幅の表あり(it)).length;
      if (_実測) 行.push('道路 ' + _実測 + ' 件は道路の縁の線から実際の幅を測りました');
      if (_幅推定) 行.push('道路 ' + _幅推定 + ' 件は縁の線が無いので幅員区分からの推定です（区分の幅は最大 13m 幅なので±数mずれます）');
      行.push('出典: 国土地理院ベクトルタイル提供実験');
      setMsg(行.join('／'));
    } catch (e) { setMsg('取り込みに失敗: ' + (e && e.message)); }
  };
  // ── 操作 ──
  // 【点をつなぐ作図の直角の機能は Cesium の「建物を点で結ぶ」と同じ・2026-11-28 ユーザー指摘】
  //   「90度のマークはこれじゃねぇよ。cesiumで建物つくるときに…既存のコードを確認しろ」→「直角はできた。
  //   デザインはcesiumと同じにする必要はなくそのままにしろ。あくまで直角機能だけまねろ」
  //   ＝機能（直角の印＝角に入る辺の長さの 15%・始点へ戻る角の印・始点へ 20px で吸い付き押すと閉じる・Alt なら閉じずに置く・
  //   右クリックで閉じる）は src/CesiumMap.jsx の建屋追加と同じ。見た目（オレンジの線・緑の印・白い始点）はこの窓のまま。
  //   旗 __GSI_PICK_LIKE_CESIUM=false で従来（始点 10px・印 10px・右クリックで閉じない）＝陽性対照。
  // 【Shift で垂直・水平・2026-11-28 ユーザー要望「1点目から2点目の最中垂直水平ができるようにShiftを押しながらだと
  //   垂直水平モードになるようにしろ」】直角は2本目からしか効かないので、Shift を押している間はカーソルの線を
  //   **画面の**横か縦（近い方）に寄せる（地図を回していれば回した向きの縦横）。2本目以降でも Shift が優先。
  //   旗 __GSI_SHIFT_AXIS=false で効かない＝陽性対照。
  const _直角機能 = !(typeof window !== 'undefined' && window.__GSI_PICK_LIKE_CESIUM === false);
  const _軸モード = !(typeof window !== 'undefined' && window.__GSI_SHIFT_AXIS === false);
  const 閉じる距離px = _直角機能 ? 20 : 10;   // 始点からこの距離より近ければ始点に吸い付き、押すと閉じる（Cesium の SNAP_PX）
  const 印の割合 = 0.15;                       // L字の印の大きさ＝角に入る辺の長さの 15%（Cesium の drawPerpMark）
  const onDown = (e) => {
    飛ぶのをやめる();
    const r = boxRef.current.getBoundingClientRect();
    const sx = e.clientX - r.left, sy = e.clientY - r.top;
    // 中ボタン（または Ctrl＋左ボタン）のドラッグで地図を回す（2026-11-28 ユーザー指示「中央ボタンで回るように。平面図と同じ操作に」）。
    //   どの入力で回すかは App.jsx の _図の回転入力か 1つ（平面図・3次元図と同じ述語。ここで書き分けない）
    const _回す入力 = (typeof _図の回転入力か === 'function') ? _図の回転入力か(e) : (e.button === 1 || (e.button === 0 && e.ctrlKey));
    if (_回す入力 && !(typeof window !== 'undefined' && window.__GSI_ROTATE === false)) {
      rotRef.current = { a0: Math.atan2(sy - 半H, sx - 半W), rot0: view.rot || 0 };
      e.preventDefault();
      return;
    }
    if (e.button !== 0) return;
    if (pickMode) {
      // 押した時点では決めない（離したときに「ドラッグか・クリックか」で分ける）
      pickRef.current = { sx, sy, p: 画面から(sx, sy), 動いた: false, lat: view.lat, lng: view.lng };
      e.preventDefault();
      return;
    }
    dragRef.current = { sx, sy, lat: view.lat, lng: view.lng };
    e.preventDefault();
  };
  const onMove = (e) => {
    const r = boxRef.current.getBoundingClientRect();
    const sx = e.clientX - r.left, sy = e.clientY - r.top;
    const 回 = rotRef.current;
    if (回) {
      // 押した点の角度からどれだけ回ったか。Shift を押していれば 15° 刻み
      let d = (Math.atan2(sy - 半H, sx - 半W) - 回.a0) * 180 / Math.PI;
      let nr = 回.rot0 + d;
      if (e.shiftKey) nr = Math.round(nr / 15) * 15;
      nr = ((nr % 360) + 360) % 360;
      setView(v => ({ ...v, rot: Math.round(nr * 10) / 10 }));
      return;
    }
    if (pickMode) {
      setHover(画面から(sx, sy));
      if (alt !== !!e.altKey) setAlt(!!e.altKey);
      if (shift !== !!e.shiftKey) setShift(!!e.shiftKey);
      const k = pickRef.current;
      if (k) {
        if (!k.動いた && Math.hypot(sx - k.sx, sy - k.sy) > 5) k.動いた = true;
        if (k.動いた) {
          if (pts.length === 0) set四角({ a: k.p, b: 画面から(sx, sy) });   // 最初の点の前のドラッグ＝四角で囲む
          else {
            // 点をつないでいる途中のドラッグは地図を動かす（つなぎかけの点は残す）
            const m = _戻すV(sx - k.sx, sy - k.sy);
            const fx = gsiLngToTileX(k.lng, z) - m.x / GSI_TILE_SIZE;
            const fy = gsiLatToTileY(k.lat, z) - m.y / GSI_TILE_SIZE;
            setView(v => ({ ...v, lng: gsiTileXToLng(fx, z), lat: gsiTileYToLat(fy, z) }));
          }
        }
      }
      return;
    }
    const d = dragRef.current;
    if (!d) { ホバーにする(建物を探す(sx, sy)); return; }
    if (!d.動いた && Math.hypot(sx - d.sx, sy - d.sy) > 5) d.動いた = true;
    const m = _戻すV(sx - d.sx, sy - d.sy);
    const fx = gsiLngToTileX(d.lng, z) - m.x / GSI_TILE_SIZE;
    const fy = gsiLatToTileY(d.lat, z) - m.y / GSI_TILE_SIZE;
    setView(v => ({ ...v, lng: gsiTileXToLng(fx, z), lat: gsiTileYToLat(fy, z) }));
  };
  // 点をつなぐときの直角の吸い付き（規則は geometry.js の perpSnap2D 1つ＝Cesium で建物を点で結ぶときと同じ）。
  //   画面の上で計算する（地図の投影は角度を保つので、画面の角度＝地面の角度）。吸い付かせないときは null
  const _直角 = (sx, sy, 止める) => {
    if (止める || typeof perpSnap2D !== 'function' || pts.length < 2) return null;
    const S = pts.map(p => 画面へ(p.lat, p.lng));
    const r = perpSnap2D(S, { x: sx, y: sy });
    return (r.snap90 || r.snapClose90) ? { ...r, S } : null;
  };
  // 次の点をどこに置くか（見せる線と、押したときに置く位置は必ずこの1つで決める）。
  //   種: 'start'（始点に寄る＝押すと閉じる）／'axis'（Shift の垂直・水平）／'90'（直角に吸い付く）／'free'
  const _置く先 = (sx, sy, 止める, 軸) => {
    const q = { x: sx, y: sy };
    if (!pts.length) return { 種: 'free', target: q };
    const S = pts.map(p => 画面へ(p.lat, p.lng)), last = S[S.length - 1];
    if (S.length >= 3 && (!_直角機能 || !止める)) {
      const d0 = Math.hypot(sx - S[0].x, sy - S[0].y);
      if (_直角機能 ? d0 < 閉じる距離px : d0 <= 閉じる距離px) return { 種: 'start', target: S[0] };
    }
    if (軸 && _軸モード) {
      const dx = sx - last.x, dy = sy - last.y;
      const T = Math.abs(dx) >= Math.abs(dy) ? { x: sx, y: last.y } : { x: last.x, y: sy };
      // 寄せた線が直前の辺・始点へ戻る辺とちょうど直角なら印を出す（画面に沿った長方形を描くとき）
      const 直 = (ax, ay, bx, by) => { const al = Math.hypot(ax, ay), bl = Math.hypot(bx, by); return al > 1e-9 && bl > 1e-9 && Math.abs((ax * bx + ay * by) / (al * bl)) < 0.0175; };
      const A = S.length >= 2 ? S[S.length - 2] : null;
      return { 種: 'axis', target: T, snap90: !!(A && 直(last.x - A.x, last.y - A.y, T.x - last.x, T.y - last.y)),
        snapClose90: !!(S.length >= 3 && 直(T.x - last.x, T.y - last.y, S[0].x - T.x, S[0].y - T.y)) };
    }
    if (!(typeof window !== 'undefined' && window.__GSI_PERP_SNAP === false)) {
      const 吸 = _直角(sx, sy, 止める);
      if (吸) return { 種: '90', target: 吸.target, snap90: 吸.snap90, snapClose90: 吸.snapClose90 };
    }
    return { 種: 'free', target: q };
  };
  const onUp = (e) => {
    const d0 = dragRef.current;
    dragRef.current = null;
    if (rotRef.current) { rotRef.current = null; return; }
    if (e && e.type === 'mouseleave') ホバーにする(null);
    // 動かさずに離した（クリック）＝建物を選ぶ／何も無い所なら選択を外す（範囲の指定中は除く）
    if (!pickMode && d0 && !d0.動いた && e && e.type !== 'mouseleave' && _選べる
        && !(typeof window !== 'undefined' && window.__GSI_BLD_PICK === false)) {
      const r0 = boxRef.current.getBoundingClientRect();
      const id = 建物を探す(e.clientX - r0.left, e.clientY - r0.top);
      onSelectBld(id || null);
    }
    const k = pickRef.current; pickRef.current = null;
    if (!pickMode || !k || !e || e.type === 'mouseleave') { if (e && e.type === 'mouseleave') set四角(null); return; }
    const r = boxRef.current.getBoundingClientRect();
    const sx = e.clientX - r.left, sy = e.clientY - r.top;
    if (k.動いた) {
      if (pts.length === 0) { set四角(null); 四角を確定(k.p, 画面から(sx, sy), { x: k.sx, y: k.sy }, { x: sx, y: sy }); }
      return;
    }
    // クリック: 始点の近くなら閉じる（Alt を押していれば閉じずに点を置く＝Cesium と同じ）。
    //   そうでなければ点を足す（Shift なら垂直・水平、でなければ直角に吸い付いた位置。Alt なら押した所のまま）
    const _止 = (typeof snapSuppressedFor === 'function') ? snapSuppressedFor(e) : !!e.altKey;
    const 先 = _置く先(k.sx, k.sy, _止, !!e.shiftKey);
    if (先.種 === 'start') { 多角形を確定(pts); return; }
    const 置く = 先.種 === 'free' ? k.p : 画面から(先.target.x, 先.target.y);
    setPts(prev => [...prev, 置く]);
  };
  // Backspace で1点戻す・Esc でやめる（範囲の指定中だけ）
  React.useEffect(() => {
    if (!pickMode) return undefined;
    const onKey = (e) => {
      // Alt: 押している間は直角に吸い付かない（Windows で Alt がメニューへ取られないよう既定の動きを止める）
      if (e.key === 'Alt') { setAlt(e.type === 'keydown'); e.preventDefault(); return; }
      if (e.key === 'Shift') { setShift(e.type === 'keydown'); return; }
      if (e.type !== 'keydown') return;
      const t = e.target; if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
      if (e.key === 'Escape') { setPts([]); set四角(null); setPickMode(false); setMsg('範囲の指定をやめました'); e.preventDefault(); }
      else if (e.key === 'Backspace') { setPts(prev => prev.slice(0, -1)); e.preventDefault(); }
    };
    const onBlur = () => { setAlt(false); setShift(false); };
    window.addEventListener('keydown', onKey);
    window.addEventListener('keyup', onKey);
    window.addEventListener('blur', onBlur);
    return () => { window.removeEventListener('keydown', onKey); window.removeEventListener('keyup', onKey); window.removeEventListener('blur', onBlur); };
  }, [pickMode]);
  const onWheel = (e) => {
    e.preventDefault();
    飛ぶのをやめる();
    const r = boxRef.current.getBoundingClientRect();
    const sx = e.clientX - r.left, sy = e.clientY - r.top;
    const 下 = 画面から(sx, sy);                 // カーソルの下の点を保つ
    const nz = Math.max(5, Math.min(18, z + (e.deltaY < 0 ? 1 : -1)));
    if (nz === z) return;
    const m = _戻すV(sx - 半W, sy - 半H);        // 回しているときは北が上の向きに直してから
    const ncx = gsiLngToTileX(下.lng, nz) - m.x / GSI_TILE_SIZE;
    const ncy = gsiLatToTileY(下.lat, nz) - m.y / GSI_TILE_SIZE;
    setView(v => ({ ...v, z: nz, lng: gsiTileXToLng(ncx, nz), lat: gsiTileYToLat(ncy, nz) }));
  };

  // 【ホイールは箱へ直接付ける・2026-11-28 ユーザーの画面のコンソールに「passive の受け口の中で preventDefault できない」が並んでいた】
  //   React の onWheel は passive（preventDefault が効かない）で付くので、拡大縮小のたびにエラーが出て、
  //   ページ側のスクロールも止められていなかった。3次元図（App.jsx）と同じく passive:false で箱に直接付ける。
  //   中身は毎回最新の onWheel を呼ぶ（地図の位置・倍率が変わるたびに付け直さない）。旗 __GSI_WHEEL_NATIVE=false で従来
  const _ホイール直付け = window.__GSI_WHEEL_NATIVE !== false;
  const _ホイール最新 = React.useRef(null);
  _ホイール最新.current = onWheel;
  React.useEffect(() => {
    if (!_ホイール直付け) return;
    const el = boxRef.current; if (!el) return;
    const 受 = (e) => { if (_ホイール最新.current) _ホイール最新.current(e); };
    el.addEventListener('wheel', 受, { passive: false });
    return () => el.removeEventListener('wheel', 受);
  }, []);

  // ── 3次元範囲を設定（ドラッグの四角／クリックでつないだ形 → フィールド）──
  // 原点と縮尺を決める式は cesiumUtils.js の fieldFrameFromPolygon 1か所（Cesium の多角形クリックと同じ commitFieldPolygon を通る）。
  //   図面（平面図・3次元図）は形の外接する四角がぴったり収まる大きさ・縦横比になる（constants.js の fieldCellsFromPolygon）。
  const _外接 = (poly) => {
    const lats = poly.map(p => p.lat), lngs = poly.map(p => p.lng);
    const north = Math.max(...lats), south = Math.min(...lats), west = Math.min(...lngs), east = Math.max(...lngs);
    const mPerDegLng = 111320 * Math.cos(((north + south) / 2) * Math.PI / 180);
    return { north, south, west, east, 幅m: (east - west) * mPerDegLng, 高m: (north - south) * 111320, mPerDegLng };
  };
  // 回は図面の向き（地図を回して決めた範囲はその向きで図面を作る＝画面の上が図面の上。cesiumUtils.js の commitFieldPolygon）
  const _確かめて決める = (poly, 文, 回) => {
    setPickMode(false); setPts([]); set四角(null); setHover(null);
    setTimeout(() => {
      if (window.confirm(文)) commitFieldPolygon(poly, { rot: 回 || 0 });
      else setMsg('範囲の設定をやめました');
    }, 0);
  };
  const 四角を確定 = (p1, p2, s1, s2) => {
    // 地図を回しているときは、画面の上の四角＝地面の上で回した四角（4つの角を緯度経度に直す）
    if (回転 && s1 && s2 && !(typeof window !== 'undefined' && window.__GSI_ROTATE === false)) {
      const 角ら = [[s1.x, s1.y], [s2.x, s1.y], [s2.x, s2.y], [s1.x, s2.y]].map(([x, y]) => 画面から(x, y));
      const b2 = _外接(角ら);
      const 長さ = (a, c) => Math.hypot((c.lng - a.lng) * b2.mPerDegLng, (c.lat - a.lat) * 111320);
      const 辺1 = 長さ(角ら[0], 角ら[1]), 辺2 = 長さ(角ら[1], 角ら[2]);
      if (辺1 < 1 || 辺2 < 1) { setMsg('範囲が小さすぎます。もう少し大きく囲んでください'); return; }
      const _図面も回す = !(typeof window !== 'undefined' && window.__FIELD_ROTATE === false);
      _確かめて決める(角ら, 'この四角（地図を ' + Math.round(回転) + '° 回した向き）を3次元の範囲にしますか？\n'
        + '  辺の長さ ' + Math.round(辺1) + ' m × ' + Math.round(辺2) + ' m\n\n'
        + (_図面も回す ? '図面（平面図・3次元図）もこの四角の向きに回します（いまの地図の画面の上＝図面の上）。地面と建物はこの四角の中を取り込みます。\n'
          : '図面（平面図・3次元図）は北が上のまま、この四角が入る大きさになり、地面と建物はこの四角の中だけ取り込みます。\n')
        + '座標が合わせ直され、画面を読み込み直します。', 回転);
      return;
    }
    const poly0 = [p1, p2];
    const b = _外接(poly0);
    if (b.幅m < 1 || b.高m < 1) { setMsg('範囲が小さすぎます。もう少し大きく囲んでください'); return; }
    const poly = [
      { lat: b.north, lng: b.west }, { lat: b.north, lng: b.east },
      { lat: b.south, lng: b.east }, { lat: b.south, lng: b.west },
    ];
    _確かめて決める(poly, 'この四角を3次元の範囲にしますか？\n'
      + '  東西 ' + Math.round(b.幅m) + ' m ／ 南北 ' + Math.round(b.高m) + ' m\n\n'
      + '図面（平面図・3次元図）の範囲がこの四角になり、地面と建物もこの中を取り込みます。\n'
      + '座標が合わせ直され、画面を読み込み直します。');
  };
  const 多角形を確定 = (poly) => {
    const b = _外接(poly);
    if (b.幅m < 1 || b.高m < 1) { setMsg('範囲が小さすぎます'); return; }
    // 自分と交わる形は範囲にできない（中と外が決まらない）
    const P = poly.map(p => ({ x: (p.lng - b.west) * b.mPerDegLng, y: (b.north - p.lat) * 111320 }));
    const 交わる = (a, c, d, e) => { const o = (p, q, r) => Math.sign((q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x));
      return o(a, c, d) * o(a, c, e) < 0 && o(d, e, a) * o(d, e, c) < 0; };
    for (let i = 0; i < P.length; i++) for (let j = i + 2; j < P.length; j++) {
      if (i === 0 && j === P.length - 1) continue;
      if (交わる(P[i], P[(i + 1) % P.length], P[j], P[(j + 1) % P.length])) { setMsg('線が交わっている形は範囲にできません。Backspace で戻して描き直してください'); setPickMode(true); return; }
    }
    const _回す = 回転 && !(typeof window !== 'undefined' && window.__FIELD_ROTATE === false);
    _確かめて決める(poly, 'この形（' + poly.length + ' 点）を3次元の範囲にしますか？\n'
      + (_回す ? '' : '  外接する四角 東西 ' + Math.round(b.幅m) + ' m ／ 南北 ' + Math.round(b.高m) + ' m\n')
      + '\n'
      + (_回す ? '図面（平面図・3次元図）はいまの地図の向き（' + Math.round(回転) + '° 回した向き・画面の上＝図面の上）で、この形が入る四角になります。'
        : '図面（平面図・3次元図）の範囲はこの形が入る四角になり、') + '地面と建物はこの形の中だけ取り込みます。\n'
      + '座標が合わせ直され、画面を読み込み直します。', 回転);
  };
  // 取り込みを範囲の中だけにする（範囲＝保存されたフィールドの形）
  const _範囲の形 = () => { const p = (typeof getSavedFieldPolygon === 'function') ? getSavedFieldPolygon() : null; return p && p.length >= 3 ? p : null; };
  const _中 = (P, q) => { let c = false; for (let i = 0, j = P.length - 1; i < P.length; j = i++) { const a = P[i], b = P[j];
    if ((a.lat > q.lat) !== (b.lat > q.lat) && q.lng < (b.lng - a.lng) * (q.lat - a.lat) / (b.lat - a.lat) + a.lng) c = !c; } return c; };

  // ── 地面を作る（DEM を取得して3次元図へ）──
  const 地面を作る = async () => {
    const b = 図面の範囲();
    if (!b) { setMsg('図面の範囲が読めません'); return; }
    setMsg('');
    // 【格子の細かさ】面の数＝(格子-1)^2。回すたびに全部の面を投影し直す（1面4点）ので
    // ここが重さに直結する（格子 41 → 1600面／81 → 6400面）。
    // （表示の細かさは歯車の「地形の1マスの大きさ」で決める。App の _terrainDiv。2026-11-29 に「地形の細かさ」は消した）
    // 【取り込む格子は常に細かく・2026-11-23 ユーザー指摘】
    //   以前は歯車の「細かさ」をそのまま取り込む格子にしていたので、**取り込んだ格子より細かくは
    //   表示できず**、細かくするには「地面を作る」を押し直すしか無かった（荒くする方向だけ自由）。
    //   取り込みは1回なので常に上限で取り、**表示の細かさは歯車で後からいくらでも変えられる**ようにする。
    //   gridN（歯車の値）はここでは使わない＝表示側（App の terrainToMesh）が使う。
    // 範囲の長い辺（メートル）。点の数は標高データの細かさで割って決める（gsiFetchGridFor）
    const _長m = Math.max((b.east - b.west) * 111320 * Math.cos(((b.north + b.south) / 2) * Math.PI / 180), (b.north - b.south) * 111320);
    // 【範囲が広いときは、描けない細かさまで取らない・2026-12-13 段3a（docs/WIDE_RANGE_SPEC.md 2-6）】
    //   範囲全体を 5mメッシュで取ると、12km 四方で 580万点（19秒・最長 1.1秒固まる）、30km 四方で 1,600万点（41秒・最長 2.3秒）だった。
    //   ところが止まっているときの細かい地面で描けるのは 400万点まで（App の _terrainFineStep が間引く）＝それを超えた分は描かれていなかった。
    //   広い範囲では、取る点の数を描ける数（GSI_FINE_VERTEX_MAX）までにする（見た目は変わらない）。標高タイルもその細かさで足りるズームで取る。
    //   寄った所をもっと細かく（5m）するのは段3c。狭い範囲は今まで通り。旗 window.__WIDE_GROUND_COARSE = false で従来（範囲全体を細かく）
    const _広く粗く = !(typeof window !== 'undefined' && window.__WIDE_GROUND_COARSE === false)
      && typeof wideRangeIsWide === 'function' && wideRangeIsWide(_範囲の形() || []);
    const 格子 = gsiFetchGridFor(demSource, _長m);
    // 【点の数は縦横で別に・2026-11-30 ユーザー報告「地面を作るのも…時間がかかってしまう」】
    //   従来は長い辺の点の数で正方形に取っていた。横長・縦長の範囲では短い辺の方向に必要より細かく取り、
    //   点の数（取る・作る時間・覚える量）が無駄に増えていた。点の間隔（長い辺で決まる）を縦横そろえ、短い辺はその間隔で割った数にする。
    //   図面を回しているときは図面の四角（TW×TH）の縦横で決める（標高は図面の格子の点で取るため）。
    //   旗 window.__GSI_GRID_ASPECT = false で従来（正方形）＝陽性対照。
    const _縦横 = !(typeof window !== 'undefined' && window.__GSI_GRID_ASPECT === false);
    const _mppG = (typeof METERS_PER_PX === 'number' && METERS_PER_PX > 0) ? METERS_PER_PX : 0.1;
    const _図面で = (typeof FIELD_CENTER !== 'undefined' && FIELD_CENTER && typeof TW === 'number' && typeof TH === 'number' && TW > 0 && TH > 0);
    const _横m = _図面で ? TW * _mppG : (b.east - b.west) * 111320 * Math.cos(((b.north + b.south) / 2) * Math.PI / 180);
    const _縦m = _図面で ? TH * _mppG : (b.north - b.south) * 111320;
    const _長辺m = Math.max(_横m, _縦m, 1e-9);
    const _間m = _長辺m / Math.max(1, 格子 - 1);
    // 狭い範囲の決まり（最低の点の数＝gsiFetchGridFor の基）は縦横それぞれに当てる＝狭い範囲は従来どおり（正方形）。広い範囲だけ短い辺の点が減る
    const _基 = gsiFetchGridFor(demSource, 0);
    const _数 = (m) => Math.min(格子, Math.max(_基, Math.ceil(m / _間m - 1e-9) + 1));
    let 格子横 = _縦横 ? _数(_横m) : 格子, 格子縦 = _縦横 ? _数(_縦m) : 格子;
    let _間mの表示 = _間m;
    // 描くときの間引き（App の _terrainFineStep: 点の数が GSI_FINE_VERTEX_MAX 以下になる一番小さい「何点おき」）と同じ点だけを取る
    //   ＝取った点の並びが、以前に描いていた点の並びとそのまま同じ（見た目は1点も変わらない）
    if (_広く粗く && typeof GSI_FINE_VERTEX_MAX === 'number' && 格子横 * 格子縦 > GSI_FINE_VERTEX_MAX) {
      let st = 1; while (Math.ceil(格子横 / st) * Math.ceil(格子縦 / st) > GSI_FINE_VERTEX_MAX) st++;
      格子横 = Math.floor((格子横 - 1) / st) + 1; 格子縦 = Math.floor((格子縦 - 1) / st) + 1;
      _間mの表示 = _間m * st;
    }
    // 精度の高い順に重ねて読む（dem5a が無い画素は dem から）。
    // 「1種類で1枚でも取れたら打ち切る」にすると、取れなかったタイルの範囲が
    // 丸ごと欠けて平らになる（2026-11-23 ユーザー実機報告）。
    // どの標高タイルを使うかは歯車の「標高データ」（0=自動）
    const 種類ら = gsiDemKindsFor(demSource);
    const reader = await gsiLoadElevationStack(b, 種類ら, (k, 済, 全, 取れた) => {
      setBusy(k.note + ' ' + 済 + '/' + 全 + ' 枚' + (取れた ? '（取れた ' + 取れた + '）' : ''));
    }, _広く粗く ? { 上限画素: 2 * Math.max(格子横, 格子縦) } : undefined);
    if (!reader) {
      setBusy(null);
      setMsg('この範囲の標高データが取れませんでした（海の上か、通信が通っていない可能性）');
      return;
    }
    // 取れなかった画素は 0m（海面）で埋める。dem（10mメッシュ）は全国整備なので、
    // そこまで落として取れない所は海。山あいで欠けるのは dem へ落ちる前の話で、
    // それは gsiLoadElevationStack が埋める（2026-11-23）。
    // 図面を回しているときは、標高を図面の格子の点（図面の向き）で取る（地面の格子は図面に重ねて描くため）
    const _図面の点 = (typeof FIELD_CENTER !== 'undefined' && FIELD_CENTER)
      ? ((r, c, rows, cols) => gridToGeo(TW * (cols === 1 ? 0 : c / (cols - 1)), TH * (rows === 1 ? 0 : r / (rows - 1)))) : null;
    const data = gsiBuildElevationGrid(b, 格子横, 格子縦, reader, { seaLevel: 0, sampleAt: _図面の点 });
    if (!data) {
      setBusy(null);
      setMsg('この範囲の標高データが取れませんでした');
      return;
    }
    setBusy(null);
    const 差 = (data.maxElevation - data.minElevation);
    const 内訳 = (reader.内訳 || []).map(x => x.note + ' ' + x.got + '/' + x.tiles).join('・');
    setMsg('地面を作りました：' + reader.kind + '／標高 '
      + data.minElevation.toFixed(1) + '〜' + data.maxElevation.toFixed(1) + ' m（高低差 ' + 差.toFixed(1) + ' m）'
      + '／3次元図の 0m ＝ この範囲の陸地の最低標高 ' + data.minElevation.toFixed(1) + ' m（海抜。海は基準に含めない）'
      + '／取り込み ' + 格子横 + '×' + 格子縦 + ' 点（表示の細かさは設定で後から変えられます）'
      + (_広く粗く && _間mの表示 > _間m + 1e-6 ? '／範囲が広いので、範囲全体は描ける細かさ（約 ' + Math.round(_間mの表示) + 'm 間隔）で取りました' : '')
      + '／タイル ' + 内訳
      + (data._gsi.missing ? '／取れなかった ' + data._gsi.missing + ' 点は 0m（海面）で埋めた' : ''));
    if (typeof onTerrain === 'function') onTerrain(data);
  };

  const ボタン = (色) => ({
    background: 色, color: '#fff', border: 'none', borderRadius: 3,
    padding: '3px 10px', cursor: 'pointer', fontSize: 12, fontFamily: 'sans-serif',
  });
  // ══ 道具の帯（2026-12-03 ユーザー指摘「ボタン類がセンスがない。UIUXの観点でわかりやすく統一感があり操作しやすいものにしろ」）══
  //   ・見た目は3種類だけ: 主（取り込む＝この窓でいちばん使う操作）／副（範囲・表示・色＝切り替え。押している間は青い枠）／消す（赤い文字だけ・押し間違えにくい）
  //   ・働きで4つに分け、区切り線で並べる: 範囲 ｜ 取り込む ｜ 表示 ｜ 消す。ズームと場所は地図の左下へ（帯を1行に収める）
  //   ・高さ・角の丸み・文字の大きさ・アイコンをそろえる。使えないときは消さずに薄くする（ボタンの位置が飛ばない）。どのボタンにも説明（title）
  //   旗 window.__GSI_TOOLBAR_V2 = false で従来（色ごとのボタン）
  const _新道具 = !(typeof window !== 'undefined' && window.__GSI_TOOLBAR_V2 === false);
  const 印 = (name) => _新道具 ? gsiTbIcon(name) : null;
  const 区切り = () => null;   // 区切り線は組の左の線（.gsi-tb-group::before）。折り返したとき行の頭の線は切り取られる
  const 組 = (children) => _新道具 ? <div className="gsi-tb-group">{children}</div> : children;
  const _道具の見た目 = _新道具 ? (
    <style>{`
      .gsi-tb{position:relative;z-index:6;padding:6px 8px;background:#1e293b;border-bottom:1px solid #334155;clip-path:inset(-100vh -100vw -100vh 0)}
      .gsi-tb-row{display:flex;align-items:center;flex-wrap:wrap;row-gap:6px;margin-left:-16px}
      .gsi-tb-group{position:relative;display:flex;align-items:center;gap:6px;flex-wrap:nowrap;margin-left:8px;padding-left:7px}
      .gsi-tb-group::before{content:"";position:absolute;left:-1px;top:4px;bottom:4px;width:1px;background:#334155}
      .gsi-tb-group.gsi-tb-right::before{display:none}
      .gsi-tb-btn{height:26px;padding:0 9px;display:inline-flex;align-items:center;gap:6px;border-radius:6px;border:1px solid transparent;
        font:500 12px/1 system-ui,-apple-system,"Segoe UI","Hiragino Sans","Noto Sans JP",sans-serif;white-space:nowrap;cursor:pointer;
        transition:background-color .12s,border-color .12s,color .12s;user-select:none}
      .gsi-tb-btn[data-v=primary]{background:#2563eb;color:#fff}
      .gsi-tb-btn[data-v=primary]:hover:not(:disabled){background:#1d4ed8}
      .gsi-tb-btn[data-v=secondary]{background:#0f172a;border-color:#334155;color:#e2e8f0}
      .gsi-tb-btn[data-v=secondary]:hover:not(:disabled){background:#273449;border-color:#475569}
      .gsi-tb-btn[data-v=secondary][aria-pressed=true]{background:rgba(59,130,246,.18);border-color:#3b82f6;color:#bfdbfe}
      .gsi-tb-btn[data-mode=picking]{background:rgba(245,158,11,.16);border-color:#f59e0b;color:#fde68a}
      .gsi-tb-btn[data-v=danger]{background:#0f172a;border-color:rgba(239,68,68,.35);color:#fca5a5}
      .gsi-tb-btn[data-v=danger]:hover:not(:disabled){background:rgba(239,68,68,.14);border-color:rgba(239,68,68,.6)}
      .gsi-tb-btn:disabled{opacity:.4;cursor:default}
      .gsi-tb-btn:focus-visible{outline:2px solid #60a5fa;outline-offset:1px}
      .gsi-tb-btn[data-v=danger][aria-expanded=true]{background:rgba(239,68,68,.14);border-color:rgba(239,68,68,.6)}
      .gsi-tb-group.gsi-tb-right{margin-left:auto}
      .gsi-tb-menu{position:relative}
      .gsi-tb-pop{position:absolute;right:0;top:calc(100% + 4px);min-width:230px;padding:4px;display:flex;flex-direction:column;gap:2px;
        background:#0f172a;border:1px solid #334155;border-radius:8px;box-shadow:0 10px 28px rgba(0,0,0,.5);z-index:40}
      .gsi-tb-item{display:flex;align-items:center;gap:8px;min-height:32px;padding:4px 10px;border:none;border-radius:6px;background:transparent;
        color:#fca5a5;text-align:left;cursor:pointer;font:500 12px/1.3 system-ui,-apple-system,"Segoe UI","Hiragino Sans","Noto Sans JP",sans-serif}
      .gsi-tb-item:hover:not(:disabled){background:rgba(239,68,68,.14)}
      .gsi-tb-item:focus-visible{outline:2px solid #60a5fa;outline-offset:-2px}
      .gsi-tb-item:disabled{opacity:.4;cursor:default}
      .gsi-tb-item small{display:block;color:#94a3b8;font-weight:400;font-size:11px}
      .gsi-tb{container-type:inline-size}
      @container (max-width: 690px){ .gsi-tb-btn[data-compact] .gsi-tb-label{display:none} .gsi-tb-btn[data-compact]{padding:0 7px} }
    `}</style>) : null;

  return (
    <div style={{ width: '100%', height: '100%', display: 'flex', flexDirection: 'column', background: '#0f172a', color: '#e2e8f0' }}>
      {/* 道具 */}
      {_道具の見た目}
      <div className={_新道具 ? 'gsi-tb' : undefined} data-gsi-toolbar="1"
        style={_新道具 ? undefined : { display: 'flex', gap: 6, alignItems: 'center', padding: '4px 6px', background: '#1e293b', flexWrap: 'wrap' }}>
       <GsiTbRow neu={_新道具}>
        {組(<>
          <GsiTbBtn gsi="range" neu={_新道具} v="secondary" o={{ mode: pickMode ? 'picking' : null, pressed: !!pickMode, old: pickMode ? 'rgba(234,88,12,0.95)' : 'rgba(59,130,246,0.85)',
            title: pickMode ? '範囲の指定をやめる（Esc でもやめられます）' : '地図の上で3次元図にする範囲を決める（ドラッグで四角・クリックで点をつなぐ）' }}
            onClick={() => { setPickMode(m => !m); setPts([]); set四角(null); setHover(null); setMsg(pickMode ? '' : 範囲の案内); }}>
            {印('range')}{pickMode ? '範囲の指定をやめる' : '3次元範囲を設定'}
          </GsiTbBtn>
        </>)}
        {区切り()}
        {組(<>
          <GsiTbBtn gsi="ground" neu={_新道具} v="primary" o={{ old: busy ? 'rgba(100,116,139,0.8)' : 'rgba(22,163,74,0.9)', title: '3次元範囲の標高を取り込んで地面（起伏）を作る' }}
            disabled={!!busy} onClick={地面を作る}>
            {印('ground')}{busy ? '取得中…' : '地面を作る'}
          </GsiTbBtn>
          {(typeof window === 'undefined' || window.__GSI_BUILDINGS !== false) && (
            <GsiTbBtn gsi="buildings" neu={_新道具} v="primary" o={{ old: busy ? 'rgba(100,116,139,0.8)' : 'rgba(139,92,246,0.9)', title: '3次元範囲の建物・タンク・水面・道路を地図から取り込む' }}
              disabled={!!busy} onClick={建物を取り込む}>
              {印('building')}{busy ? '取得中…' : '建物を取り込む'}
            </GsiTbBtn>
          )}
        </>)}
        {(_建物を描ける || (typeof onRecolorImported === 'function' && Array.isArray(impColorKinds))) && 区切り()}
        {組(<>
          {_建物を描ける && (
            <GsiTbBtn gsi="show-bld" neu={_新道具} v="secondary" compact o={{ pressed: !!建物表示, old: 建物表示 ? 'rgba(14,165,233,0.9)' : 'rgba(100,116,139,0.9)',
              title: 建物表示 ? '地図の上の図面の建物を隠す' : '図面の建物（3次元図などと同じ建物）を地図の上に建物の色で重ねる' }}
              onClick={() => set建物表示(v => { const n = !v; try { localStorage.setItem('wanol_gsi_show_bld', n ? '1' : '0'); } catch (_) {} return n; })}>
              {印(建物表示 ? 'eye' : 'eyeoff')}{_新道具 ? <span className="gsi-tb-label">建物を表示</span> : (建物表示 ? '✓ 建物を表示' : '建物を表示')}
            </GsiTbBtn>
          )}
          {(typeof onRecolorImported === 'function' && Array.isArray(impColorKinds)) && (
            <GsiTbBtn gsi="bld-colors" neu={_新道具} v="secondary" compact o={{ pressed: !!colorOpen, old: colorOpen ? 'rgba(234,88,12,0.95)' : 'rgba(100,116,139,0.9)', title: '取り込む建物の色を種類ごとに決める・取り込み済みの建物に当てる' }}
              onClick={() => setColorOpen(o => !o)}>
              {印('palette')}{_新道具 ? <span className="gsi-tb-label">建物の色</span> : '建物の色'}{印('caret')}
            </GsiTbBtn>
          )}
        </>)}
        {/* 消す（2026-12-03）: 押し間違えると困る操作なので帯の右端の「消す ▾」の中にまとめる。従来は2つのボタンを並べる */}
        {_新道具 ? (
          <div className="gsi-tb-group gsi-tb-right gsi-tb-menu" ref={消すRef}>
            <GsiTbBtn gsi="clear-menu" neu={_新道具} v="danger" compact expanded={!!消す開} o={{ title: '取り込んだ建物・作った地面を消す（元に戻すで戻せます）' }}
              onClick={() => set消す開(v => !v)}>
              {印('trash')}<span className="gsi-tb-label">消す</span>{印('caret')}
            </GsiTbBtn>
            <div className="gsi-tb-pop" role="menu" data-gsi-clear-menu="1" style={消す開 ? undefined : { display: 'none' }}>
              {(typeof onRemoveBuildings === 'function') && (
                <button data-gsi-btn="buildings-clear" className="gsi-tb-item" role="menuitem" title="地図から取り込んだ建物をすべて消す（元に戻すで戻せます）"
                  onClick={() => { set消す開(false); (() => {
                const n = onRemoveBuildings();
                setMsg(n ? ('取り込んだ建物 ' + n + ' 件を消しました') : '取り込んだ建物はありません');
              })(); }}>
                  {印('trash')}<span>取り込んだ建物を消す<small>元に戻すで戻せます</small></span>
                </button>
              )}
              <button data-gsi-btn="clear" className="gsi-tb-item" role="menuitem" disabled={!terrain}
                title={terrain ? '作った地面を消す' : '地面はまだ作っていません'}
                onClick={() => { set消す開(false); (() => { if (typeof onTerrain === 'function') onTerrain(null); setMsg('地面を消しました'); })(); }}>
                {印('trash')}<span>地面を消す<small>{terrain ? '元に戻すで戻せます' : 'まだ作っていません'}</small></span>
              </button>
            </div>
          </div>
        ) : (<>
          {(typeof onRemoveBuildings === 'function') && (
            <GsiTbBtn gsi="buildings-clear" neu={false} v="danger" o={{ old: 'rgba(239,68,68,0.6)', title: '地図から取り込んだ建物をすべて消す（元に戻すで戻せます）' }}
              onClick={() => {
                const n = onRemoveBuildings();
                setMsg(n ? ('取り込んだ建物 ' + n + ' 件を消しました') : '取り込んだ建物はありません');
              }}>
              取り込んだ建物を消す
            </GsiTbBtn>
          )}
          {terrain && (
            <GsiTbBtn gsi="clear" neu={false} v="danger" o={{ old: 'rgba(239,68,68,0.75)', title: '作った地面を消す' }}
              onClick={() => { if (typeof onTerrain === 'function') onTerrain(null); setMsg('地面を消しました'); }}>
              地面を消す
            </GsiTbBtn>
          )}
        </>)}
        {!_新道具 && (
          <span style={{ fontSize: 11, opacity: 0.8, marginLeft: 'auto' }}>
            ズーム {z}／{view.lat.toFixed(5)}, {view.lng.toFixed(5)}
          </span>
        )}
      </GsiTbRow>
      </div>

      {/* 取り込む建物の色（種類ごと）。次の取り込みから使い、「取り込み済みに当てる」でまとめて塗り替える */}
      {colorOpen && Array.isArray(impColorKinds) && impColors && (
        <div data-gsi-color-panel="1" style={{ fontSize: 11, padding: '4px 6px', background: '#273449', borderTop: '1px solid #334155',
          display: 'flex', flexWrap: 'wrap', gap: '4px 10px', alignItems: 'center' }}>
          <span style={{ opacity: 0.85, width: '100%' }}>取り込む建物の色（種類ごと・次の取り込みから使います。このPCに残ります）</span>
          {impColorKinds.map(k => (
            <label key={k.key} style={{ display: 'flex', alignItems: 'center', gap: 4, cursor: 'pointer' }}>
              {_自前の色選び ? (
                <button data-gsi-color={k.key} data-color-pick-opener={k.key} data-value={impColors[k.key] || '#A8B2BD'} title="色を選ぶ"
                  style={{ width: 26, height: 18, padding: 0, border: 色選び && 色選び.key === k.key ? '2px solid #f97316' : '1px solid #475569',
                    background: impColors[k.key] || '#A8B2BD', cursor: 'pointer', borderRadius: 2, boxSizing: 'border-box' }}
                  onClick={(e) => { e.preventDefault(); e.stopPropagation(); const r = e.currentTarget.getBoundingClientRect();
                    set色選び(v => v && v.key === k.key ? null : { key: k.key, anchor: { left: r.left, top: r.top, bottom: r.bottom } }); }} />
              ) : (
              <input type="color" data-gsi-color={k.key} value={impColors[k.key] || '#A8B2BD'}
                style={{ width: 26, height: 18, padding: 0, border: '1px solid #475569', background: 'none', cursor: 'pointer' }}
                onChange={(e) => { if (typeof onImpColors === 'function') onImpColors({ ...impColors, [k.key]: e.target.value }); }} />
              )}
              {k.label}
              {/* 【色ごとに既定へ戻す・2026-12-02 ユーザー要望「デフォルトに戻すボタンも欲しい。各色で」】既定と同じなら押せない */}
              {!_自前の色選び && Array.isArray(impColorPresets) && impColorPresets.length > 0 && (
                <button data-gsi-color-more={k.key} title="決まった色から選ぶ"
                  style={{ background: 色見本 === k.key ? 'rgba(234,88,12,0.9)' : 'rgba(148,163,184,0.25)', color: '#e2e8f0', border: '1px solid rgba(148,163,184,0.5)',
                    borderRadius: 3, padding: '0 3px', fontSize: 10, lineHeight: '15px', cursor: 'pointer' }}
                  onClick={(e) => { e.preventDefault(); e.stopPropagation(); set色見本(v => v === k.key ? null : k.key); }}>▾</button>
              )}
              {impColorDefaults && impColorDefaults[k.key] && (() => {
                const 同じ = String(impColors[k.key] || '').toLowerCase() === String(impColorDefaults[k.key]).toLowerCase();
                return (
                  <button data-gsi-color-reset={k.key} disabled={同じ} title={'既定の色（' + impColorDefaults[k.key] + '）に戻す'}
                    style={{ background: 'rgba(148,163,184,0.25)', color: '#e2e8f0', border: '1px solid rgba(148,163,184,0.5)', borderRadius: 3,
                      padding: '0 4px', fontSize: 11, lineHeight: '15px', cursor: 同じ ? 'default' : 'pointer', opacity: 同じ ? 0.35 : 1 }}
                    onClick={(e) => { e.preventDefault(); e.stopPropagation();
                      if (typeof onImpColors === 'function') onImpColors({ ...impColors, [k.key]: impColorDefaults[k.key] }); }}>↺</button>);
              })()}
            </label>
          ))}
          {色選び && _自前の色選び && (
            <ColorPickPop keyName={色選び.key} value={impColors[色選び.key] || '#A8B2BD'} anchor={色選び.anchor}
              presets={impColorPresets} defaultColor={impColorDefaults && impColorDefaults[色選び.key]}
              onChange={(c) => { if (typeof onImpColors === 'function') onImpColors({ ...impColors, [色選び.key]: c }); }}
              onClose={_色選びを閉じる} />
          )}
          {!_自前の色選び && 色見本 && Array.isArray(impColorPresets) && (() => {
            const 名 = (impColorKinds.find(k => k.key === 色見本) || {}).label || 色見本;
            const 並 = [...new Set([...(impColorDefaults && impColorDefaults[色見本] ? [impColorDefaults[色見本]] : []), ...impColorPresets].map(c => c.toUpperCase()))];
            return (
              <span data-gsi-color-swatches={色見本} style={{ display: 'flex', gap: 4, alignItems: 'center', width: '100%', flexWrap: 'wrap' }}>
                <span style={{ opacity: 0.85 }}>{名} の色:</span>
                {並.map(c => {
                  const 今 = String(impColors[色見本] || '').toUpperCase() === c;
                  const 既 = impColorDefaults && String(impColorDefaults[色見本] || '').toUpperCase() === c;
                  return (
                    <button key={c} data-gsi-color-swatch={c} title={c + (既 ? '（既定）' : '')}
                      style={{ width: 22, height: 16, background: c, cursor: 'pointer', borderRadius: 3, padding: 0,
                        border: 今 ? '2px solid #f97316' : '1px solid #64748b', boxSizing: 'border-box' }}
                      onClick={(e) => { e.preventDefault(); if (typeof onImpColors === 'function') onImpColors({ ...impColors, [色見本]: c }); set色見本(null); }} />);
                })}
              </span>);
          })()}
          <span style={{ display: 'flex', gap: 8, alignItems: 'center', width: '100%' }}>
            <GsiTbBtn gsi="recolor" neu={_新道具} v="primary" o={{ old: 'rgba(139,92,246,0.9)', title: '上の色を、もう取り込んである建物にも当てる' }}
              onClick={() => {
                const r = onRecolorImported(impColors, recolorAll) || {};
                if (!r.対象) { setMsg('取り込んだ建物はありません'); return; }
                setMsg('取り込み済みの建物 ' + (r.変えた || 0) + ' 件の色を変えました'
                  + (r.個別で残した ? '（色を個別に変えた ' + r.個別で残した + ' 件はそのまま）' : ''));
              }}>
              取り込み済みの建物に当てる
            </GsiTbBtn>
            <label style={{ display: 'flex', alignItems: 'center', gap: 4, cursor: 'pointer' }}>
              <input type="checkbox" data-gsi-recolor-all="1" checked={recolorAll} onChange={(e) => setRecolorAll(e.target.checked)} />
              色を個別に変えた建物も変える
            </label>
            <GsiTbBtn gsi="colors-default" neu={_新道具} v="secondary" o={{ old: 'rgba(100,116,139,0.8)', title: '全種類の色を既定の色に戻す' }} style={{ marginLeft: 'auto' }}
              onClick={() => { if (typeof onImpColors === 'function') onImpColors(null); }}>
              既定の色に戻す
            </GsiTbBtn>
          </span>
        </div>
      )}

      {/* 地図 */}
      <div ref={boxRef} data-gsi-map="1" data-gsi-rot={回転}
        style={{ position: 'relative', flex: 1, overflow: 'hidden', cursor: pickMode ? 'crosshair' : (ホバー建物 ? 'pointer' : 'grab'), background: '#1e293b' }}
        onMouseDown={onDown} onMouseMove={onMove} onMouseUp={onUp} onMouseLeave={onUp} onWheel={_ホイール直付け ? undefined : onWheel}
        onAuxClick={(e) => { if (e.button === 1) e.preventDefault(); }}
        onContextMenu={(e) => {
          // 右クリックで閉じる（3点以上・Cesium の建屋追加と同じ）。点をつないでいる間はブラウザのメニューを出さない
          if (!pickMode) return;
          e.preventDefault();
          if (_直角機能 && pts.length >= 3) 多角形を確定(pts);
        }}>
        {/* 📷で寄せている途中だけ、整数の段のタイルを拡大縮小して途中の倍率を描く（飛倍＝1 のときは何もしない） */}
        <div data-gsi-scale={飛倍 !== 1 ? 飛倍.toFixed(3) : undefined} style={{ position: 'absolute', inset: 0, pointerEvents: 'none',
          transform: 飛倍 !== 1 ? 'scale(' + 飛倍 + ')' : undefined, transformOrigin: 半W + 'px ' + 半H + 'px' }}>
        {/* タイルは北が上の並びのまま、入れ物ごと回す（真ん中を中心に） */}
        <div data-gsi-tiles="1" style={{ position: 'absolute', inset: 0, pointerEvents: 'none',
          transform: 回転 ? 'rotate(' + 回転 + 'deg)' : undefined, transformOrigin: 半W + 'px ' + 半H + 'px' }}>
          {/* 【タイルの継ぎ目・2026-11-28 ユーザー報告「何この糸みたいなグリッド」】回すとタイルの縁がなめらかにぼかされ、
              隣どうしの縁が両方とも半透明になって下の地色が細い線で透けていた。各タイルを右と下へ 1px はみ出させて
              隣と重ねる（どの縁でもどちらかのタイルは不透明なので地色が透けない。1/256 の伸びは見た目に出ない）。
              旗 __GSI_TILE_OVERLAP=false で従来（陽性対照）。 */}
          {タイルら.map(t => (
            <img key={t.key} src={t.url} alt="" draggable={false} data-gsi-tile="1"
              style={{ position: 'absolute', left: t.left, top: t.top, width: GSI_TILE_SIZE + タイルの重ね, height: GSI_TILE_SIZE + タイルの重ね, userSelect: 'none', pointerEvents: 'none' }} />
          ))}
        </div>

        {_建物を描ける && <canvas ref={建物canvasRef} data-gsi-buildings="1"
          style={{ position: 'absolute', left: -絵の余白 + (_絵のずれ ? _絵のずれ.x : 0), top: -絵の余白 + (_絵のずれ ? _絵のずれ.y : 0),
            width: size.w + 2 * 絵の余白, height: size.h + 2 * 絵の余白, pointerEvents: 'none' }} />}

        <svg style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', pointerEvents: 'none' }}>
          {図面の枠 && (
            <polygon data-gsi="sheet" points={図面の枠.map(p => p.x + ',' + p.y).join(' ')}
              fill="rgba(56,189,248,0.10)" stroke="#38bdf8" strokeWidth={2} strokeDasharray="6 4" />
          )}
          {枠 && (
            <polygon data-gsi="field" points={枠.map(p => p.x + ',' + p.y).join(' ')}
              fill="rgba(250,204,21,0.08)" stroke="#facc15" strokeWidth={2} />
          )}
          {四角 && (() => {
            const a = 画面へ(四角.a.lat, 四角.a.lng), b = 画面へ(四角.b.lat, 四角.b.lng);
            return <rect data-gsi="pick" x={Math.min(a.x, b.x)} y={Math.min(a.y, b.y)}
              width={Math.abs(a.x - b.x)} height={Math.abs(a.y - b.y)}
              fill="rgba(249,115,22,0.15)" stroke="#f97316" strokeWidth={2} />;
          })()}
          {pts.length > 0 && (() => {
            // 見た目はこの窓のまま（オレンジの線・緑の印・白い始点）。置く位置は _置く先 1つで決める（押したときと同じ）
            const S = pts.map(p => 画面へ(p.lat, p.lng));
            const last = S[S.length - 1];
            const h0 = hover ? 画面へ(hover.lat, hover.lng) : null;
            const 先 = h0 ? _置く先(h0.x, h0.y, alt, shift) : null;
            const h = 先 ? 先.target : null;
            const 閉じる = !!(先 && 先.種 === 'start');
            const 寄せた = !!(先 && (先.種 === '90' || 先.種 === 'axis'));
            // 線を緑にするのは直角に吸い付いたときだけ。Shift の垂直・水平は線の色を変えない（2026-11-28 ユーザー指摘
            //   「Shiftで水平垂直の時に緑の線になる必要はない」）。直角の印は Shift でも出す。旗 __GSI_AXIS_ORANGE=false で従来（緑）
            const 緑線 = !!(先 && (先.種 === '90' || (先.種 === 'axis' && window.__GSI_AXIS_ORANGE === false)));
            const 線 = S.concat(h ? [h] : []);
            const L字 = (角, 元, 先2) => { const el = Math.hypot(角.x - 元.x, 角.y - 元.y);
              return el > 1e-9 ? perpMark2D(角, 元, 先2, _直角機能 ? el * 印の割合 : 10) : null; };
            const 印ら = [];
            if (寄せた && h && 先.snap90 && S.length >= 2) 印ら.push(L字(last, S[S.length - 2], h));
            if (寄せた && h && 先.snapClose90 && S.length >= 2) 印ら.push(L字(h, last, S[0]));
            return (<g data-gsi="pick-poly" data-gsi-snap={先 ? 先.種 : ''}>
              {pts.length >= 3 && <polygon points={S.map(q => q.x + ',' + q.y).join(' ')} fill="rgba(249,115,22,0.12)" stroke="none" />}
              <polyline data-gsi="pick-line" points={線.map(q => q.x + ',' + q.y).join(' ')} fill="none" stroke={緑線 ? '#22c55e' : '#f97316'} strokeWidth={2} />
              {/* 始点へ戻る辺（直角なら緑） */}
              {h && !閉じる && pts.length >= 2 && <line data-gsi="pick-close" x1={h.x} y1={h.y} x2={S[0].x} y2={S[0].y}
                stroke={緑線 && 先.snapClose90 ? '#22c55e' : '#f97316'} strokeWidth={1} strokeDasharray="4 3" opacity={0.8} />}
              {印ら.filter(Boolean).map((m, i) => <polyline key={'p' + i} data-gsi="perp-mark" points={m.map(q => q.x + ',' + q.y).join(' ')}
                fill="none" stroke="#22c55e" strokeWidth={2} />)}
              {S.map((q, i) => <circle key={i} cx={q.x} cy={q.y} r={i === 0 ? (閉じる ? 8 : 6) : 4}
                data-gsi={i === 0 && 閉じる ? 'pick-start-snap' : undefined}
                fill={i === 0 ? (閉じる ? '#22c55e' : '#fff') : '#f97316'} stroke={i === 0 ? '#f97316' : '#fff'} strokeWidth={i === 0 ? 2.5 : 1.5} />)}
            </g>);
          })()}
          {寄せ印 && (() => {
            const c = 画面へ(寄せ印.lat, 寄せ印.lng);
            const 角 = 寄せ印.corners ? 寄せ印.corners.map(q => 画面へ(q.lat, q.lng)) : null;
            return (<g data-gsi="focus-mark" key={'fm' + 寄せ印.seq}>
              {/* 【建物の外形の点線の枠は出さない・2026-12-06 ユーザー指示「国土地理院のオレンジの点線いらない」】
                  寄せた所の丸（下）は残す。旗 window.__GSI_FOCUS_BOX = true で従来（点線の枠を出す） */}
              {角 && typeof window !== 'undefined' && window.__GSI_FOCUS_BOX === true && <polygon data-gsi="focus-box" points={角.map(q => q.x + ',' + q.y).join(' ')}
                fill="rgba(239,68,68,0.10)" stroke="#ef4444" strokeWidth={2.5} strokeDasharray="7 4" />}
              <circle cx={c.x} cy={c.y} r={9} fill="none" stroke="#ef4444" strokeWidth={2.5}>
                <animate attributeName="r" from="9" to="34" dur="1.1s" repeatCount="3" />
                <animate attributeName="opacity" from="0.9" to="0" dur="1.1s" repeatCount="3" fill="freeze" />
              </circle>
              <circle cx={c.x} cy={c.y} r={6} fill="#ef4444" stroke="#fff" strokeWidth={2} />
            </g>);
          })()}
        </svg>
        {/* 建物の名前は寄せ先の印より上に描く（印に文字が隠れないように） */}
        {名前ら && 名前ら.字.length > 0 && (
          <svg data-gsi-bld-names="1" style={{ position: 'absolute', left: _名前の中心.ずれ ? _名前の中心.ずれ.x : 0, top: _名前の中心.ずれ ? _名前の中心.ずれ.y : 0, width: size.w, height: size.h, pointerEvents: 'none', overflow: 'visible' }}>
            {名前ら.字.map(t => (
              <text key={t.id} data-gsi-bld-name={t.出入り === 'out' ? undefined : t.id} data-name-fade={t.出入り || undefined} x={t.x} y={t.y + t.lm.fs * 0.35} fontSize={t.lm.fs} textAnchor="middle"
                fill={PDC_LABEL.TEXT} fontWeight={PDC_LABEL.WEIGHT} stroke={PDC_LABEL.HALO} strokeWidth={t.lm.strokeW} paintOrder="stroke"
                style={Object.assign({ userSelect: 'none' }, (typeof pdcNameFadeStyle === 'function' && pdcNameFadeStyle(t.出入り)) || {})}>{t.label}</text>
            ))}
          </svg>
        )}
        </div>

        {/* 方位: 針は北を指す。押すと北を上に戻す（中ボタン／Ctrl＋左ボタンのドラッグで回す・Shift で 15° 刻み） */}
        {!(typeof window !== 'undefined' && window.__GSI_ROTATE === false) && (
          <div data-gsi-compass="1" title={'地図の向き ' + Math.round(回転) + '°（押すと北が上に戻る／中ボタンか Ctrl＋左ボタンのドラッグで回す・Shift で 15° 刻み）'}
            onMouseDown={(e) => e.stopPropagation()}
            onClick={(e) => { e.stopPropagation(); setView(v => ({ ...v, rot: 0 })); }}
            style={{ position: 'absolute', right: 6, top: 6, width: 34, height: 34, borderRadius: 17, cursor: 'pointer',
              background: 'rgba(15,23,42,0.8)', border: '1px solid rgba(148,163,184,0.6)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            <svg width="26" height="26" viewBox="-13 -13 26 26" style={{ transform: 'rotate(' + 回転 + 'deg)' }}>
              <polygon points="0,-11 4,0 -4,0" fill="#ef4444" />
              <polygon points="0,11 4,0 -4,0" fill="#e2e8f0" />
            </svg>
            {回転 !== 0 && <span style={{ position: 'absolute', top: 36, right: 0, fontSize: 10, background: 'rgba(15,23,42,0.8)', padding: '0 4px', borderRadius: 3, whiteSpace: 'nowrap' }}>{Math.round(回転)}°</span>}
          </div>
        )}

        {/* 選んだ建物の「×」「📷」（ほかの窓の建屋選択バッジと同じ働き。この窓で選んだときだけ・寄せている途中は出さない） */}
        {showBldBadges && selectedBldId && 飛倍 === 1 && _選べる && (() => {
          const 形 = 建物の形.filter(f => f.id === selectedBldId);
          if (!形.length) return null;
          const k = Math.pow(2, z) * GSI_TILE_SIZE;
          let sxs = 0, sys = 0, n = 0, 上 = Infinity;
          for (const f of 形) for (let i = 0; i < f.xy.length; i += 2) {
            const q = _回す(f.xy[i] * k - cx * GSI_TILE_SIZE + 半W, f.xy[i + 1] * k - cy * GSI_TILE_SIZE + 半H);
            sxs += q.x; sys += q.y; n++; if (q.y < 上) 上 = q.y;
          }
          const bx = sxs / n, by = Math.max(14, Math.min(上 - 6, size.h - 14));
          const 丸 = (bg) => ({ width: 22, height: 22, borderRadius: '50%', background: bg, color: '#fff', fontWeight: 700, fontSize: 13,
            display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer', userSelect: 'none', boxShadow: '0 1px 4px rgba(0,0,0,0.5)' });
          return (
            <div data-gsi-bld-badges={selectedBldId} style={{ position: 'absolute', left: bx - 25, top: by - 22, display: 'flex', gap: 6, zIndex: 3 }}
              onMouseDown={(e) => e.stopPropagation()} onMouseUp={(e) => e.stopPropagation()}>
              <div data-gsi-bld-badge="del" title="この建物を消す" style={丸('rgba(239,68,68,0.85)')}
                onMouseDown={(e) => { e.stopPropagation(); e.preventDefault(); if (typeof onDeleteBld === 'function') onDeleteBld(selectedBldId); }}>×</div>
              <div data-gsi-bld-badge="cam" title="すべての窓でこの建物へ寄る" style={丸('rgba(15,23,42,0.82)')}
                onMouseDown={(e) => { e.stopPropagation(); e.preventDefault(); if (typeof onFocusBld === 'function') onFocusBld(selectedBldId); }}>📷</div>
            </div>);
        })()}

        {/* ズームと地図の真ん中（2026-12-03 道具の帯から地図の左下へ移した） */}
        {_新道具 && (
          <div data-gsi-zoom-info="1" style={{ position: 'absolute', left: 4, bottom: 3, fontSize: 10, color: '#cbd5e1', background: 'rgba(15,23,42,0.75)', padding: '1px 6px', borderRadius: 3,
            fontVariantNumeric: 'tabular-nums', pointerEvents: 'none' }}>
            ズーム {z}／{view.lat.toFixed(5)}, {view.lng.toFixed(5)}
          </div>
        )}
        {/* 出典（地理院タイルの利用条件） */}
        <div style={{ position: 'absolute', right: 4, bottom: 3, fontSize: 10, background: 'rgba(15,23,42,0.75)', padding: '1px 5px', borderRadius: 3 }}>
          出典：<a href={GSI_ATTR_URL} target="_blank" rel="noreferrer" style={{ color: '#93c5fd' }}>{GSI_ATTR_TEXT}</a>
        </div>
      </div>

      {/* 取り込み対象が上限より多いときの確認（2026-11-28） */}
      {取り込み確認 && (
        <div data-gsi-import-ask="1" style={{ fontSize: 12, padding: '6px 8px', background: '#422006', borderTop: '1px solid #f59e0b', lineHeight: '17px' }}>
          <div>読み込み対象が上限（1つの種類あたり {取り込み確認.上限.toLocaleString()} 件）より多くあります：
            {取り込み確認.超え.map(x => x.名 + ' ' + x.数.toLocaleString() + ' 件').join('・')}（合計 {取り込み確認.合計.toLocaleString()} 件）。
            すべて読み込むと3次元図が重くなることがあります。</div>
          {/* 【記憶の量の目安・2026-12-12 ユーザー指示「パソコンによっては止まるってこと？制限をかけるかなにか改善するようにしろ」】
              実測（大分市・本物のデータ）: 建物 9万7千件で PC の記憶 約1.3GB＋画面（GPU）の記憶 約1.3GB＝1件あたり約26KB（地面は別）。
              1.5GB を超えると、記憶の少ない PC（8GB 以下・内蔵 GPU）では止まることがある */}
          {(() => { const MB = Math.round(取り込み確認.合計 * 26 / 1024), 上MB = Math.round((取り込み確認.合計 - 取り込み確認.超え.reduce((a, x) => a + Math.max(0, x.数 - 取り込み確認.上限), 0)) * 26 / 1024);
            return <div data-gsi-import-mem="1" style={{ marginTop: 3, color: MB > 1500 ? '#fca5a5' : '#fde68a' }}>
              記憶の量の目安: すべて読み込むと 約{MB.toLocaleString()}MB・上限までなら 約{上MB.toLocaleString()}MB（PC と画面の記憶の合計・地面は別）。
              {MB > 1500 ? '記憶の少ない PC（8GB 以下・内蔵の画面）では止まることがあります。' : ''}</div>; })()}
          <div style={{ display: 'flex', gap: 6, marginTop: 5, flexWrap: 'wrap' }}>
            <button data-gsi-import-ask-btn="all" style={ボタン('rgba(234,88,12,0.95)')} onClick={() => 確認に答える('すべて')}>すべて読み込む（{取り込み確認.合計.toLocaleString()} 件）</button>
            <button data-gsi-import-ask-btn="max" style={ボタン('rgba(59,130,246,0.9)')} onClick={() => 確認に答える('上限まで')}>上限まで読み込む</button>
            <button data-gsi-import-ask-btn="cancel" style={ボタン('rgba(100,116,139,0.9)')} onClick={() => 確認に答える('やめる')}>やめる</button>
          </div>
        </div>
      )}
      {/* 知らせ */}
      {(() => {
        const 既定 = pickMode ? 範囲の案内 : '水色の点線＝いまの図面の範囲／黄色＝フィールド／中ボタン（または Ctrl＋左ボタン）のドラッグで地図を回す';
        const たたむ = !(typeof window !== 'undefined' && window.__GSI_MSG_FOLD === false);
        const 長い = !busy && !!msg && msg.length > 70;
        if (!たたむ || !長い) return (
          <div data-gsi-msg="1" style={{ fontSize: 11, padding: '3px 6px', background: '#1e293b', minHeight: 18, lineHeight: '14px' }}>
            {busy ? busy : (msg || 既定)}
          </div>);
        // たたんだときは1行に収めて、はみ出す分は「…」（知らせの頭＝取り込んだ件数がそのまま要約になる）。
        //   文字は全部持ったまま見た目だけ1行にする（カーソルを当てると全文・読み上げや検査も全文を読める）
        const 小ボタン = { background: 'rgba(148,163,184,0.25)', color: '#e2e8f0', border: '1px solid rgba(148,163,184,0.5)', borderRadius: 3,
          padding: '0 6px', fontSize: 11, cursor: 'pointer', lineHeight: '15px', flexShrink: 0 };
        return (
          <div data-gsi-msg="1" data-gsi-msg-open={msgOpen ? '1' : '0'} style={{ fontSize: 11, padding: '3px 6px', background: '#1e293b', minHeight: 18, lineHeight: '14px',
            display: 'flex', gap: 6, alignItems: msgOpen ? 'flex-start' : 'center' }}>
            <div data-gsi-msg-text="1" title={msgOpen ? undefined : msg} style={msgOpen ? { flex: 1, maxHeight: 112, overflowY: 'auto', minWidth: 0 }
              : { flex: 1, minWidth: 0, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{msg}</div>
            <button data-gsi-msg-more="1" style={小ボタン} onClick={() => setMsgOpen(o => !o)}>{msgOpen ? 'たたむ' : '詳しく'}</button>
            <button data-gsi-msg-close="1" title="この知らせを消す" style={小ボタン} onClick={() => setMsg('')}>×</button>
          </div>);
      })()}
    </div>
  );
}
