// ============================================================
// Service Worker — CesiumJS タイル & アセットキャッシュ
// 商用マルチユーザー対応: ブラウザ側キャッシュで再訪問を高速化
// ============================================================
const CACHE_VERSION = 'cesium-v2';
const STATIC_CACHE = 'cesium-static-v2';   // Cesium JS/CSS（ほぼ不変）
const TILE_CACHE   = 'cesium-tiles-v2';     // 3Dタイル・地形データ（api.cesium.com除外）
const MAX_TILE_ENTRIES = 2000;              // タイルキャッシュ上限（約500MB想定）

// 静的アセット（バージョン固定なので長期キャッシュ可能）
const STATIC_URLS = [
  'https://cesium.com/downloads/cesiumjs/releases/1.124/Build/Cesium/Cesium.js',
  'https://cesium.com/downloads/cesiumjs/releases/1.124/Build/Cesium/Widgets/widgets.css',
  'https://unpkg.com/react@18.3.1/umd/react.production.min.js',
  'https://unpkg.com/react-dom@18.3.1/umd/react-dom.production.min.js',
  'https://unpkg.com/@babel/standalone@7.26.4/babel.min.js',
];

// タイルリクエスト判定パターン
// ※ api.cesium.com はキャッシュしない（短命トークンを含むためF5で期限切れになる）
const TILE_PATTERNS = [
  /assets\.cesium\.com/,         // Cesium Ion タイル・地形
  /\.quantized-mesh/,             // 地形データ
  /\.b3dm/,                       // Batched 3D Model
  /\.pnts/,                       // Point Cloud
  /\.cmpt/,                       // Composite
  /\.glb/,                        // glTF Binary
  /\.terrain/,                    // 地形
];

// 【Google の地図は貯めない・2026-12-12 ユーザー指示「消したうえで残らないようにしろ」】
//   Google の地図の中身（3D タイル・衛星写真）は、規約で許された範囲を超えてブラウザに貯めてはいけない。
//   以前は tile.googleapis.com を最大2000件、再読み込みしても消えない貯め（Cache Storage）に入れていた。
//   Google の通信先は貯めない（.glb の決まりより先に見る）。前の版が貯めた分は、この版が動き始めたとき（activate）に消す。
//   【方針・2026-12-13 ユーザー裁定】将来は貯める（正規の API・Map Tiles API で、規約で許された範囲の貯め方を決めてから）。現状は消す。
const NEVER_STORE = /^https?:\/\/([^/]+\.)?(googleapis\.com|google\.com|gstatic\.com|ggpht\.com)(\/|:|$)/;
function isNeverStore(url) {
  return NEVER_STORE.test(url);
}

function isTileRequest(url) {
  if (isNeverStore(url)) return false;
  return TILE_PATTERNS.some(p => p.test(url));
}

// 前の版が貯めた Google の中身を消す（どの貯めに入っていても）
async function purgeNeverStore() {
  let n = 0;
  for (const name of await caches.keys()) {
    const cache = await caches.open(name);
    for (const req of await cache.keys()) {
      if (isNeverStore(req.url)) { await cache.delete(req); n++; }
    }
  }
  if (n) console.log(`[SW] Google の地図の貯めを ${n} 件消した`);
}

function isStaticAsset(url) {
  return STATIC_URLS.some(s => url.startsWith(s));
}

// インストール: 静的アセットを事前キャッシュ
//   【後回し・2026-11-29 ユーザー要望「初回を速くすることはできないのか。後回しにしてもよいものは後回しにする」】
//   登録はページの読み込みが終わってから少し後にする（cesium-integrated.html）ので、この先読みは初回の読み込みと回線を取り合わない。
//   Babel は公開版では使わない（変換済みの結果で起動する）ので先読みしない（使ったときは下の「キャッシュ優先」で貯める）
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(STATIC_CACHE).then(cache => {
      console.log('[SW] 静的アセットをプリキャッシュ');
      return cache.addAll(STATIC_URLS.filter(u => !/babel/.test(u)));
    }).then(() => self.skipWaiting())
  );
});

// アクティベート: 古いキャッシュを削除
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then(keys =>
      Promise.all(
        keys.filter(k => k !== STATIC_CACHE && k !== TILE_CACHE && k !== CACHE_VERSION)
            .map(k => caches.delete(k))
      )
    ).then(() => purgeNeverStore()).then(() => {
      console.log('[SW] アクティブ化完了');
      return self.clients.claim();
    })
  );
});

// フェッチ: キャッシュ戦略
self.addEventListener('fetch', (event) => {
  const url = event.request.url;

  // 静的アセット → Cache First（キャッシュ優先、なければネットワーク）
  if (isStaticAsset(url)) {
    event.respondWith(
      caches.open(STATIC_CACHE).then(cache =>
        cache.match(event.request).then(cached => {
          if (cached) return cached;
          return fetch(event.request).then(res => {
            if (res.ok) cache.put(event.request, res.clone());
            return res;
          });
        })
      )
    );
    return;
  }

  // タイルリクエスト → Stale While Revalidate
  // （キャッシュがあればすぐ返し、裏でネットワーク更新）
  if (isTileRequest(url)) {
    event.respondWith(
      caches.open(TILE_CACHE).then(cache =>
        cache.match(event.request).then(cached => {
          const fetchPromise = fetch(event.request).then(res => {
            if (res.ok) {
              cache.put(event.request, res.clone());
              // キャッシュサイズ制限
              trimCache(cache, MAX_TILE_ENTRIES);
            }
            return res;
          }).catch(() => {
            // オフライン時はキャッシュから返す
            return cached;
          });
          return cached || fetchPromise;
        })
      )
    );
    return;
  }

  // その他のリクエスト → 通常のネットワーク
});

// キャッシュエントリ数を制限（古いものから削除）
async function trimCache(cache, maxEntries) {
  const keys = await cache.keys();
  if (keys.length > maxEntries) {
    const toDelete = keys.slice(0, keys.length - maxEntries);
    await Promise.all(toDelete.map(k => cache.delete(k)));
  }
}
