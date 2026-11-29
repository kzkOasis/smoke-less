import { type FormEvent, useState } from 'react'
import { type AuthError, signIn, signUp } from '../lib/session'

const MESSAGES: Record<AuthError | 'confirm', string> = {
  'invalid-credentials': 'メールアドレスかパスワードが違います。',
  'already-registered': 'このメールアドレスは登録済みです。「ログイン」から入ってください。',
  'weak-password': 'パスワードは6文字以上にしてください。',
  'email-not-confirmed': 'メールアドレスの確認が済んでいません。',
  'invalid-email': 'メールアドレスの形が正しくありません。',
  'rate-limited': '試行が多すぎます。少し時間をおいてからお試しください。',
  network: '通信できませんでした。電波の良いところでもう一度お試しください。',
  unknown: 'うまくいきませんでした。もう一度お試しください。',
  confirm: '確認メールを送りました。メールのリンクを開いてから、ログインしてください。',
}

export function Login() {
  const [mode, setMode] = useState<'signin' | 'signup'>('signin')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<string | null>(null)

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (busy) return
    setBusy(true)
    setMessage(null)
    const trimmed = email.trim()
    const result = mode === 'signin' ? await signIn(trimmed, password) : await signUp(trimmed, password)
    // 成功するとログイン状態が変わり、この画面は閉じる
    if (result) setMessage(MESSAGES[result])
    setBusy(false)
  }

  const switchMode = () => {
    setMode(mode === 'signin' ? 'signup' : 'signin')
    setMessage(null)
  }

  return (
    <div className="mx-auto flex h-full max-w-md flex-col justify-center px-6 py-10">
      <div className="mb-8 text-center">
        <img src="/favicon.svg" alt="" className="mx-auto h-14 w-14" />
        <h1 className="mt-3 text-xl font-bold">へらすログ</h1>
        <p className="text-sub mt-1 text-sm">買った煙草を記録して、使った金額を見える化</p>
      </div>

      <form onSubmit={submit} className="bg-card border-line rounded-2xl border p-5" noValidate>
        <h2 className="text-base font-bold">{mode === 'signin' ? 'ログイン' : '新規登録'}</h2>

        <label htmlFor="email" className="text-sub mt-4 block text-xs font-medium">
          メールアドレス
        </label>
        <input
          id="email"
          type="email"
          inputMode="email"
          autoComplete="email"
          required
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          className="border-line bg-paper mt-1 w-full rounded-xl border px-3 py-3 text-base"
        />

        <label htmlFor="password" className="text-sub mt-4 block text-xs font-medium">
          パスワード{mode === 'signup' && '（6文字以上）'}
        </label>
        <input
          id="password"
          type="password"
          autoComplete={mode === 'signin' ? 'current-password' : 'new-password'}
          required
          minLength={6}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          className="border-line bg-paper mt-1 w-full rounded-xl border px-3 py-3 text-base"
        />

        <p className="text-sub mt-3 min-h-5 text-sm" role="alert" aria-live="polite">
          {message}
        </p>

        <button
          type="submit"
          disabled={busy || email.trim() === '' || password.length < (mode === 'signup' ? 6 : 1)}
          className="bg-accent mt-2 w-full rounded-xl py-3.5 text-base font-semibold text-white disabled:opacity-40"
        >
          {busy ? '確認中…' : mode === 'signin' ? 'ログイン' : '登録してはじめる'}
        </button>
      </form>

      <button
        type="button"
        onClick={switchMode}
        className="text-accent mx-auto mt-5 px-3 py-2 text-sm font-medium underline underline-offset-2"
      >
        {mode === 'signin' ? 'はじめての方は新規登録' : '登録済みの方はログイン'}
      </button>
      {mode === 'signin' && (
        <p className="text-sub mt-2 text-center text-xs leading-relaxed">
          パスワードを忘れた場合は、アプリを用意した人に連絡してください。
        </p>
      )}
    </div>
  )
}
