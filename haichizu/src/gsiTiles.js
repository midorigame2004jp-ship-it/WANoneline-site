// ===== 国土地理院（地理院タイル）の取得と計算 =====
// 2026-11-22 新設。ユーザー要望「国土地理院のウインドウを設け、地面を作る／3次元範囲を設定」。
//
// 【出典表示の義務】地理院タイルを使う画面には
//   「国土地理院」または「地理院タイル」等と記載し、一覧ページへのリンクを付ける。
//   https://maps.gsi.go.jp/development/ichiran.html
//
// 【仕様（2026-11-22 に公式ページで確認）】
//   背景地図 std（標準・z5〜18）／pale（淡色・z5〜18）／seamlessphoto（写真）
//   標高     dem（10mメッシュ・z1〜14・txt）／dem5a（5mメッシュ・z1〜15・txt）
//   txt は 256行×256列のカンマ区切り。標高はメートル（小数第2位）。
//   データが無い画素（海など）は "e"。
//
// 【このファイルの役割】タイルの座標計算・URL・txt の読み取り・標高の格子作り。
//   地図の見た目（GsiMap.jsx）と、3次元図へ渡す地形（terrain.js の形）が同じここを使う。
//   ＝「どのタイルを取るか」の計算を2か所に書かない。

const GSI_ATTR_TEXT = '国土地理院（地理院タイル）';
const GSI_ATTR_URL = 'https://maps.gsi.go.jp/development/ichiran.html';
const GSI_TILE_SIZE = 256;

// 取り込む標高の格子（縦横の点数）。表示の細かさ（歯車）とは別物で、**常にこの細かさで取り込む**。
// 取り込みは「地面を作る」の1回だけなので細かく取っておき、表示は歯車で後から自由に変えられる。
// 401 点＝図面の長辺を400分割（図面576m なら約1.4m間隔）。
const GSI_FETCH_GRID = 401;

// 取り込む格子は「元データの細かさ」に見合う量にする（2026-11-23）。
// 5mメッシュを 401 点（1.4m間隔）で取り込んでも、増えるのは補間の時間だけで情報は増えない。
// 実測: 401 点だと取り込みに約9秒（タイルの読み取り＋補間 160801 点）かかった。
// 【範囲の大きさで取り込む点の数を決める・2026-11-28 ユーザー報告「範囲を大きくすると拡大しても地面の高さがほぼ無いようになる」】
//   従来は範囲によらず 201 点（1m のときだけ 401 点）。範囲 1.6km なら 8m おき＝5mメッシュより粗く、護岸のような段差が均されていた。
//   標高データのいちばん細かい間隔（1m／5m／10m）で範囲を割った数にする（少なくとも従来の数・多くても GSI_FETCH_GRID_MAX）。
//   長m … 範囲の長い辺（メートル）。旗 globalThis.__GSI_FETCH_BY_METERS = false で従来
const GSI_FETCH_GRID_MAX = 1201;
// 【範囲によらず元データの細かさで取る・2026-11-30 ユーザー指摘「とる範囲によって地形の精度が変わってはいけない」】
//   上限 1,201 点だと、5mメッシュで約6kmを超えると粗くなっていた（広い範囲で土手が消えた）。上限を 4,001 点（5mで約20km）にする。
//   点は数値の列（Float64Array）で持つので 4,001×4,001 でも約128MB には収まるが、ふつうの範囲（数km）なら数十MB。
//   旗 globalThis.__GSI_DEM_FULL_RES = false で従来（1,201 点まで・ズームも1,400画素まで）
const GSI_FETCH_GRID_MAX_FULL = 4001;
function gsiDemFullRes() { return !(typeof globalThis !== 'undefined' && globalThis.__GSI_DEM_FULL_RES === false); }
function gsiDemResolutionM(選) { const n = Number(選); return n === 1 ? 1 : (n === 3 ? 10 : 5); }
// 止まっているときの細かい地面で描ける点の数の上限（App の _terrainFineStep が使う）。広い範囲の〔地面を作る〕はこれを超えて取らない
//   （取っても描けない＝見た目は変わらない・2026-12-13 段3a）。値を変えるときはここ1か所
const GSI_FINE_VERTEX_MAX = 4000000;
function gsiFetchGridFor(選, 長m) {
  const 基 = (Number(選) === 1) ? GSI_FETCH_GRID : 201; // 1=1mメッシュのときだけ細かく
  if (!(長m > 0) || (typeof globalThis !== 'undefined' && globalThis.__GSI_FETCH_BY_METERS === false)) return 基;
  return Math.max(基, Math.min(gsiDemFullRes() ? GSI_FETCH_GRID_MAX_FULL : GSI_FETCH_GRID_MAX, Math.ceil(長m / gsiDemResolutionM(選)) + 1));
}

// 標高タイルの種類。精度の高い順。整備されていない地域があるので、取れなければ下へ落とす。
// png 版（dem1a_png）は 1mメッシュ。txt が無いので画素から標高を復号する。
const GSI_DEM_ALL = [
  { kind: 'dem1a_png', maxZ: 17, note: '1mメッシュ', png: true },
  { kind: 'dem5a', maxZ: 15, note: '5mメッシュ' },
  { kind: 'dem', maxZ: 14, note: '10mメッシュ' },
];
// 既定（自動）は 5m → 10m。1m はタイル数が多いので、歯車で選んだときだけ使う
const GSI_DEM_KINDS = GSI_DEM_ALL.filter(k => k.kind !== 'dem1a_png');
// 歯車の「標高データ」の選択肢（0=自動）。番号は SETTING_DEFS と合わせる
function gsiDemKindsFor(選) {
  const n = Number(選);
  if (n === 1) return GSI_DEM_ALL;                 // 1mメッシュから（無ければ 5m→10m）
  if (n === 2) return GSI_DEM_ALL.slice(1);        // 5mメッシュから
  if (n === 3) return GSI_DEM_ALL.slice(2);        // 10mメッシュだけ
  return GSI_DEM_KINDS;                            // 0=自動（5m→10m）
}

// 種類ごとの拡張子は表1つ（種類が増えてもここに1行。if を書き足さない）
const GSI_TILE_EXT = { seamlessphoto: 'jpg', dem: 'txt', dem5a: 'txt', dem5b: 'txt', experimental_bvmap: 'pbf' };
function gsiTileExt(kind) { return GSI_TILE_EXT[kind] || 'png'; }

// ══ 地図の種類（土地の凹凸を含む）・2026-11-24 ユーザー指示 ══
// 【表1つ】種類を増やすときはここに1行。選択肢も説明もここから作る（各所に if を書かない）。
// 【区分】どれも地理院タイル一覧の「■2. 基本測量成果以外で出典の記載のみで利用可能なもの」
//   （標準地図だけは■1の基本測量成果。詳しくは docs/ROADMAP.md「国土地理院のデータの区分」）。
// 【実測・2026-11-24】大分(z14/14185/6584) で 5種類とも 200 が返ることを確かめた。
const GSI_BASEMAPS = [
  // ★【2026-11-24 ユーザー裁定】「標準地図と淡色のみでよい。**ほかは精度がない**」
  //   色別標高図・陰影起伏図・傾斜量図・赤色立体地図・アナグリフは外した。
   //   どれも配信はされている（実測で200）が、**この用途（設備の配置を測る）には粗すぎる**。
   //   必要になったら id を1行足すだけで戻せる（各所に if を書いていないのはそのため）。
  { id: 'std',  label: '標準地図', 成果: true, 説明: 'ふつうの地図。建物や道路が見える' },
  { id: 'pale', label: '淡色地図', 成果: true, 説明: '薄い色。上に重ねるものが見やすい' },
];
function gsiBaseMapId(v) { const r = GSI_BASEMAPS.find(b => b.id === v); return r ? r.id : 'std'; }
function gsiTileUrl(kind, z, x, y) {
  return 'https://cyberjapandata.gsi.go.jp/xyz/' + kind + '/' + z + '/' + x + '/' + y + '.' + gsiTileExt(kind);
}

// ── 経度緯度 ⇄ タイル座標（Webメルカトル）──
// 小数で返すので「何枚目のタイルの、どこか」までそのまま表せる。
function gsiLngToTileX(lng, z) { return (lng + 180) / 360 * Math.pow(2, z); }
function gsiLatToTileY(lat, z) {
  const r = lat * Math.PI / 180;
  return (1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2 * Math.pow(2, z);
}
function gsiTileXToLng(x, z) { return x / Math.pow(2, z) * 360 - 180; }
function gsiTileYToLat(y, z) {
  const n = Math.PI - 2 * Math.PI * y / Math.pow(2, z);
  return 180 / Math.PI * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n)));
}

// 1画素が地上で何メートルか（緯度による）。どのズームで標高を取るかを決めるのに使う
function gsiMetersPerPixel(lat, z) {
  return 156543.03392804097 * Math.cos(lat * Math.PI / 180) / Math.pow(2, z);
}

// ── 標高タイル（txt）の読み取り ──
// 返すのは 256行×256列の配列。データが無い画素（"e"）は null。
function gsiParseDemTxt(text) {
  if (typeof text !== 'string' || !text) return null;
  const rows = text.trim().split('\n');
  const out = [];
  for (let r = 0; r < rows.length; r++) {
    const cells = rows[r].replace(/\r$/, '').split(',');
    const line = new Array(cells.length);
    for (let c = 0; c < cells.length; c++) {
      const s = cells[c];
      // "e" のほか、空文字・数でない物も「無い」として扱う
      if (s === 'e' || s === '') { line[c] = null; continue; }
      const v = Number(s);
      line[c] = Number.isFinite(v) ? v : null;
    }
    out.push(line);
  }
  return out.length ? out : null;
}

// ── 取り寄せ ──
// サーバー（server.js）のプロキシがあれば経由する（貯めが効いて2回目から速い）。
// 無ければ直接取る＝プロキシ必須にしない（Cesium が使えない環境でも機能を失わない・2026-09-23 裁定）。
let _gsiProxyOk = null; // null=未判定 / true=使える / false=使えない
function gsiSetProxyAvailable(ok) { _gsiProxyOk = !!ok; }
function gsiProxyAvailable() { return _gsiProxyOk === true; }

function gsiResolveUrl(url) {
  return gsiProxyAvailable() ? ('/proxy?url=' + encodeURIComponent(url)) : url;
}

// 1枚取る。取れなければ null（呼び手が「無い」として扱う）
async function gsiFetchText(url) {
  try {
    const res = await fetch(gsiResolveUrl(url));
    if (!res.ok) return null;
    const t = await res.text();
    // S3 がエラーXMLを返すことがあるので弾く（存在しないタイル）
    if (t.indexOf('<?xml') === 0 || t.indexOf('<Error') === 0) return null;
    return t;
  } catch (_) { return null; }
}

// ── 標高タイル（png）の読み取り ──
// 【公式の式】x = 2^16·R + 2^8·G + B、u = 0.01m
//   x <  2^23 … h = x·u ／ x === 2^23 … データ無し ／ x >  2^23 … h = (x − 2^24)·u
// 無効値は (R,G,B) = (128,0,0)。canvas で画素を読む（プロキシ経由なら同一オリジン）。
function gsiDecodeDemPixel(r, g, b) {
  const x = r * 65536 + g * 256 + b;
  if (x === 8388608) return null;            // 2^23 = データ無し
  return (x < 8388608 ? x : x - 16777216) * 0.01;
}
async function gsiLoadDemPng(url) {
  const 元 = gsiResolveUrl(url);
  const img = await new Promise((res) => {
    const im = new Image();
    // プロキシを通さないときは別オリジンなので、画素を読むために必要
    if (元 === url) im.crossOrigin = 'anonymous';
    im.onload = () => res(im);
    im.onerror = () => res(null);
    im.src = 元;
  });
  if (!img) return null;
  try {
    const cv = document.createElement('canvas');
    cv.width = GSI_TILE_SIZE; cv.height = GSI_TILE_SIZE;
    const cx = cv.getContext('2d', { willReadFrequently: true });
    cx.drawImage(img, 0, 0, GSI_TILE_SIZE, GSI_TILE_SIZE);
    const d = cx.getImageData(0, 0, GSI_TILE_SIZE, GSI_TILE_SIZE).data;
    const out = [];
    for (let y = 0; y < GSI_TILE_SIZE; y++) {
      const line = new Array(GSI_TILE_SIZE);
      for (let x = 0; x < GSI_TILE_SIZE; x++) {
        const i = (y * GSI_TILE_SIZE + x) * 4;
        line[x] = (d[i + 3] === 0) ? null : gsiDecodeDemPixel(d[i], d[i + 1], d[i + 2]);
      }
      out.push(line);
    }
    return out;
  } catch (_) { return null; } // 画素が読めない（CORS 等）
}

// ── 標高の読み取り器 ──
// 範囲内のタイルをまとめて取り、「緯度経度 → 標高(m)」で引けるようにする。
// 同じタイルは1回しか取らない。取れなかったタイルは null のまま（読むと null が返る）。
async function gsiLoadElevationReader(bounds, z, kind, onProgress) {
  const x0 = Math.floor(gsiLngToTileX(bounds.west, z));
  const x1 = Math.floor(gsiLngToTileX(bounds.east, z));
  const y0 = Math.floor(gsiLatToTileY(bounds.north, z));
  const y1 = Math.floor(gsiLatToTileY(bounds.south, z));
  const tiles = new Map();
  const 全 = Math.max(0, (x1 - x0 + 1)) * Math.max(0, (y1 - y0 + 1));
  let 済 = 0, 取れた = 0;
  // 【まとめて取る・2026-11-23】1枚ずつ await していたので、8枚で約9秒かかっていた。
  //   タイルは互いに独立なので同時に投げる（同時数は 8 に抑える＝サーバーを詰まらせない）。
  const 仕事 = [];
  for (let ty = y0; ty <= y1; ty++) for (let tx = x0; tx <= x1; tx++) 仕事.push({ tx, ty });
  const 同時 = 8;
  const 一枚 = async ({ tx, ty }) => {
    const u = gsiTileUrl(kind, z, tx, ty);
    const grid = (gsiTileExt(kind) === 'png')
      ? await gsiLoadDemPng(u)
      : await (async () => { const txt = await gsiFetchText(u); return txt ? gsiParseDemTxt(txt) : null; })();
    if (grid) 取れた++;
    tiles.set(tx + '/' + ty, grid);
    済++;
    if (typeof onProgress === 'function') onProgress(済, 全, 取れた);
  };
  // 【常に8枚取り寄せ続ける・2026-11-30 ユーザー報告「地面を作るのも…時間がかかってしまう」】
  //   8枚ずつまとめて「全部届くまで次を投げない」作りだと、1枚遅いタイルがあるたびに残り7本が空いて待つ
  //   （実測: 広い範囲で150枚・1枚の中央 約0.46秒）。1枚届いたらすぐ次を投げる（同時に取る数は同じ 8＝サーバーへの負担は同じ）。
  //   旗 globalThis.__GSI_TILE_POOL = false で従来（8枚ずつまとめて待つ）
  if (!(typeof globalThis !== 'undefined' && globalThis.__GSI_TILE_POOL === false)) {
    let 次 = 0;
    const 走る = async () => { while (次 < 仕事.length) { const w = 仕事[次++]; await 一枚(w); } };
    await Promise.all(Array.from({ length: Math.min(同時, 仕事.length) }, 走る));
  } else {
    for (let i = 0; i < 仕事.length; i += 同時) await Promise.all(仕事.slice(i, i + 同時).map(一枚));
  }
  // 【速く読む・2026-11-30 ユーザー報告「地面を作るのも…処理が時間がかかってしまう」】
  //   1点読むたびにタイルの名前（文字列）を4回作って表を引き、4つの入れ物を作っていた（約9km四方・500万点で約3秒）。
  //   タイルは番号の並んだ表で持ち、同じ緯度（＝同じ行）の縦の位置は1回だけ計算する。式・足す順番は同じ＝値も同じ。
  //   旗 globalThis.__GSI_DEM_FAST_READ = false で従来＝陽性対照（値は同じで遅い）。
  const _速 = !(typeof globalThis !== 'undefined' && globalThis.__GSI_DEM_FAST_READ === false);
  const _W = Math.max(0, x1 - x0 + 1), _H = Math.max(0, y1 - y0 + 1);
  const _表 = new Array(_W * _H).fill(null);
  for (let ty = y0; ty <= y1; ty++) for (let tx = x0; tx <= x1; tx++) _表[(ty - y0) * _W + (tx - x0)] = tiles.get(tx + '/' + ty) || null;
  const 画素速 = (gx, gy) => {
    const tx = Math.floor(gx / GSI_TILE_SIZE), ty = Math.floor(gy / GSI_TILE_SIZE);
    const ix = tx - x0, iy = ty - y0;
    if (ix < 0 || iy < 0 || ix >= _W || iy >= _H) return null;
    const grid = _表[iy * _W + ix];
    if (!grid) return null;
    const line = grid[gy - ty * GSI_TILE_SIZE];
    if (!line) return null;
    const v = line[gx - tx * GSI_TILE_SIZE];
    return (v === undefined) ? null : v;
  };
  let _前lat = NaN, _前fy = 0;
  const _使える = (v, w) => !(v === null || v === undefined || !Number.isFinite(v) || w <= 0);
  const read速 = (lat, lng) => {
    const fx = gsiLngToTileX(lng, z) * GSI_TILE_SIZE - 0.5;
    let fy;
    if (lat === _前lat) fy = _前fy; else { fy = gsiLatToTileY(lat, z) * GSI_TILE_SIZE - 0.5; _前lat = lat; _前fy = fy; }
    const x0p = Math.floor(fx), y0p = Math.floor(fy);
    const ax = fx - x0p, ay = fy - y0p;
    let 和 = 0, 重み = 0;
    const v0 = 画素速(x0p, y0p), w0 = (1 - ax) * (1 - ay); if (_使える(v0, w0)) { 和 += v0 * w0; 重み += w0; }
    const v1 = 画素速(x0p + 1, y0p), w1 = ax * (1 - ay); if (_使える(v1, w1)) { 和 += v1 * w1; 重み += w1; }
    const v2 = 画素速(x0p, y0p + 1), w2 = (1 - ax) * ay; if (_使える(v2, w2)) { 和 += v2 * w2; 重み += w2; }
    const v3 = 画素速(x0p + 1, y0p + 1), w3 = ax * ay; if (_使える(v3, w3)) { 和 += v3 * w3; 重み += w3; }
    if (重み > 0) return 和 / 重み;
    return 画素速(Math.round(fx), Math.round(fy));
  };
  // 画素を1つ取る（タイルをまたいでも引ける通し座標で指定する）
  const 画素 = (gx, gy) => {
    const tx = Math.floor(gx / GSI_TILE_SIZE), ty = Math.floor(gy / GSI_TILE_SIZE);
    const grid = tiles.get(tx + '/' + ty);
    if (!grid) return null;
    const line = grid[gy - ty * GSI_TILE_SIZE];
    if (!line) return null;
    const v = line[gx - tx * GSI_TILE_SIZE];
    return (v === undefined) ? null : v;
  };
  // 【双線形補間・2026-11-23 ユーザー報告「細かさを100以上にしても変化がない」】
  // 以前は画素を floor で1つ取るだけ（最近傍）だったので、格子を細かくしても**同じ値が並ぶ**＝
  // 階段状になり、細かさの設定が効かなかった。白黒がまだらにはっきり出るのも同じ原因
  //（隣の格子で標高が急に変わる＝傾きが極端になる）。
  // 周りの4画素から重みをつけて混ぜる。欠けている画素は重みから外す（端や海ぎわ）。
  const read = (lat, lng) => {
    const fx = gsiLngToTileX(lng, z) * GSI_TILE_SIZE - 0.5;
    const fy = gsiLatToTileY(lat, z) * GSI_TILE_SIZE - 0.5;
    const x0 = Math.floor(fx), y0 = Math.floor(fy);
    const ax = fx - x0, ay = fy - y0;
    const 四 = [
      { v: 画素(x0, y0), w: (1 - ax) * (1 - ay) },
      { v: 画素(x0 + 1, y0), w: ax * (1 - ay) },
      { v: 画素(x0, y0 + 1), w: (1 - ax) * ay },
      { v: 画素(x0 + 1, y0 + 1), w: ax * ay },
    ];
    let 和 = 0, 重み = 0;
    for (const c of 四) {
      if (c.v === null || c.v === undefined || !Number.isFinite(c.v) || c.w <= 0) continue;
      和 += c.v * c.w; 重み += c.w;
    }
    if (重み > 0) return 和 / 重み;
    // 4つとも欠け → 一番近い画素だけ見る（それも無ければ null）
    return 画素(Math.round(fx), Math.round(fy));
  };
  return { read: _速 ? read速 : read, tileCount: 全, got: 取れた, z, kind };
}

// ── 精度の違う標高タイルを重ねて読む（2026-11-23 ユーザー実機報告）──
// 【なぜ】dem5a（5mメッシュ）は整備済みの地域だけで、同じ範囲でも**取れるタイルと取れないタイルが混ざる**。
//   「1枚でも取れたら dem5a だけ使う」作りだと、取れなかったタイルの範囲が丸ごと欠けて
//   0m の真っ平らな面になっていた（実測: 福知山で 4/6 枚・残り2枚ぶんが平ら）。
// 【どうする】精度の高い順に全部の reader を作り、**画素ごとに**上から順に引く。
//   dem5a が無い画素は dem（10mメッシュ）から取る。
// 今までに読んだ層で、範囲の中に1点でも欠けた所があるか（格子状に引いて確かめる。全部の層の上から順に引くのと同じ規則）
function gsiDemStackHasGap(層, bounds, n) {
  const N = n || 240;
  for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) {
    const lat = bounds.north + (bounds.south - bounds.north) * (i + 0.5) / N;
    const lng = bounds.west + (bounds.east - bounds.west) * (j + 0.5) / N;
    let 有 = false;
    for (const l of 層) { const v = l.r.read(lat, lng); if (v !== null && v !== undefined && Number.isFinite(v)) { 有 = true; break; } }
    if (!有) return true;
  }
  return false;
}
// opts.上限画素 … 標高タイルのズームを決める「範囲の長い辺を何画素で覆うか」の上限（広い範囲で粗く取るとき・既定は gsiPickDemZoom の決まり）
async function gsiLoadElevationStack(bounds, kinds, onProgress, opts) {
  const 層 = [];
  const 全体 = [];
  const _上限画素 = opts && Number.isFinite(opts.上限画素) && opts.上限画素 > 0 ? opts.上限画素 : undefined;
  for (const k of (kinds || GSI_DEM_KINDS)) {
    const z = gsiPickDemZoom(bounds, k.maxZ, _上限画素);
    const r = await gsiLoadElevationReader(bounds, z, k.kind, (済, 全, 取れた) => {
      if (typeof onProgress === 'function') onProgress(k, 済, 全, 取れた);
    });
    全体.push({ kind: k.kind, note: k.note, z, tiles: r.tileCount, got: r.got });
    if (r.got) 層.push({ k, r });
    // 全部のタイルが取れたなら、精度の低い方は要らない
    // 【タイルが全部取れても欠けた画素が残るなら下も読む・2026-12-01 ユーザー報告「熊本城付近で取り込むと糸のようになる」】
    //   5mメッシュはタイルの中でも**川・お堀・池など水面の画素が空**（レーザー測量で水面は取れない）。タイルが全部取れたら打ち切っていたので
    //   その点は10mメッシュで補われず、0m（海面）で埋まって地面に穴があいた（熊本城の範囲で 66,000点中 1,572点・その全部が10mメッシュで取れる）。
    //   範囲を格子状に引いてみて、今までの層で1点でも欠けていれば下の層も読む。旗 globalThis.__GSI_DEM_FILL_GAPS = false で従来（打ち切る）
    if (r.got && r.got === r.tileCount) {
      if (typeof globalThis !== 'undefined' && globalThis.__GSI_DEM_FILL_GAPS === false) break;
      if (!gsiDemStackHasGap(層, bounds)) break;
    }
  }
  if (!層.length) return null;
  return {
    read: (lat, lng) => {
      for (const l of 層) { const v = l.r.read(lat, lng); if (v !== null && v !== undefined) return v; }
      return null;
    },
    kind: 層.map(l => l.k.note).join('＋'),
    z: 層[0].r.z,
    tileCount: 層.reduce((n, l) => n + l.r.tileCount, 0),
    got: 層.reduce((n, l) => n + l.r.got, 0),
    内訳: 全体,
  };
}

// ── 標高の格子を作る（3次元図へ渡す形）──
// 返すのは terrain.js の parseTerrainJSON がそのまま受ける形。
//   bounds / step / cols / rows / elevations[rows][cols] / minElevation / maxElevation
// 【並び】elevations[0] が**北の端**（タイルと同じ）。3次元図の Y は南向きなので
//   gridToGeo の Y 反転（平面図の上＝北）とそろう。
// 【データが無い画素】海などは null。ここでは 0m（海面）で埋める
//   ＝図面の既定原点が臨海部なので、穴にすると地面が欠ける。
//   1点も有効値が無ければ null を返す（呼び手が「取れなかった」と出す）。
function gsiBuildElevationGrid(bounds, cols, rows, reader, opts) {
  // 【欠けた画素の埋め方・2026-11-23】
  // 以前は 0m（海面）で埋めていたが、山あいの敷地だと「取れなかった所だけ標高0の真っ平ら」に
  // 化けて、本当の地形が潰れて見えた（ユーザー実機報告）。
  // いまは **2回に分けて**、①まず取れた値だけで読む ②欠けた所は「取れた中の最低標高」で埋める。
  //   海（本当にデータが無い所）も最低標高になるが、最低標高が 0m 付近なら結果は同じ。
  //   seaLevel を渡したときだけ従来どおりその値で埋める。
  const elevations = [];
  let min = Infinity, max = -Infinity, 有効 = 0, 欠け = 0;
  // opts.sampleAt(r, c, rows, cols) → {lat, lng} を渡すと、その点で取る（図面を回しているとき・2026-11-28）。
  //   渡さなければ従来どおり bounds の緯度経度を等分した点（北が上）。
  const 点で = opts && typeof opts.sampleAt === 'function' ? opts.sampleAt : null;
  // 【数値の列で持つ・2026-11-30】範囲によらず5mで取ると点が数百万になる。ふつうの配列に null を混ぜると1点ずつ箱に入り重い。
  //   行ごとに Float64Array（値は従来と同じ倍精度）。取れなかった点は NaN にしておき、最後に埋める。旗 __GSI_DEM_FULL_RES=false で従来の配列
  const _型 = gsiDemFullRes();
  for (let r = 0; r < rows; r++) {
    const lat = bounds.north + (bounds.south - bounds.north) * (rows === 1 ? 0 : r / (rows - 1));
    const line = _型 ? new Float64Array(cols) : new Array(cols);
    for (let c = 0; c < cols; c++) {
      const lng = bounds.west + (bounds.east - bounds.west) * (cols === 1 ? 0 : c / (cols - 1));
      const q = 点で ? 点で(r, c, rows, cols) : null;
      const v = q ? reader.read(q.lat, q.lng) : reader.read(lat, lng);
      if (v === null || v === undefined || !Number.isFinite(v)) { line[c] = _型 ? NaN : null; 欠け++; }
      else { line[c] = v; 有効++; if (v < min) min = v; if (v > max) max = v; }
    }
    elevations.push(line);
  }
  if (!有効) return null;
  const 埋める値 = (opts && Number.isFinite(opts.seaLevel)) ? opts.seaLevel : min;
  if (欠け) {
    for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) { const e = elevations[r][c]; if (e === null || (typeof e === 'number' && e !== e)) elevations[r][c] = 埋める値; }
    // 【埋めた分は最低・最高に含めない・2026-11-23 ユーザー報告「建屋が地中に埋もれる」】
    //   海を 0m で埋めると、それが「この範囲の最低標高」になり 3次元図の 0m が海面になる。
    //   すると陸地（標高3〜5m）がまるごと浮き、GL=0 で作った建屋が地面の下に潜る。
    //   最低・最高は**実際に標高が取れた画素だけ**で決める。埋めた海は基準より低い所として描かれる。
  }
  const 海面 = 埋める値;
  return {
    bounds: bounds,
    step: null,
    cols: cols,
    rows: rows,
    elevations: elevations,
    minElevation: min,
    maxElevation: max,
    _gsi: { z: reader.z, kind: reader.kind, tiles: reader.tileCount, got: reader.got, valid: 有効, missing: 欠け },
  };
}

// 範囲の大きさから、標高タイルのズームを決める（細かすぎても取る枚数が増えるだけ）
function gsiPickDemZoom(bounds, kindMaxZ, 上限画素の指定) {
  const lat = (bounds.north + bounds.south) / 2;
  const 幅m = Math.abs(bounds.east - bounds.west) * 111320 * Math.cos(lat * Math.PI / 180);
  const 高m = Math.abs(bounds.north - bounds.south) * 111320;
  const 長辺 = Math.max(幅m, 高m, 1);
  // 長辺を 1000画素くらいで覆えるズーム（＝1画素 長辺/1000 m）を上限まで
  let z = kindMaxZ;
  // 【範囲によらずいちばん細かいズーム・2026-11-30】1,400画素までだと約5.6kmを超えると5mメッシュのズームから外れ、
  //   10mメッシュに落ちていた（広い範囲で地形が粗くなった）。6,000画素（5mメッシュで約24km）まではいちばん細かいズームで取る
  // 上限画素の指定 … 広い範囲で地面を粗く取るとき（段3a・docs/WIDE_RANGE_SPEC.md 2-6）。取る点の間隔に見合うズームで足りる
  const 上限画素 = Number.isFinite(上限画素の指定) && 上限画素の指定 > 0 ? 上限画素の指定 : (gsiDemFullRes() ? 6000 : 1400);
  while (z > 1) {
    const mpp = gsiMetersPerPixel(lat, z);
    if (長辺 / mpp <= 上限画素) break; // 取るタイルが増えすぎない所で止める
    z--;
  }
  return Math.max(1, Math.min(kindMaxZ, z));
}


// ══════════════════════════════════════════════════════════════
// ベクトルタイル（建物・構造物）・2026-11-23
// ══════════════════════════════════════════════════════════════
// 【なぜラスタでなくこれを読むか】
//   ① 国土地理院が「本提供実験のベクトルタイルは**基本測量成果と位置付けているものでは
//      ありません**」と明記している（提供実験のREADME）。標準地図（ラスタ）は基本測量成果。
//   ② ラスタの建物は縮尺に応じて**総描（デフォルメ・記号化）**されており、画像解析で
//      取り出した寸法は実物の寸法ではない。ベクトルなら元の形がそのまま入っている。
//   ＝ ラスタから形を起こすのは、法的にも精度の上でも筋が悪い。
// 【出典】「国土地理院ベクトルタイル提供実験」と明示する（READMEの指定）。
// 【注意】提供実験中のため URL・データ構成・属性の名称が変わりうる。読む側は必ず既定値を持つ。
// 【高さは入っていない】実測（2026-11-23）: building の属性は orgGILvl / ftCode / lvOrder だけ。
const GSI_VECTOR_KIND = 'experimental_bvmap';
// 【取り込みのズーム・2026-11-24 ユーザー報告「かぎ型が2つの図形になってしまう」】
//   ベクトルタイルは**タイルごとに切って**配信される。1タイルに収まらない建物は
//   タイルの縁で切られた断片になり、3次元図では別々の立体に見える。
//   z16 は実データの最大だが、**タイルが小さい**ので切れる建物が多い。
//   実測（大分・約900m四方）:
//     z16 … 建物219件・**縁に乗る18件**（タイル4枚）
//     z15 … 建物218件・**縁に乗る2件**（タイル1枚）
//     z14 … 建物 26件（粗すぎて建物がほとんど無い）
//   z15 と z16 で**同じ建物の点数の差は中央値0・面積の差は0%**＝形は変わらない。
//   ＝ z15 にすると切れる建物が 18→2 に減り、精度は落ちない。タイルの枚数も 1/4 で軽い。
//   window.__GSI_VECTOR_ZOOM = 16 で戻せる（陽性対照）。
function gsiVectorZoom() { const v = (typeof window !== 'undefined') ? window.__GSI_VECTOR_ZOOM : null;
  return (Number.isFinite(v) && v >= 10 && v <= 16) ? v : 15; }
