// terrainGL.js — 地面（地形）を WebGL で描く・2026-11-24 ユーザー指示「地面だけを WebGL の canvas にしてくれ」
// ════════════════════════════════════════════════════════════════
// 【なぜ WebGL か】canvas 2D は **1つの面が1色**。滑らかにするには面を細かく割るしかなく、
//   割った分だけ塗りが増えて重くなる（＝ユーザーの言う「重さと見た目のトレードオフ」）。
//   WebGL は**頂点の色を GPU が面の中で補間する**ので、面を増やさずに滑らかにできる。
//   国土地理院の3次元図が「なだらかで速い」のはこれ。
//
// 【この層がやること】地面の面だけ。建屋のSVG・盤のcanvas・道路の塗り（2D canvas）は触らない。
//   地面は一番下なので、重なり順は DOM の順で足りる。
//
// 【葉モジュール】ここから他のファイルを呼ばない。投影の行列は呼ぶ側が
//   geometry.js の makeProjMatrix で作って渡す（**式を2つ作らない**）。
//
// 【頂点は面ごとに4つ（共有しない）】隣の面と頂点を共有すると崖の折り目が作れない。
//   共有しない代わりに、**同じ位置の頂点に同じ色を入れれば滑らか**・
//   **違う色を入れれば段**になる。崖の判定は呼ぶ側が決める。
//
// 【単位】位置は (x, y) グリッド座標・z は**グリッドpx**（terrainToMesh の面の z そのまま）。
//   makeProjMatrix は高さを**メートル**で受けるので、呼ぶ側が opts.zMul = mpp を渡して換算する
//   （2026-11-27。渡さないと地面だけ 1/mpp 倍の高さになる）。
// ════════════════════════════════════════════════════════════════

const TGL_VS = [
  'attribute vec3 aPos;',
  'attribute vec4 aCol;',
  'uniform mat4 uMVP;',
  'varying vec4 vCol;',
  'varying vec3 vPos;',
  'void main() {',
  '  gl_Position = uMVP * vec4(aPos, 1.0);',
  '  vCol = aCol;',
  '  vPos = aPos;',
  '}',
].join('\n');

// 【地形を不透明に描く・2026-12-01 ユーザー報告「地面を取り込むと半分透けた地面のようなものが見えるからおかしい」】
//   従来は canvas に CSS opacity 0.7 を掛けて「下の板（背面SVG の明るい灰色）が3割透ける」見た目にしていた。そのため地形が
//   板の輪郭より上にはみ出した所（山・強調した丘）は、後ろの空が透けて幽霊のように見えた。
//   uUnder（下の板の色 p と地形の割合 k＝0.7）を渡すと、色は「板の色と混ぜた色」になり、canvas は不透明で重ねる。
//   式は1つ: 出力 = (mix(p·a, c, k), a)（c は不透明度 a を掛けた色）。
//     面（a=1）… k·c + (1−k)·p を不透明に＝板の上では従来の「0.7 で透かして板に重ねた色」と同じ。はみ出した所は透けない。
//     等高線（a<1・乗算済みで重ね塗り）… 地面の色 D=k·t+(1−k)·p に重ねると k·a·L + k·(1−a)·t + (1−k)·p＝従来と同じ色。
//   uUnder.a が 0 なら従来どおり（そのままの色）。
// 【細かい地形は面ごとの傾きで陰影をつける・2026-12-01 ユーザー報告「見る場所を広くすると土手が小さく見える」】
//   細かい地形（止まっているとき・広い範囲で使う）は点ごとに明るさを決め、面の中は補間していた。点の明るさは
//   両隣の点（5mメッシュなら10m先）の差から出すので、幅1〜2マスの土手は頂上で左右の傾きが打ち消し合い、平らな所と同じ明るさになった。
//   狭い範囲（粗い網目）は面ごとに自分の傾きで塗るので、同じ高さの土手がはっきり出ていた（高さそのものは同じ・実測）。
//   uShade.x > 0 のとき、面の傾きを画面上の位置の変化（dFdx・dFdy）から出し、terrain.js と同じ式で明るさを決めて色に掛ける。
//   uShade = (使う, 強さ, 平らな面の明るさ, 幅)・uLight = 光の向き（terrain.js の LIGHT）。位置の単位は x・y・z ともグリッドpx（傾きは強調込み）。
//   使えない（拡張が無い・高い精度が無い）ときは従来の点ごとの明るさのまま（呼ぶ側が G.面陰 を見て色を決める）。
const _TGL_FS_BODY = [
  'varying vec4 vCol;',
  'varying vec3 vPos;',
  'uniform vec4 uUnder;',
  'uniform vec4 uShade;',
  'uniform vec3 uLight;',
  'void main() {',
  '  vec4 c = vCol;',
  '  #ifdef FACE_SHADE',
  '  if (uShade.x > 0.5) {',
  '    vec3 n = normalize(cross(dFdx(vPos), dFdy(vPos)));',
  '    if (n.z < 0.0) n = -n;',
  '    float b = max(0.0, dot(n, uLight));',
  '    float m = clamp(0.5 + (b - uShade.z) / (2.0 * uShade.w), 0.0, 1.0);',
  '    float f = 1.0 + (m - 0.5) * 2.0 * uShade.y;',
  '    c = vec4(clamp(c.rgb * f, 0.0, c.a), c.a);',
  '  }',
  '  #endif',
  '  if (uUnder.a > 0.0) gl_FragColor = vec4(mix(uUnder.rgb * c.a, c.rgb, uUnder.a), c.a);',
  '  else gl_FragColor = c;',
  '}',
];
const TGL_FS = ['precision mediump float;', ..._TGL_FS_BODY].join('\n');
const TGL_FS_FACE = ['#extension GL_OES_standard_derivatives : enable', 'precision highp float;', '#define FACE_SHADE 1', ..._TGL_FS_BODY].join('\n');

// 【陰影を画像で引く描き方・2026-12-01 ユーザー指示「回転してないときの画質でかつ重くならないようにしろ」】
//   形は間引いた網目で描き、色と陰影は細かい升（5m）ごとの画像から画素ごとに引く（terrain.js の terrainFineShadeTex の説明）。
//   vG＝細かい網目の点の番号（x・y をそれぞれ升の幅で割った値。平行移動は無い＝点 (i, j) の位置は (i×升W, j×升H)）。
//   升 = floor(vG)・升の中の位置 f = vG − 升。f.x ≥ f.y なら三角形1（画像の R）、そうでなければ三角形2（G）の明るさ。
//   色は点ごとの色の画像を線形補間（点 i の色が画素 i の真ん中）。A が 0 の升（形の外）は描かない（uMask が立っているときだけ）。
//   位置の精度が要るので高い精度の小数（highp）が使えるときだけ（使えなければ呼ぶ側は従来の網目で描く）
//   位置は (x, y, z, 裾印)。裾印が 1 の点（塊の縁から下へ垂らす帯＝裾）は uSkirt だけ下げる（terrain.js の terrainFineChunks の 裾）
const TGL_TEX_VS = [
  'attribute vec4 aPos;',
  'uniform mat4 uMVP;',
  'uniform vec2 uGridMul;',
  'uniform float uSkirt;',
  'varying vec2 vG;',
  'void main() {',
  '  gl_Position = uMVP * vec4(aPos.xy, aPos.z - aPos.w * uSkirt, 1.0);',
  '  vG = aPos.xy * uGridMul;',
  '}',
].join('\n');
const TGL_TEX_FS = [
  'precision highp float;',
  'varying vec2 vG;',
  'uniform sampler2D uColTex;',
  'uniform sampler2D uShTex;',
  'uniform vec2 uVerts;',
  'uniform vec2 uCells;',
  'uniform float uMask;',
  'uniform vec4 uUnder;',
  'uniform vec4 uShade;',
  'void main() {',
  '  vec2 cell = clamp(floor(vG), vec2(0.0), uCells - 1.0);',
  '  vec2 f = vG - cell;',
  '  vec4 sh = texture2D(uShTex, (cell + 0.5) / uCells);',
  '  if (uMask > 0.5 && sh.a < 0.5) discard;',
  '  vec4 c = texture2D(uColTex, (clamp(vG, vec2(0.0), uVerts - 1.0) + 0.5) / uVerts);',
  '  if (uShade.x > 0.5) {',
  '    float m = (f.x >= f.y) ? sh.r : sh.g;',
  '    float k = 1.0 + (m - 0.5) * 2.0 * uShade.y;',
  '    c = vec4(clamp(c.rgb * k, 0.0, c.a), c.a);',
  '  }',
  '  if (uUnder.a > 0.0) gl_FragColor = vec4(mix(uUnder.rgb * c.a, c.rgb, uUnder.a), c.a);',
  '  else gl_FragColor = c;',
  '}',
].join('\n');

