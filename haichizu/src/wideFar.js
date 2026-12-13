// ══ 広い範囲: 引いて見たときの建物（描くだけの層）・2026-12-13 段2 ══（docs/WIDE_RANGE_SPEC.md 2-2・3-1c）
// 【ユーザーの指示】「それはダメだろ。見えるようにしないと。画面表示しているうち、点と言えるほど小さく見えるものは点にしてしまい、
//   大きい建物は見えるようにするとかできないの？グーグルアースとかどうなってるっけ。段2でやってくれ」
// 【作り】地理院のベクトルタイル z13（約4〜5km 四方。建物は z15 とほぼ同じ全部が入っている＝都心の1枚で 2万件余り）を読み、
//   図に入れていない所（z15 のタイルを図に入れていない所）の建物を、3次元図に描くだけ（選ぶ・編集はしない・状態に入れない）。
//   3次元図は平行投影なので、画面での大きさは建物の大きさ（m）だけで決まる。画面で一定の画素より大きく写る建物は形（屋根と壁）、
//   それより小さい建物は点1つ（Google Earth と同じく、遠い所ほど細かい物を省く）。形にする数・点の数は画面の広さで頭打ちになる。
//   タイルの中は z15 のタイルごとに組を分け、組の中は大きい順に並べる。「画面で N 画素以上の建物」は組の頭からの範囲＝描く範囲を選ぶだけ。
//   近くの建物（図に入れた z15 のタイル）と同じ GPU の描き方の中で先に描き、奥行きを書く（近くの建物との前後は奥行きで決まる）。
// 葉（他の部品を呼ばない。gsiMvtRings・gsiRingArea・gsiTileYToLat・gsiTileXToLng・sglTriangulate は読み込み順で先にある）

