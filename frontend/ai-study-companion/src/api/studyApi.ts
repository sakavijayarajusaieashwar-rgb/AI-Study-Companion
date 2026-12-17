import { axiosClient } from './axiosClient'

export interface StudyDocument {
  id: string
  title: string
  filename: string
  contentType: string
  size: number
  pageCount: number
  textTruncated: boolean
  processingStatus: 'processing' | 'ready' | 'failed'
  processingError?: string
  createdAt: string
}

export interface StudyMessage {
  role: 'user' | 'assistant'
  content: string
  citations?: StudyCitation[]
  citationSections?: StudyCitationSection[]
  pending?: boolean
  notFound?: boolean
}

export interface StudyCitation {
  documentTitle: string
  pageNumber: number
  chunkId: string
  documentId?: string
}

export interface StudyCitationSection {
  questionNumber: number
  citations: StudyCitation[]
}

export interface QuizQuestion {
  question: string
  options: string[]
  answerIndex: number
  explanation: string
  topic: string
  documentId: string
  supportingChunkId: string
  pageNumber: number
}

export interface WeakTopic {
  topic: string
  documentId: string
  documentTitle: string
  attempts: number
  correct: number
  incorrect: number
  accuracy: number
}

export interface RevisionDay {
  day: number
  focusMinutes?: number
  focus: string
  activities: string[]
}

export interface RevisionPlan {
  id: string
  title: string
  documentIds: string[]
  minutesPerDay: number
  schedule: RevisionDay[]
  createdAt: string
}

export async function fetchDocuments(): Promise<StudyDocument[]> {
  const { data } = await axiosClient.get<{ documents: StudyDocument[] }>('/documents')
  return data.documents
}

export async function uploadStudyDocument(
  file: File,
  onProgress?: (percentage: number) => void,
): Promise<StudyDocument> {
  const body = new FormData()
  body.append('file', file)
  const { data } = await axiosClient.post<{ document: StudyDocument }>('/documents', body, {
    onUploadProgress: (event) => {
      if (event.total) onProgress?.(Math.round((event.loaded / event.total) * 100))
    },
  })
  return data.document
}

export async function removeStudyDocument(id: string): Promise<void> {
  await axiosClient.delete(`/documents/${id}`)
}

export async function askStudyQuestion(input: {
  documentIds: string[]
  question: string
  history: StudyMessage[]
}): Promise<{
  answer: string
  citations: StudyCitation[]
  citationSections: StudyCitationSection[]
  notFound: boolean
  kind: 'social' | 'document_answer' | 'study_help' | 'not_found'
}> {
  const { data } = await axiosClient.post<{
    answer: string
    citations: StudyCitation[]
    citationSections: StudyCitationSection[]
    notFound: boolean
    kind: 'social' | 'document_answer' | 'study_help' | 'not_found'
  }>('/study/chat', input)
  return data
}

export async function streamStudyQuestion(
  input: {
    documentIds: string[]
    question: string
    history: StudyMessage[]
  },
  onDelta: (text: string) => void,
  signal?: AbortSignal,
): Promise<{
  answer: string
  citations: StudyCitation[]
  citationSections: StudyCitationSection[]
  notFound: boolean
  kind: 'social' | 'answer' | 'not_found'
}> {
  const baseURL = axiosClient.defaults.baseURL ?? 'http://localhost:4000/api'
  const token = localStorage.getItem('token')
  const response = await fetch(`${baseURL.replace(/\/$/, '')}/study/chat/stream`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    signal,
    body: JSON.stringify(input),
  })

  if (!response.ok) {
    if (response.status === 401) {
      localStorage.removeItem('token')
      window.dispatchEvent(new CustomEvent('study-auth-unauthorized'))
    }
    if (response.status === 403) {
      window.dispatchEvent(new CustomEvent('study-auth-forbidden'))
    }
    const body = (await response.json().catch(() => null)) as { message?: string } | null
    throw new Error(body?.message ?? 'Unable to reach the server. Try again.')
  }
  if (!response.body) {
    throw new Error('The server did not provide a response stream.')
  }

  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let completion:
    | {
        answer: string
        citations: StudyCitation[]
        citationSections: StudyCitationSection[]
        notFound: boolean
        kind: 'social' | 'answer' | 'not_found'
      }
    | undefined

  const consumeEvent = (frame: string) => {
    const data = frame
      .split('\n')
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).trim())
      .join('\n')
    if (!data) return
    const event = JSON.parse(data) as
      | { type: 'delta'; text: string }
      | {
          type: 'done'
          answer: string
          citations: StudyCitation[]
        citationSections: StudyCitationSection[]
          notFound: boolean
          kind: 'social' | 'answer' | 'not_found'
        }
      | { type: 'error'; message: string }
    if (event.type === 'delta') onDelta(event.text)
    if (event.type === 'done') completion = event
    if (event.type === 'error') throw new Error(event.message)
  }

  while (true) {
    const { done, value } = await reader.read()
    buffer += decoder.decode(value, { stream: !done })
    let separator = buffer.indexOf('\n\n')
    while (separator !== -1) {
      const frame = buffer.slice(0, separator)
      buffer = buffer.slice(separator + 2)
      consumeEvent(frame)
      separator = buffer.indexOf('\n\n')
    }
    if (done) break
  }

  if (!completion) {
    throw new Error('The response stream ended before completion.')
  }
  if (!completion.answer.trim()) {
    throw new Error('The response stream completed without an answer. Please retry.')
  }
  if (
    (completion.kind === 'answer' &&
      (completion.notFound || completion.citations.length === 0)) ||
    (completion.kind === 'not_found' &&
      (!completion.notFound || completion.citations.length > 0)) ||
    (completion.kind === 'social' &&
      (completion.notFound || completion.citations.length > 0))
  ) {
    throw new Error('The answer did not include a verified citation. Please retry.')
  }
  return completion
}

export async function createQuiz(
  documentIds: string[],
  questionCount: number,
  topics?: string[],
): Promise<QuizQuestion[]> {
  const { data } = await axiosClient.post<{ questions: QuizQuestion[] }>('/study/quiz', {
    documentIds,
    questionCount,
    ...(topics?.length ? { topics } : {}),
  })
  return data.questions
}

export async function saveQuizAttempt(input: {
  documentIds: string[]
  answers: Array<{
    question: string
    options: string[]
    topic: string
    selectedIndex: number
    correctIndex: number
    supportingChunkId: string
    pageNumber: number
  }>
}): Promise<{ id: string; score: number; questionCount: number }> {
  const { data } = await axiosClient.post<{
    attempt: { id: string; score: number; questionCount: number }
  }>('/study/quiz/attempt', input)
  return data.attempt
}

export async function fetchWeakTopics(documentIds?: string[]): Promise<WeakTopic[]> {
  const { data } = await axiosClient.get<{ topics: WeakTopic[] }>('/study/weak-topics', {
    ...(documentIds?.length ? { params: { documentIds: documentIds.join(',') } } : {}),
  })
  return data.topics
}

export async function fetchRevisionPlans(): Promise<RevisionPlan[]> {
  const { data } = await axiosClient.get<{ plans: RevisionPlan[] }>('/study/plans')
  return data.plans
}

export async function createRevisionPlan(input: {
  documentIds: string[]
  days: number
  minutesPerDay: number
}): Promise<RevisionPlan> {
  const { data } = await axiosClient.post<{ plan: RevisionPlan }>('/study/plans', input)
  return data.plan
}
