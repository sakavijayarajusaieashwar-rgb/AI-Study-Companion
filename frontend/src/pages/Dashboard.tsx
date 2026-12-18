import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent, type FormEvent, type ReactNode } from 'react'
import { getErrorMessage } from '../utils/getErrorMessage'
import { AccountPage } from '../components/AccountPage'
import { MarkdownAnswer } from '../components/MarkdownAnswer'
import {
  createQuiz,
  createRevisionPlan,
  fetchDocuments,
  fetchRevisionPlans,
  fetchWeakTopics,
  removeStudyDocument,
  saveQuizAttempt,
  streamStudyQuestion,
  uploadStudyDocument,
  type WeakTopic,
  type QuizQuestion,
  type RevisionPlan,
  type StudyCitation,
  type StudyDocument,
  type StudyMessage,
} from '../services/studyApi'
import { useAuth } from '../hooks/useAuth'

type DashboardView = 'library' | 'chat' | 'quiz' | 'plan' | 'progress' | 'account'
type NavigationIconName = 'library' | 'chat' | 'quiz' | 'plan' | 'progress'
type UploadStatus = 'queued' | 'uploading' | 'processing' | 'ready' | 'failed'

interface UploadQueueItem {
  id: string
  batchId: string
  file: File
  status: UploadStatus
  progress: number
  error?: string
  documentId?: string
  retryable: boolean
}

const MAX_PDF_SIZE = 10 * 1024 * 1024

function NavigationIcon({ name }: { name: NavigationIconName }) {
  const paths: Record<NavigationIconName, ReactNode> = {
    library: <><path d="M4 5.5A1.5 1.5 0 0 1 5.5 4H20v16H5.5A1.5 1.5 0 0 1 4 18.5z" /><path d="M4 8h16M8 4v4" /></>,
    chat: <path d="M20 11.5a7.5 7.5 0 0 1-7.5 7.5H6l-3 2v-5.5a7.5 7.5 0 1 1 17-4z" />,
    quiz: <><rect x="5" y="4" width="14" height="17" rx="2" /><path d="M9 4.5V3h6v1.5M8.5 11l2 2 5-5M8 17h8" /></>,
    plan: <><rect x="3.5" y="5" width="17" height="16" rx="2" /><path d="M7.5 3v4M16.5 3v4M4 9.5h16M8 13h3M8 17h3M14 13h2" /></>,
    progress: <><path d="M4 19V5M4 19h17" /><path d="m7 15 3-4 3 2 5-7" /></>,
  }

  return (
    <svg aria-hidden="true" className="nav-icon" fill="none" focusable="false" viewBox="0 0 24 24">
      <g stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.8">
        {paths[name]}
      </g>
    </svg>
  )
}

function groupChatCitations(citations: StudyCitation[]) {
  const grouped = new Map<string, {
    documentTitle: string
    documentId?: string
    pages: Map<number, StudyCitation>
  }>()

  for (const citation of citations) {
    const key = citation.documentId ?? citation.documentTitle
    let group = grouped.get(key)
    if (!group) {
      group = {
        documentTitle: citation.documentTitle,
        documentId: citation.documentId,
        pages: new Map(),
      }
      grouped.set(key, group)
    }
    if (!group.pages.has(citation.pageNumber)) {
      group.pages.set(citation.pageNumber, citation)
    }
  }

  return [...grouped.entries()]
    .map(([key, group]) => ({
      key,
      documentTitle: group.documentTitle,
      documentId: group.documentId,
      pages: [...group.pages.values()].sort((left, right) => left.pageNumber - right.pageNumber),
    }))
    .sort((left, right) => left.documentTitle.localeCompare(right.documentTitle))
}

function ChatCitationSources({
  citations,
  label,
}: {
  citations: StudyCitation[]
  label: string
}) {
  if (!citations.length) return null

  return (
    <div className="chat-citations" aria-label="PDF citations">
      <span>{label}</span>
      {groupChatCitations(citations).map((group) => (
        <div className="chat-citation-group" key={group.key}>
          <span className="chat-citation-document">{group.documentTitle} · Pages</span>
          <span className="chat-citation-pages">
            {group.pages.map((citation, index) => (
              <Fragment key={`${citation.chunkId}-${citation.pageNumber}`}>
                {index > 0 && <span aria-hidden="true">,</span>}
                <button
                  aria-label={`${group.documentTitle}, page ${citation.pageNumber}`}
                  onClick={() => {
                    if (!group.documentId) return
                    document.getElementById(`source-${group.documentId}`)?.scrollIntoView({
                      behavior: 'smooth',
                      block: 'nearest',
                    })
                  }}
                  type="button"
                  title={`Chunk ${citation.chunkId}`}
                >
                  {citation.pageNumber}
                </button>
              </Fragment>
            ))}
          </span>
        </div>
      ))}
    </div>
  )
}

const navigation: Array<{ id: Exclude<DashboardView, 'account'>; label: string; icon: NavigationIconName }> = [
  { id: 'library', label: 'My library', icon: 'library' },
  { id: 'chat', label: 'Ask your notes', icon: 'chat' },
  { id: 'quiz', label: 'Practice quiz', icon: 'quiz' },
  { id: 'plan', label: 'Revision plan', icon: 'plan' },
  { id: 'progress', label: 'Weak topics', icon: 'progress' },
]

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function formatDate(value: string): string {
  return new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' }).format(
    new Date(value),
  )
}

function readCompletedPlanTasks(): Record<string, string[]> {
  const stored = localStorage.getItem('study-plan-completed-tasks')
  if (!stored) return {}
  try {
    const parsed: unknown = JSON.parse(stored)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    return Object.fromEntries(
      Object.entries(parsed).filter(
        (entry): entry is [string, string[]] =>
          Array.isArray(entry[1]) && entry[1].every((item) => typeof item === 'string'),
      ),
    )
  } catch (error) {
    console.warn('Unable to read saved revision task progress.', error)
    return {}
  }
}

