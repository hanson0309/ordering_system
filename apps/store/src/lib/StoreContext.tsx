import { createContext, useContext, useEffect, useState, type ReactNode } from 'react'
import { ApiError, getStore, type StoreInfo } from './api'

type State = { store: StoreInfo | null; status: 'loading' | 'ready' | 'not-found' | 'error' }
const Context = createContext<State>({ store: null, status: 'loading' })
export function StoreProvider({ path, children }: { path: string; children: ReactNode }) {
  const [state, setState] = useState<State>({ store: null, status: 'loading' })
  useEffect(() => {
    let active = true
    setState({ store: null, status: 'loading' })
    getStore(path).then((store) => { if (active) setState({ store, status: 'ready' }) })
      .catch((error) => { if (active) setState({ store: null, status: error instanceof ApiError && error.status === 404 ? 'not-found' : 'error' }) })
    return () => { active = false }
  }, [path])
  return <Context.Provider value={state}>{children}</Context.Provider>
}
export const useStore = () => useContext(Context)
