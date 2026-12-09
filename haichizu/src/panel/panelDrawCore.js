// ================================================================
// panelDrawCore.js — 配電盤 静的描画コア（配電盤エディタ / 3次元図 共通）
//
// 【唯一の正】盤の「見た目」（色・輝度・アルファ・線幅・形状）を決める
// 定数とロジックはこのファイルだけで管理する。
// PanelCanvas3D.jsx（エディタ）から逐語抽出したもので、エディタ本体も
// 3次元図（App.jsx）も同じ関数を呼ぶ。見た目の変更は必ずここを編集する。
//
// カメラ規約の差（エディタ: panel-local az/el、3次元図: world camAz/camEl）は
// view オブジェクトで呼び出し側が吸収する:
//   view = {
//     proj(x_mm, y_mm, z_mm) -> {x, y, depth},   // 3D→2D投影
//     isBackFacing(normal) -> bool,               // 法線カリング（カメラ規約込み）
//     nearSign: +1 | -1,   // +1: depth大=手前（エディタ）, -1: depth大=奥（3次元図）
//     lwUnit: 1,           // CSS px 1本分の線幅係数（3次元図は dpr/canvasSc）
//   }
// 依存: solidModel.js（blockToSolid経由のsolid構造のみ。関数依存なし）
// ================================================================

// ── 外箱透明度の既定値（唯一の正・2026-08-02 追加）──
// panel.outerOpacity が未設定のときの解釈。エディタは元々80（ほぼ透明）だったが、
// 3次元図側は独自に0（不透明）をデフォルトにしており、outerOpacity未設定の盤で
// 「エディタは仕切りが透けて見えるが3次元図は仕切りが一切描画されない」という
// 見た目の乖離が生じていた。エディタ基準の80に統一する。
const PDC_DEFAULT_TRANSPARENCY = 80;
function pdcTransparency(panel) {
  return (panel && panel.outerOpacity) ?? PDC_DEFAULT_TRANSPARENCY;
}

// ── 盤の色・盤名称ラベルの見た目（唯一の正）──
// 同じ盤が図面ごとに違う色・違う大きさで見えるのを防ぐため、色と文字の決め方はここだけに置く。
// 3次元図・平面図・立面図・側面図・矢視図・追加平面図は、必ずこの関数から取得すること。
// 各ビューで色を直書きしてはいけない（2026-08、2Dだけ濃紺・3次元図だけ盤色になり乖離した）。
const PDC_DEFAULT_PANEL_COLOR = '#4A90D9';   // 盤の色が未設定のときの既定
// 【削除・2026-09-09】PDC_SELECT_COLOR（'#3B82F6'）は参照ゼロの死んだ定数だった。
// 「配置したものを選んでいる／カーソルが当たっている」の色は BC_UI.accent ただ1つ
// （壁・扉・機器と盤で色が割れていたのが「盤だけオレンジにならない」の原因）。
// ここに残すと、また盤だけ別の色になる入口が生える
// 文字の縁取り色は PDC_LABEL.HALO ただ1つ（同じ意味の定数を2つ持たない・2026-09-07）

// 盤そのものの色
function pdcPanelColor(panel) {
  return (panel && panel.color) || PDC_DEFAULT_PANEL_COLOR;
}
// 盤名称ラベルの文字色。
// 【選択中でも色を変えない】選択は盤の外形の強調（太線＋強調色）で示す。
// ラベルまで色を変えると、同じ図面の中で選択中の盤だけ色が違って見え、
// 「盤ごとに色が一致していない」ように読めてしまう（2026-08 の指摘）。
// 【2026-09-06 ユーザー指示】盤も機器も黒文字＋白フチに統一する。
// 盤の色をラベルにも使うと、図の中で盤ごとに文字色が違い、機器のラベルとも揃わない。
// 盤の色は外形で示す（ラベルは「読むための注記」なので色を持たせない）
function pdcPanelNameColor(panel) {
  return PDC_LABEL.TEXT;
}
// 【pdcPanelNameFontSize は廃止・2026-09-07】盤の文字サイズだけの入口だったが、
// 中身は pdcLabelMetrics を呼ぶだけの空の口になっていた（呼び出し元も0）。
// 値を作らない入口を残すと、そこにまた別の式が生えて「盤だけ大きさが違う」に戻る。
// 盤も機器も pdcLabelMetrics を直接呼ぶ（大きさの規則は1つ）。

// ── 色ヘルパー（PanelCanvas3D.jsx から移設）──
function _hexToRGB(hex) {
  const h = (hex || '#94A3B8').replace('#', '');
  return [
    parseInt(h.substr(0, 2) || '94', 16),
    parseInt(h.substr(2, 2) || 'A3', 16),
    parseInt(h.substr(4, 2) || 'B8', 16),
  ];
}

// ── 面輝度（PanelCanvas3D.jsx から移設）──
function panelFaceBrightness(normal) {
  const n = normal || {};
  // 主光源（右上前）
  const dot1 = Math.max(0, (n.nx || 0) * 0.3 + (n.ny || 0) * (-0.5) + (n.nz || 0) * 0.8);
  // 補助光（左下後 = 裏面でも真っ暗にならないフィル光）
  const dot2 = Math.max(0, (n.nx || 0) * (-0.2) + (n.ny || 0) * 0.3 + (n.nz || 0) * (-0.5));
  return 0.45 + 0.45 * dot1 + 0.15 * dot2;
}

// ── 外箱12辺の頂点インデックスペア（PanelCanvas3D.jsx から移設）──
const BOX_EDGES = [[0,1],[1,2],[2,3],[3,0],[4,5],[5,6],[6,7],[7,4],[0,4],[1,5],[2,6],[3,7]];

// 各辺に隣接する2面の法線（インデックスはBOX_EDGESと対応）— 隠線除去用
const EDGE_FACE_NORMALS = [
  [{nx:0,ny:-1,nz:0},{nx:0,ny:0,nz:-1}], // [0,1] front+bottom
  [{nx:+1,ny:0,nz:0},{nx:0,ny:0,nz:-1}], // [1,2] right+bottom
  [{nx:0,ny:+1,nz:0},{nx:0,ny:0,nz:-1}], // [2,3] back+bottom
  [{nx:-1,ny:0,nz:0},{nx:0,ny:0,nz:-1}], // [3,0] left+bottom
  [{nx:0,ny:-1,nz:0},{nx:0,ny:0,nz:+1}], // [4,5] front+top
  [{nx:+1,ny:0,nz:0},{nx:0,ny:0,nz:+1}], // [5,6] right+top
  [{nx:0,ny:+1,nz:0},{nx:0,ny:0,nz:+1}], // [6,7] back+top
  [{nx:-1,ny:0,nz:0},{nx:0,ny:0,nz:+1}], // [7,4] left+top
  [{nx:0,ny:-1,nz:0},{nx:-1,ny:0,nz:0}], // [0,4] front+left
  [{nx:0,ny:-1,nz:0},{nx:+1,ny:0,nz:0}], // [1,5] front+right
  [{nx:0,ny:+1,nz:0},{nx:+1,ny:0,nz:0}], // [2,6] back+right
  [{nx:0,ny:+1,nz:0},{nx:-1,ny:0,nz:0}], // [3,7] back+left
];

// ── 扉の面別法線・開き方向（PanelCanvas3D.jsx useEffect内から移設）──
const PDC_DOOR_MOUNT_NORMALS = {
  front:{nx:0,ny:-1,nz:0}, back:{nx:0,ny:+1,nz:0},
  left:{nx:-1,ny:0,nz:0},  right:{nx:+1,ny:0,nz:0},
  top:{nx:0,ny:0,nz:+1},   bottom:{nx:0,ny:0,nz:-1},
};
const PDC_DOOR_OUT = {
  front:[0,-1,0], back:[0,+1,0], left:[-1,0,0], right:[+1,0,0], top:[0,0,+1], bottom:[0,0,-1]
};

// ── 面ローカルUV→盤ローカルxyz（扉・開口部で共用）──
function pdcFaceUV(face, u, v, panel) {
  const _W = panel.widthMm, _H = panel.heightMm, _D = panel.depthMm;
  switch (face) {
    case 'front': return [u, 0, v];    case 'back':  return [u, _D, v];
    case 'left':  return [0, u, v];    case 'right': return [_W, u, v];
    case 'top':   return [u, v, _H];   case 'bottom':return [u, v, 0];
    default: return [u, 0, v];
  }
}

// ── 外箱透明度→アルファ値（区間1 t=0-4: 0%→1%を4等分、区間2 t=4-100: 線形）──
function pdcSolidAlpha(transparency) {
  if (transparency === 0) return 1;
  const SPLIT = 4, EPS = 0.01;
  if (transparency <= SPLIT) return 1 - (transparency / SPLIT) * EPS;
  return 1 - (EPS + (transparency - SPLIT) / (100 - SPLIT) * (1 - EPS));
}

// ── 扉の4隅3D座標（開扉は110°回転）──
function pdcDoorCorners(door, panel) {
  const { face, uMm:u, vMm:v, widthMm:dw, heightMm:dh, isOpen, hingeSide } = door;
  const A = pdcFaceUV(face, u, v, panel), B = pdcFaceUV(face, u+dw, v, panel);
  const C = pdcFaceUV(face, u+dw, v+dh, panel), Dp = pdcFaceUV(face, u, v+dh, panel);
  if (!isOpen) return [A, B, C, Dp];
  const out = PDC_DOOR_OUT[face] || [0,0,0];
  const cosA = Math.cos(110*Math.PI/180), sinA = Math.sin(110*Math.PI/180);
  const rotFree = (hinge, free) => {
    const dx = free[0]-hinge[0], dy = free[1]-hinge[1], dz = free[2]-hinge[2];
    const len = Math.hypot(dx, dy, dz) || 1;
    return [hinge[0]+dx*cosA+out[0]*len*sinA, hinge[1]+dy*cosA+out[1]*len*sinA, hinge[2]+dz*cosA+out[2]*len*sinA];
  };
  const _hFlip = new Set(['back','left','bottom']);
  const effSide = _hFlip.has(face) ? (hingeSide==='right' ? 'left' : 'right') : (hingeSide || 'left');
  if (effSide === 'right') return [rotFree(B,A), B, C, rotFree(C,Dp)];
  return [A, rotFree(A,B), rotFree(Dp,C), Dp];
}

// ── 複数アイコンの整列パターン（区画・扉で共通／面にも寸法にも依存しない純粋なパターン）──
// layoutName: 'h'=横並び, 'v'=縦並び, 't1b2'=上1下2(N=3), 't2b1'=上2下1(N=3), その他=auto(√Nグリッド)
//
// 分数は「分子/分母」の整数のまま返す。呼び出し側で min + 分子*(max-min)/分母 と展開することで
// 正規化small数を経由する桁落ちを避け、区画側の既存の並びを保つ。
// c=面内の横軸方向, r=面内の縦軸方向。r は下→上に増える（区画側は縦軸=z のため。扉側の v も z 向き）。
//
// 【不変条件】どのレイアウトでも「アイコンの位置 = そのスロット矩形の中心」。
// 区画側は面→軸の写像でmmに、扉側は扉4隅のアフィン写像で3Dに落とす。
function pdcLayoutSlotRects(N, layoutName) {
  const cell = (col, cols, row, rows) => ({ c0: col, c1: col + 1, cols, r0: row, r1: row + 1, rows });
  if (layoutName === 'h') return Array.from({ length: N }, (_, i) => cell(i, N, 0, 1));
  if (layoutName === 'v') return Array.from({ length: N }, (_, i) => cell(0, 1, i, N));
  if (N === 3 && layoutName === 't1b2') return [
    { c0: 0, c1: 1, cols: 1, r0: 0, r1: 1, rows: 2 },   // 下段を全幅で1つ
    cell(0, 2, 1, 2), cell(1, 2, 1, 2),                 // 上段を2分割
  ];
  if (N === 3 && layoutName === 't2b1') return [
    cell(0, 2, 0, 2), cell(1, 2, 0, 2),                 // 下段を2分割
    { c0: 0, c1: 1, cols: 1, r0: 1, r1: 2, rows: 2 },   // 上段を全幅で1つ
  ];
  const cols = Math.ceil(Math.sqrt(N)), rows = Math.ceil(N / cols);
  return Array.from({ length: N }, (_, i) => cell(i % cols, cols, Math.floor(i / cols), rows));
}

// 扉のワイヤーフレーム（辺）の見た目。Zバッファ枝・Painter's枝の両方でここを使う。
// 線は「面より1段階高い解像度」で描くのが方針（回転中の劣化は線のボケとして視認されるため）。
const PDC_DOOR_WIRE = { rgb: [100, 150, 255], css: 'rgb(100,150,255)', lineWidth: 1 };

// 面の日本語名（UI表示用の唯一の正。各所のインラインコピーはここに寄せる）
const PDC_FACE_JP = { front:'前面', back:'後面', left:'左面', right:'右面', top:'上面', bottom:'下面' };

// ── 扉に貼るアイコンの3D配置座標 ──
// 扉は開扉110°回転後も平行四辺形を保つ（ヒンジ辺を軸とした剛体回転で対辺が同一ベクトルだけ回るため）。
// よって正規化(s,t)→3D は A + s*(B-A) + t*(D-A) のアフィン写像1本で足り、
// 開閉・面の違い・ヒンジ左右を個別対応せずにアイコンが扉へ追従する。
// pdcDoorCorners の戻り順は [A, B, C, D] = 面ローカルUVの (u,v) (u+w,v) (u+w,v+h) (u,v+h)。
// pdcFaceUV は v=z（下→上）なので A=左下 / B=右下 / C=右上 / D=左上 に相当する。
function pdcDoorSlotPositions(door, panel, N, layoutName) {
  const c = pdcDoorCorners(door, panel);
  if (!c) return [];
  const [A, B, , Dp] = c;
  const eu = [B[0]-A[0], B[1]-A[1], B[2]-A[2]];    // 扉の横方向ベクトル
  const ev = [Dp[0]-A[0], Dp[1]-A[1], Dp[2]-A[2]]; // 扉の縦方向ベクトル（下→上）
  return pdcLayoutSlotRects(N, layoutName).map(r => {
    const s = (r.c0 + r.c1) / (2 * r.cols);        // スロット矩形の中心（正規化）
    const t = (r.r0 + r.r1) / (2 * r.rows);
    return { wx: A[0] + s*eu[0] + t*ev[0],
             wy: A[1] + s*eu[1] + t*ev[1],
             wz: A[2] + s*eu[2] + t*ev[2], s, t };
  });
}

// ── 扉に貼るアイコンの flat 四角（扉平面上）──
// 区画側の flat アイコン（pdcIconFlatHalf / PDC_ICON_FLAT_STYLE）と同じ大きさ・同じ描画関数を使う。
// 違うのは「向き」だけ: 区画は世界軸のx-z平面、扉は扉平面（開扉なら110°回転後）に貼る。
// 小さい扉でスロットからはみ出さないよう、扉の辺長に対しても上限を掛ける。
// s,t は pdcDoorSlotPositions が返す正規化スロット中心。
function pdcDoorIconFlatCorners(view, door, panel, s, t) {
  const c = pdcDoorCorners(door, panel);
  if (!c) return null;
  const [A, B, , Dp] = c;
  const eu = [B[0]-A[0], B[1]-A[1], B[2]-A[2]];
  const ev = [Dp[0]-A[0], Dp[1]-A[1], Dp[2]-A[2]];
  const nu = Math.hypot(eu[0], eu[1], eu[2]) || 1;
  const nv = Math.hypot(ev[0], ev[1], ev[2]) || 1;
  const h = Math.min(pdcIconFlatHalf(panel), nu * 0.2, nv * 0.2);
  const uu = eu.map(v => v / nu * h), vv = ev.map(v => v / nv * h);
  const P = [A[0] + s*eu[0] + t*ev[0], A[1] + s*eu[1] + t*ev[1], A[2] + s*eu[2] + t*ev[2]];
  const mk = (su, sv) => view.proj(
    P[0] + su*uu[0] + sv*vv[0], P[1] + su*uu[1] + sv*vv[1], P[2] + su*uu[2] + sv*vv[2]);
  return [mk(-1,-1), mk(1,-1), mk(1,1), mk(-1,1)];
}

// ── 扉に貼られたアイコンの配置（エディタ・3次元図の共通の唯一の正）──
// doorId でグルーピングし、扉ごとに pdcDoorSlotPositions で位置を決める。
// 戻り値: Map(doorId → [{ icon, pos }])。pos は {wx,wy,wz,s,t}
// ・順序は placedIcons の並び順をそのまま保つ（並び替え機能がこの順序を前提にしている）
// ・存在しない扉を指すアイコンは落とす（盤中心などへフォールバックさせない）
// ・並び替え／扉間移動のプレビューはこの戻り値を呼び出し側で差し替える（コアに混ぜない）
function pdcDoorIconPlacements(panel, iconLayouts) {
  const out = new Map();
  const byDoor = new Map();
  for (const icon of (panel.placedIcons || [])) {
    if (!icon.doorId) continue;
    if (!byDoor.has(icon.doorId)) byDoor.set(icon.doorId, []);
    byDoor.get(icon.doorId).push(icon);
  }
  for (const [doorId, icons] of byDoor) {
    const door = (panel.doors || []).find(d => d.id === doorId);
    if (!door || !icons.length) continue;
    const lname = (iconLayouts || {})[`door:${doorId}`] || 'auto';
    const pos = pdcDoorSlotPositions(door, panel, icons.length, lname);
    if (!pos.length) continue;
    out.set(doorId, icons.map((icon, i) => ({ icon, pos: pos[i] })));
  }
  return out;
}

