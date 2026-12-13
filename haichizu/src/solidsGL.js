// solidsGL.js — 3次元図の建物の面を WebGL（GPU）で描く・2026-11-28 ユーザー要望
//   「画像の規模にしたらさすがに重くなったが、これでも軽くないと困るんだが。国土地理院の地球儀モードのように軽くできんのか。」
// ════════════════════════════════════════════════════════════════
// 【地球儀モードが軽い理由＝ここでやること】形（頂点）は1回だけ GPU に置き、カメラが動いたら
//   「見る向き（行列）」だけを送る。canvas 2D や SVG は、カメラが1コマ動くたびに全部の面を
//   JS で投影して線を引き直すので、面の数に比例して重くなる。
//
// 【見た目は SVG と同じ決め方】
//   - 面の色・不透明度・線は App.jsx の _cabFaceLook（SVG・canvas と同じ1か所）を、形を置くときに1回だけ呼ぶ。
//   - 描く・描かない（裏面）と円柱の側面の束ね方は _cabSolidsPlan（同じ1か所）を、並べ直すたびに呼ぶ。
//   - 並べ方も同じ painter's（奥→手前）。**深度テストは使わない**：建物は半透明なので、
//     重なった面の透け方を SVG と同じにするには、奥から順に重ねるしかない。
//   ＝この層が独自に決めるのは「三角形に割る」「線を細い四角にする」だけ。
//
// 【葉モジュール】ここから他のファイルを呼ばない。行列は geometry.js の makeProjMatrix
//   （地面の WebGL と同じ式）を呼ぶ側が作って渡す。
//
// 【毎コマの仕事】
//   - 移動・拡大縮小（向きが同じ）: 行列を送って描くだけ（並べ順は変わらない＝平行投影）
//   - 回転（向きが変わる）: 面ごとの奥行き（重心の1点）と回り方（面積ベクトルとの内積）を
//     計算して並べ直し、並べ順どおりの三角形の番号の列だけを送り直す（頂点は送らない）。
// ════════════════════════════════════════════════════════════════

const SGL_VS = [
  'attribute vec3 aPos;',
  'attribute vec3 aOther;',   // 線のとき: 線分の反対の端（面のときは aPos と同じ）
  'attribute float aSide;',   // 線のとき: ±（線の太さ・CAB 座標）。面のときは 0
  'attribute vec4 aCol;',
  'uniform mat4 uMVP;',
  'uniform vec2 uHalfView;',  // canvas の画素の半分（幅/2, 高さ/2）
  'uniform float uPxPerCab;', // CAB 座標 1 が canvas の何画素か（letterbox の sc × dpr）
  'uniform float uDepth;',    // 1＝奥行きを使う（山で隠す・solidsGLDepthBegin の後）。0＝使わない（従来）
  'uniform float uLineLift;', // 線を手前へ出す量（NDC）。並べ直さない線の層だけ使う・ふだんは 0
  'varying vec4 vCol;',
  'void main() {',
  '  vec4 p = uMVP * vec4(aPos, 1.0);',
  '  float k = 1.0;',
  '  if (aSide != 0.0) {',
  '    vec4 q = uMVP * vec4(aOther, 1.0);',
  '    vec2 d = (q.xy - p.xy) * uHalfView;',
  '    float L = length(d);',
  // 1画素より細い線は 1画素の太さで描き、濃さを細さの分だけ薄くする（canvas 2D・SVG のぼかしと同じ見え方）
  '    float w = abs(aSide) * uPxPerCab;',
  '    float wd = max(w, 1.0);',
  '    k = w / wd;',
  '    if (L > 1e-6) {',
  '      vec2 n = vec2(-d.y, d.x) / L;',
  '      p.xy += n * (0.5 * sign(aSide) * wd) / uHalfView;',
  '    }',
  '  }',
  // 奥行きは使わない（painter's で並べてある）。0 にして奥行きの範囲で切られないようにする。
  //   山で隠すとき（uDepth=1）だけ奥行きを出す。範囲の外で切られないように -1〜1 に収める
  // 線（aSide≠0）は uLineLift だけ手前へ（並べ直さずに後から描く不透明な建物の線が、自分の面と同じ奥行きで欠けないように・2026-12-10）
  '  float zz = p.z - (aSide != 0.0 ? uLineLift : 0.0);',
  '  gl_Position = vec4(p.xy, uDepth > 0.5 ? clamp(zz, -1.0, 1.0) : 0.0, 1.0);',
  '  vCol = vec4(aCol.rgb, aCol.a * k);',
  '}',
].join('\n');

// premultipliedAlpha の canvas なので、色に不透明度を掛けて出す（混ぜ方は ONE, ONE_MINUS_SRC_ALPHA）
const SGL_FS = [
  'precision mediump float;',
  'varying vec4 vCol;',
  'void main() { gl_FragColor = vec4(vCol.rgb * vCol.a, vCol.a); }',
].join('\n');

// ══ 山で隠す（地面の奥行きだけを書く）・2026-12-06 ユーザー要望 ══
//   「陰影の強さ0の時に山が透けるようなエフェクトになっているが透ける透けないを選べないのか。
//    取込286は手前の山があるので透けない状況も見たいはずだが」
//   建物はこの canvas に地面とは別に描くので、地面の奥行きを知らない＝山の向こうの建物も描かれていた（透けて見える）。
//   隠すときは、建物を描く前に**地面の三角形を奥行きだけ**この canvas に書き（色は書かない）、
//   建物は奥行きを比べて描く（奥行きは書かない＝半透明の重なり方は従来の並べ順のまま）。
//   地面の奥行きは少し奥へずらす（uBias）。地面に乗せた建物の足元が地面と同じ奥行きになって欠けないように。
const SGL_OCC_VS = [
  'attribute vec3 aPos;',
  'uniform mat4 uMVP;',
  'uniform float uBias;',
  'void main() {',
  '  vec4 p = uMVP * vec4(aPos, 1.0);',
  '  gl_Position = vec4(p.xy, clamp(p.z + uBias, -1.0, 1.0), 1.0);',
  '}',
].join('\n');
const SGL_OCC_FS = ['precision mediump float;', 'void main() { gl_FragColor = vec4(0.0); }'].join('\n');

