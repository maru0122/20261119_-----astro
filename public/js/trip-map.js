// 地図（旅・旅人・全体・駅ページ共通）。ビルド時に計算した JSON を読んで描く。
// 描画と UI は public/js/routes.js と同じ（経路計算だけをビルド時に移した）。
// 背景の路線・駅は、全国を 0.5度四方に分けた区画（/geo/base/<区画>.json）のうち、画面に入ったものだけを読み込む。
// 引いた表示（ズーム9未満）では、全国の概略図（/geo/base/overview.json）を使う。
//
// <div id="map"> の data 属性:
//   data-geo="URL"          JSON の URL（または data-json="要素id" でページに埋め込んだ JSON）
//   data-base-url="/geo/base/"  背景の区画の置き場所
//   data-live="URL"         パネルに「最新のシートで表示（ライブ）」を出す
//   data-panel="off"        経路パネルを出さない
//   data-station-base="/stations/"  地図の駅から駅ページへリンクする
// JSON: { routes, warnings, year?: 旅の年（年代表示）, center?: [lat,lng]（駅ページ） }
(function () {
    'use strict';

    const mapEl = document.getElementById('map');
    const GEO_URL = mapEl.dataset.geo;
    const JSON_EL = mapEl.dataset.json;
    const BASE_URL = mapEl.dataset.baseUrl || '';
    const LIVE_URL = mapEl.dataset.live;
    const SHOW_PANEL = mapEl.dataset.panel !== 'off';
    const STATION_BASE = mapEl.dataset.stationBase || '';

    const map = L.map('map', { preferCanvas: true }).setView([35.6812, 139.7671], 13);
    // 背景: 地理院タイル（淡色地図）。CSS（paper-map.css）で生成りに寄せている
    L.tileLayer('https://cyberjapandata.gsi.go.jp/xyz/pale/{z}/{x}/{y}.png', {
        attribution: '<a href="https://maps.gsi.go.jp/development/ichiran.html" target="_blank" rel="noopener">地理院タイル</a> / 国土数値情報（鉄道データ）',
        maxZoom: 18, minZoom: 5
    }).addTo(map);

    const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    const fmtKm = m => (m / 1000).toLocaleString('ja-JP', { minimumFractionDigits: 1, maximumFractionDigits: 1 }) + 'km';

    // ---------- 年代表示（旅ページ）: 旅の年より前に廃止されたものは出さず、その年以降に廃止されたものは現役として描く ----------
    let YEAR = null;
    const goneThen = y => YEAR !== null && y !== null && y !== undefined && y < YEAR;
    const aliveThen = y => YEAR !== null && y !== null && y !== undefined && y >= YEAR;

    // ---------- 背景: 路線（紙の時刻表の路線図風: JR は太線、私鉄は細線、新幹線は別色、廃線は薄いグレーの点線） ----------
    const baseRenderer = L.canvas({ tolerance: 6 });
    function makeLine(l) {
        const isJR = (l.c || '').includes('旅客鉄道');
        const dashed = l.s && !aliveThen(l.y);
        const style = dashed ? { color: '#8f897f', weight: 1.5, dashArray: '3 4', opacity: 0.75 }
            : l.o === '1' ? { color: '#1F3550', weight: 3, opacity: 0.5 }
            : isJR ? { color: '#3d3833', weight: 2.6, opacity: 0.6 }
            : { color: '#6b635a', weight: 1.3, opacity: 0.6 };
        const pl = L.polyline(l.p, { ...style, renderer: baseRenderer });
        pl.bindPopup(`<b>${esc(l.c)}</b><br>${esc(l.n)}${l.s ? '<br>(' + esc(l.s) + ')' : ''}`);
        pl.bindTooltip(`${esc(l.n)}（${esc(l.c)}）${l.s ? ' ' + esc(l.s) : ''}`, { sticky: true, className: 'line-hover', direction: 'top' });
        return pl;
    }

    // ---------- 背景: 区画の読み込み ----------
    const Z_TILES = 9; // これ以上のズームで区画を読む。未満は概略図
    const overviewLayer = L.layerGroup();
    const tileLayer = L.layerGroup();
    let overview = null, tileSet = new Set();
    const loadedTiles = new Set(), seenLines = new Set();
    let stationList = []; // [緯度, 経度, 駅名, 廃止?, stationId, 路線名, 駅ページあり?, 廃止年]
    async function initBase() {
        if (!BASE_URL) return;
        try {
            const res = await fetch(BASE_URL + 'overview.json');
            overview = await res.json();
        } catch (e) { console.error('背景の読み込みに失敗', e); return; }
        tileSet = new Set(overview.tiles);
        for (const l of overview.lines) if (!goneThen(l.y)) overviewLayer.addLayer(makeLine(l));
        updateBase();
    }
    function updateBase() {
        if (!overview) return;
        if (map.getZoom() < Z_TILES) { map.removeLayer(tileLayer); overviewLayer.addTo(map); return; }
        map.removeLayer(overviewLayer); tileLayer.addTo(map);
        const T = overview.tile, b = map.getBounds().pad(0.2);
        for (let x = Math.floor(b.getWest() / T); x <= Math.floor(b.getEast() / T); x++) {
            for (let y = Math.floor(b.getSouth() / T); y <= Math.floor(b.getNorth() / T); y++) {
                const k = x + '_' + y;
                if (!tileSet.has(k) || loadedTiles.has(k)) continue;
                loadedTiles.add(k);
                fetch(BASE_URL + k + '.json').then(r => r.json()).then(t => {
                    for (const l of t.lines) {
                        if (seenLines.has(l.i)) continue; // 区画をまたぐ線は1回だけ描く
                        seenLines.add(l.i);
                        if (!goneThen(l.y)) tileLayer.addLayer(makeLine(l));
                    }
                    for (const s of t.stations) if (!goneThen(s[7])) stationList.push(s);
                    updateVisibleStations();
                }).catch(e => { loadedTiles.delete(k); console.error('区画の読み込みに失敗', k, e); });
            }
        }
    }

    // ---------- 背景: 駅（ズーム13以上で画面内だけ。basemap.js と同じ） ----------
    map.createPane('stationPane');
    map.getPane('stationPane').style.zIndex = 460;
    const stationRenderer = L.svg({ pane: 'stationPane' });
    const visibleStationLayer = L.layerGroup().addTo(map);
    function updateVisibleStations() {
        visibleStationLayer.clearLayers();
        if (map.getZoom() < 13) return;
        const bounds = map.getBounds();
        for (const [lat, lng, name, abolishedFlag, id, lines, hasPage, y] of stationList) {
            if (!bounds.contains([lat, lng])) continue;
            const abolished = abolishedFlag && !aliveThen(y);
            const marker = L.circleMarker([lat, lng], {
                pane: 'stationPane', renderer: stationRenderer, radius: 4,
                fillColor: abolished ? '#e8e2d2' : '#ffffff', color: abolished ? '#8f897f' : '#2A2622',
                weight: 1.5, opacity: 1, fillOpacity: 1
            });
            marker.bindTooltip(esc(name), { permanent: true, direction: 'right', offset: [6, 0], className: 'station-label' });
            const link = hasPage && STATION_BASE ? `<br><a href="${esc(STATION_BASE + encodeURIComponent(id))}/">駅のページへ</a>` : '';
            const note = abolishedFlag ? `<br>(${y ? y + '年' : ''}廃止)` : '';
            marker.bindPopup(`<b>${esc(name)}駅</b><br>${esc(lines)}${note}${link}`);
            visibleStationLayer.addLayer(marker);
        }
    }
    map.on('moveend', () => { updateBase(); updateVisibleStations(); });

    // ---------- 経路（routes.js の描画部分と同じ） ----------
    map.createPane('routePane'); map.getPane('routePane').style.zIndex = 450;
    const routeRenderer = L.svg({ pane: 'routePane' });
    const routeGroup = L.layerGroup().addTo(map);

    const panel = document.createElement('div');
    panel.id = 'route-panel';
    if (SHOW_PANEL) (mapEl.parentElement || document.body).appendChild(panel);
    L.DomEvent.disableClickPropagation(panel); L.DomEvent.disableScrollPropagation(panel);

    // 異なる色の経路が重なる区間を、各色の線を横に並べて上描きする
    const overlayGroup = L.layerGroup().addTo(map);
    let overlayRuns = [];
    const BASE_W = 7;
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
        on.forEach(r => r.segs.forEach(sg => {
            let run = [], runKey = null;
            const flush = () => { if (run.length > 1) overlayRuns.push({ run, colors: runKey.split('|') }); run = []; runKey = null; };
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
                color: col, weight: w, opacity: 0.8, renderer: routeRenderer, interactive: false, lineCap: 'butt'
            })));
        });
    }
    map.on('zoomend', renderOverlay);

    // ---------- 駅名・コメントの重なりを避ける ----------
    // 画面上で重なるものは、優先度の高い順（日ごとの最初と最後の駅 → ほかの駅 → コメント）に残し、残りを隠す。
    // ズームが変わるたび、経路の表示を切り替えるたびに選び直す。
    const labelItems = []; // { tip: L.Tooltip, prio, order }
    const sameAt = (a, b) => !!a && !!b && Math.abs(a[0] - b[0]) < 1e-4 && Math.abs(a[1] - b[1]) < 1e-4;
    const GAP = 2; // ラベルどうしの最小のすき間（px）
    let declutterQueued = false;
    function declutter() {
        if (declutterQueued) return;
        declutterQueued = true;
        requestAnimationFrame(() => {
            declutterQueued = false;
            const live = labelItems.filter(it => it.tip._map && it.tip.getElement());
            live.forEach(it => it.tip.getElement().classList.remove('label-hidden'));
            const rects = live.map(it => it.tip.getElement().getBoundingClientRect()); // まとめて測る
            const order = live.map((it, i) => i).sort((a, b) => live[a].prio - live[b].prio || live[a].order - live[b].order);
            const kept = [];
            for (const i of order) {
                const r = rects[i];
                const hit = kept.some(k => r.left < k.right + GAP && r.right + GAP > k.left && r.top < k.bottom + GAP && r.bottom + GAP > k.top);
                if (hit) live[i].tip.getElement().classList.add('label-hidden');
                else kept.push(r);
            }
        });
    }
    map.on('zoomend', declutter);

    function buildRoute(r) {
        const layer = L.featureGroup(), segs = [];
        const allPts = r.legs.flatMap(l => l.parts.flat());
        const firstAt = allPts[0], lastAt = allPts[allPts.length - 1];
        for (const leg of r.legs) {
            const users = [leg.user1, leg.user2].filter(Boolean).join(' / ');
            for (const pts of leg.parts) {
                segs.push({ pts, color: leg.color });
                const pl = L.polyline(pts, { color: leg.color, weight: 7, opacity: 0.7, lineCap: 'round', lineJoin: 'round', renderer: routeRenderer });
                pl.bindPopup(`<b>${esc(r.name)}</b>${leg.date ? '<br>' + esc(leg.date) : ''}${users ? '<br>' + esc(users) : ''}<br>${esc(leg.line || '(路線自動)')} ${esc(leg.from)}${leg.from || leg.to ? '〜' : '全線'}${esc(leg.to)}`);
                pl.bindTooltip(`${esc(r.name)}　${leg.line ? esc(leg.line) + ' ' : ''}${esc(leg.from)}${leg.from || leg.to ? '〜' : ''}${esc(leg.to)}`, { sticky: true, className: 'line-hover' });
                layer.addLayer(pl);
            }
            for (const lb of leg.labels) { // 起点・終点の駅名を大きく表示
                const m = L.circleMarker(lb.at, { pane: 'stationPane', renderer: stationRenderer, radius: 6, fillColor: '#fff', fillOpacity: 1, color: '#2A2622', weight: 2 });
                m.bindTooltip(esc(lb.name), { permanent: true, direction: 'top', offset: [0, -8], className: 'route-station-label' });
                m.bindPopup(`<b>${esc(lb.name)}</b>`); // 駅名が重なりで隠れたときは、丸をクリックして読む
                layer.addLayer(m);
                // 日ごとの最初と最後の駅名を優先して残す
                const edge = sameAt(lb.at, firstAt) || sameAt(lb.at, lastAt);
                labelItems.push({ tip: m.getTooltip(), prio: edge ? 0 : 1, order: labelItems.length });
            }
            if (leg.commentAt) { // コメントを付箋で表示（区間の中間地点）。重なって隠れたときは、小さな印をクリックして読む
                const html = esc(leg.comment).replace(/\n/g, '<br>');
                const m = L.circleMarker(leg.commentAt, { pane: 'stationPane', renderer: stationRenderer, radius: 4, fillColor: '#f3ead2', fillOpacity: 1, color: '#a08a55', weight: 1.5 });
                m.bindTooltip(html, { permanent: true, direction: 'top', offset: [0, -6], className: 'route-comment', opacity: 1 });
                m.bindPopup(`<div class="route-comment-popup">${html}</div>`);
                layer.addLayer(m);
                labelItems.push({ tip: m.getTooltip(), prio: 2, order: labelItems.length });
            }
        }
        return { name: r.name, color: r.color, total: r.total, layer, segs, on: true };
    }

    function renderPanel(routes, warns, status) {
        panel.innerHTML = '<h4>経路</h4>';
        if (status) panel.insertAdjacentHTML('beforeend', `<div class="warn">${esc(status)}</div>`);
        const totalEl = document.createElement('div'); totalEl.className = 'total';
        const updateTotal = () => {
            const on = routes.filter(r => r.on);
            totalEl.textContent = on.length ? `総距離 ${fmtKm(on.reduce((s, r) => s + r.total, 0))}` : '';
        };
        panel.appendChild(totalEl);
        routes.forEach(r => {
            const row = document.createElement('div'); row.className = 'rt';
            row.innerHTML = `<input type="checkbox" checked><span class="sw" style="background:${esc(r.color)}"></span><a>${esc(r.name)}</a><span class="km">${fmtKm(r.total)}</span>`;
            const cb = row.querySelector('input');
            cb.onchange = () => { r.on = cb.checked; cb.checked ? routeGroup.addLayer(r.layer) : routeGroup.removeLayer(r.layer); updateTotal(); updateOverlay(routes); declutter(); };
            row.querySelector('a').onclick = () => { const b = r.layer.getBounds(); if (b.isValid()) map.fitBounds(b, { padding: [40, 40] }); };
            panel.appendChild(row);
        });
        updateTotal();
        updateOverlay(routes);
        warns.forEach(w => panel.insertAdjacentHTML('beforeend', `<div class="warn">⚠ ${esc(w)}</div>`));
        if (LIVE_URL) panel.insertAdjacentHTML('beforeend', `<a class="live" href="${esc(LIVE_URL)}">最新のシートで表示（ライブ）</a>`);
    }

    async function load() {
        let data;
        try {
            if (JSON_EL) data = JSON.parse(document.getElementById(JSON_EL).textContent);
            else {
                const res = await fetch(GEO_URL);
                if (!res.ok) throw new Error('HTTP ' + res.status);
                data = await res.json();
            }
        } catch (e) {
            console.error(e); renderPanel([], [], '経路データの取得に失敗: ' + e.message); return;
        }
        YEAR = data.year || null;
        const routes = data.routes.map(buildRoute);
        routes.forEach(r => routeGroup.addLayer(r.layer));
        renderPanel(routes, data.warnings || []);
        if (data.center) { // 駅ページ: 駅を中心に表示し、駅に印をつける
            map.setView(data.center, 14);
            L.circleMarker(data.center, { pane: 'stationPane', renderer: stationRenderer, radius: 9, fillColor: '#fff', fillOpacity: 1, color: '#5B3F86', weight: 4, interactive: false }).addTo(map);
        } else {
            const all = L.featureGroup(routes.map(r => r.layer)).getBounds();
            if (all.isValid()) map.fitBounds(all, { padding: [40, 40] });
        }
        declutter();
        initBase(); // 表示範囲が決まってから背景を読む
    }

    load();
})();