// ── 扉アイコン1個の描画（四角＋ラベル）: エディタ・3次元図で同じ絵にするための唯一の入口 ──
// opts: { isSel, isGhost }（編集UI固有の色。3次元図は指定しない）
function pdcPaintDoorIcon(ctx, door, panel, view, icon, pos, opts) {
  const corners = pdcDoorIconFlatCorners(view, door, panel, pos.s, pos.t);
  if (!corners) return null;
  const o = opts || {};
  const _prev = ctx.globalAlpha;
  ctx.globalAlpha = o.isGhost ? 0.85 : 1;
  pdcPaintIconFlat(ctx, corners, view, {
    fillStyle:   o.isGhost ? '#D97706' : (o.isSel ? '#1E40AF' : icon.iconColor || undefined),
    strokeStyle: o.isGhost ? '#FDE68A' : (o.isSel ? '#FBBF24' : undefined),
    lineWidth:   o.isGhost ? 2 : (o.isSel ? 2.5 : undefined),
  });
  ctx.globalAlpha = 1;
  pdcPaintIconLabel(ctx, view.proj(pos.wx, pos.wy, pos.wz), pdcIconLabelText(icon), view, { isSel: o.isSel });
  ctx.globalAlpha = _prev;
  return corners;
}

// ── Step 1: 外箱の可視面を収集（遠→近ソート済み）──
// solids: panelToSolids(panel) の結果。_isOuter の面のみ対象
// 戻り値: [{ f, solid, pts, depth }]（fとsolidはZバッファ等の後段処理用に保持）
function pdcCollectOuterFaces(solids, view) {
  const outerFaces = [];
  solids.forEach(solid => {
    if (!solid._isOuter) return;
    (solid.faces || []).forEach(f => {
      if (!f.vertices || f.vertices.length < 3) return;
      if (view.isBackFacing(f.normal)) return;
      const pts = f.vertices.map(v => view.proj(v.x, v.y, v.z));
      const depth = pts.reduce((s, p) => s + p.depth, 0) / pts.length;
      outerFaces.push({ f, solid, pts, depth });
    });
  });
  const ns = view.nearSign || 1;
  outerFaces.sort((a, b) => (a.depth - b.depth) * ns); // 遠い面から描く
  return outerFaces;
}

// ── Step 1: 外箱面の描画（Painter's Algorithm）──
function pdcPaintOuterFaces(ctx, outerFaces, outerAlpha) {
  outerFaces.forEach(({ f, solid, pts }) => {
    const br = Math.min(panelFaceBrightness(f.normal), 1.5);
    const [ri, gi, bi] = _hexToRGB(solid.color || '#4A90D9');
    ctx.globalAlpha = outerAlpha;
    ctx.fillStyle = `rgb(${Math.min(255,Math.round(ri*br))},${Math.min(255,Math.round(gi*br))},${Math.min(255,Math.round(bi*br))})`;
    ctx.beginPath(); ctx.moveTo(pts[0].x, pts[0].y);
    for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
    ctx.closePath(); ctx.fill();
  });
  ctx.globalAlpha = 1;
}

// ── Step 3.4: 外箱ワイヤーフレーム（12辺）──
// transparency=0 のときのみ隠線除去（両隣接面がbackfacingの辺をスキップ）
function pdcPaintOuterWireframe(ctx, panel, view, transparency) {
  const { widthMm: PW, heightMm: PH, depthMm: PD } = panel;
  const cp = [
    [0,0,0],[PW,0,0],[PW,PD,0],[0,PD,0],
    [0,0,PH],[PW,0,PH],[PW,PD,PH],[0,PD,PH],
  ].map(([x,y,z]) => view.proj(x,y,z));
  ctx.strokeStyle = 'rgba(100,150,255,0.7)';
  ctx.lineWidth = 1.2 * (view.lwUnit || 1);
  BOX_EDGES.forEach(([a,b], i) => {
    if (transparency === 0) {
      const [n1, n2] = EDGE_FACE_NORMALS[i];
      if (view.isBackFacing(n1) && view.isBackFacing(n2)) return;
    }
    ctx.beginPath(); ctx.moveTo(cp[a].x, cp[a].y); ctx.lineTo(cp[b].x, cp[b].y); ctx.stroke();
  });
}

// ── Step 3.5前段: 扉の収集 ──
// doorHits: 全扉（クリック判定用・カリングなし）
// doorRenderList: 描画対象（閉扉はbackfacingならスキップ）遠→近ソート済み
// 各要素: { door, corners, pts, depth, depthKey }
function pdcCollectDoors(panel, view) {
  const ns = view.nearSign || 1;
  const doorHits = [];
  const doorRenderList = [];
  for (const door of (panel.doors || [])) {
    const corners = pdcDoorCorners(door, panel);
    const pts = corners.map(([x,y,z]) => view.proj(x,y,z));
    const depth = pts.reduce((s,p) => s+p.depth, 0) / pts.length;
    doorHits.push({ door, pts, depth });
    if (!door.isOpen) {
      const mountN = PDC_DOOR_MOUNT_NORMALS[door.face] || {nx:0,ny:-1,nz:0};
      if (view.isBackFacing(mountN)) continue;
    }
    // 閉扉は外箱面とのZ-fighting回避のためわずかに奥へ
    const depthKey = door.isOpen ? depth : depth - 0.1 * ns;
    doorRenderList.push({ door, corners, pts, depthKey });
  }
  doorRenderList.sort((a, b) => (a.depthKey - b.depthKey) * ns); // 遠い扉から描く
  return { doorHits, doorRenderList };
}

