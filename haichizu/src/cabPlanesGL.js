// cabPlanesGL.js — 3次元図の平面（作業平面・原点の平面・スケッチの輪郭）を、建物と同じ WebGL の並びに差し込んで描く・2026-12-05
// ════════════════════════════════════════════════════════════════
// 【なぜ】建物は src/solidsGL.js が「形を1回だけ GPU に置き、並べ順（番号の列）だけ送り直す」やり方で描く
//   （動かしている間・取り込んだ建物がある図では止まっている間も）。平面を建物の上に別の層で重ねると、
//   建物の後ろにある平面の線まで手前に出る（2026-12-04 ユーザー報告「オフセット平面の枠線が、作った図形より手前に表示されてる」）。
//   SVG・canvas では平面を面の並びに差し込んで直した（src/cabPlaneOrder.js）。WebGL でも同じ並びで描く。
//
// 【やり方＝向こうの描き方はそのまま、平面の分だけ横に足す】
//   - 建物の形・番号の列は solidsGL.js の物をそのまま使う（作り直さない・書き換えない）。
//   - 平面は数が少ないので、別の小さな入れ物（頂点・番号）に置く。シェーダは solidsGL.js の物を共用する
//     （頂点の並び aPos / aOther / aSide / aCol も同じ。線は同じ「細い四角」）。
//   - 描くときは「建物の番号の列を平面の位置で区切って」交互に描く：建物 [0, at1) → 平面1 → 建物 [at1, at2) → …
//     （at は App.jsx の _cabGLOrderWithPlanes が並べ順から数える。建物の番号の列は1回送るだけ）
//   - 線は元の辺だけ（平面で切った切り口は引かない）。破線は呼ぶ側が線分を細かく分けて渡す（シェーダは破線を持たない）。
//
// 【葉モジュール】ここから他のファイルを呼ばない（solidsGL.js の sglTriangulate だけ使う。同じ読み込みリストの先にある）。
// ════════════════════════════════════════════════════════════════

// 入れ物を用意する（建物と同じ gl に作る。gl が作り直されたら呼ぶ側が作り直す）
function cpgCreate(G) {
  if (!G || !G.gl) return null;
  const gl = G.gl;
  return { gl, pos: gl.createBuffer(), other: gl.createBuffer(), side: gl.createBuffer(), col: gl.createBuffer(),
    idx: gl.createBuffer(), 範囲: null, 番号: 0 };
}

// 平面の片の列から頂点と番号を作る。
//   pieces: [{ fill: { pts: [{x,y,z}], col: [r,g,b,a(0..1)] } | null, lines: [{ a: {x,y,z}, b: {x,y,z}, col: [r,g,b,a], w: 太さ（CAB 座標） }] }]
//   戻り: { pos, other, side, col, idx(Uint16Array), 範囲: Int32Array（片ごとに [始め, 終わり)）, 頂点 }
//   片ごとに「塗り → 線」の順（canvas 2D が fill の後に stroke するのと同じ）。
function cpgBuild(pieces) {
  let nv = 0, ni = 0;
  const tris = new Array(pieces.length);
  for (let k = 0; k < pieces.length; k++) {
    const p = pieces[k];
    const t = (p.fill && p.fill.pts && p.fill.pts.length >= 3 && typeof sglTriangulate === 'function') ? sglTriangulate(p.fill.pts) : [];
    tris[k] = t;
    if (p.fill) { nv += p.fill.pts.length; ni += t.length; }
    const nl = (p.lines || []).length;
    nv += nl * 4; ni += nl * 6;
  }
  // 平面の頂点は多くても数千（破線を分けても）。65,536 を超えたら作らない（呼ぶ側は平面を描かずに建物だけ描く）
  if (nv > 65535) return null;
  const pos = new Float32Array(nv * 3), other = new Float32Array(nv * 3);
  const side = new Float32Array(nv), col = new Uint8Array(nv * 4);
  const idx = new Uint16Array(ni), 範囲 = new Int32Array(pieces.length * 2);
  let vi = 0, ii = 0;
  const put = (a, b, s, c) => {
    pos[vi * 3] = a.x; pos[vi * 3 + 1] = a.y; pos[vi * 3 + 2] = a.z;
    other[vi * 3] = b.x; other[vi * 3 + 1] = b.y; other[vi * 3 + 2] = b.z;
    side[vi] = s;
    col[vi * 4] = c[0]; col[vi * 4 + 1] = c[1]; col[vi * 4 + 2] = c[2];
    col[vi * 4 + 3] = Math.max(0, Math.min(255, Math.round((c[3] == null ? 1 : c[3]) * 255)));
    return vi++;
  };
  for (let k = 0; k < pieces.length; k++) {
    const p = pieces[k];
    範囲[k * 2] = ii;
    if (p.fill) {
      const base = vi;
      for (const q of p.fill.pts) put(q, q, 0, p.fill.col);
      for (const t of tris[k]) idx[ii++] = base + t;
    }
    for (const L of (p.lines || [])) {
      const w = L.w > 0 ? L.w : 0.5;
      const a1 = put(L.a, L.b, w, L.col), a2 = put(L.a, L.b, -w, L.col);
      const b1 = put(L.b, L.a, w, L.col), b2 = put(L.b, L.a, -w, L.col);
      // solidsGLBuild の線と同じ組み方（a1 a2 b1 ／ a1 b1 b2 で細い四角）
      idx[ii++] = a1; idx[ii++] = a2; idx[ii++] = b1;
      idx[ii++] = a1; idx[ii++] = b1; idx[ii++] = b2;
    }
    範囲[k * 2 + 1] = ii;
  }
  return { pos, other, side, col, idx, 範囲, 頂点: vi };
}

