// ══════════════════════════════════════════════════════════════════════════
// fusionToolbar.jsx — 3次元図のツールバー（Fusion 360 と同じ並び）・段U-1・2026-12-02
// ══════════════════════════════════════════════════════════════════════════
// 【なぜ作ったか・2026-12-01 ユーザー裁定】
//   「3次元図＝Fusion 360 相当」「いまのツールバーはボタンの配置が乱雑で分かりにくい。
//     Fusion 360 の配置をまねろ」「過去の裁定とぶつかるときは Fusion 360 の UI を優先」。
//   並びの案と上書きされる裁定は docs/UI_FUSION_SPEC.md。
//
// 【2026-12-02 ユーザー回答】
//   ① まずは3次元図にだけ出す（平面図は後で足すかもしれない）
//   ② まだ無い機能はボタンだけ作り、押しても何も起きないようにする
//   ③ 建物エディタは触らない
//   ④ 右クリック・タイムラインは後回し
//
// 【台帳1つから作る（段U-1）】タブ・パネル・▾ の中・ボタン・ショートカットキーは
//   すべて下の FUSION_COMMANDS の行から作る（WIN_DEFS・SETTING_DEFS と同じ作法）。
//   ボタンごとに if を書かない。押せるか・押せない理由は行の 使えるか 1つから出し、
//   見た目（薄くする）・説明（理由）・キー（効かない）が同じそれを読む。
//   名前は語彙表 BC_WORDS.コマンド（src/buildingDrawCore.js）から引く（台帳に名前を書かない）。
//
// 【段】段 を持つ行は「まだ無い機能」。ボタンはあるが押しても何も起きない（ユーザー回答②）。
//   説明にいつ入るかを出す。'後回し' は取捨表で後回しにした機能。
//
// 【いまの機能をそのまま割り当てる】押したときの動きは App が渡す c（いまの状態と、
//   いまの古いボタンと同じ関数）だけを呼ぶ。新しい作図の仕組みはここに作らない。
//   古いツールバーの行（🏗 で出る行）は段U-5で外すまで残る（いまの検査がそれを押している）。
//
// 【アイコン】配置・流れ・言葉は Fusion 360 に合わせるが、Autodesk の絵は写さず独自に描いた。
//
// 【検査】checks/fusion_toolbar_live.cjs
// ══════════════════════════════════════════════════════════════════════════

// 24×24 の線画。fill なし・currentColor（押せないときは親の不透明度で薄くする）
const FUSION_ICON = {
  sketch: '<path d="M3 20h10"/><path d="M15 3l5 5-9 9H6v-5z"/>',
  extrude: '<path d="M3 17l7 3 11-4-7-3z"/><path d="M12 13V3M9 6l3-3 3 3"/>',
  revolve: '<ellipse cx="12" cy="17" rx="8" ry="3"/><path d="M12 3v14" stroke-dasharray="2 2"/><path d="M6 9a6 2.4 0 0 0 12 0"/><path d="M16 7.5l2 1.5-2.2 1"/>',
  sweep: '<path d="M5 19C5 11 12 12 13 8s6-4 7-4"/><rect x="2" y="17" width="6" height="5"/>',
  coil: '<path d="M6 20c3 1.4 9 1.4 12 0M6 20c0-1.6 12-1.6 12-3s-12-1.4-12-3 12-1.4 12-3-12-1.4-12-3 12-1.4 12-3"/>',
  box: '<path d="M12 3l8 4v10l-8 4-8-4V7z"/><path d="M4 7l8 4 8-4M12 11v10"/>',
  cyl: '<ellipse cx="12" cy="6" rx="7" ry="3"/><path d="M5 6v12c0 1.7 3 3 7 3s7-1.3 7-3V6"/>',
  sph: '<circle cx="12" cy="12" r="8"/><ellipse cx="12" cy="12" rx="8" ry="3"/>',
  pattern: '<rect x="3" y="9" width="5" height="5"/><rect x="10" y="9" width="5" height="5"/><rect x="17" y="9" width="4" height="5"/>',
  mirror: '<path d="M12 3v18" stroke-dasharray="2 2"/><path d="M10 7L3 18h7zM14 7l7 11h-7z"/>',
  loft: '<ellipse cx="12" cy="18" rx="8" ry="3"/><rect x="8" y="3" width="8" height="4"/><path d="M4 18L8 5M20 18L16 5"/>',
  component: '<path d="M12 3l8 4v10l-8 4-8-4V7z"/><path d="M15 12h5M17.5 9.5v5"/>',
  presspull: '<path d="M4 12l8 4 8-4-8-4z"/><path d="M12 8V2M10 4l2-2 2 2"/><path d="M12 16v6M10 20l2 2 2-2"/>',
  movef: '<path d="M5 15l7 4 7-4-7-4z"/><path d="M12 3v6M9 6h6"/>',
  combine: '<rect x="3" y="8" width="11" height="11"/><rect x="10" y="4" width="11" height="11"/>',
  move: '<path d="M12 3v18M3 12h18"/><path d="M9 6l3-3 3 3M9 18l3 3 3-3M6 9l-3 3 3 3M18 9l3 3-3 3"/>',
  shell: '<rect x="3" y="5" width="18" height="15"/><path d="M7 20V9h10v11"/>',
  fillet: '<path d="M4 20V10a6 6 0 0 1 6-6h10"/><path d="M4 4h4M4 4v4" stroke-dasharray="1.5 1.5"/>',
  chamfer: '<path d="M4 20V9l5-5h11"/><path d="M4 4h5M4 4v5" stroke-dasharray="1.5 1.5"/>',
  split: '<rect x="3" y="5" width="18" height="14"/><path d="M12 2v20" stroke-dasharray="2 2"/>',
  del: '<path d="M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13"/>',
  offplane: '<path d="M3 19l6-4h12l-6 4z"/><path d="M3 11l6-4h12l-6 4z"/><path d="M12 11v4" stroke-dasharray="1.5 1.5"/>',
  angplane: '<path d="M3 19l6-4h12l-6 4z"/><path d="M9 15L13 4l8 0-4 11"/>',
  measure: '<rect x="2" y="9" width="20" height="7" rx="1"/><path d="M6 9v3M10 9v4M14 9v3M18 9v4"/>',
  interf: '<rect x="3" y="8" width="11" height="11"/><rect x="10" y="4" width="11" height="11"/><rect x="10" y="8" width="4" height="7" fill="currentColor" stroke="none"/>',
  importdwg: '<path d="M6 3h8l4 4v14H6z"/><path d="M12 10v7M9 14l3 3 3-3"/>',
  line: '<path d="M4 20L20 4"/><circle cx="4" cy="20" r="1.6"/><circle cx="20" cy="4" r="1.6"/>',
  rect: '<rect x="4" y="6" width="16" height="12"/>',
  rect3: '<path d="M3 14l11-8 5 7-11 8z"/><circle cx="3" cy="14" r="1.4"/><circle cx="14" cy="6" r="1.4"/>',
  rectc: '<rect x="4" y="6" width="16" height="12"/><circle cx="12" cy="12" r="1.4" fill="currentColor"/>',
  ellipse: '<ellipse cx="12" cy="12" rx="9" ry="5.5"/>',
  slot: '<path d="M7 7h10a5 5 0 0 1 0 10H7A5 5 0 0 1 7 7z"/>',
  point: '<path d="M12 7v10M7 12h10"/><circle cx="12" cy="12" r="1.6" fill="currentColor"/>',
  text: '<path d="M5 6h14M12 6v13"/>',
  dim: '<path d="M4 6v12M20 6v12M4 12h16"/><path d="M7 10l-3 2 3 2M17 10l3 2-3 2"/>',
  circle: '<circle cx="12" cy="12" r="8"/><path d="M12 12h8"/>',
  poly: '<path d="M12 3l9 7-3.5 10h-11L3 10z"/>',
  sketchedit: '<rect x="3" y="9" width="12" height="12"/><path d="M11 17h3l7-7-3-3-7 7z"/>',
  arc3: '<path d="M4 18a10 10 0 0 1 16 0"/><circle cx="4" cy="18" r="1.4"/><circle cx="12" cy="9" r="1.4"/><circle cx="20" cy="18" r="1.4"/>',
  arct: '<path d="M3 18h7a7 7 0 0 0 7-7V5"/>',
  spline: '<path d="M3 17c4-10 7 4 10-4s5-6 8-6"/><circle cx="3" cy="17" r="1.4"/><circle cx="21" cy="7" r="1.4"/>',
  profile: '<path d="M5 4h14M5 20h14M12 4v16"/>',
  offset: '<path d="M5 20V9a4 4 0 0 1 4-4h10"/><path d="M9 20v-8a2 2 0 0 1 2-2h8" stroke-dasharray="2 2"/>',
  trim: '<circle cx="6" cy="7" r="3"/><circle cx="6" cy="17" r="3"/><path d="M8.5 8.5L20 18M8.5 15.5L20 6"/>',
  extend: '<path d="M3 12h11"/><path d="M14 12h7" stroke-dasharray="2 2"/><path d="M18 9l3 3-3 3"/>',
  coincident: '<path d="M4 20L12 12M12 12L20 6"/><circle cx="12" cy="12" r="2.2" fill="currentColor"/>',
  hv: '<path d="M4 18h16M6 4v14"/>',
  parallel: '<path d="M4 18L14 4M10 20L20 6"/>',
  perpendicular: '<path d="M4 20h16M12 20V4"/><path d="M12 16h4v4"/>',
  fix: '<path d="M7 10V7a5 5 0 0 1 10 0v3"/><rect x="5" y="10" width="14" height="10" rx="1"/>',
  check: '<path d="M5 12l5 5 9-10"/>',
};
function FusionIcon({ name, size }) {
  const s = size || 22;
  return (<svg viewBox="0 0 24 24" width={s} height={s} fill="none" stroke="currentColor" strokeWidth="1.6"
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"
    dangerouslySetInnerHTML={{ __html: FUSION_ICON[name] || '' }} />);
}

