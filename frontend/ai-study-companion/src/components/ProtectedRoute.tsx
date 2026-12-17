import { Navigate } from 'react-router-dom'
import { useAuth } from '../context/useAuth'

export function ProtectedRoute({ children }: { children: React.ReactNode }) {
  const { user, loading } = useAuth()

  if (loading) {
    return <main className="page-loading">Loading your study space...</main>
  }
  return user ? children : <Navigate to="/login" replace />
}
