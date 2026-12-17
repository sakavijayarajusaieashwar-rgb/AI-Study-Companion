import axios from 'axios'

export function getErrorMessage(error: unknown): string {
  if (axios.isAxiosError<{ message?: string }>(error)) {
    return error.response?.data.message ?? 'Unable to reach the server. Try again.'
  }
  if (error instanceof Error) return error.message
  return 'Something went wrong. Try again.'
}