const GSI_VECTOR_ZOOM = 15;      // 既定。実際に使うのは gsiVectorZoom()
// 取り込む地物。種類を増やすときはここに1行足す（判定を各所に書かない）
const GSI_BUILDING_FT = { 3101: '普通建物', 3102: '堅ろう建物', 3103: '高層建物', 3111: '普通無壁舎', 3112: '堅ろう無壁舎' };
const GSI_STRUCTURE_FT = { 4302: 'タンク' };
// ══ 道路（線 → 幅を持たせて面に）・2026-11-24 ユーザー指示 ══
// 【事実（実測）】road レイヤの地物は **型2（線）**。面ではない。z16で46件・z15で94件・z14で169件
//   （z17 には road レイヤが無い）。属性 Width（実幅員）は仕様書にあるが**実データには1件も無い**
//   （z14/15/16 とも0件）ので、幅は区分 rnkWidth から決めるしかない。
// 【rnkWidth の仕様】出典 https://maps.gsi.go.jp/help/pdf/vector/attribute.pdf （地物等の属性一覧）
//   0=3m未満 1=3m以上5.5m未満 2=5.5m以上13m未満 3=13m以上19.5m未満 4=19.5m以上 5=その他 6=不明
//   代表幅は**範囲の中央**を採る。区分なので最大±3.5mずれる（_src.幅未確定 で印を立てる）。
const GSI_ROAD_WIDTH = { 0: 2.5, 1: 4.2, 2: 9.2, 3: 16.2, 4: 22, 5: 4, 6: 4 };
// 幅員区分の上限（m）。縁の線から幅を測るとき「これより遠い当たりは隣の道路の縁」とみなす目安（2026-11-27）。
//   4（19.5m以上）・5（その他）・6（不明）は上限が無いので広めに取る。区分が無い道路（徒歩道など）は「無」。
const GSI_ROAD_WIDTH_MAX = { 0: 3, 1: 5.5, 2: 13, 3: 19.5, 4: 40, 5: 16, 6: 16, 無: 12 };
// 【rdCtg の仕様】同じ出典。0=国道 1=都道府県道 2=市区町村道 3=高速自動車国道等 5=その他 6=不明
const GSI_ROAD_CTG = { 0: '国道', 1: '都道府県道', 2: '市区町村道', 3: '高速自動車国道等', 5: 'その他', 6: '不明' };

// 【なぜ「掃引」を採らなかったか・実測して決めた（2026-11-24）】
//   SHAPE_MODEL_SPEC の正規の表現は掃引（断面 × 経路）で、折れ線の経路 poly も矩形断面 rect も
//   makeSweptBlock も既にあり、道路はそれで作れる（実測: 面10個の立体ができた）。
//   **採らなかった理由は平面図**。掃引のブロックの points は「始点に置いた断面」なので、
//   平面図・断面図・部屋認識・壁厚・寸法・当たり判定が読むのは幅9m×厚み0.1mの矩形1つだけ。
//   実測: makeSweptBlock(中心線,0,{kind:rect,wM:9,hM:0.1},0) の points の範囲は x:-41.9〜41.9 /
//   y:0〜0.9 ＝ **道路の形が平面図に出ない**（SPEC §3.10 の既知の負債）。
//   負債を直すには「1ブロック＝1ポリゴン」という平面図の契約を変える必要があり、影響が広い。
//   そこで段階1では**太らせた多角形**（＝ふつうの建屋と同じ blocks[].points）にする。
//   ★ただし中心線と幅は _src に残すので、負債が直ったら makeSweptBlock で作り直せる。
//   そのときこの関数を捨てればよい（形の型は増やしていないので捨てられる）。