export function Dashboard() {
  const { user, logout, updateUser } = useAuth()
  const [view, setView] = useState<DashboardView>('library')
  const [documents, setDocuments] = useState<StudyDocument[]>([])
  const [selectedDocumentIds, setSelectedDocumentIds] = useState<string[]>([])
  const [documentsLoading, setDocumentsLoading] = useState(true)
  const [uploadQueue, setUploadQueue] = useState<UploadQueueItem[]>([])
  const [selectionNotice, setSelectionNotice] = useState('')
  const [deletingId, setDeletingId] = useState<string | null>(null)
  const [pageError, setPageError] = useState('')
  const [toast, setToast] = useState<{ message: string; type: 'success' | 'error' } | null>(null)
  const [weakTopics, setWeakTopics] = useState<WeakTopic[]>([])
  const [weakTopicsLoading, setWeakTopicsLoading] = useState(true)
  const [weakTopicsError, setWeakTopicsError] = useState('')
  const [quizRetakeTopics, setQuizRetakeTopics] = useState<string[]>([])
  const [sidebarOpen, setSidebarOpen] = useState(false)
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false)
  const [accountMenuOpen, setAccountMenuOpen] = useState(false)
  const [theme, setTheme] = useState<'light' | 'dark' | 'system'>(() =>
    user?.appearanceTheme ?? (localStorage.getItem('study-theme') === 'dark' ? 'dark' : 'light'),
  )
  const fileInput = useRef<HTMLInputElement>(null)
  const accountTriggerRef = useRef<HTMLButtonElement>(null)
  const accountMenuRef = useRef<HTMLButtonElement>(null)
  const sidebarRef = useRef<HTMLElement>(null)
  const mobileMenuToggleRef = useRef<HTMLButtonElement>(null)
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const uploadQueueRef = useRef<UploadQueueItem[]>([])
  const uploadWorkerRef = useRef(false)
  const selectedIdsRef = useRef<string[]>([])
  const batchSequenceRef = useRef(0)
  const summarizedBatchesRef = useRef(new Set<string>())

  const showToast = useCallback((message: string, type: 'success' | 'error' = 'success') => {
    setToast({ message, type })
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current)
    toastTimerRef.current = setTimeout(() => setToast(null), 4_000)
  }, [])

  const saveUploadQueue = useCallback((nextQueue: UploadQueueItem[]) => {
    uploadQueueRef.current = nextQueue
    setUploadQueue(nextQueue)
    const batches = new Map<string, UploadQueueItem[]>()
    for (const item of nextQueue) {
      const batch = batches.get(item.batchId) ?? []
      batch.push(item)
      batches.set(item.batchId, batch)
    }
    for (const [batchId, items] of batches) {
      if (
        summarizedBatchesRef.current.has(batchId) ||
        items.some((item) => item.status === 'queued' || item.status === 'uploading' || item.status === 'processing')
      ) continue
      summarizedBatchesRef.current.add(batchId)
      const uploaded = items.filter((item) => item.status === 'ready').length
      const failed = items.filter((item) => item.status === 'failed').length
      showToast(`${uploaded} uploaded, ${failed} failed`, failed ? 'error' : 'success')
    }
  }, [showToast])

  function updateUploadItem(id: string, changes: Partial<UploadQueueItem>) {
    saveUploadQueue(
      uploadQueueRef.current.map((item) => item.id === id ? { ...item, ...changes } : item),
    )
  }

  async function processUploadQueue() {
    if (uploadWorkerRef.current) return
    uploadWorkerRef.current = true
    try {
      while (true) {
        const item = uploadQueueRef.current.find((entry) => entry.status === 'queued')
        if (!item) break
        updateUploadItem(item.id, { status: 'uploading', progress: 0, retryable: false })
        try {
          const uploadedDocument = await uploadStudyDocument(item.file, (progress) => {
            updateUploadItem(item.id, { progress })
          })
          setDocuments((current) => [
            uploadedDocument,
            ...current.filter((document) => document.id !== uploadedDocument.id),
          ])
          if (!selectedIdsRef.current.includes(uploadedDocument.id)) {
            if (selectedIdsRef.current.length < 5) {
              const nextSelected = [...selectedIdsRef.current, uploadedDocument.id]
              selectedIdsRef.current = nextSelected
              setSelectedDocumentIds(nextSelected)
            } else {
              setSelectionNotice('Selection limit reached (5). New uploads stay in your library; deselect a document to use another.')
            }
          }
          updateUploadItem(item.id, {
            status: uploadedDocument.processingStatus,
            progress: 100,
            documentId: uploadedDocument.id,
            error: uploadedDocument.processingError,
            retryable: uploadedDocument.processingStatus === 'failed',
          })
        } catch (error: unknown) {
          updateUploadItem(item.id, {
            status: 'failed',
            error: `${item.file.name}: ${getErrorMessage(error)}`,
            retryable: true,
          })
        }
      }
    } finally {
      uploadWorkerRef.current = false
      if (uploadQueueRef.current.some((item) => item.status === 'queued')) {
        queueMicrotask(() => void processUploadQueue())
      }
    }
  }

  function enqueueFiles(files: File[]) {
    if (!files.length) return
    const batchId = `upload-${Date.now()}-${++batchSequenceRef.current}`
    const seenFiles = new Set<string>()
    const newItems = files.map((file, index): UploadQueueItem => {
      const id = `${batchId}-${index}`
      const duplicateKey = `${file.name}:${file.size}`
      let error: string | undefined
      if (seenFiles.has(duplicateKey)) {
        error = `${file.name}: duplicate file in this batch was skipped.`
      } else {
        seenFiles.add(duplicateKey)
        if (file.size === 0) error = `${file.name}: the file is empty.`
        else if (!file.name.toLowerCase().endsWith('.pdf') || file.type.toLowerCase() !== 'application/pdf') {
          error = `${file.name}: only PDF files are supported.`
        } else if (file.size > MAX_PDF_SIZE) {
          error = `${file.name}: files must be 10 MB or smaller.`
        }
      }
      return {
        id,
        batchId,
        file,
        status: error ? 'failed' : 'queued',
        progress: 0,
        ...(error ? { error } : {}),
        retryable: false,
      }
    })
    setPageError('')
    saveUploadQueue([...uploadQueueRef.current, ...newItems])
    void processUploadQueue()
  }

  function retryUpload(id: string) {
    const item = uploadQueueRef.current.find((entry) => entry.id === id)
    if (!item?.retryable) return
    summarizedBatchesRef.current.delete(item.batchId)
    updateUploadItem(id, {
      status: 'queued',
      progress: 0,
      error: undefined,
      documentId: undefined,
      retryable: false,
    })
    void processUploadQueue()
  }

  useEffect(() => () => {
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current)
  }, [])

  useEffect(() => {
    const preventOutsideFileDrop = (event: DragEvent) => {
      if (!Array.from(event.dataTransfer?.types ?? []).includes('Files')) return
      if (event.target instanceof Element && event.target.closest('[data-pdf-drop-zone]')) return
      event.preventDefault()
    }
    document.addEventListener('dragenter', preventOutsideFileDrop)
    document.addEventListener('dragover', preventOutsideFileDrop)
    document.addEventListener('drop', preventOutsideFileDrop)
    return () => {
      document.removeEventListener('dragenter', preventOutsideFileDrop)
      document.removeEventListener('dragover', preventOutsideFileDrop)
      document.removeEventListener('drop', preventOutsideFileDrop)
    }
  }, [])

  useEffect(() => {
    const root = document.documentElement
    const systemTheme = window.matchMedia('(prefers-color-scheme: dark)')
    const applyTheme = () => {
      root.dataset.theme = theme === 'system'
        ? (systemTheme.matches ? 'dark' : 'light')
        : theme
    }
    applyTheme()
    localStorage.setItem('study-theme', theme)
    systemTheme.addEventListener('change', applyTheme)
    return () => systemTheme.removeEventListener('change', applyTheme)
  }, [theme])

  useEffect(() => {
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setSidebarOpen(false)
        if (accountMenuOpen) {
          setAccountMenuOpen(false)
          accountTriggerRef.current?.focus()
        }
      }
    }
    window.addEventListener('keydown', closeOnEscape)
    return () => window.removeEventListener('keydown', closeOnEscape)
  }, [accountMenuOpen])

  useEffect(() => {
    if (!sidebarOpen) return
    const sidebar = sidebarRef.current
    if (!sidebar) return
    const menuButton = mobileMenuToggleRef.current
    const focusable = Array.from(
      sidebar.querySelectorAll<HTMLElement>(
        'a[href], button:not(:disabled), input:not(:disabled), [tabindex]:not([tabindex="-1"])',
      ),
    )
    const first = focusable[0]
    const last = focusable.at(-1)
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    first?.focus()

    function trapFocus(event: KeyboardEvent) {
      if (event.key !== 'Tab' || !first || !last) return
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault()
        first.focus()
      }
    }

    document.addEventListener('keydown', trapFocus)
    return () => {
      document.removeEventListener('keydown', trapFocus)
      document.body.style.overflow = previousOverflow
      menuButton?.focus()
    }
  }, [sidebarOpen])

  useEffect(() => {
    if (accountMenuOpen) accountMenuRef.current?.focus()
  }, [accountMenuOpen])

  useEffect(() => {
    let active = true
    void fetchDocuments()
      .then((nextDocuments) => {
        if (!active) return
        setDocuments(nextDocuments)
        setSelectedDocumentIds((current) => {
          const selectableIds = new Set(
            nextDocuments
              .filter((document) => document.processingStatus !== 'failed')
              .map((document) => document.id),
          )
          const selected = current.filter((id) => selectableIds.has(id))
          const nextSelected = selected.length || current.length || selectableIds.size === 0
            ? selected
            : [nextDocuments.find((document) => document.processingStatus === 'ready')?.id].filter(
                (id): id is string => Boolean(id),
              )
          selectedIdsRef.current = nextSelected
          return nextSelected
        })
      })
      .catch((error: unknown) => {
        if (active) setPageError(getErrorMessage(error))
      })
      .finally(() => {
        if (active) setDocumentsLoading(false)
      })
    return () => {
      active = false
    }
  }, [])

  const hasProcessingDocuments = documents.some(
    (document) => document.processingStatus === 'processing',
  )

  useEffect(() => {
    if (!hasProcessingDocuments) return
    let active = true
    const timer = setInterval(() => {
      void fetchDocuments()
        .then((nextDocuments) => {
          if (!active) return
          setDocuments(nextDocuments)
          const documentsById = new Map(nextDocuments.map((document) => [document.id, document]))
          const updatedQueue = uploadQueueRef.current.map((item) => {
            if (item.status !== 'processing' || !item.documentId) return item
            const document = documentsById.get(item.documentId)
            if (!document || document.processingStatus === 'processing') return item
            return {
              ...item,
              status: document.processingStatus,
              error: document.processingError,
              retryable: document.processingStatus === 'failed',
            }
          })
          saveUploadQueue(updatedQueue)
          setSelectedDocumentIds((current) => {
            const selectableIds = new Set(
              nextDocuments
                .filter((document) => document.processingStatus !== 'failed')
                .map((document) => document.id),
            )
            const selected = current.filter((id) => selectableIds.has(id))
            const nextSelected = selected.length || current.length || selectableIds.size === 0
              ? selected
              : [nextDocuments.find((document) => document.processingStatus === 'ready')?.id].filter(
                  (id): id is string => Boolean(id),
                )
            selectedIdsRef.current = nextSelected
            return nextSelected
          })
        })
        .catch((error: unknown) => {
          if (active) setPageError(getErrorMessage(error))
        })
    }, 1_500)
    return () => {
      active = false
      clearInterval(timer)
    }
  }, [hasProcessingDocuments, saveUploadQueue])

  useEffect(() => {
    void fetchWeakTopics()
      .then((topics) => {
        setWeakTopics(topics)
        setWeakTopicsError('')
      })
      .catch((error: unknown) => setWeakTopicsError(getErrorMessage(error)))
      .finally(() => setWeakTopicsLoading(false))
  }, [])

  useEffect(() => {
    const handleForbidden = () => {
      setPageError('You do not have permission to perform that action.')
    }
    window.addEventListener('study-auth-forbidden', handleForbidden)
    return () => window.removeEventListener('study-auth-forbidden', handleForbidden)
  }, [])

  const selectedDocuments = useMemo(
    () =>
      documents.filter(
        (document) =>
          document.processingStatus === 'ready' &&
          selectedDocumentIds.includes(document.id),
      ),
    [documents, selectedDocumentIds],
  )
  const darkModeActive = theme === 'dark'
    || (theme === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches)

  function startWeakTopicRetake(topics: WeakTopic[]) {
    const weakTopics = topics
      .filter((topic) => topic.accuracy < 0.8)
      .sort((left, right) => left.accuracy - right.accuracy)
    const documentIds: string[] = []
    for (const topic of weakTopics) {
      if (!documentIds.includes(topic.documentId) && documentIds.length < 5) {
        documentIds.push(topic.documentId)
      }
    }
    if (!documentIds.length) return
    const selectedTopics = weakTopics
      .filter((topic) => documentIds.includes(topic.documentId))
      .map((topic) => topic.topic)
      .filter((topic, index, all) => all.findIndex((name) => name.toLowerCase() === topic.toLowerCase()) === index)
      .slice(0, 50)
    selectedIdsRef.current = documentIds
    setSelectedDocumentIds(documentIds)
    setQuizRetakeTopics(selectedTopics)
    setView('quiz')
  }

  function startTopicPractice(topic: WeakTopic) {
    selectedIdsRef.current = [topic.documentId]
    setSelectedDocumentIds([topic.documentId])
    setQuizRetakeTopics([topic.topic])
    setView('quiz')
  }

  function handleUserUpdate(nextUser: NonNullable<typeof user>) {
    updateUser(nextUser)
    setTheme(nextUser.appearanceTheme)
  }

  function toggleDocument(id: string) {
    const document = documents.find((item) => item.id === id)
    if (document && document.processingStatus !== 'ready') {
      setPageError(
        document.processingStatus === 'failed'
          ? document.processingError ?? 'This document could not be processed.'
          : 'This document is still processing. You can select it when processing completes.',
      )
      return
    }
    if (!selectedIdsRef.current.includes(id) && selectedIdsRef.current.length >= 5) {
      setPageError('Select up to five documents at a time for study tools.')
      return
    }
    setPageError('')
    setSelectionNotice('')
    const nextSelected = selectedIdsRef.current.includes(id)
      ? selectedIdsRef.current.filter((item) => item !== id)
      : [...selectedIdsRef.current, id]
    selectedIdsRef.current = nextSelected
    setSelectedDocumentIds(nextSelected)
  }

  function handleUploadFiles(event: ChangeEvent<HTMLInputElement>) {
    const files = Array.from(event.currentTarget.files ?? [])
    event.currentTarget.value = ''
    enqueueFiles(files)
  }

  async function handleDelete(document: StudyDocument) {
    if (!window.confirm(`Delete "${document.title}" from your library?`)) return

    setPageError('')
    setDeletingId(document.id)
    try {
      await removeStudyDocument(document.id)
      setDocuments((current) => current.filter((item) => item.id !== document.id))
      const nextSelected = selectedIdsRef.current.filter((id) => id !== document.id)
      selectedIdsRef.current = nextSelected
      setSelectedDocumentIds(nextSelected)
      showToast('Document deleted.')
    } catch (error: unknown) {
      setPageError(getErrorMessage(error))
      showToast(getErrorMessage(error), 'error')
    } finally {
      setDeletingId(null)
    }
  }

  return (
    <div className={`app-shell${sidebarOpen ? ' sidebar-open' : ''}${sidebarCollapsed ? ' sidebar-collapsed' : ''}`}>
      {sidebarOpen && (
        <button
          aria-label="Close navigation menu"
          className="sidebar-backdrop"
          onClick={() => {
            setSidebarOpen(false)
            setAccountMenuOpen(false)
          }}
          type="button"
        />
      )}
      {accountMenuOpen && (
        <button
          aria-label="Close account menu"
          className="account-menu-scrim"
          onClick={() => setAccountMenuOpen(false)}
          type="button"
        />
      )}
      <aside
        className={`sidebar${sidebarOpen ? ' is-open' : ''}`}
        id="workspace-sidebar"
        ref={sidebarRef}
        role={sidebarOpen ? 'dialog' : undefined}
        aria-label={sidebarOpen ? 'Study navigation' : undefined}
        aria-modal={sidebarOpen || undefined}
      >
        <a className="brand brand-sidebar" href="/">Study Companion<span className="brand-mark">+</span></a>
        <button
          aria-label={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          aria-expanded={!sidebarCollapsed}
          className="sidebar-collapse-toggle"
          onClick={() => setSidebarCollapsed((collapsed) => !collapsed)}
          title={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          type="button"
        >
          <svg aria-hidden="true" fill="none" focusable="false" viewBox="0 0 24 24">
            <path d={sidebarCollapsed ? 'm9 18 6-6-6-6' : 'm15 18-6-6 6-6'} />
          </svg>
        </button>
        <p className="sidebar-label">WORKSPACE</p>
        <nav className="sidebar-nav" aria-label="Study workspace">
          {navigation.map((item) => (
            <button
              aria-current={view === item.id ? 'page' : undefined}
              className={`sidebar-link${view === item.id ? ' is-active' : ''}`}
              key={item.id}
              onClick={() => {
                setView(item.id)
                setSidebarOpen(false)
              }}
              type="button"
            >
              <NavigationIcon name={item.icon} />
              <span className="nav-copy">{item.label}</span>
              {item.id === 'library' && documents.length > 0 && (
                <span className="nav-count">{documents.length}</span>
              )}
            </button>
          ))}
        </nav>
        <div className="sidebar-bottom">
          {documents.length === 0 && (
            <div className="empty-sidebar-prompt">
              <span>Nothing in your library yet</span>
              <button className="storage-link" onClick={() => fileInput.current?.click()} type="button">
                Add a document
              </button>
            </div>
          )}
          <button
            aria-expanded={accountMenuOpen}
            aria-haspopup="menu"
            className="profile-button"
            onClick={() => setAccountMenuOpen((open) => !open)}
            ref={accountTriggerRef}
            type="button"
          >
            <span className="avatar" aria-hidden="true">{user?.name.slice(0, 1).toUpperCase()}</span>
            <span className="profile-copy"><strong>{user?.name}</strong><small>Account</small></span>
            <span className="profile-arrow" aria-hidden="true">⋯</span>
          </button>
          {accountMenuOpen && (
            <div className="account-menu" role="menu" aria-label="Account menu">
              <button
                className="account-menu-item"
                onClick={() => {
                  setView('account')
                  setAccountMenuOpen(false)
                  setSidebarOpen(false)
                }}
                ref={accountMenuRef}
                role="menuitem"
                type="button"
              >
                Account settings
              </button>
              <button className="account-menu-item is-danger" onClick={logout} role="menuitem" type="button">
                Sign out
              </button>
            </div>
          )}
        </div>
      </aside>

      <main className="workspace">
        <header className="workspace-header">
          <div className="workspace-header-inner">
            <button
              aria-controls="workspace-sidebar"
              aria-expanded={sidebarOpen}
              aria-label={sidebarOpen ? 'Close navigation menu' : 'Open navigation menu'}
              className="mobile-menu-toggle"
              onClick={() => setSidebarOpen((open) => !open)}
              ref={mobileMenuToggleRef}
              type="button"
            >
              <svg aria-hidden="true" fill="none" focusable="false" viewBox="0 0 24 24">
                {sidebarOpen
                  ? <path d="m6 6 12 12M18 6 6 18" />
                  : <path d="M4 6h16M4 12h16M4 18h16" />}
              </svg>
            </button>
            <div className="mobile-brand">
              <a className="brand" href="/">Study Companion<span className="brand-mark">+</span></a>
            </div>
            <div className="breadcrumb">
              <span>Workspace</span><span aria-hidden="true">/</span>
              <strong>{navigation.find((item) => item.id === view)?.label ?? 'Account'}</strong>
            </div>
            <div className="header-actions">
              <div className="header-user"><span className="status-dot" /> Your private study space</div>
              <button
                aria-label={`Switch to ${darkModeActive ? 'light' : 'dark'} mode`}
                className="theme-toggle"
                onClick={() => setTheme(darkModeActive ? 'light' : 'dark')}
                title={`Switch to ${darkModeActive ? 'light' : 'dark'} mode`}
                type="button"
              >
                <svg aria-hidden="true" fill="none" focusable="false" viewBox="0 0 24 24">
                  {!darkModeActive
                    ? <><circle cx="12" cy="12" r="4" /><path d="M12 2v2m0 16v2M4.93 4.93l1.42 1.42m11.3 11.3 1.42 1.42M2 12h2m16 0h2M4.93 19.07l1.42-1.42m11.3-11.3 1.42-1.42" /></>
                    : <path d="M20.5 15.5A8.5 8.5 0 0 1 8.5 3.5 8.5 8.5 0 1 0 20.5 15.5Z" />}
                </svg>
              </button>
            </div>
          </div>
        </header>

        <div className="workspace-content">
          {toast && (
            <div className={`app-toast is-${toast.type}`} role={toast.type === 'error' ? 'alert' : 'status'}>
              <span>{toast.message}</span>
              <button aria-label="Dismiss notification" onClick={() => setToast(null)} type="button">×</button>
            </div>
          )}
          {pageError && (
            <div className="notice notice-error" role="alert">
              <span>{pageError}</span>
              <button
                className="notice-retry"
                onClick={() => window.location.reload()}
                type="button"
              >
                Retry
              </button>
              <button aria-label="Dismiss error" onClick={() => setPageError('')} type="button">×</button>
            </div>
          )}

          {view === 'library' && (
            <LibraryView
              documents={documents}
              deletingId={deletingId}
              loading={documentsLoading}
              onDelete={(document) => void handleDelete(document)}
              onFilesDrop={enqueueFiles}
              onSelect={toggleDocument}
              onUpload={() => fileInput.current?.click()}
              onRetryUpload={retryUpload}
              selectionNotice={selectionNotice}
              selectedIds={selectedDocumentIds}
              uploadQueue={uploadQueue}
            />
          )}
          {view === 'chat' && (
            <ChatView documents={selectedDocuments} selectedIds={selectedDocumentIds} userName={user?.name ?? ''} />
          )}
          {view === 'quiz' && (
            <QuizView
              documents={selectedDocuments}
              selectedIds={selectedDocumentIds}
              defaultQuestionCount={user?.studyPreferences.defaultQuizQuestionCount ?? 5}
              retakeTopics={quizRetakeTopics}
              onAttemptSaved={() => {
                showToast('Quiz results saved.')
                void fetchWeakTopics()
                  .then((topics) => {
                    setWeakTopics(topics)
                    setWeakTopicsError('')
                  })
                  .catch((error: unknown) => setWeakTopicsError(getErrorMessage(error)))
              }}
            />
          )}
          {view === 'plan' && (
            <PlanView
              defaultDays={user?.studyPreferences.defaultRevisionDays ?? 7}
              defaultMinutesPerDay={user?.studyPreferences.defaultRevisionMinutes ?? 30}
              documents={selectedDocuments}
              weakTopics={weakTopics.filter(
                (topic) => topic.accuracy < 0.8 && selectedDocumentIds.includes(topic.documentId),
              )}
              selectedIds={selectedDocumentIds}
            />
          )}
          {view === 'progress' && (
            <ProgressView
              documents={documents}
              loading={weakTopicsLoading}
              error={weakTopicsError}
              onPractice={startTopicPractice}
              onRetake={startWeakTopicRetake}
              onRetry={() => {
                setWeakTopicsLoading(true)
                setWeakTopicsError('')
                void fetchWeakTopics()
                  .then(setWeakTopics)
                  .catch((error: unknown) => setWeakTopicsError(getErrorMessage(error)))
                  .finally(() => setWeakTopicsLoading(false))
              }}
              topics={weakTopics}
            />
          )}
          {view === 'account' && (
            user && <AccountPage user={user} onLogout={logout} onUserUpdate={handleUserUpdate} />
          )}
        </div>
      </main>

      <input
        ref={fileInput}
        accept=".pdf,application/pdf"
        className="visually-hidden"
        multiple
        onChange={handleUploadFiles}
        type="file"
      />
    </div>
  )
}

function LibraryView({
  documents,
  deletingId,
  loading,
  onDelete,
  onFilesDrop,
  onRetryUpload,
  onSelect,
  onUpload,
  selectionNotice,
  selectedIds,
  uploadQueue,
}: {
  documents: StudyDocument[]
  deletingId: string | null
  loading: boolean
  onDelete: (document: StudyDocument) => void
  onFilesDrop: (files: File[]) => void
  onRetryUpload: (id: string) => void
  onSelect: (id: string) => void
  onUpload: () => void
  selectionNotice: string
  selectedIds: string[]
  uploadQueue: UploadQueueItem[]
}) {
  const [draggingFiles, setDraggingFiles] = useState(false)

  return (
    <>
      <section className="page-intro">
        <div>
          <p className="eyebrow">YOUR STUDY SPACE</p>
          <h1>Your library</h1>
          <p className="page-description">Bring your course materials together and turn them into a study plan.</p>
        </div>
        <button className="button button-primary" onClick={onUpload} type="button">
          <span aria-hidden="true">＋</span> Add materials
        </button>
      </section>

      <section className="library-summary" aria-label="Library summary">
        <div className="summary-icon" aria-hidden="true">▤</div>
        <div><strong>{documents.length}</strong><span>{documents.length === 1 ? 'document in your library' : 'documents in your library'}</span></div>
        <span className="summary-divider" />
        <div><strong>{selectedIds.length}/5</strong><span>selected for your study tools</span></div>
      </section>

      {selectionNotice && <p className="selection-limit-notice" role="status">{selectionNotice}</p>}

      <section className="panel library-panel">
        <div
          aria-label="PDF upload drop zone. Drop PDF files here, or press Enter or Space to choose files."
          className={`pdf-drop-zone${draggingFiles ? ' is-active' : ''}`}
          data-pdf-drop-zone
          onClick={onUpload}
          onDragEnter={(event) => {
            event.preventDefault()
            event.stopPropagation()
            setDraggingFiles(true)
          }}
          onDragLeave={(event) => {
            event.preventDefault()
            event.stopPropagation()
            const relatedTarget = event.relatedTarget
            if (!(relatedTarget instanceof Node) || !event.currentTarget.contains(relatedTarget)) {
              setDraggingFiles(false)
            }
          }}
          onDragOver={(event) => {
            event.preventDefault()
            event.stopPropagation()
            event.dataTransfer.dropEffect = 'copy'
            setDraggingFiles(true)
          }}
          onDrop={(event) => {
            event.preventDefault()
            event.stopPropagation()
            setDraggingFiles(false)
            onFilesDrop(Array.from(event.dataTransfer.files))
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault()
              onUpload()
            }
          }}
          role="button"
          tabIndex={0}
        >
          <strong>Drop PDF files here</strong>
          <span>or choose files · up to 10 MB each</span>
        </div>
        <div className="panel-heading">
          <div><h2>Study materials</h2><p>Select up to five documents for chat, quizzes, and revision plans.</p></div>
          {documents.length > 0 && (
            <span className="selection-label">{selectedIds.length} of 5 selected</span>
          )}
        </div>
        {uploadQueue.length > 0 && (
          <div className="upload-queue" aria-label="Upload queue">
            {uploadQueue.map((item) => (
              <article className="upload-queue-row" key={item.id} aria-live="polite">
                <div className="upload-queue-copy">
                  <strong>{item.file.name}</strong>
                  <span className={`upload-queue-status is-${item.status}`}>
                    {item.status === 'queued' ? 'Queued' : item.status === 'uploading' ? 'Uploading' : item.status === 'processing' ? 'Processing' : item.status === 'ready' ? 'Ready' : 'Failed'}
                  </span>
                  {item.status === 'uploading' && (
                    <progress aria-label={`Uploading ${item.file.name}`} max={100} value={item.progress} />
                  )}
                  {item.status === 'processing' && <small>Waiting for document processing…</small>}
                  {item.error && <small className="document-processing-error">{item.error}</small>}
                </div>
                {item.retryable && (
                  <button className="button button-secondary upload-retry" onClick={() => onRetryUpload(item.id)} type="button">
                    Retry
                  </button>
                )}
              </article>
            ))}
          </div>
        )}
        {loading ? (
          <div className="loading-state">Loading your library…</div>
        ) : documents.length === 0 ? (
          <div className="empty-library">
            <div className="empty-art" aria-hidden="true"><span>▤</span><i>✦</i></div>
            <h3>Your first study session starts here</h3>
            <p>Upload a PDF to get started. Your materials stay private to your account.</p>
            <button className="button button-secondary" onClick={onUpload} type="button">
              Upload your first document
            </button>
            <small>PDF · up to 10 MB</small>
          </div>
        ) : (
          <div className="document-list">
            {documents.map((document) => (
              <article className="document-row" key={document.id}>
                <label className="document-select">
                  <input
                    checked={selectedIds.includes(document.id)}
                    disabled={document.processingStatus !== 'ready'}
                    onChange={() => onSelect(document.id)}
                    type="checkbox"
                  />
                  <span className={`file-icon ${document.contentType === 'application/pdf' ? 'file-pdf' : 'file-text'}`} aria-hidden="true">
                    {document.contentType === 'application/pdf' ? 'PDF' : document.filename.toLowerCase().endsWith('.md') ? 'MD' : 'TXT'}
                  </span>
                  <span className="document-copy">
                    <strong>{document.title}</strong>
                    <small>{document.filename} <span>·</span> {formatBytes(document.size)} <span>·</span> {formatDate(document.createdAt)} <span>·</span> {document.pageCount} {document.pageCount === 1 ? 'page' : 'pages'}</small>
                    {document.processingStatus === 'failed' && document.processingError && (
                      <small className="document-processing-error">{document.processingError}</small>
                    )}
                  </span>
                </label>
                <div className="document-actions">
                  {document.textTruncated && <span className="truncated-tag" title="Only the first part of this document is used">Long file</span>}
                  <span className={`processing-tag is-${document.processingStatus}`}>
                    {document.processingStatus === 'processing' ? 'Processing' : document.processingStatus === 'ready' ? 'Ready' : 'Failed'}
                  </span>
                  <button
                    aria-label={`Delete ${document.title}`}
                    className="icon-button"
                    disabled={deletingId === document.id}
                    onClick={() => onDelete(document)}
                    type="button"
                  >
                    {deletingId === document.id ? '…' : '×'}
                  </button>
                </div>
              </article>
            ))}
          </div>
        )}
      </section>
      <p className="privacy-note"><span aria-hidden="true">●</span> Stored in your account. Selected text is sent to Google Gemini when you use AI tools.</p>
    </>
  )
}