// タブとパネルの並び（Fusion 360 と同じ順）。スケッチのタブはスケッチ中だけ出る（文脈のタブ）
const FUSION_TABS = [
  { id: 'solid', パネル: ['作成', '修正', '構築', '検査', '挿入'] },
  { id: 'sketch', 文脈: true, パネル: ['作成', '修正', '拘束', '検査'] },
];

// ── 押せるかの共通の述語（行ごとに書かない）──
const _可 = { 可: true, 理由: '' };
const _作図の入口 = (c) => c.作図中 ? _可
  : { 可: false, 理由: '先に「スケッチを作成」を押して輪郭を描いてください' };
const _面を描いている = (c) => {
  if (!c.作図中) return { 可: false, 理由: '「スケッチを作成」を押すと使えます' };
  // 【段1-d】線を何本も引ける作りでは、閉じた後も描く道具を使える（Fusion と同じ）
  if (c.描き方 === 'sweep' && c.面ができた && !c.複数の線) return { 可: false, 理由: '輪郭は閉じています。描き直すときは「スケッチを作成」' };
  return _可;
};
// 立体を作る操作（押し出し・回転・スイープ・らせん）。いまの〔③操作〕のボタンと同じ判定
const _操作 = (k) => (c) => {
  // 差1（2026-12-13）：スケッチの外（A）でも押せる。見えているスケッチの面を使う（1つなら自動・ほかは面を待つ）
  if (!c.作図中 && c.Aで操作が押せるか) { const r = c.Aで操作が押せるか(k); if (r) return r; }
  const 入 = _作図の入口(c); if (!入.可) return 入;
  if (c.描き方 !== 'sweep') return { 可: false, 理由: '輪郭を描く（線）のときに使えます。スケッチのタブの「線」を押してください' };
  return c.操作を選べるか(k);
};

//   押す：面を待つときは案内の文が返るので、ツールバーの案内の1行に出す（差1）
const _操作を押す = (c, k) => { const t = c.操作を選ぶ(k); if (typeof t === 'string' && c.案内) c.案内(t); };
// 箱・円柱・球・結合（差12）。設定窓が出て図で決める。旗で従来（立体エディタの窓）に戻せる
const _原形の可否 = () => _可;
const _原形を押す = (c, 種) => {
  if (!c._原形を窓で作るか || !c._原形を窓で作るか() || !c.原形を始める) { c.窓を開く('bodyEditor'); return; }
  if (!c.原形を始める(種) && c.案内) c.案内('コマンドの最中です。設定窓を閉じて（OK かキャンセル・Esc）から押してください');
};

