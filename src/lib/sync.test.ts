import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it } from 'vitest'
import type { Remote, RemotePurchase } from './remote'
import {
  addPurchase,
  claimLocalData,
  clearLocalData,
  countPending,
  db,
  deletePurchase,
  getMeta,
  getSettings,
  listPurchases,
  saveSettings,
  updateMeta,
} from './store'
import { syncOnce } from './sync'
import type { Settings } from './types'

const USER = 'user-a'

/** データベースの代わり。1ユーザー分だけ持つ */
function memoryRemote() {
  const state = {
    purchases: new Map<string, RemotePurchase>(),
    settings: null as Settings | null,
    shareId: null as string | null,
    fail: false,
  }
  const guard = () => {
    if (state.fail) throw new Error('offline')
  }
  const remote: Remote = {
    async upsertPurchases(_u, rows) {
      guard()
      for (const r of rows) state.purchases.set(r.id, { ...r })
    },
    async fetchPurchases() {
      guard()
      return [...state.purchases.values()].map((r) => ({ ...r }))
    },
    async upsertSettings(_u, s) {
      guard()
      state.settings = { ...s }
    },
    async fetchSettings() {
      guard()
      return state.settings
    },
    async fetchShareId() {
      guard()
      return state.shareId
    },
    async createShare(_u, id) {
      guard()
      state.shareId = id
    },
    async deleteShare() {
      guard()
      state.shareId = null
    },
  }
  return { remote, state }
}

beforeEach(async () => {
  await clearLocalData()
})

describe('同期', () => {
  it('端末で記録した分がデータベースに送られ、送信待ちが0になる', async () => {
    const { remote, state } = memoryRemote()
    await claimLocalData(USER)
    await addPurchase('2026-11-28')
    await addPurchase('2026-11-29')
    await saveSettings({ pricePerPack: 650, monthlyGoalPacks: 20 })
    expect(await countPending()).toBe(3)

    await syncOnce(remote, USER)
    expect(state.purchases.size).toBe(2)
    expect(state.settings).toEqual({ pricePerPack: 650, monthlyGoalPacks: 20 })
    expect(await countPending()).toBe(0)
    expect((await getMeta()).lastSyncedAt).not.toBeNull()
  })

  it('オフライン中の記録は残り、つながった時に送られる', async () => {
    const { remote, state } = memoryRemote()
    await claimLocalData(USER)
    state.fail = true
    await addPurchase('2026-11-29')
    await expect(syncOnce(remote, USER)).rejects.toThrow()
    expect(await countPending()).toBe(1)
    expect(await listPurchases()).toHaveLength(1)

    state.fail = false
    await syncOnce(remote, USER)
    expect(state.purchases.size).toBe(1)
    expect(await countPending()).toBe(0)
  })

  it('削除はデータベースにも削除として伝わり、画面からは消える', async () => {
    const { remote, state } = memoryRemote()
    await claimLocalData(USER)
    const p = await addPurchase('2026-11-29')
    await syncOnce(remote, USER)
    await deletePurchase(p.id)
    expect(await listPurchases()).toHaveLength(0)
    await syncOnce(remote, USER)
    expect(state.purchases.get(p.id)?.deletedAt).not.toBeNull()
    expect(await listPurchases()).toHaveLength(0)
  })

  it('端末のデータが消えても、ログインし直せばデータベースから戻る', async () => {
    const { remote } = memoryRemote()
    await claimLocalData(USER)
    await addPurchase('2026-11-28')
    await addPurchase('2026-11-29')
    await saveSettings({ pricePerPack: 650, monthlyGoalPacks: null })
    await syncOnce(remote, USER)

    await clearLocalData() // ブラウザのデータが消えた状態
    expect(await listPurchases()).toHaveLength(0)

    await claimLocalData(USER)
    await syncOnce(remote, USER)
    expect(await listPurchases()).toHaveLength(2)
    expect((await getSettings()).pricePerPack).toBe(650)
  })

  it('別の端末で記録した分も取り込まれる', async () => {
    const { remote, state } = memoryRemote()
    await claimLocalData(USER)
    state.purchases.set('other', {
      id: 'other',
      date: '2026-11-27',
      price: 600,
      createdAt: '2026-11-27T01:00:00.000Z',
      deletedAt: null,
    })
    await syncOnce(remote, USER)
    expect((await listPurchases()).map((p) => p.id)).toContain('other')
  })

  it('未送信の変更は、データベースの古い内容で上書きされない', async () => {
    const { remote, state } = memoryRemote()
    await claimLocalData(USER)
    const p = await addPurchase('2026-11-29')
    await syncOnce(remote, USER)
    state.fail = true
    await deletePurchase(p.id)
    await saveSettings({ pricePerPack: 700, monthlyGoalPacks: null })
    await expect(syncOnce(remote, USER)).rejects.toThrow()
    state.fail = false
    // 送信前に取り込みが起きても、端末側の変更が勝つ
    await syncOnce(remote, USER)
    expect(state.purchases.get(p.id)?.deletedAt).not.toBeNull()
    expect(state.settings?.pricePerPack).toBe(700)
    expect(await listPurchases()).toHaveLength(0)
  })

  it('共有中かどうかを取り込む', async () => {
    const { remote, state } = memoryRemote()
    await claimLocalData(USER)
    state.shareId = 'AbCdEfGhIjKlMnOpQrSt_-'
    await syncOnce(remote, USER)
    expect((await getMeta()).shareId).toBe('AbCdEfGhIjKlMnOpQrSt_-')
  })
})

describe('ログインしたユーザーとの結びつけ', () => {
  it('旧版で記録していたデータは、初回ログイン時にそのユーザーのものとして送られる', async () => {
    const { remote, state } = memoryRemote()
    // 旧版のデータ：持ち主なし・送信済み扱い
    await db.purchases.add({
      id: 'legacy',
      date: '2026-11-20',
      price: 600,
      createdAt: '2026-11-20T01:00:00.000Z',
      deletedAt: null,
      dirty: 0,
    })
    expect(await claimLocalData(USER)).toBe('adopted')
    await syncOnce(remote, USER)
    expect(state.purchases.has('legacy')).toBe(true)
  })

  it('別のユーザーでログインすると、前の人のデータは端末から消える', async () => {
    await claimLocalData(USER)
    await addPurchase('2026-11-29')
    expect(await claimLocalData('user-b')).toBe('reset')
    expect(await listPurchases()).toHaveLength(0)
    expect((await getMeta()).ownerId).toBe('user-b')
  })

  it('同じユーザーなら端末のデータはそのまま', async () => {
    await claimLocalData(USER)
    await addPurchase('2026-11-29')
    expect(await claimLocalData(USER)).toBe('same')
    expect(await listPurchases()).toHaveLength(1)
  })

  it('同期中に持ち主が変わったら、同期日時を書き戻さない', async () => {
    const { remote } = memoryRemote()
    await claimLocalData(USER)
    await updateMeta({ ownerId: 'someone-else' })
    await syncOnce(remote, USER)
    expect((await getMeta()).lastSyncedAt).toBeNull()
  })
})
