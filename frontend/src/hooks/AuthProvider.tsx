import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react'
import { axiosClient } from '../services/axiosClient'
import type { AuthResponse, AuthUser } from '../types/auth'
import { AuthContext } from './AuthContext'

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null)
  const [loading, setLoading] = useState(() => Boolean(localStorage.getItem('token')))

  useEffect(() => {
    const token = localStorage.getItem('token')
    if (!token) {
      return
    }

    void axiosClient
      .get<{ user: AuthUser }>('/auth/me')
      .then(({ data }) => setUser(data.user))
      .catch(() => {
        localStorage.removeItem('token')
        setUser(null)
      })
      .finally(() => setLoading(false))
  }, [])

  useEffect(() => {
    const handleUnauthorized = () => {
      localStorage.removeItem('token')
      setUser(null)
      window.location.assign('/login')
    }
    window.addEventListener('study-auth-unauthorized', handleUnauthorized)
    return () => window.removeEventListener('study-auth-unauthorized', handleUnauthorized)
  }, [])

  const login = useCallback(async (email: string, password: string) => {
    const { data } = await axiosClient.post<AuthResponse>('/auth/login', { email, password })
    localStorage.setItem('token', data.token)
    setUser(data.user)
  }, [])

  const signup = useCallback(async (name: string, email: string, password: string) => {
    const { data } = await axiosClient.post<AuthResponse>('/auth/signup', {
      name,
      email,
      password,
    })
    localStorage.setItem('token', data.token)
    setUser(data.user)
  }, [])

  const logout = useCallback(() => {
    localStorage.removeItem('token')
    setUser(null)
  }, [])

  const updateUser = useCallback((nextUser: AuthUser) => {
    setUser(nextUser)
  }, [])

  const value = useMemo(
    () => ({ user, loading, login, signup, updateUser, logout }),
    [user, loading, login, signup, updateUser, logout],
  )

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}
