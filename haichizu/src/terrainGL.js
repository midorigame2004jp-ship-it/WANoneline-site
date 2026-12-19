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
  'uniform vec2 uFarMul;',     // 遠くの塊の絵（地面に貼る屋根の絵）の位置＝x/範囲の幅, y/範囲の高さ（2026-12-12）
  'varying vec4 vCol;',
  'varying vec3 vPos;',
  'varying vec2 vFar;',
  'void main() {',
  '  gl_Position = uMVP * vec4(aPos, 1.0);',
  '  vCol = aCol;',
  '  vPos = aPos;',
  '  vFar = aPos.xy * uFarMul;',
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
  'varying vec2 vFar;',
  'uniform vec4 uUnder;',
  'uniform vec4 uShade;',
  'uniform vec3 uLight;',
  'uniform vec4 uFar;',          // x: 遠くの塊の絵を貼るか・y,z: 範囲の幅・高さが塊の何個分か
  'uniform vec2 uFarN;',         // 塊の数（横・縦）
  'uniform sampler2D uFarTex;',  // 上から見た屋根の絵（色に不透明度を掛けた値）
  'uniform sampler2D uFarFlag;', // 塊ごとに絵を貼るか（1×1 画素＝1塊）
  'uniform vec3 uPaint;',        // x: 道路・水面の絵を重ねるか・y: その不透明度（道路・水面の層の CSS opacity と同じ 0.7）・z: 細かさの段の寄せ（負でくっきり）（2026-12-12）
  'uniform sampler2D uPhoto;',
  'uniform bool uShowPhoto;',
  'uniform sampler2D uPaintTex;', // 真上から見た道路・水面の絵（色に不透明度を掛けた値・位置は vFar と同じ）
  'uniform vec3 uPaint2;',       // 広い範囲の遠くの道路・水面の絵（段3d・2026-12-13）: x 重ねるか・y 不透明度・z 細かさの段の寄せ
  'uniform sampler2D uPaintTex2;', // 遠くの道路・水面を真上から見た絵（図に入れていない所だけ）
  'uniform sampler2D uPaintMask2;', // 図に入れたタイルの所（a が 1 の所は遠くの絵を重ねない）
  'uniform vec4 uCut;',          // 広い範囲の寄った所の細かい地面（段3c）: この四角（vFar の位置）の中は描かない。z <= x なら切らない
  'void main() {',
  '  if (uCut.z > uCut.x && vFar.x > uCut.x && vFar.x < uCut.z && vFar.y > uCut.y && vFar.y < uCut.w) discard;',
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
  '  if (uShowPhoto) { vec4 photo = texture2D(uPhoto, vFar); gl_FragColor.rgb = mix(gl_FragColor.rgb, photo.rgb, photo.a); }',
  '  if (uPaint2.x > 0.5 && texture2D(uPaintMask2, vFar).a < 0.5) { vec4 p2 = texture2D(uPaintTex2, vFar, uPaint2.z) * uPaint2.y; gl_FragColor = vec4(p2.rgb + gl_FragColor.rgb * (1.0 - p2.a), gl_FragColor.a); }',
  '  if (uPaint.x > 0.5) { vec4 pt = texture2D(uPaintTex, vFar, uPaint.z) * uPaint.y; gl_FragColor = vec4(pt.rgb + gl_FragColor.rgb * (1.0 - pt.a), gl_FragColor.a); }',
  '  #ifdef FAR_TEX',
  '  if (uFar.x > 0.5) {',
  '    vec2 fc = floor(vFar * uFar.yz);',
  '    float fl = texture2D(uFarFlag, (fc + 0.5) / uFarN).r;',
  '    if (fl > 0.5) { vec4 fr = texture2D(uFarTex, vFar); gl_FragColor = vec4(fr.rgb + gl_FragColor.rgb * (1.0 - fr.a), gl_FragColor.a); }',
  '  }',
  '  #endif',
  '}',
];
const TGL_FS = ['precision mediump float;', '#define FAR_TEX 1', ..._TGL_FS_BODY].join('\n');
const TGL_FS_FACE = ['#extension GL_OES_standard_derivatives : enable', 'precision highp float;', '#define FACE_SHADE 1', '#define FAR_TEX 1', ..._TGL_FS_BODY].join('\n');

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
  'uniform vec2 uFarMul;',
  'varying vec2 vG;',
  'varying vec2 vFar;',
  'void main() {',
  '  gl_Position = uMVP * vec4(aPos.xy, aPos.z - aPos.w * uSkirt, 1.0);',
  '  vG = aPos.xy * uGridMul;',
  '  vFar = aPos.xy * uFarMul;',
  '}',
].join('\n');
const TGL_TEX_FS = [
  'precision highp float;',
  'varying vec2 vG;',
  'varying vec2 vFar;',
  'uniform vec4 uFar;',
  'uniform vec2 uFarN;',
  'uniform sampler2D uFarTex;',
  'uniform sampler2D uFarFlag;',
  'uniform sampler2D uColTex;',
  'uniform sampler2D uShTex;',
  'uniform vec2 uVerts;',
  'uniform vec2 uCells;',
  'uniform float uMask;',
  'uniform vec4 uUnder;',
  'uniform vec4 uShade;',
  'uniform vec3 uPaint;',
  'uniform sampler2D uPhoto;',
  'uniform bool uShowPhoto;',
  'uniform sampler2D uPaintTex;',
  'uniform vec3 uPaint2;',
  'uniform sampler2D uPaintTex2;',
  'uniform sampler2D uPaintMask2;',
  'uniform vec4 uCut;',
  'void main() {',
  '  if (uCut.z > uCut.x && vFar.x > uCut.x && vFar.x < uCut.z && vFar.y > uCut.y && vFar.y < uCut.w) discard;',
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
  '  if (uShowPhoto) { vec4 photo = texture2D(uPhoto, vFar); gl_FragColor.rgb = mix(gl_FragColor.rgb, photo.rgb, photo.a); }',
  '  if (uPaint2.x > 0.5 && texture2D(uPaintMask2, vFar).a < 0.5) { vec4 p2 = texture2D(uPaintTex2, vFar, uPaint2.z) * uPaint2.y; gl_FragColor = vec4(p2.rgb + gl_FragColor.rgb * (1.0 - p2.a), gl_FragColor.a); }',
  '  if (uPaint.x > 0.5) { vec4 pt = texture2D(uPaintTex, vFar, uPaint.z) * uPaint.y; gl_FragColor = vec4(pt.rgb + gl_FragColor.rgb * (1.0 - pt.a), gl_FragColor.a); }',
  '  if (uFar.x > 0.5) {',
  '    vec2 fc = floor(vFar * uFar.yz);',
  '    float fl = texture2D(uFarFlag, (fc + 0.5) / uFarN).r;',
  '    if (fl > 0.5) { vec4 fr = texture2D(uFarTex, vFar); gl_FragColor = vec4(fr.rgb + gl_FragColor.rgb * (1.0 - fr.a), gl_FragColor.a); }',
  '  }',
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

// ══ 範囲の外の背景・2026-12-12 ユーザー指示「背景もやってみないとわからんからそれぞれ一旦実装してみろ。で、設定で変更できるようにしろ。
//   間違っても今の表示方法を失うことがないようにしろ」══
//   設定「範囲の外（3次元図）」が「出さない」以外のとき、範囲の地面より先に、範囲の外まで広がる平らな面を描く（色だけ／地理院タイルの地図）。
//   面は範囲の地面のいちばん低い高さに置く。上から見下ろす限り、面より上にある地面・崖・建物を面が隠すことはないので、
//   奥行きは使わず先に描くだけでよい（地面はその上に描く）。面の広さは画面の四隅を面に写した四角（呼ぶ側が決める）。
//   bg = { 色: [r,g,b]（0〜1）, 塗る: Float32Array（6頂点 × x,y,z,u,v）, 地図: [{ 点: Float32Array（6頂点 × x,y,z,u,v）, tex }] }
const TGL_BG_VS = [
  'attribute vec3 aPos;',
  'attribute vec2 aUV;',
  'uniform mat4 uMVP;',
  'varying vec2 vUV;',
  'void main() {',
  '  vec4 p = uMVP * vec4(aPos, 1.0);',
  '  gl_Position = vec4(p.xy / p.w, 0.0, 1.0);',   // 奥行きは使わない（範囲の深さの外でも切られない）
  '  vUV = aUV;',
  '}',
].join('\n');
const TGL_BG_FS = [
  'precision mediump float;',
  'varying vec2 vUV;',
  'uniform sampler2D uTex;',
  'uniform vec4 uCol;',
  'uniform float uUseTex;',
  'void main() {',
  '  if (uUseTex > 0.5) { vec4 t = texture2D(uTex, vUV); gl_FragColor = vec4(t.rgb, 1.0); }',
  '  else gl_FragColor = vec4(uCol.rgb, 1.0);',
  '}',
].join('\n');
function _tglBgProg(G) {
  if (G.背景 !== undefined) return G.背景;
  const gl = G.gl;
  G.背景 = null;
  try {
    const vs = _tglShader(gl, gl.VERTEX_SHADER, TGL_BG_VS), fs = _tglShader(gl, gl.FRAGMENT_SHADER, TGL_BG_FS);
    const prog = gl.createProgram();
    gl.attachShader(prog, vs); gl.attachShader(prog, fs); gl.linkProgram(prog);
    gl.deleteShader(vs); gl.deleteShader(fs);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) { gl.deleteProgram(prog); return null; }
    const u = (n) => gl.getUniformLocation(prog, n);
    G.背景 = { prog, aPos: gl.getAttribLocation(prog, 'aPos'), aUV: gl.getAttribLocation(prog, 'aUV'), uMVP: u('uMVP'), uTex: u('uTex'), uCol: u('uCol'), uUseTex: u('uUseTex'), buf: gl.createBuffer() };
  } catch (e) { G.背景 = null; }
  return G.背景;
}
// 地図のタイルの絵を、地面の描き方の入れ物に置く（地図の背景用）。戻り: 絵（失敗なら null）
function terrainGLMakeTexture(G, img) {
  if (!G || !G.gl || !img) return null;
  const gl = G.gl;
  try {
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.bindTexture(gl.TEXTURE_2D, null);
    return t;
  } catch (e) { return null; }
}
function terrainGLDeleteTexture(G, t) { if (G && G.gl && t) { try { G.gl.deleteTexture(t); } catch (e) { /* 消えている */ } } }
function _tglDrawBackground(gl, G, mat, bg) {
  const B = _tglBgProg(G);
  if (!B || !bg || !bg.塗る) return 0;
  const 地図 = bg.地図 || [];
  const all = new Float32Array(bg.塗る.length + 地図.reduce((a, q) => a + q.点.length, 0));
  all.set(bg.塗る, 0);
  let o = bg.塗る.length; for (const q of 地図) { all.set(q.点, o); o += q.点.length; }
  gl.disable(gl.DEPTH_TEST); gl.depthMask(false); gl.disable(gl.BLEND); gl.disable(gl.CULL_FACE);
  gl.useProgram(B.prog);
  gl.uniformMatrix4fv(B.uMVP, false, mat);
  gl.bindBuffer(gl.ARRAY_BUFFER, B.buf);
  gl.bufferData(gl.ARRAY_BUFFER, all, gl.DYNAMIC_DRAW);
  gl.enableVertexAttribArray(B.aPos); gl.vertexAttribPointer(B.aPos, 3, gl.FLOAT, false, 20, 0);
  if (B.aUV >= 0) { gl.enableVertexAttribArray(B.aUV); gl.vertexAttribPointer(B.aUV, 2, gl.FLOAT, false, 20, 12); }
  const c = bg.色 || [0.8, 0.8, 0.8];
  gl.uniform4f(B.uCol, c[0], c[1], c[2], 1);
  gl.uniform1f(B.uUseTex, 0);
  gl.drawArrays(gl.TRIANGLES, 0, bg.塗る.length / 5);
  let v = bg.塗る.length / 5, 枚 = 0;
  if (地図.length) {
    gl.uniform1f(B.uUseTex, 1); gl.uniform1i(B.uTex, 0); gl.activeTexture(gl.TEXTURE0);
    for (const q of 地図) { const n = q.点.length / 5; gl.bindTexture(gl.TEXTURE_2D, q.tex); gl.drawArrays(gl.TRIANGLES, v, n); v += n; 枚++; }
    gl.bindTexture(gl.TEXTURE_2D, null);
  }
  gl.disableVertexAttribArray(B.aPos); if (B.aUV >= 0) gl.disableVertexAttribArray(B.aUV);
  gl.depthMask(true);
  return 枚;
}

