# 引き継ぎ: ABR地域制限のインフラ解決 (2026-09-20)

別PC(geolonia sandbox AWSアカウントが使える環境)で作業を継続するための資料。
**この資料とブランチは転送用。移行が済んだらブランチごと削除してよい。**

---

## 1. 背景

ABR配信CDN `data.address-br.digital.go.jp` が日本国外からのアクセスを遮断したため、
以下の2つが機能不全になっている。

| | 対象 | 現状 |
|---|---|---|
| A | PRごとのテスト | `test/fixtures/cache/` の事前配置で**正常動作中**。問題はfixture更新側 |
| B | `create-data.yml`(全データ生成) | **事実上停止**。2024-12-25以降未更新、`schedule:`はコメントアウトのまま |
| C | `npm run refresh:fixtures` | **手動・日本国内限定**。`src/scripts/refresh_fixtures.ts` 冒頭に「必ず日本国内から実行すること」と記載 |

Bが停止している根拠: ローカルに `out/` 5.2GB、`cache/` 3.4GB、`out.zip` 1.6GB(2026-08-10)が存在し、
**本番データ生成が手元のMacで手回しされている**状態。

---

## 2. 実測結果 (2026-09-20 実施・検証済み)

3地点から `.github/probe/abr_geo_probe.sh` を実行した結果。

| 実行元 | egress IP | 国判定 | CDN `data.address-br...` | PoP |
|---|---|---|---|---|
| 自宅Mac (KDDI) | 14.10.58.65 | JP / Osaka | **200** (7,075 bytes) | KIX82 |
| GitHub-hosted runner | 57.154.13.114 | **US / Arizona**, AS8075 Microsoft | **403** | PHX52 |
| AWS CloudShell ap-northeast-1 | 13.193.182.148 | **JP / Tokyo**, AS16509 Amazon | **200** | NRT20 |

403のレスポンスボディ:
```
The Amazon CloudFront distribution is configured to block access from your country.
```

### 確定した結論

1. **遮断機構は CloudFront の Geographic Restrictions**(ビューアIPの国コード判定のみ)。
   ASNやクラウド事業者による遮断では**ない**。
2. **AWS ap-northeast-1 からは200で通過する** → AWSベースの案は全て成立する。
3. **ブロック対象は配信CDNのみ**。検索API `dataset.address-br.digital.go.jp` は
   3地点すべてで200。`src/lib/hub.ts` の検索系は移行対象外。
4. **GitHub標準ランナーでの回避は不可能**。`api.github.com/meta` の actions レンジ6,926件と
   Azure Service Tags を突合した結果、japaneast/japanwest との重複は**ゼロ**。
   リージョン指定機能も未提供。

---

## 3. 推奨構成

### B: `create-data.yml` を AWS CodeBuild ランナーへ移行

```yaml
jobs:
  create-data:
    runs-on:
      - codebuild-<project-name>-${{ github.run_id }}-${{ github.run_attempt }}
        instance-size:large      # 8 vCPU / 16 GiB / 128 GB SSD
```

同時に解消されるもの:

- `Remove unused software` ステップ (`sudo rm -rf /usr/share/dotnet` 等) → 128GB SSDなので不要
- `aws-actions/configure-aws-credentials` と OIDC 設定 → CodeBuildサービスロールで直接S3に書ける
- `--max-old-space-size=8192` の綱渡り → 16GiB確保
- ビルド時間の上限 → CodeBuildは最大36時間

**条件: VPC設定を付けないこと。** 付けるとNAT Gateway経由になり、$33/月の固定費が発生し、
かつegress IPが変わる。付けなければ東京のAWSパブリックIPから出るので地域制限を通過する。

### C: `refresh:fixtures` の月次自動化

同じランナープロジェクトで `instance-size:small` を指定し、`schedule` + `workflow_dispatch` で
`npm run refresh:fixtures` を実行。差分があればPRを自動作成する。
これで「日本国内から実行」という属人性が消える。

### A: PRテストは `ubuntu-latest` 据え置き

移さない理由:

1. **セキュリティ**: GitHub公式が *"We recommend that you only use self-hosted runners with private repositories"* と明記。fork PRを自前基盤で走らせない。self-hosted系は `push`/`schedule`/`workflow_dispatch` に限定する。
2. **同時実行クォータ**: CodeBuild の Linux/Large は既定1。PRが重なると詰まる。
3. **退行になる**: fixture方式はテストを決定的・高速・オフライン実行可能にしている正しい設計。

