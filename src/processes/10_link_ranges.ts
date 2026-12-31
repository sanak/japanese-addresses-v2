// 手順 10 のうち、ファイルを読み書きしない処理。どれも data を直接書き換える
import { machiAzaName, type LngLat, type SingleMachiAza } from '../data.js';
import type { CsvRangeRow } from './10_refresh_csv_ranges.js';

// 同じ市区町村で名前が同じ町字の組ごとに、data の添字を返す(1 町字だけの名前は含めない)
function sameNameGroups(data: SingleMachiAza[]): number[][] {
  const groups = new Map<string, number[]>();
  for (const [i, ma] of data.entries()) {
    const name = machiAzaName(ma);
    const group = groups.get(name);
    if (group) {
      group.push(i);
    } else {
      groups.set(name, [i]);
    }
  }
  return [...groups.values()].filter((group) => group.length > 1);
}

// つなげた名前が同じ 2 つの町字の、大字・丁目・小字の区切りが違うか
function isSplitDifferently(a: SingleMachiAza, b: SingleMachiAza): boolean {
  return (a.oaza_cho || '') !== (b.oaza_cho || '')
    || (a.chome || '') !== (b.chome || '')
    || (a.koaza || '') !== (b.koaza || '');
}

// .txt の見出しの範囲を、町字IDの一致する町字に付ける
export function linkRanges(data: SingleMachiAza[], kind: '地番' | '住居表示', rows: CsvRangeRow[]): void {
  const byId = new Map(data.map((ma) => [ma.machiaza_id, ma]));
  for (const { machiaza_id, name, offset, length } of rows) {
    const ma = byId.get(machiaza_id);
    if (!ma) {
      throw new Error(
        `-${kind}.txt の町字ID ${machiaza_id}(${name})が町字の JSON にありません。run:02 からやり直してください。`
        + 'やり直しても同じなら、前のビルドの .txt が残っているので削除してください',
      );
    }
    ma.csv_ranges = ma.csv_ranges || {};
    ma.csv_ranges[kind] = { start: offset, length };
  }
}

// 区切りだけが違う同名の 2 町字(例: 「川島滑樋町」と「川島+滑樋町」)は、ABR では位置と地番が
// 別々の行に分かれていることがある。片方だけに位置、もう片方だけにデータがあるときに限り、
// 後者に位置を写す。区切りも同じ同名の町字は別の場所なので、補わない。補った町字の数を返す
export function fillPointsOfSplitNames(data: SingleMachiAza[]): number {
  let filled = 0;
  for (const group of sameNameGroups(data)) {
    if (group.length !== 2) { continue; }
    const [a, b] = group.map((i) => data[i]);
    if (!isSplitDifferently(a, b)) { continue; }
    for (const [from, to] of [[a, b], [b, a]]) {
      if (from.point && !from.csv_ranges && !to.point && to.csv_ranges) {
        to.point = [...from.point] as LngLat;
        filled++;
      }
    }
  }
  return filled;
}

// 同名の町字のうち、データのあるものを先に、同じなら町字ID順に並べる。
// 名前で引いて先頭の町字を使う利用者が、番地まで引けるようにするため。
// 組の町字があった場所の中だけで入れ替え、ほかの町字は動かさない。順が変わった組の数を返す
export function sortSameNameTowns(data: SingleMachiAza[]): number {
  let changed = 0;
  for (const group of sameNameGroups(data)) {
    const before = group.map((i) => data[i]);
    const after = [...before].sort((a, b) =>
      Number(!a.csv_ranges) - Number(!b.csv_ranges)
      || (a.machiaza_id < b.machiaza_id ? -1 : a.machiaza_id > b.machiaza_id ? 1 : 0));
    if (after.some((ma, n) => ma !== before[n])) { changed++; }
    for (const [n, i] of group.entries()) {
      data[i] = after[n];
    }
  }
  return changed;
}

// 同名の 2 町字以上にデータがある町字名。先頭だけを使う利用者は、残りの町字のデータを引けない
export function namesWithMultipleData(data: SingleMachiAza[]): string[] {
  return sameNameGroups(data)
    .filter((group) => group.filter((i) => data[i].csv_ranges).length > 1)
    .map((group) => machiAzaName(data[group[0]]));
}