// ══ 遠くの塊を上から見た屋根の絵にして地面に貼る・2026-12-12 ユーザー指示「これも戻せるようにしたうえで実装してみろ」══
//   建物の層（solidsGL）で、塊の屋根を真上から見た絵を1枚に焼き（solidsGLFarTexBake）、地面の描き方へ渡す。
//   塊の中の建物が全部、画面で数画素未満に写るとき（呼ぶ側が塊ごとに決める＝印の絵）、地面の色の上に屋根の絵を重ねて描く。
//   建物の層はその塊を描かない。屋根は地面の高さに貼るので、建物の高さの分（数画素未満）だけ位置がずれる。
//   絵は版が同じなら送らない。印（塊ごとの 0/1）は変わったときだけ送る（数百バイト）
function terrainGLSetFarTex(G, px, size, 版) {
  if (!G || !G.gl) return false;
  const gl = G.gl;
  if (G.遠絵 && G.遠絵.版 === 版) return true;
  const t = (G.遠絵 && G.遠絵.tex) || gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, t);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, size, size, 0, gl.RGBA, gl.UNSIGNED_BYTE, px);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.generateMipmap(gl.TEXTURE_2D);
  gl.bindTexture(gl.TEXTURE_2D, null);
  G.遠絵 = { tex: t, 版, size };
  return true;
}
function terrainGLDropFarTex(G) {
  if (!G || !G.gl || !G.遠絵) return;
  G.gl.deleteTexture(G.遠絵.tex); G.遠絵 = null;
}
// 塊ごとの印（1＝屋根の絵を貼る）。flags は Uint8Array（NX×NY・0 か 255）
function terrainGLSetFarFlags(G, flags, NX, NY, 鍵) {
  if (!G || !G.gl) return false;
  const gl = G.gl;
  if (G.遠印 && G.遠印.鍵 === 鍵) return true;
  const t = (G.遠印 && G.遠印.tex) || gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, t);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.LUMINANCE, NX, NY, 0, gl.LUMINANCE, gl.UNSIGNED_BYTE, flags);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.bindTexture(gl.TEXTURE_2D, null);
  G.遠印 = { tex: t, 鍵, NX, NY };
  return true;
}
// ══ 引いて見たときは道路・水面を真上から見た絵にして地面に重ねる・2026-12-12 ユーザー報告「おせぇ」══
//   ユーザーの言葉「範囲がいくら広くても読み込む範囲を限定したり遠くは画質を落としたりしていつでも速くなるようにしてほしい」。
//   自己診断（利用者の GPU）で1コマ 24ms のうち GPU 側が 16ms。手元（5km 四方）で GPU の仕事を1つずつ止めると、道路・水面の層が一番重かった
//   （型を数える扇・地面の奥行き・被せ・縁の線で1コマ約250万点と、扇の重ね塗り）。3次元図は平行投影なので、画面の1画素が何 m かは画面のどこでも同じ。
//   道路・水面の層（groundPaintGLBakeTop）で範囲全体を真上から見た絵を1回だけ焼き、地面の描き方に渡す。絵の1画素が画面の1画素より細かいとき
//   （引いているとき）は、地面の色の上にこの絵を重ね（不透明度は層と同じ 0.7）、道路・水面の層はトンネルの破線（透かす束）だけ描く。
//   山の向こうは地面ごと奥行きで隠れる（山で隠すのときだけ使う）。寄ったら今までどおり型抜きで描く。崖の壁には重ねない
function terrainGLSetPaintTex(G, px, size, 版) { return _tglPaintTexInto(G, '塗絵', px, size, 版); }
// 【広い範囲の遠くの道路・水面の絵・段3d・2026-12-13】作りは道路・水面の絵と同じ（縮めた段は不透明度の一番大きい値を残す）。置き場所だけ別（G.遠塗絵）
function terrainGLSetFarPaintTex(G, px, size, 版) { return _tglPaintTexInto(G, '遠塗絵', px, size, 版); }
function terrainGLDropFarPaintTex(G) {
  if (!G || !G.gl) return;
  if (G.遠塗絵) { G.gl.deleteTexture(G.遠塗絵.tex); G.遠塗絵 = null; }
  if (G.遠塗型) { G.gl.deleteTexture(G.遠塗型.tex); G.遠塗型 = null; }
}
// 図に入れたタイルの所の型（a が 255 の所は遠くの絵を重ねない）。小さい画像なので段は作らない
function terrainGLSetFarPaintMask(G, px, size, 版) {
  if (!G || !G.gl) return false;
  const gl = G.gl;
  if (G.遠塗型 && G.遠塗型.版 === 版) return true;
  const t = (G.遠塗型 && G.遠塗型.tex) || gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, t);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, size, size, 0, gl.RGBA, gl.UNSIGNED_BYTE, px);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.bindTexture(gl.TEXTURE_2D, null);
  G.遠塗型 = { tex: t, 版, size };
  return true;
}
function _tglPaintTexInto(G, 名, px, size, 版) {
  if (!G || !G.gl) return false;
  const gl = G.gl;
  if (G[名] && G[名].版 === 版) return true;
  const t = (G[名] && G[名].tex) || gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, t);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, size, size, 0, gl.RGBA, gl.UNSIGNED_BYTE, px);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  // 斜めから見ると、絵の細かさの段を粗い方へ選んでぼやける（道路が薄く太く見えた・実測）。使えれば異方性で引く
  const 異 = gl.getExtension('EXT_texture_filter_anisotropic') || gl.getExtension('WEBKIT_EXT_texture_filter_anisotropic');
  if (異) gl.texParameterf(gl.TEXTURE_2D, 異.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(16, gl.getParameter(異.MAX_TEXTURE_MAX_ANISOTROPY_EXT) || 1));
  // 縮めた段（遠くで使う）は、4つの画素の不透明度の一番大きい値を残す（色は不透明度で重みを付けた平均）。
  //   ふつうの縮め方（平均）だと、画面で1画素より細い道路は背景と混ざって淡く・薄く見える（型抜きは細い道路も1画素で塗る＝実測で道路が淡かった）。
  //   旗 __PAINT_TOP_TEX_MAXMIP = false で従来（GL の平均で縮める）
  let 縮め = 'gl';
  if (名 !== 'photo' && !(typeof window !== 'undefined' && window.__PAINT_TOP_TEX_MAXMIP === false) && px && size > 1) {
    try {
      let 元 = px, s = size, 段 = 0;
      while (s > 1) {
        const n = s >> 1, d = new Uint8Array(n * n * 4), 行 = s * 4;
        for (let y = 0; y < n; y++) {
          let i = (2 * y) * 行, o = y * n * 4;
          for (let x = 0; x < n; x++, i += 8, o += 4) {
            const a0 = 元[i + 3], a1 = 元[i + 7], a2 = 元[i + 行 + 3], a3 = 元[i + 行 + 7];
            let m = a0; if (a1 > m) m = a1; if (a2 > m) m = a2; if (a3 > m) m = a3;
            if (m === 0) continue;
            const k = m / (a0 + a1 + a2 + a3);
            let v = (元[i] + 元[i + 4] + 元[i + 行] + 元[i + 行 + 4]) * k; d[o] = v > 255 ? 255 : v + 0.5;
            v = (元[i + 1] + 元[i + 5] + 元[i + 行 + 1] + 元[i + 行 + 5]) * k; d[o + 1] = v > 255 ? 255 : v + 0.5;
            v = (元[i + 2] + 元[i + 6] + 元[i + 行 + 2] + 元[i + 行 + 6]) * k; d[o + 2] = v > 255 ? 255 : v + 0.5;
            d[o + 3] = m;
          }
        }
        段++;
        gl.texImage2D(gl.TEXTURE_2D, 段, gl.RGBA, n, n, 0, gl.RGBA, gl.UNSIGNED_BYTE, d);
        元 = d; s = n;
      }
      縮め = 'max';
    } catch (e) { 縮め = 'gl'; }
  }
  if (縮め === 'gl') gl.generateMipmap(gl.TEXTURE_2D);
  gl.bindTexture(gl.TEXTURE_2D, null);
  G[名] = { tex: t, 版, size, 異方性: !!異, 縮め };
  return true;
}
function terrainGLDropPaintTex(G) {
  if (!G || !G.gl || !G.塗絵) return;
  G.gl.deleteTexture(G.塗絵.tex); G.塗絵 = null;
}
// その描き方（prog）に道路・水面の絵の値を渡す。paint … { 幅, 高さ, a } か null（重ねない）。絵は画像の口 4。
//   位置は遠くの屋根の絵と同じ vFar（x/範囲の幅, y/範囲の高さ）なので、重ねるときは uFarMul も入れる（屋根の絵を貼らないときも）
function _tglPhoto(gl, G, prog, show) {
  const enabled = !!(show && G.photo);
  gl.uniform1i(gl.getUniformLocation(prog,'uShowPhoto'), enabled ? 1 : 0);
  if (!enabled) return;
  gl.uniform2f(gl.getUniformLocation(prog,'uFarMul'),1/TW,1/TH);
  gl.uniform1i(gl.getUniformLocation(prog,'uPhoto'),7);
  gl.activeTexture(gl.TEXTURE7);
  gl.bindTexture(gl.TEXTURE_2D,G.photo.tex);
  gl.activeTexture(gl.TEXTURE0);
}

