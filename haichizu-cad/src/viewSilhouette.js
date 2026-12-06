// viewSilhouette.js — 2D の図面（平面図・断面図・側面図・矢視図・水平断面）の建屋を、3次元図と同じ立体から作る・2026-12-05
// ════════════════════════════════════════════════════════════════
// 【なぜ】2026-12-04 ユーザー裁定「3次元図と断面図や側面図・平面図・矢視図は常に矛盾があってはならない。
//   どれかの図面で作ったときにほかの図面にも合うように生成しろ」。
//   2D の図面は建屋の記録（底面の輪郭 points と下端・上端 zBottom/zTop）の四角で描いていた。
//   ところが建屋には「置く（_place）・倒す・並べる・回す・掃引・上面の傾き・押し引きで変えた形」があり、
//   3次元図の立体（blockSolidsOf・押し引き）は記録の四角と一致しないことが多い
//   （例: オフセット平面の上に描いて押し出した建屋は、記録は 0〜3m・立体は 5〜8m）。
//   ＝2D の図面も3次元図と同じ立体（面の集まり）から作れば、どの図面でも食い違わない。
//
// 【何を作るか】
//   - vsSilhouette(立体ら, 写し方) … その向きから見た外形（塗りの path と輪郭の線分）。
//       塗り: 面ごとに写した多角形を同じ回り方にそろえて1本の path に並べる（fill-rule nonzero で重なりが1回の塗りになる）。
//       線: 隣り合う2面の「こちら向きか」が違う辺（＝見た目の外形の線）と、相手の無い辺だけ。同じ向きの面どうしの辺（屋根の平らな所を
//           三角形に割った線・壁の継ぎ目）は引かない（今の図面が「ブロックの外周だけ」を引くのと同じ見え方）。
//   - vsSliceZ(立体ら, 高さm) … その高さで切った形（水平断面）。面ごとの切り口の線分をつないで輪にする。
//   - vsBox3(立体ら) … 3D の外接箱（x, y はグリッド・z はメートル）。
//   - vsIsPlainPrism(立体ら, 記録) … 立体が記録の四角（底面×下端〜上端）どおりか。どおりなら図面は今まで通り記録から描く
//       （取り込んだ建物が数千件あっても重くしない・見た目も1つも変えない）。
//
// 【線は外周だけ・2026-12-06 ユーザー裁定「3次元図で建物を作るにした時と同じ表示にしろ」】普通の建屋は図面で「塗り＋外周線」だけを描く。
//   立体から作る外形も同じにする＝外形の線のうち、**片側だけが建屋の内側**になる部分だけを残す（隠れた側の折れ目・内側の線は引かない）。
//   旗 window.__VIEW_SOLID_OUTLINE_ONLY = false で従来（外形の線を全部引く＝奥の折れ目も出る）。
//   ボディ（立体エディタの CSG）はこれを使わない（manifold の project() で正しい輪郭を作る・App.jsx の _renderCsgBodies2D）。
// 【座標】立体の頂点は x, y がグリッド・z がメートル（blockToSolid と同じ）。写し方（proj）は (x, y, zM) → [u, v] を返す関数。
// 【葉モジュール】ここから他のファイルを呼ばない。
// ════════════════════════════════════════════════════════════════

const VS_KEY = (v) => v.x.toFixed(3) + ',' + v.y.toFixed(3) + ',' + (v.z || 0).toFixed(4);

// 3D の外接箱
function vsBox3(solids) {
  let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
  for (const s of (solids || [])) for (const f of ((s && s.faces) || [])) for (const v of (f.vertices || [])) {
    const z = v.z || 0;
    if (v.x < x0) x0 = v.x; if (v.x > x1) x1 = v.x; if (v.y < y0) y0 = v.y; if (v.y > y1) y1 = v.y;
    if (z < z0) z0 = z; if (z > z1) z1 = z;
  }
  return (x0 <= x1) ? { x0, y0, z0, x1, y1, z1 } : null;
}

