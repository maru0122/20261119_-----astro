// 地図（旅・旅人・全体・駅ページ共通）。ビルド時に計算した JSON を読んで描く。
// 描画と UI は public/js/routes.js と同じ（経路計算だけをビルド時に移した）。背景の路線・駅は周辺だけを JSON に含めている。
//
// <div id="map"> の data 属性:
//   data-geo="URL"          JSON の URL（または data-json="要素id" でページに埋め込んだ JSON）
//   data-live="URL"         パネルに「最新のシートで表示（ライブ）」を出す
//   data-panel="off"        経路パネルを出さない
//   data-station-base="/stations/"  地図の駅から駅ページへリンクする
// JSON: { routes, warnings, base: { lines, stations }, center?: [lat,lng] }
(function () {
    'use strict';

    const mapEl = document.getElementById('map');
    const GEO_URL = mapEl.dataset.geo;
    const JSON_EL = mapEl.dataset.json;
    const LIVE_URL = mapEl.dataset.live;
    const SHOW_PANEL = mapEl.dataset.panel !== 'off';
    const STATION_BASE = mapEl.dataset.stationBase || '';

    const map = L.map('map', { preferCanvas: true }).setView([35.6812, 139.7671], 13);
    L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}', {
        attribution: '&copy; Esri / 国土数値情報（鉄道データ）', maxZoom: 16
    }).addTo(map);

    const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    const fmtKm = m => (m / 1000).toLocaleString('ja-JP', { minimumFractionDigits: 1, maximumFractionDigits: 1 }) + 'km';

    // ---------- 背景: 路線（basemap.js と同じ配色。経路があるので薄く表示） ----------
    function drawBaseLines(lines) {
        const renderer = L.canvas({ tolerance: 6 });
        for (const l of lines) {
            const isJR = (l.c || '').includes('旅客鉄道');
            const style = l.s
                ? { color: '#ff66cc', weight: 2.5, dashArray: '6 6', opacity: 0.5 }
                : { color: isJR ? '#00ffcc' : '#ff7700', weight: 2.5, opacity: 0.3 };
            const pl = L.polyline(l.p, { ...style, renderer });
            const note = l.s || l.x; // x: 旅の年には現役だった線の廃止年
            pl.bindPopup(`<b>${esc(l.c)}</b><br>${esc(l.n)}${note ? '<br>(' + esc(note) + ')' : ''}`);
            pl.bindTooltip(`${esc(l.n)}（${esc(l.c)}）${note ? ' ' + esc(note) : ''}`, { sticky: true, className: 'line-hover', direction: 'top' });
            pl.addTo(map);
        }
    }

    // ---------- 背景: 駅（ズーム13以上で画面内だけ。basemap.js と同じ） ----------
    map.createPane('stationPane');
    map.getPane('stationPane').style.zIndex = 460;
    const stationRenderer = L.svg({ pane: 'stationPane' });
    const visibleStationLayer = L.layerGroup().addTo(map);
    let stationList = [];
    function updateVisibleStations() {
        visibleStationLayer.clearLayers();
        if (map.getZoom() < 13) return;
        const bounds = map.getBounds();
        for (const [lat, lng, name, abolished, id, lines, hasPage] of stationList) {
            if (!bounds.contains([lat, lng])) continue;
            const marker = L.circleMarker([lat, lng], {
                pane: 'stationPane', renderer: stationRenderer, radius: 5,
                fillColor: abolished ? '#ff66cc' : '#ffffff', color: abolished ? '#ff66cc' : '#00ffff',
                weight: 2, opacity: 1, fillOpacity: 0.9
            });
            marker.bindTooltip(esc(name), { permanent: true, direction: 'right', offset: [6, 0], className: 'station-label' });
            const link = hasPage && STATION_BASE ? `<br><a href="${esc(STATION_BASE + encodeURIComponent(id))}/">駅のページへ</a>` : '';
            marker.bindPopup(`<b>${esc(name)}駅</b><br>${esc(lines)}${abolished ? '<br>(廃止)' : ''}${link}`);
            visibleStationLayer.addLayer(marker);
        }
    }
    map.on('moveend', updateVisibleStations);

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
    const BASE_W = 6;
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
                color: col, weight: w, opacity: 1, renderer: routeRenderer, interactive: false, lineCap: 'butt'
            })));
        });
    }
    map.on('zoomend', renderOverlay);

    function buildRoute(r) {
        const layer = L.featureGroup(), segs = [];
        for (const leg of r.legs) {
            const users = [leg.user1, leg.user2].filter(Boolean).join(' / ');
            for (const pts of leg.parts) {
                segs.push({ pts, color: leg.color });
                const pl = L.polyline(pts, { color: leg.color, weight: 6, opacity: 0.95, renderer: routeRenderer });
                pl.bindPopup(`<b>${esc(r.name)}</b>${leg.date ? '<br>' + esc(leg.date) : ''}${users ? '<br>' + esc(users) : ''}<br>${esc(leg.line || '(路線自動)')} ${esc(leg.from)}${leg.from || leg.to ? '〜' : '全線'}${esc(leg.to)}`);
                pl.bindTooltip(`${esc(r.name)}　${leg.line ? esc(leg.line) + ' ' : ''}${esc(leg.from)}${leg.from || leg.to ? '〜' : ''}${esc(leg.to)}`, { sticky: true, className: 'line-hover' });
                layer.addLayer(pl);
            }
            for (const lb of leg.labels) { // 起点・終点の駅名を大きく表示
                const m = L.circleMarker(lb.at, { pane: 'stationPane', renderer: stationRenderer, radius: 7, fillColor: '#fff', fillOpacity: 1, color: leg.color, weight: 3 });
                m.bindTooltip(esc(lb.name), { permanent: true, direction: 'top', offset: [0, -8], className: 'route-station-label' });
                layer.addLayer(m);
            }
            if (leg.commentAt) { // コメントを吹き出しで表示（区間の中間地点）
                layer.addLayer(L.tooltip({ permanent: true, direction: 'top', offset: [0, -6], className: 'route-comment', opacity: 1 })
                    .setLatLng(leg.commentAt).setContent(esc(leg.comment).replace(/\n/g, '<br>')));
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
            cb.onchange = () => { r.on = cb.checked; cb.checked ? routeGroup.addLayer(r.layer) : routeGroup.removeLayer(r.layer); updateTotal(); updateOverlay(routes); };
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
        drawBaseLines(data.base.lines);
        stationList = data.base.stations;
        const routes = data.routes.map(buildRoute);
        routes.forEach(r => routeGroup.addLayer(r.layer));
        renderPanel(routes, data.warnings || []);
        if (data.center) { // 駅ページ: 駅を中心に表示し、駅に印をつける
            map.setView(data.center, 15);
            L.circleMarker(data.center, { pane: 'stationPane', renderer: stationRenderer, radius: 9, fillColor: '#fff', fillOpacity: 1, color: '#00ffcc', weight: 4, interactive: false }).addTo(map);
        } else {
            const all = L.featureGroup(routes.map(r => r.layer)).getBounds();
            if (all.isValid()) map.fitBounds(all, { padding: [40, 40] });
        }
        updateVisibleStations();
    }

    load();
})();
