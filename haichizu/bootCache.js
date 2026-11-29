// bootCache.js — 起動時の Babel 変換の結果を貯めておく・2026-10-18
//
// 【なぜ要るか】配置図は 28ファイル・2.6MB を結合してブラウザで JSX 変換している。
//   実測でその変換だけに **2.2秒** かかっており、リロードのたびに毎回払っていた。
//   中身（結合した文字列）が1文字も変わっていなければ変換結果も同じなので、
//   IndexedDB に貯めて使い回す。
//
// 【安全側に倒す】貯めたものが読めない・壊れている・容量超過のときは、
//   黙って従来どおり変換する（起動できなくなるくらいなら遅い方がよい）。
//   貯める鍵は結合後の中身そのものから作るので、どれか1ファイルを編集すれば鍵が変わり、
//   古い結果を掴むことはない。
//
// 【入口が2つある】cesium-integrated.html と floating-three-view_3Dmap.html の
//   両方がこれを読む。同じ処理を HTML ごとに書くと必ず片方が古くなる（過去に何度も起きた）。

const BOOT_CACHE_DB = 'haichizu-boot';
const BOOT_CACHE_STORE = 'babel';

// 中身の印。djb2（2.6MB を走っても数ミリ秒）。長さも足して衝突を実質なくす
function bootCacheKey(s) {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = (((h * 33) ^ s.charCodeAt(i)) >>> 0);
  return s.length + '-' + h.toString(36);
}

function _bootDb() {
  return new Promise((ok, ng) => {
    if (typeof indexedDB === 'undefined') { ng(new Error('no indexedDB')); return; }
    const r = indexedDB.open(BOOT_CACHE_DB, 1);
    r.onupgradeneeded = () => {
      const db = r.result;
      if (!db.objectStoreNames.contains(BOOT_CACHE_STORE)) db.createObjectStore(BOOT_CACHE_STORE);
    };
    r.onsuccess = () => ok(r.result);
    r.onerror = () => ng(r.error || new Error('open failed'));
  });
}

// 貯めてある変換結果を読む。無ければ null（例外は投げない）
async function bootCacheGet(key) {
  try {
    const db = await _bootDb();
    return await new Promise((ok) => {
      const q = db.transaction(BOOT_CACHE_STORE, 'readonly').objectStore(BOOT_CACHE_STORE).get(key);
      q.onsuccess = () => ok(typeof q.result === 'string' ? q.result : null);
      q.onerror = () => ok(null);
    });
  } catch (e) { return null; }
}

// 変換結果を貯める。**古い版は消す**（溜め込むと容量を食うだけ）。失敗しても黙って進む
// 【ページごとに分ける・2026-11-29】配電盤エディタ（窓の中の別ページ）も同じ倉庫を使う。以前の「全部消してから入れる」のままだと
//   本体と配電盤エディタが交互にお互いの貯めを消して、どちらも毎回変換することになる。名前（鍵の「名前:」の前）が同じものだけ消す
const _bootNameOf = (k) => { const s = String(k); const i = s.indexOf(':'); return i < 0 ? '' : s.slice(0, i); };
async function bootCachePut(key, code) {
  try {
    const db = await _bootDb();
    const tx = db.transaction(BOOT_CACHE_STORE, 'readwrite');
    const st = tx.objectStore(BOOT_CACHE_STORE);
    const 名 = _bootNameOf(key);
    const q = st.getAllKeys();
    q.onsuccess = () => { for (const k of (q.result || [])) if (_bootNameOf(k) === 名 && k !== key) st.delete(k); st.put(code, key); };
    q.onerror = () => { st.put(code, key); };
  } catch (e) { /* 容量超過・プライベートモード等。従来どおり毎回変換するだけ */ }
}

