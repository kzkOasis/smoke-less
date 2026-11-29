import { useState } from 'react'
import { countPending } from '../lib/store'
import { signOut, syncNow, useSyncStatus } from '../lib/session'
import { Card, ConfirmDialog } from './ui'

const formatTime = (iso: string) => {
  const d = new Date(iso)
  const mm = String(d.getMinutes()).padStart(2, '0')
  return `${d.getMonth() + 1}月${d.getDate()}日 ${d.getHours()}:${mm}`
}

export function AccountCard({ email, offline }: { email: string | null; offline: boolean }) {
  const sync = useSyncStatus()
  const [confirm, setConfirm] = useState<{ pending: number } | null>(null)
  const [busy, setBusy] = useState(false)

  const statusText = offline
    ? '電波がないため、この端末に一時保存しています'
    : sync.phase === 'syncing'
      ? '保存中…'
      : sync.phase === 'offline'
        ? `電波がないため、この端末に一時保存しています（${sync.pending}件）`
        : sync.phase === 'error'
          ? `保存できませんでした（未保存 ${sync.pending}件）。自動でやり直します`
          : sync.pending > 0
            ? `未保存 ${sync.pending}件`
            : sync.lastSyncedAt
              ? `保存済み（${formatTime(sync.lastSyncedAt)}）`
              : '保存済み'

  const askSignOut = async () => {
    setBusy(true)
    // 先に送れる分を送ってから、残りの件数を確かめる
    await syncNow()
    setConfirm({ pending: await countPending() })
    setBusy(false)
  }

  return (
    <Card>
      <h2 className="text-sm font-medium">アカウント</h2>
      <p className="mt-2 text-sm break-all">{email ?? 'ログイン中'}</p>
      <p
        className={`mt-1 text-xs ${sync.phase === 'error' ? 'text-ink font-medium' : 'text-sub'}`}
        aria-live="polite"
      >
        {statusText}
      </p>
      <p className="text-sub mt-2 text-xs leading-relaxed">
        記録はアカウントに保存されます。機種変更しても、同じメールアドレスでログインすれば元通りです。
      </p>
      <button
        type="button"
        disabled={busy}
        onClick={() => void askSignOut()}
        className="border-line mt-3 w-full rounded-xl border py-3 text-sm font-medium disabled:opacity-50"
      >
        {busy ? '確認中…' : 'ログアウト'}
      </button>

      {confirm && (
        <ConfirmDialog
          title="ログアウトしますか"
          message={
            confirm.pending > 0
              ? `まだ保存できていない記録が${confirm.pending}件あります。いまログアウトすると、その分は消えます。電波の良いところで保存されてからのログアウトをおすすめします。`
              : '記録はアカウントに保存されています。この端末からは消えますが、ログインし直せば元通りです。'
          }
          confirmLabel="ログアウト"
          onConfirm={() => {
            setConfirm(null)
            void signOut()
          }}
          onCancel={() => setConfirm(null)}
        />
      )}
    </Card>
  )
}