function _sglShader(gl, 種, src) {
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

// WebGL を用意する。使えなければ { gl: null, 失敗 }（呼ぶ側が canvas 2D に落ちる）
function solidsGLCreate(canvas) {
  if (!canvas || typeof canvas.getContext !== 'function') return { gl: null, 失敗: 'canvas が無い' };
  let gl = null;
  try {
    // 縁のギザギザを canvas 2D・SVG に近づけるため MSAA を入れる（頂点数は地面よりずっと少ない）。
    //   window.__CAB_SOLIDS_GL_AA = false で切る（GPU の仕事を減らす）
    const _aa = !(typeof window !== 'undefined' && window.__CAB_SOLIDS_GL_AA === false);
    // 奥行きの入れ物は「山で隠す」のときだけ使う（使わないときは毎コマ消すだけ）。旗 window.__CAB_SOLIDS_GL_DEPTH = false で持たない（従来）
    const _dp = !(typeof window !== 'undefined' && window.__CAB_SOLIDS_GL_DEPTH === false);
    const o = { alpha: true, antialias: _aa, depth: _dp, stencil: false, premultipliedAlpha: true };
    gl = canvas.getContext('webgl', o) || canvas.getContext('experimental-webgl', o);
  } catch (e) { return { gl: null, 失敗: String(e && e.message).slice(0, 120) }; }
  if (!gl) return { gl: null, 失敗: 'webgl が使えない' };
  let prog;
  try {
    const vs = _sglShader(gl, gl.VERTEX_SHADER, SGL_VS);
    const fs = _sglShader(gl, gl.FRAGMENT_SHADER, SGL_FS);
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
  // 【GPU が落ちたとき】ブラウザが GPU をリセットすると、この canvas の中身（頂点・シェーダ）は全部消える。
  //   消えている間は呼ぶ側が canvas 2D に落ち、戻ったら作り直す（solidsGLUsable が false を返す）
  if (!canvas._sglListen) {
    canvas._sglListen = true;
    canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); canvas._sglLost = true; }, false);
    canvas.addEventListener('webglcontextrestored', () => { canvas._sglLost = false; canvas._sglRestored = true; }, false);
  }
  canvas._sglRestored = false;
  // 【GPU が無いときは使わない】パソコンの GPU が使えない（ハードウェア描画が切られている・対応していない）と、
  //   ブラウザは WebGL を CPU でまねて描く（SwiftShader 等）。そのときは速くならず、縁をなめらかにする分だけ遅くなる
  //   （2026-11-28 実測: この検査環境で回転の 50ms を超えるコマ 37 → 62）。呼ぶ側が canvas 2D に落ちる。
  //   window.__CAB_SOLIDS_GL_FORCE = true で GPU が無くても使う（検査用）
  const 描き手 = solidsGLRendererName(gl);
  if (sglIsSoftwareRenderer(描き手) && !(typeof window !== 'undefined' && window.__CAB_SOLIDS_GL_FORCE === true)) {
    return { gl: null, 失敗: 'GPU が使えない（' + 描き手 + '）ので従来の描き方', ソフト: true, 描き手 };
  }
  // 頂点が 65,536 を超えたら 32bit の番号が要る（建物 1万棟なら超える）
  const u32 = !!gl.getExtension('OES_element_index_uint');
  return {
    gl, prog, u32, 描き手,
    aPos: gl.getAttribLocation(prog, 'aPos'),
    aOther: gl.getAttribLocation(prog, 'aOther'),
    aSide: gl.getAttribLocation(prog, 'aSide'),
    aCol: gl.getAttribLocation(prog, 'aCol'),
    uMVP: gl.getUniformLocation(prog, 'uMVP'),
    uHalfView: gl.getUniformLocation(prog, 'uHalfView'),
    uPxPerCab: gl.getUniformLocation(prog, 'uPxPerCab'),
    uDepth: gl.getUniformLocation(prog, 'uDepth'),
    uLineLift: gl.getUniformLocation(prog, 'uLineLift'),
    奥行きあり: !!(gl.getContextAttributes && gl.getContextAttributes() && gl.getContextAttributes().depth),
    bufPos: gl.createBuffer(), bufOther: gl.createBuffer(), bufSide: gl.createBuffer(), bufCol: gl.createBuffer(),
    bufIdx: gl.createBuffer(),
    頂点: 0, 番号: 0, 版: null,
  };
}

// いま使えるか（'使える' ／ '作り直す'（GPU が戻った）／ '使えない'）
function solidsGLUsable(G) {
  if (!G || !G.gl) return '使えない';
  const cv = G.gl.canvas;
  if (cv && cv._sglRestored) return '作り直す';
  if ((cv && cv._sglLost) || (typeof G.gl.isContextLost === 'function' && G.gl.isContextLost())) return '使えない';
  return '使える';
}

// WebGL がどの装置で描いているか（読めなければ空）
function solidsGLRendererName(gl) {
  try {
    const e = gl.getExtension('WEBGL_debug_renderer_info');
    const r = e ? gl.getParameter(e.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
    return String(r || '');
  } catch (e) { return ''; }
}
// CPU でまねて描いている（GPU を使っていない）か
function sglIsSoftwareRenderer(name) {
  return /SwiftShader|llvmpipe|softpipe|Software Rasterizer|Microsoft Basic Render|Mesa OffScreen/i.test(String(name || ''));
}

// 色の文字列 → [r,g,b]（'#rgb' '#rrggbb' 'rgb()' 'rgba()'）。読めなければ null
function sglParseColor(c) {
  const s = String(c == null ? '' : c).trim();
  let m = s.match(/^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/);
  if (m) {
    const h = m[1];
    if (h.length === 3) return [parseInt(h[0] + h[0], 16), parseInt(h[1] + h[1], 16), parseInt(h[2] + h[2], 16), 1];
    return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16), 1];
  }
  m = s.match(/^rgba?\(([^)]+)\)$/i);
  if (m) {
    const a = m[1].split(',').map(x => parseFloat(x));
    if (a.length >= 3 && a.slice(0, 3).every(Number.isFinite)) return [a[0], a[1], a[2], Number.isFinite(a[3]) ? a[3] : 1];
  }
  return null;
}

// 平面の多角形を三角形に割る（耳切り）。pts は [{x,y,z}]。戻りは番号の三つ組の平らな配列
//   面の法線の一番大きい軸を落とした2次元で切る（壁は縦、屋根は横）
function sglTriangulate(pts) {
  const n = pts.length;
  if (n < 3) return [];
  if (n === 3) return [0, 1, 2];
  // 面積ベクトル（Newell）
  let ax = 0, ay = 0, az = 0;
  for (let i = 0; i < n; i++) {
    const a = pts[i], b = pts[(i + 1) % n];
    ax += (a.y - b.y) * (a.z + b.z); ay += (a.z - b.z) * (a.x + b.x); az += (a.x - b.x) * (a.y + b.y);
  }
  const X = Math.abs(ax), Y = Math.abs(ay), Z = Math.abs(az);
  let u, v, 符;
  if (Z >= X && Z >= Y) { u = (p) => p.x; v = (p) => p.y; 符 = az >= 0 ? 1 : -1; }
  else if (X >= Y) { u = (p) => p.y; v = (p) => p.z; 符 = ax >= 0 ? 1 : -1; }
  else { u = (p) => p.z; v = (p) => p.x; 符 = ay >= 0 ? 1 : -1; }
  const P = pts.map(p => ({ x: u(p) * 符, y: v(p) }));   // 反時計回りにそろえる
  const verts = []; for (let i = 0; i < n; i++) verts.push(i);
  const cross = (a, b, c) => (P[b].x - P[a].x) * (P[c].y - P[a].y) - (P[b].y - P[a].y) * (P[c].x - P[a].x);
  const inTri = (p, a, b, c) => {
    const d1 = cross(a, b, p), d2 = cross(b, c, p), d3 = cross(c, a, p);
    return d1 >= -1e-12 && d2 >= -1e-12 && d3 >= -1e-12;
  };
  const out = [];
  let guard = n * n;
  while (verts.length > 3 && guard-- > 0) {
    let found = false;
    for (let i = 0; i < verts.length; i++) {
      const a = verts[(i - 1 + verts.length) % verts.length], b = verts[i], c = verts[(i + 1) % verts.length];
      if (cross(a, b, c) <= 1e-12) continue;
      let hit = false;
      for (const k of verts) {
        if (k === a || k === b || k === c) continue;
        if ((P[k].x === P[a].x && P[k].y === P[a].y) || (P[k].x === P[b].x && P[k].y === P[b].y) || (P[k].x === P[c].x && P[k].y === P[c].y)) continue;
        if (inTri(k, a, b, c)) { hit = true; break; }
      }
      if (hit) continue;
      out.push(a, b, c);
      verts.splice(i, 1);
      found = true;
      break;
    }
    if (!found) break;
  }
  if (verts.length === 3) out.push(verts[0], verts[1], verts[2]);
  else if (verts.length > 3) {
    // 自己交差などで耳が見つからない残り: 扇で埋める（穴は開けない）
    for (let i = 1; i + 1 < verts.length; i++) out.push(verts[0], verts[i], verts[i + 1]);
  }
  return out;
}

