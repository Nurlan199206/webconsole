import ProjectPicker from './ProjectPicker'
import { useEffect, useState } from 'react'
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom'
import { ProjectContext, useK8s, useMe } from '../hooks'
import type { K8sObject } from '../k8s'
import { byKey, navigation } from '../resourceDefs'
import { Logo, Menu } from './common'
import NavIcon from './NavIcon'
import ThemeToggle from './ThemeToggle'
import ButtonColor from './ButtonColor'

const STORAGE = 'webconsole.project'

function readStored(): string {
  try { return localStorage.getItem(STORAGE) ?? '' } catch { return '' }
}

// Collapsed sections are stored, so that sections added later start expanded.
const FAV_STORAGE = 'webconsole.favoriteProjects'
function readFavorites(): string[] {
  try {
    const value = JSON.parse(localStorage.getItem(FAV_STORAGE) ?? '[]')
    return Array.isArray(value) ? value.filter((v) => typeof v === 'string') : []
  } catch { return [] }
}

const NAV_STORAGE = 'webconsole.nav.collapsed'

function readCollapsed(): string[] {
  try {
    const value = JSON.parse(localStorage.getItem(NAV_STORAGE) ?? '[]')
    return Array.isArray(value) ? value : []
  } catch { return [] }
}

export default function Layout() {
  const { me, signOut } = useMe()
  const navigate = useNavigate()
  const location = useLocation()
  const [ns, setNsState] = useState(readStored)
  const [favorites, setFavorites] = useState(readFavorites)
  const [navOpen, setNavOpen] = useState(true)
  const [collapsed, setCollapsed] = useState(readCollapsed)
  const namespaces = useK8s<{ items: K8sObject[] }>('/api/v1/namespaces', 15000)
  const forbidden = (namespaces.error as { status?: number } | undefined)?.status === 403
  const names = forbidden ? null : namespaces.data?.items.map((n) => n.metadata.name) ?? []

  const setNs = (value: string) => {
    setNsState(value)
    try { localStorage.setItem(STORAGE, value) } catch { /* private mode */ }
  }
  // Functional update: quick successive clicks must not overwrite each other.
  // The toggle event also fires on mount, then nothing changes.
  const toggleSection = (title: string, open: boolean) =>
    setCollapsed((prev) => (open !== prev.includes(title) ? prev : open ? prev.filter((t) => t !== title) : [...prev, title]))
  useEffect(() => {
    try { localStorage.setItem(FAV_STORAGE, JSON.stringify(favorites)) } catch { /* private mode */ }
  }, [favorites])
  useEffect(() => {
    try { localStorage.setItem(NAV_STORAGE, JSON.stringify(collapsed)) } catch { /* private mode */ }
  }, [collapsed])
  // Without the right to list namespaces, "all projects" usually fails too.
  useEffect(() => { if (forbidden && !ns) setNs('default') }, [forbidden, ns])

  const switchProject = (value: string) => {
    setNs(value)
    const [, section, res, objNs] = location.pathname.split('/')
    if (section === 'r' && objNs && objNs !== '-') navigate(`/r/${res}`)
  }

  const [, section, res] = location.pathname.split('/')
  const showProject = !section || section === 'import' || (section === 'r' && (byKey(res)?.namespaced ?? res.includes(':')))

  return (
    <ProjectContext.Provider value={{ ns, setNs, names }}>
      <div className="layout">
        <header className="masthead">
          <button className="btn-icon" aria-label="Menu" onClick={() => setNavOpen(!navOpen)}>☰</button>
          <div className="brand"><Logo /> WebConsole</div>
          <div className="spacer" />
          <ButtonColor />
          <ThemeToggle />
          <button className="btn-icon" title="Import YAML" aria-label="Import YAML" onClick={() => navigate('/import')}>⊕</button>
          <Menu label={`${me.user.username} ▾`} items={[{ label: 'Log out', run: signOut }]} />
        </header>
        {navOpen && (
          <nav className="sidebar">
            <NavLink to="/" end className="nav-top"><NavIcon name="Overview" />Overview</NavLink>
            {navigation.map((s) => (
              <details key={s.title} open={!collapsed.includes(s.title)} onToggle={(e) => toggleSection(s.title, e.currentTarget.open)}>
                <summary>
                  <NavIcon name={s.title} />
                  <span className="nav-title">{s.title}</span>
                  {/* shown while collapsed: how many items are hidden */}
                  <span className="nav-count" aria-hidden>{s.items.length + (s.title === 'Administration' && me.isAdmin ? 1 : 0)}</span>
                </summary>
                <div className="nav-items">
                {s.items.map((i) => <NavLink key={i.key} to={`/r/${i.key}`}>{i.title}</NavLink>)}
                {s.title === 'Administration' && me.isAdmin && <NavLink to="/settings/ldap">LDAP authentication</NavLink>}
                </div>
              </details>
            ))}
          </nav>
        )}
        <main className="content">
          {showProject && (
            <div className="project-bar">
              <div className="project-label">Project:
                {names ? (
                  <ProjectPicker value={ns} names={names} favorites={favorites} onSelect={switchProject}
                    onToggleFavorite={(n) => setFavorites((prev) => (prev.includes(n) ? prev.filter((f) => f !== n) : [...prev, n]))} />
                ) : (
                  <input
                    key={ns}
                    defaultValue={ns}
                    aria-label="Project"
                    title="No permission to list projects: type a name and press Enter"
                    onKeyDown={(e) => { if (e.key === 'Enter') switchProject(e.currentTarget.value.trim()) }}
                    onBlur={(e) => { if (e.target.value.trim() !== ns) switchProject(e.target.value.trim()) }}
                  />
                )}
              </div>
            </div>
          )}
          <Outlet />
        </main>
      </div>
    </ProjectContext.Provider>
  )
}