function ToolHeader({
  eyebrow,
  title,
  description,
  documents,
}: {
  eyebrow: string
  title: string
  description: string
  documents: StudyDocument[]
}) {
  return (
    <section className="page-intro tool-intro">
      <div>
        <p className="eyebrow">{eyebrow}</p>
        <h1>{title}</h1>
        <p className="page-description">{description}</p>
      </div>
      <span className="context-pill">{documents.length} {documents.length === 1 ? 'document' : 'documents'} selected</span>
    </section>
  )
}

function NoDocuments() {
  return (
    <div className="tool-empty">
      <span className="empty-icon" aria-hidden="true">▤</span>
      <h2>Select study materials</h2>
      <p>Choose one or more documents from My library to use this study tool.</p>
    </div>
  )
}

function ChatView({
  documents,
  selectedIds,
  userName,
}: {
  documents: StudyDocument[]
  selectedIds: string[]
  userName: string
}) {
  const [messages, setMessages] = useState<StudyMessage[]>([])
  const [question, setQuestion] = useState('')
  const [error, setError] = useState('')
  const [retryQuestion, setRetryQuestion] = useState('')
  const [sending, setSending] = useState(false)
  const transcriptRef = useRef<HTMLDivElement>(null)
  const questionInputRef = useRef<HTMLTextAreaElement>(null)
  const abortControllerRef = useRef<AbortController | null>(null)

  useEffect(() => {
    const transcript = transcriptRef.current
    if (transcript) transcript.scrollTo({ top: transcript.scrollHeight, behavior: 'smooth' })
  }, [messages])

  useEffect(() => {
    const input = questionInputRef.current
    if (!input) return
    input.style.height = 'auto'
    const styles = window.getComputedStyle(input)
    const lineHeight = Number.parseFloat(styles.lineHeight) || 24
    const maxHeight = lineHeight * 6
    input.style.height = `${Math.min(input.scrollHeight, maxHeight)}px`
    input.style.overflowY = input.scrollHeight > maxHeight ? 'auto' : 'hidden'
  }, [question])

  async function sendQuestion(trimmedQuestion: string, retrying = false) {
    if (!trimmedQuestion || !selectedIds.length || sending) return
    const previousMessages = messages
    const historyMessages = retrying
      && previousMessages.at(-1)?.role === 'assistant'
      && previousMessages.at(-2)?.role === 'user'
      && previousMessages.at(-2)?.content === trimmedQuestion
      ? previousMessages.slice(0, -2)
      : retrying
        && previousMessages.at(-1)?.role === 'user'
        && previousMessages.at(-1)?.content === trimmedQuestion
        ? previousMessages.slice(0, -1)
        : previousMessages
    const controller = new AbortController()
    abortControllerRef.current = controller
    setQuestion('')
    requestAnimationFrame(() => {
      questionInputRef.current?.focus()
      if (questionInputRef.current) questionInputRef.current.style.height = 'auto'
    })
    setError('')
    setRetryQuestion('')
    setSending(true)
    setMessages((current) => {
      const base =
        retrying &&
        current.at(-1)?.role === 'user' &&
        current.at(-1)?.content === trimmedQuestion
          ? current.slice(0, -1)
          : current
      return [
        ...base,
        { role: 'user', content: trimmedQuestion },
        { role: 'assistant', content: '', pending: true },
      ]
    })
    try {
      const result = await streamStudyQuestion(
        {
          documentIds: selectedIds,
          question: trimmedQuestion,
          history: historyMessages.slice(-6).map((message) => ({
            ...message,
            content: message.content.slice(0, 8_000),
          })),
        },
        (text) => {
          setMessages((current) =>
            current.map((message, index) =>
              index === current.length - 1 && message.role === 'assistant'
                ? { ...message, content: message.content + text, pending: false }
                : message,
            ),
          )
        },
        controller.signal,
      )
      setMessages((current) =>
        current.map((message, index) =>
          index === current.length - 1 && message.role === 'assistant'
            ? {
                ...message,
                content: result.answer,
                citations: result.citations,
                citationSections: result.citationSections,
                notFound: result.notFound,
                pending: false,
              }
            : message,
        ),
      )
    } catch (requestError: unknown) {
      const wasStopped = requestError instanceof Error && requestError.name === 'AbortError'
      if (!wasStopped) {
        setError(getErrorMessage(requestError))
        setRetryQuestion(trimmedQuestion)
      }
      setMessages((current) =>
        current.at(-1)?.role === 'assistant' ? current.slice(0, -1) : current,
      )
    } finally {
      if (abortControllerRef.current === controller) abortControllerRef.current = null
      setSending(false)
    }
  }

  function startNewChat() {
    abortControllerRef.current?.abort()
    abortControllerRef.current = null
    setMessages([])
    setQuestion('')
    setError('')
    setRetryQuestion('')
    setSending(false)
  }

  function regenerateLastAnswer() {
    const lastUserMessage = [...messages].reverse().find((message) => message.role === 'user')
    if (lastUserMessage) void sendQuestion(lastUserMessage.content, true)
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    void sendQuestion(question.trim())
  }

  return (
    <>
      <ToolHeader
        description="Ask questions and get explanations grounded in your own materials."
        documents={documents}
        eyebrow="LEARN WITH YOUR NOTES"
        title="Ask your notes"
      />
      {selectedIds.length === 0 ? <NoDocuments /> : (
        <>
        <div className="chat-action-bar">
          <button className="button button-secondary" onClick={startNewChat} type="button">New chat</button>
          {!sending && messages.at(-1)?.role === 'assistant' ? (
            <button className="button button-ghost" onClick={regenerateLastAnswer} type="button">Regenerate answer</button>
          ) : null}
        </div>
        <section className="panel chat-panel">
          <div className="chat-sources">
            <span className="source-label">USING</span>
            {documents.map((document) => (
              <span className="source-chip" id={`source-${document.id}`} key={document.id}>
                {document.title}
              </span>
            ))}
          </div>
          <div aria-live="polite" className="chat-transcript" ref={transcriptRef}>
            {messages.length === 0 ? (
              <div className="chat-welcome">
                <span className="welcome-spark" aria-hidden="true">✦</span>
                <h2>What would you like to understand?</h2>
                <p>Ask for a summary, an explanation, or help connecting ideas across your selected materials.</p>
                <div className="suggestion-list">
                  {['Summarize the key ideas', 'Explain a difficult concept', 'What should I remember?'].map((suggestion) => (
                    <button key={suggestion} onClick={() => setQuestion(suggestion)} type="button">{suggestion}<span aria-hidden="true">↗</span></button>
                  ))}
                </div>
              </div>
            ) : messages.map((message, index) => (
              <div className={`chat-message ${message.role}`} key={`${message.role}-${index}`}>
                <span className="message-avatar" aria-hidden="true">{message.role === 'assistant' ? '✦' : userName.slice(0, 1).toUpperCase() || 'Y'}</span>
                <div>
                  <span className="message-label">{message.role === 'assistant' ? 'Study Companion' : 'You'}</span>
                  {message.role === 'assistant' ? (
                    message.pending && !message.content ? (
                      <p className="assistant-pending" role="status">
                        <span aria-hidden="true" className="thinking-dots">
                          <span className="thinking-dot">•</span>
                          <span className="thinking-dot">•</span>
                          <span className="thinking-dot">•</span>
                        </span>
                        Thinking through your notes…
                      </p>
                    ) : (
                      <MarkdownAnswer source={message.content} />
                    )
                  ) : (
                    <p>{message.content}</p>
                  )}
                  {message.role === 'assistant' && message.citationSections?.length
                    ? message.citationSections.map((section) => (
                        <ChatCitationSources
                          citations={section.citations}
                          key={section.questionNumber}
                          label={`Question ${section.questionNumber} sources`}
                        />
                      ))
                    : message.role === 'assistant' && message.citations?.length
                      ? <ChatCitationSources citations={message.citations} label="Sources" />
                      : null}
                </div>
              </div>
            ))}
          </div>
          {error && (
            <div className="inline-error chat-retry-error" role="alert">
              <span>{error}</span>
              {retryQuestion && (
                <button
                  className="button button-secondary"
                  disabled={sending}
                  onClick={() => void sendQuestion(retryQuestion, true)}
                  type="button"
                >
                  Retry
                </button>
              )}
            </div>
          )}
          <form className="chat-composer" onSubmit={(event) => void handleSubmit(event)}>
            <label className="visually-hidden" htmlFor="study-question">Ask a question about your selected materials</label>
            <textarea
              aria-describedby="study-question-hint"
              aria-label="Ask a question about your selected materials"
              id="study-question"
              maxLength={2000}
              onKeyDown={(event) => {
                if (
                  event.key === 'Enter' &&
                  !event.shiftKey &&
                  !event.nativeEvent.isComposing
                ) {
                  event.preventDefault()
                  void sendQuestion(question.trim())
                }
              }}
              onChange={(event) => setQuestion(event.target.value)}
              placeholder="Ask a question about your notes…"
              ref={questionInputRef}
              rows={1}
              value={question}
            />
            <div className="composer-footer">
              <span id="study-question-hint">Enter to send · Shift+Enter for new line</span>
              <span className="composer-actions">
                {sending ? (
                  <button
                    aria-label="Stop generating answer"
                    className="button button-secondary composer-stop"
                    onClick={() => abortControllerRef.current?.abort()}
                    type="button"
                  >
                    Stop
                  </button>
                ) : (
                  <button
                    aria-label="Send question"
                    className="send-button"
                    disabled={!question.trim()}
                    type="submit"
                  >
                    ↑
                  </button>
                )}
              </span>
            </div>
          </form>
        </section>
        </>
      )}
    </>
  )
}

