// スプレッドシートのタブ「駅マスタ」に取り込む CSV を作る（docs/sheet-template/lines-dropdown.gs が使う）。
// 使い方: npm run build:data のあとに node scripts/station-master.ts
// 駅名は、経路計算（src/lib/route-resolver.ts）が照合する路線ごとの元の名前（station-members.json）を使う。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { normStation } from '../src/lib/route-resolver.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (f: string) => JSON.parse(fs.readFileSync(path.join(ROOT, f), 'utf8'));

type Member = [name: string, line: string, company: string, lng: number, lat: number, id: string];
const members: Member[] = read('src/data/station-members.json');
const stations: Array<{ id: string; lines: Array<{ line: string; company: string; abolished: boolean }> }> = read('src/data/stations.json');

const abolished = new Set<string>();
for (const s of stations) for (const l of s.lines) if (l.abolished) abolished.add(`${s.id}|${l.line}|${l.company}`);

// 同じ路線名を別の会社が使っているか（JR の会社どうしと「（旧国鉄）」は同じ扱い）。そのときは company 列も入れる。
const operator = (c: string) => {
  const base = c.replace(/（旧国鉄）$/, '');
  return /旅客鉄道$/.test(base) ? 'JR' : base;
};
const operators = new Map<string, Set<string>>();
for (const [, line, company] of members) {
  if (!operators.has(line)) operators.set(line, new Set());
  operators.get(line)!.add(operator(company));
}

const rows = new Map<string, string[]>();
for (const [name, line, company, , , id] of members) {
  const row = [normStation(name), name, line, company, abolished.has(`${id}|${line}|${company}`) ? '1' : '', id, operators.get(line)!.size > 1 ? '1' : ''];
  rows.set(row.join('\t'), row);
}

const cell = (v: string) => (/[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
const out = [['検索キー', '駅名', '路線', '事業者', '廃線', '駅ID', '会社指定'], ...[...rows.values()].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))];
const file = path.join(ROOT, 'docs/sheet-template/駅マスタ.csv');
fs.writeFileSync(file, '﻿' + out.map((r) => r.map(cell).join(',')).join('\n') + '\n');
console.log(`${out.length - 1}行を書きました: ${path.relative(ROOT, file)}`);
