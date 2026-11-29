# へらすログ

買った煙草の箱数をボタン一つで記録し、使った金額を見える化する減煙サポートアプリです。
仕様は [SPEC.md](./SPEC.md) にあります。

- ホーム画面に追加できるPWA（オフラインでも動作）
- メールアドレスとパスワードでログインし、記録はSupabaseのデータベースに保存します
- 電波がない時は端末内（IndexedDB）に一時保存し、つながったら送ります
- 設定画面からバックアップの書き出しと読み込みができます

## 開発

```bash
npm install
npm run dev      # 開発サーバー
npm test         # 集計・同期・バックアップ・データベースのアクセス制御のテスト
npm run build    # 本番ビルド（dist/）
npm run preview  # ビルド結果の確認
```

## 構成

| 場所 | 内容 |
| --- | --- |
| `src/lib/aggregate.ts` | 集計ロジック（純粋関数） |
| `src/lib/store.ts` | データの読み書き。保存先を変える時はここだけ差し替える |
| `src/lib/backup.ts` | バックアップの形式と検証 |
| `src/lib/sync.ts` | 端末内とデータベースの同期 |
| `src/lib/session.ts` | ログイン状態と同期の管理 |
| `src/lib/supabase.ts` | Supabase への読み書き |
| `src/lib/share.ts` | 家族との共有リンク |
| `supabase/migrations/` | データベースのテーブルとアクセス制御 |
| `src/screens/` | ホーム、履歴、グラフ、設定の4画面 |

## 公開

Vercelにこのリポジトリを取り込めばデプロイできます（Viteを自動認識）。
環境変数 `VITE_SUPABASE_URL` と `VITE_SUPABASE_PUBLISHABLE_KEY` が必要です（`.env.example` を参照）。
