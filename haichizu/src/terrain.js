// ===== 地形関数 =====
// 陰影の光の向き（正規化済み。北西の斜め上から。図面の y は南向きなので ly は負＝北側）
// 【陰影の基準勾配・2026-11-23】この勾配（高さ÷水平距離）で明暗が振り切れる。
// 0.25 ＝ 1マスで 25% 上がる斜面が真っ黒／真っ白。大分の 1.5m 盛土（2.9m 格子で勾配0.52）は
// 片側 0.86・反対側 0（飽和）になり、平地のざらつき（2cm＝勾配0.007）は 0.5 のまま＝見分けられる。
// globalThis.__TERRAIN_SHADE_SLOPE で変えられる（調べるとき用。歯車には出さない）。
const SHADE_REF_SLOPE = 0.25;
const LIGHT = (() => { const v = [-0.45, -0.6, 0.66]; const l = Math.hypot(v[0], v[1], v[2]); return [v[0] / l, v[1] / l, v[2] / l]; })();
function parseTerrainJSON(data) {
  const { bounds, step, cols, rows, elevations, minElevation, maxElevation } = data;
  const baseElev = minElevation;
  const elevRange = maxElevation - minElevation || 1;
  return { bounds, step, cols, rows, elevations, baseElev, elevRange, minElevation, maxElevation };
}