// 立体が記録の四角どおりか（底面の外接箱・下端・上端が同じで、面が水平か鉛直だけ・立体が1つ）
//   tolXY: グリッド、tolZ: メートル
function vsIsPlainPrism(solids, blk, tolXY, tolZ) {
  if (!blk || !Array.isArray(solids) || solids.length !== 1) return false;
  const tx = tolXY == null ? 0.5 : tolXY, tz = tolZ == null ? 0.01 : tolZ;
  const b = vsBox3(solids); if (!b) return false;
  const pts = (blk.points || []).filter(p => p && p.x != null && p.y != null);
  if (pts.length < 3) return false;
  let px0 = Infinity, py0 = Infinity, px1 = -Infinity, py1 = -Infinity;
  for (const p of pts) { if (p.x < px0) px0 = p.x; if (p.x > px1) px1 = p.x; if (p.y < py0) py0 = p.y; if (p.y > py1) py1 = p.y; }
  if (Math.abs(b.x0 - px0) > tx || Math.abs(b.x1 - px1) > tx || Math.abs(b.y0 - py0) > tx || Math.abs(b.y1 - py1) > tx) return false;
  if (Math.abs(b.z0 - (blk.zBottom || 0)) > tz || Math.abs(b.z1 - (blk.zTop || 0)) > tz) return false;
  for (const f of (solids[0].faces || [])) {
    const V = f.vertices || []; if (V.length < 3) continue;
    // 面の向き（Newell）。水平（z だけ）か鉛直（z が 0）でなければ四角どおりではない
    let nx = 0, ny = 0, nz = 0;
    for (let i = 0; i < V.length; i++) { const a = V[i], c = V[(i + 1) % V.length];
      nx += (a.y - c.y) * ((a.z || 0) + (c.z || 0)); ny += ((a.z || 0) - (c.z || 0)) * (a.x + c.x); nz += (a.x - c.x) * (a.y + c.y); }
    const L = Math.hypot(nx, ny, nz); if (!(L > 1e-12)) continue;
    const az = Math.abs(nz / L);
    if (az > 1e-4 && az < 1 - 1e-4) return false;
  }
  return true;
}

// その向きから見た外形。proj(x, y, zM) → [u, v]
//   戻り: { d: 塗りの path, edges: [[u1,v1,u2,v2]], box: {x0,y0,x1,y1} } ／ 面が無ければ null
function vsSilhouette(solids, proj) {
  const 辺 = new Map();   // 辺の鍵 → { a, b, 符号ら: [] }
  let d = '';
  let bx0 = Infinity, by0 = Infinity, bx1 = -Infinity, by1 = -Infinity;
  // まず全部の面の写した面積の大きさを見て、「横向き（線に潰れた）」とみなす小ささを決める
  let 最大 = 0;
  const 写した = [];
  for (const s of (solids || [])) for (const f of ((s && s.faces) || [])) {
    const V = f.vertices || []; if (V.length < 3) continue;
    const P = V.map(v => proj(v.x, v.y, v.z || 0));
    let A = 0; for (let i = 0; i < P.length; i++) { const a = P[i], c = P[(i + 1) % P.length]; A += a[0] * c[1] - c[0] * a[1]; }
    写した.push({ V, P, A }); if (Math.abs(A) > 最大) 最大 = Math.abs(A);
  }
  if (!写した.length) return null;
  const 小 = 最大 * 1e-7 + 1e-9;
  for (const q of 写した) {
    const sg = q.A > 小 ? 1 : (q.A < -小 ? -1 : 0);
    if (sg) {
      const P = sg > 0 ? q.P : q.P.slice().reverse();
      d += 'M' + P.map(p => (+p[0].toFixed(2)) + ',' + (+p[1].toFixed(2))).join('L') + 'Z';
    }
    for (const p of q.P) { if (p[0] < bx0) bx0 = p[0]; if (p[0] > bx1) bx1 = p[0]; if (p[1] < by0) by0 = p[1]; if (p[1] > by1) by1 = p[1]; }
    const n = q.V.length;
    for (let i = 0; i < n; i++) {
      const a = q.V[i], b = q.V[(i + 1) % n];
      const ka = VS_KEY(a), kb = VS_KEY(b); if (ka === kb) continue;
      const k = ka < kb ? ka + '|' + kb : kb + '|' + ka;
      let e = 辺.get(k); if (!e) { e = { pa: q.P[i], pb: q.P[(i + 1) % n], 符号ら: [] }; 辺.set(k, e); }
      e.符号ら.push(sg);
    }
  }
  const edges = [], 写した辺 = new Set();
  for (const e of 辺.values()) {
    const L = Math.hypot(e.pb[0] - e.pa[0], e.pb[1] - e.pa[1]); if (!(L > 1e-6)) continue;
    // 写すと重なる辺（箱の上の辺と下の辺など）は1本だけ
    const ka = e.pa[0].toFixed(2) + ',' + e.pa[1].toFixed(2), kb = e.pb[0].toFixed(2) + ',' + e.pb[1].toFixed(2);
    const kk = ka < kb ? ka + '|' + kb : kb + '|' + ka;
    const S = e.符号ら;
    // 相手の無い辺・こちら向きの違う面どうしの辺（＝外形の線）だけ
    let 引く = S.length < 2;
    if (!引く) { const s0 = S[0]; for (let i = 1; i < S.length; i++) if (S[i] !== s0) { 引く = true; break; } }
    if (引く && !写した辺.has(kk)) { 写した辺.add(kk); edges.push([e.pa[0], e.pa[1], e.pb[0], e.pb[1]]); }
  }
  const 外周 = (typeof window !== 'undefined' && window.__VIEW_SOLID_OUTLINE_ONLY === false) ? edges
    : vsOuterOnly(edges, 写した.filter(q => Math.abs(q.A) > 小).map(q => q.P), { x0: bx0, y0: by0, x1: bx1, y1: by1 });
  return { d, edges: 外周, box: { x0: bx0, y0: by0, x1: bx1, y1: by1 } };
}

