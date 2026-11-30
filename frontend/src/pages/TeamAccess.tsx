import { useEffect, useState } from 'react'
import { apiFetch } from '../lib/api'
import { labels, type Locale, type WorkspaceRole } from '../lib/locale'

interface Account {
  id: string
  email: string | null
  role: WorkspaceRole
}

export default function TeamAccess({ locale }: { locale: Locale }) {
  const t = labels[locale]
  const [accounts, setAccounts] = useState<Account[]>([])
  const [page, setPage] = useState(1)
  const [hasMore, setHasMore] = useState(false)
  const [pending, setPending] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  useEffect(() => {
    const controller = new AbortController()
    setLoading(true)
    setError('')
    apiFetch(`/team/users?page=${page}`, { signal: controller.signal })
      .then((data) => {
        if (controller.signal.aborted) return
        setAccounts(data.users)
        setHasMore(data.has_more)
      })
      .catch((err: Error) => { if (!controller.signal.aborted) setError(err.message) })
      .finally(() => { if (!controller.signal.aborted) setLoading(false) })
    return () => controller.abort()
  }, [page])

  async function assign(account: Account, role: 'analyst' | 'viewer') {
    setPending(account.id)
    setError('')
    setNotice('')
    try {
      const updated = await apiFetch(`/team/users/${account.id}`, {
        method: 'PATCH', body: JSON.stringify({ role }),
      }) as Account
      setAccounts((current) => current.map((item) => item.id === updated.id ? updated : item))
      setNotice(`${updated.email ?? updated.id} · ${t[updated.role]}`)
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setPending(null)
    }
  }

  return <div className="nexus-tool">
    <p className="nexus-muted">Analysts can import data and manage their workflows. Viewers can open their own datasets and use read-only tools.</p>
    {loading && <p role="status">{t.load}</p>}
    {error && <p className="nexus-warning" role="alert">{error}</p>}
    {notice && <p className="nexus-muted" role="status">{notice}</p>}
    {!loading && <div className="nexus-team-list">
      {accounts.map((account) => <div className="nexus-team-row" key={account.id}>
        <span>{account.email ?? account.id}</span>
        {account.role === 'admin' ? <span>{t.admin}</span> :
          <select aria-label={`${t.role} · ${account.email ?? account.id}`}
            value={account.role} disabled={pending !== null}
            onChange={(event) => void assign(account, event.target.value as 'analyst' | 'viewer')}>
            <option value="analyst">{t.analyst}</option>
            <option value="viewer">{t.viewer}</option>
          </select>}
      </div>)}
      {accounts.length === 0 && !error && <p className="nexus-muted">No accounts on this page.</p>}
      {(page > 1 || hasMore) && <div className="flex gap-2">
        <button className="nexus-utility" disabled={page === 1 || pending !== null} onClick={() => setPage(page - 1)}>Previous</button>
        <button className="nexus-utility" disabled={!hasMore || pending !== null} onClick={() => setPage(page + 1)}>Next</button>
      </div>}
    </div>}
  </div>
}