function QuizView({
  documents,
  selectedIds,
  defaultQuestionCount,
  retakeTopics,
  onAttemptSaved,
}: {
  documents: StudyDocument[]
  selectedIds: string[]
  defaultQuestionCount: 5 | 10 | 15
  retakeTopics: string[]
  onAttemptSaved: () => void
}) {
  const [questions, setQuestions] = useState<QuizQuestion[]>([])
  const [answers, setAnswers] = useState<Record<number, number>>({})
  const [checked, setChecked] = useState(false)
  const [currentIndex, setCurrentIndex] = useState(0)
  const [reviewMistakes, setReviewMistakes] = useState(false)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const [lastGenerationTopics, setLastGenerationTopics] = useState<string[] | undefined>()
  const [questionCount, setQuestionCount] = useState<5 | 10 | 15>(defaultQuestionCount)

  async function handleGenerate(topics?: string[]) {
    if (!selectedIds.length) return
    setLastGenerationTopics(topics)
    setError('')
    setLoading(true)
    setChecked(false)
    setCurrentIndex(0)
    setReviewMistakes(false)
    setAnswers({})
    try {
      setQuestions(await createQuiz(selectedIds, questionCount, topics))
    } catch (requestError: unknown) {
      setError(getErrorMessage(requestError))
    } finally {
      setLoading(false)
    }
  }

  const score = questions.reduce((total, question, index) =>
    total + Number(answers[index] === question.answerIndex), 0)
  const topicResults = [...questions.reduce((totals, question, index) => {
    const total = totals.get(question.topic) ?? { correct: 0, count: 0 }
    total.count += 1
    total.correct += Number(answers[index] === question.answerIndex)
    totals.set(question.topic, total)
    return totals
  }, new Map<string, { correct: number; count: number }>()).entries()]
  const weakQuizTopics = topicResults
    .filter(([, result]) => result.correct / result.count < 0.8)
    .map(([topic]) => topic)
  const currentQuestion = questions[currentIndex]
  const currentAnswer = answers[currentIndex]

  async function finishQuiz() {
    if (Object.keys(answers).length !== questions.length) return
    setError('')
    setLoading(true)
    try {
      await saveQuizAttempt({
        documentIds: selectedIds,
        answers: questions.map((question, index) => ({
          question: question.question,
          options: question.options,
          topic: question.topic,
          selectedIndex: answers[index] ?? -1,
          correctIndex: question.answerIndex,
          supportingChunkId: question.supportingChunkId,
          pageNumber: question.pageNumber,
        })),
      })
      setChecked(true)
      onAttemptSaved()
    } catch (requestError: unknown) {
      setError(getErrorMessage(requestError))
    } finally {
      setLoading(false)
    }
  }

  return (
    <>
      <ToolHeader
        description="Test your understanding with questions created from your selected materials."
        documents={documents}
        eyebrow="ACTIVE RECALL"
        title="Practice quiz"
      />
      {selectedIds.length === 0 ? <NoDocuments /> : (
        <section
          className="panel quiz-panel"
          onKeyDown={(event) => {
            if (!/^[1-4]$/.test(event.key) || checked || loading || !currentQuestion || currentAnswer !== undefined) return
            const target = event.target as HTMLElement
            if (target.tagName === 'SELECT' || target.tagName === 'TEXTAREA') return
            event.preventDefault()
            const choice = Number(event.key) - 1
            if (choice < currentQuestion.options.length) {
              setAnswers((current) => ({ ...current, [currentIndex]: choice }))
            }
          }}
        >
          <div className="quiz-toolbar">
            <div><span className="eyebrow">QUICK PRACTICE</span><h2>{questions.length ? 'Your quiz' : 'Ready when you are'}</h2><p>{questionCount} questions · multiple choice · instant explanations</p></div>
            <div className="quiz-toolbar-actions">
              <label className="quiz-count-select">
                Questions
                <select
                  disabled={loading}
                  onChange={(event) => setQuestionCount(Number(event.target.value) as 5 | 10 | 15)}
                  value={questionCount}
                >
                  <option value={5}>5</option>
                  <option value={10}>10</option>
                  <option value={15}>15</option>
                </select>
              </label>
              <button className="button button-primary" disabled={loading} onClick={() => void handleGenerate()} type="button">{loading ? 'Creating quiz…' : questions.length ? 'New quiz' : 'Create a quiz'}</button>
              {retakeTopics.length > 0 && (
                <button
                  className="button button-secondary"
                  disabled={loading}
                  onClick={() => void handleGenerate(retakeTopics)}
                  type="button"
                >
                  Retake quiz on weak topics
                </button>
              )}
            </div>
          </div>
          {error && (
            <div className="inline-error quiz-error" role="alert">
              <span>{error}</span>
              <button
                className="button button-secondary"
                disabled={loading}
                onClick={() => {
                  if (checked) void handleGenerate(lastGenerationTopics)
                  else if (Object.keys(answers).length === questions.length && questions.length > 0) void finishQuiz()
                  else void handleGenerate(lastGenerationTopics)
                }}
                type="button"
              >
                Retry
              </button>
            </div>
          )}
          {loading && <div className="loading-state">Building questions from your notes…</div>}
          {!loading && questions.length === 0 && (
            <div className="quiz-prompt"><span aria-hidden="true">✦</span><p>Your questions will be generated from the documents selected in My library.</p></div>
          )}
          {!loading && questions.length > 0 && (
            <>
              {checked ? (
                reviewMistakes ? (
                  <section className="quiz-review">
                    <div className="quiz-review-heading">
                      <h3>Mistakes to review</h3>
                      <button className="button button-secondary" onClick={() => setReviewMistakes(false)} type="button">Back to results</button>
                    </div>
                    {questions.map((item, index) => answers[index] === item.answerIndex ? null : (
                      <article className="quiz-mistake" key={`${index}-${item.question}`}>
                        <strong>{item.question}</strong>
                        <p>Your answer: {item.options[answers[index] ?? -1]}</p>
                        <p>Correct answer: {item.options[item.answerIndex]}</p>
                        <p>{item.explanation} <span>Source: page {item.pageNumber}</span></p>
                      </article>
                    ))}
                  </section>
                ) : (
                  <div className="quiz-results">
                    <div className="score-banner">
                      <div className="score-ring" role="img" aria-label={`Score ${score} out of ${questions.length}`}>
                        <strong>{Math.round(score / questions.length * 100)}%</strong>
                        <span>{score}/{questions.length}</span>
                      </div>
                      <div><strong>{score === questions.length ? 'Excellent recall!' : 'Nice work — keep building your recall.'}</strong><span>Your results are saved to your progress.</span></div>
                    </div>
                    <section className="topic-breakdown">
                      <h3>By topic</h3>
                      {topicResults.map(([topic, result]) => (
                        <div className="topic-breakdown-row" key={topic}>
                          <span>{topic}</span><strong>{result.correct}/{result.count}</strong>
                        </div>
                      ))}
                    </section>
                    <div className="quiz-result-actions">
                      <button className="button button-secondary" disabled={score === questions.length} onClick={() => setReviewMistakes(true)} type="button">Review mistakes</button>
                      {weakQuizTopics.length > 0 && <button className="button button-primary" disabled={loading} onClick={() => void handleGenerate(weakQuizTopics)} type="button">Retake weak topics</button>}
                    </div>
                  </div>
                )
              ) : currentQuestion && (
                <>
                  <div className="quiz-active-progress">
                    <p className="quiz-progress">Question {currentIndex + 1} of {questions.length}</p>
                    <progress aria-label="Quiz progress" max={questions.length} value={currentIndex + 1} />
                  </div>
                  <div className="question-list">
                    <fieldset className="question-card">
                      <legend><span className="question-number">QUESTION {String(currentIndex + 1).padStart(2, '0')}</span>{currentQuestion.question}</legend>
                      <div className="answer-options">
                        {currentQuestion.options.map((option, optionIndex) => {
                          const isCorrect = currentAnswer !== undefined && optionIndex === currentQuestion.answerIndex
                          const isIncorrect = currentAnswer === optionIndex && optionIndex !== currentQuestion.answerIndex
                          return (
                            <label className={`answer-option${currentAnswer === optionIndex ? ' is-selected' : ''}${isCorrect ? ' is-correct' : ''}${isIncorrect ? ' is-incorrect' : ''}`} key={option}>
                              <input
                                checked={currentAnswer === optionIndex}
                                disabled={currentAnswer !== undefined}
                                name={`question-${currentIndex}`}
                                onChange={() => setAnswers((current) => ({ ...current, [currentIndex]: optionIndex }))}
                                type="radio"
                              />
                              <span className="option-marker">{String.fromCharCode(65 + optionIndex)}</span>
                              <span>{option}</span>
                            </label>
                          )
                        })}
                      </div>
                      {currentAnswer !== undefined && (
                        <p className={`answer-explanation ${currentAnswer === currentQuestion.answerIndex ? 'correct-text' : ''}`}>
                          <strong>{currentAnswer === currentQuestion.answerIndex ? 'Correct.' : 'Review this one.'}</strong> {currentQuestion.explanation}
                          <span className="quiz-source-page">Source: page {currentQuestion.pageNumber}</span>
                        </p>
                      )}
                    </fieldset>
                  </div>
                  <div className="quiz-question-actions">
                    <button className="button button-secondary" disabled={currentIndex === 0} onClick={() => setCurrentIndex((index) => index - 1)} type="button">Previous</button>
                    {currentIndex < questions.length - 1 ? (
                      <button className="button button-primary" disabled={currentAnswer === undefined} onClick={() => setCurrentIndex((index) => index + 1)} type="button">Next question</button>
                    ) : (
                      <button className="button button-primary" disabled={Object.keys(answers).length !== questions.length || loading} onClick={() => void finishQuiz()} type="button">{loading ? 'Saving results…' : 'Finish quiz'}</button>
                    )}
                  </div>
                </>
              )}
            </>
          )}
        </section>
      )}
    </>
  )
}

