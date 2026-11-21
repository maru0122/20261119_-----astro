// ============================================================
// 追加データ（国土数値情報 N02-20 に無い、廃止路線・廃止航路・廃止駅など）
// ------------------------------------------------------------
// ・N02-20_RailroadSection.js / N02-20_Station.js は変更せず、ここだけに追記する。
// ・読み込み時に railwayData / stationData へ統合されるので、経路データ(CSV)からは
//   既存の路線・駅と同じように line / from / to で指定できる。
//
// 追記方法:
//   EXTRA_LINES に { line, company, status, coords:[[経度,緯度],...] } を追加
//   EXTRA_STATIONS に { name, line, company, status, lng, lat } を追加
//   status は「廃止」など任意の文字列。入れると地図上で点線・ピンク系で表示される。
// 座標は [経度, 緯度] の順。航路など曲がる線は途中の点を細かく入れる。
// ============================================================

const EXTRA_LINES = [
    {
        // 松山・小倉フェリー（2025年廃止）※航路の座標は概略。必要に応じて点を追加・修正する
        line: '松山・小倉航路',
        company: '松山・小倉フェリー',
        status: '2025年廃止',
        coords: [
            [132.699, 33.886],  // 松山観光港
            [132.640, 33.870],
            [132.550, 33.840],
            [132.400, 33.820],
            [132.200, 33.780],
            [131.900, 33.740],
            [131.600, 33.780],
            [131.400, 33.820],
            [131.150, 33.860],
            [131.050, 33.890],
            [130.980, 33.915],
            [130.920, 33.915],
            [130.894, 33.9005]  // 小倉港（浅野）
        ]
    }
];

const EXTRA_STATIONS = [
    { name: '松山観光港', line: '松山・小倉航路', company: '松山・小倉フェリー', status: '2025年廃止', lng: 132.699, lat: 33.886 },
    { name: '小倉港',     line: '松山・小倉航路', company: '松山・小倉フェリー', status: '2025年廃止', lng: 130.894, lat: 33.9005 }
];

// ---- 既存データへ統合（変更不要） ----
// 統合対象: このファイルの EXTRA_* に加え、abandoned_railway.js / abandoned_station.js（廃線・廃駅データ）
// ※ index.html で、このファイルより前に abandoned_*.js を読み込むこと
(function () {
    // 「999年廃止」は廃止年不明のデータなので表示用に読み替える
    const fixStatus = f => {
        const st = f.properties && f.properties.EX_status;
        if (st && /^999年/.test(st)) f.properties.EX_status = '廃止(年不明)';
        return f;
    };
    if (typeof railwayData !== 'undefined') {
        if (typeof abandonedRailwayData !== 'undefined') abandonedRailwayData.features.forEach(f => railwayData.features.push(fixStatus(f)));
        EXTRA_LINES.forEach(l => railwayData.features.push({
            type: 'Feature',
            geometry: { type: 'LineString', coordinates: l.coords },
            properties: { N02_001: '99', N02_002: '9', N02_003: l.line, N02_004: l.company, EX_status: l.status || '' }
        }));
    }
    if (typeof stationData !== 'undefined') {
        if (typeof abandonedStationData !== 'undefined') abandonedStationData.features.forEach(f => stationData.features.push(fixStatus(f)));
        EXTRA_STATIONS.forEach(s => stationData.features.push({
            type: 'Feature',
            geometry: { type: 'Point', coordinates: [s.lng, s.lat] },
            properties: { N02_001: '99', N02_002: '9', N02_003: s.line, N02_004: s.company, N02_005: s.name, EX_status: s.status || '' }
        }));
    }
})();
