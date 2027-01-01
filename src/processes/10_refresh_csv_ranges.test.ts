import assert from 'node:assert';
import test from 'node:test';

import fs from 'node:fs/promises';
import path from 'node:path';

import mainPrefCity from './01_make_prefecture_city.js';
import mainMachiAza from './02_make_machi_aza.js';
import mainRsdt from './03_make_rsdt.js';
import mainChiban from './04_make_chiban.js';

import main from './10_refresh_csv_ranges.js'
import { cityName, MachiAzaApi, PrefectureApi, prefectureName } from '../data.js';
import type { Manifest } from '../lib/manifest.js';
import { computeSourceVersion } from '../lib/source_version.js';
import { setupFixtureCache } from '../test_helpers/fixture_cache.js';
import { readFileSync } from 'node:fs';

const OUT = './out/api_wakayama_wakayama';

async function buildAll(out: string) {
  await fs.rm(out, { recursive: true, force: true });
  await mainPrefCity(['', '', out]);
  await mainMachiAza(['', '', out]);
  await mainRsdt(['', '', out]);
  await mainChiban(['', '', out]);
  await main(['', '', out]);
}

async function readJson<T>(file: string): Promise<T> {
  return JSON.parse(await fs.readFile(file, 'utf-8')) as T;
}

await test.describe('with filter for 302015 (和歌山県和歌山市)', async () => {
  let manifest: Manifest;
  test.before(() => {
    const cacheDir = setupFixtureCache('processes_10_refresh_csv_ranges');
    manifest = JSON.parse(readFileSync(`${cacheDir}/manifest.json`, 'utf-8')) as Manifest;
    process.env.SETTINGS_JSON = JSON.stringify({ lgCodes: ['302015'] });
  });

  test.after(() => {
    delete process.env.SETTINGS_JSON;
  });

  await test('it generates the API', async () => {
    await fs.rm('./out/api_wakayama_wakayama', { recursive: true, force: true });
    await mainPrefCity(['', '', './out/api_wakayama_wakayama']);
    await mainMachiAza(['', '', './out/api_wakayama_wakayama']);
    await mainRsdt(['', '', './out/api_wakayama_wakayama']);
    await mainChiban(['', '', './out/api_wakayama_wakayama']);
    await main(['', '', './out/api_wakayama_wakayama']);

    const machiAzaApi = JSON.parse(await fs.readFile('./out/api_wakayama_wakayama/ja/和歌山県/和歌山市.json', 'utf-8')) as MachiAzaApi;
    const data = machiAzaApi.data;
    assert(data.length > 100);
    assert.equal(data[0].oaza_cho, '葵町');
    assert('地番' in (data[0].csv_ranges || {}));
    assert('住居表示' in (data[0].csv_ranges || {}));

    // 丁目が算用数字の町字も、.txt と同じ名前で突き合わせられる
    const imafuku1 = data.find((ma) => ma.machiaza_id === '0023001');
    assert.equal(imafuku1?.chome, '１丁目');
    assert('地番' in (imafuku1?.csv_ranges || {}));
    assert('住居表示' in (imafuku1?.csv_ranges || {}));
  });

  await test('市区町村 JSON の meta が ja.json の時刻と市区町村の版になる', async () => {
    const ja = await readJson<PrefectureApi>(`${OUT}/ja.json`);
    const city = await readJson<MachiAzaApi>(`${OUT}/ja/和歌山県/和歌山市.json`);
    assert.equal(city.meta.updated, ja.meta.updated);
    assert.equal(city.meta.built, ja.meta.built);
    const expected = computeSourceVersion(manifest.files.filter((f) =>
      (['town', 'town_pos', 'rsdt', 'rsdt_pos', 'blk', 'blk_pos'].includes(f.key) && f.pref_code === '30') ||
      (['parcel', 'parcel_pos'].includes(f.key) && f.lg_code === '302015')));
    assert.deepEqual(city.meta.source, expected);
    assert.deepEqual(Object.keys(city.meta), ['updated', 'built', 'source']);
  });

  await test('時刻を変えて 2 回ビルドすると、source は同じで updated だけが変わる', async (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: 1797656461000 });
    await buildAll(`${OUT}_t1`);
    t.mock.timers.setTime(1797660061000);
    await buildAll(`${OUT}_t2`);
    const city1 = await readJson<MachiAzaApi>(`${OUT}_t1/ja/和歌山県/和歌山市.json`);
    const city2 = await readJson<MachiAzaApi>(`${OUT}_t2/ja/和歌山県/和歌山市.json`);
    assert.equal(city1.meta.updated, Math.floor(1797656461000 / 1000));
    assert.equal(city2.meta.updated, Math.floor(1797660061000 / 1000));
    assert.deepEqual(city1.meta.source, city2.meta.source);
    assert.notEqual(city1.meta.updated, city2.meta.updated);
  });

  await test('絞り込みの対象外の市区町村 JSON は変わらず、エラーにもならない', async () => {
    // フィクスチャの ja.json には 302015 しかないので、対象外の海南市(302023)を足す
    const jaFile = `${OUT}/ja.json`;
    const ja = await readJson<PrefectureApi>(jaFile);
    const pref = ja.data[0];
    const city = { code: '302023', city: '海南市', city_k: 'カイナンシ', city_r: 'Kainan-shi', point: [135.2, 34.15] as [number, number] };
    pref.cities.push(city);
    await fs.writeFile(jaFile, JSON.stringify(ja));
    const file = `${OUT}/ja/${prefectureName(pref)}/${cityName(city)}.json`;
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, '{"meta":{"updated":1},"data":[]}');
    const before = await fs.readFile(file);
    await main(['', '', OUT]);
    const after = await fs.readFile(file);
    assert(before.equals(after));
  });
});