function _tglPaintUniforms(gl, G, prog, paint) {
  const 控 = G.塗の口 || (G.塗の口 = new Map());
  let u = 控.get(prog);
  if (!u) { const g = (n) => gl.getUniformLocation(prog, n); u = { mul: g('uFarMul'), paint: g('uPaint'), tex: g('uPaintTex') }; 控.set(prog, u); }
  const 使う = !!(paint && G.塗絵 && u.paint);
  if (u.paint) gl.uniform3f(u.paint, 使う ? 1 : 0, 使う ? (Number.isFinite(paint.a) ? paint.a : 0.7) : 0, 使う && Number.isFinite(paint.寄せ) ? paint.寄せ : 0);
  if (u.tex) gl.uniform1i(u.tex, 4);
  if (使う) {
    if (u.mul) gl.uniform2f(u.mul, 1 / paint.幅, 1 / paint.高さ);
    gl.activeTexture(gl.TEXTURE4); gl.bindTexture(gl.TEXTURE_2D, G.塗絵.tex);
    gl.activeTexture(gl.TEXTURE0);
  }
  return 使う;
}
// その描き方（prog）に遠くの道路・水面の絵（段3d）の値を渡す。fp … { 幅, 高さ, a, 寄せ } か null（重ねない）。絵は口 5・型は口 6。
//   位置は道路・水面の絵と同じ vFar なので、重ねるときは uFarMul も入れる（ほかの絵を貼らないときも）
function _tglFarPaintUniforms(gl, G, prog, fp) {
  const 控 = G.遠塗の口 || (G.遠塗の口 = new Map());
  let u = 控.get(prog);
  if (!u) { const g = (n) => gl.getUniformLocation(prog, n); u = { mul: g('uFarMul'), p: g('uPaint2'), tex: g('uPaintTex2'), mask: g('uPaintMask2') }; 控.set(prog, u); }
  const 使う = !!(fp && G.遠塗絵 && G.遠塗型 && u.p);
  if (u.p) gl.uniform3f(u.p, 使う ? 1 : 0, 使う ? (Number.isFinite(fp.a) ? fp.a : 0.7) : 0, 使う && Number.isFinite(fp.寄せ) ? fp.寄せ : 0);
  if (u.tex) gl.uniform1i(u.tex, 5);
  if (u.mask) gl.uniform1i(u.mask, 6);
  if (使う) {
    if (u.mul) gl.uniform2f(u.mul, 1 / fp.幅, 1 / fp.高さ);
    gl.activeTexture(gl.TEXTURE5); gl.bindTexture(gl.TEXTURE_2D, G.遠塗絵.tex);
    gl.activeTexture(gl.TEXTURE6); gl.bindTexture(gl.TEXTURE_2D, G.遠塗型.tex);
    gl.activeTexture(gl.TEXTURE0);
  }
  return 使う;
}
// 【広い範囲の寄った所の細かい地面・段3c・2026-12-13】その描き方（prog）に「この四角の中は描かない」を渡す。cut … { 箱: [u0, v0, u1, v1]（範囲の幅・高さで割った位置）, 幅, 高さ } か null
//   四角の中は細かい地面の片（G.細片）が描く。位置は vFar なので、切るときは uFarMul も入れる
function _tglCutUniforms(gl, G, prog, cut) {
  const 控 = G.切の口 || (G.切の口 = new Map());
  let u = 控.get(prog);
  if (!u) { const g = (n) => gl.getUniformLocation(prog, n); u = { mul: g('uFarMul'), cut: g('uCut') }; 控.set(prog, u); }
  const 使う = !!(cut && cut.箱 && u.cut);
  if (u.cut) { if (使う) gl.uniform4f(u.cut, cut.箱[0], cut.箱[1], cut.箱[2], cut.箱[3]); else gl.uniform4f(u.cut, 0, 0, 0, 0); }
  if (使う && u.mul) gl.uniform2f(u.mul, 1 / cut.幅, 1 / cut.高さ);
  return 使う;
}
// 細かい地面の片（頂点・色・三角形の番号）を送る。版が同じなら送らない
function terrainGLUploadPatch(G, pos, col, idx, 版) {
  if (!G || !G.gl) return false;
  const gl = G.gl;
  if (G.u32 == null) G.u32 = !!gl.getExtension('OES_element_index_uint');
  if (!G.u32 && pos.length / 3 > 65535) return false;
  if (G.細片 && G.細片.版 === 版) return true;
  const P = G.細片 || (G.細片 = { bufPos: gl.createBuffer(), bufCol: gl.createBuffer(), bufIdx: gl.createBuffer() });
  gl.bindBuffer(gl.ARRAY_BUFFER, P.bufPos); gl.bufferData(gl.ARRAY_BUFFER, pos, gl.STATIC_DRAW);
  gl.bindBuffer(gl.ARRAY_BUFFER, P.bufCol); gl.bufferData(gl.ARRAY_BUFFER, col, gl.STATIC_DRAW);
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, P.bufIdx); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, idx, gl.STATIC_DRAW);
  P.数 = idx.length; P.版 = 版;
  return true;
}
// その描き方（prog）に遠くの塊の絵の値を渡す。far … { 幅, 高さ, S, NX, NY } か null（貼らない）。絵は画像の口 2・印は口 3
function _tglFarUniforms(gl, G, prog, far) {
  const 控 = G.遠の口 || (G.遠の口 = new Map());
  let u = 控.get(prog);
  if (!u) { const g = (n) => gl.getUniformLocation(prog, n); u = { mul: g('uFarMul'), far: g('uFar'), n: g('uFarN'), tex: g('uFarTex'), flag: g('uFarFlag') }; 控.set(prog, u); }
  const 使う = !!(far && G.遠絵 && G.遠印 && u.far);
  if (u.far) gl.uniform4f(u.far, 使う ? 1 : 0, 使う ? far.幅 / far.S : 0, 使う ? far.高さ / far.S : 0, 0);
  if (u.mul) gl.uniform2f(u.mul, 使う ? 1 / far.幅 : 0, 使う ? 1 / far.高さ : 0);
  if (u.n) gl.uniform2f(u.n, 使う ? far.NX : 1, 使う ? far.NY : 1);
  if (u.tex) gl.uniform1i(u.tex, 2);
  if (u.flag) gl.uniform1i(u.flag, 3);
  if (使う) {
    gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, G.遠絵.tex);
    gl.activeTexture(gl.TEXTURE3); gl.bindTexture(gl.TEXTURE_2D, G.遠印.tex);
    gl.activeTexture(gl.TEXTURE0);
  }
  return 使う;
}