// ── Step 3.5: 扉の描画（半透明時 = Painter's Algorithm）──
// エディタの transparency>0 枝と同一。輝度補正なし・solidAlphaそのまま
function pdcPaintDoorsTranslucent(ctx, doorRenderList, panelColor, solidAlpha, view) {
  const _doorCol = panelColor || '#4A90D9';
  for (const { pts } of doorRenderList) {
    ctx.globalAlpha = solidAlpha;
    ctx.fillStyle = _doorCol;
    ctx.beginPath(); ctx.moveTo(pts[0].x, pts[0].y);
    for (let i=1; i<pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
    ctx.closePath(); ctx.fill();
    ctx.globalAlpha = 1;
    ctx.strokeStyle = 'rgba(100,150,255,0.7)';
    ctx.lineWidth = 1.2 * (view.lwUnit || 1);
    ctx.beginPath(); ctx.moveTo(pts[0].x, pts[0].y);
    for (let i=1; i<pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
    ctx.closePath(); ctx.stroke();
  }
}

// ── Step 3.5: 扉の描画（不透明時のPainter's近似・3次元図用）──
// エディタは transparency=0 のときZバッファで画素単位の前後判定を行う。
// 3次元図では負荷を抑えるためPainter'sで近似するが、色仕様（取り付け面輝度
// br適用の不透明fill・wireframe rgb(100,150,255)）はZバッファ枝と同一にする。
function pdcPaintDoorsOpaquePainter(ctx, doorRenderList, panelColor, view) {
  const [_dr0, _dg0, _db0] = _hexToRGB(panelColor || '#4A90D9');
  for (const { door, pts } of doorRenderList) {
    const mountN = PDC_DOOR_MOUNT_NORMALS[door.face] || {nx:0,ny:-1,nz:0};
    const br = Math.min(panelFaceBrightness(mountN), 1.5);
    ctx.globalAlpha = 1;
    ctx.fillStyle = `rgb(${Math.min(255,Math.round(_dr0*br))},${Math.min(255,Math.round(_dg0*br))},${Math.min(255,Math.round(_db0*br))})`;
    ctx.beginPath(); ctx.moveTo(pts[0].x, pts[0].y);
    for (let i=1; i<pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
    ctx.closePath(); ctx.fill();
    ctx.strokeStyle = 'rgb(100,150,255)';
    ctx.lineWidth = 1.0 * (view.lwUnit || 1);
    ctx.beginPath(); ctx.moveTo(pts[0].x, pts[0].y);
    for (let i=1; i<pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
    ctx.closePath(); ctx.stroke();
  }
}

// ── 内部要素（仕切り・アイコン・配線）の合成アルファ ──
// エディタ仕様: 透明度>0 → 外箱の透明度に反比例（1-solidAlpha）、透明度0 → 100%
// （透明度0のときは開口部クリップとの併用が前提。クリップは呼び出し側で行う）
function pdcInteriorAlpha(transparency, solidAlpha) {
  return transparency > 0 ? 1 - solidAlpha : 1;
}

// ── X線モード（iconVisMode = semi / full）のアイコンBox最上層 合成アルファ ──
// semi/full では「アイコンBoxは仕切り・扉に遮蔽されず常に見える」ため、
// 全要素の描画後に最上層として一定の透け具合で重ねる。透明度には依存しない。
// エディタ（PanelCanvas3D）も3次元図（App.jsx）もこの値を参照すること。
const PDC_ICONONLY_COMPOSITE_ALPHA = 0.6;

// ── 仕切り面の塗り色RGB（エディタZバッファ枝 L1441-1445 と同一）──
// isSel: 選択・カーソルが当たっているときの強調（×1.3輝度）。
// 【2026-09-09】3次元図は false 固定だったので、配置した盤を選んでも明るくならなかった
// （ユーザー報告「床に設置した盤についてはオレンジエフェクトにならない」）。
// 呼び出し側が view.hot で渡す。係数1.3は建物側の BC_HOT_BRIGHTNESS と同じ値なので、
// 盤も壁・扉・機器も同じ明るさで反応する
function pdcPartitionFaceRGB(color, normal, isSel) {
  const br = Math.min(panelFaceBrightness(normal) * (isSel ? 1.3 : 1), 1.5);
  const [ri, gi, bi] = _hexToRGB(color || '#94A3B8');
  return [
    Math.min(255, Math.round(ri * br)),
    Math.min(255, Math.round(gi * br)),
    Math.min(255, Math.round(bi * br)),
  ];
}

// ════════════════════════════════════════════════════════════════
// 仕切り交差の事前分割（BSP的アプローチ — 3次元図Painter's専用）
// 貫通交差する仕切り同士は、面の「平均depth」ソートでは視点により前後が
// 不連続に反転してチラつく。各仕切り面を「他の仕切りの中央平面」で事前に
// クリップ分割しておけば、断片はどの仕切り平面もまたがないため
// depthソートで常に正しい順序になる。
// ・分割は視点非依存（盤ローカルmm座標だけで決まる）→ 呼び出し側でキャッシュすること
// ・エッジ線（_pdcPartitionEdgeLoops系）には適用しない（分割線が輪郭に見えるため）
// ・エディタ（Zバッファ）は使わない。3次元図（App.jsx）からのみ呼ぶ
// ════════════════════════════════════════════════════════════════
const PDC_SPLIT_EPS_DIST = 0.01;  // mm: 平面距離の許容誤差（頂点を平面上とみなす閾値）
const PDC_SPLIT_EPS_AREA = 0.01;  // mm^2: これ未満の断片（スライバー）は棄却
const PDC_SPLIT_EPS_WELD = 1e-3;  // mm: 重複頂点の融合距離
const PDC_SPLIT_MAX_FRAGS_PER_FACE = 256;  // 1面あたりの断片数上限（暴走防止）
const PDC_SPLIT_MAX_FRAGS_TOTAL = 2048;    // 盤全体の断片数上限（暴走防止）

// Newell法の面積ベクトル（3D多角形の面積・法線計算の標準手法）
function _pdcNewellAreaVec(verts) {
  let ax = 0, ay = 0, az = 0;
  for (let i = 0; i < verts.length; i++) {
    const a = verts[i], b = verts[(i + 1) % verts.length];
    ax += (a.y - b.y) * (a.z + b.z);
    ay += (a.z - b.z) * (a.x + b.x);
    az += (a.x - b.x) * (a.y + b.y);
  }
  return { x: ax / 2, y: ay / 2, z: az / 2 };
}
function _pdcFaceArea3D(verts) {
  const v = _pdcNewellAreaVec(verts);
  return Math.sqrt(v.x * v.x + v.y * v.y + v.z * v.z);
}
function _pdcFaceCentroid3D(verts) {
  let cx = 0, cy = 0, cz = 0;
  for (const v of verts) { cx += v.x; cy += v.y; cz += v.z; }
  const n = verts.length || 1;
  return { x: cx / n, y: cy / n, z: cz / n };
}
// 3D多角形が凸かどうかの簡易判定（隣接辺の外積の向きが全て揃っているか）
function _pdcIsConvexPoly(verts, normal) {
  const n = verts.length;
  if (n < 3 || !normal) return false;
  let sign = 0;
  for (let i = 0; i < n; i++) {
    const a = verts[i], b = verts[(i + 1) % n], c = verts[(i + 2) % n];
    const ux = b.x - a.x, uy = b.y - a.y, uz = b.z - a.z;
    const vx = c.x - b.x, vy = c.y - b.y, vz = c.z - b.z;
    const cx = uy * vz - uz * vy, cy = uz * vx - ux * vz, cz = ux * vy - uy * vx;
    const dot = cx * normal.nx + cy * normal.ny + cz * normal.nz;
    if (Math.abs(dot) < 1e-9) continue; // ほぼ直線（縮退辺）はスキップ
    const s = dot > 0 ? 1 : -1;
    if (sign === 0) sign = s;
    else if (s !== sign) return false;
  }
  return true;
}

// 仕切りsolidの中央平面を抽出（axis型・poly型を区別しない一般平面方式）
//   1. 最大面積の面 = 板の広い面。その単位法線 n が平面法線
//   2. 逆向き法線(dot<-0.99)かつ面積が近い(比0.5〜2倍)の面のうち最大面積のもの = 反対側の広い面
//   3. 両広面の重心間距離が「板厚として妥当」(0.01mm〜500mm)かどうかも確認
//   4. 条件を満たす反対面が見つからなければ null を返す（呼び出し側はこのsolidを分割対象から除外し、
//      従来通り分割なしで描画する安全なフォールバックとすること）
// 戻り値: { nx, ny, nz, d }（平面方程式 n・p = d）または null
function _pdcSolidMidPlane(solid) {
  let best = null, bestA = 0;
  for (const f of (solid.faces || [])) {
    if (!f.vertices || f.vertices.length < 3 || !f.normal) continue;
    const a = _pdcFaceArea3D(f.vertices);
    if (a > bestA) { bestA = a; best = f; }
  }
  if (!best || bestA < PDC_SPLIT_EPS_AREA) return null;
  const n = best.normal;
  let opp = null, oppA = 0;
  for (const f of (solid.faces || [])) {
    if (f === best || !f.vertices || f.vertices.length < 3 || !f.normal) continue;
    const dot = f.normal.nx * n.nx + f.normal.ny * n.ny + f.normal.nz * n.nz;
    if (dot < -0.99) {
      const a = _pdcFaceArea3D(f.vertices);
      // 面積が近い（広面同士の妥当性チェック。比が0.5〜2倍の範囲）
      if (a > oppA && a > bestA * 0.5 && a < bestA * 2) { oppA = a; opp = f; }
    }
  }
  if (!opp) return null; // 反対面が見つからない → 呼び出し側でフォールバック
  const c1 = _pdcFaceCentroid3D(best.vertices);
  const c2 = _pdcFaceCentroid3D(opp.vertices);
  const distC = Math.hypot(c1.x - c2.x, c1.y - c2.y, c1.z - c2.z);
  if (distC < 0.01 || distC > 500) return null; // 板厚として妥当な範囲外 → フォールバック
  const c0 = { x: (c1.x + c2.x) / 2, y: (c1.y + c2.y) / 2, z: (c1.z + c2.z) / 2 };
  return { nx: n.nx, ny: n.ny, nz: n.nz, d: n.nx * c0.x + n.ny * c0.y + n.nz * c0.z };
}

// solidのAABB（軸平行境界箱）。交差し得ない仕切りペアの無駄な分割を省く
function _pdcSolidAABB(solid) {
  let x0 = Infinity, y0 = Infinity, z0 = Infinity,
      x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
  for (const f of (solid.faces || [])) for (const v of (f.vertices || [])) {
    if (v.x < x0) x0 = v.x; if (v.x > x1) x1 = v.x;
    if (v.y < y0) y0 = v.y; if (v.y > y1) y1 = v.y;
    if (v.z < z0) z0 = v.z; if (v.z > z1) z1 = v.z;
  }
  return { x0, y0, z0, x1, y1, z1 };
}
function _pdcAABBOverlap(a, b, m) {
  return a.x0 <= b.x1 + m && b.x0 <= a.x1 + m &&
         a.y0 <= b.y1 + m && b.y0 <= a.y1 + m &&
         a.z0 <= b.z1 + m && b.z0 <= a.z1 + m;
}

// 分割後多角形のクリーンアップ: 連続重複頂点の融合 → 頂点数/面積チェック
function _pdcWeldPoly(verts) {
  const close = (a, b) =>
    Math.abs(a.x - b.x) < PDC_SPLIT_EPS_WELD &&
    Math.abs(a.y - b.y) < PDC_SPLIT_EPS_WELD &&
    Math.abs(a.z - b.z) < PDC_SPLIT_EPS_WELD;
  const out = [];
  for (const v of verts) {
    if (out.length > 0 && close(out[out.length - 1], v)) continue;
    out.push(v);
  }
  while (out.length >= 2 && close(out[0], out[out.length - 1])) out.pop();
  if (out.length < 3) return null;
  if (_pdcFaceArea3D(out) < PDC_SPLIT_EPS_AREA) return null;
  return out;
}

// 3D多角形を平面で表側(front)/裏側(back)に分割（Sutherland-Hodgman両側版）
// ・全頂点が片側（|dist|<=EPSは平面上扱い）なら null（分割不要）
// ・平面上の頂点は両側に登録（断片の欠けを防ぐ標準手法）
// ・交点補間は符号が異なる辺のみ実行 → |da-db| > 2*EPS が保証され0除算/NaNなし
function _pdcSplitPolyByPlane(verts, plane) {
  const n = verts.length;
  const dist = new Array(n);
  let hasF = false, hasB = false;
  for (let i = 0; i < n; i++) {
    const v = verts[i];
    const d = v.x * plane.nx + v.y * plane.ny + v.z * plane.nz - plane.d;
    dist[i] = d;
    if (d > PDC_SPLIT_EPS_DIST) hasF = true;
    else if (d < -PDC_SPLIT_EPS_DIST) hasB = true;
  }
  if (!hasF || !hasB) return null;
  const front = [], back = [];
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const a = verts[i], da = dist[i], db = dist[j];
    const sa = da > PDC_SPLIT_EPS_DIST ? 1 : (da < -PDC_SPLIT_EPS_DIST ? -1 : 0);
    const sb = db > PDC_SPLIT_EPS_DIST ? 1 : (db < -PDC_SPLIT_EPS_DIST ? -1 : 0);
    if (sa >= 0) front.push(a);
    if (sa <= 0) back.push(a);
    if (sa * sb < 0) {
      const b = verts[j];
      const t = da / (da - db);
      const p = { x: a.x + (b.x - a.x) * t,
                  y: a.y + (b.y - a.y) * t,
                  z: a.z + (b.z - a.z) * t };
      front.push(p); back.push(p);
    }
  }
  return { front: _pdcWeldPoly(front), back: _pdcWeldPoly(back) };
}

// ── 汎用: 面グループを「他グループの中央平面」でクリップ分割する ──
// Painter's（面の平均depthでソート）の前処理の【核】。
// 面が他の板を貫いていると、その面は奥行き方向に広い範囲を占めるため
// 平均depth 1つでは前後を決められず、視点によって順序が反転する。
// 他の板の中央平面で事前に切っておけば、断片はどの板もまたがないので
// depthソートが常に正しくなる。
//
// 配電盤（pdcBuildPartitionSplit）と建物エディタ（壁の角柱）で共有する。
// 形式に依存しないよう、入出力は「面の配列」という最小の形にしてある。
//
// groups: [{ faces: [{vertices:[{x,y,z}], normal:{nx,ny,nz}}], meta, planes?, key? }]
//   planes: 切る平面群（未指定なら中央平面1枚。配電盤は未指定＝従来どおり）
//   key   : 同じ key のグループ同士では切らない。1つのものを複数グループに分けて
//           渡す場合（建物の壁を高さの帯で分けるなど）に必須。
//           自分自身の平面で切ると壁の厚みの中央に線が入る
// 戻り値: [{ vertices, normal, meta, groupIndex }]
//
// 安全策（配電盤の実装から引き継ぎ）:
// ・自分のグループの平面では絶対に切らない（グループ単位で除外）
// ・中央平面が求まらないグループは「切る側」から外す（面はそのまま出力）
// ・凸多角形でない面は切らずそのまま出力（Sutherland–Hodgmanは凸前提）
// ・AABBが交差しないペアは切らない（断片数の抑制）
// ・断片数が上限に達したら打ち切って元の断片を残す（暴走防止）
function pdcSplitFaceGroups(groups) {
  const gs = (groups || []).map(g => {
    const mid = _pdcSolidMidPlane({ faces: g.faces });
    // planes を渡せばその平面群で切る（建物は中央平面＋両面）。未指定なら中央平面1枚
    return {
      g,
      planes: (g.planes && g.planes.length) ? g.planes : (mid ? [mid] : []),
      aabb: _pdcSolidAABB({ faces: g.faces }),
    };
  });
  const out = [];
  let totalFrags = 0;
  gs.forEach((gi, idx) => {
    for (const f of (gi.g.faces || [])) {
      if (!f.vertices || f.vertices.length < 3) continue;
      const isConvex = _pdcIsConvexPoly(f.vertices, f.normal);
      let frags = [f.vertices];
      if (isConvex) {
        for (const other of gs) {
          // 自分自身では切らない。key が同じ＝「同じものを分割した破片」も切らない。
          // 建物の壁は高さの帯で複数グループに分かれるが、それらは同じ壁なので
          // 互いの中央平面で切ると**壁の厚みの中央に線が入る**（2026-08-26 ユーザー指摘）。
          // 配電盤が solid の同一性で除外しているのと同じ考え方
          if (other === gi || !other.planes.length) continue;
          if (gi.g.key != null && other.g.key === gi.g.key) continue;
          if (!_pdcAABBOverlap(gi.aabb, other.aabb, PDC_SPLIT_EPS_DIST)) continue;
          if (frags.length >= PDC_SPLIT_MAX_FRAGS_PER_FACE || totalFrags >= PDC_SPLIT_MAX_FRAGS_TOTAL) break;
          for (const plane of other.planes) {
            if (frags.length >= PDC_SPLIT_MAX_FRAGS_PER_FACE) break;
            const next = [];
            for (const fr of frags) {
              const sp = _pdcSplitPolyByPlane(fr, plane);
              if (!sp) { next.push(fr); continue; }
              if (sp.front) next.push(sp.front);
              if (sp.back) next.push(sp.back);
              if (!sp.front && !sp.back) next.push(fr); // 両側縮退時は元断片を残す（消失防止）
            }
            frags = next;
          }
        }
      }
      totalFrags += frags.length;
      for (const fr of frags) out.push({ vertices: fr, normal: f.normal, meta: gi.g.meta, groupIndex: idx });
    }
  });
  return out;
}

// ── 仕切り面の事前分割（視点非依存・キャッシュ推奨）──
// solids: panelToSolids(panel) の結果
// 戻り値: [{ color, normal, vertices, originSolid }] — pdcCollectPartitionFaces の第3引数に渡す
// 中身は汎用の pdcSplitFaceGroups に委譲している（建物エディタと同じ核を使う）
function pdcBuildPartitionSplit(solids) {
  const groups = [];
  (solids || []).forEach(solid => {
    if (solid._isOuter) return;
    groups.push({ faces: solid.faces || [], meta: solid });
  });
  return pdcSplitFaceGroups(groups).map(r => ({
    color: r.meta.color, normal: r.normal, vertices: r.vertices, originSolid: r.meta,
  }));
}

// ── 仕切り（非outer solid）の可視面を収集（遠→近ソート済み・3次元図Painter's用）──
// solids: panelToSolids(panel) の結果。axis型は薄板直方体、poly型（斜め仕切り）も面を持つ
// split : pdcBuildPartitionSplit(solids) の結果（省略可）。渡すと交差平面での事前分割済み
//         断片を使い、貫通交差した仕切りのPainter'sチラつきを解消する。
//         省略時は従来どおり solids の面をそのまま使う（完全後方互換）。
//         例: pdcCollectPartitionFaces(solids, view, pdcBuildPartitionSplit(solids))
// 戻り値: [{ solid, f, pts, depth, rgb:[r,g,b] }]
function pdcCollectPartitionFaces(solids, view, split) {
  const faces = [];
  if (split) {
    for (const sf of split) {
      if (!sf.vertices || sf.vertices.length < 3) continue;
      if (view.isBackFacing(sf.normal)) continue;
      const pts = sf.vertices.map(v => view.proj(v.x, v.y, v.z));
      const depth = pts.reduce((s, p) => s + p.depth, 0) / pts.length;
      faces.push({ solid: sf.originSolid, f: sf, pts, depth,
                   rgb: pdcPartitionFaceRGB(sf.color, sf.normal, !!view.hot) });
    }
  } else {
    solids.forEach(solid => {
      if (solid._isOuter) return;
      (solid.faces || []).forEach(f => {
        if (!f.vertices || f.vertices.length < 3) return;
        if (view.isBackFacing(f.normal)) return;
        const pts = f.vertices.map(v => view.proj(v.x, v.y, v.z));
        const depth = pts.reduce((s, p) => s + p.depth, 0) / pts.length;
        faces.push({ solid, f, pts, depth, rgb: pdcPartitionFaceRGB(solid.color, f.normal, !!view.hot) });
      });
    });
  }
  const ns = view.nearSign || 1;
  faces.sort((a, b) => (a.depth - b.depth) * ns); // 遠い面から描く
  return faces;
}

// ── 仕切り面の描画（Painter's・3次元図用。エディタはZバッファに同色でラスタライズ）──
// エディタのラスタライズは輪郭線なし（fillのみ）なのでstrokeは描かない
function pdcPaintPartitionFaces(ctx, faces, alpha) {
  ctx.globalAlpha = alpha;
  for (const { pts, rgb } of faces) {
    ctx.fillStyle = `rgb(${rgb[0]},${rgb[1]},${rgb[2]})`;
    ctx.beginPath(); ctx.moveTo(pts[0].x, pts[0].y);
    for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
    ctx.closePath(); ctx.fill();
  }
  ctx.globalAlpha = 1;
}

// ── 仕切り面エッジ（区画境界の視認性を作る薄い黒線）──
// 抽出元: エディタ Step 2b（PanelCanvas3D.jsx）。
// 【重要】エディタはこのエッジを「内部要素のオフスクリーン合成の“後”に、メインctxへ直描き」する。
// つまり内部合成アルファ（pdcInteriorAlpha）は掛からず、edgeAlpha がそのまま効く。
// 3次元図も同様にレイヤー合成の後でメインctxに描くこと（レイヤー内に入れると二重に薄くなる）。
const PDC_PARTITION_EDGE = { color: 'rgba(0,0,0,0.12)', lineWidth: 0.5 };

// エッジの不透明度: 透明度>0 → 内部合成アルファの半分 / 透明度0 → 100%
function pdcPartitionEdgeAlpha(transparency, solidAlpha) {
  return transparency > 0 ? (1 - solidAlpha) * 0.5 : 1;
}

// 可視面の輪郭ループ収集（stroke用とマスク用線分化で共有する唯一の収集ロジック）
function _pdcPartitionEdgeLoops(solids, view) {
  const loops = [];
  (solids || []).forEach(solid => {
    if (solid._isOuter) return;
    (solid.faces || []).forEach(f => {
      if (!f.vertices || f.vertices.length < 3) return;
      if (view.isBackFacing(f.normal)) return;
      loops.push(f.vertices.map(v => view.proj(v.x, v.y, v.z)));
    });
  });
  return loops;
}

// 輪郭ループ群を stroke（閉路ストローク。従来の pdcPaintPartitionEdges 描画部と同一）
function pdcStrokePartitionEdgeLoops(ctx, loops, view, edgeAlpha) {
  const _prevAlpha = ctx.globalAlpha;
  ctx.globalAlpha = edgeAlpha;
  ctx.strokeStyle = PDC_PARTITION_EDGE.color;
  ctx.lineWidth = PDC_PARTITION_EDGE.lineWidth * (view.lwUnit || 1);
  for (const pts of (loops || [])) {
    ctx.beginPath(); ctx.moveTo(pts[0].x, pts[0].y);
    for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
    ctx.closePath(); ctx.stroke();
  }
  ctx.globalAlpha = _prevAlpha;
}

// 非outer solid の可視面を縁取る。ゲート条件・開口部クリップは呼び出し側の責任。
// （収集＋strokeの合成。呼び出しシグネチャ・描画結果は従来と完全互換）
function pdcPaintPartitionEdges(ctx, solids, view, edgeAlpha) {
  pdcStrokePartitionEdgeLoops(ctx, _pdcPartitionEdgeLoops(solids, view), view, edgeAlpha);
}

// エッジ線分の収集（深度マスク構築用。ループを辺単位の線分に分解して返す）
// 戻り値: [{x0,y0,d0, x1,y1,d1}, ...]
function pdcCollectPartitionEdgeSegments(solids, view) {
  const segs = [];
  for (const pts of _pdcPartitionEdgeLoops(solids, view)) {
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i], b = pts[(i + 1) % pts.length];
      segs.push({ x0: a.x, y0: a.y, d0: a.depth, x1: b.x, y1: b.y, d1: b.depth });
    }
  }
  return segs;
}

// ── 開扉の開口部（外壁上の矩形）を投影 ──
// 面の外向き法線がカメラ方向を向いている（前面）開扉のみ対象（エディタと同仕様）
// 戻り値: [{ door, corners:[[x,y,z]×4], pts:[{x,y,depth}×4] }]
function pdcDoorOpenings2D(panel, view) {
  return (panel.doors || [])
    .filter(d => d.isOpen)
    .filter(d => { const n = PDC_DOOR_MOUNT_NORMALS[d.face]; return n && !view.isBackFacing(n); })
    .map(d => {
      const { face, uMm: u, vMm: v, widthMm: dw, heightMm: dh } = d;
      const corners = [
        pdcFaceUV(face, u,      v,      panel),
        pdcFaceUV(face, u + dw, v,      panel),
        pdcFaceUV(face, u + dw, v + dh, panel),
        pdcFaceUV(face, u,      v + dh, panel),
      ];
      return { door: d, corners, pts: corners.map(([x, y, z]) => view.proj(x, y, z)) };
    });
}

// ================================================================
// Phase 3: アイコン（PanelCanvas3D.jsx から逐語抽出）
// ================================================================

// ── アイコンBoxのデフォルト色（インディゴブルー #1D4ED8）──
// 抽出元: _drawIconBox L104 / Zバッファ枝 L1499 / flatアイコン fill '#1D4ED8' L3263
const PDC_ICON_DEFAULT_RGB = [29, 78, 216];

// ── アイコンBoxの基準色（iconColor 未指定ならデフォルト）──
function pdcIconBaseRGB(iconColor) {
  return iconColor ? _hexToRGB(iconColor) : PDC_ICON_DEFAULT_RGB.slice();
}

// ── アイコンBox半幅（抽出元: _iconBoxHalfExtents L12-26）──
// 全6面から等距離のgap: min(W,D,H)*7.5%（最低5mm）を全方向に適用
function pdcIconHalfExtents(cellBox, face) {
  const MINH = 5;
  if (cellBox) {
    const W = cellBox.xMax - cellBox.xMin;
    const D = cellBox.yMax - cellBox.yMin;
    const H = cellBox.zMax - cellBox.zMin;
    const gap = Math.max(MINH, Math.min(W, D, H) * 0.075);
    return {
      hx: Math.max(MINH, W / 2 - gap),
      hy: Math.max(MINH, D / 2 - gap),
      hz: Math.max(MINH, H / 2 - gap),
    };
  }
  return { hx: 20, hy: 20, hz: 20 };
}

// ── アイコンBox 8頂点（抽出元: _drawIconBox L82-87）──
// 0=(x-,y-,z-) 1=(x+,y-,z-) 2=(x+,y+,z-) 3=(x-,y+,z-)
// 4=(x-,y-,z+) 5=(x+,y-,z+) 6=(x+,y+,z+) 7=(x-,y+,z+)
function pdcIconBoxCorners(proj, cx, cy, cz, hx, hy, hz) {
  return [
    proj(cx-hx, cy-hy, cz-hz), proj(cx+hx, cy-hy, cz-hz),
    proj(cx+hx, cy+hy, cz-hz), proj(cx-hx, cy+hy, cz-hz),
    proj(cx-hx, cy-hy, cz+hz), proj(cx+hx, cy-hy, cz+hz),
    proj(cx+hx, cy+hy, cz+hz), proj(cx-hx, cy+hy, cz+hz),
  ];
}

// ── アイコンBox 6面の頂点インデックスと法線（抽出元: _drawIconBox L88-95）──
const PDC_ICON_BOX_FACES = [
  { pts:[0,1,5,4], n:{nx:0,ny:-1,nz:0} },  // 前面 (y-)
  { pts:[2,3,7,6], n:{nx:0,ny:1,nz:0}  },  // 背面 (y+)
  { pts:[0,3,7,4], n:{nx:-1,ny:0,nz:0} },  // 左面 (x-)
  { pts:[1,2,6,5], n:{nx:1,ny:0,nz:0}  },  // 右面 (x+)
  { pts:[4,7,6,5], n:{nx:0,ny:0,nz:1}  },  // 上面 (z+)
  { pts:[0,1,2,3], n:{nx:0,ny:0,nz:-1} },  // 下面 (z-)
];

// ── アイコンBox 6面の名前（盤ローカル基準・PDC_ICON_BOX_FACES と同じ並び）──
// ケーブルが入る面を指すのに使う。盤を回しても変わらない「盤の中での面」を表す。
const PDC_ICON_FACE_NAMES = ['front', 'back', 'left', 'right', 'top', 'bottom'];
function pdcIconFaceName(normal) {
  const i = PDC_ICON_BOX_FACES.findIndex(f =>
    f.n.nx === (normal.nx || 0) && f.n.ny === (normal.ny || 0) && f.n.nz === (normal.nz || 0));
  return i >= 0 ? PDC_ICON_FACE_NAMES[i] : null;
}

// ── アイコンBox 1面の塗り色RGB（抽出元: _drawIconBox L109-111 / Zバッファ枝 L1505-1507）──
// 輝度補正（×1.3や下限0.6）は掛けない。エディタは素の panelFaceBrightness を使う。
function pdcIconFaceRGB(baseRGB, normal) {
  const br = panelFaceBrightness(normal);
  return [
    Math.min(255, Math.round(baseRGB[0] * br)),
    Math.min(255, Math.round(baseRGB[1] * br)),
    Math.min(255, Math.round(baseRGB[2] * br)),
  ];
}

// ── アイコンBoxの可視面を収集（抽出元: _drawIconBox L96-103）──
// backface culling → depth 遠→近ソート（view.nearSign 準拠）
// zbCheck: エディタ専用の遮蔽判定（省略可）。コアは形状・色だけ扱う。
// 戻り値: [{ n, idx, pts, depth, bright, rgb }]
function pdcCollectIconBoxFaces(view, cx, cy, cz, cellBox, face, baseRGB, zbCheck) {
  const { hx, hy, hz } = pdcIconHalfExtents(cellBox, face);
  const c8 = pdcIconBoxCorners(view.proj, cx, cy, cz, hx, hy, hz);
  const base = baseRGB || PDC_ICON_DEFAULT_RGB;
  const ns = view.nearSign || 1;
  const out = [];
  for (const f of PDC_ICON_BOX_FACES) {
    if (view.isBackFacing(f.n)) continue;
    const pts = f.pts.map(i => c8[i]);
    if (zbCheck && pts.every(p => zbCheck(p))) continue;
    out.push({
      n: f.n, idx: f.pts, pts,
      depth: pts.reduce((s, p) => s + p.depth, 0) / pts.length,
      bright: panelFaceBrightness(f.n),
      rgb: pdcIconFaceRGB(base, f.n),
    });
  }
  out.sort((a, b) => (a.depth - b.depth) * ns); // 遠い面から描く
  return out;
}

// ── アイコンBoxの枠線スタイル（抽出元: _drawIconBox L112-113 の非選択枝）──
// 【重要】これは「Canvas 2D で直接Boxを描く場面」専用の枠線であり、静的表示の正ではない。
// エディタの静的表示（Zバッファ + _rasterTri）は塗りのみで枠線を描かない。
// 枠線が出るのはエディタの直描き経路（カメラドラッグ中 / ドラッグゴースト）だけなので、
// pdcPaintIconBoxFace は strokeStyle が明示指定されたときだけ stroke する。
const PDC_ICON_BOX_STROKE = { color: 'rgba(255,255,255,0.5)', lineWidth: 0.8 };

// ── アイコンBoxを「選んでいる・入れようとしている」ときの枠（オレンジ）──
// 配電盤エディタの選択・ホバー枠（_drawIconCellBox）と、配置図3次元図のドロップ受け口が同じ値を使う。
// 【なぜコアに置くか】同じ意味（このボックスが対象）を2つの窓で別の色にしないため。値を直書きしない。
const PDC_ICON_BOX_SELECT = { color: '#FBBF24', lineWidth: 2 };

// ── アイコンBox 1面の描画 ──
// opts: { alpha, strokeStyle, lineWidth }
//   alpha       省略時は globalAlpha を触らない
//               （エディタは呼び出し元で 0.75/0.85 のゴーストアルファを掛けるため）
//   strokeStyle 省略時は枠線を描かない（＝エディタ静的表示・3次元図と同じ「塗りのみ」）
//               直描き経路で白枠が要るときは PDC_ICON_BOX_STROKE.color を明示指定すること
function pdcPaintIconBoxFace(ctx, f, view, opts) {
  const o = opts || {};
  if (o.alpha != null) ctx.globalAlpha = o.alpha;
  ctx.setLineDash([]);
  ctx.fillStyle = `rgb(${f.rgb[0]},${f.rgb[1]},${f.rgb[2]})`;
  ctx.beginPath(); ctx.moveTo(f.pts[0].x, f.pts[0].y);
  for (let i = 1; i < f.pts.length; i++) ctx.lineTo(f.pts[i].x, f.pts[i].y);
  ctx.closePath(); ctx.fill();
  if (!o.strokeStyle) return; // 枠線なしが既定（静的表示の正）
  ctx.strokeStyle = o.strokeStyle;
  ctx.lineWidth = (o.lineWidth != null ? o.lineWidth : PDC_ICON_BOX_STROKE.lineWidth) * (view.lwUnit || 1);
  ctx.stroke();
}

// ── アイコンBoxの可視面をまとめて描画 ──
function pdcPaintIconBoxFaces(ctx, faces, view, opts) {
  for (const f of faces) pdcPaintIconBoxFace(ctx, f, view, opts);
}

// ── flatアイコン（抽出元: L3141 half / L3174-3178 corners / L3263-3265 style）──
// エディタは flat の塗り色に iconColor を使わずデフォルト色固定。現挙動を正として据え置く。
const PDC_ICON_FLAT_STYLE = { fill: '#1D4ED8', stroke: '#FFFFFF', lineWidth: 1.5 };

function pdcIconFlatHalf(panel) {
  return Math.min(panel.widthMm, panel.heightMm, panel.depthMm) / 16;
}

// flatアイコンは前面(y-)向きの正方形。cx,cy,cz が中心
function pdcIconFlatCorners(view, cx, cy, cz, panel) {
  const h = pdcIconFlatHalf(panel);
  return [
    view.proj(cx - h, cy, cz - h),
    view.proj(cx + h, cy, cz - h),
    view.proj(cx + h, cy, cz + h),
    view.proj(cx - h, cy, cz + h),
  ];
}

// opts: { alpha, fillStyle, strokeStyle, lineWidth }
function pdcPaintIconFlat(ctx, pts, view, opts) {
  const o = opts || {};
  if (o.alpha != null) ctx.globalAlpha = o.alpha;
  ctx.setLineDash([]);
  ctx.fillStyle = o.fillStyle || PDC_ICON_FLAT_STYLE.fill;
  ctx.strokeStyle = o.strokeStyle || PDC_ICON_FLAT_STYLE.stroke;
  ctx.lineWidth = (o.lineWidth != null ? o.lineWidth : PDC_ICON_FLAT_STYLE.lineWidth) * (view.lwUnit || 1);
  ctx.beginPath(); ctx.moveTo(pts[0].x, pts[0].y);
  for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
  ctx.closePath(); ctx.fill(); ctx.stroke();
}

// ── アイコンラベル（抽出元: L75-77 _drawIconBox / L3137-3139 Zバッファ枝）──
// エディタ: 白・bold 8px・不透明・name未設定は '?'・6文字で切る
// （3次元図は旧実装で 9〜14px可変・alpha 0.9・name未設定は非表示だった。
//   lwUnit でCSS px基準に揃えることで両者の見た目が一致する）
const PDC_ICON_LABEL = {
  fill: '#FFFFFF', selFill: '#FBBF24', fontPx: 8, weight: 'bold', maxChars: 6,
};

// ── ラベルのズーム追従（2026-08-02 追加／2026-08-02 しきい値見直し）──
// 旧実装は常に 8px 固定で、盤を小さく表示してもラベルだけが原寸のまま残り
// 「盤よりラベルが大きい」状態になっていた（3次元図で顕著）。
// ラベルは「盤の中で PDC_ICON_LABEL_SCALE_START_MM mm 相当」の実寸を持つものとして扱い、
// 実寸換算値が 8px を下回るときだけ縮小する（拡大側は 8px で頭打ち）。
// この値は「実際のラベル高さ」ではなく「盤全体を見渡す通常ズームで 8px を維持するための
// 縮小開始しきい値」。40mm は大型盤（幅4000mm超）で通常ズームでも縮小域に入ってしまい
// 判読不能になったため、120mm に引き上げた。
const PDC_ICON_LABEL_SCALE_START_MM = 120;
const PDC_ICON_LABEL_MIN_PX  = 4;   // これ未満は潰れて読めないので描かない（描画停止しきい値）

// view.pxPerMm = 1mm あたりの画面ピクセル数（CSS px 基準）。
//   エディタ: zoom（project3DPanel は mm × zoom で投影するため zoom 自体が px/mm）
//   3次元図 : _scaleR / devicePixelRatio（_scaleR は実px/mm なので CSS px 基準に戻す）
// 未指定なら従来どおり固定 8px（後方互換・パリティ試験も従来値のまま）。
function pdcIconLabelFontPx(view) {
  const ppm = view && view.pxPerMm;
  if (ppm == null || !isFinite(ppm)) return PDC_ICON_LABEL.fontPx;
  return Math.min(PDC_ICON_LABEL.fontPx, PDC_ICON_LABEL_SCALE_START_MM * ppm);
}

function pdcIconLabelText(icon) {
  return ((icon && icon.name) || '?').slice(0, PDC_ICON_LABEL.maxChars);
}

// ══ ラベルの「出すか」と「大きさ」（唯一の定義）・2026-09-05 ══
// もとは App.jsx に置いていたが、呼び出し側が3次元図と建物エディタの2つになった時点で
// CLAUDE.md「見た目を決める定数・ロジックは panelDrawCore.js だけで管理」に従いここへ移した。
// 【なぜ「出すか」と「大きさ」を分けるか】大きさ1本で決めて2回続けて外した:
//   ・上下限を viewBox 単位にする → 通常倍率で常に下限に張り付き、窓が小さいと読めない
//   ・上下限を画面px にする → 縮小しても同じ大きさで出るのでラベル同士が重なりまくる
//   大きさをどう調整しても「大きい=読めるが重なる／小さい=重ならないが読めない」にしかならない。
//   **大きさでは重なりを解決できない**ので、出すかどうか と 大きさ を別の判断にする。
// spanPx  = そのものの投影外接枠の「幅と高さの大きい方」[描画座標単位]。
//   直方体なので、どの向きから見てもこれは潰れない（1辺だと真正面で0になる）。
// scale = CSS px / 描画座標単位（3次元図は cabSvgScale、建物エディタは canvas 直描きなので 1）
// opts.policy = どの図の方針で決めるか。**図ごとに違ってよいのは方針だけで、式は1つ**。
//   個別の数値（基準・下限・出すしきい）を呼び出し側にばらまくと、
//   数値の意味が散って「なぜその値か」が誰にも分からなくなる（Codex監査の指摘）。
const PDC_LABEL = {
  SIZE_CSS: 13,           // 文字の大きさ[画面px]。**倍率によらず常にこれ**（2026-09-16 ユーザー「小さくて何と書いてあるか分からない」で 11→13）
  NAME_REF: '取込00',     // 建物の名前を「寄ったら出す」ときの基準の幅（この文字の幅より建物が大きく写れば出す。名前ごとの長さでは決めない・2026-12-03）
  // 「大きさは無視して距離で決める」（2026-12-09）ときの寄り方の基準: 長さ NAME_REF_M が NAME_REF の幅（13px で約43px）ほどに写るまで寄ったら、どの建物も候補。
  //   25m は国土地理院の地図の一番の拡大（18。1画面px≒0.43〜0.54m＝沖縄〜北海道）で必ず開き、17 では開かない値（10m だと地図では一度も出なかった）
  NAME_REF_M: 25,
  SHOW_FROM_PX: 16,       // 本体がこれ未満に見えるときは出さない（隠す方針のときだけ）
  GAP_CSS: 4,             // 本体とのすき間[画面px]（選択しても変えない＝ラベルが動かない）
  HALO_CSS: 2,            // 縁取りの太さ[画面px]
  // 【遠景で小さくして消す・2026-09-13 ユーザー指示】「ある程度離れたら文字も小さくなり、最終的に非表示でよい」。
  // 当初は3次元図だけ本体の見かけの大きさで決めていたが、2026-09-15 に下の画面px/m 規則へ一本化して廃止
  HIDE_BELOW_CSS: 9,      // 縮んだ文字がこれ[画面px]未満なら出さない（2026-09-16 7→9。7px は読めない）
  // 【出すかは「その図の画面px/m」で決める・2026-09-15 ユーザー裁定】「機器ラベルはどれも同じ条件」
  // 「3次元図だけでなく他の図面すべてで近づいたらラベル表示」。本体の見かけの大きさで決めていたので、
  // 大きい盤が小さい機器より先に出ていた。画面px/m は物に依らないので、同じ図の中では全部同時に出る。
  // 値は床の機器の実測境界に合わせた（3次元図で 16.5→14.6 画面px/m の間で消えていた）:
  //   文字 = SIZE_CSS × ppm / PPM_FULL、HIDE_BELOW_CSS 未満で消える ＝ 24×7/11 ≈ 15.3 画面px/m 未満で消える
  // 【2026-09-16】文字を大きくしても「出る境界」は据え置く（15.27 画面px/m）。PPM_FULL は境界と大きさから導く
  SHOW_FROM_PPM: 24 * 7 / 11,
  get PPM_FULL() { return this.SHOW_FROM_PPM * this.SIZE_CSS / this.HIDE_BELOW_CSS; },
  // 📷（選択中のラベルの右）。位置の式は pdcLabelCamBadge が唯一
  CAM_GAP_CSS: 4,         // 文字の右端（白フチの外）から📷の丸までのすき間[画面px]
  CAM_R_MIN_CSS: 10,      // 📷の丸の半径の下限[画面px]
  // 【見た目は全ウィンドウ共通・2026-09-06 ユーザー指示】黒文字＋白フチ。
  // 盤も機器も、どの図でも、置いた元（配電盤エディタ／建物エディタ）にもよらない
  TEXT: '#0F172A', HALO: '#FFF', WEIGHT: 700,
};
// ══ 大きさの規則は1つだけ・2026-09-07（ユーザー指示「初めから文字ぴったりにしろ」）══
// 【やめたこと1】図ごとに方針（比例／画面固定／基準値違い）を分けていた。
//   同じ図面を並べたときに文字の大きさが揃わず、どれが同じ種類のものか読み取れない。
// 【やめたこと2・今回】「本体の見かけの大きさに比例」させていた
//   （本体が画面100pxを超えると文字が伸び始め、200pxで22pxに達して頭打ち）。
//   拡大するほど文字が育ち、小さな窓では図が文字で埋まった
//   （2026-09-07 ユーザー「拡大すると大きくなる。縮小すると文字ぴったりになる。
//    なら初めから文字ぴったりにしろ」／「3次元図はいい感じ＝11px相当」）。
// 【なぜ画面固定に戻して大丈夫か】以前「画面px固定にしたら縮小でラベルが重なる」と
//   書いたが、それは **「出すか」と「大きさ」が同じ式だった頃**の話。
//   今は show を別の判断（spanCss / alwaysShow / pinned）に分けてあるので、
//   重なりは大きさではなくそちらで扱う。しかも縮小側は以前から下限11pxに
//   張り付いていて、ユーザーはその状態を「ぴったり」と評価している。
//   つまり今回の変更で見え方が変わるのは**拡大側だけ**で、重なりのリスクは増えない。
// 【残す差は "隠すか隠さないか" だけ】
//   ・建物エディタと盤のラベルは**隠さない**（14.61 ユーザー決定）→ opts.alwaysShow
//   ・その他の図の機器は、本体が小さく見えているときは出さない（図が文字で埋まる）
// pinned = 選択中・カーソルを当てている・掴んでいる。そのときは必ず出す（同時に1つなので重ならない）
// spanPx は「出すかどうか」の判断だけに使い、**大きさには使わない**
function pdcLabelMetrics(spanPx, scale, pinned, opts) {
  const o = opts || {};
  const csc = (Number.isFinite(scale) && scale > 0.001) ? scale : 1;
  const span = Math.max(2, Number.isFinite(spanPx) ? spanPx : 2);
  const spanCss = span * csc;                   // 画面上で見えている大きさ
  // 画面上つねに SIZE_CSS。描画座標へ直すため倍率で割る（倍率に依存しない＝拡大で育たない）
  let fsCss = PDC_LABEL.SIZE_CSS;
  let show = !!o.alwaysShow || !!pinned || spanCss >= PDC_LABEL.SHOW_FROM_PX;
  if (Number.isFinite(o.pxPerMeter)) {
    // 全図・全種類で共通の規則（alwaysShow より優先）。spanPx は判定に使わない
    fsCss = Math.min(PDC_LABEL.SIZE_CSS, PDC_LABEL.SIZE_CSS * Math.max(0, o.pxPerMeter) / PDC_LABEL.PPM_FULL);
    show = fsCss >= PDC_LABEL.HIDE_BELOW_CSS;
    // ホバー・ドラッグ中は必ず出すが、**見えている文字の大きさは変えない**（変えると当たり枠が動き、
    // カーソルが外れてホバーが点滅する・Codex指摘）。消えていた文字だけ通常の大きさで出す
    // （2026-09-16 旧: 最小の大きさ。ユーザー「小さくて何と書いてあるか分からない」）
    if (pinned && !show) { fsCss = PDC_LABEL.SIZE_CSS; show = true; }
  }
  const fs = fsCss / csc;
  return {
    show, fs, csc,
    // 縁取りも「画面px」で持つ（描画座標で固定すると、
    // 倍率の大きいビューでは文字より太い縁になる）
    strokeW: PDC_LABEL.HALO_CSS / csc,
    // 【すき間も画面px】描画座標で固定すると、倍率の大きいビューでラベルが
    // 本体から遠く離れ、どれを指しているのか分からなくなる（2026-09-06 ユーザー指摘）
    // 【選択で値を変えない】選択したときだけ広げていたので、
    // **選ぶたびにラベルがぴょこっと動いた**（2026-09-06 ユーザー指摘）。
    // 位置は「何を選んでいるか」に依らせない
    gap: PDC_LABEL.GAP_CSS / csc,
  };
}
// ══ 押してから「動かした」とみなす距離（唯一の判定・全図共通）・2026-09-13 ══
// この距離未満はクリック候補のまま。盤移動・機器移動・各ラベル移動（2D/3D・建物エディタ）で共通。
// 【2026-09-17 共通コアへ移した】App.jsx の中だけにあったため建物エディタの3D（BuildingPreview3D）から使えず、
//   建物エディタのラベルだけ「1pxで即移動・押して離しても機器を選ばない」になっていた。
//   遠景では機器本体がホバーで出たラベルに覆われるので、機器を一切選べなかった（ユーザー報告）。
const PDC_CLICK_SLOP_PX = 5;
function pdcBeyondClickSlop(dx, dy) {
  return dx * dx + dy * dy >= PDC_CLICK_SLOP_PX * PDC_CLICK_SLOP_PX;
}
// ══ 遠景でも必ず出すか（唯一の判定・全図共通）・2026-09-16 ユーザー裁定 ══
// 「カーソルを当てている間」「掴んで動かしている間」「選択している間」。
// 【2026-09-16 選択を戻した理由】ユーザー報告: ラベルを機器から離して置くと、ラベルへカーソルを近づける途中で
//   ラベルが消え、出し続けるには機器の上からカーソルを動かせない、というジレンマになる。
//   （2026-09-15 の「選択中でも遠景で消す」は撤回。発端だった「ドロップした盤が選択状態で消えない」は許容する）
// 入力の取り方（何がホバー／ドラッグ／選択か）だけ呼び出し側。段階フラグ: window.__LABEL_PIN_SELECTED = false で旧規則＝陽性対照
function pdcLabelPinned(o) {
  const x = o || {};
  const noPinSelected = typeof window !== 'undefined' && window.__LABEL_PIN_SELECTED === false;
  return !!(x.hover || x.dragging || (!noPinSelected && x.selected));
}
// ══ 📷を出す条件（唯一の判定・全図共通）・2026-09-16 ユーザー指示 ══
// 「盤・機器を選択したらカメラマーク」。旧: App はラベルにカーソルを当てたとき／建物エディタは選択時に↻の隣、とばらばらだった。
// 段階フラグ window.__CAM_BADGE_ON_SELECT = false で旧条件（hover）＝陽性対照
function pdcCamBadgeOn(o) {
  const x = o || {};
  const old = typeof window !== 'undefined' && window.__CAM_BADGE_ON_SELECT === false;
  return !!(old ? x.hover : x.selected);
}
// ══ 📷の位置（唯一の式・全図共通）・2026-09-16 ユーザー指示 ══
// 「○がラベル名称と被る。固定pxでなく文字の右端からXpx」。rightX は文字の実測右端（白フチを含まない）、
// midY は丸の中心の高さ。scale は画面px/描画単位。返す値は描画単位。
// SVG（App の _renderLabelLayer）と canvas（建物エディタ3D）の両方が必ずここを通す（別式を書かない）
function pdcLabelCamBadge(rightX, midY, lm, scale) {
  const s = (Number.isFinite(scale) && scale > 0.001) ? scale : 1;
  const r = Math.max(lm.fs * 0.55, PDC_LABEL.CAM_R_MIN_CSS / s);
  return { cx: rightX + lm.strokeW + PDC_LABEL.CAM_GAP_CSS / s + r, cy: midY, r };
}

// 概算テキスト幅（getBBox はレンダー中に使えないため近似）:
// 全角(コードポイント>0xFF)=1.05em / 半角=0.62em（bold 700 の平均字幅）
// 【全角の係数は実測・2026-09-06】ブラウザで「床の機器」(4文字・11px)の
// getBBox を測ると 46.0px ＝ 1.045em/字。1.0em にしていたので見積りが
// 常に少し狭く、当たり判定が文字より内側に入っていた
function pdcLabelWidth(text, fs) {
  return Array.from(String(text || '')).reduce(
    (w, ch) => w + (ch.codePointAt(0) > 0xFF ? 1.05 : 0.62), 0) * fs;
}

// ══ 建物の名前を「どれ出すか」決める（3次元図・平面図・国土地理院で共通の1つ）・2026-12-03 ユーザー要望 ══
// 「3次元図でもカーソルあてたら名前出るようにして。また、設定次第ではある一定の拡大状況だとカーソルを当てなくても表示するようにして。
//   文字が被らない程度の距離感。3次元図も平面図も国土地理院も同じ見え方にして」
// 「（奥の建物の名前が手前の建物に重なる件）グーグルマップとかどうなってるか。同様にしてくれ」
//   → 地図のラベルと同じ作り: 優先の高い順に置き、置いた名前と重なるものは出さない。3次元図では手前の建物に隠れた名前も出さない。
// ・カーソルを当てた建物・選んでいる建物は必ず出す（ほかより先に置く）
// ・mode 1（寄ったら出す）: 文字がその建物の画面上の大きさに収まるほど寄った建物だけ候補にする（遠いと出ず、寄るほど大きい建物から出る）
// ・候補は order の小さい順（3次元図＝手前、平面図・地図＝画面の真ん中に近い建物。2026-12-09 から。旗を切ると大きい建物）に置く。既に置いた名前と重なるもの、hidden(it) が真のもの（隠れている）は出さない
// items: [{ id, label, x, y（文字の真ん中・画面px）, size（建物の実際の大きさ×拡大率＝画面上の大きさ。向きで変えない）, order, order2 }]。返すのは出すものだけ（pinned 付き）
// 【出る出ないをそろえる・2026-12-03 ユーザー指摘「出る出ないの判定がばらばらで気持ち悪い。取込61の右隣はなぜでないのか」】
//   「文字がその建物に収まるか」を名前ごとの文字の幅で見ていたので、同じ大きさの建物でも名前が長い（取込106・取込1202）ほど外れ、
//   さらに大きさを画面に写った外枠で測っていたので、建物の向きでも結果が変わった。
//   → 出すかは「建物の実際の大きさ×今の拡大率」（size。呼ぶ側が向きによらない値で渡す）が基準の幅（PDC_LABEL.NAME_REF の幅）以上か、の1つ。
//     同じ大きさの建物は名前に依らず同じ判定になり、違いが出るのは「重なり」「隠れ」のときだけ。並べる順は大きい建物から（同じなら order2）。
//   旗 window.__BLD_NAME_UNIFORM = false で従来（名前ごとの文字の幅・order だけ）
function pdcBldNameUniformOn() { return !(typeof window !== 'undefined' && window.__BLD_NAME_UNIFORM === false); }
// 「寄ったら出す」の基準の幅（size がこれ以上の建物だけが候補）。pdcBldNamePick と、候補を作る側の前ふるい（2026-12-07）が同じこれを使う
function pdcBldNameMinSize(fontPx, refLabel) { return pdcLabelWidth(refLabel || PDC_LABEL.NAME_REF, fontPx || PDC_LABEL.SIZE_CSS); }
// 【大きさは無視して距離で決める・2026-12-09 ユーザー裁定「大きさは無視して距離で決める」】
//   ユーザー報告「大きい建物は遠くても表示しているのか？印象としてはばらばらに表示されている」。
//   従来は「建物の実際の大きさ×拡大率」で候補を決め、大きい順に置いていた。3次元図は奥行きで小さく写らないので、
//   遠い大きな建物の名前が出て、手前の小さな建物の名前が出なかった。
//   → 呼ぶ側は、どの建物にも同じ大きさ（NAME_REF_M＝25m の長さ×拡大率）を size として渡し、order に距離を渡す
//     （3次元図＝手前ほど小さい奥行き、平面図・国土地理院の地図＝画面の真ん中からの距離）。
//     出すか（寄ったか）は建物によらず拡大率だけで決まり、並べる順は近い順。重なり・隠れの扱いは同じ。
//   旗 window.__BLD_NAME_BY_DISTANCE = false で従来（大きい建物から）
function pdcBldNameByDistanceOn() { return !(typeof window !== 'undefined' && window.__BLD_NAME_BY_DISTANCE === false); }
// ══ 建物の名前を地図と同じ作りで少しずつ出す・2026-12-09 ユーザー指示 ══
// 「ある拡大状態で突然全部表示し手前も奥も一緒くたになってしまう」「平面図は思ったよりも拡大しないとラベル表示されない」
// 「グーグルマップは違和感なくラベルが見えるんだが同じようにできないのか？」「画面の真ん中から近い順ではない方がいいのではないのか？
//  グーグルマップなりアースでどうなっているか確認して同様にしろ」
//   地図（Google の特許・Mapbox／MapTiler／Tilezen の作り）は、①名前ごとに決まった順位（画面の位置で変わらない）で置き、
//   ②置いた名前と重なるものは出さず、③名前ごとに「出し始める寄り方」があり、寄るほど少しずつ増える
//   （地図をます目に分け、ます目ごとに順位の一番高い1つだけを残す。寄るとます目が細かくなり、残る数が増える）。
//   傾けた3D（Google Earth・Mapbox の傾けた地図）は、遠い所ほど画面で小さく写るので、遠い所は名前が少ない。
//   → ここでも同じ3つにする:
//   ・順位: 建物ごとに決まったくじの番号（建物の名前〔id〕から作る。大きさは使わない＝2026-12-09 のご裁定）。
//   ・出し始め: ます目の細かさ（段）。段 L のます目は PDC_BLDNAME_GRID.W0 / 2^L メートル角。建物は「その段で自分のます目の一番」になる最初の段
//     （pdcBldNameLevels）から出せる。今の寄り方で使う段は pdcBldNameLevelAt（寄るほど細かい段）。
//   ・3次元図だけ、画面の上（奥）ほど寄り方を割り引く（pdcBldNamePerspective。真上から見ると割り引かない）。
//   旗 window.__BLD_NAME_GRID = false で従来（25m の基準で一斉に出す・§98）
const PDC_BLDNAME_GRID = {
  W0: 8192,         // 段0 のます目の大きさ[m]
  LMAX: 18,         // 一番細かい段（8192/2^18 ≒ 3cm。ここまで来ればどの建物も自分のます目の一番）
  PPM_START: 0.5,   // 名前を出し始める寄り方[画面px/m]（国土地理院の地図の 16 段目くらい）
  S_START: 360,     // 出し始めのます目の大きさ[画面px]（画面に数件）
  // 【寄ったら空いている所には必ず出す・2026-12-09 ユーザー報告「緑で囲んだ建物はなぜ表示されない？画面中央に近いし平面図だから高さ方向は同じなんだろ」】
  //   ます目の下限を 100px にしていたので、寄っても 100px より近い建物どうしは1つしか候補にならず、
  //   名前を置く場所が空いていても出なかった。地図も寄れば重ならない名前は全部出す。
  //   → 下限をなくし（S_MIN 0）、寄るほど速く細かくする（2乗）。0.5px/m で 360px・1px/m で 90px・2px/m（国土地理院の地図の一番の拡大）で約22px・
  //     3px/m で 10px（＝どの建物も自分のます目の一番。あとは重なりだけで決まる）。1.5乗では 3px/m でまだ 8m 間隔の建物どうしが1つのます目を取り合った
  S_MIN: 0,         // 一番寄ったときのます目の大きさの下限[画面px]
  S_POW: 2,         // ます目が細かくなる速さ（寄り方の何乗で小さくなるか）
  PERSP: 2,         // 3次元図で画面の一番上（奥）の割り引き（1 + PERSP×傾き で割る）
};
function pdcBldNameGridOn() { return !(typeof window !== 'undefined' && window.__BLD_NAME_GRID === false); }
// 建物ごとのくじの番号（0〜1）。文字から作るので、いつ開いても同じ建物は同じ番号
function pdcHash01(str) {
  let h = 2166136261 >>> 0; const s = String(str);
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; }
  h ^= h >>> 15; h = Math.imul(h, 2246822519) >>> 0; h ^= h >>> 13;
  return (h >>> 0) / 4294967296;
}
// items: [{ id, xm, ym（建物の名前の付け根・メートル） }] → Map(id → 出し始めの段)。同じ建物の集まりなら1回だけ作ればよい
function pdcBldNameLevels(items) {
  const G = PDC_BLDNAME_GRID, out = new Map(), rank = new Map();
  const L0 = (items || []).filter(it => it && it.id != null && Number.isFinite(it.xm) && Number.isFinite(it.ym));
  for (const it of L0) rank.set(it.id, pdcHash01(it.id));
  let rest = L0;
  for (let L = 0; L <= G.LMAX && rest.length; L++) {
    const w = G.W0 / Math.pow(2, L), best = new Map();
    for (const it of rest) { const k = Math.floor(it.xm / w) + ',' + Math.floor(it.ym / w); const b = best.get(k);
      if (!b || rank.get(it.id) < rank.get(b.id)) best.set(k, it); }
    for (const it of best.values()) out.set(it.id, L);
    rest = rest.filter(it => !out.has(it.id));
  }
  for (const it of rest) out.set(it.id, G.LMAX + 1);
  return out;
}
// 今の寄り方（画面px/m）で使う段（端数つき）。出し始めより引いていれば -1（名前を出さない）
//   段の境目で4倍に一気に増えないよう、端数ぶんだけ次の段の建物をくじの順に少しずつ足す（pdcBldNameEligible）
function pdcBldNameLevelAt(ppm) {
  const G = PDC_BLDNAME_GRID;
  if (!(ppm >= G.PPM_START)) return -1;
  // 旗 window.__BLD_NAME_GRID_FILL = false で、寄っても下限 100px・0.5乗のまま（2026-12-09 午前の作り＝陽性対照）
  const 埋 = !(typeof window !== 'undefined' && window.__BLD_NAME_GRID_FILL === false);
  const S = Math.max(埋 ? G.S_MIN : 100, G.S_START * Math.pow(G.PPM_START / ppm, 埋 ? G.S_POW : 0.5));
  const w = S / ppm;
  return Math.max(0, Math.log2(G.W0 / w));
}
// その建物を今出してよいか（出し始めの段＋くじの端数 ≦ 今の段）。寄るほど増えるだけで減らない（一度出た建物は寄っても消えない）
const _pdcBldNameFrac = new Map();   // くじの端数の控え（建物ごとに1回だけ計算する）
function pdcBldNameEligible(id, minLevel, levelNow) {
  if (!(levelNow >= 0) || !Number.isFinite(minLevel) || minLevel > levelNow) return false;
  let u = _pdcBldNameFrac.get(id);
  if (u === undefined) { if (_pdcBldNameFrac.size > 200000) _pdcBldNameFrac.clear(); u = pdcHash01(String(id) + '#段'); _pdcBldNameFrac.set(id, u); }
  return minLevel + u <= levelNow;
}
// 3次元図の奥の割り引き（t: 画面の下=0・上=1、tilt: 傾き＝cos(仰角)。真上から見ると 0）
function pdcBldNamePerspective(t, tilt) {
  const tt = Math.max(0, Math.min(1.5, Number.isFinite(t) ? t : 0)), k = Math.max(0, Math.min(1, Number.isFinite(tilt) ? tilt : 0));
  return 1 / (1 + PDC_BLDNAME_GRID.PERSP * k * tt);
}
// ══ 建物の名前をじわっと出し入れする・2026-12-09 ユーザー指示「じわっと出す」 ══
//   地図（Google の特許「寄り方に合わせて薄くして消す」）と同じく、出る名前は薄い所から濃くし、消える名前は少しの間だけ残して薄くする。
//   3次元図・平面図・国土地理院の地図が同じこれを使う（見え方をそろえる）。旗 window.__BLD_NAME_FADE = false で従来（パッと出てパッと消える）
const PDC_NAME_FADE_MS = 220;
function pdcNameFadeOn() { return !(typeof window !== 'undefined' && window.__BLD_NAME_FADE === false); }
function pdcEnsureNameFadeCss() {
  if (typeof document === 'undefined' || document.getElementById('pdc-name-fade-css')) return;
  const st = document.createElement('style'); st.id = 'pdc-name-fade-css';
  st.textContent = '@keyframes pdcNameFadeIn{from{opacity:0}to{opacity:1}}';
  (document.head || document.documentElement).appendChild(st);
}
// state … 呼ぶ側が図ごとに1つ持つ Map。items … 今出す名前 [{ id, ... }]。now … 今の時刻[ms]
// where(id, 前の名前) … 消えていく名前の今の位置 { x, y, ... }（画面を動かしても建物に付いて動く）。null を返したら（画面の外など）すぐ消す
// 返す: { list: 今出す名前＋消えていく途中の名前（どれも 出入り: 'in' 新しく出た／'stay' 出たまま／'out' 消えていく途中）, 残り: 消えていく途中があるか }
//   残りが真なら、呼ぶ側は PDC_NAME_FADE_MS のあとにもう一度描く（消えた名前を片付ける）
function pdcNameFadeTrack(state, items, now, where) {
  const list = [], 今 = new Set();
  // 【出てくる途中は「出てくる」のまま・2026-12-09】出た直後のコマの後にもう一度描かれる（スクロールの補正・他の名前の出入り）と、
  //   「出たまま」に変わって出てくる動き（animation）が外れ、薄い所から急に濃くなっていた。出てから PDC_NAME_FADE_MS の間は「出てくる」のまま。
  //   旗 window.__BLD_NAME_FADE_IN_HOLD = false で従来（次に描いた時点で「出たまま」）
  const 保 = !(typeof window !== 'undefined' && window.__BLD_NAME_FADE_IN_HOLD === false);
  let 出途中 = false;
  for (const it of (items || [])) { if (!it || it.id == null) continue; 今.add(it.id);
    const r = state.get(it.id);
    // 消えていく途中から戻った名前は、まだ画面にあるので「出たまま」（薄くなりかけた所から濃く戻る）
    const 出始め = r ? (r.out ? null : r.t0) : now;
    const k = !r ? 'in' : (保 && 出始め != null && now - 出始め < PDC_NAME_FADE_MS) ? 'in' : 'stay';
    if (k === 'in') 出途中 = true;
    list.push(Object.assign({}, it, { 出入り: k }));
    state.set(it.id, { item: it, out: false, t: now, t0: 出始め }); }
  let 残り = 保 && 出途中;   // 出てくる途中があれば、あとで「出たまま」に描き直す
  for (const [id, r] of state) { if (今.has(id)) continue;
    if (!r.out) { r.out = true; r.t = now; }
    if (now - r.t >= PDC_NAME_FADE_MS) { state.delete(id); continue; }
    let p = where ? where(id, r.item) : r.item;
    if (!p) { state.delete(id); continue; }
    // ずらして置いていた名前は、消えていく間もずらした所のまま（付け根へ飛ばない）。3次元図の q（付け根）はそのまま
    if (where && (r.item.ox || r.item.oy)) p = Object.assign({}, p, { x: p.x + (r.item.ox || 0), y: p.y + (r.item.oy || 0) });
    list.push(Object.assign({}, r.item, p, { 出入り: 'out' })); 残り = true; }
  return { list, 残り };
}
// 出入りに合わせた見た目（style）。旗を切ると null（従来）
function pdcNameFadeStyle(k) {
  if (!pdcNameFadeOn()) return null;
  const tr = 'opacity ' + PDC_NAME_FADE_MS + 'ms ease-out';
  if (k === 'out') return { opacity: 0, transition: tr, pointerEvents: 'none' };
  if (k === 'in') return { opacity: 1, transition: tr, animation: 'pdcNameFadeIn ' + PDC_NAME_FADE_MS + 'ms ease-out' };
  return { opacity: 1, transition: tr };
}
// 【建物の名前の付け根は形の中・2026-12-08 ユーザー報告「意味わからないところがラベル表示されている」】
//   外枠の真ん中（3次元図・平面図）や点の平均（国土地理院）を付け根にしていたので、コの字・L字の建物や中庭のある建物では
//   付け根がくぼみ・中庭に落ち、名前が道路や別の建物の上に浮いていた（実測: 大分の臨海部 3,708件のうち57件。出ている名前40件のうち3件）。
//   外枠の真ん中が形の中ならそのまま（今までと同じ位置）。外なら、その高さで形を横に切った区間のうち一番長い区間の真ん中（必ず形の中）。
//   ring … 外周の点列 [{x,y}]、holes … 穴の点列の列（無くてよい）。旗 window.__BLD_NAME_ANCHOR_INSIDE = false で従来（呼ぶ側の点）
function pdcBldNameAnchorOn() { return !(typeof window !== 'undefined' && window.__BLD_NAME_ANCHOR_INSIDE === false); }
function pdcBldNameAnchor(ring, holes) {
  if (!Array.isArray(ring) || ring.length < 3) return null;
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (const q of ring) { if (!q) continue; if (q.x < x0) x0 = q.x; if (q.x > x1) x1 = q.x; if (q.y < y0) y0 = q.y; if (q.y > y1) y1 = q.y; }
  if (!(x1 > x0) || !(y1 > y0)) return null;
  const 輪ら = [ring].concat(Array.isArray(holes) ? holes.filter(h => Array.isArray(h) && h.length >= 3) : []);
  const 中か = (x, y) => { let c = false;
    for (const R of 輪ら) for (let i = 0, j = R.length - 1; i < R.length; j = i++) { const a = R[i], b = R[j];
      if (a && b && (a.y > y) !== (b.y > y) && x < (b.x - a.x) * (y - a.y) / (b.y - a.y) + a.x) c = !c; }
    return c; };
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
  if (中か(cx, cy)) return { x: cx, y: cy };
  const h = y1 - y0;
  for (const k of [0, 1, -1, 2, -2, 3, -3]) {
    const y = cy + k * h / 8; const xs = [];
    for (const R of 輪ら) for (let i = 0, j = R.length - 1; i < R.length; j = i++) { const a = R[i], b = R[j];
      if (a && b && (a.y > y) !== (b.y > y)) xs.push((b.x - a.x) * (y - a.y) / (b.y - a.y) + a.x); }
    xs.sort((p, q) => p - q);
    let 最 = null;
    for (let i = 0; i + 1 < xs.length; i += 2) { const w = xs[i + 1] - xs[i]; if (!最 || w > 最.w) 最 = { w, x: (xs[i] + xs[i + 1]) / 2 }; }
    if (最 && 最.w > 0) return { x: 最.x, y };
  }
  return { x: cx, y: cy };
}
// 【重なる名前は位置をずらして出す・2026-12-09 ユーザー指示「名前がかぶるようなら位置をずらしてもいいんじゃないのか」】
//   付け根（建物の真ん中）に置くと先に置いた名前と重なるとき、すぐ上・すぐ下・右・左（文字の箱が付け根に接する所）を順に試し、
//   空いている所に置く（地図の点の名前と同じ作り）。どこも重なるときだけ出さない。
//   前のコマで置いた向き（o.prevDir(id)）を先に試す＝動かしても、空いている限り向きは変わらない（右に行ったり上に行ったりしない）。
//   置いた名前には ox・oy（付け根からのずれ・呼ぶ側の座標の単位）と dir（向きの番号 0=真ん中 1=上 2=下 3=右 4=左）を付ける。
//   旗 window.__BLD_NAME_SHIFT = false で従来（ずらさない）
const PDC_NAME_DIRS = [[0, 0], [0, -1], [0, 1], [1, 0], [-1, 0]];
function pdcBldNameShiftOn() { return !(typeof window !== 'undefined' && window.__BLD_NAME_SHIFT === false); }
function pdcBldNamePick(items, o) {
  o = o || {};
  const fs = o.fontPx || PDC_LABEL.SIZE_CSS, pad = o.padPx == null ? 3 : o.padPx, max = o.max || 400;
  const 揃 = o.uniform == null ? pdcBldNameUniformOn() : !!o.uniform;
  const ずらす = o.shift == null ? pdcBldNameShiftOn() : !!o.shift;
  const 基準 = pdcBldNameMinSize(fs, o.refLabel);
  const 置いた = [], 出 = [];
  const 箱 = (it) => { const w = pdcLabelWidth(it.label, fs);
    return { x0: it.x - w / 2 - pad, x1: it.x + w / 2 + pad, y0: it.y - fs * 0.6 - pad, y1: it.y + fs * 0.6 + pad, w }; };
  const 重なる = (b) => { for (const a of 置いた) if (!(b.x1 < a.x0 || b.x0 > a.x1 || b.y1 < a.y0 || b.y0 > a.y1)) return true; return false; };
  // 寄ったか: 呼ぶ側が ok（真偽）を渡したらそれ（ます目の段・2026-12-09）、無ければ大きさ（size が基準の幅以上）
  const 通る = (it) => (typeof it.ok === 'boolean') ? it.ok : (it.size >= 基準);
  const pin = [], 候 = [], 小 = [];
  for (const it of (items || [])) {
    if (!it || !it.label || !Number.isFinite(it.x) || !Number.isFinite(it.y)) continue;
    const p = (o.selectedId != null && it.id === o.selectedId) || (o.hoverId != null && it.id === o.hoverId);
    // 揃える規則では「小さい」は並べる前に分かる（並べる数を減らす・2026-12-07。出す物・並び・理由は同じ）
    if (p) pin.push(it); else if (o.mode === 1) { if (揃 && !通る(it)) 小.push(it); else 候.push(it); }
  }
  const st = o.stats || null;   // 観測（どの理由で出さなかったか・名前の箱と距離。製品は読まない）
  if (st) { st.箱 = {}; st.距離 = {}; st.固定 = []; st.出 = []; }
  // 観測（検査用）: 「寄っていない」で外した名前の箱も控える（空いているのに出ない名前を数えるため。重いので頼まれたときだけ）
  if (st && o.statsSmallBoxes) for (const it of 小) { st.箱[it.id] = 箱(it); st.距離[it.id] = it.距離; }
  for (const it of pin) { const b = 箱(it); 置いた.push(b); 出.push(Object.assign({}, it, { pinned: true }));
    if (st) { st.箱[it.id] = b; st.距離[it.id] = it.距離; st.固定.push(it.id); st.出.push(it.id); } }
  候.sort((a, b) => (a.order - b.order) || (揃 ? ((a.order2 || 0) - (b.order2 || 0)) : 0));
  if (st) { st.候補 = 候.length + 小.length + (o.prefilteredSmall || 0); st.小さい = 小.length + (o.prefilteredSmall || 0); st.重なり = 0; st.隠れ = 0; st.理由 = {};
    for (const it of 小) st.理由[it.id] = '小さい'; }
  // 1回目: 付け根（真ん中）に置ける名前を、順位の順に置く。2回目: 置けなかった名前だけ、空いている所へずらして置く。
  //   1回目を先に済ませる＝ずらした名前が、本来なら真ん中に置けた名前の場所を取らない（ずらしが連鎖しない）。
  //   前のコマでずらしていた名前は2回目に回し、前の向きを先に試す（空いている限り同じ向きのまま＝動かしても跳ばない）
  const 置く = (it, 置箱, dir, ox, oy) => {
    置いた.push(置箱);
    出.push(Object.assign({}, it, { pinned: false }, dir ? { x: it.x + ox, y: it.y + oy, ox, oy, dir } : { dir: 0 }));
    if (st) { st.出.push(it.id); (st.向き || (st.向き = {}))[it.id] = dir; if (dir) { st.ずらした = (st.ずらした || 0) + 1; st.箱[it.id] = 置箱; } }
  };
  const 後 = [];
  for (const it of 候) {
    if (出.length >= max) break;
    if (揃 && !通る(it)) { if (st) { st.小さい++; st.理由[it.id] = '小さい'; } continue; }   // 先に見る（箱は文字の幅を数えるので重い・結果は同じ）
    const b = 箱(it);
    if (st) { st.箱[it.id] = b; st.距離[it.id] = it.距離; }
    if (!(揃 ? 通る(it) : it.size >= b.w)) { if (st) { st.小さい++; st.理由[it.id] = '小さい'; } continue; }   // 建物が基準の幅ほどに写るまで寄っていない
    const 前 = ずらす && o.prevDir ? o.prevDir(it.id) : null;
    const 前ずらし = Number.isInteger(前) && 前 > 0 && 前 < PDC_NAME_DIRS.length;
    // 前のコマでずらしていた名前は、順位どおりの番で前と同じ所に置けるならそこ（空いている限り向きを変えない＝跳ばない）
    if (前ずらし) { const [ux, uy] = PDC_NAME_DIRS[前], dx = ux * (b.w / 2 + pad + fs * 0.3), dy = uy * (b.y1 - b.y0 + fs * 0.1);
      const bb = { x0: b.x0 + dx, x1: b.x1 + dx, y0: b.y0 + dy, y1: b.y1 + dy, w: b.w };
      if (!重なる(bb)) { if (o.hidden && o.hidden(it)) { if (st) { st.隠れ++; st.理由[it.id] = '隠れ'; } continue; } 置く(it, bb, 前, dx, dy); continue; } }
    if (前ずらし || 重なる(b)) { if (ずらす) 後.push({ it, b, 前: 前ずらし ? 前 : 0 }); else if (st) { st.重なり++; st.理由[it.id] = '重なり'; } continue; }   // 先に置いた名前と重なる
    if (o.hidden && o.hidden(it)) { if (st) { st.隠れ++; st.理由[it.id] = '隠れ'; } continue; }   // 手前の建物に隠れている（重い判定なので最後）
    置く(it, b, 0, 0, 0);
  }
  for (const { it, b, 前 } of 後) {
    if (出.length >= max) break;
    const H = b.y1 - b.y0 + fs * 0.1, Wu = b.w / 2 + pad + fs * 0.3;   // 上下は箱の高さより少しだけ多く（ぴったりだと接した箱を重なりと数える）
    const 順 = 前 ? [0, 1, 2, 3, 4].filter(k => k !== 前) : [1, 2, 3, 4];   // 前の向きは1回目で試した
    let 置箱 = null, dir = 0, ox = 0, oy = 0;
    for (const k of 順) { const [ux, uy] = PDC_NAME_DIRS[k]; const dx = ux * Wu, dy = uy * H;
      const bb = k === 0 ? b : { x0: b.x0 + dx, x1: b.x1 + dx, y0: b.y0 + dy, y1: b.y1 + dy, w: b.w };
      if (!重なる(bb)) { 置箱 = bb; dir = k; ox = dx; oy = dy; break; } }
    if (!置箱) { if (st) { st.重なり++; st.理由[it.id] = '重なり'; } continue; }             // ずらしてもどこも重なる
    if (o.hidden && o.hidden(it)) { if (st) { st.隠れ++; st.理由[it.id] = '隠れ'; } continue; }
    置く(it, 置箱, dir, ox, oy);
  }
  return 出;
}

