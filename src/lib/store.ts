// 端末内の保存（IndexedDB）。
// 記録の本体はデータベース（Supabase）にあり、ここはその写しと、まだ送っていない変更の置き場。
// 電波がなくても記録できるように、画面は常にここを読み書きし、同期は sync.ts が受け持つ。

import Dexie, { type EntityTable, type Table } from 'dexie'
import { todayString } from './date'
import { DEFAULT_SETTINGS, type Purchase, type Settings } from './types'

/** 端末内の購入記録。削除は deletedAt で表し、送信後もしばらく残す */
export interface LocalPurchase extends Purchase {
  deletedAt: string | null
  /** 0 なら送信済み。それ以外はまだデータベースに送っていない変更 */
  dirty: number
}

interface SettingsRow extends Settings {
  key: 'app'
  dirty: number
}

interface MetaRow {
  key: 'meta'
  /** この端末のデータが誰のものか（ログインしたユーザーのID） */
  ownerId: string | null
  /** 共有中なら共有ID（オフラインでも「共有中」を表示するため） */
  shareId: string | null
  /** 最後にデータベースと同期できた日時 */
  lastSyncedAt: string | null
  /** ログイン中のメールアドレス（オフラインでも表示するため） */
  ownerEmail?: string | null
}

const db = new Dexie('smoke-less') as Dexie & {
  purchases: EntityTable<LocalPurchase, 'id'>
  settings: Table<SettingsRow | MetaRow, string>
}

db.version(1).stores({
  purchases: 'id, date',
  settings: 'key',
})

// v2: データベース保存に対応。旧版の記録は「持ち主なし」として残し、初回ログイン時に送る。
db.version(2)
  .stores({
    purchases: 'id, date, dirty',
    settings: 'key',
  })
  .upgrade(async (tx) => {
    await tx
      .table('purchases')
      .toCollection()
      .modify((p: LocalPurchase) => {
        p.deletedAt = null
        p.dirty = 0
      })
    await tx.table('settings').delete('share')
    await tx
      .table('settings')
      .where('key')
      .equals('app')
      .modify((s: SettingsRow) => {
        s.dirty = 0
      })
  })

export { db }

type Listener = () => void
const listeners = new Set<Listener>()

/** 記録か設定が変わった時に呼ばれる。同期が購読する。 */
export function onDataChange(listener: Listener): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

const notify = () => listeners.forEach((l) => l())

// 変更の世代番号。送信中にさらに変更されたかを見分けるために、単調に増やす
let lastStamp = 0
export function nextStamp(): number {
  lastStamp = Math.max(lastStamp + 1, Date.now())
  return lastStamp
}

// ---- 設定 ----

export async function getSettings(): Promise<Settings> {
  const row = await db.settings.get('app')
  if (!row || row.key !== 'app') return { ...DEFAULT_SETTINGS }
  return { pricePerPack: row.pricePerPack, monthlyGoalPacks: row.monthlyGoalPacks }
}

export async function getSettingsRow(): Promise<SettingsRow | null> {
  const row = await db.settings.get('app')
  return row && row.key === 'app' ? row : null
}

export async function saveSettings(settings: Settings): Promise<void> {
  await db.settings.put({ key: 'app', ...settings, dirty: nextStamp() })
  notify()
}

// ---- メタ情報 ----

export async function getMeta(): Promise<MetaRow> {
  const row = await db.settings.get('meta')
  if (row && row.key === 'meta') return row
  return { key: 'meta', ownerId: null, shareId: null, lastSyncedAt: null }
}

export async function updateMeta(patch: Partial<Omit<MetaRow, 'key'>>): Promise<void> {
  await db.settings.put({ ...(await getMeta()), ...patch })
}

// ---- 購入記録 ----

const toPurchase = ({ id, date, price, createdAt }: LocalPurchase): Purchase => ({
  id,
  date,
  price,
  createdAt,
})

/** 削除されていない記録 */
export async function listPurchases(): Promise<Purchase[]> {
  const all = await db.purchases.toArray()
  return all.filter((p) => p.deletedAt === null).map(toPurchase)
}

/** 1箱を記録する。日付を省略すると今日。価格は現在の設定値を使う。 */
export async function addPurchase(date: string = todayString()): Promise<Purchase> {
  const { pricePerPack } = await getSettings()
  const purchase: Purchase = {
    id: crypto.randomUUID(),
    date,
    price: pricePerPack,
    createdAt: new Date().toISOString(),
  }
  await db.purchases.add({ ...purchase, deletedAt: null, dirty: nextStamp() })
  notify()
  return purchase
}

export async function deletePurchase(id: string): Promise<void> {
  await db.purchases.update(id, { deletedAt: new Date().toISOString(), dirty: nextStamp() })
  notify()
}

/** まだデータベースに送っていない変更の件数 */
export async function countPending(): Promise<number> {
  const purchases = await db.purchases.where('dirty').above(0).count()
  const settings = await getSettingsRow()
  return purchases + (settings && settings.dirty > 0 ? 1 : 0)
}

/** バックアップの読み込み。今の記録はすべて削除扱いにし、バックアップの記録に置き換える */
export async function replaceAll(settings: Settings, purchases: Purchase[]): Promise<void> {
  await db.transaction('rw', db.purchases, db.settings, async () => {
    const now = new Date().toISOString()
    const incoming = new Set(purchases.map((p) => p.id))
    const current = await db.purchases.toArray()
    for (const p of current) {
      if (!incoming.has(p.id) && p.deletedAt === null) {
        await db.purchases.put({ ...p, deletedAt: now, dirty: nextStamp() })
      }
    }
    await db.purchases.bulkPut(purchases.map((p) => ({ ...p, deletedAt: null, dirty: nextStamp() })))
    await db.settings.put({ key: 'app', ...settings, dirty: nextStamp() })
  })
  notify()
}

// ---- ログインしたユーザーとの結びつけ ----

/**
 * ログインしたユーザー用に端末内のデータを用意する。
 * - 同じユーザー：そのまま使う
 * - 持ち主なし（旧版で記録していたデータ）：このユーザーのものとして、すべて送信待ちにする
 * - 別のユーザー：端末内のデータを消してから使う
 */
export async function claimLocalData(userId: string): Promise<'same' | 'adopted' | 'reset'> {
  const meta = await getMeta()
  if (meta.ownerId === userId) return 'same'
  if (meta.ownerId === null) {
    await db.transaction('rw', db.purchases, db.settings, async () => {
      await db.purchases.toCollection().modify((p) => {
        p.dirty = nextStamp()
      })
      const s = await getSettingsRow()
      if (s) await db.settings.put({ ...s, dirty: nextStamp() })
      await db.settings.put({ ...meta, ownerId: userId })
    })
    notify()
    return 'adopted'
  }
  await clearLocalData()
  await updateMeta({ ownerId: userId })
  return 'reset'
}

/** 端末内のデータをすべて消す（ログアウト時） */
export async function clearLocalData(): Promise<void> {
  await db.transaction('rw', db.purchases, db.settings, async () => {
    await db.purchases.clear()
    await db.settings.clear()
  })
}