// ════ 台帳（コマンド1行＝ボタン1つ）════
//   id     … 語彙表 BC_WORDS.コマンド の鍵と同じ。画面の data-fusion-cmd
//   タブ／パネル … どこに出るか。表＝ツールバーに出す（false なら ▾ の中だけ）
//   区切り … ▾ の中でこの行の前に線を引く
//   絵／キー … アイコン名／ショートカットキー（3次元図の上にマウスがあるときだけ効く）
//   段     … まだ無い機能（押しても何も起きない）。いつ入るかを説明に出す
//   使えるか(c) → {可, 理由}／押す(c)／選ばれている(c)
//   説明   … ボタンにカーソルを当てたときに出す1〜2行
// 【道具なし（D）では描く道具を押された見た目にしない・2026-12-13 差2】Fusion はスケッチ中に道具を抜けると（Esc・平面を選んだ直後）
//   どの道具も押されていない。旧は〔線分〕が押されたままに見えた（中身は面を選ぶ状態）。トリム・延長と同じ判定（面を選んでいる＝道具なし）。
//   旗 window.__PLANE_PICK_NO_TOOL = false で従来（押された見た目のまま）
const _道具なし = (c) => !!c.面を選んでいる && !(typeof window !== 'undefined' && window.__PLANE_PICK_NO_TOOL === false);
const FUSION_COMMANDS = [
  // ── ソリッド／作成 ──
  { id: 'sketch.create', タブ: 'solid', パネル: '作成', 表: true, 絵: 'sketch',
    説明: '平面を選んで、その上に輪郭を描きます。描き終えたら押し出し・回転などで立体にします',
    // 【終えた後は光らせない・2026-12-12】〔スケッチを終了〕の後も光っていて、スケッチの中に居るように見えた（押すと描き直しになる）。
    //   旗 window.__SKETCH_FINISHED_REACH = false で従来（作図中なら光る）
    使えるか: () => _可, 押す: (c) => c.スケッチを始める(),
    選ばれている: (c) => !!c.作図中 && !(c.スケッチを終えた && !(typeof window !== 'undefined' && window.__SKETCH_FINISHED_REACH === false)) },
  // 【スケッチを編集・2026-12-11 ユーザー指示「スケッチを編集ボタンは必要」】終えたスケッチ・スケッチから作った建屋のスケッチへ戻って線を直す。
  //   直したら〔スケッチを終了〕でその建屋に反映（前と同じ作り方の設定窓が前の値で開き、OK で確定）。ブラウザのスケッチの ✎ も同じ
  // 【ツールバーには出さない・2026-12-13 ユーザー裁定「差はすべてfusion360と同じにする」差16】Fusion のツールバーに〔スケッチを編集〕は無い
  //   （ブラウザ・図のスケッチの右クリック、ブラウザの名前のダブルクリック、タイムラインから入る）。行は残し、出すかだけ旗で決める。
  //   旗 window.__TOOLBAR_SKETCH_EDIT = true で従来（ツールバーに出す・2026-12-11 のご指示で置いた形）
  { id: 'sketch.edit', タブ: 'solid', パネル: '作成', 表: true, 絵: 'sketchedit',
    出すか: () => typeof window !== 'undefined' && window.__TOOLBAR_SKETCH_EDIT === true,
    説明: 'スケッチを編集します（〔スケッチを終了〕した後のスケッチ・スケッチから作った建屋を選んでから）。線を直したら〔スケッチを終了〕で建屋に反映します',
    使えるか: (c) => (c.スケッチを編集できるか ? c.スケッチを編集できるか() : { 可: false, 理由: '' }),
    押す: (c) => { if (c.スケッチを編集) c.スケッチを編集(); } },
  { id: 'solid.extrude', タブ: 'solid', パネル: '作成', 表: true, 絵: 'extrude', キー: 'E',
    説明: '閉じた輪郭を面に垂直に伸ばして立体にします（いまの〔⬆ 引き抜く〕と同じ）',
    使えるか: _操作('twist'), 押す: (c) => _操作を押す(c, 'twist'), 選ばれている: (c) => (c.作図中 && c.操作 === 'twist') || c.しまった面待ち === 'twist' },
  { id: 'solid.revolve', タブ: 'solid', パネル: '作成', 表: true, 絵: 'revolve',
    説明: '輪郭を軸のまわりに回して立体にします（いまの〔⟳ 回す〕と同じ）',
    使えるか: _操作('revolve'), 押す: (c) => _操作を押す(c, 'revolve'), 選ばれている: (c) => (c.作図中 && c.操作 === 'revolve') || c.しまった面待ち === 'revolve' },
  { id: 'solid.sweep', タブ: 'solid', パネル: '作成', 表: true, 絵: 'sweep',
    説明: '輪郭を道筋に沿わせます。配管・ダクト・ラック・梁（いまの〔⌁ 沿わせる〕と同じ）',
    使えるか: _操作('path'), 押す: (c) => _操作を押す(c, 'path'), 選ばれている: (c) => (c.作図中 && c.操作 === 'path') || c.しまった面待ち === 'path' },
  { id: 'solid.coil', タブ: 'solid', パネル: '作成', 表: true, 絵: 'coil',
    説明: '輪郭を軸のまわりに回しながら上げます（いまの〔🌀 らせん〕と同じ）',
    使えるか: _操作('helix'), 押す: (c) => _操作を押す(c, 'helix'), 選ばれている: (c) => (c.作図中 && c.操作 === 'helix') || c.しまった面待ち === 'helix' },
  // 【箱・円柱・球・結合は設定窓が出て図で決める・2026-12-13 ユーザー裁定「差はすべてfusion360と同じにする」差12】
  //   旧は立体エディタの窓を開いた。旗 window.__PRIMITIVE_DIALOG = false で従来（c._原形を窓で作るか が偽）
  { id: 'solid.box', タブ: 'solid', パネル: '作成', 区切り: true, 絵: 'box',
    説明: '箱を作ります。平面か面をクリック → 角を2つクリック → マウスで高さ → クリック。設定窓で長さ・幅・高さと操作（新規ボディ・結合・切り取り・交差）を直して OK',
    使えるか: _原形の可否, 押す: (c) => _原形を押す(c, 'box'), 選ばれている: (c) => !!(c.原形の作成 && c.原形の作成.種 === 'box') },
  { id: 'solid.cylinder', タブ: 'solid', パネル: '作成', 絵: 'cyl',
    説明: '円柱を作ります。平面か面をクリック → 中心 → 半径をクリック → マウスで高さ → クリック。設定窓で直径・高さと操作を直して OK',
    使えるか: _原形の可否, 押す: (c) => _原形を押す(c, 'cylinder'), 選ばれている: (c) => !!(c.原形の作成 && c.原形の作成.種 === 'cylinder') },
  { id: 'solid.sphere', タブ: 'solid', パネル: '作成', 絵: 'sph',
    説明: '球を作ります。平面か面をクリック → 中心 → 半径をクリック。設定窓で直径と操作を直して OK',
    使えるか: _原形の可否, 押す: (c) => _原形を押す(c, 'sphere'), 選ばれている: (c) => !!(c.原形の作成 && c.原形の作成.種 === 'sphere') },
  { id: 'solid.pattern', タブ: 'solid', パネル: '作成', 区切り: true, 絵: 'pattern', 段: '未定',
    説明: '形を一定の間隔で並べます。柱の列・階段' },
  { id: 'solid.mirror', タブ: 'solid', パネル: '作成', 絵: 'mirror', 段: '段3',
    説明: '面を境に左右対称に写します' },
  { id: 'solid.loft', タブ: 'solid', パネル: '作成', 区切り: true, 絵: 'loft', 段: '後回し',
    説明: '形の違う2つの輪郭をなめらかにつなぎます' },
  { id: 'solid.component', タブ: 'solid', パネル: '作成', 絵: 'component', 段: '後回し',
    説明: '部品のまとまり（コンポーネント）を作ります' },
  // ── ソリッド／修正 ──
  { id: 'mod.presspull', タブ: 'solid', パネル: '修正', 表: true, 絵: 'presspull', キー: 'Q',
    説明: '面を押したり引いたりして厚みを変えます（選んだ面の矢印と設定窓が出ます。何も選んでいなければ面をクリック）',
    // 【2026-12-13 差4】面のクリックは選ぶだけ。押したら選んだ面の矢印と設定窓（無ければ面を待つ）。Fusion と同じ
    使えるか: () => _可, 押す: (c) => { const t = c.プレスプルを押す ? c.プレスプルを押す() : '形の面をクリックすると矢印と設定窓が出ます。矢印を引くか距離を打ち、OK で確定します'; if (t) c.案内(t); },
    選ばれている: (c) => !!c.プレスプル待ち },
  // 【移動/コピー（M）・2026-12-15 差29 段2】選んでいた建屋・ボディ（無ければ図でクリックして足す）を矢印と設定窓で動かす・写す。
  //   旗 window.__MOVE_COPY = false で出さない（従来＝無い）
  { id: 'mod.move', タブ: 'solid', パネル: '修正', 表: true, 絵: 'move', キー: 'M',
    出すか: () => !(typeof window !== 'undefined' && window.__MOVE_COPY === false),
    説明: '選んだ建屋・ボディを動かす・回す・写します。矢印を引くか、距離と角度を打ち、OK で確定します（〔コピーを作成〕で元を残して写す）',
    使えるか: (c) => (c.移動を始められるか ? c.移動を始められるか() : { 可: false, 理由: '' }),
    押す: (c) => { const t = c.移動を始める ? c.移動を始める() : null; if (t) c.案内(t); },
    選ばれている: (c) => !!c.移動の作成 },
  // 【表示/非表示（V）・2026-12-15 差29 段1】Fusion のツールバーには無く、キー（V）・右クリック・ブラウザの目から使う。
  //   キーをこの台帳1つで読むため行を置き、ツールバー・▾ には出さない（出すか＝false）。コマンドではないので、
  //   平面選び（B）の間に押しても B をやめない（コマンドでない＝true）。何も選んでいなければ何もしない
  { id: 'sel.visibility', タブ: 'solid', パネル: '修正', 絵: 'eye', キー: 'V', 出すか: () => false, コマンドでない: true,
    説明: '選んだ物の表示を切り替えます（ブラウザの目と同じ。隠した物は選びから外れます）',
    使えるか: (c) => (c.選んだ物の表示を切り替えられるか ? c.選んだ物の表示を切り替えられるか() : { 可: false, 理由: '' }),
    押す: (c) => { const t = c.選んだ物の表示を切り替える ? c.選んだ物の表示を切り替える() : null; if (t) c.案内(t); } },
  { id: 'mod.combine', タブ: 'solid', パネル: '修正', 表: true, 絵: 'combine',
    説明: '立体どうしを足す・くり抜く・重なりだけ残す。相手（ターゲット）の立体 → 道具の立体を図でクリックし、操作を選んで OK',
    使えるか: _原形の可否, 押す: (c) => _原形を押す(c, 'combine'), 選ばれている: (c) => !!(c.原形の作成 && c.原形の作成.種 === 'combine') },
  { id: 'mod.shell', タブ: 'solid', パネル: '修正', 表: true, 絵: 'shell', 段: '段3',
    説明: '中を空にして壁の厚みを持たせます' },
  { id: 'mod.moveface', タブ: 'solid', パネル: '修正', 区切り: true, 絵: 'movef',
    説明: '壁を1枚だけずらします（いまは建物エディタの窓を開きます。「細かい数値」で面を動かせます）',
    使えるか: () => _可, 押す: (c) => c.窓を開く('buildingEditor') },
  { id: 'mod.fillet', タブ: 'solid', パネル: '修正', 絵: 'fillet', 段: '後回し',
    説明: '角を丸めます' },
  { id: 'mod.chamfer', タブ: 'solid', パネル: '修正', 絵: 'chamfer', 段: '後回し',
    説明: '角を斜めに落とします' },
  { id: 'mod.split', タブ: 'solid', パネル: '修正', 絵: 'split', 段: '後回し',
    説明: '形を面で2つに分けます' },
  { id: 'mod.delete', タブ: 'solid', パネル: '修正', 区切り: true, 絵: 'del',
    説明: '選んでいる建屋を消します（Ctrl+Z で戻せます）',
    使えるか: (c) => c.選んだ建屋 ? _可 : { 可: false, 理由: '消す建屋を図でクリックして選んでください' },
    押す: (c) => c.建屋を消す() },
  // ── ソリッド／構築 ──
  { id: 'plane.offset', タブ: 'solid', パネル: '構築', 表: true, 絵: 'offplane',
    説明: '平面や面から決めた距離だけ離れた作業平面を作ります。2階の床の高さで描くとき。'
      + '押すと設定窓が出るので、図で元の平面か面をクリックして距離を決めます',
    // スケッチ中に押すとスケッチを自動で終えてから始める（Fusion と同じ・2026-12-11）。押せるかは App が決める
    使えるか: (c) => (c.オフセット平面が押せるか ? c.オフセット平面が押せるか() : (c.スケッチ中 ? { 可: false, 理由: 'スケッチを終了してから使えます' } : _可)),
    押す: (c) => c.オフセット平面を始める() },
  { id: 'plane.angle', タブ: 'solid', パネル: '構築', 絵: 'angplane', 段: '後回し',
    説明: '辺を軸にして傾けた作業平面を作ります' },
  // ── ソリッド／検査 ──
  { id: 'inspect.measure', タブ: 'solid', パネル: '検査', 表: true, 絵: 'measure', キー: 'I', 段: '段4',
    説明: '2つの点・辺・面をクリックして距離・角度を出します' },
  { id: 'inspect.interference', タブ: 'solid', パネル: '検査', 表: true, 絵: 'interf', 段: '段4',
    説明: '盤が壁や柱にぶつかっていないかを調べます' },
  // ── ソリッド／挿入 ──
  { id: 'insert.drawing', タブ: 'solid', パネル: '挿入', 表: true, 絵: 'importdwg', 段: '未定',
    説明: '既存の図面（DXF・PDF）を下絵として取り込みます' },

  // ── スケッチ／作成 ──
  // 【Fusion と同じ並びと2段・2026-12-14 ユーザー回答「全部Fusionに合わせる」1.3】Fusion の〔作成 ▾〕は
  //   線分／長方形 ▸／円 ▸／円弧 ▸／ポリゴン ▸／楕円／スロット／スプライン／円錐曲線／点／文字／ミラー／円形状パターン／矩形状パターン／
  //   投影/取り込み／スケッチ寸法 の順で、長方形・円・円弧・ポリゴンは ▸ の先に種類が並ぶ（組の行＝組: [子の id]・子の行＝親: 組の id）。
  //   旧は1段で〔2点矩形〕〔中心と直径の円〕〔多角形〕…が並んでいた。配置図だけの〔多角形〕〔断面の型を挿入〕は最後に区切って置く。
  //   まだ無い種類は段を持つ（ボタンだけ・2026-12-02 の決まり）。旗 window.__FUSION_SKETCH_MENU = false で従来（1段に並べる）
  { id: 'sk.line', タブ: 'sketch', パネル: '作成', 表: true, 絵: 'line', キー: 'L',
    説明: 'クリックした点まで直線。始点をクリックすると閉じます。数字を打てば長さで置けます',
    使えるか: _面を描いている, 押す: (c) => c.道具を選ぶ('line'),
    選ばれている: (c) => c.描き方 === 'sweep' && c.断面 === 'draw' && c.道具 === 'line' && !c.多角形の道具 && !_道具なし(c) },
  // 【スケッチの輪郭を描く道具・2026-12-07】Fusion の〔2点指定の長方形〕〔中心と直径で円〕。輪郭ができたら押し出し・回転などへ。
  //   旗 window.__SKETCH_SHAPE_TOOLS = false で従来（〔▭ 矩形〕〔◯ 円〕＝描くとすぐ建屋・円柱になる古い描き方）
  { id: 'sk.rectGroup', タブ: 'sketch', パネル: '作成', 絵: 'rect', 組: ['sk.rect', 'sk.rect3', 'sk.rectC'],
    説明: '長方形の描き方を選びます（2点指定・3点指定・中心）' },
  { id: 'sk.rect', タブ: 'sketch', パネル: '作成', 表: true, 絵: 'rect', キー: 'R', 親: 'sk.rectGroup',
    説明: '対角の2点で長方形の輪郭を描きます。1点目の後に幅・高さを打って決めることもできます（Tab で欄を移り Enter）。輪郭ができたら押し出し・回転など',
    使えるか: (c) => c.形の道具あり ? ((r) => r.可 ? c.道具が使えるか('rect') : r)(_作図の入口(c)) : _作図の入口(c),
    押す: (c) => c.形の道具あり ? c.道具を選ぶ('rect') : c.描き方を選ぶ('rect'),
    選ばれている: (c) => c.形の道具あり ? (c.描き方 === 'sweep' && c.断面 === 'draw' && c.道具 === 'rect' && !_道具なし(c)) : c.描き方 === 'rect' },
  { id: 'sk.rect3', タブ: 'sketch', パネル: '作成', 絵: 'rect3', 親: 'sk.rectGroup', 段: '未定',
    説明: '1辺の両端の2点と、反対の辺までの距離で、傾いた長方形を描きます' },
  { id: 'sk.rectC', タブ: 'sketch', パネル: '作成', 絵: 'rectc', 親: 'sk.rectGroup',
    説明: '中心と、角の1点で長方形の輪郭を描きます。1点目の後に幅・高さを打って決めることもできます',
    使えるか: (c) => c.形の道具あり ? ((r) => r.可 ? c.道具が使えるか('rectC') : r)(_作図の入口(c)) : _作図の入口(c),
    押す: (c) => c.道具を選ぶ('rectC'),
    選ばれている: (c) => c.描き方 === 'sweep' && c.断面 === 'draw' && c.道具 === 'rectC' && !_道具なし(c) },
  { id: 'sk.circleGroup', タブ: 'sketch', パネル: '作成', 絵: 'circle', 組: ['sk.circle', 'sk.circle2', 'sk.circle3', 'sk.circleT2', 'sk.circleT3'],
    説明: '円の描き方を選びます' },
  { id: 'sk.circle', タブ: 'sketch', パネル: '作成', 表: true, 絵: 'circle', キー: 'C', 親: 'sk.circleGroup',
    説明: '中心と、円の上の1点で円の輪郭を描きます。1点目の後に直径を打って決めることもできます。輪郭ができたら押し出し・回転など',
    使えるか: (c) => c.形の道具あり ? ((r) => r.可 ? c.道具が使えるか('circle') : r)(_作図の入口(c)) : _作図の入口(c),
    押す: (c) => c.形の道具あり ? c.道具を選ぶ('circle') : c.描き方を選ぶ('circle'),
    選ばれている: (c) => c.形の道具あり ? (c.描き方 === 'sweep' && c.断面 === 'draw' && c.道具 === 'circle' && !_道具なし(c)) : c.描き方 === 'circle' },
  { id: 'sk.circle2', タブ: 'sketch', パネル: '作成', 絵: 'circle', 親: 'sk.circleGroup', 段: '未定', 説明: '直径の両端の2点で円を描きます' },
  { id: 'sk.circle3', タブ: 'sketch', パネル: '作成', 絵: 'circle', 親: 'sk.circleGroup', 段: '未定', 説明: '円が通る3点で円を描きます' },
  { id: 'sk.circleT2', タブ: 'sketch', パネル: '作成', 絵: 'circle', 親: 'sk.circleGroup', 段: '未定', 説明: '2本の線に接する円を描きます' },
  { id: 'sk.circleT3', タブ: 'sketch', パネル: '作成', 絵: 'circle', 親: 'sk.circleGroup', 段: '未定', 説明: '3本の線に接する円を描きます' },
  { id: 'sk.arcGroup', タブ: 'sketch', パネル: '作成', 絵: 'arc3', 組: ['sk.arc3', 'sk.arcC', 'sk.arct'],
    説明: '円弧の描き方を選びます' },
  { id: 'sk.arc3', タブ: 'sketch', パネル: '作成', 表: true, 絵: 'arc3', 親: 'sk.arcGroup',
    説明: '1回目で終点、2回目で円弧が通る点を決めます',
    使えるか: (c) => { const r = _面を描いている(c); return r.可 ? c.道具が使えるか('arc3') : r; },
    押す: (c) => c.道具を選ぶ('arc3'),
    選ばれている: (c) => c.描き方 === 'sweep' && c.断面 === 'draw' && c.道具 === 'arc3' && !_道具なし(c) },
  { id: 'sk.arcC', タブ: 'sketch', パネル: '作成', 絵: 'arc3', 親: 'sk.arcGroup', 段: '未定', 説明: '中心・始点・終点で円弧を描きます' },
  { id: 'sk.arct', タブ: 'sketch', パネル: '作成', 表: true, 絵: 'arct', 親: 'sk.arcGroup',
    説明: '前の辺に滑らかにつながる円弧（2点目から使えます）',
    使えるか: (c) => { const r = _面を描いている(c); return r.可 ? c.道具が使えるか('tangent') : r; },
    押す: (c) => c.道具を選ぶ('tangent'),
    選ばれている: (c) => c.描き方 === 'sweep' && c.断面 === 'draw' && c.道具 === 'tangent' && !_道具なし(c) },
  { id: 'sk.polygonGroup', タブ: 'sketch', パネル: '作成', 絵: 'poly', 組: ['sk.polygonOut', 'sk.polygonIn', 'sk.polygonEdge'],
    説明: '正多角形の描き方を選びます' },
  { id: 'sk.polygonOut', タブ: 'sketch', パネル: '作成', 絵: 'poly', 親: 'sk.polygonGroup', 段: '未定', 説明: '円に外接する正多角形を描きます' },
  { id: 'sk.polygonIn', タブ: 'sketch', パネル: '作成', 絵: 'poly', 親: 'sk.polygonGroup', 段: '未定', 説明: '円に内接する正多角形を描きます' },
  { id: 'sk.polygonEdge', タブ: 'sketch', パネル: '作成', 絵: 'poly', 親: 'sk.polygonGroup', 段: '未定', 説明: '1辺の長さで正多角形を描きます' },
  { id: 'sk.ellipse', タブ: 'sketch', パネル: '作成', 絵: 'ellipse', 段: '未定', 説明: '楕円を描きます' },
  { id: 'sk.slot', タブ: 'sketch', パネル: '作成', 絵: 'slot', 段: '未定', 説明: '両端が丸い長い穴（スロット）を描きます' },
  { id: 'sk.spline', タブ: 'sketch', パネル: '作成', 絵: 'spline', 段: '後回し',
    説明: '点を通るなめらかな曲線を描きます' },
  { id: 'sk.conic', タブ: 'sketch', パネル: '作成', 絵: 'arct', 段: '未定', 説明: '円錐曲線を描きます' },
  { id: 'sk.point', タブ: 'sketch', パネル: '作成', 絵: 'point', 段: '未定', 説明: '点を置きます' },
  { id: 'sk.text', タブ: 'sketch', パネル: '作成', 絵: 'text', 段: '未定', 説明: '文字を置きます' },
  { id: 'sk.mirror', タブ: 'sketch', パネル: '作成', 区切り: true, 絵: 'mirror', 段: '後回し',
    説明: '線を境に輪郭を写します' },
  { id: 'sk.circPattern', タブ: 'sketch', パネル: '作成', 絵: 'pattern', 段: '後回し',
    説明: '輪郭を円の上に一定の角度で並べます' },
  { id: 'sk.pattern', タブ: 'sketch', パネル: '作成', 絵: 'pattern', 段: '後回し',
    説明: '輪郭を縦横に一定の間隔で並べます' },
  { id: 'sk.project', タブ: 'sketch', パネル: '作成', 区切り: true, 絵: 'profile', 段: '未定',
    説明: '形の辺や面をこのスケッチに写します' },
  { id: 'sk.dimension', タブ: 'sketch', パネル: '作成', 区切り: true, 絵: 'dim', キー: 'D', 段: '未定',
    説明: '線や点の間に寸法を付けて、長さを決めます' },
  // 【2026-12-11】スケッチの中で描く（線の道具と同じ描き方で、閉じた形を作るつもりの印を持つ）。
  //   〔スケッチを終了〕・Esc で、閉じられる形なら閉じて面にする。c.多角形をスケッチで が偽なら古い作り方（描くと建屋になる）
  //   Fusion には無い（Fusion は〔線分〕で囲む）。配置図だけの道具なので最後に区切って置く（1.3）
  { id: 'sk.poly', タブ: 'sketch', パネル: '作成', 表: true, 区切り: true, 絵: 'poly',
    説明: 'クリックで頂点を足して多角形の輪郭を描きます。始点をクリックで閉じます（〔スケッチを終了〕・Esc でも閉じます）。輪郭ができたら押し出しなど',
    使えるか: (c) => c.多角形をスケッチで ? ((r) => r.可 ? c.道具が使えるか('line') : r)(_作図の入口(c)) : _作図の入口(c),
    押す: (c) => (c.多角形を選ぶ ? c.多角形を選ぶ() : c.描き方を選ぶ('poly')),
    選ばれている: (c) => c.多角形をスケッチで ? (c.描き方 === 'sweep' && c.断面 === 'draw' && !!c.多角形の道具 && !_道具なし(c)) : c.描き方 === 'poly' },
  // 断面の型（いまの〔②輪郭〕の選択欄）。子の行は App が渡す 断面の型ら から作る（選択欄と同じ表）
  { id: 'sk.profile', タブ: 'sketch', パネル: '作成', 絵: 'profile',
    説明: '決まった形の断面（矩形・円・H形鋼・三角・半楕円・胴＋丸み）を使います。図に描くときは「図に描く」',
    使えるか: _作図の入口, 子: (c) => (c.断面の型ら || []).map(([k, 名]) => ({
      id: 'sk.profile.' + k, 名: 名, 選ばれている: c.描き方 === 'sweep' && c.断面 === k,
      押す: () => c.断面の型を選ぶ(k) })) },
  // ── スケッチ／修正 ──
  // 【段1-c・2026-12-07】閉じた輪郭を外か内へ同じ距離だけずらす（設定窓で距離を決め、点線で下見して OK で置き換える）
  { id: 'sk.offset', タブ: 'sketch', パネル: '修正', 表: true, 絵: 'offset', キー: 'O',
    説明: '輪郭を平行にずらします（プラスで外・マイナスで内）。犬走り・庇・壁の内側の線',
    使えるか: (c) => (c.輪郭オフセットが押せるか ? c.輪郭オフセットが押せるか() : { 可: false, 理由: '' }),
    押す: (c) => { if (c.輪郭オフセットを始める) c.輪郭オフセットを始める(); } },
  // 【段1-d 段階2・2026-12-09】Fusion の〔トリム〕。線の上で消える所が赤く光り、クリックで消す。Esc で抜ける
  { id: 'sk.trim', タブ: 'sketch', パネル: '修正', 表: true, 絵: 'trim', キー: 'T',
    説明: 'はみ出た線を切ります。線の上をクリックすると、交点と交点の間（交点が無ければ線ごと）を消します。Esc で抜けます',
    使えるか: (c) => { if (!c.作図中) return { 可: false, 理由: '「スケッチを作成」を押すと使えます' };
      return c.道具が使えるか('trim'); },
    押す: (c) => c.道具を選ぶ('trim'),
    選ばれている: (c) => c.描き方 === 'sweep' && c.断面 === 'draw' && c.道具 === 'trim' && !c.面を選んでいる },
  // 【段1-d 段階3・2026-12-09】Fusion の〔延長〕。開いた線の端の近くで伸びる所が緑に光り、クリックで伸ばす。Esc で抜ける
  { id: 'sk.extend', タブ: 'sketch', パネル: '修正', 表: true, 絵: 'extend',
    説明: '線を相手まで伸ばします。開いた線の端の近くをクリックすると、伸ばした先で最初に当たる線まで伸びます（円弧は同じ円の上を回る）。Esc で抜けます',
    使えるか: (c) => { if (!c.作図中) return { 可: false, 理由: '「スケッチを作成」を押すと使えます' };
      return c.道具が使えるか('extend'); },
    押す: (c) => c.道具を選ぶ('extend'),
    選ばれている: (c) => c.描き方 === 'sweep' && c.断面 === 'draw' && c.道具 === 'extend' && !c.面を選んでいる },
  // ── スケッチ／拘束（取捨表で後回し）──
  { id: 'sk.coincident', タブ: 'sketch', パネル: '拘束', 表: true, 絵: 'coincident', 段: '後回し',
    説明: '2つの点を同じ位置に留めます' },
  { id: 'sk.hv', タブ: 'sketch', パネル: '拘束', 表: true, 絵: 'hv', 段: '後回し',
    説明: '線を水平か垂直に留めます' },
  { id: 'sk.parallel', タブ: 'sketch', パネル: '拘束', 絵: 'parallel', 段: '後回し',
    説明: '2本の線を平行に留めます' },
  { id: 'sk.perpendicular', タブ: 'sketch', パネル: '拘束', 絵: 'perpendicular', 段: '後回し',
    説明: '2本の線を直角に留めます' },
  { id: 'sk.fix', タブ: 'sketch', パネル: '拘束', 絵: 'fix', 段: '後回し',
    説明: '点や線をその場に固定します' },
  // ── スケッチ／検査 ──
  { id: 'sk.measure', タブ: 'sketch', パネル: '検査', 表: true, 絵: 'measure', 段: '段4',
    説明: '2つの点・辺をクリックして距離・角度を出します' },
  // ── スケッチの終わり（ツールバーの右端・緑）──
  { id: 'sketch.finish', タブ: 'sketch', パネル: '終了', 絵: 'check',
    説明: 'スケッチを終えてソリッドのタブに戻ります。閉じた輪郭はそのまま残り、押し出し・回転などで立体にできます。'
      + '何も描いていなければ作図をやめます',
    使えるか: _作図の入口, 押す: (c) => c.スケッチを終了() },
];

