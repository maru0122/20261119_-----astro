// 元 index.html の inline script を移植したもの。
// 変更点: ROUTE_CSV_URL を ?csv= → <div id="map" data-csv="..."> の順で取得する。
const map = L.map('map', {
    preferCanvas: true
}).setView([35.6812, 139.7671], 13);

L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}', {
    attribution: '&copy; Esri',
    maxZoom: 16
}).addTo(map);

// 経路CSVのURL（?csv=URL で上書き可）。各旅行ページが data-csv に設定する
const ROUTE_CSV_URL = new URLSearchParams(location.search).get('csv') || document.getElementById('map').dataset.csv || '';
// 経路表示時に既存の全線表示を薄くする
const DIM_BASE = true;

// 1. 路線データの描画
if (typeof railwayData !== 'undefined') {
    L.geoJSON(railwayData, {
        renderer: L.canvas({ tolerance: 6 }), // 細い線でもマウスが近ければ反応させる
        style: function(feature) {
            const props = feature.properties || {};
            const isJR = (props.N02_004 || '').includes('旅客鉄道');
            if (props.EX_status) { // 廃止路線・航路など（extra-data.js）
                return { color: '#ff66cc', weight: 2.5, dashArray: '6 6', opacity: (DIM_BASE && ROUTE_CSV_URL) ? 0.5 : 0.9 };
            }
            return {
                color: isJR ? '#00ffcc' : '#ff7700',
                weight: 2.5,
                opacity: (DIM_BASE && ROUTE_CSV_URL) ? 0.3 : 0.8
            };
        },
        onEachFeature: function(feature, layer) {
            const props = feature.properties || {};
            layer.bindPopup(`<b>${props.N02_004 || ''}</b><br>${props.N02_003 || ''}${props.EX_status ? '<br>(' + props.EX_status + ')' : ''}`);
            // マウスを近づけると路線名を表示（カーソルに追従）
            layer.bindTooltip(`${props.N02_003 || ''}（${props.N02_004 || ''}）${props.EX_status ? ' ' + props.EX_status : ''}`, { sticky: true, className: 'line-hover', direction: 'top' });
        }
    }).addTo(map);
}

// 2. 駅データの座標・名前をメモリに配列化（ここではDOMを作らないため極めて高速）
const stationList = [];
if (typeof stationData !== 'undefined') {
    stationData.features.forEach(feature => {
        const geom = feature.geometry || {};
        const props = feature.properties || {};
        let lat, lng;

        if (geom.type === 'MultiLineString' && geom.coordinates.length > 0) {
            const firstLine = geom.coordinates[0];
            const midIndex = Math.floor(firstLine.length / 2);
            lng = firstLine[midIndex][0];
            lat = firstLine[midIndex][1];
        } else if (geom.type === 'LineString' && geom.coordinates.length > 0) {
            const midIndex = Math.floor(geom.coordinates.length / 2);
            lng = geom.coordinates[midIndex][0];
            lat = geom.coordinates[midIndex][1];
        } else if (geom.type === 'Point') {
            lng = geom.coordinates[0];
            lat = geom.coordinates[1];
        }

        if (lat !== undefined && lng !== undefined) {
            stationList.push({
                lat: lat,
                lng: lng,
                name: props.N02_005 || '駅名未設定',
                line: props.N02_003 || '',
                company: props.N02_004 || '',
                status: props.EX_status || ''
            });
        }
    });
}

// 3. 画面内の駅だけを描画するレイヤー
// 駅は経路線(routePane: 450)より上に表示する
map.createPane('stationPane');
map.getPane('stationPane').style.zIndex = 460;
// SVGレンダラ(透明部分はマウス操作が下の線に届く)。canvasだと全面を覆い、下の路線のホバー/クリックを遮る
const stationRenderer = L.svg({ pane: 'stationPane' });
const visibleStationLayer = L.layerGroup().addTo(map);

function updateVisibleStations() {
    visibleStationLayer.clearLayers();

    // ズーム13未満（引きの表示）では文字を作らずスキップ
    if (map.getZoom() < 13) return;

    const bounds = map.getBounds();

    // 画面内（bounds内）にある駅（せいぜい数十件）だけピンとラベルを生成
    for (let i = 0; i < stationList.length; i++) {
        const st = stationList[i];
        if (bounds.contains([st.lat, st.lng])) {
            const marker = L.circleMarker([st.lat, st.lng], {
                pane: 'stationPane',
                renderer: stationRenderer,
                radius: 5,
                fillColor: st.status ? '#ff66cc' : '#ffffff',
                color: st.status ? '#ff66cc' : '#00ffff',
                weight: 2,
                opacity: 1,
                fillOpacity: 0.9
            });

            marker.bindTooltip(st.name, {
                permanent: true,
                direction: 'right',
                offset: [6, 0],
                className: 'station-label'
            });

            marker.bindPopup(`<b>${st.name}駅</b><br>${st.company} / ${st.line}${st.status ? '<br>(' + st.status + ')' : ''}`);
            visibleStationLayer.addLayer(marker);
        }
    }
}

// 移動・ズームが終わった時だけ画面内判定を実行
map.on('moveend', updateVisibleStations);
updateVisibleStations();