// 頂点を送る。pos は Float32Array（x,y,z の並び）、col は Uint8Array（r,g,b,a の並び）
// 【版】同じ版なら送り直さない（カメラが動いただけなら行列だけ送れば済む）
function terrainGLUpload(G, pos, col, 版, 塊ら) {
  if (!G || !G.gl) return false;
  const gl = G.gl;
  if (版 != null && G.版 === 版) { G.送った = false; return true; }
  G.塊ら = 塊ら || null;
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
  _tglFarUniforms(gl, G, T.prog, L.遠絵);
  _tglPhoto(gl, G, T.prog, true);
  _tglPaintUniforms(gl, G, T.prog, G.今の塗絵 || null);
  _tglFarPaintUniforms(gl, G, T.prog, G.今の遠塗絵 || null);
  _tglCutUniforms(gl, G, T.prog, G.今の切り || null);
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
  // 範囲の外の背景（地面より先に・奥行きは使わない。_tglDrawBackground の説明）
  G.背景の枚数 = (opts && opts.背景) ? _tglDrawBackground(gl, G, mat, opts.背景) : -1;
  gl.enable(gl.DEPTH_TEST);
  gl.depthFunc(gl.LEQUAL);
  // 【裏面を落とさない】地下から見ると回り方が反転する。2D 版も裏表を見ていない
  gl.disable(gl.CULL_FACE);
  gl.useProgram(G.prog);
  gl.uniformMatrix4fv(G.uMVP, false, mat);
  // opts.下地 … [r, g, b, 地形の割合]（0〜1）。渡さなければ従来（そのままの色・canvas の CSS opacity で透かす）
  { const u = (opts && opts.下地) || [0, 0, 0, 0]; if (G.uUnder) gl.uniform4f(G.uUnder, u[0], u[1], u[2], u[3]); }
  if (G.uShade) gl.uniform4f(G.uShade, 0, 0, 0, 1);
  G.遠を貼った = _tglFarUniforms(gl, G, G.prog, opts && opts.遠絵);
  _tglPhoto(gl, G, G.prog, true);
  G.今の塗絵 = (opts && opts.塗絵) || null;
  G.塗絵を貼った = _tglPaintUniforms(gl, G, G.prog, G.今の塗絵);
  G.今の遠塗絵 = (opts && opts.遠塗絵) || null;
  G.遠塗絵を貼った = _tglFarPaintUniforms(gl, G, G.prog, G.今の遠塗絵);
  // 寄った所の細かい地面（段3c）: 細かい地形で描くときだけ。片が今の版で送ってあれば、その四角の中は地面を描かず片を描く
  G.今の切り = (_細 && opts && opts.細片 && G.細片 && G.細片.版 === opts.細片.版) ? opts.細片 : null;
  _tglCutUniforms(gl, G, G.prog, G.今の切り);
  G.細片描いた = 0;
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
    // 寄った所の細かい地面の片（四角の中）。色・陰影・道路と水面の絵は地面と同じ値のまま描き、四角で切るのだけ外す
    if (G.今の切り) {
      _tglCutUniforms(gl, G, G.prog, null);
      gl.bindBuffer(gl.ARRAY_BUFFER, G.細片.bufPos); gl.vertexAttribPointer(G.aPos, 3, gl.FLOAT, false, 0, 0);
      gl.bindBuffer(gl.ARRAY_BUFFER, G.細片.bufCol); gl.vertexAttribPointer(G.aCol, 4, gl.UNSIGNED_BYTE, true, 0, 0);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, G.細片.bufIdx);
      // 片の縁の隙間を出さない: 全体の地面は片の内側へ少し食い込ませて描いてある（呼ぶ側が切る四角を縮める）。
      //   重なった帯では片をほんの少し手前に出して片を勝たせる（等高線があるときは地面を奥へずらしているので、その分だけ戻す）
      if (!_線) gl.enable(gl.POLYGON_OFFSET_FILL);
      gl.polygonOffset(_線 ? 0 : -1, _線 ? 0 : -2);
      gl.drawElements(gl.TRIANGLES, G.細片.数, gl.UNSIGNED_INT, 0);
      if (_線) gl.polygonOffset(1, 2); else gl.disable(gl.POLYGON_OFFSET_FILL);
      G.細片描いた = G.細片.数 / 3;
    }
    if (_面陰) gl.uniform4f(G.uShade, 0, 0, 0, 1);
    if (opts.壁数 > 0) {
      _tglPhoto(gl,G,G.prog,false);
      if (G.遠を貼った) _tglFarUniforms(gl, G, G.prog, null);   // 崖の壁には屋根の絵を貼らない
      if (G.塗絵を貼った) _tglPaintUniforms(gl, G, G.prog, null);   // 道路・水面の絵も重ねない
      if (G.遠塗絵を貼った) _tglFarPaintUniforms(gl, G, G.prog, null);
      gl.bindBuffer(gl.ARRAY_BUFFER, G.bufPos); gl.vertexAttribPointer(G.aPos, 3, gl.FLOAT, false, 0, 0);
      gl.bindBuffer(gl.ARRAY_BUFFER, G.bufCol); gl.vertexAttribPointer(G.aCol, 4, gl.UNSIGNED_BYTE, true, 0, 0);
      // 崖の壁は塊で並べてあれば画面に入る塊だけ（段 1＝壁）
      if (G.塊ら && !opts.塊なし) { const 範 = terrainVisibleRanges(mat, G.塊ら, w, h, 0, 1); _tglDrawRanges(gl, gl.TRIANGLES, 範); G.塊の観測 = { 壁: 範.見えた + '/' + 範.全塊 }; }
      else gl.drawArrays(gl.TRIANGLES, opts.壁から || 0, opts.壁数);
    }
  } else if (G.塊ら && !(opts && opts.塊なし)) {
    // 粗い地面（2.5km以下では止まっているときもこれ）: 画面に入る塊だけ。屋根の絵を貼るときは崖の壁（段 1）には貼らない
    if (G.photo || G.遠を貼った || G.塗絵を貼った || G.遠塗絵を貼った) {
      const 範0 = terrainVisibleRanges(mat, G.塊ら, w, h, 0, 0), 範1 = terrainVisibleRanges(mat, G.塊ら, w, h, 0, 1);
      _tglDrawRanges(gl, gl.TRIANGLES, 範0);
      _tglFarUniforms(gl, G, G.prog, null);
      _tglPaintUniforms(gl, G, G.prog, null);
      _tglFarPaintUniforms(gl, G, G.prog, null);
      _tglPhoto(gl,G,G.prog,false);
      _tglDrawRanges(gl, gl.TRIANGLES, 範1);
      G.塊の観測 = { 見えた: 範0.見えた + 範1.見えた, 全塊: 範0.全塊 + 範1.全塊 };
    } else {
      const 範 = terrainVisibleRanges(mat, G.塊ら, w, h, 0, null);
      _tglDrawRanges(gl, gl.TRIANGLES, 範);
      G.塊の観測 = { 見えた: 範.見えた, 全塊: 範.全塊 };
    }
  } else {
    // 塊に分けていない地面は崖の壁も一緒に描くので、道路・水面の絵は重ねない（壁に絵がにじむ）。呼ぶ側は G.塗絵を貼った を見て型抜きで描く
    if (G.塗絵を貼った) { _tglPaintUniforms(gl, G, G.prog, null); G.塗絵を貼った = false; }
    if (G.遠塗絵を貼った) { _tglFarPaintUniforms(gl, G, G.prog, null); G.遠塗絵を貼った = false; }
    gl.drawArrays(gl.TRIANGLES, 0, G.数);
  }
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
  G.遠を貼った = false;   // 屋根の絵も消えた（建物の層はその塊をまた描く）
  G.塗絵を貼った = false;   // 道路・水面の絵も消えた（道路・水面の層が型抜きで描く）
  const gl = G.gl;
  gl.clearColor(0, 0, 0, 0);
  gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
}

