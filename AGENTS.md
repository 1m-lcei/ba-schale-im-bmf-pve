# プロジェクト固有の方針

- このリポジトリは「ペロ決算 次の一手＆CPU対戦」の画面・対戦・ブラウザー向け接続処理を管理する。
- 戦略実装は `dependencies/SchaleImRunner/` の submodule を参照する。ランナーの変更は独立した開発用リポジトリでコミットし、サイト側で参照コミットを更新する。
- ゲーム仕様と戦略定義は submodule の `docs/` に従う。サイト固有の構成・運用は `docs/` に記載する。
- サイトの `docs/` には現行の仕様と手順を記載する。導入の経緯や一時的な検証記録は `artifacts/` に置く。
- `private/`、ビルド生成物、`artifacts/` はGit管理外とする。
- コミットメッセージは件名・本文ともに英語で書き、Conventional Commits に従う。

## UI 方針

- このアプリのUIはモダンな HTML/CSS を基本にする。
- Baseline 未達の機能も、未対応ブラウザで機能と操作性を保てる progressive enhancement なら積極的に採用する。不要な polyfill は追加しない。
- 角丸の矩形には `corner-shape: squircle` を使い、未対応時は既存の `border-radius` で表示する。