// 面の列から頂点と番号を作る。
//   pieces: [{ pts: [{x,y,z}], fill: [r,g,b,a(0..1)], stroke: [r,g,b,a] | null, lw: 線の太さ（CAB 座標）, edges?: [bool] }]
//   edges[i] === false の辺（pts[i]→pts[i+1]）には線を引かない（中庭の切れ目など・面の faces[].edges をそのまま渡す）
//   戻り: { pos, other, side, col, idx(Uint32Array), 範囲: Int32Array（piece ごとに [始め, 終わり)）, 頂点 }
//   piece の番号は面ごとに「塗り → 線」の順で並べる（canvas 2D が fill の後に stroke するのと同じ）。
function solidsGLBuild(pieces) {
  let nv = 0, ni = 0;
  const tris = new Array(pieces.length);
  for (let k = 0; k < pieces.length; k++) {
    const p = pieces[k], n = p.pts.length;
    // p.tris … 三角形の番号を呼ぶ側が決めた片（円柱の側面の細い帯・円の上面の扇・2026-12-10）。無ければ耳切り
    const t = Array.isArray(p.tris) ? p.tris : sglTriangulate(p.pts);
    tris[k] = t;
    nv += n; ni += t.length;
    // 線を引かない辺（p.edges[i] === false＝中庭の切れ目・壁のセルの内側の境目）は数えない
    if (p.stroke) { let ne = n; if (Array.isArray(p.edges)) { ne = 0; for (let i = 0; i < n; i++) if (p.edges[i] !== false) ne++; } nv += ne * 4; ni += ne * 6; }
  }
  const pos = new Float32Array(nv * 3), other = new Float32Array(nv * 3);
  const side = new Float32Array(nv), col = new Uint8Array(nv * 4);
  const idx = new Uint32Array(ni), 範囲 = new Int32Array(pieces.length * 2);
  const 塗り終わり = new Int32Array(pieces.length);   // piece ごとに、塗りの番号が終わる所（ここから先が線）
  // piece ごとに、塗りが不透明か（1）。不透明な面の線は回している間、並べ直しの外の「線の層」で描ける（solidsGLOrder の 静的）
  const 不透明 = new Uint8Array(pieces.length);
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
    const p = pieces[k], P = p.pts, n = P.length;
    範囲[k * 2] = ii;
    const base = vi;
    // p.cols … 頂点ごとの色（円柱の側面の向きの濃淡・2026-12-10）。シェーダが三角形の中でなめらかに混ぜる。無ければ p.fill 1色
    const C = Array.isArray(p.cols) && p.cols.length === n ? p.cols : null;
    for (let i = 0; i < n; i++) put(P[i], P[i], 0, C ? C[i] : p.fill);
    for (const t of tris[k]) idx[ii++] = base + t;
    塗り終わり[k] = ii;
    { const a = (p.fill && p.fill[3] != null) ? p.fill[3] : 1; 不透明[k] = (!C && a >= 0.999) ? 1 : 0; }
    if (p.stroke) {
      const w = p.lw > 0 ? p.lw : 0.5;
      for (let i = 0; i < n; i++) {
        if (Array.isArray(p.edges) && p.edges[i] === false) continue;
        const A = P[i], B = P[(i + 1) % n];
        const a1 = put(A, B, w, p.stroke), a2 = put(A, B, -w, p.stroke);
        const b1 = put(B, A, w, p.stroke), b2 = put(B, A, -w, p.stroke);
        // a1(A の +側) a2(A の −側) b1(B の −側) b2(B の +側) で四角になる（シェーダの向きの決め方より）
        idx[ii++] = a1; idx[ii++] = a2; idx[ii++] = b1;
        idx[ii++] = a1; idx[ii++] = b1; idx[ii++] = b2;
      }
    }
    範囲[k * 2 + 1] = ii;
  }
  return { pos, other, side, col, idx, 範囲, 塗り終わり, 不透明, 頂点: vi };
}

// いくつもの組み立て結果を順につなぐ（2026-12-08）。中身は全部の pieces を順に solidsGLBuild したのと同じ
//   前 … 前回つないだ結果（solidsGLConcatMany の返り値）。前回と先頭から同じ部品が続く間は、その分はそのまま使い、
//   変わった後ろだけを前回の入れ物に書き足す（入れ物は少し大きめに取ってある。はみ出すときだけ取り直して全部書く）。
//   押し出しの矢印を引いている間に変わるのは後ろの1件だけ。毎回 3万面ぶん（約30MB）を写し直していた（1回 約25ms＋片付けの手間）。
//   ★入れ物を前回の結果と共有するので、前回の結果（古い D.B）はもう使わないこと（呼ぶ側は新しい結果だけを使う）
//   返り値の 頂点・番号数・片数 が中身の長さ（pos などの入れ物はそれより長いことがある）
let _sglConcatSerial = 0;
function solidsGLConcatMany(parts, 前) {
  let n = 0, ni = 0, np = 0;
  for (const P of parts) { n += P.頂点; ni += P.idx.length; np += P.塗り終わり.length; }
  const 使う = 前 && 前.部品 && !(typeof window !== 'undefined' && window.__CAB_GL_CONCAT_PREFIX === false);
  // 前回と同じ部品が先頭から何個続くか
  let k0 = 0, v = 0, i = 0, p = 0;
  if (使う) {
    const 旧 = 前.部品;
    while (k0 < parts.length && k0 < 旧.length && parts[k0] === 旧[k0]) { const P = parts[k0]; v += P.頂点; i += P.idx.length; p += P.塗り終わり.length; k0++; }
  }
  let pos, other, side, col, idx, 範囲, 塗り終わり, 不透明;
  const 入る = 使う && k0 > 0 && 前.side.length >= n && 前.idx.length >= ni && 前.塗り終わり.length >= np && !!前.不透明 && 前.不透明.length >= np;
  if (入る) {
    ({ pos, other, side, col, idx, 範囲, 塗り終わり, 不透明 } = 前);
  } else {
    const cn = Math.ceil(n * 1.25) + 1024, ci = Math.ceil(ni * 1.25) + 4096, cp = Math.ceil(np * 1.25) + 256;
    pos = new Float32Array(cn * 3); other = new Float32Array(cn * 3); side = new Float32Array(cn); col = new Uint8Array(cn * 4);
    idx = new Uint32Array(ci); 範囲 = new Int32Array(cp * 2); 塗り終わり = new Int32Array(cp); 不透明 = new Uint8Array(cp);
    k0 = 0; v = 0; i = 0; p = 0;
  }
  const 同じ頂点 = v;
  for (let k = k0; k < parts.length; k++) {
    const P = parts[k], nv = P.頂点;
    pos.set(P.pos.subarray(0, nv * 3), v * 3); other.set(P.other.subarray(0, nv * 3), v * 3);
    side.set(P.side.subarray(0, nv), v); col.set(P.col.subarray(0, nv * 4), v * 4);
    const pi = P.idx, L = pi.length;
    for (let q = 0; q < L; q++) idx[i + q] = pi[q] + v;
    const pp = P.塗り終わり.length, pr = P.範囲, pe = P.塗り終わり;
    for (let q = 0; q < pp * 2; q++) 範囲[p * 2 + q] = pr[q] + i;
    for (let q = 0; q < pp; q++) 塗り終わり[p + q] = pe[q] + i;
    if (P.不透明) 不透明.set(P.不透明.subarray(0, pp), p); else 不透明.fill(0, p, p + pp);
    v += nv; i += L; p += pp;
  }
  if (前 && 入る) 前.部品 = null;   // 前回の結果はもう正しくない（入れ物を書き換えた）。次に誤って使われないように印を消す
  return { pos, other, side, col, idx, 範囲, 塗り終わり, 不透明, 頂点: n, 番号数: ni, 片数: np,
    部品: parts.slice(), 同じ頂点: 入る ? 同じ頂点 : 0, 番: ++_sglConcatSerial, 前番: (前 && 前.番) || 0 };
}

