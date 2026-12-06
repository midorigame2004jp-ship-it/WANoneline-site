// ══════════════════════════════════════════════════════════════════════════
// cabPlaneOrder.js — 3次元図で「平面」を建屋の面の並び（奥→手前）の正しい位置に差し込む・2026-12-04
// ══════════════════════════════════════════════════════════════════════════
// 【なぜ作ったか・2026-12-04 ユーザー報告】「オフセット平面の枠線が、作った図形より手前に表示されてる」。
//   作業平面（オフセット平面）・原点の平面・スケッチの輪郭は、建屋の面を描いた後に**別の層を上に重ねて**
//   描いていた。上の層は奥行きを知らないので、建屋の後ろを通る線まで建屋の手前に出ていた。
//
// 【やり方＝建屋の面は1枚も切らず、平面のほうを切って差し込む】
//   建屋の面は「重心の奥行き」で奥から手前へ並べて重ねている（この並びは変えない）。
//   平面を、画面で重なる面ごとに「前か後ろか」で決め、その間の位置に差し込む：
//     - 平面より奥にある面（平面をまたがない）… 平面の前に描く（平面が上から覆う）
//     - 平面より手前にある面・平面の上に乗った面 … 平面の後に描く（平面の線を隠す）
//     - 平面をまたぐ面（平面を突き抜ける高い建屋の壁）… その面の広がる平らな面で**平面を2つに切る**。
//       面の手前側に来た片は面の後、奥側に来た片は面の前に描く。平行投影なので、
//       ある平らな面の手前側にある物は、画面で重なる所では必ずその面より手前にある（光線は平らな面を1回しか通らない）。
//   切る相手は「平面をまたぐ面のうち、画面で平面に重なる面」だけ。平面から離れた建屋は見もしない。
//   ＝手間は平面のまわりの面の数で決まり、建屋の描き方は平面が無いときと1つも変わらない。
//
// 【差し込む位置】片ごとに「前に描く面」の最後と「後に描く面」の最初の間。もとの並び（重心の奥行き）が
//   その面どうしで食い違っている（前に描くべき面が後ろにある）ときは、食い違いが一番少ない位置にする
//   （もとの並びの誤りを平面のために直すことはしない）。
//
// 【線は元の辺だけ】切ってできた辺（切り口）は元の形に無い線なので、edges[i]=false で返す。
//   描く側は edges が true の辺だけに線を引く（平面の枠線は元の四角の辺だけ）。
//
// 【葉モジュール】ここから他のファイルを呼ばない。投影は呼ぶ側が proj3 で渡す。
//   座標は全部グリッド空間（x, y, z ともグリッド）。奥行きは proj3 の depth（大きいほど奥）。
//
// 【検査】checks/cab_plane_order.cjs（この関数を単体で）／checks/fusion_browser_live.cjs（画面で）
// ══════════════════════════════════════════════════════════════════════════

const CPO_EPS = 1e-3;      // グリッドの 1/1000（0.1mm）。これより平らな面に近い頂点は「その面の上」
const CPO_PAD = 1.5;       // 画面の箱の重なりの余裕（線の太さ・なめらかな縁のぶん）。画面の座標（CAB）で
const CPO_MAX_PIECES = (typeof globalThis !== 'undefined' && Number.isFinite(globalThis.__CPO_MAX_PIECES)) ? globalThis.__CPO_MAX_PIECES : 96; // 平面1枚を切る片の上限（これを超えたら切らずに重心の奥行きで決める）