// 生のファイルたち → すぐ実行できるコード。
//   貯めてあれば**組み立て（strip）も変換も飛ばす**。無ければ作って貯める。
//
// 【なぜ組み立ても飛ばすか・2026-10-18 実測】
//   import/export を落とす stripModuleSyntax は**ファイルごとに Babel.transform を呼ぶ**。
//   28ファイル・2.7MB で約3.2秒かかっており、最後の JSX 変換 2.4秒と合わせて
//   起動のたびに Babel が2回ぶん走っていた。鍵を『生の中身』にすれば両方まとめて飛ばせる。
//
//   組み立て方そのものは入口HTMLごとに違う（<script> で実行する／eval で実行する）ので、
//   ここでは受け取った関数を呼ぶだけにして、仕組みだけを共有する。
//
//   texts … 取ってきた生のファイルの中身（srcFiles と同じ順）
//   組み立てる … () => combined を返す関数（strip と結合。貯めてあるときは呼ばれない）
//   戻り値 { code, 貯めから, 組み立てms, 変換ms, 貯め読みms }
//   opts … { name: 貯めの名前（ページごと・既定は本体）, prebuilt: 公開時の変換のファイル名, babelOptions: Babel の設定 }
async function bootBuild(texts, 組み立てる, Babel, opts) {
  const o = opts || {};
  const 名 = o.name || '';
  const t0 = performance.now();
  const key = bootCacheKey(texts.join('\u0000'));
  const 鍵 = 名 ? 名 + ':' + key : key;
  const 貯 = await bootCacheGet(鍵);
  const 貯め読みms = Math.round(performance.now() - t0);
  if (貯) { _bootLast[名] = { key, code: 貯, その場で変換: false }; return { code: 貯, 貯めから: true, 組み立てms: 0, 変換ms: 0, 貯め読みms }; }
  // 公開版には、公開するときに変換を済ませた結果（boot-prebuilt.txt）を置いてある。中身の印が合えばそれを使う
  const 済 = await bootPrebuiltGet(key, o.prebuilt || 'boot-prebuilt.txt');
  if (済) { bootCachePut(鍵, 済); _bootLast[名] = { key, code: 済, その場で変換: false };
    return { code: 済, 貯めから: true, 公開時の変換: true, 組み立てms: 0, 変換ms: 0, 貯め読みms: Math.round(performance.now() - t0) }; }
  bootStatus('初めて開いたので変換しています（数秒かかります。次からはすぐ開きます）…');
  await bootEnsureBabel();
  if (!Babel) Babel = window.Babel;
  const t1 = performance.now();
  const combined = 組み立てる();
  const 組み立てms = Math.round(performance.now() - t1);
  const t2 = performance.now();
  const code = Babel.transform(combined, o.babelOptions || { presets: ['react'], filename: 'app.jsx' }).code;
  const 変換ms = Math.round(performance.now() - t2);
  bootCachePut(鍵, code);   // 待たない（次回に間に合えばよい）
  _bootLast[名] = { key, code, その場で変換: true };
  return { code, 貯めから: false, 組み立てms, 変換ms, 貯め読みms };
}

