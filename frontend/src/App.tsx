import { useCallback, useEffect, useState } from 'react'
import { Link, Route, Routes } from 'react-router-dom'
import { ApiError, getMe, logout, setSessionLostHandler, type Me } from './api'
import Layout from './components/Layout'
import { Loading } from './components/common'
import { MeContext } from './hooks'
import Import from './pages/Import'
import LdapSettings from './pages/LdapSettings'
import Login from './pages/Login'
import Overview from './pages/Overview'
import ResourceDetails from './pages/ResourceDetails'
import ResourceList from './pages/ResourceList'

export default function App() {
  // undefined: checking the session, null: login required
  const [me, setMe] = useState<Me | null | undefined>(undefined)
  const [notice, setNotice] = useState('')

  useEffect(() => {
    setSessionLostHandler(() => { setNotice('Your session has ended. Please log in again.'); setMe(null) })
    getMe().then(setMe, (e) => {
      if (!(e instanceof ApiError) || e.status !== 401) setNotice(e.message)
      setMe(null)
    })
  }, [])

  const signOut = useCallback(async () => {
    await logout().catch(() => {})
    setNotice('')
    setMe(null)
  }, [])

  if (me === undefined) return <Loading />
  // The URL is kept, so the same page opens after login.
  if (me === null) return <Login notice={notice} onLogin={(m) => { setNotice(''); setMe(m) }} />

  return (
    <MeContext.Provider value={{ me, signOut }}>
      <Routes>
        <Route element={<Layout />}>
          <Route index element={<Overview />} />
          <Route path="r/:res" element={<ResourceList />} />
          <Route path="r/:res/:ns/:name" element={<ResourceDetails />} />
          <Route path="import" element={<Import />} />
          <Route path="settings/ldap" element={<LdapSettings />} />
          <Route path="*" element={<div className="empty">Page not found. <Link to="/">Go to overview</Link></div>} />
        </Route>
      </Routes>
    </MeContext.Provider>
  )
}
