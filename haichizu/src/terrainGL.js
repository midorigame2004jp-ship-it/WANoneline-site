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
  'void main() {',
  '  gl_Position = uMVP * vec4(aPos, 1.0);',
  '  vCol = aCol;',
  '}',
].join('\n');

const TGL_FS = [
  'precision mediump float;',
  'varying vec4 vCol;',
  'void main() { gl_FragColor = vCol; }',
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
  try {
    const vs = _tglShader(gl, gl.VERTEX_SHADER, TGL_VS);
    const fs = _tglShader(gl, gl.FRAGMENT_SHADER, TGL_FS);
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
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, F.bufIdx); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, idx, gl.STATIC_DRAW);
  F.数 = idx.length; F.版 = 版;
  return true;
}

// 描く。mat は列優先の16要素（makeProjMatrix が返す物）
// 【canvas の大きさ】変わったときだけ代入する（毎回代入すると中身が消えて点滅する）
// opts.細 … true なら止まっているときの細かい地形（G.細）で地面を描き、崖の壁だけ粗い方の頂点の [壁から, 壁から+壁数) を描く
function terrainGLDraw(G, mat, cw, ch, dpr, opts) {
  if (!G || !G.gl || !G.数) return 0;
  const _細 = !!(opts && opts.細 && G.細 && G.細.数);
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
    gl.bindBuffer(gl.ARRAY_BUFFER, F.bufPos); gl.vertexAttribPointer(G.aPos, 3, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, F.bufCol); gl.vertexAttribPointer(G.aCol, 4, gl.UNSIGNED_BYTE, true, 0, 0);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, F.bufIdx);
    gl.drawElements(gl.TRIANGLES, F.数, gl.UNSIGNED_INT, 0);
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
  return _細 ? G.細.数 : G.数;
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
const GPGL_VS = [
  'attribute vec3 aPos;',
  'uniform mat4 uMVP;',
  'void main() { gl_Position = uMVP * vec4(aPos, 1.0); }',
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
    const o = { alpha: true, antialias: _aa, depth: false, stencil: true, premultipliedAlpha: true };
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
    const 色文字 = 面ら[i].色;
    let j = i;
    while (j < 面ら.length && 面ら[j].色 === 色文字) j++;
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
      束.push({ 色, s0, sN, c0, cN, l0, lN, 面: j - i });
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
  S.点検 = null; S.点検回 = 0; S.点検の数 = null;   // 形が変わったら描けたかを点検し直す（groundPaintGLVerify）
  G.送った = true;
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
  gl.clear(gl.COLOR_BUFFER_BIT | gl.STENCIL_BUFFER_BIT);
  if (!S.束.length) return 0;
  gl.disable(gl.DEPTH_TEST);
  gl.disable(gl.CULL_FACE);
  gl.disable(gl.BLEND);
  gl.enable(gl.STENCIL_TEST);
  gl.useProgram(G.prog);
  gl.uniformMatrix4fv(G.uMVP, false, mat);
  gl.bindBuffer(gl.ARRAY_BUFFER, S.buf);
  gl.enableVertexAttribArray(G.aPos);
  gl.vertexAttribPointer(G.aPos, 3, gl.FLOAT, false, 0, 0);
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
  for (const k of S.束) {
    // ① 型を数える（下の7ビット。表向き +1・裏向き -1）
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
    gl.stencilOp(gl.ZERO, gl.ZERO, gl.ZERO);
    gl.uniform4f(G.uCol, k.色[0], k.色[1], k.色[2], 1);
    gl.drawArrays(gl.TRIANGLES, k.c0, k.cN);
    // ③ 縁の線（範囲の形の中だけ＝上のビットだけを見る。型は書き換えない）
    if (_縁 && k.lN > 0) {
      if (切り) { gl.stencilFunc(gl.EQUAL, 0x80, 0x80); gl.stencilOp(gl.KEEP, gl.KEEP, gl.KEEP); }
      else gl.disable(gl.STENCIL_TEST);
      gl.drawArrays(gl.LINES, k.l0, k.lN);
      if (!切り) gl.enable(gl.STENCIL_TEST);
    }
  }
  gl.disable(gl.STENCIL_TEST);
  gl.stencilMask(0xFF);
  return S.束.length;
}

