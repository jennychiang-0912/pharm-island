/* PHARMA ISLAND：群島地圖
   世界是一片海，每一章是一座島，島上每一格是一個學習單元（藥物、製劑、分類或主題）。

   資料與外觀分開：
   - 格子配置：每座島從中心一格開始，一格一格往外長。每次只從「已有格子旁邊的空位」挑，
     所以島一定連通、不會重疊、不會有孤立格；挑選時偏好鄰居多、離中心近的位置，再加一點固定亂數，形狀才自然。
   - 島嶼外觀：海岸線（淺水、浪花、沙灘、草地）依照格子位置重新畫，不拿海岸線來決定格子。
   - 島嶼位置：依各島預留的大小，從中心往外找不會相撞、且隔著足夠海面的位置。

   圖層（同一套世界座標）：
   海水紋理（容器背景）→ 海上裝飾 → 島嶼地形與海岸線 → 六角格 → 章節標記 → 選取外框
   只顯示畫面附近的島嶼與裝飾區塊。
   點格子呼叫 onSelect，點島嶼呼叫 onSelectIsland，要做什麼由 app.js 決定。 */
window.PI = window.PI || {};

PI.map = (function () {
  const SVGNS = "http://www.w3.org/2000/svg";
  const R = PI.MAP.hexRadius;
  const SQ3 = Math.sqrt(3);
  const DIRS = [[1, 0], [1, -1], [0, -1], [-1, 0], [-1, 1], [0, 1]];   // 六個相鄰方向（axial 座標）
  const el = (tag, attrs) => { const e = document.createElementNS(SVGNS, tag); for (const k in attrs) e.setAttribute(k, attrs[k]); return e; };
  const chapterOf = id => PI.CHAPTERS.find(c => c.id === id);
  const catOf = id => PI.CATEGORIES.find(c => c.id === id);
  const hexDist = (q, r) => (Math.abs(q) + Math.abs(r) + Math.abs(q + r)) / 2;
  const toXY = (q, r) => [R * SQ3 * (q + r / 2), R * 1.5 * r];
  function noise(a, b, s) {   // 固定亂數：同樣的輸入永遠得到同樣的值
    let h = Math.imul(a | 0, 374761393) ^ Math.imul(b | 0, 668265263) ^ Math.imul(s | 0, 2246822519);
    h = Math.imul(h ^ (h >>> 13), 1274126177); return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
  }

  /* ================= 島嶼資料 ================= */
  const islands = [];               // 每一章的區域資料（主島上的區域或獨立島）
  const islandOf = new Map();       // 章節 id → 區域
  const lands = [];                 // 陸地（主島、第 9／10／11 章島）：地形依這裡畫
  const landOf = new Map();         // 章節 id → 陸地
  const cells = [];                 // 所有格子（世界座標）
  const cellById = new Map();

  function makeIsland(ch) {
    const isl = {
      id: `island-${ch.id}`, chapter: ch.id,
      origin: { x: 0, y: 0 },       // 島在世界中的位置
      cells: [], occ: new Map(),    // 已配置的格子；occ 以 "q,r" 查格子
      coast: null,                  // 島嶼邊界：本地座標的範圍與半徑
      decor: [],                    // 島邊的礁石、迷你小島位置（本地座標）
      growth: { reservedRings: 0, needsLayout: false },   // 擴張狀態
      unitCount: 0, slotCount: 0,   // 目前的學習單元數、預留格數
      g: {}                         // 各圖層裡屬於這座島的群組
    };
    // 主島（多個章節共用一塊陸地）：所有章節用同一張格子座標，像拼圖一樣互相貼合、拼成一整座島
    const land = landOf.get(ch.id);
    isl.shared = land && land.def.chapters.length > 1 ? land.occ : null;
    islands.push(isl); islandOf.set(ch.id, isl);
    return isl;
  }

  /* 第三層小標：PI.GROUP_PARENTS 把小分類掛到上一層（例如 Class A → Benzodiazepine 類衍生物）。
     topOf(group) 是最上層的那一類；沒有設定就是自己。 */
  const topOf = g => (g && (PI.GROUP_PARENTS || {})[g]) || g;

  // 下一格要放哪裡：只從已有格子旁邊的空位挑
  function nextSpot(isl, group) {
    const shared = isl.shared;
    // 陸地有輪廓（世界地圖的五大洲）：新格子只能長在輪廓裡面；輪廓裡真的沒空位了才放寬
    const mask = (landOf.get(isl.chapter) || {}).mask, useMask = mask && !isl.noMask;
    const taken = key => isl.occ.has(key) || (shared && shared.has(key)) || (useMask && !mask.has(key));
    if (!isl.cells.length) return shared && shared.size ? seedSpot(isl) : [0, 0];
    // 同一組已有的格子：算出中心，新格子越靠近中心越好，同組才會聚成一團，不會拉成長條
    const mates = group ? isl.cells.filter(c => c.group === group) : [];
    const gq = mates.length ? mates.reduce((s, c) => s + c.q, 0) / mates.length : 0;
    const gr = mates.length ? mates.reduce((s, c) => s + c.r, 0) / mates.length : 0;
    // 同一個上層分類（第三層小標）的格子：子分類的第一格貼著上層那一塊長出來，整類才會框在一起
    const top = topOf(group), kin = group && top !== group || group && PI.GROUP_PARENTS && Object.values(PI.GROUP_PARENTS).includes(group)
      ? isl.cells.filter(c => c.group && topOf(c.group) === top) : [];
    const kq = kin.length ? kin.reduce((s, c) => s + c.q, 0) / kin.length : 0, kr = kin.length ? kin.reduce((s, c) => s + c.r, 0) / kin.length : 0;
    // 主島：這一章自己的中心（讓每一章是一塊完整的拼圖，不會被拉散）
    const cq = isl.cells.reduce((s, c) => s + c.q, 0) / isl.cells.length, cr = isl.cells.reduce((s, c) => s + c.r, 0) / isl.cells.length;
    const seen = new Set(); let best = null, bestScore = -Infinity;
    isl.cells.forEach(c => DIRS.forEach(([dq, dr]) => {
      const q = c.q + dq, r = c.r + dr, key = `${q},${r}`;
      if (taken(key) || seen.has(key)) return;
      seen.add(key);
      let nb = 0, same = 0, other = 0, kinN = 0;
      DIRS.forEach(([a, b]) => {
        const k = `${q + a},${r + b}`, n = isl.occ.get(k);
        if (n) { nb++; if (group && n.group === group) same++; if (kin.length && n.group && topOf(n.group) === top) kinN++; }
        else if (shared && shared.has(k)) other++;
      });
      const n = noise(q, r, isl.chapter * 7919);
      let score;
      if (mates.length) {        // 同組的後續格子：貼著同組、往同組中心靠（同組才會聚成一團，不會拉成長條）
        score = nb * 3 + same * 3 + kinN * 1.5 - hexDist(q - gq, r - gr) * 2.5 + n * 0.5 - hexDist(q, r) * 0.75;
      } else if (kin.length) {   // 子分類的第一格：貼著同一個上層分類
        score = nb * 3 + kinN * 3 - hexDist(q - kq, r - kr) * 2 + n * 0.5 - hexDist(q, r) * 0.75;
      } else {                   // 新的一組的第一格，或沒有分組的格子
        score = nb * 3 + n * (group ? 2 : 3.4) - hexDist(q, r) * 0.75;
      }
      if (shared) score += other * 1.6 - hexDist(q - cq, r - cr) * 0.8 + hexDist(q, r) * 0.45;   // 主島：貼緊別章填滿縫隙
      if (score > bestScore) { bestScore = score; best = [q, r]; }
    }));
    // 主島上這一章被別章包住、旁邊沒有空位時：改從整座島的邊緣找離這章最近的空位
    if (!best && shared) best = frontierOf(shared).filter(([q, r]) => !useMask || mask.has(`${q},${r}`)).sort((A, B) => hexDist(A[0] - cq, A[1] - cr) - hexDist(B[0] - cq, B[1] - cr))[0];
    if (!best && useMask) { isl.noMask = true; best = nextSpot(isl, group); isl.noMask = false; }
    return best;
  }
  // 整塊陸地外圍的空位
  function frontierOf(shared) {
    const out = [], seen = new Set();
    shared.forEach(c => DIRS.forEach(([dq, dr]) => {
      const q = c.q + dq, r = c.r + dr, key = `${q},${r}`;
      if (shared.has(key) || seen.has(key)) return;
      seen.add(key); out.push([q, r]);
    }));
    return out;
  }
  // 主島上新的一章的第一格：貼著上一章、往島的中心靠，各章一圈一圈拼起來，整座島才會是圓的一整塊
  function seedSpot(isl) {
    const shared = isl.shared, land = landOf.get(isl.chapter);
    const prev = land.regions[land.regions.length - 1];
    let best = null, bestScore = -Infinity;
    const mask = land.mask, fr = frontierOf(shared), inMask = mask ? fr.filter(([q, r]) => mask.has(`${q},${r}`)) : fr;
    (inMask.length ? inMask : fr).forEach(([q, r]) => {
      let nb = 0, nbPrev = 0;
      DIRS.forEach(([a, b]) => { const n = shared.get(`${q + a},${r + b}`); if (n) { nb++; if (prev && n.chapter === prev.chapter) nbPrev++; } });
      const score = nb * 2 + nbPrev * 2.5 - hexDist(q, r) * 1.2 + noise(q, r, isl.chapter * 131) * 1;
      if (score > bestScore) { bestScore = score; best = [q, r]; }
    });
    return best;
  }

  function placeCell(isl, item) {
    const [q, r] = nextSpot(isl, item.group);
    const [lx, ly] = toXY(q, r);
    const c = { id: item.id, chapter: isl.chapter, island: isl, q, r, lx, ly, x: lx, y: ly,
                isStart: isl.cells.length === 0, unit: item.unit || null, group: item.group || null, neighbors: [] };
    DIRS.forEach(([a, b]) => { const n = isl.occ.get(`${q + a},${r + b}`); if (n) { c.neighbors.push(n.id); n.neighbors.push(c.id); } });
    isl.cells.push(c); isl.occ.set(`${q},${r}`, c);
    if (isl.shared) isl.shared.set(`${q},${r}`, c);
    cells.push(c); cellById.set(c.id, c);
    return c;
  }

  // 區域的邊界範圍（本地座標），用來安排位置
  function computeCoast(isl) {
    const pad = R * 1.95;
    if (!isl.cells.length) { isl.coast = { minX: -pad, minY: -pad, maxX: pad, maxY: pad, radius: pad, cx: 0, cy: 0 }; return; }
    const xs = isl.cells.map(c => c.lx), ys = isl.cells.map(c => c.ly);
    const cx = (Math.min(...xs) + Math.max(...xs)) / 2, cy = (Math.min(...ys) + Math.max(...ys)) / 2;
    isl.coast = {
      minX: Math.min(...xs) - pad, maxX: Math.max(...xs) + pad, minY: Math.min(...ys) - pad, maxY: Math.max(...ys) + pad,
      radius: Math.max(...isl.cells.map(c => Math.hypot(c.lx - cx, c.ly - cy))) + pad, cx, cy
    };
  }

  // 島嶼位置：預留的大小決定要隔多遠；預留足夠時，島長大也不用移動其他島
  function reservedRadius(isl) {
    // 主島上的區域：緊靠排列，只留一條小路的寬度（超過時會自動重新安排）
    if (landOf.get(isl.chapter).def.chapters.length > 1) return isl.coast.radius - R * 0.95;
    const n = Math.max(isl.cells.length, 1);
    let k = 0; while (3 * k * (k + 1) + 1 < Math.ceil(n * 1.25)) k++;
    isl.growth.reservedRings = k + 1;
    return Math.max((k + 1.5) * SQ3 * R + R * 1.95, isl.coast.radius) + R * 0.6;
  }
  const bounds = { minX: 0, minY: 0, maxX: 0, maxY: 0 };
  // 在已放好的圓旁邊找位置：沿著指定方向（或黃金角）由近而遠找第一個不相撞的點
  function findSpot(placed, rad, gap, angle, spread, origin = { x: 0, y: 0 }) {   // origin：從哪一點往外找（群島：從群島的第一座島）
    if (!placed.length) return { ...origin };
    for (let d = R; ; d += R * 0.6) {
      const steps = Math.max(12, Math.ceil(2 * Math.PI * d / (R * 1.2)));
      for (let s = 0; s < steps; s++) {
        const off = (s % 2 ? 1 : -1) * Math.ceil(s / 2) / steps * spread;   // 從偏好方向往兩側展開
        const a = angle + off;
        const x = origin.x + d * Math.cos(a), y = origin.y + d * Math.sin(a) * 0.82;
        if (placed.every(p => Math.hypot(p.x - x, p.y - y) >= p.rad + rad + gap)) return { x, y };
      }
    }
  }
  function layout() {
    // 1) 每塊陸地內：各章節區域緊靠排列，中間留一條草地小路
    lands.forEach(land => {
      if (land.occ.size) {   // 主島：各章已經拼在同一張格子上，不用再排位置
        const all = [...land.occ.values()], xs = all.map(c => c.lx), ys = all.map(c => c.ly);
        const cx = (Math.min(...xs) + Math.max(...xs)) / 2, cy = (Math.min(...ys) + Math.max(...ys)) / 2;
        land.lc = { cx, cy };
        land.regions.forEach(isl => { isl.offset = { x: 0, y: 0 }; isl.layoutRad = Infinity; });
        land.radius = Math.max(...all.map(c => Math.hypot(c.lx - cx, c.ly - cy))) + R * 1.95 + R * 1.5;
        return;
      }
      const placed = [], gap = PI.MAP.regionGap * SQ3 * R;
      land.regions.forEach((isl, i) => {
        const rad = reservedRadius(isl);
        const pos = findSpot(placed, rad, gap, i * 2.39996 + 0.6, Math.PI * 2);
        placed.push({ ...pos, rad }); isl.layoutRad = rad; isl.offset = pos;
      });
      land.radius = Math.max(...placed.map(p => Math.hypot(p.x, p.y) + p.rad)) + R * 1.5;
    });
    // 2) 陸地之間：主島在中央，其他島依設定的方向放，隔著海
    const placedLands = [], placedCells = [], gap = PI.MAP.islandGap * SQ3 * R;
    // 這塊陸地的格子相對於陸地中心的位置（和下面「套用位置」用同一個算法）
    const landCellsRel = land => land.regions.flatMap(isl => { const c0 = land.lc || isl.coast;
      return isl.cells.map(c => [isl.offset.x - c0.cx + c.lx, isl.offset.y - c0.cy + c.ly]); });
    // 群島（LANDMASSES 的 cluster）：同一群的島圍著該群第一座島排；不同群之間隔 clusterGap 格海，看起來是分開的兩片群島
    const clusterAt = new Map(), cGap = (PI.MAP.clusterGap || 7) * SQ3 * R;
    // 環狀群島（PI.CLUSTER_RING）：群島名稱在正中央，同一群的島依章節順序（順時針、從正上方開始）圍成一圈
    const ringDone = new Set(); ringCenters.clear();
    function placeRing(cl, dirDeg) {
      const grp = lands.filter(l => l.def.cluster === cl && landCellsRel(l).length), n = grp.length;
      if (!n) return;
      const C = { x: 0, y: 0 }, rels = grp.map(landCellsRel), need = gap + SQ3 * R;
      const sp = grp.map((l, i) => l.radius + grp[(i + 1) % n].radius + gap);
      const Rr = sp.reduce((a, b) => a + b, 0) / (2 * Math.PI), XS = 1.25;   // 橫向拉寬一點，貼近螢幕比例
      let th = -Math.PI / 2; const angs = grp.map((l, i) => { const a = th; th += sp[i] / Rr; return a; });
      const tb = clusterTitleBox((PI.CLUSTERS || {})[cl] || "");
      const wob = grp.map(l => ({ da: (noise(l.regions[0].chapter, 5, 11) - 0.5) * 0.3, rj: 0.9 + noise(l.regions[0].chapter, 7, 13) * 0.2 }));   // 位置稍微錯開，看起來自然
      const posAt = (s, i) => ({ x: C.x + s * wob[i].rj * Rr * XS * Math.cos(angs[i] + wob[i].da), y: C.y + s * wob[i].rj * Rr * Math.sin(angs[i] + wob[i].da) });
      const ok = s => {
        const P = grp.map((l, i) => posAt(s, i));
        for (let i = 0; i < n; i++) for (const [x, y] of rels[i]) {
          const ax = P[i].x + x, ay = P[i].y + y;
          if (Math.abs(ax - C.x) < tb.hw + R * 3 && Math.abs(ay - C.y) < tb.hh + R * 3) return false;   // 不壓到中間的標題
        }
        for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++)
          for (const [x, y] of rels[i]) for (const [u, v] of rels[j])
            if (Math.hypot(P[i].x + x - P[j].x - u, P[i].y + y - P[j].y - v) < need) return false;
        return true;
      };
      let lo = 0.2, hi = 1.6;   // hi 一定可行（圓形估計很保守），往內縮到剛好不相撞
      if (!ok(hi)) hi = 3;
      for (let k = 0; k < 20; k++) { const m = (lo + hi) / 2; if (ok(m)) hi = m; else lo = m; }
      // 各島再沿半徑方向各自往內縮（大小不同的島，間距比較均勻、圈子更緊）
      const P = grp.map((l, i) => posAt(hi * 1.02, i)), base = P.map(p => ({ ...p }));
      const okOne = i => {
        for (const [x, y] of rels[i]) { const ax = P[i].x + x, ay = P[i].y + y;
          if (Math.abs(ax - C.x) < tb.hw + R * 3 && Math.abs(ay - C.y) < tb.hh + R * 3) return false; }
        for (let j = 0; j < n; j++) { if (j === i) continue;
          for (const [x, y] of rels[i]) for (const [u, v] of rels[j])
            if (Math.hypot(P[i].x + x - P[j].x - u, P[i].y + y - P[j].y - v) < need) return false; }
        return true;
      };
      // 重力：每座島一小步一小步往中心靠，直到碰到別的島或標題為止（像真實群島：靠得很近、但各有各的形狀）
      const bs = grp.map(l => l.radius), tight = (PI.MAP.ringGap ?? 0.5) * SQ3 * R + SQ3 * R;
      const okG = i => {
        for (const [x, y] of rels[i]) { const ax = P[i].x + x, ay = P[i].y + y;
          if (Math.abs(ax - C.x) < tb.hw + R * 3 && Math.abs(ay - C.y) < tb.hh + R * 3) return false; }
        for (let j = 0; j < n; j++) { if (j === i || Math.hypot(P[i].x - P[j].x, P[i].y - P[j].y) > bs[i] + bs[j] + tight) continue;
          for (const [x, y] of rels[i]) for (const [u, v] of rels[j])
            if (Math.hypot(P[i].x + x - P[j].x - u, P[i].y + y - P[j].y - v) < tight) return false; }
        return true;
      };
      for (let it = 0; it < 400; it++) {
        let moved = false;
        for (let i = 0; i < n; i++) {
          const dx = C.x - P[i].x, dy = C.y - P[i].y, d = Math.hypot(dx, dy) || 1, st = Math.min(R * 0.5, d * 0.05);
          const old = P[i]; P[i] = { x: old.x + dx / d * st, y: old.y + dy / d * st };
          if (okG(i)) moved = true; else P[i] = old;
        }
        if (!moved) break;
      }
      // 第二片以後的環狀群島：整圈往指定方向推，直到和已經放好的島隔 clusterGap 格海
      let sh = { x: 0, y: 0 };
      if (placedCells.length) {
        const da = (dirDeg ?? -50) * Math.PI / 180, mine = grp.flatMap((l, i) => rels[i].map(([x, y]) => [P[i].x + x, P[i].y + y]));
        const needC = cGap + SQ3 * R;
        for (let d = 0; ; d += R * 0.6) {
          const dx = d * Math.cos(da), dy = d * Math.sin(da) * 0.82;
          if (mine.every(([x, y]) => placedCells.every(([px, py]) => Math.hypot(x + dx - px, y + dy - py) >= needC))) { sh = { x: dx, y: dy }; break; }
        }
      }
      grp.forEach((l, i) => {
        l.center = { x: P[i].x + sh.x, y: P[i].y + sh.y };
        rels[i].forEach(([x, y]) => placedCells.push([l.center.x + x, l.center.y + y]));
        placedLands.push({ ...l.center, rad: l.radius });
      });
      ringCenters.set(cl, { x: C.x + sh.x, y: C.y + sh.y });
    }
    lands.forEach(land => {
      const ang = (land.def.angle ?? 0) * Math.PI / 180, cl = land.def.cluster;
      if (cl && (PI.CLUSTER_RING || {})[cl] && !ringDone.has(cl)) { ringDone.add(cl); placeRing(cl, (PI.CLUSTER_DIR || {})[cl]); }
      if (cl && ringDone.has(cl)) { if (!clusterAt.has(cl)) clusterAt.set(cl, { x: 0, y: 0 }); return; }
      const firstOfCluster = cl && !clusterAt.has(cl) && placedLands.length > 0;
      const origin = (cl && clusterAt.get(cl)) || { x: 0, y: 0 }, myGap = firstOfCluster ? cGap : gap;
      land.center = findSpot(placedLands, land.radius, myGap + noise(land.regions[0].chapter, 3, 9) * R * 0.5, ang, land.def.spread ?? Math.PI * 0.9, origin);   // spread：可偏離指定方向多少（世界地圖各洲要照方位，給小一點）
      // 用圓形估的距離太保守（島不是圓的）：沿著方向往主島（群島的第一座島）拉近，直到格子和別的島的格子剛好隔 islandGap 格海
      const rel = landCellsRel(land);
      if (placedLands.length && rel.length) {
        const far = { ...land.center }, need = myGap + SQ3 * R;
        const at = t => ({ x: origin.x + (far.x - origin.x) * t, y: origin.y + (far.y - origin.y) * t });
        // 效能：已放好的格子先按 need 大小分桶，每格只跟附近 3×3 桶比距離（結果和全部比一樣，世界地圖快很多）
        const grid = new Map(), key = (i, j) => i + "," + j;
        placedCells.forEach(p => { const k = key(Math.floor(p[0] / need), Math.floor(p[1] / need)); (grid.get(k) || grid.set(k, []).get(k)).push(p); });
        const clear = (x, y) => { const i = Math.floor(x / need), j = Math.floor(y / need);
          for (let a = i - 1; a <= i + 1; a++) for (let b = j - 1; b <= j + 1; b++) { const B = grid.get(key(a, b)); if (!B) continue;
            for (let n = 0; n < B.length; n++) if (Math.hypot(x - B[n][0], y - B[n][1]) < need) return false; }
          return true; };
        const ok = t => { const { x: cx, y: cy } = at(t);
          return rel.every(([x, y]) => clear(cx + x, cy + y)); };
        let lo = 0, hi = 1;
        for (let k = 0; k < 18; k++) { const m = (lo + hi) / 2; if (ok(m)) hi = m; else lo = m; }
        land.center = at(hi);
      }
      if (cl && !clusterAt.has(cl)) clusterAt.set(cl, { ...land.center });
      rel.forEach(([x, y]) => placedCells.push([land.center.x + x, land.center.y + y]));
      placedLands.push({ ...land.center, rad: land.radius });
    });
    // 2b) PI.MAP.compact（世界地圖）：各塊陸地一小步一小步往整體中心靠，直到和別塊只隔 clusterGap 格海——拼成一整塊大陸
    if (PI.MAP.compact && lands.length > 1) {
      const need = cGap + SQ3 * R, rels = lands.map(landCellsRel);
      const key = (i, j) => i + "," + j;
      const clearOf = i => {   // 第 i 塊的格子和其他塊都隔夠遠嗎（分桶加速）
        const grid = new Map();
        lands.forEach((l, j) => { if (j === i) return; rels[j].forEach(([x, y]) => { const px = l.center.x + x, py = l.center.y + y, k = key(Math.floor(px / need), Math.floor(py / need)); (grid.get(k) || grid.set(k, []).get(k)).push([px, py]); }); });
        return C => rels[i].every(([x, y]) => { const px = C.x + x, py = C.y + y, a = Math.floor(px / need), b = Math.floor(py / need);
          for (let u = a - 1; u <= a + 1; u++) for (let v = b - 1; v <= b + 1; v++) { const B = grid.get(key(u, v)); if (B) for (const q of B) if (Math.hypot(px - q[0], py - q[1]) < need) return false; }
          return true; });
      };
      for (let it = 0; it < 120; it++) {
        let moved = false;
        const gx = lands.reduce((s, l, i) => s + l.center.x * rels[i].length, 0) / rels.flat().length;
        const gy = lands.reduce((s, l, i) => s + l.center.y * rels[i].length, 0) / rels.flat().length;
        lands.forEach((l, i) => {
          const dx = gx - l.center.x, dy = gy - l.center.y, d = Math.hypot(dx, dy); if (d < R) return;
          const ok = clearOf(i);
          // 直接往中心走；被擋住就斜著滑（±40°、±75°），才能繞過別塊的半島再靠近
          outer: for (const st of [R * 2, R * 0.8, R * 0.3]) for (const a of [0, 0.7, -0.7, 1.3, -1.3]) {
            const ux = (dx * Math.cos(a) - dy * Math.sin(a)) / d, uy = (dx * Math.sin(a) + dy * Math.cos(a)) / d;
            const C = { x: l.center.x + ux * st, y: l.center.y + uy * st };
            if (Math.hypot(gx - C.x, gy - C.y) < d - st * 0.25 && ok(C)) { l.center = C; moved = true; break outer; }
          }
        });
        if (!moved) break;
      }
    }
    // 3) 套用位置
    islands.forEach(isl => {
      const land = landOf.get(isl.chapter);
      const c0 = land.lc || isl.coast;   // 主島用整塊陸地的中心
      isl.origin = { x: land.center.x + isl.offset.x - c0.cx, y: land.center.y + isl.offset.y - c0.cy };
      isl.growth.needsLayout = false;
      isl.cells.forEach(c => { c.x = isl.origin.x + c.lx; c.y = isl.origin.y + c.ly; });
      isl.bounds = { minX: isl.origin.x + isl.coast.minX - R, maxX: isl.origin.x + isl.coast.maxX + R,
                     minY: isl.origin.y + isl.coast.minY - R * 1.6, maxY: isl.origin.y + isl.coast.maxY + R };
      const t = `translate(${isl.origin.x.toFixed(1)},${isl.origin.y.toFixed(1)})`;
      Object.values(isl.g).forEach(g => g && g.setAttribute("transform", t));
    });
    lands.forEach(drawTerrain);
    placeTrees();
    // 世界地圖（PI.SIGN_ON_LAND）：位置都定好之後，所有章節的名牌照順序重新找一次位置。
    // 這時候每個名牌框都是最後的真實位置，別章的名牌也可以當成「一定要避開」，相鄰兩章的名牌才不會疊在一起。
    if (PI.SIGN_ON_LAND) { grpBoxes = []; islands.forEach(drawLabel); declutter(true); }
    const clusterBoxes = drawClusterLabels();
    const all = [...islands.map(i => i.bounds), ...lands.map(l => l.bounds).filter(Boolean), ...clusterBoxes,   // 包含未解鎖格子、群島名稱
      ...[...trees.values()].map(t => ({ minX: t.x - R * 1.6, maxX: t.x + R * 1.6, minY: t.y - R * 1.6, maxY: t.y + R * 1.6 }))];   // 告示牌島
    Object.assign(bounds, {
      minX: Math.min(...all.map(b => b.minX)), maxX: Math.max(...all.map(b => b.maxX)),
      minY: Math.min(...all.map(b => b.minY)), maxY: Math.max(...all.map(b => b.maxY))
    });
    buildClearGrid();
    decorChunks.forEach(d => d.g.remove()); decorChunks.clear();   // 島移動過，海上裝飾重新擺
  }

  function buildWorld() {
    const defs = PI.LANDMASSES || PI.CHAPTERS.map(ch => ({ id: `ch${ch.id}`, chapters: [ch.id] }));
    const assigned = new Set(defs.flatMap(d => d.chapters));
    PI.CHAPTERS.filter(ch => !assigned.has(ch.id)).forEach(ch => defs.push({ id: `ch${ch.id}`, chapters: [ch.id] }));   // 新章節自動成為獨立島
    defs.forEach(def => { const land = { id: def.id, def, regions: [], g: null, occ: new Map() }; lands.push(land); def.chapters.forEach(id => landOf.set(id, land)); });
    // 世界地圖：陸地設了 shape（asia、europe…）就照真實的洲輪廓長；輪廓大小配合這塊陸地要放的格子數
    if (PI.continentMask) lands.forEach(land => {
      if (!land.def.shape) return;
      const tree = id => PI.SIGN_ON_LAND && Object.values(PI.KNOWLEDGE || {}).some(K => K.chapter === id) ? 1 : 0;
      const n = land.def.chapters.reduce((s, id) => { const ch = chapterOf(id); if (!ch) return s;
        const u = PI.UNITS.filter(x => x.chapter === id).length; return s + u + Math.max((ch.estimate || 0) - u, 0) + tree(id); }, 0);
      land.mask = PI.continentMask(land.def.shape, n);
    });
    PI.CHAPTERS.forEach(ch => {
      const isl = makeIsland(ch);
      const units = PI.UNITS.filter(u => u.chapter === ch.id);
      // PI.SIGN_ON_LAND（世界地圖用）：告示牌不另外長一座小島，而是在這一章區塊的正中間保留一格給它。
      // 這格最先放，所以會在章節的中心；它不是預留格（不會被新單元填掉）、不算進度、也不能挑戰。
      const hasTree = PI.SIGN_ON_LAND && Object.values(PI.KNOWLEDGE || {}).some(K => K.chapter === ch.id);
      const signCell = hasTree ? placeCell(isl, { id: `sign:${ch.id}` }) : null;
      if (signCell) { signCell.isSign = true; signCell.isStart = false; isl.signCell = signCell; }
      units.forEach(u => placeCell(isl, { id: `u:${u.id}`, unit: u, group: u.group }));
      if (signCell && isl.cells[1]) isl.cells[1].isStart = true;
      const slots = Math.max((ch.estimate || 0) - units.length, 0);
      for (let i = 0; i < slots; i++) placeCell(isl, { id: `s${ch.id}-${units.length + i}` });
      isl.unitCount = units.length; isl.slotCount = slots;
      computeCoast(isl);
      landOf.get(ch.id).regions.push(isl);
    });
  }

  /* ================= 繪製 ================= */
  let titleBoxes = {}, borderLayer, hl, hov, litRing, svg, world, mapEl, stage, sea, decorLayer, terrainLayer, cellLayer, labelLayer, titleLayer, treeLayer, onSelect = () => {}, onSelectIsland = () => {}, onOpenTree = () => {}, selected = null, focusCh = null;
  let grpBoxes = [];   // 全部島共用的名牌範圍（世界座標），連相鄰島的名牌也不會疊在一起
  const CH = PI.ART.chunkSize;
  const decorChunks = new Map();   // 海上裝飾：區塊 → 群組（需要時才產生）
  const view = { x: 0, y: 0, k: 1 };
  let HEX_PATH, SHINE_PATH, RING_PATH;
  const measure = document.createElement("canvas").getContext("2d");

  /* 圓角六角形（與 Penpot 的 hex-rounded 同形狀） */
  function hexPath(rad, corner) {
    const P = []; for (let i = 0; i < 6; i++) { const a = Math.PI / 180 * (60 * i - 90); P.push([rad * Math.cos(a), rad * Math.sin(a)]); }
    const toward = (a, b, t) => { const L = Math.hypot(b[0] - a[0], b[1] - a[1]); return [a[0] + (b[0] - a[0]) * t / L, a[1] + (b[1] - a[1]) * t / L]; };
    let d = "";
    for (let i = 0; i < 6; i++) {
      const p0 = P[(i + 5) % 6], p1 = P[i], p2 = P[(i + 1) % 6];
      const a = toward(p1, p0, corner), b = toward(p1, p2, corner);
      d += (i ? " L" : "M") + a.map(v => v.toFixed(2)).join(",") + " Q" + p1.map(v => v.toFixed(2)).join(",") + " " + b.map(v => v.toFixed(2)).join(",");
    }
    return d + " Z";
  }

  function init(container, opts) {
    onSelect = opts.onSelect || onSelect;
    onSelectIsland = opts.onSelectIsland || onSelectIsland;
    onOpenTree = opts.onOpenTree || onOpenTree;
    mapEl = container;
    // 舞台：海水與地圖放在同一層。拖曳、縮放時只移動這一層（交給 GPU），停下來才重畫地圖內容
    stage = document.createElement("div"); stage.className = "map-stage";
    sea = document.createElement("div"); sea.className = "map-sea";
    sea.style.backgroundImage = `url("${PI.ART.seaTile.src}")`;
    HEX_PATH = hexPath(R + 0.8, 0);   // 格子不做圓角、稍微放大一點點：格線透明時，相鄰格子之間不會露出縫或小三角
    SHINE_PATH = hexPath(R - PI.MAP.cell.locked.lineWidth / 2, PI.MAP.corner);
    RING_PATH = hexPath(R * 0.62, 6);

    svg = el("svg", { class: "map-svg", role: "img", "aria-label": "藥理學群島地圖" });
    world = el("g", { class: "map-world" });
    decorLayer = el("g", { class: "layer-decor", "aria-hidden": "true" });    // 海上裝飾
    terrainLayer = el("g", { class: "layer-terrain" });                      // 島嶼地形與海岸線
    cellLayer = el("g", { class: "layer-cells" });                           // 六角格
    treeLayer = el("g", { class: "layer-trees" });                           // 知識樹（每座島一棵）
    labelLayer = el("g", { class: "layer-labels" });                         // 小分類名牌
    titleLayer = el("g", { class: "layer-titles" });
    borderLayer = el("g", { class: "layer-borders", "pointer-events": "none" });   // 小分類交界線：在所有名牌底下（世界地圖多章共用一塊陸地時，別章的框線才不會壓到這章的名牌）                         // 章節標記：放在所有島的名牌上面，才不會被別座島的名牌壓到
    hl = el("path", { class: "sel-ring", d: HEX_PATH, fill: "none", "stroke-width": 6, "pointer-events": "none" });   // 選取外框
    hov = el("path", { class: "hover-hex", d: SHINE_PATH, "pointer-events": "none" });   // 滑鼠所在格子的高亮（全地圖共用一個）
    hov.style.display = "none";
    litRing = el("path", { class: "grp-lit-ring", fill: "none", "pointer-events": "none" });   // 點名牌時圈住整個分類的外框線
    litRing.style.display = "none";
    world.append(decorLayer, terrainLayer, cellLayer, hov, borderLayer, treeLayer, labelLayer, titleLayer, litRing, hl);
    svg.appendChild(world);
    stage.append(sea, svg);
    container.appendChild(stage);

    buildWorld();
    lands.forEach(land => { land.g = el("g", { class: "land-terrain", "data-land": land.id }); terrainLayer.appendChild(land.g); });
    grpBoxes = [];
    islands.forEach(isl => {
      isl.g.cells = el("g", { class: "island-g island-cells" });
      isl.g.label = el("g", { class: "island-g" });
      isl.g.title = el("g", { class: "island-g" });
      isl.g.border = el("g", { class: "island-g" });
      cellLayer.appendChild(isl.g.cells); borderLayer.appendChild(isl.g.border); labelLayer.appendChild(isl.g.label); titleLayer.appendChild(isl.g.title);
      isl.cells.forEach(drawCell); drawLabel(isl);
    });
    islands.forEach(drawLabel);   // 再畫一次名牌：第一輪時後面幾座島的章節牌子還沒算出來，前面的島的名牌會壓到它們
    layout();   // 決定位置，並畫出每塊陸地的地形

    svg.addEventListener("focusin", e => { const g = e.target.closest?.(".cell"); if (g) placeRing(g.dataset.id); });
    svg.addEventListener("pointerover", e => { const g = e.target.closest?.(".cell"); placeHover(g && g.dataset.status !== "locked" ? g.dataset.id : null); });
    svg.addEventListener("pointerleave", () => placeHover(null));
    svg.addEventListener("focusout", () => placeRing(selected));
    bindPanZoom(container);
    // 待機畫面：放大到第一章的起點格（看得清楚格子和藥名），不是一開始就縮到整張地圖；按「顯示整張地圖」才看全部
    const s0 = cells.find(c => c.isStart && c.chapter === PI.CHAPTERS[0].id) || cells[0];
    if (s0) lastFrame = { b: { minX: s0.x - R * 2, maxX: s0.x + R * 2, minY: s0.y - R * 2, maxY: s0.y + R * 2 }, cap: PI.MAP.startZoom || 1.2 };
    new ResizeObserver(() => { sizeCache = null; frame(lastFrame.b, false, lastFrame.cap); }).observe(container);
    render();
    return cells;
  }

  /* ================= 島嶼地形（六角形組成） =================
     陸地只長在已佔領的格子底下，每一格就是一塊六角形的地；見 drawTerrain。 */
  function drawTerrain(land) {
    /* 島由六角形組成：每一個已佔領的格子就是一塊六角形的地。
       海岸的淺水、浪花、沙灘、土坡也都是同一格放大一點的六角形，疊在一起就是沿著六角格邊緣的海岸線。 */
    const g = land.g; g.textContent = "";
    const C = PI.MAP.coast, P = land.def.palette || { ground: "#B4D69A", light: "#C5E2AA", cliff: "#8CB57A" };
    const all = land.regions.flatMap(r => r.cells);
    const occ = all.filter(c => PI.state.statusOf(c) === "occupied");
    // 世界地圖：還沒佔領的陸地也先畫成一片淺灘（像地圖上未探索的區域），整塊大陸的輪廓一眼看得出來
    if (PI.SIGN_ON_LAND && all.length) {
      const V0 = [...Array(6)].map((_, i) => { const a = Math.PI / 180 * (60 * i - 90); return [Math.cos(a), Math.sin(a)]; });
      const ghost = r => all.map(c => V0.map(([vx, vy], i) => (i ? "L" : "M") + (c.x + r * vx).toFixed(1) + "," + (c.y + r * vy).toFixed(1)).join("") + "Z").join("");
      g.append(el("path", { d: ghost(R * 1.45), fill: C.shallow, "fill-opacity": .45, class: "t-ghost" }),
               el("path", { d: ghost(R * 1.06), fill: P.light || "#C5E2AA", "fill-opacity": .32, class: "t-ghost" }));
    }
    if (!occ.length) {
      // 世界地圖有畫淺灘：範圍用整塊陸地（畫面外才會被拿下來）；單科頁面沒有地形就沒有範圍
      if (PI.SIGN_ON_LAND && all.length) { const ax = all.map(c => c.x), ay = all.map(c => c.y), p0 = R * 1.6;
        land.bounds = { minX: Math.min(...ax) - p0, minY: Math.min(...ay) - p0, maxX: Math.max(...ax) + p0, maxY: Math.max(...ay) + p0 }; }
      else land.bounds = null;
      land.groundEls = null; return;
    }
    const xs = occ.map(c => c.x), ys = occ.map(c => c.y), pad = R * 1.8;
    land.bounds = { minX: Math.min(...xs) - pad, minY: Math.min(...ys) - pad, maxX: Math.max(...xs) + pad, maxY: Math.max(...ys) + pad + 24 };
    const V = [...Array(6)].map((_, i) => { const a = Math.PI / 180 * (60 * i - 90); return [Math.cos(a), Math.sin(a)]; });
    const hexes = r => occ.map(c => V.map(([vx, vy], i) => (i ? "L" : "M") + (c.x + r * vx).toFixed(1) + "," + (c.y + r * vy).toFixed(1)).join("") + "Z").join("");
    const shape = (r, fill, op, dy = 0, cls) => el("path", { d: hexes(r), fill, "fill-opacity": op, transform: dy ? `translate(0,${dy})` : "", class: `t-${cls}` });

    // 海岸外的礁石：挑幾個「旁邊還是海」的格子，在海那一側放一顆
    const seed = land.regions[0].chapter, rocks = PI.ART.decor.filter(d => d.kind === "rock"), decoImgs = [];
    const taken = new Set(occ.map(c => `${Math.round(c.x)},${Math.round(c.y)}`));
    const edge = [];
    occ.forEach(c => V.forEach(([vx, vy], k) => {
      const a = Math.PI / 180 * (60 * k - 60), nx = c.x + Math.cos(a) * SQ3 * R, ny = c.y + Math.sin(a) * SQ3 * R;
      if (!occ.some(o => Math.hypot(o.x - nx, o.y - ny) < R)) edge.push({ c, a });
    }));
    const nRock = Math.min(edge.length, 2 + Math.floor(noise(seed, 5, 1) * 3));
    for (let i = 0; i < nRock; i++) {
      const e = edge[Math.floor(noise(seed, i, 17) * edge.length)], d = rocks[Math.floor(noise(seed, i, 3) * rocks.length)];
      const x = e.c.x + Math.cos(e.a) * R * 1.75, y = e.c.y + Math.sin(e.a) * R * 1.75;
      decoImgs.push(el("image", { href: d.src, x: (x - d.w / 2).toFixed(1), y: (y - d.h / 2).toFixed(1), width: d.w, height: d.h, class: "decor" }));
    }

    g.append(shape(R * 1.16, C.shadow, .2, 22, "shadow"), shape(R * 1.5, C.shallow, .55, 0, "shallow"), ...decoImgs,
      shape(R * 1.28, C.foam, .85, 0, "foam"), shape(R * 1.16, C.sandShade, 1, 7, "sand-shade"), shape(R * 1.16, C.sand, 1, 0, "sand"),
      shape(R + 1, P.cliff, 1, 9, "cliff"), shape(R + 1, P.ground, 1, 0, "grass"));
    land.groundEls = { cliff: g.querySelector(".t-cliff"), grass: g.querySelector(".t-grass"), inner: null };
    land.frac = null; tintLand(land);
  }
  const mixHex = (a, b, t) => "#" + [0, 2, 4].map(i => Math.round(parseInt(a.substr(i + 1, 2), 16) * (1 - t) + parseInt(b.substr(i + 1, 2), 16) * t).toString(16).padStart(2, "0")).join("");
  function tintLand(land) {
    if (!land.groundEls || !land.groundEls.grass) return;
    const all = land.regions.flatMap(r => r.cells), occ = all.filter(c => PI.state.statusOf(c) === "occupied").length;
    const frac = 1;   // 陸地只長在已佔領的格子底下，所以直接用島的顏色
    if (land.frac !== null && Math.abs(frac - land.frac) < 1e-6) return;
    land.frac = frac;
    const P = land.def.palette || { ground: "#B4D69A", light: "#C5E2AA", cliff: "#8CB57A" }, W = PI.MAP.wild;
    const e = land.groundEls;
    e.cliff.setAttribute("fill", mixHex(W.cliff, P.cliff, frac));
    e.grass.setAttribute("fill", mixHex(W.ground, P.ground, frac));
    if (e.inner) e.inner.setAttribute("fill", mixHex(W.light, P.light, frac));
  }



  // 格子裡的名字：超過格子寬度就截短（中文字比較寬，依實際寬度算）
  function fitName(name, maxW = 86) {
    measure.font = `600 13px ${getComputedStyle(document.body).fontFamily}`;
    if (measure.measureText(name).width <= maxW) return name;
    let s = name;
    while (s.length > 1 && measure.measureText(s + "…").width > maxW) s = s.slice(0, -1);
    return s + "…";
  }
  function drawCell(c) {
    const g = el("g", { class: "cell", transform: `translate(${c.lx.toFixed(1)},${c.ly.toFixed(1)})`, "data-id": c.id, role: "button" });
    // 每格只有一個六角形；可挑戰的虛線圈與已佔領的旗子，等狀態需要時才加（見 render）
    g.appendChild(el("path", { class: "cell-hex", d: HEX_PATH }));   // 填色與外框由 render 依狀態設定
    if (!c.unit) { g.classList.add("is-slot"); g.removeAttribute("role"); g.setAttribute("aria-hidden", "true"); }   // 預留格：不能點
    if (c.isSign) g.classList.add("is-sign-cell");   // 告示牌的那一格（世界地圖）：底下畫成草地，告示牌立在上面
    c.st = null;
    if (c.unit) {
      const t = el("text", { class: "cell-name", y: 34 });
      t.textContent = fitName(c.unit.short || c.unit.name);
      g.appendChild(t);
    }
    c.el = g;
    c.island.g.cells.appendChild(g);
  }

  // 章節標記：島的上方一塊牌子（章節徽章＋名稱），縮小地圖時牌子維持可讀的大小
  function drawLabel(isl) {
    const ch = chapterOf(isl.chapter), cat = catOf(ch.cat);
    const g = isl.g.label; g.textContent = ""; isl.g.title.textContent = ""; isl.g.border.textContent = "";
    let x = isl.coast.cx, y = isl.coast.minY + R * 0.35;
    if (isl.signPos && !isl.shared) { x = isl.signPos.x - isl.origin.x; y = isl.signPos.y - isl.origin.y - R * 1.25; }   // 有告示牌島：章節牌子放在告示牌上面
    else
    if (isl.shared && isl.cells.length) {   // 主島：牌子放在這一章的中心附近（各章的牌子才不會擠在一起）
      x = isl.cells.reduce((s, c) => s + c.lx, 0) / isl.cells.length;
      y = isl.cells.reduce((s, c) => s + c.ly, 0) / isl.cells.length - R * 0.9;
    }
    const lab = el("g", { class: "island-label" + (isl.shared ? " on-shared" : ""), "data-island": isl.chapter, transform: `translate(${x.toFixed(1)},${y.toFixed(1)})`, tabindex: 0, role: "button", "aria-label": `第 ${ch.id} 章 ${ch.name}` });
    const inner = el("g", { class: "label-inner" });
    measure.font = `700 17px ${getComputedStyle(document.body).fontFamily}`;
    const w = Math.ceil(measure.measureText(ch.name).width) + 62;
    // 章節牌子的範圍（世界座標）：分類名牌要避開，不然會被蓋在牌子底下（牌子畫在最上層）
    titleBoxes[isl.chapter] = { 0: x - w / 2 - 6 + isl.origin.x, 1: x + w / 2 + 6 + isl.origin.x, 2: y - 24 + isl.origin.y, 3: y + 24 + isl.origin.y };
    inner.appendChild(el("rect", { class: "label-shadow", x: -w / 2, y: -19, width: w, height: 42, rx: 21 }));   // 簡單的底影，不用濾鏡
    inner.appendChild(el("rect", { class: "label-bg", x: -w / 2, y: -21, width: w, height: 42, rx: 21 }));
    inner.appendChild(el("circle", { cx: -w / 2 + 21, cy: 0, r: 14, fill: cat.tint, stroke: cat.color, "stroke-width": 2.5 }));
    const num = el("text", { class: "label-num", x: -w / 2 + 21, y: 1 }); num.textContent = ch.no ?? ch.id;
    const name = el("text", { class: "label-name", x: -w / 2 + 43, y: 1 }); name.textContent = ch.name;
    inner.append(num, name);
    lab.appendChild(inner);
    if (PI.GROUP_REGIONS) drawGroups(isl, g);   // 小分類的交界線與名牌（畫在章節牌子底下）
    isl.g.title.appendChild(lab);
    isl.labelInner = inner;
    isl.labelG = lab;
  }

  /* ---------- 小分類（unit.group）：交界線＋好萊塢招牌式的名牌 ----------
     只在科目檔設定 PI.GROUP_REGIONS = true 時畫（目前是生藥頁）。
     交界線：相鄰兩格屬於不同小分類（或一邊是預留格）時，沿著共用的那條六角形邊畫線；靠海的邊不畫。
     名牌：每一類在自己區塊最上面一排的上緣，白色窄長的大寫字、每個字等寬排開，像山坡上的 HOLLYWOOD。 */
  // 名牌字（和格子藥名同一個字型）每個字的寬度：用 canvas 量，結果以字級 1 為單位快取起來
  const glyphCache = new Map(); let glyphCtx = null;
  function glyphW(ch) {
    if (glyphCache.has(ch)) return glyphCache.get(ch);
    if (!glyphCtx) { glyphCtx = document.createElement("canvas").getContext("2d");
      glyphCtx.font = `600 100px ${getComputedStyle(document.documentElement).getPropertyValue("--font") || "sans-serif"}`; }
    const w = glyphCtx.measureText(ch).width / 100 || (ch.charCodeAt(0) > 0x2E00 ? 1 : 0.62);
    glyphCache.set(ch, w); return w;
  }
  function drawGroups(isl, g) {
    const lines = el("g", { class: "grp-borders", "pointer-events": "none" });
    let d = "", dSub = "";   // d：上層分類之間的交界（土黃色）；dSub：同一個上層分類裡、子分類之間的交界（第三層小標，另一個顏色）
    isl.cells.forEach(c => { if (!c.group) return; DIRS.forEach(([dq, dr]) => {
      const n = isl.occ.get(`${c.q + dq},${c.r + dr}`);
      if (n && n.group === c.group) return;          // 同一類：內部邊不畫
      if (n && n.group && c.id > n.id) return;        // 兩個分類的共用邊只畫一次（由 id 小的那格畫）
      // 朝海的外緣(!n)、朝未分類格、朝不同分類：都要畫，每一類才會完整框起來、不破洞
      const nx = c.lx + R * SQ3 * (dq + dr / 2), ny = c.ly + R * 1.5 * dr;   // 鄰格中心（不管有沒有格子）
      const mx = (c.lx + nx) / 2, my = (c.ly + ny) / 2, vx = nx - c.lx, vy = ny - c.ly, L = Math.hypot(vx, vy);
      const px = -vy / L * R / 2, py = vx / L * R / 2;   // 共用邊：垂直於兩格中心連線、長度 R
      const seg = `M${(mx + px).toFixed(1)},${(my + py).toFixed(1)}L${(mx - px).toFixed(1)},${(my - py).toFixed(1)}`;
      if (n && n.group && topOf(n.group) === topOf(c.group)) dSub += seg; else d += seg;
    }); });
    lines.append(el("path", { d, class: "grp-border-shadow" }), el("path", { d, class: "grp-border" }));
    if (dSub) lines.append(el("path", { d: dSub, class: "grp-border-shadow" }), el("path", { d: dSub, class: "grp-border grp-border-sub" }));
    isl.g.border.appendChild(lines);   // 交界線放在獨立的圖層（在所有名牌底下）
    // 名牌：每個小分類＋它的上層分類（第三層小標）；上層自己沒有格子時，名牌放在整個上層區塊上
    const groups = [...new Set(isl.cells.flatMap(c => c.group ? [topOf(c.group), c.group] : []))];
    // 格子少的小分類先放名牌（能放的位置少，最容易被擠到別人家）；格子多的大區塊後放，位置多比較好找
    const sizeOf = g => isl.cells.filter(c => c.group && (c.group === g || topOf(c.group) === g)).length;
    groups.sort((a, b) => sizeOf(a) - sizeOf(b));
    const FS0 = 20, MAXW = 270;   // 字級、名牌最寬像素（超過就整排等比縮小）
    // 名牌字體（Bebas Neue…）只有拉丁字母，中文字會 fallback 到系統字型、比較寬，要給比較寬的位，不然會疊在一起
    // 中文字給 1.2 個字寬（fallback 字型比 1 個字寬還寬，原本 1.02 會黏在一起）；英數字也多留一點字距
    const advOf = (ch, fs) => ch === " " ? fs * 0.36 : glyphW(ch) * fs + fs * 0.08;   // 每個字實際的寬度＋一點字距（名牌字型和藥名一樣，是等比字，I 窄、M 寬）
    // 地圖名牌只留重點：拿掉「類衍生物／衍生物／類藥物／之衍生物」這種贅字（分類本身的 group 字串不變）
    // 科目檔可以用 PI.GROUP_LABELS 指定比較短的名牌字（完整名稱仍用在提示、知識樹）
    const labelOf = name => ((PI.GROUP_LABELS || {})[name] || name.replace(/\s*(類衍生物|類藥物|之衍生物|衍生物)\s*$/, "").trim() || name).toUpperCase();
    const ox = isl.origin.x, oy = isl.origin.y;
    grpBoxes = grpBoxes.filter(b => b.ch !== isl.chapter);   // 重畫這座島時先移除它自己舊的名牌框
    groups.forEach(name => {
      let mine = isl.cells.filter(c => c.group === name);
      if (!mine.length) mine = isl.cells.filter(c => c.group && topOf(c.group) === name);
      // 第三層小標（子分類）：字小一號、換顏色（和子分類的藍綠色框線同一色系）
      const isSub = topOf(name) !== name, F0 = isSub ? 15 : FS0;
      const letters = labelOf(name).split("");
      const raw = letters.reduce((s, ch) => s + advOf(ch, F0), 0);
      const scale0 = Math.min(1, Math.max(0.6, MAXW / raw));   // 太長就等比縮，但字級不低於 0.6
      let fs, total;
      // 名牌放在這一類某一排的上緣（從最上面一排開始試）
      const rows = [...new Set(mine.map(c => Math.round(c.ly)))].sort((a, b) => a - b);
      let cx, y;
      // 候選位置：每一排的上緣，再來每一排的下緣（只有一兩格的小分類常常上面已經有別的名牌）；都擠到時再左右挪一點試試
      // 名牌只放在格子的上下緣（格子交界線上），不壓到格子中間的藥名；
      // 先試整排置中，再左右挪，再試每一格自己的上下緣；都不行才退到格子中間（最後手段）
      const base = [...rows.map(ry => [ry, -R * 0.4]), ...rows.slice().reverse().map(ry => [ry, R * 0.98])];
      const cands = [0, 0.6, -0.6, 1.2, -1.2, 1.8, -1.8, 2.4, -2.4, 3, -3].flatMap(sx => base.map(([ry, dy]) => [ry, dy, sx * R]))
        // 每一格自己的上下緣，以及再往外一排的交界線，左右也挪一點（周圍名牌很擠時才用得到）
        .concat(mine.flatMap(c => [-R * 0.4, R * 0.98, -R * 1.9, R * 2.48].flatMap(dy => [0, R * 0.9, -R * 0.9].map(sx => [Math.round(c.ly), dy, null, c.lx + sx]))))
        .concat(mine.map(c => [Math.round(c.ly), R * 0.35, null, c.lx]));
      // 每個候選位置和已放好的名牌重疊多少；完全不重疊就用，都會重疊就挑重疊最少的（不再直接退回第一個位置）
      // 同一座島的名牌重疊算重（一定避開）；別章的名牌只算輕一點——主島上別章的名牌框可能是排版移動前留下來的舊位置，
      // 算太重的話這一章的名牌會被擠到離自己的藥很遠、甚至疊到自己島上的名牌
      // 效能：只拿這一類附近的名牌框／章節牌子框來比（候選位置都在這一類格子周圍幾格內，遠的框重疊一定是 0，結果不變）。
      // 世界地圖有上千個名牌框，原本每個候選位置都要掃全部的框，載入要二十幾秒。
      const mx0 = Math.min(...mine.map(c => c.lx)) + ox - MAXW / 2 - R * 5, mx1 = Math.max(...mine.map(c => c.lx)) + ox + MAXW / 2 + R * 5;
      const my0 = Math.min(...mine.map(c => c.ly)) + oy - R * 4, my1 = Math.max(...mine.map(c => c.ly)) + oy + R * 4;
      const nearBox = b => b && b[1] >= mx0 && b[0] <= mx1 && b[3] >= my0 && b[2] <= my1;
      const localBoxes = grpBoxes.filter(nearBox), localTitles = Object.values(titleBoxes).filter(nearBox);
      // 兩個框重疊的面積；框用 [左, 右, 上, 下]。用一般 for 迴圈加總（候選位置 × 名牌框數量很大，reduce 太慢）
      const area = (box, list) => { let s = 0; for (let i = 0; i < list.length; i++) { const b = list[i];
        const w = Math.min(box[1], b[1]) - Math.max(box[0], b[0]); if (w <= 0) continue;
        const h = Math.min(box[3], b[3]) - Math.max(box[2], b[2]); if (h > 0) s += w * h; } return s; };
      const ownBoxes = localBoxes.filter(b => b.ch === isl.chapter), otherBoxes = localBoxes.filter(b => b.ch !== isl.chapter);
      const titleHit = box => area(box, localTitles);   // 壓到章節牌子：和同島名牌一樣硬性避開
      const overlap = (box, own = true) => area(box, own ? ownBoxes : otherBoxes);
      // 每個候選位置打分數，挑最低的：
      //   1. 和別的名牌真的疊到 → 重罰（一定避開）
      //   2. 離這一類的藥越遠越扣分（名牌要貼著自己的藥）
      //   3. 留白邊距碰到別的名牌 → 小扣分（擠一點沒關係）
      // 名牌橫跨的範圍裡，有幾格是自己這一類的：越多越好（名牌壓在自己的格子交界上，而不是別類的）
      // 先用原本的字級找位置；找不到「貼著自己的藥又不疊到別人」的位置，就把字縮小一點再找（寧可小一點，也不要跑到別人家）
      let best = null;
      for (const shrink of [1]) {   // 和生藥頁一樣：名牌字都一樣大，不縮小（縮小的名牌大小不一很亂）
        fs = F0 * scale0 * shrink; total = raw * scale0 * shrink;
        let least = Infinity, pick = null;
      for (const [ry, dy, sx, cellX] of cands) {
        const row = mine.filter(c => Math.round(c.ly) === ry);
        const x0 = cellX != null ? cellX : row.reduce((s, c) => s + c.lx, 0) / row.length + sx, y0 = ry + dy;
        const box = [x0 - total / 2 - 24 + ox, x0 + total / 2 + 24 + ox, y0 - fs * 1.1 + oy, y0 + fs * 0.6 + oy];
        const tight = [x0 - total / 2 + ox, x0 + total / 2 + ox, y0 - fs + oy, y0 + fs * 0.3 + oy];
        // real：同島（硬性避開）；other：別章（只輕扣分）。世界地圖最後那一輪所有框都是真實位置，別章也硬性避開
        const other = overlap(tight, false), real = overlap(tight) + titleHit(tight) + (PI.SIGN_ON_LAND ? other : 0);
        const near = Math.min(...mine.map(c => Math.hypot(x0 - c.lx, y0 - c.ly)));
        const under = mine.filter(c => Math.abs(c.lx - x0) < total / 2 + R * 0.4 && Math.abs(c.ly - y0) < R * 1.2).length;
        // 離自己的藥超過一格半就重罰：名牌寧可小擠一點，也不要跑到別類的區塊
        const far = Math.max(0, near - R * 0.9);
        const cost = real * 1e6 + other * 3 + near * 20 + far * 5000 - under * R * 6 + overlap(box) * 0.02;
        if (cost < least) { least = cost; pick = { cx: x0, y: y0, fs, total, ok: !real && near <= R * 0.95, cost }; }
      }
        if (!best || (pick.ok && !best.ok) || (pick.ok === best.ok && pick.cost < best.cost)) best = pick;
        if (pick.ok) break;
      }
      cx = best.cx; y = best.y; fs = best.fs; total = best.total;
      // 每個字的中心 x（相對名牌中心），依中英文各自的寬度累加
      let acc = -total / 2; const xs = letters.map(ch => { const a = advOf(ch, fs); const c = acc + a / 2; acc += a; return c; });
      grpBoxes.push({ ch: isl.chapter, 0: cx - total / 2 - 6 + ox, 1: cx + total / 2 + 6 + ox, 2: y - fs * 1.1 + oy, 3: y + fs * 0.6 + oy });
      // 這一類在知識樹裡有內容（item.group）：名牌可以點，打開這一類的機轉
      const kKey = Object.keys(PI.KNOWLEDGE || {}).find(k => PI.KNOWLEDGE[k].chapter === isl.chapter);
      const has = kKey && (PI.KNOWLEDGE[kKey].sections || []).some(sec => (sec.items || []).some(it => [].concat(it.group || (it.unit && (PI.UNITS.find(u => u.id === it.unit) || {}).group) || []).includes(name)))
        || PI.UNITS.some(u => u.chapter === isl.chapter && u.type === "topic" && u.group === name);   // 引用格子的卡片、這一類的通論格子也算
      // 名牌一律可點：有機轉的打開知識樹，其餘點一下「圈出這一類的藥」
      const attrs = { class: "grp-sign" + (isSub ? " grp-sign-sub" : "") + (has ? " k-tree" : ""), "data-group": name, "data-ch": String(isl.chapter), tabindex: 0, role: "button",
        "aria-label": has ? `${name}：打開這一類的機轉` : `${name}：圈出這一類的藥`, transform: `translate(${cx.toFixed(1)},${y.toFixed(1)})` };
      if (has) attrs["data-tree"] = kKey;
      const sign = el("g", attrs);
      // 世界地圖整理名牌用：字的範圍（世界座標）、章節、優先順序（大分類＞子分類，格子多的優先）
      sign.__box = [cx - total / 2 + ox, cx + total / 2 + ox, y - fs + oy, y + fs * 0.3 + oy];
      sign.__ch = isl.chapter; sign.__pri = (isSub ? 0 : 1e4) + sizeOf(name);
      // 滑鼠移到名牌上（或鍵盤選到）：金黃色框框出這一類的藥（大分類連子分類一起）
      sign.addEventListener("pointerenter", () => hoverGroup(isl.chapter, name));
      sign.addEventListener("pointerleave", unhoverGroup);
      sign.addEventListener("focus", () => hoverGroup(isl.chapter, name));
      sign.addEventListener("blur", unhoverGroup);
      const tip = el("title"); tip.textContent = has ? `${name}・點一下看這一類的機轉` : `${name}・點一下圈出這一類的藥`;
      sign.append(tip, el("rect", { class: "grp-hit", x: -total / 2 - 10, y: -fs - 4, width: total + 20, height: fs + 14, rx: 6 }));
      letters.forEach((ch, i) => {
        if (ch === " ") return;
        const x = xs[i].toFixed(1);
        const sh = el("text", { class: "grp-letter-shadow", x: (+x + 1).toFixed(1), y: 2, style: `font-size:${fs.toFixed(1)}px` }), t = el("text", { class: "grp-letter", x, y: 0, style: `font-size:${fs.toFixed(1)}px` });
        sh.textContent = t.textContent = ch;
        sign.append(sh, t);
      });
      g.appendChild(sign);
    });
  }

  /* ---------- 世界地圖：疊到的名牌先藏起來 ----------
     由優先順序高的名牌先放（大分類、格子多的優先），和已經顯示的名牌疊到就藏起來。
     正在看的章節（左邊選的章節，或點到的格子所在的章節）名牌全部顯示，蓋過別章的名牌。 */
  let declutterFor;
  function declutter(force) {
    if (!PI.SIGN_ON_LAND) return;
    const active = focusCh != null ? focusCh : (selected && cellById.get(selected) ? cellById.get(selected).chapter : null);
    if (!force && active === declutterFor) return;
    declutterFor = active;
    const list = allGroupSigns().filter(s => s.__box)
      .sort((a, b) => ((b.__ch === active) - (a.__ch === active)) || (b.__pri - a.__pri));
    const shown = [];
    list.forEach(sg => {
      const A = sg.__box;
      const hit = sg.__ch !== active && shown.some(B => Math.min(A[1], B[1]) - Math.max(A[0], B[0]) > 2 && Math.min(A[3], B[3]) - Math.max(A[2], B[2]) > 4);
      sg.classList.toggle("is-crowded", hit);
      if (!hit) shown.push(A);
    });
  }

  /* ---------- 群島名稱：同一個 cluster 的島上方放一個總名稱（PI.CLUSTERS），字體和小分類名牌一樣、但是黑字、比較大 ---------- */
  let clusterLayer = null;
  const ringCenters = new Map();   // 環狀群島 id → 中心點
  const CL_FS = 72, clAdv = ch => ch === " " ? CL_FS * 0.32 : (ch.charCodeAt(0) > 0x2E00 ? CL_FS * 1.02 : CL_FS * 0.56);
  const clLines = name => name.split("\n").map(t => ({ t, w: t.split("").reduce((s, ch) => s + clAdv(ch), 0) }));
  function clusterTitleBox(name) { const ls = clLines(name); return { hw: Math.max(0, ...ls.map(l => l.w)) / 2, hh: ls.length * CL_FS * 1.2 / 2 }; }
  function drawClusterLabels() {
    const names = PI.CLUSTERS || {}, boxes = [];
    if (!clusterLayer) { clusterLayer = el("g", { class: "layer-clusters" }); labelLayer.appendChild(clusterLayer); }
    clusterLayer.textContent = "";
    Object.entries(names).forEach(([id, name]) => {
      const isls = islands.filter(isl => (landOf.get(isl.chapter) || { def: {} }).def.cluster === id && isl.cells.length);
      if (!isls.length) return;
      const minX = Math.min(...isls.map(i => i.bounds.minX)), maxX = Math.max(...isls.map(i => i.bounds.maxX));
      const minY = Math.min(...isls.map(i => i.bounds.minY));
      const fs = CL_FS, ls = clLines(name), ring = ringCenters.get(id), LH = fs * 1.2;
      const total = Math.max(...ls.map(l => l.w)), cx = ring ? ring.x : (minX + maxX) / 2;
      const y0 = ring ? ring.y - (ls.length - 1) * LH / 2 + fs * 0.35 : minY - R * 1.2;
      const g = el("g", { class: "cluster-sign", transform: `translate(${cx.toFixed(1)},${y0.toFixed(1)})`, "aria-hidden": "true" });
      ls.forEach((line, li) => {
        let acc = -line.w / 2;
        line.t.split("").forEach(ch => { const a = clAdv(ch), x = (acc + a / 2).toFixed(1), yy = li * LH; acc += a; if (ch === " ") return;
          const sh = el("text", { class: "cluster-letter-shadow", x: (+x + 2.5).toFixed(1), y: yy + 3.5, "font-size": fs }), tx = el("text", { class: "cluster-letter", x, y: yy, "font-size": fs });
          sh.textContent = tx.textContent = ch; g.append(sh, tx); });
      });
      clusterLayer.appendChild(g);
      boxes.push({ minX: cx - total / 2 - R, maxX: cx + total / 2 + R, minY: y0 - fs * 1.2, maxY: y0 + (ls.length - 1) * LH + R });
    });
    return boxes;
  }

  /* ---------- 知識告示牌：每一章一個，自己是一座一格大的小島（不放格子、不出格子的題） ----------
     哪些章節有告示牌、內容是什麼，都在 js/knowledge.js（或各科目的 js/subjects/*.js）。
     位置：緊靠在這一章的島邊（貼著最外圈的格子），離起點格越近越好；不壓到任何格子，和其他告示牌島至少隔一格海。
     放好之後，這一章的起點格改成緊貼告示牌的那一格。
     點告示牌島打開知識面板。 */
  const trees = new Map();   // 知識樹 id → { chapter, x, y, g }
  const ringOffsets = k => { const out = []; for (let q = -k; q <= k; q++) for (let r = -k; r <= k; r++) if (hexDist(q, r) === k) out.push([q, r]); return out; };
  function placeTrees() {
    const D = SQ3 * R, used = [];
    Object.entries(PI.KNOWLEDGE || {}).forEach(([key, K]) => {
      const isl = islandOf.get(K.chapter);
      if (!isl || !isl.cells.length) return;
      const start = isl.cells.find(c => c.isStart) || isl.cells[0];
      if (isl.signCell) {   // 告示牌立在章節中心保留的那一格上，不用找海上的空位、也不畫小島
        const pos = { x: isl.signCell.x, y: isl.signCell.y };
        let t = trees.get(key);
        if (!t) { t = { g: drawTree(key, K), land: el("g", { class: "k-tree k-islet", "data-tree": key }) }; terrainLayer.appendChild(t.land); treeLayer.appendChild(t.g); trees.set(key, t); }
        Object.assign(t, { chapter: K.chapter, x: pos.x, y: pos.y });
        t.g.setAttribute("transform", `translate(${pos.x.toFixed(1)},${pos.y.toFixed(1)})`);
        isl.signPos = pos;
        return;
      }
      const others = cells.filter(c => Math.abs(c.x - start.x) < D * 14 && Math.abs(c.y - start.y) < D * 14);
      let pos = null;
      for (let k = 1; k <= 6 && !pos; k++) {
        const offs = ringOffsets(k); let best = Infinity;
        isl.cells.forEach(c => offs.forEach(([dq, dr]) => {
          const [ox, oy] = toXY(dq, dr), x = c.x + ox, y = c.y + oy;
          if (others.some(o => Math.hypot(o.x - x, o.y - y) < D - 1)) return;   // 不壓到格子（可以緊貼）
          if (used.some(u => Math.hypot(u.x - x, u.y - y) < 2 * D - 1)) return;
          // 越靠近起點格越好；獨立島的上方是章節牌子，避開
          const s = Math.hypot(x - start.x, y - start.y) + (!isl.shared && y < isl.bounds.minY + R * 2.2 ? 3 * D : 0) + noise(Math.round(x), Math.round(y), 7) * 0.2 * D;
          if (s < best) { best = s; pos = { x, y }; }
        }));
      }
      if (!pos) return;
      used.push(pos);
      // 起點格換成「緊貼告示牌島」的那一格（這一章的格子裡，離原本起點最近的）：一開始可挑戰的格子就在告示牌旁邊
      const hasUnits = isl.cells.some(c => c.unit);   // 有正式內容的章節：起點一定要是有題目的格子（預留格不能挑戰）
      const touch = isl.cells.filter(c => Math.hypot(c.x - pos.x, c.y - pos.y) < D + 1 && (c.unit || !hasUnits))
        .sort((a, b) => Math.hypot(a.x - start.x, a.y - start.y) - Math.hypot(b.x - start.x, b.y - start.y));
      if (touch.length && touch[0] !== start) { start.isStart = false; touch[0].isStart = true; }
      const moved = !isl.signPos || isl.signPos.x !== pos.x || isl.signPos.y !== pos.y;
      isl.signPos = pos; if (moved && !isl.shared) drawLabel(isl);   // 主島上各章的告示牌靠得很近，牌子放上去會疊在一起，所以只有獨立的島才搬
      let t = trees.get(key);
      if (!t) {
        // 小島的地畫在地形層（在格子底下，淺水和浪花不會蓋到旁邊的格子）；告示牌畫在格子上面
        const P = (landOf.get(K.chapter) || { def: {} }).def.palette || { ground: "#B4D69A", light: "#C5E2AA", cliff: "#8CB57A" };
        const land = el("g", { class: "k-tree k-islet", "data-tree": key }); land.append(...isletLand(P));
        t = { g: drawTree(key, K), land }; terrainLayer.appendChild(land); treeLayer.appendChild(t.g); trees.set(key, t);
      }
      t.land.setAttribute("transform", `translate(${pos.x.toFixed(1)},${pos.y.toFixed(1)})`);
      Object.assign(t, { chapter: K.chapter, x: pos.x, y: pos.y });
      t.g.setAttribute("transform", `translate(${pos.x.toFixed(1)},${pos.y.toFixed(1)})`);
    });
  }
  // 告示牌島的地：和其他島一樣的海岸層次（淺水、浪花、沙灘、土坡、草地），只有一格
  function isletLand(P) {
    const C = PI.MAP.coast;
    const hex = r => [...Array(6)].map((_, i) => { const a = Math.PI / 180 * (60 * i - 90); return (i ? "L" : "M") + (r * Math.cos(a)).toFixed(1) + "," + (r * Math.sin(a)).toFixed(1); }).join("") + "Z";
    const sh = (r, fill, op, dy = 0) => el("path", { d: hex(r), fill, "fill-opacity": op, transform: dy ? `translate(0,${dy})` : "" });
    return [sh(R * 1.16, C.shadow, .2, 22), sh(R * 1.5, C.shallow, .55), sh(R * 1.28, C.foam, .85), sh(R * 1.16, C.sandShade, 1, 7),
            sh(R * 1.16, C.sand, 1), sh(R + 1, P.cliff, 1, 9), sh(R + 1, P.ground, 1)];
  }
  /* 知識告示牌（原本是樹）：木牌＋中央六角徽章。不同知識分類共用同一個木牌，只換徽章（K.badge，預設分子圖示） */
  const BADGE_ICONS = {
    molecule: () => [   // 分子：苯環＋一個取代基
      el("path", { d: hexPath(5.6, 0), fill: "none", stroke: "#315B43", "stroke-width": 1.6, "stroke-linejoin": "round" }),
      el("path", { d: "M4.85,-2.8 L7.4,-4.3", stroke: "#315B43", "stroke-width": 1.6, "stroke-linecap": "round" }),
      el("circle", { cx: 7.9, cy: -4.6, r: 1.8, fill: "#315B43" }),
      el("circle", { r: 2.2, fill: "none", stroke: "#315B43", "stroke-width": 1.1 })]
  };
  function drawTree(key, K) {
    const title = K.title || chapterOf(K.chapter).name;
    const cat = catOf(chapterOf(K.chapter).cat) || {};
    const g = el("g", { class: "k-tree k-sign", "data-tree": key, tabindex: 0, role: "button", "aria-label": `${title}知識樹：打開背景知識` });
    if (PI.SIGN_ON_LAND) {   // 世界地圖：告示牌改成章節號碼牌（和左邊章節列表的圓形章號同一個樣子），點一下一樣打開告示牌題目
      const ch = chapterOf(K.chapter), no = String(ch.no ?? ch.id).replace(/^.*:/, "");
      const tipN = el("title"); tipN.textContent = `第 ${no} 章 ${ch.name}・告示牌（點一下看題目）`;
      const art = el("g", { class: "k-sign-art k-num-sign" });
      const num = el("text", { class: "k-num", y: 1 }); num.textContent = no;
      art.append(
        el("circle", { class: "k-hit", r: 46 }),
        el("circle", { r: 38, fill: cat.tint || "#E4F1DA", stroke: cat.color || "#7FB069", "stroke-width": 5 }),
        num);
      g.append(tipN, art);
      return g;
    }
    const sign = el("g", { class: "k-sign-art", transform: "translate(0,6) scale(1.3)" });   // 島上只有告示牌
    const tip = el("title"); tip.textContent = `${title}・知識樹（點一下看背景知識）`;
    const badge = el("g", { class: "k-badge", transform: "translate(0,-19)" });
    badge.append(
      el("path", { d: hexPath(13, 3), fill: "#FFF9EE", stroke: cat.color || "#7FB069", "stroke-width": 2.6 }),   // 六角徽章（框色跟著分類）
      el("path", { d: hexPath(9.6, 2), fill: cat.tint || "#E4F1DA", "fill-opacity": .9 }),
      ...(BADGE_ICONS[K.badge] || BADGE_ICONS.molecule)());
    g.append(tip, sign);
    sign.append(
      el("circle", { class: "k-hit", cx: 0, cy: -10, r: 30 }),                                // 滑鼠移上去會出現外圈
      el("ellipse", { cx: 0, cy: 19, rx: 18, ry: 4, fill: "#24372C", "fill-opacity": .1 }),   // 淡淡的影子
      el("rect", { x: -15, y: -6, width: 5, height: 25, rx: 2.5, fill: "#A27A55" }),          // 兩根木樁
      el("rect", { x: 10, y: -6, width: 5, height: 25, rx: 2.5, fill: "#A27A55" }),
      el("rect", { x: -25, y: -38, width: 50, height: 36, rx: 9, fill: "#D6AC7C", stroke: "#9C7350", "stroke-width": 2 }),   // 木牌
      el("path", { d: "M-19,-31 H-9 M12,-9 H19 M-20,-8 H-14", stroke: "#C29466", "stroke-width": 1.6, "stroke-linecap": "round" }),   // 木紋（只畫幾筆）
      badge,
      el("path", { d: "M-19,19 q1,-6 3,-8 M-16,19 q0,-4 -1,-7 M16,19 q-1,-5 -3,-7", stroke: "#7FAE6E", "stroke-width": 2, "stroke-linecap": "round", fill: "none" }));   // 一小撮草
    return g;
  }

  function placeRing(id) {
    const c = id && cellById.get(id);
    if (!c) { hl.style.display = "none"; return; }
    hl.setAttribute("transform", `translate(${c.x.toFixed(1)},${c.y.toFixed(1)})`);
    hl.style.display = "";
  }

  function placeHover(id) {
    const c = id && cellById.get(id);
    if (!c) { hov.style.display = "none"; return; }
    hov.setAttribute("transform", `translate(${c.x.toFixed(1)},${c.y.toFixed(1)})`);
    hov.style.display = "";
  }

  const STATUS_TEXT = { occupied: "已佔領", available: "可挑戰", locked: "未解鎖" };
  const tintQueue = new Set();
  function render() {
    cells.forEach(c => {
      const st = PI.state.statusOf(c);
      const tab = !c.unit || (st === "locked" && focusCh !== c.chapter) ? "-1" : "0";   // 預留格不能點，也不能用 Tab 選到
      if (c.tab !== tab) { c.tab = tab; c.el.setAttribute("tabindex", tab); }
      if (c.st === st) return;   // 狀態沒變就不碰 DOM
      const claimed = c.st && c.st !== "occupied" && st === "occupied";   // 這一次剛佔領（不是載入時）
      if (c.st && (c.st === "occupied") !== (st === "occupied")) queueTerrain(landOf.get(c.chapter));   // 佔領（或清除進度）時重畫這座島的陸地
      c.st = st;
      const g = c.el, hex = g.firstChild, M = PI.MAP.cell;
      g.dataset.status = st;
      const S = M[st];   // 未解鎖、可挑戰：灰米色的未探索地；已佔領：島的顏色（綠色草地等）
      hex.setAttribute("fill", st === "occupied" ? ((landOf.get(c.chapter).def.palette || {}).ground || "#B4D69A") : S.fill);
      hex.setAttribute("fill-opacity", S.opacity);
      hex.setAttribute("stroke", S.line); hex.setAttribute("stroke-opacity", S.lineOpacity); hex.setAttribute("stroke-width", S.lineWidth);
      if (claimed) {   // 佔領動畫：一圈淡淡的光，播完就移除
        const glow = el("path", { class: "claim-glow", d: HEX_PATH, "pointer-events": "none" });
        g.appendChild(glow); setTimeout(() => glow.remove(), 1200);
      }
      const old = g.querySelector(".cell-ring, .cell-flag"); if (old) old.remove();
      if (st === "available") g.insertBefore(el("path", { class: "cell-ring", d: RING_PATH }), hex.nextSibling);
      if (st === "occupied") g.insertBefore(el("path", { class: "cell-flag", d: "M-8,14 L-8,-16 M-8,-16 L14,-9 L-8,-2", fill: "none", "stroke-width": 4, "stroke-linecap": "round", "stroke-linejoin": "round",
      }), hex.nextSibling);
      g.setAttribute("aria-label", `第 ${chapterOf(c.chapter).no ?? c.chapter} 章 ${chapterOf(c.chapter).name}，${c.unit ? c.unit.name : "預留格"}，${STATUS_TEXT[st]}`);
    });
    tintQueue.forEach(tintLand); tintQueue.clear();
    const selCh = window.PI_MERGE_MODE && selected != null ? (cellById.get(selected) || {}).chapter : null;
    islands.forEach(isl => {
      const dim = focusCh !== null && isl.chapter !== focusCh; if (isl.dim !== dim) { isl.dim = dim; Object.values(isl.g).forEach(g => g.classList.toggle("is-dim", dim)); }
      // 世界地圖（PI_MERGE_MODE）：章節牌子平常都藏起來，點了這一章的格子才顯示，不然五科疊在一起牌子太多太亂
      if (window.PI_MERGE_MODE && isl.labelG) { const show = isl.chapter === selCh; if (isl.labelShown !== show) { isl.labelShown = show; isl.labelG.classList.toggle("is-label-hidden", !show); } }
    });
    trees.forEach(t => { const dim = focusCh !== null && t.chapter !== focusCh; if (t.dim !== dim) { t.dim = dim; t.g.classList.toggle("is-dim", dim); t.land.classList.toggle("is-dim", dim); } });   // 知識樹跟著自己的章節變淡
    placeRing(selected);
  }

  /* ---------- 拖曳與縮放 ---------- */
  /* 拖曳、縮放的每一個畫面只改舞台的 CSS transform（由 GPU 合成，不重畫 SVG）；
     停下來 140ms 後才「提交」：更新 SVG 的世界座標轉換、海水位置、章節牌大小與分區顯示。
     舞台比地圖容器大一圈（overscan），拖曳時周圍已經畫好，不會露白；拖太遠時會提前提交。 */
  const OVER = 0.35;                      // 舞台四周多畫 35% 畫面
  const committed = { x: 0, y: 0, k: 1 };
  let commitTimer = 0, nearState = null, farState = null;
  function overscan() { const { w, h } = size(); return { ox: w * OVER, oy: h * OVER, w, h }; }
  function apply() {
    const { ox, oy, w, h } = overscan();
    const s = view.k / committed.k;
    const dx = view.x + ox - s * (committed.x + ox), dy = view.y + oy - s * (committed.y + oy);
    if (Math.abs(dx) > w * 0.3 || Math.abs(dy) > h * 0.3 || s < 0.55 || s > 1.8) { commit(); return; }   // 超出預先畫好的範圍才提前提交
    stage.style.transform = `translate(${dx.toFixed(1)}px,${dy.toFixed(1)}px) scale(${s.toFixed(4)})`;
    clearTimeout(commitTimer); commitTimer = setTimeout(commit, 140);
  }
  function commit() {
    clearTimeout(commitTimer);
    Object.assign(committed, { x: view.x, y: view.y, k: view.k });
    const { ox, oy } = overscan();
    world.setAttribute("transform", `translate(${(view.x + ox).toFixed(1)},${(view.y + oy).toFixed(1)}) scale(${view.k.toFixed(4)})`);
    // 海水紋理跟著世界座標移動與縮放，所以無論拖到哪裡都不會露出空白
    const t = PI.ART.seaTile.size * view.k;
    sea.style.backgroundSize = `${t.toFixed(2)}px ${t.toFixed(2)}px`;
    sea.style.backgroundPosition = `${(view.x + ox).toFixed(1)}px ${(view.y + oy).toFixed(1)}px`;
    stage.style.transform = "";
    // 章節牌子：地圖縮小時放大回來，讓字維持可讀
    const s = Math.min(Math.max(0.9 / view.k, 1), 3).toFixed(3);
    const lift = (-21 * (s - 1)).toFixed(1);   // 放大時牌子往上長，不蓋到島
    const s2 = Math.min(s, 2.2).toFixed(3), lift2 = (-21 * (s2 - 1)).toFixed(1);   // 主島的牌子靠得近，放大上限小一點
    islands.forEach(isl => isl.labelInner && isl.labelInner.setAttribute("transform", isl.shared ? `translate(0,${lift2}) scale(${s2})` : `translate(0,${lift}) scale(${s})`));
    // 細節層級：放大才顯示藥名；縮很小時隱藏小裝飾（只在跨過門檻時才改 class）
    const near = view.k > 0.55, far = view.k < 0.3;
    if (near !== nearState) { nearState = near; svg.classList.toggle("is-near", near); }
    if (far !== farState) { farState = far; svg.classList.toggle("is-far", far); }
    cull();
  }

  /* ---------- 分區顯示：只顯示畫面附近的島嶼與裝飾 ---------- */
  function visibleRect() {   // 舞台涵蓋的世界範圍（含 overscan）
    const { ox, oy, w, h } = overscan();
    return { x0: (-ox - view.x) / view.k, y0: (-oy - view.y) / view.k, x1: (w + ox - view.x) / view.k, y1: (h + oy - view.y) / view.k };
  }
  /* 畫面外的島：整組從 SVG 拿下來（留一個空白註解佔位，回來時放回原位），不是只設 display:none。
     Chrome 每次縮放改世界座標時，連 display:none 的 SVG 節點也會重新計算，世界地圖有三萬多個節點，一次要 0.2～0.3 秒；
     拿下來之後只剩畫面附近的幾千個，縮放就不會卡。 */
  function showEl(g, on) {
    if (on) { if (g.__ph) { g.__ph.replaceWith(g); g.__ph = null; } }
    else if (!g.__ph && g.parentNode) { g.__ph = document.createComment(""); g.replaceWith(g.__ph); }
  }
  // 所有島的分類名牌（包含目前拿下來、不在 SVG 裡的島）
  const allGroupSigns = () => islands.flatMap(isl => [...isl.g.label.querySelectorAll(".grp-sign")]);
  function cull() {
    const v = visibleRect(), m = 300 / view.k;   // 牌子會放大，邊界多留一點
    const vis = b => b.maxX + m > v.x0 && b.minX - m < v.x1 && b.maxY + m > v.y0 && b.minY - m < v.y1;
    islands.forEach(isl => {
      const on = vis(isl.bounds);
      if (on !== isl.on) { isl.on = on; Object.values(isl.g).forEach(g => showEl(g, on)); }
    });
    lands.forEach(land => {
      const on = !!land.bounds && vis(land.bounds);
      if (on !== land.on) { land.on = on; showEl(land.g, on); }
    });
    const kx0 = Math.floor(v.x0 / CH) - 1, kx1 = Math.floor(v.x1 / CH) + 1;
    const ky0 = Math.floor(v.y0 / CH) - 1, ky1 = Math.floor(v.y1 / CH) + 1;
    if ((kx1 - kx0) * (ky1 - ky0) > 400) return;          // 縮得太小時不再新增裝飾
    for (let kx = kx0; kx <= kx1; kx++) for (let ky = ky0; ky <= ky1; ky++) ensureDecor(kx, ky);
    decorChunks.forEach((d, key) => {
      const on = d.kx >= kx0 && d.kx <= kx1 && d.ky >= ky0 && d.ky <= ky1;
      if (on !== d.on) { d.on = on; showEl(d.g, on); }
      const far = Math.max(kx0 - d.kx, d.kx - kx1, ky0 - d.ky, d.ky - ky1);
      if (far > 4) { d.g.remove(); decorChunks.delete(key); }   // 離很遠的區塊直接移除，避免越拖越卡
    });
  }

  /* ---------- 裝飾：小島、礁石、浪花（依區塊用固定亂數擺放，同一區塊每次都一樣） ---------- */
  const clearGrid = new Map(); const CG = 200;
  function buildClearGrid() {
    clearGrid.clear();
    [...cells, ...trees.values()].forEach(c => {   // 告示牌島旁邊也不放海上裝飾
      const k = `${Math.floor(c.x / CG)},${Math.floor(c.y / CG)}`;
      if (!clearGrid.has(k)) clearGrid.set(k, []);
      clearGrid.get(k).push(c);
    });
  }
  function nearTerritory(x, y, r) {
    const need = r + PI.ART.keepClear, span = Math.ceil(need / CG);
    const gx = Math.floor(x / CG), gy = Math.floor(y / CG);
    for (let i = -span; i <= span; i++) for (let j = -span; j <= span; j++) {
      const list = clearGrid.get(`${gx + i},${gy + j}`);
      if (list && list.some(c => Math.hypot(c.x - x, c.y - y) < need)) return true;
    }
    return false;
  }
  function rng(seed) {   // mulberry32
    return () => { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed);
      t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
  }
  function ensureDecor(kx, ky) {
    const key = `${kx},${ky}`;
    if (decorChunks.has(key)) return;
    const g = el("g", { class: "chunk-decor" });
    const rand = rng(kx * 73856093 ^ ky * 19349663);
    const placed = [];
    ["island", "rock", "wave"].forEach(kind => {
      const pool = PI.ART.decor.filter(d => d.kind === kind);
      const [lo, hi] = PI.ART.perChunk[kind];
      const count = lo + Math.floor(rand() * (hi - lo + 1));
      for (let n = 0; n < count; n++) {
        const d = pool[Math.floor(rand() * pool.length)];
        for (let tries = 0; tries < 6; tries++) {
          const x = (kx + rand()) * CH, y = (ky + rand()) * CH, r = Math.max(d.w, d.h) / 2;
          if (nearTerritory(x, y, r * 0.8)) continue;
          if (placed.some(p => Math.hypot(p.x - x, p.y - y) < (p.r + r) * 0.9)) continue;
          placed.push({ x, y, r });
          const img = el("image", { href: d.src, x: (x - d.w / 2).toFixed(1), y: (y - d.h / 2).toFixed(1), width: d.w, height: d.h, class: `decor decor-${kind}` });
          if (kind === "wave") g.prepend(img); else g.appendChild(img);   // 浪花在最底下
          break;
        }
      }
    });
    decorLayer.appendChild(g);
    decorChunks.set(key, { g, kx, ky, on: true });
  }
  // 效能：地圖容器大小記起來，只在容器尺寸改變（ResizeObserver）時重新量。
  // 原本每次拖曳／縮放都呼叫 getBoundingClientRect，會強迫瀏覽器重新排版整張上萬個節點的 SVG（世界地圖一次就要 0.3 秒）
  let sizeCache = null;
  function size() {
    if (!sizeCache || !sizeCache.w) { const r = mapEl.getBoundingClientRect(); sizeCache = { w: r.width, h: r.height }; }
    return sizeCache;
  }
  function fitScale(b) {
    const { w, h } = size(); const pad = Math.min(PI.MAP.padding, Math.min(w, h) * 0.06);   // 小螢幕時留白跟著縮小
    return Math.min((w - pad * 2) / (b.maxX - b.minX), (h - pad * 2) / (b.maxY - b.minY));
  }
  const FOCUS_CELL_PX = 230;               // 按「目前挑戰的格子」時，一格在畫面上大約多寬（px）
  const focusK = () => FOCUS_CELL_PX / (SQ3 * R);
  function limits() { const f = fitScale(bounds); return { min: f, max: Math.max(f * 4, 1.6, focusK()) }; }
  function clamp() {
    // 讓地圖至少有一部分留在畫面裡，不會被拖到看不見
    const { w, h } = size(), m = 80;
    const left = bounds.minX * view.k + view.x, right = bounds.maxX * view.k + view.x;
    const top = bounds.minY * view.k + view.y, bottom = bounds.maxY * view.k + view.y;
    if (right < m) view.x += m - right; if (left > w - m) view.x -= left - (w - m);
    if (bottom < m) view.y += m - bottom; if (top > h - m) view.y -= top - (h - m);
  }
  function animateTo(target, ms) {
    const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduce || !ms) { Object.assign(view, target); commit(); return; }
    const from = { ...view }, t0 = performance.now();
    const step = now => {
      const t = Math.min(1, (now - t0) / ms), e = 1 - Math.pow(1 - t, 3);
      view.x = from.x + (target.x - from.x) * e; view.y = from.y + (target.y - from.y) * e; view.k = from.k + (target.k - from.k) * e;
      if (t < 1) { apply(); requestAnimationFrame(step); } else commit();
    };
    requestAnimationFrame(step);
  }
  let lastFrame = { b: bounds, cap: Infinity };
  function frame(b, animate, cap = Infinity) {
    lastFrame = { b, cap };
    const { w, h } = size(); if (!w || !h) return;
    const k = Math.min(fitScale(b), cap), cx = (b.minX + b.maxX) / 2, cy = (b.minY + b.maxY) / 2;
    view.ready = true;
    animateTo({ k, x: w / 2 - cx * k, y: h / 2 - cy * k }, animate ? 380 : 0);
  }
  function fit(animate) { frame(bounds, animate); }
  function zoomAt(factor, px, py) {
    const { min, max } = limits();
    const k = Math.max(min, Math.min(max, view.k * factor));
    view.x = px - (px - view.x) * (k / view.k); view.y = py - (py - view.y) * (k / view.k); view.k = k;
    if (factor < 1 && k === min) {   // 縮到底：整張地圖置中
      const { w, h } = size();
      view.x = w / 2 - (bounds.minX + bounds.maxX) / 2 * k; view.y = h / 2 - (bounds.minY + bounds.maxY) / 2 * k;
    }
    clamp(); apply();
  }
  function zoomBy(factor) { const { w, h } = size(); zoomAt(factor, w / 2, h / 2); }

  function bindPanZoom(container) {
    const pts = new Map(); let moved = 0, last = null, pinch = null;
    // 容器在畫面上的位置：按下滑鼠／手指時才重新量一次，拖曳和滾輪連續觸發時沿用（避免每一下都強迫整張 SVG 重新排版）
    let rect = null, rectAt = 0;
    const local = (e, fresh) => {
      const now = performance.now();
      if (fresh || !rect || now - rectAt > 400) { rect = mapEl.getBoundingClientRect(); }
      rectAt = now;
      return [e.clientX - rect.left, e.clientY - rect.top];
    };
    svg.addEventListener("pointerdown", e => {
      svg.setPointerCapture(e.pointerId); pts.set(e.pointerId, local(e, true)); moved = 0;
      if (pts.size === 1) last = local(e);
      if (pts.size === 2) { const [a, b] = [...pts.values()]; pinch = { d: Math.hypot(a[0] - b[0], a[1] - b[1]) }; }
      container.classList.add("is-dragging");
    });
    svg.addEventListener("pointermove", e => {
      if (!pts.has(e.pointerId)) return;
      const p = local(e); pts.set(e.pointerId, p);
      if (pts.size === 2 && pinch) {
        const [a, b] = [...pts.values()], d = Math.hypot(a[0] - b[0], a[1] - b[1]);
        zoomAt(d / pinch.d, (a[0] + b[0]) / 2, (a[1] + b[1]) / 2); pinch.d = d; moved += 10; return;
      }
      if (pts.size === 1 && last) {
        view.x += p[0] - last[0]; view.y += p[1] - last[1]; moved += Math.abs(p[0] - last[0]) + Math.abs(p[1] - last[1]);
        last = p; clamp(); apply();
      }
    });
    const end = e => {
      pts.delete(e.pointerId); if (pts.size < 2) pinch = null;
      if (pts.size === 1) last = [...pts.values()][0];
      if (!pts.size) {
        container.classList.remove("is-dragging");
        if (moved < 6 && e.type === "pointerup") {
          const hit = document.elementFromPoint(e.clientX, e.clientY);
          const g = hit?.closest(".cell:not(.is-slot)"), isl = hit?.closest("[data-island]"), land = hit?.closest("[data-land]"), tree = hit?.closest(".k-tree"), sign = hit?.closest(".grp-sign");
          if (tree) { clearLit(); onOpenTree(tree.dataset.tree, tree.dataset.group); }
          else if (sign && sign.dataset.group) highlightGroup(+sign.dataset.ch, sign.dataset.group);   // 點名牌：圈出這一類的藥
          else if (g) { clearLit(); select(g.dataset.id); }
          else if (isl) { clearLit(); selectIsland(+isl.dataset.island); }
          else if (land) {   // 點到草地或沙灘：找這塊陸地上最近的章節區域
            clearLit();
            const [sx, sy] = local(e), wx = (sx - view.x) / view.k, wy = (sy - view.y) / view.k;
            const L = lands.find(l => l.id === land.dataset.land);
            const near = L.regions.reduce((m, r) => {
              const d = Math.min(...r.cells.map(c => Math.hypot(c.x - wx, c.y - wy)));
              return !m || d < m.d ? { r, d } : m;
            }, null);
            selectIsland(near.r.chapter);
          }
          else { clearLit(); select(null); }
        }
      }
    };
    svg.addEventListener("pointerup", end);
    svg.addEventListener("pointercancel", end);
    svg.addEventListener("wheel", e => { e.preventDefault(); const [x, y] = local(e); zoomAt(Math.exp(-e.deltaY * 0.0015), x, y); }, { passive: false });
    svg.addEventListener("keydown", e => {
      if (e.key !== "Enter" && e.key !== " ") return;
      const g = e.target.closest?.(".cell:not(.is-slot)"), isl = e.target.closest?.(".island-label"), tree = e.target.closest?.(".k-tree"), sign = e.target.closest?.(".grp-sign");
      if (tree) { e.preventDefault(); clearLit(); onOpenTree(tree.dataset.tree, tree.dataset.group); }
      else if (sign && sign.dataset.group) { e.preventDefault(); highlightGroup(+sign.dataset.ch, sign.dataset.group); }
      else if (g) { e.preventDefault(); clearLit(); select(g.dataset.id); }
      else if (isl) { e.preventDefault(); clearLit(); selectIsland(+isl.dataset.island); }
    });
  }


  // ---------- 點分類名牌：圈出（高亮）這一類的所有格子 ----------
  let litGroup = null;
  function highlightGroup(ch, name) {
    const same = litGroup && litGroup.ch === ch && litGroup.name === name;
    cells.forEach(c => c.el && c.el.classList.remove("grp-lit"));
    allGroupSigns().forEach(s => s.classList.remove("is-lit"));
    svg.classList.remove("has-grp-lit");
    if (litRing) litRing.style.display = "none";
    litGroup = null;
    if (same) return;   // 再點一次同一個 → 取消
    const mine = groupCells(ch, name);
    if (!mine.length) return;
    mine.forEach(c => c.el.classList.add("grp-lit"));
    allGroupSigns().forEach(s => { if (s.dataset.group === name && +s.dataset.ch === ch) s.classList.add("is-lit"); });
    if (litRing) { litRing.setAttribute("d", ringPath(mine)); litRing.style.display = ""; }
    svg.classList.add("has-grp-lit"); litGroup = { ch, name };
  }
  // 這一類的格子（上層分類連子分類一起）
  const groupCells = (ch, name) => cells.filter(c => c.el && c.chapter === ch && c.group && (c.group === name || topOf(c.group) === name));
  // 沿著這些格子的外緣畫一圈連續的線：只畫「鄰居不是同一類」的那幾條六角形邊
  function ringPath(mine) {
    const has = new Set(mine.map(c => `${c.q},${c.r}`));
    let d = "";
    mine.forEach(c => DIRS.forEach(([dq, dr]) => {
      if (has.has(`${c.q + dq},${c.r + dr}`)) return;   // 內部邊（和同類相鄰）不畫
      const nx = c.x + R * SQ3 * (dq + dr / 2), ny = c.y + R * 1.5 * dr;   // 鄰格中心（不管有沒有格子）
      const mx = (c.x + nx) / 2, my = (c.y + ny) / 2, vx = nx - c.x, vy = ny - c.y, L = Math.hypot(vx, vy);
      const px = -vy / L * R / 2, py = vx / L * R / 2;                     // 共用邊：垂直於連線、長度 R
      d += `M${(mx + px).toFixed(1)},${(my + py).toFixed(1)}L${(mx - px).toFixed(1)},${(my - py).toFixed(1)}`;
    }));
    return d;
  }
  // 滑鼠移到名牌上（或鍵盤選到）：用金黃色框框出這一類的藥，移開就消失
  let hoverRing = null;
  function hoverGroup(ch, name) {
    if (!svg) return;
    if (!hoverRing) { hoverRing = el("path", { class: "grp-hover-ring", fill: "none", "pointer-events": "none" }); litRing.after(hoverRing); }
    const mine = groupCells(ch, name);
    if (!mine.length) return unhoverGroup();
    hoverRing.setAttribute("d", ringPath(mine)); hoverRing.style.display = "";
  }
  function unhoverGroup() { if (hoverRing) hoverRing.style.display = "none"; }
  function clearLit() { if (litGroup) highlightGroup(litGroup.ch, litGroup.name); }

  function select(id) {
    selected = id; render(); declutter();
    onSelect(id ? cellById.get(id) : null);
  }
  function selectIsland(chId) {
    selected = null; render();
    onSelectIsland(chId);
  }

  /* 鏡頭飛到某一格並放大（約 FOCUS_CELL_PX 寬），同時選取它（打開資訊卡、套上選取框）。
     資訊卡在左下角，畫面夠寬時把格子放在資訊卡右邊的空間正中間，不會被蓋住。 */
  function focusCell(id) {
    const c = cellById.get(id); if (!c) return false;
    select(id);
    const { w, h } = size(); if (!w || !h) return true;
    const info = document.getElementById("info");
    const left = info && !info.hidden && w >= 900 ? info.getBoundingClientRect().width + 32 : 0;
    const k = focusK(), sx = left + (w - left) / 2, sy = h / 2;
    view.ready = true;
    animateTo({ k, x: sx - c.x * k, y: sy - c.y * k }, 420);
    return true;
  }

  /* 鏡頭飛到告示牌（group 為空）或某個小白標，放大到和 focusCell 差不多，並讓它閃一下 */
  function focusSign(key, chId, group) {
    if (!svg) return false;
    const isl = islandOf.get(chId) || [...islandOf.values()].find(i => String(i.chapter) === String(chId));
    const pick = group
      ? isl && [...isl.g.label.querySelectorAll(".grp-sign")].find(s => s.dataset.group === group)
      : trees.get(key) && trees.get(key).g;
    if (!pick) return false;
    select(null);
    // 位置直接從 transform 算（名牌所在的島可能在畫面外、暫時不在 SVG 裡，不能用 getBBox）
    const tr = /translate\(([-\d.]+)[ ,]+([-\d.]+)\)/.exec(pick.getAttribute("transform") || "") || [0, 0, 0];
    const p = group ? { x: isl.origin.x + +tr[1], y: isl.origin.y + +tr[2] - 8 } : { x: +tr[1], y: +tr[2] - 14 };
    const { w, h } = size(); if (!w || !h) return true;
    const k = focusK();
    view.ready = true;
    animateTo({ k, x: w / 2 - p.x * k, y: h / 2 - p.y * k }, 420);
    pick.classList.remove("is-ping"); void pick.getBBox(); pick.classList.add("is-ping");
    setTimeout(() => pick.classList.remove("is-ping"), 2600);
    return true;
  }

  function focusChapter(chId, noFrame) {
    focusCh = chId; render(); declutter();
    if (noFrame) return;   // 只換章節篩選，不移動鏡頭
    if (chId === null) { fit(true); return; }
    const isl = islandOf.get(chId);
    frame(isl.bounds, true, 0.95);   // 聚焦章節時不要放得太大
  }

  let layoutQueued = false;
  const dirtyLands = new Set();
  function queueTerrain(land) {
    if (!dirtyLands.size) requestAnimationFrame(() => { dirtyLands.forEach(drawTerrain); dirtyLands.clear(); buildClearGrid(); });
    dirtyLands.add(land);
  }

  /* ================= 新增學習單元：自動擴展對應的島 =================
     先填進這座島的預留格；沒有預留格時，在島的邊界旁長出新的一格。
     只重畫這座島的海岸線；島長到超過預留大小時才重新安排島的位置（只移動群組，不重畫）。 */
  function addUnit(u) {
    if (!u || !u.id || !islandOf.has(u.chapter)) throw new Error("單元需要 id 與正確的 chapter");
    if (cellById.has(`u:${u.id}`)) throw new Error(`單元 id 重複：${u.id}`);
    PI.UNITS.push(u);
    const isl = islandOf.get(u.chapter);
    let c = isl.cells.find(x => !x.unit && !x.isSign);
    const wasSlot = !!c;
    if (c) {   // 預留格 → 正式單元
      const oldId = c.id, newId = `u:${u.id}`;
      cellById.delete(oldId); c.id = newId; c.unit = u; c.group = u.group || null; cellById.set(newId, c);
      c.neighbors.forEach(nid => { const n = cellById.get(nid); n.neighbors = n.neighbors.map(x => x === oldId ? newId : x); });
      c.el.remove(); drawCell(c);
      isl.slotCount--;
    } else {
      c = placeCell(isl, { id: `u:${u.id}`, unit: u, group: u.group });
      c.x = isl.origin.x + c.lx; c.y = isl.origin.y + c.ly;
      drawCell(c);
    }
    isl.unitCount++;
    computeCoast(isl); drawLabel(isl);
    if (isl.coast.radius > isl.layoutRad || (isl.shared && !wasSlot)) {   // 超過預留大小（或主島長出新格）：重新安排，同一個畫面內只做一次
      isl.growth.needsLayout = true;
      if (!layoutQueued) { layoutQueued = true; requestAnimationFrame(() => { layoutQueued = false; layout(); commit(); render(); }); }
    }
    else {
      isl.bounds = { minX: isl.origin.x + isl.coast.minX - R, maxX: isl.origin.x + isl.coast.maxX + R,
                     minY: isl.origin.y + isl.coast.minY - R * 1.6, maxY: isl.origin.y + isl.coast.maxY + R };
      queueTerrain(landOf.get(isl.chapter));   // 只重畫這塊陸地的地形與海岸線（同一個畫面內合併成一次）
      buildClearGrid();
    }
    commit(); render();
    return c;
  }

  return {
    init, render, select, focusChapter, focusCell, focusSign, addUnit,
    fit: () => fit(true), zoomIn: () => zoomBy(1.25), zoomOut: () => zoomBy(0.8),
    get islands() { return islands; },
    getView: () => ({ x: view.x, y: view.y, k: view.k }),
    setView: (v, animate) => { if (v) animateTo({ x: v.x, y: v.y, k: v.k }, animate ? 380 : 0); }
  };
})();