function _tglShader(gl, 種, src) {
  const sh = gl.createShader(種);
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(sh);
    gl.deleteShader(sh);
    throw new Error('シェーダ: ' + log);
  }
  return sh;
}

// WebGL を用意する。使えなければ null（呼ぶ側が canvas 2D に落ちる）
function terrainGLCreate(canvas) {
  if (!canvas || typeof canvas.getContext !== 'function') return null;
  let gl = null;
  try {
    // 【MSAA は既定で切る・2026-11-24】96万頂点では GPU 側（program）の負担が大きい。
    //   window.__TERRAIN_GL_AA = true で入れられる（見た目のギザギザが気になるとき）。
    const _aa = (typeof window !== 'undefined' && window.__TERRAIN_GL_AA === true);
    const o = { alpha: true, antialias: _aa, depth: true, premultipliedAlpha: true };
    gl = canvas.getContext('webgl', o) || canvas.getContext('experimental-webgl', o);
  } catch (e) { return null; }
  if (!gl) return null;
  let prog;
  // 面ごとの陰影が使えるか（画面上の変化を取る拡張と、高い精度の小数）。旗 window.__TERRAIN_FINE_FACE_SHADE = false で使わない
  let 面陰 = false;
  try {
    const hp = gl.getShaderPrecisionFormat && gl.getShaderPrecisionFormat(gl.FRAGMENT_SHADER, gl.HIGH_FLOAT);
    面陰 = !(typeof window !== 'undefined' && window.__TERRAIN_FINE_FACE_SHADE === false)
      && !!gl.getExtension('OES_standard_derivatives') && !!(hp && hp.precision > 0);
  } catch (e) { 面陰 = false; }
  try {
    const vs = _tglShader(gl, gl.VERTEX_SHADER, TGL_VS);
    let fs;
    if (面陰) { try { fs = _tglShader(gl, gl.FRAGMENT_SHADER, TGL_FS_FACE); } catch (e) { 面陰 = false; } }
    if (!fs) fs = _tglShader(gl, gl.FRAGMENT_SHADER, TGL_FS);
    prog = gl.createProgram();
    gl.attachShader(prog, vs); gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    gl.deleteShader(vs); gl.deleteShader(fs);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      const log = gl.getProgramInfoLog(prog);
      gl.deleteProgram(prog);
      throw new Error('リンク: ' + log);
    }
  } catch (e) {
    return { gl: null, 失敗: String(e && e.message).slice(0, 120) };
  }
  return {
    gl, prog,
    aPos: gl.getAttribLocation(prog, 'aPos'),
    aCol: gl.getAttribLocation(prog, 'aCol'),
    uMVP: gl.getUniformLocation(prog, 'uMVP'),
    uUnder: gl.getUniformLocation(prog, 'uUnder'),
    uShade: gl.getUniformLocation(prog, 'uShade'),
    uLight: gl.getUniformLocation(prog, 'uLight'),
    面陰,
    bufPos: gl.createBuffer(),
    bufCol: gl.createBuffer(),
    数: 0, 版: null,
  };
}

// 頂点を送る。pos は Float32Array（x,y,z の並び）、col は Uint8Array（r,g,b,a の並び）
// 【版】同じ版なら送り直さない（カメラが動いただけなら行列だけ送れば済む）
function terrainGLUpload(G, pos, col, 版) {
  if (!G || !G.gl) return false;
  const gl = G.gl;
  if (版 != null && G.版 === 版) { G.送った = false; return true; }
  gl.bindBuffer(gl.ARRAY_BUFFER, G.bufPos);
  gl.bufferData(gl.ARRAY_BUFFER, pos, gl.STATIC_DRAW);
  gl.bindBuffer(gl.ARRAY_BUFFER, G.bufCol);
  gl.bufferData(gl.ARRAY_BUFFER, col, gl.STATIC_DRAW);
  G.数 = (pos.length / 3) | 0;
  G.版 = (版 != null) ? 版 : null;
  G.送った = true;   // 観測用（カメラだけ動いた回は false ＝行列だけで済んでいる）
  return true;
}

// 止まっているときの細かい地形（頂点を共有した数値の列と三角形の番号）を送る・2026-11-30
//   版が同じなら送り直さない。頂点が 65,536 を超えるので 32bit の番号が要る（使えなければ false＝呼ぶ側は粗い地形のまま）
function terrainGLUploadFine(G, pos, col, idx, 版) {
  if (!G || !G.gl) return false;
  const gl = G.gl;
  if (G.u32 == null) G.u32 = !!gl.getExtension('OES_element_index_uint');
  if (!G.u32 && pos.length / 3 > 65535) return false;
  if (G.細 && G.細.版 === 版) return true;
  const F = G.細 || (G.細 = { bufPos: gl.createBuffer(), bufCol: gl.createBuffer(), bufIdx: gl.createBuffer() });
  gl.bindBuffer(gl.ARRAY_BUFFER, F.bufPos); gl.bufferData(gl.ARRAY_BUFFER, pos, gl.STATIC_DRAW);
  gl.bindBuffer(gl.ARRAY_BUFFER, F.bufCol); gl.bufferData(gl.ARRAY_BUFFER, col, gl.STATIC_DRAW);
  // idx が無いとき … 段ごとの番号（terrainFineChunks）で描く。頂点と色だけ送る（番号は terrainGLDraw が段ごとに送る）
  if (idx) { gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, F.bufIdx); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, idx, gl.STATIC_DRAW); }
  F.数 = idx ? idx.length : 0; F.版 = 版; F.段ごと = !idx; F.段 = {};
  return true;
}