// 頂点を送る（形が変わったときだけ）。版が同じなら送らない
function solidsGLUpload(G, B, 版) {
  if (!G || !G.gl) return false;
  const gl = G.gl;
  if (版 != null && G.版 === 版) { G.送った = false; return true; }
  if (B.頂点 > 65535 && !G.u32) return false;   // 32bit の番号が使えない GPU では描けない（呼ぶ側が canvas 2D に落ちる）
  // 【後ろだけ送る・2026-12-08】いま GPU にある形（G.B）が、この形を組み立てたときの「前回」と同じで、前半が丸写しなら、
  //   変わった後ろだけ送る（押し出しの矢印を引いている間に変わるのは後ろの1件だけ。毎回 全部の頂点を送っていた）。
  //   入れ物は少し大きめに取っておき、はみ出すときだけ取り直して全部送る。旗 window.__CAB_GL_UPLOAD_TAIL = false で従来（毎回全部）
  const 尾だけ = !(typeof window !== 'undefined' && window.__CAB_GL_UPLOAD_TAIL === false)
    && G.B && G.B.番 && B.前番 === G.B.番 && B.同じ頂点 > 0 && G.容量 >= B.頂点;
  if (尾だけ) {
    const v0 = B.同じ頂点, n = B.頂点;
    if (n > v0) {
      gl.bindBuffer(gl.ARRAY_BUFFER, G.bufPos); gl.bufferSubData(gl.ARRAY_BUFFER, v0 * 12, B.pos.subarray(v0 * 3, n * 3));
      gl.bindBuffer(gl.ARRAY_BUFFER, G.bufOther); gl.bufferSubData(gl.ARRAY_BUFFER, v0 * 12, B.other.subarray(v0 * 3, n * 3));
      gl.bindBuffer(gl.ARRAY_BUFFER, G.bufSide); gl.bufferSubData(gl.ARRAY_BUFFER, v0 * 4, B.side.subarray(v0, n));
      gl.bindBuffer(gl.ARRAY_BUFFER, G.bufCol); gl.bufferSubData(gl.ARRAY_BUFFER, v0 * 4, B.col.subarray(v0 * 4, n * 4));
    }
    G.尾だけ送った = (G.尾だけ送った || 0) + 1;
  } else if (!(typeof window !== 'undefined' && window.__CAB_GL_UPLOAD_TAIL === false)) {
    const 容量 = Math.ceil(B.頂点 * 1.25) + 1024;
    const 取る = (buf, 単, 中身) => { gl.bindBuffer(gl.ARRAY_BUFFER, buf); gl.bufferData(gl.ARRAY_BUFFER, 容量 * 単, gl.DYNAMIC_DRAW); gl.bufferSubData(gl.ARRAY_BUFFER, 0, 中身); };
    const n = B.頂点;
    取る(G.bufPos, 12, B.pos.subarray(0, n * 3)); 取る(G.bufOther, 12, B.other.subarray(0, n * 3)); 取る(G.bufSide, 4, B.side.subarray(0, n)); 取る(G.bufCol, 4, B.col.subarray(0, n * 4));
    G.容量 = 容量;
  } else {
    const n = B.頂点;
    gl.bindBuffer(gl.ARRAY_BUFFER, G.bufPos); gl.bufferData(gl.ARRAY_BUFFER, B.pos.subarray(0, n * 3), gl.STATIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, G.bufOther); gl.bufferData(gl.ARRAY_BUFFER, B.other.subarray(0, n * 3), gl.STATIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, G.bufSide); gl.bufferData(gl.ARRAY_BUFFER, B.side.subarray(0, n), gl.STATIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, G.bufCol); gl.bufferData(gl.ARRAY_BUFFER, B.col.subarray(0, n * 4), gl.STATIC_DRAW);
    G.容量 = 0;
  }
  // 番号の入れ物は最大の長さで1回だけ確保し、並べ直しのたびに中身だけ書き換える（毎コマ確保しない）。足りるなら取り直さない
  const _番号数 = B.番号数 != null ? B.番号数 : B.idx.length;
  if (!尾だけ || !G.idxCpu || G.idxCpu.length < _番号数) {
    const 長 = 尾だけ ? Math.ceil(_番号数 * 1.25) : _番号数;
    G.idxCpu = G.u32 ? new Uint32Array(長) : new Uint16Array(長);
    // 番号の入れ物は3つ（solidsGLOrder が送るたびに次の入れ物へ書く）。1つ目は従来の bufIdx
    if (!G.idxRing) G.idxRing = [G.bufIdx, gl.createBuffer(), gl.createBuffer()];
    for (const b0 of G.idxRing) { gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, b0); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, G.idxCpu.byteLength || 4, gl.DYNAMIC_DRAW); }
  }
  G.idxK = 0; G.bufIdx = G.idxRing[0];
  G.B = B;
  G.頂点 = B.頂点;
  G.版 = (版 != null) ? 版 : null;
  G.並べ = null;          // 並べ順は作り直す
  G.番号 = 0;
  G.送った = true;
  return true;
}

// 並べ順（piece の番号の列）から三角形の番号を送る
//   線なし … true なら塗りだけ送る（回している間に線を省く旗 __CAB_GL_MOVE_NO_LINES のとき・送る番号が約5分の1）
//   静的 … true なら不透明な面は塗りだけを先に並べ、その線は並べ直しの外の「線の層」（solidsGLStaticLines）で描く。
//     半透明な面（塗り＋線）はその後ろに今まで通り奥→手前で並べる（solidsGLDraw が 不透明の塗り → 線の層 → 半透明 の順に描く）。
//     奥行きを書く描き方（solidsGLDepthBegin の 深）のときだけ呼ぶ側が立てる
function solidsGLOrder(G, 列, 長さ, 線なし, 静的) {
  if (!G || !G.gl || !G.B) return 0;
  const gl = G.gl, B = G.B;
  const out = G.idxCpu;
  let o = 0;
  G.不透明番号 = 0; G.静的 = false;
  if (静的 && B.不透明 && !線なし && !(typeof window !== 'undefined' && window.__CAB_GL_SORT_TYPED === false)) {
    // 【回している間も線を省かずに軽く・2026-12-10 ユーザー回答「回している間も線を省くな。ただし重くなるな」】
    //   送る番号の約8割は線。不透明な面は奥行きで前後が決まるので、その線を並べ順に入れる必要は無い。
    //   並べ直すたびに作って送る番号を塗りだけにし、線は形が変わったときに1回だけ送る（solidsGLStaticLines）
    const idx = B.idx, 範 = B.範囲, 塗 = B.塗り終わり, 不 = B.不透明, u32 = G.u32;
    for (let k = 0; k < 長さ; k++) {
      const q = 列[k]; if (!不[q]) continue;
      const s0 = 範[q * 2], e = 塗[q];
      if (e <= s0) continue;
      if (u32 && e - s0 > 64) { out.set(idx.subarray(s0, e), o); o += e - s0; }
      else for (let i = s0; i < e; i++) out[o++] = idx[i];
    }
    G.不透明番号 = o;
    for (let k = 0; k < 長さ; k++) {
      const q = 列[k]; if (不[q]) continue;
      const s0 = 範[q * 2], e = 範[q * 2 + 1];
      if (e <= s0) continue;
      if (u32 && e - s0 > 64) { out.set(idx.subarray(s0, e), o); o += e - s0; }
      else for (let i = s0; i < e; i++) out[o++] = idx[i];
    }
    G.静的 = true;
  } else if (typeof window !== 'undefined' && window.__CAB_GL_SORT_TYPED === false) {
    for (let k = 0; k < 長さ; k++) {
      const p = 列[k], s = B.範囲[p * 2], e = B.範囲[p * 2 + 1];
      if (e <= s) continue;
      if (G.u32) out.set(B.idx.subarray(s, e), o);
      else for (let i = s; i < e; i++) out[o + i - s] = B.idx[i];
      o += e - s;
    }
  } else {
    // 【2026-11-30】面ごとに subarray を作ると、10万面で毎コマ10万個の入れ物ができる（実測 1コマ約13ms）。
    //   短い範囲は手元の変数で1つずつ写す（中身は同じ）。長い範囲（円柱の側面をまとめた物など）だけ set を使う
    const idx = B.idx, 範 = B.範囲, u32 = G.u32, 塗 = (線なし && B.塗り終わり) ? B.塗り終わり : null;
    for (let k = 0; k < 長さ; k++) {
      const p = 列[k] * 2, s = 範[p], e = 塗 ? 塗[列[k]] : 範[p + 1];
      if (e <= s) continue;
      if (u32 && e - s > 64) { out.set(idx.subarray(s, e), o); o += e - s; }
      else for (let i = s; i < e; i++) out[o++] = idx[i];
    }
  }
  // 【番号の入れ物を3つで回す・2026-11-30 利用者の自己診断（Radeon 780M）: 主スレッドは1コマ3〜6msなのに10fps。
  //   並べ直しを0.15秒ごとに間引くと17fpsになった＝並べ直しのたびの送り直しで GPU が待っている】
  //   直前のコマで描いている最中の入れ物へ書き込むと、ブラウザ（ANGLE）は描き終わるのを待つか中身を丸ごと写し直す。
  //   送るたびに別の入れ物へ書き、描くのはいま書いた入れ物にする（中身は同じ）。
  // 【既定は1つに戻す・2026-12-08 利用者の自己診断（Radeon 780M）2回】3つで回すより1つの方が速かった
  //   （31→39fps・41→52fps。1つのときは 50ms を超えるコマ 0/103）。回している間の並べ直しは間引いてあるので、
  //   1つでも GPU を待たせない。並べ直しを数コマに分ける仕事（solidsGLOrderBegin）は3つが前提なので、既定では一緒に止まる。
  //   旗 window.__CAB_GL_IDX_RING = true で3つで回す（12/7 までの既定＝陽性対照）
  const 回す = (typeof window !== 'undefined' && window.__CAB_GL_IDX_RING === true);
  if (回す && G.idxRing && G.idxRing.length) {
    G.idxK = ((G.idxK || 0) + 1) % G.idxRing.length;
    G.bufIdx = G.idxRing[G.idxK];
  } else if (G.idxRing && G.idxRing.length) { G.idxK = 0; G.bufIdx = G.idxRing[0]; }
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, G.bufIdx);
  if (o) gl.bufferSubData(gl.ELEMENT_ARRAY_BUFFER, 0, out.subarray(0, o));
  G.番号 = o;
  G.送り直し = (G.送り直し || 0) + 1;
  return o;
}