// 1枚のタイル（読み解いたレイヤの列 Ls）から、遠くの建物の材料を作る。
//   o: { toGrid(lat,lng)->{x,y}, inArea(x,y)->bool, mPerGrid（図の座標1が何m）, 高さm, 屋根:[r,g,b], 壁:[r,g,b], 点:[r,g,b], 頂点上限 }
//   戻り: { n, 頂点: Float32Array(xyz), 色: Uint8Array(rgba), 番号: Uint32Array（形の三角形）, 点の数: n（頂点の頭の n 個が点）,
//           組: [{ 鍵: 'z15/x/y', i0, i1（点＝建物の範囲）, 形0（番号の始め）, 形切: Int32Array（その組の頭から k 件ぶんの番号の数）, 大: Float32Array（大きさ m・大→小） }],
//           輪: Float32Array（足元の点 x,y の列・建物の順）, 輪始: Int32Array(n+1), 箱: [x0,y0,x1,y1] }
function wideFarBuild(Ls, z, tx, ty, o) {
  const 建 = [];
  const n15 = Math.pow(2, 15 - z);
  for (const L of (Ls || [])) {
    if (L.name !== 'building' && L.name !== 'structurea') continue;
    const ext = L.extent || 4096;
    for (const f of L.feats) {
      if (f.gtype !== 3) continue;
      for (const r of gsiMvtRings(f.geom)) {
        if (r.length < 3 || gsiRingArea(r) < 0) continue;
        let ax = 0, ay = 0; for (const q of r) { ax += q.x; ay += q.y; } ax /= r.length; ay /= r.length;
        if (ax < 0 || ax >= ext || ay < 0 || ay >= ext) continue;   // 余白（隣のタイルの分）は採らない
        const pts = [];
        for (const q of r) { const g = o.toGrid(gsiTileYToLat(ty + q.y / ext, z), gsiTileXToLng(tx + q.x / ext, z)); pts.push({ x: g.x, y: g.y }); }
        if (pts.length > 3) { const a = pts[0], b = pts[pts.length - 1]; if (a.x === b.x && a.y === b.y) pts.pop(); }
        if (pts.length < 3) continue;
        let cx = 0, cy = 0, x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
        for (const p of pts) { cx += p.x; cy += p.y; if (p.x < x0) x0 = p.x; if (p.x > x1) x1 = p.x; if (p.y < y0) y0 = p.y; if (p.y > y1) y1 = p.y; }
        cx /= pts.length; cy /= pts.length;
        if (o.inArea && !o.inArea(cx, cy)) continue;
        const 大 = Math.max(x1 - x0, y1 - y0) * (o.mPerGrid || 1);
        const sx = Math.floor((tx + ax / ext) * n15), sy = Math.floor((ty + ay / ext) * n15);
        建.push({ cx, cy, 大, pts, 鍵: '15/' + sx + '/' + sy });
      }
    }
  }
  // 組（z15 のタイル）ごとに大きい順
  const 組m = new Map();
  for (const b of 建) { let g = 組m.get(b.鍵); if (!g) { g = []; 組m.set(b.鍵, g); } g.push(b); }
  const 組列 = [...組m.keys()].sort();
  for (const k of 組列) 組m.get(k).sort((a, b) => b.大 - a.大);
  const n = 建.length;
  // 形にする建物の下限の大きさ（頂点の数が上限に収まるまで大きい順に足す）
  const 上限 = Math.max(0, o.頂点上限 || 120000);
  let 形の下限 = Infinity;
  { const 順 = 建.slice().sort((a, b) => b.大 - a.大); let 計 = n, i = 0;
    for (; i < 順.length; i++) { const c = 順[i].pts.length * 5; if (計 + c > 上限) break; 計 += c; }
    形の下限 = i >= 順.length ? 0 : (i > 0 ? 順[i - 1].大 : Infinity); }
  // 数を数えてから入れ物を取る
  let nv = n, ni = 0;
  for (const b of 建) if (b.大 >= 形の下限) { const m = b.pts.length; nv += m * 5; ni += 3 * (m - 2) + 6 * m; }
  const 頂点 = new Float32Array(nv * 3), 色 = new Uint8Array(nv * 4), 番号 = new Uint32Array(ni);
  let 輪数 = 0; for (const b of 建) 輪数 += b.pts.length;
  const 輪 = new Float32Array(輪数 * 2), 輪始 = new Int32Array(n + 1);
  const 形v = new Int32Array(n).fill(-1), 形vn = new Int32Array(n);   // 建物ごとの形の頂点の始めと数（隠すときに色を消す）
  const H = o.高さm || 10, R = o.屋根 || [168, 178, 189], Wc = o.壁 || [126, 134, 142], Pc = o.点 || R;
  let 点i = 0, vi = n, ii = 0, ri = 0;
  const 組 = [];
  let bx0 = Infinity, by0 = Infinity, bx1 = -Infinity, by1 = -Infinity;
  const put = (x, y, zz, c) => { const k = vi * 3; 頂点[k] = x; 頂点[k + 1] = y; 頂点[k + 2] = zz; const q = vi * 4; 色[q] = c[0]; 色[q + 1] = c[1]; 色[q + 2] = c[2]; 色[q + 3] = 255; return vi++; };
  for (const 鍵 of 組列) {
    const L = 組m.get(鍵), i0 = 点i, 形0 = ii;
    const 形切 = []; const 大 = new Float32Array(L.length);
    for (let j = 0; j < L.length; j++) {
      const b = L[j]; 大[j] = b.大;
      // 点（屋根の高さ）
      { const k = 点i * 3; 頂点[k] = b.cx; 頂点[k + 1] = b.cy; 頂点[k + 2] = H; const q = 点i * 4; 色[q] = Pc[0]; 色[q + 1] = Pc[1]; 色[q + 2] = Pc[2]; 色[q + 3] = 255; }
      輪始[点i] = ri; for (const p of b.pts) { 輪[ri++] = p.x; 輪[ri++] = p.y; if (p.x < bx0) bx0 = p.x; if (p.x > bx1) bx1 = p.x; if (p.y < by0) by0 = p.y; if (p.y > by1) by1 = p.y; }
      const 自 = 点i;
      点i++;
      // 形（屋根＋壁）
      if (b.大 >= 形の下限) {
        const P = b.pts, m = P.length;
        形v[自] = vi; 形vn[自] = m * 5;
        const 屋 = []; for (const p of P) 屋.push(put(p.x, p.y, H, R));
        const tri = (typeof sglTriangulate === 'function') ? sglTriangulate(P.map(p => ({ x: p.x, y: p.y, z: 0 }))) : [];
        for (const t of tri) 番号[ii++] = 屋[t];
        for (let e = 0; e < m; e++) {
          const A = P[e], B = P[(e + 1) % m];
          const a0 = put(A.x, A.y, 0, Wc), a1 = put(A.x, A.y, H, Wc), b0 = put(B.x, B.y, 0, Wc), b1 = put(B.x, B.y, H, Wc);
          番号[ii++] = a0; 番号[ii++] = b0; 番号[ii++] = b1; 番号[ii++] = a0; 番号[ii++] = b1; 番号[ii++] = a1;
        }
        形切.push(ii - 形0);
      }
    }
    組.push({ 鍵, i0, i1: 点i, 形0, 形切: Int32Array.from(形切), 大 });
  }
  輪始[n] = ri;
  return { n, 頂点: 頂点.subarray(0, vi * 3), 色: 色.subarray(0, vi * 4), 番号: 番号.subarray(0, ii), 点の数: n, 組, 輪, 輪始, 形v, 形vn, 隠した: new Set(), 色版: 0,
    箱: [bx0, by0, bx1, by1], 形の下限, 形の数: 組.reduce((s, g) => s + g.形切.length, 0) };
}

