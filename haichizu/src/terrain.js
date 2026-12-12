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
// ══ 山で隠すときの塗りの「被せ」と「地面」・2026-12-06 ══
// 【なぜ】道路・水面の塗りは型抜き（扇で数える）で描くので、扇の三角形は面の端から端へ渡る弦＝奥行きが面と合わない（山の中を通る）。
//   山で隠すには、面の奥行きを持つ別の三角形（被せ）で塗り、手前の地面（山）の奥行きと比べる（src/terrainGL.js の groundPaintGLDraw）。
// 【被せ】面が通る地面の升目（塗りの辺を刻んだのと同じ細かさ＝地面の格子）。升目の頂点の高さは面と同じ引き方（zf）＝道路は道路の高さ。
//   面の輪の辺が通る升目と、輪の中の升目（行の真ん中の線で数える・nonzero）を選ぶ＝面を必ず覆う（塗る範囲は型が決める）。
// 【地面】3次元図の地面の面（範囲の形で切った物）と崖。面の下の地面は、被せの高さより上に出ないよう**頂点ごとに下げる**
//   （塗りは細かい地面の高さ・道路の高さに乗るので、粗い地面の面の下に潜ることがある＝自分の地面に隠れる。
//    頂点ごとに下げるので面と面の間に隙間はできない。下げるのは塗りのある升目にかかる所だけ＝山の手前の面はそのまま）。
// 葉の関数（window・DOM を読まない）。
//   面ら … [{ 輪ら: [[{x,y,z}...]...], 透かす, zf(x, y) → 高さ（グリッドpx） }]（透かす面・zf の無い面は被せを作らない）
//   束 … groundPaintGLBuild の束（面0・面N・透かす）。戻りの 範囲 は束と同じ順・同じ数
//   terrain, TW, TH, div … 塗りを乗せた地面と細かさ（terrainResample と同じ間隔の升目にする）
//   quads … 地面の面（{x0..x3, y0..y3, z0..z3}）、壁 … 崖の面（下げない）、divC … quads の網目の細かさ
// opt … { 段の最大: 2 以上なら、塊ごとに粗い被せ（s 升を1升にまとめた物・s=2,4,…,段の最大）も作る }（2026-12-12）
//   引いて見ると 5m の升目は画面で1画素前後になり、被せの三角形（5km 四方で約145万）が1コマの描く量の6割を占めていた（実測）。
//   粗い被せは、地面の層（_tglDrawFineTexChunks）と同じく「細かい升目の頂点での高さの差の最大」を塊ごとに控え、
//   描くとき画面でその差が許す画素以下になる一番粗い段を選ぶ（terrainGL.js の groundPaintGLDraw）。差は塗りのある升目の角だけで測る
//   （塗りの外は型で塗られない）。粗い段は 範囲 の外（束ごとの領域の後ろ）に置くので、段を使わない描き方は今までと同じ。
//   戻りに 段範囲: [束ごとに [{ s, 範: [[始め, 頂点数, 差] …塊ごと] }] | null] を足す
function terrainPaintHideBuild(面ら, 束, terrain, TW, TH, div, quads, 壁, divC, opt) {
  const t0 = (typeof performance !== 'undefined' ? performance.now() : Date.now());
  const 段の最大 = (opt && opt.段の最大 >= 2) ? opt.段の最大 : 0;
  const 空 = { 被せ: new Float32Array(0), 範囲: (束 || []).map(() => [0, 0]), 地面: new Float32Array(0), 升目: 0, 下げた点: 0, zmin: 0, zmax: 0, ms: 0 };
  if (!terrain || !terrain.cols || !terrain.rows || !Array.isArray(quads)) return 空;
  const STEP = terrainStep(terrain, div);
  const cw = TW / (terrain.cols - 1) * STEP, ch = TH / (terrain.rows - 1) * STEP;
  if (!(cw > 0) || !(ch > 0)) return 空;
  const NXc = Math.ceil(TW / cw) + 1, NYc = Math.ceil(TH / ch) + 1;   // 升目の数（端の欠けた升目も含む）
  const 半刻 = 0.5 * Math.min(cw, ch);
  // zf ごとの頂点の高さの控え
  const zfの番 = new Map(), 高さ控え = [];
  const 番of = (zf) => { let k = zfの番.get(zf); if (k == null) { k = 高さ控え.length; zfの番.set(zf, k); 高さ控え.push(new Map()); } return k; };
  const 点z = (zi, zf, ix, iy) => {
    const M = 高さ控え[zi], key = iy * (NXc + 1) + ix;
    let z = M.get(key);
    if (z === undefined) { z = zf(Math.min(TW, ix * cw), Math.min(TH, iy * ch)); if (!Number.isFinite(z)) z = 0; M.set(key, z); }
    return z;
  };
  const 升の最低 = new Map();   // 升目 → 被せの頂点のいちばん低い高さ（地面を下げるのに使う）
  // 被せは数値の列（Float32Array）に直接書く（JS の配列に積むと 5km 四方で数千万個の数＝数百MBを一時に使っていた・2026-12-12）
  let 被a = new Float32Array(1 << 20), 被n = 0;
  const 被置 = (a0, a1, a2, a3, a4, a5, a6, a7, a8, a9, a10, a11, a12, a13, a14, a15, a16, a17) => {
    if (被n + 18 > 被a.length) { const b = new Float32Array(被a.length * 2); b.set(被a.subarray(0, 被n)); 被a = b; }
    const A = 被a; let i = 被n;
    A[i] = a0; A[i + 1] = a1; A[i + 2] = a2; A[i + 3] = a3; A[i + 4] = a4; A[i + 5] = a5; A[i + 6] = a6; A[i + 7] = a7; A[i + 8] = a8;
    A[i + 9] = a9; A[i + 10] = a10; A[i + 11] = a11; A[i + 12] = a12; A[i + 13] = a13; A[i + 14] = a14; A[i + 15] = a15; A[i + 16] = a16; A[i + 17] = a17;
    被n = i + 18;
  };
  const 範囲 = [];
  let 升目 = 0;
  // 束が塊ごとに並んでいれば（terrainGL.js の groundPaintGLBuild に塊を渡したとき）、被せも塊ごとに続けて並べ、塊ごとの範囲を持つ。
  //   同じ升目を2回作らない控えは塊ごとに空にする（画面に入る塊だけ描いても、その塊の面の下の升目は全部そろう）
  const 塊範囲 = [];
  const 段範囲 = [];
  const zfの列 = [];   // 高さの引き方の番号 → 引き方（粗い被せの角の高さに使う）
  let 塊あり = false, 粗い升目 = 0, 粗ms = 0;
  for (const k of (束 || [])) {
    const 始め = 被n / 3;
    if (k.透かす) { 範囲.push([始め, 0]); 塊範囲.push(null); 段範囲.push(null); continue; }
    const 組ら = (Array.isArray(k.塊) && k.塊.every(g => Array.isArray(g.面))) ? k.塊.map(g => g.面) : null;
    if (組ら) 塊あり = true;
    const 面の列 = 組ら || [Array.from({ length: Math.max(0, k.面N - k.面0) }, (_, q) => k.面0 + q)];
    const この塊範囲 = 組ら ? [] : null;
    const 塊の升目ら = (組ら && 段の最大) ? [] : null;   // 塊ごとの細かい升目（高さの引き方の番号・升目の番号の組）。粗い被せを作るのに使う
    for (const 面々 of 面の列) {
    const 塊始め = 被n / 3;
    const 済 = new Set();   // 塊（無ければ束）の中で同じ升目・同じ高さの引き方を2回作らない
    const 升目ら = 塊の升目ら ? [] : null;
    for (const fi of 面々) {
      const f = 面ら[fi];
      if (!f || f.透かす || typeof f.zf !== 'function' || !Array.isArray(f.輪ら) || !f.輪ら[0] || f.輪ら[0].length < 3) continue;
      const zi = 番of(f.zf);
      zfの列[zi] = f.zf;
      const R = f.輪ら[0], n = R.length;
      const 印 = new Set();
      const 付 = (ix, iy) => { if (ix >= 0 && iy >= 0 && ix < NXc && iy < NYc) 印.add(iy * NXc + ix); };
      // ① 辺が通る升目（升目の半分の間隔で辺の上を見る）
      const 行の辺 = new Map();
      let yLo = Infinity, yHi = -Infinity;
      for (let i = 0; i < n; i++) {
        const a = R[i], b = R[(i + 1) % n];
        const L = Math.hypot(b.x - a.x, b.y - a.y), m = Math.max(1, Math.ceil(L / 半刻));
        for (let q = 0; q <= m; q++) { const x = a.x + (b.x - a.x) * q / m, y = a.y + (b.y - a.y) * q / m; 付(Math.floor(x / cw), Math.floor(y / ch)); }
        if (a.y === b.y) continue;
        const lo = Math.min(a.y, b.y), hi = Math.max(a.y, b.y);
        if (lo < yLo) yLo = lo; if (hi > yHi) yHi = hi;
        // この辺が行の真ん中の線（(r+0.5)*ch）をまたぐ行
        const r0 = Math.ceil(lo / ch - 0.5), r1 = Math.ceil(hi / ch - 0.5) - 1;
        for (let r = r0; r <= r1; r++) { let A = 行の辺.get(r); if (!A) 行の辺.set(r, A = []); A.push(i); }
      }
      // ② 輪の中の升目（行の真ん中の線で辺との交点を数える・nonzero）
      for (const [r, A] of 行の辺) {
        const yc = (r + 0.5) * ch, 交 = [];
        for (const i of A) {
          const a = R[i], b = R[(i + 1) % n];
          if ((a.y <= yc && b.y > yc) || (b.y <= yc && a.y > yc)) 交.push({ x: a.x + (yc - a.y) * (b.x - a.x) / (b.y - a.y), d: b.y > a.y ? 1 : -1 });
        }
        if (交.length < 2) continue;
        交.sort((p, q) => p.x - q.x);
        let w = 0;
        for (let j = 0; j + 1 < 交.length; j++) {
          w += 交[j].d;
          if (w !== 0) { const c0 = Math.floor(交[j].x / cw), c1 = Math.floor(交[j + 1].x / cw); for (let c = c0; c <= c1; c++) 付(c, r); }
        }
      }
      // ③ 升目を三角形にする（升目の頂点の高さは面と同じ引き方）
      for (const key of 印) {
        const dk = zi * NXc * NYc + key;
        if (済.has(dk)) continue;
        済.add(dk);
        const ix = key % NXc, iy = (key - ix) / NXc;
        const x0 = Math.min(TW, ix * cw), x1 = Math.min(TW, (ix + 1) * cw), y0 = Math.min(TH, iy * ch), y1 = Math.min(TH, (iy + 1) * ch);
        if (!(x1 > x0) || !(y1 > y0)) continue;
        const z00 = 点z(zi, f.zf, ix, iy), z10 = 点z(zi, f.zf, ix + 1, iy), z11 = 点z(zi, f.zf, ix + 1, iy + 1), z01 = 点z(zi, f.zf, ix, iy + 1);
        被置(x0, y0, z00, x1, y0, z10, x1, y1, z11, x0, y0, z00, x1, y1, z11, x0, y1, z01);
        const 低 = Math.min(z00, z10, z11, z01), 前 = 升の最低.get(key);
        if (前 === undefined || 低 < 前) 升の最低.set(key, 低);
        升目++;
        if (升目ら) 升目ら.push(zi, ix, iy, z00, z10, z11, z01, 0);
      }
    }
    if (この塊範囲) この塊範囲.push([塊始め, 被n / 3 - 塊始め]);
    if (塊の升目ら) 塊の升目ら.push(升目ら);
    }
    範囲.push([始め, 被n / 3 - 始め]);
    塊範囲.push(この塊範囲);
    // 粗い被せ（s=2,4,… 段の最大）。束の細かい被せ（範囲）の後ろに、段ごとに塊の順で並べる（同じ段の続いた塊は1回で描ける）
    //   1つ前の段の升目（細かい升目から始める）を4つずつまとめる。差の上限＝前の段の差＋前の段の角での新しい段との差
    //   （どちらも升目の中で直線なので、差の最大は前の段の角に出る。細かい升目まで戻って測らないので速い・上限は大きめに出る＝安全側）
    let この段ら = null;
    if (塊の升目ら) {
      const _t粗 = (typeof performance !== 'undefined' ? performance.now() : Date.now());
      この段ら = [];
      let 前の数 = Infinity;
      let 今ら = 塊の升目ら;   // 塊ごとに [zi, ix, iy, z00, z10, z11, z01, 差, …]（ix・iy はその段の升目の番号）
      for (let sv = 2; sv <= 段の最大; sv *= 2) {
        const 範s = [], 次ら = [];
        let この数 = 0;
        const 前s = sv / 2;
        for (const 升目ら of 今ら) {
          const a = 被n / 3;
          const C = new Map(), 出 = [];
          for (let q = 0; q < 升目ら.length; q += 8) {
            const zi = 升目ら[q], px = 升目ら[q + 1], py = 升目ら[q + 2], 前差 = 升目ら[q + 7];
            const cx = px >> 1, cy = py >> 1;
            const ck = (zi * 65536 + cy) * 65536 + cx;
            let o = C.get(ck);
            if (o === undefined) {
              const zf = zfの列[zi], ix0 = cx * sv, iy0 = cy * sv, ix1 = ix0 + sv, iy1 = iy0 + sv;
              o = 出.length;
              出.push(zi, cx, cy, 点z(zi, zf, ix0, iy0), 点z(zi, zf, ix1, iy0), 点z(zi, zf, ix1, iy1), 点z(zi, zf, ix0, iy1), 0,
                Math.min(TW, ix0 * cw), Math.min(TW, ix1 * cw), Math.min(TH, iy0 * ch), Math.min(TH, iy1 * ch));
              C.set(ck, o);
            }
            const X0 = 出[o + 8], X1 = 出[o + 9], Y0 = 出[o + 10], Y1 = 出[o + 11];
            if (!(X1 > X0) || !(Y1 > Y0)) continue;
            const z00 = 出[o + 3], z10 = 出[o + 4], z11 = 出[o + 5], z01 = 出[o + 6];
            let 差 = 出[o + 7];
            for (let t = 0; t < 4; t++) {
              const jx = (px + (t === 1 || t === 2 ? 1 : 0)) * 前s, jy = (py + (t >= 2 ? 1 : 0)) * 前s;
              const x = Math.min(TW, jx * cw), y = Math.min(TH, jy * ch);
              const u = (x - X0) / (X1 - X0), v = (y - Y0) / (Y1 - Y0);
              const zc = u >= v ? z00 + u * (z10 - z00) + v * (z11 - z10) : z00 + v * (z01 - z00) + u * (z11 - z01);
              const e = Math.abs(升目ら[q + 3 + t] - zc) + 前差;
              if (e > 差) 差 = e;
            }
            出[o + 7] = 差;
          }
          let 差 = 0;
          const 次 = [];
          for (let o = 0; o < 出.length; o += 12) {
            const X0 = 出[o + 8], X1 = 出[o + 9], Y0 = 出[o + 10], Y1 = 出[o + 11];
            if (!(X1 > X0) || !(Y1 > Y0)) continue;
            const z00 = 出[o + 3], z10 = 出[o + 4], z11 = 出[o + 5], z01 = 出[o + 6];
            被置(X0, Y0, z00, X1, Y0, z10, X1, Y1, z11, X0, Y0, z00, X1, Y1, z11, X0, Y1, z01);
            if (出[o + 7] > 差) 差 = 出[o + 7];
            次.push(出[o], 出[o + 1], 出[o + 2], z00, z10, z11, z01, 出[o + 7]);
            この数++;
          }
          範s.push([a, 被n / 3 - a, 差]);
          次ら.push(次);
        }
        この段ら.push({ s: sv, 範: 範s });
        粗い升目 += この数;
        今ら = 次ら;
        // まとめても升目が減らなくなったら（塊が1升に収まった）それ以上粗くしない
        if (この数 >= 前の数 * 0.9) break;
        前の数 = この数;
      }
      粗ms += (typeof performance !== 'undefined' ? performance.now() : Date.now()) - _t粗;
    }
    段範囲.push(この段ら);
  }
  // 地面（奥行きだけに使う三角形）。塗りのある升目にかかる地面の面の頂点を、その升目の被せのいちばん低い高さまで下げる
  const STEPc = terrainStep(terrain, divC || div);
  const cwc = TW / (terrain.cols - 1) * STEPc, chc = TH / (terrain.rows - 1) * STEPc;
  const 粗の最低 = new Map(), NXg = Math.ceil(TW / cwc) + 2;
  for (const [key, z] of 升の最低) {
    const ix = key % NXc, iy = (key - ix) / NXc;
    const a0 = Math.floor(ix * cw / cwc), a1 = Math.floor(Math.min(TW, (ix + 1) * cw) / cwc);
    const b0 = Math.floor(iy * ch / chc), b1 = Math.floor(Math.min(TH, (iy + 1) * ch) / chc);
    for (let a = a0; a <= a1; a++) for (let b = b0; b <= b1; b++) { const g = b * NXg + a, 前 = 粗の最低.get(g); if (前 === undefined || z < 前) 粗の最低.set(g, z); }
  }
  const 点鍵 = (x, y) => Math.round(x * 8) * 4194304 + Math.round(y * 8);
  const 下げ先 = new Map();
  for (const q of quads) {
    const cx = (Math.min(q.x0, q.x1, q.x2, q.x3) + Math.max(q.x0, q.x1, q.x2, q.x3)) / 2, cy = (Math.min(q.y0, q.y1, q.y2, q.y3) + Math.max(q.y0, q.y1, q.y2, q.y3)) / 2;
    const m = 粗の最低.get(Math.floor(cy / chc) * NXg + Math.floor(cx / cwc));
    if (m === undefined) continue;
    for (const [x, y] of [[q.x0, q.y0], [q.x1, q.y1], [q.x2, q.y2], [q.x3, q.y3]]) { const kk = 点鍵(x, y), 前 = 下げ先.get(kk); if (前 === undefined || m < 前) 下げ先.set(kk, m); }
  }
  const Q = 壁 && 壁.length ? quads.concat(壁) : quads;
  const 地面 = new Float32Array(Q.length * 18);
  let w = 0, 下げた点 = 0, zmin = Infinity, zmax = -Infinity;
  for (let qi = 0; qi < Q.length; qi++) {
    const q = Q[qi], 崖 = qi >= quads.length;
    const P = [[q.x0, q.y0, q.z0], [q.x1, q.y1, q.z1], [q.x2, q.y2, q.z2], [q.x0, q.y0, q.z0], [q.x2, q.y2, q.z2], [q.x3, q.y3, q.z3]];
    for (const v of P) {
      let z = v[2];
      if (!崖) { const d = 下げ先.get(点鍵(v[0], v[1])); if (d !== undefined && d < z) { z = d; 下げた点++; } }
      地面[w++] = v[0]; 地面[w++] = v[1]; 地面[w++] = z;
      if (z < zmin) zmin = z; if (z > zmax) zmax = z;
    }
  }
  for (let i = 2; i < 被n; i += 3) { const z = 被a[i]; if (z < zmin) zmin = z; if (z > zmax) zmax = z; }
  return { 被せ: 被a.subarray(0, 被n), 範囲, 塊範囲: 塊あり ? 塊範囲 : null, 段範囲: (塊あり && 段の最大) ? 段範囲 : null, 粗い升目, 粗ms: Math.round(粗ms), 地面, 升目, 下げた点: Math.round(下げた点 / 1), zmin: Number.isFinite(zmin) ? zmin : 0, zmax: Number.isFinite(zmax) ? zmax : 0,
    ms: +(((typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0)).toFixed(0) };
}
// ══ 道路の高さ（縦断）を道路として決める・2026-12-04 ユーザー指摘「こんなに道路が急こう配なわけないがどうにかならないの」══
// 【実測（大分・犬飼のあたり 33.0723,131.6373）】道路の帯は地面の高さをそのままなぞっていたので、
//   ① 橋（中心線 27x3）は橋の下の谷（川）まで約15m潜ってまた上がる
//   ② トンネル（27x4）は山の上を越えて描かれる（約30m上がって下がる）
//   ③ 通常の道路も、地図の線が実際の道路から数mずれているので、山の斜面では横の法面を拾う
//   ＝5mメッシュの生の標高でも、道路の線 191本のうち 80本に 20m で 15% を超える所があった（最大 88%）。
// 【直し方】道路の中心線を1つの網（つながった点と辺）にし、網の上で高さをなめらかに決める:
//   ・データ（地面の高さ）に近く、隣の点との差が小さい高さを解く（外れ値＝法面は重みを下げてやり直す）
//   ・橋・トンネルの中の点はデータを使わない＝両端の高さを直線でつなぐ（橋は谷の上を渡り、トンネルは山の中を通る）
//   ・最後に勾配を上限（既定 15%）に収める
//   葉モジュールなので window は読まない（旗・上限は呼び手が opt で渡す）。
// lines: [{ pts:[{x,y}]（図面のグリッド座標）, 半幅（グリッドpx）, 橋, トンネル }]
// 戻り: { 辺: [{ax,ay,bx,by,za,zb,hw,種}], 点の数, 橋の点, ms, 引く(x,y,余白px) } ／ 高さ za・zb は標高（m・海抜）
function terrainRawZ(terrain, worldW, worldH, x, y) {
  const { cols, rows, elevations } = terrain;
  // 図面（地面を取り込んだ範囲）の外はデータ無し（端の値で埋めると、範囲の外の道路が端の高さに引っ張られる）
  const 余 = 0.5 * Math.max(worldW / (cols - 1), worldH / (rows - 1));
  if (!(x >= -余 && x <= worldW + 余 && y >= -余 && y <= worldH + 余)) return NaN;
  const c = Math.max(0, Math.min(cols - 1, x / (worldW / (cols - 1) || 1)));
  const r = Math.max(0, Math.min(rows - 1, y / (worldH / (rows - 1) || 1)));
  const c0 = Math.floor(c), r0 = Math.floor(r), c1 = Math.min(cols - 1, c0 + 1), r1 = Math.min(rows - 1, r0 + 1);
  const fx = c - c0, fy = r - r0;
  let s = 0, w = 0;
  const 足す = (rr, cc, k) => { const v = elevations[rr] && elevations[rr][cc]; if (k > 0 && Number.isFinite(v)) { s += v * k; w += k; } };
  足す(r0, c0, (1 - fx) * (1 - fy)); 足す(r0, c1, fx * (1 - fy)); 足す(r1, c0, (1 - fx) * fy); 足す(r1, c1, fx * fy);
  return w > 1e-9 ? s / w : NaN;
}
function roadSurfaceBuild(lines, terrain, worldW, worldH, opt) {
  const t0 = (typeof performance !== 'undefined' ? performance.now() : Date.now());
  const o = opt || {};
  const mpp = o.mpp > 0 ? o.mpp : 0.1;              // グリッド1pxの実寸（m）
  const 間隔 = (o.間隔m || 5) / mpp;                 // 網の点の間隔（グリッドpx）
  const 寄せ = (o.寄せm || 1) / mpp;                 // 同じ点とみなす距離
  const T字 = (o.T字m || 3) / mpp;                   // 線の端をほかの線の点へつなぐ距離
  const λ = (o.平滑m || 15) * (o.平滑m || 15) / (o.間隔m || 5);   // なめらかさ（隣との差の重み）
  const σ = o.外れm || 1.5;                          // データの外れ（法面）とみなす差
  const G = o.勾配 > 0 ? o.勾配 : 0.15;              // 勾配の上限
  if (!terrain || !terrain.elevations || !Array.isArray(lines) || !lines.length) return null;
  // 1. 点と辺
  const X = [], Y = [], 線の = [], 端 = [], 元 = [], 点種 = [];
  const EA = [], EB = [], E種 = [], E幅 = [];
  for (let li = 0; li < lines.length; li++) {
    const L = lines[li]; const P = L && L.pts; if (!Array.isArray(P) || P.length < 2) continue;
    const 種 = L.トンネル ? 2 : (L.橋 ? 1 : 0), hw = L.半幅 > 0 ? L.半幅 : 1 / mpp;
    let 前 = X.length; X.push(P[0].x); Y.push(P[0].y); 線の.push(li); 端.push(1); 元.push(1); 点種.push(種);
    for (let i = 1; i < P.length; i++) {
      const a = P[i - 1], b = P[i], Lg = Math.hypot(b.x - a.x, b.y - a.y);
      // 【同じ位置が続く頂点は飛ばす・2026-12-05】長さ0の区間があると同じ位置に2つの点ができ、まとまらずに残っていた
      //   （実測: 上尾トンネルの線の終わりの頂点が2つ重なり、その2点を T字の辺がつないでトンネルの真ん中に地面の高さが入った）
      if (Lg < 1e-6 && o.長さ0も点にする !== true) { if (i === P.length - 1) 端[前] = 1; continue; }
      const n = Math.max(1, Math.min(2000, Math.ceil(Lg / 間隔)));
      for (let k = 1; k <= n; k++) {
        const id = X.length; X.push(a.x + (b.x - a.x) * k / n); Y.push(a.y + (b.y - a.y) * k / n); 線の.push(li);
        端.push(i === P.length - 1 && k === n ? 1 : 0); 元.push(k === n ? 1 : 0); 点種.push(種);
        EA.push(前); EB.push(id); E種.push(種); E幅.push(hw); 前 = id;
      }
    }
  }
  const N = X.length; if (!N) return null;
  // 2. 同じ位置の点をまとめる（線どうしのつなぎ目・タイルの境目）
  const 親 = new Int32Array(N); for (let i = 0; i < N; i++) 親[i] = i;
  const 根 = (i) => { while (親[i] !== i) { 親[i] = 親[親[i]]; i = 親[i]; } return i; };
  const 升 = new Map(), cs = Math.max(寄せ, 1e-6);
  const まとめ = { 元の点: 0, 途中の点: 0, 橋と道路の途中: 0, 立体交差でつながなかった: 0 };
  // 【立体交差はつながない・2026-12-05 ユーザー指摘のトンネル（上尾トンネル）で実測】
  //   平面で 1m 以内に来た点を全部まとめていたので、トンネルの上を通る道路の点とトンネルの点がまとまり、
  //   トンネルの真ん中が地上の道路の高さに引っ張られていた（入口 33m・53m なのに真ん中が 82m）。
  //   本当のつなぎ目は「線の端（交差点・タイルの境目）」か「同じ線の頂点を共有する所」。
  //   まとめるのは ①どちらかが線の端 ②両方とも元の頂点で、種類（普通・橋・トンネル）が同じ ときだけ。
  //   刻んで足した点どうし・種類の違う途中の点どうしはまとめない（立体交差）。旗 o.立体交差もつなぐ === true で従来（陽性対照）。
  const つなげる = (i, j) => {
    if (o.立体交差もつなぐ === true) return true;
    if (端[i] || 端[j]) return true;
    if (元[i] && 元[j] && 点種[i] === 点種[j]) return true;
    まとめ.立体交差でつながなかった++; return false;
  };
  const 鍵 = (cx, cy) => cx * 73856093 ^ cy * 19349663;
  for (let i = 0; i < N; i++) {
    const cx = Math.floor(X[i] / cs), cy = Math.floor(Y[i] / cs); let 合 = -1;
    // 【近くの点は全部まとめる・2026-12-05】従来は最初に見つかった1点だけとまとめ、同じ位置の3つ目の点が残ることがあった
    const 全部 = o.立体交差もつなぐ !== true;
    for (let dx = -1; dx <= 1 && (全部 || 合 < 0); dx++) for (let dy = -1; dy <= 1 && (全部 || 合 < 0); dy++) {
      const a = 升.get(鍵(cx + dx, cy + dy)); if (!a) continue;
      for (const j of a) if (線の[j] !== 線の[i] && Math.hypot(X[j] - X[i], Y[j] - Y[i]) <= 寄せ && つなげる(i, j)) {
        if (全部 && 合 >= 0 && 根(j) !== 根(i)) { 親[根(j)] = 根(i); continue; }
        合 = j; if (!全部) break; else 親[根(i)] = 根(合); }
    }
    if (合 >= 0) {
      親[根(i)] = 根(合);
      // 観測: どんな点どうしをまとめたか（製品は読まない）
      const 途中 = !元[i] || !元[合], 種違い = 点種[i] !== 点種[合], 端どうし = 端[i] || 端[合];
      if (途中) まとめ.途中の点++; else まとめ.元の点++;
      if (種違い && !端どうし) まとめ.橋と道路の途中++;
    }
    const k = 鍵(cx, cy); let a = 升.get(k); if (!a) 升.set(k, a = []); a.push(i);
  }
  // 線の端がほかの線の途中に来る（T字）ときは、いちばん近い点へ辺を足す
  // 根ごとに、まとまった線の数（2以上＝ほかの線とつながっている）
  const 合流 = new Int32Array(N);
  { const 見た = new Map(); for (let i = 0; i < N; i++) { const r = 根(i); let S2 = 見た.get(r); if (!S2) 見た.set(r, S2 = new Set()); S2.add(線の[i]); }
    for (const [r, S2] of 見た) 合流[r] = S2.size; }
  {
    const 升2 = new Map(), c2 = Math.max(T字, 1e-6);
    for (let i = 0; i < N; i++) { const k = 鍵(Math.floor(X[i] / c2), Math.floor(Y[i] / c2)); let a = 升2.get(k); if (!a) 升2.set(k, a = []); a.push(i); }
    for (let i = 0; i < N; i++) {
      if (!端[i]) continue;
      // 【立体交差・2026-12-05】タイルの境目で切れた線の端（続きの線とまとまった点）は本当の行き止まりではないので T字にしない。
      //   種類の違う線（トンネル・橋と普通の道路）へも T字でつながない（上を通る道路にトンネルの端を引っ張らない）。
      if (o.立体交差もつなぐ !== true && 合流[根(i)] > 1) continue;
      const cx = Math.floor(X[i] / c2), cy = Math.floor(Y[i] / c2); let 最 = -1, 最d = T字;
      for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
        const a = 升2.get(鍵(cx + dx, cy + dy)); if (!a) continue;
        for (const j of a) { if (線の[j] === 線の[i] || 根(j) === 根(i)) continue; if (o.立体交差もつなぐ !== true && 点種[j] !== 点種[i]) continue; const d = Math.hypot(X[j] - X[i], Y[j] - Y[i]); if (d < 最d) { 最d = d; 最 = j; } }
      }
      // T字の辺の種類はつないだ線の種類（従来は常に普通＝トンネル・橋どうしの T字で中の点に地面の高さが入った）
      if (最 >= 0) { EA.push(i); EB.push(最); E種.push(o.立体交差もつなぐ === true ? 0 : 点種[i]); E幅.push(Math.min(...[EA.length - 1].map(() => 1 / mpp))); }
    }
  }
  // 根で番号を詰める
  const 新 = new Int32Array(N).fill(-1); let M = 0;
  for (let i = 0; i < N; i++) { const r = 根(i); if (新[r] < 0) 新[r] = M++; 新[i] = 新[r]; }
  const PX = new Float64Array(M), PY = new Float64Array(M), 数 = new Uint16Array(M);
  for (let i = 0; i < N; i++) { const v = 新[i]; PX[v] += X[i]; PY[v] += Y[i]; 数[v]++; }
  for (let v = 0; v < M; v++) { PX[v] /= 数[v] || 1; PY[v] /= 数[v] || 1; }
  // 辺（同じ点どうしは捨てる）・隣の表
  const A = [], B = [], 長 = [], 種 = [], 幅 = [];
  for (let e = 0; e < EA.length; e++) {
    const a = 新[EA[e]], b = 新[EB[e]]; if (a === b) continue;
    A.push(a); B.push(b); 種.push(E種[e]); 幅.push(E幅[e]);
    長.push(Math.max(0.2, Math.hypot(PX[a] - PX[b], PY[a] - PY[b]) * mpp));
  }
  const 隣始 = new Int32Array(M + 1); for (let e = 0; e < A.length; e++) { 隣始[A[e] + 1]++; 隣始[B[e] + 1]++; }
  for (let v = 0; v < M; v++) 隣始[v + 1] += 隣始[v];
  const 隣 = new Int32Array(隣始[M]), 隣辺 = new Int32Array(隣始[M]), 詰 = 隣始.slice(0, M);
  for (let e = 0; e < A.length; e++) { 隣[詰[A[e]]] = B[e]; 隣辺[詰[A[e]]++] = e; 隣[詰[B[e]]] = A[e]; 隣辺[詰[B[e]]++] = e; }
  // 3. データ: 橋・トンネルの中の点（つながる辺がすべて橋かトンネル）は使わない
  const D = new Float64Array(M), 有 = new Uint8Array(M);
  let 橋の点 = 0;
  for (let v = 0; v < M; v++) {
    let 普通 = false; for (let k = 隣始[v]; k < 隣始[v + 1]; k++) if (種[隣辺[k]] === 0) { 普通 = true; break; }
    if (隣始[v] === 隣始[v + 1]) 普通 = true;
    const z = terrainRawZ(terrain, worldW, worldH, PX[v], PY[v]);
    D[v] = z;
    if (普通 && Number.isFinite(z)) 有[v] = 1; else 橋の点++;
  }
  // データの無いまとまりに、データのある隣が1つも無ければ地面の高さを使う（範囲の端で切れた橋など）
  {
    const 見 = new Uint8Array(M);
    for (let v = 0; v < M; v++) {
      if (有[v] || 見[v]) continue;
      const 列 = [v]; 見[v] = 1; let 境 = false;
      for (let q = 0; q < 列.length; q++) { const u = 列[q];
        for (let k = 隣始[u]; k < 隣始[u + 1]; k++) { const w = 隣[k]; if (有[w]) { 境 = true; continue; } if (!見[w]) { 見[w] = 1; 列.push(w); } } }
      if (!境) for (const u of 列) if (Number.isFinite(D[u])) { 有[u] = 1; 橋の点--; }
    }
  }
  // 4. 解く（ガウス・ザイデル）。データの点は「データに近い＋隣となめらか」、無い点は隣の平均（＝直線でつなぐ）
  const Z = new Float64Array(M), W = new Float64Array(M);
  let 平均 = 0, 平均n = 0; for (let v = 0; v < M; v++) if (有[v]) { 平均 += D[v]; 平均n++; }
  平均 = 平均n ? 平均 / 平均n : 0;
  for (let v = 0; v < M; v++) { Z[v] = 有[v] ? D[v] : 平均; W[v] = 有[v] ? 1 : 0; }
  // 無い点の初めの値は近いデータの点から（収束を速くする）
  {
    const 列 = []; const 済 = new Uint8Array(M);
    for (let v = 0; v < M; v++) if (有[v]) { 列.push(v); 済[v] = 1; }
    for (let q = 0; q < 列.length; q++) { const u = 列[q]; for (let k = 隣始[u]; k < 隣始[u + 1]; k++) { const w = 隣[k]; if (!済[w]) { 済[w] = 1; Z[w] = Z[u]; 列.push(w); } } }
  }
  const 係 = new Float64Array(隣.length); for (let k = 0; k < 隣.length; k++) 係[k] = λ / 長[隣辺[k]];
  const 一周 = (重みも) => {
    let 最大 = 0;
    for (let v = 0; v < M; v++) {
      let s = 有[v] ? W[v] * D[v] : 0, w = W[v];
      for (let k = 隣始[v]; k < 隣始[v + 1]; k++) { const c = 係[k]; s += c * Z[隣[k]]; w += c; }
      if (w > 0) { const nz = s / w, dz = Math.abs(nz - Z[v]); if (dz > 最大) 最大 = dz; Z[v] = nz; }
    }
    if (重みも) for (let v = 0; v < M; v++) if (有[v]) { const r = (D[v] - Z[v]) / σ; W[v] = 1 / (1 + r * r); }
    return 最大;
  };
  const 回 = o.回 || 120;
  // 1周で動いた量が 1mm を切ったら次の段へ（同じ答えのまま速く）
  for (let 段 = 0; 段 < 4; 段++) { for (let i = 0; i < 回; i++) if (一周(false) < 0.001) break; 一周(true); }
  // データの無い点だけもう少し回す（長い橋を直線に近づける）
  { const 無 = []; for (let v = 0; v < M; v++) if (!有[v]) 無.push(v);
    for (let i = 0; i < 600 && 無.length; i++) { let 最大 = 0; for (const v of 無) {
      let s = 0, w = 0; for (let k = 隣始[v]; k < 隣始[v + 1]; k++) { const c = 1 / 長[隣辺[k]]; s += c * Z[隣[k]]; w += c; }
      if (w > 0) { const nz = s / w; if (Math.abs(nz - Z[v]) > 最大) 最大 = Math.abs(nz - Z[v]); Z[v] = nz; } }
      if (最大 < 0.0005) break; } }
  // 【一本道の橋・トンネルは両端を道のりで直線に結ぶ・2026-12-05】上の繰り返しは長い橋・トンネル（700m）では収まりきらず、
  //   直線から 1m ほどずれた（入口 0m・30m で 1/4 の点が 6.4m＝直線なら 7.5m）。データの無い点のまとまりが
  //   「枝分かれの無い一本道で、両端がデータのある点につながる」ときは、道のりで比例配分した高さにする（答えは同じ・正確）。
  //   枝分かれがある・端が1つしか無いまとまりは上の結果のまま。旗 o.一本道は直線 === false で従来（陽性対照）。
  if (o.一本道は直線 !== false) {
    const 見 = new Uint8Array(M);
    for (let v0 = 0; v0 < M; v0++) {
      if (有[v0] || 見[v0]) continue;
      const C = [v0]; 見[v0] = 1; const 境 = []; let 一本 = true;
      for (let q = 0; q < C.length; q++) { const u = C[q];
        if (隣始[u + 1] - 隣始[u] > 2) 一本 = false;
        for (let k = 隣始[u]; k < 隣始[u + 1]; k++) { const w = 隣[k];
          if (有[w]) 境.push({ u, w, e: 隣辺[k] }); else if (!見[w]) { 見[w] = 1; C.push(w); } } }
      if (!一本 || 境.length !== 2 || 境[0].w === 境[1].w) continue;
      const 道 = [], 距 = []; let 前 = 境[0].w, 今 = 境[0].u, s = 長[境[0].e], 安全 = 0;
      while (安全++ <= C.length) {
        道.push(今); 距.push(s);
        if (今 === 境[1].u) { s += 長[境[1].e]; break; }
        let 次 = -1, 次辺 = -1;
        for (let k = 隣始[今]; k < 隣始[今 + 1]; k++) { const w = 隣[k]; if (w !== 前 && !有[w]) { 次 = w; 次辺 = 隣辺[k]; break; } }
        if (次 < 0) { 道.length = 0; break; }
        s += 長[次辺]; 前 = 今; 今 = 次;
      }
      if (道.length !== C.length || !(s > 0)) continue;
      const za = Z[境[0].w], zb = Z[境[1].w];
      for (let i = 0; i < 道.length; i++) Z[道[i]] = za + (zb - za) * 距[i] / s;
    }
  }
  // 5. 勾配を上限に収める
  //   【2026-12-05】辺ごとに差を半分ずつ縮める形（60周）は、長い坂（例: 30% の坂を 200m）だと収まりきらず 22% 残った。
  //   上限の勾配で下から支える面（U＝どの点からも G×道のり 以上は離れない、いちばん高い面）と
  //   上から押さえる面（L＝いちばん低い面）を道のりで求め、その真ん中にする。
  //   どちらも勾配が G 以下なので真ん中も必ず G 以下。もともと G 以下の所は U＝L＝今の高さ＝変わらない。
  //   旗 o.勾配の収め方 === '辺ごと' で従来（陽性対照）。
  if (o.勾配の収め方 === '辺ごと') {
    for (let 周 = 0; 周 < 60; 周++) {
      let 変 = 0;
      for (let e = 0; e < A.length; e++) {
        const a = A[e], b = B[e], d = Z[b] - Z[a], lim = G * 長[e];
        if (Math.abs(d) > lim + 1e-6) { const x = (Math.abs(d) - lim) / 2 * Math.sign(d); Z[a] += x; Z[b] -= x; 変++; }
      }
      if (!変) break;
    }
  } else {
    // 道のりで広げる（ダイクストラ）。向き +1: U（小さい順に広げ min を取る）／ -1: L（大きい順・max）
    const 包む = (向き) => {
      const H = Float64Array.from(Z, z => 向き * z), 済 = new Uint8Array(M);
      const 山 = new Int32Array(M), 位 = new Int32Array(M).fill(-1); let n = 0;
      const 上へ = (i) => { const v = 山[i], h = H[v]; while (i > 0) { const p = (i - 1) >> 1; if (H[山[p]] <= h) break; 山[i] = 山[p]; 位[山[i]] = i; i = p; } 山[i] = v; 位[v] = i; };
      const 下へ = (i) => { const v = 山[i], h = H[v]; for (;;) { let c = 2 * i + 1; if (c >= n) break; if (c + 1 < n && H[山[c + 1]] < H[山[c]]) c++; if (H[山[c]] >= h) break; 山[i] = 山[c]; 位[山[i]] = i; i = c; } 山[i] = v; 位[v] = i; };
      for (let v = 0; v < M; v++) { 山[n] = v; 位[v] = n; n++; }
      for (let i = (n >> 1) - 1; i >= 0; i--) 下へ(i);
      while (n > 0) {
        const u = 山[0]; 済[u] = 1; n--; if (n > 0) { 山[0] = 山[n]; 位[山[0]] = 0; 下へ(0); } 位[u] = -1;
        for (let k = 隣始[u]; k < 隣始[u + 1]; k++) {
          const w = 隣[k]; if (済[w]) continue;
          const nh = H[u] + G * 長[隣辺[k]];
          if (nh < H[w]) { H[w] = nh; 上へ(位[w]); }
        }
      }
      return H;
    };
    const U = 包む(1), Lo = 包む(-1);
    for (let v = 0; v < M; v++) Z[v] = (U[v] - Lo[v]) / 2;   // U は +z、Lo は −(L) で持っている
  }
  // 6. 辺と引くための升目
  const 辺 = [];
  // 端が橋・トンネルにつながる点か（地面を合わせるとき、その端より先へは広げない＝橋の下の谷を埋めない）
  const 橋の端 = new Uint8Array(M);
  for (let e = 0; e < A.length; e++) if (種[e] !== 0) { 橋の端[A[e]] = 1; 橋の端[B[e]] = 1; }
  // 点ごとに、つながる辺の種類（ビット: 1<<種）。引く で「除いた種類の辺へ続く端より先」を切るのに使う
  const 端の種 = new Uint8Array(M);
  for (let e = 0; e < A.length; e++) { 端の種[A[e]] |= (1 << 種[e]); 端の種[B[e]] |= (1 << 種[e]); }
  for (let e = 0; e < A.length; e++) 辺.push({ ax: PX[A[e]], ay: PY[A[e]], bx: PX[B[e]], by: PY[B[e]], za: Z[A[e]], zb: Z[B[e]], hw: 幅[e], 種: 種[e],
    ea: !!橋の端[A[e]], eb: !!橋の端[B[e]], ka: 端の種[A[e]], kb: 端の種[B[e]] });
  const 升目 = Math.max(20 / mpp, 1e-6), 表 = new Map(), 余白 = (o.余白m || 8) / mpp;
  辺.forEach((g, i) => {
    const r = g.hw + 余白;
    const x0 = Math.floor((Math.min(g.ax, g.bx) - r) / 升目), x1 = Math.floor((Math.max(g.ax, g.bx) + r) / 升目);
    const y0 = Math.floor((Math.min(g.ay, g.by) - r) / 升目), y1 = Math.floor((Math.max(g.ay, g.by) + r) / 升目);
    for (let cx = x0; cx <= x1; cx++) for (let cy = y0; cy <= y1; cy++) { const k = 鍵(cx, cy); let a = 表.get(k); if (!a) 表.set(k, a = []); a.push(i); }
  });
  // 引く: いちばん近い辺（中心線から 半幅＋余白px 以内）の高さ。無ければ null
  //   種の条件 … 辺の種類（0 通常・1 橋・2 トンネル）で絞る（省くと全部）
  //   端の先を切る … 種の条件で除いた種類の辺へ続く端より先（0.5m を超えて先）の点には、その辺を使わない。
  //     トンネルを除いて引いても、トンネルの入口で終わる手前の道路の辺が、入口より先（トンネルの上）の点に入口の高さを渡していた
  //     （地面を道路に合わせる terrainConformRoads の「橋・トンネルの端より先は触らない」と同じ考え）
  const 先の許し = 0.5 / mpp;
  const 引く = (x, y, 余白px, 種の条件, 端の先を切る) => {
    const a = 表.get(鍵(Math.floor(x / 升目), Math.floor(y / 升目))); if (!a) return null;
    let 最 = null, 最d = Infinity;
    let 除く種 = 0;
    if (端の先を切る && 種の条件 != null) for (let k = 0; k < 3; k++) if (!種の条件(k)) 除く種 |= (1 << k);
    for (const i of a) {
      const g = 辺[i]; if (種の条件 != null && !種の条件(g.種)) continue;
      const vx = g.bx - g.ax, vy = g.by - g.ay, L2 = vx * vx + vy * vy;
      if (除く種 && L2 > 0) {
        const L = Math.sqrt(L2), s = ((x - g.ax) * vx + (y - g.ay) * vy) / L;
        if ((s < -先の許し && (g.ka & 除く種)) || (s > L + 先の許し && (g.kb & 除く種))) continue;
      }
      const t = L2 > 0 ? Math.max(0, Math.min(1, ((x - g.ax) * vx + (y - g.ay) * vy) / L2)) : 0;
      const ex = x - (g.ax + vx * t), ey = y - (g.ay + vy * t), d2 = ex * ex + ey * ey, lim = g.hw + 余白px;
      if (d2 <= lim * lim && d2 < 最d) { 最d = d2; const L = Math.sqrt(L2) || 1; 最 = { z: g.za + (g.zb - g.za) * t, d: Math.sqrt(d2), hw: g.hw, 種: g.種, ux: vx / L, uy: vy / L }; }
    }
    return 最;
  };
  const ms = Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0);
  // 観測（製品は読まない）: 橋・トンネルにつながる点のうち地面の高さを使う点（入口のはず）
  const 橋トンネルの端 = [];
  for (let v = 0; v < M && 橋トンネルの端.length < 200; v++) {
    if (!有[v]) continue; const 種ら = new Set(); for (let k = 隣始[v]; k < 隣始[v + 1]; k++) 種ら.add(種[隣辺[k]]);
    if (種ら.has(1) || 種ら.has(2)) 橋トンネルの端.push({ x: +PX[v].toFixed(1), y: +PY[v].toFixed(1), 種: [...種ら], 次数: 隣始[v + 1] - 隣始[v] });
  }
  return { 辺, 点の数: M, 橋の点, ms, 引く, 升目, mpp, まとめ, 橋トンネルの端 };
}
// 地面を道路に合わせる（道路の上は道路の高さ・その外 余白 は元の地面へなめらかに戻す）。橋・トンネルの下の地面は触らない。
//   元の行は書き換えず、変える行だけ写して差し替える（大きな地形でも全部は写さない）。点が多すぎるときは何もしない（null）。
function terrainConformRoads(terrain, worldW, worldH, net, opt) {
  if (!terrain || !terrain.elevations || !net || !net.辺 || !net.辺.length) return null;
  const o = opt || {};
  const { cols, rows, elevations } = terrain;
  if (cols * rows > (o.点の上限 || 9e6)) return null;
  const mpp = net.mpp || 0.1, cw = worldW / (cols - 1), ch = worldH / (rows - 1);
  const 余白 = (o.余白m || 6) / mpp;
  const 重 = new Float32Array(cols * rows), 高 = new Float32Array(cols * rows), 距 = new Float32Array(cols * rows).fill(Infinity);
  for (const g of net.辺) {
    if (g.種 !== 0) continue;
    const 内 = g.hw + 0.5 * Math.max(cw, ch), 外 = Math.max(内 + Math.max(cw, ch), g.hw + 余白);
    const c0 = Math.max(0, Math.floor((Math.min(g.ax, g.bx) - 外) / cw)), c1 = Math.min(cols - 1, Math.ceil((Math.max(g.ax, g.bx) + 外) / cw));
    const r0 = Math.max(0, Math.floor((Math.min(g.ay, g.by) - 外) / ch)), r1 = Math.min(rows - 1, Math.ceil((Math.max(g.ay, g.by) + 外) / ch));
    const vx = g.bx - g.ax, vy = g.by - g.ay, L2 = vx * vx + vy * vy;
    for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) {
      const x = c * cw, y = r * ch;
      const t = L2 > 0 ? Math.max(0, Math.min(1, ((x - g.ax) * vx + (y - g.ay) * vy) / L2)) : 0;
      if ((t <= 0 && g.ea) || (t >= 1 && g.eb)) continue;   // 橋・トンネルの端より先（橋の下）は触らない
      const ex = x - (g.ax + vx * t), ey = y - (g.ay + vy * t), d2 = ex * ex + ey * ey;
      if (d2 >= 外 * 外) continue;
      const d = Math.sqrt(d2);
      let w = d <= 内 ? 1 : 1 - (d - 内) / (外 - 内); w = w * w * (3 - 2 * w);
      const i = r * cols + c;
      if (w > 重[i] + 1e-6 || (Math.abs(w - 重[i]) <= 1e-6 && d < 距[i])) { 重[i] = w; 高[i] = g.za + (g.zb - g.za) * t; 距[i] = d; }
    }
  }
  // 【塗る面の形でも合わせる・2026-12-06 ユーザー指摘「沈んでいる道は相変わらず描写されていないか？道路の縁も一緒に改善しないとダメだろ」】
  //   中心線の幅（幅員の区分）だけで合わせると、縁の線から作った実際の幅の塗り（道路の面・道路の縁の帯）の端が合わせた範囲の外に出て、
  //   塗りが地面に沈んだり浮いたりした（実測・犬飼: 塗りの点の 約7% が地面より 1m 以上沈む・最大 17.7m。崖のような暗い面が出る）。
  //   塗る面そのもの（o.面ら＝[{輪ら, 高さ(x,y)→m|null}]・形は gsiPaintRings）の中と、その外 半升目 は重み 1、その外 余白 はなめらかに戻す。
  //   高さは面ごとの引き方（null なら触らない＝橋の区間など）。中は行ごとに輪の辺との交点で偶奇に塗る（穴は抜ける）
  let 面で = 0; const 重c = new Float32Array(cols * rows), 高c = new Float32Array(cols * rows), 距c = new Float32Array(cols * rows).fill(Infinity);
  if (Array.isArray(o.面ら) && o.面ら.length) {
    // 内r: 縁の外 半升目までを道路の高さにする（o.縁の外の升目 で変えられる）。
    //   1.5 升目（縁の点の4つの格子点を全部そろえる幅）も試したが、道路のすぐ脇から立ち上がる斜面を 7.5m 削って
    //   15〜20m の壁ができ、地面を 10m 以上変えた点が 564（半升目では 137）になった。縁の見た目は半升目と同じだった（実測・犬飼）。
    //   半升目で縁がギザギザにならないのは、縁の外の格子点の高さを「いちばん近い縁の点の高さ」にしているため（下）
    const cell = Math.max(cw, ch), 内r = (Number.isFinite(o.縁の外の升目) ? o.縁の外の升目 : 0.5) * cell, 外r = Math.max(内r + cell, 余白);
    // z を渡せばその高さ、渡さなければ f.高さ(x, y)。f.下げるだけ＝その面は地面を削るだけ（盛らない）。
    //   橋の面に使う: 橋の下の谷は触らず、橋台のまわりで橋の床より高い地面だけを床の高さまで削る（床の端が斜面に埋まらないように）
    //   削るだけの面は別の控え（重c・高c・距c）に入れ、通常の合わせの後で「その高さより高い所だけ削る」をかける
    //   （同じ控えに入れると、削るだけの面が格子点を取って、通常の道路の高さに合わせる処理がその点に届かなかった・実測: 橋の端のそばで地面が 10m 下がった）
    const 置く = (i, x, y, w, d, f, zz) => {
      const c = !!f.下げるだけ, W = c ? 重c : 重, D = c ? 距c : 距;
      if (!(w > W[i] + 1e-6 || (Math.abs(w - W[i]) <= 1e-6 && d < D[i]))) return;
      const z = zz != null ? zz : f.高さ(x, y); if (!Number.isFinite(z)) return;
      W[i] = w; (c ? 高c : 高)[i] = z; D[i] = d; 面で++;
    };
    for (const f of o.面ら) {
      const RS = f && f.輪ら; if (!RS || !RS.length || typeof f.高さ !== 'function') continue;
      let xa = Infinity, xb = -Infinity, ya = Infinity, yb = -Infinity;
      for (const R of RS) for (const q of R) { if (q.x < xa) xa = q.x; if (q.x > xb) xb = q.x; if (q.y < ya) ya = q.y; if (q.y > yb) yb = q.y; }
      if (!Number.isFinite(xa)) continue;
      // 中（偶奇）
      const ra = Math.max(0, Math.ceil(ya / ch)), rb = Math.min(rows - 1, Math.floor(yb / ch));
      for (let r = ra; r <= rb; r++) {
        const y = r * ch, xs = [];
        for (const R of RS) for (let k = 0, n = R.length; k < n; k++) { const p = R[k], q = R[(k + 1) % n];
          if ((p.y <= y) !== (q.y <= y)) xs.push(p.x + (y - p.y) * (q.x - p.x) / (q.y - p.y)); }
        if (xs.length < 2) continue;
        xs.sort((a, b) => a - b);
        for (let k = 0; k + 1 < xs.length; k += 2) {
          const c0 = Math.max(0, Math.ceil(xs[k] / cw)), c1 = Math.min(cols - 1, Math.floor(xs[k + 1] / cw));
          for (let c = c0; c <= c1; c++) 置く(r * cols + c, c * cw, y, 1, 0, f);
        }
      }
      // 縁の外（辺を短く刻んで近くの升目だけ見る）。高さは**いちばん近い縁の点の高さ**（刻んだ両端の高さを直線で結ぶ）。
      //   格子点の場所で中心線から引くと、高さの違う2本の道路に挟まれた所（二股の間の土地を囲む道路の縁など）で、
      //   格子点ごとに近い中心線が入れ替わって高さが上下し、塗りの縁がギザギザになった（実測・犬飼の二股: 17m と 30m が交互）
      for (const R of RS) for (let k = 0, n = R.length; k < n; k++) {
        const p = R[k], q = R[(k + 1) % n], L = Math.hypot(q.x - p.x, q.y - p.y), m = Math.max(1, Math.ceil(L / (2 * cell)));
        let zb0 = f.高さ(p.x, p.y);
        for (let s = 0; s < m; s++) {
          const ax = p.x + (q.x - p.x) * s / m, ay = p.y + (q.y - p.y) * s / m, bx = p.x + (q.x - p.x) * (s + 1) / m, by = p.y + (q.y - p.y) * (s + 1) / m;
          const za = zb0, zb = f.高さ(bx, by); zb0 = zb;
          if (!Number.isFinite(za) && !Number.isFinite(zb)) continue;
          const vx = bx - ax, vy = by - ay, L2 = vx * vx + vy * vy;
          const c0 = Math.max(0, Math.floor((Math.min(ax, bx) - 外r) / cw)), c1 = Math.min(cols - 1, Math.ceil((Math.max(ax, bx) + 外r) / cw));
          const r0 = Math.max(0, Math.floor((Math.min(ay, by) - 外r) / ch)), r1 = Math.min(rows - 1, Math.ceil((Math.max(ay, by) + 外r) / ch));
          for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) {
            const x = c * cw, y = r * ch;
            const t = L2 > 0 ? Math.max(0, Math.min(1, ((x - ax) * vx + (y - ay) * vy) / L2)) : 0;
            const ex = x - (ax + vx * t), ey = y - (ay + vy * t), d = Math.sqrt(ex * ex + ey * ey);
            if (d >= 外r) continue;
            let w = d <= 内r ? 1 : 1 - (d - 内r) / (外r - 内r); w = w * w * (3 - 2 * w);
            const zz = !Number.isFinite(za) ? zb : (!Number.isFinite(zb) ? za : za + (zb - za) * t);
            置く(r * cols + c, x, y, w, d, f, zz);
          }
        }
      }
    }
  }
  // 【橋・トンネルのほうが近い裾は触らない・2026-12-05】橋の手前で終わる道路の1つ前の辺も、端を丸く広げるので
  //   橋の横（谷の上）まで裾が届いていた（実測: 橋の端から 2マス先まで谷の地面を持ち上げた）。
  //   裾（道路の面の外）は、いちばん近い道路が橋・トンネルなら触らない。道路の面の上（重み1）は触る（橋の下をくぐる道路は合わせる）。
  //   旗 o.橋の裾は触らない === false で従来（陽性対照）。
  let 距橋 = null;
  if (o.橋の裾は触らない !== false) {
    for (const g of net.辺) {
      if (g.種 === 0) continue;
      if (!距橋) 距橋 = new Float32Array(cols * rows).fill(Infinity);
      const 外 = Math.max(g.hw + 0.5 * Math.max(cw, ch) + Math.max(cw, ch), g.hw + 余白);
      const c0 = Math.max(0, Math.floor((Math.min(g.ax, g.bx) - 外) / cw)), c1 = Math.min(cols - 1, Math.ceil((Math.max(g.ax, g.bx) + 外) / cw));
      const r0 = Math.max(0, Math.floor((Math.min(g.ay, g.by) - 外) / ch)), r1 = Math.min(rows - 1, Math.ceil((Math.max(g.ay, g.by) + 外) / ch));
      const vx = g.bx - g.ax, vy = g.by - g.ay, L2 = vx * vx + vy * vy;
      for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) {
        const i = r * cols + c; if (!(重[i] > 0)) continue;
        const x = c * cw, y = r * ch;
        const t = L2 > 0 ? Math.max(0, Math.min(1, ((x - g.ax) * vx + (y - g.ay) * vy) / L2)) : 0;
        const ex = x - (g.ax + vx * t), ey = y - (g.ay + vy * t), d = Math.sqrt(ex * ex + ey * ey);
        if (d < 距橋[i]) 距橋[i] = d;
      }
    }
  }
  let 変えた = 0, 最大 = 0, 最大の所 = null, 橋の裾 = 0; const 段 = [0, 0, 0]; const 新 = elevations.slice(); const 写した = new Uint8Array(rows);
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    const i = r * cols + c; if (!(重[i] > 0) && !(重c[i] > 0)) continue;
    const v = elevations[r] && elevations[r][c]; if (!Number.isFinite(v)) continue;
    let nv = v;
    if (重[i] > 0) { if (距橋 && 重[i] < 1 - 1e-6 && 距橋[i] < 距[i]) 橋の裾++; else nv = v + 重[i] * (高[i] - v); }
    // 橋の面: 床より高い所だけ削る（橋の下の谷は盛らない）
    if (重c[i] > 0 && nv > 高c[i]) nv = nv + 重c[i] * (高c[i] - nv);
    if (Math.abs(nv - v) < 1e-3) continue;
    if (!写した[r]) { 新[r] = (elevations[r] && elevations[r].slice) ? elevations[r].slice() : Array.from(elevations[r] || []); 写した[r] = 1; }
    新[r][c] = nv; 変えた++; const dz = Math.abs(nv - v);
    if (dz > 2) 段[0]++; if (dz > 5) 段[1]++; if (dz > 10) 段[2]++;
    if (dz > 最大) { 最大 = dz; 最大の所 = { x: +(c * cw).toFixed(1), y: +(r * ch).toFixed(1), 元: +v.toFixed(2), 後: +nv.toFixed(2) }; }
  }
  return Object.assign({}, terrain, { elevations: 新, 道路で均した: { 点: 変えた, 最大m: +最大.toFixed(2), 最大の所, 橋の裾で触らなかった: 橋の裾, 塗りの形: Array.isArray(o.面ら) && o.面ら.length > 0, 面で置いた: 面で, '2m超': 段[0], '5m超': 段[1], '10m超': 段[2] } });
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

