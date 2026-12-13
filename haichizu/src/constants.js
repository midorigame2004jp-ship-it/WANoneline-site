// ===== 定数定義 =====
const MAJOR = 36, MINOR = MAJOR / 5;
// 【図面の升目の数は選んだ範囲の縦横比に合わせる・2026-11-28 ユーザー要望】
//   「3次元図には今は固定で横長長方形となっているが、範囲選択したものが四角の場合はそれを描写範囲とし、
//    四角でなければそれが入るような四角を描写エリアの四角としてくれ」
//   範囲（localStorage の field_polygon）の外接する四角の縦横比で、長い辺を 160 升にする（升の数は従来の長い辺と同じ）。
//   範囲が無ければ従来どおり 160×112。縮尺（1升の実寸）は cesiumUtils.js の fieldFrameFromPolygon が
//   外接する四角がぴったり収まるように決める。旗 window.__FIELD_AREA_FIT = false で従来（160×112 固定・90%に収める）。
// 【以前に決めた範囲は従来の図面のまま・2026-11-28】図面の大きさと縮尺が変わると、その範囲で作って保存した図（座標は升目）が
//   地図とずれる。範囲に合わせるのは、この版以降に決めた範囲（commitFieldPolygon が field_fit=1 を残す）だけにする。
//   述語はここ1つ（升の数 fieldCellsFromPolygon と縮尺 fieldFrameFromPolygon が同じものを読む）。
function fieldAreaFitEnabled() {
  if (typeof window !== 'undefined' && window.__FIELD_AREA_FIT === false) return false;
  try { return typeof localStorage !== 'undefined' && localStorage.getItem('field_fit') === '1'; } catch (e) { return false; }
}
// 【図面の向き＝範囲を決めたときの地図の向き・2026-11-28 ユーザー指摘】
//   「（回した範囲に合わせて図面を回すか）言っている意味が分からない。逆に回さなかったら図形を置き去りにするつもりか？」
//   国土地理院の窓を回して範囲を決めたら、その向き（画面の上＝図面の上）で図面を作る。
//   localStorage の field_rot＝範囲を決めたときの地図の回転（度・時計回り。地図が時計回りに θ 回っていれば、
//   図面の右は地面の東から反時計回りに θ）。範囲が無い・記録が無ければ 0（北が上＝従来）。
//   旗 window.__FIELD_ROTATE = false で 0（従来＝図面は北が上のまま・範囲が入る北向きの四角）＝陽性対照。
function fieldRotationDeg() {
  if (typeof window !== 'undefined' && window.__FIELD_ROTATE === false) return 0;
  try { const v = Number(typeof localStorage !== 'undefined' ? localStorage.getItem('field_rot') : 0); return Number.isFinite(v) ? v : 0; } catch (e) { return 0; }
}
// 範囲の広がりを図面の向きで測る（升の数 fieldCellsFromPolygon と縮尺・原点 fieldFrameFromPolygon が同じこれを読む＝外接する四角の測り方は1つ）。
//   戻り: { W, H（図面の横・縦のメートル）, centerLat, centerLng（外接する四角の中心）, mPerDegLng } ／ 測れなければ null
function fieldExtent(poly, rotDeg) {
  if (!Array.isArray(poly) || poly.length < 3) return null;
  const lats = poly.map(p => p.lat), lngs = poly.map(p => p.lng);
  if (!lats.every(Number.isFinite) || !lngs.every(Number.isFinite)) return null;
  const lat0 = (Math.min(...lats) + Math.max(...lats)) / 2, lng0 = (Math.min(...lngs) + Math.max(...lngs)) / 2;
  const mPerDegLng = 111320 * Math.cos(lat0 * Math.PI / 180);
  if (!rotDeg) return { W: (Math.max(...lngs) - Math.min(...lngs)) * mPerDegLng, H: (Math.max(...lats) - Math.min(...lats)) * 111320, centerLat: lat0, centerLng: lng0, mPerDegLng };
  const t = rotDeg * Math.PI / 180, c = Math.cos(t), s = Math.sin(t);
  // 地面（東 E・北 N）→ 図面の向き（右 u・上 v）: u = E cos + N sin ／ v = −E sin + N cos
  let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
  for (const p of poly) { const E = (p.lng - lng0) * mPerDegLng, N = (p.lat - lat0) * 111320;
    const u = E * c + N * s, v = -E * s + N * c; if (u < u0) u0 = u; if (u > u1) u1 = u; if (v < v0) v0 = v; if (v > v1) v1 = v; }
  const uc = (u0 + u1) / 2, vc = (v0 + v1) / 2, Ec = uc * c - vc * s, Nc = uc * s + vc * c;
  return { W: u1 - u0, H: v1 - v0, centerLat: lat0 + Nc / 111320, centerLng: lng0 + Ec / mPerDegLng, mPerDegLng };
}
// ══ 広い範囲（docs/WIDE_RANGE_SPEC.md）の判定・2026-12-13 ══（wideRange.js から移した＝升の数を決めるここで先に要る）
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
// 【絶対距離・2026-12-13 ユーザー指示「どんな広くても家一軒を見に行って編集するからそれだと困る。絶対距離は維持しろ」】
//   狭い範囲は今のまま（長い辺を 160 升）。広い範囲は1升の実寸を、広い範囲のしきい値ちょうどの範囲（16km² ＝ 4km 四方）と同じにし、
//   範囲が広いほど升の数を増やす（30km 四方で約1,200升）。升を使う所（吸い付き・作れる形の最小の大きさなど）が全部、範囲に依らない実寸になる。
//   以前に決めた範囲は従来のまま（保存した図がずれない）。この版以降に決めた範囲だけ（commitFieldPolygon が field_abs=1 を残す）。
//   旗 window.__FIELD_ABS = false で従来（広い範囲も 160 升）＝陽性対照
function fieldAbsEnabled() {
  if (typeof window !== 'undefined' && window.__FIELD_ABS === false) return false;
  try { return typeof localStorage !== 'undefined' && localStorage.getItem('field_abs') === '1'; } catch (e) { return false; }
}
// 広い範囲の1升（MAJOR）の実寸（m）＝しきい値ちょうどの正方形の範囲の1升
function fieldAbsCellM() { return Math.sqrt(wideRangeKm2()) * 1000 / 160; }
function fieldCellsFromPolygon(poly) {
  const 既定 = { MC: 160, MR: 112 };
  if (!fieldAreaFitEnabled()) return 既定;
  const ex = fieldExtent(poly, fieldRotationDeg());
  if (!ex) return 既定;
  const W = ex.W, H = ex.H;
  if (!(W > 0 && H > 0)) return 既定;
  if (fieldAbsEnabled() && wideRangeIsWide(poly)) {
    const c = fieldAbsCellM();
    return { MC: Math.max(8, Math.ceil(W / c)), MR: Math.max(8, Math.ceil(H / c)), 絶対: true };
  }
  const 長 = 160, 短の下限 = 8;
  if (W >= H) return { MC: 長, MR: Math.max(短の下限, Math.min(長, Math.round(長 * H / W))) };
  return { MC: Math.max(短の下限, Math.min(長, Math.round(長 * W / H))), MR: 長 };
}
const _FIELD_CELLS = (() => {
  try { const s = (typeof localStorage !== 'undefined') ? localStorage.getItem('field_polygon') : null; return fieldCellsFromPolygon(s ? JSON.parse(s) : null); }
  catch (e) { return { MC: 160, MR: 112 }; }
})();
const MC = _FIELD_CELLS.MC, MR = _FIELD_CELLS.MR, TW = MC * MAJOR, TH = MR * MAJOR, MAX_Z = 8 * MAJOR;
// 升の数が増えた図（絶対距離の広い範囲）でも全体を見渡せるよう、倍率の下限をその分だけ下げる（160 升以下なら 1＝従来）
const ZOOM_SCALE = Math.min(1, (160 * MAJOR) / Math.max(TW, TH));
// 図面の升目の線の間隔（グリッドpx）。画面に入る範囲の線が 400 本を超えるときだけ、2倍ずつ間引く（160 升以下なら MAJOR＝従来）
function gridLineStep(span) { const n = (span || 0) / MAJOR; return n <= 400 ? MAJOR : MAJOR * Math.pow(2, Math.ceil(Math.log2(n / 400))); }
const VIEW_PAD = 600; // 平面図・断面図・側面図の回転用余白（px）
const CAB_W = 900, CAB_H = 700;
const DEF_AZ = -0.21, DEF_EL = 0.26;
const ELEV_W = TW, MIN_Z = -4 * MAJOR;
// 【断面図・側面図・矢視図の縦の広さは中の一番高い物に合わせて伸びる・2026-12-06】
//   ユーザー報告「（作った箱が）断面図とかにはなさそう」。縦の広さが MAX_Z（28.8m）で決まっていて、それより上は図の外で切れていた。
//   地面の位置 GL_Y と図の高さ ELEV_H／SIDE_H は、App が _setViewTopZ（図の上・グリッドpx）で伸ばす。
//   const にしないのは、控えて使い回している処理（useCallback 等）も呼ばれた時点の値を読めるようにするため（描くたびの値にすると古い値が残る）。
let ELEV_H = MAX_Z - MIN_Z + 60;
let GL_Y = 30 + MAX_Z; // 断面図上の地面Y座標
const SIDE_W = TH; let SIDE_H = ELEV_H; // 側面図: 横=Y軸, 縦=Z軸
function _setViewTopZ(zTop) {
  const z = Math.max(MAX_Z, +zTop || 0);
  ELEV_H = z - MIN_Z + 60; GL_Y = 30 + z; SIDE_H = ELEV_H;
}
const initNodes = [
  { id: "g1", kind: "symbol", label: "G1", shape: "gen", color: "#B45309", dPos: { x: 45, y: 30 } },
  { id: "g2", kind: "symbol", label: "G2", shape: "gen", color: "#B45309", dPos: { x: 160, y: 30 } },
  { id: "cb1", kind: "symbol", label: "52-1", shape: "cb_g", color: "#16A34A", dPos: { x: 50, y: 145 } },
  { id: "cb2", kind: "symbol", label: "52-2", shape: "cb_r", color: "#DC2626", dPos: { x: 155, y: 145 } },
  { id: "cb3", kind: "symbol", label: "52-3", shape: "cb_g", color: "#16A34A", dPos: { x: 40, y: 280 } },
  { id: "cb4", kind: "symbol", label: "52-4", shape: "cb_r", color: "#DC2626", dPos: { x: 120, y: 280 } },
  { id: "cb5", kind: "symbol", label: "52-5", shape: "cb_g", color: "#16A34A", dPos: { x: 200, y: 280 } },
  { id: "g3", kind: "symbol", label: "G3", shape: "gen", color: "#B45309", dPos: { x: 200, y: 345 } },
  { id: "y1", kind: "free", dPos: { x: 95, y: 65 } },
  { id: "b1l", kind: "free", dPos: { x: 25, y: 100 } },
  { id: "b1r", kind: "free", dPos: { x: 210, y: 100 } },
  { id: "b2l", kind: "free", dPos: { x: 25, y: 240 } },
  { id: "b2r", kind: "free", dPos: { x: 220, y: 240 } },
  { id: "t1", kind: "on_seg", segId: "bus1", t: 0.18, dPos: { x: 58, y: 100 } },
  { id: "t2", kind: "on_seg", segId: "bus1", t: 0.72, dPos: { x: 158, y: 100 } },
  { id: "t3", kind: "on_seg", segId: "bus2", t: 0.10, dPos: { x: 44, y: 240 } },
  { id: "t4", kind: "on_seg", segId: "bus2", t: 0.50, dPos: { x: 122, y: 240 } },
  { id: "t5", kind: "on_seg", segId: "bus2", t: 0.90, dPos: { x: 200, y: 240 } },
];
const initSegs = [
  { id: "s1", from: "g1", to: "y1" }, { id: "s2", from: "g2", to: "y1" }, { id: "s3", from: "y1", to: "t1" },
  { id: "bus1", from: "b1l", to: "b1r", isBus: true },
  { id: "s4", from: "t1", to: "cb1" }, { id: "s5", from: "t2", to: "cb2" },
  { id: "s6", from: "cb1", to: "t3" }, { id: "s7", from: "cb2", to: "t4" },
  { id: "bus2", from: "b2l", to: "b2r", isBus: true },
  { id: "s8", from: "t3", to: "cb3" }, { id: "s9", from: "t4", to: "cb4" },
  { id: "s10", from: "t5", to: "cb5" }, { id: "s11", from: "cb5", to: "g3" },
];
// 全ブロック統一: points[{x,y}] = 平面図座標, zBottom/zTop = 高さ範囲
// ══ 動作確認用の既定データ・2026-09-06（ユーザー要望）══
// 「毎回めんどいからデフォルトでこれしておいて → 床に1つ・壁に1つ・扉に1つ機器を置く」
// 建屋Aの1階に、壁1枚・扉1つ・機器3つ（床置き／壁付け／扉付け）を最初から入れておく。
// 【なぜ初期データに書くか】保存済みのレイアウトを読み込んだときは丸ごと差し替わるので、
// **これは「何も保存されていないときだけ」出る**。ユーザーの作ったデータを壊さない。
// 【単位】x,y = グリッドpx（1グリッド=0.1m）。壁の厚み・機器の寸法・高さ = メートル
const INIT_BLD_A_FLOOR = {
  id: 'floorA1', name: '', levelZ: 0, heightM: 3, slabThicknessM: 0.15,
  outline: null, openings: [],
  // 建屋Aの中を東西に横切る壁（20m〜50m の位置＝長さ30m）
  partitions: [
    { id: 'partA1', name: '', kind: 'wall',
      a: { x: 200, y: 260 }, b: { x: 500, y: 260 },
      thicknessM: 0.15, heightM: null, baseM: 0, color: null },
  ],
  // その壁の中央あたりに扉を1つ
  doors: [
    { id: 'doorA1', name: '扉', partitionId: 'partA1', uM: 15,
      widthM: 0.9, heightM: 2.0, thicknessM: null, faceSide: 1,
      hingeSide: 'left', isOpen: false },
  ],
  // 機器3つ。名前で区別できるようにしておく（動作確認でどれを触ったか言えるように）
  icons: [
    // ① 床置き（壁の手前・床の上に立つ箱）
    { id: 'iconFloorA', name: '床の機器', iconType: 'generic', color: '#38BDF8',
      partitionId: null, gx: 300, gy: 320, rotDeg: 0,
      tM: 0, wM: 0.8, dM: 0.6, hM: 1.8 },
    // ② 壁付け（壁の面に貼る板）
    { id: 'iconWallA', name: '壁の機器', iconType: 'generic', color: '#FBBF24',
      partitionId: 'partA1', side: 1, sM: 8, tM: 1.2, wM: 0.3, hM: 0.3 },
    // ③ 扉付け（扉の面に貼る板）
    { id: 'iconDoorA', name: '扉の機器', iconType: 'generic', color: '#FBBF24',
      doorId: 'doorA1', side: 1, sM: 0.45, tM: 1.2, wM: 0.3, hM: 0.3 },
  ],
};
const INIT_BUILDINGS = [
  { id: "bld1", label: "建屋A", color: "#6B7A8D", floors: [INIT_BLD_A_FLOOR], blocks: [
    { points: [{x:144,y:144},{x:576,y:144},{x:576,y:432},{x:144,y:432}], zBottom: 0, zTop: 15 }
  ]},
  { id: "bld2", label: "建屋B", color: "#7B8A9D", blocks: [
    { points: [{x:720,y:144},{x:1080,y:144},{x:1080,y:432},{x:720,y:432}], zBottom: 0, zTop: 10 }
  ]},
  { id: "bld3", label: "制御室", color: "#8896A8", blocks: [
    { points: [{x:1296,y:864},{x:1584,y:864},{x:1584,y:1080},{x:1296,y:1080}], zBottom: 0, zTop: 8 }
  ]},
];