// 頂点と番号を送る（平面の形・カメラが変わったときに呼ぶ。小さいので毎回送ってよい）
function cpgUpload(P, B) {
  if (!P || !P.gl || !B) return false;
  const gl = P.gl;
  gl.bindBuffer(gl.ARRAY_BUFFER, P.pos); gl.bufferData(gl.ARRAY_BUFFER, B.pos, gl.DYNAMIC_DRAW);
  gl.bindBuffer(gl.ARRAY_BUFFER, P.other); gl.bufferData(gl.ARRAY_BUFFER, B.other, gl.DYNAMIC_DRAW);
  gl.bindBuffer(gl.ARRAY_BUFFER, P.side); gl.bufferData(gl.ARRAY_BUFFER, B.side, gl.DYNAMIC_DRAW);
  gl.bindBuffer(gl.ARRAY_BUFFER, P.col); gl.bufferData(gl.ARRAY_BUFFER, B.col, gl.DYNAMIC_DRAW);
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, P.idx); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, B.idx.byteLength ? B.idx : new Uint16Array(2), gl.DYNAMIC_DRAW);
  P.範囲 = B.範囲;
  P.番号 = B.idx.length;
  return true;
}

// 描く。建物の番号の列（G.bufIdx の先頭 G.番号 個）を、平面の位置 at（建物の番号の何個目の後か）で区切り、間に平面の片を挟む。
//   ats[k] … k 番目の平面の片を描く位置（小さい順）。mat・cw・ch・dpr・sc は solidsGLDraw と同じ
//   戻り: 描いた三角形の番号の数（建物＋平面）
function cpgDraw(G, P, ats, mat, cw, ch, dpr, sc, occ, 塊描き) {
  if (!G || !G.gl) return 0;
  const gl = G.gl, cv = gl.canvas;
  const w = Math.max(1, Math.round(cw * (dpr || 1)));
  const h = Math.max(1, Math.round(ch * (dpr || 1)));
  if (cv.width !== w) cv.width = w;
  if (cv.height !== h) cv.height = h;
  gl.viewport(0, 0, w, h);
  gl.clearColor(0, 0, 0, 0);
  gl.clear(gl.COLOR_BUFFER_BIT);
  gl.disable(gl.CULL_FACE);
  // 山で隠す（地面の奥行きを先に書く）は建物と同じ入口（solidsGL.js の solidsGLDepthBegin）。平面も同じく山で隠れる
  if (typeof solidsGLDepthBegin === 'function') solidsGLDepthBegin(G, occ); else gl.disable(gl.DEPTH_TEST);
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  gl.useProgram(G.prog);
  gl.uniformMatrix4fv(G.uMVP, false, (G.隠す && occ && occ.matB) ? occ.matB : mat);
  gl.uniform2f(G.uHalfView, w / 2, h / 2);
  gl.uniform1f(G.uPxPerCab, (sc || 1) * (dpr || 1));
  const at = (buf, loc, size, type, norm) => {
    if (loc < 0) return;
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, size, type, norm, 0, 0);
  };
  const 建物へ = () => {
    at(G.bufPos, G.aPos, 3, gl.FLOAT, false);
    at(G.bufOther, G.aOther, 3, gl.FLOAT, false);
    at(G.bufSide, G.aSide, 1, gl.FLOAT, false);
    at(G.bufCol, G.aCol, 4, gl.UNSIGNED_BYTE, true);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, G.bufIdx);
  };
  const 平面へ = () => {
    at(P.pos, G.aPos, 3, gl.FLOAT, false);
    at(P.other, G.aOther, 3, gl.FLOAT, false);
    at(P.side, G.aSide, 1, gl.FLOAT, false);
    at(P.col, G.aCol, 4, gl.UNSIGNED_BYTE, true);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, P.idx);
  };
  const 全 = G.番号 || 0, 型 = G.u32 ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT, 幅 = G.u32 ? 4 : 2;
  let 前 = 0, 数 = 0, 今 = '';
  // 塊で描く不透明な建物（並べ順に入っていない）を先に描く（solidsGL.js の solidsGLDrawChunks・2026-12-12）
  if (塊描き && typeof solidsGLDrawChunks === 'function') { 建物へ(); 今 = '建'; 数 += solidsGLDrawChunks(G, 塊描き); }
  const 建物を = (s, e) => { if (e <= s) return; if (今 !== '建') { 建物へ(); 今 = '建'; } gl.drawElements(gl.TRIANGLES, e - s, 型, s * 幅); 数 += e - s; };
  for (let k = 0; k < ats.length; k++) {
    const a = Math.max(前, Math.min(全, ats[k] | 0));
    建物を(前, a); 前 = a;
    if (!P || !P.範囲 || k * 2 + 1 >= P.範囲.length) continue;
    const s = P.範囲[k * 2], e = P.範囲[k * 2 + 1];
    if (e <= s) continue;
    if (今 !== '平') { 平面へ(); 今 = '平'; }
    // 平面は半透明なので奥行きを書かない（書くと、並べ順で後に塗る後ろの建物が消える・2026-12-08 建物は奥行きを書くようにした）
    const 書いていた = gl.getParameter(gl.DEPTH_WRITEMASK);
    gl.depthMask(false);
    gl.drawElements(gl.TRIANGLES, e - s, gl.UNSIGNED_SHORT, s * 2); 数 += e - s;
    gl.depthMask(書いていた);
  }
  建物を(前, 全);
  return 数;
}
