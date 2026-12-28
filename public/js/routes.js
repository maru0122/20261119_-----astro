// 経路データ(Googleスプレッドシート公開CSV)に従って路線区間を色付け表示する。
// 依存: index.html の map / ROUTE_CSV_URL / railwayData / stationList
(function () {
    'use strict';

    const PALETTE = ['#ff4d4d', '#4da6ff', '#ffd24d', '#b366ff', '#4dff88', '#ff80bf', '#ff9933', '#33dddd'];
    const HEADER_ALIAS = {
        route: ['route', '経路', '経路名'],
        line: ['line', '路線', '路線名'],
        company: ['company', '事業者', '会社', '事業者名'],
        from: ['from', '起点', '起点駅', '出発'],
        to: ['to', '終点', '終点駅', '到着'],
        color: ['color', 'colour', '色'],
        comment: ['comment', 'コメント', '備考', 'メモ'],
        user1: ['user1', 'ユーザ名1', 'ユーザー名1', 'ユーザ1'],
        user2: ['user2', 'ユーザ名2', 'ユーザー名2', 'ユーザ2'],
        invalid: ['invalid', '無効判定', '無効', 'skip'],   // 1 の行は読み込まない
        date: ['date', '年月日', '日付'],
        via: ['via', '経由', '直通', '継続']   // 1 / true / via の行は次の行と1つながり（1本に描く）
    };

    // ---------- 汎用 ----------
    const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    const normStation = s => String(s || '').trim().replace(/駅$/, '').replace(/ヶ/g, 'ケ').replace(/ヵ/g, 'カ').replace(/\s+/g, '');

    function parseCSV(text) {
        const rows = []; let row = [], cur = '', q = false;
        if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
        for (let i = 0; i < text.length; i++) {
            const c = text[i];
            if (q) {
                if (c === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else q = false; }
                else cur += c;
            } else if (c === '"') q = true;
            else if (c === ',') { row.push(cur); cur = ''; }
            else if (c === '\n' || c === '\r') {
                if (c === '\r' && text[i + 1] === '\n') i++;
                row.push(cur); cur = ''; rows.push(row); row = [];
            } else cur += c;
        }
        if (cur !== '' || row.length) { row.push(cur); rows.push(row); }
        return rows.filter(r => r.some(v => v.trim() !== ''));
    }

    function rowsToRecords(rows) {
        if (!rows.length) return [];
        const head = rows[0].map(h => h.trim().toLowerCase());
        const idx = {};
        for (const key in HEADER_ALIAS) {
            idx[key] = head.findIndex(h => HEADER_ALIAS[key].includes(h));
        }
        if (idx.line < 0 && (idx.from < 0 || idx.to < 0)) throw new Error('見出し行に「line(路線)」列、または from/to 列がありません');
        return rows.slice(1).map((r, i) => {
            const g = k => (idx[k] >= 0 ? (r[idx[k]] || '').trim() : '');
            return { rowNo: i + 2, route: g('route'), line: g('line'), company: g('company'), from: g('from'), to: g('to'), color: g('color'), comment: g('comment'), user1: g('user1'), user2: g('user2'), date: g('date'), invalid: g('invalid'), via: /^(1|true|via)$/i.test(g('via')) };
        }).filter(r => r.invalid !== '1' && (r.line || (r.from && r.to)));
    }

    // ---------- 路線グラフ ----------
    const hav = (a, b) => {
        const R = 6371000, t = Math.PI / 180;
        const dLat = (b[1] - a[1]) * t, dLng = (b[0] - a[0]) * t;
        const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * t) * Math.cos(b[1] * t) * Math.sin(dLng / 2) ** 2;
        return 2 * R * Math.asin(Math.sqrt(h));
    };
    const key = p => p[0].toFixed(5) + ',' + p[1].toFixed(5);

    let featuresByLine = null;
    function indexLines() {
        if (featuresByLine) return featuresByLine;
        featuresByLine = new Map();
        if (typeof railwayData === 'undefined') return featuresByLine;
        for (const f of railwayData.features) {
            const n = f.properties && f.properties.N02_003;
            if (!n) continue;
            if (!featuresByLine.has(n)) featuresByLine.set(n, []);
            featuresByLine.get(n).push(f);
        }
        return featuresByLine;
    }

    const graphCache = new Map();
    function getGraph(line, company) {
        const ck = line + '|' + company;
        if (graphCache.has(ck)) return graphCache.get(ck);
        const feats = (indexLines().get(line) || []).filter(f => !company || (f.properties.N02_004 || '').includes(company));
        if (!feats.length) { graphCache.set(ck, null); return null; }

        const nodes = new Map(); // key -> {p, adj: Map(key -> dist)}
        const addNode = p => {
            const k = key(p);
            if (!nodes.has(k)) nodes.set(k, { k, p, adj: new Map() });
            return nodes.get(k);
        };
        const link = (a, b) => {
            if (a === b) return;
            const d = hav(a.p, b.p);
            a.adj.set(b.k, d); b.adj.set(a.k, d);
        };
        for (const f of feats) {
            const parts = f.geometry.type === 'MultiLineString' ? f.geometry.coordinates : [f.geometry.coordinates];
            for (const coords of parts) {
                for (let i = 0; i < coords.length; i++) {
                    const n = addNode(coords[i]);
                    if (i > 0) link(addNode(coords[i - 1]), n);
                }
            }
        }
        // 分断対策: 次数1の端点同士が約50m以内なら接続
        const ends = [...nodes.values()].filter(n => n.adj.size === 1);
        for (let i = 0; i < ends.length; i++) {
            for (let j = i + 1; j < ends.length; j++) {
                if (hav(ends[i].p, ends[j].p) <= 50) link(ends[i], ends[j]);
            }
        }
        const g = { nodes, nodeArr: [...nodes.values()], feats };
        graphCache.set(ck, g);
        return g;
    }

    function nearestNode(g, lat, lng) {
        let best = null, bd = Infinity;
        for (const n of g.nodeArr) {
            const d = hav(n.p, [lng, lat]);
            if (d < bd) { bd = d; best = n; }
        }
        return best;
    }

    class Heap {
        constructor() { this.a = []; }
        push(x) { const a = this.a; a.push(x); let i = a.length - 1; while (i > 0) { const p = (i - 1) >> 1; if (a[p][0] <= a[i][0]) break; [a[p], a[i]] = [a[i], a[p]]; i = p; } }
        pop() {
            const a = this.a, top = a[0], last = a.pop();
            if (a.length) { a[0] = last; let i = 0; for (;;) { let l = 2 * i + 1, r = l + 1, m = i; if (l < a.length && a[l][0] < a[m][0]) m = l; if (r < a.length && a[r][0] < a[m][0]) m = r; if (m === i) break; [a[m], a[i]] = [a[i], a[m]]; i = m; } }
            return top;
        }
        get size() { return this.a.length; }
    }

    function dijkstra(g, src) {
        const dist = new Map([[src.k, 0]]), prev = new Map(), h = new Heap();
        h.push([0, src.k]);
        while (h.size) {
            const [d, k] = h.pop();
            if (d > dist.get(k)) continue;
            for (const [nk, w] of g.nodes.get(k).adj) {
                const nd = d + w;
                if (nd < (dist.has(nk) ? dist.get(nk) : Infinity)) { dist.set(nk, nd); prev.set(nk, k); h.push([nd, nk]); }
            }
        }
        return { dist, prev };
    }

    function pathTo(g, prev, srcK, dstK) {
        const pts = []; let k = dstK;
        for (;;) {
            const n = g.nodes.get(k); pts.push([n.p[1], n.p[0]]);
            if (k === srcK) break;
            k = prev.get(k);
            if (k === undefined) return null;
        }
        return pts.reverse();
    }

    // ---------- 駅検索 ----------
    function findStation(name, line, company) {
        const t = normStation(name);
        return stationList.find(s => s.line === line && (!company || s.company.includes(company)) && normStation(s.name) === t) || null;
    }


    // ---------- 路線指定なし: 全国グラフで駅間の最短経路 ----------
    const GRID = 0.01; // 約1km
    let globalG = null;
    function getGlobalGraph() {
        if (globalG) return globalG;
        const nodes = new Map();
        const addNode = p => {
            const k = key(p);
            let n = nodes.get(k);
            if (!n) { n = { k, p, adj: new Map() }; nodes.set(k, n); }
            return n;
        };
        const link = (a, b) => {
            if (a === b) return;
            const d = hav(a.p, b.p);
            a.adj.set(b.k, d); b.adj.set(a.k, d);
        };
        for (const f of railwayData.features) {
            if (f.properties.N02_002 === '1') continue; // 新幹線は除外
            const parts = f.geometry.type === 'MultiLineString' ? f.geometry.coordinates : [f.geometry.coordinates];
            for (const coords of parts) {
                for (let i = 0; i < coords.length; i++) {
                    const n = addNode(coords[i]);
                    if (i > 0) link(addNode(coords[i - 1]), n);
                }
            }
        }
        const grid = new Map();
        const cell = p => Math.floor(p[0] / GRID) + ',' + Math.floor(p[1] / GRID);
        for (const n of nodes.values()) {
            const c = cell(n.p);
            if (!grid.has(c)) grid.set(c, []);
            grid.get(c).push(n);
        }
        const near = (p, r) => {
            const cx = Math.floor(p[0] / GRID), cy = Math.floor(p[1] / GRID), out = [];
            for (let dx = -r; dx <= r; dx++) for (let dy = -r; dy <= r; dy++) {
                const l = grid.get((cx + dx) + ',' + (cy + dy));
                if (l) out.push(...l);
            }
            return out;
        };
        // 路線の端点が別路線の線路に約50m以内で接していれば接続（乗換・分岐）
        for (const n of [...nodes.values()]) {
            if (n.adj.size !== 1) continue;
            for (const m of near(n.p, 1)) if (m !== n && hav(n.p, m.p) <= 50) link(n, m);
        }
        globalG = { nodes, near };
        return globalG;
    }

    function resolveByStations(rec) {
        const g = getGlobalGraph();
        const cands = name => {
            const t = normStation(name);
            return stationList.filter(s => !s.line.includes('新幹線') && normStation(s.name) === t);
        };
        const snap = list => {
            const set = new Set();
            for (const s of list) {
                let best = null, bd = Infinity;
                for (let r = 1; r <= 4 && !best; r++) {
                    for (const n of g.near([s.lng, s.lat], r)) {
                        const d = hav(n.p, [s.lng, s.lat]);
                        if (d < bd) { bd = d; best = n; }
                    }
                }
                if (best) set.add(best.k);
            }
            return set;
        };
        const fs = cands(rec.from), ts = cands(rec.to);
        if (!fs.length) throw new Error(`駅「${rec.from}」が見つかりません`);
        if (!ts.length) throw new Error(`駅「${rec.to}」が見つかりません`);
        const src = snap(fs), dst = snap(ts);

        // 多始点ダイクストラ（駅名が複数事業者にまたがる場合に最短の組を採用）
        const dist = new Map(), prev = new Map(), h = new Heap();
        src.forEach(k => { dist.set(k, 0); h.push([0, k]); });
        let goal = null;
        while (h.size) {
            const [d, k] = h.pop();
            if (d > dist.get(k)) continue;
            if (dst.has(k)) { goal = k; break; }
            for (const [nk, w] of g.nodes.get(k).adj) {
                const nd = d + w;
                if (nd < (dist.has(nk) ? dist.get(nk) : Infinity)) { dist.set(nk, nd); prev.set(nk, k); h.push([nd, nk]); }
            }
        }
        if (goal === null) throw new Error(`「${rec.from}」〜「${rec.to}」がつながっていません（路線を指定してください）`);
        const pts = []; let k = goal;
        for (;;) {
            const n = g.nodes.get(k); pts.push([n.p[1], n.p[0]]);
            if (!prev.has(k)) break;
            k = prev.get(k);
        }
        return [pts.reverse()];
    }

    // ---------- 1行 → 描画用の点列群 ----------
    function resolveRecord(rec) {
        if (!rec.line) return resolveByStations(rec);
        const g = getGraph(rec.line, rec.company);
        if (!g) throw new Error(`路線「${rec.line}${rec.company ? '/' + rec.company : ''}」が見つかりません`);

        if (!rec.from && !rec.to) { // 路線全体
            const segs = [];
            for (const f of g.feats) {
                const parts = f.geometry.type === 'MultiLineString' ? f.geometry.coordinates : [f.geometry.coordinates];
                for (const c of parts) segs.push(c.map(p => [p[1], p[0]]));
            }
            return segs;
        }

        const stOf = name => {
            const s = findStation(name, rec.line, rec.company);
            if (!s) throw new Error(`駅「${name}」が路線「${rec.line}」に見つかりません`);
            const n = nearestNode(g, s.lat, s.lng);
            // 線路データが駅の近くまで無い（途中までしか収録されていない等）と、遠くの端に吸着して誤った経路になる
            const d = hav(n.p, [s.lng, s.lat]);
            if (d > 1000) throw new Error(`駅「${name}」の近くに「${rec.line}」の線路データがありません（最寄りの線路まで${(d / 1000).toFixed(1)}km）`);
            return n;
        };
        let a, b;
        if (rec.from && rec.to) { a = stOf(rec.from); b = stOf(rec.to); }
        else { // 片側だけ指定: もう一方は路線の最遠端
            const known = stOf(rec.from || rec.to);
            const { dist } = dijkstra(g, known);
            let far = known, fd = -1;
            for (const [k, d] of dist) if (d > fd) { fd = d; far = g.nodes.get(k); }
            if (rec.from) { a = known; b = far; } else { a = far; b = known; }
        }
        const { prev } = dijkstra(g, a);
        const pts = pathTo(g, prev, a.k, b.k);
        if (!pts) throw new Error(`「${rec.line}」の ${rec.from || '端'}〜${rec.to || '端'} がつながっていません`);
        return [pts];
    }

    // ---------- 描画・UI ----------
    map.createPane('routePane'); map.getPane('routePane').style.zIndex = 450;
    // SVG: 線のない部分はマウス操作が下の路線(canvas)に届き、路線名ホバー/クリックが効く
    const routeRenderer = L.svg({ pane: 'routePane' });
    const routeGroup = L.layerGroup().addTo(map);

    const panel = document.createElement('div');
    panel.id = 'route-panel';
    document.body.appendChild(panel);
    L.DomEvent.disableClickPropagation(panel); L.DomEvent.disableScrollPropagation(panel);

    // 異なる色の経路が重なる区間を、各色の短い線を交互に並べた縞模様で上描きする
    const overlayGroup = L.layerGroup().addTo(map);
    function updateOverlay(routes) {
        const on = routes.filter(r => r.on);
        const pk = p => p[0].toFixed(4) + ',' + p[1].toFixed(4);
        const ek = (a, b) => { const x = pk(a), y = pk(b); return x < y ? x + '|' + y : y + '|' + x; };
        const edgeColors = new Map();
        on.forEach(r => r.segs.forEach(sg => {
            for (let i = 1; i < sg.pts.length; i++) {
                const k = ek(sg.pts[i - 1], sg.pts[i]);
                if (!edgeColors.has(k)) edgeColors.set(k, new Set());
                edgeColors.get(k).add(sg.color);
            }
        }));
        const drawn = new Set();
        overlayRuns = [];
        const drawRun = (run, colors) => overlayRuns.push({ run, colors });
        on.forEach(r => r.segs.forEach(sg => {
            let run = [], runKey = null;
            const flush = () => { if (run.length > 1) drawRun(run, runKey.split('|')); run = []; runKey = null; };
            for (let i = 1; i < sg.pts.length; i++) {
                const k = ek(sg.pts[i - 1], sg.pts[i]);
                const cs = edgeColors.get(k);
                if (cs.size < 2 || drawn.has(k)) { flush(); continue; }
                drawn.add(k);
                const sk = [...cs].sort().join('|');
                if (runKey !== sk) { flush(); runKey = sk; run = [sg.pts[i - 1]]; }
                run.push(sg.pts[i]);
            }
            flush();
        }));
        renderOverlay();
    }

    // 重なり区間: 色の数 n で線の太さを 1/n にして、画面上で横に並べる（ズームごとに再計算）
    let overlayRuns = [];
    const BASE_W = 6;
    function offsetLine(run, off) {
        const z = map.getZoom();
        const P = run.map(ll => map.project(L.latLng(ll), z));
        return P.map((p, i) => {
            const a = P[Math.max(0, i - 1)], b = P[Math.min(P.length - 1, i + 1)];
            let dx = b.x - a.x, dy = b.y - a.y; const len = Math.hypot(dx, dy) || 1;
            dx /= len; dy /= len;
            return map.unproject(L.point(p.x - dy * off, p.y + dx * off), z);
        });
    }
    function renderOverlay() {
        overlayGroup.clearLayers();
        overlayRuns.forEach(({ run, colors }) => {
            const n = colors.length, w = BASE_W / n;
            colors.forEach((col, j) => overlayGroup.addLayer(L.polyline(offsetLine(run, (j - (n - 1) / 2) * w), {
                color: col, weight: w, opacity: 1, renderer: routeRenderer, interactive: false, lineCap: 'butt'
            })));
        });
    }
    map.on('zoomend', renderOverlay);

    // 点列([lat,lng]の並び)の長さ[m]
    const pathLength = pts => {
        let d = 0;
        for (let i = 1; i < pts.length; i++) d += hav([pts[i - 1][1], pts[i - 1][0]], [pts[i][1], pts[i][0]]);
        return d;
    };
    const fmtKm = m => (m / 1000).toLocaleString('ja-JP', { minimumFractionDigits: 1, maximumFractionDigits: 1 }) + 'km';

    function renderPanel(routes, warns, status) {
        panel.innerHTML = '<h4>経路</h4>';
        if (status) panel.insertAdjacentHTML('beforeend', `<div class="warn">${esc(status)}</div>`);
        const totalEl = document.createElement('div'); totalEl.className = 'total';
        const updateTotal = () => {
            const on = routes.filter(r => r.on);
            totalEl.textContent = on.length ? `総距離 ${fmtKm(on.reduce((s, r) => s + r.total, 0))}` : '';
        };
        panel.appendChild(totalEl);
        routes.forEach((r, i) => {
            r.on = true;
            const row = document.createElement('div'); row.className = 'rt';
            row.innerHTML = `<input type="checkbox" checked><span class="sw" style="background:${esc(r.color)}"></span><a>${esc(r.name)}</a><span class="km">${fmtKm(r.total)}</span>`;
            const cb = row.querySelector('input');
            cb.onchange = () => { r.on = cb.checked; cb.checked ? routeGroup.addLayer(r.layer) : routeGroup.removeLayer(r.layer); updateTotal(); updateOverlay(routes); };
            row.querySelector('a').onclick = () => { const b = r.layer.getBounds(); if (b.isValid()) map.fitBounds(b, { padding: [40, 40] }); };
            panel.appendChild(row);
        });
        updateTotal();
        updateOverlay(routes);
        warns.forEach(w => panel.insertAdjacentHTML('beforeend', `<div class="warn">⚠ ${esc(w)}</div>`));
        const btn = document.createElement('button'); btn.textContent = '再読み込み'; btn.onclick = load;
        panel.appendChild(btn);
    }

    async function load() {
        routeGroup.clearLayers();
        if (!ROUTE_CSV_URL) { renderPanel([], [], 'ROUTE_CSV_URL 未設定（?csv=公開CSVのURL で指定）'); return; }
        let recs;
        try {
            const res = await fetch(ROUTE_CSV_URL, { cache: 'no-store' });
            if (!res.ok) throw new Error('HTTP ' + res.status);
            recs = rowsToRecords(parseCSV(await res.text()));
        } catch (e) {
            console.error(e); renderPanel([], [], '経路データの取得に失敗: ' + e.message); return;
        }

        const groups = new Map(), warns = [];
        const nextRec = new Map(recs.map((r, i) => [r, recs[i + 1]])); // via: CSV の次の行
        recs.forEach(rec => {
            const name = rec.route || `${rec.line || ''} ${rec.from}〜${rec.to}`.trim();
            if (!groups.has(name)) groups.set(name, []);
            groups.get(name).push(rec);
        });

        const routes = []; let ci = 0;
        groups.forEach((rows, name) => {
            const auto = PALETTE[ci++ % PALETTE.length];
            const layer = L.featureGroup();
            let color = null, total = 0; const segs = [];
            const labeled = new Set();
            // 直通（via）の行は、次の行とつないで1本の線にする（CSV の次の行と続くときだけ）
            const chains = [];
            rows.forEach((rec, k) => {
                if (k > 0 && rows[k - 1].via && nextRec.get(rows[k - 1]) === rec) chains[chains.length - 1].push(rec);
                else chains.push([rec]);
            });
            chains.forEach(chain => {
                const done = []; // 経路が解けた行: { rec, parts, c }
                chain.forEach(rec => {
                    try {
                        const c = rec.color || auto; color = color || c;
                        done.push({ rec, parts: resolveRecord(rec), c });
                    } catch (e) {
                        const m = `行${rec.rowNo}: ${e.message}`; console.warn(m); warns.push(m);
                    }
                });
                if (!done.length) return;
                const first = done[0].rec;
                const single = done.length === 1;
                const nodeText = single ? `${first.from}${first.from || first.to ? '〜' : ''}${first.to}` : [first.from, ...done.map(d => d.rec.to)].join('〜');
                const lineText = [...new Set(done.map(d => d.rec.line).filter(Boolean))].join('・');
                const popupHead = `<b>${esc(name)}</b>${first.date ? '<br>' + esc(first.date) : ''}${first.user1 || first.user2 ? '<br>' + esc([first.user1, first.user2].filter(Boolean).join(' / ')) : ''}`;
                const popupRange = single ? `${esc(first.from)}${first.from || first.to ? '〜' : '全線'}${esc(first.to)}` : esc(nodeText);
                const addLine = (pts, c) => {
                    const pl = L.polyline(pts, { color: c, weight: 6, opacity: 0.95, renderer: routeRenderer });
                    pl.bindPopup(`${popupHead}<br>${esc(lineText || '(路線自動)')} ${popupRange}`);
                    pl.bindTooltip(`${esc(name)}　${lineText ? esc(lineText) + ' ' : ''}${esc(nodeText)}`, { sticky: true, className: 'line-hover' });
                    layer.addLayer(pl);
                };
                // 全部の行が1本の線で、色も同じなら、つないで1本に描く（つなぎ目で重なる点は1つにする）
                const mergeable = !single && done.every(d => d.parts.length === 1 && d.c === done[0].c);
                if (mergeable) {
                    const pts = [];
                    done.forEach(d => d.parts[0].forEach((p, i) => {
                        const prev = pts[pts.length - 1];
                        if (!(i === 0 && prev && key([prev[1], prev[0]]) === key([p[1], p[0]]))) pts.push(p);
                    }));
                    addLine(pts, done[0].c);
                }
                done.forEach(({ rec, parts, c }) => {
                    parts.forEach(pts => {
                        total += pathLength(pts); segs.push({ pts, color: c });
                        if (!mergeable) addLine(pts, c);
                    });
                    // 起点・終点の駅名を大きく表示（同一経路内の同じ地点は1回だけ）
                    if (rec.from && rec.to && parts.length === 1) {
                        const pts = parts[0];
                        [[rec.from, pts[0]], [rec.to, pts[pts.length - 1]]].forEach(([label, ll]) => {
                            const lk = label + '|' + ll[0].toFixed(3) + ',' + ll[1].toFixed(3);
                            if (labeled.has(lk)) return;
                            labeled.add(lk);
                            const m = L.circleMarker(ll, { pane: 'stationPane', renderer: stationRenderer, radius: 7, fillColor: '#fff', fillOpacity: 1, color: c, weight: 3 });
                            m.bindTooltip(esc(label), { permanent: true, direction: 'top', offset: [0, -8], className: 'route-station-label' });
                            layer.addLayer(m);
                        });
                    }
                    // コメントを吹き出しで表示（区間の中間地点）
                    if (rec.comment) {
                        const main = parts.reduce((a, b) => (b.length > a.length ? b : a), parts[0]);
                        const mid = main[Math.floor(main.length / 2)];
                        layer.addLayer(L.tooltip({ permanent: true, direction: 'top', offset: [0, -6], className: 'route-comment', opacity: 1 })
                            .setLatLng(mid).setContent(esc(rec.comment).replace(/\n/g, '<br>')));
                    }
                });
            });
            if (layer.getLayers().length) { routeGroup.addLayer(layer); routes.push({ name, color: color || auto, layer, total, segs }); }
        });

        renderPanel(routes, warns);
        const all = L.featureGroup(routes.map(r => r.layer)).getBounds();
        if (all.isValid()) map.fitBounds(all, { padding: [40, 40] });
    }

    load();
})();