// 折れ線を幅で太らせて輪にする（純関数・DOM も window も読まない）
// 【単位】タイル内座標でそのまま計算する。緯度経度のまま法線を取ると縦横の縮尺が違って幅が歪む。
// 【自己交差を作らない】急な折れでは内側が必ず折り返す（ミター上限では防げない）。
//   折れ角がしきい値より急な点、または区間が幅の半分より短い所で**折れ線を切る**。
//   切れ目は同じ幅・同じ色の帯が隣り合うだけなので見た目はつながる（面は別になる）。
// 戻り: [{ ring: 輪, core: その帯の中心線 }]（1本の線が複数の帯に割れることがある）
// ★**帯ごとに自分の中心線を返す**。割れたのに元の線の全点を付けると、どの帯も同じ中心線を
//   指すことになり「同じ場所に2つある」と見える（2026-11-24 の検査 R4 で実際に12件出た）。
function gsiThickenLine(pts, 幅) {
  if (!pts || pts.length < 2 || !(幅 > 0)) return [];
  const h = 幅 / 2;
  // 同じ点・ごく近い点を落とす（法線が出せない）
  const p = [pts[0]];
  for (let i = 1; i < pts.length; i++) {
    const q = pts[i], r = p[p.length - 1];
    if (Math.hypot(q.x - r.x, q.y - r.y) > 1e-6) p.push(q);
  }
  if (p.length < 2) return [];
  // ── 切る位置を決める（折れが急／区間が短い／閉路）──
  const 区切 = [0];
  for (let i = 1; i < p.length - 1; i++) {
    const a = { x: p[i].x - p[i - 1].x, y: p[i].y - p[i - 1].y };
    const b = { x: p[i + 1].x - p[i].x, y: p[i + 1].y - p[i].y };
    const La = Math.hypot(a.x, a.y), Lb = Math.hypot(b.x, b.y);
    const cos = (a.x * b.x + a.y * b.y) / ((La * Lb) || 1);
    // cos < 0.2 ≒ 折れ角 78°以上。内側が折り返す（h/tan(θ/2) が区間長を超える）
    // ★**短い区間では切らない**（2026-11-24 ユーザー報告「海苔で弁当作ったみたい」）。
    //   曲がり角には 1〜5m の短い区間が並んでいるので、そこで切ると 0.6m の帯が量産される。
    //   短い区間は呼ぶ側が gsiThinLine(.., 幅*0.6) で**先に間引く**。ここで切るのは急な折れだけ。
    if (cos < 0.2) 区切.push(i);
  }
  区切.push(p.length - 1);
  // 閉路（始点＝終点）は必ず切る＝穴つきの輪を作らない（面は穴を持てない・SPEC §3.7）
  const 出 = [];
  for (let k = 0; k + 1 < 区切.length; k++) {
    const 部 = p.slice(区切[k], 区切[k + 1] + 1);
    if (部.length < 2) continue;
    // 自己交差したら真ん中で割って作り直す（2回まで）。それでも交わるなら捨てる（fail-closed）
    for (const 片 of _gsiSplitUntilSimple(部, h, 2)) {
      // 【幅より短い帯は出さない・2026-11-24】急な折れで切った残り（実測 0.6m・1.3m…）は
      //   道路に見えず、短い長方形が並んで「海苔」に見える元になる。隣の帯が繋がって見えるので捨ててよい。
      let _L = 0;
      for (let i = 1; i < 片.length; i++) _L += Math.hypot(片[i].x - 片[i - 1].x, 片[i].y - 片[i - 1].y);
      if (_L < 幅) continue;
      const 輪 = _gsiBand(片, h);
      if (輪 && !_gsiSelfCross(輪)) 出.push({ ring: 輪, core: 片 });
    }
  }
  return 出;
}
// 帯が自己交差するなら半分に割る（再帰）。葉なので csgPolyContour は呼べない（読み込み順）
function _gsiSplitUntilSimple(部, h, 残り) {
  const 輪 = _gsiBand(部, h);
  if (!輪 || !_gsiSelfCross(輪)) return [部];
  if (残り <= 0 || 部.length < 4) return [部];   // これ以上割れない（呼ぶ側が捨てる）
  const m = Math.floor(部.length / 2);
  return _gsiSplitUntilSimple(部.slice(0, m + 1), h, 残り - 1)
    .concat(_gsiSplitUntilSimple(部.slice(m), h, 残り - 1));
}
// 隣り合っていない辺どうしが交わっているか（csgPolyContour の③と同じ式。葉から呼べないので持つ）
function _gsiSelfCross(c) {
  const N = c.length;
  if (N < 4) return false;
  const d = (x1, y1, x2, y2, x3, y3) => (x2 - x1) * (y3 - y1) - (y2 - y1) * (x3 - x1);
  for (let i = 0; i < N; i++) {
    const a1 = c[i], a2 = c[(i + 1) % N];
    for (let j = i + 2; j < N; j++) {
      if (i === 0 && j === N - 1) continue;   // 隣り合う辺
      const b1 = c[j], b2 = c[(j + 1) % N];
      const d1 = d(b1.x, b1.y, b2.x, b2.y, a1.x, a1.y);
      const d2 = d(b1.x, b1.y, b2.x, b2.y, a2.x, a2.y);
      const d3 = d(a1.x, a1.y, a2.x, a2.y, b1.x, b1.y);
      const d4 = d(a1.x, a1.y, a2.x, a2.y, b2.x, b2.y);
      if (((d1 > 0) !== (d2 > 0)) && ((d3 > 0) !== (d4 > 0))) return true;
    }
  }
  return false;
}
// 折れ線を幅で太らせて**1つの輪**にする（切らない・捨てない）。**塗り専用**
// 【なぜ切らないか・2026-11-24】立体（面）は自己交差できないので gsiThickenLine は急な折れで
//   切っていた。その切れ目がユーザー報告の「帯が切れる」「海苔で弁当作ったみたい」。
//   **塗りなら自己交差は無害**（非ゼロ則で塗られる）ので、切る必要がそもそも無い。
// 【左右の幅を点ごとに受ける・2026-11-27 ユーザー指摘「本来の道路幅にならないのでは」】
//   左列・右列（中心線の各点の、進行方向に向かって左・右の半幅。pts と同じ単位）を渡すと、その幅で帯を作る。
//   道路の縁の線から実測した幅を使う（gsiMeasureRoadHalfWidths）。無ければ 幅/2 の一定幅（従来）。
function gsiBandRing(pts, 幅, 左列, 右列) {
  if (!pts || pts.length < 2 || !(幅 > 0)) return null;
  const _有 = (a) => Array.isArray(a) && a.length === pts.length;
  const 左あり = _有(左列), 右あり = _有(右列);
  const p = [pts[0]], hl = [左あり && 左列[0] > 0 ? 左列[0] : 幅 / 2], hr = [右あり && 右列[0] > 0 ? 右列[0] : 幅 / 2];
  for (let i = 1; i < pts.length; i++) {
    const q = pts[i], r = p[p.length - 1];
    if (Math.hypot(q.x - r.x, q.y - r.y) > 1e-6) {
      p.push(q);
      hl.push(左あり && 左列[i] > 0 ? 左列[i] : 幅 / 2);
      hr.push(右あり && 右列[i] > 0 ? 右列[i] : 幅 / 2);
    }
  }
  if (p.length < 2) return null;
  return _gsiBand(p, 幅 / 2, hl, hr);
}
// 【塗る面の形・2026-12-06】塗り（App.jsx の地面の塗り）と、地面を道路に合わせる範囲（terrainConformRoads の 面ら）が同じ形を使う。
//   輪で持つ面は 輪＋穴（偶奇）、中心線の帯は左右の幅（無ければ 幅m の一定幅）で太らせた輪。mpp＝グリッド1pxの実寸m。戻り: [輪, 穴...] か null
function gsiPaintRings(a, mpp) {
  if (!a) return null;
  if (Array.isArray(a.輪) && a.輪.length >= 3) return [a.輪].concat(Array.isArray(a.穴) ? a.穴.filter(Q => Array.isArray(Q) && Q.length >= 3) : []);
  if (!Array.isArray(a.中心線) || a.中心線.length < 2) return null;
  const px = mpp || 0.1;
  const 左 = Array.isArray(a.幅左m) ? a.幅左m.map(v => v / px) : null, 右 = Array.isArray(a.幅右m) ? a.幅右m.map(v => v / px) : null;
  const 帯 = gsiBandRing(a.中心線, (a.幅m || 2) / px, 左, 右);
  return (帯 && 帯.length >= 3) ? [帯] : null;
}
// 【塗る面が使う辺の種類・2026-12-06】'normal'（通常の道路・線路の辺だけ）／'bridge'（橋の辺だけ）／'any'（トンネル以外）。
//   帯は自分の線の印、縁の線から作った面・交差点の角は中に入る中心線の種類（_gsi線の種）。両方を含む面は長さの多い方。
//   絞る＝false なら 'any'（従来）。塗りの高さ・地面を合わせる範囲・山で隠すの被せが同じ判定を使う
function gsiPaintEdgeKind(a, 絞る) {
  if (!絞る || !a) return 'any';
  if (a.ftCode != null) return a.橋 ? 'bridge' : 'normal';
  if (a.含む橋 === true && a.含む通常 !== true) return 'bridge';
  if (a.含む通常 === true && a.含む橋 !== true) return 'normal';
  if (a.含む橋 === true && a.含む通常 === true && Number.isFinite(a.橋の割合)) return a.橋の割合 >= 0.5 ? 'bridge' : 'normal';
  return 'any';
}
// ══ 道路の実際の幅を、道路の縁の線から測る・2026-11-27 ══
// 【なぜ】中心線の幅員区分（rnkWidth）は「3m以上5.5m未満」のような**区分**しか無く、実幅員は配信されていない。
//   一方、道路縁（ftCode 22xx・道路の両側の線）は**実際の道路の輪郭**なので、中心線から縁までの距離が本来の幅になる。
// 【測り方】中心線の途中を 刻み おきに、進行方向に垂直な線を左右へ伸ばし、最初に当たった縁の線までの距離を取る。
//   ・両端の近く（端から 端の余白 以内）は測らない＝交差点では横道の縁まで伸びて誤るため
//   ・最小 より近い当たりは無視（縁が中心線に接している所）・上限 より遠い当たりも無視（隣の道路の縁）
//   ・左右それぞれ**中央値**をその線の半幅にする（交差点・切れ目の外れ値に強い）
//   ・片側だけ測れたら反対側も同じ幅にする。両側とも測れなければ null（呼ぶ側が幅員区分の幅に落とす）
// 【単位】pts・縁・刻み・上限 はすべて同じ単位（タイル内座標）。戻りも同じ単位。
// 戻り: { 左: 半幅 | null, 右: 半幅 | null, 標本: 測った点の数, 当たり左, 当たり右 }
// 【縁の線分を升目に入れておく・2026-11-30 ユーザー報告「建物を作るのも処理が時間がかかってしまう」】
//   幅を測る半直線は長さ 上限 までなので、当たり得るのは半直線の外接矩形にかかる升目の線分だけ。
//   従来は測る点ごとにタイルの縁の線分を全部なめていた（広い範囲の取り込みで約8秒）。
//   升目は縁の配列ごとに1回だけ作る（同じタイルの中心線どうしで使い回す）。結果は全部なめるのと同じ（最小値を取るだけ）。
const _gsiSegGridCache = new WeakMap();
function _gsiSegGrid(縁, cs) {
  // 升目の大きさは最初に呼ばれたときの値で1つだけ作る（調べる側は半直線の外接矩形にかかる升目を全部見るので、どの大きさでも結果は同じ。
  //   道路の種類ごとに 上限 が違うので、大きさごとに作ると同じタイルで何度も作っていた）
  let G = _gsiSegGridCache.get(縁); if (G) return G;
  const a = [];
  for (const g of 縁) for (let k = 1; k < g.length; k++) a.push(g[k - 1].x, g[k - 1].y, g[k].x, g[k].y);
  const segs = new Float64Array(a), n = a.length / 4, cells = new Map();
  const 鍵 = (cx, cy) => (cx + 1048576) * 2097152 + (cy + 1048576);
  for (let s = 0; s < n; s++) {
    const ax = segs[4 * s], ay = segs[4 * s + 1], bx = segs[4 * s + 2], by = segs[4 * s + 3];
    const x0 = Math.floor(Math.min(ax, bx) / cs), x1 = Math.floor(Math.max(ax, bx) / cs);
    const y0 = Math.floor(Math.min(ay, by) / cs), y1 = Math.floor(Math.max(ay, by) / cs);
    for (let cx = x0; cx <= x1; cx++) for (let cy = y0; cy <= y1; cy++) { const k = 鍵(cx, cy); let L = cells.get(k); if (!L) cells.set(k, L = []); L.push(s); }
  }
  G = { segs, cells, cs, 鍵, 印: new Uint32Array(n), 回: 0 };
  _gsiSegGridCache.set(縁, G);
  return G;
}
function gsiMeasureRoadHalfWidths(pts, 縁, opt) {
  const o = opt || {};
  const 刻み = o.刻み > 0 ? o.刻み : 1, 上限 = o.上限 > 0 ? o.上限 : Infinity, 最小 = o.最小 > 0 ? o.最小 : 0;
  const 端の余白 = o.端の余白 > 0 ? o.端の余白 : 0;
  const 出 = { 左: null, 右: null, 標本: 0, 当たり左: 0, 当たり右: 0 };
  if (!pts || pts.length < 2 || !縁 || !縁.length) return 出;
  // 区間の長さの累積
  const 累 = [0];
  for (let i = 1; i < pts.length; i++) 累.push(累[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y));
  const 全 = 累[累.length - 1];
  if (!(全 > 0)) return 出;
  // 測る位置（端の余白を除く。短すぎる線は真ん中1点）
  const 位置 = [];
  const 余白 = Math.min(端の余白, 全 * 0.25);
  for (let s = 余白; s <= 全 - 余白 + 1e-9; s += 刻み) 位置.push(s);
  if (!位置.length) 位置.push(全 / 2);
  // 1本の半直線と縁の線分の交点までの距離（無ければ Infinity）
  //   旗 globalThis.__GSI_ROAD_WIDTH_GRID = false で従来（測る点ごとに縁の線分を全部なめる）
  const 升 = (Number.isFinite(上限) && !(typeof globalThis !== 'undefined' && globalThis.__GSI_ROAD_WIDTH_GRID === false))
    ? _gsiSegGrid(縁, Math.max(上限, 1e-6)) : null;
  const 当てる = (px, py, dx, dy) => {
    let best = Infinity;
    if (升) {
      const S = 升.segs, cs = 升.cs, 印 = 升.印;
      if (++升.回 >= 4294967295) { 印.fill(0); 升.回 = 1; }
      const 回 = 升.回;
      const qx = px + dx * 上限, qy = py + dy * 上限;
      const x0 = Math.floor(Math.min(px, qx) / cs), x1 = Math.floor(Math.max(px, qx) / cs);
      const y0 = Math.floor(Math.min(py, qy) / cs), y1 = Math.floor(Math.max(py, qy) / cs);
      for (let cx = x0; cx <= x1; cx++) for (let cy = y0; cy <= y1; cy++) {
        const L = 升.cells.get(升.鍵(cx, cy)); if (!L) continue;
        for (const sI of L) {
          if (印[sI] === 回) continue; 印[sI] = 回;
          const ax = S[4 * sI], ay = S[4 * sI + 1], bx = S[4 * sI + 2], by = S[4 * sI + 3];
          const ex = bx - ax, ey = by - ay;
          const den = dx * ey - dy * ex;
          if (Math.abs(den) < 1e-12) continue;
          const t = ((ax - px) * ey - (ay - py) * ex) / den;
          const u = ((ax - px) * dy - (ay - py) * dx) / den;
          if (u < 0 || u > 1 || t < 最小 || t > 上限) continue;
          if (t < best) best = t;
        }
      }
      return best;
    }
    for (const g of 縁) {
      for (let k = 1; k < g.length; k++) {
        const ax = g[k - 1].x, ay = g[k - 1].y, bx = g[k].x, by = g[k].y;
        const ex = bx - ax, ey = by - ay;
        const den = dx * ey - dy * ex;
        if (Math.abs(den) < 1e-12) continue;            // 平行
        const t = ((ax - px) * ey - (ay - py) * ex) / den;   // 半直線上の距離
        const u = ((ax - px) * dy - (ay - py) * dx) / den;   // 線分上の位置
        if (u < 0 || u > 1 || t < 最小 || t > 上限) continue;
        if (t < best) best = t;
      }
    }
    return best;
  };
  const 左ら = [], 右ら = [];
  let j = 1;
  for (const s of 位置) {
    while (j < 累.length - 1 && 累[j] < s) j++;
    const a = pts[j - 1], b = pts[j];
    const L = (累[j] - 累[j - 1]) || 1, f = (s - 累[j - 1]) / L;
    const px = a.x + (b.x - a.x) * f, py = a.y + (b.y - a.y) * f;
    const tx = (b.x - a.x) / L, ty = (b.y - a.y) / L;
    // 左＝進行方向に向かって左（_gsiBand の「左」と同じ向き: (-ty, tx)）
    const dl = 当てる(px, py, -ty, tx), dr = 当てる(px, py, ty, -tx);
    if (Number.isFinite(dl)) 左ら.push(dl);
    if (Number.isFinite(dr)) 右ら.push(dr);
    出.標本++;
  }
  const 中央 = (a) => { if (!a.length) return null; const s = a.slice().sort((x, y) => x - y); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
  出.当たり左 = 左ら.length; 出.当たり右 = 右ら.length;
  let 左 = 中央(左ら), 右 = 中央(右ら);
  if (左 == null && 右 != null) 左 = 右;
  if (右 == null && 左 != null) 右 = 左;
  出.左 = 左; 出.右 = 右;
  return 出;
}
// ══ 交差点の角（隅切り）を道路の縁の線から取る・2026-11-27 ══
// 【なぜ】ユーザー報告「道路が手抜き道路になっている。十字路の面取りというか角の部分が違う」。
//   中心線の帯を交差させただけでは角が直角のまま。実際の角の丸み（隅切り）は**道路縁の線**が持っている。
// 【交差点を見つける】中心線どうしが ①同じ頂点を共有する（次数3以上、または2本が30°以上の角度で会う）
//   ②端点が別の線の途中に乗る（T字）③途中どうしが交わる（十字）。1単位以内の重複はまとめる。
// 戻り: [{ x, y, 線: [中心線の番号…] }]（座標は入力と同じ単位）
function gsiRoadNodes(lines) {
  const 節ら = [];
  const 足す = (x, y, 線) => {
    for (const n of 節ら) if (Math.hypot(n.x - x, n.y - y) <= 1) { for (const l of 線) if (!n.線.includes(l)) n.線.push(l); return; }
    節ら.push({ x, y, 線: 線.slice() });
  };
  // ① 同じ頂点を共有する
  const 頂 = new Map();
  lines.forEach((L, li) => L.forEach((p, vi) => {
    const k = p.x + ',' + p.y;
    let a = 頂.get(k); if (!a) { a = []; 頂.set(k, a); }
    a.push({ li, vi, 端: vi === 0 || vi === L.length - 1 });
  }));
  for (const [k, a] of 頂) {
    const 線 = [...new Set(a.map(e => e.li))];
    if (線.length < 2) continue;
    const 次数 = a.reduce((s, e) => s + (e.端 ? 1 : 2), 0);
    const [x, y] = k.split(',').map(Number);
    if (次数 >= 3) { 足す(x, y, 線); continue; }
    // 2本の端どうし: 曲がる角度が30°以上なら角として扱う（まっすぐ続くだけなら帯で足りる）
    const 向き = a.map(e => { const L = lines[e.li]; const q = L[e.vi === 0 ? 1 : L.length - 2];
      const dx = q.x - x, dy = q.y - y, n = Math.hypot(dx, dy) || 1; return [dx / n, dy / n]; });
    const cos = 向き[0][0] * 向き[1][0] + 向き[0][1] * 向き[1][1];   // 反対向き（-1）＝まっすぐ
    if (cos > Math.cos(150 * Math.PI / 180)) 足す(x, y, 線);
  }
  // ②③ 端点が途中に乗る・途中どうしが交わる
  //   線ごとの外接矩形が重ならない組は飛ばす（1タイルに中心線が数百本あっても重くしない）
  const 箱 = lines.map(L => { let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const p of L) { if (p.x < x0) x0 = p.x; if (p.y < y0) y0 = p.y; if (p.x > x1) x1 = p.x; if (p.y > y1) y1 = p.y; }
    return [x0, y0, x1, y1]; });
  for (let i = 0; i < lines.length; i++) for (let j = i + 1; j < lines.length; j++) {
    const A = lines[i], B = lines[j], bi = 箱[i], bj = 箱[j];
    if (bi[0] > bj[2] || bj[0] > bi[2] || bi[1] > bj[3] || bj[1] > bi[3]) continue;
    for (let a = 1; a < A.length; a++) for (let b = 1; b < B.length; b++) {
      const p = A[a - 1], q = A[a], r = B[b - 1], s = B[b];
      const ex = q.x - p.x, ey = q.y - p.y, fx = s.x - r.x, fy = s.y - r.y;
      const den = ex * fy - ey * fx;
      if (Math.abs(den) < 1e-9) continue;
      const t = ((r.x - p.x) * fy - (r.y - p.y) * fx) / den, u = ((r.x - p.x) * ey - (r.y - p.y) * ex) / den;
      const 余 = 1e-6;
      if (t < -余 || t > 1 + 余 || u < -余 || u > 1 + 余) continue;
      // 両方とも端点どうし（=①で扱った）は除く
      const 端A = (a === 1 && t <= 余) || (a === A.length - 1 && t >= 1 - 余);
      const 端B = (b === 1 && u <= 余) || (b === B.length - 1 && u >= 1 - 余);
      if (端A && 端B) continue;
      足す(p.x + ex * t, p.y + ey * t, [i, j]);
    }
  }
  return 節ら;
}
// ══ 道路の面を道路縁の線から作る・2026-11-27 ══
// 【ユーザー指摘】「貼り合わせているのがバレてないか？」「交差点も含めた点を取得しそれらを結べば一つの面になるのではないのか？」
//   「すべてで一つというのが難しければ交差点のような複雑な形でないところで区切って貼り合わせるのもあり」
// 【作り方】道路の輪郭そのもの（道路縁の線）で囲まれた領域を面にする。
//   1) 線分の集まり＝道路縁の線＋タイルの四辺＋**切り線**（交差点の近くで道路を横切る短い線）
//      ・切り線は中心線に垂直に、左右の縁の線まで（最初に当たった所）。交差点から 上半幅×2＋6m の所（交差点の面と区間の面を分ける）
//      ・縁の線の端どうしが 継ぎ 以内で離れていれば短い線でつなぐ（データの小さな切れ目で面が漏れないように）
//   2) 交点で割って平面のグラフにし、行き止まりの枝を落とし、囲まれた面（面積が正）をたどる
//   3) 中心線の点（3mおき）を含む面＝道路の面。タイルの外の面は捨てる
//   4) 漏れの検査: 面の中の点（格子）のうち、どの中心線からも 上半幅×2＋2m より遠い点が5%を超える面は捨てる
//      （縁の線が切れている所＝敷地の出入口などから街区へ漏れた面）
//   隣の面とは切り線・タイルの境目の線を**まったく同じ点で**共有する＝貼り合わせの継ぎ目が出ない。
// 戻り: { 面: [{ 輪（タイル内座標）, 線: [含む中心線の番号] }], 覆う線: Set（全部が面に入った中心線）, 節ら, 理由 }
function gsiRoadFacesInTile(芯ら, 縁線, ext, 単位m, opt) {
  const o = opt || {};
  const 出 = { 面: [], 覆う線: new Set(), 節ら: [], 理由: {} };
  const 数 = (k) => { 出.理由[k] = (出.理由[k] || 0) + 1; };
  if (!縁線 || !縁線.length || !芯ら || !芯ら.length) return 出;
  const 継ぎ = (o.継ぎm || 0.5) / 単位m, 最小 = 0.3 / 単位m;
  const 節ら = gsiRoadNodes(芯ら.map(d => d.細)); 出.節ら = 節ら;
  // ── 中心線の長さと点 ──
  const 線 = 芯ら.map(d => {
    const P = d.細, 累 = [0];
    for (let k = 1; k < P.length; k++) 累.push(累[k - 1] + Math.hypot(P[k].x - P[k - 1].x, P[k].y - P[k - 1].y));
    return { P, 累, 全: 累[累.length - 1] };
  });
  const 点at = (L, s) => {
    let k = 1; while (k < L.P.length - 1 && L.累[k] < s) k++;
    const a = L.P[k - 1], b = L.P[k], len = (L.累[k] - L.累[k - 1]) || 1, f = Math.max(0, Math.min(1, (s - L.累[k - 1]) / len));
    return { x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f, tx: (b.x - a.x) / len, ty: (b.y - a.y) / len };
  };
  const 位置 = (L, q) => {
    let bs = 0, bd = Infinity;
    for (let k = 1; k < L.P.length; k++) {
      const a = L.P[k - 1], b = L.P[k], ex = b.x - a.x, ey = b.y - a.y, L2 = ex * ex + ey * ey;
      let t = L2 > 0 ? ((q.x - a.x) * ex + (q.y - a.y) * ey) / L2 : 0; t = Math.max(0, Math.min(1, t));
      const dd = Math.hypot(a.x + ex * t - q.x, a.y + ey * t - q.y);
      if (dd < bd) { bd = dd; bs = L.累[k - 1] + Math.sqrt(L2) * t; }
    }
    return bs;
  };
  const 当てる = (px, py, dx, dy, lim) => {
    let best = Infinity;
    for (const g of 縁線) for (let k = 1; k < g.length; k++) {
      const a = g[k - 1], b = g[k], ex = b.x - a.x, ey = b.y - a.y, den = dx * ey - dy * ex;
      if (Math.abs(den) < 1e-12) continue;
      const t = ((a.x - px) * ey - (a.y - py) * ex) / den, u = ((a.x - px) * dy - (a.y - py) * dx) / den;
      if (u < -1e-9 || u > 1 + 1e-9 || t < 最小 || t > lim) continue;
      if (t < best) best = t;
    }
    return best;
  };
  // ── 1) 線分の集まり ──
  const 段 = [];
  const 足す = (a, b) => { if (Math.hypot(b.x - a.x, b.y - a.y) > 1e-9) 段.push([{ x: a.x, y: a.y }, { x: b.x, y: b.y }]); };
  for (const g of 縁線) for (let k = 1; k < g.length; k++) 足す(g[k - 1], g[k]);
  // 【分離帯の線も辺にする・2026-11-29 ユーザー指摘「道路の隙間も含めて埋めちゃってるじゃん」】
  //   道路構成線のうち分離帯（ftCode 2411。地理院地図で道路の中に描かれる細い二重線の細長い形）は、道路の縁の線（22xx）に入っていない。
  //   辺にしないと分離帯ごと1つの道路の面になり、分離帯まで道路の色で塗っていた。辺にすれば、閉じた分離帯は道路の面の穴（島）、
  //   タイルの縁で切れた分離帯は道路の面と別の面になる。**幅の実測（gsiRoadCoreEntry）には使わない**（分離帯で止まると幅が半分になる）。
  //   縁の線の切れ目を閉じる処理（下）にも入れない（分離帯の端と道路の縁をつなぐと道路の面が分かれる）。
  //   旗 globalThis.__GSI_ROAD_MEDIAN = false で従来（分離帯を見ない）＝陽性対照。
  // 【1つの分離帯が複数の線に分かれて来る】実データでタイルの余白で2本に分かれ、継ぎ目が1m弱ずれていた。
  //   端点どうしを 1.5m 以内でつなぎ、始めと終わりが 1.5m 以内なら閉じた輪とする。閉じないもの（片側だけの線）は使わない。
  const 分離帯輪 = [];
  if (Array.isArray(o.分離帯) && o.分離帯.length && !(typeof globalThis !== 'undefined' && globalThis.__GSI_ROAD_MEDIAN === false)) {
    const 許 = 1.5 / 単位m, 距 = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
    const 閉じた = (g) => 距(g[0], g[g.length - 1]) <= 1e-9;
    const 片ら = o.分離帯.filter(g => Array.isArray(g) && g.length >= 2).map(g => g.slice());
    for (let 変 = true; 変;) {
      変 = false;
      for (let i = 0; i < 片ら.length && !変; i++) {
        const A = 片ら[i]; if (!A || 閉じた(A)) continue;
        for (let j = 0; j < 片ら.length; j++) {
          const B = 片ら[j]; if (j === i || !B || 閉じた(B)) continue;
          let C = null;
          if (距(A[A.length - 1], B[0]) <= 許) C = A.concat(B.slice(1));
          else if (距(A[A.length - 1], B[B.length - 1]) <= 許) C = A.concat(B.slice(0, -1).reverse());
          else if (距(A[0], B[B.length - 1]) <= 許) C = B.concat(A.slice(1));
          else if (距(A[0], B[0]) <= 許) C = B.slice().reverse().concat(A.slice(1));
          if (C) { 片ら[i] = C; 片ら[j] = null; 変 = true; break; }
        }
      }
    }
    for (const g of 片ら) {
      if (!g || g.length < 3) continue;
      const R = 閉じた(g) ? g : (距(g[0], g[g.length - 1]) <= 許 ? g.concat([g[0]]) : null);
      if (!R || R.length < 4) { if (R === null) 数('閉じない分離帯'); continue; }
      let a2 = 0; for (let k = 0; k < R.length - 1; k++) a2 += R[k].x * R[k + 1].y - R[k + 1].x * R[k].y;
      if (Math.abs(a2 / 2) * 単位m * 単位m < 4) continue;   // 4m² 未満は描いても見えない（島と同じ）
      分離帯輪.push(R);
    }
    for (const R of 分離帯輪) for (let k = 1; k < R.length; k++) 足す(R[k - 1], R[k]);
    出.分離帯 = 分離帯輪.length;
  }
  // 縁の線の小さな切れ目を閉じる（端点が他のどの端点とも一致しないものどうし）
  const 端 = new Map();
  縁線.forEach((g, gi) => { for (const e of [0, g.length - 1]) { const q = g[e], k = q.x + ',' + q.y; if (!端.has(k)) 端.set(k, []); 端.get(k).push({ q, gi }); } });
  const 浮く = [...端.values()].filter(a => a.length === 1).map(a => a[0]);
  const 使った = new Set();
  for (let i = 0; i < 浮く.length; i++) {
    if (使った.has(i)) continue;
    let bj = -1, bd = 継ぎ;
    for (let j = 0; j < 浮く.length; j++) {
      if (j === i || 使った.has(j) || 浮く[j].gi === 浮く[i].gi) continue;
      const d = Math.hypot(浮く[j].q.x - 浮く[i].q.x, 浮く[j].q.y - 浮く[i].q.y);
      if (d <= bd) { bd = d; bj = j; }
    }
    if (bj >= 0) { 足す(浮く[i].q, 浮く[bj].q); 使った.add(i); 使った.add(bj); 数('切れ目を閉じた'); }
  }
  // 道路の側面の切れ目（敷地の出入口・踏切など、数m）も閉じる。条件: 2つの端点が 隙間の上限 以内／つなぐ線が
  //   どの中心線とも交わらない（横道の入口はその中心線が通るので閉じない）／一番近い中心線と平行（25°以内）／
  //   両端の中心線からの距離の差が 1m 以内＝同じ側面の続き。実データで道路の縁が5mほど切れて面が街区へ漏れていた。
  const 隙間の上限 = (o.隙間m || 12) / 単位m;
  const 中心線と交わる = (a, b) => 線.some(L => { for (let k = 1; k < L.P.length; k++) {
    const c = L.P[k - 1], d = L.P[k], ex = b.x - a.x, ey = b.y - a.y, fx = d.x - c.x, fy = d.y - c.y, den = ex * fy - ey * fx;
    if (Math.abs(den) < 1e-12) continue;
    const t = ((c.x - a.x) * fy - (c.y - a.y) * fx) / den, u = ((c.x - a.x) * ey - (c.y - a.y) * ex) / den;
    if (t >= 0 && t <= 1 && u >= 0 && u <= 1) return true; } return false; });
  const 一番近い線 = (q) => { let best = null;
    for (let i = 0; i < 線.length; i++) { const L = 線[i]; for (let k = 1; k < L.P.length; k++) {
      const a = L.P[k - 1], b = L.P[k], ex = b.x - a.x, ey = b.y - a.y, L2 = ex * ex + ey * ey; if (!(L2 > 0)) continue;
      let t = ((q.x - a.x) * ex + (q.y - a.y) * ey) / L2; t = Math.max(0, Math.min(1, t));
      const d = Math.hypot(a.x + ex * t - q.x, a.y + ey * t - q.y);
      if (!best || d < best.d) best = { d, i, tx: ex / Math.sqrt(L2), ty: ey / Math.sqrt(L2) }; } }
    return best; };
  //   旗 globalThis.__GSI_ROAD_SIDE_GAP = false で閉じない・切り線もずらさない（従来）＝陽性対照
  const _側面 = !(typeof globalThis !== 'undefined' && globalThis.__GSI_ROAD_SIDE_GAP === false);
  for (let i = 0; i < 浮く.length && _側面; i++) {
    if (使った.has(i)) continue;
    const p = 浮く[i].q, np = 一番近い線(p); if (!np || np.d > 芯ら[np.i].上半幅 * 2) continue;
    let bj = -1, bd = 隙間の上限;
    for (let j = 0; j < 浮く.length; j++) {
      if (j === i || 使った.has(j)) continue;
      const q = 浮く[j].q, d = Math.hypot(q.x - p.x, q.y - p.y);
      if (d > bd || d < 1e-9) continue;
      const nq = 一番近い線(q); if (!nq || nq.i !== np.i || Math.abs(nq.d - np.d) > 1 / 単位m) continue;
      if (Math.abs(((q.x - p.x) * np.ty - (q.y - p.y) * np.tx) / d) > Math.sin(25 * Math.PI / 180)) continue;
      if (中心線と交わる(p, q)) continue;
      bd = d; bj = j;
    }
    if (bj >= 0) { 足す(p, 浮く[bj].q); 使った.add(i); 使った.add(bj); 数('側面の切れ目を閉じた'); }
  }
  // 切り線: 交差点の近く（交差点から 離れ）で道路を横切る＝交差点の面と道路の区間の面を分ける。
  //   区間ごとに別の面にしておくと、縁の線の切れ目から漏れても、その区間の面1つだけで済む（その区間は帯に戻る）。
  //   交差点が無い端（行き止まり・タイルの縁）の側は切らない。区間が短く両側の切り線が近すぎるときは真ん中に1本。
  const 切る = (i, s0) => {
    // 予定の位置で左右の縁に当たらなければ（縁の切れ目）、1mずつ前後にずらして探す（最大6m）
    let c, nx, ny, hl, hr; const lim = 芯ら[i].上半幅 * 2.5;
    for (const d of (_側面 ? [0, 1, -1, 2, -2, 3, -3, 4, -4, 5, -5, 6, -6] : [0])) {
      const s = s0 + d / 単位m; if (s <= 0 || s >= 線[i].全) continue;
      c = 点at(線[i], s); nx = -c.ty; ny = c.tx;
      hl = 当てる(c.x, c.y, nx, ny, lim); hr = 当てる(c.x, c.y, -nx, -ny, lim);
      if (Number.isFinite(hl) && Number.isFinite(hr)) break;
    }
    if (!Number.isFinite(hl) || !Number.isFinite(hr)) { 数('切り線の縁が無い'); return; }
    const 越 = 0.05 / 単位m;   // 縁の線を確実に横切る（はみ出した先は行き止まりの枝として落ちる）
    足す({ x: c.x + nx * (hl + 越), y: c.y + ny * (hl + 越) }, { x: c.x - nx * (hr + 越), y: c.y - ny * (hr + 越) });
    数('切り線');
  };
  for (let i = 0; i < 線.length; i++) {
    const L = 線[i], 離れ = 2 * 芯ら[i].上半幅 + 6 / 単位m, 間あき = 4 / 単位m;
    const ss = 節ら.filter(n => n.線.includes(i)).map(n => 位置(L, n)).sort((a, b) => a - b);
    if (!ss.length) continue;
    const 区 = [[0, ss[0], false, true]];
    for (let k = 1; k < ss.length; k++) 区.push([ss[k - 1], ss[k], true, true]);
    区.push([ss[ss.length - 1], L.全, true, false]);
    for (const [a, b, 頭, 尾] of 区) {
      const len = b - a; if (len < 1e-6) continue;
      if (頭 && 尾) {
        if (len >= 2 * 離れ + 間あき) { 切る(i, a + 離れ); 切る(i, b - 離れ); }
        else if (len >= 離れ) 切る(i, (a + b) / 2);
      } else if (頭 && len >= 離れ + 間あき) 切る(i, a + 離れ);
      else if (尾 && len >= 離れ + 間あき) 切る(i, b - 離れ);
    }
  }
  // タイルの四辺
  const 角 = [{ x: 0, y: 0 }, { x: ext, y: 0 }, { x: ext, y: ext }, { x: 0, y: ext }];
  for (let k = 0; k < 4; k++) 足す(角[k], 角[(k + 1) % 4]);
  // ── 2) 交点で割る（格子で組を絞る）──
  const N = 段.length, 割 = 段.map(([a, b]) => [{ t: 0, p: a }, { t: 1, p: b }]);
  const C = 64, 格 = new Map();
  段.forEach(([a, b], i) => {
    const x0 = Math.floor(Math.min(a.x, b.x) / C), x1 = Math.floor(Math.max(a.x, b.x) / C);
    const y0 = Math.floor(Math.min(a.y, b.y) / C), y1 = Math.floor(Math.max(a.y, b.y) / C);
    for (let gx = x0; gx <= x1; gx++) for (let gy = y0; gy <= y1; gy++) { const k = gx + ',' + gy; if (!格.has(k)) 格.set(k, []); 格.get(k).push(i); }
  });
  const 見た組 = new Set(), ε = 1e-9;
  for (const 群 of 格.values()) for (let m = 0; m < 群.length; m++) for (let n = m + 1; n < 群.length; n++) {
    const i = 群[m], j = 群[n], 鍵 = i < j ? i * N + j : j * N + i;
    if (見た組.has(鍵)) continue; 見た組.add(鍵);
    const [a, b] = 段[i], [c, d] = 段[j];
    const ex = b.x - a.x, ey = b.y - a.y, fx = d.x - c.x, fy = d.y - c.y, den = ex * fy - ey * fx;
    if (Math.abs(den) < 1e-12) {
      // 平行: 一直線上で重なっていれば、互いの端点で割る
      const L2 = ex * ex + ey * ey; if (!(L2 > 0)) continue;
      if (Math.abs(ex * (c.y - a.y) - ey * (c.x - a.x)) / Math.sqrt(L2) > 1e-6) continue;
      for (const q of [c, d]) { const t = ((q.x - a.x) * ex + (q.y - a.y) * ey) / L2; if (t > ε && t < 1 - ε) 割[i].push({ t, p: q }); }
      const M2 = fx * fx + fy * fy;
      for (const q of [a, b]) { const u = ((q.x - c.x) * fx + (q.y - c.y) * fy) / M2; if (u > ε && u < 1 - ε) 割[j].push({ t: u, p: q }); }
      continue;
    }
    const t = ((c.x - a.x) * fy - (c.y - a.y) * fx) / den, u = ((c.x - a.x) * ey - (c.y - a.y) * ex) / den;
    if (t < -ε || t > 1 + ε || u < -ε || u > 1 + ε) continue;
    // 端点に当たるときは端点そのものを使う（丸めで別の点にしない）
    const p = t <= ε ? a : t >= 1 - ε ? b : u <= ε ? c : u >= 1 - ε ? d : { x: a.x + ex * t, y: a.y + ey * t };
    if (t > ε && t < 1 - ε) 割[i].push({ t, p });
    if (u > ε && u < 1 - ε) 割[j].push({ t: u, p });
  }
  // ── グラフ ──
  const 頂 = [], 番 = new Map();
  const 頂番 = (p) => { const k = p.x.toFixed(5) + ',' + p.y.toFixed(5); let v = 番.get(k); if (v == null) { v = 頂.length; 頂.push({ x: p.x, y: p.y }); 番.set(k, v); } return v; };
  const 辺 = new Set(), 隣 = [];
  for (const L of 割) {
    L.sort((p, q) => p.t - q.t);
    let 前 = 頂番(L[0].p);
    for (let k = 1; k < L.length; k++) {
      const v = 頂番(L[k].p); if (v === 前) continue;
      const 鍵 = 前 < v ? 前 + ',' + v : v + ',' + 前;
      if (!辺.has(鍵)) { 辺.add(鍵); (隣[前] = 隣[前] || []).push(v); (隣[v] = 隣[v] || []).push(前); }
      前 = v;
    }
  }
  // 行き止まりの枝を落とす
  const 次数 = 頂.map((_, v) => (隣[v] || []).length), 消 = new Uint8Array(頂.length), 待 = [];
  for (let v = 0; v < 頂.length; v++) if (次数[v] <= 1) 待.push(v);
  while (待.length) {
    const v = 待.pop(); if (消[v]) continue; 消[v] = 1;
    for (const w of 隣[v] || []) if (!消[w]) { 次数[w]--; if (次数[w] <= 1) 待.push(w); }
  }
  for (let v = 0; v < 頂.length; v++) if (隣[v]) {
    隣[v] = 隣[v].filter(w => !消[w]);
    const p = 頂[v];
    隣[v].sort((a, b) => Math.atan2(頂[a].y - p.y, 頂[a].x - p.x) - Math.atan2(頂[b].y - p.y, 頂[b].x - p.x));
  }
  // ── 面をたどる（囲まれた面は面積が正）──
  // 【島（穴）・2026-11-28 ユーザー指摘「島：どれもNG。ちゃんと島も取り込め」】
  //   線のつながり（成分）ごとに、外まわりは面積が負の輪になる。ほかの成分の面の中にある負の輪は、その面の「穴」＝島
  //   （中央分離帯・環状交差点の真ん中など、縁の線が閉じていて外とつながらない形）。従来は負の輪を捨てていたので島まで塗っていた。
  //   旗 globalThis.__GSI_ROAD_ISLANDS = false で従来（島も道路の色で塗る）
  const _島も = !(typeof globalThis !== 'undefined' && globalThis.__GSI_ROAD_ISLANDS === false);
  const 成 = new Int32Array(頂.length).fill(-1);
  if (_島も) {
    let n成 = 0;
    for (let v = 0; v < 頂.length; v++) {
      if (消[v] || !隣[v] || 成[v] >= 0) continue;
      const 待2 = [v]; 成[v] = n成;
      while (待2.length) { const a = 待2.pop(); for (const w of 隣[a] || []) if (成[w] < 0 && !消[w]) { 成[w] = n成; 待2.push(w); } }
      n成++;
    }
  }
  const 通 = new Set(), 面ら = [], 外まわり = [];
  for (let u0 = 0; u0 < 頂.length; u0++) {
    if (消[u0] || !隣[u0]) continue;
    for (const v0 of 隣[u0]) {
      if (通.has(u0 + '>' + v0)) continue;
      const 輪 = []; let u = u0, v = v0, 歩 = 0;
      do {
        通.add(u + '>' + v); 輪.push(u);
        const A = 隣[v], i = A.indexOf(u), w = A[(i - 1 + A.length) % A.length];
        u = v; v = w;
      } while (!(u === u0 && v === v0) && ++歩 < 200000);
      let a2 = 0; for (let k = 0; k < 輪.length; k++) { const p = 頂[輪[k]], q = 頂[輪[(k + 1) % 輪.length]]; a2 += p.x * q.y - q.x * p.y; }
      if (a2 > 0) 面ら.push({ 番: 輪, 面積: a2 / 2, 成: 成[u0], 穴: [] });
      else if (_島も && a2 < 0) 外まわり.push({ 番: 輪, 面積: -a2 / 2, 成: 成[u0] });
    }
  }
  if (_島も) {
    // 各成分の外まわりを、それを囲む一番小さい（ほかの成分の）面の穴にする
    const _中2 = (P, q) => { let c = false; for (let i = 0, j = P.length - 1; i < P.length; j = i++) { const a = P[i], b = P[j]; if ((a.y > q.y) !== (b.y > q.y) && q.x < (b.x - a.x) * (q.y - a.y) / (b.y - a.y) + a.x) c = !c; } return c; };
    const 箱ら = 面ら.map(f => { let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (const v of f.番) { const q = 頂[v]; if (q.x < x0) x0 = q.x; if (q.y < y0) y0 = q.y; if (q.x > x1) x1 = q.x; if (q.y > y1) y1 = q.y; } return [x0, y0, x1, y1]; });
    for (const H of 外まわり) {
      const h = 頂[H.番[0]];
      let 最 = null;
      面ら.forEach((f, k) => {
        if (f.成 === H.成 || f.面積 <= H.面積) return;
        const b = 箱ら[k]; if (h.x < b[0] || h.x > b[2] || h.y < b[1] || h.y > b[3]) return;
        if (最 && f.面積 >= 最.面積) return;
        if (_中2(f.番.map(v => 頂[v]), h)) 最 = f;
      });
      if (最) 最.穴.push(H);
    }
  }
  // ── 3) 道路の面を選ぶ ──
  const 標 = [], 間 = 3 / 単位m;
  線.forEach((L, i) => {
    for (let s = 間 / 2; s < L.全; s += 間) { const q = 点at(L, s); if (q.x > 0 && q.x < ext && q.y > 0 && q.y < ext) 標.push({ x: q.x, y: q.y, i }); }
  });
  const 中 = (P, q) => { let c = false; for (let i = 0, j = P.length - 1; i < P.length; j = i++) { const a = P[i], b = P[j]; if ((a.y > q.y) !== (b.y > q.y) && q.x < (b.x - a.x) * (q.y - a.y) / (b.y - a.y) + a.x) c = !c; } return c; };
  // 【速くする（結果は同じ）・2026-11-30 ユーザー報告「建物を作るのも処理が時間がかかってしまう」】
  //   広い範囲の取り込みで、点が面の中かの判定（中）と中心線への近さ（近さ）を総当たりしていた（合わせて約6秒）。
  //   ① 外接矩形の外の点は判定せずに外（上下は厳密に外・左右は計算誤差より大きい余白をとって外）
  //   ② 面に入る見本の点は升目で絞ってから、元の順番のまま判定する
  //   ③ 近さは中心線の線分を升目に入れ、点のまわりの升目の線分だけ見る（升目は一番大きい許容距離より大きい）
  //   ④ 漏れの検査の格子の点は、行ごとに輪の辺との交わりを1回だけ出して数える（同じ式・同じ値）
  //   旗 globalThis.__GSI_ROAD_FACE_FAST = false で従来（総当たり）＝陽性対照（結果は同じで遅い）。
  const _速 = !(typeof globalThis !== 'undefined' && globalThis.__GSI_ROAD_FACE_FAST === false);
  const _箱M = new WeakMap();
  const _箱of = (P) => { let b = _箱M.get(P); if (!b) { b = [Infinity, Infinity, -Infinity, -Infinity];
    for (const q of P) { if (q.x < b[0]) b[0] = q.x; if (q.y < b[1]) b[1] = q.y; if (q.x > b[2]) b[2] = q.x; if (q.y > b[3]) b[3] = q.y; } _箱M.set(P, b); } return b; };
  const 中速 = (P, q) => {
    if (_速 && P.length) { const b = _箱of(P);
      if (q.y >= b[3] || q.y < b[1]) return false;
      const e = 1e-9 * (1 + Math.abs(b[0]) + Math.abs(b[2]));
      if (q.x > b[2] + e || q.x < b[0] - e) return false; }
    return 中(P, q);
  };
  // 見本の点の升目（② 用。見本は下で全部積んでから作る）
  let _標升 = null;
  const _標を升目に = () => { if (!_速) return; const n = 16, cs = ext / n; const cells = new Map();
    標.forEach((q, k) => { const cx = Math.floor(q.x / cs), cy = Math.floor(q.y / cs), key = cx * 4096 + cy; let L = cells.get(key); if (!L) cells.set(key, L = []); L.push(k); });
    _標升 = { cells, cs }; };
  const _箱の中の見本 = (x0, y0, x1, y1) => {
    if (!_標升) return 標;
    const { cells, cs } = _標升, out = [];
    const a0 = Math.floor(x0 / cs), a1 = Math.floor(x1 / cs), b0 = Math.floor(y0 / cs), b1 = Math.floor(y1 / cs);
    if ((a1 - a0 + 1) * (b1 - b0 + 1) > cells.size) return 標;
    for (let cx = a0; cx <= a1; cx++) for (let cy = b0; cy <= b1; cy++) { const L = cells.get(cx * 4096 + cy); if (L) for (const k of L) out.push(k); }
    out.sort((m, n) => m - n);
    return out.map(k => 標[k]);
  };
  // ③ 中心線の線分の升目
  let _線升 = null;
  if (_速) {
    let 最大 = 0; const 線分 = [];
    線.forEach((L, i) => { const lim = 芯ら[i].上半幅 * 2 + 2 / 単位m; if (lim > 最大) 最大 = lim;
      for (let k = 1; k < L.P.length; k++) 線分.push(i, k); });
    const cs = Math.max(最大, 1e-6), cells = new Map(), 鍵 = (cx, cy) => (cx + 1048576) * 2097152 + (cy + 1048576);
    for (let m = 0; m < 線分.length; m += 2) { const i = 線分[m], k = 線分[m + 1], a = 線[i].P[k - 1], b = 線[i].P[k];
      const x0 = Math.floor(Math.min(a.x, b.x) / cs), x1 = Math.floor(Math.max(a.x, b.x) / cs), y0 = Math.floor(Math.min(a.y, b.y) / cs), y1 = Math.floor(Math.max(a.y, b.y) / cs);
      for (let cx = x0; cx <= x1; cx++) for (let cy = y0; cy <= y1; cy++) { const key = 鍵(cx, cy); let L = cells.get(key); if (!L) cells.set(key, L = []); L.push(i, k); } }
    _線升 = { cells, cs, 鍵 };
  }
  _標を升目に();
  // 【漏れの判定はその面に入っている中心線だけで見る・2026-11-29 ユーザー指摘「道路の隙間も含めて埋めちゃってるじゃん」】
  //   従来は「タイルの中のどれかの中心線に近いか」で見ていた。幅の広い道路（区分の上限の半分＋1.5m＝21.5m）の近くでは
  //   45m 以内なら何でも通るので、並んだ道路の間の細長い隙間（分離帯）が、遠くでつながった別の道路の中心線で選ばれても
  //   漏れと判定されなかった（実測: 大分市の国道沿いで、下の交差点の幅4mの道路の中心線しか入っていない幅数mの隙間が 1071m² の道路の面になった）。
  //   面を選んだ理由はその面に入っている中心線なので、近さもその中心線で測る。
  //   旗 globalThis.__GSI_ROAD_LEAK_OWN_LINES = false で従来（タイルの中のどの中心線でもよい）＝陽性対照。
  const _自分の線で = !(typeof globalThis !== 'undefined' && globalThis.__GSI_ROAD_LEAK_OWN_LINES === false);
  const 近さ = (q, 対象) => {   // 中心線（対象＝その面に入っている中心線の番号の集合。無ければ全部）に 上半幅×2＋2m 以内か
    if (_線升) {
      const { cells, cs, 鍵 } = _線升, cx = Math.floor(q.x / cs), cy = Math.floor(q.y / cs);
      for (let ax = cx - 1; ax <= cx + 1; ax++) for (let ay = cy - 1; ay <= cy + 1; ay++) {
        const S = cells.get(鍵(ax, ay)); if (!S) continue;
        for (let m = 0; m < S.length; m += 2) {
          const i = S[m]; if (対象 && !対象.has(i)) continue;
          const k = S[m + 1], L = 線[i], lim = 芯ら[i].上半幅 * 2 + 2 / 単位m;
          const a = L.P[k - 1], b = L.P[k], ex = b.x - a.x, ey = b.y - a.y, L2 = ex * ex + ey * ey;
          let t = L2 > 0 ? ((q.x - a.x) * ex + (q.y - a.y) * ey) / L2 : 0; t = Math.max(0, Math.min(1, t));
          if (Math.hypot(a.x + ex * t - q.x, a.y + ey * t - q.y) <= lim) return true;
        }
      }
      return false;
    }
    for (let i = 0; i < 線.length; i++) {
      if (対象 && !対象.has(i)) continue;
      const L = 線[i], lim = 芯ら[i].上半幅 * 2 + 2 / 単位m;
      for (let k = 1; k < L.P.length; k++) {
        const a = L.P[k - 1], b = L.P[k], ex = b.x - a.x, ey = b.y - a.y, L2 = ex * ex + ey * ey;
        let t = L2 > 0 ? ((q.x - a.x) * ex + (q.y - a.y) * ey) / L2 : 0; t = Math.max(0, Math.min(1, t));
        if (Math.hypot(a.x + ex * t - q.x, a.y + ey * t - q.y) <= lim) return true;
      }
    }
    return false;
  };
  // 【島の輪・2026-11-28】閉じた縁の線で、中にほかの縁の線が無いもの＝島（中央分離帯・環状交差点の真ん中）。
  //   地理院の中心線は島の真ん中を通して描かれている（実データで確認）ので、「中心線が入っている面＝道路」だけでは
  //   島の中まで道路に選ばれる（しかも交差点の切り線で島が細かく割られる）。島の輪の中に収まる面は道路にしない。
  const 島輪 = [];
  if (_島も) {
    // 閉じた分離帯（2411）も島の候補（中に縁が無いか・外側が道路かは縁の線と同じ規則で確かめる）
    const _縁と分離帯 = 分離帯輪.length ? 縁線.concat(分離帯輪) : 縁線;
    const 閉 = _縁と分離帯.filter(g => g.length >= 4 && g[0].x === g[g.length - 1].x && g[0].y === g[g.length - 1].y);
    for (const g of 閉) {
      let a2 = 0; for (let k = 0; k < g.length - 1; k++) a2 += g[k].x * g[k + 1].y - g[k + 1].x * g[k].y;
      if (Math.abs(a2 / 2) * 単位m * 単位m < 4) continue;   // 4m² 未満は描いても見えない
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (const q of g) { if (q.x < x0) x0 = q.x; if (q.y < y0) y0 = q.y; if (q.x > x1) x1 = q.x; if (q.y > y1) y1 = q.y; }
      const 中に縁 = _縁と分離帯.some(h => h !== g && h.some(q => q.x > x0 && q.x < x1 && q.y > y0 && q.y < y1 && 中(g, q)
        && !g.some(r => Math.abs(r.x - q.x) < 1e-6 && Math.abs(r.y - q.y) < 1e-6)));
      if (!中に縁) 島輪.push({ P: g, 箱: [x0, y0, x1, y1] });
    }
  }
  const 島の上1 = (I, q) => {   // その島の輪の中か縁の上（0.05m 以内）
    const tol = 0.05 / 単位m;
    const b = I.箱; if (q.x < b[0] - tol || q.x > b[2] + tol || q.y < b[1] - tol || q.y > b[3] + tol) return false;
    if (中(I.P, q)) return true;
    for (let k = 1; k < I.P.length; k++) {
      const a = I.P[k - 1], c = I.P[k], ex = c.x - a.x, ey = c.y - a.y, L2 = ex * ex + ey * ey;
      let t = L2 > 0 ? ((q.x - a.x) * ex + (q.y - a.y) * ey) / L2 : 0; t = Math.max(0, Math.min(1, t));
      if (Math.hypot(a.x + ex * t - q.x, a.y + ey * t - q.y) <= tol) return true;
    }
    return false;
  };
  const 島の中 = (q) => 島輪.some(I => { const b = I.箱; return q.x > b[0] && q.x < b[2] && q.y > b[1] && q.y < b[3] && 中(I.P, q); });
  const 採 = [];
  // 島の成分（道路の面の穴になった成分）の内側の面は道路にしない（島の中を通る中心線で選ばれないように）
  const 島の成分 = new Set();
  // 【道路と道路の隙間・2026-11-29】面を選んだ中心線（その面に入っている中心線）から遠い所が半分を超える面は、
  //   別の道路の脇の細長い隙間（分離帯など）が、端でつながった道路の中心線で選ばれたもの。道路にしない。
  //   実データ（大分市の国道沿い・1250面）でこの判定に当たったのは隙間の3面だけ（68〜95%）。本物の道路の面は 21% 以下だった。
  const 隙間の割合 = 0.5;
  // 漏れの検査（島の中は数えない）。入の線＝その面を選んだ中心線の番号の集合（null なら自分の線では測らない）
  const 漏れの判定 = (f, P, 穴P, 箱, 入の線) => {
    const [x0, y0, x1, y1] = 箱;
    const 中F = (q) => 中(P, q) && !穴P.some(Q => 中(Q, q));
    const 面積m2 = (f.面積 - f.穴.reduce((a, H) => a + H.面積, 0)) * 単位m * 単位m;
    if (面積m2 > 40000) return { 理由: '大きすぎて漏れ' };
    const 歩幅 = Math.max(2 / 単位m, Math.sqrt(f.面積 / 1500));
    let 全数 = 0, 遠 = 0, 自遠 = 0; const 遠点 = o.記録 ? [] : null;   // 遠点は観測用（o.記録 を渡したときだけ）
    // ④ 行（y）ごとに輪の辺との交わり（中 と同じ式）を1回だけ出して並べておき、点の右にある交わりの数の偶奇で中か外かを決める
    let 行の中 = null;
    if (_速) {
      const ys = []; for (let y = y0 + 歩幅 / 2; y < y1; y += 歩幅) ys.push(y);
      const 交 = (R, y) => { const out = []; for (let i = 0, j = R.length - 1; i < R.length; j = i++) { const a = R[i], b = R[j];
        if ((a.y > y) !== (b.y > y)) out.push((b.x - a.x) * (y - a.y) / (b.y - a.y) + a.x); } return out.sort((m, n) => m - n); };
      const 右の数 = (X, x) => { let lo = 0, hi = X.length; while (lo < hi) { const mid = (lo + hi) >> 1; if (X[mid] > x) hi = mid; else lo = mid + 1; } return X.length - lo; };
      const 行 = ys.map(y => ({ P: 交(P, y), H: 穴P.map(Q => 交(Q, y)) }));
      行の中 = (x, yi) => { const r = 行[yi]; if (!(右の数(r.P, x) & 1)) return false; for (const X of r.H) if (右の数(X, x) & 1) return false; return true; };
    }
    for (let x = x0 + 歩幅 / 2; x < x1; x += 歩幅) { let yi = 0; for (let y = y0 + 歩幅 / 2; y < y1; y += 歩幅, yi++) {
      const q = { x, y }; if (行の中 ? !行の中(x, yi) : !中F(q)) continue; 全数++;
      if (入の線 && 近さ(q, 入の線)) continue;   // 自分の線に近ければ、どの線にも近い
      if (近さ(q, null)) { if (入の線) 自遠++; continue; }
      遠++; 自遠++; if (遠点) 遠点.push(q);
    } }
    if (o.割合) o.割合.push({ 輪: P, 遠: 自遠, 全: 全数, 全の遠: 遠, 線: 入の線 ? [...入の線] : [] });
    if (全数 && 遠 / 全数 > 0.05) return { 理由: '街区へ漏れた', 遠, 全: 全数, 遠点 };
    if (入の線 && 全数 && 自遠 / 全数 > 隙間の割合) return { 理由: '道路と道路の隙間', 遠: 自遠, 全: 全数 };
    return { ok: true };
  };
  // 一直線上の点を落とす
  const _簡 = (P) => P.filter((q, k) => { const a = P[(k - 1 + P.length) % P.length], b = P[(k + 1) % P.length];
    return Math.abs((q.x - a.x) * (b.y - a.y) - (q.y - a.y) * (b.x - a.x)) > 1e-6 * Math.max(1, Math.hypot(b.x - a.x, b.y - a.y)); });
  const _採る = (f, P, 穴P, 線ら) => {
    const 簡 = _簡(P);
    if (簡.length < 3) return false;
    const 穴 = 穴P.map(_簡).filter(Q => Q.length >= 3);
    for (const H of f.穴) 島の成分.add(H.成);
    採.push({ 輪: 簡, 穴, 元: P, 元穴: 穴P, 成: f.成, 線: 線ら });
    return true;
  };
  // 分離帯の輪（中か縁の上は 島の上1 で判定する）
  const 分離帯I = 分離帯輪.map(P => { let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const q of P) { if (q.x < x0) x0 = q.x; if (q.y < y0) y0 = q.y; if (q.x > x1) x1 = q.x; if (q.y > y1) y1 = q.y; }
    return { P, 箱: [x0, y0, x1, y1] }; });
  const _候補 = [];   // 中心線が入っていないが、分離帯に接する面（分離帯の向こう側の車線）
  for (const f of 面ら) {
    const P = f.番.map(v => 頂[v]);
    const 穴P = f.穴.map(H => H.番.map(v => 頂[v]));
    const 中F = (q) => 中(P, q) && !穴P.some(Q => 中(Q, q));
    let cx = 0, cy = 0; for (const q of P) { cx += q.x; cy += q.y; } cx /= P.length; cy /= P.length;
    if (cx < 0 || cx > ext || cy < 0 || cy > ext) continue;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const q of P) { if (q.x < x0) x0 = q.x; if (q.y < y0) y0 = q.y; if (q.x > x1) x1 = q.x; if (q.y > y1) y1 = q.y; }
    const 箱 = [x0, y0, x1, y1];
    // 分離帯の中の面（輪の中か縁の上に全部の点がある）は道路にしない（切り線で割られた分離帯の中も同じ）
    if (分離帯I.length && 分離帯I.some(I => P.every(q => 島の上1(I, q)))) { 数('分離帯の中'); continue; }
    const 入 = _箱の中の見本(x0, y0, x1, y1).filter(q => q.x >= x0 && q.x <= x1 && q.y >= y0 && q.y <= y1 && 中F(q));
    if (!入.length) { if (分離帯I.length) _候補.push({ f, P, 穴P, 箱 }); continue; }
    const 線ら = [...new Set(入.map(q => q.i))];
    const r = 漏れの判定(f, P, 穴P, 箱, _自分の線で ? new Set(線ら) : null);
    if (!r.ok) {
      // 【隙間と判定された面でも、分離帯に接していれば分離帯の向こう側の中心線でも測り直す・2026-11-29 ユーザー指摘「上の縦に走っている幹線道路が無いよな」】
      //   分離帯で本線の面が左右に分かれると、中心線の無い側の車線の面に、そこを横切る別の道路（本線の下をくぐるトンネル）の中心線だけが入る。
      //   その線から測ると車線の大半が「遠い」ので隙間と判定されて抜けていた。道路は和（どれかの判定が道路なら道路）で塗る。
      //   旗 globalThis.__GSI_ROAD_MEDIAN_RETRY = false で測り直さない（その車線が抜ける）＝陽性対照。
      if (r.理由 === '道路と道路の隙間' && 分離帯I.length
        && !(typeof globalThis !== 'undefined' && globalThis.__GSI_ROAD_MEDIAN_RETRY === false)) { _候補.push({ f, P, 穴P, 箱, 線ら }); continue; }
      数(r.理由); if (o.記録) o.記録.push({ 理由: r.理由, 輪: P, 遠: r.遠, 全: r.全, 遠点: r.遠点, 線: 線ら }); continue;
    }
    _採る(f, P, 穴P, 線ら);
  }
  // 【分離帯の向こう側の車線・2026-11-29】地理院の中心線は分離帯のある道路でも1本で、分離帯の片側を通ることがある。
  //   分離帯で道路の面が左右に分かれると、中心線の無い側の面は選ばれずに抜けてしまう（実測: 大分市の国道で片側の車線が白く抜けた）。
  //   同じ分離帯に接する面が道路に選ばれていれば、その面の中心線で漏れの検査をして、通れば道路にする。
  if (_候補.length) {
    const 接する = (P) => { const ks = new Set(); 分離帯I.forEach((I, k) => { if (P.some(q => 島の上1(I, q))) ks.add(k); }); return ks; };
    const 採の接 = 採.map(a => 接する(a.元));
    // 【比べる相手は候補を調べ始める前に採った面だけ・2026-11-30 ユーザー報告「この範囲やったら失敗した」】
    //   候補を1つ道路に採ると 採 が伸びるのに 採の接 は伸びる前の長さのままなので、次の候補で表の外を読んで
    //   「Cannot read properties of undefined (reading 'has')」で取り込み全体が止まっていた（実測: 日本製鉄のあたり・タイル 16/56735/26343）。
    //   相手は調べ始める前に採った面だけに固定する（候補の順番で結果が変わらない）。
    //   旗 globalThis.__GSI_MEDIAN_SNAPSHOT = false で従来（伸びた後も全部見る＝この形のタイルで止まる）＝陽性対照
    const 採の数 = (typeof globalThis !== 'undefined' && globalThis.__GSI_MEDIAN_SNAPSHOT === false) ? Infinity : 採.length;
    for (const c of _候補) {
      const 自分 = c.線ら || [];   // 隙間と判定された面は自分の中心線を持つ（無ければ中心線の無い車線）
      const 落とす = (理由, r) => { 数(理由); if (o.記録) o.記録.push({ 理由, 輪: c.P, 遠: r && r.遠, 全: r && r.全, 線: 自分 }); };
      const ks = 接する(c.P); if (!ks.size) { if (自分.length) 落とす('道路と道路の隙間'); continue; }
      const 線ら = new Set(自分);
      let 向こう = 0;
      採.forEach((a, j) => { if (j >= 採の数) return; for (const k of ks) if (採の接[j].has(k)) { for (const i of a.線) { if (!線ら.has(i)) 向こう++; 線ら.add(i); } break; } });
      if (!向こう && !自分.length) continue;
      if (!向こう) { 落とす('道路と道路の隙間'); continue; }
      const r = 漏れの判定(c.f, c.P, c.穴P, c.箱, 線ら);
      if (!r.ok) { 落とす(自分.length ? r.理由 : '分離帯の向こう側（' + r.理由 + '）', r); continue; }
      if (_採る(c.f, c.P, c.穴P, 自分)) 数('分離帯の向こう側の車線');
    }
  }
  // 【島か、道路の輪郭か・2026-11-28】閉じた縁の線には「島」と「道路そのものを輪郭で描いたもの」がある（どちらも中に縁の線が無い）。
  //   見分け方: 島は外側をぐるっと道路が囲む／道路の輪郭は外側が街区。輪の外側 1m の点のうち、
  //   道路の面（その輪の中に収まる面を除く）に入る割合が 6割以上なら島とする（実データで道路の輪郭を島と取り違えていた）。
  const _輪の中の面 = (I, f) => { const b = I.箱; const tol = 0.05 / 単位m;
    return f.元.every(q => q.x >= b[0] - tol && q.x <= b[2] + tol && q.y >= b[1] - tol && q.y <= b[3] + tol) && f.元.every(q => 島の上1(I, q)); };
  const 確かな島 = [];
  for (const I of 島輪) {
    const 外の面 = 採.filter(f => !_輪の中の面(I, f));
    const P = I.P, 離 = 1 / 単位m, 刻 = 3 / 単位m;
    let 全 = 0, 道 = 0;
    for (let k = 1; k < P.length; k++) {
      const a = P[k - 1], c = P[k], len = Math.hypot(c.x - a.x, c.y - a.y); if (len < 1e-9) continue;
      const nx = -(c.y - a.y) / len, ny = (c.x - a.x) / len;
      for (let t = 刻 / 2; t < len; t += 刻) {
        const mx = a.x + (c.x - a.x) * t / len, my = a.y + (c.y - a.y) * t / len;
        let q = { x: mx + nx * 離, y: my + ny * 離 };
        if (中(P, q)) q = { x: mx - nx * 離, y: my - ny * 離 };
        if (中(P, q) || q.x < 0 || q.x > ext || q.y < 0 || q.y > ext) continue;
        全++;
        if (外の面.some(f => 中速(f.元, q) && !f.元穴.some(Q => 中速(Q, q)))) 道++;
      }
    }
    if (全 && 道 / 全 >= 0.6) 確かな島.push(I); else 数('道路の輪郭（島ではない）');
  }
  島輪.length = 0; for (const I of 確かな島) 島輪.push(I);
  出.島輪 = 島輪.map(I => I.P);
  // 島の成分の中の面・島の輪の中に収まる面は捨てる（島の内側の面が中心線で選ばれていたら道路にしない）
  const 採2 = 採.filter(f => {
    if (島の成分.has(f.成)) { 数('島の中の面'); return false; }
    if (島輪.some(I => _輪の中の面(I, f))) { 数('島の中の面'); if (o.記録) o.記録.push({ 理由: '島の中の面', 輪: f.元 }); return false; }
    return true; });
  出.面 = 採2;
  出.島 = 採2.reduce((a, f) => a + f.穴.length, 0);
  // 全部が面に入った中心線（島の中は面の外）
  const 中f = (f, q) => 中速(f.元, q) && !f.元穴.some(Q => 中速(Q, q));
  const 外 = new Set();
  for (const q of 標) if (!島の中(q) && !採2.some(f => 中f(f, q))) 外.add(q.i);
  for (let i = 0; i < 線.length; i++) if (!外.has(i) && 標.some(q => q.i === i)) 出.覆う線.add(i);
  return 出;
}
// 中心線1本ぶんの記録（交差点の角を取るのに使う）。半幅はタイル内座標。測れなければ 左・右 は null（既定半幅＝区分の幅の半分）。
//   幅の実測の決まり（2026-11-27）: 上限＝区分の上限の半分＋1.5m（隣の道路の縁を拾わない）・端の余白＝上限（交差点で横道の縁まで伸びない）
function gsiRoadCoreEntry(細, 縁線, 単位m, 幅m, 上m) {
  const e = { 細, 上m, 上半幅: 上m / 単位m, 左: null, 右: null, 既定半幅: 幅m / 2 / 単位m, 標本: 0 };
  if (縁線 && 縁線.length) {
    const m = gsiMeasureRoadHalfWidths(細, 縁線, { 刻み: 2 / 単位m, 上限: 上m / 単位m, 最小: 0.3 / 単位m, 端の余白: 上m / 単位m });
    if (m.左 != null && m.右 != null) { e.左 = m.左; e.右 = m.右; e.標本 = m.標本; }
  }
  return e;
}
// 【面・角が含む中心線の種類・2026-12-06 ユーザー指摘「赤い丸のところも改善しろ」（橋の近くで道路の塗りが橋の高さへ持ち上がる）】
//   縁の線から作った面と交差点の角は、それ自体に種類（橋かどうか）が無い。中に入る中心線（面）・集まる中心線（角）の種類を持たせ、
//   描く側（App.jsx）が道路の網から高さを引くとき「どの種類の辺を使うか」を決める（橋を含まない面は橋の高さを拾わない）。
//   芯ら[i].橋・.トンネル は取り込みのループで控える。番号の列が無ければ何も付けない（描く側は従来どおり）
function _gsi線の種(芯ら, 番ら, 輪) {
  if (!Array.isArray(番ら) || !番ら.length) return {};
  let 橋 = false, 通常 = false, 橋長 = 0, 通常長 = 0;
  // 面の中に入る長さ（輪があるとき）。1つの面に橋と通常の両方が入る＝①橋とその先の道路が1つの面 ②橋の下を別の道路がくぐる（平面では重なる）。
  //   どちらが主かを長さの割合で持たせる（描く側は主な種類の辺から高さを引き、主でない種類へ続く端の先では従来どおり近い辺に戻る）
  const 内 = (q) => { if (!Array.isArray(輪) || 輪.length < 3) return true; let c = false;
    for (let i = 0, j = 輪.length - 1; i < 輪.length; j = i++) { const a = 輪[i], b = 輪[j];
      if ((a.y > q.y) !== (b.y > q.y) && q.x < (b.x - a.x) * (q.y - a.y) / (b.y - a.y) + a.x) c = !c; } return c; };
  for (const i of 番ら) {
    const d = 芯ら[i]; if (!d) continue;
    if (d.橋) 橋 = true; else if (!d.トンネル) 通常 = true;
    const P = d.細; let 長 = 0;
    if (Array.isArray(P)) for (let k = 1; k < P.length; k++) {
      const a = P[k - 1], b = P[k], L = Math.hypot(b.x - a.x, b.y - a.y), m = Math.max(1, Math.ceil(L / 4));
      for (let t = 0; t < m; t++) { const f = (t + 0.5) / m; if (内({ x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f })) 長 += L / m; }
    }
    if (d.橋) 橋長 += 長; else if (!d.トンネル) 通常長 += 長;
  }
  const 全 = 橋長 + 通常長;
  return { 含む橋: 橋, 含む通常: 通常, ...(全 > 0 ? { 橋の割合: +(橋長 / 全).toFixed(3) } : {}) };
}
// 1タイルの交差点の角（タイル内座標）。自分のタイルの中の交差点だけ（隣のタイルと二重にしない）。
//   戻り: [{ 節, 輪 }]。数値の決まりはここ1か所（取り込みと検査が同じ関数を呼ぶ）。
function gsiRoadCornersInTile(芯ら, 縁線, ext, 単位m) {
  const 出 = [];
  if (!縁線 || !縁線.length || !芯ら || 芯ら.length < 2) return 出;
  for (const 節 of gsiRoadNodes(芯ら.map(d => d.細))) {
    if (節.x < 0 || 節.x >= ext || 節.y < 0 || 節.y >= ext) continue;
    // 届く距離＝その交差点に集まる道路の半幅の上限のうち最大＋隅切りの余裕10m
    const 上 = Math.max(...節.線.map(i => 芯ら[i].上m)) + 10;
    const 輪 = gsiRoadCornerFill(節, 芯ら, 縁線, { 上限: 上 / 単位m, 最小: 0.3 / 単位m,
      余裕: 0.1 / 単位m, 継ぎ: 0.5 / 単位m, 面取りの許し: 2 / 単位m, 向き長: 5 / 単位m, 直線の最短: 1.5 / 単位m });
    if (輪) 出.push({ 節, 輪 });
  }
  return 出;
}
// 交差点の角を「面取り（角を取るだけ）」で塗る面・2026-11-27 作り直し
// 【ユーザー指摘】①「こんなとげとげしてない」②「丸くなる必要はなく角を取る程度で構わない。緑の線のようになればよい」
//   （緑の線＝角の縁が道路の側面から離れる点どうしを結んだ直線）。
// 【旧版（中心から全方向に線を伸ばす星形）をやめた理由・実データで確認】
//   道路に沿った向きでは当たりが遠く、隣の向きは当たらずに中心へ戻るので、道路に沿って細長い「とげ」ができた。
//   しかも縁の線どうしのわずかな切れ目を線がすり抜けると、遠くの縁まで届いて街区へ刺さる。
// 【作り方】交差点に集まる道路（腕）を角度順に並べ、隣り合う2本の腕のあいだ＝角ごとに:
//   1) 角の二等分の向きに1本だけ線を伸ばし、最初に当たった縁の線を「その角の縁」とする
//   2) その縁の線を両向きに辿り、腕Aの側面に入る点と、腕Bの側面に入る点を探す
//      （側面＝中心線から半幅＋余裕 以内、または縁がその腕と平行な 直線の最短 以上の区間になった所）
//      ＝縁が道路の側面から離れる点（隅切りの始まりと終わり）。縁の線が途中で切れていても、端どうしが 継ぎ 以内ならつないで辿る
//   3) 角の面＝その2点を結ぶ直線（面取り）。両端は帯の側面へ移す（交差点の近くで道路が帯より広くても「耳」が出ない）。
//      辿った縁がその直線から 面取りの許し 以上離れるときだけ、その点も残す
//      （直線で切ると街区へ大きく食い込む形・道路が大きく曲がる外側）
//   見つからない角（縁の線が無い・腕の側面まで辿れない）は交差点の中心を使う＝帯に任せる（はみ出さない）。
//   交差点の面＝角ごとの点を角度順につないだ多角形（腕を横切る辺は帯の中を通る）。
// 【単位】中・芯ら・縁・opt の長さはすべて同じ単位（タイル内座標）。
//   芯ら[i] = { 細: 中心線, 左, 右: 測った半幅（無ければ null）, 既定半幅, 上半幅: 半幅の上限 }（左右は gsiMeasureRoadHalfWidths と同じ向き）
// 戻り: 輪（点の配列）。角が1つも取れなければ null
function gsiRoadCornerFill(中, 芯ら, 縁, opt) {
  const o = opt || {};
  const 上限 = o.上限 > 0 ? o.上限 : Infinity, 最小 = o.最小 > 0 ? o.最小 : 0;
  const 余裕 = o.余裕 >= 0 ? o.余裕 : 0, 継ぎ = o.継ぎ > 0 ? o.継ぎ : 1;
  const 許し = o.面取りの許し > 0 ? o.面取りの許し : Infinity;
  const 向き長 = o.向き長 > 0 ? o.向き長 : 4 * 継ぎ;
  const 直線の最短 = o.直線の最短 > 0 ? o.直線の最短 : 3 * 継ぎ;
  const 二π = 2 * Math.PI;
  // ── 腕を作る（交差点から外へ向かう折れ線）──
  const 腕 = [];
  for (const i of 中.線) {
    const d = 芯ら[i]; if (!d || !d.細 || d.細.length < 2) continue;
    const P = d.細, 累 = [0];
    for (let k = 1; k < P.length; k++) 累.push(累[k - 1] + Math.hypot(P[k].x - P[k - 1].x, P[k].y - P[k - 1].y));
    const 全 = 累[累.length - 1]; if (!(全 > 0)) continue;
    let bk = 1, bt = 0, bd = Infinity;
    for (let k = 1; k < P.length; k++) {
      const ax = P[k - 1].x, ay = P[k - 1].y, ex = P[k].x - ax, ey = P[k].y - ay, L2 = ex * ex + ey * ey;
      let t = L2 > 0 ? ((中.x - ax) * ex + (中.y - ay) * ey) / L2 : 0; t = Math.max(0, Math.min(1, t));
      const dd = Math.hypot(ax + ex * t - 中.x, ay + ey * t - 中.y);
      if (dd < bd) { bd = dd; bk = k; bt = t; }
    }
    if (bd > 継ぎ) continue;
    const s0 = 累[bk - 1] + (累[bk] - 累[bk - 1]) * bt;
    const hL = d.左 > 0 ? d.左 : d.既定半幅, hR = d.右 > 0 ? d.右 : d.既定半幅;
    for (const 向 of [1, -1]) {
      const 長 = 向 === 1 ? 全 - s0 : s0;
      if (長 < 継ぎ) continue;
      const pts = [{ x: 中.x, y: 中.y }];
      if (向 === 1) { for (let k = bk; k < P.length; k++) if (累[k] > s0 + 1e-9) pts.push(P[k]); }
      else { for (let k = bk - 1; k >= 0; k--) if (累[k] < s0 - 1e-9) pts.push(P[k]); }
      if (pts.length < 2) continue;
      // 向き＝交差点から 向き長 先の点へ
      let 残 = Math.min(向き長, 長), q = pts[pts.length - 1];
      for (let k = 1; k < pts.length; k++) {
        const L = Math.hypot(pts[k].x - pts[k - 1].x, pts[k].y - pts[k - 1].y);
        if (L >= 残) { const f = 残 / L; q = { x: pts[k - 1].x + (pts[k].x - pts[k - 1].x) * f, y: pts[k - 1].y + (pts[k].y - pts[k - 1].y) * f }; break; }
        残 -= L;
      }
      let 角 = Math.atan2(q.y - 中.y, q.x - 中.x); if (角 < 0) 角 += 二π;
      腕.push({ pts, 角, 左: 向 === 1 ? hL : hR, 右: 向 === 1 ? hR : hL, 上: d.上半幅 > 0 ? d.上半幅 : 2 * Math.max(hL, hR) });
    }
  }
  if (腕.length < 2) return null;
  腕.sort((a, b) => a.角 - b.角);
  // 点 Q と腕の関係: 交差点より前（s>−余裕）にあり、指定の側（+1 左／-1 右）で、
  //   ①中心線から 半幅＋余裕 以内、または ②その先の縁（向き 方向）が腕と平行（22°以内）で 上半幅の2.5倍 以内 なら「腕の側面に入った」
//   （2.5倍＝右折車線などで角が10m近く引っ込んだ実データの交差点がある）
  //   ②が要る理由（実データ）: 半幅は1本の線全体の中央値なので、交差点の近くで道路が広い所では①が成り立たない
  //   腕の最後の区間はその先へ延ばして見る（タイルの縁で切れた短い腕でも側面を辿れる）
  const 平行 = Math.sin(22 * Math.PI / 180);   // 隅切りは腕と45°前後。22°以内なら道路の側面とみなす（実データで16°ほど開いて狭まる側面があった）
  const 側面に入る = (Q, a, 側, 向き) => {
    const h = (側 > 0 ? a.左 : a.右) + 余裕;
    let 累s = 0;
    for (let k = 1; k < a.pts.length; k++) {
      const A = a.pts[k - 1], B = a.pts[k], ex = B.x - A.x, ey = B.y - A.y, L = Math.hypot(ex, ey);
      if (!(L > 0)) continue;
      let t = ((Q.x - A.x) * ex + (Q.y - A.y) * ey) / (L * L);
      const 最後 = k === a.pts.length - 1;
      if (t < 0) t = 0; if (!最後 && t > 1) t = 1;
      const nx = A.x + ex * t, ny = A.y + ey * t, dd = Math.hypot(Q.x - nx, Q.y - ny), s = 累s + t * L;
      const cr = ex * (Q.y - A.y) - ey * (Q.x - A.x);   // >0 ＝左
      // 交差点のほぼ真横（まっすぐな側の真ん中・s≒0）も入れる。後ろ（余裕より手前）は入れない
      if (s > -余裕 && (cr > 0 ? 1 : -1) === 側) {
        if (dd <= h) return true;
        // 平行は「腕の外向きと同じ向き」に続くときだけ（逆向きに平行＝反対側の腕に沿う縁）
        if (向き && dd <= a.上 * 2.5 && (ex * 向き.x + ey * 向き.y) > 0 && Math.abs((ex * 向き.y - ey * 向き.x) / L) <= 平行) return true;
      }
      累s += L;
    }
    return false;
  };
  // 点 Q を腕の帯の側面（中心線から帯の半幅）へ移す。帯は測った半幅で描くので、交差点の近くで道路が帯より広いと
  //   縁の点のままでは帯からはみ出して「耳」になる。面取りの両端は帯の側面に乗せる＝帯と角がつながる。
  const 帯の側へ = (Q, a, 側) => {
    const h = 側 > 0 ? a.左 : a.右;
    let best = null, 累s = 0;
    for (let k = 1; k < a.pts.length; k++) {
      const A = a.pts[k - 1], B = a.pts[k], ex = B.x - A.x, ey = B.y - A.y, L = Math.hypot(ex, ey);
      if (!(L > 0)) continue;
      let t = ((Q.x - A.x) * ex + (Q.y - A.y) * ey) / (L * L);
      const 最後 = k === a.pts.length - 1;
      if (t < 0) t = 0; if (!最後 && t > 1) t = 1;
      const nx = A.x + ex * t, ny = A.y + ey * t, dd = Math.hypot(Q.x - nx, Q.y - ny);
      if (!best || dd < best.dd) best = { dd, x: nx + 側 * (-ey / L) * h, y: ny + 側 * (ex / L) * h };
      累s += L;
    }
    return best ? { x: best.x, y: best.y } : Q;
  };
  // 半直線の最初の当たり（縁の線の番号・区間・位置）
  const 当たり = (dx, dy) => {
    let best = null;
    for (let g = 0; g < 縁.length; g++) {
      const 線 = 縁[g];
      for (let k = 1; k < 線.length; k++) {
        const a = 線[k - 1], b = 線[k], ex = b.x - a.x, ey = b.y - a.y, den = dx * ey - dy * ex;
        if (Math.abs(den) < 1e-12) continue;
        const t = ((a.x - 中.x) * ey - (a.y - 中.y) * ex) / den, u = ((a.x - 中.x) * dy - (a.y - 中.y) * dx) / den;
        if (u < -1e-9 || u > 1 + 1e-9 || t < 最小 || t > 上限) continue;
        if (!best || t < best.t) best = { t, g, k, u: Math.max(0, Math.min(1, u)), x: 中.x + dx * t, y: 中.y + dy * t };
      }
    }
    return best;
  };
  // 縁の線の端につながる別の線（端どうしが 継ぎ 以内）
  const 続き = (g, 端) => {
    const e = 縁[g][端 === 0 ? 0 : 縁[g].length - 1];
    let best = null, bd = 継ぎ;
    for (let h = 0; h < 縁.length; h++) {
      if (h === g) continue;
      const L = 縁[h];
      const d0 = Math.hypot(L[0].x - e.x, L[0].y - e.y), d1 = Math.hypot(L[L.length - 1].x - e.x, L[L.length - 1].y - e.y);
      if (d0 <= bd) { bd = d0; best = { g: h, 端: 0 }; }
      if (d1 <= bd) { bd = d1; best = { g: h, 端: 1 }; }
    }
    return best;
  };
  // 辿る: 当たった点から向き（+1＝番号が増える向き）へ。腕A（左側）か腕B（右側）の側面に入ったらそこで止める
  const 辿る = (始, 向, Aa, Bb, 探A = true, 探B = true) => {
    const 道 = []; let g = 始.g, 向g = 向, U = { x: 始.x, y: 始.y };
    let k = 向 > 0 ? 始.k : 始.k - 1;   // 次に向かう頂点の番号
    const 見た = new Set();
    for (let 歩 = 0; 歩 < 400; 歩++) {
      const 線 = 縁[g];
      if (k < 0 || k >= 線.length) {
        const c = 続き(g, k < 0 ? 0 : 1); if (!c) return null;
        const 鍵 = c.g + ':' + c.端; if (見た.has(鍵)) return null; 見た.add(鍵);
        g = c.g; 向g = c.端 === 0 ? 1 : -1; k = c.端 === 0 ? 0 : 縁[g].length - 1;
        continue;
      }
      const V = 線[k];
      // ここから先の縁が腕と平行＝隅切りが終わって道路の側面になった → U が離れる点
      //   （次の頂点が遠くても先に見る。道路の側面は長い1本の区間で届くことが多い）
      const LV = Math.hypot(V.x - U.x, V.y - U.y);
      if (LV >= 直線の最短) {   // 丸みを細かく刻んだ短い区間は「側面」にしない（丸みの途中で止まる）
        const 向き = { x: (V.x - U.x) / LV, y: (V.y - U.y) / LV };
        const aU = 探A && 側面に入る(U, Aa, 1, 向き), bU = 探B && 側面に入る(U, Bb, -1, 向き);
        if (aU || bU) return { 道, 腕: aU && bU ? 'AB' : (aU ? 'A' : 'B') };
      }
      const aV = 探A && 側面に入る(V, Aa, 1), bV = 探B && 側面に入る(V, Bb, -1);
      if (aV || bV) {
        // U→V のどこで入るかを二分で詰める
        let lo = 0, hi = 1;
        for (let it = 0; it < 12; it++) {
          const m = (lo + hi) / 2, Q = { x: U.x + (V.x - U.x) * m, y: U.y + (V.y - U.y) * m };
          if ((aV && 側面に入る(Q, Aa, 1)) || (bV && 側面に入る(Q, Bb, -1))) hi = m; else lo = m;
        }
        const Q = { x: U.x + (V.x - U.x) * hi, y: U.y + (V.y - U.y) * hi };
        道.push(Q);
        return { 道, 腕: aV && bV ? 'AB' : (aV ? 'A' : 'B') };
      }
      if (Math.hypot(V.x - 中.x, V.y - 中.y) > 上限) return null;
      if (V.x !== U.x || V.y !== U.y) 道.push(V);
      U = V; k += 向g;
    }
    return null;
  };
  // 折れ線を直線で間引く（許しより離れる点だけ残す）
  const 間引き = (L) => {
    if (L.length <= 2 || !Number.isFinite(許し)) return L.length <= 2 ? L : [L[0], L[L.length - 1]];
    const 残 = new Array(L.length).fill(false); 残[0] = 残[L.length - 1] = true;
    const 段 = [[0, L.length - 1]];
    while (段.length) {
      const [i, j] = 段.pop(); const a = L[i], b = L[j], ex = b.x - a.x, ey = b.y - a.y, LL = Math.hypot(ex, ey) || 1;
      let m = -1, md = 0;
      for (let k = i + 1; k < j; k++) { const dd = Math.abs((L[k].x - a.x) * ey - (L[k].y - a.y) * ex) / LL; if (dd > md) { md = dd; m = k; } }
      if (m > 0 && md > 許し) { 残[m] = true; 段.push([i, m], [m, j]); }
    }
    return L.filter((_, k) => 残[k]);
  };
  const 輪 = []; let 取れた = 0;
  const 足す = (p) => { const z = 輪[輪.length - 1]; if (!z || Math.hypot(z.x - p.x, z.y - p.y) > 1e-6) 輪.push({ x: p.x, y: p.y }); };
  for (let i = 0; i < 腕.length; i++) {
    const A = 腕[i], B = 腕[(i + 1) % 腕.length];
    let Δ = B.角 - A.角; if (i === 腕.length - 1) Δ += 二π;
    const 記 = o.記録 ? { 角A: +(A.角 * 180 / Math.PI).toFixed(1), 角B: +(B.角 * 180 / Math.PI).toFixed(1), hA: A.左, hB: B.右 } : null;
    if (記) o.記録.push(記);
    if (!(Δ > 0.17)) { if (記) 記.結果 = '同じ向き'; 足す(中); continue; }        // 10°未満＝ほぼ同じ向きの2本（角は無い）
    const θ = A.角 + Δ / 2, 始 = 当たり(Math.cos(θ), Math.sin(θ));
    if (!始) { if (記) 記.結果 = '縁に当たらない'; 足す(中); continue; }
    const P0 = { x: 始.x, y: 始.y };
    const a0 = 側面に入る(P0, A, 1), b0 = 側面に入る(P0, B, -1);
    let 鎖 = null;
    if (a0 && b0) 鎖 = [帯の側へ(P0, A, 1)];
    else if (a0 || b0) {
      // 当たった点がもう一方の帯の中＝そちら側の端はこの点。もう一方の側面だけを両向きに探す
      const 前 = 辿る(始, 1, A, B, !a0, !b0), 後 = 辿る(始, -1, A, B, !a0, !b0);
      const w = [前, 後].find(x => x) ;
      if (w) 鎖 = a0 ? [P0].concat(w.道) : w.道.slice().reverse().concat([P0]);
      if (記) { 記.前 = 前 ? 前.腕 + '(' + 前.道.length + ')' : 'なし'; 記.後 = 後 ? 後.腕 + '(' + 後.道.length + ')' : 'なし'; 記.始め = a0 ? 'A側' : 'B側'; }
    } else {
      const 前 = 辿る(始, 1, A, B), 後 = 辿る(始, -1, A, B);
      const 候 = [前, 後];
      let toA = null, toB = null;
      // 両方の側面に同時に入った（まっすぐな側・角の無い所）＝その点で終わり
      const 両 = 候.find(w => w && w.腕 === 'AB');
      if (両) 鎖 = [帯の側へ(P0, A, 1)];
      else {
        for (const w of 候) { if (!w) continue; if (w.腕 === 'A' && !toA) toA = w; else if (w.腕 === 'B' && !toB) toB = w; }
        if (toA && toB && toA !== toB) 鎖 = toA.道.slice().reverse().concat([P0], toB.道);
      }
      if (記) { 記.前 = 前 ? 前.腕 + '(' + 前.道.length + ')' : 'なし'; 記.後 = 後 ? 後.腕 + '(' + 後.道.length + ')' : 'なし'; }
    }
    if (!鎖) { if (記) 記.結果 = '側面まで辿れない'; 足す(中); continue; }
    if (記) 記.結果 = '面取り';
    const 細鎖 = 間引き(鎖);
    if (細鎖.length >= 2) { 細鎖[0] = 帯の側へ(細鎖[0], A, 1); 細鎖[細鎖.length - 1] = 帯の側へ(細鎖[細鎖.length - 1], B, -1); }
    for (const p of 細鎖) 足す(p);
    取れた++;
  }
  if (!取れた) return null;
  if (輪.length > 1) { const a = 輪[0], z = 輪[輪.length - 1]; if (Math.hypot(a.x - z.x, a.y - z.y) <= 1e-6) 輪.pop(); }
  return 輪.length >= 3 ? 輪 : null;
}
// 1本の（折れの緩い）折れ線を帯にする。hl・hr は点ごとの左右の半幅（無ければ h の一定幅）
function _gsiBand(p, h, hl, hr) {
  const 左 = [], 右 = [];
  for (let i = 0; i < p.length; i++) {
    let dx = 0, dy = 0;
    if (i > 0) { const a = p[i].x - p[i - 1].x, b = p[i].y - p[i - 1].y, L = Math.hypot(a, b) || 1; dx += a / L; dy += b / L; }
    if (i < p.length - 1) { const a = p[i + 1].x - p[i].x, b = p[i + 1].y - p[i].y, L = Math.hypot(a, b) || 1; dx += a / L; dy += b / L; }
    const L = Math.hypot(dx, dy);
    if (L < 1e-9) { dx = 1; dy = 0; } else { dx /= L; dy /= L; }
    // 角の外側は 1/cos(θ/2) 倍に伸びる。伸ばしすぎないよう上限（ミター）を付ける
    let 倍 = 1;
    if (i > 0 && i < p.length - 1) {
      const ax = p[i].x - p[i - 1].x, ay = p[i].y - p[i - 1].y, La = Math.hypot(ax, ay) || 1;
      const cos半 = Math.abs((ax / La) * dx + (ay / La) * dy);
      倍 = (cos半 > 0.5) ? 1 / cos半 : 2;
    }
    const _hl = (hl && hl[i] > 0) ? hl[i] : h, _hr = (hr && hr[i] > 0) ? hr[i] : h;
    左.push({ x: p[i].x - dy * _hl * 倍, y: p[i].y + dx * _hl * 倍 });
    右.push({ x: p[i].x + dy * _hr * 倍, y: p[i].y - dx * _hr * 倍 });
  }
  const 輪 = 左.concat(右.reverse());
  return 輪.length >= 3 ? 輪 : null;
}
// 線をタイルの内側だけに切る（余白ぶん＝約10m が隣のタイルと重複するのを防ぐ）
// 【線は重心では絞れない】面と違い、1本の線は複数のタイルにまたがるのが普通。
//   「重心がタイル内」で絞ると、境界をまたぐ道路がどちらのタイルでも採られない／二重になる。
//   だから縁でクリップする。切れ目は同じ幅の帯が隣り合うだけなので見た目はつながる。
function gsiClipLineToTile(pts, ext) {
  const 内 = (q) => q.x >= 0 && q.x <= ext && q.y >= 0 && q.y <= ext;
  const 交 = (a, b) => {   // a（内）→ b（外）の、縁との交点
    let t = 1;
    const f = (num, den) => { if (Math.abs(den) > 1e-12) { const u = num / den; if (u >= 0 && u < t) t = u; } };
    f(0 - a.x, b.x - a.x); f(ext - a.x, b.x - a.x);
    f(0 - a.y, b.y - a.y); f(ext - a.y, b.y - a.y);
    return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
  };
  const 出 = []; let 今 = [];
  for (let i = 0; i < pts.length; i++) {
    const q = pts[i];
    if (内(q)) { 今.push(q); continue; }
    // 外の点：直前が内なら縁まで伸ばして区間を閉じる
    if (今.length) { 今.push(交(pts[i - 1], q)); 出.push(今); 今 = []; }
    // 次が内なら縁から始める
    if (i + 1 < pts.length && 内(pts[i + 1])) 今 = [交(pts[i + 1], q)];
  }
  if (今.length >= 2) 出.push(今);
  return 出.filter(a => a.length >= 2);
}
// 線の間引き（両端は必ず残す。輪用の gsiThinRing は始点と終点をつなげて見るので線には使えない）
// 【最小m は「この間隔より近い点は落とす」・2026-11-24】
//   道路では**幅の 0.6 倍**を渡す。幅 w の帯は、区間が w/2 より短いと内側が必ず折り返すので、
//   先に間引いて折り返しの種を無くす（折り返しを「切って」避けると短い帯が並ぶ＝海苔になる）。
function gsiThinLine(pts, 単位m, 最小m) {
  if (!pts || pts.length < 3) return pts || [];
  const 最小 = (Number.isFinite(最小m) ? 最小m : GSI_MIN_EDGE_M) / 単位m;
  const 出 = [pts[0]];
  for (let i = 1; i < pts.length - 1; i++) {
    const r = 出[出.length - 1];
    if (Math.hypot(pts[i].x - r.x, pts[i].y - r.y) >= 最小) 出.push(pts[i]);
  }
  出.push(pts[pts.length - 1]);
  return 出;
}
// 【レイヤごとの扱いは表1つ・2026-11-24】面か線かの旗ではなく、幅・高さ・色・上限まで
//   ここで持つ。取り込み先（App.jsx の importMapBuildings）に `if (種別==="道路")` を書かない。
//   ft: ftCode→種別名の表（null なら ftCode を見ない）／ftで絞らないときは 必須属性 で絞る。
// 【鉄道の種類・2026-12-06】railway の地物の属性から、名前・帯の幅・橋・トンネル・取らないかを決める（ここ1か所。取り込みと検査が呼ぶ）
//   決め方は GSI_IMPORT_LAYERS.railway の説明（標準地図スタイルの分け方）
const GSI_RAIL_TUNNEL_STATES = [2, 3, 100, 300, 500];
function gsiRailKind(props) {
  const p = props || {};
  const rt = String(p.rtCode || ''), 状 = Number(p.railState), 線 = Number(p.snglDbl);
  if (rt.startsWith('40206')) return { 取らない: '索道' };
  const 会社 = (rt.startsWith('40201') || rt.startsWith('40216')) ? 'JR' : (rt.startsWith('40203') ? '地下鉄' : (rt.startsWith('40204') ? '路面' : (rt.startsWith('40217') ? '特殊鉄道' : 'JR以外')));
  const 駅 = p.staCode != null && String(p.staCode) !== '0';
  const 本 = 線 === 2 ? '複線' : (線 === 3 ? '側線' : '単線');
  const 幅m = 駅 ? 8 : (線 === 2 ? 5 : (線 === 3 ? 2 : 3));
  const トンネル = GSI_RAIL_TUNNEL_STATES.includes(状);
  const 橋 = 状 === 1;
  const 部 = 駅 ? '駅' : (トンネル ? 'トンネル' : (橋 ? '橋・高架' : (状 === 4 ? '雪覆い' : (状 === 5 ? '運休中' : '通常部'))));
  return { 種別: '鉄道（' + 会社 + '・' + 本 + '・' + 部 + '）', 幅m, 橋, トンネル, 駅, 会社 };
}
const GSI_IMPORT_LAYERS = {
  // ★ 上限を省いた行は実行時に GSI_IMPORT_MAX を見る（この表は GSI_IMPORT_MAX より前に
  //   評価されるので、ここに書くと「初期化前に参照」で**モジュールごと止まる**。2026-11-24 に踏んだ）
  // ズーム: そのレイヤを読むタイルのズーム（省略＝既定 gsiVectorZoom()）。
  //   建物は z15（タイルが4倍広いので境目で切れにくい。形は z16 と同じ）、
  //   道路は z16（z15 では徒歩道・庭園路が配信されていない＝実測 81件→0件）。
  // 色: そのレイヤの建物の色（省略＝App 側が取り込みの通し番号で振る＝従来）。
  //   【通し番号で振ると1棟が2色になる・2026-11-25 ユーザー報告】地理院は1棟を
   //   「普通建物(3101)＋無壁舎(3111)」の2地物で配信することがある（実測 1291件中12組）。
   //   番号で色を振ると**その2つは必ず違う色**になり、3次元図で2つの箱に見える。
   //   レイヤごとに1色なら、同じレイヤの隣接は同じ色＝1棟に見える。
  building:   { ft: GSI_BUILDING_FT,  型: 3, ズーム: 15, 色: '#A8B2BD' },
  structurea: { ft: GSI_STRUCTURE_FT, 型: 3, ズーム: 15, 色: '#B3ACA2' },
  // 【水面（池・プール・海）を地面に塗る・2026-11-27 ユーザー要望「この青いのって池？これも青くて面として生成してくれねぇか」】
  //   地理院地図の青い輪郭は waterarea（水域・ftCode 5000）の面。厚みを持たせず道路と同じく地面に塗る。
  //   タイルの境目をまたぐ水面は、各タイルの枠で切ってから塗る（余白の分が重ならない・隣と同じ線で接する）。
  //   中の島（穴）は落とさず水面のまま塗る。旗 globalThis.__GSI_WATER = false で取らない＝陽性対照。
  waterarea:  { ft: null, 型: 3, ズーム: 15, 名: '水面', 色: '#8EC5EE', 塗る: true, 枠で切る: true, 旗: '__GSI_WATER', 分類: '水面' },
  // 【川・水際の線・海岸線・水部の構造物（線・面）・2026-11-30 ユーザー指示「追加しよう。ただし設定でどれを表示するか設定できるようにしろ」】
  //   どれも厚みを持たせず地面に塗る（線は道路と同じく中心線＋幅で運び、描く側が地面に乗せて細い帯にする。面は水面と同じくタイルの枠で切る）。
  //   種類の名前（ft）は地理院地図Vector の標準地図スタイル（std.json）の分類名で確認した（2026-11-30）:
  //     river 5201〜5203＝水涯線（川の水際・通常部／岩等に接する／堤防等に接する）・5301〜5302＝河川中心線（通常部／枯れ川部）・
  //     5321＝人工水路（空間）・5322＝人工水路（地下）は地下なので取らない／lake 5231〜5233＝湖池の水涯線／coastline 5101〜5103＝海岸線／
  //     structurel 5501 ダム・5511 桟橋（線）・5514 せき・5515 水門・5532 透過水制・5551 河川トンネル口（高塔・坑口・送電線は水部でないので取らない）／
  //     wstructurea 5401 ダム（面）・5411 桟橋（面）。
  //   ★地理院のデータには「堤防」「防波堤」という種類は無い（海岸線・水際の線の「堤防等に接する部分」として入っている）。
  //   分類＝歯車の「地図から取り込んだ地面の塗り」で表示を選ぶ単位（GSI_GROUND_KINDS）。ズームは道路と同じ 16（同じタイルを使い回す）。
  //   幅は表示用（実際の幅のデータは無い）。旗 globalThis.__GSI_WATER_LINES / __GSI_COASTLINE / __GSI_WATER_STRUCT = false で取らない。
  river:      { ft: { 5201: '水際の線', 5202: '水際の線（岩等）', 5203: '水際の線（堤防等）', 5301: '川の中心線', 5302: '川の中心線（枯れ川）', 5321: '人工水路' },
                型: 2, ズーム: 16, 名: '川・水際の線', 既定幅m: 1, 色: '#4A8FCB', 塗る: true, 旗: '__GSI_WATER_LINES',
                分類: { 5201: '水際の線', 5202: '水際の線', 5203: '水際の線', 5301: '川の中心線', 5302: '川の中心線', 5321: '川の中心線' } },
  lake:       { ft: { 5231: '水際の線（湖池）', 5232: '水際の線（湖池・岩等）', 5233: '水際の線（湖池・堤防等）' },
                型: 2, ズーム: 16, 名: '湖池の水際の線', 既定幅m: 1, 色: '#4A8FCB', 塗る: true, 旗: '__GSI_WATER_LINES', 分類: '水際の線' },
  coastline:  { ft: { 5101: '海岸線', 5102: '海岸線（岩等）', 5103: '海岸線（堤防等）' },
                型: 2, ズーム: 16, 名: '海岸線', 既定幅m: 1.2, 色: '#2F6EA8', 塗る: true, 旗: '__GSI_COASTLINE', 分類: '海岸線' },
  structurel: { ft: { 5501: 'ダム（線）', 5511: '桟橋（線）', 5514: 'せき', 5515: '水門', 5532: '透過水制', 5551: '河川トンネル口' },
                型: 2, ズーム: 16, 名: '水部の構造物（線）', 既定幅m: 1.5, 色: '#5B6472', 塗る: true, 旗: '__GSI_WATER_STRUCT', 分類: '水部の構造物（線）' },
  wstructurea: { ft: { 5401: 'ダム（面）', 5411: '桟橋（面）' },
                型: 3, ズーム: 16, 名: '水部の構造物（面）', 色: '#A8A29E', 塗る: true, 枠で切る: true, 旗: '__GSI_WATER_STRUCT', 分類: '水部の構造物（面）' },
  // 【道路の縁（道路縁の線）を描く・2026-12-01 ユーザー指摘「この縁取りみたいな機能も受けるなら道路にも縁取りできるべきじゃないのか」】
  //   水面の縁に見えているのは地理院の「水際の線」（データの線）。道路にも同じく **22xx＝道路縁**（道路の両側の線）が road レイヤに入っている
  //   （これまでは道路の幅を測る物差し・道路の面の辺にだけ使い、図には描いていなかった）。
  //   種類の名前は標準地図スタイル（std.json）の「道路／通常部・庭園路 ／ 通常部・橋・高架」で確認した（2026-12-01）:
  //     2201・2204・2241・2244＝道路縁（通常部）／2203・2243＝道路縁（橋・高架）／2221・2224・2251＝庭園路の縁／2223＝庭園路の縁（橋・高架）。
  //     24xx（トンネル内の道路の線・分離帯）は地上に見えないので取らない。
  //   元: 'road' ＝読むタイルのレイヤは道路と同じ（1つのレイヤから表の2行が取る。下の取り込みのループが 元 を見る）。
  //   幅は表示用（データに幅は無い）。旗 globalThis.__GSI_ROAD_EDGES = false で取らない（従来）。
  roadedge:   { 元: 'road', ft: { 2201: '道路の縁', 2204: '道路の縁', 2241: '道路の縁', 2244: '道路の縁',
                                  2203: '道路の縁（橋・高架）', 2243: '道路の縁（橋・高架）',
                                  2221: '庭園路の縁', 2224: '庭園路の縁', 2251: '庭園路の縁', 2223: '庭園路の縁（橋・高架）' },
                型: 2, ズーム: 16, 名: '道路の縁', 既定幅m: 0.5, 色: '#5F6672', 塗る: true, 旗: '__GSI_ROAD_EDGES', 分類: '道路の縁' },
  // 【鉄道・2026-12-06 ユーザー指示「鉄道もやれ」】地理院の railway レイヤの鉄道中心線（ftCode 8201）を取り込み、道路と同じく地面に塗る（帯）。
  //   種類は地理院地図Vector の標準地図スタイル（std.json）で確認した（2026-12-06・ズーム14〜16の分け方）:
  //     railState 0＝通常部・1＝橋・高架・2／3／100／300／500＝トンネル・地下・4＝雪覆い・5＝運休中
  //     snglDbl 1＝単線・2＝複線・3＝側線・4＝駅の部分（staCode が 0 でない＝駅）
  //     rtCode の頭 40201・40216＝JR・40202・40205＝JR以外・40203＝地下鉄・40204＝路面・40206＝索道（地面に無いので取らない）・40217＝特殊鉄道
  //   28xx（軌道の線・ズーム17用）は同じ鉄道を細かく描いた物なので取らない（8201 と二重になる）。
  //   トンネル・地下は地面に塗らない（道路と同じ）。高さの計算用の芯線（芯線・橋・トンネルの印）を控え、描く側が鉄道の網で高さを決める
  //   （橋は谷の上を渡り、トンネルは破線でトンネルの中の高さに描く）。幅は表示用（データに幅は無い）。
  //   旗 globalThis.__GSI_RAILWAY = false で取らない（従来）
  railway:    { ft: { 8201: '鉄道' }, 型: 2, ズーム: 16, 名: '鉄道', 既定幅m: 3, 色: '#5B6270', 塗る: true, 鉄道: true, 旗: '__GSI_RAILWAY', 分類: '鉄道' },
  // 道路は線。幅は rnkWidth（無ければ既定）。高さは薄い板。色は灰色
  // 【中心線だけ取り込む・2026-11-27 ユーザー報告「なぜ幅を3つに分割するのか」】
  //   road レイヤには **27xx＝道路中心線**（区分 rdCtg・幅員 rnkWidth を持つ）のほかに
  //   **22xx＝道路縁**（道路の両側の線。幅員なし）と **24xx＝道路構成線**（トンネル内・分離帯）が同じレイヤで入っている
  //   （地理院地図Vector の標準地図スタイル data/std.json で確認: 27xx は「国道／都道府県道／市区町村道…」の
  //   幅員ごとの線、22xx・24xx は区分の無い細い灰色の線で、地図を拡大したときだけ描く道路の輪郭）。
  //   ftCode で絞らずに全部を帯にしていたので、1本の道路が「中心線の帯＋左右の縁の帯」の**3本**になっていた。
  //   中心線（徒歩道 2721〜・庭園路 2711〜・石段 2731〜 も中心線）だけを取る。範囲は ft範囲 1か所。
  //   旗 globalThis.__GSI_ROAD_CENTERLINE_ONLY = false で従来（縁の線も帯にする）＝陽性対照。
  // 【幅は縁の線から実測・2026-11-27 ユーザー指摘「それだと本来の道路幅にならないのでは」】
  //   取り込まない縁の線（22xx）は**幅を測る物差し**として使う（gsiMeasureRoadHalfWidths）。
  //   24xx（トンネル内・分離帯）は使わない（分離帯は道路の内側にあるので、そこで止まると幅が半分になる）。
  //   上限は幅員区分の上限の半分＋余裕（隣の道路の縁を拾わないため）。旗 __GSI_ROAD_WIDTH_FROM_EDGE=false で従来（区分の幅）。
  road:       { ft: null, ft範囲: [2700, 2799], ft範囲の旗: '__GSI_ROAD_CENTERLINE_ONLY',
                縁の範囲: [2200, 2299], 縁の旗: '__GSI_ROAD_WIDTH_FROM_EDGE', 区分の上限m: GSI_ROAD_WIDTH_MAX,
                // 分離帯（道路構成線 2411）。道路の面の辺にだけ使う（幅の実測には使わない）。2026-11-29
                分離帯の範囲: [2411, 2411],
                型: 2, 名: '道路', 区分: GSI_ROAD_CTG, 幅の表: GSI_ROAD_WIDTH,
                既定幅m: 2, 高さm: 0.12, 色: '#9CA3AF', 上限: 300,
                // 段階フラグ（globalThis.__GSI_ROAD = false で道路を取らない＝陽性対照）
                // 【立体でなく地面に塗る・2026-11-24 ユーザー裁定「道の厚みは求めていない」】
                //   帯（輪）はここで作らない。**中心線と幅だけ**を渡し、描く側が地面の起伏に
                //   乗せて帯を作る。塗りなら自己交差は無害なので「急な折れで切る」が要らなくなり、
                //   ユーザー報告の「帯が切れる」「海苔で弁当」が構造的に消える（Codex監査の必須条件）。
                塗る: true,
                ズーム: 16,
                旗: '__GSI_ROAD', 分類: '道路' },
};
// 【地面に塗る物の種類・2026-11-30】歯車の「地図から取り込んだ地面の塗り」で表示を選ぶ単位と、重ねて描く順（下から）。
//   ここに無い分類の物（古い保存データなど）はいつも表示し、いちばん下に描く。種類を足すときはここに1行足す（App 側は書き換えない）。
//   設定の値は「表示しない種類」の印（ビット）。0＝全部表示（種類を足しても既定で表示される）。
const GSI_GROUND_KINDS = [
  { 分類: '水面' },
  { 分類: '水部の構造物（面）' },
  { 分類: '水際の線' },
  { 分類: '川の中心線' },
  { 分類: '海岸線' },
  { 分類: '水部の構造物（線）' },
  { 分類: '道路' },
  { 分類: '道路の縁' },   // 道路の上に描く（2026-12-01）。最後に足す＝前に保存した「隠す」の印の番号はずれない
  { 分類: '鉄道' },       // 道路の上に描く（2026-12-06）。最後に足す（同じ理由）
];
// 地面に塗る物の分類（取り込みの表の 分類。文字なら層ごと・表なら ftCode ごと）。分からなければ null
//   層は item.layer（無ければ key の先頭＝取り込みの key は「層の名前:…」。2026-11-30 より前に保存した図の道路・水面もこれで分かる）
function gsiGroundKindOf(item) {
  if (!item) return null;
  const 層 = item.layer || (typeof item.key === 'string' ? item.key.split(':')[0] : null);
  const 表 = 層 && GSI_IMPORT_LAYERS[層];
  if (!表 || !表.分類) return null;
  if (typeof 表.分類 === 'string') return 表.分類;
  const ft = item.ftCode != null ? item.ftCode : (item._src && item._src.ftCode);
  return 表.分類[ft] || null;
}
// 表示する地面の塗りだけを、描く順（GSI_GROUND_KINDS の順・同じ分類の中は元の順）に並べて返す。
//   隠す … 表示しない種類の印（ビット）。同じ規則を平面図・3次元図が使う（ここ1か所）
function gsiGroundAreasForDisplay(areas, 隠す) {
  if (!Array.isArray(areas) || !areas.length) return areas || [];
  const 番 = new Map(GSI_GROUND_KINDS.map((k, i) => [k.分類, i]));
  const 付 = [];
  areas.forEach((a, i) => {
    if (!a) return;
    const k = gsiGroundKindOf(a), b = k != null && 番.has(k) ? 番.get(k) : -1;
    if (b >= 0 && ((隠す || 0) & (1 << b))) return;
    付.push({ a, b, i });
  });
  付.sort((p, q) => (p.b - q.b) || (p.i - q.i));
  return 付.map(x => x.a);
}
// 【トンネルの通る道を破線で示す・2026-12-05 ユーザー裁定「コの字は不要。それ以外は提案のとおり点線などに変更してくれ」】
//   トンネルの道路は山の中を通るので塗らない（2026-12-04）。そのままだと入口で道路が途切れて見えるので、
//   地図の記号にならって**トンネルの通る道を細い破線**で示す（6m 引いて 4m 空ける・道路の幅の35%・灰色）。
//   入口の「コ」の字の印は付けない（試作で見せてユーザーが不要と裁定）。
//   取り込んだ物（groundAreas）には足さず、描く列にだけ足す（保存・数・検査は変わらない）。
//   areas は道路の芯（芯線＝図面のグリッド座標・トンネルの印）を含む列。mpp＝グリッド1pxの実寸（m）。
//   【高さはトンネルの高さ・2026-12-05 ユーザー指摘「地面をなぞることによって地上を貼っているように見えてしまう。
//     地面の中に入るわけだがそれは透過させるようにすれば構わない」】破線は**トンネルの中の高さ**（道路の網のトンネルの区間＝
//     両端の入口の高さを道のりで直線に結んだ高さ）で描く（トンネルの高さ: true）。3次元図の塗りは地面に隠されない層なので、
//     山の中を通る破線が山越しに透けて見える。旗 window.__TUNNEL_MARK_AT_DEPTH === false で従来（地面の上に乗せる）。
//   平面の曲がり（カーブ）は地図の中心線の形そのまま。縦の高さはデータに無いので、入口2つの高さを直線で結んだ推定。
//   旗 window.__ROAD_TUNNEL_MARK === false で出さない（呼び手の App.jsx が見る）。
const GSI_TUNNEL_DASH = { 線m: 6, 空m: 4, 幅の割合: 0.35, 最小幅m: 1, 色: '#4B5563' };
// 鉄道のトンネル（2026-12-06）: 道路と見分けられるよう短い破線（3m 引いて 3m 空ける）・鉄道の帯の色
const GSI_RAIL_TUNNEL_DASH = { 線m: 3, 空m: 3, 幅の割合: 0.6, 最小幅m: 1.2, 色: '#5B6270' };
// 破線を中心線に沿って切り出す（トンネルの破線・鉄道の白い破線が共用）。戻り: [[{x,y}...], ...]（線の区間ごと）
function _gsi破線(P, 線, 空) {
  const 出 = [];
  let 残 = 線, 引く = true, 今 = [P[0]];
  for (let k = 1; k < P.length; k++) {
    let x0 = P[k - 1].x, y0 = P[k - 1].y; const x1 = P[k].x, y1 = P[k].y;
    let d = Math.hypot(x1 - x0, y1 - y0);
    while (d > 1e-9) {
      const t = Math.min(1, 残 / d), x = x0 + (x1 - x0) * t, y = y0 + (y1 - y0) * t;
      if (引く) 今.push({ x, y });
      残 -= Math.min(残, d); d -= Math.hypot(x - x0, y - y0); x0 = x; y0 = y;
      if (残 <= 1e-9) {
        if (引く && 今.length >= 2) 出.push(今);
        引く = !引く; 残 = 引く ? 線 : 空; 今 = 引く ? [{ x, y }] : [];
      }
    }
  }
  if (引く && 今.length >= 2) 出.push(今);
  return 出;
}
function gsiTunnelRouteMarks(areas, mpp) {
  const T = (areas || []).filter(a => a && Array.isArray(a.芯線) && a.芯線.length >= 2 && a.トンネル);
  if (!T.length || !(mpp > 0)) return [];
  const px = (m) => m / mpp;
  const 出 = []; let n = 0;
  // 鉄道（layer 'railway'）のトンネルは鉄道の網の高さで描く（描く側が layer を見る）・見た目も鉄道用
  const 項 = (a, 中心線, 幅m, D, 鉄) => ({ id: 'tm' + (++n), key: 'tm:' + n, layer: 鉄 ? 'railway' : 'road', ftCode: a.ftCode, 塗る: true,
    color: D.色, 種別: 鉄 ? '鉄道のトンネル（破線）' : 'トンネルの道（破線）', 中心線, 幅m, トンネルの高さ: true, 地面に乗せる: true });
  for (const a of T) {
    const 鉄 = a.layer === 'railway', D = 鉄 ? GSI_RAIL_TUNNEL_DASH : GSI_TUNNEL_DASH;
    if (鉄 && typeof globalThis !== 'undefined' && globalThis.__RAIL_TUNNEL_MARK === false) continue;
    const 幅 = Math.max(D.最小幅m, (a.幅m || 4) * D.幅の割合);
    for (const 区 of _gsi破線(a.芯線, px(D.線m), px(D.空m))) 出.push(項(a, 区, 幅, D, 鉄));
  }
  return 出;
}
// 【鉄道の白い破線・2026-12-06】地図の鉄道の記号（灰色の線に白い破線＝白黒の旗竿模様）にならい、鉄道の帯の上に白い破線を重ねる。
//   駅の部分は白い帯（駅の記号＝白い四角に灰色の縁）。取り込んだ物（groundAreas）には足さず、描く列にだけ足す（トンネルの破線と同じ）。
//   橋の印は帯から写す（描く側が同じ種類の辺から高さを引く＝帯と同じ高さ）。旗 globalThis.__RAIL_WHITE_DASH === false で出さない
const GSI_RAIL_WHITE = { 線m: 8, 空m: 8, 幅の割合: 0.5, 駅の幅の割合: 0.75, 色: '#FFFFFF' };
function gsiRailDashMarks(areas, mpp) {
  if (typeof globalThis !== 'undefined' && globalThis.__RAIL_WHITE_DASH === false) return [];
  const R = (areas || []).filter(a => a && a.layer === 'railway' && Array.isArray(a.中心線) && a.中心線.length >= 2 && !a.トンネルの高さ);
  if (!R.length || !(mpp > 0)) return [];
  const px = (m) => m / mpp, D = GSI_RAIL_WHITE;
  const 出 = []; let n = 0;
  const 項 = (a, 中心線, 幅m) => ({ id: 'rw' + (++n), key: 'rw:' + n, layer: 'railway', ftCode: a.ftCode, 塗る: true, color: D.色,
    種別: '鉄道の白い線', 中心線, 幅m, ...(a.橋 ? { 橋: true } : {}) });
  for (const a of R) {
    if (a.駅) { 出.push(項(a, a.中心線, (a.幅m || 8) * D.駅の幅の割合)); continue; }
    const 幅 = (a.幅m || 3) * D.幅の割合;
    for (const 区 of _gsi破線(a.中心線, px(D.線m), px(D.空m))) 出.push(項(a, 区, 幅));
  }
  return 出;
}
const GSI_IMPORT_MAX = 400;      // 一度に取り込む上限（3次元図が重くなるため）。opts.上限 を渡せばそちらが優先
// 【取り込みの上限は歯車で選ぶ・2026-11-28 ユーザー要望「建物読み込みの上限もっと上げてくれ。というか設定できるようにしてくれ」】
//   値は「1つの種類（建物・構造物・水面・道路）あたりの件数」。選択肢の表はここ1か所（App.jsx の歯車の台帳もこれから作る）。
const GSI_IMPORT_MAX_CHOICES = [
  { v: 0, 件: 400, label: '400件（従来）' }, { v: 1, 件: 1000, label: '1,000件' }, { v: 2, 件: 2000, label: '2,000件' },
  { v: 3, 件: 5000, label: '5,000件' }, { v: 4, 件: 10000, label: '10,000件' }, { v: 5, 件: Infinity, label: '上限なし' },
];
const GSI_IMPORT_MAX_DEFAULT = 2;   // 2,000件
function gsiImportMaxOf(v) { const r = GSI_IMPORT_MAX_CHOICES.find(c => c.v === v); return r ? r.件 : GSI_IMPORT_MAX_CHOICES[GSI_IMPORT_MAX_DEFAULT].件; }
const GSI_MIN_EDGE_M = 0.1;      // これより短い辺は落とす
const GSI_STRAIGHT_M = 0.05;     // 一直線とみなす許容

