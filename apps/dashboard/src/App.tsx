import { Component, type ErrorInfo, type ReactNode } from 'react'
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom'
import DashboardLoginPage from './pages/DashboardLoginPage'
import DashboardPage from './pages/DashboardPage'
import { LanguageProvider } from './lib/i18n'

class AppErrorBoundary extends Component<{ children: ReactNode }, { hasError: boolean }> {
  state = { hasError: false }

  static getDerivedStateFromError() {
    return { hasError: true }
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('Dashboard render failed', error, info)
  }

  render() {
    if (this.state.hasError) {
      return <div className="flex min-h-screen items-center justify-center bg-slate-100 px-4 text-center text-slate-600"><div><p className="text-base font-medium">页面加载失败</p><p className="mt-2 text-sm">请刷新页面后重试。</p><button type="button" onClick={() => window.location.reload()} className="mt-4 rounded-lg bg-slate-950 px-4 py-2 text-sm font-medium text-white">刷新页面</button></div></div>
    }
    return this.props.children
  }
}

export default function App() {
  return <AppErrorBoundary><LanguageProvider><BrowserRouter><Routes>
    <Route path="/" element={<Navigate to="/dashboard/login" replace />} />
    <Route path="/dashboard/login" element={<DashboardLoginPage />} />
    <Route path="/dashboard" element={<DashboardPage />} />
  </Routes></BrowserRouter></LanguageProvider></AppErrorBoundary>
}