// 多角形の向き（Newell の方法）と重心。潰れていれば null
function _cpoPlaneOf(vs) {
  if (!vs || vs.length < 3) return null;
  let nx = 0, ny = 0, nz = 0, cx = 0, cy = 0, cz = 0;
  for (let i = 0; i < vs.length; i++) {
    const a = vs[i], b = vs[(i + 1) % vs.length];
    nx += (a.y - b.y) * (a.z + b.z);
    ny += (a.z - b.z) * (a.x + b.x);
    nz += (a.x - b.x) * (a.y + b.y);
    cx += a.x; cy += a.y; cz += a.z;
  }
  const L = Math.sqrt(nx * nx + ny * ny + nz * nz);
  if (!(L > 1e-9)) return null;
  return { n: { x: nx / L, y: ny / L, z: nz / L }, o: { x: cx / vs.length, y: cy / vs.length, z: cz / vs.length } };
}
// 平らな面の「奥の側」を正にする向き（+1/-1）。真横から見ていて決まらなければ 0
function _cpoFarSign(pl, proj3) {
  const a = proj3(pl.o.x, pl.o.y, pl.o.z), b = proj3(pl.o.x + pl.n.x, pl.o.y + pl.n.y, pl.o.z + pl.n.z);
  const dd = (a && b) ? (b.depth - a.depth) : 0;
  return dd > 1e-9 ? 1 : (dd < -1e-9 ? -1 : 0);
}
function _cpoBoxOf(pr) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const q of pr) { if (!q) continue; if (q.x < x0) x0 = q.x; if (q.x > x1) x1 = q.x; if (q.y < y0) y0 = q.y; if (q.y > y1) y1 = q.y; }
  return { x0, y0, x1, y1 };
}
function _cpoOverlap(a, b) {
  return a.x0 <= b.x1 + CPO_PAD && b.x0 <= a.x1 + CPO_PAD && a.y0 <= b.y1 + CPO_PAD && b.y0 <= a.y1 + CPO_PAD;
}
// 画面の多角形どうしが本当に重なるか（中身が重なる）。辺が触れているだけは重ならない。
//   ★外接の四角だけで「重なる」とすると、重ならない面まで前後の決まりに入り、もとの並びと食い違う
//   （実測: 突き抜ける建屋の手前の片が、左の壁と「重なる」とされて前の壁より先に描かれた）
function _cpoInside(pr, x, y) {
  let 中 = false;
  for (let i = 0, j = pr.length - 1; i < pr.length; j = i++) {
    const a = pr[i], b = pr[j];
    if (((a.y > y) !== (b.y > y)) && (x < (b.x - a.x) * (y - a.y) / ((b.y - a.y) || 1e-12) + a.x)) 中 = !中;
  }
  return 中;
}
// 凸か（回り方の向きが全部そろっているか）
function _cpoConvex(P) {
  let 符 = 0;
  for (let i = 0; i < P.length; i++) {
    const a = P[i], b = P[(i + 1) % P.length], c = P[(i + 2) % P.length];
    const z = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
    if (Math.abs(z) < 1e-9) continue;
    const s = z > 0 ? 1 : -1;
    if (!符) 符 = s; else if (s !== 符) return false;
  }
  return true;
}
// 凸どうし：どちらかの辺の向きに分ける軸があれば重ならない（触れているだけも重ならない）。配列を作らない
function _cpoConvexOverlap(A, B) {
  const E = 1e-7;
  for (let k = 0; k < 2; k++) {
    const P = k ? B : A;
    for (let i = 0; i < P.length; i++) {
      const a = P[i], b = P[(i + 1) % P.length];
      const nx = a.y - b.y, ny = b.x - a.x;
      if (Math.abs(nx) + Math.abs(ny) < 1e-12) continue;
      let a0 = Infinity, a1 = -Infinity, b0 = Infinity, b1 = -Infinity;
      for (const q of A) { const t = q.x * nx + q.y * ny; if (t < a0) a0 = t; if (t > a1) a1 = t; }
      for (const q of B) { const t = q.x * nx + q.y * ny; if (t < b0) b0 = t; if (t > b1) b1 = t; }
      const 幅 = E * (Math.abs(nx) + Math.abs(ny));
      if (a1 <= b0 + 幅 || b1 <= a0 + 幅) return false;
    }
  }
  return true;
}
function _cpoPolysOverlap(A, B, boxA, boxB, 凸A, 凸B) {
  if (boxA && boxB && !_cpoOverlap(boxA, boxB)) return false;
  if (凸A && 凸B) return _cpoConvexOverlap(A, B);
  const E = 1e-7;
  // 辺どうしが中ほどで交わる
  for (let i = 0; i < A.length; i++) {
    const p = A[i], p2 = A[(i + 1) % A.length];
    const rx = p2.x - p.x, ry = p2.y - p.y;
    for (let j = 0; j < B.length; j++) {
      const q = B[j], q2 = B[(j + 1) % B.length];
      const sx = q2.x - q.x, sy = q2.y - q.y;
      const den = rx * sy - ry * sx;
      if (Math.abs(den) < 1e-12) continue;
      const t = ((q.x - p.x) * sy - (q.y - p.y) * sx) / den, u = ((q.x - p.x) * ry - (q.y - p.y) * rx) / den;
      if (t > E && t < 1 - E && u > E && u < 1 - E) return true;
    }
  }
  // 片方が片方の中にある（頂点ではなく、辺の中点と重心で見る＝触れているだけの頂点を拾わない）
  const 中の点 = (P) => { const out = []; let cx = 0, cy = 0;
    for (let i = 0; i < P.length; i++) { const a = P[i], b = P[(i + 1) % P.length]; out.push({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }); cx += a.x; cy += a.y; }
    out.push({ x: cx / P.length, y: cy / P.length }); return out; };
  // 中点は相手の辺の上に乗ることがある（辺が重なって触れているだけ）。少し内側へ寄せた点で見る
  const 内へ = (P, q) => { const c = P[P.length - 1]; return { x: q.x + (c.x - q.x) * 1e-3, y: q.y + (c.y - q.y) * 1e-3 }; };
  const a点 = 中の点(A), b点 = 中の点(B);
  for (const q of a点) { const r = 内へ(a点, q); if (_cpoInside(B, r.x, r.y)) return true; }
  for (const q of b点) { const r = 内へ(b点, q); if (_cpoInside(A, r.x, r.y)) return true; }
  return false;
}