// ── 小さな protobuf 読み（MVT に要る分だけ）──
function gsiPbVarint(b, p) { let r = 0, s = 0, by; do { by = b[p++]; r |= (by & 0x7f) << s; s += 7; } while (by & 0x80); return [r >>> 0, p]; }

// Mapbox Vector Tile を読む。戻り: [{ name, keys, extent, feats:[{gtype, geom, props}] }]
function gsiDecodeVectorTile(buf) {
  const dec = new TextDecoder();
  const layers = [];
  let p = 0;
  while (p < buf.length) {
    let k; [k, p] = gsiPbVarint(buf, p);
    const tag = k >> 3, wt = k & 7;
    if (wt !== 2) {
      if (wt === 0) { let v; [v, p] = gsiPbVarint(buf, p); }
      else if (wt === 5) p += 4; else if (wt === 1) p += 8; else break;
      continue;
    }
    let len; [len, p] = gsiPbVarint(buf, p);
    if (tag === 3) layers.push(gsiDecodeLayer(buf.subarray(p, p + len), dec));
    p += len;
  }
  return layers.filter(Boolean);
}

function gsiDecodeLayer(sub, dec) {
  let q = 0, name = '', keys = [], vals = [], extent = 4096, raw = [];
  while (q < sub.length) {
    let k; [k, q] = gsiPbVarint(sub, q);
    const t = k >> 3, w = k & 7;
    if (w === 0) { let v; [v, q] = gsiPbVarint(sub, q); if (t === 5) extent = v; continue; }
    if (w !== 2) { if (w === 5) q += 4; else if (w === 1) q += 8; else break; continue; }
    let len; [len, q] = gsiPbVarint(sub, q);
    const seg = sub.subarray(q, q + len);
    if (t === 1) name = dec.decode(seg);
    else if (t === 3) keys.push(dec.decode(seg));
    else if (t === 4) vals.push(gsiDecodeValue(seg, dec));
    else if (t === 2) raw.push(gsiDecodeFeature(seg));
    q += len;
  }
  const feats = raw.map(f => {
    const props = {};
    for (let i = 0; i + 1 < f.tags.length; i += 2) props[keys[f.tags[i]]] = vals[f.tags[i + 1]];
    return { gtype: f.gtype, geom: f.geom, props };
  });
  return { name, keys, extent, feats };
}