// ══ 並べ直しを数コマに分ける・2026-11-30 ユーザー報告「回転させるときがやはりじゃっかんカクつく」══
// 【なぜ】回している間の並べ直し（0.15秒に1回）は、番号の列（約325万個）を作り直して GPU へ送るので1回で十数ms〜。
//   その1コマだけ重く、0.15秒ごとにコマが遅れる＝カクつく（利用者の自己診断: 重いコマで フレームの処理 27ms）。
// 【どうする】番号の列を作る仕事と送る仕事を、1コマ数msずつに分けて進める。描くのは出来上がるまで前の並び（前の入れ物）のまま。
//   出来上がったら、いま描いていない入れ物へ送り終えた所で差し替える（3つの入れ物を回すので、描いている最中の入れ物には書かない）。
//   中身は一度に作るのと同じ（同じ並び・同じ番号）。止まったときは呼ぶ側が今まで通りその場で正確に並べ直す。
// 仕事を始める（番号の列はまだ作らない）。入れ物を回さない設定（既定・__CAB_GL_IDX_RING が true でない）では分けられないので null
// 並べ直しを数コマに分けられるか（入れ物3つが前提）。呼ぶ側（App.jsx の _分ける）とここが同じ物を見る
//   ★分けられないのに分ける側へ進むと、回している間に並べ直しが一度も起きない（2026-12-08 検査 G16 で発覚）
function solidsGLSplitOn() {
  return typeof window !== 'undefined' && window.__CAB_GL_IDX_RING === true && window.__CAB_GL_SORT_TYPED !== false;
}
function solidsGLOrderBegin(G, 列, 長さ, 線なし) {
  if (!G || !G.gl || !G.B || !G.idxRing || G.idxRing.length < 2) return null;
  if (!solidsGLSplitOn()) return null;
  return { 列, 長さ, 線なし, B: G.B, k: 0, o: 0, 段: '作る', 送り先: -1, 送った: 0, コマ: 0 };
}
// 仕事を進める。予算ms を使い切ったら止める。終わって差し替えたら true（終わっていなければ false・取り消すべきなら null）
function solidsGLOrderStep(G, J, 予算ms) {
  if (!G || !G.gl || !J || J.B !== G.B) return null;
  const gl = G.gl, B = G.B, out = G.idxCpu;
  const t0 = performance.now(), 予算 = Number.isFinite(予算ms) ? 予算ms : Infinity;
  J.コマ++;
  if (J.段 === '作る') {
    const idx = B.idx, 範 = B.範囲, u32 = G.u32, 塗 = (J.線なし && B.塗り終わり) ? B.塗り終わり : null, 列 = J.列;
    let k = J.k, o = J.o;
    while (k < J.長さ) {
      const 区切り = Math.min(J.長さ, k + 4096);
      for (; k < 区切り; k++) {
        const p = 列[k] * 2, s = 範[p], e = 塗 ? 塗[列[k]] : 範[p + 1];
        if (e <= s) continue;
        if (u32 && e - s > 64) { out.set(idx.subarray(s, e), o); o += e - s; }
        else for (let i = s; i < e; i++) out[o++] = idx[i];
      }
      if (performance.now() - t0 >= 予算) break;
    }
    J.k = k; J.o = o;
    if (k < J.長さ) return false;
    J.段 = '送る';
    // 送り先＝次の入れ物（いま描いている入れ物でも、1つ前に描いた入れ物でもない）
    J.送り先 = ((G.idxK || 0) + 1) % G.idxRing.length;
    if (performance.now() - t0 >= 予算) return false;
  }
  if (J.段 === '送る') {
    const 単 = out.BYTES_PER_ELEMENT;
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, G.idxRing[J.送り先]);
    const 一回 = 1 << 19;   // 約52万個ずつ
    while (J.送った < J.o) {
      const n = Math.min(一回, J.o - J.送った);
      gl.bufferSubData(gl.ELEMENT_ARRAY_BUFFER, J.送った * 単, out.subarray(J.送った, J.送った + n));
      J.送った += n;
      if (J.送った < J.o && performance.now() - t0 >= 予算) { gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, G.bufIdx); return false; }
    }
    // 差し替え（描くのは送り終えた入れ物）
    G.idxK = J.送り先; G.bufIdx = G.idxRing[J.送り先];
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, G.bufIdx);
    G.番号 = J.o; G.静的 = false; G.不透明番号 = 0;   // 分けて作る並べは線の層を使わない（塗り＋線を全部並べる）
    G.送り直し = (G.送り直し || 0) + 1;
    J.段 = '済';
    return true;
  }
  return J.段 === '済';
}

// ══ 不透明な面の線の層（回している間・並べ直しの外）・2026-12-10 ══
//   いま GPU にある形（G.B）の不透明な面の線の番号を1つの列にして送る。形が同じなら送らない（向きが変わっても作り直さない）
function solidsGLStaticLines(G) {
  if (!G || !G.gl || !G.B || !G.B.不透明) return 0;
  // 塊で描く片（G.塊の片）はここに入れない（塊の線は塊ごとに描く・2026-12-12）
  const 外 = G.塊の片 || null, 外版 = G.塊の片版 || 0;
  if (G.線の層 && G.線の層.B === G.B && G.線の層.外版 === 外版) return G.線の層.数;
  const gl = G.gl, B = G.B, 範 = B.範囲, 塗 = B.塗り終わり, 不 = B.不透明;
  const np = B.片数 != null ? B.片数 : 塗.length;
  let n = 0;
  for (let q = 0; q < np; q++) if (不[q] && !(外 && 外[q])) { const d = 範[q * 2 + 1] - 塗[q]; if (d > 0) n += d; }
  const 列 = G.u32 ? new Uint32Array(n) : new Uint16Array(n), idx = B.idx;
  let o = 0;
  for (let q = 0; q < np; q++) if (不[q] && !(外 && 外[q])) { const s0 = 塗[q], e = 範[q * 2 + 1]; for (let i = s0; i < e; i++) 列[o++] = idx[i]; }
  if (!G.線の層) G.線の層 = { buf: gl.createBuffer() };
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, G.線の層.buf);
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, 列, gl.STATIC_DRAW);
  if (G.bufIdx) gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, G.bufIdx);
  G.線の層.B = G.B; G.線の層.数 = n; G.線の層.外版 = 外版;
  G.線の層を作った = (G.線の層を作った || 0) + 1;
  return n;
}
// 線を手前へ出す量（NDC）。奥行きの範囲 -1〜1 の 1/50000（地図の奥行きが数 km でも数 cm＝裏の辺は手前の面に隠れたまま）
const SGL_LINE_LIFT = 2e-5;