// 名前は語彙表から引く（無ければ id のまま出して気づけるようにする）
const fusionCmdName = (id) => {
  const W = (typeof BC_WORDS !== 'undefined' && BC_WORDS && BC_WORDS.コマンド) || {};
  return W[id] || id;
};
const fusionTabName = (id) => {
  const W = (typeof BC_WORDS !== 'undefined' && BC_WORDS && BC_WORDS.タブ) || {};
  return W[id] || id;
};
// 行がいま押せるか（段のある行は押せない＝何も起きない。理由はいつ入るか）
// 【平面選び（状態B）の間に別のコマンドを押したら、B をやめてからそのコマンドを始める・2026-12-14】
//   ユーザー指摘「Escボタンを押さない限りスケッチを解除できないのか？」。Fusion はコマンドが同時に1つで、別のコマンドを始めると今のコマンドは終わる
//   （docs/UI_OPERATION_TREE.md 根1・決まり5）。旧は B の間、〔押し出し〕などは押せる見た目なのに何も起きず、〔箱〕〔オフセット平面〕は押せなかった。
//   判断はこの1つ（ボタンの見た目＝fusionCmdState と、押した時＝実行 が同じこれを読む）。ソリッドのタブの行だけ（〔スケッチを作成〕は今のまま＝もう一度始め直す）。
//   旗 window.__PLANE_PICK_YIELDS_TO_COMMAND = false で従来（B の間は何もしない・押せない）
const _B中は先にやめるか = (row, c) => !!(c && c.平面を選んでいる && c.平面選びをやめる && row && row.タブ === 'solid'
  && row.id !== 'sketch.create' && !row.段 && !row.コマンドでない && !(typeof window !== 'undefined' && window.__PLANE_PICK_YIELDS_TO_COMMAND === false));