// quad の列から頂点を作る（面ごとに三角形2つ＝6頂点。共有しない）
// 色は 色を決める(q, 隅) → [r,g,b] を呼ぶ。隅は 0..3（q の p0..p3 の順）
// 【段階1】隅によらず同じ色を返せば**いまの canvas 2D と同じ見た目**（面ごとに単色）。
// 【段階2】隅ごとに違う色を返せば GPU が補間して**滑らか**になる。
// ══ 地面の三角形を塊ごとに並べ、画面に入る塊だけ描く・2026-12-12 ══
//   ユーザー指示「なぜ描く？…見た目は妥協したくなく、余計な処理（見えないところで処理しているとか）は止めにして軽くするべき」。
//   地面（terrainGL）・山で隠すための地面の奥行き（solidsGL の occ）・道路の塗りを山で隠すための地面の奥行き（groundPaint の 地面）は
//   どれも範囲全部の三角形を毎コマ描いていた。三角形を塊（S グリッドpx 四方・建物と同じ升目）ごとに並べ替え、
//   描くとき画面の外の塊を飛ばす。平行投影なので、画面の外の三角形は1画素も描かれない＝絵は1画素も変わらない。
//   pos … Float32Array（三角形ごとに3頂点 × x,y,z）。区切り … 三角形の番号の境目の列（境目の前後は混ぜない。崖の壁を地面の後ろにまとめたまま）
//   戻り: { order: Uint32Array（新しい並び → 元の三角形の番号）, 塊ら: [{ a: 頂点の始め, n: 頂点の数, 箱: [x0,y0,z0,x1,y1,z1], 段: 区切りの何番目 }] }
function terrainTriChunkOrder(pos, 塊, 区切り) {
  const nt = Math.floor(pos.length / 9);
  const 境 = [0, ...(区切り || []).filter(v => v > 0 && v < nt), nt];
  const NX = 塊.NX, NY = 塊.NY, Sg = 塊.S, NC = NX * NY;
  const 番 = new Uint32Array(nt);
  for (let t = 0; t < nt; t++) {
    const o = t * 9, cx = (pos[o] + pos[o + 3] + pos[o + 6]) / 3, cy = (pos[o + 1] + pos[o + 4] + pos[o + 7]) / 3;
    const ix = Math.min(NX - 1, Math.max(0, Math.floor(cx / Sg) | 0)), iy = Math.min(NY - 1, Math.max(0, Math.floor(cy / Sg) | 0));
    番[t] = iy * NX + ix;
  }
  const order = new Uint32Array(nt), 塊ら = [];
  let w = 0;
  for (let si = 0; si + 1 < 境.length; si++) {
    const t0 = 境[si], t1 = 境[si + 1];
    const 数 = new Uint32Array(NC + 1);
    for (let t = t0; t < t1; t++) 数[番[t] + 1]++;
    for (let c = 0; c < NC; c++) 数[c + 1] += 数[c];
    const 始 = 数.slice(0, NC);
    for (let t = t0; t < t1; t++) order[w + 始[番[t]]++] = t;
    for (let c = 0; c < NC; c++) {
      const a = 数[c], b = 数[c + 1]; if (b <= a) continue;
      const 箱 = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
      for (let k = a; k < b; k++) { const o = order[w + k] * 9;
        for (let v = 0; v < 9; v += 3) { const x = pos[o + v], y = pos[o + v + 1], z = pos[o + v + 2];
          if (x < 箱[0]) 箱[0] = x; if (y < 箱[1]) 箱[1] = y; if (z < 箱[2]) 箱[2] = z; if (x > 箱[3]) 箱[3] = x; if (y > 箱[4]) 箱[4] = y; if (z > 箱[5]) 箱[5] = z; } }
      塊ら.push({ a: (w + a) * 3, n: (b - a) * 3, 箱, 段: si });
    }
    w += t1 - t0;
  }
  return { order, 塊ら };
}
// 並べ替えた順に、三角形ごとの値（per … 1頂点の値の数）を写す
function terrainGatherTris(arr, order, per) {
  const out = new arr.constructor(order.length * 3 * per), L = 3 * per;
  for (let i = 0; i < order.length; i++) { const s0 = order[i] * L, d0 = i * L; for (let k = 0; k < L; k++) out[d0 + k] = arr[s0 + k]; }
  return out;
}
// 画面に入る塊の範囲（続いている塊はまとめる）。m … 行列（列優先）・w, h … 描く画素・下 … 箱の下を広げる量・段 … その段の塊だけ（null＝全部）
//   戻り: [始め, 数, 始め, 数, …]（頂点の番号）。観測用に 見えた・全塊 も付ける
// 枠ら … [[x0, y0, x1, y1], …]（-1〜1 の画面の座標）を渡すと、どれかの四角にかかる塊だけ（省略で画面全体）
function terrainVisibleRanges(m, 塊ら, w, h, 下, 段, 枠ら) {
  const mx = 1 + 4 / Math.max(1, w), my = 1 + 4 / Math.max(1, h), 範 = [];
  let a0 = -1, n0 = 0, 見えた = 0, 全 = 0;
  for (const c of 塊ら) {
    if (段 != null && c.段 !== 段) continue;
    全++;
    const B = c.箱; let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (let q = 0; q < 8; q++) {
      const x = (q & 1) ? B[3] : B[0], y = (q & 2) ? B[4] : B[1], z = (q & 4) ? B[5] : B[2] - (下 || 0);
      const W = m[3] * x + m[7] * y + m[11] * z + m[15] || 1;
      const X = (m[0] * x + m[4] * y + m[8] * z + m[12]) / W, Y = (m[1] * x + m[5] * y + m[9] * z + m[13]) / W;
      if (X < x0) x0 = X; if (X > x1) x1 = X; if (Y < y0) y0 = Y; if (Y > y1) y1 = Y;
    }
    if (x1 < -mx || x0 > mx || y1 < -my || y0 > my) continue;
    if (枠ら && !枠ら.some(f => !(x1 < f[0] || x0 > f[2] || y1 < f[1] || y0 > f[3]))) continue;
    見えた++;
    if (a0 >= 0 && a0 + n0 === c.a) n0 += c.n; else { if (a0 >= 0) 範.push(a0, n0); a0 = c.a; n0 = c.n; }
  }
  if (a0 >= 0) 範.push(a0, n0);
  範.見えた = 見えた; 範.全塊 = 全;
  return 範;
}
function _tglDrawRanges(gl, mode, 範) { for (let i = 0; i < 範.length; i += 2) gl.drawArrays(mode, 範[i], 範[i + 1]); }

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
// 塊 … { S, NX, NY }（建物と同じ升目・グリッドpx）を渡すと、束の中の面を塊ごとに続けて並べ、塊ごとの扇・箱・縁の範囲を持つ（2026-12-12）。
//   描くとき画面に入る塊だけ型抜きして塗る（groundPaintGLDraw）。面の並びは束の中だけで入れ替える（同じ色・不透明なので結果は同じ）
function groundPaintGLBuild(面ら, 切り, 塊) {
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
    const 色文字 = 面ら[i].色, 透 = !!面ら[i].透かす, 浮 = !!面ら[i].浮く;
    let j = i;
    // 同じ色でも、透かす面（トンネルの破線）とそうでない面は別の束（山で隠すとき塗り方が違う）。
    //   地面から浮いた面（橋など・呼ぶ側が 浮く を付ける）も別の束（引いて見たとき地面に重ねる絵に入れず型抜きで描く・2026-12-12）
    while (j < 面ら.length && 面ら[j].色 === 色文字 && !!面ら[j].透かす === 透 && !!面ら[j].浮く === 浮) j++;
    const 色 = _gpglColor(色文字);
    if (!色) { 読めない色 += j - i; i = j; continue; }
    const s0 = w / 3;
    const B = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
    // 塊ごとに続けて並べる（塊が無ければ元の順のまま1組）
    const 組 = [];
    if (塊) {
      const 鍵 = new Map();
      for (let k = i; k < j; k++) {
        const R0 = 面ら[k].輪ら[0]; if (!輪の点(R0)) continue;
        let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
        for (const p of R0) { if (p.x < x0) x0 = p.x; if (p.x > x1) x1 = p.x; if (p.y < y0) y0 = p.y; if (p.y > y1) y1 = p.y; }
        const ix = Math.min(塊.NX - 1, Math.max(0, Math.floor((x0 + x1) / 2 / 塊.S))), iy = Math.min(塊.NY - 1, Math.max(0, Math.floor((y0 + y1) / 2 / 塊.S)));
        const c = iy * 塊.NX + ix;
        let g = 鍵.get(c); if (!g) { g = { c, 面: [] }; 鍵.set(c, g); 組.push(g); }
        g.面.push(k);
      }
      組.sort((a, b) => a.c - b.c);
    } else { const g = { c: -1, 面: [] }; for (let k = i; k < j; k++) g.面.push(k); 組.push(g); }
    for (const g of 組) {
      g.s0 = w / 3; g.箱 = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
      for (const k of g.面) {
        const f = 面ら[k];
        // 外側の輪は正の向き・穴は負の向きにそろえる（穴の中は +1-1=0 で塗られない）
        f.輪ら.forEach((R, ri) => {
          if (!輪の点(R)) return;
          const s = 面積(R) >= 0 ? 1 : -1;
          if (ri === 0) { 扇(R, s); 箱を足す(B, R); 箱を足す(g.箱, R); }
          else 扇(R, -s);
        });
      }
      g.sN = w / 3 - g.s0;
    }
    const sN = w / 3 - s0;
    三角形 += sN / 3;
    if (sN > 0 && Number.isFinite(B[0])) {
      const c0 = w / 3; 箱を描く(B); const cN = w / 3 - c0;
      // 塊ごとの箱（画面に入る塊だけ塗るとき・型を 0 に戻すのもこの箱）
      if (塊) for (const g of 組) { g.c0 = w / 3; if (g.sN > 0 && Number.isFinite(g.箱[0])) 箱を描く(g.箱); g.cN = w / 3 - g.c0; }
      // 縁の線（外側も穴も。canvas 2D は面のパス全体をなぞっている）。塊ごとに続けて並べる
      const l0 = w / 3;
      for (const g of 組) {
        g.l0 = w / 3;
        for (const k of g.面) for (const R of 面ら[k].輪ら) {
          const n = 輪の点(R); if (!n) continue;
          for (let q = 0; q < n; q++) { const a = R[q], b = R[(q + 1) % n]; 置(a.x, a.y, a.z); 置(b.x, b.y, b.z); }
        }
        g.lN = w / 3 - g.l0;
      }
      const lN = w / 3 - l0;
      束.push({ 色, s0, sN, c0, cN, l0, lN, 面: j - i, 面0: i, 面N: j, 透かす: 透, 浮く: 浮,
        塊: 塊 ? 組.map(g => ({ c: g.c, s0: g.s0, sN: g.sN, c0: g.c0, cN: g.cN, l0: g.l0, lN: g.lN, 面: g.面 })) : null });
      for (let q = 0; q < 3; q++) { if (B[q] < 全箱[q]) 全箱[q] = B[q]; if (B[q + 3] > 全箱[q + 3]) 全箱[q + 3] = B[q + 3]; }
    }
    i = j;
  }
  // 塊ごとの箱（束をまたいだ外接箱）。画面に入る塊を決めるのに使う
  let 塊箱 = null;
  if (塊) {
    塊箱 = new Float64Array(塊.NX * 塊.NY * 6).fill(NaN);
    for (const k of 束) if (k.塊) for (const g of k.塊) {
      if (!(g.cN > 0)) continue;
      const o = g.c * 6, q = g.c0 * 3;   // 箱の頂点から外接を拾う（箱を描いた36頂点）
      for (let v = 0; v < 36; v++) { const x = pos[q + v * 3], y = pos[q + v * 3 + 1], z = pos[q + v * 3 + 2];
        if (!(塊箱[o] <= x)) 塊箱[o] = Number.isNaN(塊箱[o]) ? x : Math.min(塊箱[o], x);
        if (!(塊箱[o + 1] <= y)) 塊箱[o + 1] = Number.isNaN(塊箱[o + 1]) ? y : Math.min(塊箱[o + 1], y);
        if (!(塊箱[o + 2] <= z)) 塊箱[o + 2] = Number.isNaN(塊箱[o + 2]) ? z : Math.min(塊箱[o + 2], z);
        if (!(塊箱[o + 3] >= x)) 塊箱[o + 3] = Number.isNaN(塊箱[o + 3]) ? x : Math.max(塊箱[o + 3], x);
        if (!(塊箱[o + 4] >= y)) 塊箱[o + 4] = Number.isNaN(塊箱[o + 4]) ? y : Math.max(塊箱[o + 4], y);
        if (!(塊箱[o + 5] >= z)) 塊箱[o + 5] = Number.isNaN(塊箱[o + 5]) ? z : Math.max(塊箱[o + 5], z); }
    }
  }
  return { pos: pos.subarray(0, w), 束, 切り: 切り範囲, 箱: 全箱, 三角形, 読めない色, 塊箱, 塊数: 塊 ? 塊.NX * 塊.NY : 0 };
}