// ══ GPU の塗りが正しく描けたかを点検する・2026-12-01 ══
// 【ユーザー報告】「熊本城近辺を選んだら3次元図が全部グレーになってしまった」（画像: 図面全体が道路の灰色・建物は輪郭だけ）。
//   手元（ヘッドレス）では再現しない。型抜き（ステンシル）を効かなくする模擬で同じ絵になる＝そのPCの GPU で
//   型抜きが崩れると、束ごとの「覆う箱」（外接箱）がまるごと塗られ、図面全体が灰色になる。
// 【やり方】描いた直後に1回だけ、図面の上に格子状に点を取り、
//   CPU で「その点は塗る面の中か」を判定（面ごとに外側の輪の中・穴の外）→ 画面の位置へ写して GPU の絵の画素を読む。
//   縁の近く（画面で数画素以内）の点は判定が割れるので使わない。
//   「塗らない所」の大半が塗られ、かつ「塗る所」もほとんど塗られていれば崩れ（＝全部塗った）と判定する。
//   点が足りなければ「分からない」（次のコマでもう一度）。
// 【入力】面ら … groundPaintGLBuild と同じ（輪ら[0] が外側・残りが穴、点は {x, y, z}）／切り … 範囲の輪（null 可）
//   写す(x, y, z) → { px, py }（canvas の画素・左上が原点）／zAt(x, y) → その場所の地面の高さ（面の z と同じ単位）
//   箱 … 点を取る範囲 [x0, y0, x1, y1]（図面の座標）／opts.n … 格子の数（既定 12×9）・opts.縁px … 縁から離す画素（既定 4）
// 【出力】{ 判定: '良い'|'崩れ'|'分からない', 空: 塗らない点の数, 空なのに塗った, 塗る: 塗る点の数, 塗った, 画面外 }
function groundPaintGLVerify(G, 面ら, 切り, 写す, zAt, 箱, opts) {
  const o = opts || {};
  const _t0 = (typeof performance !== 'undefined') ? performance.now() : 0;
  const out = { 判定: '分からない', 空: 0, 空なのに塗った: 0, 塗る: 0, 塗った: 0, 画面外: 0, 縁: 0 };
  if (!G || !G.gl || !Array.isArray(面ら) || !箱) return out;
  const gl = G.gl, W = gl.drawingBufferWidth, H = gl.drawingBufferHeight;
  // 面ごとの外接箱（点の判定を速くする）
  const 箱ら = 面ら.map(f => { const R = f.輪ら && f.輪ら[0]; if (!R || R.length < 3) return null;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity; for (const p of R) { if (p.x < x0) x0 = p.x; if (p.x > x1) x1 = p.x; if (p.y < y0) y0 = p.y; if (p.y > y1) y1 = p.y; }
    return [x0, y0, x1, y1]; });
  const 中 = (R, x, y) => { let c = false; for (let i = 0, j = R.length - 1; i < R.length; j = i++) { const a = R[i], b = R[j];
    if ((a.y > y) !== (b.y > y) && x < (b.x - a.x) * (y - a.y) / (b.y - a.y) + a.x) c = !c; } return c; };
  // 束（同じ色が続く面のまとまり＝groundPaintGLBuild と同じ分け方）ごとの外接箱。
  //   型抜きが崩れたときに塗られるのはこの箱の中だけなので、どの箱にも入らない点は判定に使わない
  const 束の箱 = [];
  for (let i = 0; i < 面ら.length;) { let j = i; const B = [Infinity, Infinity, -Infinity, -Infinity];
    while (j < 面ら.length && 面ら[j].色 === 面ら[i].色) { const b = 箱ら[j]; if (b) { B[0] = Math.min(B[0], b[0]); B[1] = Math.min(B[1], b[1]); B[2] = Math.max(B[2], b[2]); B[3] = Math.max(B[3], b[3]); } j++; }
    if (Number.isFinite(B[0])) 束の箱.push(B); i = j; }
  const 箱の中 = (x, y) => 束の箱.some(B => x >= B[0] && x <= B[2] && y >= B[1] && y <= B[3]);
  // 点から輪の辺までの最短距離（図面の座標）
  const 辺まで = (R, x, y) => { let m = Infinity; for (let i = 0, j = R.length - 1; i < R.length; j = i++) { const a = R[j], b = R[i];
    const ex = b.x - a.x, ey = b.y - a.y, L2 = ex * ex + ey * ey; let t = L2 ? ((x - a.x) * ex + (y - a.y) * ey) / L2 : 0; t = Math.max(0, Math.min(1, t));
    const d = Math.hypot(a.x + ex * t - x, a.y + ey * t - y); if (d < m) m = d; } return m; };
  const nx = o.nx || 12, ny = o.ny || 9, 縁px = o.縁px || 4;
  const 画素 = new Uint8Array(4);
  for (let iy = 0; iy < ny; iy++) for (let ix = 0; ix < nx; ix++) {
    const x = 箱[0] + (箱[2] - 箱[0]) * (ix + 0.5) / nx, y = 箱[1] + (箱[3] - 箱[1]) * (iy + 0.5) / ny;
    if (切り && !中(切り, x, y)) continue;
    if (!箱の中(x, y)) { out.箱の外 = (out.箱の外 || 0) + 1; continue; }
    const z = zAt(x, y);
    const p = 写す(x, y, z), q = 写す(x + 1, y, z), r = 写す(x, y + 1, z);
    if (!p || !Number.isFinite(p.px) || !Number.isFinite(p.py)) continue;
    const px = Math.round(p.px), py = Math.round(p.py);
    if (px < 縁px || py < 縁px || px >= W - 縁px || py >= H - 縁px) { out.画面外++; continue; }
    // 図面の 1 単位が画面で何画素か（縁から離す距離を図面の座標へ直す）
    const 画素毎 = Math.max(1e-6, Math.min(Math.hypot(q.px - p.px, q.py - p.py), Math.hypot(r.px - p.px, r.py - p.py)) || 1e-6);
    const 余白 = 縁px / 画素毎;
    if (切り && 辺まで(切り, x, y) < 余白) { out.縁++; continue; }
    let 塗る = false, 近い = false;
    for (let k = 0; k < 面ら.length && !近い; k++) {
      const B = 箱ら[k]; if (!B || x < B[0] - 余白 || x > B[2] + 余白 || y < B[1] - 余白 || y > B[3] + 余白) continue;
      const Rs = 面ら[k].輪ら;
      for (const R of Rs) if (R && R.length >= 3 && 辺まで(R, x, y) < 余白) { 近い = true; break; }
      if (近い) break;
      if (中(Rs[0], x, y) && !Rs.slice(1).some(Q => Q && Q.length >= 3 && 中(Q, x, y))) 塗る = true;
    }
    if (近い) { out.縁++; continue; }
    const _r0 = performance.now(); gl.readPixels(px, H - 1 - py, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, 画素); out.読みms = (out.読みms || 0) + performance.now() - _r0;
    const 塗った = 画素[3] > 0;
    if (塗る) { out.塗る++; if (塗った) out.塗った++; } else { out.空++; if (塗った) out.空なのに塗った++; }
  }
  const 最少 = o.最少 || 12;
  if (out.空 >= 最少) {
    const 空率 = out.空なのに塗った / out.空, 塗率 = out.塗る ? out.塗った / out.塗る : 1;
    out.判定 = (空率 >= 0.6 && 塗率 >= 0.8) ? '崩れ' : '良い';
    out.空率 = +空率.toFixed(2); out.塗率 = +塗率.toFixed(2);
  }
  if (typeof performance !== 'undefined') out.ms = +(performance.now() - _t0).toFixed(1);
  return out;
}

function groundPaintGLClear(G) {
  if (!G || !G.gl) return;
  const gl = G.gl;
  gl.clearColor(0, 0, 0, 0);
  gl.clear(gl.COLOR_BUFFER_BIT);
}