// 描く。mat は makeProjMatrix の列優先16要素。cw, ch は CSS 画素の大きさ、sc は letterbox の倍率
// 【canvas の大きさ】変わったときだけ代入する（毎回代入すると中身が消える・確保し直しで重い）
function solidsGLDraw(G, mat, cw, ch, dpr, sc, occ, 塊描き) {
  if (!G || !G.gl) return 0;
  const gl = G.gl, cv = gl.canvas;
  const w = Math.max(1, Math.round(cw * (dpr || 1)));
  const h = Math.max(1, Math.round(ch * (dpr || 1)));
  if (cv.width !== w) cv.width = w;
  if (cv.height !== h) cv.height = h;
  gl.viewport(0, 0, w, h);
  gl.clearColor(0, 0, 0, 0);
  gl.clear(gl.COLOR_BUFFER_BIT);
  const _遠あり = !!(G.遠描き && G.遠描き.列 && G.遠描き.列.length);
  if (!G.番号 && !(塊描き && (塊描き.塗n || 塊描き.線n)) && !_遠あり) return 0;
  gl.disable(gl.CULL_FACE);
  solidsGLDepthBegin(G, occ);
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
  at(G.bufPos, G.aPos, 3, gl.FLOAT, false);
  at(G.bufOther, G.aOther, 3, gl.FLOAT, false);
  at(G.bufSide, G.aSide, 1, gl.FLOAT, false);
  at(G.bufCol, G.aCol, 4, gl.UNSIGNED_BYTE, true);
  const 型 = G.u32 ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT;
  if (G.uLineLift) gl.uniform1f(G.uLineLift, 0);
  // 【塊（画面に入る所だけ）・2026-12-12】塊で描く不透明な建物を先に描く（奥行きを書く）。線は手前へ少し出して奥行きを比べるだけ。
  //   並べ順の番号（G.番号）にはこの建物は入っていない（呼ぶ側が外して並べている）。奥行きの入れ物が使えるときだけ呼ばれる
  const 塊の数 = solidsGLDrawChunks(G, 塊描き);
  if (!G.番号 && !塊の数) return G.遠描いた || 0;
  // 不透明の塗り → 線の層 → 半透明（塗り＋線）の順（solidsGLOrder の 静的）。不透明な面が先に奥行きを書くので、
  //   半透明な面の後ろの不透明な線は今まで通り透けて見え、不透明な面の後ろの線は隠れる
  if (G.静的 && gl.isEnabled(gl.DEPTH_TEST)) {
    const n線 = solidsGLStaticLines(G), n不 = G.不透明番号 || 0;
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, G.bufIdx);
    if (n不) gl.drawElements(gl.TRIANGLES, n不, 型, 0);
    if (n線) {
      if (G.uLineLift) gl.uniform1f(G.uLineLift, SGL_LINE_LIFT);
      const 書く = gl.getParameter(gl.DEPTH_WRITEMASK);
      gl.depthMask(false);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, G.線の層.buf);
      gl.drawElements(gl.TRIANGLES, n線, 型, 0);
      gl.depthMask(!!書く);
      if (G.uLineLift) gl.uniform1f(G.uLineLift, 0);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, G.bufIdx);
    }
    if (G.番号 > n不) gl.drawElements(gl.TRIANGLES, G.番号 - n不, 型, n不 * (G.u32 ? 4 : 2));
    return G.番号 + n線 + 塊の数;
  }
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, G.bufIdx);
  if (G.番号) gl.drawElements(gl.TRIANGLES, G.番号, 型, 0);
  return G.番号 + 塊の数;
}