// 外形の線から外周だけを残す（片側だけが塗りの内側になる部分）。
//   線は互いの交点・他の線の端で切り、切れ端ごとに中点の両脇（少しだけ外へ）が塗りの内か外かを見る。
//   塗りの内か＝写した面（つぶれていない多角形）のどれかの中か。戻り: [[u1,v1,u2,v2]]
function vsOuterOnly(edges, polys, box) {
  if (!edges.length || !polys.length) return edges;
  const 大 = Math.hypot((box.x1 - box.x0) || 1, (box.y1 - box.y0) || 1);
  const eps = Math.max(1e-3, 大 * 1e-4);
  const 箱ら = polys.map(P => { let a = Infinity, b = Infinity, c = -Infinity, e = -Infinity;
    for (const p of P) { if (p[0] < a) a = p[0]; if (p[0] > c) c = p[0]; if (p[1] < b) b = p[1]; if (p[1] > e) e = p[1]; } return [a, b, c, e]; });
  const 中か = (x, y) => {
    for (let k = 0; k < polys.length; k++) {
      const bb = 箱ら[k]; if (x < bb[0] || x > bb[2] || y < bb[1] || y > bb[3]) continue;
      const P = polys[k]; let 内 = false;
      for (let i = 0, j = P.length - 1; i < P.length; j = i++) {
        const xi = P[i][0], yi = P[i][1], xj = P[j][0], yj = P[j][1];
        if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) 内 = !内;
      }
      if (内) return true;
    }
    return false;
  };
  const 出 = [], 済 = new Set();
  for (let i = 0; i < edges.length; i++) {
    const [ax, ay, bx, by] = edges[i];
    const dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy; if (!(L2 > 1e-12)) continue;
    const ts = [0, 1];
    for (let j = 0; j < edges.length; j++) {
      if (j === i) continue;
      const [cx, cy, ex, ey] = edges[j];
      const fx = ex - cx, fy = ey - cy, den = dx * fy - dy * fx;
      if (Math.abs(den) > 1e-12) {
        const t = ((cx - ax) * fy - (cy - ay) * fx) / den, u = ((cx - ax) * dy - (cy - ay) * dx) / den;
        if (t > 1e-9 && t < 1 - 1e-9 && u > -1e-9 && u < 1 + 1e-9) ts.push(t);
      } else {
        // 平行：同じ直線に乗る相手の端で切る
        for (const [px, py] of [[cx, cy], [ex, ey]]) {
          const cr = (px - ax) * dy - (py - ay) * dx; if (Math.abs(cr) > eps * Math.sqrt(L2)) continue;
          const t = ((px - ax) * dx + (py - ay) * dy) / L2; if (t > 1e-9 && t < 1 - 1e-9) ts.push(t);
        }
      }
    }
    ts.sort((p, q) => p - q);
    const L = Math.sqrt(L2), nx = -dy / L, ny = dx / L;
    for (let k = 0; k + 1 < ts.length; k++) {
      const t0 = ts[k], t1 = ts[k + 1]; if (t1 - t0 < 1e-9) continue;
      const mx = ax + dx * (t0 + t1) / 2, my = ay + dy * (t0 + t1) / 2;
      if (中か(mx + nx * eps, my + ny * eps) === 中か(mx - nx * eps, my - ny * eps)) continue;
      const x1 = ax + dx * t0, y1 = ay + dy * t0, x2 = ax + dx * t1, y2 = ay + dy * t1;
      const k1 = x1.toFixed(2) + ',' + y1.toFixed(2), k2 = x2.toFixed(2) + ',' + y2.toFixed(2);
      const kk = k1 < k2 ? k1 + '|' + k2 : k2 + '|' + k1; if (済.has(kk)) continue; 済.add(kk);
      出.push([x1, y1, x2, y2]);
    }
  }
  return 出;
}

