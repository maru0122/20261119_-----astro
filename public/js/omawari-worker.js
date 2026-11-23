// 大廻りルート検索の探索（OMAWARI_PLAN.md 3.5）。Web Worker として動く。
// Node からも試せるように、探索の中身は OmawariSearch として外に出す（scripts/omawari-search-test.ts）。
//
// メッセージ
//   受け取る: { type: 'search', graph?, graphUrl?, from, to, exclude: string[], k?, timeLimitMs?, overlap? }
//            from / to は stationId。graph を渡さなければ graphUrl（既定 /geo/omawari-graph.json）を読む
//   送る:     { type: 'progress', progress }  途中経過（いちばん長い距離、見つけた道の数、今の候補）
//            { type: 'done', result }        status は complete / timeout / noPath / error
//   中止：探索は同期のループなので、メッセージでは止まらない。ページ側で worker.terminate() し、
//        最後に届いた progress.candidates を使う。
(function (root) {
  'use strict';

  var DEFAULTS = { k: 5, timeLimitMs: 10000, overlap: 0.9, progressMs: 250 };

  // ---- 準備：除外路線を外し、起点・終点が途中の駅なら辺を切る ----

  function prepare(graph, fromId, toId, exclude) {
    if (!graph || !graph.edges || !graph.edges.length) return { error: 'noData', message: 'データを作れませんでした' };
    if (fromId === toId) return { error: 'same', message: '起点と終点が同じです' };
    var inArea = {};
    graph.stations.forEach(function (s) { inArea[s.id] = s; });
    var ex = {};
    (exclude || []).forEach(function (l) { ex[l] = true; });

    var edges = [];
    graph.edges.forEach(function (e, i) {
      if (ex[e.line] || e.a === e.b) return;   // 同じ分岐駅に戻る辺は、大廻りでは使えない
      var stations = [e.a].concat(e.via, [e.b]);
      var cum = [0].concat(e.viaKm || [], [e.km]);
      edges.push({ orig: i, line: e.line, stations: stations, cum: cum });
    });

    var endpoints = function () {
      var m = {};
      edges.forEach(function (e) { m[e.stations[0]] = true; m[e.stations[e.stations.length - 1]] = true; });
      return m;
    };
    var place = function (id, label) {
      if (!inArea[id]) return { error: 'notInArea', message: label + 'は東京近郊区間の駅ではありません' };
      if (endpoints()[id]) return null;
      for (var i = 0; i < edges.length; i++) {
        var e = edges[i], p = e.stations.indexOf(id);
        if (p <= 0 || p >= e.stations.length - 1) continue;
        // 辺を2つに切る
        var c = e.cum[p];
        edges.splice(i, 1,
          { orig: e.orig, line: e.line, stations: e.stations.slice(0, p + 1), cum: e.cum.slice(0, p + 1) },
          { orig: e.orig, line: e.line, stations: e.stations.slice(p), cum: e.cum.slice(p).map(function (x) { return x - c; }) });
        return null;
      }
      return { error: 'excluded', message: label + 'の駅を通る路線が、すべて除外されています' };
    };
    var err = place(fromId, '起点') || place(toId, '終点');
    if (err) return err;

    // 点（分岐駅・終端・起点・終点）に番号を付ける
    var ids = [], ix = {};
    var nodeOf = function (id) { if (!(id in ix)) { ix[id] = ids.length; ids.push(id); } return ix[id]; };
    var E = edges.map(function (e) {
      return {
        orig: e.orig, line: e.line, stations: e.stations, cum: e.cum,
        a: nodeOf(e.stations[0]), b: nodeOf(e.stations[e.stations.length - 1]), km: e.cum[e.cum.length - 1],
      };
    });
    var adj = ids.map(function () { return []; });
    E.forEach(function (e, i) {
      adj[e.a].push({ e: i, v: e.b, km: e.km });
      adj[e.b].push({ e: i, v: e.a, km: e.km });
    });
    // 長い辺から試す（長い道を早く見つけると、枝切りがよく効く）
    adj.forEach(function (l) { l.sort(function (x, y) { return y.km - x.km; }); });
    return { ids: ids, edges: E, adj: adj, s: ix[fromId], t: ix[toId], graph: graph };
  }

  // ---- 道を、路線ごとの区間に直す ----

  function toRoute(prep, path) {
    var cur = prep.s, km = 0, stations = [prep.ids[cur]], legs = [], segments = [];
    path.forEach(function (ei) {
      var e = prep.edges[ei], fwd = e.a === cur;
      var st = fwd ? e.stations : e.stations.slice().reverse();
      km += e.km;
      // 分岐駅から分岐駅までの区間（CSV に使う。同じ路線の中で道があいまいにならないように）
      segments.push({ line: e.line, from: st[0], to: st[st.length - 1], km: e.km, stations: st.slice() });
      stations.push.apply(stations, st.slice(1));
      var last = legs[legs.length - 1];
      if (last && last.line === e.line) {
        last.to = st[st.length - 1];
        last.km += e.km;
        last.stations.push.apply(last.stations, st.slice(1));
      } else {
        legs.push({ line: e.line, from: st[0], to: st[st.length - 1], km: e.km, stations: st.slice() });
      }
      cur = fwd ? e.b : e.a;
    });
    var lines = [];
    legs.forEach(function (l) { if (lines.indexOf(l.line) < 0) lines.push(l.line); });
    return {
      km: km, legs: legs, segments: segments, stations: stations, lines: lines,
      transfers: Math.max(0, legs.length - 1),
      edges: path.map(function (ei) { return prep.edges[ei].orig; }),   // 元のグラフの辺の番号（地図に使う）
    };
  }

  // ---- 最短経路（参考） ----

  function shortest(prep) {
    var n = prep.ids.length, d = new Array(n).fill(Infinity), back = new Array(n).fill(-1), done = new Uint8Array(n);
    d[prep.s] = 0;
    for (;;) {
      var u = -1, best = Infinity;
      for (var i = 0; i < n; i++) if (!done[i] && d[i] < best) { best = d[i]; u = i; }
      if (u < 0 || u === prep.t) break;
      done[u] = 1;
      prep.adj[u].forEach(function (a) {
        if (d[u] + a.km < d[a.v]) { d[a.v] = d[u] + a.km; back[a.v] = a.e; }
      });
    }
    if (!isFinite(d[prep.t])) return null;
    var path = [], v = prep.t;
    while (v !== prep.s) {
      var e = prep.edges[back[v]];
      path.unshift(back[v]);
      v = e.a === v ? e.b : e.a;
    }
    return toRoute(prep, path);
  }

  // ---- 探索：点を二度通らない道を、深さ優先で長い順に上位 k 件 ----

  function search(prep, opts, onProgress) {
    opts = Object.assign({}, DEFAULTS, opts || {});
    var now = function () { return Date.now(); };
    var t0 = now(), lastProgress = t0;
    var n = prep.ids.length, E = prep.edges, adj = prep.adj, s = prep.s, t = prep.t;
    var visited = new Uint8Array(n);
    var seen = new Int32Array(n), seenMark = 0;   // 枝切りの到達範囲（mark で毎回の初期化を省く）
    var top1 = new Float64Array(n), top2 = new Float64Array(n);
    var stack = new Int32Array(n);
    var path = [], best = [];   // best: { km, path, set }
    var steps = 0, pathsFound = 0, pruned = 0, timedOut = false;

    var threshold = function () { return best.length < opts.k ? -1 : best[best.length - 1].km; };

    // 通る辺の重なり（距離で測る）。短い方の道の 9 割以上が同じなら「似ている」
    var sharedKm = function (setA, pathB) {
      var x = 0;
      for (var i = 0; i < pathB.length; i++) if (setA[pathB[i]]) x += E[pathB[i]].km;
      return x;
    };
    var record = function (len) {
      pathsFound++;
      if (len <= threshold()) return;
      var set = {};
      path.forEach(function (e) { set[e] = true; });
      var similar = [];
      for (var i = 0; i < best.length; i++) {
        var c = best[i];
        if (sharedKm(set, c.path) / Math.min(len, c.km) >= opts.overlap) {
          if (c.km >= len) return;   // もっと長い似た候補がある
          similar.push(c);
        }
      }
      best = best.filter(function (c) { return similar.indexOf(c) < 0; });
      best.push({ km: len, path: path.slice(), set: set });
      best.sort(function (a, b) { return b.km - a.km; });
      if (best.length > opts.k) best.length = opts.k;
    };

    var snapshot = function () {
      return {
        elapsedMs: now() - t0, steps: steps, pathsFound: pathsFound, pruned: pruned,
        bestKm: best.length ? best[0].km : 0,
        candidates: best.map(function (c) { return toRoute(prep, c.path); }),
      };
    };

    // 今いる点 u から、まだ通っていない点だけを通って行ける範囲で、残りの道の長さの上限を出す。
    // 終点に行けなければ -1。上限：道の上の点は、つながる辺を2本まで（u と終点は1本）しか使わないので、
    // 各点のつながる辺の長い方から2本（u と終点は1本）を足して2で割る。
    var bound = function (u) {
      seenMark++;
      var sp = 0;
      stack[sp++] = u;
      seen[u] = seenMark;
      var reachT = false;
      while (sp) {
        var x = stack[--sp];
        top1[x] = 0; top2[x] = 0;
        var l = adj[x];
        for (var i = 0; i < l.length; i++) {
          var v = l[i].v;
          if (visited[v] || seen[v] === seenMark) continue;
          seen[v] = seenMark;
          if (v === t) reachT = true;
          stack[sp++] = v;
        }
      }
      if (!reachT) return -1;
      var sum = 0;
      for (var a = 0; a < n; a++) {
        if (seen[a] !== seenMark) continue;
        var la = adj[a];
        for (var j = 0; j < la.length; j++) {
          var b = la[j].v;
          if (seen[b] !== seenMark || b === a) continue;
          var w = la[j].km;
          if (w > top1[a]) { top2[a] = top1[a]; top1[a] = w; } else if (w > top2[a]) top2[a] = w;
        }
        sum += (a === u || a === t) ? top1[a] : top1[a] + top2[a];
      }
      return sum / 2;
    };

    var dfs = function (u, len) {
      steps++;
      if ((steps & 1023) === 0) {
        var tm = now();
        if (tm - t0 > opts.timeLimitMs) { timedOut = true; return; }
        if (onProgress && tm - lastProgress >= opts.progressMs) { lastProgress = tm; onProgress(snapshot()); }
      }
      if (u === t) { record(len); return; }
      var b = bound(u);
      if (b < 0 || len + b <= threshold() + 1e-9) { pruned++; return; }
      var l = adj[u];
      for (var i = 0; i < l.length; i++) {
        var v = l[i].v;
        if (visited[v]) continue;
        visited[v] = 1;
        path.push(l[i].e);
        dfs(v, len + l[i].km);
        path.pop();
        visited[v] = 0;
        if (timedOut) return;
      }
    };

    visited[s] = 1;
    if (bound(s) < 0) return { status: 'noPath', message: '起点から終点へ行ける道がありません（除外しすぎかもしれません）', progress: snapshot() };
    dfs(s, 0);
    var snap = snapshot();
    return {
      status: timedOut ? 'timeout' : 'complete',
      message: timedOut ? '制限時間で打ち切りました（最長とは限りません）' : 'すべて調べました（1件目が最長です）',
      candidates: snap.candidates,
      shortest: shortest(prep),
      progress: snap,
    };
  }

  function run(graph, msg, onProgress) {
    var prep = prepare(graph, msg.from, msg.to, msg.exclude);
    if (prep.error) return { status: 'error', code: prep.error, message: prep.message };
    var opts = {};
    ['k', 'timeLimitMs', 'overlap'].forEach(function (key) { if (typeof msg[key] === 'number') opts[key] = msg[key]; });
    return search(prep, opts, onProgress);
  }

  root.OmawariSearch = { prepare: prepare, search: search, shortest: shortest, toRoute: toRoute, run: run, DEFAULTS: DEFAULTS };

  // ---- Web Worker として動くとき ----
  var isWorker = typeof root.importScripts === 'function' && typeof root.postMessage === 'function';
  if (!isWorker) return;
  var cache = null;
  root.onmessage = function (ev) {
    var msg = ev.data || {};
    if (msg.type !== 'search') return;
    var go = function (graph) {
      try {
        var result = run(graph, msg, function (p) { root.postMessage({ type: 'progress', progress: p }); });
        root.postMessage({ type: 'done', result: result });
      } catch (e) {
        root.postMessage({ type: 'done', result: { status: 'error', code: 'exception', message: String(e && e.message || e) } });
      }
    };
    if (msg.graph) { cache = msg.graph; go(cache); return; }
    if (cache) { go(cache); return; }
    fetch(msg.graphUrl || '/geo/omawari-graph.json')
      .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
      .then(function (g) { cache = g; go(g); })
      .catch(function (e) { root.postMessage({ type: 'done', result: { status: 'error', code: 'noData', message: 'データを読めませんでした: ' + e.message } }); });
  };
})(typeof self !== 'undefined' ? self : globalThis);