// ══ 塊（画面に入る所だけ描く・小さく写る建物は簡単な形で）・2026-12-12 ユーザー指示 ══
//   「非表示範囲を表示するようなカメラ移動をした時に重くならなければその方法がいいじゃん」
//   不透明な建物（取り込んだ建物の大半）は奥行きで前後が決まるので、並べ順に入れなくてよい。範囲を塊（升目）に分け、
//   塊ごとに番号（塗り｜線｜屋根）を続けて並べた列を **1回だけ** GPU に置く。カメラが動いたら、画面に入る塊の範囲だけを選んで描く
//   （番号の作り直し・送り直しは無い＝隠れていた所が見えるように動かしても重くならない）。
//   塊の中は建物の大きさの順（大→小）に並べてあるので、「画面で4画素以上の建物」は塊の頭からの範囲、それ未満は残りの範囲になる。
// 塊の建物を描く（建物の頂点の入れ物を結んだ後に呼ぶ・solidsGLDraw と cabPlanesGL の cpgDraw が同じこれを呼ぶ）。
//   塗り（奥行きを書く）→ 線（手前へ少し出し、奥行きを比べるだけ）。奥行きの比べが有効なときだけ描く。戻りは描いた番号の数
function solidsGLDrawChunks(G, 塊描き) {
  if (!塊描き || !G || !G.gl || !G.塊 || !G.塊.buf) return 0;
  const gl = G.gl;
  if (!gl.isEnabled(gl.DEPTH_TEST)) return 0;
  let n = 0;
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, G.塊.buf);
  n += _sglDrawRanges(G, 塊描き.塗始, 塊描き.塗数, 塊描き.塗n);
  if (塊描き.線n) {
    if (G.uLineLift) gl.uniform1f(G.uLineLift, SGL_LINE_LIFT);
    const 書く = gl.getParameter(gl.DEPTH_WRITEMASK);
    gl.depthMask(false);
    n += _sglDrawRanges(G, 塊描き.線始, 塊描き.線数, 塊描き.線n);
    gl.depthMask(!!書く);
    if (G.uLineLift) gl.uniform1f(G.uLineLift, 0);
  }
  if (G.bufIdx) gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, G.bufIdx);
  return n;
}
// ══ 遠くの塊を上から見た屋根の絵にする・2026-12-12 ══（地面に貼るのは terrainGL.js の terrainGLSetFarTex の説明）
//   塊の屋根（塊の番号の列の「屋根」の範囲）を、範囲全体を真上から見た正方形の絵（size×size）に描き、画素を返す（色に不透明度を掛けた値）。
//   色は建物を描くときと同じ頂点の色（屋根の明るさは向きに依らない）。高い屋根が手前（奥行きで決める）。
//   描く入れ物（絵・奥行き）は描き終えたら捨てる（手元に残すのは返した画素だけ・送り先は地面の描き方）。
//   範囲 … { 始め: Int32Array, 数: Int32Array, n }（番号の個数）。mat … 真上から見る行列（列優先）
function solidsGLFarTexBake(G, 範囲, mat, size) {
  if (!G || !G.gl || !G.塊 || !G.塊.buf || !範囲 || !範囲.n) return null;
  const gl = G.gl;
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, size, size, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.bindTexture(gl.TEXTURE_2D, null);
  const rb = gl.createRenderbuffer();
  gl.bindRenderbuffer(gl.RENDERBUFFER, rb);
  gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT16, size, size);
  gl.bindRenderbuffer(gl.RENDERBUFFER, null);
  const fb = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
  gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, rb);
  let px = null;
  try {
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) return null;
    gl.viewport(0, 0, size, size);
    gl.colorMask(true, true, true, true);
    gl.clearColor(0, 0, 0, 0); gl.clearDepth(1); gl.depthMask(true);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL);
    gl.disable(gl.CULL_FACE);
    gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.useProgram(G.prog);
    gl.uniformMatrix4fv(G.uMVP, false, mat);
    gl.uniform2f(G.uHalfView, size / 2, size / 2);
    gl.uniform1f(G.uPxPerCab, 1);
    if (G.uDepth) gl.uniform1f(G.uDepth, 1);
    if (G.uLineLift) gl.uniform1f(G.uLineLift, 0);
    if (G.occ && G.occ.aPos >= 0) gl.disableVertexAttribArray(G.occ.aPos);
    _sglBindSolidAttrs(G);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, G.塊.buf);
    _sglDrawRanges(G, 範囲.始め, 範囲.数, 範囲.n);
    px = new Uint8Array(size * size * 4);
    gl.readPixels(0, 0, size, size, gl.RGBA, gl.UNSIGNED_BYTE, px);
  } finally {
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.deleteFramebuffer(fb); gl.deleteRenderbuffer(rb); gl.deleteTexture(tex);
    if (G.bufIdx) gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, G.bufIdx);
  }
  return px;
}
// 建物の頂点の入れ物を結ぶ（solidsGLDraw と同じ並び）
function _sglBindSolidAttrs(G) {
  const gl = G.gl;
  const at = (buf, loc, size, type, norm) => {
    if (loc < 0 || !buf) return;
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, size, type, norm, 0, 0);
  };
  at(G.bufPos, G.aPos, 3, gl.FLOAT, false);
  at(G.bufOther, G.aOther, 3, gl.FLOAT, false);
  at(G.bufSide, G.aSide, 1, gl.FLOAT, false);
  at(G.bufCol, G.aCol, 4, gl.UNSIGNED_BYTE, true);
}
// 並べ順の番号の入れ物を小さくする（塊で描く建物を並べ順から外したとき。足りる長さの1.25倍より大きければ取り直す）
function solidsGLShrinkOrder(G, 要る) {
  if (!G || !G.gl || !G.idxCpu) return false;
  const 長 = Math.max(1024, Math.ceil(要る * 1.25));
  if (G.idxCpu.length <= 長 * 1.6 && G.idxCpu.length >= 要る) return false;
  const gl = G.gl;
  G.idxCpu = G.u32 ? new Uint32Array(長) : new Uint16Array(長);
  if (G.idxRing) for (const b0 of G.idxRing) { gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, b0); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, G.idxCpu.byteLength || 4, gl.DYNAMIC_DRAW); }
  G.idxK = 0; if (G.idxRing) G.bufIdx = G.idxRing[0];
  G.番号 = 0; G.並べ = null;
  return true;
}
// 塊の番号の列を GPU に置く（版が同じなら送らない）
function solidsGLChunksUpload(G, idx, 版) {
  if (!G || !G.gl || !idx) return false;
  const gl = G.gl;
  if (!G.塊) G.塊 = { buf: gl.createBuffer(), 版: null, md: gl.getExtension('WEBGL_multi_draw') || null };
  if (版 != null && G.塊.版 === 版) return true;
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, G.塊.buf);
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, idx, gl.STATIC_DRAW);
  G.塊.版 = 版; G.塊.数 = idx.length;
  if (G.bufIdx) gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, G.bufIdx);
  return true;
}
// 範囲の列（始め・数は番号の個数）を描く。まとめて描く部品（WEBGL_multi_draw）があれば1回で。戻りは描いた番号の数
//   旗 window.__CAB_GL_MULTI_DRAW = false で1つずつ描く（陽性対照・部品の無い GPU と同じ）
function _sglDrawRanges(G, 始め, 数, n) {
  if (!n) return 0;
  const gl = G.gl, 型 = G.u32 ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT, 単 = G.u32 ? 4 : 2;
  let 計 = 0;
  for (let i = 0; i < n; i++) 計 += 数[i];
  const md = G.塊 && G.塊.md;
  if (md && !(typeof window !== 'undefined' && window.__CAB_GL_MULTI_DRAW === false)) {
    let off = G.塊.offs;
    if (!off || off.length < n) off = G.塊.offs = new Int32Array(Math.max(n, 256));
    for (let i = 0; i < n; i++) off[i] = 始め[i] * 単;
    md.multiDrawElementsWEBGL(gl.TRIANGLES, 数, 0, 型, off, 0, n);
  } else for (let i = 0; i < n; i++) gl.drawElements(gl.TRIANGLES, 数[i], 型, 始め[i] * 単);
  G.塊.描いた回数 = (G.塊.描いた回数 || 0) + 1;
  return 計;
}

// ══ 毎コマ引く少しの線を建物の上に重ねる（円柱の見た目の左右の端＝輪郭・2026-12-10）══
//   建物（solidsGLDraw / cpgDraw）を描いた直後に呼ぶ。シェーダ・頂点の並びは建物と同じ（線は同じ「細い四角」）。
//   奥行きは比べるが書かない（手前の建物に隠れる・後から描く物の邪魔をしない）。
//   lines: [{ a: {x,y,z}, b: {x,y,z}, col: [r,g,b,a(0..1)], w: 太さ（CAB 座標） }]。数は円柱の数×2 なので毎回送ってよい
function solidsGLDrawLines(G, lines, mat, dpr, sc, occ) {
  if (!G || !G.gl || !lines || !lines.length) return 0;
  const gl = G.gl, n = Math.min(lines.length, 16000);
  if (!G.上線) G.上線 = { pos: gl.createBuffer(), other: gl.createBuffer(), side: gl.createBuffer(), col: gl.createBuffer(), idx: gl.createBuffer() };
  const L = G.上線;
  const pos = new Float32Array(n * 12), other = new Float32Array(n * 12), side = new Float32Array(n * 4), col = new Uint8Array(n * 16), idx = new Uint16Array(n * 6);
  for (let k = 0; k < n; k++) {
    const e = lines[k], w = e.w > 0 ? e.w : 0.5, c = e.col || [0, 0, 0, 1];
    const A = e.a, B = e.b, ca = Math.max(0, Math.min(255, Math.round((c[3] == null ? 1 : c[3]) * 255)));
    const 頂 = [[A, B, w], [A, B, -w], [B, A, w], [B, A, -w]];
    for (let j = 0; j < 4; j++) { const v = k * 4 + j, [P, Q, s2] = 頂[j];
      pos[v * 3] = P.x; pos[v * 3 + 1] = P.y; pos[v * 3 + 2] = P.z;
      other[v * 3] = Q.x; other[v * 3 + 1] = Q.y; other[v * 3 + 2] = Q.z;
      side[v] = s2; col[v * 4] = c[0]; col[v * 4 + 1] = c[1]; col[v * 4 + 2] = c[2]; col[v * 4 + 3] = ca; }
    // solidsGLBuild の線と同じ組み方（a1 a2 b1 ／ a1 b1 b2）
    const a1 = k * 4, a2 = a1 + 1, b1 = a1 + 2, b2 = a1 + 3;
    idx.set([a1, a2, b1, a1, b1, b2], k * 6);
  }
  const 送る = (buf, data, 種) => { gl.bindBuffer(種, buf); gl.bufferData(種, data, gl.DYNAMIC_DRAW); };
  送る(L.pos, pos, gl.ARRAY_BUFFER); 送る(L.other, other, gl.ARRAY_BUFFER); 送る(L.side, side, gl.ARRAY_BUFFER); 送る(L.col, col, gl.ARRAY_BUFFER);
  送る(L.idx, idx, gl.ELEMENT_ARRAY_BUFFER);
  const w = gl.canvas.width, h = gl.canvas.height;
  gl.useProgram(G.prog);
  gl.uniformMatrix4fv(G.uMVP, false, (G.隠す && occ && occ.matB) ? occ.matB : mat);
  gl.uniform2f(G.uHalfView, w / 2, h / 2);
  gl.uniform1f(G.uPxPerCab, (sc || 1) * (dpr || 1));
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  const 深 = gl.isEnabled(gl.DEPTH_TEST);
  if (深) { gl.depthMask(false); gl.depthFunc(gl.LEQUAL); }
  const at = (buf, loc, size, type, norm) => { if (loc < 0) return; gl.bindBuffer(gl.ARRAY_BUFFER, buf); gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, size, type, norm, 0, 0); };
  at(L.pos, G.aPos, 3, gl.FLOAT, false); at(L.other, G.aOther, 3, gl.FLOAT, false); at(L.side, G.aSide, 1, gl.FLOAT, false); at(L.col, G.aCol, 4, gl.UNSIGNED_BYTE, true);
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, L.idx);
  gl.drawElements(gl.TRIANGLES, n * 6, gl.UNSIGNED_SHORT, 0);
  if (深) gl.depthMask(true);
  // 次に建物を描くときの番号の入れ物を戻しておく（solidsGLOrder が並べ直さないコマは bindBuffer しない所がある）
  if (G.bufIdx) gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, G.bufIdx);
  return n;
}