function gsiDecodeValue(seg, dec) {
  let p = 0, v = null;
  while (p < seg.length) {
    let k; [k, p] = gsiPbVarint(seg, p);
    const t = k >> 3, w = k & 7;
    if (w === 2) { let l; [l, p] = gsiPbVarint(seg, p); if (t === 1) v = dec.decode(seg.subarray(p, p + l)); p += l; }
    else if (w === 0) { let n; [n, p] = gsiPbVarint(seg, p); if (t === 4 || t === 5) v = n; else if (t === 6) v = (n >> 1) ^ (-(n & 1)); else if (t === 7) v = !!n; }
    else if (w === 5) { v = new DataView(seg.buffer, seg.byteOffset + p, 4).getFloat32(0, true); p += 4; }
    else if (w === 1) { v = new DataView(seg.buffer, seg.byteOffset + p, 8).getFloat64(0, true); p += 8; }
    else break;
  }
  return v;
}

function gsiDecodeFeature(seg) {
  let p = 0, gtype = 0, geom = [], tags = [];
  while (p < seg.length) {
    let k; [k, p] = gsiPbVarint(seg, p);
    const t = k >> 3, w = k & 7;
    if (w === 0) { let v; [v, p] = gsiPbVarint(seg, p); if (t === 3) gtype = v; }
    else if (w === 2) {
      let l; [l, p] = gsiPbVarint(seg, p);
      const g = seg.subarray(p, p + l);
      if (t === 4) { let s = 0; while (s < g.length) { let v; [v, s] = gsiPbVarint(g, s); geom.push(v); } }
      else if (t === 2) { let s = 0; while (s < g.length) { let v; [v, s] = gsiPbVarint(g, s); tags.push(v); } }
      p += l;
    } else if (w === 5) p += 4; else if (w === 1) p += 8; else break;
  }
  return { gtype, geom, tags };
}