// ── 起動の真っ白な時間を縮める（2026-11-29 ユーザー指摘「配置図をリロードしたときに画面真っ白な時間が長いのどうにかして」）──
//   実測: 貯めが無いとき（公開を更新した直後の最初の1回）は Babel が2回ぶん走って 約7秒、貯めがあれば 0.3秒。
//   ・公開版には、公開するときに同じ変換を済ませた結果を boot-prebuilt.txt として置く（1行目が中身の印・2行目以降がコード）。
//     印は取ってきたファイルの中身そのものから作るので、ファイルが1つでも違えば使わない（従来どおりその場で変換する）。
//     開発サーバーには置かないので、編集した内容がそのまま反映される。旗 window.__BOOT_PREBUILT=false で使わない
//   ・Babel（約3MB）は変換が要るときだけ取りに行く（貯めか公開時の変換があれば、読み込みも解釈もしない）
//   ・待っている間は何をしているかを出す（真っ白にしない）
const _bootLast = {};
// 公開時の変換を作る道具（tools/build_boot_prebuilt.cjs）が読む口（名前ごと。本体は ''）
window.__bootExport = (名 = '') => _bootLast[名] ? _bootLast[名].key + '\n' + _bootLast[名].code : null;
window.__bootInfo = (名 = '') => _bootLast[名] ? { その場で変換: _bootLast[名].その場で変換, 印: _bootLast[名].key } : null;
async function bootPrebuiltGet(key, ファイル) {
  if (window.__BOOT_PREBUILT === false) return null;
  try {
    const res = await fetch(ファイル || 'boot-prebuilt.txt', { cache: 'no-cache' });
    if (!res.ok) return null;
    const t = await res.text();
    const i = t.indexOf('\n');
    if (i < 0 || t.slice(0, i) !== key) return null;   // 中身が違う（古い・別のファイル）なら使わない
    return t.slice(i + 1);
  } catch (e) { return null; }
}
// ── 公開版は変換済みの結果だけで起動する（元のファイルは取りに行かない）・2026-11-29 ユーザー要望「初回を速くすることはできないのか。後回しにしてもよいものは後回しにする」──
//   以前は、変換済みの結果があっても、その印を確かめるために元のファイル（本体 33 個・約2.7MB）を毎回全部取っていた。
//   公開版では、変換済みの結果（boot-prebuilt.txt）と、その印だけの小さなファイル（boot-prebuilt.key）を一緒に置く。
//   ・印のファイルだけ取る → 貯め（IndexedDB）にその印があれば、それで起動（2回目以降はこれだけ）
//   ・無ければ変換済みの結果を取って起動し、貯めに入れる（初回）
//   変換済みの結果は公開するときに同じファイルから作るので、元のファイルを取らなくても中身は同じ。
//   開発サーバーには置かない（404）ので、従来どおり元のファイルを取って変換する＝編集した内容がそのまま反映される。
//   戻り値 { code, 貯めから, 公開時の変換, ms } ／ 使えなければ null（呼ぶ側が従来の起動に進む）。旗 window.__BOOT_PREBUILT=false で使わない
async function bootFromPrebuilt(opts) {
  if (window.__BOOT_PREBUILT === false || window.__BOOT_PREBUILT_ONLY === false) return null;
  const o = opts || {};
  const 名 = o.name || '';
  const ファイル = o.prebuilt || 'boot-prebuilt.txt';
  const t0 = performance.now();
  let key = '';
  try {
    const r = await fetch(ファイル.replace(/\.txt$/, '.key'), { cache: 'no-cache' });
    if (!r.ok) return null;
    key = (await r.text()).trim();
  } catch (e) { return null; }
  if (!/^\d+-[0-9a-z]+$/.test(key)) return null;
  const 鍵 = 名 ? 名 + ':' + key : key;
  const 貯 = await bootCacheGet(鍵);
  if (貯) { _bootLast[名] = { key, code: 貯, その場で変換: false }; return { code: 貯, 貯めから: true, 公開時の変換: true, ms: Math.round(performance.now() - t0) }; }
  bootStatus('配置図を読み込んでいます（新しい版を取っています）…');
  try {
    const res = await fetch(ファイル, { cache: 'no-cache' });
    if (!res.ok) return null;
    const t = await res.text();
    const i = t.indexOf('\n');
    if (i < 0 || t.slice(0, i) !== key) return null;   // 印のファイルと中身が食い違う（公開の途中など）→ 従来の起動へ
    const code = t.slice(i + 1);
    bootCachePut(鍵, code);
    _bootLast[名] = { key, code, その場で変換: false };
    return { code, 貯めから: false, 公開時の変換: true, ms: Math.round(performance.now() - t0) };
  } catch (e) { return null; }
}
function bootEnsureBabel() {
  if (window.Babel) return Promise.resolve();
  return new Promise((ok, ng) => {
    const sc = document.createElement('script');
    sc.src = window.BOOT_BABEL_URL || 'https://unpkg.com/@babel/standalone@7.26.4/babel.min.js';
    sc.onload = () => ok(); sc.onerror = () => ng(new Error('Babel を読み込めません: ' + sc.src));
    document.head.appendChild(sc);
  });
}
function bootStatus(文) {
  try { const e = document.getElementById('boot-status'); if (e) e.textContent = 文; } catch (e) {}
}