// 頂点を送る（口＝'粗' か '細'。版が同じなら送らない）
function groundPaintGLUpload(G, 口, built, 版) {
  if (!G || !G.gl) return false;
  const gl = G.gl;
  const S = G.口[口] || (G.口[口] = { buf: gl.createBuffer(), 版: null });
  if (版 != null && S.版 === 版) { G.送った = false; return true; }
  gl.bindBuffer(gl.ARRAY_BUFFER, S.buf);
  gl.bufferData(gl.ARRAY_BUFFER, built.pos, gl.STATIC_DRAW);
  S.束 = built.束; S.切り = built.切り; S.版 = 版; S.箱 = built.箱; S.塊箱 = built.塊箱 || null; S.塊数 = built.塊数 || 0;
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
  S.被せ塊範囲 = H.塊範囲 || null;
  S.被せ段範囲 = H.段範囲 || null;   // 粗い被せ（terrain.js の terrainPaintHideBuild の opt.段の最大）
  S.地面頂点 = H.地面 ? Math.floor(H.地面.length / 3) : 0;
  S.地面塊ら = H.地面塊ら || null;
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
  // opts.書き先 = { w, h } … 画面でなく、呼ぶ側が結んだ絵の入れ物（groundPaintGLBakeTop）へ描く。canvas の大きさは変えない
  const 書き先 = opts && opts.書き先;
  const w = 書き先 ? 書き先.w : Math.max(1, Math.round(cw * (dpr || 1)));
  const h = 書き先 ? 書き先.h : Math.max(1, Math.round(ch * (dpr || 1)));
  if (!書き先) { if (cv.width !== w) cv.width = w; if (cv.height !== h) cv.height = h; }
  gl.viewport(0, 0, w, h);
  gl.clearColor(0, 0, 0, 0);
  gl.clearStencil(0);
  gl.stencilMask(0xFF);
  // opts.絵の外だけ … 地面に重ねる絵に入れない束（トンネルの破線＝透かす・橋など地面から浮いた面＝浮く）だけ描く（ほかは地面に重ねた絵が受け持つ）。
  //   opts.絵の外を除く … その束を描かない（絵を焼くとき）
  const 絵の外 = (k) => !!(k.透かす || k.浮く);
  const 絵の外だけ = !!(opts && opts.絵の外だけ), 絵の外を除く = !!(opts && opts.絵の外を除く);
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
  // 画面に入る塊（2026-12-12）。塊の箱を行列で写し、画面の外（2画素の余白込み）の塊は描かない。塊で組み立てていなければ全部描く
  let 見え = null, 見えた塊 = 0;
  if (S.塊箱 && S.塊数 > 0 && !(opts && opts.塊なし)) {
    見え = new Uint8Array(S.塊数);
    const m = mat, B = S.塊箱, mx = 1 + 4 / w, my = 1 + 4 / h;
    for (let c = 0; c < S.塊数; c++) {
      const o = c * 6; if (Number.isNaN(B[o])) continue;
      let a0 = Infinity, a1 = -Infinity, b0 = Infinity, b1 = -Infinity;
      for (let q = 0; q < 8; q++) {
        const x = (q & 1) ? B[o + 3] : B[o], y = (q & 2) ? B[o + 4] : B[o + 1], z = (q & 4) ? B[o + 5] : B[o + 2];
        const W = m[3] * x + m[7] * y + m[11] * z + m[15] || 1;
        const X = (m[0] * x + m[4] * y + m[8] * z + m[12]) / W, Y = (m[1] * x + m[5] * y + m[9] * z + m[13]) / W;
        if (X < a0) a0 = X; if (X > a1) a1 = X; if (Y < b0) b0 = Y; if (Y > b1) b1 = Y;
      }
      if (a1 >= -mx && a0 <= mx && b1 >= -my && b0 <= my) { 見え[c] = 1; 見えた塊++; }
    }
  }
  G.塊の観測 = 見え ? { 塊: S.塊数, 見えた: 見えた塊 } : null;
  // 【被せの段・2026-12-12 ユーザー指示「範囲がいくら広くても…遠くは画質を落としたりしていつでも速くなるように」】
  //   塊ごとに、粗い被せ（s 升を1升）で描いたときの高さの差が画面で opts.被せの段.許px 画素以下になる一番粗い段を選ぶ
  //   （地面の層の段の選び方と同じ。平行投影なので、高さの差が画面で何画素になるかは行列の z の列だけで決まる）。
  //   粗い被せは細かい面より最大で 差 だけ低い所があるので、山で隠すための地面をその分だけ余計に下げる（下げても画面で 許px 以下）。
  //   選んだ結果は 被せの選び[bi] = [[始め, 頂点数] …]（並べて続いた範囲はまとめる）。旗は呼ぶ側（App.jsx の window.__PAINT_COVER_LOD）
  let 被せの選び = null, 余計に下げる = 0;
  if (隠す && opts.被せの段 && Array.isArray(S.被せ段範囲) && Array.isArray(S.被せ塊範囲)) {
    const m = mat, 画素 = Math.hypot(m[8] * w / 2, m[9] * h / 2);   // z が 1 違うと画面で何画素ずれるか
    const 許 = 画素 > 0 ? (opts.被せの段.許px || 1) / 画素 : 0;
    被せの選び = [];
    const 内訳 = {};
    for (let bi = 0; bi < S.束.length; bi++) {
      const k = S.束[bi], 段ら = S.被せ段範囲[bi], 細 = S.被せ塊範囲[bi];
      if (!k.塊 || !Array.isArray(段ら) || !Array.isArray(細) || 細.length !== k.塊.length) { 被せの選び.push(null); continue; }
      const 範 = [];
      for (let gi = 0; gi < k.塊.length; gi++) {
        if (見え && !見え[k.塊[gi].c]) continue;
        let 選 = 細[gi], sv = 1, 差 = 0;
        for (let li = 段ら.length - 1; li >= 0; li--) {
          const r = 段ら[li].範[gi];
          if (r && r[2] <= 許) { 選 = r; sv = 段ら[li].s; 差 = r[2]; break; }
        }
        if (差 > 余計に下げる) 余計に下げる = 差;
        内訳[sv] = (内訳[sv] || 0) + 1;
        if (選 && 選[1] > 0) 範.push(選[0], 選[1]);
      }
      // 始めの順に並べ、続いている範囲はまとめる
      const 組 = []; for (let q = 0; q < 範.length; q += 2) 組.push([範[q], 範[q + 1]]);
      組.sort((x, y) => x[0] - y[0]);
      const 出 = [];
      for (const [a, n] of 組) { const L = 出.length; if (L && 出[L - 1][0] + 出[L - 1][1] === a) 出[L - 1][1] += n; else 出.push([a, n]); }
      被せの選び.push(出);
    }
    G.被せの段の観測 = { 内訳, 余計に下げた: +余計に下げる.toFixed(3), 許: +許.toFixed(3) };
  } else G.被せの段の観測 = null;
  // 絵の外の束だけ描くとき、山で隠して塗る束（浮く束）が画面に1つも無ければ、地面の奥行きは書かない（範囲全部の地面を描く手間を省く）
  const 奥行き要る = 隠す && (!絵の外だけ || S.束.some(k => k.浮く && !k.透かす && (!見え || !k.塊 || k.塊.some(g => 見え[g.c]))));
  // そのとき、浮く束（橋）を隠しうる地面は、橋と画面で重なる所だけ。橋がある塊ごとに箱を写した四角（少し広げる）を作り、
  //   どれかの四角にかかる地面の塊だけ奥行きを書く（橋が範囲のあちこちに散っても、四角を1つにまとめないので画面全体にならない）
  let 奥行きの枠 = null;
  if (奥行き要る && 絵の外だけ && S.塊箱) {
    const m = mat, B = S.塊箱, ex = 8 / w, ey = 8 / h, 済 = new Set(); let 全部 = false; const 枠ら = [];
    for (const k of S.束) { if (!k.浮く || k.透かす) continue;
      if (!k.塊) { 全部 = true; break; }
      for (const g of k.塊) { if ((見え && !見え[g.c]) || 済.has(g.c)) continue; 済.add(g.c); const o = g.c * 6; if (Number.isNaN(B[o])) continue;
        let a0 = Infinity, a1 = -Infinity, b0 = Infinity, b1 = -Infinity;
        for (let q = 0; q < 8; q++) {
          const x = (q & 1) ? B[o + 3] : B[o], y = (q & 2) ? B[o + 4] : B[o + 1], z = (q & 4) ? B[o + 5] : B[o + 2];
          const W = m[3] * x + m[7] * y + m[11] * z + m[15] || 1;
          const X = (m[0] * x + m[4] * y + m[8] * z + m[12]) / W, Y = (m[1] * x + m[5] * y + m[9] * z + m[13]) / W;
          if (X < a0) a0 = X; if (X > a1) a1 = X; if (Y < b0) b0 = Y; if (Y > b1) b1 = Y; }
        枠ら.push([a0 - ex, b0 - ey, a1 + ex, b1 + ey]); } }
    if (!全部 && 枠ら.length) 奥行きの枠 = 枠ら;
    G.橋の奥行き = 全部 ? '全部' : 枠ら.length;   // 観測（何個の塊の四角で絞ったか）
  }
  if (奥行き要る) {
    // ① 地面の奥行きだけ書く（色・型は書かない）。少し下げる（奥行きの精度の分）
    gl.colorMask(false, false, false, false);
    gl.disable(gl.STENCIL_TEST);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LESS);
    gl.depthMask(true);
    if (G.uDown) gl.uniform1f(G.uDown, (+(opts.隠す.下げ) || 0) + 余計に下げる);
    入れ物(S.地面buf);
    if (S.地面塊ら && !(opts && opts.塊なし)) _tglDrawRanges(gl, gl.TRIANGLES, terrainVisibleRanges(mat, S.地面塊ら, w, h, 0, null, 奥行きの枠));
    else gl.drawArrays(gl.TRIANGLES, 0, S.地面頂点);
    if (G.uDown) gl.uniform1f(G.uDown, 0);
    gl.depthMask(false);
    gl.disable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
  }
  gl.enable(gl.STENCIL_TEST);
  入れ物(S.buf);
  gl.frontFace(gl.CCW);
  // 続いている塊の範囲はまとめて1回で描く
  const 範囲で = (mode, gs, ka, kn) => {
    let a = -1, n = 0;
    for (const g of gs) {
      if (!(g[kn] > 0)) continue;
      if (a >= 0 && a + n === g[ka]) { n += g[kn]; continue; }
      if (a >= 0) gl.drawArrays(mode, a, n);
      a = g[ka]; n = g[kn];
    }
    if (a >= 0) gl.drawArrays(mode, a, n);
  };
  let 描いた束 = 0;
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
    if ((絵の外だけ && !絵の外(k)) || (絵の外を除く && 絵の外(k))) continue;
    // 画面に入る塊だけ（全部入るなら束ごと1回で描く）
    let gs = null;
    if (見え && k.塊) {
      gs = k.塊.filter(g => 見え[g.c]);
      if (!gs.length) continue;
      if (gs.length === k.塊.length) gs = null;
    }
    描いた束++;
    // 山で隠すときは、透かす束（トンネルの破線）でなければ被せで塗る
    const 被 = 隠す && !k.透かす ? S.被せ範囲[bi] : null;
    const 被塊 = (被 && gs && Array.isArray(S.被せ塊範囲) && S.被せ塊範囲[bi] && S.被せ塊範囲[bi].length === k.塊.length) ? S.被せ塊範囲[bi] : null;
    // ① 型を数える（下の7ビット。表向き +1・裏向き -1）。奥行きは見ない
    gl.colorMask(false, false, false, false);
    gl.stencilMask(0x7F);
    gl.stencilFunc(gl.ALWAYS, 0, 0xFF);
    gl.stencilOpSeparate(gl.FRONT, gl.KEEP, gl.KEEP, gl.INCR_WRAP);
    gl.stencilOpSeparate(gl.BACK, gl.KEEP, gl.KEEP, gl.DECR_WRAP);
    if (gs) 範囲で(gl.TRIANGLES, gs, 's0', 'sN'); else gl.drawArrays(gl.TRIANGLES, k.s0, k.sN);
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
      const 段で = 被せの選び && 被せの選び[bi];
      if (段で) { for (const [a, n] of 段で) gl.drawArrays(gl.TRIANGLES, a, n); }
      else if (被塊) { const 選 = k.塊.map((g, i) => 見え[g.c] ? i : -1).filter(i => i >= 0).map(i => ({ a: 被塊[i][0], n: 被塊[i][1] })); 範囲で(gl.TRIANGLES, 選, 'a', 'n'); }
      else gl.drawArrays(gl.TRIANGLES, 被[0], 被[1]);
      gl.disable(gl.DEPTH_TEST);
      入れ物(S.buf);
      // 残った型（山に隠れた所・被せの外）を箱で 0 に戻す（色は書かない）
      gl.colorMask(false, false, false, false);
      gl.stencilFunc(gl.ALWAYS, 0, 0xFF);
      gl.stencilOp(gl.ZERO, gl.ZERO, gl.ZERO);
      if (gs) 範囲で(gl.TRIANGLES, gs, 'c0', 'cN'); else gl.drawArrays(gl.TRIANGLES, k.c0, k.cN);
      gl.colorMask(true, true, true, true);
    } else {
      gl.stencilOp(gl.ZERO, gl.ZERO, gl.ZERO);
      if (gs) 範囲で(gl.TRIANGLES, gs, 'c0', 'cN'); else gl.drawArrays(gl.TRIANGLES, k.c0, k.cN);
    }
    // ③ 縁の線（範囲の形の中だけ＝上のビットだけを見る。型は書き換えない）。山で隠すときは奥行きも比べる（透かす束は比べない）
    if (_縁 && k.lN > 0) {
      if (切り) { gl.stencilFunc(gl.EQUAL, 0x80, 0x80); gl.stencilOp(gl.KEEP, gl.KEEP, gl.KEEP); }
      else gl.disable(gl.STENCIL_TEST);
      if (被) gl.enable(gl.DEPTH_TEST);
      if (gs) 範囲で(gl.LINES, gs, 'l0', 'lN'); else gl.drawArrays(gl.LINES, k.l0, k.lN);
      if (被) gl.disable(gl.DEPTH_TEST);
      if (!切り) gl.enable(gl.STENCIL_TEST);
    }
  }
  gl.disable(gl.STENCIL_TEST);
  gl.disable(gl.DEPTH_TEST);
  gl.stencilMask(0xFF);
  return 描いた束;
}