// 陰影を画像で引く描き方の用意（初めて使うときに1回）。使えなければ false（高い精度の小数が無い・画像の大きさが上限を超える・失敗）
function _tglTexProg(G) {
  if (G.画像 !== undefined) return G.画像;
  const gl = G.gl;
  G.画像 = false;
  try {
    const hp = gl.getShaderPrecisionFormat && gl.getShaderPrecisionFormat(gl.FRAGMENT_SHADER, gl.HIGH_FLOAT);
    if (!(hp && hp.precision >= 20)) return false;
    const vs = _tglShader(gl, gl.VERTEX_SHADER, TGL_TEX_VS), fs = _tglShader(gl, gl.FRAGMENT_SHADER, TGL_TEX_FS);
    const prog = gl.createProgram();
    gl.attachShader(prog, vs); gl.attachShader(prog, fs); gl.linkProgram(prog);
    gl.deleteShader(vs); gl.deleteShader(fs);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) { gl.deleteProgram(prog); return false; }
    const u = (n) => gl.getUniformLocation(prog, n);
    G.画像 = { prog, aPos: gl.getAttribLocation(prog, 'aPos'), uMVP: u('uMVP'), uGridMul: u('uGridMul'), uColTex: u('uColTex'), uShTex: u('uShTex'),
      uVerts: u('uVerts'), uCells: u('uCells'), uMask: u('uMask'), uUnder: u('uUnder'), uShade: u('uShade'), uSkirt: u('uSkirt'),
      上限: gl.getParameter(gl.MAX_TEXTURE_SIZE) || 0, 版: null, colTex: null, shTex: null };
  } catch (e) { G.画像 = false; }
  return G.画像;
}
// 陰影を画像で引く描き方が使えるか（画像の大きさ nc×nr が上限に収まるか）
function terrainGLTexOk(G, nc, nr) {
  if (!G || !G.gl) return false;
  const T = _tglTexProg(G);
  return !!T && nc <= T.上限 && nr <= T.上限 && nc >= 2 && nr >= 2;
}
// 点ごとの色（nc×nr・r,g,b,a）と升ごとの陰影（(nc−1)×(nr−1)・terrainFineShadeTex）を画像として送る。版が同じなら送らない
function terrainGLUploadFineTex(G, 版, nc, nr, col, sh) {
  if (!terrainGLTexOk(G, nc, nr)) return false;
  const T = G.画像, gl = G.gl;
  if (T.版 === 版) return true;
  const 送る = (tex, w, h, data, 線形) => {
    const t = tex || gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, data);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, 線形 ? gl.LINEAR : gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, 線形 ? gl.LINEAR : gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return t;
  };
  T.colTex = 送る(T.colTex, nc, nr, col, true);
  T.shTex = 送る(T.shTex, nc - 1, nr - 1, sh.data, false);
  gl.bindTexture(gl.TEXTURE_2D, null);
  T.nc = nc; T.nr = nr; T.外あり = !!sh.外あり; T.版 = 版;
  return true;
}

// 細かい地形を段（何点おきか）ごとの網目で描く（terrain.js の terrainFineChunks の説明）。L = { 基（地形の版）, 鍵（基＋段）, pos, col, idx, 塊, s }
//   段ごとに頂点・色・番号を持つ（粗い段は点の数そのものが少ない＝GPU が頂点を処理する量も減る。細かい頂点の列を番号で間引くだけだと、
//   使わない頂点まで処理する GPU・ドライバがある＝実測で SwiftShader は軽くならなかった）。
//   段ごとに1回だけ送る（同じ鍵なら送らない・拡大縮小で行き来しても送り直さない）。地形が変わった（基が変わった）ら全部捨てる。
//   画面の外の塊は描かない（外接箱の8隅を行列で写し、全部が同じ側の外なら外）。続いて描く塊はまとめて1回で描く。戻り: 描いた面の数など（観測用）
function _tglDrawFineLod(gl, G, L, mat) {
  const S = G.細段 || (G.細段 = { 基: null, 物: {} });
  if (S.基 !== L.基) {
    for (const k of Object.keys(S.物)) { const o = S.物[k]; gl.deleteBuffer(o.pos); gl.deleteBuffer(o.col); gl.deleteBuffer(o.idx); }
    S.物 = {}; S.基 = L.基;
  }
  let B = S.物[L.鍵];
  if (!B) {
    if (G.u32 == null) G.u32 = !!gl.getExtension('OES_element_index_uint');
    if (!G.u32 && L.pos.length / 3 > 65535) return null;
    B = S.物[L.鍵] = { pos: gl.createBuffer(), col: L.col ? gl.createBuffer() : null, idx: gl.createBuffer(), 塊: L.塊 };
    gl.bindBuffer(gl.ARRAY_BUFFER, B.pos); gl.bufferData(gl.ARRAY_BUFFER, L.pos, gl.STATIC_DRAW);
    if (B.col) { gl.bindBuffer(gl.ARRAY_BUFFER, B.col); gl.bufferData(gl.ARRAY_BUFFER, L.col, gl.STATIC_DRAW); }
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, B.idx); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, L.idx, gl.STATIC_DRAW);
  }
  if (!B.col) return null;
  gl.bindBuffer(gl.ARRAY_BUFFER, B.pos); gl.vertexAttribPointer(G.aPos, 3, gl.FLOAT, false, 0, 0);
  gl.bindBuffer(gl.ARRAY_BUFFER, B.col); gl.vertexAttribPointer(G.aCol, 4, gl.UNSIGNED_BYTE, true, 0, 0);
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, B.idx);
  const m = mat, 外 = (bx) => {
    let l = 0, r = 0, d = 0, u = 0;
    for (let q = 0; q < 8; q++) {
      const x = bx[q & 1 ? 3 : 0], y = bx[q & 2 ? 4 : 1], z = bx[q & 4 ? 5 : 2];
      const w = m[3] * x + m[7] * y + m[11] * z + m[15] || 1;
      const cx = (m[0] * x + m[4] * y + m[8] * z + m[12]) / w, cy = (m[1] * x + m[5] * y + m[9] * z + m[13]) / w;
      if (cx < -1) l++; else if (cx > 1) r++;
      if (cy < -1) d++; else if (cy > 1) u++;
    }
    return l === 8 || r === 8 || d === 8 || u === 8;
  };
  let 面 = 0, 塊 = 0, a0 = -1, n0 = 0;
  const 描く = () => { if (a0 >= 0 && n0 > 0) gl.drawElements(gl.TRIANGLES, n0, gl.UNSIGNED_INT, a0 * 4); a0 = -1; n0 = 0; };
  for (const c of B.塊) {
    if (外(c.箱)) { 描く(); continue; }
    塊++; 面 += c.n / 3;
    if (a0 >= 0 && a0 + n0 === c.s0) n0 += c.n; else { 描く(); a0 = c.s0; n0 = c.n; }
  }
  描く();
  return { 面: Math.round(面), 段: L.s, 塊, 全塊: B.塊.length, 頂点: L.pos.length / 3, 画像: false };
}

