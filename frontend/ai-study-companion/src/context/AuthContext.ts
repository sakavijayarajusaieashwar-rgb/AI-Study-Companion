import { createContext } from 'react'

export type AppearanceTheme = 'light' | 'dark' | 'system'

export interface StudyPreferences {
  defaultQuizQuestionCount: 5 | 10 | 15
  defaultRevisionDays: number
  defaultRevisionMinutes: number
}

export interface AuthUser {
  id: string
  name: string
  email: string
  createdAt: string
  appearanceTheme: AppearanceTheme
  studyPreferences: StudyPreferences
}

export interface AuthResponse {
  token: string
  user: AuthUser
}

export interface AuthContextValue {
  user: AuthUser | null
  loading: boolean
  login: (email: string, password: string) => Promise<void>
  signup: (name: string, email: string, password: string) => Promise<void>
  updateUser: (user: AuthUser) => void
  logout: () => void
}

export const AuthContext = createContext<AuthContextValue | null>(null)