// pt: view.proj で得たアイコン中心の2D点。opts: { alpha, isSel }
// view.labelSpanPx を渡した呼び出しだけ「見かけの大きさに追従する」新しい規則を使う。
// 渡さない呼び出し（配電盤エディタ）は従来どおり pdcIconLabelFontPx（固定8px系）のまま。
function pdcPaintIconLabel(ctx, pt, text, view, opts) {
  if (!text) return;
  const _sp = view && view.labelSpanPx;
  let fontEff, lm = null;
  if (Number.isFinite(_sp)) {
    lm = pdcLabelMetrics(_sp, view.labelScale, view.labelPinned,
                         { alwaysShow: view.labelAlwaysShow, pxPerMeter: view.labelPxPerMeter });
    if (!lm.show) return;
    fontEff = lm.fs;
  } else {
    fontEff = pdcIconLabelFontPx(view);
  }
  if (fontEff < PDC_ICON_LABEL_MIN_PX) return; // 潰れ文字は描かない
  const o = opts || {};
  const _prevAlpha = ctx.globalAlpha; // 呼び出し元のalphaを壊さない
  if (o.alpha != null) ctx.globalAlpha = o.alpha;
  const _u = (view.lwUnit || 1);
  ctx.font = `${lm ? PDC_LABEL.WEIGHT : PDC_ICON_LABEL.weight} ${fontEff * _u}px sans-serif`;
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  if (lm) {
    // 【全ウィンドウ共通の見た目・2026-09-06】黒文字＋白フチ。
    // 背景（床・壁・盤）が明るくも暗くもなるので、フチが無いとどちらかで読めない
    ctx.lineWidth = lm.strokeW * _u;
    ctx.lineJoin = 'round'; ctx.miterLimit = 2;
    ctx.strokeStyle = PDC_LABEL.HALO;
    ctx.strokeText(text, pt.x, pt.y);
    ctx.fillStyle = o.isSel ? PDC_ICON_LABEL.selFill : PDC_LABEL.TEXT;
  } else {
    ctx.fillStyle = o.isSel ? PDC_ICON_LABEL.selFill : PDC_ICON_LABEL.fill;
  }
  ctx.fillText(text, pt.x, pt.y);
  ctx.globalAlpha = _prevAlpha;
  // 【描いた大きさは「見積り」ではなく「実測」で返す・2026-09-08】
  // ここは以前 pdcLabelWidth（1文字あたり何em かの概算）を返していた。
  // canvas には measureText という「いま設定した書体で実際に何px描かれるか」を
  // 返す関数があり、SVG の getBBox と同じ実測ができる。概算を返すと、
  // 受け取った側の当たり判定が文字とずれる（2026-09-08 ユーザー報告
  // 「固定pxにしていないか？その時の文字の表示サイズに依存するんだぞ」）。
  // actualBoundingBox* は「実際にインクが乗る範囲」。textAlign=center /
  // textBaseline=middle なので、pt を中心に左右・上下へこの値だけ広がる。
  // 単位は ctx のユーザー座標（pt と同じ）なので、そのまま当たり判定に使える。
  let _l, _r, _a, _d;
  try {
    const m = ctx.measureText(text);
    _l = m.actualBoundingBoxLeft; _r = m.actualBoundingBoxRight;
    _a = m.actualBoundingBoxAscent; _d = m.actualBoundingBoxDescent;
  } catch (e) { /* measureText の無い環境では下の概算へ落ちる */ }
  const _fpx = fontEff * _u;
  if (!(Number.isFinite(_l) && Number.isFinite(_r) && _l + _r > 0)) {
    const _hw = pdcLabelWidth(text, _fpx) / 2; _l = _hw; _r = _hw;
  }
  if (!(Number.isFinite(_a) && Number.isFinite(_d) && _a + _d > 0)) {
    _a = _fpx * 0.5; _d = _fpx * 0.5;
  }
  // 【描いた大きさを返す】当たり判定を呼び出し側で作るときに使う。
  // 呼び出し側が大きさを勝手に見積もると、描画と掴める範囲がずれる
  // （＝見えているのに掴めない／見えていないのに掴める）。描いた本人が返すのが唯一の正
  return {
    fontPx: fontEff, width: _l + _r,
    box: { x0: pt.x - _l, x1: pt.x + _r, y0: pt.y - _a, y1: pt.y + _d },
  };
}