// 範囲全体を真上から見た道路・水面の絵を焼いて画素を返す（size × size・色に不透明度を掛けた値・下の行が y=0）。
//   トンネルの破線（透かす束）と地面から浮いた面（浮く束・橋など）は焼かない（層が型抜きで描き続ける）。範囲の形で切るのは画面と同じ。
//   失敗したら null（呼ぶ側は型抜きで描き続ける）
function groundPaintGLBakeTop(G, 口, size, 幅, 高さ, 縁) {
  if (!G || !G.gl || !G.口 || !G.口[口]) return null;
  const gl = G.gl;
  let fb = null, tex = null, rb = null;
  try {
    tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, size, size, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.bindTexture(gl.TEXTURE_2D, null);
    rb = gl.createRenderbuffer();
    gl.bindRenderbuffer(gl.RENDERBUFFER, rb);
    gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_STENCIL, size, size);
    gl.bindRenderbuffer(gl.RENDERBUFFER, null);
    fb = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_STENCIL_ATTACHMENT, gl.RENDERBUFFER, rb);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) return null;
    // 真上から: x → (2x/幅 − 1)、y → (2y/高さ − 1)、高さは使わない（列優先）
    const mat = new Float32Array([2 / 幅, 0, 0, 0, 0, 2 / 高さ, 0, 0, 0, 0, 0, 0, -1, -1, 0, 1]);
    groundPaintGLDraw(G, 口, mat, size, size, 1, { 書き先: { w: size, h: size }, 塊なし: true, 絵の外を除く: true, 縁: 縁 !== false });
    const px = new Uint8Array(size * size * 4);
    gl.readPixels(0, 0, size, size, gl.RGBA, gl.UNSIGNED_BYTE, px);
    return px;
  } catch (e) { return null; }
  finally {
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    if (fb) gl.deleteFramebuffer(fb); if (rb) gl.deleteRenderbuffer(rb); if (tex) gl.deleteTexture(tex);
  }
}

function groundPaintGLClear(G) {
  if (!G || !G.gl) return;
  const gl = G.gl;
  gl.clearColor(0, 0, 0, 0);
  gl.clear(gl.COLOR_BUFFER_BIT);
}