// 【高さの単位・2026-11-22 advisor監査】terrain の elevations は**メートル**。
// 3次元図の proj が受けるのは**グリッドpx**なので、呼び手が mToPx（1m が何px か＝建屋と同じ
// _bldZPx(1)）を渡す。従来は zScale=exaggeration のままで、1px=0.1m の図面では実寸の 1/10 に
// なっていた（建屋で 2026-09-22 に直したのと同じ型）。葉モジュールなので window は読まない。
// maxDiv = 表示の分割数の上限。既定 80 は従来互換。
// 【2026-11-23 ユーザー報告「1mメッシュでも粗い」】ここが 80 固定だったので、
//   歯車の「細かさ」を 161 にしても表示は 80×80（約7m間隔）に間引かれていた＝設定が効いていなかった。
function terrainToMesh(terrain, worldW, worldH, exaggeration = 1, mToPx = 1, maxDiv = 80) {
  const { cols, rows, elevations, baseElev, elevRange } = terrain;
  const cellW = worldW / (cols - 1);
  const cellH = worldH / (rows - 1);
  // 標高差(m) × 強調倍率 × (1m あたりのグリッドpx)
  const zScale = exaggeration * (Number.isFinite(mToPx) && mToPx > 0 ? mToPx : 1);
  // グリッド1px の実寸（m）。陰影の傾きをメートルどうしの比で出すのに使う
  const mPerPx = (Number.isFinite(mToPx) && mToPx > 0) ? (1 / mToPx) : 1;
  const quads = [];
  // 【格子点（頂点）の明るさ・2026-11-24】面ごとでなく**点ごと**に傾きを出す。
   //   隣の面と同じ点を見るので明るさが連続＝GPU が補間して**モザイクが消える**。
   //   差分は**表示の格子（±STEP）**で取る（±1 だと描かれた形と陰影が食い違う）。外周は片側差分。
   //   旗 globalThis.__TERRAIN_VTX_SHADE = false で面ごとだけ（＝従来）。
  const _頂点陰 = !(typeof globalThis !== 'undefined' && globalThis.__TERRAIN_VTX_SHADE === false);
  const _点の明るさ = (r, c, STEP) => {
    const rm = Math.max(0, r - STEP), rp = Math.min(rows - 1, r + STEP);
    const cm = Math.max(0, c - STEP), cp = Math.min(cols - 1, c + STEP);
    const 幅m = cellW * (cp - cm) * mPerPx, 高m = cellH * (rp - rm) * mPerPx;
    const dzdx = 幅m > 0 ? (elevations[r][cp] - elevations[r][cm]) * exaggeration / 幅m : 0;
    const dzdy = 高m > 0 ? (elevations[rp][c] - elevations[rm][c]) * exaggeration / 高m : 0;
    const nx = -dzdx, ny = -dzdy;
    const nl = Math.sqrt(nx * nx + ny * ny + 1) || 1;
    return Math.max(0, (nx * LIGHT[0] + ny * LIGHT[1] + LIGHT[2]) / nl);
  };
  const _div = Math.max(4, Math.min(1024, Math.round(maxDiv) || 80));
  const STEP = Math.max(1, Math.round((Math.max(cols, rows) - 1) / Math.max(1, _div - 1))); // 区間数で割る（floor(401/81)=4 だと100分割になってずれる）
  for (let r = 0; r < rows - STEP; r += STEP) {
    for (let c = 0; c < cols - STEP; c += STEP) {
      const r2 = Math.min(r + STEP, rows - 1);
      const c2 = Math.min(c + STEP, cols - 1);
      const e00 = elevations[r][c] - baseElev;
      const e10 = elevations[r][c2] - baseElev;
      const e01 = elevations[r2][c] - baseElev;
      const e11 = elevations[r2][c2] - baseElev;
      const avgE = (e00 + e10 + e01 + e11) / 4;
      // 基準（陸地の最低標高）より低い所（海）は負になるので 0〜1 に収める
      const t = Math.max(0, Math.min(1, avgE / (elevRange || 1)));
      // 【陰影・2026-11-23 ユーザー報告「3Dで見ると丘なのに3次元図は平坦に見える」】
      // 実寸（1km四方に高低差100m＝約10%）だと、色だけでは起伏が読めない。
      // 面の傾きから明るさを出して色に掛ける＝国土地理院の3次元地図と同じ見え方にする。
      // 傾きはメートルどうしの比で出す（cellW はグリッドpx なので実寸へ直す）。
      const 面幅m = cellW * (c2 - c) * mPerPx, 面高m = cellH * (r2 - r) * mPerPx;
      // 【強調は陰影にも効かせる・2026-11-23 ユーザー報告「強調を10にしてもだめ」】
      // 以前は z（高さ）にだけ強調を掛け、陰影の傾きは実寸のままだった。
      // 実寸の 2m の盛土は 7m 間隔の格子で明暗差が 6% しかなく、段に丸めると消えていた。
      const dzdx = 面幅m > 0 ? (((e10 + e11) - (e00 + e01)) / 2) * exaggeration / 面幅m : 0;
      const dzdy = 面高m > 0 ? (((e01 + e11) - (e00 + e10)) / 2) * exaggeration / 面高m : 0;
      const nx = -dzdx, ny = -dzdy, nz = 1;
      const nl = Math.sqrt(nx * nx + ny * ny + 1) || 1;
      // 光は北西の斜め上から（図面の y は南向きなので ly は負＝北から）
      const 明るさ = Math.max(0, (nx * LIGHT[0] + ny * LIGHT[1] + nz * LIGHT[2]) / nl);
      quads.push({
        x0: c * cellW, y0: r * cellH, z0: e00 * zScale,
        x1: c2 * cellW, y1: r * cellH, z1: e10 * zScale,
        x2: c2 * cellW, y2: r2 * cellH, z2: e11 * zScale,
        x3: c * cellW, y3: r2 * cellH, z3: e01 * zScale,
        t, 明るさ,
        // 4隅の明るさ（p0=(r,c) p1=(r,c2) p2=(r2,c2) p3=(r2,c)）。正規化は下で面と同じ式を通す
        明0: _頂点陰 ? _点の明るさ(r, c, STEP) : 明るさ,
        明1: _頂点陰 ? _点の明るさ(r, c2, STEP) : 明るさ,
        明2: _頂点陰 ? _点の明るさ(r2, c2, STEP) : 明るさ,
        明3: _頂点陰 ? _点の明るさ(r2, c, STEP) : 明るさ,
      });
    }
  }
  // 【明るさの正規化・2026-11-23】平らな土地だと明るさが 0.66〜0.76 のように狭い範囲に固まり、
  //   段に丸めると全部同じ色になって「のっぺり」する。その地形の中の最小〜最大を 0〜1 に引き伸ばす。
  //   起伏が全く無ければ 0.5（真ん中の明るさ）。
  // 【5%〜95% で引き伸ばす・2026-11-23】最小〜最大だと、1か所の急な崖が外れ値になって
  //   他の面が全部まん中に潰れる（白い配色で「ほとんど真っ白」になっていた原因）。
  //   両端を切って引き伸ばし、はみ出した分は 0/1 で止める。
  const 明ら = quads.map(q => q.明るさ).sort((a, b) => a - b);
  const 明小 = 明ら.length ? 明ら[Math.floor(明ら.length * 0.05)] : 0;
  const 明大 = 明ら.length ? 明ら[Math.floor(明ら.length * 0.95)] : 1;
  const 明幅 = 明大 - 明小;
  // 【明るさは絶対基準にする・2026-11-23 ユーザー報告「1.5mの盛土がほぼ平ら」／監査で発生源と判定】
  //   上の相対正規化（その地形の 5%〜95% を 0〜1 に引き伸ばす）が発生源だった。
  //   敷地の大半が平らだと、幅を決めるのは**平地の数cmのざらつき**なので、それが画面いっぱいに
  //   引き伸ばされ、**2cm の凹凸と 1.5m の盛土が同じ濃さ**で出ていた。
  //   実測（大分・576m×403m）: 生の明るさの幅は 0.064（6%）しかなく、それを 100% に増幅していた。
  //   ＝以前のご裁定「山の高さを基準にしているから 50cm・120cm の差が見えない」と同じ型の違反。
  //   【直し方】平らな面を必ず 0.5（＝地色そのまま）にし、基準勾配で 0/1 に達する。範囲外は止める。
  //   地形によらず「同じ傾き＝同じ濃さ」になるので、盛土はどの図でも同じ濃さで出る
  //   （国土地理院の3次元地図可視化サイトの「陰影」と同じ考え方）。
  //   あわせて、上の 傾き×強調 がここで初めて意味を持つ（相対正規化では引き伸ばし直されて消えていた）。
  const 絶対 = !(typeof globalThis !== 'undefined' && globalThis.__TERRAIN_SHADE_ABS === false);
  if (絶対) {
    const 平 = LIGHT[2];   // 平らな面（傾き0）の明るさ＝光の真上成分
    const 基準勾配 = (typeof globalThis !== 'undefined' && Number.isFinite(globalThis.__TERRAIN_SHADE_SLOPE))
      ? Math.max(0.01, globalThis.__TERRAIN_SHADE_SLOPE) : SHADE_REF_SLOPE;
    // 傾き s の面は、光と正対する向きで明るさが平地から最大 s×√(Lx²+Ly²) ずれる（緩い傾きの一次近似）
    const 幅 = Math.max(1e-6, 基準勾配 * Math.hypot(LIGHT[0], LIGHT[1]));
    // 【面と4隅を同じ式で】別の式にすると、旗の ON/OFF で濃さが変わる（Codex監査の条件）
    const _正 = (v) => Math.max(0, Math.min(1, 0.5 + (v - 平) / (2 * 幅)));
    for (const q of quads) {
      q.明るさ = _正(q.明るさ);
      q.明0 = _正(q.明0); q.明1 = _正(q.明1); q.明2 = _正(q.明2); q.明3 = _正(q.明3);
    }
  } else {
    const _正2 = (v) => (明幅 > 1e-6) ? Math.max(0, Math.min(1, (v - 明小) / 明幅)) : 0.5;
    for (const q of quads) {
      q.明0 = _正2(q.明0); q.明1 = _正2(q.明1); q.明2 = _正2(q.明2); q.明3 = _正2(q.明3);
      q.明るさ = (明幅 > 1e-6) ? Math.max(0, Math.min(1, (q.明るさ - 明小) / 明幅)) : 0.5;
    }
  }
  return { quads, zScale, 明の範囲: [明小, 明大] };
}

