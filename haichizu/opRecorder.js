// opRecorder.js — 操作の記録係（2026-12-12 ユーザー要望）
//
// 【なぜ作ったか】ユーザーの声「ここ変が伝わらないからスクショとったりそれに丸描いたりして伝えないといけなかった」
//   「話しながら『ここからここにドラッグしたけど表示おかしいよね』と伝えて、その操作をお前が認識しておき
//    何を言いたいかわかるようにしておくことですぐ修正できんのか」。
//   画面右上の〔● 記録〕を押して、いつもどおり操作しながら話すと、次のものを1つのファイルに書き出す。
//     ・画面の動画（タブの共有。マウスの矢印も写る）と、マイクの声（動画の音声として残る）
//     ・操作の時系列（押した／離した位置・ドラッグの道すじ・どの窓のどの部品か・キー・ホイール・入力欄の値）
//       配電盤エディタのような同じ場所の枠（iframe）の中の操作も、画面の座標に直して入れる
//     ・話した言葉を文字にしたもの（ブラウザの音声認識。使えないときはメモ欄に打つ）と、その時刻
//     ・始めたときの図（建物・立体・平面）とカメラと設定、終わったときの窓の位置、画面のエラー
//   書き出したファイルを Claude との会話に添付すると、Claude 側で
//     配置図/tools/oprec_read.cjs（時系列と、操作の前後のコマ画像を作る）・oprec_replay.cjs（同じ操作を再生する）で読む。
//
// 【守ること】
//   ・記録していないときは、ボタンを1つ置くだけで、何も聞かない（イベントも取らない）。製品の動きを変えない。
//   ・記録中も、製品のイベントは止めない・変えない（受け身で聞くだけ・passive・capture）。重い処理（コマの切り出し）はしない。
//   ・ファイルは利用者の PC に保存されるだけで、どこにも送らない（音声認識だけはブラウザの機能で、Edge・Chrome はその会社のサーバーで文字にする）。
//   ・会社の図面が写るので、書き出したファイルをリポジトリや公開物に入れない。
//   ・入口HTML（cesium-integrated.html・floating-three-view_3Dmap.html）から <script src> で読む独立した部品。srcFiles には入れない
//     （App の組み立て・変換済みの結果に混ぜない。公開の組み立て tools/build-site.py は <script src> から自動で拾う）。
(function () {
  'use strict';
  if (typeof window === 'undefined' || window.__opRecorder) return;

  const 版 = 1;
  const 上限_建物の文字数 = 30 * 1024 * 1024;   // 始めたときの図を入れる上限（1万棟で約9MB。これを超える図は入れずに印だけ残す）
  // 押している間の道すじは間引かずに全部取る（2026-12-12 実測：40ms ごとに間引くと、ドラッグの出だしの位置が変わり、
  //   再生したときにカメラの移動がずれた。1回のドラッグで数百件・数十KB なので全部取っても軽い）
  const 間引き_ホバーms = 250;                  // 押していない間の矢印の位置は 250ms ごと（「ここ」と指したのを残す）
  const まとめ_ホイールms = 150;
  const 声の締めを待つms = 1500;               // 終了を押したとき、話している途中の言葉が文字になるのを待つ上限
  const 声の再開の上限 = 3;                    // 音声認識が通信の不具合で切れたとき、自動で再開する回数
  const 設定のキー = ['wanol_layout_ui_v1', 'wanol_imp_colors_v1'];   // 歯車の設定・取り込みの色（App.jsx の SETTINGS_KEY・IMP_COLOR_KEY）

  let 状態 = '待機';          // 待機 → 準備中 → 記録中 → 書き出し中 → 待機
  let t0 = 0;                 // 記録を始めた時刻（performance.now）
  let 記録 = [];
  let 画面ストリーム = null, マイク = null, 録画 = null, 録画の断片 = [], 録画の始まり = null, 録画の種類 = '';
  let 音声認識 = null, 声の状態 = '', 声を止めた = false, 話し始め = null, 途中の声 = '', 声の再開 = 0;
  let 押している = false, 最後のホバー = 0, 最後のホバー位置 = null;
  let ホイール溜め = null;
  let 初期状態 = null, 開始時刻 = null;
  let consoleの包み = null, consoleの元 = null;
  let 時計 = null;
  let ボタン = null, パネル = null;
  let 最後の声 = null, 最後の書き出し = null;
  const 窓の名前 = new Map();
  const 付けた枠 = new Map();   // 枠（iframe）の window → { 要素, 文書 }

  const 今 = () => Math.round((performance.now() - t0) * 10) / 10;
  // 矢印の位置は 0.01px まで残す（2026-12-12 実測：整数に丸めると、3次元図のドラッグ移動では 1px 未満の差が約2.5倍になり、
  //   再生したときにカメラの位置がずれた。高DPIの画面では Edge も小数の位置を出す）
  const 位置 = (v) => Math.round(v * 100) / 100;
  const 修飾 = (e) => (e.ctrlKey ? 'C' : '') + (e.shiftKey ? 'S' : '') + (e.altKey ? 'A' : '') + (e.metaKey ? 'M' : '');
  // 書き出し中も受け付けるのは、終了を押した直後に届く言葉（音声認識の確定）を落とさないため
  const 足す = (o) => {
    if (状態 !== '記録中' && 状態 !== '書き出し中') return;
    const r = Object.assign({ t: 今() }, o);
    記録.push(r);
    if (r.k === '声' || r.k === 'メモ') 最後の声 = r;
  };
  const パネルの中 = (el) => !!(el && ((パネル && パネル.contains(el)) || (ボタン && ボタン.contains(el))));
  // 【画面の状態を残す・2026-12-12 ユーザー指示「ある操作をした後ある操作をしたらうまくいかない…全体として整理できるようにしろ」】
  //   3次元図が名乗る状態（docs/UI_OPERATION_TREE.md §1 の記号。App.jsx の 画面の状態）を、変わったときだけ1行（k:'状態'）書く。
  //   操作の直後は画面の処理が済んでから見る（押す・離す・キーなどの受け手より先に聞いているため）。名乗る口が無ければ何もしない
  let 最後の状態 = null, 状態の予約 = null;
  const 状態の名 = () => { try { return typeof window.__uiStateName === 'function' ? String(window.__uiStateName()) : null; } catch (_) { return null; } };
  const 状態を見る = () => { 状態の予約 = null; const s = 状態の名(); if (s && s !== 最後の状態) { 最後の状態 = s; 足す({ k: '状態', s }); } };
  const 状態を後で見る = () => { if (状態の予約) clearTimeout(状態の予約); 状態の予約 = setTimeout(状態を見る, 60); };

  // ── 枠（iframe）の中の操作 ──
  // 枠の中の要素なら、その枠の要素（親の画面にある iframe）を返す
  function 枠の要素(el) {
    const d = el && el.ownerDocument;
    const v = d && d.defaultView;
    if (!v || v === window) return null;
    const a = 付けた枠.get(v);
    return a ? a.要素 : null;
  }
  // 枠の中の座標を、親の画面の座標に直すためのずれ
  function ずれ(e) {
    const f = 枠の要素(e.target);
    if (!f) return [0, 0];
    const r = f.getBoundingClientRect();
    return [r.left + f.clientLeft, r.top + f.clientTop];
  }
  function 枠を探す() {
    for (const f of document.querySelectorAll('iframe')) {
      let w, d;
      try { w = f.contentWindow; d = w && w.document; } catch (_) { continue; }   // 別の場所の枠は読めないので聞かない
      if (!w || !d) continue;
      const 前 = 付けた枠.get(w);
      if (前 && 前.文書 === d) { 前.要素 = f; continue; }   // 枠の中が読み直されたら付け直す
      try {
        for (const [n, fn] of 聞くもの) w.addEventListener(n, fn, { capture: true, passive: true });
        w.addEventListener('error', エラー);
        w.addEventListener('unhandledrejection', エラー);
      } catch (_) { continue; }
      付けた枠.set(w, { 要素: f, 文書: d });
    }
  }
  function 枠から外す() {
    for (const [w] of 付けた枠) {
      try {
        for (const [n, fn] of 聞くもの) w.removeEventListener(n, fn, { capture: true });
        w.removeEventListener('error', エラー);
        w.removeEventListener('unhandledrejection', エラー);
      } catch (_) {}
    }
    付けた枠.clear();
  }

  // 部品の説明（どのボタン・どの窓か）。重い読み（innerText・大きな textContent）はしない
  function 窓の説明(el) {
    const f = 枠の要素(el);
    const 外 = f || el;
    const w = 外 && 外.closest ? 外.closest('[data-floatwinid]') : null;
    if (!w) return f ? { id: '', 名: '枠の中', 枠内: true } : null;
    const id = w.getAttribute('data-floatwinid');
    let 名 = 窓の名前.get(id);
    if (名 == null) {
      const s = w.querySelector('span');
      名 = s ? (s.textContent || '').trim().slice(0, 40) : '';
      窓の名前.set(id, 名);
    }
    const r = w.getBoundingClientRect();
    const o = { id, 名, 枠: [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)] };
    if (f) o.枠内 = true;
    return o;
  }
  function 部品の説明(el) {
    if (!el || el.nodeType !== 1) return null;
    const o = { tag: el.tagName.toLowerCase() };
    if (el.id) o.id = el.id;
    const cls = typeof el.className === 'string' ? el.className.trim().split(/\s+/).filter(Boolean).slice(0, 3) : [];
    if (cls.length) o.cls = cls.join(' ');
    const 名札 = el.getAttribute('aria-label') || el.getAttribute('title') || (el.getAttribute('placeholder') || '');
    if (名札) o.名札 = 名札.slice(0, 60);
    if (el.childElementCount <= 3 && el.tagName !== 'CANVAS' && el.tagName !== 'svg') {
      const tx = (el.textContent || '').trim().replace(/\s+/g, ' ');
      if (tx) o.文字 = tx.slice(0, 40);
    }
    const data = {};
    for (const a of el.attributes) if (a.name.startsWith('data-') && Object.keys(data).length < 5) data[a.name] = String(a.value).slice(0, 40);
    if (Object.keys(data).length) o.data = data;
    // ボタンの中の絵（svg・span）を押したときは、そのボタンの説明も付ける
    const btn = el.closest && el.closest('button,[role="button"],a,label,select,input,textarea');
    if (btn && btn !== el) o.外 = 部品の説明(btn);
    return o;
  }
  // 再生で同じ要素を探すための道（id があればそこから、無ければ同じ名前の兄弟の何番目か）
  function css道(el) {
    const 段 = [];
    while (el && el.nodeType === 1) {
      if (el.id) { 段.unshift('#' + (window.CSS && CSS.escape ? CSS.escape(el.id) : el.id)); break; }
      const p = el.parentElement;
      if (!p) { 段.unshift(el.tagName.toLowerCase()); break; }
      const 同 = Array.from(p.children).filter(c => c.tagName === el.tagName);
      段.unshift(el.tagName.toLowerCase() + (同.length > 1 ? ':nth-of-type(' + (同.indexOf(el) + 1) + ')' : ''));
      el = p;
    }
    return 段.join(' > ');
  }
  function 窓の一覧() {
    return Array.from(document.querySelectorAll('[data-floatwinid]')).map(w => {
      const r = w.getBoundingClientRect();
      const s = w.querySelector('span');
      return { id: w.getAttribute('data-floatwinid'), 名: s ? (s.textContent || '').trim().slice(0, 40) : '',
        枠: [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)] };
    });
  }
  function カメラ() { try { return window.__camForCheck ? window.__camForCheck.get() : null; } catch (_) { return null; } }

  // ── 聞く（記録中だけ付ける） ──
  function 押した(e) {
    if (パネルの中(e.target)) return;
    押している = true;
    const [ox, oy] = ずれ(e);
    足す({ k: '押す', x: 位置(e.clientX + ox), y: 位置(e.clientY + oy), b: e.button, m: 修飾(e), 種: e.pointerType,
      部品: 部品の説明(e.target), 窓: 窓の説明(e.target), cam: カメラ() });
    状態を後で見る();
  }
  function 動いた(e) {
    const [ox, oy] = ずれ(e);
    const x = 位置(e.clientX + ox), y = 位置(e.clientY + oy);
    if (押している) { 足す({ k: '動く', x, y }); return; }
    const p = performance.now();
    if (p - 最後のホバー < 間引き_ホバーms) return;
    if (最後のホバー位置 && Math.abs(最後のホバー位置[0] - x) + Math.abs(最後のホバー位置[1] - y) < 4) return;
    最後のホバー = p; 最後のホバー位置 = [x, y];
    足す({ k: '指す', x, y });
  }
  function 離した(e) {
    if (!押している && パネルの中(e.target)) return;
    押している = false;
    const [ox, oy] = ずれ(e);
    足す({ k: '離す', x: 位置(e.clientX + ox), y: 位置(e.clientY + oy), b: e.button, m: 修飾(e),
      部品: 部品の説明(e.target), 窓: 窓の説明(e.target), cam: カメラ() });
    状態を後で見る();
  }
  function 取り消された() { if (押している) { 押している = false; 足す({ k: '押下の取り消し' }); } }
  function ホイール(e) {
    if (パネルの中(e.target)) return;
    const p = performance.now();
    if (ホイール溜め && p - ホイール溜め.p < まとめ_ホイールms) { ホイール溜め.o.dy += e.deltaY; ホイール溜め.o.dx += e.deltaX; ホイール溜め.o.回 += 1; ホイール溜め.p = p; return; }
    const [ox, oy] = ずれ(e);
    const o = { k: 'ホイール', x: 位置(e.clientX + ox), y: 位置(e.clientY + oy), dx: e.deltaX, dy: e.deltaY, 回: 1, m: 修飾(e), 窓: 窓の説明(e.target) };
    ホイール溜め = { p, o };
    足す(o);
  }
  function キー(e) {
    if (パネルの中(e.target)) return;
    if (e.repeat) return;
    const 欄 = e.target && /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName);
    足す({ k: 'キー', key: e.key, code: e.code, m: 修飾(e), 部品: 欄 ? 部品の説明(e.target) : undefined, 窓: 欄 ? 窓の説明(e.target) : undefined });
    状態を後で見る();
  }
  function 値が変わった(e) {
    if (パネルの中(e.target)) return;
    const el = e.target;
    if (!el || !/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)) return;
    const 型 = el.tagName === 'INPUT' ? String(el.type || 'text') : el.tagName.toLowerCase();
    const v = 型 === 'checkbox' || 型 === 'radio' ? String(el.checked) : String(el.value);
    const f = 枠の要素(el);
    // 一覧（select）の選択や日本語入力は、押す・キーでは再生できないので、値と要素の道を残して再生で入れ直す
    足す({ k: '値', v: v.slice(0, 2000), 型, css: css道(el), 枠道: f ? css道(f) : undefined, 部品: 部品の説明(el), 窓: 窓の説明(el) });
  }
  function 右クリック(e) {
    if (パネルの中(e.target)) return;
    const [ox, oy] = ずれ(e);
    足す({ k: '右メニュー', x: 位置(e.clientX + ox), y: 位置(e.clientY + oy), 窓: 窓の説明(e.target) });
    状態を後で見る();
  }
  function 二度押し(e) {
    if (パネルの中(e.target)) return;
    const [ox, oy] = ずれ(e);
    足す({ k: 'ダブルクリック', x: 位置(e.clientX + ox), y: 位置(e.clientY + oy), 部品: 部品の説明(e.target), 窓: 窓の説明(e.target) });
    状態を後で見る();
  }
  function 大きさ() { 足す({ k: '画面の大きさ', w: innerWidth, h: innerHeight }); }
  function エラー(e) { 足す({ k: 'エラー', 文: String((e && (e.message || (e.reason && (e.reason.message || e.reason)))) || e).slice(0, 500) }); }

  const 聞くもの = [
    ['pointerdown', 押した], ['pointermove', 動いた], ['pointerup', 離した], ['pointercancel', 取り消された],
    ['wheel', ホイール], ['keydown', キー], ['change', 値が変わった], ['contextmenu', 右クリック], ['dblclick', 二度押し],
  ];
  function 聞き始める() {
    for (const [n, f] of 聞くもの) window.addEventListener(n, f, { capture: true, passive: true });
    window.addEventListener('resize', 大きさ);
    window.addEventListener('error', エラー);
    window.addEventListener('unhandledrejection', エラー);
    枠を探す();
    // console.error も聞く。元の関数はこの包みの中に閉じ込めておき、記録を止めた後に誰かがこの包みを持っていても壊れないようにする
    const 元 = console.error;
    const 包み = function () {
      try { 足す({ k: 'エラー', 文: Array.from(arguments).map(a => (a && a.stack) || String(a)).join(' ').slice(0, 500) }); } catch (_) {}
      return 元.apply(this, arguments);
    };
    consoleの元 = 元; consoleの包み = 包み;
    console.error = 包み;
  }
  function 聞きやめる() {
    for (const [n, f] of 聞くもの) window.removeEventListener(n, f, { capture: true });
    window.removeEventListener('resize', 大きさ);
    window.removeEventListener('error', エラー);
    window.removeEventListener('unhandledrejection', エラー);
    枠から外す();
    // 記録中に他の部品が console.error を差し替えていたら、その差し替えは消さない（自分の包みのときだけ元に戻す）
    if (consoleの包み && console.error === consoleの包み) console.error = consoleの元;
    consoleの包み = null; consoleの元 = null;
  }

  // ── 声を文字にする ──
  function 声を始める() {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) { 声の状態 = 'このブラウザでは声を文字にできません（声は動画に残ります。要点はメモ欄へ）'; return; }
    声を止めた = false; 声の再開 = 0;
    try {
      const r = new SR();
      音声認識 = r;
      r.lang = 'ja-JP'; r.continuous = true; r.interimResults = true;
      r.onresult = (e) => {
        for (let i = e.resultIndex; i < e.results.length; i++) {
          const res = e.results[i];
          if (話し始め == null) 話し始め = 今();
          if (res.isFinal) {
            const 文 = (res[0] && res[0].transcript || '').trim();
            if (文) 足す({ k: '声', 文, 始: 話し始め, 確か: res[0].confidence != null ? Math.round(res[0].confidence * 100) / 100 : null });
            話し始め = null; 途中の声 = '';
          } else 途中の声 = res[0] ? res[0].transcript : '';
        }
        描く();
      };
      r.onerror = (e) => {
        if (e.error === 'no-speech' || e.error === 'aborted') return;
        足す({ k: '声の不具合', 文: e.error });
        // 通信の不具合は一時的なことがあるので、何回かは自動で再開する（onend で始め直す）
        if (e.error === 'network' && 声の再開 < 声の再開の上限) { 声の再開++; 声の状態 = '声の文字化が途切れたので再開しています（' + 声の再開 + '回目）'; 描く(); return; }
        声の状態 = '声を文字にできません（' + e.error + '）。声は動画に残ります。要点はメモ欄へ';
        if (/^(not-allowed|service-not-allowed|network|audio-capture|language-not-supported)$/.test(e.error)) 声を止めた = true;
        描く();
      };
      r.onend = () => {
        if (状態 === '記録中' && !声を止めた && 音声認識 === r) setTimeout(() => { try { if (音声認識 === r && !声を止めた) r.start(); } catch (_) {} }, 250 * (1 + 声の再開));
      };
      r.start();
      声の状態 = '声を文字にしています';
    } catch (e) { 声の状態 = '声を文字にできません（' + e.message + '）'; 音声認識 = null; }
  }
  // 終了を押したとき：話している途中の言葉が文字になるのを少し待ち、それでも残った言いかけは「途中」として入れる
  function 声を締める() {
    const r = 音声認識;
    声を止めた = true;
    return new Promise((ok) => {
      if (!r) return ok();
      let 済 = false;
      const 済ませる = () => { if (!済) { 済 = true; ok(); } };
      r.onend = 済ませる;
      try { r.stop(); } catch (_) { 済ませる(); }
      setTimeout(済ませる, 声の締めを待つms);
    }).then(() => {
      if (r) { r.onresult = null; r.onerror = null; r.onend = null; try { r.abort(); } catch (_) {} }
      音声認識 = null;
      if (途中の声 && 途中の声.trim()) 足す({ k: '声', 文: 途中の声.trim(), 始: 話し始め != null ? 話し始め : 今(), 途中: true });
      途中の声 = ''; 話し始め = null;
    });
  }

  // ── 始める・終わる ──
  async function 始める() {
    if (状態 !== '待機') return;
    状態 = '準備中'; 描く();
    // タブの共有はボタンを押した操作の中で最初に頼む（ブラウザの決まり）
    let 画面の断り = '';
    try {
      画面ストリーム = await navigator.mediaDevices.getDisplayMedia({
        video: { frameRate: 10, cursor: 'always' }, audio: false,
        preferCurrentTab: true, selfBrowserSurface: 'include', surfaceSwitching: 'exclude',
      });
    } catch (e) { 画面ストリーム = null; 画面の断り = e.name || String(e); }
    try { マイク = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } }); }
    catch (_) { マイク = null; }

    記録 = []; 最後の声 = null; 窓の名前.clear(); 押している = false; 最後のホバー位置 = null; ホイール溜め = null; 途中の声 = ''; 話し始め = null;
    t0 = performance.now(); 開始時刻 = new Date();
    初期状態 = 今の図();
    初期状態.画面の共有 = 画面ストリーム ? 'あり' : ('なし（' + 画面の断り + '）');
    初期状態.マイク = マイク ? 'あり' : 'なし';

    録画の断片 = []; 録画の始まり = null; 録画 = null; 録画の種類 = '';
    const tracks = [].concat(画面ストリーム ? 画面ストリーム.getVideoTracks() : [], マイク ? マイク.getAudioTracks() : []);
    if (tracks.length && window.MediaRecorder) {
      const 候補 = 画面ストリーム ? ['video/webm;codecs=vp8,opus', 'video/webm;codecs=vp9,opus', 'video/webm'] : ['audio/webm;codecs=opus', 'audio/webm'];
      録画の種類 = 候補.find(t => MediaRecorder.isTypeSupported(t)) || '';
      try {
        録画 = new MediaRecorder(new MediaStream(tracks), Object.assign({ videoBitsPerSecond: 600000, audioBitsPerSecond: 32000 }, 録画の種類 ? { mimeType: 録画の種類 } : {}));
        録画.ondataavailable = (e) => { if (e.data && e.data.size) 録画の断片.push(e.data); };
        録画.onstart = () => { 録画の始まり = 今(); };
        録画.start(1000);
      } catch (e) { 録画 = null; 初期状態.録画 = '録画できません（' + e.message + '）'; }
    }
    if (画面ストリーム) {
      const v = 画面ストリーム.getVideoTracks()[0];
      if (v) {
        const s = v.getSettings ? v.getSettings() : {};
        初期状態.共有した物 = { 種類: s.displaySurface || '', 幅: s.width || null, 高さ: s.height || null };
        // ブラウザの〔共有を停止〕を押されたら、そこで終わって書き出す
        v.addEventListener('ended', () => { if (状態 === '記録中') 終わる(); });
      }
    }
    状態 = '記録中';
    最後の状態 = null; 状態を見る();   // 始めたときの画面の状態を1行目に
    聞き始める();
    声を始める();
    時計 = setInterval(() => { 枠を探す(); 描く(); }, 500);   // 後から開いた枠（配電盤エディタなど）にも付ける
    描く();
  }

  function 今の図() {
    const o = { 場所: location.href, 題: document.title, 幅: innerWidth, 高さ: innerHeight, dpr: devicePixelRatio,
      ブラウザ: navigator.userAgent, 窓: 窓の一覧(), cam: カメラ(), 設定: {} };
    for (const k of 設定のキー) { try { const v = localStorage.getItem(k); if (v != null) o.設定[k] = v; } catch (_) {} }
    try {
      if (typeof window.__exportBuildingsForCheck === 'function') {
        const t = window.__exportBuildingsForCheck();
        if (typeof t === 'string') {
          if (t.length <= 上限_建物の文字数) o.建物 = t; else o.建物の省略 = '大きすぎるので入れていません（' + t.length + ' 文字）';
        }
      }
    } catch (e) { o.建物の省略 = '読めませんでした（' + e.message + '）'; }
    return o;
  }

  async function 終わる() {
    if (状態 !== '記録中') return;
    状態 = '書き出し中'; 描く();
    clearInterval(時計); 時計 = null;
    聞きやめる();
    await 声を締める();
    const 長さ = 今();
    try { await 書き出す(長さ); }
    catch (e) {
      // 書き出しに失敗しても「書き出し中」のまま止めない。理由をパネルに出す
      最後の書き出し = { 失敗: String((e && e.message) || e) };
    }
    for (const s of [画面ストリーム, マイク]) if (s) s.getTracks().forEach(t => { try { t.stop(); } catch (_) {} });
    // 大きな図（1万棟で約9MB）と動画を持ち続けない
    画面ストリーム = null; マイク = null; 録画 = null; 録画の断片 = []; 初期状態 = null; 記録 = []; 最後の声 = null;
    状態 = '待機'; 描く();
  }
  // 動画を base64 にするとき、1本の大きな文字列にしない（長い録画で文字列やメモリの上限に当たらないよう、3MB ずつ）
  async function base64の部品(blob) {
    const 部品 = [], 一度に = 3 * 1024 * 1024;   // 3 の倍数なので、つないでも正しい base64 になる
    for (let i = 0; i < blob.size; i += 一度に) {
      部品.push(await new Promise((ok, ng) => {
        const fr = new FileReader();
        fr.onload = () => { const s = String(fr.result); ok(s.slice(s.indexOf(';base64,') + 8)); };
        fr.onerror = () => ng(fr.error || new Error('動画を読めませんでした'));
        fr.readAsDataURL(blob.slice(i, i + 一度に));
      }));
    }
    return 部品;
  }
  function 落とす(blob, 名前) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a'); a.href = url; a.download = 名前; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }
  async function 書き出す(長さ) {
    const 終わりの図 = { 窓: 窓の一覧(), cam: カメラ() };
    if (録画 && 録画.state !== 'inactive') {
      await new Promise(ok => { 録画.addEventListener('stop', ok, { once: true }); try { 録画.stop(); } catch (_) { ok(); } setTimeout(ok, 5000); });
    }
    const 動画 = 録画の断片.length ? new Blob(録画の断片, { type: 録画の種類 || 'video/webm' }) : null;
    const 本体 = {
      形式: 'wanol-oprec', 版, アプリ: '配置図', 開始: 開始時刻.toISOString(), 長さms: 長さ,
      声の状態, 初期状態, 終わりの図, 記録,
    };
    // 名前は英数字にする（日本語の名前はブラウザによって「download」に置き換わる・2026-12-12 実測）
    const 名前 = 'haichizu_oprec_' + 日時の名前(開始時刻);
    let 別ファイル = false;
    if (動画) {
      try {
        const b64 = await base64の部品(動画);
        const 頭 = JSON.stringify(本体).replace(/\}$/, '');
        落とす(new Blob([頭, ',"動画":{"種類":', JSON.stringify(動画.type), ',"始まり":', JSON.stringify(録画の始まり),
          ',"大きさ":', String(動画.size), ',"base64":"'].concat(b64, ['"}}']), { type: 'application/json' }), 名前 + '.json');
      } catch (e) {
        // 1つにまとめられなかったら、動画を別のファイル（.webm）にして、記録（.json）と2つで書き出す
        本体.動画の別ファイル = 名前 + '.webm';
        本体.動画の始まり = 録画の始まり;
        本体.まとめられなかった理由 = String((e && e.message) || e);
        落とす(動画, 名前 + '.webm');
        落とす(new Blob([JSON.stringify(本体)], { type: 'application/json' }), 名前 + '.json');
        別ファイル = true;
      }
    } else 落とす(new Blob([JSON.stringify(本体)], { type: 'application/json' }), 名前 + '.json');
    最後の書き出し = { 名前: 名前 + '.json' + (別ファイル ? ' と ' + 名前 + '.webm' : ''), 件数: 記録.length,
      声: 記録.filter(r => r.k === '声').length, 動画: !!動画, 秒: Math.round(長さ / 1000), 別ファイル };
    if (window.__OPREC_KEEP_FOR_CHECK) window.__opRecorderLast = { 本体 };   // 検査用（製品は読まない）：書き出した中身。ふだんは持たない（大きいので）
  }
  function 日時の名前(d) {
    const z = (n) => String(n).padStart(2, '0');
    return d.getFullYear() + z(d.getMonth() + 1) + z(d.getDate()) + '-' + z(d.getHours()) + z(d.getMinutes()) + z(d.getSeconds());
  }
  function メモを足す(文) { 文 = String(文 || '').trim(); if (文) { 足す({ k: 'メモ', 文 }); 描く(); } }

  // ── 画面の部品 ──
  const 色 = { 地: '#1E293B', 縁: '#475569', 字: '#E2E8F0', 薄: '#94A3B8', 赤: '#EF4444' };
  function 作る() {
    ボタン = document.createElement('button');
    ボタン.type = 'button';
    ボタン.setAttribute('data-oprec', 'button');
    ボタン.title = '操作を記録します（画面・声・操作の順番を1つのファイルに書き出して、Claude に渡せます）';
    ボタン.style.cssText = 'position:fixed;top:2px;right:34px;z-index:2147483000;height:18px;padding:0 8px;border-radius:9px;'
      + 'border:1px solid ' + 色.縁 + ';background:' + 色.地 + ';color:' + 色.字 + ';font:600 11px/16px sans-serif;cursor:pointer;';
    ボタン.addEventListener('click', () => {
      ボタン.blur();   // 押した後に Space・Enter で記録が始まる・止まることがないよう、すぐ手放す
      if (状態 === '待機') 始める(); else if (状態 === '記録中') 終わる();
    });
    document.body.appendChild(ボタン);

    パネル = document.createElement('div');
    パネル.setAttribute('data-oprec', 'panel');
    パネル.style.cssText = 'position:fixed;right:12px;bottom:28px;z-index:2147483000;width:300px;display:none;'
      + 'background:' + 色.地 + ';color:' + 色.字 + ';border:1px solid ' + 色.縁 + ';border-radius:8px;'
      + 'box-shadow:0 6px 20px rgba(0,0,0,.35);font:12px/1.5 sans-serif;';
    パネル.innerHTML =
      '<div data-oprec="handle" style="display:flex;align-items:center;gap:6px;padding:6px 8px;cursor:move;touch-action:none;border-bottom:1px solid ' + 色.縁 + '">'
      + '<span data-oprec="dot" style="width:9px;height:9px;border-radius:50%;background:' + 色.赤 + '"></span>'
      + '<b data-oprec="title" style="flex:1">記録中</b>'
      + '<button type="button" data-oprec="stop" style="border:0;border-radius:4px;padding:2px 8px;background:' + 色.赤 + ';color:#fff;font:600 11px sans-serif;cursor:pointer">■ 終了して書き出す</button>'
      + '</div>'
      + '<div style="padding:6px 8px">'
      + '<div data-oprec="status" style="color:' + 色.薄 + ';font-size:11px"></div>'
      + '<div data-oprec="voice" style="min-height:18px;margin-top:4px"></div>'
      + '<input data-oprec="memo" type="text" placeholder="メモ（Enterで記録）" style="width:100%;box-sizing:border-box;margin-top:4px;padding:3px 6px;'
      + 'border-radius:4px;border:1px solid ' + 色.縁 + ';background:#0F172A;color:' + 色.字 + ';font:12px sans-serif">'
      + '</div>';
    document.body.appendChild(パネル);
    const stop = パネル.querySelector('[data-oprec="stop"]');
    stop.addEventListener('click', () => { stop.blur(); 終わる(); });
    const memo = パネル.querySelector('[data-oprec="memo"]');
    memo.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter' && !e.isComposing) { メモを足す(memo.value); memo.value = ''; } });
    // パネルは見出しをつかんで動かせる（下の窓の部品を隠したとき用）。つかんでいる間は見出しが矢印を持つので、外で離しても必ず外れる
    const h = パネル.querySelector('[data-oprec="handle"]');
    h.addEventListener('pointerdown', (e) => {
      if (e.target.closest('button')) return;
      const r = パネル.getBoundingClientRect(), dx = e.clientX - r.left, dy = e.clientY - r.top;
      try { h.setPointerCapture(e.pointerId); } catch (_) {}
      const mv = (ev) => { パネル.style.left = Math.max(0, ev.clientX - dx) + 'px'; パネル.style.top = Math.max(0, ev.clientY - dy) + 'px'; パネル.style.right = 'auto'; パネル.style.bottom = 'auto'; };
      const up = () => { h.removeEventListener('pointermove', mv); h.removeEventListener('pointerup', up); h.removeEventListener('pointercancel', up); h.removeEventListener('lostpointercapture', up); };
      h.addEventListener('pointermove', mv); h.addEventListener('pointerup', up); h.addEventListener('pointercancel', up); h.addEventListener('lostpointercapture', up);
    });
    描く();
  }
  function 経過() { const s = Math.floor(今() / 1000); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); }
  function 描く() {
    if (!ボタン) return;
    if (状態 === '記録中') {
      ボタン.textContent = '■ 記録中 ' + 経過();
      ボタン.style.background = 色.赤; ボタン.style.borderColor = 色.赤;
    } else {
      ボタン.textContent = 状態 === '待機' ? '● 記録' : (状態 === '準備中' ? '● 準備中…' : '● 書き出し中…');
      ボタン.style.background = 色.地; ボタン.style.borderColor = 色.縁;
    }
    const 見せる = 状態 !== '待機' || (最後の書き出し && performance.now() - (最後の書き出し.表示 || (最後の書き出し.表示 = performance.now())) < 8000);
    パネル.style.display = 見せる ? 'block' : 'none';
    if (!見せる) return;
    const q = (k) => パネル.querySelector('[data-oprec="' + k + '"]');
    const 記録中 = 状態 === '記録中';
    q('stop').style.display = 記録中 ? '' : 'none';
    q('memo').style.display = 記録中 ? '' : 'none';
    q('dot').style.background = 記録中 ? 色.赤 : 色.薄;
    if (記録中) {
      q('title').textContent = '記録中 ' + 経過();
      q('status').textContent = '画面: ' + (画面ストリーム ? '記録中' : 'なし') + '　声: ' + (声の状態 || '—') + '　操作: ' + 記録.length + '件';
      const 声 = 最後の声;
      q('voice').innerHTML = '';
      const a = document.createElement('div'); a.textContent = 声 ? (声.k === 'メモ' ? 'メモ: ' : '「') + 声.文 + (声.k === 'メモ' ? '' : '」') : '話した言葉がここに出ます';
      a.style.color = 声 ? 色.字 : 色.薄;
      q('voice').appendChild(a);
      if (途中の声) { const b = document.createElement('div'); b.textContent = '…' + 途中の声; b.style.color = 色.薄; q('voice').appendChild(b); }
    } else if (状態 === '書き出し中' || 状態 === '準備中') {
      q('title').textContent = 状態 === '準備中' ? '準備中（共有するタブを選んでください）' : '書き出し中…';
      q('status').textContent = ''; q('voice').textContent = '';
    } else if (最後の書き出し && 最後の書き出し.失敗) {
      q('title').textContent = '書き出せませんでした';
      q('status').textContent = 最後の書き出し.失敗;
      q('voice').textContent = 'もう一度〔● 記録〕からやり直してください。';
      setTimeout(描く, 8200);
    } else if (最後の書き出し) {
      const w = 最後の書き出し;
      q('title').textContent = '書き出しました';
      q('status').textContent = w.名前;
      q('voice').textContent = w.秒 + '秒・操作 ' + w.件数 + '件・声 ' + w.声 + '件・動画' + (w.動画 ? 'あり' : 'なし') + '。'
        + (w.別ファイル ? 'この2つのファイル' : 'このファイル') + 'を Claude との会話に添付してください。';
      setTimeout(描く, 8200);
    }
  }

  window.__opRecorder = { 始める, 終わる, メモ: メモを足す, 状態: () => 状態, 版 };
  if (document.body) 作る(); else document.addEventListener('DOMContentLoaded', 作る);
})();
