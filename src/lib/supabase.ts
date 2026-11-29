import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { normalizeTime, type Remote, type RemotePurchase } from './remote'
import type { Settings } from './types'

const url = import.meta.env.VITE_SUPABASE_URL
const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY

export const supabase: SupabaseClient = createClient(url, key, {
  auth: {
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: false,
    storageKey: 'herasu-log-auth',
  },
})

const PAGE = 1000
const CHUNK = 500

const check = <T>({ data, error }: { data: T; error: unknown }): T => {
  if (error) throw error
  return data
}

export const supabaseRemote: Remote = {
  async upsertPurchases(userId, rows) {
    for (let i = 0; i < rows.length; i += CHUNK) {
      check(
        await supabase.from('purchases').upsert(
          rows.slice(i, i + CHUNK).map((p) => ({
            id: p.id,
            user_id: userId,
            date: p.date,
            price: p.price,
            created_at: p.createdAt,
            deleted_at: p.deletedAt,
          })),
        ),
      )
    }
  },

  async fetchPurchases() {
    const out: RemotePurchase[] = []
    // 1回の取得は最大1000件なので、ページを分けてすべて読む
    for (let from = 0; ; from += PAGE) {
      const rows = check(
        await supabase
          .from('purchases')
          .select('id, date, price, created_at, deleted_at')
          .order('id')
          .range(from, from + PAGE - 1),
      ) as { id: string; date: string; price: number; created_at: string; deleted_at: string | null }[]
      for (const r of rows) {
        out.push({
          id: r.id,
          date: r.date,
          price: r.price,
          createdAt: normalizeTime(r.created_at),
          deletedAt: r.deleted_at ? normalizeTime(r.deleted_at) : null,
        })
      }
      if (rows.length < PAGE) return out
    }
  },

  async upsertSettings(userId, s: Settings) {
    check(
      await supabase.from('settings').upsert({
        user_id: userId,
        price_per_pack: s.pricePerPack,
        monthly_goal_packs: s.monthlyGoalPacks,
      }),
    )
  },

  async fetchSettings() {
    const row = check(
      await supabase.from('settings').select('price_per_pack, monthly_goal_packs').maybeSingle(),
    ) as { price_per_pack: number; monthly_goal_packs: number | null } | null
    return row ? { pricePerPack: row.price_per_pack, monthlyGoalPacks: row.monthly_goal_packs } : null
  },

  async fetchShareId() {
    const row = check(await supabase.from('shares').select('id').maybeSingle()) as { id: string } | null
    return row?.id ?? null
  },

  async createShare(userId, id) {
    check(await supabase.from('shares').insert({ id, user_id: userId }))
  },

  async deleteShare() {
    // 本人の行しか見えない（行レベルセキュリティ）ので、条件なしで本人の共有だけが消える
    check(await supabase.from('shares').delete().not('id', 'is', null))
  },
}