// コマンド列 → タイル内座標のリング配列（MoveTo=1 / LineTo=2 / ClosePath=7・ジグザグ）
function gsiMvtRings(geom) {
  const rings = []; let i = 0, x = 0, y = 0, cur = null;
  while (i < geom.length) {
    const c = geom[i++], id = c & 7, cnt = c >> 3;
    if (id === 1) {
      for (let k = 0; k < cnt; k++) {
        x += (geom[i] >> 1) ^ (-(geom[i] & 1)); i++;
        y += (geom[i] >> 1) ^ (-(geom[i] & 1)); i++;
        if (cur && cur.length) rings.push(cur);
        cur = [{ x, y }];
      }
    } else if (id === 2) {
      for (let k = 0; k < cnt; k++) {
        x += (geom[i] >> 1) ^ (-(geom[i] & 1)); i++;
        y += (geom[i] >> 1) ^ (-(geom[i] & 1)); i++;
        if (cur) cur.push({ x, y });
      }
    } else if (id === 7) { if (cur && cur.length) { rings.push(cur); cur = null; } }
    else break;
  }
  if (cur && cur.length) rings.push(cur);
  return rings;
}

// 符号付き面積（MVT v2: 外周は正、穴は負）
function gsiRingArea(ring) {
  let a = 0;
  for (let i = 0; i < ring.length; i++) { const p = ring[i], q = ring[(i + 1) % ring.length]; a += p.x * q.y - q.x * p.y; }
  return a / 2;
}

// 短い辺・一直線上の点を落とす（押し引きや壁厚の帯が極小の辺で崩れるため）
function gsiThinRing(ring, 単位m) {
  const 最小 = GSI_MIN_EDGE_M / 単位m, 直 = GSI_STRAIGHT_M / 単位m;
  const out = [];
  for (const p of ring) {
    const q = out[out.length - 1];
    if (q && Math.hypot(p.x - q.x, p.y - q.y) < 最小) continue;
    out.push(p);
  }
  while (out.length > 2 && Math.hypot(out[0].x - out[out.length - 1].x, out[0].y - out[out.length - 1].y) < 最小) out.pop();
  if (out.length < 3) return out;
  const 残 = [];
  for (let i = 0; i < out.length; i++) {
    const a = out[(i - 1 + out.length) % out.length], b = out[i], c = out[(i + 1) % out.length];
    const dx = c.x - a.x, dy = c.y - a.y, L = Math.hypot(dx, dy);
    if (L > 0) { const d = Math.abs((b.x - a.x) * dy - (b.y - a.y) * dx) / L; if (d < 直) continue; }
    残.push(b);
  }
  return 残.length >= 3 ? 残 : out;
}

// ══ 取り込みの途中で画面へ譲る・2026-11-30 ══
// 【ユーザーの言葉】「建物を作るボタンを押すとパソコンが固まるほど重くなる」
//   実測（建物約2,500件・16タイル）: 6タイルを1つの仕事で続けて処理していたので、1回で最大 0.6 秒、
//   画面もマウスも止まっていた（1タイルの処理は最大 0.18 秒・道路の面は最大 0.11 秒）。
// 【直し方】前に譲ってから budgetMs（既定 40ms）を超えて働いたら、いったん画面へ譲る（マウス・描画を先に通す）。
//   譲り方は MessageChannel（setTimeout の 4ms の切り上げが無い）。scheduler.yield があればそれを使う。
//   旗 globalThis.__GSI_IMPORT_YIELD = false で譲らない（従来＝続けて処理する）＝陽性対照。
function gsiMakeYielder(budgetMs) {
  const 予算 = Number.isFinite(budgetMs) ? budgetMs : 40;
  let 前 = (typeof performance !== 'undefined') ? performance.now() : Date.now();
  const 今 = () => ((typeof performance !== 'undefined') ? performance.now() : Date.now());
  const 一拍 = () => {
    if (typeof scheduler !== 'undefined' && scheduler && typeof scheduler.yield === 'function') return scheduler.yield();
    if (typeof MessageChannel === 'function') return new Promise((ok) => { const ch = new MessageChannel(); ch.port1.onmessage = () => ok(); ch.port2.postMessage(0); });
    if (typeof setTimeout === 'function') return new Promise((ok) => setTimeout(ok, 0));
    return Promise.resolve();   // 画面の無い所（検査の vm）では譲る先が無い
  };
  const f = async (強制) => {
    if (typeof globalThis !== 'undefined' && globalThis.__GSI_IMPORT_YIELD === false) return false;
    if (!強制 && 今() - 前 < 予算) return false;
    await 一拍(); 前 = 今(); f.回数++; return true;
  };
  f.回数 = 0;
  return f;
}

async function gsiFetchArrayBuffer(url) {
  try {
    const res = await fetch(gsiResolveUrl(url));
    if (!res.ok) return null;
    return new Uint8Array(await res.arrayBuffer());
  } catch (e) { return null; }
}

// ══ タイルの境目で切れた形をつなぐ・2026-11-24 ══
// 【症状・ユーザー報告】「鍵のような構造物が3つに分かれている。国土地理院では1つの閉曲面だ」
// 【原因】ベクトルタイルは**タイルごとに切って**配信される。1タイル（z16で約511m）に
//   収まらない建物は、タイルの縁（余白ぶん外まで）で**直線に切られた断片**になる。
//   実測: 鍵型の19点のうち4点が同じ y に並んでいた＝切断面。
// 【直し方】隣のタイルの断片とは**切断面の点が完全に一致する**（同じ緯度経度）。
//   一致する点が2つ以上続く組を見つけ、その区間（＝切断面）を捨てて輪をつなぎ直す。
//   座標はタイルの縁で厳密に同じ値になるので、丸めずに突き合わせられる（念のため7桁で丸める）。
// 【つながらなければそのまま】無理につながない（fail-closed）。件数は知らせに出す。
function gsiRingKey(p) { return p.lat.toFixed(7) + '|' + p.lng.toFixed(7); }

// ══ 輪の融合は純関数1つ・2026-11-26（旧 gsiStitchPair を置き換え）══
// 【なぜ作り直したか】旧実装には次の5つの誤りがあり、実測で25点の建物が消えて既定OFFだった。
//   ①突き合わせが緯度経度の toFixed(7)（丸めの境目で外れる）
//   ②`試(1) || 試(-1)` で両向きを試す（外周は面積が正のものだけ採るので共有辺は**必ず逆向き**＝両試しは誤り）
//   ③同じ座標の「最初の出現」しか Map に持たない（重複点でずれる）
//   ④`if (位.has(…) && inB.includes(i)) { }` が**空のブロック**
//   ⑤融合後の検査（自己交差・面積・頂点の重複）が無い
// 【引数】A・B は `{x, y}` の**整数の通し座標**（`tx * ext + x`）。
//   既存の gsiRingArea / _gsiSelfCross / gsiThinRing はどれも {x,y} の配列を受けるのでそのまま通せる。
// 【戻り】{ 輪 } ／ できなければ { 理由 }（**fail-closed**。無理につながない。理由は知らせに出す）

// 2倍面積（符号付き・整数）。**先頭点を原点へ平行移動**してから計算する。
//   通し座標は z15・ext4096 で約1.3e8。そのまま掛けると積が 1.7e16 で 2^53(9e15) を超え、
//   整数として厳密に扱えない（監査の必須条件）。差にすれば建物の大きさ（数千）なので安全。
// 輪を軸に平行な1本の線で切る（向 = +1 なら 値 以上を残す・-1 なら 値 以下を残す）。Sutherland–Hodgman の1辺ぶん。
//   線との交点は「小さい方の端点から」計算する＝隣のタイルの断片で同じ辺を切っても同じ値になる。
function gsiClipRingAxis(R, 軸, 値, 向) {
  const 内 = (q) => 向 > 0 ? q[軸] >= 値 : q[軸] <= 値;
  const 交 = (p, q) => {
    const [a, b] = (p.x < q.x || (p.x === q.x && p.y < q.y)) ? [p, q] : [q, p];
    const t = (値 - a[軸]) / (b[軸] - a[軸]);
    return 軸 === 'x' ? { x: 値, y: a.y + (b.y - a.y) * t } : { x: a.x + (b.x - a.x) * t, y: 値 };
  };
  const 出 = [];
  for (let i = 0; i < R.length; i++) {
    const p = R[(i - 1 + R.length) % R.length], q = R[i];
    const pi = 内(p), qi = 内(q);
    if (qi) { if (!pi) 出.push(交(p, q)); 出.push(q); }
    else if (pi) 出.push(交(p, q));
  }
  // 連続する同じ点を除く
  return 出.filter((q, k) => { const r = 出[(k - 1 + 出.length) % 出.length]; return 出.length < 2 || q.x !== r.x || q.y !== r.y; });
}
function gsiRingArea2(R) {
  if (!R || R.length < 3) return 0;
  const ox = R[0].x, oy = R[0].y;
  let a = 0;
  for (let i = 0; i < R.length; i++) {
    const q = R[i], r = R[(i + 1) % R.length];
    a += (q.x - ox) * (r.y - oy) - (r.x - ox) * (q.y - oy);
  }
  return a;
}

