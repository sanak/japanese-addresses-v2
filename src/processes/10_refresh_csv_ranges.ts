import fs from 'node:fs';
import path from 'node:path';

import { parse as csvParse } from 'csv-parse';

import { cityName, MachiAzaApi, PrefectureApi, prefectureName, SingleCity, SinglePrefecture } from '../data.js';
import { makeMeta, readBuildMeta } from '../lib/build_meta.js';
import { loadManifest, type ManifestFile } from '../lib/manifest.js';
import { runInWorkerPool } from '../lib/worker_pool.js';
import { emptyWorkerLog, stdoutProgressOutput, TaskProgress, type WorkerLog } from '../lib/progress.js';
import { lgCodeMatch, loadSettings, type ParsedSettings } from '../lib/settings.js';
import { computeSourceVersion, selectCitySourceFiles } from '../lib/source_version.js';
import { fillPointsOfSplitNames, linkRanges, namesWithMultipleData, sortSameNameTowns } from './10_link_ranges.js';

function readUntilHeaderEnd(path: string): Promise<Buffer> {
  const HEADER_END = Buffer.from('=END=\n', 'utf8');
  return new Promise((resolve, reject) => {
    const readStream = fs.createReadStream(path);
    let header: Buffer = Buffer.alloc(0);
    let foundEnd = false;
    readStream.on('data', (data) => {
      if (foundEnd) {
        return;
      }
      // encoding を指定していないので、チャンクは常に Buffer で来る
      const chunk = data as Buffer;
      // =END= が前のチャンクとの境目をまたぐことがあるので、前のチャンクの末尾から探す
      const searchFrom = Math.max(0, header.length - (HEADER_END.length - 1));
      header = Buffer.concat([header, chunk]);
      const headerEndPos = header.indexOf(HEADER_END, searchFrom);
      if (headerEndPos !== -1) {
        foundEnd = true;
        readStream.close();
        header = header.subarray(0, headerEndPos);
      }
    });
    readStream.on('close', () => {
      resolve(header);
    });
    readStream.on('error', (err) => {
      reject(err);
    });
  });
}

// .txt の見出しの 1 行。offset と length は、その町字のブロックのバイト範囲
export type CsvRangeRow = {
  machiaza_id: string;
  name: string;
  offset: number;
  length: number;
};

// .txt の見出しを読む。ファイルが無ければ undefined。
// 町字IDの無い旧形式を黙って読むと範囲がすべて欠けるので、エラーにする
export async function getRangesFromCSV(path: string): Promise<undefined | CsvRangeRow[]> {
  try {
    const headerData = await readUntilHeaderEnd(path);
    const headerStream = csvParse(headerData);
    const rows: CsvRangeRow[] = [];
    const seenIds = new Set<string>();
    for await (const line_ of headerStream) {
      const line = line_ as string[];
      if (line[0] === '=END=') {
        break;
      }
      const [machiaza_id, name, start, length] = line;
      if (line.length !== 4 || !/^\d{7}$/.test(machiaza_id)) {
        throw new Error(
          `${path} の見出しに町字IDがありません(旧形式の .txt の可能性があります)。run:03 と run:04 をやり直してください。`
          + 'やり直しても同じなら、前のビルドの .txt が残っているので削除してください',
        );
      }
      if (seenIds.has(machiaza_id)) {
        throw new Error(
          `${path} の見出しで町字ID ${machiaza_id} が重複しています。`
          + '元データ(地番マスター、街区マスター、住居マスター)で、同じ町字の行が離れて並んでいる可能性があります',
        );
      }
      seenIds.add(machiaza_id);
      rows.push({
        machiaza_id,
        name,
        offset: parseInt(start),
        length: parseInt(length),
      });
    }
    return rows;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') {
      return undefined;
    }
    throw e;
  }
}

export type RefreshPrefTask = {
  pref: SinglePrefecture;
  apiDir: string;
  buildMeta: Awaited<ReturnType<typeof readBuildMeta>>;
  manifestFiles: ManifestFile[];
};

