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

手動page_viewと下記のYouTube経由プレイ開始のみ。筐体URLは `/cabinets/live`、結果URLは `/results/shared` に正規化し、クエリ・ハッシュ・個別IDを送らない。タイトルはPULBASE、参照元は空欄。プレイヤーID・メール・公開名・残高を付加しない。広告目的の同意・Google signals・広告パーソナライズは無効。GA Cookieは180日、期限更新なし。

### YouTube経由のBUZZ BARRIERプレイ開始

- リンクは `https://pulbase.com/?game=buzz-barrier&utm_source=youtube&utm_medium=organic_video&utm_campaign=buzz_barrier&utm_content=bb_v001`。個別動画には `bb_v001` 形式の固定コードを割り当て、動画との対応表を運営側で保持する。URL、ID、個人情報をコードに使わない。
- `channel_profile` と `common_video` は `youtube_common` に集約する。個別Shortsへ配分しない。コードなし、形式不正、必須値の重複は送信しない。コードは最初のページのメモリだけに30分間保持し、再読み込み・別タブをまたがない。拒否や撤回で破棄する。
- 開始成功時に `game_play_start` を送信する。追加パラメータは `game_id`、`campaign_source`、`video_code` のみ。クリックや開始確認、失敗では送らない。別プレイの再挑戦は別件。
- 管理画面の「データの表示 → カスタム定義」で `video_code`、`campaign_source`、`game_id` をイベントスコープのカスタムディメンションとして登録する。「探索」でイベント名を `game_play_start` に絞り、行を動画コード、値をイベント数にする。[GA4のカスタムディメンション](https://support.google.com/analytics/answer/14240153?hl=ja)がレポートに反映される目安は24〜48時間。登録・収集以前の開始件数は復元できない。
- 現行の正規化済みページビューから動画別の流入数は取れない。動画別の開始率が必要なら、別途、同じ許可値で同意済みの入口イベントを1訪問1件として定義する。開始件数をユニーク人数や開始率と解釈しない。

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