// 【どの理由で断っても、打ち消すつなぎ方を試す・2026-12-07(2) ユーザー報告「直ってない。2つに分かれている」】
//   海沿いの大きな建物（堅ろう建物 約2.7万m²＋約21.5万m² など・大分の臨海部で4組）は、境目で共有する点が1つだけ
//   （片方の辺が境目の上を1本で通り過ぎ、もう片方は途中の点で折れる）で、下の簡単なつなぎ方は「1点だけ接している」で断る。
//   打ち消すつなぎ方は、互いの頂点で辺を割ってから境目の辺を打ち消すので、この形も1つにできる（4組とも確認）。
//   以前は「共有の区間が2か所以上」と最後の検査で落ちたときにしか試していなかった（＝早い段階の断りは素通り）。
//   旗 globalThis.__GSI_STITCH_CANCEL_ALWAYS = false で従来（早い段階で断ったら試さない）＝陽性対照。
function gsiMergeRingPair(A, B, ext) {
  const s = _gsiMergeRingPairSimple(A, B);
  if (s.輪) return s;
  const 全部で = !(typeof globalThis !== 'undefined' && globalThis.__GSI_STITCH_CANCEL_ALWAYS === false);
  if (s.早 && !全部で) return { 理由: s.理由 };
  const c = gsiMergeRingPairCancel(A, B, ext);
  if (c.輪) return c;
  return { 理由: s.理由 + (c.理由 ? '（' + c.理由 + '）' : '') };
}
// 簡単なつなぎ方（境目で共有する点がひと続きの1か所だけの形）。早い段階で断ったものには 早: true を付ける
function _gsiMergeRingPairSimple(A, B) {
  if (!Array.isArray(A) || !Array.isArray(B) || A.length < 3 || B.length < 3) return { 理由: '点が足りない', 早: true };
  const 鍵 = (q) => q.x + ',' + q.y;
  // B の座標 → その座標が現れる位置の**全部**（③の修正。重複点があっても取りこぼさない）
  const 位 = new Map();
  B.forEach((q, i) => { const k = 鍵(q); if (!位.has(k)) 位.set(k, []); 位.get(k).push(i); });
  const inB = A.map(q => 位.has(鍵(q)));
  if (!inB.some(v => v)) return { 理由: '共有点なし', 早: true };
  if (inB.every(v => v)) return { 理由: 'A が丸ごと B の上', 早: true };
  // A の中で「B にもある点」が連続する区間を**全部**拾う（輪なので回り込む）
  const 区 = [];
  for (let s0 = 0; s0 < A.length; s0++) {
    if (!inB[s0]) continue;
    if (inB[(s0 - 1 + A.length) % A.length]) continue;   // 区間の先頭だけを見る
    let L = 0;
    while (L < A.length && inB[(s0 + L) % A.length]) L++;
    区.push({ 開: s0, 長: L });
  }
  // 【区間が2か所以上なら融合しない】コの字が相手を挟む形・ロの字を閉じる最後の1片では、
  //   1か所だけ捨てると輪が自分に触れる（＝自己交差）。2箱が0箱になるので触らない。
  //   【2026-12-07】境目の上に切り欠きがある建物（境目の線を2〜3か所で共有する）は、共有する辺を打ち消す作り方
  //   （gsiMergeRingPairCancel）でつなぐ。1つの輪にならなければ従来どおりつながない（fail-closed）。
  if (区.length !== 1) return { 理由: '共有の区間が' + 区.length + 'か所' };
  const { 開, 長 } = 区[0];
  if (長 < 2) return { 理由: '1点だけ接している', 早: true };
  if (長 >= A.length || 長 >= B.length) return { 理由: '片方が片方に含まれる', 早: true };
  // 【共有列は一直線か】切断面はタイルの縁（直線）なので、共有列は必ず一直線に並ぶ。
  //   斜めの辺を共有する「隣り合う別の地物」をここで外せる（タイル番号でなく幾何で判る）。
  let 同x = true, 同y = true;
  for (let k = 1; k < 長; k++) {
    const q = A[(開 + k) % A.length], r = A[(開 + k - 1) % A.length];
    if (q.x !== r.x) 同x = false;
    if (q.y !== r.y) 同y = false;
  }
  if (!同x && !同y) return { 理由: '共有列が一直線でない', 早: true };
  // 外周の向きは揃っている（面積が正のものだけ採る）ので、共有列は B では**逆順**に現れる。
  //   A の共有列 a0..a_{L-1} に対し、B では a_{L-1} から順方向に並ぶ。向きは試さない（②の修正）。
  const a頭 = 開, a尾 = (開 + 長 - 1) % A.length;
  const 候補 = 位.get(鍵(A[a尾])) || [];
  let 最後の理由 = '向きが合う並びが無い';
  for (const b0 of 候補) {
    let 合 = true;
    for (let k = 0; k < 長; k++) {
      const bq = B[(b0 + k) % B.length];
      const aq = A[(a尾 - k + A.length * 2) % A.length];
      if (bq.x !== aq.x || bq.y !== aq.y) { 合 = false; break; }
    }
    if (!合) continue;
    // A の非共有側（a尾 から順方向に a頭 まで）＋ B の非共有側（b0+長 から b0 の手前まで）
    const 輪 = [];
    for (let k = 0; k < A.length; k++) {
      const i = (a尾 + k) % A.length;
      輪.push(A[i]);
      if (k > 0 && i === a頭) break;
    }
    for (let k = 長; k < B.length; k++) 輪.push(B[(b0 + k) % B.length]);
    if (輪.length < 3) { 最後の理由 = 'つないだ輪が3点未満'; continue; }
    // ── 検査（1つでも外れたら採らない＝fail-closed）──
    let 退 = false;
    for (let i = 0; i < 輪.length; i++) {
      const q = 輪[i], r = 輪[(i + 1) % 輪.length];
      if (q.x === r.x && q.y === r.y) { 退 = true; break; }
    }
    if (退) { 最後の理由 = '頂点が重なる'; continue; }
    if (typeof _gsiSelfCross === 'function' && _gsiSelfCross(輪)) { 最後の理由 = '自己交差'; continue; }
    // 【面積は2倍面積の整数で厳密に比べる】共有部分は面積0なので、つないだ輪は A と B の和になる。
    //   重なり・向き違い・誤った区間のどれでも崩れる＝**一番強い検査**（監査）。許容誤差は置かない。
    const 面2 = gsiRingArea2(輪), a2 = gsiRingArea2(A), b2 = gsiRingArea2(B);
    if (!(面2 > 0)) { 最後の理由 = '向きが反転した'; continue; }
    // 枠で切った断片は境目の点が小数になり得る（gsiClipRingAxis）。そのときだけ相対1e-9 の誤差を許す
    const 和 = Math.abs(a2) + Math.abs(b2), 整数 = 輪.every(q => Number.isInteger(q.x) && Number.isInteger(q.y));
    if (整数 ? 面2 !== 和 : Math.abs(面2 - 和) > 1e-9 * 和) { 最後の理由 = '面積が合わない(' + 面2 + ' ≠ ' + 和 + ')'; continue; }
    return { 輪 };
  }
  return { 理由: 最後の理由 };
}
// ══ 共有する辺を打ち消してつなぐ・2026-12-07 ユーザー報告「なんでこれ斜めで2つに分かれてるの」══
// 【症状】日本製鉄大分の大きな建物（約10万m²）が、タイルの境目（経度 131.6491699＝z15 の x=28367 の縁）で2つの建物に分かれた。
//   図面を範囲に合わせて回しているので、南北の境目が斜めの線に見える。
// 【原因】境目の上に切り欠きがあり、2つの断片が境目の線を2〜3か所で共有する。gsiMergeRingPair は「共有する区間が1か所」の形しかつながない。
// 【作り方】A・B（どちらも外周は正の向き・整数の通し座標）の辺を、相手の頂点が辺の途中にあればそこで割る。
//   向きが逆の同じ辺（A の u→v と B の v→u）を打ち消し、残った辺をたどって輪にする（2つの多角形の和の外周）。
// 【つなぐ条件（どれか外れたらつながない＝fail-closed）】
//   打ち消した辺は全部、軸に平行でタイルの縁の上（境目で切った面）／残りの辺で各頂点から出る辺がちょうど1本／輪が1つだけ
//   （穴ができる形は外周＋穴で返す・2026-12-08）／頂点の重なり・自己交差なし／面積が A＋B と一致（整数で厳密）。
//   旗 globalThis.__GSI_STITCH_CANCEL = false で従来（つながない）
function gsiMergeRingPairCancel(A, B, ext) {
  if (typeof globalThis !== 'undefined' && globalThis.__GSI_STITCH_CANCEL === false) return { 理由: '旗で切' };
  if (!Array.isArray(A) || !Array.isArray(B) || A.length < 3 || B.length < 3) return { 理由: '点が足りない' };
  if (!(gsiRingArea2(A) > 0) || !(gsiRingArea2(B) > 0)) return { 理由: '向きが正でない' };
  // 辺の途中にある相手の頂点で割る（一直線上で辺の中だけ・端点は除く）
  const 割る = (P, Q) => {
    const 出 = [];
    for (let i = 0; i < P.length; i++) {
      const u = P[i], v = P[(i + 1) % P.length];
      出.push(u);
      const dx = v.x - u.x, dy = v.y - u.y, L2 = dx * dx + dy * dy; if (!L2) continue;
      const 中 = [];
      for (const q of Q) {
        if ((q.x - u.x) * dy - (q.y - u.y) * dx !== 0) continue;   // 一直線上でない
        const t = ((q.x - u.x) * dx + (q.y - u.y) * dy) / L2;
        if (t > 0 && t < 1) 中.push({ t, q });
      }
      中.sort((a, b) => a.t - b.t);
      for (const { q } of 中) { const r = 出[出.length - 1]; if (r.x !== q.x || r.y !== q.y) 出.push({ x: q.x, y: q.y }); }
    }
    return 出;
  };
  const A2 = 割る(A, B), B2 = 割る(B, A);
  const 鍵 = (q) => q.x + ',' + q.y;
  const 辺鍵 = (u, v) => 鍵(u) + '>' + 鍵(v);
  const 辺ら = [];
  for (const P of [A2, B2]) for (let i = 0; i < P.length; i++) { const u = P[i], v = P[(i + 1) % P.length]; if (u.x === v.x && u.y === v.y) continue; 辺ら.push({ u, v }); }
  const 数 = new Map();
  for (const e of 辺ら) { const k = 辺鍵(e.u, e.v); 数.set(k, (数.get(k) || 0) + 1); }
  for (const [k, n] of 数) if (n > 1) return { 理由: '同じ向きの辺が重なる' };
  const 消 = new Set();
  let 打消 = 0;
  for (const e of 辺ら) {
    if (!数.has(辺鍵(e.v, e.u))) continue;
    // 打ち消す辺は軸に平行で、タイルの縁の上（境目で切った面）だけ
    if (e.u.x !== e.v.x && e.u.y !== e.v.y) return { 理由: '打ち消す辺が斜め' };
    if (ext > 0) { const 縁 = (e.u.x === e.v.x) ? (e.u.x % ext === 0) : (e.u.y % ext === 0); if (!縁) return { 理由: '打ち消す辺がタイルの縁にない' }; }
    消.add(辺鍵(e.u, e.v)); 打消++;
  }
  if (!打消) return { 理由: '打ち消す辺なし' };
  const 残 = 辺ら.filter(e => !消.has(辺鍵(e.u, e.v)));
  // 【穴ができる形も1つにする・2026-12-07(2) ユーザー裁定「だめだろ一つにしろ」】
  //   つなぐと穴ができる形（凹の字の口を相手がふさぐ）も1つの建物にする。
  //   【2026-12-08 ユーザー報告「国土地理院にある情報を省略化しないでくれ」】穴は埋めずに、外周＋穴（戻りの 穴）で返す。
  //   埋めるかどうかは呼ぶ側（gsiStitchCut）が決める（旗 __GSI_BLD_HOLES = false のときだけ埋める）。
  //   残った辺は「外周（面積が正）1つ＋穴（面積が負）いくつか」の輪に分かれる。穴が外周と1点で接する形もあるので、
  //   頂点から辺が2本出るときは、入ってきた向きから見て一番外周の内側へ曲がる辺へ進む（輪どうしを混ぜない）。
  //   採る条件: 外周（正の輪）がちょうど1つ・どの輪も面積が0でない・外周＋穴（負）の面積の和が A＋B と一致（整数で厳密）。
  //   旗 globalThis.__GSI_STITCH_FILL_HOLE = false で従来（輪が2つ以上ならつながない）＝陽性対照。
  const 穴を埋める = !(typeof globalThis !== 'undefined' && globalThis.__GSI_STITCH_FILL_HOLE === false);
  const 出る = new Map();
  for (const e of 残) { const k = 鍵(e.u); const L = 出る.get(k); if (L) { if (!穴を埋める) return { 理由: '頂点から出る辺が2本' }; L.push(e); } else 出る.set(k, [e]); }
  const 次 = (eIn) => {
    const L = 出る.get(鍵(eIn.v)); if (!L) return null;
    if (L.length === 1) return L[0];
    const dx = eIn.v.x - eIn.u.x, dy = eIn.v.y - eIn.u.y;
    let 最 = null, 最角 = -Infinity;
    for (const f of L) { const fx = f.v.x - f.u.x, fy = f.v.y - f.u.y; const 角 = Math.atan2(dx * fy - dy * fx, dx * fx + dy * fy); if (角 > 最角) { 最角 = 角; 最 = f; } }
    return 最;
  };
  // たどる（全部の輪）
  const 済 = new Set(); const 輪ら = [];
  for (const e0 of 残) {
    if (済.has(e0)) continue;
    const R = []; let e = e0;
    while (e && !済.has(e)) { 済.add(e); R.push(e.u); e = 次(e); }
    if (e !== e0) return { 理由: '輪にならない' };
    輪ら.push(R);
  }
  if (輪ら.length > 1 && !穴を埋める) return { 理由: '輪が2つ以上' };
  const 正 = 輪ら.filter(R => gsiRingArea2(R) > 0), 負 = 輪ら.filter(R => gsiRingArea2(R) < 0);
  if (正.length + 負.length !== 輪ら.length) return { 理由: '面積0の輪がある' };
  if (正.length !== 1) return { 理由: '外周が' + 正.length + 'つ' };
  const 輪 = 正[0];
  if (輪.length < 3) return { 理由: 'つないだ輪が3点未満' };
  for (let i = 0; i < 輪.length; i++) { const q = 輪[i], r = 輪[(i + 1) % 輪.length]; if (q.x === r.x && q.y === r.y) return { 理由: '頂点が重なる' }; }
  if (typeof _gsiSelfCross === 'function' && _gsiSelfCross(輪)) return { 理由: '自己交差' };
  const 穴の面2 = 負.reduce((a, R) => a + gsiRingArea2(R), 0);   // 負
  const 面2 = gsiRingArea2(輪) + 穴の面2, 和 = Math.abs(gsiRingArea2(A)) + Math.abs(gsiRingArea2(B));
  const 整数 = 輪ら.every(R => R.every(q => Number.isInteger(q.x) && Number.isInteger(q.y)));
  if (!(面2 > 0)) return { 理由: '向きが反転した' };
  if (整数 ? 面2 !== 和 : Math.abs(面2 - 和) > 1e-9 * 和) return { 理由: '面積が合わない(' + 面2 + ' ≠ ' + 和 + ')' };
  if (負.length) return { 輪, 打ち消した辺: 打消, 埋めた穴: 負.length, 穴: 負 };
  return { 輪, 打ち消した辺: 打消 };
}
// 切れた断片どうしをつなぐ。戻り: { items, つないだ, 試した, 理由 }
// 【突き合わせは間引き前の整数の通し座標】item の `_生` を使う。
//   間引き（gsiThinRing）の後だと片方の点だけが落ちて共有列の端がずれる（実測 5点→4点）。
// 【融合したら間引き直して緯度経度に戻す】ring の作り方を2通り持たない。
function gsiStitchCut(items) {
  const 生 = items.slice();
  let つないだ = 0, 試した = 0, つないでできた穴 = 0, 捨てた穴 = 0;
  // 建物の中庭（穴）を運ぶか（2026-12-08）。旗 globalThis.__GSI_BLD_HOLES = false で従来（穴を持たない）
  const _穴を持つ = !(typeof globalThis !== 'undefined' && globalThis.__GSI_BLD_HOLES === false);
  // 穴（通し座標）→ 緯度経度（間引いてから）。間引いて3点未満なら null
  const _穴の緯度経度 = (H, a) => { const 細 = gsiThinRing(H, a._単位m || 1); if (細.length < 3) return null;
    return 細.map(q => ({ lat: gsiTileYToLat(q.y / a._ext, a._z), lng: gsiTileXToLng(q.x / a._ext, a._z) })); };
  const _穴を付ける = (it, 穴生) => { if (_穴を持つ && 穴生 && 穴生.length) { it._穴生 = 穴生; it.穴 = 穴生.map(H => _穴の緯度経度(H, it)).filter(Boolean); if (!it.穴.length) delete it.穴; }
    else { delete it._穴生; delete it.穴; } return it; };
  const 理由 = {};
  const 数 = (r) => { 理由[r] = (理由[r] || 0) + 1; };
  // 【決定性】試す順は key 順に固定（並び順で結果が変わらないように）
  const 順 = 生.map((x, i) => i)
    .filter(i => 生[i] && 生[i].cut && Array.isArray(生[i]._生))
    .sort((a, b) => String(生[a].key).localeCompare(String(生[b].key)));
  if (順.length < 2) return { items, つないだ: 0, 試した: 0, 理由 };
  // 【余白の端で切られた断片は、まず自分のタイルの枠で切る・2026-11-27 ユーザー報告「建物取得ミスが継続している」】
  //   実データ（大分市の臨海部・z15）: タイルの境目をまたぐ大きな建物は、両側のタイルがそれぞれ
  //   **余白（約18m）の端まで**の断片を持つ。2つの断片は境目の両側で約36m 重なり、境目の上の点（地理院が入れる）は共有するが
  //   共有列は一直線でない＝下の融合は「共有列が一直線でない」で断り、**両方を採って重なった2つの建物**になっていた。
  //   余白の端で切られた辺（断片の外接矩形の端がタイルの外にあり、そこに2点以上が並ぶ）の側だけ、タイルの境目で切る。
  //   切った2つは境目の上の同じ線を共有するので下の融合でつながる。つながらなくても重ならない（隣り合う2つの箱）。
  //   旗 globalThis.__GSI_CLIP_BUFFER_CUT = false で従来（切らない）＝陽性対照。
  let 枠で切った = 0;
  if (!(typeof globalThis !== 'undefined' && globalThis.__GSI_CLIP_BUFFER_CUT === false)) {
    for (const i of 順) {
      const a = 生[i]; const P = a._生, e = a._ext;
      const X0 = a._tx * e, Y0 = a._ty * e, X1 = X0 + e, Y1 = Y0 + e;
      let mx = Infinity, Mx = -Infinity, my = Infinity, My = -Infinity;
      for (const q of P) { if (q.x < mx) mx = q.x; if (q.x > Mx) Mx = q.x; if (q.y < my) my = q.y; if (q.y > My) My = q.y; }
      const 並ぶ = (f) => P.filter(f).length >= 2;
      const 辺 = [];
      if (mx < X0 && 並ぶ(q => q.x === mx)) 辺.push(['x', X0, 1]);
      if (Mx > X1 && 並ぶ(q => q.x === Mx)) 辺.push(['x', X1, -1]);
      if (my < Y0 && 並ぶ(q => q.y === my)) 辺.push(['y', Y0, 1]);
      if (My > Y1 && 並ぶ(q => q.y === My)) 辺.push(['y', Y1, -1]);
      if (!辺.length) continue;
      let R = P;
      for (const [軸, v, 向] of 辺) R = gsiClipRingAxis(R, 軸, v, 向);
      if (R.length < 3 || !(gsiRingArea2(R) > 0)) continue;
      const 細 = gsiThinRing(R, a._単位m || 1);
      if (細.length < 3) continue;
      // 穴は、残す側に丸ごと入るものだけ残す（枠の線をまたぐ穴はここでは扱えない＝埋める。数は 捨てた穴）
      let _穴生 = null;
      if (Array.isArray(a._穴生)) {
        _穴生 = a._穴生.filter(H => H.every(q => 辺.every(([軸, v, 向]) => (向 > 0 ? q[軸] >= v : q[軸] <= v))));
        捨てた穴 += a._穴生.length - _穴生.length;
      }
      生[i] = _穴を付ける({ ...a, _生: R, _枠で切った: true, ring: 細.map(q => ({ lat: gsiTileYToLat(q.y / e, a._z), lng: gsiTileXToLng(q.x / e, a._z) })) }, _穴生);
      枠で切った++;
    }
  }
  // 縁に乗る点が残っているか（融合後の cut を**再計算**する。引き継ぎでも一律解除でもない＝監査）
  const _縁 = (輪, ext) => 輪.some(q => (q.x % ext === 0) || (q.y % ext === 0));
  // 【点を共有する組だけ試す・2026-11-30 ユーザー報告「建物を作るのも処理が時間がかかってしまう」】
  //   全部の組（n²）を試していたので、広い範囲（約9km×11km・切れた断片が数千）で取り込みが約108秒・最長34秒固まった
  //   （実測: この関数と gsiMergeRingPair だけで約30秒）。融合できるのは**同じ点を持つ**組だけ（持たなければ「共有点なし」）。
  //   座標 → その点を持つ断片 の索引を作り、点を共有する相手だけを**同じ順（key 順）**で試す＝結果は全部の組を試すのと同じ。
  //   融合したら索引も直す（i の輪が変わり、j は消える）。
  //   旗 globalThis.__GSI_STITCH_INDEX = false で従来（全部の組を試す）＝陽性対照（結果は同じで遅い）。
  const _索引で = !(typeof globalThis !== 'undefined' && globalThis.__GSI_STITCH_INDEX === false);
  const _順位 = new Map(順.map((i, k) => [i, k]));
  const _点索引 = new Map();   // 'x,y' → Set(断片の番号)
  const _点鍵 = (q) => q.x + ',' + q.y;
  const _索引に足す = (i) => { const P = 生[i] && 生[i]._生; if (!P) return; for (const q of P) { const k = _点鍵(q); let S = _点索引.get(k); if (!S) _点索引.set(k, S = new Set()); S.add(i); } };
  const _索引から外す = (i, P) => { if (!P) return; for (const q of P) { const S = _点索引.get(_点鍵(q)); if (S) S.delete(i); } };
  // 【辺だけが重なる組も試す・2026-12-07(2)】境目の上で辺が重なっていても、共有する頂点が1つも無い組がある
  //   （両側の断片が境目を別々の点で折れる）。点の索引だけでは相手に挙がらず、一度も試さずに2つのまま残る。
  //   タイルの縁の上の辺（軸に平行で座標が ext の倍数）を線ごとに索引し、区間が重なる相手も試す。
  //   旗 globalThis.__GSI_STITCH_EDGE_PAIRS = false で従来（点を共有する相手だけ）＝陽性対照。
  const _辺でも = _索引で && !(typeof globalThis !== 'undefined' && globalThis.__GSI_STITCH_EDGE_PAIRS === false);
  const _縁線索引 = new Map();   // 'x:座標' か 'y:座標' → Set(断片の番号)
  const _縁の辺 = (P, e) => { const 出 = []; if (!P || !(e > 0)) return 出;
    for (let k = 0; k < P.length; k++) { const u = P[k], v = P[(k + 1) % P.length];
      if (u.x === v.x && u.y !== v.y && u.x % e === 0) 出.push(['x:' + u.x, Math.min(u.y, v.y), Math.max(u.y, v.y)]);
      else if (u.y === v.y && u.x !== v.x && u.y % e === 0) 出.push(['y:' + u.y, Math.min(u.x, v.x), Math.max(u.x, v.x)]); }
    return 出; };
  const _縁に足す = (i) => { if (!_辺でも) return; for (const [k] of _縁の辺(生[i]._生, 生[i]._ext)) { let S = _縁線索引.get(k); if (!S) _縁線索引.set(k, S = new Set()); S.add(i); } };
  const _縁から外す = (i, P, e) => { if (!_辺でも) return; for (const [k] of _縁の辺(P, e)) { const S = _縁線索引.get(k); if (S) S.delete(i); } };
  const _相手 = (i) => {
    if (!_索引で) return 順;
    const 集 = new Set();
    for (const q of 生[i]._生) { const S = _点索引.get(_点鍵(q)); if (S) for (const j of S) if (j !== i) 集.add(j); }
    if (_辺でも) {
      const 自 = _縁の辺(生[i]._生, 生[i]._ext);
      for (const [k, lo, hi] of 自) {
        const S = _縁線索引.get(k); if (!S) continue;
        for (const j of S) {
          if (j === i || 集.has(j) || !生[j]) continue;
          if (_縁の辺(生[j]._生, 生[j]._ext).some(([k2, lo2, hi2]) => k2 === k && Math.min(hi, hi2) > Math.max(lo, lo2))) 集.add(j);
        }
      }
    }
    return [...集].sort((x, y) => _順位.get(x) - _順位.get(y));
  };
  if (_索引で) for (const i of 順) { _索引に足す(i); _縁に足す(i); }
  let 埋めた穴 = 0;
  for (let 回 = 0; 回 < 8; 回++) {
    let 変 = false;
    for (const i of 順) {
      const a = 生[i]; if (!a || !Array.isArray(a._生)) continue;
      for (const j of _相手(i)) {
        if (j === i) continue;
        const b = 生[j]; if (!b || !Array.isArray(b._生)) continue;
        // 同じレイヤ・同じ種別コードだけ（普通建物と無壁舎を融合しない＝ユーザー裁定の担保）
        if (a.layer !== b.layer || a.ftCode !== b.ftCode) continue;
        // 同じ z・同じ ext・**別のタイル**だけ（同じタイル内の隣接は融合しない）
        if (a._z !== b._z || a._ext !== b._ext) continue;
        if (a._tx === b._tx && a._ty === b._ty) continue;
        試した++;
        const r = gsiMergeRingPair(a._生, b._生, a._ext);
        if (!r.輪) { 数(r.理由 || '不明'); continue; }
        const 細 = gsiThinRing(r.輪, a._単位m || 1);
        if (細.length < 3) { 数('間引きで3点未満'); continue; }   // 融合を取り消す（監査）
        const ll = 細.map(q => ({
          lat: gsiTileYToLat(q.y / a._ext, a._z),
          lng: gsiTileXToLng(q.x / a._ext, a._z),
        }));
        // 【key は構成を全部持つ】融合後に新しい key だけにすると、取り込み済みの図で
        //   A・B の上に AB が重なる。どれか既存なら重複として弾けるようにする。
        const _ks = [...(a._keys || [a.key]), ...(b._keys || [b.key])];
        if (_索引で) { _索引から外す(i, a._生); _索引から外す(j, b._生); _縁から外す(i, a._生, a._ext); _縁から外す(j, b._生, b._ext); }
        // 穴: 2つが元から持っていた穴＋つないでできた穴（中庭）。穴を持たない設定ならつないでできた穴は埋める
        const _新穴 = (Array.isArray(r.穴) && r.穴.length) ? r.穴 : [];
        const _穴ら = [...(a._穴生 || []), ...(b._穴生 || []), ...(_穴を持つ ? _新穴 : [])];
        // つないだ切れ端それぞれの「タイルと通し番号」も持つ（図に入れる番号を、つなぐ順に依らず切れ端の中の印が一番小さい物から決める・2-8）
        const _順ら = [...(a._順ら || []), ...(b._順ら || [])];
        生[i] = _穴を付ける({ ...a, ring: ll, _生: r.輪, _keys: _ks, cut: _縁(r.輪, a._ext), ...(_順ら.length ? { _順ら } : {}) }, _穴ら);
        生[j] = null;
        if (_索引で) { _索引に足す(i); _縁に足す(i); }
        つないだ++; 変 = true; 数('つないだ');
        if (_新穴.length) { if (_穴を持つ) { つないでできた穴 += _新穴.length; 数('つないで中庭ができた'); } else { 埋めた穴 += _新穴.length; 数('穴を埋めてつないだ'); } }
        break;
      }
    }
    if (!変) break;
  }
  // 【隣のタイルの完全な形に丸ごと含まれる断片は捨てる・2026-11-27】
  //   境目をまたぐ建物でも、片方のタイルの余白に全部収まるなら、そのタイルは**完全な形**を持つ。もう片方のタイルの
  //   余白の端で切られた断片（重心が自分のタイルの内側なので採られる）は、枠で切っても完全な形の中に残る（実測: タンク 414m² が 1578m² の中）。
  //   枠で切った断片の点が全部、別のタイルの同じ種類の形の中（縁の上を含む）にあれば捨てる。
  let 含まれて捨てた = 0;
  const _内か縁 = (P, q) => {
    let c = false;
    for (let i = 0, j = P.length - 1; i < P.length; j = i++) {
      const a = P[i], b = P[j];
      const ex = b.x - a.x, ey = b.y - a.y, L2 = ex * ex + ey * ey;
      let t = L2 > 0 ? ((q.x - a.x) * ex + (q.y - a.y) * ey) / L2 : 0; t = Math.max(0, Math.min(1, t));
      if (Math.hypot(a.x + ex * t - q.x, a.y + ey * t - q.y) <= 1) return true;   // 縁の上（1単位以内）
      if ((a.y > q.y) !== (b.y > q.y) && q.x < (b.x - a.x) * (q.y - a.y) / (b.y - a.y) + a.x) c = !c;
    }
    return c;
  };
  if (!(typeof globalThis !== 'undefined' && globalThis.__GSI_CLIP_BUFFER_CUT === false)) {
    // 外接矩形で先にふるう（a の点が全部 b の縁から1単位以内か中にあるなら、a の外接矩形は b の外接矩形＋1 の中にある＝必要条件。
    //   結果は同じで、点ごとの判定の回数が減る）。旗 __GSI_STITCH_INDEX = false で従来
    const _箱 = new Map();
    const _箱of = (i) => { let B = _箱.get(i); if (B) return B; const P = 生[i]._生; B = [Infinity, Infinity, -Infinity, -Infinity];
      for (const q of P) { if (q.x < B[0]) B[0] = q.x; if (q.y < B[1]) B[1] = q.y; if (q.x > B[2]) B[2] = q.x; if (q.y > B[3]) B[3] = q.y; }
      _箱.set(i, B); return B; };
    for (const i of 順) {
      const a = 生[i]; if (!a || !a._枠で切った || !Array.isArray(a._生)) continue;
      for (const j of 順) {
        if (j === i) continue;
        const b = 生[j]; if (!b || !Array.isArray(b._生)) continue;
        if (a.layer !== b.layer || a.ftCode !== b.ftCode || a._z !== b._z) continue;
        if (a._tx === b._tx && a._ty === b._ty) continue;
        if (_索引で) { const A = _箱of(i), Bb = _箱of(j);
          if (A[0] < Bb[0] - 1 || A[1] < Bb[1] - 1 || A[2] > Bb[2] + 1 || A[3] > Bb[3] + 1) continue; }
        // b の中庭（穴）の中にある断片は b に含まれない（中庭に建つ別の建物を捨てない・2026-12-08）
        const _穴の中 = (q) => Array.isArray(b._穴生) && b._穴生.some(H => _内か縁(H, q) && !(H.some(h => Math.hypot(h.x - q.x, h.y - q.y) <= 1)));
        if (a._生.every(q => _内か縁(b._生, q)) && !a._生.some(_穴の中)) { 生[i] = null; 含まれて捨てた++; 数('隣の完全な形に含まれた'); break; }
      }
    }
  }
  return { items: 生.filter(Boolean), つないだ, 試した, 理由, 枠で切った, 含まれて捨てた, 埋めた穴, つないでできた穴, 捨てた穴 };
}
// ══ 中心線を端点でつなぐ・2026-11-24 ══
// 【なぜ】ベクトルタイルは1本の道路を、属性の変わり目やタイルの境目で**複数の地物**に分けて配信する。
//   そのまま帯にすると「1つの道路が3つの帯」に見える（ユーザー報告）。
// 【つなぐ条件】①端点が一致 ②その点に**2本だけ**（3本以上＝分岐点なので切る）③幅が同じ
//   ＝交差点では切れたまま。塗りなので交差点は重なって1枚に見える。
// 【向き】つなぐときに向きをそろえる（端点がどちらに来るかで反転させる）。
function gsiJoinLines(items) {
  const 対象 = items.filter(x => x && x.塗る && Array.isArray(x.中心線) && x.中心線.length >= 2);
  if (対象.length < 2) return { items, つないだ: 0 };
  const 鍵 = (q) => q.lat.toFixed(6) + ',' + q.lng.toFixed(6);
  const 生 = 対象.slice();
  let つないだ = 0;
  // 【つなげなくなるまで回す・2026-11-26 ユーザー報告「相変わらず複数の面でぺたぺた」】
  //   1周で必ず1本減るので上限は本数＋余裕で足りる（以前は 8 固定で、長い道路が
   //   8本つないだ時点で打ち切られ、残りが別の帯のまま描かれていた）。
  //   旗 globalThis.__GSI_JOIN_MAX に数を入れるとその回数で打ち切る（8 で従来＝陽性対照）。
  const _上限 = (typeof globalThis !== 'undefined' && Number.isFinite(globalThis.__GSI_JOIN_MAX))
    ? globalThis.__GSI_JOIN_MAX : (対象.length + 4);
  // 2本を継ぎ目 k でつなぐ（向き・左右の幅をそろえる）。つなげなければ false。i に結果を入れ、j を消す
  const つなぐ = (i, j, k) => {
    const A = 生[i], B = 生[j];
    if (!A || !B) return false;
    // 【別の種類の線はつながない・2026-11-30】川の線と道路、水際の線と川の中心線などが端点を共有してもつながない
    //   （つないだ線は A の種類・色になるので、種類が混ざる）。道路どうしは分類が同じ「道路」なので従来どおり
    if (A.layer !== B.layer || gsiGroundKindOf(A) !== gsiGroundKindOf(B)) return false;
    // 鉄道は種類（橋・駅・単線／複線）が違えばつながない（つなぐと A の名前と橋の印が全体に付く・2026-12-06）
    if (A.layer === 'railway' && A.種別 !== B.種別) return false;
    // 幅員区分が違う＝別の道路（2026-11-27: 幅m は縁の線からの実測でタイルごとに少し違うので、区分の幅で比べる）
    if ((A.区分幅m != null ? A.区分幅m : A.幅m) !== (B.区分幅m != null ? B.区分幅m : B.幅m)) return false;
    const a0 = 鍵(A.中心線[0]), a1 = 鍵(A.中心線[A.中心線.length - 1]);
    const b0 = 鍵(B.中心線[0]), b1 = 鍵(B.中心線[B.中心線.length - 1]);
    // A の終わりに B の始まりが来るよう向きをそろえる
    let 甲 = A.中心線.slice(), 乙 = B.中心線.slice();
    // 【左右の幅も一緒につなぐ・2026-11-27】線を反転したら左右も入れ替わる（進行方向に向かって左・右なので）
    const _幅列 = (X) => {
      const n = X.中心線.length;
      const 左 = (Array.isArray(X.幅左m) && X.幅左m.length === n) ? X.幅左m.slice() : X.中心線.map(() => X.幅m / 2);
      const 右 = (Array.isArray(X.幅右m) && X.幅右m.length === n) ? X.幅右m.slice() : X.中心線.map(() => X.幅m / 2);
      return { 左, 右 };
    };
    const _幅あり = Array.isArray(A.幅左m) || Array.isArray(B.幅左m);
    let 甲幅 = _幅列(A), 乙幅 = _幅列(B);
    const _反 = (w) => ({ 左: w.右.slice().reverse(), 右: w.左.slice().reverse() });
    if (a0 === k) { 甲.reverse(); 甲幅 = _反(甲幅); }   // A の「始まり」が継ぎ目なら反転
    else if (a1 !== k) return false;
    if (b1 === k) { 乙.reverse(); 乙幅 = _反(乙幅); }   // B の「終わり」が継ぎ目なら反転
    else if (b0 !== k) return false;
    乙.shift(); 乙幅.左.shift(); 乙幅.右.shift();   // 継ぎ目の点は1つでよい
    生[i] = Object.assign({}, A, { 中心線: 甲.concat(乙) },
      _幅あり ? { 幅左m: 甲幅.左.concat(乙幅.左), 幅右m: 甲幅.右.concat(乙幅.右) } : {});
    生[j] = null;
    つないだ++;
    return true;
  };
  // 【つなぐたびに端点の表を作り直さない・2026-11-30 ユーザー報告「建物を作るのも処理が時間がかかってしまう」】
  //   従来は1本つなぐたびに全部の線の端点の表を作り直していた（線が数万本・つなぐのが数千回で約3秒）。
  //   作り直した表で「先に出てくる継ぎ目」から順につなぐのと同じ順番になるよう、継ぎ目ごとに「表で最初に出てくる位置」
  //   （線の番号×2＋始まり0／終わり1）を持ち、一番前の継ぎ目から取り出す。つないでも本数・幅が変わる継ぎ目は無い
  //   （つないだ線は元の線の幅を引き継ぐ）ので、つなげない継ぎ目は後でもつなげない＝取り出して捨ててよい。
  //   旗 globalThis.__GSI_JOIN_FAST = false で従来（毎回作り直す）＝陽性対照（結果は同じで遅い）。__GSI_JOIN_MAX を入れたときも従来。
  const _速 = !(typeof globalThis !== 'undefined' && (globalThis.__GSI_JOIN_FAST === false || Number.isFinite(globalThis.__GSI_JOIN_MAX)));
  if (_速) {
    const 端 = new Map();   // 継ぎ目 → 位置（線の番号×2＋端）の配列
    const 端の鍵 = (s) => [鍵(s.中心線[0]), 鍵(s.中心線[s.中心線.length - 1])];
    const 足す = (k, slot) => { let a = 端.get(k); if (!a) 端.set(k, a = []); a.push(slot); };
    const 抜く = (k, slot) => { const a = 端.get(k); if (!a) return; const x = a.indexOf(slot); if (x >= 0) a.splice(x, 1); if (!a.length) 端.delete(k); };
    生.forEach((s, i) => { if (!s) return; const [k0, k1] = 端の鍵(s); 足す(k0, 2 * i); 足す(k1, 2 * i + 1); });
    // 一番前の継ぎ目を取り出す小さな山（位置の小さい順）
    const 山 = [];
    const 積む = (slot, k) => { 山.push([slot, k]); let c = 山.length - 1; while (c > 0) { const p = (c - 1) >> 1; if (山[p][0] <= 山[c][0]) break; [山[p], 山[c]] = [山[c], 山[p]]; c = p; } };
    const 取る = () => { const top = 山[0], last = 山.pop(); if (山.length) { 山[0] = last; let c = 0; for (;;) { const l = 2 * c + 1, r = l + 1; let m = c;
      if (l < 山.length && 山[l][0] < 山[m][0]) m = l; if (r < 山.length && 山[r][0] < 山[m][0]) m = r; if (m === c) break; [山[m], 山[c]] = [山[c], 山[m]]; c = m; } } return top; };
    const 最初 = (k) => { const a = 端.get(k); return a ? Math.min(...a) : Infinity; };
    for (const [k] of 端) 積む(最初(k), k);
    while (山.length) {
      const [slot, k] = 取る();
      const a = 端.get(k); if (!a || 最初(k) !== slot) continue;   // 古い記録
      if (a.length !== 2) continue;
      const s0 = Math.min(a[0], a[1]), s1 = Math.max(a[0], a[1]);
      const i = s0 >> 1, j = s1 >> 1;
      if (i === j) continue;
      const Ai = 生[i], Bj = 生[j];
      const [ai0, ai1] = 端の鍵(Ai), [bj0, bj1] = 端の鍵(Bj);
      if (!つなぐ(i, j, k)) continue;
      // 表を直す: i と j の古い端を抜き、i の新しい端（始まり＝A の継ぎ目でない側・終わり＝B の継ぎ目でない側）を足す
      抜く(ai0, 2 * i); 抜く(ai1, 2 * i + 1); 抜く(bj0, 2 * j); 抜く(bj1, 2 * j + 1);
      const [n0, n1] = 端の鍵(生[i]); 足す(n0, 2 * i); 足す(n1, 2 * i + 1);
      積む(最初(n0), n0); 積む(最初(n1), n1);
    }
  } else
  for (let 回 = 0; 回 < _上限; 回++) {
    // 端点 → その端点を持つ線の番号
    const 端 = new Map();
    生.forEach((s, i) => {
      if (!s) return;
      for (const k of [鍵(s.中心線[0]), 鍵(s.中心線[s.中心線.length - 1])]) {
        let a = 端.get(k); if (!a) { a = []; 端.set(k, a); }
        a.push(i);
      }
    });
    let 変 = false;
    for (const [k, v] of 端) {
      if (v.length !== 2) continue;                 // 分岐点・端っこは触らない
      const [i, j] = v;
      if (i === j) continue;                        // 自分で閉じている輪
      if (!つなぐ(i, j, k)) continue;
      変 = true;
      break;                                        // 端の表が古くなるので作り直す
    }
    if (!変) break;
  }
  const 残 = 生.filter(Boolean);
  const 他 = items.filter(x => !(x && x.塗る && Array.isArray(x.中心線) && x.中心線.length >= 2));
  return { items: 他.concat(残), つないだ };
}
// 範囲内の建物・構造物をベクトルタイルから取り出す（**緯度経度のまま**返す）
// 【グリッド座標へは直さない】gsiTiles.js は葉（他のファイルを呼ばない）。
//   geoToGrid は cesiumUtils.js にあり読み込み順でここからは呼べない。標高タイルと同じ分け方。
// 戻り: { items:[{ layer, ftCode, 種別, ring:[{lat,lng}], key }], 穴, 範囲外, タイル数, 上限超過 }
async function gsiLoadBuildings(bounds, opts) {
  const o = opts || {};
  const items = []; let 穴 = 0, 範囲外 = 0, 余白 = 0, 切れ = 0, 上限超過 = false, 建物の穴 = 0;
  const 道路の芯線 = []; let トンネル = 0;   // 道路の高さの計算用の中心線（塗らない）・塗らなかったトンネル（2026-12-04）
  let 範囲外の種類 = 0;   // ft範囲の外で取らなかった地物（道路の縁の線など）
  let 交差点の角 = 0;
  let 短すぎる線 = 0;   // 長さ0の切れ端として落とした線の数（2026-12-01）
  let 鉄道のトンネル = 0, 取らなかった鉄道 = 0;   // 塗らなかった鉄道のトンネル・地下／取らなかった索道（2026-12-06）
  let 道路の面 = 0, 面に置き換えた線 = 0, 道路の島 = 0, 水面の島 = 0;   // 縁の線から作った道路の面の数・面に置き換えた中心線の数     // 道路縁の線から角の形を取った交差点の数
  // 【上限はレイヤごと・2026-11-24】建物と道路で枠を分ける。混ぜると道路が枠を食って建物が途中で止まる
  //   opts.上限（数）を渡せば全レイヤ共通でそれを使う（Infinity で止めない）。渡さなければ従来（表の上限か GSI_IMPORT_MAX）
  const _上限 = (表) => (Number.isFinite(o.上限) || o.上限 === Infinity) ? o.上限 : (表.上限 || GSI_IMPORT_MAX);
  const 層数 = {};
  const 鍵 = new Set();
  let タイル総数 = 0;
  // 【途中で画面へ譲る・2026-11-30】1つの仕事で続けて処理しない（gsiMakeYielder の説明を見よ）
  const 譲る = gsiMakeYielder(o.譲る予算ms);
  // 【レイヤごとにズームが違う・2026-11-24】表の「ズーム」でまとめ、ズームごとにタイルを読む。
  //   ここに `if (レイヤ名 === "road")` を書かない＝レイヤを足しても変えない（SPEC §1）。
  const _既定z = gsiVectorZoom();
  // タイルのレイヤ名 → それを読む表の行（元 を持つ行は元のレイヤから読む・2026-12-01）
  const _元から = new Map();
  for (const k of Object.keys(GSI_IMPORT_LAYERS)) { const 元 = GSI_IMPORT_LAYERS[k].元 || k;
    if (!_元から.has(元)) _元から.set(元, []); _元から.get(元).push(k); }
  const _別の行が取る = (元, 自分, c) => (_元から.get(元) || []).some(k => {
    if (k === 自分) return false; const t = GSI_IMPORT_LAYERS[k];
    if (t.旗 && typeof globalThis !== 'undefined' && globalThis[t.旗] === false) return false;
    return !!(t.ft && t.ft[c]); });
  const _ズーム列 = [...new Set(Object.values(GSI_IMPORT_LAYERS).map(v => v.ズーム || _既定z))];
  for (const z of _ズーム列) {
  // 【広い範囲・2026-12-13】opts.層（レイヤ名の列）で読むレイヤを絞る・opts.タイル（{ z: [[x,y],...] }）で読むタイルを決める
  //   （docs/WIDE_RANGE_SPEC.md。見えている所のタイルの建物だけを読む）。渡さなければ従来（表の全部・範囲の四角の全部）
  const _対象 = new Set(Object.keys(GSI_IMPORT_LAYERS)
    .filter(k => (GSI_IMPORT_LAYERS[k].ズーム || _既定z) === z)
    .filter(k => !Array.isArray(o.層) || o.層.includes(k)));
  if (!_対象.size) continue;
  const タイル = [];
  // 【隣のタイルは切れ端だけ・2026-12-13 ユーザー指示（タイルの境目で切れた建物がつながらない）「だめです」】
  //   opts.縁だけ（{ z: [[x,y],...] }）のタイルからは、タイルの縁で切れた建物（cut）だけを採る。図に入れるタイルの周りを
  //   これで読むと、境目をまたぐ建物の切れ端が全部そろい、どの順でタイルを読んでも同じ1つの建物につながる（docs/WIDE_RANGE_SPEC.md 2-9）
  const _縁だけ = new Set(((o.縁だけ && o.縁だけ[z]) || []).map(t => t[0] + '/' + t[1]));
  if (o.タイル && typeof o.タイル === 'object') { for (const t of (o.タイル[z] || [])) タイル.push([t[0], t[1]]); }
  else {
    const x0 = Math.floor(gsiLngToTileX(bounds.west, z)), x1 = Math.floor(gsiLngToTileX(bounds.east, z));
    const y0 = Math.floor(gsiLatToTileY(bounds.north, z)), y1 = Math.floor(gsiLatToTileY(bounds.south, z));
    for (let ty = y0; ty <= y1; ty++) for (let tx = x0; tx <= x1; tx++) タイル.push([tx, ty]);
  }
  タイル総数 += タイル.length;
  // 【処理している間に次の6枚を取り寄せる・2026-11-30 ユーザー報告「建物を作るのも…時間がかかってしまう」】
  //   従来は「6枚取り寄せる → 6枚処理する」を交互にしていて、処理している間は通信が止まっていた。
  //   次の組を先に投げてから今の組を処理する（処理の順番・中身は同じ。同時に取るのは6枚まで）。
  //   旗 globalThis.__GSI_TILE_PREFETCH = false で従来（交互）
  const _取る組 = (i) => Promise.all(タイル.slice(i, i + 6).map(t => gsiFetchArrayBuffer(gsiTileUrl(GSI_VECTOR_KIND, z, t[0], t[1]))));
  const _先に = !(typeof globalThis !== 'undefined' && globalThis.__GSI_TILE_PREFETCH === false);
  let _次の組 = (_先に && タイル.length) ? _取る組(0) : null;
  for (let i = 0; i < タイル.length && !上限超過; i += 6) {
    const 組 = タイル.slice(i, i + 6);
    let bufs;
    if (_先に) { bufs = await _次の組; _次の組 = (i + 6 < タイル.length) ? _取る組(i + 6) : null; }
    else bufs = await _取る組(i);
    for (let k = 0; k < 組.length && !上限超過; k++) {
      const buf = bufs[k]; if (!buf) continue;
      const tx = 組[k][0], ty = 組[k][1];
      const _縁のみ = _縁だけ.has(tx + '/' + ty);
      // そのタイルの中の建物の通し番号（外まわりの輪ごと・レイヤの並び順）。地理院のタイルの中身が同じなら同じ番号＝図に入れる番号の元（2-8）
      let _地物番 = 0;
      const 緯 = gsiTileYToLat(ty + 0.5, z);
      const タイル幅m = 40075016.686 * Math.cos(緯 * Math.PI / 180) / Math.pow(2, z);
      // 【1つのレイヤから表の複数行が取る・2026-12-01】道路の縁（roadedge）は道路（road）と同じレイヤ。
      //   L は表の行の名前に読み替えた見方（地物は同じ物を使う）＝下の key・layer・上限の数は表の行ごとになる。
      for (const L0 of gsiDecodeVectorTile(buf)) { for (const _名 of (_元から.get(L0.name) || [])) {
        const L = _名 === L0.name ? L0 : Object.assign({}, L0, { name: _名 });
        const 表 = GSI_IMPORT_LAYERS[L.name]; if (!表 || !_対象.has(L.name)) continue;
        // 旗を持つレイヤは false で止める（レイヤが増えても ここに if を足さない）
        if (表.旗 && typeof globalThis !== 'undefined' && globalThis[表.旗] === false) continue;
        const ext = L.extent || 4096;
        const 単位m = タイル幅m / ext;
        // 【幅を測る物差し＝道路の縁の線・2026-11-27】表に 縁の範囲 があれば、その ftCode の線を先に集める
        //   （帯にはしない。gsiMeasureRoadHalfWidths が中心線から縁までの距離を測るのに使う）。
        //   余白（タイルの外）にある縁も入れる＝タイルの縁の近くの中心線も両側を測れる。
        const 縁線 = [];
        const 分離帯 = [];   // 道路の面の辺にだけ使う（gsiRoadFacesInTile の opt.分離帯）
        const 道路の芯 = [];   // このタイルの中心線（タイル内座標）。交差点の角を取るのに使う
        const 帯の候補 = [];   // 道路の面を作るとき、面に入らなかった中心線だけ帯にする
        if (表.縁の範囲 && !(表.縁の旗 && typeof globalThis !== 'undefined' && globalThis[表.縁の旗] === false)) {
          for (const g of L.feats) {
            if (g.gtype !== 2) continue;
            const _c = Number(g.props && g.props.ftCode);
            if (!(_c >= 表.縁の範囲[0] && _c <= 表.縁の範囲[1])) continue;
            for (const 線 of gsiMvtRings(g.geom)) if (線.length >= 2) 縁線.push(線);
          }
          if (表.分離帯の範囲) for (const g of L.feats) {
            if (g.gtype !== 2) continue;
            const _c = Number(g.props && g.props.ftCode);
            if (!(_c >= 表.分離帯の範囲[0] && _c <= 表.分離帯の範囲[1])) continue;
            for (const 線 of gsiMvtRings(g.geom)) if (線.length >= 2) 分離帯.push(線);
          }
        }
        // 【道路の面を縁の線から作る・2026-11-27 ユーザー指摘「貼り合わせているのがバレてないか」】
        //   旗 globalThis.__GSI_ROAD_FACES = false で従来（中心線の帯＋交差点の角）＝陽性対照
        const _面にする = !!(表.縁の範囲 && 縁線.length
          && !(typeof globalThis !== 'undefined' && globalThis.__GSI_ROAD_FACES === false));
        await 譲る();
        for (const f of L.feats) {
          // 【型の門はレイヤの表で決める】面（3）だけでなく線（2）も受ける
          if (f.gtype !== 表.型) continue;
          // 【ftCode の範囲で絞る・2026-11-27】表に ft範囲 があれば、その外の地物は取らない
          //   （道路は中心線 27xx だけ。縁の線 22xx・構成線 24xx を帯にしない）。旗が false なら絞らない。
          if (表.ft範囲 && !(表.ft範囲の旗 && typeof globalThis !== 'undefined' && globalThis[表.ft範囲の旗] === false)) {
            const _c = Number(f.props && f.props.ftCode);
            if (!(_c >= 表.ft範囲[0] && _c <= 表.ft範囲[1])) {
              // 同じレイヤを読む別の行（道路の縁）が取る物は「取り込んでいない」に数えない（2026-12-01）
              if (!_別の行が取る(L0.name, L.name, _c)) 範囲外の種類++;
              continue;
            }
          }
          // 種別名: ft の表があればそれで絞る（無い ftCode は捨てる）。
          //   表が null のレイヤ（道路）は ftCode で絞らず、区分（rdCtg）があれば名前に添える。
          let 種別;
          if (表.ft) { 種別 = 表.ft[f.props && f.props.ftCode]; if (!種別) continue; }
          else {
            const _区 = 表.区分 && 表.区分[f.props && f.props.rdCtg];
            種別 = _区 ? (表.名 + '（' + _区 + '）') : 表.名;
          }
          // 鉄道は属性で名前・幅・橋・トンネルを決める（gsiRailKind）。索道は地面に無いので取らない（2026-12-06）
          //   ★上の if/else の間に挟まない（2026-12-06 に一度挟んで、建物・道路の縁の名前が「undefined」「道路の縁」に化けた）
          let _鉄 = null;
          if (表.鉄道) { _鉄 = gsiRailKind(f.props); if (_鉄.取らない) { 取らなかった鉄道 = (取らなかった鉄道 || 0) + 1; continue; } 種別 = _鉄.種別; }
          // 線のときは太らせて輪にする（面のときは従来どおり）
          if (表.型 === 2) {
            const _rw = f.props && f.props.rnkWidth;
            const _幅m = _鉄 ? _鉄.幅m : ((表.幅の表 && 表.幅の表[_rw] != null) ? 表.幅の表[_rw] : 表.既定幅m);
            const _幅未確定 = !_鉄 && !(表.幅の表 && 表.幅の表[_rw] != null);
            let _n = 0;
            for (const 線 of gsiMvtRings(f.geom)) {
              if (線.length < 2) continue;
              for (const 片 of gsiClipLineToTile(線, ext)) {
                // 間引きは幅の 0.6 倍（描く側が地面の格子で刻み直すので、ここは粗くてよい）
                const 細 = gsiThinLine(片, 単位m, Math.max(GSI_MIN_EDGE_M, _幅m * 0.6));
                if (細.length < 2) continue;
                // 【長さ0の切れ端は落とす・2026-12-01】タイルの枠で切ると、枠にかすっただけの線が長さ0（2点が同じ位置）の切れ端になる。
                //   帯にできず平面図・3次元図のどちらにも描けない（実測: 道路の縁 171本のうち1本）。辺の最短（GSI_MIN_EDGE_M）より短い線は取らない。
                //   旗 globalThis.__GSI_DROP_ZERO_LINES = false で従来（取る）
                if (!(typeof globalThis !== 'undefined' && globalThis.__GSI_DROP_ZERO_LINES === false)) {
                  let _長 = 0; for (let q = 1; q < 細.length; q++) _長 += Math.hypot(細[q].x - 細[q - 1].x, 細[q].y - 細[q - 1].y);
                  if (_長 * 単位m < GSI_MIN_EDGE_M) { 短すぎる線 = (短すぎる線 || 0) + 1; continue; }
                }
                // 【実際の幅を縁の線から測る・2026-11-27】測れなければ幅員区分の幅（従来）。
                //   上限＝区分の上限の半分＋1.5m（隣の道路の縁を拾わない）。端の余白＝上限（交差点で横道の縁まで伸びない）。
                const _上m = ((表.区分の上限m && 表.区分の上限m[_rw] != null) ? 表.区分の上限m[_rw]
                  : (表.区分の上限m && 表.区分の上限m.無) || 12) / 2 + 1.5;
                // 交差点の角を取るのにも使う（gsiRoadCoreEntry＝検査 checks/gsi_road_corner_real.cjs と同じ関数）
                const _芯 = gsiRoadCoreEntry(細, 縁線, 単位m, _幅m, _上m);
                道路の芯.push(_芯);
                const _実 = (_芯.左 != null && _芯.右 != null) ? { 左m: _芯.左 * 単位m, 右m: _芯.右 * 単位m, 標本: _芯.標本 } : null;
                const 芯 = 細.map(pt => ({
                  lat: gsiTileYToLat(ty + pt.y / ext, z),
                  lng: gsiTileXToLng(tx + pt.x / ext, z),
                }));
                let la = 0, lo = 0; for (const q of 芯) { la += q.lat; lo += q.lng; }
                la /= 芯.length; lo /= 芯.length;
                // 【道路の芯（高さの計算用）・2026-12-04 ユーザー指摘「こんなに道路が急こう配なわけない」】
                //   道路の高さ（縦断）は描く側が中心線の網から決める（terrain.js の roadSurfaceBuild）。
                //   帯は縁の線の面に置き換わって消えることがあるので、中心線は塗る・塗らないに関係なく全部ここで控える。
                //   ★範囲の外かを見る前に控える（中心線の真ん中が範囲の外でも、縁の線の面は範囲にかかることがある。実測: 面の頂点の 3 割が
                //     どの中心線からも 40m 以上離れていた）。範囲の外の地面の高さは描く側が「データ無し」として扱う。
                //   橋（27x3・lvOrder 1 以上）とトンネル（27x4）の印も持つ（帯をつなぐと線の種類が分からなくなるので、つなぐ前の線で持つ）。
                //   旗 globalThis.__GSI_ROAD_SKELETON = false で控えない（従来）
                const _ftc = Number(f.props.ftCode), _末 = _ftc % 10;
                // 中心線の種類（橋・トンネル）を控えにも持つ。縁の線から作った面・交差点の角が「中に橋を含むか」を知るのに使う（2026-12-06）
                _芯.橋 = _末 === 3 || Number(f.props.lvOrder) >= 1; _芯.トンネル = _末 === 4;
                // 鉄道も同じく芯線を控える（layer 'railway'。描く側は道路とは別の網＝鉄道の網にする）
                if ((表.縁の範囲 || _鉄) && !(typeof globalThis !== 'undefined' && globalThis.__GSI_ROAD_SKELETON === false)) {
                  const _芯鍵 = L.name + ':芯:' + tx + '/' + ty + ':' + la.toFixed(6) + ',' + lo.toFixed(6) + ':' + _n;
                  if (!鍵.has(_芯鍵)) { 鍵.add(_芯鍵);
                    道路の芯線.push({ layer: L.name, ftCode: f.props.ftCode, 種別: (_鉄 ? '鉄道' : '道路') + 'の芯（高さの計算用）', key: _芯鍵, 塗る: true,
                      芯線: 芯, 幅m: _実 ? (_実.左m + _実.右m) : _幅m, 橋: _鉄 ? _鉄.橋 : (_末 === 3 || Number(f.props.lvOrder) >= 1), トンネル: _鉄 ? _鉄.トンネル : _末 === 4 }); }
                }
                if (la > bounds.north || la < bounds.south || lo < bounds.west || lo > bounds.east) { 範囲外++; continue; }
                const key = L.name + ':' + tx + '/' + ty + ':' + la.toFixed(6) + ',' + lo.toFixed(6) + ':' + (_n++);
                if (鍵.has(key)) continue;
                鍵.add(key);
                if ((層数[L.name] || 0) >= _上限(表)) { 上限超過 = true; break; }
                層数[L.name] = (層数[L.name] || 0) + 1;
                // 【トンネルは地面に塗らない・2026-12-04】トンネル（27x4）の中心線は山の中を通るので、地面に塗ると山の上を越えて見える。
                //   旗 globalThis.__GSI_ROAD_TUNNEL_SKIP = false で従来（塗る）
                if (表.縁の範囲 && _末 === 4 && !(typeof globalThis !== 'undefined' && globalThis.__GSI_ROAD_TUNNEL_SKIP === false)) { トンネル++; continue; }
                // 鉄道のトンネル・地下も地面に塗らない（描く側が芯線から破線をトンネルの高さで描く）
                if (_鉄 && _鉄.トンネル) { 鉄道のトンネル = (鉄道のトンネル || 0) + 1; continue; }
                // ★**輪（ring）を作らない**。中心線と幅だけ。帯は描く側が地面に乗せて作る
                //   幅m＝帯の幅（実測なら左＋右）。区分幅m＝幅員区分の幅（線をつなぐときの「同じ道路か」に使う）。
                //   幅左m・幅右m＝中心線の各点の左右の半幅（実測できたときだけ。描く側の gsiBandRing が受ける）。
                const _帯幅m = _実 ? (_実.左m + _実.右m) : _幅m;
                // 橋の印（高さの計算用の芯線と同じ決め方: 27x3 か lvOrder 1 以上＝高架）。道路の高さを引くときの種類の判断に使う
                const _橋 = _鉄 ? _鉄.橋 : (_末 === 3 || Number(f.props.lvOrder) >= 1);
                const _帯 = { layer: L.name, ftCode: f.props.ftCode, 種別, key, 塗る: !!表.塗る,
                  中心線: 芯, 幅m: _帯幅m, 区分幅m: _幅m, color: 表.色, ...(_橋 ? { 橋: true } : {}), ...(_鉄 && _鉄.駅 ? { 駅: true } : {}),
                  ...(_実 ? { 幅左m: 芯.map(() => _実.左m), 幅右m: 芯.map(() => _実.右m) } : {}),
                  srcAdd: { rnkWidth: _rw, rdCtg: f.props.rdCtg, 幅m: _帯幅m, 区分幅m: _幅m,
                    幅の出所: _実 ? '道路の縁の線から実測' : '幅員区分',
                    幅未確定: _実 ? false : _幅未確定 } };
                // 道路の面を縁の線から作るときは、面に入った中心線の帯は出さない（下でまとめて決める）
                if (_面にする) 帯の候補.push({ it: _帯, ci: 道路の芯.length - 1 }); else items.push(_帯);
              }
              if (上限超過) break;
            }
            if (上限超過) break;
            continue;
          }
          // 【地面に塗る面（水面）の島・2026-11-28 ユーザー指摘「島：どれもNG。ちゃんと島も取り込め」】
          //   1つの地物の輪は「外まわり（面積が正）→その中の島（面積が負）…」の順に来る。島を外まわりに付けて穴として運ぶ。
          //   旗 globalThis.__GSI_WATER_ISLANDS = false で従来（中の島も水面のまま塗る）
          const _水の島も = !(typeof globalThis !== 'undefined' && globalThis.__GSI_WATER_ISLANDS === false);
          let _水の穴ら = null;
          const _輪ら = gsiMvtRings(f.geom);   // 1回だけ作る（下の穴の表は輪そのものを鍵にするため）
          if (表.塗る && 表.枠で切る) {
            _水の穴ら = new Map();
            let 親 = null;
            for (const r of _輪ら) {
              if (r.length < 3) continue;
              if (gsiRingArea(r) >= 0) { 親 = r; _水の穴ら.set(r, []); }
              else if (親 && _水の島も) _水の穴ら.get(親).push(r);
            }
          }
          // 【建物の中庭（穴）・2026-12-08 ユーザー報告「国土地理院にある情報を省略化しないでくれ」】
          //   1つの地物の輪は「外まわり（面積が正）→その中の穴（面積が負）…」の順に来る。建物の穴は捨てていた
          //   （＝中庭を埋めて、中に建つ別の建物を外の建物の中に隠していた）。直前に採った外まわりの建物に穴として付けて運ぶ。
          //   旗 globalThis.__GSI_BLD_HOLES = false で従来（穴を捨てる）
          const _建物の穴も = !(typeof globalThis !== 'undefined' && globalThis.__GSI_BLD_HOLES === false);
          let _建物の外 = null;
          for (const ring of _輪ら) {
            if (ring.length < 3) continue;
            // 【地面に塗る面（水面）・2026-11-27】タイルの枠で切って、形（輪）で運ぶ。重心の規則は使わない（切った片は全部採る）
            if (表.塗る && 表.枠で切る) {
              if (gsiRingArea(ring) < 0) continue;   // 島は外まわりの穴として下で運ぶ
              const _枠で切る = (r0) => { let R0 = r0;
                for (const [軸, v, 向] of [['x', 0, 1], ['x', ext, -1], ['y', 0, 1], ['y', ext, -1]]) R0 = gsiClipRingAxis(R0, 軸, v, 向);
                return R0; };
              const R = _枠で切る(ring);
              if (R.length < 3 || !(gsiRingArea2(R) > 0)) continue;
              const 細w = gsiThinRing(R, 単位m); if (細w.length < 3) continue;
              const ll = 細w.map(pt => ({ lat: gsiTileYToLat(ty + pt.y / ext, z), lng: gsiTileXToLng(tx + pt.x / ext, z) }));
              const _穴w = [];
              for (const h of ((_水の穴ら && _水の穴ら.get(ring)) || [])) {
                const H = _枠で切る(h);
                if (H.length < 3 || !(Math.abs(gsiRingArea2(H)) > 0)) continue;
                const 細h = gsiThinRing(H, 単位m); if (細h.length < 3) continue;
                _穴w.push(細h.map(pt => ({ lat: gsiTileYToLat(ty + pt.y / ext, z), lng: gsiTileXToLng(tx + pt.x / ext, z) })));
              }
              let n = -Infinity, sth = Infinity, w = Infinity, e = -Infinity, la = 0, lo = 0;
              for (const q of ll) { if (q.lat > n) n = q.lat; if (q.lat < sth) sth = q.lat; if (q.lng < w) w = q.lng; if (q.lng > e) e = q.lng; la += q.lat; lo += q.lng; }
              if (sth > bounds.north || n < bounds.south || e < bounds.west || w > bounds.east) { 範囲外++; continue; }
              const key = L.name + ':' + tx + '/' + ty + ':' + (la / ll.length).toFixed(6) + ',' + (lo / ll.length).toFixed(6);
              if (鍵.has(key)) continue;
              鍵.add(key);
              if ((層数[L.name] || 0) >= _上限(表)) { 上限超過 = true; break; }
              層数[L.name] = (層数[L.name] || 0) + 1;
              const _水 = { layer: L.name, ftCode: f.props.ftCode, 種別, key, 塗る: true, 輪: ll, color: 表.色 };
              if (_穴w.length) { _水.穴 = _穴w; if (表.分類 === '水面') 水面の島 += _穴w.length; }
              items.push(_水);
              continue;
            }
            if (gsiRingArea(ring) < 0) {
              if (_建物の外 && _建物の穴も) {
                const 細h = gsiThinRing(ring, 単位m);
                if (細h.length >= 3) {
                  (_建物の外.穴 = _建物の外.穴 || []).push(細h.map(pt => ({ lat: gsiTileYToLat(ty + pt.y / ext, z), lng: gsiTileXToLng(tx + pt.x / ext, z) })));
                  (_建物の外._穴生 = _建物の外._穴生 || []).push(ring.map(q => ({ x: tx * ext + q.x, y: ty * ext + q.y })));
                  建物の穴++;
                  continue;
                }
              }
              穴++; continue;
            }
            _建物の外 = null;
            const _番 = _地物番++;
            const 細 = gsiThinRing(ring, 単位m); if (細.length < 3) continue;
            // 【タイルの余白にはみ出した分は採らない・2026-11-23 ユーザー報告「1つの建物が3つに分かれる」】
            //   ベクトルタイルは隣のタイルの地物を余白（buffer）ぶん含んでいる。実測では
            //   タイル境界の外 80単位（約10m）まで入っていた。そのまま採ると**同じ建物を
            //   2つのタイルから二重に取り込み**、しかも余白の端で切られた断片になるので、
            //   1つの建物が複数の構造物に見える（ユーザー報告の「鍵のような構造物が3つ」）。
            //   重心がそのタイルの内側にあるときだけ採る＝どの建物も「自分のタイル」で1回だけ採られる。
            let sx = 0, sy = 0; for (const q of 細) { sx += q.x; sy += q.y; }
            sx /= 細.length; sy /= 細.length;
            if (sx < 0 || sx >= ext || sy < 0 || sy >= ext) { 余白++; continue; }
            // 余白で切られた形は、辺がタイルの縁にぴったり乗る。知らせに出して気付けるようにする
            // タイルの縁に乗る点があれば「切れている」印（つなぎ直しの対象）
            // 【間引き前の輪で判定する・2026-11-26】間引き（gsiThinRing）は一直線上の点を落とすので、
            //   タイルの縁に乗る点が消えて `cut` が false になることがある。実測で、切られた組の
            //   片方（8点の断片）が false になり、つなぐ対象から外れていた。
            //   旗 globalThis.__GSI_CUT_BY_RAW = false で従来（間引き後で判定）＝陽性対照。
            const _切元 = !(typeof globalThis !== 'undefined' && globalThis.__GSI_CUT_BY_RAW === false) ? ring : 細;
            const _切 = _切元.some(q => q.x <= 0 || q.x >= ext || q.y <= 0 || q.y >= ext);
            if (_縁のみ && !_切) continue;   // 周りのタイルは切れ端だけ
            if (_切) 切れ++;
            const ll = 細.map(pt => ({
              lat: gsiTileYToLat(ty + pt.y / ext, z),
              lng: gsiTileXToLng(tx + pt.x / ext, z),
            }));
            let la = 0, lo = 0; for (const q of ll) { la += q.lat; lo += q.lng; }
            la /= ll.length; lo /= ll.length;
            if (la > bounds.north || la < bounds.south || lo < bounds.west || lo > bounds.east) { 範囲外++; continue; }
            const key = L.name + ':' + la.toFixed(6) + ',' + lo.toFixed(6);
            if (鍵.has(key)) continue;
            鍵.add(key);
            if ((層数[L.name] || 0) >= _上限(表)) { 上限超過 = true; break; }
            層数[L.name] = (層数[L.name] || 0) + 1;
            // 色は表から運ぶ（ここに `if (レイヤ名 === …)` を書かない＝SPEC §1）。
            //   旗 globalThis.__GSI_BLD_ONE_COLOR = false で渡さない＝App が通し番号で振る（従来・陽性対照）
            const _色 = !(typeof globalThis !== 'undefined' && globalThis.__GSI_BLD_ONE_COLOR === false)
              ? 表.色 : undefined;
            items.push({ layer: L.name, ftCode: f.props.ftCode, 種別, ring: ll, key, cut: _切,
              ...(_色 ? { color: _色 } : {}),
              // 【タイル切れをつなぐための生の座標・2026-11-26】間引き**前**の整数の通し座標。
               //   間引き後だと共有点が減って突き合わせが外れる（実測 5点→4点）。
               //   由来タイルも持つ（同じタイル内の隣接を融合しないため）。つなぎ終わったら捨てる。
              _生: ring.map(q => ({ x: tx * ext + q.x, y: ty * ext + q.y })),
              _z: z, _ext: ext, _単位m: 単位m, _tx: tx, _ty: ty, _順ら: [[key, z, tx, ty, _番]] });
            _建物の外 = items[items.length - 1];
          }
          if (上限超過) break;
        }
        // 【交差点の角（隅切り）・2026-11-27 ユーザー報告「十字路の面取りというか角の部分が違う」】
        //   中心線の帯を交差させただけでは角が直角になる。交差点ごとに、道路縁の線から角の形を取って塗る
        //   （gsiRoadNodes → gsiRoadCornerFill＝角を取るだけの面取り）。自分のタイルの中の交差点だけ（隣のタイルと二重にしない）。
        //   旗 globalThis.__GSI_ROAD_CORNER_FILL = false で従来（角を取らない）＝陽性対照。
        // 道路の面（縁の線で囲まれた領域）。面に入った中心線の帯と、面の中の交差点の角は出さない
        let _面ら = [], _島ら = [];
        if (_面にする && !上限超過) {
          await 譲る();   // 道路の面は1タイルで最大 0.11 秒（実測）。その前に譲る
          const F = gsiRoadFacesInTile(道路の芯, 縁線, ext, 単位m, { 分離帯 });
          for (const f of F.面) {
            const ll = f.輪.map(pt => ({ lat: gsiTileYToLat(ty + pt.y / ext, z), lng: gsiTileXToLng(tx + pt.x / ext, z) }));
            let n = -Infinity, s = Infinity, w = Infinity, e = -Infinity, la = 0, lo = 0;
            for (const q of ll) { if (q.lat > n) n = q.lat; if (q.lat < s) s = q.lat; if (q.lng < w) w = q.lng; if (q.lng > e) e = q.lng; la += q.lat; lo += q.lng; }
            if (s > bounds.north || n < bounds.south || e < bounds.west || w > bounds.east) continue;
            const key = L.name + ':面:' + (la / ll.length).toFixed(6) + ',' + (lo / ll.length).toFixed(6);
            if (鍵.has(key)) continue;
            鍵.add(key);
            const _穴 = (f.穴 || []).map(Q => Q.map(pt => ({ lat: gsiTileYToLat(ty + pt.y / ext, z), lng: gsiTileXToLng(tx + pt.x / ext, z) })));
            const _項 = { layer: L.name, ftCode: null, 種別: (表.名 || L.name) + '（縁の線から作った面）', key,
              塗る: !!表.塗る, 輪: ll, color: 表.色, srcAdd: { 道路の面: true, 中心線: f.線.length }, ..._gsi線の種(道路の芯, f.線, f.元 || f.輪) };
            if (_穴.length) { _項.穴 = _穴; 道路の島 += _穴.length; }
            items.push(_項);
            道路の面++;
          }
          _面ら = F.面; _島ら = F.島輪 || [];
          for (const c of 帯の候補) { if (F.覆う線.has(c.ci)) { 面に置き換えた線++; continue; } items.push(c.it); }
        } else for (const c of 帯の候補) items.push(c.it);
        const _内 = (P, q) => { let c = false;
          for (let i = 0, j = P.length - 1; i < P.length; j = i++) { const a = P[i], b = P[j];
            if ((a.y > q.y) !== (b.y > q.y) && q.x < (b.x - a.x) * (q.y - a.y) / (b.y - a.y) + a.x) c = !c; } return c; };
        const _面の中 = (q) => _面ら.some(f => _内(f.元, q) && !(f.元穴 || []).some(Q => _内(Q, q)));
        if (表.縁の範囲 && 縁線.length && 道路の芯.length >= 2 && !上限超過
            && !(typeof globalThis !== 'undefined' && globalThis.__GSI_ROAD_CORNER_FILL === false)) {
          for (const { 節, 輪 } of gsiRoadCornersInTile(道路の芯, 縁線, ext, 単位m)) {
            if (_面の中(節)) continue;   // 交差点が道路の面に入っている＝縁の線どおりに塗れている
            if (_島ら.some(Q => _内(Q, 節))) continue;   // 島の中の節（環状交差点の真ん中など）は角を作らない
            const ll = 輪.map(pt => ({ lat: gsiTileYToLat(ty + pt.y / ext, z), lng: gsiTileXToLng(tx + pt.x / ext, z) }));
            const cla = gsiTileYToLat(ty + 節.y / ext, z), clo = gsiTileXToLng(tx + 節.x / ext, z);
            if (cla > bounds.north || cla < bounds.south || clo < bounds.west || clo > bounds.east) continue;
            const key = L.name + ':角:' + cla.toFixed(6) + ',' + clo.toFixed(6);
            if (鍵.has(key)) continue;
            鍵.add(key);
            items.push({ layer: L.name, ftCode: null, 種別: (表.名 || L.name) + '（交差点の角）', key,
              塗る: !!表.塗る, 輪: ll, color: 表.色, srcAdd: { 交差点の角: true }, ..._gsi線の種(道路の芯, 節.線) });
            交差点の角++;
          }
        }
        if (上限超過) break;
        await 譲る();
      }
        if (上限超過) break;
      }
      await 譲る();
    }
    if (o.onProgress) o.onProgress(Math.min(i + 6, タイル.length), タイル.length, items.length);
  }
  }   // ズームごと
  // 【タイルの境目でつなぐ】切れた断片どうしを1つの輪に戻す（2026-11-24）
  // ★既定OFF（2026-11-24）: つなぎ方がまだ正しくない。実測で25点の建物が消えた（向きの扱いの誤り）。
  //   globalThis.__GSI_STITCH = true で試せる。直してから既定ONにする。
  // 【中心線を端点でつなぐ・2026-11-24】1本の道路が複数の地物に分かれて配信されるのを1本に戻す
  await 譲る(true);
  const _繋 = !(typeof globalThis !== 'undefined' && globalThis.__GSI_JOIN_LINES === false)
    ? gsiJoinLines(items) : { items, つないだ: 0 };
  // ★items を空にしてから自分を push しない（つながなかったとき _繋.items === items なので全部消える。
  //   2026-11-24 に実際に踏んだ＝陽性対照で建物まで0件になった）
  // 【既定ON・2026-11-26】整数の通し座標で突き合わせ、fail-closed の検査を付けて作り直した。
  //   globalThis.__GSI_STITCH = false で従来（つながない＝切れたまま2つの箱）＝陽性対照。
  const _縫 = (typeof globalThis !== 'undefined' && globalThis.__GSI_STITCH === false)
    ? { items: _繋.items, つないだ: 0, 試した: 0, 理由: {} } : gsiStitchCut(_繋.items);
  // 生の座標は取り込みの中だけで使う（App へ渡すと重いし、形の正は ring 1つにする）
  for (const it of _縫.items) {
    if (it && it._生) { delete it._生; delete it._z; delete it._ext; delete it._単位m; delete it._tx; delete it._ty; delete it._枠で切った; delete it._穴生; }
  }
  return { items: _縫.items, 穴, 範囲外, 余白, 切れ, つないだ: _縫.つないだ,
    縫いの試行: _縫.試した || 0, 縫いの理由: _縫.理由 || {}, 枠で切った: _縫.枠で切った || 0, 含まれて捨てた: _縫.含まれて捨てた || 0, 埋めた穴: _縫.埋めた穴 || 0,
    建物の穴, つないでできた穴: _縫.つないでできた穴 || 0, 捨てた穴: _縫.捨てた穴 || 0,
    層数, 線をつないだ: _繋.つないだ, タイル数: タイル総数, 上限超過, 譲った回数: 譲る.回数, 範囲外の種類, 交差点の角, 道路の面, 面に置き換えた線, 道路の島, 水面の島, 短すぎる線,
    道路の芯線, トンネル, 鉄道のトンネル, 取らなかった鉄道 };
}