function ProgressView({
  documents,
  error,
  loading,
  onRetry,
  onPractice,
  onRetake,
  topics,
}: {
  documents: StudyDocument[]
  error: string
  loading: boolean
  onRetry: () => void
  onPractice: (topic: WeakTopic) => void
  onRetake: (topics: WeakTopic[]) => void
  topics: WeakTopic[]
}) {
  const [selectedDocumentId, setSelectedDocumentId] = useState('all')
  const availableDocuments = documents.filter(
    (document) => document.processingStatus === 'ready',
  )
  const visibleTopics = selectedDocumentId === 'all'
    ? topics
    : topics.filter((topic) => topic.documentId === selectedDocumentId)
  const weakTopics = visibleTopics
    .filter((topic) => topic.accuracy < 0.8)
    .sort(
      (left, right) =>
        left.accuracy - right.accuracy || right.incorrect - left.incorrect,
    )
  const strongTopics = visibleTopics
    .filter((topic) => topic.accuracy >= 0.8)
    .sort((left, right) => right.accuracy - left.accuracy)

  const renderTopics = (items: WeakTopic[]) => (
    <div className="weak-topic-list">
      {items.map((topic) => (
        <article className="weak-topic-row" key={`${topic.documentId}-${topic.topic}`}>
          <div className="weak-topic-copy">
            <strong>{topic.topic}</strong>
            <small>{topic.documentTitle}</small>
            <small>{topic.correct} correct · {topic.incorrect} incorrect · {topic.attempts} attempts</small>
            <div className={`weak-topic-meter ${topic.accuracy < 0.5 ? 'is-danger' : topic.accuracy < 0.8 ? 'is-warning' : 'is-strong'}`}>
              <span style={{ width: `${Math.round(topic.accuracy * 100)}%` }} />
            </div>
          </div>
          <div className="weak-topic-actions">
            <div className="weak-topic-score"><strong>{Math.round(topic.accuracy * 100)}%</strong><span>accuracy</span></div>
            <button className="button button-secondary" onClick={() => onPractice(topic)} type="button">Practice this topic</button>
          </div>
        </article>
      ))}
    </div>
  )

  return (
    <>
      <section className="page-intro tool-intro">
        <div>
          <p className="eyebrow">LEARNING INSIGHTS</p>
          <h1>Weak topics</h1>
          <p className="page-description">Review topics that need another pass based on your saved quiz results.</p>
        </div>
      </section>
      <section className="panel weak-topic-panel">
        <div className="weak-topic-toolbar">
          <label htmlFor="weak-topic-document-filter">Document
            <select
              id="weak-topic-document-filter"
              onChange={(event) => setSelectedDocumentId(event.target.value)}
              value={selectedDocumentId}
            >
              <option value="all">All documents</option>
              {availableDocuments.map((document) => (
                <option key={document.id} value={document.id}>{document.title}</option>
              ))}
            </select>
          </label>
          {weakTopics.length > 0 && (
            <button
              className="button button-secondary"
              onClick={() => onRetake(weakTopics)}
              type="button"
            >
              Retake quiz on weak topics
            </button>
          )}
        </div>
        {loading ? (
          <div className="loading-state">Loading your progress…</div>
        ) : error ? (
          <div className="schedule-empty" role="alert">
            <p>{error}</p>
            <button className="button button-secondary" onClick={onRetry} type="button">Retry</button>
          </div>
        ) : visibleTopics.length === 0 ? (
          <div className="schedule-empty"><span aria-hidden="true">↗</span><p>{selectedDocumentId === 'all' ? 'No quiz results yet. Complete and save a quiz to start tracking your progress.' : 'No quiz results for this document yet. Complete and save a quiz to start tracking progress.'}</p></div>
        ) : (
          <>
            {weakTopics.length > 0 ? (
              <section className="weak-topic-section" aria-label="Topics needing practice">
                <h2>Needs practice</h2>
                {renderTopics(weakTopics)}
              </section>
            ) : (
              <div className="weak-topic-empty">No topics are below 80% accuracy. Keep it up!</div>
            )}
            {strongTopics.length > 0 && (
              <details className="strong-topic-details">
                <summary>Strong topics ({strongTopics.length})</summary>
                {renderTopics(strongTopics)}
              </details>
            )}
          </>
        )}
      </section>
    </>
  )
}

