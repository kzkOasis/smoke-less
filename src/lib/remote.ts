// データベース（Supabase）とのやりとり。同期処理はこのインターフェースだけを使う。

import type { Settings } from './types'

export interface RemotePurchase {
  id: string
  date: string
  price: number
  createdAt: string
  deletedAt: string | null
}

export interface Remote {
  upsertPurchases(userId: string, rows: RemotePurchase[]): Promise<void>
  fetchPurchases(): Promise<RemotePurchase[]>
  upsertSettings(userId: string, settings: Settings): Promise<void>
  fetchSettings(): Promise<Settings | null>
  fetchShareId(): Promise<string | null>
  createShare(userId: string, id: string): Promise<void>
  deleteShare(): Promise<void>
}

/** 時刻の書式をそろえる（データベースは +00:00、端末は Z で返すため） */
export const normalizeTime = (t: string) => new Date(t).toISOString()
