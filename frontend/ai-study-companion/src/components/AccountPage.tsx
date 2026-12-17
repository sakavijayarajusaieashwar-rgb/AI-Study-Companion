import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { axiosClient } from '../api/axiosClient'
import { getErrorMessage } from '../api/getErrorMessage'
import type { AppearanceTheme, AuthUser } from '../context/AuthContext'

type AccountTab = 'profile' | 'security' | 'appearance' | 'preferences' | 'privacy'
type AccountStats = { documents: number; quizzes: number; plans: number }

const tabs: Array<{ id: AccountTab; label: string }> = [
  { id: 'profile', label: 'Profile' },
  { id: 'security', label: 'Security' },
  { id: 'appearance', label: 'Appearance' },
  { id: 'preferences', label: 'Study preferences' },
  { id: 'privacy', label: 'Data & privacy' },
]

export function AccountPage({
  user,
  onUserUpdate,
  onLogout,
}: {
  user: AuthUser
  onUserUpdate: (user: AuthUser) => void
  onLogout: () => void
}) {
  const [activeTab, setActiveTab] = useState<AccountTab>('profile')
  const [name, setName] = useState(user.name)
  const [theme, setTheme] = useState<AppearanceTheme>(user.appearanceTheme)
  const [quizCount, setQuizCount] = useState<5 | 10 | 15>(
    user.studyPreferences.defaultQuizQuestionCount,
  )
  const [revisionDays, setRevisionDays] = useState(user.studyPreferences.defaultRevisionDays)
  const [revisionMinutes, setRevisionMinutes] = useState(user.studyPreferences.defaultRevisionMinutes)
  const [passwords, setPasswords] = useState({
    currentPassword: '',
    newPassword: '',
    confirmPassword: '',
  })
  const [showPasswords, setShowPasswords] = useState(false)
  const [stats, setStats] = useState<AccountStats | null>(null)
  const [statsLoading, setStatsLoading] = useState(false)
  const [statsError, setStatsError] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [success, setSuccess] = useState('')
  const [deleteOpen, setDeleteOpen] = useState(false)
  const [confirmation, setConfirmation] = useState('')
  const deleteDialogRef = useRef<HTMLDialogElement>(null)

  useEffect(() => {
    const dialog = deleteDialogRef.current
    if (!dialog) return
    if (deleteOpen && !dialog.open) dialog.showModal()
    if (!deleteOpen && dialog.open) dialog.close()
  }, [deleteOpen])

  const loadStats = useCallback(async () => {
    setStatsError('')
    setStatsLoading(true)
    try {
      const { data } = await axiosClient.get<{ stats: AccountStats }>('/auth/stats')
      setStats(data.stats)
    } catch (requestError) {
      setStatsError(getErrorMessage(requestError))
    } finally {
      setStatsLoading(false)
    }
  }, [])

  const showError = (requestError: unknown) => {
    setSuccess('')
    setError(getErrorMessage(requestError))
  }

  const saveProfile = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setBusy(true)
    setError('')
    setSuccess('')
    try {
      const { data } = await axiosClient.patch<{ user: AuthUser }>('/auth/profile', {
        name: name.trim(),
      })
      onUserUpdate(data.user)
      setSuccess('Your profile was updated.')
    } catch (requestError) {
      showError(requestError)
    } finally {
      setBusy(false)
    }
  }

  const savePreferences = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setBusy(true)
    setError('')
    setSuccess('')
    try {
      const { data } = await axiosClient.patch<{ user: AuthUser }>('/auth/preferences', {
        appearanceTheme: theme,
        studyPreferences: {
          defaultQuizQuestionCount: quizCount,
          defaultRevisionDays: revisionDays,
          defaultRevisionMinutes: revisionMinutes,
        },
      })
      onUserUpdate(data.user)
      localStorage.setItem('study-theme', theme)
      setSuccess('Your preferences were saved.')
    } catch (requestError) {
      showError(requestError)
    } finally {
      setBusy(false)
    }
  }

  const changePassword = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setError('')
    setSuccess('')
    if (passwords.newPassword !== passwords.confirmPassword) {
      setError('The new passwords do not match.')
      return
    }
    if (passwords.newPassword === passwords.currentPassword) {
      setError('Choose a new password different from your current password.')
      return
    }
    if (new TextEncoder().encode(passwords.newPassword).length > 72) {
      setError('The new password must be no more than 72 bytes.')
      return
    }

    setBusy(true)
    try {
      await axiosClient.patch('/auth/password', passwords)
      setPasswords({ currentPassword: '', newPassword: '', confirmPassword: '' })
      setSuccess('Your password was changed.')
    } catch (requestError) {
      showError(requestError)
    } finally {
      setBusy(false)
    }
  }

  const exportData = async () => {
    setBusy(true)
    setError('')
    setSuccess('')
    try {
      const { data } = await axiosClient.get<Blob>('/auth/export', { responseType: 'blob' })
      const url = URL.createObjectURL(data)
      const link = document.createElement('a')
      link.href = url
      link.download = 'study-companion-export.json'
      document.body.append(link)
      link.click()
      link.remove()
      URL.revokeObjectURL(url)
      setSuccess('Your data export has been downloaded.')
    } catch (requestError) {
      showError(requestError)
    } finally {
      setBusy(false)
    }
  }

  const deleteAccount = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setBusy(true)
    setError('')
    try {
      await axiosClient.delete('/auth/account', { data: { confirmation } })
      setDeleteOpen(false)
      onLogout()
    } catch (requestError) {
      showError(requestError)
      setBusy(false)
    }
  }

  const initials = user.name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase())
    .join('')
  const memberSince = new Intl.DateTimeFormat(undefined, {
    month: 'long',
    year: 'numeric',
  }).format(new Date(user.createdAt))

  return (
    <>
      <section className="page-intro">
        <div>
          <p className="eyebrow">YOUR ACCOUNT</p>
          <h1>Account settings</h1>
          <p className="page-description">Manage your profile, study preferences, and privacy.</p>
        </div>
      </section>
      <div className="account-layout">
        <nav className="account-tabs" aria-label="Account settings">
          {tabs.map((tab) => (
            <button
              aria-current={activeTab === tab.id ? 'page' : undefined}
              className={activeTab === tab.id ? 'is-active' : ''}
              key={tab.id}
              onClick={() => {
                setError('')
                setSuccess('')
                setActiveTab(tab.id)
                if (tab.id === 'privacy' && stats === null && !statsLoading && !statsError) {
                  void loadStats()
                }
              }}
              type="button"
            >
              {tab.label}
            </button>
          ))}
        </nav>

        <section className="panel account-panel" aria-labelledby="account-section-title">
          <header className="account-panel-heading">
            <h2 id="account-section-title">{tabs.find((tab) => tab.id === activeTab)?.label}</h2>
            <p>Changes are private to your account.</p>
          </header>
          {error && <p className="account-message is-error" role="alert">{error}</p>}
          {success && <p className="account-message is-success" role="status">{success}</p>}

          {activeTab === 'profile' && (
            <form className="account-form" onSubmit={(event) => void saveProfile(event)}>
              <div className="account-profile-summary">
                <span className="avatar account-avatar" aria-hidden="true">{initials || 'S'}</span>
                <div><strong>{user.name}</strong><span>Member since {memberSince}</span></div>
              </div>
              <label>
                Display name
                <input
                  autoComplete="name"
                  maxLength={100}
                  onChange={(event) => setName(event.target.value)}
                  required
                  value={name}
                />
              </label>
              <label>
                Email address
                <input readOnly value={user.email} />
                <small className="field-hint">Email address cannot be changed here.</small>
              </label>
              <button className="button button-primary" disabled={busy || !name.trim()} type="submit">
                {busy ? 'Saving…' : 'Save profile'}
              </button>
            </form>
          )}

          {activeTab === 'security' && (
            <form className="account-form" onSubmit={(event) => void changePassword(event)}>
              <p className="account-help">Use at least 8 characters. You will need your current password to make this change.</p>
              {(['currentPassword', 'newPassword', 'confirmPassword'] as const).map((field) => (
                <label key={field}>
                  {field === 'currentPassword' ? 'Current password' : field === 'newPassword' ? 'New password' : 'Confirm new password'}
                  <input
                    autoComplete={field === 'currentPassword' ? 'current-password' : 'new-password'}
                    maxLength={72}
                    minLength={8}
                    onChange={(event) => setPasswords((current) => ({ ...current, [field]: event.target.value }))}
                    required
                    type={showPasswords ? 'text' : 'password'}
                    value={passwords[field]}
                  />
                </label>
              ))}
              <label className="account-checkbox">
                <input checked={showPasswords} onChange={(event) => setShowPasswords(event.target.checked)} type="checkbox" />
                Show passwords
              </label>
              <button className="button button-primary" disabled={busy} type="submit">
                {busy ? 'Updating…' : 'Change password'}
              </button>
            </form>
          )}

          {activeTab === 'appearance' && (
            <form className="account-form" onSubmit={(event) => void savePreferences(event)}>
              <p className="account-help">Choose how Study Companion looks on this device.</p>
              <fieldset className="account-theme-options">
                <legend>Color theme</legend>
                {(['light', 'dark', 'system'] as const).map((option) => (
                  <label className="account-choice" key={option}>
                    <input
                      checked={theme === option}
                      name="appearanceTheme"
                      onChange={() => setTheme(option)}
                      type="radio"
                      value={option}
                    />
                    <span>{option[0].toUpperCase()}{option.slice(1)}</span>
                  </label>
                ))}
              </fieldset>
              <button className="button button-primary" disabled={busy} type="submit">
                {busy ? 'Saving…' : 'Save appearance'}
              </button>
            </form>
          )}

          {activeTab === 'preferences' && (
            <form className="account-form" onSubmit={(event) => void savePreferences(event)}>
              <label>
                Default quiz question count
                <select
                  onChange={(event) => setQuizCount(Number(event.target.value) as 5 | 10 | 15)}
                  value={quizCount}
                >
                  <option value={5}>5 questions</option>
                  <option value={10}>10 questions</option>
                  <option value={15}>15 questions</option>
                </select>
              </label>
              <label>
                Default revision plan length
                <span className="input-with-suffix">
                  <input
                    max={30}
                    min={1}
                    onChange={(event) => setRevisionDays(Number(event.target.value))}
                    required
                    type="number"
                    value={revisionDays}
                  />
                  <span>days</span>
                </span>
              </label>
              <label>
                Default study time per day
                <span className="input-with-suffix">
                  <input
                    max={180}
                    min={15}
                    onChange={(event) => setRevisionMinutes(Number(event.target.value))}
                    required
                    type="number"
                    value={revisionMinutes}
                  />
                  <span>minutes</span>
                </span>
              </label>
              <button className="button button-primary" disabled={busy} type="submit">
                {busy ? 'Saving…' : 'Save study preferences'}
              </button>
            </form>
          )}

          {activeTab === 'privacy' && (
            <div className="account-privacy">
              <div className="account-stat-grid" aria-live="polite">
                {statsLoading ? (
                  <p className="account-help">Loading your account data…</p>
                ) : statsError ? (
                  <div className="account-stat-error" role="alert">
                    <span>{statsError}</span>
                    <button className="button button-secondary" onClick={() => void loadStats()} type="button">Retry</button>
                  </div>
                ) : stats && (
                  <>
                    <div><strong>{stats.documents}</strong><span>Documents</span></div>
                    <div><strong>{stats.quizzes}</strong><span>Quizzes taken</span></div>
                    <div><strong>{stats.plans}</strong><span>Revision plans</span></div>
                  </>
                )}
              </div>
              <p className="account-privacy-note">
                When you use AI study tools, the selected text from your notes is sent to Google Gemini to generate a response.
              </p>
              <button className="button button-secondary" disabled={busy} onClick={() => void exportData()} type="button">
                {busy ? 'Preparing export…' : 'Export my data'}
              </button>
              <section className="account-danger-zone">
                <h3>Danger zone</h3>
                <p>Delete your account and permanently remove your documents, quizzes, weak topics, and revision plans.</p>
                <button className="button button-danger" onClick={() => setDeleteOpen(true)} type="button">
                  Delete account
                </button>
              </section>
            </div>
          )}
        </section>
      </div>

      <dialog
        aria-labelledby="delete-account-title"
        className="account-delete-dialog"
        onCancel={() => setDeleteOpen(false)}
        onClose={() => {
          setDeleteOpen(false)
          setConfirmation('')
        }}
        ref={deleteDialogRef}
      >
        <form className="account-form" onSubmit={(event) => void deleteAccount(event)}>
          <h2 id="delete-account-title">Delete your account?</h2>
          <p>This permanently deletes your account and all associated study data. This cannot be undone.</p>
          <label>
            Type <strong>{user.email}</strong> to confirm
            <input
              autoComplete="off"
              onChange={(event) => setConfirmation(event.target.value)}
              required
              value={confirmation}
            />
          </label>
          {error && <p className="account-message is-error" role="alert">{error}</p>}
          <div className="account-dialog-actions">
            <button className="button button-secondary" disabled={busy} onClick={() => setDeleteOpen(false)} type="button">
              Cancel
            </button>
            <button
              className="button button-danger"
              disabled={busy || confirmation.trim().toLowerCase() !== user.email.toLowerCase()}
              type="submit"
            >
              {busy ? 'Deleting…' : 'Permanently delete'}
            </button>
          </div>
        </form>
      </dialog>

      <div className="account-signout">
        <button className="button button-ghost" onClick={onLogout} type="button">Sign out</button>
      </div>
    </>
  )
}