// 陰影を画像で引く描き方で、塊ごとに段を選んで描く。L = { 基, 画像: { 升W, 升H, 強, 下地 }, 塊ごと: { 木, 許z, 裾z, 用意 } }
//   木（terrain.js の terrainLodTree）を上からたどる: 枝（一辺 N 升）ごとに「s 点おきで描いたときの高さの誤差の最大が 許z 以下」の
//   一番粗い段 s を選び、その段で描くと升が一辺 B 個を超える（＝三角形が多い）なら4つの子へ降りる。平らな広い所は大きな枝を少ない三角形で、
//   崖・土手のそばだけ小さな枝を細かく描く。画面の外の枝（箱の8隅が全部同じ側の外。下は裾の分だけ広げる）は子ごと描かない。
//   段 s の網目は Z 字の順に並んでいるので、1つの枝は番号の続いた範囲（位置[z0]〜位置[z0+塊の数]）＝1回で描ける。
//   段のデータは 用意(s) が作る（呼ぶ側が控える）。GPU の入れ物は段ごとに1回だけ作る。戻り: 描いた面の数・段ごとの枝の数（観測用）
function _tglDrawFineTexChunks(gl, G, L, mat) {
  const T = G.画像, I = L.画像, K = L.塊ごと;
  if (G.u32 == null) G.u32 = !!gl.getExtension('OES_element_index_uint');
  if (!G.u32) return null;
  const S = G.細塊 || (G.細塊 = { 基: null, 物: {} });
  if (S.基 !== L.基) {
    for (const k of Object.keys(S.物)) { const o = S.物[k]; gl.deleteBuffer(o.pos); gl.deleteBuffer(o.idx); }
    S.物 = {}; S.基 = L.基;
  }
  const m = mat, 下 = K.裾z || 0, 木 = K.木, Bn = 木.B;
  const 外 = (箱, o) => {
    let l = 0, r = 0, d = 0, u = 0;
    for (let q = 0; q < 8; q++) {
      const x = 箱[o + (q & 1 ? 3 : 0)], y = 箱[o + (q & 2 ? 4 : 1)], z = q & 4 ? 箱[o + 5] : 箱[o + 2] - 下;
      const w = m[3] * x + m[7] * y + m[11] * z + m[15] || 1;
      const cx = (m[0] * x + m[4] * y + m[8] * z + m[12]) / w, cy = (m[1] * x + m[5] * y + m[9] * z + m[13]) / w;
      if (cx < -1) l++; else if (cx > 1) r++;
      if (cy < -1) d++; else if (cy > 1) u++;
    }
    return l === 8 || r === 8 || d === 8 || u === 8;
  };
  const Z = (r, c) => { let z = 0; for (let q = 0; q < 15; q++) { z |= ((c >> q) & 1) << (2 * q); z |= ((r >> q) & 1) << (2 * q + 1); } return z >>> 0; };
  const 選 = {}, 内訳 = {};
  let 見た = 0;
  const 訪 = (d, r, c) => {
    if (r >= 木.行[d] || c >= 木.列[d]) return;
    const k = r * 木.列[d] + c;
    見た++;
    if (外(木.箱[d], k * 6)) return;
    const N = Bn << d;
    let sv = 1;
    for (let t = 2; t <= 木.段の最大 && t * (木.k || 1) <= N; t *= 2) { const E = 木.誤差[t] && 木.誤差[t][d]; if (!E || !(E[k] <= K.許z)) break; sv = t; }
    if (d > 0 && N / sv > Bn) { 訪(d - 1, r * 2, c * 2); 訪(d - 1, r * 2, c * 2 + 1); 訪(d - 1, r * 2 + 1, c * 2); 訪(d - 1, r * 2 + 1, c * 2 + 1); return; }
    let ds = 0; while ((Bn << ds) < Math.max(Bn, (木.k || 1) * sv)) ds++;
    const kk = 1 << (d - ds);
    (選[sv] || (選[sv] = [])).push(Z(r, c) * kk * kk, kk * kk);
    内訳[sv] = (内訳[sv] || 0) + 1;
  };
  for (let r = 0; r < 木.行[木.D]; r++) for (let c = 0; c < 木.列[木.D]; c++) 訪(木.D, r, c);
  gl.useProgram(T.prog);
  gl.uniformMatrix4fv(T.uMVP, false, mat);
  gl.uniform2f(T.uGridMul, 1 / I.升W, 1 / I.升H);
  gl.uniform2f(T.uVerts, T.nc, T.nr); gl.uniform2f(T.uCells, T.nc - 1, T.nr - 1);
  gl.uniform1f(T.uMask, T.外あり ? 1 : 0);
  gl.uniform1f(T.uSkirt, 下);
  { const u = I.下地 || [0, 0, 0, 0]; gl.uniform4f(T.uUnder, u[0], u[1], u[2], u[3]); }
  gl.uniform4f(T.uShade, I.強 > 0 ? 1 : 0, I.強 || 0, 0, 1);
  gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, T.colTex); gl.uniform1i(T.uColTex, 0);
  gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, T.shTex); gl.uniform1i(T.uShTex, 1);
  // 頂点の並びは位置だけ（色は画像から）。使わない並びは切る（描いた後に元へ戻す）
  if (G.aCol !== T.aPos) gl.disableVertexAttribArray(G.aCol);
  if (G.aPos !== T.aPos) gl.disableVertexAttribArray(G.aPos);
  gl.enableVertexAttribArray(T.aPos);
  let 面 = 0, 描いた回数 = 0;
  for (const sk of Object.keys(選)) {
    const sv = +sk, 鍵 = L.基 + '|' + sv;
    let B = S.物[鍵];
    if (!B) {
      const D = K.用意(sv);
      if (!D || !D.位置) continue;
      B = S.物[鍵] = { pos: gl.createBuffer(), idx: gl.createBuffer(), 位置: D.位置 };
      gl.bindBuffer(gl.ARRAY_BUFFER, B.pos); gl.bufferData(gl.ARRAY_BUFFER, D.pos4, gl.STATIC_DRAW);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, B.idx); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, D.idx, gl.STATIC_DRAW);
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, B.pos); gl.vertexAttribPointer(T.aPos, 4, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, B.idx);
    const 列 = 選[sk], 範 = [], 末 = B.位置.length - 1;
    for (let q = 0; q < 列.length; q += 2) { const z0 = Math.min(列[q], 末), z1 = Math.min(列[q] + 列[q + 1], 末); const a0 = B.位置[z0], a1 = B.位置[z1]; if (a1 > a0) 範.push([a0, a1]); }
    範.sort((x, y) => x[0] - y[0]);
    let a0 = -1, a1 = -1;
    const 描く = () => { if (a0 >= 0 && a1 > a0) { gl.drawElements(gl.TRIANGLES, a1 - a0, gl.UNSIGNED_INT, a0 * 4); 描いた回数++; 面 += (a1 - a0) / 3; } a0 = -1; a1 = -1; };
    for (const [x0, x1] of 範) { if (a0 >= 0 && x0 <= a1) a1 = Math.max(a1, x1); else { 描く(); a0 = x0; a1 = x1; } }
    描く();
  }
  // 元の描き方へ戻す（崖の壁・等高線は元の描き方で描く）
  if (G.aPos !== T.aPos) gl.disableVertexAttribArray(T.aPos);
  gl.useProgram(G.prog);
  gl.enableVertexAttribArray(G.aPos); gl.enableVertexAttribArray(G.aCol);
  gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, null); gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, null);
  return { 面: Math.round(面), 見た枝: 見た, 段ごとの枝: 内訳, 描いた回数, 画像: true };
}

