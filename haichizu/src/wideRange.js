// wideRange.js — 広い範囲を選んだときの作り（docs/WIDE_RANGE_SPEC.md が正）・2026-12-13
//
// 範囲（ユーザーが国土地理院の窓で指定した範囲）が広いときだけ、範囲の中身を最初に全部取り込まず、
// いま見ている所のタイルだけを図に入れる。ここは葉（ほかのファイルを呼ばない）。座標の変換・取り寄せは呼ぶ側が渡す。
//   狭い範囲は今のまま（このファイルの物は1つも通らない）。
//   旗 window.__WIDE_RANGE = false で広い範囲の作りを使わない（従来＝範囲の中を全部取り込む）。

// 広い範囲とみなす面積（km²）。今の作りで快適に扱える上限（4km 四方で建物 約2万件・取り込み 約10秒）より少し下。
//   window.__WIDE_RANGE_KM2 で変えられる（検査・比べるため）
const WIDE_RANGE_KM2_既定 = 16;
function wideRangeKm2() {
  const v = (typeof window !== 'undefined') ? Number(window.__WIDE_RANGE_KM2) : NaN;
  return Number.isFinite(v) && v > 0 ? v : WIDE_RANGE_KM2_既定;
}
function wideRangeOn() { return !(typeof window !== 'undefined' && window.__WIDE_RANGE === false); }

// 範囲の面積（km²）。範囲は [{lat,lng}]。範囲の真ん中の緯度で平らに広げて測る（範囲が数百 km までなら十分）
function wideRangeAreaKm2(poly) {
  if (!Array.isArray(poly) || poly.length < 3) return 0;
  let la = 0; for (const p of poly) la += p.lat; la /= poly.length;
  const kx = 111.32 * Math.cos(la * Math.PI / 180), ky = 110.574;
  let a = 0;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    a += (poly[j].lng * kx) * (poly[i].lat * ky) - (poly[i].lng * kx) * (poly[j].lat * ky);
  }
  return Math.abs(a) / 2;
}
// 広い範囲か（範囲を決めたとき・図を読み込んだときに1回決める）
function wideRangeIsWide(poly) { return wideRangeOn() && wideRangeAreaKm2(poly) > wideRangeKm2(); }