// 和歌山市の出力を書き換えて、同名の町字や、手順の一部だけをやり直した状態を作る
await test.describe('町字IDでの対応付け (和歌山市の出力を書き換える)', async () => {
  const BASE = './out/api_wakayama_wakayama_ids';
  const jsonFile = `${BASE}/ja/和歌山県/和歌山市.json`;
  const chibanFile = `${BASE}/ja/和歌山県/和歌山市-地番.txt`;
  const rsdtFile = `${BASE}/ja/和歌山県/和歌山市-住居表示.txt`;
  let originals: [string, Buffer][];

  test.before(async () => {
    setupFixtureCache('processes_10_refresh_csv_ranges');
    process.env.SETTINGS_JSON = JSON.stringify({ lgCodes: ['302015'] });
    await buildAll(BASE);
    originals = await Promise.all([jsonFile, chibanFile, rsdtFile].map(async (f): Promise<[string, Buffer]> => [f, await fs.readFile(f)]));
  });

  test.beforeEach(async () => {
    for (const [file, body] of originals) await fs.writeFile(file, body);
  });

  test.after(() => {
    delete process.env.SETTINGS_JSON;
  });

  await test('同名の町字があっても元の町字IDに付き、データのある行が先頭になる。2 回実行しても同じ', async () => {
    const api = await readJson<MachiAzaApi>(jsonFile);
    const aoi = api.data[0];
    assert.equal(aoi.oaza_cho, '葵町');
    const ranges = structuredClone(aoi.csv_ranges);
    api.data.unshift({ machiaza_id: '0000001', oaza_cho: '葵町' });
    await fs.writeFile(jsonFile, JSON.stringify(api));

    await main(['', '', BASE]);
    const first = await fs.readFile(jsonFile);
    const after = (JSON.parse(first.toString('utf8')) as MachiAzaApi).data;
    assert.deepEqual(after.slice(0, 2).map((ma) => ma.machiaza_id), [aoi.machiaza_id, '0000001']);
    assert.deepEqual(after[0].csv_ranges, ranges);
    assert.equal(after[1].csv_ranges, undefined);

    await main(['', '', BASE]);
    assert((await fs.readFile(jsonFile)).equals(first), '2 回目で JSON が変わった');
  });

  await test('区切り違いの町字に位置を補い、2 回実行しても同じ', async () => {
    const api = await readJson<MachiAzaApi>(jsonFile);
    const aoi = api.data[0];
    const point = aoi.point;
    assert(point);
    delete aoi.point;
    api.data.push({ machiaza_id: '9000001', oaza_cho: '葵', koaza: '町', point });
    await fs.writeFile(jsonFile, JSON.stringify(api));

    await main(['', '', BASE]);
    const first = await fs.readFile(jsonFile);
    assert.deepEqual((JSON.parse(first.toString('utf8')) as MachiAzaApi).data[0].point, point);
    await main(['', '', BASE]);
    assert((await fs.readFile(jsonFile)).equals(first), '2 回目で JSON が変わった');
  });

  await test('同名の 2 町字にデータがあれば、警告して続ける', async (t) => {
    const api = await readJson<MachiAzaApi>(jsonFile);
    const [aoi, other] = api.data.filter((ma) => ma.csv_ranges);
    other.oaza_cho = aoi.oaza_cho;
    other.chome = aoi.chome;
    other.koaza = aoi.koaza;
    await fs.writeFile(jsonFile, JSON.stringify(api));
    const warn = t.mock.method(console, 'warn', () => {});
    await main(['', '', BASE]);
    const lines = warn.mock.calls.map((c) => String(c.arguments[0]));
    assert.deepEqual(lines, ['和歌山県和歌山市: 同名の町字の複数の行に地番か住居表示があります (葵町)']);
  });

  await test('.txt にある町字が JSON に無ければ、市区町村と町字IDを示してエラーにする', async () => {
    const api = await readJson<MachiAzaApi>(jsonFile);
    const [removed] = api.data.splice(0, 1);
    await fs.writeFile(jsonFile, JSON.stringify(api));
    await assert.rejects(main(['', '', BASE]), new RegExp(`和歌山市.*${removed.machiaza_id}.*run:02`, 's'));
  });

  await test('片方の .txt だけが旧形式のままなら、エラーにする', async () => {
    const txt = await fs.readFile(rsdtFile, 'utf8');
    await fs.writeFile(rsdtFile, txt.replace(/^\d{7},/gm, ''));
    await assert.rejects(main(['', '', BASE]), /和歌山市-住居表示\.txt .*旧形式/s);
  });
});