// 【設定窓の途中で別のコマンドを押したら、今のコマンドを終えてから始める・2026-12-15 ユーザー裁定「fusion360と同じ方にする」差31】
//   入力がそろっていれば OK と同じに確定・そろっていなければ取りやめる（App の 今のコマンドを割り込みで終える 1つ）。
//   B（平面選び）の分も同じ口で扱う（判断はこの1つ＝ボタンの見た目 fusionCmdState と、押した時 実行 が同じこれを読む）。
//   今動いているコマンドそのもの（押された見た目の行）は除く（もう一度押しても今のまま）。旗 window.__COMMAND_PREEMPT_OK = false で従来
const _先に今のコマンドを終えるか = (row, c) => {
  if (_B中は先にやめるか(row, c)) return true;
  if (!(c && c.設定窓が開いている && c.今のコマンドを割り込みで終える && row && !row.段 && !row.コマンドでない)) return false;   // V などコマンドでない行は割り込まない（差29）
  if (typeof window !== 'undefined' && window.__COMMAND_PREEMPT_OK === false) return false;
  try { if (row.選ばれている && row.選ばれている(c)) return false; } catch (e) {}
  return true;
};
const fusionCmdState = (row, c) => {
  if (row.段) return { 可: false, 理由: row.段 === '後回し' ? '後回しにした機能です（ボタンだけあります）'
    : row.段 === '未定' ? 'まだ入っていません（ボタンだけあります）'
    : row.段 + ' で入ります（いまはボタンだけあります）', まだ: true };
  if (_先に今のコマンドを終えるか(row, c)) return { 可: true, 理由: '' };   // 押すと今のコマンドを終えてから始める（押した後に改めて押せるかを見る）
  try { const r = row.使えるか ? row.使えるか(c) : _可; return r || _可; }
  catch (e) { return { 可: false, 理由: '判定できませんでした' }; }
};
if (typeof window !== 'undefined') {
  window.__FUSION_COMMANDS = FUSION_COMMANDS;   // 検査用（製品は読まない）
}