// 地面の三角形（山で隠すための奥行きだけ）を送る。pos＝三角形ごとに3頂点の (x, y, 高さ)（地面の WebGL と同じグリッド空間）
//   版が同じなら送らない
function solidsGLUploadOccluder(G, pos, 版, 塊ら) {
  if (!G || !G.gl) return false;
  const gl = G.gl;
  if (版 != null && G.occ && G.occ.版 === 版) return true;
  if (!G.occ) {
    let prog;
    try {
      const vs = _sglShader(gl, gl.VERTEX_SHADER, SGL_OCC_VS), fs = _sglShader(gl, gl.FRAGMENT_SHADER, SGL_OCC_FS);
      prog = gl.createProgram(); gl.attachShader(prog, vs); gl.attachShader(prog, fs); gl.linkProgram(prog);
      gl.deleteShader(vs); gl.deleteShader(fs);
      if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) { gl.deleteProgram(prog); return false; }
    } catch (e) { return false; }
    G.occ = { prog, aPos: gl.getAttribLocation(prog, 'aPos'), uMVP: gl.getUniformLocation(prog, 'uMVP'), uBias: gl.getUniformLocation(prog, 'uBias'),
      buf: gl.createBuffer(), 頂点: 0, 版: null };
  }
  gl.bindBuffer(gl.ARRAY_BUFFER, G.occ.buf);
  gl.bufferData(gl.ARRAY_BUFFER, pos || new Float32Array(0), gl.STATIC_DRAW);
  G.occ.頂点 = pos ? Math.floor(pos.length / 3) : 0;
  G.occ.版 = (版 != null) ? 版 : null;
  G.occ.塊ら = 塊ら || null;   // 塊ごとに並べてあれば、画面に入る塊だけ描く（terrainGL.js の terrainTriChunkOrder）
  return true;
}

// 建物を描く前に呼ぶ（solidsGLDraw・cabPlanesGL の cpgDraw の共通の入口）。
//   occ＝{ matT: 地面の行列, matB: 建物の行列（2つは同じ奥行きの範囲で作る）, bias: 地面を奥へずらす量（NDC） } のとき、
//   地面の奥行きを書いてから、建物を奥行きを比べて描く状態にする（G.隠す = true）。occ が無ければ従来（奥行きを使わない）
// 【広い範囲の遠くの建物・2026-12-13 段2】奥行きの準備の後で、図に入れていない所の建物（描くだけの層・wideFar.js）を先に描く
//   （奥行きを書く＝後から描く近くの建物との前後は奥行きで決まる）。建物だけの経路と作業平面と一緒に描く経路の両方がここを通る。
//   G.遠描き は App が描く前に置く（無ければ何もしない）。旗 window.__WIDE_FAR = false で App が置かない
function solidsGLDepthBegin(G, occ) {
  const r = _sglDepthBegin(G, occ);
  G.遠描いた = 0;
  if (G.遠描き && typeof wideFarDraw === 'function') {
    const gl = G.gl;
    const mat = (G.隠す && occ && occ.matB) ? occ.matB : G.遠描き.mat;
    try { G.遠描いた = wideFarDraw(G, G.遠描き, mat, gl.isEnabled(gl.DEPTH_TEST)); } catch (e) { G.遠描いた = 0; }
  }
  return r;
}
function _sglDepthBegin(G, occ) {
  const gl = G.gl;
  const 使う = !!(occ && occ.matT && occ.matB && G.occ && G.occ.頂点 > 0 && G.奥行きあり);
  G.隠す = 使う;
  // 【不透明な面は奥行きで前後を決める・2026-12-08 ユーザー報告「面の表示順序が狂っている…canvasでよくある事象」】
  //   建物は奥から手前へ並べて塗る（画家の方法）。大きな面と小さな建物が重なる・食い込むと前後を取り違える（原理的に解けない）。
  //   半透明の殻では目立たなかったが、中身の無い建屋を不透明にしたので見えるようになった。
  //   山で隠さないときも奥行きの入れ物を使い、建物の面は奥行きを比べて**書き込む**（手前の面だけが残る）。
  //   半透明の面は並べ順（奥→手前）のまま重ねるので、ほぼ従来どおりに見える。旗 window.__GL_OPAQUE_DEPTH = false で従来（奥行きを使わない）
  const 深 = !(typeof window !== 'undefined' && window.__GL_OPAQUE_DEPTH === false) && G.奥行きあり;
  if (!使う) {
    if (!深) {
      gl.disable(gl.DEPTH_TEST);
      if (G.uDepth) { gl.useProgram(G.prog); gl.uniform1f(G.uDepth, 0); }
      return false;
    }
    gl.clearDepth(1); gl.depthMask(true); gl.clear(gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL);
    gl.useProgram(G.prog); if (G.uDepth) gl.uniform1f(G.uDepth, 1);
    return false;
  }
  gl.clearDepth(1);
  gl.depthMask(true);
  gl.clear(gl.DEPTH_BUFFER_BIT);
  gl.enable(gl.DEPTH_TEST);
  gl.depthFunc(gl.LESS);
  gl.colorMask(false, false, false, false);
  gl.disable(gl.BLEND);
  // 建物の頂点の入れ物（位置以外）は使わないので外す（WebGL は有効な入れ物の長さも確かめる）
  for (const loc of [G.aPos, G.aOther, G.aSide, G.aCol]) if (loc >= 0) gl.disableVertexAttribArray(loc);
  gl.useProgram(G.occ.prog);
  gl.uniformMatrix4fv(G.occ.uMVP, false, occ.matT);
  gl.uniform1f(G.occ.uBias, occ.bias || 0);
  gl.bindBuffer(gl.ARRAY_BUFFER, G.occ.buf);
  gl.enableVertexAttribArray(G.occ.aPos);
  gl.vertexAttribPointer(G.occ.aPos, 3, gl.FLOAT, false, 0, 0);
  if (G.occ.塊ら && typeof terrainVisibleRanges === 'function') {
    const 範 = terrainVisibleRanges(occ.matT, G.occ.塊ら, gl.drawingBufferWidth, gl.drawingBufferHeight, 0, null);
    for (let i = 0; i < 範.length; i += 2) gl.drawArrays(gl.TRIANGLES, 範[i], 範[i + 1]);
    G.occ.塊の観測 = { 見えた: 範.見えた, 全塊: 範.全塊 };
  } else gl.drawArrays(gl.TRIANGLES, 0, G.occ.頂点);
  gl.disableVertexAttribArray(G.occ.aPos);
  gl.colorMask(true, true, true, true);
  // 建物: 奥行きを比べて書く（不透明な面の前後を奥行きで決める・上の説明）。旗が切れていれば従来（比べるが書かない）
  gl.depthMask(深);
  gl.depthFunc(gl.LEQUAL);
  gl.useProgram(G.prog);
  gl.uniform1f(G.uDepth, 1);
  return true;
}

function solidsGLClear(G) {
  if (!G || !G.gl) return;
  const gl = G.gl;
  gl.clearColor(0, 0, 0, 0);
  gl.clear(gl.COLOR_BUFFER_BIT);
}