// その高さ（メートル）で切った形（水平断面）。戻り: { d: 塗りの path（輪にできた分）, edges: [[x1,y1,x2,y2]], box } ／ 切り口が無ければ null
function vsSliceZ(solids, zM) {
  const segs = [];
  const eps = 1e-9;
  for (const s of (solids || [])) for (const f of ((s && s.faces) || [])) {
    const V = f.vertices || []; if (V.length < 3) continue;
    const pts = [];
    for (let i = 0; i < V.length; i++) {
      const a = V[i], b = V[(i + 1) % V.length];
      const za = (a.z || 0) - zM, zb = (b.z || 0) - zM;
      if ((za < -eps && zb > eps) || (za > eps && zb < -eps)) {
        const t = za / (za - zb);
        pts.push([a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t]);
      } else if (Math.abs(za) <= eps && Math.abs(zb) > eps) pts.push([a.x, a.y]);
    }
    // 平らな面が切る高さにちょうど乗っている（水平な面）は切り口にしない（上下の壁の切り口が輪郭を作る）
    for (let k = 0; k + 1 < pts.length; k += 2) segs.push([pts[k][0], pts[k][1], pts[k + 1][0], pts[k + 1][1]]);
  }
  if (!segs.length) return null;
  // 切り口の線分を輪につなぐ（端の点の鍵で）
  const K = (x, y) => x.toFixed(2) + ',' + y.toFixed(2);
  const 端 = new Map();
  segs.forEach((g, i) => { for (const [x, y] of [[g[0], g[1]], [g[2], g[3]]]) { const k = K(x, y); if (!端.has(k)) 端.set(k, []); 端.get(k).push(i); } });
  const 使った = new Uint8Array(segs.length);
  let d = '';
  let bx0 = Infinity, by0 = Infinity, bx1 = -Infinity, by1 = -Infinity;
  for (const g of segs) for (const [x, y] of [[g[0], g[1]], [g[2], g[3]]]) { if (x < bx0) bx0 = x; if (x > bx1) bx1 = x; if (y < by0) by0 = y; if (y > by1) by1 = y; }
  for (let i0 = 0; i0 < segs.length; i0++) {
    if (使った[i0]) continue;
    使った[i0] = 1;
    const 輪 = [[segs[i0][0], segs[i0][1]], [segs[i0][2], segs[i0][3]]];
    let 閉じた = false;
    for (let guard = 0; guard < segs.length; guard++) {
      const [x, y] = 輪[輪.length - 1];
      const 候補 = (端.get(K(x, y)) || []).find(j => !使った[j]);
      if (候補 == null) break;
      使った[候補] = 1;
      const g = segs[候補];
      const 次 = (K(g[0], g[1]) === K(x, y)) ? [g[2], g[3]] : [g[0], g[1]];
      if (K(次[0], 次[1]) === K(輪[0][0], 輪[0][1])) { 閉じた = true; break; }
      輪.push(次);
    }
    if (閉じた && 輪.length >= 3) {
      let A = 0; for (let i = 0; i < 輪.length; i++) { const a = 輪[i], c = 輪[(i + 1) % 輪.length]; A += a[0] * c[1] - c[0] * a[1]; }
      // 穴は塗らない（外の輪と回り方を逆にそろえる＝nonzero で抜ける）は判定が要るので、ここでは evenodd 前提で回り方はそのまま
      d += 'M' + 輪.map(p => (+p[0].toFixed(2)) + ',' + (+p[1].toFixed(2))).join('L') + 'Z';
      void A;
    }
  }
  return { d, edges: segs, box: { x0: bx0, y0: by0, x1: bx1, y1: by1 } };
}