// ▾ の中を Fusion と同じ2段（組 ▸ 種類）で出すか（1.3）。旗 window.__FUSION_SKETCH_MENU = false で従来（1段）
const _組で出すか = () => !(typeof window !== 'undefined' && window.__FUSION_SKETCH_MENU === false);

// 文字を打っている欄ではキーを横取りしない
const _打っている欄か = (t) => !!(t && (t.isContentEditable
  || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName || '')));

// ════ ツールバー本体 ════
//   c … App が渡す状態と関数（下の「台帳が読む c」）。窓の要素は c.窓の要素()。
function FusionToolbar({ c }) {
  const [tab, setTab] = React.useState('solid');
  const [menu, setMenu] = React.useState(null);      // 開いている ▾（'solid:作成' など）
  const [開いた組, set開いた組] = React.useState(null);   // ▾ の中で開いている組（'sk.rectGroup' など・1.3）
  React.useEffect(() => { set開いた組(null); }, [menu]);
  const [tip, setTip] = React.useState(null);        // {id, x, y}
  const [flash, setFlash] = React.useState(null);    // 案内の1行（押したときだけ出す）
  const rootRef = React.useRef(null);
  const tipTimer = React.useRef(null);
  const cRef = React.useRef(c); cRef.current = c;

  // スケッチ中（平面を選んだ後、輪郭を描いている間）はスケッチのタブ、輪郭を閉じたらソリッドのタブ。
  //   平面を選んでいる間はまだスケッチのタブを出さない（Fusion と同じ・段U-2）
  //   【2026-12-10】〔スケッチを終了〕を押した後（c.スケッチを終えた）はスケッチのタブを閉じる（Fusion と同じ。描いた線と面は残る）
  const スケッチのタブがある = !!(c.作図中 && !c.平面を選んでいる && !c.スケッチを終えた);
  // 【段1-d・2026-12-09 ユーザー報告「長方形書いても線を選択したら長方形が消える」】線を何本も持つ作りでは、輪郭を閉じてもスケッチは続く
  //   （Fusion と同じ。〔スケッチを終了〕か押し出しなどの操作を選ぶまでスケッチのタブ）。旧は閉じるとソリッドのタブへ移り、〔線分〕が見えず、
  //   ソリッドの先頭の鉛筆（スケッチを作成）を押して長方形が消えていた
  const スケッチ中 = !!(スケッチのタブがある && !c.操作 && !(c.描き方 === 'sweep' && c.面ができた && !c.複数の線));
  React.useEffect(() => { setTab(スケッチ中 ? 'sketch' : 'solid'); setMenu(null); }, [スケッチ中]);
  React.useEffect(() => { if (!スケッチのタブがある && tab === 'sketch') setTab('solid'); }, [スケッチのタブがある, tab]);

  // ▾ の外を押したら閉じる
  React.useEffect(() => {
    if (!menu) return;
    const f = (e) => { if (rootRef.current && !rootRef.current.contains(e.target)) setMenu(null); };
    window.addEventListener('pointerdown', f, true);
    return () => window.removeEventListener('pointerdown', f, true);
  }, [menu]);
  React.useEffect(() => { if (!flash) return; const t = setTimeout(() => setFlash(null), 4000);
    return () => clearTimeout(t); }, [flash]);
  React.useEffect(() => () => clearTimeout(tipTimer.current), []);

  const 実行 = (row) => {
    setMenu(null); setTip(null);
    // 平面選び（B）・設定窓（F）の間に別のコマンド：今のコマンドを終え、画面が落ち着いてから（cRef が新しい状態になってから）同じ行を押し直す
    if (_先に今のコマンドを終えるか(row, cRef.current)) {
      const c0 = cRef.current;
      const 終え方 = c0.今のコマンドを割り込みで終える ? c0.今のコマンドを割り込みで終える() : (c0.平面選びをやめる(), 'B');
      if (!終え方) return false;
      let n = 0;
      const 待つ = () => {
        if (!cRef.current.平面を選んでいる && !cRef.current.設定窓が開いている) { 実行(row); return; }
        if (++n < 30) requestAnimationFrame(待つ);
        else setFlash('今のコマンドを終えられませんでした。設定窓を閉じて（OK かキャンセル・Esc）から押してください');
      };
      requestAnimationFrame(待つ);
      return true;
    }
    const st = fusionCmdState(row, cRef.current);
    if (!st.可) return false;     // 段のある行・使えない行は何も起きない（ユーザー回答②）
    const 結果 = row.押す ? row.押す(Object.assign({}, cRef.current, { 案内: (t) => setFlash(t) })) : null;
    // 描いている途中のスケッチがあるときの〔スケッチを作成〕は捨てずに、スケッチのタブへ戻す（App が 'スケッチへ' を返す）
    if (結果 && 結果.スケッチへ) setTab('sketch');
    if (結果 && 結果.文) setFlash(結果.文);   // 描きかけを捨てて描き直したときの知らせ（Ctrl+Z で戻せる）など
    return true;
  };

  // ショートカットキー：3次元図の上にマウスがあるときだけ・文字を打っていないとき・修飾キーなし
  React.useEffect(() => {
    const f = (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
      if (_打っている欄か(e.target)) return;
      const win = cRef.current.窓の要素 && cRef.current.窓の要素();
      if (!win || !win.matches(':hover')) return;
      const k = String(e.key || '').toUpperCase(); if (k.length !== 1) return;
      const 見えるタブ = (cRef.current.作図中 && !cRef.current.平面を選んでいる && !cRef.current.スケッチを終えた) ? ['sketch', 'solid'] : ['solid'];
      const row = 見えるタブ.map(t => FUSION_COMMANDS.find(r => r.タブ === t && r.キー === k)).find(Boolean);
      if (!row) return;
      e.preventDefault();
      実行(row);
    };
    window.addEventListener('keydown', f);
    return () => window.removeEventListener('keydown', f);
  }, []);

  // 【札は名前だけ → 当て続けると説明・2026-12-14 ユーザー回答「全部Fusionに合わせる」1.1】Fusion はボタンに当てると名前だけの小さな札が出て、
  //   そのまま当て続けると説明つきの札に広がる。旧は最初から説明つき。旗 window.__TIP_NAME_FIRST = false で従来
  const tipを出す = (id, el) => {
    clearTimeout(tipTimer.current);
    const 名だけ = !(typeof window !== 'undefined' && window.__TIP_NAME_FIRST === false);
    tipTimer.current = setTimeout(() => {
      const r = el.getBoundingClientRect(), rr = rootRef.current ? rootRef.current.getBoundingClientRect() : { left: 0, top: 0 };
      setTip({ id, x: r.left - rr.left, y: r.bottom - rr.top + 4, 詳しく: !名だけ });
      if (名だけ) tipTimer.current = setTimeout(() => setTip(t => (t && t.id === id) ? Object.assign({}, t, { 詳しく: true }) : t), 1500);
    }, 350);
  };
  const tipを消す = () => { clearTimeout(tipTimer.current); setTip(null); };

  const 見えるタブら = FUSION_TABS.filter(t => !t.文脈 || スケッチのタブがある);
  const 今のタブ = FUSION_TABS.find(t => t.id === tab) || FUSION_TABS[0];
  const 行ら = (タブ, パネル) => FUSION_COMMANDS.filter(r => r.タブ === タブ && r.パネル === パネル && (!r.出すか || r.出すか()));

  const ボタン = (row) => {
    const st = fusionCmdState(row, c);
    const 選 = !!(row.選ばれている && st.可 && row.選ばれている(c));
    return (<button key={row.id} data-fusion-cmd={row.id} data-fusion-stage={row.段 || ''}
      data-fusion-can={st.可 ? '1' : '0'} aria-pressed={選 ? 'true' : 'false'}
      aria-label={fusionCmdName(row.id)}
      onClick={(e) => { e.stopPropagation(); 実行(row); }}
      onMouseEnter={(e) => tipを出す(row.id, e.currentTarget)} onMouseLeave={tipを消す}
      style={{ width: 34, height: 32, padding: 0, display: 'grid', placeItems: 'center',
        border: '1px solid ' + (選 ? '#2563EB' : 'transparent'), borderRadius: 4,
        background: 選 ? '#DBEAFE' : 'transparent', color: 選 ? '#1D4ED8' : '#1E293B',
        cursor: st.可 ? 'pointer' : 'default', opacity: st.可 ? 1 : 0.32 }}>
      <FusionIcon name={row.絵} /></button>);
  };

  // 【組の行（長方形 ▸ など）・1.3】カーソルを当てる（か押す）と、行の右に種類の一覧が開く（Fusion と同じ）。別の行に当てると閉じる
  const メニューの組 = (row, i, 子でか) => {
    const 子ら = (row.組 || []).map(id => FUSION_COMMANDS.find(r => r.id === id)).filter(Boolean);
    const 選 = 子ら.some(ch => { const s = fusionCmdState(ch, c); return !!(ch.選ばれている && s.可 && ch.選ばれている(c)); });
    const 開 = 開いた組 === row.id;
    return (<React.Fragment key={row.id}>
      {row.区切り && i > 0 && <div style={{ height: 1, background: '#E2E8F0', margin: '3px 0' }} />}
      <div style={{ position: 'relative' }}>
        <div role="menuitem" aria-haspopup="true" aria-expanded={開 ? 'true' : 'false'} data-fusion-cmd={row.id} data-fusion-group={row.id}
          data-fusion-can="1"
          onClick={(e) => { e.stopPropagation(); set開いた組(開 ? null : row.id); }}
          onMouseEnter={() => { tipを消す(); set開いた組(row.id); }}
          style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '4px 12px 4px 10px', fontSize: 12, cursor: 'pointer',
            color: '#1E293B', background: 開 ? '#E2E8F0' : (選 ? '#DBEAFE' : 'transparent'), whiteSpace: 'nowrap' }}>
          <span style={{ display: 'grid' }}><FusionIcon name={row.絵} size={18} /></span>
          <span style={{ flex: 1 }}>{fusionCmdName(row.id)}</span>
          <span style={{ color: '#64748B', fontSize: 11 }}>▸</span>
        </div>
        {開 && (<div role="menu" data-fusion-submenu={row.id}
          style={{ position: 'absolute', left: '100%', top: -4, zIndex: 1002, minWidth: 190, marginLeft: 1,
            background: '#FFFFFF', border: '1px solid #CBD5E1', borderRadius: 4, padding: '4px 0',
            boxShadow: '0 6px 18px rgba(15,23,42,0.18)' }}>
          {子ら.map((ch, j) => メニューの行(ch, j, true))}
        </div>)}
      </div>
    </React.Fragment>);
  };
  const メニューの行 = (row, i, 子でか) => {
    if (row.組 && _組で出すか()) return メニューの組(row, i, 子でか);
    const st = fusionCmdState(row, c);
    const 項 = (key, 名, 押す, 選, 可, 字下げ) => (
      <div key={key} role="menuitem" data-fusion-cmd={key} data-fusion-stage={row.段 || ''}
        data-fusion-can={可 ? '1' : '0'} aria-checked={選 ? 'true' : 'false'}
        onClick={(e) => { e.stopPropagation(); 押す(); }}
        onMouseEnter={(e) => { if (!子でか) set開いた組(null); tipを出す(row.id, e.currentTarget); }} onMouseLeave={tipを消す}
        style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '4px 12px 4px ' + (字下げ ? 34 : 10) + 'px',
          fontSize: 12, cursor: 可 ? 'pointer' : 'default', color: 可 ? '#1E293B' : '#94A3B8',
          background: 選 ? '#DBEAFE' : 'transparent', whiteSpace: 'nowrap' }}>
        {!字下げ && <span style={{ opacity: 可 ? 1 : 0.45, display: 'grid' }}><FusionIcon name={row.絵} size={18} /></span>}
        <span style={{ flex: 1 }}>{名}</span>
        {!字下げ && row.キー && <span style={{ color: '#64748B', fontSize: 11 }}>{row.キー}</span>}
        {!字下げ && row.段 && <span style={{ fontSize: 10, color: '#64748B', border: '1px solid #CBD5E1',
          borderRadius: 3, padding: '0 4px' }}>{row.段}</span>}
      </div>);
    const 子ら = (row.子 && st.可) ? row.子(c) : [];
    return (<React.Fragment key={row.id}>
      {row.区切り && i > 0 && !子でか && <div style={{ height: 1, background: '#E2E8F0', margin: '3px 0' }} />}
      {項(row.id, fusionCmdName(row.id), () => { if (!row.子) 実行(row); }, !!(row.選ばれている && st.可 && row.選ばれている(c)), st.可, false)}
      {子ら.map(ch => 項(ch.id, ch.名, () => { setMenu(null); setTip(null); ch.押す(); }, ch.選ばれている, true, true))}
    </React.Fragment>);
  };

  const パネル = (タブ, パネル名, idx) => {
    const 全部 = 行ら(タブ, パネル名);
    if (!全部.length) return null;
    const 鍵 = タブ + ':' + パネル名;
    const 開 = menu === 鍵;
    return (<div key={鍵} data-fusion-panel={パネル名}
      style={{ position: 'relative', display: 'flex', flexDirection: 'column', alignItems: 'center',
        padding: '0 6px', borderLeft: idx > 0 ? '1px solid #CBD5E1' : 'none' }}>
      <div style={{ display: 'flex', gap: 1 }}>{全部.filter(r => r.表).map(ボタン)}</div>
      <button data-fusion-panel-toggle={パネル名} aria-expanded={開 ? 'true' : 'false'}
        onClick={(e) => { e.stopPropagation(); setTip(null); setMenu(開 ? null : 鍵); }}
        style={{ border: 'none', background: 開 ? '#E2E8F0' : 'transparent', borderRadius: 3, cursor: 'pointer',
          fontSize: 10, fontWeight: 700, color: '#475569', padding: '0 6px', lineHeight: '15px' }}>
        {パネル名} ▾</button>
      {開 && (<div role="menu" data-fusion-menu={パネル名}
        style={{ position: 'absolute', top: '100%', left: 0, zIndex: 1000, minWidth: 200, marginTop: 2,
          background: '#FFFFFF', border: '1px solid #CBD5E1', borderRadius: 4, padding: '4px 0',
          boxShadow: '0 6px 18px rgba(15,23,42,0.18)' }}>
        {(_組で出すか() ? 全部.filter(r => !r.親) : 全部.filter(r => !r.組)).map((r, i) => メニューの行(r, i))}
      </div>)}
    </div>);
  };

  const 終了 = FUSION_COMMANDS.find(r => r.id === 'sketch.finish');
  const tip行 = tip && (FUSION_COMMANDS.find(r => r.id === tip.id));
  const tip状態 = tip行 ? fusionCmdState(tip行, c) : null;

  // 【data-bld-window="fusion"】既存の検査の「図に届く点」は [data-bld-window] を「図ではない帯」として避ける。
  //   新しいツールバーも図の上の帯なので同じ扱いにする（付けないと、点がツールバーの隙間に落ちて図に届かない）。
  //   値は "fusion"（古い行の "cab"／"plan" とは別。検査は窓で絞って古い行を引くので取り違えない）
  return (<div ref={rootRef} data-fusion-toolbar data-bld-window="fusion" data-fusion-tab-now={今のタブ.id}
    style={{ position: 'relative', flexShrink: 0, userSelect: 'none', borderBottom: '1px solid #CBD5E1',
      background: '#F8FAFC', fontFamily: "'Segoe UI', 'Noto Sans JP', sans-serif" }}>
    {/* タブ */}
    <div style={{ display: 'flex', gap: 2, background: '#E2E8F0', padding: '3px 8px 0' }}>
      {見えるタブら.map(t => {
        const on = t.id === 今のタブ.id;
        return (<button key={t.id} data-fusion-tab={t.id} aria-selected={on ? 'true' : 'false'}
          onClick={(e) => { e.stopPropagation(); setMenu(null); setTab(t.id); }}
          style={{ border: 'none', borderRadius: '4px 4px 0 0', padding: '3px 14px', cursor: 'pointer',
            fontSize: 11, fontWeight: 700, background: on ? '#F8FAFC' : 'transparent',
            color: t.文脈 ? '#15803D' : (on ? '#1D4ED8' : '#475569'),
            boxShadow: (on && t.文脈) ? 'inset 0 2px 0 #16A34A' : 'none' }}>{fusionTabName(t.id)}</button>);
      })}
    </div>
    {/* パネル */}
    <div style={{ display: 'flex', alignItems: 'stretch', padding: '3px 4px 2px', minHeight: 50 }}>
      {今のタブ.パネル.map((p, i) => パネル(今のタブ.id, p, i))}
      {/* 案内の1行（押したときの案内は4秒で消える／平面を選んでいる間はその案内・段U-2）。
          ツールバーの中に置く（下に重ねると古い行のボタンを隠す） */}
      <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'flex-end', minWidth: 0, padding: '0 8px' }}>
        {/* 【段U-5・2026-12-07】平面を選んでいる間の案内は図の左下の1行（App の 案内の1行）が出すので、ここは押したときの知らせだけ。
            左下の案内を出さない設定（c.左下に案内 が false）のときは従来どおりここに出す */}
        {(flash || (c.平面を選んでいる && !c.左下に案内)) && (<div data-fusion-flash={flash ? 'msg' : 'plane'}
          style={{ background: '#1E293B', color: '#F8FAFC', fontSize: 12, padding: '5px 10px', borderRadius: 4,
            maxWidth: 520, lineHeight: 1.4 }}>
          {flash || 'スケッチを描く平面をクリックしてください（黄色の3平面か、形の平らな面）・Esc でやめる'}</div>)}
      </div>
      {今のタブ.id === 'sketch' && 終了 && (() => {
        const st = fusionCmdState(終了, c);
        return (<button data-fusion-cmd="sketch.finish" data-fusion-can={st.可 ? '1' : '0'}
          onClick={(e) => { e.stopPropagation(); 実行(終了); }}
          onMouseEnter={(e) => tipを出す(終了.id, e.currentTarget)} onMouseLeave={tipを消す}
          style={{ alignSelf: 'center', border: '1px solid #16A34A', borderRadius: 4, padding: '6px 12px',
            background: '#16A34A', color: '#FFFFFF', fontSize: 12, fontWeight: 700, cursor: 'pointer',
            opacity: st.可 ? 1 : 0.4 }}><span aria-hidden="true">✓ </span>{fusionCmdName('sketch.finish')}</button>);
      })()}
    </div>
    {/* カーソルを当てたときの説明 */}
    {tip行 && !menu && !tip.詳しく && (<div data-fusion-tip={tip行.id} data-fusion-tip-kind="name"
      style={{ position: 'absolute', left: Math.max(0, tip.x), top: tip.y, zIndex: 1001,
        background: '#1E293B', color: '#F8FAFC', borderRadius: 10, padding: '3px 10px', whiteSpace: 'nowrap',
        boxShadow: '0 3px 10px rgba(15,23,42,0.25)', fontSize: 12, pointerEvents: 'none' }}>
      {fusionCmdName(tip行.id)}{tip行.キー ? '  ' + tip行.キー : ''}</div>)}
    {tip行 && !menu && tip.詳しく && (<div data-fusion-tip={tip行.id} data-fusion-tip-kind="detail"
      style={{ position: 'absolute', left: Math.max(0, tip.x), top: tip.y, zIndex: 1001, width: 280,
        background: '#FFFFFF', border: '1px solid #CBD5E1', borderRadius: 4, padding: '8px 10px',
        boxShadow: '0 6px 18px rgba(15,23,42,0.18)', fontSize: 12, color: '#1E293B', pointerEvents: 'none' }}>
      <div style={{ fontWeight: 700, marginBottom: 3 }}>{fusionCmdName(tip行.id)}
        {tip行.キー && <span style={{ color: '#64748B', fontWeight: 400 }}>{'  ' + tip行.キー}</span>}</div>
      <div style={{ color: '#475569', lineHeight: 1.5 }}>{tip行.説明}</div>
      {tip状態 && !tip状態.可 && <div style={{ marginTop: 4, color: tip状態.まだ ? '#64748B' : '#B45309' }}>{tip状態.理由}</div>}
    </div>)}
  </div>);
}
