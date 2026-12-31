# Cake! Cake! Cake! ランキング用サーバー(Cloudflare Workers + Durable Objects)

全ステージをクリアした人が、名前(8文字まで)とスコアを登録できます。
Cloudflare のアカウントと Node.js が必要です。

## 公開手順

PowerShell をこの `server` フォルダで開いて実行します。

```powershell
npx wrangler login
```

```powershell
npx wrangler deploy
```

(任意)接続元の記録を匿名化するための塩を入れます。好きな長い文字列です。

```powershell
npx wrangler secret put SALT
```

表示される URL が `CakeCakeCake.html` の `RANK_API` と違う場合は、`RANK_API` を書き換えてください。
作ったものは https://dash.cloudflare.com/ の「Workers & Pages」で確認できます。

`ALLOWED_ORIGINS`(`wrangler.toml`)は、ゲームを公開する URL に合わせてください。違うと登録できません。

記録の保存先は、Worker の中の Durable Object(SQLite)です。D1 のデータベースは使いません。

## 記録を消す

https://dash.cloudflare.com/ の「Durable Objects」で `cake-cake-cake-rank_Ranking` を選び、「Data Studio」を開いて、オブジェクト名に `global` を指定します。
Query タブで次を実行します。

```sql
DELETE FROM scores WHERE name = 'けしたい名前';
```

## 注意

- 点数はサーバーで誤差から計算しますが、ブラウザから送る値は完全には守れません(簡易な対策です)。
- 不適切な名前を弾く機能はありません。
- 面の数(`STAGES`)や点数の式(`PTS`)をゲーム側で変えたら、`worker.js` も同じにして公開し直してください。