// 描く。mat は列優先の16要素（makeProjMatrix が返す物）
// 【canvas の大きさ】変わったときだけ代入する（毎回代入すると中身が消えて点滅する）
// opts.細 … true なら止まっているときの細かい地形（G.細）で地面を描き、崖の壁だけ粗い方の頂点の [壁から, 壁から+壁数) を描く
function terrainGLDraw(G, mat, cw, ch, dpr, opts) {
  if (!G || !G.gl || !G.数) return 0;
  const _細 = !!(opts && opts.細 && ((opts.細段 && (opts.細段.idx || opts.細段.塊ごと)) || (G.細 && G.細.数)));
  const gl = G.gl, cv = gl.canvas;
  const w = Math.max(1, Math.round(cw * (dpr || 1)));
  const h = Math.max(1, Math.round(ch * (dpr || 1)));
  if (cv.width !== w) cv.width = w;
  if (cv.height !== h) cv.height = h;
  gl.viewport(0, 0, w, h);
  gl.clearColor(0, 0, 0, 0);
  gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
  gl.enable(gl.DEPTH_TEST);
  gl.depthFunc(gl.LEQUAL);
  // 【裏面を落とさない】地下から見ると回り方が反転する。2D 版も裏表を見ていない
  gl.disable(gl.CULL_FACE);
  gl.useProgram(G.prog);
  gl.uniformMatrix4fv(G.uMVP, false, mat);
  // opts.下地 … [r, g, b, 地形の割合]（0〜1）。渡さなければ従来（そのままの色・canvas の CSS opacity で透かす）
  { const u = (opts && opts.下地) || [0, 0, 0, 0]; if (G.uUnder) gl.uniform4f(G.uUnder, u[0], u[1], u[2], u[3]); }
  if (G.uShade) gl.uniform4f(G.uShade, 0, 0, 0, 1);
  gl.bindBuffer(gl.ARRAY_BUFFER, G.bufPos);
  gl.enableVertexAttribArray(G.aPos);
  gl.vertexAttribPointer(G.aPos, 3, gl.FLOAT, false, 0, 0);
  gl.bindBuffer(gl.ARRAY_BUFFER, G.bufCol);
  gl.enableVertexAttribArray(G.aCol);
  gl.vertexAttribPointer(G.aCol, 4, gl.UNSIGNED_BYTE, true, 0, 0);
  // 等高線を地面の上に描くので、地面をほんの少しだけ奥へずらす（同じ深さで線がちらつかないように）
  const _線 = G.線数 > 0;
  if (_線) { gl.enable(gl.POLYGON_OFFSET_FILL); gl.polygonOffset(1, 2); }
  if (_細) {
    const F = G.細;
    const _段 = !!(opts.細段 && (opts.細段.idx || opts.細段.塊ごと));
    if (!_段) {
      gl.bindBuffer(gl.ARRAY_BUFFER, F.bufPos); gl.vertexAttribPointer(G.aPos, 3, gl.FLOAT, false, 0, 0);
      gl.bindBuffer(gl.ARRAY_BUFFER, F.bufCol); gl.vertexAttribPointer(G.aCol, 4, gl.UNSIGNED_BYTE, true, 0, 0);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, F.bufIdx);
    }
    // opts.面陰 = { 強, 平, 幅, 光:[x,y,z] } … 細かい地形だけ面ごとの傾きで陰影（色は陰影を掛けていない地の色で送ってある）
    const _面陰 = !!(opts.面陰 && G.面陰 && G.uShade);
    if (_面陰) { const o = opts.面陰; gl.uniform4f(G.uShade, 1, o.強, o.平, o.幅); gl.uniform3f(G.uLight, o.光[0], o.光[1], o.光[2]); }
    if (_段) G.細描いた = (opts.細段.塊ごと && G.画像 && G.画像.版 != null) ? _tglDrawFineTexChunks(gl, G, opts.細段, mat) : _tglDrawFineLod(gl, G, opts.細段, mat);
    else { gl.drawElements(gl.TRIANGLES, F.数, gl.UNSIGNED_INT, 0); G.細描いた = { 面: F.数 / 3, 段: 1, 塊: 1, 全塊: 1 }; }
    if (_面陰) gl.uniform4f(G.uShade, 0, 0, 0, 1);
    if (opts.壁数 > 0) {
      gl.bindBuffer(gl.ARRAY_BUFFER, G.bufPos); gl.vertexAttribPointer(G.aPos, 3, gl.FLOAT, false, 0, 0);
      gl.bindBuffer(gl.ARRAY_BUFFER, G.bufCol); gl.vertexAttribPointer(G.aCol, 4, gl.UNSIGNED_BYTE, true, 0, 0);
      gl.drawArrays(gl.TRIANGLES, opts.壁から || 0, opts.壁数);
    }
  } else gl.drawArrays(gl.TRIANGLES, 0, G.数);
  if (_線) {
    gl.disable(gl.POLYGON_OFFSET_FILL);
    // 【等高線は奥行きの判定つき・2026-11-29 ユーザー報告「スクロール中に建屋を後ろにある等高線が透過するのは違うだろ」】
    //   山の裏側の線は山に隠れる。半透明なので重ね塗り（色はあらかじめ不透明度を掛けた値）・奥行きは書かない
    gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); gl.depthMask(false);
    gl.bindBuffer(gl.ARRAY_BUFFER, G.bufLinePos);
    gl.vertexAttribPointer(G.aPos, 3, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, G.bufLineCol);
    gl.vertexAttribPointer(G.aCol, 4, gl.UNSIGNED_BYTE, true, 0, 0);
    gl.drawArrays(gl.LINES, 0, G.線数);
    gl.depthMask(true); gl.disable(gl.BLEND);
  }
  return _細 ? ((G.細 && G.細.数) || (G.細描いた && G.細描いた.面 * 3) || 1) : G.数;
}

// 等高線（線分の列）を送る。pos は Float32Array（線分ごとに x,y,z ×2）、col は Uint8Array（r,g,b,a ×2・不透明度を掛けた値）
// 版が同じなら送り直さない。線分が無ければ空にする（描かない）
function terrainGLUploadLines(G, pos, col, 版) {
  if (!G || !G.gl) return false;
  if (版 != null && G.線版 === 版) return true;
  const gl = G.gl;
  if (!G.bufLinePos) { G.bufLinePos = gl.createBuffer(); G.bufLineCol = gl.createBuffer(); }
  if (pos && pos.length) {
    gl.bindBuffer(gl.ARRAY_BUFFER, G.bufLinePos); gl.bufferData(gl.ARRAY_BUFFER, pos, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, G.bufLineCol); gl.bufferData(gl.ARRAY_BUFFER, col, gl.STATIC_DRAW);
    G.線数 = (pos.length / 3) | 0;
  } else G.線数 = 0;
  G.線版 = 版;
  return true;
}

function terrainGLClear(G) {
  if (!G || !G.gl) return;
  const gl = G.gl;
  gl.clearColor(0, 0, 0, 0);
  gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
}

// quad の列から頂点を作る（面ごとに三角形2つ＝6頂点。共有しない）
// 色は 色を決める(q, 隅) → [r,g,b] を呼ぶ。隅は 0..3（q の p0..p3 の順）
// 【段階1】隅によらず同じ色を返せば**いまの canvas 2D と同じ見た目**（面ごとに単色）。
// 【段階2】隅ごとに違う色を返せば GPU が補間して**滑らか**になる。
function terrainGLBuild(quads, 色を決める) {
  const n = quads.length;
  const pos = new Float32Array(n * 6 * 3);
  const col = new Uint8Array(n * 6 * 4);
  let pi = 0, ci = 0;
  const 置 = (x, y, z, c) => {
    pos[pi++] = x; pos[pi++] = y; pos[pi++] = z;
    col[ci++] = c[0]; col[ci++] = c[1]; col[ci++] = c[2]; col[ci++] = 255;
  };
  for (let i = 0; i < n; i++) {
    const q = quads[i];
    const c0 = 色を決める(q, 0), c1 = 色を決める(q, 1);
    const c2 = 色を決める(q, 2), c3 = 色を決める(q, 3);
    // 三角形1: p0 p1 p2
    置(q.x0, q.y0, q.z0, c0); 置(q.x1, q.y1, q.z1, c1); 置(q.x2, q.y2, q.z2, c2);
    // 三角形2: p0 p2 p3
    置(q.x0, q.y0, q.z0, c0); 置(q.x2, q.y2, q.z2, c2); 置(q.x3, q.y3, q.z3, c3);
  }
  return { pos, col, 頂点: n * 6 };
}