// ── 地形の配色（2026-11-23 ユーザー要望「緑赤以外の表示方法も設定で選べるように」）──
// 【表1つ】増やすときはここに1行。歯車の選択肢もここから作る。
//   単色: true のものは標高で色を変えない＝**陰影だけで形を見る**（国土地理院の3次元地図に近い）。
const TERRAIN_PALETTES = [
  { id: 0, label: '段彩（緑→茶）', fn: (t) => terrainColor(t) },
  { id: 1, label: '白（陰影だけ・3次元感が出る）', 単色: true, fn: () => 'rgb(232,232,228)' },
  { id: 2, label: '土色（陰影だけ）', 単色: true, fn: () => 'rgb(198,178,150)' },
  { id: 3, label: '段彩（青→緑→茶→白）', fn: (t) => terrainColorAlt(t) },
  // 濃淡の幅は控えめに（真っ黒〜真っ白だと陰影が潰れて凹凸が読みにくい・2026-11-23）
  { id: 4, label: 'グレー（濃淡だけ）', fn: (t) => { const v = Math.round(222 - 72 * Math.max(0, Math.min(1, t))); return 'rgb(' + v + ',' + v + ',' + v + ')'; } },
  { id: 5, label: '地面色（単色・陰影なしでも平ら）', 単色: true, fn: () => 'rgb(214,208,196)' },
];
// ══ 任意の点の地面の高さ・2026-11-24 ══
// 【なぜ要るか】道路を「地面に塗る面」にするのに、折れ線の各点の高さが要る。
// 【表示と同じ格子で引く】面は maxDiv で間引かれている（terrainToMesh の STEP）。
//   元の細かい標高で引くと、**描かれた地面から道路がずれる**（Codex監査の必須条件）。
//   だから同じ STEP の升目の四隅から双線形で補間する＝面の四隅と必ず一致する。
// 戻り: グリッドpx（z の単位。terrainToMesh の zScale と同じ扱い）。terrain が無ければ 0
function terrainStep(terrain, maxDiv) {
  // 上限は 8192（止まっているときの細かい地形＝範囲によらず5mで描くとき、1辺が 1,024 を超える・2026-11-30）
  const _div = Math.max(4, Math.min(8192, Math.round(maxDiv) || 80));
  return Math.max(1, Math.round((Math.max(terrain.cols, terrain.rows) - 1) / Math.max(1, _div - 1)));
}
function terrainZAt(terrain, worldW, worldH, x, y, exaggeration = 1, mToPx = 1, maxDiv = 80) {
  if (!terrain || !terrain.elevations || !terrain.cols || !terrain.rows) return 0;
  const { cols, rows, elevations, baseElev } = terrain;
  const STEP = terrainStep(terrain, maxDiv);
  const cellW = worldW / (cols - 1), cellH = worldH / (rows - 1);
  const c = Math.max(0, Math.min(cols - 1, x / (cellW || 1)));
  const r = Math.max(0, Math.min(rows - 1, y / (cellH || 1)));
  const c0 = Math.min(cols - 1, Math.floor(c / STEP) * STEP);
  const r0 = Math.min(rows - 1, Math.floor(r / STEP) * STEP);
  const c1 = Math.min(cols - 1, c0 + STEP), r1 = Math.min(rows - 1, r0 + STEP);
  const fx = (c1 > c0) ? (c - c0) / (c1 - c0) : 0;
  const fy = (r1 > r0) ? (r - r0) / (r1 - r0) : 0;
  const e = (rr, cc) => (elevations[rr] && Number.isFinite(elevations[rr][cc]))
    ? (elevations[rr][cc] - baseElev) : 0;
  const z = e(r0, c0) * (1 - fx) * (1 - fy) + e(r0, c1) * fx * (1 - fy)
          + e(r1, c0) * (1 - fx) * fy + e(r1, c1) * fx * fy;
  return z * exaggeration * ((Number.isFinite(mToPx) && mToPx > 0) ? mToPx : 1);
}
// 折れ線を「地面の格子の間隔」で刻む（頂点だけ地面に乗せると長い直線の途中が浮く／埋もれる）
// 戻り: 刻んだ点列（入力と同じ形）。terrain が無ければそのまま返す
function terrainResample(pts, terrain, worldW, worldH, maxDiv = 80) {
  if (!pts || pts.length < 2) return pts || [];
  if (!terrain || !terrain.cols || !terrain.rows) return pts;
  const STEP = terrainStep(terrain, maxDiv);
  const 刻 = Math.max(1e-6, Math.min(worldW / (terrain.cols - 1) * STEP,
                                     worldH / (terrain.rows - 1) * STEP));
  const 出 = [pts[0]];
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i];
    const L = Math.hypot(b.x - a.x, b.y - a.y);
    const n = Math.min(400, Math.max(1, Math.ceil(L / 刻)));
    for (let k = 1; k <= n; k++) 出.push({ x: a.x + (b.x - a.x) * k / n, y: a.y + (b.y - a.y) * k / n });
  }
  return 出;
}
// 【起伏に乗せた輪（道路の塗りなど）を、形を保ったまま間引く・2026-11-28】
//   辺を地面の格子の間隔で刻んで高さを引くと、網目を細かくした分だけ点が増える（毎コマ描く点が増えて重い）。
//   平らな所では刻んだ点の高さが一直線に並ぶので要らない。辺ごとに「端どうしを結んだ直線から高さが tol を超えて外れる点」
//   だけを残す（高さだけの Douglas-Peucker。横の形は辺の上なので変わらない）。刻み方は terrainResample と同じ。
//   pts: 閉じた輪（最後に始点を繰り返さない）、zAt(x, y) → 高さ、tol: 高さの許容（zAt と同じ単位）
//   戻り: [{x, y, z}]（閉じた輪・始点を繰り返さない）
function terrainDrapeRing(pts, terrain, worldW, worldH, maxDiv, zAt, tol) {
  if (!pts || pts.length < 3) return [];
  const n = pts.length;
  let 刻 = Infinity;
  if (terrain && terrain.cols && terrain.rows) {
    const STEP = terrainStep(terrain, maxDiv);
    刻 = Math.max(1e-6, Math.min(worldW / (terrain.cols - 1) * STEP, worldH / (terrain.rows - 1) * STEP));
  }
  const 出 = [];
  for (let i = 0; i < n; i++) {
    const a = pts[i], b = pts[(i + 1) % n];
    const L = Math.hypot(b.x - a.x, b.y - a.y);
    const m = Number.isFinite(刻) ? Math.min(400, Math.max(1, Math.ceil(L / 刻))) : 1;
    const S = [];
    for (let k = 0; k <= m; k++) { const x = a.x + (b.x - a.x) * k / m, y = a.y + (b.y - a.y) * k / m; S.push({ x, y, z: zAt(x, y) }); }
    const 残す = new Uint8Array(m + 1); 残す[0] = 1; 残す[m] = 1;
    const 割る = (i0, i1) => {
      if (i1 - i0 < 2) return;
      let 最 = -1, 最大 = tol;
      for (let k = i0 + 1; k < i1; k++) {
        const t = (k - i0) / (i1 - i0), zl = S[i0].z + (S[i1].z - S[i0].z) * t, d = Math.abs(S[k].z - zl);
        if (d > 最大) { 最大 = d; 最 = k; }
      }
      if (最 >= 0) { 残す[最] = 1; 割る(i0, 最); 割る(最, i1); }
    };
    割る(0, m);
    for (let k = 0; k < m; k++) if (残す[k]) 出.push(S[k]);   // 終わりの点は次の辺の始めとして入る
  }
  return 出;
}
function terrainPalette(id) {
  const n = Number(id);
  return TERRAIN_PALETTES.find(p => p.id === n) || TERRAIN_PALETTES[0];
}
// 地図でよく使う標高の段彩（低い＝青緑／中＝緑→黄／高い＝茶→白）
function terrainColorAlt(t) {
  const x = Math.max(0, Math.min(1, t));
  const 点 = [
    [0.00, [120, 170, 190]], [0.15, [110, 165, 120]], [0.40, [190, 200, 120]],
    [0.65, [190, 150, 95]], [0.85, [160, 120, 95]], [1.00, [240, 240, 240]],
  ];
  for (let i = 1; i < 点.length; i++) {
    if (x <= 点[i][0]) {
      const a = 点[i - 1], b = 点[i];
      const u = (x - a[0]) / ((b[0] - a[0]) || 1);
      const v = (j) => Math.round(a[1][j] + (b[1][j] - a[1][j]) * u);
      return 'rgb(' + v(0) + ',' + v(1) + ',' + v(2) + ')';
    }
  }
  return 'rgb(240,240,240)';
}

