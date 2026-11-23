// 東京近郊区間 大廻りルート検索のページ（OMAWARI_PLAN.md 3.2・3.3）。
// 入力欄、除外路線、URL のクエリ、探索（omawari-worker.js）の起動と中止、結果の表示、CSV のコピー。
(function () {
  'use strict';
  var root = document.getElementById('omawari');
  if (!root) return;
  var GRAPH_URL = root.dataset.graph, WORKER_URL = root.dataset.worker;

  // 除外路線のチェックボックスの地域分け（路線は主に通る地域に入れる。ここに無い路線は「その他」）
  var REGIONS = [
    ['東京', ['山手線', '中央線', '総武線', '京葉線', '赤羽線（埼京線）', '青梅線', '五日市線', '南武線', '武蔵野線']],
    ['神奈川・伊豆', ['東海道線', '横須賀線', '根岸線', '横浜線', '相模線', '鶴見線', '伊東線']],
    ['埼玉', ['東北線（埼京線）', '川越線', '高崎線', '八高線']],
    ['千葉', ['成田線', '外房線', '内房線', '東金線', '久留里線', '鹿島線']],
    ['北関東・福島', ['東北線', '常磐線', '日光線', '烏山線', '水戸線', '水郡線', '両毛線', '上越線', '吾妻線', '信越線']],
    ['甲信', ['篠ノ井線', '大糸線', '小海線']],
  ];

  var $ = function (id) { return document.getElementById(id); };
  var el = {
    form: $('om-form'), from: $('om-from'), to: $('om-to'), swap: $('om-swap'), list: $('om-stations'),
    regions: $('om-regions'), exCount: $('om-ex-count'), exClear: $('om-ex-clear'),
    search: $('om-search'), cancel: $('om-cancel'), progress: $('om-progress'), message: $('om-message'),
    result: $('om-result'), summary: $('om-summary'), status: $('om-status'), tabs: $('om-tabs'), panel: $('om-panel'),
    source: $('om-source'),
  };

  // 本体の normStation と同じ規則
  var norm = function (s) {
    return String(s || '').trim().replace(/駅$/, '').replace(/ヶ/g, 'ケ').replace(/ヵ/g, 'カ').replace(/\s+/g, '');
  };
  var esc = function (s) {
    return String(s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; });
  };
  var km1 = function (x) { return (Math.round(x * 10) / 10).toFixed(1); };

  var graph = null, byName = {}, byId = {}, outside = {};
  var worker = null, lastProgress = null, current = null;   // current: { from, to, exclude, result, tab }

  // ---- メッセージ ----
  var showMessage = function (text) {
    el.message.textContent = text || '';
    el.message.hidden = !text;
  };

  // ---- データの読み込み ----
  fetch(GRAPH_URL)
    .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
    .then(function (g) {
      graph = g;
      if (!g.edges || !g.edges.length) {
        showMessage('データを作れませんでした。' + (g.warnings && g.warnings.length ? '（' + g.warnings.join('／') + '）' : ''));
        el.regions.innerHTML = '';
        return;
      }
      g.stations.forEach(function (s) { byName[norm(s.name)] = s; byId[s.id] = s; });
      (g.outside || []).forEach(function (n) { outside[norm(n)] = true; });
      el.list.innerHTML = g.stations.slice()
        .sort(function (a, b) { return a.name.localeCompare(b.name, 'ja'); })
        .map(function (s) { return '<option value="' + esc(s.name) + '">'; }).join('');
      buildRegions(g.lines);
      if (g.source) {
        el.source.innerHTML = '東京近郊区間の範囲：' +
          (g.sourceUrl ? '<a href="' + esc(g.sourceUrl) + '" rel="noopener">' + esc(g.source) + '</a>' : esc(g.source)) +
          (g.checkedAt ? '（' + esc(g.checkedAt) + ' 確認）' : '');
      }
      el.search.disabled = false;
      fromQuery();
    })
    .catch(function (e) {
      showMessage('データを作れませんでした（' + e.message + '）');
      el.regions.innerHTML = '';
    });

  // ---- 除外路線 ----
  function buildRegions(lines) {
    var known = {};
    var groups = REGIONS.map(function (r) {
      var ls = r[1].filter(function (l) { known[l] = true; return lines.indexOf(l) >= 0; });
      return [r[0], ls];
    });
    var rest = lines.filter(function (l) { return !known[l]; });
    if (rest.length) groups.push(['その他', rest]);
    el.regions.innerHTML = groups.filter(function (g) { return g[1].length; }).map(function (g) {
      return '<details class="om-region"><summary>' + esc(g[0]) + ' <span class="om-region-count sub"></span></summary>' +
        '<div class="om-region-body">' +
        g[1].map(function (l) {
          return '<label class="om-check"><input type="checkbox" name="ex" value="' + esc(l) + '"> ' + esc(l) + '</label>';
        }).join('') +
        '<button type="button" class="om-link-button" data-all="1">すべて除外</button>' +
        '<button type="button" class="om-link-button" data-all="0">すべて戻す</button>' +
        '</div></details>';
    }).join('');
    updateExCount();
  }
  el.regions.addEventListener('change', updateExCount);
  el.regions.addEventListener('click', function (ev) {
    var b = ev.target.closest('button[data-all]');
    if (!b) return;
    b.closest('.om-region').querySelectorAll('input[name=ex]').forEach(function (c) { c.checked = b.dataset.all === '1'; });
    updateExCount();
  });
  el.exClear.addEventListener('click', function () { setExcluded([]); });

  function excluded() {
    return Array.prototype.map.call(el.regions.querySelectorAll('input[name=ex]:checked'), function (c) { return c.value; });
  }
  function setExcluded(list) {
    el.regions.querySelectorAll('input[name=ex]').forEach(function (c) { c.checked = list.indexOf(c.value) >= 0; });
    updateExCount();
  }
  function updateExCount() {
    var n = excluded().length;
    el.exCount.textContent = n ? '（' + n + '路線を除外）' : '（なし）';
    el.regions.querySelectorAll('.om-region').forEach(function (d) {
      var all = d.querySelectorAll('input[name=ex]').length, on = d.querySelectorAll('input[name=ex]:checked').length;
      d.querySelector('.om-region-count').textContent = on ? on + '/' + all + ' 除外' : '';
      if (on) d.open = true;
    });
  }

  // ---- 起点と終点の入れ替え ----
  el.swap.addEventListener('click', function () {
    var t = el.from.value; el.from.value = el.to.value; el.to.value = t;
  });

  // ---- URL のクエリ ----
  function fromQuery() {
    var q = new URLSearchParams(location.search);
    if (q.get('from')) el.from.value = q.get('from');
    if (q.get('to')) el.to.value = q.get('to');
    var ex = (q.get('ex') || '').split(',').map(function (s) { return s.trim(); }).filter(Boolean);
    if (ex.length) setExcluded(ex);
    if (q.get('from') && q.get('to')) startSearch();
  }
  function toQuery(from, to, ex) {
    var q = new URLSearchParams();
    q.set('from', from);
    q.set('to', to);
    if (ex.length) q.set('ex', ex.join(','));
    // 「,」をそのまま見せる（?ex=八高線,両毛線）
    history.replaceState(null, '', location.pathname + '?' + q.toString().replace(/%2C/g, ','));
  }

  // ---- 検索 ----
  el.form.addEventListener('submit', function (ev) { ev.preventDefault(); startSearch(); });
  el.cancel.addEventListener('click', cancelSearch);

  function resolve(input, label) {
    var n = norm(input);
    if (!n) return { error: label + 'を入れてください。' };
    if (byName[n]) return { station: byName[n] };
    if (outside[n]) return { error: '「' + input.trim() + '」は東京近郊区間の外の駅です。' };
    return { error: '「' + input.trim() + '」という駅が見つかりません。駅名を確かめてください。' };
  }

  function startSearch() {
    if (!graph) return;
    showMessage('');
    var f = resolve(el.from.value, '起点'), t = resolve(el.to.value, '終点');
    if (f.error || t.error) { showMessage([f.error, t.error].filter(Boolean).join(' ')); return; }
    if (f.station.id === t.station.id) {
      showMessage('起点と終点が同じ駅です。大廻りでは起点に戻れないので、別の駅にしてください。');
      return;
    }
    el.from.value = f.station.name;
    el.to.value = t.station.name;
    var ex = excluded();
    toQuery(f.station.name, t.station.name, ex);
    stopWorker();
    current = { from: f.station.id, to: t.station.id, exclude: ex, result: null, tab: 0 };
    lastProgress = null;
    el.result.hidden = true;
    setRunning(true);
    el.progress.textContent = '調べています…';
    try {
      worker = new Worker(WORKER_URL);
    } catch (e) {
      setRunning(false);
      showMessage('探索を始められませんでした（' + e.message + '）');
      return;
    }
    worker.onmessage = function (ev) {
      var m = ev.data;
      if (m.type === 'progress') {
        lastProgress = m.progress;
        el.progress.textContent = progressText(m.progress);
      } else if (m.type === 'done') {
        stopWorker();
        setRunning(false);
        finish(m.result);
      }
    };
    worker.onerror = function (e) {
      stopWorker();
      setRunning(false);
      showMessage('探索でエラーが起きました（' + (e.message || '不明') + '）');
    };
    worker.postMessage({ type: 'search', graph: graph, from: current.from, to: current.to, exclude: ex });
  }

  function progressText(p) {
    return '調べています… ' + (p.elapsedMs / 1000).toFixed(1) + '秒、' +
      (p.bestKm ? '最長 約' + km1(p.bestKm) + 'km、' : '') +
      '見つけた道 ' + p.pathsFound.toLocaleString() + '本';
  }

  function cancelSearch() {
    if (!worker) return;
    stopWorker();
    setRunning(false);
    var p = lastProgress;
    finish({
      status: 'cancelled',
      message: '中止しました（そこまでの候補です。最長とは限りません）',
      candidates: p ? p.candidates : [],
      progress: p,
    });
  }

  function stopWorker() {
    if (worker) { worker.terminate(); worker = null; }
  }
  function setRunning(on) {
    el.search.disabled = on;
    el.cancel.hidden = !on;
  }

  function finish(result) {
    var p = result.progress;
    el.progress.textContent = p ? '（' + (p.elapsedMs / 1000).toFixed(1) + '秒、見つけた道 ' + p.pathsFound.toLocaleString() + '本）' : '';
    if (result.status === 'error' || result.status === 'noPath') {
      el.result.hidden = true;
      showMessage(result.message);
      return;
    }
    if (!result.candidates || !result.candidates.length) {
      el.result.hidden = true;
      showMessage(result.status === 'cancelled' ? '中止しました。まだ候補が見つかっていませんでした。' : '候補が見つかりませんでした。');
      return;
    }
    current.result = result;
    current.tab = 0;
    renderResult();
  }

  // ---- 結果の表示 ----
  var nameOf = function (id) { return byId[id] ? byId[id].name : id; };

  function renderResult() {
    var res = current.result, cands = res.candidates;
    el.result.hidden = false;
    el.status.textContent = res.message;
    el.status.className = 'om-status om-status-' + res.status;
    el.tabs.innerHTML = cands.map(function (c, i) {
      return '<button type="button" role="tab" id="om-tab-' + i + '" aria-selected="' + (i === current.tab) + '" data-tab="' + i + '">' +
        '候補' + (i + 1) + '<span class="om-tab-km">約' + km1(c.km) + 'km</span></button>';
    }).join('');
    renderPanel();
  }

  el.tabs.addEventListener('click', function (ev) {
    var b = ev.target.closest('button[data-tab]');
    if (!b) return;
    current.tab = Number(b.dataset.tab);
    el.tabs.querySelectorAll('button').forEach(function (x) { x.setAttribute('aria-selected', String(x === b)); });
    renderPanel();
  });

  function diffText(c, first) {
    var plus = c.lines.filter(function (l) { return first.lines.indexOf(l) < 0; });
    var minus = first.lines.filter(function (l) { return c.lines.indexOf(l) < 0; });
    if (!plus.length && !minus.length) return '候補1と通る路線は同じで、通る区間が違います。';
    return '候補1との違い：' +
      (plus.length ? '通る ' + plus.join('・') : '') +
      (plus.length && minus.length ? '／' : '') +
      (minus.length ? '通らない ' + minus.join('・') : '');
  }

  function renderPanel() {
    var res = current.result, c = res.candidates[current.tab], first = res.candidates[0];
    el.summary.innerHTML =
      '<p class="om-ends-line"><b>' + esc(nameOf(current.from)) + '</b> ▶ <b>' + esc(nameOf(current.to)) + '</b></p>' +
      '<p class="om-figures"><span class="om-km">約' + km1(c.km) + 'km</span>' +
      '<span>' + c.lines.length + '路線</span><span>乗り換え' + c.transfers + '回</span><span>' + c.stations.length + '駅</span></p>' +
      (res.shortest ? '<p class="sub">参考：最短経路 約' + km1(res.shortest.km) + 'km（' +
        res.shortest.legs.map(function (l) { return esc(l.line); }).join('・') + '）</p>' : '') +
      (current.exclude.length ? '<p class="sub">除外した路線：' + esc(current.exclude.join('・')) + '</p>' : '');

    var html = '';
    if (current.tab > 0) html += '<p class="om-diff">' + esc(diffText(c, first)) + '</p>';
    html += '<ol class="om-legs">' + c.legs.map(function (l, i) {
      var mid = l.stations.slice(1, -1).map(nameOf);
      return '<li class="om-leg">' +
        '<div class="om-leg-head">' +
        '<span class="om-leg-line">' + esc(l.line) + '</span>' +
        '<span class="om-leg-ends">' + (i ? '<span class="om-transfer" title="乗り換え">乗換</span>' : '') +
        esc(nameOf(l.from)) + ' ▶ ' + esc(nameOf(l.to)) + '</span>' +
        '<span class="om-leg-km">約' + km1(l.km) + 'km</span>' +
        '</div>' +
        (mid.length ? '<details class="om-leg-via"><summary>途中の駅（' + mid.length + '駅）</summary>' + esc(mid.join('、')) + '</details>' : '') +
        '</li>';
    }).join('') + '</ol>';
    html += '<p class="om-csv"><button type="button" id="om-csv">CSV をコピー</button> ' +
      '<span class="sub" id="om-csv-note">鉄道旅マップの旅の CSV の形（public/csv/ に置くと旅のページになります）</span></p>';
    el.panel.innerHTML = html;
    el.panel.setAttribute('aria-labelledby', 'om-tab-' + current.tab);
    $('om-csv').addEventListener('click', function () { copyCsv(c); });
    root.dispatchEvent(new CustomEvent('omawari:select', { detail: { candidate: c, from: current.from, to: current.to } }));
  }

  // ---- CSV（本体の旅の CSV の形：route,line,company,from,to） ----
  function csvCell(s) { s = String(s); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; }
  function toCsv(c) {
    var route = nameOf(current.from) + '発' + nameOf(current.to) + '行 大廻り';
    var rows = [['route', 'line', 'company', 'from', 'to']];
    // 分岐駅ごとに1行（同じ路線の中で、本体が別の道を選ばないように）
    c.segments.forEach(function (s) { rows.push([route, s.line, '東日本旅客鉄道', nameOf(s.from), nameOf(s.to)]); });
    return rows.map(function (r) { return r.map(csvCell).join(','); }).join('\n') + '\n';
  }
  function copyCsv(c) {
    var text = toCsv(c), note = $('om-csv-note');
    var done = function () { note.textContent = 'コピーしました（' + c.segments.length + '行）'; };
    if (navigator.clipboard && window.isSecureContext) {
      navigator.clipboard.writeText(text).then(done, function () { fallback(text); done(); });
    } else { fallback(text); done(); }
  }
  function fallback(text) {
    var ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand('copy'); } catch (e) { /* 何もしない */ }
    ta.remove();
  }
})();