// ══ 色ピッキング・2026-11-24 ══
// 【なぜ要るか】WebGL のキャンバスは1枚の絵なので、SVG の pointer-events が使えない。
//   面ごとの id を色として描いて、マウスの下の 1px を読めば「どの面か」が分かる。
//   Fusion360・Onshape・SketchUp も同じやり方。
// 【readPixels は GPU を待つ】同期処理なので mousemove ごとに呼ぶと逆に重い。
//   呼ぶ側が **rAF で1フレーム1回**に間引くこと。
// 【x, y は canvas の画素】左上原点。WebGL は左下原点なので中で直す。
// 戻り: 読んだ色 [r,g,b,a]（id に直すのは呼ぶ側）。読めなければ null
function terrainGLReadPixel(G, x, y) {
  if (!G || !G.gl) return null;
  const gl = G.gl, cv = gl.canvas;
  const px = Math.max(0, Math.min(cv.width - 1, Math.round(x)));
  const py = Math.max(0, Math.min(cv.height - 1, Math.round(cv.height - 1 - y)));
  const buf = new Uint8Array(4);
  gl.readPixels(px, py, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, buf);
  return [buf[0], buf[1], buf[2], buf[3]];
}
// id（1以上の整数）と色の相互変換。0 は「何も無い」
function glIdToColor(id) { return [(id >> 16) & 255, (id >> 8) & 255, id & 255]; }
function glColorToId(c) { return c ? ((c[0] << 16) | (c[1] << 8) | c[2]) : 0; }
// ══ 道路・水面の塗りを GPU の「型抜き」（ステンシル）で描く・2026-11-30 ══
// 【なぜ】canvas 2D の塗りは**毎コマ**全部の点（広い範囲で約5万5千点・4千面）を写して塗り直していた。
//   回転のたびに約50ms かかり、回転が重い一番の原因だった（実測: 塗りを切ると 1コマ 71ms → 17ms）。
//   形は地面に乗せた時点で決まっている（カメラに依らない）ので、**GPU に1回だけ送り、毎コマは行列だけ**にする。
// 【外部の道具を使わない】多角形を三角形に割らずに塗る昔からの方法（型抜き）:
//   ① 輪ごとに「最初の点を要にした扇」の三角形を描き、色は書かずに**型（ステンシル）だけ数える**
//      （表向きの三角形は +1・裏向きは -1）。点の上を通る回数＝巻き数になる。
//   ② 面を覆う箱を描き、**型が 0 でない所だけ**色を塗り、ついでに型を 0 に戻す。
//   canvas 2D の nonzero と同じ結果になる（自己交差・凹形・穴も同じ規則）。
// 【穴は向きで抜く】外側の輪と穴の輪を逆向きにそろえておけば、穴の中は +1-1=0 で塗られない
//   （evenodd の面も nonzero と同じ結果になる＝1つの規則で描ける）。
// 【同じ色が続く面はまとめて1回】色はすべて不透明なので、重なっても結果は変わらない。
//   向きをそろえているので重なった所は +2 になり、打ち消し合って穴になることもない。
// 【範囲の形で切る】切りの輪は型の一番上のビット（0x80）に描き、塗りの判定で「上のビットが立っていて、
//   下の7ビットが 0 でない」＝ (0x80 < 型) を1回の比較で見る。
// 【重なり順】地面の上に、奥行きを見ずに重ねる（いまの canvas 2D の層と同じ）。
//   半透明は canvas 要素の CSS opacity（地面と同じ 0.7）＝合成の仕方も今までと同じ。
// 【山で隠す・2026-12-06 ユーザー指摘「建物だけ設定できるようにするなよ。…ほかの道路とかも透けるようにするなよ。
//   トンネルのように中身を通るものは透けないと何も見えないだろ」】設定「山の向こう（3次元図）」が山で隠すのとき:
//   ① 地面の三角形を**奥行きだけ**先に書く（groundPaintGLUploadHide で送った「地面」）
//   ② 型は今までどおり扇で数える（奥行きを見ない＝塗る範囲は今までと同じ）
//   ③ 塗る（被せ）を、箱でなく**面の下の地面の升目（被せの三角形）**で描き、奥行きを比べる。升目の頂点の高さは面と同じ高さの引き方
//      （道路は道路の高さ・その他は地面）なので、升目の奥行き＝面のその所の奥行き。手前の山に隠れる所は奥行きで落ちる。
//      扇の三角形は面の端から端へ渡る弦なので奥行きに使えない（山の中を通る）＝被せを別に持つ理由。
//   ④ 被せで塗れなかった所の型は箱で 0 に戻す（次の束に残さない）
//   トンネルの破線（透かす: true の面）は山の中を通るので、これまでどおり奥行きを見ずに塗る＝山越しに見える。
//   地面は、面の下では面の高さより上に出ないよう**先に下げてある**（App 側）。面が地面に埋もれて自分の地面に隠れることは無い。
const GPGL_VS = [
  'attribute vec3 aPos;',
  'uniform mat4 uMVP;',
  // uDown … 山で隠すときの地面（奥行きだけ書く三角形）を下へずらす量（グリッドpx）。塗りは 0
  'uniform float uDown;',
  'void main() { gl_Position = uMVP * vec4(aPos.x, aPos.y, aPos.z - uDown, 1.0); }',
].join('\n');
const GPGL_FS = [
  'precision mediump float;',
  'uniform vec4 uCol;',
  'void main() { gl_FragColor = uCol; }',
].join('\n');

// WebGL を用意する（型＝ステンシル付き）。使えなければ null か { gl:null, 失敗 }（呼ぶ側が canvas 2D に落ちる）
function groundPaintGLCreate(canvas) {
  if (!canvas || typeof canvas.getContext !== 'function') return null;
  let gl = null;
  try {
    // 縁の滑らかさは canvas 2D と同じにするため既定で入れる（window.__GROUND_PAINT_GL_AA = false で切る）
    const _aa = !(typeof window !== 'undefined' && window.__GROUND_PAINT_GL_AA === false);
    // 奥行きの入れ物は山で隠すときに使う（window.__GROUND_PAINT_GL_DEPTH = false で持たない＝山で隠せない）
    const _dp = !(typeof window !== 'undefined' && window.__GROUND_PAINT_GL_DEPTH === false);
    const o = { alpha: true, antialias: _aa, depth: _dp, stencil: true, premultipliedAlpha: true };
    gl = canvas.getContext('webgl', o) || canvas.getContext('experimental-webgl', o);
  } catch (e) { return null; }
  if (!gl) return null;
  const at = gl.getContextAttributes && gl.getContextAttributes();
  if (!at || !at.stencil) return { gl: null, 失敗: '型（ステンシル）が使えない' };
  let prog;
  try {
    const vs = _tglShader(gl, gl.VERTEX_SHADER, GPGL_VS);
    const fs = _tglShader(gl, gl.FRAGMENT_SHADER, GPGL_FS);
    prog = gl.createProgram();
    gl.attachShader(prog, vs); gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    gl.deleteShader(vs); gl.deleteShader(fs);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error('リンク: ' + gl.getProgramInfoLog(prog));
  } catch (e) {
    return { gl: null, 失敗: String(e && e.message).slice(0, 120) };
  }
  return {
    gl, prog,
    aPos: gl.getAttribLocation(prog, 'aPos'),
    uMVP: gl.getUniformLocation(prog, 'uMVP'),
    uCol: gl.getUniformLocation(prog, 'uCol'),
    uDown: gl.getUniformLocation(prog, 'uDown'),
    奥行きあり: !!at.depth,
    // 粗い地形用と細かい地形用の2つ（止める・動かすで行き来しても送り直さない）
    口: {},
  };
}

// 色の文字列 → [r,g,b]（0..1）。読めなければ null
function _gpglColor(c) {
  const s = String(c == null ? '' : c).trim();
  let m = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.exec(s);
  if (m) {
    const h = m[1].length === 3 ? m[1].split('').map(x => x + x).join('') : m[1];
    return [parseInt(h.slice(0, 2), 16) / 255, parseInt(h.slice(2, 4), 16) / 255, parseInt(h.slice(4, 6), 16) / 255];
  }
  m = /^rgba?\(([^)]+)\)$/i.exec(s);
  if (m) {
    const a = m[1].split(',').map(x => parseFloat(x));
    if (a.length >= 3 && a.slice(0, 3).every(Number.isFinite)) return [a[0] / 255, a[1] / 255, a[2] / 255];
  }
  return null;
}