// 多角形を「sd >= 0 の側」で切り取る（Sutherland-Hodgman）。辺の印も一緒に運ぶ。
//   ed[i] は「頂点 i から次の頂点への辺が元の辺か」。切り口の辺は false
function _cpoClip(vs, ed, sd, sgn) {
  const out = [], oed = [];
  const n = vs.length;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const a = vs[i], b = vs[j];
    const da = sgn * sd[i], db = sgn * sd[j];
    const ain = da >= -CPO_EPS, bin = db >= -CPO_EPS;
    if (ain) { out.push(a); oed.push(ed[i]); }
    if (ain !== bin) {
      const t = da / (da - db);
      const I = { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, z: a.z + (b.z - a.z) * t };
      if (ain) { out.push(I); oed.push(false); }      // 出て行く：ここから先は切り口に沿う
      else { out.push(I); oed.push(ed[i]); }          // 入って来る：ここから b までは元の辺の一部
    }
  }
  // 重なった頂点をまとめる（i→j が長さ0なので、i から j の次への辺は j の印を使う）
  let i = 0;
  while (out.length >= 2 && i < out.length) {
    const j = (i + 1) % out.length;
    const p = out[i], q = out[j];
    if (j !== i && Math.abs(p.x - q.x) < 1e-7 && Math.abs(p.y - q.y) < 1e-7 && Math.abs(p.z - q.z) < 1e-7) {
      oed[i] = oed[j];
      out.splice(j, 1); oed.splice(j, 1);
      if (j < i) i--;
    } else i++;
  }
  return out.length >= 3 ? { vs: out, ed: oed } : null;
}

