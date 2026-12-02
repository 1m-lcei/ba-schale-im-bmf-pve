# 開発ガイド

`ba-schale-im-bmf-pve` はサイトの独立リポジトリ。`src/` はUI・対戦・Web Worker、`tools/RunnerBridge/` は共通のC#接続処理と.NET 11版、`tools/NetWasmBridge/` は既定のNetWasm版、`tools/RunnerOracle/` と `tests/` は計算結果と操作の検証を管理する。

`dependencies/SchaleImRunner/` はランナーの特定コミットを指すGit submodule。サイトのビルドは submodule 内のソースを参照する。ランナーのCLIやサーバーを起動する必要はない。

## 開発環境

既定のブラウザー計算にはNetWasmを使う。NetWasm版、標準.NET WASM版、ネイティブ照合ツールは、いずれも.NET 11 SDKでビルドする。

| ツール | バージョン | 設定ファイル |
| --- | --- | --- |
| [Bun](https://bun.com/docs/installation) | 1.4.5 | `package.json` の `packageManager` / `engines.bun` |
| [.NET SDK](https://dotnet.microsoft.com/en-us/download/dotnet/11.0) | 11.0.100 | `global.json` の `sdk.version` |
| [WASM workload set](https://learn.microsoft.com/en-us/dotnet/core/tools/dotnet-workload-sets) | 11.0.100 | `global.json` の `sdk.workloadVersion` |
| NetWasm SDK / ターゲット | 0.15.2 / `net11.0-netwasm` | `tools/NetWasmBridge/NetWasmBridge.csproj` |
| 標準.NET版のターゲット | `net11.0` / `browser-wasm` | `tools/RunnerBridge/RunnerBridge.csproj` |

NuGet の共通パッケージはランナーの `Directory.Packages.props` でバージョンを管理する。NetWasm は独自のランタイムを使うため、標準の .NET 11 に同梱されている `ILogger` と `NullLogger` を `Microsoft.Extensions.Logging.Abstractions` パッケージから参照する。

SDKは完全一致で選択し、別バージョンやプレビューへの切り替えを許可しない。workload setは関連するツール群をまとめて固定する番号で、`dotnet workload list` に表示される個別のmanifestバージョンとは異なる。

Bunの設定値はバージョンを宣言するもので、自動で実行ファイルを切り替えるものではない。指定版をインストールし、PATHで選択してから次を確認する。CIでも同じバージョンを明示する。

```powershell
bun --version
dotnet --version
dotnet workload --version
```

サイト側のJavaScriptツールはBunで実行し、Node.jsの別途インストールは不要。`node:` で始まるimportはBunの互換APIを使い、`@types/node` はその型検査用に保持する。.NETのWASMツール内部で使うNodeはworkloadに同梱され、.NET側が管理する。

以下のコマンドはすべてサイトのリポジトリルートで実行する。submodule内には別の `global.json` があるため、ランナーのディレクトリへ移動して実行するとサイト側のSDK設定は適用されない。

## ローカルの取得

サイトをクローンした後、公開リポジトリからサイトが指定するランナーを取得する。

```powershell
git submodule update --init --recursive
git submodule status
```

## 起動・ビルド・検証

指定版の.NET SDKをインストールした後、次を実行する。既定のNetWasmビルドは必要なツールをNuGetから復元する。

```powershell
dotnet workload restore tools/NetWasmBridge/NetWasmBridge.csproj
bun install --frozen-lockfile
bun dev
```

`bun dev` と `bun run build` は最初にNetWasmランナーをpublishし、`public/runner/`へ配置する。別のdotnet実行ファイルを使う場合は `BROWSERTOOL_DOTNET` にその絶対パスを指定する。その場合も同じSDKを用意する。ランナーだけを生成するコマンドは `bun run build:runner`。

```powershell
bun run build
bun run preview
```

標準の.NET 11版はNetWasm版と同じC#接続処理・Worker・UIを使う。標準.NET版をビルドする場合は、指定workload setのブラウザー用ツールを準備する。

```powershell
dotnet workload install wasm-tools
bun run dev:dotnet
# または公開用の.NET 11版を作る
bun run build:dotnet
bun run preview
```

`dev:dotnet` / `build:dotnet`はViteの`dotnet`モードを使う。通常の`dev` / `build`へ戻すとNetWasmになる。切り替える前に起動中の開発サーバーを停止する。`public/runner/`と`dist/`には選択した方式だけを配置し、両ランタイムは同梱しない。`runner/runtime.json`には選択方式を記録する。

開発時は実績の実定義がなくてもサンプル定義で起動できる。本番ビルドには実定義または `BROWSERTOOL_ACHIEVEMENTS_BASE64` が必要。準備方法は下の「ローカルデータと生成物」を参照。

```powershell
bun run lint
bun run test
bun run test:browser
```

`test:browser` は本番ビルド、WASMとネイティブランナーの照合、入力・対戦・テーマ・「このサイトについて」の操作検証を実行する。ブラウザーテストにはMicrosoft Edgeを使い、`PLAYWRIGHT_BROWSERS_PATH` は共有キャッシュを指す。Windowsの照合スクリプトは、環境変数が未継承の場合にユーザー設定の値を読み込む。CIでEdgeをインストールする場合は `bunx --bun playwright install --with-deps msedge` を使う。

`test:runner` はビルド済みの `dist/` を使い、5構成の盤面抽選とルート・サブパスでの読込みも確認する。計測結果は `artifacts/browser-tool/runner-browser-performance.json` に保存する。`benchmark:browser` は同じ検証と計測、`test:appearance` は表示とテーマの検証だけを実行する。

`test:runner`はビルド済みサイトの方式を自動判別する。標準.NET版を検証する場合は `bun run build:dotnet` の後に `bun run test:runner` を実行する。通常のUIテストは既定のNetWasmで動き、初期化中のリセットやCPU対戦の実計算も確認する。

NetWasm単体の成果物を `artifacts/netwasm/publish/` に生成するコマンドは `bun run build:netwasm`。両方式の比較は、別の.NETサイトを保存してから既定サイトをビルドする。

```powershell
bun run build:runner:dotnet
bun --bun vite build --mode dotnet --outDir artifacts/netwasm/dotnet-site
bun run build
bun run benchmark:netwasm
```

比較結果は `artifacts/netwasm/comparison-default.json` に出力する。標準.NET版の配布ディレクトリは `NETWASM_DOTNET_DIST` で指定できる。
比較前に、各配布物のマニフェストを現在のランナー参照、ブリッジ、ビルドスクリプト（コマンドラインのビルド設定を含む）、`global.json` と照合する。不一致の場合は該当する配布物を再ビルドする。

ランナーの参照更新に伴い照合用フィクスチャを再生成する場合は、次を実行して差分を確認する。

フィクスチャには各構成の盤面と期待値を収録し、推奨外の手を選んだ局面、矛盾した回収状態、全回収までの推奨結果を照合する。

```powershell
dotnet run --project tools/RunnerOracle -c Release -p:RuntimeIdentifier= -- tests/fixtures/runner-oracle.jsonl
```

再生成が完了すると既存のフィクスチャを置き換える。生成途中の失敗で既存の内容が保持されることは `bun test tests/runner-oracle.test.mjs` で確認できる。

公開するのは `dist/` 全体。サブパス配信に対応し、`.wasm` は `application/wasm` で配信する。サーバー側の.NETやCUDAは不要。上記のコマンドだけでは公開しない。

## GitHub Pages への公開

GitHub Pages への公開には、既定ブランチ上の[公開ワークフロー](../.github/workflows/pages.yml)と次のリポジトリ設定が必要。

1. リポジトリの **Settings → Pages → Build and deployment → Source** で **GitHub Actions** を選ぶ。
2. **Settings → Secrets and variables → Actions** にリポジトリ Secret `BROWSERTOOL_ACHIEVEMENTS_BASE64` を登録する。値は `private/achievements.json` の UTF-8 バイト列を改行なしで Base64 化したもの。認証済みの GitHub CLI を使う場合は、公開先を `origin` に設定したリポジトリのルートで次を実行できる。

   ```powershell
   [Convert]::ToBase64String([IO.File]::ReadAllBytes((Resolve-Path 'private/achievements.json'))) | gh secret set BROWSERTOOL_ACHIEVEMENTS_BASE64
   ```

プルリクエストでは[マージ前の検証](../.github/workflows/checks.yml)で lint、型検査、単体テストを実行する。この検証は公開用の Secret がないフォークからも実行できる。

`main` への push（プルリクエストのマージを含む）で公開ワークフローが自動実行される。手動で公開する場合は **Actions → Deploy to GitHub Pages → Run workflow** でブランチを選ぶ。

Windows 上で固定版の Bun と .NET SDK を使い、lint、単体テスト、NetWasm の本番ビルド、Edge でのランナー照合・画面操作・全実績の検証を行う。すべて成功すると、検証済みの `dist/` を Pages に配布する。公開 URL は実行結果の `github-pages` 環境に表示される。

## HTML・CSS・TypeScript の責務

画面は次の分担で実装する。HTMLをTypeScriptから生成する場合も、要素の意味と標準の操作はHTMLに持たせる。

| 層 | 担当 |
| --- | --- |
| HTML | ボタン、フォーム、ダイアログ、ラベルと値の対応、進捗の意味。ダイアログの起動は `commandfor` / `command="show-modal"`、終了は `method="dialog"`、外側からの終了は `closedby="any"`、初期フォーカスは `autofocus` で指定する。 |
| CSS | レイアウト、寸法、色、選択状態の見た目、通知の登場演出。選択状態は `aria-pressed` を参照し、同じ状態のための `active` / `selected` クラスを重ねて管理しない。 |
| TypeScript | 盤面・対戦・入力の状態、Workerとの通信、計算結果と動的データの反映、保存、実績通知の順番と表示時間。再描画で失われるフォーカスや常設の読み上げ領域も管理する。 |

数値の項目と値は `dl` / `dt` / `dd`、備品の発見率は `progress` の `value` / `max` で表す。進捗率を計算して `span` の幅へ書き込まない。形の論理的な縦横はTypeScriptからCSSカスタムプロパティへ渡し、ピクセル寸法はCSSで決める。

新しい機能は未対応時の操作を保てる形で採用する。`commandForElement` と `closedBy` を個別に検出し、未対応時だけダイアログ操作の補助処理を登録する。通知の `@starting-style` が未対応なら演出なしで表示し、動きを減らす設定ではCSSで演出を無効にする。角丸には `border-radius` を指定し、対応ブラウザーで `corner-shape: squircle` を適用する。

ダイアログを閉じた際、起動要素がメニュー内に隠れたり再描画で置き換わったりした場合は、TypeScriptでフォーカスを復元する。

関連仕様は [button の command](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/button#command)、[dialog](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/dialog)、[progress](https://html.spec.whatwg.org/multipage/form-elements.html#the-progress-element)、[dl](https://html.spec.whatwg.org/multipage/grouping-content.html#the-dl-element)、[@starting-style](https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/At-rules/@starting-style) を参照。

## 計算実装

`NetWasmBridge` は `tools/RunnerBridge/Program.cs` とsubmoduleのCPU計算ソースをリンクする。`src/solver.worker.ts` はNetWasm版ではpageホスト用モジュールを、標準.NET版では `dotnet.js` を読み込む。両方式とも計算をWorker内で実行し、要求の直列化・エラー返却・Worker終了を共用する。

推奨計算には公開状態だけを渡し、対戦の隠し盤面は渡さない。盤面抽選には `CompiledSampler` と暗号学的乱数を使う。NetWasmのビルド設定は `Optimize=false`、`NetWasmOptimization=O1`、`UseSizeOptimizedLinq=true` に固定し、CPUで不要なCLI・CUDAは除外する。コンパイラーの設定を変更したときは数値を再照合する。

PS09・PS11・PS17・PS18はL08、既定のPS20はG10のCPU経路を使う。構成はランナーの `docs/PRESET_CATALOG.md`、方策は `docs/strategies/LOOKAHEAD.md` と `docs/strategies/GEOMETRY.md` に従う。submoduleの `data/opening-books/depth4/` から、この5組に対応する深さ4の定跡だけを同梱する。回収は深さに数えず、定跡にない局面は同じ方策の通常計算へ戻る。入力に整合する配置がなければ矛盾を表示する。

どちらのWASM版も、Workerは構成ごとの最初の推奨要求で、その構成の定跡1冊だけを取得して仮想ファイルシステムに配置する。同じWorker内では取得済みの定跡を再利用する。盤面抽選は定跡を使わず、別の構成の定跡を取得できない場合も続行できる。両方式ともランナーの `OpeningBook.Load` で形式・戦略定義・数値profile・SHA-256を検証してから `PolicyEvaluator` に渡す。追加のサーバーや定跡生成は不要で、`次の一手` とCPU対戦の両方に適用する。ネイティブの照合ツールにも同じ5冊をコピーする。

推奨結果は `{ valid, cell }`。全回収は `{ valid: true, cell: null }`、矛盾は `{ valid: false, cell: null }` を返す。矛盾を返した後も、同じWorkerへの次の要求は読み込み済みの定跡と計算キャッシュを使える。入力やモード・構成の変更では古いWorkerを終了して計算結果の混入を防ぐ。

## ランナーの更新

ランナーの開発用リポジトリで変更をコミットし、公開リポジトリに反映した後、サイトのルートで実行する。`<commit>` は取り込むランナーのコミットIDへ置き換える。

```powershell
git -C dependencies/SchaleImRunner fetch origin
git -C dependencies/SchaleImRunner checkout --detach <commit>
bun run lint
bun run test
bun run test:browser
git add dependencies/SchaleImRunner
git commit -m "chore: update runner revision"
```

## ローカルデータと生成物

- Local Storage の `ba-schale-im-bmf-pve-settings` にテーマと選択中の構成IDを保存する。初期値は `{"version":1,"theme":"system","presetId":"PS20"}`。テーマは開いているタブにも反映し、別タブで選んだ構成は次回の読み込みで使う。
- `private/achievements.json` は実績の実定義。Git管理外で、本番ビルドにはこのファイルまたは `BROWSERTOOL_ACHIEVEMENTS_BASE64` が必要。
  - `id` は表示順に数値の `1`〜`6`。定義を更新した場合はCI用のBase64も再生成する。
  - 形式は `{ "id": 1, "name": "…", "description": "…", "medal": "bronze" }` の配列。全6件を含め、`medal` は `bronze` / `silver` / `gold` のいずれかにする。
  - `unlockedDescription` を指定すると解除後の説明を差し替える。未指定時は `description` を使う。
  - 獲得状況は IndexedDB の `ba-soukessan-duel-achievements-v1`（DB バージョン 1、`achievements` ストアのキー 0）に、数値IDのJSONをBase64化した文字列とチェックサム（FNV-1a）で保存する。単純なフラグの書き換えや、チェックサム不一致のデータは未取得として扱う。
  - 決着と実績解除は最新値の読み取りと更新を同じ IndexedDB トランザクションで確定する。解除は獲得したタブで通知する。
  - 保存に失敗したときは未保存の表示を出し、そのタブで獲得した実績と決着を保持して対戦を続ける。次の読み書き（実績一覧を開いたときなど）で保存を再試行し、他タブの保存済み記録に未保存の決着をタブ内の順序で反映する。連勝はこの保存順で数え、保存済みの勝利との連勝は再試行が成功してから判定する。未保存のままタブを閉じるか再読み込みすると、その分の記録は失われる。
  - チェックサムは保存値の破損や単純な書き換えを検出する。実績はブラウザー内で判定するため、チェックサムを再計算したデータや有効な保存データのコピーも受け入れる。
- `public/runner/` は選択した方式のWebAssembly・ホストJS・定跡。既定はNetWasm、`dotnet`モードでは.NET 11版。
- `dist/` は静的ホストへ配置するサイト一式。
- `artifacts/browser-tool/` はテスト結果とスクリーンショット。

`BROWSERTOOL_ACHIEVEMENTS_BASE64` はUTF-8 JSONをBase64化した値で、ファイルより優先される。不正な値や実定義なしの本番ビルドは失敗する。CIでは同名Secretを公開ビルドの環境変数に渡す。配信JSのBase64化は秘匿や不正防止ではなく、利用者は定義を復元できる。ソースマップは公開しない。

UIの変更とランナーの変更は各リポジトリで独立して管理する。

## 全実績の専用E2E

通常の `bun run test` / `bun run test:browser` とは別に、全6件の実績をブラウザー操作で取得するテストを用意している。

```powershell
bun run test:achievements:e2e
```

Microsoft Edge、.NET SDKとNetWasmのビルド環境、実績の実定義が必要。コマンドはビルド後、専用のViteサーバーを `127.0.0.1` の空きポートで起動し、終了時に停止する。ブラウザーは独立した一時プロファイルを使うため、普段の獲得状況は変更しない。

テストは盤面抽選を固定し、実際のWASMランナーと実績判定を使う。ブラウザー操作による全実績の解除、通知・トロフィー・達成バッジの表示、再読み込み後の保存、不正な保存値からの復帰、複数タブで対局した場合の連勝数を検証する。

結果はGit管理外の `artifacts/achievements-e2e/` に出力し、各実行の開始時に前回の結果を消す。`results.json` は獲得ID・通知ID・開封数、`all-earned.png` は全実績の表示、`trace.zip` は操作記録。失敗時は `failure.png` も保存する。操作記録は次のコマンドで確認できる。

```powershell
bunx --bun playwright show-trace artifacts/achievements-e2e/trace.zip
```