// 市区町村 1 つ分の JSON に、-地番.txt と -住居表示.txt の CSV レンジと meta を書き込む。
// 同名の町字は、位置を補い、データのある行を先頭にする(10_link_ranges.ts)
async function refreshCity(
  pref: SinglePrefecture, city: SingleCity, task: RefreshPrefTask, settings: ParsedSettings, log: WorkerLog,
): Promise<void> {
  const { apiDir, buildMeta } = task;
  const manifest = { files: task.manifestFiles };
  const lgCode = city.code;
  // 絞り込みの対象外の市区町村は何も読まず、JSON も触らない
  if (!lgCodeMatch(settings, lgCode)) {
    return;
  }
  const cityPrefix = path.join(apiDir, 'ja', prefectureName(pref), cityName(city));
  const [
    chibanHeader,
    rsdtHeader,
  ] = await Promise.all([
    getRangesFromCSV(`${cityPrefix}-地番.txt`),
    getRangesFromCSV(`${cityPrefix}-住居表示.txt`),
  ]);

  let maData: MachiAzaApi;
  try {
    maData = JSON.parse(await fs.promises.readFile(`${cityPrefix}.json`, 'utf8')) as MachiAzaApi;
  } catch (err) {
    // 02 が出力していない市区町村は飛ばす
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return;
    }
    throw err;
  }
  // 市区町村の元データの版。.txt があるものだけ対象に含める
  const sourceFiles = selectCitySourceFiles(manifest.files, lgCode, {
    hasRsdt: rsdtHeader !== undefined,
    hasChiban: chibanHeader !== undefined,
  });
  maData.meta = makeMeta(buildMeta, computeSourceVersion(sourceFiles));
  // CSVレンジを一旦全クリア
  for (const ma of maData.data) {
    ma.csv_ranges = undefined;
  }
  const cityLabel = `${prefectureName(pref)}${cityName(city)}`;
  try {
    linkRanges(maData.data, '地番', chibanHeader || []);
    linkRanges(maData.data, '住居表示', rsdtHeader || []);
  } catch (err) {
    throw new Error(`${cityLabel}: ${(err as Error).message}`, { cause: err });
  }
  fillPointsOfSplitNames(maData.data);
  sortSameNameTowns(maData.data);
  const names = namesWithMultipleData(maData.data);
  if (names.length > 0) {
    log.warnings.push(`${cityLabel}: 同名の町字の複数の行に地番か住居表示があります (${names.join('、')})`);
  }

  await fs.promises.writeFile(`${cityPrefix}.json`, JSON.stringify(maData));
}

// 都道府県 1 つ分の市区町村を順に処理する(ワーカーで動く)。警告は返して、本体が出す
export async function refreshPref(task: RefreshPrefTask): Promise<WorkerLog> {
  const log = emptyWorkerLog();
  const settings = await loadSettings();
  for (const city of task.pref.cities) {
    await refreshCity(task.pref, city, task, settings, log);
  }
  return log;
}

async function main(argv: string[]) {
  const apiDir = argv[2] || path.join(import.meta.dirname, '..', '..', 'out', 'api');
  const jaFile = path.join(apiDir, 'ja.json');
  const manifest = await loadManifest();
  const buildMeta = await readBuildMeta(apiDir, manifest);
  const api = JSON.parse(fs.readFileSync(jaFile, 'utf-8')) as PrefectureApi;

  const tasks: RefreshPrefTask[] = api.data.map((pref) => ({ pref, apiDir, buildMeta, manifestFiles: manifest.files }));
  // 都道府県で数え、割合と残り時間は市区町村の数で見積もる
  const progress = new TaskProgress(tasks.map((task) => task.pref.cities.length), '都道府県', stdoutProgressOutput());
  let summary: string;
  try {
    await runInWorkerPool<RefreshPrefTask, WorkerLog>(
      new URL('./10_refresh_csv_ranges_worker.ts', import.meta.url),
      tasks,
      {
        onSettled: (log, task) => {
          progress.print(log);
          progress.taskDone(task.pref.cities.length, prefectureName(task.pref));
        },
      },
    );
  } finally {
    // 失敗しても進捗行を消してからエラーを出す
    summary = progress.finish();
  }
  console.log(`CSV レンジと meta を書き込みました (${summary})`);
}

export default main;