// ── 等高線（2026-11-23 ユーザー要望）──
// 【なぜ要るか】「50cm・120cm の段差をこだわりたい」。色や陰影は相対的なので絶対値が読めないが、
//   等高線なら「この線とこの線の間が 50cm」と**数で**分かる。
// 各セルの4辺で等高線の高さをまたぐ所を補間して線分にする（マーチングスクエアの簡易版）。
// 返すのは図面座標の線分 [{x,y,z},{x,y,z}]。z は terrainToMesh と同じ尺度。
function terrainContourSegs(terrain, worldW, worldH, interval, exaggeration = 1, mToPx = 1, maxDiv = 80) {
  const { cols, rows, elevations, baseElev, minElevation, maxElevation } = terrain;
  if (!(interval > 0) || !elevations || cols < 2 || rows < 2) return [];
  const zScale = exaggeration * (Number.isFinite(mToPx) && mToPx > 0 ? mToPx : 1);
  const _div = Math.max(4, Math.min(1024, Math.round(maxDiv) || 80));
  const STEP = Math.max(1, Math.round((Math.max(cols, rows) - 1) / Math.max(1, _div - 1))); // 区間数で割る（floor(401/81)=4 だと100分割になってずれる）
  const cellW = worldW / (cols - 1), cellH = worldH / (rows - 1);
  const segs = [];
  const 上限 = 400; // 本数が増えすぎないように（間隔が細かすぎるとき）
  // 【マスごとに、そのマスを通る段だけ調べる・2026-11-29 ユーザー報告「山間部で等高線を描くように設定したらすこぶる重くなった」】
  //   以前は「段ごとに全部のマスを調べる」形で、山あいで 0.5m 間隔だと約280段 × 16万マス＝約4,500万回の判定になっていた。
  //   マスの4隅の高さの最低・最高の間にある段だけを調べる（結果の線分は同じ・並び順だけ違う）。
  const 段0 = Math.ceil(minElevation / interval);
  const 段数 = Math.min(上限, Math.floor(maxElevation / interval) - 段0 + 1);
  if (!(段数 > 0)) return segs;
  for (let r = 0; r + STEP < rows; r += STEP) {
    for (let c = 0; c + STEP < cols; c += STEP) {
      const r2 = Math.min(r + STEP, rows - 1), c2 = Math.min(c + STEP, cols - 1);
      const H = [elevations[r][c], elevations[r][c2], elevations[r2][c2], elevations[r2][c]];
      const lo = Math.min(H[0], H[1], H[2], H[3]), hi = Math.max(H[0], H[1], H[2], H[3]);
      if (!(hi > lo)) continue;   // 平ら・高さが無い（NaN）マスは線が通らない
      let k0 = Math.max(0, Math.ceil(lo / interval) - 段0), k1 = Math.min(段数 - 1, Math.floor(hi / interval) - 段0);
      if (k0 > k1) continue;
      const P = [
        { x: c * cellW, y: r * cellH }, { x: c2 * cellW, y: r * cellH },
        { x: c2 * cellW, y: r2 * cellH }, { x: c * cellW, y: r2 * cellH },
      ];
      for (let k = k0; k <= k1; k++) {
        const v = (段0 + k) * interval;
        const z = (v - baseElev) * zScale;
        const 交 = [];
        for (let i = 0; i < 4; i++) {
          const j = (i + 1) % 4;
          const h1 = H[i], h2 = H[j];
          if ((h1 - v) * (h2 - v) < 0) {
            const u = (v - h1) / ((h2 - h1) || 1);
            交.push({ x: P[i].x + (P[j].x - P[i].x) * u, y: P[i].y + (P[j].y - P[i].y) * u, z });
          }
        }
        if (交.length >= 2) segs.push([交[0], 交[1]]);
        if (交.length === 4) segs.push([交[2], 交[3]]);
      }
    }
  }
  return segs;
}