function PlanView({
  documents,
  selectedIds,
  defaultDays,
  defaultMinutesPerDay,
  weakTopics,
}: {
  documents: StudyDocument[]
  selectedIds: string[]
  defaultDays: number
  defaultMinutesPerDay: number
  weakTopics: WeakTopic[]
}) {
  const [plans, setPlans] = useState<RevisionPlan[]>([])
  const [activePlanId, setActivePlanId] = useState('')
  const [days, setDays] = useState(defaultDays)
  const [minutesPerDay, setMinutesPerDay] = useState(defaultMinutesPerDay)
  const [loading, setLoading] = useState(false)
  const [plansLoading, setPlansLoading] = useState(true)
  const [error, setError] = useState('')
  const [plansLoadError, setPlansLoadError] = useState('')
  const [completedTasks, setCompletedTasks] = useState<Record<string, string[]>>(
    readCompletedPlanTasks,
  )

  useEffect(() => {
    localStorage.setItem('study-plan-completed-tasks', JSON.stringify(completedTasks))
  }, [completedTasks])

  const loadPlans = useCallback(async () => {
    setPlansLoadError('')
    setPlansLoading(true)
    try {
      setPlans(await fetchRevisionPlans())
    } catch (requestError: unknown) {
      setPlansLoadError(getErrorMessage(requestError))
    } finally {
      setPlansLoading(false)
    }
  }, [])

  useEffect(() => {
    void fetchRevisionPlans()
      .then(setPlans)
      .catch((requestError: unknown) => setPlansLoadError(getErrorMessage(requestError)))
      .finally(() => setPlansLoading(false))
  }, [])

  const activePlan = plans.find((plan) => plan.id === activePlanId) ?? plans[0]
  const planTaskKey = (day: number, activityIndex: number) => `${day}:${activityIndex}`
  const activePlanTasks = activePlan ? completedTasks[activePlan.id] ?? [] : []
  const totalPlanTasks = activePlan?.schedule.reduce(
    (total, day) => total + day.activities.length,
    0,
  ) ?? 0
  const completedPlanTaskCount = activePlanTasks.length

  function toggleTask(planId: string, task: string) {
    setCompletedTasks((current) => {
      const currentTasks = current[planId] ?? []
      const nextTasks = currentTasks.includes(task)
        ? currentTasks.filter((item) => item !== task)
        : [...currentTasks, task]
      return { ...current, [planId]: nextTasks }
    })
  }

  async function handleGenerate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!selectedIds.length) return
    setError('')
    setLoading(true)
    try {
      const plan = await createRevisionPlan({ documentIds: selectedIds, days, minutesPerDay })
      setPlans((current) => [plan, ...current])
      setActivePlanId(plan.id)
    } catch (requestError: unknown) {
      setError(getErrorMessage(requestError))
    } finally {
      setLoading(false)
    }
  }

  return (
    <>
      <ToolHeader
        description="Build a realistic day-by-day revision routine from the materials you choose."
        documents={documents}
        eyebrow="MAKE IT STICK"
        title="Revision plan"
      />
      {selectedIds.length === 0 ? <NoDocuments /> : (
        <div className="plan-layout">
          <section className="panel plan-builder">
            <div className="panel-heading"><div><h2>Set your pace</h2><p>We’ll organize your selected materials into focused sessions.</p></div></div>
            <form className="plan-form" onSubmit={(event) => void handleGenerate(event)}>
              <label>Revision period
                <span className="input-with-suffix"><input max={30} min={1} onChange={(event) => setDays(Number(event.target.value))} type="number" value={days} /><span>days</span></span>
              </label>
              <label>Available study time
                <span className="input-with-suffix"><input max={180} min={15} onChange={(event) => setMinutesPerDay(Number(event.target.value))} step={15} type="number" value={minutesPerDay} /><span>min / day</span></span>
              </label>
              <p className="plan-helper">Short, consistent sessions make revision easier to maintain.</p>
              {error && (
                <div className="inline-error plan-error" role="alert">
                  <span>{error}</span>
                  <button className="button button-secondary" disabled={loading} type="submit">Retry</button>
                </div>
              )}
              <button className="button button-primary" disabled={loading || plansLoading} type="submit">{loading ? 'Building your plan…' : 'Create revision plan'}</button>
            </form>
          </section>
          <section className="panel schedule-panel">
            <div className="panel-heading"><div><h2>{activePlan?.title ?? 'Your schedule'}</h2><p>{activePlan ? `${activePlan.minutesPerDay} minutes per day · ${activePlan.schedule.length} days` : 'Your personalized schedule will appear here.'}</p></div></div>
            {plansLoading ? <div className="loading-state">Loading saved plans…</div> : plansLoadError ? (
              <div className="schedule-empty" role="alert">
                <p>{plansLoadError}</p>
                <button className="button button-secondary" onClick={() => void loadPlans()} type="button">Retry</button>
              </div>
            ) : activePlan ? (
              <>
              <div className="plan-completion">
                <span>{completedPlanTaskCount} of {totalPlanTasks} study tasks complete</span>
                <progress aria-label="Revision plan task progress" max={Math.max(totalPlanTasks, 1)} value={completedPlanTaskCount} />
              </div>
              <div className="schedule-list">
                {activePlan.schedule.map((item) => (
                  <details
                    className={`schedule-day${weakTopics.some((topic) => item.focus.toLowerCase().includes(topic.topic.toLowerCase())) ? ' is-weak-focus' : ''}`}
                    key={`${activePlan.id}-${item.day}`}
                  >
                    <summary>
                      <div className="day-marker"><span>DAY</span><strong>{String(item.day).padStart(2, '0')}</strong></div>
                      <div className="schedule-copy">
                        <strong>{item.focus}</strong>
                        {weakTopics.some((topic) => item.focus.toLowerCase().includes(topic.topic.toLowerCase())) && <small className="weak-focus-label">Needs practice</small>}
                        {item.focusMinutes && <small>{item.focusMinutes} focused minutes</small>}
                        <small>{item.activities.filter((_activity, index) => activePlanTasks.includes(planTaskKey(item.day, index))).length} of {item.activities.length} tasks complete</small>
                      </div>
                      <span className="schedule-expand" aria-hidden="true">⌄</span>
                    </summary>
                    <ul className="schedule-tasks">
                      {item.activities.map((activity, index) => {
                        const taskKey = planTaskKey(item.day, index)
                        const checkedTask = activePlanTasks.includes(taskKey)
                        return (
                          <li key={taskKey}>
                            <label className={checkedTask ? 'is-complete' : ''}>
                              <input
                                checked={checkedTask}
                                onChange={() => toggleTask(activePlan.id, taskKey)}
                                type="checkbox"
                              />
                              <span>{activity}</span>
                            </label>
                          </li>
                        )
                      })}
                    </ul>
                  </details>
                ))}
              </div>
              </>
            ) : (
              <div className="schedule-empty"><span aria-hidden="true">◷</span><p>Your study schedule will show here after you create one.</p></div>
            )}
            {plans.length > 1 && (
              <details className="saved-plan-picker">
                <summary>Earlier plans ({plans.length - 1})</summary>
                <div className="saved-plan-list" role="list">
                  {plans.filter((plan) => plan.id !== activePlan?.id).map((plan) => (
                    <button
                      aria-pressed={activePlan?.id === plan.id}
                      key={plan.id}
                      onClick={() => setActivePlanId(plan.id)}
                      type="button"
                    >
                      <span>{plan.title}</span><small>{formatDate(plan.createdAt)}</small>
                    </button>
                  ))}
                </div>
              </details>
            )}
          </section>
        </div>
      )}
    </>
  )
}