// 細かい地形の升（nc×nr 点の間の (nc-1)×(nr-1) 升）のうち、真ん中が形の中にある升を行ごとの区間で返す（形が無ければ全部）。
//   行 j の区間は [[i0, i1], …]（両端を含む）。terrainFineMesh・terrainFineChunks・terrainFineShadeTex が同じ決め方を使う（3つで食い違わない）
function _fineRowSpans(nc, nr, 升W, 升H, 形) {
  let 面 = 0;
  const 区間 = new Array(Math.max(0, nr - 1));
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
  return { 区間, 面 };
}

// ══ 標高の強調を地面の高低差から決める（「自動」）・2026-12-02 ユーザー指示「取り込み当初の初期の設定がおかしい」→「範囲の高低差で自動」══
// 【なぜ】既定の強調 1（実寸）だと、埋立地のように高低差が数mしかない範囲は、範囲の幅（数km）に比べて高さが 0.1% 程度しかなく、
//   ほぼ平らな板に見えた（大分・日本製鉄あたり 約8.7km で陸の9割が高さ約1m の幅に収まる）。山のある範囲は 1 のままで十分起伏が見える。
// 【決め方】高低差 R＝標高の 1%〜99% 点の差（とびぬけた点に引っぱられない）。範囲の長い辺 W（m）に対して、
//   高さが W の 目標（既定 1.5%）に見える倍率＝目標×W÷R を四捨五入し、1〜10 に収める（設定の幅と同じ）。
//   例: 大分の埋立地（W 8.7km・R 約10m）→ 10／熊本城（W 約2km・R 約35m）→ 1／狭い範囲（W 560m・R 5m）→ 2
// 戻り: { 倍率, 高低差m, 幅m }（地面が無い・読めないときは 倍率 1）
function terrainExagAuto(terrain, widthM, heightM, 目標) {
  const W = Math.max(Number(widthM) || 0, Number(heightM) || 0);
  if (!terrain || !terrain.elevations || !(terrain.rows >= 2) || !(terrain.cols >= 2) || !(W > 0)) return { 倍率: 1, 高低差m: 0, 幅m: W };
  const t = Number.isFinite(目標) && 目標 > 0 ? 目標 : 0.015;
  const { rows, cols, elevations } = terrain;
  const sr = Math.max(1, Math.floor(rows / 200)), sc = Math.max(1, Math.floor(cols / 200));
  const v = [];
  for (let r = 0; r < rows; r += sr) { const R = elevations[r]; if (!R) continue; for (let c = 0; c < cols; c += sc) { const z = R[c]; if (Number.isFinite(z)) v.push(z); } }
  if (v.length < 4) return { 倍率: 1, 高低差m: 0, 幅m: W };
  v.sort((a, b) => a - b);
  const q = (p) => v[Math.min(v.length - 1, Math.max(0, Math.round((v.length - 1) * p)))];
  const 高低差 = Math.max(0, q(0.99) - q(0.01));
  const 倍率 = 高低差 > 1e-6 ? Math.max(1, Math.min(10, Math.round(t * W / 高低差))) : 10;
  return { 倍率, 高低差m: +高低差.toFixed(2), 幅m: Math.round(W) };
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
  // 三角形の番号。形が四角でなければ、行ごとに「升の真ん中の高さの横線」と形の辺の交わりから内側の区間を出す（_fineRowSpans）
  const 形 = Array.isArray(opts.形) && opts.形.length >= 3 ? opts.形 : null;
  const { 区間, 面 } = _fineRowSpans(nc, nr, cellW * st, cellH * st, 形);
  // opts.番号なし … 三角形の番号を作らない（呼ぶ側が terrainFineChunks で段ごとの番号を作るとき。同じ大きさの番号を2つ持たない）
  if (opts.番号なし) return { pos, 明, t: tA, idx: null, nc, nr, step: st, z範囲: [Number.isFinite(zlo) ? zlo : 0, Number.isFinite(zhi) ? zhi : 0], 頂点: n, 面 };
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

// ══ 細かい地形を「画面で見分けられる細かさ」で描くための番号・2026-12-01 ユーザー指示「回転してないときの画質でかつ重くならないようにしろ」══
// 【なぜ】3次元図は平行投影なので、地面の1マスは画面のどこでも同じ大きさに写る。範囲全体を見ているとき 5m のマスは画面で1画素より小さく、
//   全部の点を描いても見た目は変わらないのに GPU の仕事だけ増える（広い範囲で 157万点）。
// 【作り】頂点は細かい地形のまま（GPU に置いたまま）。三角形の番号だけを「s 点おき」で作る（s = 1, 2, 4, …）。
//   さらに範囲を 64×64 マスの塊に分け、塊ごとに番号の位置と外接箱を持つ（画面の外の塊は描かない）。
//   どの塊も同じ s で描くので、塊の境目に隙間はできない（細かさの違う塊が隣り合わない）。
//   形（範囲の形）の内外は terrainFineMesh と同じ決め方（升の真ん中の高さの横線と形の辺の交わり）。s=1 なら terrainFineMesh の番号と同じ三角形になる。
// 戻り: { idx: Uint32Array（詰めた並びの番号）, 塊: [{ s0, n, 箱: [x0,y0,z0,x1,y1,z1] }], s, 面, src: Uint32Array（詰めた並び → 元の番号） }
// opts.覆う … 細かい升（真ん中が形の中）を1つでも含む粗い升を全部入れる（形の縁は描く側が細かい升ごとに切る＝terrainFineShadeTex の印。
//   陰影を画像で描くときに使う。粗い升の真ん中だけで決めると、縁で細かい升が描けずに欠ける）
function terrainFineChunks(M, 形, s, CH, opts) {
  if (!M || !M.pos || !(M.nc >= 2) || !(M.nr >= 2)) return null;
  const nc = M.nc, nr = M.nr, P = M.pos;
  s = Math.max(1, Math.round(s || 1));
  const 塊の辺 = Math.max(1, Math.round(CH || 64));
  const 升W = P[3] - P[0], 升H = P[nc * 3 + 1] - P[1];
  const NC = Math.ceil((nc - 1) / s), NR = Math.ceil((nr - 1) / s);
  const 列0 = (I) => I * s, 列1 = (I) => Math.min(I * s + s, nc - 1);
  const 行0 = (J) => J * s, 行1 = (J) => Math.min(J * s + s, nr - 1);
  const 形あり = Array.isArray(形) && 形.length >= 3;
  const 区間 = new Array(NR);
  let 面 = 0;
  const 覆う = !!(opts && opts.覆う) && 形あり && s > 1;
  const 細区間 = 覆う ? _fineRowSpans(nc, nr, 升W, 升H, 形).区間 : null;
  const 印I = 覆う ? new Uint8Array(NC) : null;
  for (let J = 0; J < NR; J++) {
    if (!形あり) { 区間[J] = [[0, NC - 1]]; 面 += NC; continue; }
    if (覆う) {
      印I.fill(0);
      for (let j = 行0(J); j < 行1(J); j++) for (const [i0, i1] of 細区間[j]) for (let I = Math.floor(i0 / s), I1 = Math.min(NC - 1, Math.floor(i1 / s)); I <= I1; I++) 印I[I] = 1;
      const R = [];
      for (let I = 0; I < NC; I++) if (印I[I]) { let I1 = I; while (I1 + 1 < NC && 印I[I1 + 1]) I1++; R.push([I, I1]); 面 += I1 - I + 1; I = I1; }
      区間[J] = R; continue;
    }
    const yc = (行0(J) + 行1(J)) / 2 * 升H;
    const xs = [];
    for (let a = 0, b = 形.length - 1; a < 形.length; b = a++) {
      const A = 形[a], B = 形[b];
      if ((A.y > yc) !== (B.y > yc)) xs.push(A.x + (yc - A.y) * (B.x - A.x) / (B.y - A.y));
    }
    xs.sort((u, w) => u - w);
    const R = [];
    for (let q = 0; q + 1 < xs.length; q += 2) {
      // 升の真ん中 (列0+列1)/2 × 升W が [xs[q], xs[q+1]] の中にある I（s=1 なら terrainFineMesh と同じ式）
      let I0 = Math.max(0, Math.ceil((xs[q] / 升W - s / 2) / s)), I1 = Math.min(NC - 1, Math.floor((xs[q + 1] / 升W - s / 2) / s));
      // 端の升は幅が狭いことがあるので、真ん中で確かめ直す
      while (I0 <= I1 && (列0(I0) + 列1(I0)) / 2 * 升W < xs[q]) I0++;
      while (I1 >= I0 && (列0(I1) + 列1(I1)) / 2 * 升W > xs[q + 1]) I1--;
      if (I1 >= I0) { R.push([I0, I1]); 面 += I1 - I0 + 1; }
    }
    区間[J] = R;
  }
  const 塊 = [];
  const cs = Math.max(1, Math.round(塊の辺 / s));
  // opts.裾 … 塊の縁（範囲の外周でない所）に、下へ垂らす帯（裾）を足す。塊ごとに違う段で描くと塊の境目で高さがずれて隙間が開くので、
  //   隙間を裾で隠す（地形の描き方の定石）。裾の点は元の点と同じ位置で、裾印 が 1（描く側が下へずらす）
  const 裾 = !!(opts && opts.裾);
  const 塊の数 = Math.ceil(NR / cs) * Math.ceil(NC / cs);
  const idx = new Uint32Array(面 * 6 + (裾 ? 塊の数 * 4 * cs * 6 : 0));
  let o = 0;
  // 【塊ごとに頂点を並べ直す（詰める）】番号が飛び飛びの頂点を指すと、番号の最小〜最大の間の頂点を全部処理する GPU・ドライバがある。
  //   塊で使う頂点を塊ごとに続けて並べ直し（塊の境目の頂点は両方の塊に入る＝少し増える）、番号を新しい並びで振る。
  //   src[新しい番号] = 元の番号（呼ぶ側が位置・色を src で拾い直す）
  const 詰める = true;
  const 印 = 詰める ? new Int32Array(nc * nr).fill(-1) : null, 新番 = 詰める ? new Int32Array(nc * nr) : null;
  const src = 詰める ? new Uint32Array(Math.min(nc * nr * 2, 面 * 4 + 16) + (裾 ? 塊の数 * 8 * (cs + 1) : 0)) : null;
  const 裾印 = 裾 ? new Uint8Array(src.length) : null;
  const 印2 = 裾 ? new Int32Array(nc * nr).fill(-1) : null, 新番2 = 裾 ? new Int32Array(nc * nr) : null;
  let nv = 0, 塊番 = 0;
  const 番 = 詰める ? ((k) => { if (印[k] !== 塊番) { 印[k] = 塊番; 新番[k] = nv; src[nv++] = k; } return 新番[k]; }) : ((k) => k);
  const 番裾 = (k) => { if (印2[k] !== 塊番) { 印2[k] = 塊番; 新番2[k] = nv; 裾印[nv] = 1; src[nv++] = k; } return 新番2[k]; };
  const 含む = (J, I) => { for (const [r0, r1] of 区間[J]) if (I >= r0 && I <= r1) return true; return false; };
  const 裾の辺 = (pA, pB) => { const a = 番(pA), b = 番(pB), a2 = 番裾(pA), b2 = 番裾(pB);
    idx[o++] = a; idx[o++] = b; idx[o++] = b2; idx[o++] = a; idx[o++] = b2; idx[o++] = a2; };
  const KCn = Math.ceil(NC / cs), KRn = Math.ceil(NR / cs);
  // opts.Z順 … 塊を Z 字の順（行と列の番号のビットを交互に並べた順）に並べる。4分割の木の1つの枝に入る塊が番号の続いた範囲になる
  //   （描く側が枝ごとに1回で描ける）。塊の鍵は Z 字の番号。位置[z] … Z 字の番号 z より前の塊の番号の数（枝の範囲を引く表）
  const Z順 = !!(opts && opts.Z順);
  let Zの辺 = 1; while (Zの辺 < Math.max(KRn, KCn)) Zの辺 *= 2;
  const 順 = [];
  if (Z順) { for (let z = 0; z < Zの辺 * Zの辺; z++) { let r = 0, c = 0; for (let b = 0; (1 << (2 * b)) <= z; b++) { c |= ((z >> (2 * b)) & 1) << b; r |= ((z >> (2 * b + 1)) & 1) << b; } if (r < KRn && c < KCn) 順.push([r, c, z]); } }
  else for (let r = 0; r < KRn; r++) for (let c = 0; c < KCn; c++) 順.push([r, c, r * KCn + c]);
  const 位置 = Z順 ? new Uint32Array(Zの辺 * Zの辺 + 1) : null;
  let 前のz = 0;
  for (const [KR, KC, 鍵z] of 順) {
    if (位置) { for (let z = 前のz; z <= 鍵z; z++) 位置[z] = o; 前のz = 鍵z + 1; }
    塊番++;
    const s0 = o, Ja = KR * cs, Jb = Math.min(NR, Ja + cs), Ia = KC * cs, Ib = Math.min(NC - 1, Ia + cs - 1);
    let zlo = Infinity, zhi = -Infinity;
    const zz = (k) => { const z = P[k * 3 + 2]; if (z < zlo) zlo = z; if (z > zhi) zhi = z; };
    for (let J = Ja; J < Jb; J++) {
      const j0 = 行0(J), j1 = 行1(J);
      for (const [r0, r1] of 区間[J]) {
        const i0s = Math.max(r0, Ia), i1s = Math.min(r1, Ib);
        for (let I = i0s; I <= i1s; I++) {
          const c0 = 列0(I), c1 = 列1(I);
          const a = j0 * nc + c0, b = j0 * nc + c1, d = j1 * nc + c0, c2 = j1 * nc + c1;
          zz(a); zz(b); zz(c2); zz(d);
          const na = 番(a), nb = 番(b), nc2 = 番(c2), nd = 番(d);
          idx[o++] = na; idx[o++] = nb; idx[o++] = nc2;
          idx[o++] = na; idx[o++] = nc2; idx[o++] = nd;
        }
      }
    }
    if (裾 && o > s0) {
      const jt = 行0(Ja), jb = 行1(Jb - 1), il = 列0(Ia), ir = 列1(Ib);
      if (jt > 0) for (let I = Ia; I <= Ib; I++) if (含む(Ja, I)) 裾の辺(jt * nc + 列0(I), jt * nc + 列1(I));
      if (jb < nr - 1) for (let I = Ia; I <= Ib; I++) if (含む(Jb - 1, I)) 裾の辺(jb * nc + 列0(I), jb * nc + 列1(I));
      if (il > 0) for (let J = Ja; J < Jb; J++) if (含む(J, Ia)) 裾の辺(行0(J) * nc + il, 行1(J) * nc + il);
      if (ir < nc - 1) for (let J = Ja; J < Jb; J++) if (含む(J, Ib)) 裾の辺(行0(J) * nc + ir, 行1(J) * nc + ir);
    }
    if (o > s0) 塊.push({ 鍵: 鍵z, s0, n: o - s0, 箱: [P[列0(Ia) * 3], P[行0(Ja) * nc * 3 + 1], zlo, P[列1(Ib) * 3], P[行1(Jb - 1) * nc * 3 + 1], zhi] });
  }
  if (位置) for (let z = 前のz; z < 位置.length; z++) 位置[z] = o;
  return { idx: o === idx.length ? idx : idx.subarray(0, o), 塊, s, 面, src: src ? src.subarray(0, nv) : null, 裾印: 裾印 ? 裾印.subarray(0, nv) : null, 位置, Zの辺 };
}
// terrainFineChunks の src で頂点の位置・色を並べ直す（詰めた並びにする）。幅 w は1点あたりの要素の数（位置 3・色 4）
function terrainGatherBySrc(arr, src, w) {
  if (!src) return arr;
  const out = new arr.constructor(src.length * w);
  for (let k = 0; k < src.length; k++) { const a = src[k] * w, b = k * w; for (let q = 0; q < w; q++) out[b + q] = arr[a + q]; }
  return out;
}

// 裾つきの位置（x, y, z, 裾印）を並べる（terrainFineChunks の src・裾印）。裾印が 1 の点は描く側が下へずらす
function terrainGatherPos4(P, src, 裾印) {
  const out = new Float32Array(src.length * 4);
  for (let k = 0; k < src.length; k++) { const a = src[k] * 3, b = k * 4; out[b] = P[a]; out[b + 1] = P[a + 1]; out[b + 2] = P[a + 2]; out[b + 3] = 裾印 ? 裾印[k] : 0; }
  return out;
}
// ══ 細かい地形の陰影を画像（GPU のテクスチャ）にする・2026-12-01 ユーザー指示「回転してないときの画質でかつ重くならないようにしろ」══
// 【なぜ】止まっているときの絵は、5m の升の三角形ごとの傾きで陰影をつける（土手の筋がはっきり出る・§59）。
//   網目を間引くと三角形が大きくなり、土手の筋が消える（実測: 1マス 1画素にそろえて間引いても細い筋が欠けた）。
//   陰影は光の向き（固定）と地面の傾きだけで決まり、カメラに依らないので、三角形ごとの明るさを1回だけ画像にして GPU に置けば、
//   形を描く網目を間引いても、画素ごとに「その画素が乗っている 5m の三角形の明るさ」を引いて塗れる（＝止まっているときと同じ陰影）。
// 【画像の中身】升 (i, j) ごとに1画素: R＝三角形1（(i,j)(i+1,j)(i+1,j+1)＝升の中で x ≥ y の側）の明るさ m・G＝三角形2（x < y の側）の明るさ m・
//   A＝升の真ん中が形の中なら 255（外は 0＝描く側が切る）。m は terrainGL.js の面ごとの陰影と同じ式（強さを掛ける前の 0〜1）。
//   幅＝陰影の基準（呼ぶ側が面ごとの陰影に渡す 幅 と同じ値）
// 戻り: { data: Uint8Array((nc-1)*(nr-1)*4), w: nc-1, h: nr-1, 外あり }
function terrainFineShadeTex(M, 形, 幅) {
  if (!M || !M.pos || !(M.nc >= 2) || !(M.nr >= 2)) return null;
  const nc = M.nc, nr = M.nr, P = M.pos, w = nc - 1, h = nr - 1;
  const 升W = P[3] - P[0], 升H = P[nc * 3 + 1] - P[1];
  const data = new Uint8Array(w * h * 4);
  const 平 = LIGHT[2], W2 = 2 * Math.max(1e-6, 幅 || 1e-6), Lx = LIGHT[0], Ly = LIGHT[1], Lz = LIGHT[2];
  // 三角形 (p,q,r) の明るさ: 法線＝(q−p)×(r−p) を上向きにそろえ、光との内積から m
  const 明 = (ax, ay, az, bx, by, bz, cx, cy, cz) => {
    const ux = bx - ax, uy = by - ay, uz = bz - az, vx = cx - ax, vy = cy - ay, vz = cz - az;
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const l = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1; if (nz < 0) { nx = -nx; ny = -ny; nz = -nz; }
    const b = Math.max(0, (nx * Lx + ny * Ly + nz * Lz) / l);
    const m = 0.5 + (b - 平) / W2;
    return m <= 0 ? 0 : m >= 1 ? 255 : Math.round(m * 255);
  };
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
    const a = (j * nc + i) * 3, b = a + 3, d = a + nc * 3, c = d + 3, o = (j * w + i) * 4;
    data[o] = 明(P[a], P[a + 1], P[a + 2], P[b], P[b + 1], P[b + 2], P[c], P[c + 1], P[c + 2]);
    data[o + 1] = 明(P[a], P[a + 1], P[a + 2], P[c], P[c + 1], P[c + 2], P[d], P[d + 1], P[d + 2]);
  }
  const 形あり = Array.isArray(形) && 形.length >= 3;
  let 外あり = false;
  if (!形あり) { for (let k = 3; k < data.length; k += 4) data[k] = 255; }
  else {
    const { 区間 } = _fineRowSpans(nc, nr, 升W, 升H, 形);
    let 中 = 0;
    for (let j = 0; j < h; j++) for (const [i0, i1] of 区間[j]) for (let i = i0; i <= i1; i++) { data[(j * w + i) * 4 + 3] = 255; 中++; }
    外あり = 中 < w * h;
  }
  return { data, w, h, 外あり };
}
// 間引いた網目（s 点おき）の高さの誤差: 細かい点の高さと、その点を含む粗い三角形（割り方は細かい網目と同じ）で補間した高さの差。
//   CH … 塊の辺（細かい升の数。terrainFineChunks と同じ値）。塊ごとの一番大きい誤差も返す（塊の境目の点は両側の塊に数える）。
//   戻り: { 最大, 上位, 塊: Float32Array(KR×KC), KR, KC }（z の単位＝細かい網目の z と同じ。上位＝大きい方から 0.1% の点の誤差＝観測用）
function terrainLodError(M, s, CH) {
  const nc = M && M.nc, nr = M && M.nr, P = M && M.pos;
  const C = Math.max(1, Math.round(CH || 64));
  const KC = Math.max(1, Math.ceil(((nc || 2) - 1) / C)), KR = Math.max(1, Math.ceil(((nr || 2) - 1) / C));
  const 塊 = new Float32Array(KR * KC);
  if (!M || !P || !(s > 1)) return { 最大: 0, 上位: 0, 塊, KR, KC };
  let 最大 = 0; const 誤差 = new Float32Array(nc * nr); let n = 0;
  for (let j = 0; j < nr; j++) {
    const J0 = Math.min(Math.floor(j / s) * s, nr - 2), J1 = Math.min(J0 + s, nr - 1), fy = (j - J0) / (J1 - J0);
    const r0 = J0 * nc, r1 = J1 * nc, rj = j * nc;
    const kr = Math.min(KR - 1, Math.floor(j / C)), kr2 = (j % C === 0 && j > 0) ? kr - 1 : -1;
    for (let i = 0; i < nc; i++) {
      const I0 = Math.min(Math.floor(i / s) * s, nc - 2), I1 = Math.min(I0 + s, nc - 1), fx = (i - I0) / (I1 - I0);
      const za = P[(r0 + I0) * 3 + 2], zb = P[(r0 + I1) * 3 + 2], zc = P[(r1 + I1) * 3 + 2], zd = P[(r1 + I0) * 3 + 2];
      // 三角形1（x ≥ y）: a + fx(b−a) + fy(c−b) ／ 三角形2（x < y）: a + fy(d−a) + fx(c−d)
      const zi = fx >= fy ? za + fx * (zb - za) + fy * (zc - zb) : za + fy * (zd - za) + fx * (zc - zd);
      const e = Math.abs(P[(rj + i) * 3 + 2] - zi);
      誤差[n++] = e; if (e > 最大) 最大 = e;
      if (e > 0) {
        const kc = Math.min(KC - 1, Math.floor(i / C)), kc2 = (i % C === 0 && i > 0) ? kc - 1 : -1;
        let q = kr * KC + kc; if (e > 塊[q]) 塊[q] = e;
        if (kc2 >= 0) { q = kr * KC + kc2; if (e > 塊[q]) 塊[q] = e; }
        if (kr2 >= 0) { q = kr2 * KC + kc; if (e > 塊[q]) 塊[q] = e; if (kc2 >= 0) { q = kr2 * KC + kc2; if (e > 塊[q]) 塊[q] = e; } }
      }
    }
  }
  let 上位 = 0;
  if (最大 > 0) {
    const B = 1024, cnt = new Uint32Array(B + 1);
    for (let k = 0; k < n; k++) cnt[Math.min(B, Math.floor(誤差[k] / 最大 * B))]++;
    let 残 = Math.ceil(n * 0.001), k = B;
    for (; k > 0; k--) { 残 -= cnt[k]; if (残 <= 0) break; }
    上位 = k / B * 最大;
  }
  return { 最大, 上位, 塊, KR, KC };
}
// ══ 地形の4分割の木・2026-12-01 ══
// 枝（細かい升で一辺 N＝B×2^d の正方形）ごとに、外接箱と「s 点おきで描いたときの高さの誤差の最大」を持つ。
//   段 s の網目の塊は一辺 CH_s＝max(B, k×s) 升（terrainFineChunks の Z順＋裾）。枝の誤差は塊の誤差の最大を2×2ずつまとめて上へ作る
//   （段 s は一辺 CH_s 以上の枝でだけ使える＝枝の中に s 点おきの升がちょうど収まる）。段 1 は誤差 0。
//   k … 塊の一辺に入る s 点おきの升の最小の数（既定 4）。小さいと平らな所を大きな升で描けるが、塊ごとの裾の三角形の割合が増える
// 戻り: { B, D, 段の最大, 行: [d → 枝の行数], 列: [...], 箱: [d → Float32Array(行×列×6)], 誤差: { s: [d → Float32Array(行×列) か null] } }
function terrainLodTree(M, B, 段の最大, k) {
  const nc = M.nc, nr = M.nr;
  B = Math.max(1, Math.round(B || 16));
  k = Math.max(1, Math.round(k || 4));   // 段 s の塊の一辺は s 点おきの升 k 個以上（裾の割合を抑える）
  let D = 0; while (B * (1 << D) < Math.max(nc - 1, nr - 1)) D++;
  const 行 = [], 列 = [];
  for (let d = 0; d <= D; d++) { const N = B * (1 << d); 行[d] = Math.max(1, Math.ceil((nr - 1) / N)); 列[d] = Math.max(1, Math.ceil((nc - 1) / N)); }
  // 2×2 をまとめる（max・箱は min/max）
  const まとめる = (A, d0, f) => { const out = [A]; for (let d = d0 + 1; d <= D; d++) { const P = out[out.length - 1], pr = 行[d - 1], pc = 列[d - 1], R = 行[d], C = 列[d];
      const Q = new Float32Array(R * C * f.w); Q.fill(f.初);
      for (let r = 0; r < pr; r++) for (let c = 0; c < pc; c++) f.足す(Q, ((r >> 1) * C + (c >> 1)) * f.w, P, (r * pc + c) * f.w);
      out.push(Q); } return out; };
  const b0 = terrainChunkBoxes(M, B).箱;
  const 箱列 = まとめる(b0, 0, { w: 6, 初: NaN, 足す: (Q, q, P, p) => { if (Number.isNaN(Q[q])) { for (let k = 0; k < 6; k++) Q[q + k] = P[p + k]; return; }
    Q[q] = Math.min(Q[q], P[p]); Q[q + 1] = Math.min(Q[q + 1], P[p + 1]); Q[q + 2] = Math.min(Q[q + 2], P[p + 2]);
    Q[q + 3] = Math.max(Q[q + 3], P[p + 3]); Q[q + 4] = Math.max(Q[q + 4], P[p + 4]); Q[q + 5] = Math.max(Q[q + 5], P[p + 5]); } });
  const 箱 = 箱列;
  const 誤差 = {};
  let smax = 1;
  for (let sv = 2; sv <= (段の最大 || 64) && nc / sv >= 8 && nr / sv >= 8; sv *= 2) {
    const CH = Math.max(B, k * sv); let ds = 0; while (B * (1 << ds) < CH) ds++;
    if (ds > D) break;
    const e = terrainLodError(M, sv, CH).塊;
    const 列s = まとめる(e, ds, { w: 1, 初: 0, 足す: (Q, q, P, p) => { if (P[p] > Q[q]) Q[q] = P[p]; } });
    誤差[sv] = new Array(ds).fill(null).concat(列s);
    smax = sv;
  }
  return { B, D, k, 段の最大: smax, 行, 列, 箱, 誤差 };
}
// 塊ごとの外接箱（細かい網目の点から。どの段で描いても塊の中身はこの箱に入る）。戻り: { KR, KC, 箱: Float32Array(KR×KC×6)＝[x0,y0,z0,x1,y1,z1]… }
function terrainChunkBoxes(M, CH) {
  const nc = M.nc, nr = M.nr, P = M.pos, C = Math.max(1, Math.round(CH || 64));
  const KC = Math.max(1, Math.ceil((nc - 1) / C)), KR = Math.max(1, Math.ceil((nr - 1) / C));
  const 箱 = new Float32Array(KR * KC * 6);
  for (let kr = 0; kr < KR; kr++) for (let kc = 0; kc < KC; kc++) {
    const i0 = kc * C, i1 = Math.min(nc - 1, i0 + C), j0 = kr * C, j1 = Math.min(nr - 1, j0 + C);
    let lo = Infinity, hi = -Infinity;
    for (let j = j0; j <= j1; j++) for (let i = i0, k = (j * nc + i0) * 3 + 2; i <= i1; i++, k += 3) { const z = P[k]; if (z < lo) lo = z; if (z > hi) hi = z; }
    const o = (kr * KC + kc) * 6;
    箱[o] = P[i0 * 3]; 箱[o + 1] = P[j0 * nc * 3 + 1]; 箱[o + 2] = lo; 箱[o + 3] = P[i1 * 3]; 箱[o + 4] = P[j1 * nc * 3 + 1]; 箱[o + 5] = hi;
  }
  return { KR, KC, C, 箱 };
}

