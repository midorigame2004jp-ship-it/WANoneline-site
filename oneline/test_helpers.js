/**
 * test_helpers.js — 夜間自動検証用ヘルパー（本番コードには影響しない開発用スクリプト）
 * 使い方: fetch('/test_helpers.js').then(r=>r.text()).then(eval) または <script src>
 *   __loadTestLayout()          … test_layout_oita3.json を読み込む
 *   __dragGroup(id, dx, dy)     … グループを実イベント経路でドラッグ
 *   __crossCheck()              … ブリッジ関連wireの交差/重なりを幾何判定
 *   __undo() / __redo()         … Ctrl+Z / Ctrl+Y
 */
window.__loadTestLayout = async function (filename = 'test_layout_oita3.json') {
  window.confirm = () => true;
  const text = await fetch('/' + filename).then(r => r.text());
  const input = document.querySelector('input[type=file]');
  const file = new File([text], filename, { type: 'application/json' });
  const dt = new DataTransfer();
  dt.items.add(file);
  input.files = dt.files;
  input.dispatchEvent(new Event('change', { bubbles: true }));
  await new Promise(r => setTimeout(r, 1200));
  return 'layout loaded: wires=' + document.querySelectorAll('.wire-group').length;
};

window.__dragGroup = async function (groupId, dx, dy, steps = 8) {
  const grp = document.getElementById(groupId);
  if (!grp) return 'ERROR: no group ' + groupId;
  const hit = grp.querySelector('.group-hit-rect');
  if (!hit) return 'ERROR: no hit-rect';
  const svg = document.querySelector('svg');
  const ctm = svg.getScreenCTM();
  const r = hit.getBoundingClientRect();
  const cx = r.left + r.width / 2, cy = r.top + 5;
  const tdx = dx * ctm.a, tdy = dy * ctm.d;
  const fire = (type, target, x, y) => {
    target.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, view: window }));
  };
  fire('mousedown', hit, cx, cy);
  for (let i = 1; i <= steps; i++) {
    await new Promise(r2 => setTimeout(r2, 25));
    fire('mousemove', window, cx + tdx * i / steps, cy + tdy * i / steps);
  }
  await new Promise(r2 => setTimeout(r2, 25));
  fire('mouseup', window, cx + tdx, cy + tdy);
  await new Promise(r2 => setTimeout(r2, 600));
  return 'dragged ' + groupId + ' by (' + dx + ',' + dy + ')';
};

window.__crossCheck = function () {
  const wires = [];
  document.querySelectorAll('.wire-group').forEach(g => {
    if (g.style.display === 'none') return;
    const line = g.querySelector('.wire-line');
    if (!line) return;
    const tr = /translate\(\s*([\d.-]+)\s*,\s*([\d.-]+)/.exec(g.getAttribute('transform') || '');
    const gx = tr ? parseFloat(tr[1]) : 0, gy = tr ? parseFloat(tr[2]) : 0;
    const lg = g.querySelector('.wire-line-group');
    const rot = /rotate\(\s*([\d.-]+)/.exec(lg ? (lg.getAttribute('transform') || '') : '');
    const ang = (rot ? parseFloat(rot[1]) : 0) + 90;
    const len = parseFloat(line.getAttribute('y2') || '0');
    const rad = ang * Math.PI / 180;
    wires.push({
      id: g.id, x1: gx, y1: gy, x2: gx + len * Math.cos(rad), y2: gy + len * Math.sin(rad),
      isBridge: g.hasAttribute('data-tbridge-artificial') || g.hasAttribute('data-tbridge-helper') || g.hasAttribute('data-tbridge-source') || g.hasAttribute('data-tbridge-circuit-wire'),
    });
  });
  const EPS = 2;
  const cross2 = (ax, ay, bx, by, cx2, cy2, dx2, dy2) => (bx - ax) * (dy2 - cy2) - (by - ay) * (dx2 - cx2);
  const results = [];
  for (let i = 0; i < wires.length; i++) for (let j = i + 1; j < wires.length; j++) {
    const a = wires[i], b = wires[j];
    if (!a.isBridge && !b.isBridge) continue;
    const shares = [[a.x1, a.y1], [a.x2, a.y2]].some(([px, py]) =>
      [[b.x1, b.y1], [b.x2, b.y2]].some(([qx, qy]) => Math.hypot(px - qx, py - qy) < EPS + 1));
    const d = cross2(a.x1, a.y1, a.x2, a.y2, b.x1, b.y1, b.x2, b.y2);
    if (Math.abs(d) < 1e-6) {
      const aH = Math.abs(a.y1 - a.y2) < EPS, bH = Math.abs(b.y1 - b.y2) < EPS;
      if (aH && bH && Math.abs(a.y1 - b.y1) < EPS) {
        const lo = Math.max(Math.min(a.x1, a.x2), Math.min(b.x1, b.x2));
        const hi = Math.min(Math.max(a.x1, a.x2), Math.max(b.x1, b.x2));
        if (hi - lo > EPS) results.push({ type: 'H重なり', a: a.id, b: b.id, at: `y=${Math.round(a.y1)} x[${Math.round(lo)},${Math.round(hi)}]` });
      }
      const aV = Math.abs(a.x1 - a.x2) < EPS, bV = Math.abs(b.x1 - b.x2) < EPS;
      if (aV && bV && Math.abs(a.x1 - b.x1) < EPS) {
        const lo = Math.max(Math.min(a.y1, a.y2), Math.min(b.y1, b.y2));
        const hi = Math.min(Math.max(a.y1, a.y2), Math.max(b.y1, b.y2));
        if (hi - lo > EPS) results.push({ type: 'V重なり', a: a.id, b: b.id, at: `x=${Math.round(a.x1)} y[${Math.round(lo)},${Math.round(hi)}]` });
      }
      continue;
    }
    if (shares) continue;
    const t = cross2(a.x1, a.y1, b.x1, b.y1, b.x1, b.y1, b.x2, b.y2) / d;
    const u = cross2(a.x1, a.y1, b.x1, b.y1, a.x1, a.y1, a.x2, a.y2) / d;
    const alen = Math.hypot(a.x2 - a.x1, a.y2 - a.y1), blen = Math.hypot(b.x2 - b.x1, b.y2 - b.y1);
    const m = EPS;
    if (t > m / alen && t < 1 - m / alen && u > m / blen && u < 1 - m / blen) {
      const ix = a.x1 + t * (a.x2 - a.x1), iy = a.y1 + t * (a.y2 - a.y1);
      results.push({ type: '交差', a: a.id, b: b.id, at: `(${Math.round(ix)},${Math.round(iy)})` });
    }
  }
  return results;
};

window.__undo = async function () {
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true }));
  await new Promise(r => setTimeout(r, 400));
  return 'undo';
};
window.__redo = async function () {
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'y', ctrlKey: true, bubbles: true }));
  await new Promise(r => setTimeout(r, 400));
  return 'redo';
};

console.log('[test_helpers] 検証ヘルパー読込完了');
