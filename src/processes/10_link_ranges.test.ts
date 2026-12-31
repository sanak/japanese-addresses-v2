import assert from 'node:assert';
import test from 'node:test';

import type { LngLat, SingleMachiAza } from '../data.js';
import { fillPointsOfSplitNames, linkRanges, namesWithMultipleData, sortSameNameTowns } from './10_link_ranges.js';

const P: LngLat = [135.7, 34.9];
const Q: LngLat = [135.8, 35.0];
const chiban = () => ({ 地番: { start: 1, length: 1 } });
const rsdt = () => ({ 住居表示: { start: 1, length: 1 } });

// 区切り違いの 2 行。例: 「川島滑樋町」と「川島+滑樋町」
const splitNames = (a: Partial<SingleMachiAza>, b: Partial<SingleMachiAza>): SingleMachiAza[] => [
  { machiaza_id: '0185000', oaza_cho: '川島滑樋町', ...a },
  { machiaza_id: '0288101', oaza_cho: '川島', koaza: '滑樋町', ...b },
];

await test.describe('linkRanges', async () => {
  await test('同名の町字でも、町字IDの一致する行に付ける', () => {
    const data: SingleMachiAza[] = [
      { machiaza_id: '0033000', oaza_cho: '萩原' },
      { machiaza_id: '0051000', oaza_cho: '萩原' },
    ];
    linkRanges(data, '地番', [{ machiaza_id: '0051000', name: '萩原', offset: 50000, length: 10 }]);
    assert.strictEqual(data[0].csv_ranges, undefined);
    assert.deepStrictEqual(data[1].csv_ranges, { 地番: { start: 50000, length: 10 } });
  });

  await test('地番と住居表示の両方を持てる', () => {
    const data: SingleMachiAza[] = [{ machiaza_id: '0001000', oaza_cho: '葵町' }];
    linkRanges(data, '地番', [{ machiaza_id: '0001000', name: '葵町', offset: 50000, length: 10 }]);
    linkRanges(data, '住居表示', [{ machiaza_id: '0001000', name: '葵町', offset: 60000, length: 20 }]);
    assert.deepStrictEqual(data[0].csv_ranges, { 地番: { start: 50000, length: 10 }, 住居表示: { start: 60000, length: 20 } });
  });

  await test('町字の JSON に無い町字IDはエラーにする', () => {
    assert.throws(
      () => linkRanges([], '地番', [{ machiaza_id: '9999999', name: '無い町', offset: 50000, length: 10 }]),
      /9999999\(無い町\).*run:02/s,
    );
  });

  // 03・04 は、今回出力しなかった市区町村の .txt を消さない。やり直しても直らないときの対処も示す
  await test('町字の JSON に無い町字IDのエラーは、どの .txt かと、残った .txt の削除を案内する', () => {
    assert.throws(
      () => linkRanges([], '住居表示', [{ machiaza_id: '9999999', name: '無い町', offset: 50000, length: 10 }]),
      /-住居表示\.txt.*run:02.*削除/s,
    );
  });
});

await test.describe('fillPointsOfSplitNames', async () => {
  await test('片方だけに位置、もう片方だけに地番があれば、地番のある行に位置を写す', () => {
    const data = splitNames({ point: P }, { csv_ranges: chiban() });
    assert.strictEqual(fillPointsOfSplitNames(data), 1);
    assert.deepStrictEqual(data, splitNames({ point: P }, { point: P, csv_ranges: chiban() }));
    assert.notStrictEqual(data[1].point, data[0].point);
  });

  await test('住居表示だけのときも補う', () => {
    const data = splitNames({ csv_ranges: rsdt() }, { point: P });
    assert.strictEqual(fillPointsOfSplitNames(data), 1);
    assert.deepStrictEqual(data[0].point, P);
  });

  // 補わない場合。どれも data は変わらない
  const untouched: [string, () => SingleMachiAza[]][] = [
    ['完全同名(別の場所の町字)', () => [
      { machiaza_id: '0033000', oaza_cho: '萩原', point: P },
      { machiaza_id: '0051000', oaza_cho: '萩原', csv_ranges: chiban() },
    ]],
    ['両方に位置がある', () => splitNames({ point: P }, { point: Q, csv_ranges: chiban() })],
    ['どちらにも位置が無い', () => splitNames({}, { csv_ranges: chiban() })],
    ['位置と地番が同じ行にある', () => splitNames({ point: P, csv_ranges: chiban() }, {})],
    ['どちらにもデータが無い', () => splitNames({ point: P }, {})],
    ['地番と住居表示が別々の行にある', () => splitNames({ point: P, csv_ranges: rsdt() }, { csv_ranges: chiban() })],
    ['3 行の組', () => [
      ...splitNames({ point: P }, { csv_ranges: chiban() }),
      { machiaza_id: '0300000', oaza_cho: '川島滑樋町' },
    ]],
    ['名前が違う', () => [
      { machiaza_id: '0001000', oaza_cho: '大字上野', point: P },
      { machiaza_id: '0002000', oaza_cho: '上野', csv_ranges: chiban() },
    ]],
  ];
  for (const [title, make] of untouched) {
    await test(`${title}ときは補わない`, () => {
      const data = make();
      assert.strictEqual(fillPointsOfSplitNames(data), 0);
      assert.deepStrictEqual(data, make());
    });
  }
});

await test.describe('sortSameNameTowns', async () => {
  const a: SingleMachiAza = { machiaza_id: '0033000', oaza_cho: '萩原' };
  const x: SingleMachiAza = { machiaza_id: '0040000', oaza_cho: '川島' };
  const b: SingleMachiAza = { machiaza_id: '0051000', oaza_cho: '萩原', csv_ranges: chiban() };

  await test('データのある行を、同名の組の中で先頭にする。ほかの町字は動かさない', () => {
    const data = [a, x, b];
    assert.strictEqual(sortSameNameTowns(data), 1);
    assert.deepStrictEqual(data, [b, x, a]);
  });

  await test('並べ替えたものは、もう一度呼んでも変わらない', () => {
    const data = [b, x, a];
    assert.strictEqual(sortSameNameTowns(data), 0);
    assert.deepStrictEqual(data, [b, x, a]);
  });

  await test('データの有無が同じなら町字ID順にする', () => {
    const data: SingleMachiAza[] = [{ machiaza_id: '0051000', oaza_cho: '萩原' }, a];
    assert.strictEqual(sortSameNameTowns(data), 1);
    assert.deepStrictEqual(data.map((ma) => ma.machiaza_id), ['0033000', '0051000']);
  });
});

await test.describe('namesWithMultipleData', async () => {
  await test('同名の 2 行以上にデータがある町字名を返す', () => {
    const data: SingleMachiAza[] = [
      { machiaza_id: '0033000', oaza_cho: '萩原', csv_ranges: chiban() },
      { machiaza_id: '0051000', oaza_cho: '萩原', csv_ranges: rsdt() },
      { machiaza_id: '0060000', oaza_cho: '川島', csv_ranges: chiban() },
      { machiaza_id: '0061000', oaza_cho: '川島' },
    ];
    assert.deepStrictEqual(namesWithMultipleData(data), ['萩原']);
  });
});
