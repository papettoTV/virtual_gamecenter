# Google Analyticsの同意・拒否（無料ベータ）

## 方針

- Google Analyticsだけを対象とする任意の選択。規約承諾・ログイン・無料クレジット・プレイ・観戦の条件にしない。
- 未選択・拒否・期限切れは停止。同意までGoogleタグを読み込まない基本的な制御方式。拒否時のCookieなし計測信号を送るAdvanced Consent Modeは使わない。
- 全アプリ画面に非モーダルの案内を置く。同意・拒否は同じ強さのボタンとし、閉じても解析は開始しない。フッターから再設定可能。
- `pulbase.analytics-consent.v1` に選択と日時を180日間保存。端末・ブラウザ単位で、アカウントとは独立。ログアウトでリセットしない。削除・退会によって保存を消した場合も、未選択として停止する。
- localStorageが使えない場合は現在のページだけ選択を保持。他タブの保存変更・削除を反映。期限切れ時に再案内する。
- ローカル・LAN・fileおよびiframeでは、同意してもタグを読み込まない。
- Pages経由の検証Workerは解析停止フラグを付加する。developの実ホストでもGoogle Analyticsを読み込まず、本番の計測に混入させない。

## 撤回

拒否に変更すると `ga-disable-G-0SLPCHD77R` を有効化し、送信待ちキューを破棄し、サイトから削除できる `_ga` / `_ga_*` Cookieを削除する。ゲームの状態・認証Cookie・残高を触らず、リロードもしない。読み込み済みプログラム自体は残る。送信済みや通信中のデータの削除・取消しではない。再同意時は設定を再投入し、タグを重複ロードしない。

## 送信の最小化

サイトが明示的に送るイベントは手動page_viewと下記のタグ付きリンク到達・プレイ開始のみ。筐体URLは `/cabinets/live`、結果URLは `/results/shared` に正規化し、クエリ・ハッシュ・個別IDを送らない。タイトルはPULBASE、参照元は空欄。プレイヤーID・メール・公開名・残高を付加しない。広告目的の同意・Google signals・広告パーソナライズは無効。GA Cookieは180日、期限更新なし。

### YouTube・X経由の到達とプレイ開始

- リンクは `https://pulbase.com/?game=buzz-barrier&utm_source=youtube&utm_medium=organic_video&utm_campaign=buzz_barrier&utm_content=bb_v001`。個別動画には `bb_v001` 形式の固定コードを割り当て、動画との対応表を運営側で保持する。URL、ID、個人情報をコードに使わない。
- `channel_profile` と `common_video` は `youtube_common` に集約する。個別Shortsへ配分しない。
- Xからの直リンクは `https://pulbase.com/?game=buzz-barrier&utm_source=x&utm_medium=organic_social&utm_campaign=buzz_barrier&utm_content=xp_001`。1投稿に1つの固定コード（`xp_001` 形式）を割り当てて対応表を保持する。DOT WAVE・深海サルベージは `game` を `dot-wave`・`deep-sea-salvage`、`utm_campaign` を `dot_wave`・`deep_sea_salvage` にする。XからYouTubeを経由した訪問はPULBASEに届いたYouTubeリンクの区分のみとし、X投稿へさかのぼって割り当てない。
- コードなし、形式不正、必須値の重複は対象外。帰属はページのメモリ内だけで30分間有効。拒否・撤回で破棄し、再読み込み・別タブには引き継がない。タグ付きURLを新たに開くと別の到達として扱う。
- 同意が有効になった時点で `campaign_landing` をタグ付きURLの読み込みごとに1件、リンクの対象ゲームの実際の開始成功時に `game_play_start` を1件送る。クリックや開始確認、失敗は開始件数に含めない。再挑戦で開始に成功すると別件。追加パラメータは両イベントとも `game_id`、`campaign_source`、YouTubeの `video_code` またはXの `post_code` のいずれか。

### GA4の確認とQA除外

- 管理画面の「データの表示 → カスタム定義」で `post_code` をイベントスコープのカスタムディメンションとして登録する。YouTubeは既存の `video_code` を使う。必要なら `game_id` も同じスコープで登録する。[GA4のカスタムディメンション](https://support.google.com/analytics/answer/14240153?hl=ja)の反映目安は24〜48時間。登録・収集以前のコード別件数は復元できない。
- 「探索」の自由形式で、YouTubeは行を「動画コード」、Xは行を「投稿コード」として別々に集計する。列を「イベント名」、値を「イベント数」にし、イベント名は `^(campaign_landing|game_play_start)$` に絞る。コードの `(not set)` は除く。到達と開始を別々に読み、開始÷到達はユニークユーザーのコンバージョン率ではない。未同意の訪問は含まれず、同一訪問からの再挑戦も開始に含まれるため、比率は100%を超え得る。
- 運用コードは `001`〜`989`、QAは `990`〜`999` を予約。集客レポートでは動画コードの一致条件を `^(youtube_common|bb_v(00[1-9]|0[1-9][0-9]|[1-8][0-9]{2}|9[0-8][0-9]))$`、投稿コードを `^xp_(00[1-9]|0[1-9][0-9]|[1-8][0-9]{2}|9[0-8][0-9])$` とする。既存の `bb_v997`〜`bb_v999` もこの条件で除外される。コードが入らない通常の `page_view` にはこのQA区分は適用できない。

サービス内の共有・流入記録はGAと異なる仕組みであり、この選択では停止しない。その目的と保存期間はプライバシーポリシーで別途説明する。

## 検証と公開前作業

- [x] 自動テストで未知/拒否時のタグ非読込、同意時のみの読込、撤回、期限、別タブ同期、保存禁止、再同意、URL正規化を検証する。
- [ ] 本番GA管理画面で拡張計測を無効化する。`send_page_view: false` だけでは履歴変更による自動計測を停止できないため、不要な自動イベントを含め管理画面設定が必要。
- [ ] 本番のネットワークログで未選択/拒否時にGoogleタグ・collect通信がないこと、同意時の送信内容、撤回後の停止を検証する。
- [ ] Google側のデータ保持期間・データ共有・処理地域/契約条件を確認し、外部送信に関する法務確認を完了する。アプリの同意設定だけで公開可能と判定しない。

参考：[基本/高度な同意モード](https://developers.google.com/tag-platform/security/concepts/consent-mode)、[計測停止の公式手順](https://developers.google.com/tag-platform/security/guides/privacy?hl=ja)、[page_viewの制御](https://developers.google.com/analytics/devguides/collection/ga4/views?hl=ja)。

## ローカル検証記録（2026-10-12）

- `npm test`：Vitest 53ファイル・414件、解析ランタイムのNodeテスト10件、計424件成功。
- `npm run build`：型検査・Worker/クライアントビルド成功。既存のThree.js大容量チャンク警告は残る。
- ブラウザ：拒否状態で深海サルベージの開始・潜航・別タブのライブ映像受信を確認。設定の再表示・同意/拒否変更・拒否の再読込後維持を確認。ローカル同意時もGoogleタグ要素0件、検証時のブラウザエラーログなし。
- ローカル無料クレジット2枚を動作検証に使用。最終的なブラウザの解析設定は拒否。本番通信は実測しておらず、公開ホストでの読込分岐はモック環境の自動テストで確認。