// ================================================================
// Phase 4: 配線（PanelCanvas3D.jsx から逐語抽出）
// ================================================================

// 抽出元: _strokeCable 呼び出し群（L1744-1747 / L2320-2350 / L2403-2421 / L2482-2496）
const PDC_CABLE_DEFAULT_COLOR      = '#60A5FA'; // 外枠（ケーブル本体色）
const PDC_CABLE_DEFAULT_LINE_COLOR = '#000000'; // 中心線
const PDC_CABLE_DEFAULT_THICKNESS  = 3;         // 中心線の太さ
const PDC_CABLE_DEFAULT_OUTLINE    = 4;         // 外枠の追加太さ
// ── 配線のアルファは「オフスクリーンへのストローク」×「レイヤー合成」の2段 ──
// エディタ実装を調査した結果、モードごとに合成側の値が違う（2026-08-02 確定）:
//   通常モード（非X線・内部表示あり）: stroke 0.9 → 合成 1.0    ⇒ 実効 0.9
//     ※ 内部合成アルファ（pdcInteriorAlpha）は配線には掛からない。配線は別レイヤー。
//   X線モード（iconVisMode=semi/full）: stroke 0.9 → 合成 0.45  ⇒ 実効 0.405
// 3次元図も同じ2段構成にすること（要素ごとに実効値を直接与えると重なりでアルファが累積する）。
const PDC_CABLE_STROKE_ALPHA    = 0.9;
const PDC_CABLE_COMPOSITE_ALPHA = 0.45; // X線モードの合成側のみ
const PDC_CABLE_NORMAL_COMPOSITE_ALPHA = 1.0; // 通常モードの合成側

