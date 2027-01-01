export type RsdtFlag = 1 | 2 | undefined;

export type RsdtFlagCorrection = {
  rsdt: RsdtFlag;
  // set_1 は rsdt を 1 にする補正、remove は rsdt のキーを消す補正
  correction: 'set_1' | 'remove' | undefined;
};

/**
 * `-住居表示.txt` に実データがあるかどうかで `rsdt` を補正します。
 * - データあり・省略 → 1(set_1)
 * - データなし・1 か 2 → 省略(remove)
 * - データありの 1 と 2 はそのまま(2 の「混在」は 02 で町字マスターから決まり、ここでは作らない)
 */
export function correctRsdtFlag(hasRsdtData: boolean, currentRsdt: RsdtFlag): RsdtFlagCorrection {
  if (hasRsdtData && currentRsdt === undefined) {
    return { rsdt: 1, correction: 'set_1' };
  }
  if (!hasRsdtData && currentRsdt !== undefined) {
    return { rsdt: undefined, correction: 'remove' };
  }
  return { rsdt: currentRsdt, correction: undefined };
}