// 塗る面の列から頂点を作る（カメラに依らない＝地面に乗せ直したときだけ呼ぶ）
//   面ら … [{ 輪ら: [[{x,y,z}...], ...]（先頭が外側・残りが穴）, 色 }]
//   切り … 範囲の形の輪 [{x,y,z}...]（無ければ null）
// 戻り: { pos: Float32Array, 束: [{色:[r,g,b], s0, sN, c0, cN, 面}], 切り: {s0,sN}|null, 箱: [x0,y0,z0,x1,y1,z1], 三角形, 読めない色 }
//   色が読めない面は飛ばさず、読めない数を返す（呼ぶ側が canvas 2D に落とす判断に使う）
function groundPaintGLBuild(面ら, 切り) {
  // 輪の符号付き面積（x,y 平面）
  const 面積 = (R) => { let a = 0; for (let i = 0, n = R.length; i < n; i++) { const p = R[i], q = R[(i + 1) % n]; a += p.x * q.y - q.x * p.y; } return a; };
  let 点 = 0;
  const 輪の点 = (R) => (R && R.length >= 3) ? R.length : 0;
  for (const f of 面ら) for (const R of f.輪ら) { const n = 輪の点(R); if (n) 点 += (n - 2) * 3; }
  if (切り) { const n = 輪の点(切り); if (n) 点 += (n - 2) * 3; }
  点 += 面ら.length * 36;   // 面ごとに箱を足すとしても足りる大きさ（実際は束ごと）
  // 縁の線（継ぎ目隠し＝canvas 2D の stroke と同じ役目）: 辺ごとに2点
  for (const f of 面ら) for (const R of f.輪ら) { const n = 輪の点(R); if (n) 点 += n * 2; }
  const pos = new Float32Array(点 * 3);
  let w = 0;
  const 置 = (x, y, z) => { pos[w++] = x; pos[w++] = y; pos[w++] = z; };
  // 扇: 向きを dir（+1 そのまま／-1 逆順）でそろえて (p0, pi, pi+1)
  const 扇 = (R, dir) => {
    const n = R.length;
    const at = (k) => R[dir > 0 ? k : (n - k) % n];
    const p0 = at(0);
    for (let k = 1; k < n - 1; k++) {
      const a = at(k), b = at(k + 1);
      置(p0.x, p0.y, p0.z); 置(a.x, a.y, a.z); 置(b.x, b.y, b.z);
    }
  };
  const 全箱 = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  const 箱を足す = (B, R) => {
    for (const p of R) {
      if (p.x < B[0]) B[0] = p.x; if (p.y < B[1]) B[1] = p.y; if (p.z < B[2]) B[2] = p.z;
      if (p.x > B[3]) B[3] = p.x; if (p.y > B[4]) B[4] = p.y; if (p.z > B[5]) B[5] = p.z;
    }
  };
  // 箱（36頂点）。面の点の写しはこの箱の写しの中に必ず入る
  const 箱を描く = (B) => {
    const [x0, y0, z0, x1, y1, z1] = B;
    const v = [[x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0], [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]];
    const F = [[0, 1, 2, 3], [4, 5, 6, 7], [0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7]];
    for (const [a, b, c, d] of F) { for (const k of [a, b, c, a, c, d]) 置(v[k][0], v[k][1], v[k][2]); }
  };
  let 切り範囲 = null;
  if (切り && 輪の点(切り)) {
    const s0 = w / 3; 扇(切り, 1); 切り範囲 = { s0, sN: w / 3 - s0 };
  }
  const 束 = [];
  let 読めない色 = 0, 三角形 = 0;
  let i = 0;
  while (i < 面ら.length) {
    const 色文字 = 面ら[i].色, 透 = !!面ら[i].透かす;
    let j = i;
    // 同じ色でも、透かす面（トンネルの破線）とそうでない面は別の束（山で隠すとき塗り方が違う）
    while (j < 面ら.length && 面ら[j].色 === 色文字 && !!面ら[j].透かす === 透) j++;
    const 色 = _gpglColor(色文字);
    if (!色) { 読めない色 += j - i; i = j; continue; }
    const s0 = w / 3;
    const B = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
    for (let k = i; k < j; k++) {
      const f = 面ら[k];
      // 外側の輪は正の向き・穴は負の向きにそろえる（穴の中は +1-1=0 で塗られない）
      f.輪ら.forEach((R, ri) => {
        if (!輪の点(R)) return;
        const s = 面積(R) >= 0 ? 1 : -1;
        if (ri === 0) { 扇(R, s); 箱を足す(B, R); }
        else 扇(R, -s);
      });
    }
    const sN = w / 3 - s0;
    三角形 += sN / 3;
    if (sN > 0 && Number.isFinite(B[0])) {
      const c0 = w / 3; 箱を描く(B); const cN = w / 3 - c0;
      // 縁の線（外側も穴も。canvas 2D は面のパス全体をなぞっている）
      const l0 = w / 3;
      for (let k = i; k < j; k++) for (const R of 面ら[k].輪ら) {
        const n = 輪の点(R); if (!n) continue;
        for (let q = 0; q < n; q++) { const a = R[q], b = R[(q + 1) % n]; 置(a.x, a.y, a.z); 置(b.x, b.y, b.z); }
      }
      const lN = w / 3 - l0;
      束.push({ 色, s0, sN, c0, cN, l0, lN, 面: j - i, 面0: i, 面N: j, 透かす: 透 });
      for (let q = 0; q < 3; q++) { if (B[q] < 全箱[q]) 全箱[q] = B[q]; if (B[q + 3] > 全箱[q + 3]) 全箱[q + 3] = B[q + 3]; }
    }
    i = j;
  }
  return { pos: pos.subarray(0, w), 束, 切り: 切り範囲, 箱: 全箱, 三角形, 読めない色 };
}

// 頂点を送る（口＝'粗' か '細'。版が同じなら送らない）
function groundPaintGLUpload(G, 口, built, 版) {
  if (!G || !G.gl) return false;
  const gl = G.gl;
  const S = G.口[口] || (G.口[口] = { buf: gl.createBuffer(), 版: null });
  if (版 != null && S.版 === 版) { G.送った = false; return true; }
  gl.bindBuffer(gl.ARRAY_BUFFER, S.buf);
  gl.bufferData(gl.ARRAY_BUFFER, built.pos, gl.STATIC_DRAW);
  S.束 = built.束; S.切り = built.切り; S.版 = 版; S.箱 = built.箱;
  G.送った = true;
  return true;
}

// 山で隠すための「被せ」と「地面」を送る（口ごと。版が同じなら送らない）
//   H … { 被せ: Float32Array（三角形ごとに3頂点の x,y,高さ＝面と同じグリッド空間）, 範囲: [[始め, 頂点数], …]（S.束 と同じ順・同じ数）,
//         地面: Float32Array（三角形・奥行きだけに使う） }
function groundPaintGLUploadHide(G, 口, H, 版) {
  if (!G || !G.gl || !H) return false;
  const gl = G.gl;
  const S = G.口[口];
  if (!S) return false;
  if (版 != null && S.隠す版 === 版) return true;
  if (!S.被せbuf) S.被せbuf = gl.createBuffer();
  if (!S.地面buf) S.地面buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, S.被せbuf);
  gl.bufferData(gl.ARRAY_BUFFER, H.被せ || new Float32Array(0), gl.STATIC_DRAW);
  gl.bindBuffer(gl.ARRAY_BUFFER, S.地面buf);
  gl.bufferData(gl.ARRAY_BUFFER, H.地面 || new Float32Array(0), gl.STATIC_DRAW);
  S.被せ範囲 = H.範囲 || [];
  S.地面頂点 = H.地面 ? Math.floor(H.地面.length / 3) : 0;
  S.被せ頂点 = H.被せ ? Math.floor(H.被せ.length / 3) : 0;
  S.隠す版 = 版;
  return true;
}

