# 配布用ライセンスの出典

`tools/browser-notices.mjs` はビルド時に、復元した NuGet パッケージ、MSBuild が選んだ .NET ランタイムと Emscripten、インストール済みの Vite・Rolldown からライセンス本文を取得します。このディレクトリには、配布されたパッケージ内では全文を揃えられない表記を収録しています。

| 対象 | 原文 |
| --- | --- |
| NetWasm CoreLib 0.15.2 と WASI 0.2.11 | [CoreLib の第三者表記](https://github.com/zion-sati/NetWasm/blob/v0.15.2/THIRD-PARTY-NOTICES.TXT)・[WASI の表記](https://github.com/zion-sati/NetWasm/blob/v0.15.2/wit/wasi-0.2.11/LICENSE.md) |
| ZLogger 2.6.2 | [NuGet の参照コミットの LICENSE](https://github.com/Cysharp/ZLogger/blob/1b10e3d529e58e44297469d566eb8f678dbd7871/LICENSE) |
| Utf8StringInterpolation 1.3.2 | [NuGet の参照コミットの LICENSE.md](https://github.com/Cysharp/Utf8StringInterpolation/blob/96d8ca9524de4799c3647733050730c99018cda3/LICENSE.md) |
| ConsoleAppFramework 5.8.1 | [NuGet の参照コミットの LICENSE](https://github.com/Cysharp/ConsoleAppFramework/blob/6733eea206609bb738372241a46f48be066ea205/LICENSE) |
| .NET の ICU データ（icudt72l） | [ICU 72 のライセンス](https://github.com/unicode-org/icu/blob/release-72-1/icu4c/LICENSE) |
| Vite の開発用クライアントに組み込まれるコード | [Nano ID 5.1.16](https://github.com/ai/nanoid/blob/5.1.16/LICENSE)・[Oxc runtime 0.158.0](https://unpkg.com/@oxc-project/runtime@0.158.0/LICENSE) |

ランタイム・依存パッケージの更新時は、公開ファイル、NuGet の復元結果、Vite の `dist/client/client.mjs` に含まれる依存元を確認し、対応する版の原文に更新します。
