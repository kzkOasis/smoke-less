// ログイン状態と同期の管理。画面からは useAuth / useSyncStatus で読む。

import type { Session } from '@supabase/supabase-js'
import { useSyncExternalStore } from 'react'
import { claimLocalData, clearLocalData, countPending, getMeta, onDataChange, updateMeta } from './store'
import { supabase, supabaseRemote } from './supabase'
import { syncOnce } from './sync'

// ---- 小さな購読ストア ----

function createStore<T>(initial: T) {
  let value = initial
  const subs = new Set<() => void>()
  return {
    get: () => value,
    set(next: T) {
      value = next
      subs.forEach((s) => s())
    },
    subscribe(fn: () => void) {
      subs.add(fn)
      return () => subs.delete(fn)
    },
  }
}

// ---- ログイン状態 ----

export type AuthState =
  | { status: 'loading' }
  | { status: 'signed-out' }
  | {
      status: 'signed-in'
      userId: string
      email: string | null
      /** ログインの確認ができていない（電波がない）が、この端末のデータで使っている */
      offline: boolean
    }

const auth = createStore<AuthState>({ status: 'loading' })

export const useAuth = () => useSyncExternalStore(auth.subscribe, auth.get)

async function applySession(session: Session | null): Promise<void> {
  if (session) {
    const { id, email } = session.user
    await claimLocalData(id)
    await updateMeta({ ownerEmail: email ?? null })
    auth.set({ status: 'signed-in', userId: id, email: email ?? null, offline: false })
    requestSync(0)
    return
  }
  // 電波がなくてログインを確かめられない時は、この端末の持ち主として使い続ける
  const meta = await getMeta()
  if (meta.ownerId && !navigator.onLine) {
    auth.set({
      status: 'signed-in',
      userId: meta.ownerId,
      email: meta.ownerEmail ?? null,
      offline: true,
    })
    return
  }
  auth.set({ status: 'signed-out' })
}

let started = false

/** アプリ起動時に1度だけ呼ぶ */
export function startSession(): void {
  if (started) return
  started = true

  supabase.auth.onAuthStateChange((event, session) => {
    if (event === 'TOKEN_REFRESHED') return
    // コールバック内で supabase を待つと固まることがあるので、処理は後回しにする
    setTimeout(() => void applySession(session), 0)
  })

  window.addEventListener('online', async () => {
    const state = auth.get()
    if (state.status === 'signed-in' && state.offline) {
      const { data } = await supabase.auth.getSession()
      await applySession(data.session)
    } else {
      requestSync(0)
    }
  })
  window.addEventListener('offline', () => void refreshSyncStatus())
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') requestSync(0)
  })
  // 別の端末での変更を取り込むため、開いている間はときどき同期する
  window.setInterval(() => {
    if (document.visibilityState === 'visible') requestSync(0)
  }, 60_000)

  onDataChange(() => {
    void refreshSyncStatus()
    requestSync(800)
  })

  // 端末内のデータをブラウザに消されにくくする
  void navigator.storage?.persist?.()
}

// ---- 認証の操作 ----

export type AuthError =
  | 'invalid-credentials'
  | 'already-registered'
  | 'weak-password'
  | 'email-not-confirmed'
  | 'invalid-email'
  | 'rate-limited'
  | 'network'
  | 'unknown'

function toAuthError(e: unknown): AuthError {
  const err = e as { code?: string; status?: number; message?: string; name?: string } | null
  const code = err?.code ?? ''
  if (code === 'invalid_credentials') return 'invalid-credentials'
  if (code === 'user_already_exists' || code === 'email_exists') return 'already-registered'
  if (code === 'weak_password') return 'weak-password'
  if (code === 'email_not_confirmed') return 'email-not-confirmed'
  if (code === 'email_address_invalid' || code === 'validation_failed') return 'invalid-email'
  if (code.startsWith('over_') || err?.status === 429) return 'rate-limited'
  if (err?.name === 'AuthRetryableFetchError' || !navigator.onLine) return 'network'
  return 'unknown'
}

export async function signIn(email: string, password: string): Promise<AuthError | null> {
  try {
    const { error } = await supabase.auth.signInWithPassword({ email, password })
    return error ? toAuthError(error) : null
  } catch (e) {
    return toAuthError(e)
  }
}

/** 新規登録。'confirm' はメール確認が必要な設定になっている場合 */
export async function signUp(email: string, password: string): Promise<AuthError | 'confirm' | null> {
  try {
    const { data, error } = await supabase.auth.signUp({ email, password })
    if (error) return toAuthError(error)
    // 既に登録済みのアドレスは、確認待ちと同じ形（identities が空）で返ってくる
    if (data.user && data.user.identities?.length === 0) return 'already-registered'
    return data.session ? null : 'confirm'
  } catch (e) {
    return toAuthError(e)
  }
}

/** ログアウトし、この端末のデータを消す（データベースには残る） */
export async function signOut(): Promise<void> {
  await supabase.auth.signOut({ scope: 'local' })
  await clearLocalData()
  syncState.set({ phase: 'idle', pending: 0, lastSyncedAt: null })
  auth.set({ status: 'signed-out' })
}

// ---- 同期 ----

export interface SyncStatus {
  phase: 'idle' | 'syncing' | 'error' | 'offline'
  /** まだデータベースに送っていない変更の件数 */
  pending: number
  lastSyncedAt: string | null
}

const syncState = createStore<SyncStatus>({ phase: 'idle', pending: 0, lastSyncedAt: null })

export const useSyncStatus = () => useSyncExternalStore(syncState.subscribe, syncState.get)

async function refreshSyncStatus(phase?: SyncStatus['phase']): Promise<void> {
  const [pending, meta] = await Promise.all([countPending(), getMeta()])
  const current = syncState.get().phase
  const next: SyncStatus['phase'] =
    phase ?? (!navigator.onLine ? 'offline' : current === 'offline' ? 'idle' : current)
  syncState.set({ phase: next, pending, lastSyncedAt: meta.lastSyncedAt })
}

let timer: number | undefined
let running: Promise<void> | null = null
let again = false

/** 少し待ってから同期する。連続した変更はまとめて送る */
export function requestSync(delayMs = 800): void {
  window.clearTimeout(timer)
  timer = window.setTimeout(() => void runSync(), delayMs)
}

/** すぐに同期し、終わるまで待つ */
export async function syncNow(): Promise<boolean> {
  window.clearTimeout(timer)
  await runSync()
  return syncState.get().phase === 'idle' && syncState.get().pending === 0
}

async function runSync(): Promise<void> {
  if (running) {
    again = true
    return running
  }
  const state = auth.get()
  if (state.status !== 'signed-in' || state.offline) return
  if (!navigator.onLine) {
    await refreshSyncStatus('offline')
    return
  }
  running = (async () => {
    await refreshSyncStatus('syncing')
    try {
      await syncOnce(supabaseRemote, state.userId)
      await refreshSyncStatus('idle')
    } catch (e) {
      console.warn('sync failed', e)
      await refreshSyncStatus(navigator.onLine ? 'error' : 'offline')
    }
  })()
  await running
  running = null
  if (again) {
    again = false
    requestSync(0)
  }
}