// ── 崖（地形の外周を下まで落とす側面）──
// 地形が紙のように薄く見えるのを防ぎ、厚みを出す。底は最低標高。
function terrainSkirtQuads(terrain, worldW, worldH, exaggeration = 1, mToPx = 1, maxDiv = 80) {
  const { cols, rows, elevations, baseElev } = terrain;
  if (!elevations || cols < 2 || rows < 2) return [];
  const zScale = exaggeration * (Number.isFinite(mToPx) && mToPx > 0 ? mToPx : 1);
  const _div = Math.max(4, Math.min(1024, Math.round(maxDiv) || 80));
  const STEP = Math.max(1, Math.round((Math.max(cols, rows) - 1) / Math.max(1, _div - 1))); // 区間数で割る（floor(401/81)=4 だと100分割になってずれる）
  const cellW = worldW / (cols - 1), cellH = worldH / (rows - 1);
  const 底 = 0; // baseElev を引いた座標での 0＝一番低い所
  const out = [];
  const 面 = (ax, ay, ae, bx, by, be) => out.push({
    x0: ax, y0: ay, z0: (ae - baseElev) * zScale,
    x1: bx, y1: by, z1: (be - baseElev) * zScale,
    x2: bx, y2: by, z2: 底, x3: ax, y3: ay, z3: 底,
  });
  for (let c = 0; c + STEP < cols; c += STEP) {
    const c2 = Math.min(c + STEP, cols - 1);
    面(c * cellW, 0, elevations[0][c], c2 * cellW, 0, elevations[0][c2]);
    面(c * cellW, (rows - 1) * cellH, elevations[rows - 1][c], c2 * cellW, (rows - 1) * cellH, elevations[rows - 1][c2]);
  }
  for (let r = 0; r + STEP < rows; r += STEP) {
    const r2 = Math.min(r + STEP, rows - 1);
    面(0, r * cellH, elevations[r][0], 0, r2 * cellH, elevations[r2][0]);
    面((cols - 1) * cellW, r * cellH, elevations[r][cols - 1], (cols - 1) * cellW, r2 * cellH, elevations[r2][cols - 1]);
  }
  return out;
}

// ══ 範囲の形に沿った地面と崖・2026-11-29 ユーザー指示「沿わせる案にしろ。地面がないのに壁だけ立っているのはおかしい」══
//   点をつないで決めた範囲（四角でない形）では、地面は網目の面を「中心が形の中か」で選んでいたのでふちが階段状になり、
//   崖は外側の四角の辺に立っていた（地面の無い所に壁だけが立つ）。
//   ①地面: 形の線をまたぐ面だけを形の線ぴったりに切る（切った多角形を三角形に割り、三角形1つを「4隅目を3隅目と重ねた面」にする）。
//   ②崖: 形の辺に沿って立てる。辺を網目の線との交点で区切り、各点の高さは**その点を含む面の中で補間**する
//      ＝①で切った地面のふちと同じ点・同じ高さ（壁の上端と地面のふちがぴったり合う）。
//   どちらも網目の面（terrainToMesh の quads）から作る。四角い範囲なら①は何もせず、②は外周の4辺に沿う（従来と同じ形）。
// 網目の面の並び（x の区切り・y の区切り・(列,行)→面）と、点の高さ（面の中で双一次補間）
function _terrainGrid(quads) {
  const xs = new Set(), ys = new Set(), 面 = new Map();
  for (const q of quads) { xs.add(q.x0); xs.add(q.x1); ys.add(q.y0); ys.add(q.y3); }
  const X = [...xs].sort((a, b) => a - b), Y = [...ys].sort((a, b) => a - b);
  const xi = new Map(X.map((v, i) => [v, i])), yi = new Map(Y.map((v, i) => [v, i]));
  for (const q of quads) 面.set(xi.get(q.x0) + ',' + yi.get(q.y0), q);
  const 探す = (A, v) => { let lo = 0, hi = A.length - 2; if (hi < 0) return 0;
    if (v <= A[0]) return 0; if (v >= A[A.length - 1]) return hi;
    while (lo < hi) { const m = (lo + hi + 1) >> 1; if (A[m] <= v) lo = m; else hi = m - 1; } return lo; };
  const 面at = (x, y) => 面.get(探す(X, x) + ',' + 探す(Y, y)) || null;
  return { X, Y, 面at };
}
function _terrainBilinear(q, x, y, k0, k1, k2, k3) {
  const w = (q.x1 - q.x0) || 1, h = (q.y3 - q.y0) || 1;
  const u = Math.max(0, Math.min(1, (x - q.x0) / w)), v = Math.max(0, Math.min(1, (y - q.y0) / h));
  return q[k0] * (1 - u) * (1 - v) + q[k1] * u * (1 - v) + q[k2] * u * v + q[k3] * (1 - u) * v;
}
function _terrainPtInPoly(P, x, y) { let c = false;
  for (let i = 0, j = P.length - 1; i < P.length; j = i++) { const a = P[i], b = P[j];
    if ((a.y > y) !== (b.y > y) && x < (b.x - a.x) * (y - a.y) / (b.y - a.y) + a.x) c = !c; } return c; }