// ── 配線1本の色・太さ決定（唯一の正）──
// 戻り値: { color, lineColor, thickness, outlineThickness, outerWidth, innerWidth }
function pdcCableStyle(cable) {
  const c = cable || {};
  const thickness = c.thickness || PDC_CABLE_DEFAULT_THICKNESS;
  const outlineThickness = c.outlineThickness ?? PDC_CABLE_DEFAULT_OUTLINE;
  return {
    color: c.color || PDC_CABLE_DEFAULT_COLOR,
    lineColor: c.lineColor || PDC_CABLE_DEFAULT_LINE_COLOR,
    thickness, outlineThickness,
    outerWidth: thickness + outlineThickness,
    innerWidth: thickness,
  };
}

// ── 配線太さのズーム追従（2026-08-02 追加）──
// アイコンラベル（pdcIconLabelFontPx）と同じ「縮小開始しきい値」方式。
// 配線は「盤の中で PDC_CABLE_WIDTH_SCALE_START_MM mm 相当」の太さを持つものとして扱い、
// 実寸換算 px が既定の太さ（outerWidth基準）を下回るときだけ縮小する（拡大側は1倍で頭打ち）。
// ラベルと同じ基準値(120mm)を使うことで、同じズームレベルで両者が同時に縮み始め、
// 3次元図で盤を縮小しても配線だけ太いまま残る問題を解消する。
const PDC_CABLE_WIDTH_SCALE_START_MM = PDC_ICON_LABEL_SCALE_START_MM;

