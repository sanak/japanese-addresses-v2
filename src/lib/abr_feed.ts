export const FEED_URL = 'https://dataset.address-br.digital.go.jp/api/feed/dcat-us/1.1.json';

export type FeedEntry = {
  /** ホスト名を除いたパス(先頭の `/` なし) */
  path: string;
  url: string;
  title: string;
  /** `toISOString()` 形式。description に読める日付がなければ undefined */
  lastModified?: string;
};

// 同じパスが複数のホストにあるときに採るホスト(旧 S3 より優先する)
const PREFERRED_HOST = 'data.address-br.digital.go.jp';

type RawDataset = {
  identifier?: unknown;
  title?: unknown;
  description?: unknown;
  distribution?: unknown;
};

const parseLastModified = (description: unknown): string | undefined => {
  if (typeof description !== 'string') return undefined;
  const m = /最終更新日: (\S+)/.exec(description);
  if (!m) return undefined;
  const date = new Date(m[1]);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
};

/** 重複があり、別の dataset が欠けているとみられるフィード */
export class IncompleteFeedError extends Error {}

/**
 * 配信側のページングが崩れると、HTTP 200 で dataset の件数も変わらないまま、
 * 一部の dataset が別の dataset の重複に置き換わる。重複を見落とすと、消えた
 * 市区町村単位の zip がエラーにならずにマニフェストから抜けるので、ここで止める。
 * パスの重複は 2 つのホストに同じ zip があるときにも起きるため、identifier で見る。
 */
const assertUniqueIdentifiers = (datasets: RawDataset[]): void => {
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const dataset of datasets) {
    const id = dataset?.identifier;
    if (typeof id !== 'string') continue;
    if (seen.has(id)) duplicates.add(id);
    seen.add(id);
  }
  if (duplicates.size > 0) {
    const examples = [...duplicates].slice(0, 3).join(', ');
    throw new IncompleteFeedError(`フィードの dataset の identifier が重複しています (${duplicates.size} 件。例: ${examples})。フィードが欠けている可能性があります`);
  }
};

/**
 * 欠けたフィードを新しい順に受け取り、足りない dataset を古い回から補う。
 * 重複が欠けた dataset と置き換わっても総件数は変わらないので、重複を除いた件数が
 * 最新の回の総件数とちょうど同じになれば、そろったとみなす。
 * 総件数が違う回は、カタログが更新される前のものとみて混ぜない。補って総件数を超えたときも、
 * 取得の間に dataset が入れ替わっているので使わない。そろわなければ undefined を返す。
 */
export const mergeIncompleteFeeds = (feeds: unknown[]): { dataset: unknown[] } | undefined => {
  const datasetsOf = (feed: unknown) => (feed as { dataset: RawDataset[] }).dataset;
  if (feeds.length === 0) return undefined;

  const total = datasetsOf(feeds[0]).length;
  const merged = new Map<unknown, RawDataset>();
  for (const feed of feeds) {
    const datasets = datasetsOf(feed);
    if (datasets.length !== total) continue;
    for (const dataset of datasets) {
      // identifier がないものは回をまたいで照合できないので、別々のものとして数える
      const key = typeof dataset?.identifier === 'string' ? dataset.identifier : dataset;
      if (!merged.has(key)) merged.set(key, dataset);
    }
    if (merged.size === total) return { dataset: [...merged.values()] };
    if (merged.size > total) return undefined;
  }
  return undefined;
};

/**
 * DCAT-US フィードから、`.csv.zip` の URL ごとに最終更新日を取り出す。
 * 日付が読めなくてもエラーにしない(必須ファイルの検査は呼び出し側で行う)。
 * `dataset.modified` は実態と合わないため使わない。
 */
export const parseFeed = (json: unknown): Map<string, FeedEntry> => {
  const datasets = (json as { dataset?: unknown } | null)?.dataset;
  if (!Array.isArray(datasets)) {
    throw new Error('フィードの dataset が配列ではありません');
  }

  assertUniqueIdentifiers(datasets as RawDataset[]);

  const result = new Map<string, FeedEntry>();
  for (const dataset of datasets as RawDataset[]) {
    if (!Array.isArray(dataset?.distribution)) continue;
    for (const dist of dataset.distribution as { accessURL?: unknown }[]) {
      const accessURL = dist?.accessURL;
      if (typeof accessURL !== 'string' || !accessURL.endsWith('.csv.zip')) continue;

      const url = new URL(accessURL);
      const path = url.pathname.replace(/^\//, '');
      const existing = result.get(path);
      if (existing && new URL(existing.url).host === PREFERRED_HOST) continue;
      if (existing && url.host !== PREFERRED_HOST) continue;

      result.set(path, {
        path,
        url: accessURL,
        title: typeof dataset.title === 'string' ? dataset.title : '',
        lastModified: parseLastModified(dataset.description),
      });
    }
  }
  return result;
};