// 辺 A→B を網目の線（X・Y の区切り）との交点で区切った点の列（t の昇順・両端を含む）
function _terrainCutEdge(A, B, X, Y) {
  const ts = [0, 1], dx = B.x - A.x, dy = B.y - A.y;
  if (Math.abs(dx) > 1e-9) for (const x of X) { const t = (x - A.x) / dx; if (t > 1e-9 && t < 1 - 1e-9) ts.push(t); }
  if (Math.abs(dy) > 1e-9) for (const y of Y) { const t = (y - A.y) / dy; if (t > 1e-9 && t < 1 - 1e-9) ts.push(t); }
  ts.sort((a, b) => a - b);
  const out = [];
  for (const t of ts) if (!out.length || t - out[out.length - 1] > 1e-9) out.push(t);
  return out.map(t => ({ x: A.x + dx * t, y: A.y + dy * t }));
}
// 小さな多角形を三角形に割る（耳を切る。割れなければ扇形）
function _terrainTriangulate(P) {
  const n = P.length; if (n < 3) return [];
  let a2 = 0; for (let i = 0; i < n; i++) { const p = P[i], q = P[(i + 1) % n]; a2 += p.x * q.y - q.x * p.y; }
  const 向 = a2 >= 0 ? 1 : -1, idx = P.map((_, i) => i), tri = [];
  const 外積 = (a, b, c) => ((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)) * 向;
  const 中 = (p, a, b, c) => 外積(a, b, p) > 1e-9 && 外積(b, c, p) > 1e-9 && 外積(c, a, p) > 1e-9;
  let 歩 = 0;
  while (idx.length > 3 && 歩++ < 200) {
    let 切った = false;
    for (let k = 0; k < idx.length; k++) {
      const ia = idx[(k - 1 + idx.length) % idx.length], ib = idx[k], ic = idx[(k + 1) % idx.length];
      const a = P[ia], b = P[ib], c = P[ic];
      const cr = 外積(a, b, c);
      if (cr < -1e-9) continue;                       // へこんだ角は耳でない
      if (cr <= 1e-9) { idx.splice(k, 1); 切った = true; break; }   // 一直線（面積0）は点を落とすだけ
      if (idx.some(j => j !== ia && j !== ib && j !== ic && 中(P[j], a, b, c))) continue;
      tri.push([a, b, c]); idx.splice(k, 1); 切った = true; break;
    }
    if (!切った) break;
  }
  if (idx.length === 3) tri.push([P[idx[0]], P[idx[1]], P[idx[2]]]);
  else if (idx.length > 3) for (let k = 1; k + 1 < idx.length; k++) tri.push([P[idx[0]], P[idx[k]], P[idx[k + 1]]]);
  return tri;
}
// ① 網目の面を範囲の形で切る。戻り: { quads, 切った（形の線ぴったりに切った面の数）, 落とした（形の外の面の数）}
function terrainClipQuadsToPoly(quads, poly) {
  if (!Array.isArray(quads) || !Array.isArray(poly) || poly.length < 3) return { quads, 切った: 0, 落とした: 0 };
  const { X, Y, 面at } = _terrainGrid(quads);
  // 形の辺が通る面（境目の面）を集める
  const 境 = new Set();
  for (let i = 0; i < poly.length; i++) {
    const A = poly[i], B = poly[(i + 1) % poly.length];
    const 点 = _terrainCutEdge(A, B, X, Y);
    for (let k = 1; k < 点.length; k++) { const q = 面at((点[k - 1].x + 点[k].x) / 2, (点[k - 1].y + 点[k].y) / 2); if (q) 境.add(q); }
  }
  const out = []; let 切った = 0, 落とした = 0;
  for (const q of quads) {
    if (!境.has(q)) {   // 形の辺が通らない面は、まるごと中かまるごと外
      if (_terrainPtInPoly(poly, (q.x0 + q.x1) / 2, (q.y0 + q.y3) / 2)) out.push(q); else 落とした++;
      continue;
    }
    // 形（多角形）を面の四角で切る（Sutherland–Hodgman。切る側は四角＝凸なので形がへこんでいても面積は正しい）
    let R = poly.map(p => ({ x: p.x, y: p.y }));
    const 切る = (内, 交) => { const o = []; for (let i = 0; i < R.length; i++) { const a = R[i], b = R[(i + 1) % R.length];
      const ai = 内(a), bi = 内(b); if (ai) o.push(a); if (ai !== bi) o.push(交(a, b)); } R = o; };
    const 交x = (x) => (a, b) => ({ x, y: a.y + (b.y - a.y) * (x - a.x) / (b.x - a.x) });
    const 交y = (y) => (a, b) => ({ x: a.x + (b.x - a.x) * (y - a.y) / (b.y - a.y), y });
    切る(p => p.x >= q.x0, 交x(q.x0)); if (R.length) 切る(p => p.x <= q.x1, 交x(q.x1));
    if (R.length) 切る(p => p.y >= q.y0, 交y(q.y0)); if (R.length) 切る(p => p.y <= q.y3, 交y(q.y3));
    if (R.length < 3) { 落とした++; continue; }
    const zc = (q.z0 + q.z1 + q.z2 + q.z3) / 4;
    const 点 = (p) => ({ x: p.x, y: p.y, z: _terrainBilinear(q, p.x, p.y, 'z0', 'z1', 'z2', 'z3'),
      明: (q.明0 != null) ? _terrainBilinear(q, p.x, p.y, '明0', '明1', '明2', '明3') : q.明るさ });
    let n = 0;
    for (let [a, b, c] of _terrainTriangulate(R)) {
      // 回り方は元の面（左上→右上→右下→左下）と同じにそろえる
      if ((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x) < 0) { const t = b; b = c; c = t; }
      const A = 点(a), B = 点(b), C = 点(c);
      out.push({ x0: A.x, y0: A.y, z0: A.z, x1: B.x, y1: B.y, z1: B.z, x2: C.x, y2: C.y, z2: C.z, x3: C.x, y3: C.y, z3: C.z,
        t: q.t, 明るさ: q.明るさ, 明0: A.明, 明1: B.明, 明2: C.明, 明3: C.明, zc, 切った面: true });
      n++;
    }
    if (n) 切った++; else 落とした++;
  }
  return { quads: out, 切った, 落とした };
}
// ② 範囲の形の辺に沿った崖の壁（形は図面座標の点の列。四角い範囲なら外周の4隅を渡す）。
//   quads は切る前の網目の面。底＝壁の下端の高さ（グリッドpx）。戻り: 壁の面 [{ x0..z3, nx, ny, 壁: true }]（nx,ny＝外向き）
function terrainWallsAlongPoly(quads, poly, 底 = 0) {
  if (!Array.isArray(quads) || !quads.length || !Array.isArray(poly) || poly.length < 3) return [];
  const { X, Y, 面at } = _terrainGrid(quads);
  const out = [];
  for (let i = 0; i < poly.length; i++) {
    const A = poly[i], B = poly[(i + 1) % poly.length];
    const dx = B.x - A.x, dy = B.y - A.y, len = Math.hypot(dx, dy); if (len < 1e-9) continue;
    // 外向き: 辺の右手か左手のうち、少し出た点が形の外になる方
    let nx = dy / len, ny = -dx / len;
    const mx = (A.x + B.x) / 2, my = (A.y + B.y) / 2, e = Math.max(1e-3, len * 1e-4);
    if (_terrainPtInPoly(poly, mx + nx * e, my + ny * e)) { nx = -nx; ny = -ny; }
    const 点 = _terrainCutEdge(A, B, X, Y);
    for (let k = 1; k < 点.length; k++) {
      const p = 点[k - 1], r = 点[k];
      const q = 面at((p.x + r.x) / 2, (p.y + r.y) / 2); if (!q) continue;
      const zp = _terrainBilinear(q, p.x, p.y, 'z0', 'z1', 'z2', 'z3'), zr = _terrainBilinear(q, r.x, r.y, 'z0', 'z1', 'z2', 'z3');
      out.push({ x0: p.x, y0: p.y, z0: zp, x1: r.x, y1: r.y, z1: zr, x2: r.x, y2: r.y, z2: Math.min(底, zr), x3: p.x, y3: p.y, z3: Math.min(底, zp),
        nx, ny, 壁: true });
    }
  }
  return out;
}
// 壁の色（外向きが光の方を向くほど明るい）。WebGL と SVG が同じこれを使う
function terrainWallColor(q) {
  const lx = LIGHT[0], ly = LIGHT[1], l = Math.hypot(lx, ly) || 1;
  const d = Math.max(0, ((q.nx || 0) * lx + (q.ny || 0) * ly) / l);
  const f = 0.68 + 0.32 * d;
  return [Math.round(140 * f), Math.round(130 * f), Math.round(115 * f)];
}