function pdcCableWidthFactor(view) {
  const ppm = view && view.pxPerMm;
  if (ppm == null || !isFinite(ppm)) return 1;
  const _baseW = PDC_CABLE_DEFAULT_THICKNESS + PDC_CABLE_DEFAULT_OUTLINE; // 既定の太さ(7px)を基準にする
  return Math.min(1, (PDC_CABLE_WIDTH_SCALE_START_MM * ppm) / _baseW);
}

// ── 折れ線1本を「部品1個だけのチェーン」に包む（チェーンAPIへの橋渡し）──
function _pdcSoloChains(pts2d) { return [[{ pts2d, pts3d: null }]]; }

// ── 折れ線のパス生成（lineJoin/lineCap は呼び出し側で設定済み前提）──
// 実体は pdcStrokeChainsPath（チェーン版）。パス生成ロジックの正はそちら1か所。
function pdcStrokePolyline(ctx, pts2d) {
  if (!pts2d || pts2d.length < 2) return;
  pdcStrokeChainsPath(ctx, _pdcSoloChains(pts2d));
}

// ── 配線1本の二重ストローク描画（外枠→中心線）──
// 実体は pdcPaintCableChains（チェーン版）。2パス描画の正はそちら1か所。
// エディタのオフスクリーン隠面処理（_collectRuns/_strokeRuns）はここには持ち込まない。
// エディタは自前の隠面パスで pdcCableStyle の色・太さ値だけを使う。
// opts: { widthScale=1（線幅係数。3次元図は lwUnit や _scaleR）, alpha, outerAlpha, innerAlpha }
function pdcPaintCablePolyline(ctx, pts2d, style, opts) {
  if (!pts2d || pts2d.length < 2) return;
  pdcPaintCableChains(ctx, _pdcSoloChains(pts2d), style, opts);
}

// ================================================================
// Phase 4b: 配線チェーン化（PanelCanvas3D.jsx から逐語抽出）
//   複数の cable オブジェクトが1本の配線を成している場合に、
//   「経路構築 → Wireセット自動グループ化 → 端点連結チェーン化 → 単一パス描画」
//   の4段階で継ぎ目のない1本の線として描く。
//   ここが唯一の正。エディタ・3次元図の双方が同じ関数を呼ぶこと。
// ================================================================

// 接続判定のしきい値: 3D距離 5mm 以内（5^2 = 25 mm^2）
// 抽出元: エディタ L1263 `_EPS2` / L1648 `_E2`（同値なので1定数に統一）
const PDC_CABLE_JOIN_EPS2 = 25;

// ── 点P から線分(A→B) への最短距離の2乗（抽出元: エディタ L1266-1273 `_ptSegDist2`）──
function _pdcPtSegDist2(px, py, pz, ax, ay, az, bx, by, bz) {
  const dx = bx - ax, dy = by - ay, dz = bz - az;
  const len2 = dx*dx + dy*dy + dz*dz;
  if (len2 < 1e-10) { const ex = px-ax, ey = py-ay, ez = pz-az; return ex*ex + ey*ey + ez*ez; }
  const t = Math.max(0, Math.min(1, ((px-ax)*dx + (py-ay)*dy + (pz-az)*dz) / len2));
  const fx = ax + t*dx - px, fy = ay + t*dy - py, fz = az + t*dz - pz;
  return fx*fx + fy*fy + fz*fz;
}

// ── points の各点が segs のいずれかのセグメントに EPS 以内か（抽出元: エディタ L1275-1282）──
function _pdcPointHitsSegments(points, segs) {
  for (let p = 0; p < points.length; p++)
    for (let s = 0; s < segs.length - 1; s++)
      if (_pdcPtSegDist2(points[p].wx, points[p].wy, points[p].wz,
                         segs[s].wx, segs[s].wy, segs[s].wz,
                         segs[s+1].wx, segs[s+1].wy, segs[s+1].wz) < PDC_CABLE_JOIN_EPS2) return true;
  return false;
}

// ── 端点同士の3D距離の2乗（抽出元: エディタ L1649 `_endDist2`）──
function _pdcEndDist2(a, b) { const dx=a.wx-b.wx, dy=a.wy-b.wy, dz=a.wz-b.wz; return dx*dx+dy*dy+dz*dz; }

// ── チェーン部品の向き反転（抽出元: エディタ L1650 `_revPart`）──
function _pdcRevPart(p) { return { pts2d: [...p.pts2d].reverse(), pts3d: [...p.pts3d].reverse() }; }

// ── ケーブル1本の3D経路を構築（from → waypoints → to）──
// 抽出元: エディタ L1232-1253（`_cRouteMap` 構築ループの中身）
// waypoint が {wx,wy,wz} でない場合は chamberId 参照とみなし chambers から区画中心を解決する。
// chambers が未指定（3次元図で panelChambers.js 未ロード等）なら chamberId waypoint は無視する。
// 戻り値: [{wx,wy,wz}, ...]（2点未満なら null）
function pdcCableRoute3D(panel, cable, chambers) {
  if (!cable) return null;
  const icons = (panel && panel.placedIcons) || [];
  const pts3 = [];
  const _fi = icons.find(ic => ic.id === cable.fromIconId);
  const _fwx = cable.fromWx ?? _fi?.wx;
  if (_fwx != null) pts3.push({ wx: _fwx, wy: cable.fromWy ?? _fi?.wy ?? 0, wz: cable.fromWz ?? _fi?.wz ?? 0 });
  for (const _wp of (cable.waypoints || [])) {
    if (_wp && _wp.wx != null) pts3.push({ wx: _wp.wx, wy: _wp.wy, wz: _wp.wz });
    else {
      const _chId = typeof _wp === 'string' ? _wp : _wp?.chamberId;
      const _ch = (chambers || []).find(c => c.id === _chId);
      if (_ch && _ch.cells && _ch.cells.length) {
        const _xs = _ch.cells.flatMap(c => [c.xMin, c.xMax]);
        const _ys = _ch.cells.flatMap(c => [c.yMin, c.yMax]);
        const _zs = _ch.cells.flatMap(c => [c.zMin, c.zMax]);
        pts3.push({
          wx: (Math.min(..._xs) + Math.max(..._xs)) / 2,
          wy: (Math.min(..._ys) + Math.max(..._ys)) / 2,
          wz: (Math.min(..._zs) + Math.max(..._zs)) / 2,
        });
      }
    }
  }
  const _ti = icons.find(ic => ic.id === cable.toIconId);
  const _twx = cable.toWx ?? _ti?.wx;
  if (_twx != null) pts3.push({ wx: _twx, wy: cable.toWy ?? _ti?.wy ?? 0, wz: cable.toWz ?? _ti?.wz ?? 0 });
  return pts3.length >= 2 ? pts3 : null;
}

// ── 盤内全ケーブルの経路をまとめて構築 ──
// view（`{proj}` またはproj関数そのもの）を渡すと pts2d も同時に投影する。
// エディタは半解像度 projR、3次元図は proj を渡す（投影規約の差は view が吸収）。
// cableList: 省略時は panel.cables。エディタは panel とは別の cables プロップを持つため明示指定する。
// 戻り値: [{ cable, pts3d, pts2d }]（pts2d は view 未指定なら null）
function pdcBuildCableRoutes(panel, chambers, view, cableList) {
  const projFn = typeof view === 'function' ? view : (view && view.proj) || null;
  const out = [];
  for (const cable of (cableList || (panel && panel.cables) || [])) {
    const pts3d = pdcCableRoute3D(panel, cable, chambers);
    if (!pts3d) continue;
    out.push({ cable, pts3d, pts2d: projFn ? pts3d.map(p => projFn(p.wx, p.wy, p.wz)) : null });
  }
  return out;
}

// ── Wireセット自動グループ化（Union-Find による連結成分）──
// 抽出元: エディタ L1259-1302（`_wsAutoGroups` 構築ブロック）
// 各ケーブルの全通過点（始点+waypoints+終点）が他ケーブルの線分に 5mm 以内なら同一Wireセット。
// 3D座標のみを見るので投影・カメラに依存しない（view非依存）。
// 戻り値: Map<rootCableId, routes[]>
function pdcGroupCablesByWireSet(routes) {
  const groups = new Map();
  const entries = (routes || []).filter(e => e && e.pts3d && e.pts3d.length >= 2);
  if (entries.length === 0) return groups;
  const ufP = {};
  entries.forEach(e => { ufP[e.cable.id] = e.cable.id; });
  const ufFind = id => { while (ufP[id] !== id) { ufP[id] = ufP[ufP[id]]; id = ufP[id]; } return id; };
  for (let i = 0; i < entries.length; i++) {
    for (let j = i + 1; j < entries.length; j++) {
      const pA = entries[i].pts3d, pB = entries[j].pts3d;
      if (_pdcPointHitsSegments(pA, pB) || _pdcPointHitsSegments(pB, pA))
        ufP[ufFind(entries[i].cable.id)] = ufFind(entries[j].cable.id);
    }
  }
  for (const e of entries) {
    const root = ufFind(e.cable.id);
    if (!groups.has(root)) groups.set(root, []);
    groups.get(root).push(e);
  }
  return groups;
}

// ── グループ内のケーブルを端点連結して「チェーン」にする ──
// 抽出元: エディタ L1651-1672 `_buildChains`
// 端点が 5mm 以内なら順序調整・向き反転しながら1本の連続経路に繋ぐ。
// 戻り値: chains[] （chain = [{pts2d, pts3d}, ...] の連続部品列）
function pdcBuildCableChains(members) {
  const unused = (members || [])
    .filter(m => m && m.pts2d && m.pts2d.length >= 2 && m.pts3d && m.pts3d.length >= 2)
    .map(m => ({ pts2d: m.pts2d, pts3d: m.pts3d }));
  const chains = [];
  while (unused.length > 0) {
    const chain = [unused.shift()]; let changed = true;
    while (changed) {
      changed = false;
      const cs = chain[0].pts3d[0], ce = chain[chain.length - 1].pts3d[chain[chain.length - 1].pts3d.length - 1];
      for (let i = 0; i < unused.length; i++) {
        const p = unused[i], ps = p.pts3d[0], pe = p.pts3d[p.pts3d.length - 1];
        if      (_pdcEndDist2(ce, ps) < PDC_CABLE_JOIN_EPS2) chain.push(p);
        else if (_pdcEndDist2(ce, pe) < PDC_CABLE_JOIN_EPS2) chain.push(_pdcRevPart(p));
        else if (_pdcEndDist2(pe, cs) < PDC_CABLE_JOIN_EPS2) chain.unshift(p);
        else if (_pdcEndDist2(ps, cs) < PDC_CABLE_JOIN_EPS2) chain.unshift(_pdcRevPart(p));
        else continue;
        unused.splice(i, 1); changed = true; break;
      }
    }
    chains.push(chain);
  }
  return chains;
}

// ── チェーン群を「1回の beginPath → 全チェーンぶんの moveTo/lineTo → 1回の stroke」で描く ──
// 抽出元: エディタ L1673-1681 `_strokeChains`
// 継ぎ目で lineJoin が効き、外枠が折れ点で途切れない（＝今回の不具合の直接の対策）。
// pdcStrokePolyline と同じく stroke() まで行う。色・太さ・alpha は呼び出し側で設定済み前提。
function pdcStrokeChainsPath(ctx, chains) {
  if (!chains || chains.length === 0) return;
  ctx.beginPath();
  for (const chain of chains) {
    if (!chain || chain.length === 0) continue;
    const first = chain[0].pts2d;
    ctx.moveTo(first[0].x, first[0].y);
    for (let i = 1; i < first.length; i++) ctx.lineTo(first[i].x, first[i].y);
    for (let c = 1; c < chain.length; c++) {
      const pts = chain[c].pts2d;
      for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
    }
  }
  ctx.stroke();
}

// ── チェーン群の二重ストローク描画（外枠→中心線）: pdcPaintCablePolyline の複数チェーン版 ──
// 外枠を全チェーンまとめて1パスで描いてから中心線を描く。
// これによりチェーン内の隣接セグメント境界で外枠が中心線に上書きされない。
// opts は pdcPaintCablePolyline と同一: { widthScale, alpha, outerAlpha, innerAlpha }
function pdcPaintCableChains(ctx, chains, style, opts) {
  if (!chains || chains.length === 0) return;
  const o = opts || {};
  const ws = o.widthScale != null ? o.widthScale : 1;
  const aOut = o.outerAlpha != null ? o.outerAlpha : (o.alpha != null ? o.alpha : PDC_CABLE_STROKE_ALPHA);
  const aIn  = o.innerAlpha != null ? o.innerAlpha : (o.alpha != null ? o.alpha : PDC_CABLE_STROKE_ALPHA);
  ctx.save();
  ctx.lineJoin = 'round'; ctx.lineCap = 'round'; ctx.setLineDash([]);
  ctx.globalAlpha = aOut;
  ctx.strokeStyle = style.color; ctx.lineWidth = style.outerWidth * ws;
  pdcStrokeChainsPath(ctx, chains);
  ctx.globalAlpha = aIn;
  ctx.strokeStyle = style.lineColor; ctx.lineWidth = style.innerWidth * ws;
  pdcStrokeChainsPath(ctx, chains);
  ctx.restore();
}

// ================================================================
// Phase 6: 配線の隠面処理（ピクセル単位マスク）— 唯一の正
//   抽出元: PanelCanvas3D.jsx の `_rasterTri`（三角形ラスタライザ）と
//           「ケーブル可視マスクラスタライズ」ブロック。
//   エディタも3次元図も同じ関数を呼ぶ。仕切り・アイコンBoxの深度バッファを
//   作り、配線の各セグメントを補間深度で比較して「見える/見えない」の
//   バイナリマスクを作る。マスクは destination-in で配線レイヤーに合成する。
//
//   【深度の向き】この節の内部は「nearDepth = 大きいほど手前」で統一する。
//   呼び出し側の view.nearSign（エディタ +1 / 3次元図 -1）を掛けて正規化するので、
//   両規約で同じマスクが得られる。
// ================================================================

// ── Zバッファ三角形ラスタライザ（不透明・最大深度保持）──
// d        : 書き込み先RGBAバッファ（null なら深度だけ更新しピクセルは書かない）
// zb       : Float32Array(W*H)。nearDepth 空間。呼び出し側で -1e9 fill 済みであること
//            ※ 深度テストに合格した画素で zb[idx] が更新される（＝呼び出し側のバッファを書き換える）
// occludeZb: 別の遮蔽Zバッファ（マージン付き比較）。省略可
// occludeMargin: 遮蔽テストの許容値（depth単位）。省略時は従来どおり +1
//   ※ 既存呼び出し（11引数）は occludeMargin=undefined → 1 となり挙動は不変
function pdcRasterTri(d, zb, W, H, p0, p1, p2, r, g, b, occludeZb, occludeMargin) {
  const _ocMargin = occludeMargin != null ? occludeMargin : 1;
  const minX = Math.max(0, Math.floor(Math.min(p0.x, p1.x, p2.x)));
  const maxX = Math.min(W - 1, Math.ceil(Math.max(p0.x, p1.x, p2.x)));
  const minY = Math.max(0, Math.floor(Math.min(p0.y, p1.y, p2.y)));
  const maxY = Math.min(H - 1, Math.ceil(Math.max(p0.y, p1.y, p2.y)));
  if (minX > maxX || minY > maxY) return;

  const denom = (p1.y - p2.y) * (p0.x - p2.x) + (p2.x - p1.x) * (p0.y - p2.y);
  if (Math.abs(denom) < 0.001) return;
  const inv = 1 / denom;
  const writePixels = d !== null; // d=nullのときZバッファのみ更新（ピクセル書き込みスキップ）

  for (let py = minY; py <= maxY; py++) {
    const row = py * W;
    const yd = py - p2.y;
    for (let px = minX; px <= maxX; px++) {
      const xd = px - p2.x;
      const w0 = ((p1.y - p2.y) * xd + (p2.x - p1.x) * yd) * inv;
      if (w0 < -0.001) continue;
      const w1 = ((p2.y - p0.y) * xd + (p0.x - p2.x) * yd) * inv;
      if (w1 < -0.001) continue;
      if (w0 + w1 > 1.001) continue;

      // depth大 = カメラに近い → 最大値を保持
      const depth = w0 * p0.depth + w1 * p1.depth + (1 - w0 - w1) * p2.depth;
      const idx = row + px;
      if (depth <= zb[idx]) continue;
      if (occludeZb && occludeZb[idx] > depth + _ocMargin) continue; // 遮蔽Zbuf（仕切り等）に隠される
      zb[idx] = depth;
      if (writePixels) {
        const i4 = idx << 2;
        d[i4] = r; d[i4 + 1] = g; d[i4 + 2] = b; d[i4 + 3] = 255;
      }
    }
  }
}