// 組の中で「大きさが 下限m 以上」の件数（大→小に並んでいる）
function wideFarCountAtLeast(大, 下限) {
  let lo = 0, hi = 大.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (大[m] >= 下限) lo = m + 1; else hi = m; }
  return lo;
}

// 点 (x,y) を含む建物の番号（無ければ -1）。隠す建物（手で消した・手で変えて図に残っている建物の元の場所）を探すのに使う
function wideFarFindAt(D, x, y) {
  if (!D || x < D.箱[0] || x > D.箱[2] || y < D.箱[1] || y > D.箱[3]) return -1;
  for (let i = 0; i < D.n; i++) {
    const s = D.輪始[i], e = D.輪始[i + 1], m = (e - s) >> 1;
    let c = false;
    for (let a = 0, b = m - 1; a < m; b = a++) {
      const ax = D.輪[s + 2 * a], ay = D.輪[s + 2 * a + 1], bx = D.輪[s + 2 * b], by = D.輪[s + 2 * b + 1];
      if ((ay > y) !== (by > y) && x < (bx - ax) * (y - ay) / (by - ay) + ax) c = !c;
    }
    if (c) return i;
  }
  return -1;
}

// 隠す建物（番号の集まり）を決める。前に隠していた物は戻す。色を変えたら D.色版 を進める（GPU へ送り直す合図）
function wideFarSetHidden(D, 隠す) {
  if (!D) return false;
  const 新 = 隠す instanceof Set ? 隠す : new Set(隠す || []);
  let 変 = false;
  const 塗る = (i, a) => { D.色[i * 4 + 3] = a; const s = D.形v[i]; if (s >= 0) for (let v = s; v < s + D.形vn[i]; v++) D.色[v * 4 + 3] = a; };
  for (const i of D.隠した) if (!新.has(i)) { 塗る(i, 255); 変 = true; }
  for (const i of 新) if (!D.隠した.has(i)) { 塗る(i, 0); 変 = true; }
  D.隠した = 新;
  if (変) D.色版 = (D.色版 || 0) + 1;
  return 変;
}