// 描く。mat は列優先の16要素（makeProjMatrix が返す物・地面と同じ行列）。戻りは描いた束の数（0＝描いていない）
// opts.縁 … true なら面の縁を同じ色の 1px の線でなぞる（canvas 2D の継ぎ目隠しと同じ役目。
//   細い道路が画素より細くても最低 1px で見える。なぞらないと細い道が途切れて薄く見える）
function groundPaintGLDraw(G, 口, mat, cw, ch, dpr, opts) {
  const _縁 = !(opts && opts.縁 === false);
  if (!G || !G.gl) return 0;
  const S = G.口[口];
  if (!S || !S.束) return 0;
  const gl = G.gl, cv = gl.canvas;
  const w = Math.max(1, Math.round(cw * (dpr || 1)));
  const h = Math.max(1, Math.round(ch * (dpr || 1)));
  if (cv.width !== w) cv.width = w;
  if (cv.height !== h) cv.height = h;
  gl.viewport(0, 0, w, h);
  gl.clearColor(0, 0, 0, 0);
  gl.clearStencil(0);
  gl.stencilMask(0xFF);
  // 山で隠す（opts.隠す＝{ 下げ: 地面を下げる量（グリッドpx） }）。被せと地面を送ってあり、奥行きの入れ物があるときだけ
  const 隠す = !!(opts && opts.隠す && G.奥行きあり && S.被せbuf && S.地面buf && S.地面頂点 > 0 && Array.isArray(S.被せ範囲) && S.被せ範囲.length === S.束.length);
  G.隠した = 隠す;
  if (隠す) { gl.clearDepth(1); gl.depthMask(true); gl.clear(gl.COLOR_BUFFER_BIT | gl.STENCIL_BUFFER_BIT | gl.DEPTH_BUFFER_BIT); }
  else gl.clear(gl.COLOR_BUFFER_BIT | gl.STENCIL_BUFFER_BIT);
  if (!S.束.length) return 0;
  gl.disable(gl.DEPTH_TEST);
  gl.disable(gl.CULL_FACE);
  gl.disable(gl.BLEND);
  gl.useProgram(G.prog);
  gl.uniformMatrix4fv(G.uMVP, false, mat);
  if (G.uDown) gl.uniform1f(G.uDown, 0);
  gl.enableVertexAttribArray(G.aPos);
  const 入れ物 = (buf) => { gl.bindBuffer(gl.ARRAY_BUFFER, buf); gl.vertexAttribPointer(G.aPos, 3, gl.FLOAT, false, 0, 0); };
  if (隠す) {
    // ① 地面の奥行きだけ書く（色・型は書かない）。少し下げる（奥行きの精度の分）
    gl.colorMask(false, false, false, false);
    gl.disable(gl.STENCIL_TEST);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LESS);
    gl.depthMask(true);
    if (G.uDown) gl.uniform1f(G.uDown, +(opts.隠す.下げ) || 0);
    入れ物(S.地面buf);
    gl.drawArrays(gl.TRIANGLES, 0, S.地面頂点);
    if (G.uDown) gl.uniform1f(G.uDown, 0);
    gl.depthMask(false);
    gl.disable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
  }
  gl.enable(gl.STENCIL_TEST);
  入れ物(S.buf);
  gl.frontFace(gl.CCW);
  // opts.切りなし … 検査の陽性対照（範囲の形で切らない）。製品は立てない
  const 切り = (opts && opts.切りなし) ? null : S.切り;
  if (切り) {
    // 範囲の形を上のビットへ（通るたびに反転＝偶奇。単純な輪なら nonzero と同じ）
    gl.colorMask(false, false, false, false);
    gl.stencilMask(0x80);
    gl.stencilFunc(gl.ALWAYS, 0, 0xFF);
    gl.stencilOp(gl.KEEP, gl.KEEP, gl.INVERT);
    gl.drawArrays(gl.TRIANGLES, 切り.s0, 切り.sN);
  }
  for (let bi = 0; bi < S.束.length; bi++) {
    const k = S.束[bi];
    // 山で隠すときは、透かす束（トンネルの破線）でなければ被せで塗る
    const 被 = 隠す && !k.透かす ? S.被せ範囲[bi] : null;
    // ① 型を数える（下の7ビット。表向き +1・裏向き -1）。奥行きは見ない
    gl.colorMask(false, false, false, false);
    gl.stencilMask(0x7F);
    gl.stencilFunc(gl.ALWAYS, 0, 0xFF);
    gl.stencilOpSeparate(gl.FRONT, gl.KEEP, gl.KEEP, gl.INCR_WRAP);
    gl.stencilOpSeparate(gl.BACK, gl.KEEP, gl.KEEP, gl.DECR_WRAP);
    gl.drawArrays(gl.TRIANGLES, k.s0, k.sN);
    // ② 型が 0 でない所だけ塗り、型を 0 に戻す（通らなかった所も戻す＝次の束に残さない）
    gl.colorMask(true, true, true, true);
    if (切り) gl.stencilFunc(gl.LESS, 0x80, 0xFF);
    else gl.stencilFunc(gl.NOTEQUAL, 0, 0x7F);
    gl.uniform4f(G.uCol, k.色[0], k.色[1], k.色[2], 1);
    if (被 && 被[1] > 0) {
      // 被せ（面の下の升目）で塗る。奥行きで落ちた所は塗らない。塗った所の型は 0 に戻す（升目が重なっても1回だけ塗る）
      gl.stencilOp(gl.KEEP, gl.KEEP, gl.ZERO);
      gl.enable(gl.DEPTH_TEST);
      入れ物(S.被せbuf);
      gl.drawArrays(gl.TRIANGLES, 被[0], 被[1]);
      gl.disable(gl.DEPTH_TEST);
      入れ物(S.buf);
      // 残った型（山に隠れた所・被せの外）を箱で 0 に戻す（色は書かない）
      gl.colorMask(false, false, false, false);
      gl.stencilFunc(gl.ALWAYS, 0, 0xFF);
      gl.stencilOp(gl.ZERO, gl.ZERO, gl.ZERO);
      gl.drawArrays(gl.TRIANGLES, k.c0, k.cN);
      gl.colorMask(true, true, true, true);
    } else {
      gl.stencilOp(gl.ZERO, gl.ZERO, gl.ZERO);
      gl.drawArrays(gl.TRIANGLES, k.c0, k.cN);
    }
    // ③ 縁の線（範囲の形の中だけ＝上のビットだけを見る。型は書き換えない）。山で隠すときは奥行きも比べる（透かす束は比べない）
    if (_縁 && k.lN > 0) {
      if (切り) { gl.stencilFunc(gl.EQUAL, 0x80, 0x80); gl.stencilOp(gl.KEEP, gl.KEEP, gl.KEEP); }
      else gl.disable(gl.STENCIL_TEST);
      if (被) gl.enable(gl.DEPTH_TEST);
      gl.drawArrays(gl.LINES, k.l0, k.lN);
      if (被) gl.disable(gl.DEPTH_TEST);
      if (!切り) gl.enable(gl.STENCIL_TEST);
    }
  }
  gl.disable(gl.STENCIL_TEST);
  gl.disable(gl.DEPTH_TEST);
  gl.stencilMask(0xFF);
  return S.束.length;
}

function groundPaintGLClear(G) {
  if (!G || !G.gl) return;
  const gl = G.gl;
  gl.clearColor(0, 0, 0, 0);
  gl.clear(gl.COLOR_BUFFER_BIT);
}
