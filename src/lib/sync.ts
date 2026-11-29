// 端末内の変更をデータベースに送り、データベースの内容を端末に取り込む。
// 1人のユーザーが使う前提で、端末側の未送信の変更を優先する（後勝ち）。

import type { Remote, RemotePurchase } from './remote'
import { db, getMeta, getSettingsRow, type LocalPurchase, updateMeta } from './store'

export async function syncOnce(remote: Remote, userId: string): Promise<void> {
  // 1. 送る：未送信の記録
  const pending = await db.purchases.where('dirty').above(0).toArray()
  if (pending.length > 0) {
    await remote.upsertPurchases(
      userId,
      pending.map(({ id, date, price, createdAt, deletedAt }) => ({
        id,
        date,
        price,
        createdAt,
        deletedAt,
      })),
    )
    // 送っている間にさらに変更された記録は、送信待ちのまま残す
    await db.transaction('rw', db.purchases, async () => {
      for (const sent of pending) {
        const now = await db.purchases.get(sent.id)
        if (now && now.dirty === sent.dirty) await db.purchases.update(sent.id, { dirty: 0 })
      }
    })
  }

  // 2. 送る：未送信の設定
  const settings = await getSettingsRow()
  if (settings && settings.dirty > 0) {
    await remote.upsertSettings(userId, {
      pricePerPack: settings.pricePerPack,
      monthlyGoalPacks: settings.monthlyGoalPacks,
    })
    const now = await getSettingsRow()
    if (now && now.dirty === settings.dirty) await db.settings.put({ ...now, dirty: 0 })
  }

  // 3. 取り込む：記録・設定・共有の状態
  const [rows, remoteSettings, shareId] = await Promise.all([
    remote.fetchPurchases(),
    remote.fetchSettings(),
    remote.fetchShareId(),
  ])
  await mergePurchases(rows)

  const local = await getSettingsRow()
  if (remoteSettings && !(local && local.dirty > 0)) {
    await db.settings.put({ key: 'app', ...remoteSettings, dirty: 0 })
  }

  // 取り込みの間に持ち主が変わっていたら（ログアウトなど）、書き戻さない
  const meta = await getMeta()
  if (meta.ownerId === userId) {
    await updateMeta({ shareId, lastSyncedAt: new Date().toISOString() })
  }
}

async function mergePurchases(rows: RemotePurchase[]): Promise<void> {
  await db.transaction('rw', db.purchases, async () => {
    const local = new Map((await db.purchases.toArray()).map((p) => [p.id, p]))
    const seen = new Set<string>()
    const puts: LocalPurchase[] = []
    for (const r of rows) {
      seen.add(r.id)
      const mine = local.get(r.id)
      if (mine && mine.dirty > 0) continue // 端末側の未送信の変更を優先
      puts.push({ ...r, dirty: 0 })
    }
    await db.purchases.bulkPut(puts)
    // データベースに無く、未送信でもない記録は消す
    const stale = [...local.values()].filter((p) => !seen.has(p.id) && p.dirty === 0).map((p) => p.id)
    await db.purchases.bulkDelete(stale)
  })
}