### 費用概算 (ap-northeast-1 実単価)

| | 構成 | 単価 | 月額 |
|---|---|---|---|
| B | `general1.large` 8vCPU/16GiB/128GB × 240分/月 | $0.020/分 | **$4.80** |
| C | `general1.small` × 数十分/月 | $0.005/分 (無料枠100分/月) | **≒$0** |
| A | GitHub無料枠のまま | - | $0 |

### 却下した案と理由

| 案 | 理由 |
|---|---|
| GitHub-hosted standard runner | 日本のegress IPが存在しない(実測ゼロ件)。リージョン選択不可 |
| Azure private networking (larger runners) | Japan East は2025-06に対象外化されJapan Westのみ。要GitHub Team/ECプラン。固定費$37/月。OSSには過剰 |
| Ubicloud / Blacksmith / Namespace / Depot | 全てUS/EUのみ。日本拠点なし |
| BuildJet | 2026-03-31 サービス終了済 |
| Oracle Cloud Always Free | 2026-06に 4OCPU/24GB→2OCPU/12GB へ半減。東京のA1容量は事実上枯渇 |
| さくらのVPS 16G | ¥15,400/月の固定課金。月1回のBには割高 |
| 日本VPS + HTTPプロキシ | 地域制限しか解けず、Bのディスク14GB/メモリ制約は未解決のまま。常時起動VPSという新たなメンテ対象も増える。さらにNode.jsの`fetch`は`HTTPS_PROXY`を自動で見ないため(Node 22系)、`undici`の`ProxyAgent`+`setGlobalDispatcher`をアプリコードに入れる必要がある |
| Lambda でパイプライン本体 | 15分・10GB `/tmp` 制限。Bの数時間×50GBは入らない |
| App Runner | HTTPサービス前提でバッチ不可 |

---

## 4. 残っている未検証点

**CloudShell と CodeBuild は同じ ap-northeast-1 の AWS パブリックIP(AS16509)から出るが、厳密には別のIPプール。**
CodeBuild の初回実行で自動的に判明するため、先回りの検証は不要と判断した。

sandbox環境で改めて確認したい場合は、CloudShell (ap-northeast-1) で以下を実行する:

```bash
curl -fsSL https://raw.githubusercontent.com/sanak/japanese-addresses-v2/handoff/abr-ci-infra/.github/probe/abr_geo_probe.sh | bash
```

期待値: `egress_geo` が `country:JP`、`[1]` が `200`、`VERDICT: PASS`。

---

## 5. ブランチの状態

| ブランチ | 状態 | 備考 |
|---|---|---|
| `main` | `061f250` | 無変更 |
| `remove-mlit-nlftp-merge` | `5ef5439` | **sanakと完全同期・未コミット変更なし**。`worktree-fix-machiaza-dedup` の系譜(PR #30)の上に構築 |
| `handoff/abr-ci-infra` | (この資料) | 転送用。移行後は削除してよい |
| `probe/abr-geo-check` | 旧Macにのみ存在 | 検証用。probeスクリプトは本ブランチに取り込み済みなので不要 |

**push先の鉄則: `sanak`(fork)のみ。`origin`(geolonia)へはpush/PRしない。**

---

## 6. 別PCでの作業再開に向けた未決事項

1. **生成データの検証・ロールバック方針** — 月1回の自動実行に載せる以上、壊れたデータをS3に流さない仕組みが要る
2. **fixture自動更新PRの承認フロー** — 誰がどう承認するか
3. **CodeBuildプロジェクトを置くAWSアカウント** — geolonia sandbox環境で進める方針(決定済み)
4. `refresh_fixtures.ts` の `spawnSync('zip', ...)` 外部CLI依存の除去 — CI実行時に `zip` コマンドの存在が前提になるため、`yazl` 等への置換を別タスクとして検討

---

## 7. 新しいClaude Codeセッションへの申し送り

この資料は旧PCのセッションが作成した。**検証結果のメモリは `~/.claude/projects/` 配下にあり別PCには転送されない**ため、
本ファイルが唯一の引き継ぎ元。作業再開時は以下を前提としてよい:

- ABR地域制限の機構特定と、AWS東京からの疎通確認は**実測済み**(セクション2)。再検証は不要
- 推奨構成の比較検討は**完了済み**(セクション3)。却下理由も記録済み
- 次のアクションは「CodeBuildランナープロジェクトをsandboxに作成し、`create-data.yml` を移行する」