// ── 配線を遮蔽する要素の種別（エディタの分岐と同じ規則が唯一の正）──
// iconVisMode='full'（機器全透過）: 仕切りは透過扱い → アイコンBoxのみが配線を遮る
// それ以外（opaque / semi）        : 仕切り＋アイコンBox の両方が配線を遮る
// ※ flatアイコンはエディタでもZバッファに載らないので、どちらのモードでも遮蔽しない。
function pdcCableOccluderKinds(iconVisMode) {
  return iconVisMode === 'full'
    ? { partitions: false, iconBoxes: true }
    : { partitions: true,  iconBoxes: true };
}

// ── 遮蔽側（仕切り・アイコンBox）の深度バッファを作る ──
// polys : [{ pts:[{x,y,depth}, ...] }]（投影済み・マスク座標系。3点以上の凸多角形）
// zb    : Float32Array(W*H)。呼び出し側で -1e9 fill 済みであること
// nearSign: view.nearSign（-1 なら depth を反転して nearDepth に揃える）
function pdcRasterizeOccluderDepth(polys, zb, W, H, nearSign) {
  const ns = nearSign || 1;
  for (const poly of (polys || [])) {
    const pts = (poly && poly.pts) || poly;
    if (!pts || pts.length < 3) continue;
    const q = pts.map(p => ({ x: p.x, y: p.y, depth: (p.depth || 0) * ns }));
    for (let i = 1; i < q.length - 1; i++) {
      pdcRasterTri(null, zb, W, H, q[0], q[i], q[i + 1], 0, 0, 0);
    }
  }
  return zb;
}

// マスク幅の余白（CSS px）: 線幅ぴったりだとアンチエイリアス端が削れるため +2 する
const PDC_CABLE_MASK_MARGIN_PX = 2;
// 丸キャップ／丸ジョイント部分の深度テスト許容（この分だけ手前側に甘くする）
const PDC_CABLE_MASK_DEPTH_EPS = 0.01;

// ── 配線可視マスクの構築 ──
// entries : [{ pts2d:[{x,y,depth}], outerWidth }]（マスク座標系。1エントリ＝ケーブル1本）
// occZb   : pdcRasterizeOccluderDepth で作った遮蔽深度バッファ（nearDepth 空間）
//           ※ この関数は occZb を書き換える（配線深度が書き込まれる）。エディタの
//             既存挙動をそのまま維持するため、意図的に逐語移植している。
// mask    : Uint8ClampedArray(W*H*4)。呼び出し側で 0 クリア済みであること（白=可視）
// widthScale: 「CSS px 1本ぶん」がマスク座標系で何単位か（エディタ=半解像度係数、3次元図=dpr×縮小率）
// nearSign  : view.nearSign
function pdcBuildCableVisMask(entries, occZb, mask, W, H, widthScale, nearSign) {
  const ns = nearSign || 1;
  const ws = widthScale != null ? widthScale : 1;
  const _defW = PDC_CABLE_DEFAULT_THICKNESS + PDC_CABLE_DEFAULT_OUTLINE;
  for (const ent of (entries || [])) {
    const pts2d = ent && ent.pts2d;
    if (!pts2d || pts2d.length < 2) continue;
    const _maskW = ((ent.outerWidth != null ? ent.outerWidth : _defW) + PDC_CABLE_MASK_MARGIN_PX) * ws;
    // 各セグメントを矩形（三角形2枚）としてラスタライズ → 補間深度で遮蔽判定
    for (let i = 0; i < pts2d.length - 1; i++) {
      const p0 = pts2d[i], p1 = pts2d[i + 1];
      const dx = p1.x - p0.x, dy = p1.y - p0.y;
      const len = Math.sqrt(dx * dx + dy * dy);
      if (len < 0.5) continue;
      const nx = -dy / len * (_maskW / 2), ny = dx / len * (_maskW / 2);
      const d0 = (p0.depth || 0) * ns, d1 = (p1.depth || 0) * ns;
      const qA = { x: p0.x + nx, y: p0.y + ny, depth: d0 };
      const qB = { x: p0.x - nx, y: p0.y - ny, depth: d0 };
      const qC = { x: p1.x + nx, y: p1.y + ny, depth: d1 };
      const qD = { x: p1.x - nx, y: p1.y - ny, depth: d1 };
      pdcRasterTri(mask, occZb, W, H, qA, qB, qC, 255, 255, 255);
      pdcRasterTri(mask, occZb, W, H, qB, qD, qC, 255, 255, 255);
    }
    // lineJoin=round / lineCap=round のアーチ部分をマスク円で補完
    const _cr2 = _maskW / 2;
    for (let i = 0; i < pts2d.length; i++) {
      const pt = pts2d[i];
      const pd = (pt.depth || 0) * ns;
      const px0 = Math.max(0, Math.floor(pt.x - _cr2)), px1 = Math.min(W - 1, Math.ceil(pt.x + _cr2));
      const py0 = Math.max(0, Math.floor(pt.y - _cr2)), py1 = Math.min(H - 1, Math.ceil(pt.y + _cr2));
      for (let py = py0; py <= py1; py++) for (let px = px0; px <= px1; px++) {
        const ddx = px - pt.x, ddy = py - pt.y;
        if (ddx * ddx + ddy * ddy <= _cr2 * _cr2) {
          const idx = (py * W + px) * 4;
          if (pd >= occZb[py * W + px] - PDC_CABLE_MASK_DEPTH_EPS) {
            mask[idx] = mask[idx + 1] = mask[idx + 2] = mask[idx + 3] = 255;
          }
        }
      }
    }
  }
  return mask;
}

// ================================================================
// 仕切りエッジの隠面処理（ピクセル単位マスク）— 唯一の正
//   配線マスク（pdcBuildCableVisMask）と同じ「遮蔽深度バッファと補間深度の比較で
//   バイナリマスクを作り destination-in で適用する」方式。違いは2点:
//   ① occZb（仕切り面深度）は読み取り専用。書き込み先はエッジ専用スクラッチ zb。
//      （配線は「配線同士も遮蔽し合う」ため occZb へ書き込むが、エッジで同じことを
//       するとエディタの partOnlyZb（後段のラベル可視判定で再利用）が汚染される上、
//       先に描いたエッジが後のエッジのバイアス付きテストを狂わせる）
//   ② 厳密比較ではなく depthBias 付き比較（pdcRasterTri の occludeMargin 経由）。
//      エッジは仕切り面の輪郭そのもの＝遮蔽面と共面なので、バイアスなしでは
//      自分自身の面に隠れて全消えする。
// ================================================================

// エッジマスク帯の余白（マスク座標px）: 0.5px線そのままではラスタライザが
// ピクセル中心を拾えず全消えするため、配線マスクと同様に広げる
const PDC_PARTITION_EDGE_MASK_MARGIN_PX = 2;

// 低解像度マスクでも線が虫食いにならないための最小帯幅（マスク座標px）。
// 低解像度化してもこれ以下には細らせない。ws=1（フル解像度）時の帯幅と同値。
const PDC_EDGE_MASK_MIN_PX = 2.5;

// 深度バイアス（mm）: 「自面・T字接合（共面 ≈0mm）＋自板シルエット（板厚 数mm〜十数mm）」
// は消えず、「明確に手前にある別仕切り（区画寸法 = 通常50mm以上の差）」だけが消える値。
// 呼び出し側で × view.depthPerMm して depth 単位に変換して渡すこと。
const PDC_PARTITION_EDGE_DEPTH_BIAS_MM = 15;

// ── 仕切りエッジ可視マスクの構築 ──
// segs      : pdcCollectPartitionEdgeSegments の結果（マスク座標系）
// occZb     : 仕切り面のみの遮蔽深度バッファ（nearDepth空間・読み取り専用）
// scratchZb : Float32Array(W*H)。呼び出し側で -1e9 fill 済みであること（エッジ専用・使い捨て）
// mask      : Uint8ClampedArray(W*H*4)。呼び出し側で 0 クリア済みであること（白=可視）
// widthScale: 「CSS px 1本ぶん」がマスク座標系で何単位か（エディタ=_scaleR、3次元図=dpr×縮小率）
// nearSign  : view.nearSign（-1 なら depth を反転して nearDepth に揃える）
// depthBias : 遮蔽許容値（depth単位 = mm × view.depthPerMm）
function pdcBuildPartitionEdgeVisMask(segs, occZb, scratchZb, mask, W, H, widthScale, nearSign, depthBias) {
  const ns = nearSign || 1;
  const ws = widthScale != null ? widthScale : 1;
  // マスク帯の幅は「マスク座標系で最低 PDC_EDGE_MASK_MIN_PX」を保証する。
  // ws（=低解像度の縮小率）をそのまま掛けると、ws=0.25 のとき帯が 0.6px となり
  // ラスタライザがピクセル中心を拾えず、マスクが虫食いになる。
  // その結果フル解像度で引いた線が細切れに削られ、「ボケる・ジラジラする」ように見える。
  // 扉の線マスク(_rasterLineMask)が無条件に±1px太らせているのと同じ役割を、ここでは下限で担保する。
  const lineW = Math.max(
    (PDC_PARTITION_EDGE.lineWidth + PDC_PARTITION_EDGE_MASK_MARGIN_PX) * ws,
    PDC_EDGE_MASK_MIN_PX);
  const margin = depthBias != null ? depthBias : 1;
  for (const seg of (segs || [])) {
    const dx = seg.x1 - seg.x0, dy = seg.y1 - seg.y0;
    const len = Math.sqrt(dx * dx + dy * dy);
    if (len < 0.5) continue;
    const nx = -dy / len * (lineW / 2), ny = dx / len * (lineW / 2);
    const d0 = (seg.d0 || 0) * ns, d1 = (seg.d1 || 0) * ns;
    const qA = { x: seg.x0 + nx, y: seg.y0 + ny, depth: d0 };
    const qB = { x: seg.x0 - nx, y: seg.y0 - ny, depth: d0 };
    const qC = { x: seg.x1 + nx, y: seg.y1 + ny, depth: d1 };
    const qD = { x: seg.x1 - nx, y: seg.y1 - ny, depth: d1 };
    pdcRasterTri(mask, scratchZb, W, H, qA, qB, qC, 255, 255, 255, occZb, margin);
    pdcRasterTri(mask, scratchZb, W, H, qB, qD, qC, 255, 255, 255, occZb, margin);
  }
  return mask;
}

// ── チェーンの代表depth（Painter's ソート用の平均深度）──
// 3次元図はZバッファを持たないため、他の内部要素と同じ depth ソートに載せる必要がある。
function pdcChainDepth(chain) {
  let s = 0, n = 0;
  for (const part of (chain || [])) for (const pt of (part.pts2d || [])) { s += pt.depth || 0; n++; }
  return n > 0 ? s / n : 0;
}

// ── 開扉の開口部矩形（閉じていたときの位置）を青線で描画 ──
function pdcPaintDoorOpenings(ctx, panel, view) {
  const openDoors = (panel.doors || []).filter(d => d.isOpen);
  if (openDoors.length === 0) return;
  ctx.save();
  ctx.strokeStyle = 'rgba(100,150,255,0.95)';
  ctx.lineWidth = 2.0 * (view.lwUnit || 1);
  ctx.globalAlpha = 1;
  for (const od of openDoors) {
    const { face, uMm: ou, vMm: ov, widthMm: odw, heightMm: odh } = od;
    const corners3 = [
      pdcFaceUV(face, ou,       ov,       panel),
      pdcFaceUV(face, ou + odw, ov,       panel),
      pdcFaceUV(face, ou + odw, ov + odh, panel),
      pdcFaceUV(face, ou,       ov + odh, panel),
    ].map(([x, y, z]) => view.proj(x, y, z));
    ctx.beginPath();
    ctx.moveTo(corners3[0].x, corners3[0].y);
    for (let i = 1; i < corners3.length; i++) ctx.lineTo(corners3[i].x, corners3[i].y);
    ctx.closePath();
    ctx.stroke();
  }
  ctx.restore();
}


// ================================================================
// 正射影（平面図・立面図・側面図・矢視図）用の3D要素抽出
// ================================================================
// 配置図の2Dビューに配電盤を描くための共通コア。
// 3次元図と同じ panelToSolids / pdcDoorCorners / pdcIconHalfExtents を使うため、
// 仕切りの削り出し・扉の開閉角・アイコン寸法がすべて同じ根拠で反映される。
//
// ここでは「ビューごとの2D化」は行わず、盤ローカルmmの3D点のまま返す。
// 据付回転を掛けてから軸を落とさないと、立面図・側面図で回転が反映されないため。
// （回転→投影の順序が逆になると、回した盤の見かけ幅が変わらないという不具合になる）
//
// 戻り値: [{ kind, pts3:[[x,y,z],...], color, isOpen, name }]
//   kind 'box'       : 外形の8隅（呼び出し側で投影後シルエットを作る）
//   kind 'partition' : 仕切り面（1面ぶんの多角形）
//   kind 'door'      : 扉の4隅
//   kind 'icon'      : 機器Boxの8隅
function pdcPanelSolidElems(panel) {
  if (!panel) return [];
  const W = panel.widthMm || 0, H = panel.heightMm || 0, D = panel.depthMm || 0;
  const out = [];

  out.push({
    kind: 'box',
    pts3: [
      [0,0,0],[W,0,0],[W,D,0],[0,D,0],
      [0,0,H],[W,0,H],[W,D,H],[0,D,H],
    ],
    color: pdcPanelColor(panel),
  });

  let solids = [];
  try { solids = (typeof panelToSolids === 'function') ? (panelToSolids(panel) || []) : []; }
  catch (_) { solids = []; }
  for (const s of solids) {
    if (s._isOuter) continue;
    for (const f of (s.faces || [])) {
      if (!f.vertices || f.vertices.length < 3) continue;
      out.push({
        kind: 'partition',
        pts3: f.vertices.map(v => [v.x, v.y, v.z]),
        color: s.color || '#94A3B8',
        name: s.name,
      });
    }
  }

  const _doors = panel.doors || [];
  for (let _di = 0; _di < _doors.length; _di++) {
    const d = _doors[_di];
    let c3 = null;
    try { c3 = pdcDoorCorners(d, panel); } catch (_) { c3 = null; }
    if (!c3 || c3.length < 3) continue;
    out.push({
      kind: 'door',
      // どの扉かを識別する番号。これが無いと2Dビュー側で扉をクリックしても
      // 「どの扉を開閉するのか」を決められない（3次元図だけが操作できる状態になる）。
      doorIdx: _di,
      doorId: d.id,
      // pdcDoorCorners は [x,y,z] の配列を返す（pdcFaceUV / rotFree とも配列）。
      // ここを .x/.y/.z で読むと undefined → NaN になり、平面図の扉が NaN 座標で描かれる。
      pts3: c3.map(p => [p[0], p[1], p[2]]),
      color: PDC_DOOR_WIRE.css,
      isOpen: !!d.isOpen,
      name: d.name,
    });
  }

  // 扉に載せたアイコン(doorId あり)は座標を持たないためここでは扱わない
  for (const ic of (panel.placedIcons || [])) {
    if (ic.doorId || ic.wx == null) continue;
    const e = pdcIconHalfExtents(ic.cellBox, ic.face);
    const hx = e.hx, hy = e.hy, hz = e.hz;
    const rgb = pdcIconBaseRGB(ic.color);
    out.push({
      kind: 'icon',
      pts3: [
        [ic.wx-hx, ic.wy-hy, ic.wz-hz], [ic.wx+hx, ic.wy-hy, ic.wz-hz],
        [ic.wx+hx, ic.wy+hy, ic.wz-hz], [ic.wx-hx, ic.wy+hy, ic.wz-hz],
        [ic.wx-hx, ic.wy-hy, ic.wz+hz], [ic.wx+hx, ic.wy-hy, ic.wz+hz],
        [ic.wx+hx, ic.wy+hy, ic.wz+hz], [ic.wx-hx, ic.wy+hy, ic.wz+hz],
      ],
      color: `rgb(${rgb[0]},${rgb[1]},${rgb[2]})`,
      name: ic.name || '',
    });
  }

  return out;
}

// 2D点群の凸包（投影後のシルエットを得る。Andrew's monotone chain）
function pdcConvexHull2D(pts) {
  const p = pts.filter(q => isFinite(q[0]) && isFinite(q[1]))
    .slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (p.length < 3) return p;
  const cross = (o, a, b) => (a[0]-o[0])*(b[1]-o[1]) - (a[1]-o[1])*(b[0]-o[0]);
  const lo = [];
  for (const q of p) { while (lo.length >= 2 && cross(lo[lo.length-2], lo[lo.length-1], q) <= 0) lo.pop(); lo.push(q); }
  const up = [];
  for (let i = p.length - 1; i >= 0; i--) { const q = p[i]; while (up.length >= 2 && cross(up[up.length-2], up[up.length-1], q) <= 0) up.pop(); up.push(q); }
  lo.pop(); up.pop();
  return lo.concat(up);
}
