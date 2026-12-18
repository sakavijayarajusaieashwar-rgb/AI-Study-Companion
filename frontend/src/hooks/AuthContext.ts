import { createContext } from 'react'
import type { AuthContextValue } from '../types/auth'

export type {
  AppearanceTheme,
  AuthContextValue,
  AuthResponse,
  AuthUser,
  StudyPreferences,
} from '../types/auth'

export const AuthContext = createContext<AuthContextValue | null>(null)
