import assert from 'node:assert';
import test from 'node:test';

import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { getRangesFromCSV } from './10_refresh_csv_ranges.js';

await test.describe('getRangesFromCSV', async () => {
  let dir: string;
  test.before(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'jav2-ranges-'));
  });
  test.after(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  async function write(name: string, body: string): Promise<string> {
    const file = path.join(dir, name);
    await fs.writeFile(file, body);
    return file;
  }

  await test('同名の町字も、町字IDごとに読む', async () => {
    const file = await write('上京区-地番.txt', '0307000,玉屋町,50000,10\n0308000,玉屋町,50010,20\n=END=\n   ');
    assert.deepStrictEqual(await getRangesFromCSV(file), [
      { machiaza_id: '0307000', name: '玉屋町', offset: 50000, length: 10 },
      { machiaza_id: '0308000', name: '玉屋町', offset: 50010, length: 20 },
    ]);
  });

  await test('ファイルが無ければ undefined', async () => {
    assert.strictEqual(await getRangesFromCSV(path.join(dir, '無い-地番.txt')), undefined);
  });

  // 黙って読むと、範囲がすべて欠けたまま処理が終わってしまう
  await test('町字IDの無い旧形式はエラーにする', async () => {
    const file = await write('旧形式の市-地番.txt', '玉屋町,50000,10\n=END=\n');
    await assert.rejects(getRangesFromCSV(file), /旧形式の市-地番\.txt の見出しに町字IDがありません.*run:03.*run:04.*削除/s);
  });

  await test('町字IDが 7 桁でなければエラーにする', async () => {
    const file = await write('桁落ち-地番.txt', '307000,玉屋町,50000,10\n=END=\n');
    await assert.rejects(getRangesFromCSV(file), /桁落ち-地番\.txt の見出しに町字IDがありません/);
  });

  await test('同じ町字IDが 2 回出てきたらエラーにする', async () => {
    const file = await write('重複-地番.txt', '0307000,玉屋町,50000,10\n0307000,玉屋町,50010,20\n=END=\n');
    await assert.rejects(getRangesFromCSV(file), /重複-地番\.txt .*0307000.*重複.*地番マスター/s);
  });

  // ファイルは 64 KiB ずつ読むので、=END= が 2 回の読み取りに分かれることがある
  await test('=END= が読み取りの区切りをまたいでも、見出しをすべて読む', async () => {
    const CHUNK = 64 * 1024;
    const row = (i: number, name: string) => `${String(i).padStart(7, '0')},${name},50000,10\n`;
    for (let headerLength = CHUNK - 7; headerLength <= CHUNK + 1; headerLength++) {
      const rows: string[] = [];
      let length = 0;
      while (length < headerLength - 200) {
        rows.push(row(rows.length, 'a'));
        length += rows.at(-1)!.length;
      }
      // 最後の行の名前の長さで、見出しをちょうど headerLength バイトにする
      rows.push(row(rows.length, 'b'.repeat(headerLength - length - row(0, '').length)));
      const header = rows.join('');
      assert.strictEqual(Buffer.byteLength(header), headerLength);
      const file = await write('境界-地番.txt', `${header}=END=\n${' '.repeat(100)}0000000,地番,a\nprc_num1,prc_num2,prc_num3,lng,lat\n`);
      const ranges = await getRangesFromCSV(file);
      assert.strictEqual(ranges?.length, rows.length, `見出しが ${headerLength} バイトのとき`);
    }
  });
});