function terrainColor(t) {
  if (t < 0.33) {
    const s = t / 0.33;
    return `rgb(${Math.round(80 + s * 100)},${Math.round(160 - s * 30)},${Math.round(60 - s * 20)})`;
  } else if (t < 0.66) {
    const s = (t - 0.33) / 0.33;
    return `rgb(${Math.round(180 + s * 40)},${Math.round(130 - s * 30)},${Math.round(40 - s * 10)})`;
  }
  const s = (t - 0.66) / 0.34;
  return `rgb(${Math.round(220 - s * 20)},${Math.round(100 - s * 30)},${Math.round(30 + s * 20)})`;
}

// ══ 止まっているときの細かい地形・2026-11-30 ユーザー指示「止まっているときは範囲によらず5mで描き、動かしている間は今の粗さで描く」══
// 【なぜ別に作るか】terrainToMesh は面ごとに入れ物（JS のオブジェクト）を作る。範囲によらず5mにすると数百万面になり持てない。
//   ここでは頂点を共有した数値の列（位置・明るさ・高さの割合）と三角形の番号だけを作る（GPU に送る形そのまま）。
// 【見た目の決め方は terrainToMesh と同じ式】高さ＝(標高−基準)×強調×1mのpx／明るさ＝点の勾配（±step の差）を絶対の基準で 0〜1 に。
//   高さの割合 t＝(標高−基準)÷標高の幅（色の段に使う）。色は呼ぶ側が配色・段・陰影の強さから決める（ここは葉モジュール）。
// opts.step … 元の格子の何点おきに取るか（既定 1＝元データの細かさ）
// opts.形 … 範囲の形（図面座標の多角形）。四角でないとき、真ん中が形の中にある升だけ三角形にする（行ごとに形の内側の区間を出す）
// 戻り: { pos: Float32Array(x,y,z), 明: Float32Array, t: Float32Array, idx: Uint32Array, nc, nr, step, z範囲: [lo, hi], 頂点, 面 }
function terrainFineMesh(terrain, worldW, worldH, exaggeration = 1, mToPx = 1, opts = {}) {
  if (!terrain || !terrain.elevations || !(terrain.cols >= 2) || !(terrain.rows >= 2)) return null;
  const { cols, rows, elevations, baseElev, elevRange } = terrain;
  const st = Math.max(1, Math.round(opts.step || 1));
  const nc = Math.floor((cols - 1) / st) + 1, nr = Math.floor((rows - 1) / st) + 1;
  const cellW = worldW / (cols - 1), cellH = worldH / (rows - 1);
  const mtp = (Number.isFinite(mToPx) && mToPx > 0) ? mToPx : 1;
  const zScale = exaggeration * mtp, mPerPx = 1 / mtp;
  const n = nc * nr;
  const pos = new Float32Array(n * 3), 明 = new Float32Array(n), tA = new Float32Array(n);
  const 平 = LIGHT[2];
  const 基準勾配 = (typeof globalThis !== 'undefined' && Number.isFinite(globalThis.__TERRAIN_SHADE_SLOPE))
    ? Math.max(0.01, globalThis.__TERRAIN_SHADE_SLOPE) : SHADE_REF_SLOPE;
  const 幅 = Math.max(1e-6, 基準勾配 * Math.hypot(LIGHT[0], LIGHT[1]));
  const er = elevRange || 1;
  let zlo = Infinity, zhi = -Infinity;
  for (let j = 0; j < nr; j++) {
    const r = Math.min(rows - 1, j * st);
    const rm = Math.max(0, r - st), rp = Math.min(rows - 1, r + st);
    const Er = elevations[r], Erm = elevations[rm], Erp = elevations[rp];
    const 高m = cellH * (rp - rm) * mPerPx;
    for (let i = 0; i < nc; i++) {
      const c = Math.min(cols - 1, i * st);
      const cm = Math.max(0, c - st), cp = Math.min(cols - 1, c + st);
      const e = Er[c] - baseElev;
      const k = j * nc + i;
      const z = e * zScale;
      pos[k * 3] = c * cellW; pos[k * 3 + 1] = r * cellH; pos[k * 3 + 2] = z;
      if (z < zlo) zlo = z; if (z > zhi) zhi = z;
      tA[k] = Math.max(0, Math.min(1, e / er));
      // 点の明るさ（terrainToMesh の _点の明るさ と同じ式）→ 絶対の基準で 0〜1（同じく _正）
      const 幅m = cellW * (cp - cm) * mPerPx;
      const dzdx = 幅m > 0 ? (Er[cp] - Er[cm]) * exaggeration / 幅m : 0;
      const dzdy = 高m > 0 ? (Erp[c] - Erm[c]) * exaggeration / 高m : 0;
      const nx = -dzdx, ny = -dzdy, nl = Math.sqrt(nx * nx + ny * ny + 1) || 1;
      const v = Math.max(0, (nx * LIGHT[0] + ny * LIGHT[1] + LIGHT[2]) / nl);
      明[k] = Math.max(0, Math.min(1, 0.5 + (v - 平) / (2 * 幅)));
    }
  }
  // 三角形の番号。形が四角でなければ、行ごとに「升の真ん中の高さの横線」と形の辺の交わりから内側の区間を出す
  const 形 = Array.isArray(opts.形) && opts.形.length >= 3 ? opts.形 : null;
  const 升W = cellW * st, 升H = cellH * st;
  let 面 = 0;
  const 区間 = new Array(nr - 1);
  for (let j = 0; j < nr - 1; j++) {
    if (!形) { 区間[j] = [[0, nc - 2]]; 面 += nc - 1; continue; }
    const yc = (j + 0.5) * 升H;
    const xs = [];
    for (let a = 0, b = 形.length - 1; a < 形.length; b = a++) {
      const P = 形[a], Q = 形[b];
      if ((P.y > yc) !== (Q.y > yc)) xs.push(P.x + (yc - P.y) * (Q.x - P.x) / (Q.y - P.y));
    }
    xs.sort((u, w) => u - w);
    const R = [];
    for (let q = 0; q + 1 < xs.length; q += 2) {
      // 升の真ん中 (i+0.5)*升W が [xs[q], xs[q+1]] の中にある i
      const i0 = Math.max(0, Math.ceil(xs[q] / 升W - 0.5)), i1 = Math.min(nc - 2, Math.floor(xs[q + 1] / 升W - 0.5));
      if (i1 >= i0) { R.push([i0, i1]); 面 += i1 - i0 + 1; }
    }
    区間[j] = R;
  }
  const idx = new Uint32Array(面 * 6);
  let o = 0;
  for (let j = 0; j < nr - 1; j++) for (const [i0, i1] of 区間[j]) for (let i = i0; i <= i1; i++) {
    const a = j * nc + i, b = a + 1, d = a + nc, c2 = d + 1;
    // terrainGLBuild と同じ割り方（p0 p1 p2 ／ p0 p2 p3）
    idx[o++] = a; idx[o++] = b; idx[o++] = c2;
    idx[o++] = a; idx[o++] = c2; idx[o++] = d;
  }
  return { pos, 明, t: tA, idx, nc, nr, step: st, z範囲: [Number.isFinite(zlo) ? zlo : 0, Number.isFinite(zhi) ? zhi : 0], 頂点: n, 面 };
}