// ══ GPU ══（建物の描き方 G と同じ GL の中で描く。solidsGL.js の solidsGLDepthBegin の最後から呼ばれる）
const WFAR_VS = [
  'attribute vec3 aPos;', 'attribute vec4 aCol;', 'uniform mat4 uMVP;', 'uniform float uDepth;', 'uniform float uPt;', 'varying vec4 vCol;',
  'void main() { vec4 p = uMVP * vec4(aPos, 1.0); gl_Position = vec4(p.xy, uDepth > 0.5 ? clamp(p.z, -1.0, 1.0) : 0.0, 1.0); gl_PointSize = uPt; vCol = aCol; }',
].join('\n');
const WFAR_FS = ['precision mediump float;', 'varying vec4 vCol;', 'void main() { if (vCol.a < 0.5) discard; gl_FragColor = vec4(vCol.rgb, 1.0); }'].join('\n');
function _wfarProg(G) {
  if (G.遠prog) return G.遠prog;
  const gl = G.gl;
  const sh = (t, s) => { const x = gl.createShader(t); gl.shaderSource(x, s); gl.compileShader(x); return gl.getShaderParameter(x, gl.COMPILE_STATUS) ? x : null; };
  const v = sh(gl.VERTEX_SHADER, WFAR_VS), f = sh(gl.FRAGMENT_SHADER, WFAR_FS);
  if (!v || !f) return null;
  const p = gl.createProgram(); gl.attachShader(p, v); gl.attachShader(p, f); gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) return null;
  G.遠prog = { p, aPos: gl.getAttribLocation(p, 'aPos'), aCol: gl.getAttribLocation(p, 'aCol'), uMVP: gl.getUniformLocation(p, 'uMVP'),
    uDepth: gl.getUniformLocation(p, 'uDepth'), uPt: gl.getUniformLocation(p, 'uPt') };
  return G.遠prog;
}
// 1枚のタイルの材料を GPU に置く（G ごとに1回）。戻り: タイルの GPU の物（G.遠タイル に控える）
function wideFarUpload(G, 鍵, D) {
  if (!G || !G.gl || !D) return null;
  G.遠タイル = G.遠タイル || new Map();
  const 既 = G.遠タイル.get(鍵);
  if (既 && 既.D === D) { if (既.色版 !== (D.色版 || 0)) wideFarUploadColors(G, 鍵); return 既; }
  const gl = G.gl;
  if (!G.u32 && D.頂点.length / 3 > 65535) return null;   // 番号が 16bit しか使えない GPU で頂点が多すぎる（描かない）
  const T = 既 || { pos: gl.createBuffer(), col: gl.createBuffer(), idx: gl.createBuffer() };
  gl.bindBuffer(gl.ARRAY_BUFFER, T.pos); gl.bufferData(gl.ARRAY_BUFFER, D.頂点, gl.STATIC_DRAW);
  gl.bindBuffer(gl.ARRAY_BUFFER, T.col); gl.bufferData(gl.ARRAY_BUFFER, D.色, gl.DYNAMIC_DRAW);
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, T.idx); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, G.u32 ? D.番号 : Uint16Array.from(D.番号), gl.STATIC_DRAW);
  if (G.bufIdx) gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, G.bufIdx);
  T.D = D; T.色版 = D.色版 || 0;
  G.遠タイル.set(鍵, T);
  return T;
}
// 色を送り直す（隠す建物が変わったとき）
function wideFarUploadColors(G, 鍵) {
  const T = G && G.遠タイル && G.遠タイル.get(鍵); if (!T || !T.D) return;
  const gl = G.gl; gl.bindBuffer(gl.ARRAY_BUFFER, T.col); gl.bufferData(gl.ARRAY_BUFFER, T.D.色, gl.DYNAMIC_DRAW); T.色版 = T.D.色版 || 0;
}
function wideFarDrop(G, 鍵) {
  const T = G && G.遠タイル && G.遠タイル.get(鍵); if (!T) return;
  const gl = G.gl; gl.deleteBuffer(T.pos); gl.deleteBuffer(T.col); gl.deleteBuffer(T.idx); G.遠タイル.delete(鍵);
}
// 描く。遠描き: { mat, 列: [{ 鍵, 形: [始め, 数, …], 点: [始め, 数, …] }], 点の大きさ }。戻り: 描いた点と三角形の数
function wideFarDraw(G, 遠描き, mat, uDepth) {
  if (!G || !G.gl || !遠描き || !遠描き.列 || !遠描き.列.length) return 0;
  const P = _wfarProg(G); if (!P) return 0;
  const gl = G.gl, 型 = G.u32 ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT, 単 = G.u32 ? 4 : 2;
  gl.useProgram(P.p);
  gl.uniformMatrix4fv(P.uMVP, false, mat);
  gl.uniform1f(P.uDepth, uDepth ? 1 : 0);
  gl.uniform1f(P.uPt, 遠描き.点の大きさ || 2);
  const 書く = gl.getParameter(gl.DEPTH_WRITEMASK), 混 = gl.isEnabled(gl.BLEND);
  if (gl.isEnabled(gl.DEPTH_TEST)) gl.depthMask(true);
  gl.disable(gl.BLEND);
  let 数 = 0;
  for (const e of 遠描き.列) {
    const T = G.遠タイル && G.遠タイル.get(e.鍵); if (!T) continue;
    gl.bindBuffer(gl.ARRAY_BUFFER, T.pos); gl.enableVertexAttribArray(P.aPos); gl.vertexAttribPointer(P.aPos, 3, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, T.col); gl.enableVertexAttribArray(P.aCol); gl.vertexAttribPointer(P.aCol, 4, gl.UNSIGNED_BYTE, true, 0, 0);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, T.idx);
    for (let k = 0; k < e.形.length; k += 2) if (e.形[k + 1] > 0) { gl.drawElements(gl.TRIANGLES, e.形[k + 1], 型, e.形[k] * 単); 数 += e.形[k + 1] / 3; }
    for (let k = 0; k < e.点.length; k += 2) if (e.点[k + 1] > 0) { gl.drawArrays(gl.POINTS, e.点[k], e.点[k + 1]); 数 += e.点[k + 1]; }
  }
  gl.disableVertexAttribArray(P.aPos); gl.disableVertexAttribArray(P.aCol);
  gl.depthMask(!!書く);
  if (混) gl.enable(gl.BLEND);
  if (G.bufIdx) gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, G.bufIdx);
  gl.useProgram(G.prog);
  return 数;
}
