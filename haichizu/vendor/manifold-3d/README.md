# manifold-3d 3.5.4（同梱）

- 元: npm の `manifold-3d@3.5.4`（https://github.com/elalish/manifold）。ライセンスは Apache-2.0（同じフォルダの `LICENSE`）。
- 同梱しているのはブラウザが読む `manifold.js`・`manifold.wasm` の2つだけ（中身は変えていない）。
- npm で入れない理由（2026-12-12）: npm の `manifold-3d` は Node 用の道具のために `@gltf-transform` → `ndarray-pixels` → `sharp` → `libvips`（LGPL-3.0）を引き込む。
  配置図はその道具を使わないので、LGPL の部品を持ち込まないよう、使う2つだけを置く（仕様書 17.1）。
- 版を上げるときは `npm pack manifold-3d@<版>` で取り出し、この3つ（manifold.js・manifold.wasm・LICENSE）を差し替え、この README の版を直す。
