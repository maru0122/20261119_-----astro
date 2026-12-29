/**
 * 旅のタブで、駅名から路線名の候補を出し、駅の ID を記録する（Google Apps Script）。
 * 入れ方は README.md。タブ「駅マスタ」（駅マスタ.csv を取り込んだもの）が要る。
 * from・to・line の見出しがあるタブでだけ動く。
 */
var MASTER = '駅マスタ';
var NOTE = '【自動】';
var ALIAS = {
  from: ['from', '起点', '起点駅', '出発'],
  to: ['to', '終点', '終点駅', '到着'],
  line: ['line', '路線', '路線名'],
  company: ['company', '事業者', '会社', '事業者名'],
  from_id: ['from_id'],
  to_id: ['to_id']
};

// ---------- 判断（シートに触れない部分） ----------

// src/lib/route-resolver.ts の normStation と同じ
function normStation(s) {
  return String(s || '').trim().replace(/駅$/, '').replace(/ヶ/g, 'ケ').replace(/ヵ/g, 'カ').replace(/\s+/g, '');
}

function baseCompany(c) {
  return String(c || '').replace(/（旧国鉄）$/, '');
}

// 駅マスタの1行: [検索キー, 駅名, 路線, 事業者, 廃線, 駅ID, 会社指定]
function toEntry(r) {
  return { line: String(r[2]), company: baseCompany(r[3]), abolished: String(r[4]) === '1', id: String(r[5]), needCompany: String(r[6]) === '1' };
}

// 1つの駅の路線。会社指定が要る路線は「路線＋会社」、それ以外は路線名でまとめる
function linesOf(entries) {
  var map = {};
  entries.forEach(function (e) {
    var key = e.line + (e.needCompany ? '|' + e.company : '');
    if (!map[key]) map[key] = { key: key, line: e.line, company: e.needCompany ? e.company : '', companies: [], abolished: true };
    if (map[key].companies.indexOf(e.company) < 0) map[key].companies.push(e.company);
    if (!e.abolished) map[key].abolished = false;
  });
  return map;
}

// 路線の候補。from と to の両方があれば、両方を通る路線。現役を先に、廃線は「（廃）」を付ける
function candidates(from, to) {
  var a = from ? linesOf(from) : null, b = to ? linesOf(to) : null;
  var base = a || b || {};
  var list = [];
  Object.keys(base).forEach(function (k) {
    if (a && b && !b[k]) return;
    var c = base[k];
    var abolished = c.abolished || !!(a && b && b[k].abolished);
    var label = c.line + (c.company ? '（' + c.company + '）' : '') + (abolished ? '（廃）' : '');
    list.push({ line: c.line, company: c.company, companies: c.companies, abolished: abolished, label: label });
  });
  return list.sort(function (x, y) { return (x.abolished - y.abolished) || (x.label < y.label ? -1 : x.label > y.label ? 1 : 0); });
}

// いま入っている line・company に合う候補
function matching(list, line, company) {
  return list.filter(function (c) {
    if (c.line !== line) return false;
    return !company || c.companies.some(function (x) { return x.indexOf(baseCompany(company)) >= 0; });
  });
}

// 駅の ID。1つに決まらなければ、line と company で絞る
function stationIdOf(entries, line, company) {
  var ids = function (list) {
    var out = [];
    list.forEach(function (e) { if (out.indexOf(e.id) < 0) out.push(e.id); });
    return out;
  };
  var all = ids(entries);
  if (all.length === 1) return all[0];
  if (!line) return '';
  var narrowed = ids(entries.filter(function (e) {
    return e.line === line && (!company || e.company.indexOf(baseCompany(company)) >= 0);
  }));
  return narrowed.length === 1 ? narrowed[0] : '';
}

/**
 * 1行ぶんの判断。
 * row: { from, to, line, company }（いまのセルの値）
 * lookup: 正規化した駅名 → 駅マスタの行（toEntry の結果）の配列
 * reselect: from/to を直したので、候補に無い line は選び直す
 */
function decide(row, lookup, reselect) {
  var from = row.from ? lookup(normStation(row.from)) : [];
  var to = row.to ? lookup(normStation(row.to)) : [];
  var out = { line: row.line, company: row.company, fromId: '', toId: '', labels: [], lineNote: '', fromNote: '', toNote: '' };
  if (row.from && !from.length) out.fromNote = '駅マスタにない駅名です';
  if (row.to && !to.length) out.toNote = '駅マスタにない駅名です';
  var missing = out.fromNote || out.toNote;

  // プルダウンの表示（「本線（京成電鉄）」「◯◯線（廃）」）を選んだときは、line と company に分ける
  var list = candidates(from.length ? from : null, to.length ? to : null);
  var picked = list.filter(function (c) { return c.label === row.line; })[0];
  if (picked) {
    out.line = picked.line;
    out.company = picked.company || (picked.line === row.line ? row.company : '');
  }

  if ((from.length || to.length) && !missing) {
    var hit = out.line ? matching(list, out.line, out.company) : [];
    if (!out.line || (reselect && !hit.length)) {
      var one = list.length === 1 ? list[0] : null;
      out.line = one ? one.line : '';
      out.company = one ? one.company : '';
      if (!list.length) out.lineNote = '共通の路線がありません。行を分けてください';
    } else if (!out.company && hit.length === 1 && hit[0].company) {
      out.company = hit[0].company;
    }
    if (list.length > 1) out.labels = list.map(function (c) { return c.label; });
  }

  if (from.length) {
    out.fromId = stationIdOf(from, out.line, out.company);
    if (!out.fromId) out.fromNote = '同じ名前の駅があります。路線を選ぶと ID が決まります';
  }
  if (to.length) {
    out.toId = stationIdOf(to, out.line, out.company);
    if (!out.toId) out.toNote = '同じ名前の駅があります。路線を選ぶと ID が決まります';
  }
  return out;
}

