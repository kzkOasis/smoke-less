import { useLiveQuery } from 'dexie-react-hooks'
import { getMeta, getSettings, listPurchases } from './store'
import type { Purchase, Settings } from './types'

/** 記録・設定・共有中かどうかを購読する。読み込み中は undefined。 */
export function useData():
  | { purchases: Purchase[]; settings: Settings; shareId: string | null }
  | undefined {
  return useLiveQuery(async () => {
    const [purchases, settings, meta] = await Promise.all([listPurchases(), getSettings(), getMeta()])
    return { purchases, settings, shareId: meta.shareId }
  }, [])
}