// items: [{ vs:[{x,y,z}], depth, projected?:[{x,y}] }] を奥→手前に並べたもの（呼ぶ側の並べ替え済み・この並びは変えない）。
// planes: [{ vs:[{x,y,z}], … }]（平面の四角・輪郭。どれも平らな多角形）。
// proj3(x,y,z) → { x, y, depth }。
// 返す: { 列: [項目…], 片の数, 見た面 }。項目は
//   { 種:'面', 元: item, 層 }（建屋の面。切らない・並びも元のまま）
//   { 種:'平面', 元: plane, 層, vs, projected, depth, area2, edges }（平面の片。vs はグリッド空間の3Dの形）
// 層＝その項目より前に差し込んだ平面の片の数（円柱の側面を1枚にまとめるとき、平面の片をまたいでまとめないために使う）
//   opts（任意・WebGL から呼ぶとき）… 面が画面の形（projected）や vs を持たないとき、呼ぶ側が求め方を渡す：
//     opts.vsOf(e)   … 面のグリッド空間の頂点（e.vs が無いとき。重なりそうな面だけ求める）
//     opts.inBox(e, x0, x1, y0, y1) … 面の画面の箱がこの箱に掛かるか（e.projected が無いときの速い判定。入れ物を作らずに答える）
function cabOrderWithPlanes(items, planes, proj3, opts) {
  const _vsOf = (opts && typeof opts.vsOf === 'function') ? opts.vsOf : null;
  const _inBox = (opts && typeof opts.inBox === 'function') ? opts.inBox : null;
  // 並び（面と、差し込んだ平面の片）。平面を1枚ずつ差し込む（先に差し込んだ片は、次の平面から見ると面と同じ）。
  //   面は呼ぶ側の物をそのまま並べる（全部の面に入れ物を作らない＝建屋が多いときの手間を平面のまわりだけにする）
  let 列 = [];
  for (const it of (items || [])) if (it && ((it.vs && it.vs.length >= 3) || (_vsOf && !it.vs))) 列.push(it);
  let 片の数 = 0, 見た面 = 0;
  // 面ごとの画面の形・箱・凸・平らな面は、平面に重なりそうな面だけ求めて控える（並びの番号で持つ・平面1枚の間だけ）
  let 控え = [];
  const 詳しく = (i) => {
    const e = 列[i];
    if (e.種 === '平面') return e;
    let c = 控え[i];
    if (!c) { const vs = e.vs || _vsOf(e); const 形 = e.projected || vs.map(v => proj3(v.x, v.y, v.z));
      c = { 形, 箱: _cpoBoxOf(形), 凸: _cpoConvex(形), vs, depth: e.depth, 面の平: undefined }; 控え[i] = c; }
    return c;
  };
  const 片の形 = (vs, ed) => {
    const projected = vs.map(v => proj3(v.x, v.y, v.z));
    let depth = 0, area2 = 0;
    for (let i = 0; i < projected.length; i++) {
      const a = projected[i], b = projected[(i + 1) % projected.length];
      depth += a.depth; area2 += a.x * b.y - b.x * a.y;
    }
    return { projected, 形: projected, depth: depth / projected.length, area2, edges: ed, 箱: _cpoBoxOf(projected), 凸: _cpoConvex(projected) };
  };
  const 重なる = (c, q) => _cpoPolysOverlap(c.形, q.形, c.箱, q.箱, c.凸, q.凸);
  (planes || []).forEach((p) => {
    if (!p || !p.vs || p.vs.length < 3) return;
    const 全体 = 片の形(p.vs, p.vs.map(() => true));
    const pl = _cpoPlaneOf(p.vs);
    const 向き = pl ? _cpoFarSign(pl, proj3) : 0;
    const 片を作る = (vs, ed, 前, 後) => Object.assign(片の形(vs, ed), { vs, ed, 前, 後 });
    let 片ら = [片を作る(p.vs, p.vs.map(() => true), [], [])];
    const B = 全体.箱, bx0 = B.x0 - CPO_PAD, bx1 = B.x1 + CPO_PAD, by0 = B.y0 - CPO_PAD, by1 = B.y1 + CPO_PAD;
    控え = new Array(列.length);
    // 平面をまたがない面は、どの片にとっても同じ決まり（奥＝先に描く・手前＝後に描く）なので、片ごとに持たず共通の一覧にする。
    //   片が持つのは「またぐ面」から決まった前後だけ（片を切るたびに長い一覧を写さない）
    const 前共通 = [], 後共通 = [];
    if (向き) {
      for (let i = 0; i < 列.length; i++) {
        const e = 列[i];
        // 箱だけの速い判定（入れ物を作らない）
        if (e.種 !== '平面') {
          const pr = e.projected; if (pr) { let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
            for (const q of pr) { if (q.x < x0) x0 = q.x; if (q.x > x1) x1 = q.x; if (q.y < y0) y0 = q.y; if (q.y > y1) y1 = q.y; }
            if (x1 < bx0 || x0 > bx1 || y1 < by0 || y0 > by1) continue; }
          else if (_inBox && !_inBox(e, bx0, bx1, by0, by1)) continue;
        }
        const c = 詳しく(i);
        if (!重なる(c, 全体)) continue;
        見た面++;
        // 平面から見た面の側：奥（平面の前に描く）・手前／平面の上（後に描く）・またぐ
        let mn = Infinity, mx = -Infinity;
        for (const v of c.vs) { const s = 向き * (pl.n.x * (v.x - pl.o.x) + pl.n.y * (v.y - pl.o.y) + pl.n.z * (v.z - pl.o.z));
          if (s < mn) mn = s; if (s > mx) mx = s; }
        const 側 = (mx <= CPO_EPS && mn >= -CPO_EPS) ? '後' : (mn >= -CPO_EPS ? '前' : (mx <= CPO_EPS ? '後' : 'またぐ'));
        if (側 !== 'またぐ') { (側 === '前' ? 前共通 : 後共通).push(i); continue; }   // 片と重なるかは差し込む位置を決めるときに見る
        // またぐ面：その面の平らな面で片を切る（面の手前側の片＝面を先に描く、奥側の片＝面を後に描く）
        if (c.面の平 === undefined) { const fp = _cpoPlaneOf(c.vs); c.面の平 = fp ? Object.assign(fp, { 向き: _cpoFarSign(fp, proj3) }) : null; }
        const fp = c.面の平;
        const 次 = [];
        for (const q of 片ら) {
          if (!重なる(c, q)) { 次.push(q); continue; }
          // 片の前後が決まらない面（潰れた面・真横から見た面）は重心の奥行きで：片が奥なら面は片の後
          if (!fp || !fp.向き) { (q.depth > c.depth ? q.後 : q.前).push(i); 次.push(q); continue; }
          let a = Infinity, b = -Infinity;
          for (const v of q.vs) { const s2 = fp.向き * (fp.n.x * (v.x - fp.o.x) + fp.n.y * (v.y - fp.o.y) + fp.n.z * (v.z - fp.o.z));
            if (s2 < a) a = s2; if (s2 > b) b = s2; }
          if (a >= -CPO_EPS) { q.後.push(i); 次.push(q); continue; }        // 片は面の奥側＝片を先に描き、面を後に描く
          if (b <= CPO_EPS) { q.前.push(i); 次.push(q); continue; }         // 片は面の手前側＝面を先に描き、片を後に描く
          if (片ら.length + 次.length >= CPO_MAX_PIECES) { (q.depth > c.depth ? q.後 : q.前).push(i); 次.push(q); continue; }
          const sd = q.vs.map(v => fp.向き * (fp.n.x * (v.x - fp.o.x) + fp.n.y * (v.y - fp.o.y) + fp.n.z * (v.z - fp.o.z)));
          const A = _cpoClip(q.vs, q.ed, sd, 1), Bp = _cpoClip(q.vs, q.ed, sd, -1);
          // A＝面の奥側の片（面を後に描く）、Bp＝面の手前側の片（面を先に描く）
          if (A) 次.push(片を作る(A.vs, A.ed, q.前.slice(), q.後.concat([i])));
          if (Bp) 次.push(片を作る(Bp.vs, Bp.ed, q.前.concat([i]), q.後.slice()));
        }
        片ら = 次;
      }
    }
    // 片ごとに差し込む位置を決める（前に描く面の最後の次）。真横から見ている平面は重心の奥行きで混ぜる。
    //   重なるかはここで見る（切った後の片は小さくなるので、平面全体に重なった面でも片とは重ならないことがある）。
    //   前に描く面は後ろから、後に描く面は前から見て、最初に重なった所で打ち切る（全部は調べない）
    const 差す = [];
    for (const q of 片ら) {
      const 重 = (i) => 重なる(詳しく(i), q);
      const 最後の = (L) => { for (let k = L.length - 1; k >= 0; k--) if (重(L[k])) return L[k]; return -1; };
      const 最初の = (L) => { for (let k = 0; k < L.length; k++) if (重(L[k])) return L[k]; return 列.length; };
      let 位置;
      if (!向き) { 位置 = 列.findIndex(e => e.depth < q.depth); if (位置 < 0) 位置 = 列.length; }
      else {
        const lo = Math.max(最後の(前共通), 最後の(q.前)), hi = Math.min(最初の(後共通), 最初の(q.後));
        if (lo < hi) 位置 = lo + 1;
        else {
          // もとの並びが食い違っている：前に描く面が後ろへ・後に描く面が前へ外れる数が一番少ない位置
          const 前 = 前共通.filter(重).concat(q.前.filter(重)), 後 = 後共通.filter(重).concat(q.後.filter(重));
          const 位置ら = new Set([hi, lo + 1]); 前.forEach(i => 位置ら.add(i + 1)); 後.forEach(i => 位置ら.add(i));
          let 最 = Infinity;
          for (const c2 of 位置ら) { if (c2 < hi || c2 > lo + 1) continue;
            const 外れ = 前.filter(i => i >= c2).length + 後.filter(i => i < c2).length;
            if (外れ < 最) { 最 = 外れ; 位置 = c2; } }
        }
      }
      差す.push({ 位置, 項: { 種: '平面', 元: p, vs: q.vs, depth: q.depth, 箱: q.箱, 形: q.形, 凸: q.凸,
        projected: q.projected, area2: q.area2, edges: q.ed, 面の平: undefined } });
    }
    片の数 += 差す.length;
    // 位置の順に1回で差し込む（同じ位置の片どうしは同じ平らな面の上なので順は問わない）
    差す.sort((A, Bx) => A.位置 - Bx.位置);
    if (差す.length) {
      const 新 = []; let k = 0;
      for (let i = 0; i <= 列.length; i++) {
        while (k < 差す.length && 差す[k].位置 === i) 新.push(差す[k++].項);
        if (i < 列.length) 新.push(列[i]);
      }
      列 = 新;
    }
  });
  let 層 = 0;
  const 出 = 列.map(e => {
    if (e.種 === '平面') { 層++; return { 種: '平面', 元: e.元, 層, vs: e.vs, projected: e.projected, depth: e.depth, area2: e.area2, edges: e.edges }; }
    return { 種: '面', 元: e, 層 };
  });
  return { 列: 出, 片の数, 見た面 };
}