// ---------- シートの読み書き ----------

function columnsOf(sheet) {
  var width = sheet.getLastColumn();
  if (!width) return null;
  var head = sheet.getRange(1, 1, 1, width).getDisplayValues()[0].map(function (h) { return h.trim().toLowerCase(); });
  var col = {};
  Object.keys(ALIAS).forEach(function (k) {
    for (var i = 0; i < head.length; i++) {
      if (ALIAS[k].indexOf(head[i]) >= 0) { col[k] = i + 1; return; }
    }
  });
  return col.from && col.to && col.line ? col : null;
}

// 行が少ないときは駅名ごとに検索し、多いときは駅マスタを一度に読む
function makeLookup(rowCount) {
  var master = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(MASTER);
  if (!master) throw new Error('タブ「' + MASTER + '」がありません');
  var cache = {};
  if (rowCount > 5) {
    master.getDataRange().getDisplayValues().slice(1).forEach(function (r) {
      (cache[r[0]] = cache[r[0]] || []).push(toEntry(r));
    });
    return function (key) { return cache.hasOwnProperty(key) ? cache[key] : []; };
  }
  var keys = master.getRange(1, 1, master.getLastRow(), 1);
  return function (key) {
    if (!cache.hasOwnProperty(key)) {
      cache[key] = key ? keys.createTextFinder(key).matchEntireCell(true).findAll().map(function (hit) {
        return toEntry(master.getRange(hit.getRow(), 1, 1, 7).getDisplayValues()[0]);
      }) : [];
    }
    return cache[key];
  };
}

// 自分が付けたメモだけを消す・書き直す
function setNote(range, text) {
  var now = range.getNote();
  if (text) range.setNote(NOTE + text);
  else if (now.indexOf(NOTE) === 0) range.clearNote();
}

/** first〜last 行を処理する */
function applyRows(sheet, col, first, last, reselect) {
  if (last < first) return;
  var lookup = makeLookup(last - first + 1);
  var values = sheet.getRange(first, 1, last - first + 1, sheet.getLastColumn()).getDisplayValues();
  values.forEach(function (v, i) {
    var r = first + i;
    var get = function (k) { return col[k] ? v[col[k] - 1].trim() : ''; };
    var row = { from: get('from'), to: get('to'), line: get('line'), company: get('company') };
    var cell = function (k) { return sheet.getRange(r, col[k]); };
    if (!row.from && !row.to) { // 路線全体の行などは、そのままにする
      cell('line').clearDataValidations();
      ['from', 'to', 'line'].forEach(function (k) { setNote(cell(k), ''); });
      if (col.from_id) cell('from_id').clearContent();
      if (col.to_id) cell('to_id').clearContent();
      return;
    }
    var d = decide(row, lookup, reselect);
    if (d.line !== row.line) cell('line').setValue(d.line);
    if (col.company && d.company !== row.company) cell('company').setValue(d.company);
    if (d.labels.length) {
      cell('line').setDataValidation(SpreadsheetApp.newDataValidation()
        .requireValueInList(d.labels, true).setAllowInvalid(true).build());
    } else {
      cell('line').clearDataValidations();
    }
    setNote(cell('line'), d.lineNote);
    setNote(cell('from'), d.fromNote);
    setNote(cell('to'), d.toNote);
    if (col.from_id) cell('from_id').setValue(d.fromId);
    if (col.to_id) cell('to_id').setValue(d.toId);
  });
}

/** 編集のたびに動く */
function onEdit(e) {
  var range = e.range, sheet = range.getSheet();
  if (sheet.getName() === MASTER) return;
  var col = columnsOf(sheet);
  if (!col) return;
  var left = range.getColumn(), right = range.getLastColumn();
  var touched = function (k) { return col[k] >= left && col[k] <= right; };
  if (!['from', 'to', 'line', 'company'].some(function (k) { return col[k] && touched(k); })) return;
  // line も一緒に貼り付けたときは、書いてある line を残す
  var reselect = (touched('from') || touched('to')) && !touched('line');
  applyRows(sheet, col, Math.max(2, range.getRow()), Math.min(range.getLastRow(), sheet.getLastRow()), reselect);
}

function onOpen() {
  SpreadsheetApp.getUi().createMenu('旅').addItem('選んだ行の路線と駅IDを補う', 'fillSelectedRows').addToUi();
}

/** メニュー：選んだ行の空の line と、駅の ID を埋める。入っている line は変えない */
function fillSelectedRows() {
  var sheet = SpreadsheetApp.getActiveSheet();
  var col = columnsOf(sheet);
  if (!col || sheet.getName() === MASTER) {
    SpreadsheetApp.getUi().alert('from・to・line の見出しがあるタブで使ってください');
    return;
  }
  // from_id・to_id が無ければ、右端に足す
  ['from_id', 'to_id'].forEach(function (k) {
    if (col[k]) return;
    var c = sheet.getLastColumn() + 1;
    if (c > sheet.getMaxColumns()) sheet.insertColumnAfter(sheet.getMaxColumns());
    sheet.getRange(1, c).setValue(k);
    col[k] = c;
  });
  var range = sheet.getActiveRange();
  applyRows(sheet, col, Math.max(2, range.getRow()), Math.min(range.getLastRow(), sheet.getLastRow()), false);
}