// 図面の回転を含めて地理院写真を地面と同じ座標へ写す。未取得部分は透明。
async function gsiGroundPhoto(size, signal) {
  const corners = [[0,0],[TW,0],[0,TH],[TW,TH]].map(([x,y]) => gridToGeo(x,y));
  let z = 18, x0, x1, y0, y1;
  for (; z >= 2; z--) {
    const xs = corners.map(p => Math.floor(gsiLngToTileX(p.lng,z)));
    const ys = corners.map(p => Math.floor(gsiLatToTileY(p.lat,z)));
    x0 = Math.min(...xs); x1 = Math.max(...xs);
    y0 = Math.min(...ys); y1 = Math.max(...ys);
    if ((x1-x0+1)*(y1-y0+1) <= 96) break;
  }
  if (z < 2) throw Error('範囲外');
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d');
  const point = (x,y) => {
    const p = geoToGrid(gsiTileYToLat(y,z), gsiTileXToLng(x,z));
    return [p.x*size/TW, p.y*size/TH];
  };
  const jobs = [];
  for (let y=y0;y<=y1;y++) for (let x=x0;x<=x1;x++)
    jobs.push({url:gsiTileUrl('seamlessphoto',z,x,y), a:point(x,y), b:point(x+1,y), c:point(x,y+1)});
  const count = jobs.length;
  let loaded = 0;
  async function worker() {
    while (jobs.length && !signal.aborted) {
      const {url,a,b,c} = jobs.pop();
      try {
        const res = await fetch(gsiResolveUrl(url),{signal});
        if (!res.ok) continue;
        const image = await createImageBitmap(await res.blob());
        try {
          ctx.setTransform(b[0]-a[0],b[1]-a[1],c[0]-a[0],c[1]-a[1],a[0],a[1]);
          ctx.drawImage(image,0,0,1.001,1.001);
          loaded++;
        } finally { image.close(); }
      } catch (_) { /* 写真がない場所では元の配色を使う */ }
    }
  }
  await Promise.all(Array.from({length:6},worker));
  if (signal.aborted || !loaded) return null;
  return {pixels:new Uint8Array(ctx.getImageData(0,0,size,size).data.buffer),size,partial:loaded<count};
}