// ── タイル（Webメルカトル）── gsiTiles.js と同じ式（葉なので写して持つ）
function _wrLngToX(lng, z) { return (lng + 180) / 360 * Math.pow(2, z); }
function _wrLatToY(lat, z) { const r = lat * Math.PI / 180; return (1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2 * Math.pow(2, z); }
function _wrXToLng(x, z) { return x / Math.pow(2, z) * 360 - 180; }
function _wrYToLat(y, z) { const n = Math.PI - 2 * Math.PI * y / Math.pow(2, z); return 180 / Math.PI * Math.atan(Math.sinh(n)); }
function wideRangeTileBounds(z, x, y) { return { west: _wrXToLng(x, z), east: _wrXToLng(x + 1, z), north: _wrYToLat(y, z), south: _wrYToLat(y + 1, z) }; }

// 点が多角形の中か（偶奇）
function _wrInside(P, x, y) { let c = false; for (let i = 0, j = P.length - 1; i < P.length; j = i++) { const a = P[i], b = P[j];
  if ((a.y > y) !== (b.y > y) && x < (b.x - a.x) * (y - a.y) / (b.y - a.y) + a.x) c = !c; } return c; }
// 線分どうしが交わるか
function _wrSegX(a, b, c, d) { const o = (p, q, r) => (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
  const d1 = o(c, d, a), d2 = o(c, d, b), d3 = o(a, b, c), d4 = o(a, b, d);
  return ((d1 > 0) !== (d2 > 0)) && ((d3 > 0) !== (d4 > 0)); }
// 2つの多角形（凸でなくてよい）が重なるか: どちらかの頂点が相手の中にある・辺が交わる
function wideRangePolysOverlap(A, B) {
  if (!A || !B || A.length < 3 || B.length < 3) return false;
  for (const p of A) if (_wrInside(B, p.x, p.y)) return true;
  for (const p of B) if (_wrInside(A, p.x, p.y)) return true;
  for (let i = 0; i < A.length; i++) { const a = A[i], b = A[(i + 1) % A.length];
    for (let j = 0; j < B.length; j++) if (_wrSegX(a, b, B[j], B[(j + 1) % B.length])) return true; }
  return false;
}

// 範囲にかかるタイル（z）の一覧。toGrid(lat,lng)→{x,y} で各タイルの4隅を図の座標にした「形」も持たせる。
//   範囲の形（図の座標）areaGrid と重なるタイルだけ。返す: [{ z, x, y, 鍵, bounds, 形:[4点], 中心:{x,y}, 幅 }]
function wideRangeTilesOf(polyLatLng, z, toGrid, areaGrid) {
  if (!Array.isArray(polyLatLng) || polyLatLng.length < 3 || typeof toGrid !== 'function') return [];
  const lats = polyLatLng.map(p => p.lat), lngs = polyLatLng.map(p => p.lng);
  const x0 = Math.floor(_wrLngToX(Math.min(...lngs), z)), x1 = Math.floor(_wrLngToX(Math.max(...lngs), z));
  const y0 = Math.floor(_wrLatToY(Math.max(...lats), z)), y1 = Math.floor(_wrLatToY(Math.min(...lats), z));
  const out = [];
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
    const b = wideRangeTileBounds(z, x, y);
    const 形 = [toGrid(b.north, b.west), toGrid(b.north, b.east), toGrid(b.south, b.east), toGrid(b.south, b.west)].map(g => ({ x: g.x, y: g.y }));
    if (areaGrid && areaGrid.length >= 3 && !wideRangePolysOverlap(形, areaGrid)) continue;
    let cx = 0, cy = 0; for (const p of 形) { cx += p.x; cy += p.y; } cx /= 4; cy /= 4;
    const 幅 = Math.max(Math.hypot(形[1].x - 形[0].x, 形[1].y - 形[0].y), Math.hypot(形[3].x - 形[0].x, 形[3].y - 形[0].y));
    out.push({ z, x, y, 鍵: z + '/' + x + '/' + y, bounds: b, 形, 中心: { x: cx, y: cy }, 幅 });
  }
  return out;
}

// 3次元図に写っている地面（高さ 0 の面）の形（図の座標の4点）。P(x,y,z)→{x,y}（平行投影・アフィン）と画面の四角（図の座標系の画面）
//   画面の4隅を地面の高さ 0 へ戻す。真横から見ている（地面が線に潰れる）ときは null
function wideRangeViewGround(P, sx0, sy0, sx1, sy1) {
  if (typeof P !== 'function') return null;
  const o = P(0, 0, 0), ex = P(1, 0, 0), ey = P(0, 1, 0);
  const a = ex.x - o.x, b = ey.x - o.x, c = ex.y - o.y, d = ey.y - o.y;
  const det = a * d - b * c;
  if (!(Math.abs(det) > 1e-12)) return null;
  const 戻す = (sx, sy) => { const u = sx - o.x, v = sy - o.y; return { x: (d * u - b * v) / det, y: (-c * u + a * v) / det }; };
  return [戻す(sx0, sy0), 戻す(sx1, sy0), 戻す(sx1, sy1), 戻す(sx0, sy1)];
}

// 図に入れるタイルを選ぶ。tiles（wideRangeTilesOf の戻り）・見えている地面の形 view（図の座標）・
//   図の座標 1 が画面で何画素か pxPerGrid・opt.最小画素（タイルの幅が画面でこれ以上なら細かく出す）・opt.上限（タイルの数）。
//   見えている地面に重なり、画面で十分大きく写るタイルを、見えている真ん中に近い順に上限まで。返す: 鍵の Set と、理由の数
function wideRangePickTiles(tiles, view, pxPerGrid, opt) {
  const o = opt || {};
  const 最小 = Number.isFinite(o.最小画素) ? o.最小画素 : 160;
  const 上限 = Number.isFinite(o.上限) ? o.上限 : 24;
  const 選 = new Set(); const 数 = { 範囲の中: tiles.length, 見えている: 0, 小さい: 0, 上限で外した: 0 };
  if (!view || !(pxPerGrid > 0)) return { 鍵: 選, 順: [], 数 };
  let vx = 0, vy = 0; for (const p of view) { vx += p.x; vy += p.y; } vx /= view.length; vy /= view.length;
  const 候補 = [];
  for (const t of tiles) {
    if (!wideRangePolysOverlap(t.形, view)) continue;
    数.見えている++;
    if (t.幅 * pxPerGrid < 最小) { 数.小さい++; continue; }
    候補.push({ t, d: Math.hypot(t.中心.x - vx, t.中心.y - vy) });
  }
  候補.sort((p, q) => p.d - q.d);
  const 順 = [];
  候補.forEach((e, i) => { if (i < 上限) { 選.add(e.t.鍵); 順.push(e.t.鍵); } else 数.上限で外した++; });
  return { 鍵: 選, 順, 数 };
}

if (typeof window !== 'undefined') window.__wideRangeForCheck = { wideRangeAreaKm2, wideRangeIsWide, wideRangeTilesOf, wideRangeViewGround, wideRangePickTiles, wideRangeKm2 };
