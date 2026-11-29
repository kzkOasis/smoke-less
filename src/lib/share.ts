// 家族との共有。共有IDを知っている人は、ログインなしでその人の記録を見られる。

import { updateMeta } from './store'
import { supabase, supabaseRemote } from './supabase'
import type { Purchase, Settings } from './types'

export interface SharedData {
  updatedAt: string
  settings: Settings
  purchases: Purchase[]
}

/** 推測できない22文字のID */
function newShareId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '')
}

/** 共有リンク。IDは # の後ろに置く。 */
export function shareLink(id: string): string {
  return `${location.origin}/#/v/${id}`
}

/** URLの # から共有IDを取り出す。閲覧用リンクでなければ null。 */
export function shareIdFromHash(hash: string): string | null {
  const m = /^#\/v\/([A-Za-z0-9_-]{22})$/.exec(hash)
  return m ? m[1] : null
}

export async function startSharing(userId: string): Promise<string> {
  const id = newShareId()
  await supabaseRemote.createShare(userId, id)
  await updateMeta({ shareId: id })
  return id
}

export async function stopSharing(): Promise<void> {
  await supabaseRemote.deleteShare()
  await updateMeta({ shareId: null })
}

export type FetchResult =
  | { status: 'ok'; data: SharedData }
  | { status: 'not-found' }
  | { status: 'error' }

/** 家族側：共有された記録を読む。 */
export async function fetchShared(id: string): Promise<FetchResult> {
  try {
    const { data, error } = await supabase.rpc('get_shared', { share_id: id })
    if (error) return { status: 'error' }
    if (!data) return { status: 'not-found' }
    const d = data as SharedData
    return {
      status: 'ok',
      data: {
        updatedAt: d.updatedAt,
        settings: d.settings,
        purchases: d.purchases.map((p) => ({ ...p, createdAt: new Date(p.createdAt).toISOString() })),
      },
    }
  } catch {
    return { status: 'error' }
  }
}
