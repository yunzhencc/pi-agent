import type { AbstractAgent } from '@ag-ui/client'
import type { EditorView } from '@tiptap/pm/view'
import type { JSONContent } from '@tiptap/react'
import type { ComposerDraft } from '../lib/composer-drafts'
import type { ConversationRun } from './conversation-run'
import type { CreationMode } from './creation-mode'
import type { ArtifactPreview } from './generation-presentation'
import type { StudioState } from './studio-state'
import type { ConversationHistory, GenerationDetails, StudioCatalogs } from '@/shared/api'
import type { GenerationJob } from '@/shared/api/generation-job'
import type { ImageSettings, VideoMode, VideoModelId, VideoSettings } from '@/shared/model'
import { useCopilotKit } from '@copilotkit/react-core/v2'
import { useAgent } from '@copilotkit/react-core/v2/headless'
import Placeholder from '@tiptap/extension-placeholder'
import { EditorState, Selection } from '@tiptap/pm/state'
import { useEditor } from '@tiptap/react'
import StarterKit from '@tiptap/starter-kit'
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react'
import { create } from 'zustand'
import { maxGenerationReferences, validVideoSource } from '@/shared/api'
import { findCatalogModel, modelSelectionKey } from '@/shared/api/catalogs'
import { normalizeImageSettings, normalizeVideoSettings, selectVideoMode, videoCapabilities, videoModeOptions, videoSubmitRestriction } from '@/shared/model'
import { requestAutomaticTitle } from '../api/automatic-title'
import { HistoryError, historyRequest } from '../api/history'
import { mediaJobPending, requestMedia, requestMediaJob, waitForMediaJob } from '../api/media'
import { appendComposerInput, clearComposerDocument, composerInputLimit, deleteComposerDrafts, deleteComposerInputs, draftDocument, forgetGenerationDraft, readComposerDraft, readComposerInputs, rememberGenerationDraft, settleGenerationDraft, writeComposerDraft } from '../lib/composer-drafts'
import { agentPrompt, generationDocument, generationPrompt, InlineDocument, InlineReference, inlineReferences, inlineSourceVideos, InlineVideo, PendingAttachment, promptText, referenceNode, sourceVideoNode } from '../lib/inline-reference'
import { uploadReferences } from '../lib/upload-references'
import { modeKeys } from './creation-mode'
import { useConversationHistory } from './use-conversation-history'
import { useThreadList } from './use-thread-list'

const useComposer = create<{ hasText: boolean, references: string[], sourceVideos: string[] }>(() => ({ hasText: false, references: [], sourceVideos: [] }))

function quoteRestriction(mode: CreationMode, model: VideoModelId, busy: boolean): string | undefined {
  if (busy)
    return '任务处理中'
  if (mode === 'agent')
    return '生成模式下可引用图片'
  if (mode === 'video' && !videoCapabilities(model).modes.includes('reference'))
    return '切换到支持参考图的视频模型后可引用图片'
}

function videoQuoteRestriction(mode: CreationMode, model: VideoModelId, busy: boolean, videoCount: number): string | undefined {
  const { maxVideoReferences } = videoCapabilities(model)
  if (mode !== 'video' || !maxVideoReferences)
    return '请选择支持视频输入的模型'
  if (busy)
    return '任务处理中'
  if (videoCount >= maxVideoReferences)
    return `最多添加 ${maxVideoReferences} 段视频`
}

function sessionIdFromUrl(): string | null {
  return new URLSearchParams(window.location.search).get('sessionId') || null
}

function historyDraftMode(id: string): CreationMode {
  const state = window.history.state
  return state?.draftThreadId === id && modeKeys.includes(state.draftMode)
    ? state.draftMode
    : 'agent'
}

function validateAgentSelection(configured: boolean, model: { acceptsImages: boolean } | undefined, hasImages: boolean): string | undefined {
  if (configured && !model)
    return '请选择已启用的文本模型。'
  if (hasImages && !model?.acceptsImages)
    return '此对话包含参考图，请切换到支持图片的 Agent 模型。'
}

function filterAgentImageModels(hasImages: boolean, agentCatalog: StudioCatalogs['agent']): StudioCatalogs['agent'] {
  if (!hasImages || !agentCatalog)
    return null
  return {
    ...agentCatalog,
    models: agentCatalog.models.filter(model => model.acceptsImages),
  }
}

export function useStudioConversation(catalogs: StudioCatalogs): StudioState {
  const [selectedModels, setSelectedModels] = useState<Partial<Record<CreationMode, string>>>({})
  const { agent, isReady } = useAgent({ agentId: 'default' })
  const { copilotkit } = useCopilotKit()
  const [threadId, setThreadId] = useState<string>(() => sessionIdFromUrl() ?? window.history.state?.draftThreadId ?? crypto.randomUUID())
  const [isDraftThread, setIsDraftThread] = useState(() => !sessionIdFromUrl())
  const draftThreads = useRef(new Set<string>(sessionIdFromUrl()
    ? []
    : [threadId]))
  const activeThread = useRef(threadId)
  const activeDraft = useRef<{ key: string, value: ComposerDraft } | null>(null)
  const inputHistory = useRef<{ threadId: string, entries: JSONContent[] } | null>(null)
  const browsingInputs = useRef<{ draft: EditorState, entries: JSONContent[], index: number } | null>(null)
  const [restoredDraftKey, setRestoredDraftKey] = useState<string>()
  const manualTitles = useRef(new Set<string>())
  const runs = useRef(new Map<string, ConversationRun>())
  const mediaPolls = useRef(new Map<string, AbortController>())
  const mediaLifecycle = useRef<AbortController>(null)
  const [restoredMediaThread, setRestoredMediaThread] = useState<string>()
  const [conversationRuns, setConversationRuns] = useState<ReadonlyMap<string, ConversationRun>>(() => new Map())
  const activeRun = conversationRuns.get(threadId)
  const historyKey = `${threadId}:${activeRun?.revision ?? 0}`
  const [restoredHistory, setRestoredHistory] = useState<string>()
  const [visibleHistoryThread, setVisibleHistoryThread] = useState<string>()
  const { threads, setThreads, pageStatus, nextCursor, loadMore, removeThread } = useThreadList()
  const [openedTitle, setOpenedTitle] = useState<{ id: string, title: string }>()
  const conversationTitle = threads.find(thread => thread.id === threadId)?.title
    ?? (openedTitle?.id === threadId
      ? openedTitle.title
      : '新对话')
  const historyRestored = restoredHistory === historyKey
  const showingHistory = visibleHistoryThread === threadId
  const [navigationBusy, setNavigationBusy] = useState(false)
  const upload = useRef<AbortController | null>(null)
  const [uploading, setUploading] = useState(false)
  useEffect(() => () => upload.current?.abort(), [])
  const busy = uploading || navigationBusy || activeRun?.pending === true
  const [error, setError] = useState('')
  const hasText = useComposer(state => state.hasText)
  const [draftMode, setDraftMode] = useState<CreationMode>(() => historyDraftMode(threadId))
  const [savedMode, setSavedMode] = useState<CreationMode | null>(null)
  const mode = savedMode ?? draftMode
  const draftKey = `${threadId}:${mode}`
  const mediaRestored = restoredMediaThread === threadId
  const restored = historyRestored && mediaRestored && restoredDraftKey === draftKey
  const modelCatalog = catalogs[mode]
  const agentModel = findCatalogModel(catalogs.agent?.models ?? [], selectedModels.agent ?? catalogs.agent?.defaultId)
  const imageModel = findCatalogModel(catalogs.image.models, selectedModels.image ?? catalogs.image.defaultId)
  const selectedVideoModel = findCatalogModel(catalogs.video.models, selectedModels.video ?? catalogs.video.defaultId)
  const model = { agent: agentModel, image: imageModel, video: selectedVideoModel }[mode]
  const [imageDraft, setImageSettings] = useState<Partial<ImageSettings>>({})
  const imageSettings = imageModel && normalizeImageSettings(imageModel.capabilities, imageDraft)
  const videoModel = selectedVideoModel?.id ?? 'alibaba/wan-3.0-prime'
  const references = useComposer(state => state.references)
  const sourceVideos = useComposer(state => state.sourceVideos)
  const { maxImageReferences, maxVideoReferences } = videoCapabilities(videoModel)
  const imageReferenceLimit = mode === 'video'
    ? maxImageReferences
    : maxGenerationReferences
  const [preferredVideoModes, setPreferredVideoModes] = useState<Record<string, VideoMode | undefined>>({})
  const preferredVideoMode = preferredVideoModes[threadId]
  function setPreferredVideoMode(value?: VideoMode): void {
    setPreferredVideoModes(previous => ({ ...previous, [threadId]: value }))
  }
  const videoMode = selectVideoMode(videoModel, references.length, sourceVideos.length, preferredVideoMode)
  const [videoDraft, setVideoSettings] = useState<Partial<VideoSettings>>({})
  const videoSettings = normalizeVideoSettings(videoModel, videoDraft)
  const [artifactPreview, setArtifactPreview] = useState<ArtifactPreview>()
  const artifactTrigger = useRef<HTMLButtonElement>(null)
  const { historyMessages, generations, older, olderStatus, firstItemIndex, loadOlder, resetOlder, installHistory }
    = useConversationHistory(threadId, restored, activeThread)
  const resetOlderRequest = useEffectEvent(resetOlder)
  const installLatestHistory = useEffectEvent(installHistory)
  const operating = useRef(false)
  const editor = useEditor({
    extensions: [
      StarterKit.configure({
        heading: false,
        blockquote: false,
        codeBlock: false,
        horizontalRule: false,
        bulletList: false,
        orderedList: false,
      }),
      InlineReference.configure({
        sessionId: () => activeThread.current,
      }),
      InlineVideo.configure({
        sessionId: () => activeThread.current,
      }),
      InlineDocument,
      PendingAttachment.configure({
        cancel: () => upload.current?.abort(),
      }),
      Placeholder.configure({ placeholder: '描述你的想法，开始创作' }),
    ],
    immediatelyRender: false,
    editorProps: {
      attributes: {
        'aria-label': '创作提示词',
        'role': 'textbox',
        'aria-multiline': 'true',
        'class': 'box-border min-h-[50px] ms-[5px] me-4 rounded-lg text-sm/6 caret-[#f1f1f2] outline-none select-text [@media(max-width:540px)]:wrap-anywhere',
      },
      handleKeyDown: (view, event) => {
        if (event.isComposing || view.composing || event.keyCode === 229)
          return false
        if (navigateInputs(view, event))
          return true
        if (event.key !== 'Enter' || event.shiftKey || event.altKey) {
          return false
        }
        if (!event.repeat)
          view.dom.closest('form')?.requestSubmit()
        return true
      },
    },
    onCreate: () => useComposer.setState({ hasText: false, references: [], sourceVideos: [] }),
    onUpdate: ({ editor, transaction }) => {
      const document = editor.getJSON()
      useComposer.setState({
        hasText: Boolean(promptText(editor)),
        references: inlineReferences(editor),
        sourceVideos: inlineSourceVideos(document),
      })
      if (transaction.getMeta('composerInputHistory'))
        return
      browsingInputs.current = null
      const draft = activeDraft.current
      if (draft) {
        const next = draftDocument(document)
        if (JSON.stringify(next) !== JSON.stringify(draft.value.document))
          saveDraft(draft.key, { ...draft.value, document: next })
      }
    },
  })

  function navigateInputs(view: EditorView, event: KeyboardEvent): boolean {
    const { key } = event
    if ((key !== 'ArrowUp' && key !== 'ArrowDown' && key !== 'Escape')
      || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey
      || !view.editable || upload.current) {
      return false
    }

    const history = inputHistory.current
    if (history?.threadId !== activeThread.current || !history.entries.length)
      return false

    const { selection } = view.state
    if (!selection.empty && key !== 'Escape')
      return false

    let cursor = browsingInputs.current
    if (!cursor) {
      if (key !== 'ArrowUp' || !selection.eq(Selection.atStart(view.state.doc)))
        return false
      cursor = { draft: view.state, entries: history.entries, index: history.entries.length }
      browsingInputs.current = cursor
    }

    const index = key === 'Escape'
      ? cursor.entries.length
      : cursor.index + (key === 'ArrowUp'
        ? -1
        : 1)
    if (index < 0)
      return true
    const restoring = index === cursor.entries.length
    const document = restoring
      ? cursor.draft.doc
      : view.state.schema.nodeFromJSON(cursor.entries[index])
    const transaction = view.state.tr.replaceWith(0, view.state.doc.content.size, document.content)
    transaction.setSelection(restoring
      ? Selection.fromJSON(transaction.doc, cursor.draft.selection.toJSON())
      : Selection.atEnd(transaction.doc))
    transaction.setMeta('composerInputHistory', true).setMeta('addToHistory', false)
    cursor.index = index
    view.dispatch(transaction.scrollIntoView())
    if (restoring) {
      browsingInputs.current = null
      view.updateState(cursor.draft)
    }
    return true
  }

  useLayoutEffect(() => {
    editor?.setEditable(restored && !navigationBusy, false)
  }, [editor, navigationBusy, restored])

  function saveDraft(key: string, value: ComposerDraft): void {
    activeDraft.current = { key, value }
    const message = '无法保存本地草稿。'
    void writeComposerDraft(key, value).then(() => {
      if (activeDraft.current?.key === key) {
        setError(error => error === message
          ? ''
          : error)
      }
    }).catch(() => {
      if (activeDraft.current?.key === key)
        setError(message)
    })
  }

  async function restoreDraft(id: string, nextMode: CreationMode, isCurrent = () => true): Promise<boolean> {
    if (!editor)
      return false
    const key = `${id}:${nextMode}`
    let value: ComposerDraft = {}
    const history = nextMode === 'agent'
      ? readComposerInputs(id).catch(() => [])
      : []
    try {
      value = await readComposerDraft(key) ?? {}
    }
    catch {
      if (isCurrent() && activeThread.current === id)
        setError('无法读取本地草稿。')
    }
    const entries = await history
    if (!isCurrent() || activeThread.current !== id || editor.isDestroyed)
      return false
    inputHistory.current = nextMode === 'agent'
      ? { threadId: id, entries }
      : null
    browsingInputs.current = null
    activeDraft.current = null
    const { schema, plugins } = editor.state
    editor.view.updateState(EditorState.create({ schema, plugins }))
    useComposer.setState({ hasText: false, references: [], sourceVideos: [] })
    editor.chain()
      .setContent(value.document ?? '')
      .setMeta('addToHistory', false)
      .run()
    setSelectedModels(previous => ({ ...previous, [nextMode]: value.model }))
    if (nextMode === 'image')
      setImageSettings(value.image ?? {})
    if (nextMode === 'video') {
      setVideoSettings(value.video ?? {})
      setPreferredVideoModes(previous => ({ ...previous, [id]: value.videoMode }))
    }
    activeDraft.current = { key, value }
    setRestoredDraftKey(key)
    return true
  }

  const restoreCurrentDraft = useEffectEvent(restoreDraft)
  useEffect(() => {
    if (!historyRestored || !mediaRestored || !editor || activeDraft.current?.key === draftKey)
      return
    let current = true
    void restoreCurrentDraft(threadId, mode, () => current)
    return () => {
      current = false
    }
  }, [
    draftKey,
    editor,
    historyRestored,
    mediaRestored,
    mode,
    threadId,
  ])

  const persistSettings = useEffectEvent(() => {
    const draft = activeDraft.current
    if (!draft || draft.key !== draftKey || restoredDraftKey !== draftKey)
      return
    const value: ComposerDraft = {
      document: draft.value.document,
      model: selectedModels[mode],
      ...(mode === 'image' && { image: imageDraft }),
      ...(mode === 'video' && { video: videoDraft, videoMode: preferredVideoMode }),
    }
    if (JSON.stringify(value) !== JSON.stringify(draft.value))
      saveDraft(draftKey, value)
  })
  useEffect(() => {
    persistSettings()
  }, [
    draftKey,
    restoredDraftKey,
    mode,
    selectedModels,
    imageDraft,
    videoDraft,
    preferredVideoMode,
  ])

  const persistDraftRoute = useEffectEvent(() => {
    if (isDraftThread && activeThread.current === threadId)
      writeThreadUrl(threadId, 'replace')
  })
  useEffect(() => {
    persistDraftRoute()
  }, [threadId, draftMode, isDraftThread])

  const recoverDeletedThread = useEffectEvent((id: string) => {
    if (activeThread.current === id)
      forgetThread(id)
  })

  useEffect(() => {
    if (!isReady)
      return
    let active = true
    resetOlderRequest()
    void historyRequest('GET', threadId, undefined, {})
      .then(response => response.json() as Promise<ConversationHistory>)
      .then(({ messages, mode, generations, before, title }) => {
        if (active) {
          if (messages.length > 0)
            publishThread(threadId)
          installLatestHistory({
            messages,
            generations,
            before,
          }, threadId)
          setOpenedTitle({ id: threadId, title: title ?? '新对话' })
          setSavedMode(mode)
          setVisibleHistoryThread(threadId)
          setRestoredHistory(historyKey)
        }
      })
      .catch((cause) => {
        if (!active)
          return
        if (cause instanceof HistoryError && cause.status === 410)
          recoverDeletedThread(threadId)
        else
          setError('无法读取本地对话，请刷新页面重试。')
      })
    return () => {
      active = false
    }
  }, [historyKey, isReady, threadId])

  const agentHasImages = mode === 'agent' && (references.length > 0 || historyMessages.some(message => message.references?.length))
  const agentSendError = validateAgentSelection(Boolean(catalogs.agent), agentModel, agentHasImages)
  const availableModels = filterAgentImageModels(agentHasImages, catalogs.agent) ?? modelCatalog
  const quoteUnavailable = quoteRestriction(mode, videoModel, busy || !restored)
  const visibleGeneration = showingHistory ? activeRun?.generation : undefined
  const showStartLayout = isDraftThread && !activeRun?.generation

  async function recoverMode(): Promise<void> {
    await historyRequest('GET', threadId, undefined, {})
      .then(response => response.json() as Promise<ConversationHistory>)
      .then(({ mode }) => {
        if (threadId === activeThread.current)
          setSavedMode(mode)
      })
      .catch(() => {})
  }

  async function changeMode(nextMode: CreationMode): Promise<boolean> {
    if (!restored || upload.current || operating.current || runs.current.get(threadId)?.pending)
      return false
    if (mode === nextMode)
      return true
    if (savedMode === 'agent' || (savedMode !== null && nextMode === 'agent'))
      return false
    operating.current = true
    setNavigationBusy(true)
    setError('')
    try {
      if (savedMode !== null)
        await historyRequest('PUT', threadId, { mode: nextMode })
      if (!await restoreDraft(threadId, nextMode))
        return false
      if (savedMode === null)
        setDraftMode(nextMode)
      else
        setSavedMode(nextMode)
      return true
    }
    catch (cause) {
      setError(cause instanceof Error
        ? cause.message
        : '切换创作模式失败，请重试。')
      await recoverMode()
      return false
    }
    finally {
      operating.current = false
      setNavigationBusy(false)
    }
  }

  function selectModel(id: string): void {
    setSelectedModels(items => ({ ...items, [mode]: id }))
    if (mode === 'image') {
      const selected = findCatalogModel(catalogs.image.models, id)
      if (selected)
        setImageSettings(previous => normalizeImageSettings(selected.capabilities, previous))
    }
    if (mode === 'video') {
      const selected = findCatalogModel(catalogs.video.models, id)
      if (selected)
        setVideoSettings(previous => normalizeVideoSettings(selected.id, previous))
    }
  }

  function rememberThread(id: string, prompt: string): void {
    setThreads((items) => {
      const existing = items.find(item => item.id === id)
      return [
        existing ?? {
          id,
          title: openedTitle?.id === id && historyMessages.length > 0
            ? openedTitle.title
            : prompt.replace(/\s+/g, ' ').slice(0, 60),
        },
        ...items.filter(item => item.id !== id),
      ]
    })
  }

  function updateRun(id: string, run: ConversationRun): void {
    runs.current.set(id, run)
    setConversationRuns(new Map(runs.current))
  }

  useEffect(() => {
    const polls = mediaPolls.current
    const lifecycle = new AbortController()
    mediaLifecycle.current = lifecycle
    return () => {
      lifecycle.abort()
      for (const controller of polls.values())
        controller.abort()
      polls.clear()
    }
  }, [])

  async function finishMediaJob(id: string, job: GenerationJob, signal: AbortSignal): Promise<void> {
    const run = runs.current.get(id)
    if (run?.mediaJobId === job.id && !run.pending)
      return
    const completed = job.status === 'completed'
    const cleared = await settleGenerationDraft(id, job.id, completed).catch(() => undefined)
    if (signal.aborted || runs.current.get(id) !== run)
      return
    if (cleared && editor && !editor.isDestroyed && activeDraft.current?.key === cleared.key
      && JSON.stringify(draftDocument(editor.getJSON())) === JSON.stringify(cleared.document)) {
      editor.commands.clearContent()
    }
    updateRun(id, {
      mode: job.generation.input.mode,
      generation: completed ? undefined : job.generation,
      mediaJobId: job.id,
      mediaJobStatus: job.status,
      pending: false,
      revision: (run?.revision ?? 0) + 1,
      error: completed
        ? undefined
        : job.error ?? (job.status === 'unknown'
          ? '无法确认供应商是否已受理任务，请先检查供应商记录。'
          : '生成失败，请重试。'),
    })
  }

  function watchMediaJob(id: string, jobId: string, generation: GenerationDetails, status: GenerationJob['status'] = 'queued'): void {
    if (mediaPolls.current.has(id))
      return
    const controller = new AbortController()
    mediaPolls.current.set(id, controller)
    updateRun(id, {
      mode: generation.input.mode,
      generation,
      mediaJobId: jobId,
      mediaJobStatus: status,
      pending: true,
      revision: runs.current.get(id)?.revision ?? 0,
    })
    void waitForMediaJob(id, jobId, controller.signal, (job) => {
      const run = runs.current.get(id)
      if (run?.mediaJobId === job.id && run.mediaJobStatus !== job.status)
        updateRun(id, { ...run, mediaJobStatus: job.status, generation: job.generation })
    }).then(async (job) => {
      if (controller.signal.aborted)
        return
      await finishMediaJob(id, job ?? {
        id: jobId,
        generation,
        status: 'unknown',
        error: '无法找到之前提交的生成任务。',
      }, controller.signal)
    }).catch(() => {}).finally(() => {
      if (mediaPolls.current.get(id) === controller)
        mediaPolls.current.delete(id)
    })
  }

  const restoreMediaJobs = useEffectEvent(async (id: string, signal: AbortSignal) => {
    try {
      const job = await requestMediaJob(id, signal)
      if (signal.aborted || !job || mediaPolls.current.has(id) || runs.current.get(id)?.pending)
        return
      if (draftThreads.current.has(id)) {
        rememberThread(id, job.generation.input.prompt)
        publishThread(id)
      }
      if (mediaJobPending(job.status)) {
        watchMediaJob(id, job.id, job.generation, job.status)
      }
      else {
        await finishMediaJob(id, job, signal)
      }
    }
    catch {
      if (!signal.aborted)
        setError('暂时无法读取生成任务状态。')
    }
    finally {
      if (!signal.aborted)
        setRestoredMediaThread(id)
    }
  })
  useEffect(() => {
    if (!editor)
      return
    const controller = new AbortController()
    void restoreMediaJobs(threadId, controller.signal)
    return () => controller.abort()
  }, [editor, threadId])

  function clearSubmittedDraft(submitted: JSONContent | undefined): void {
    if (!submitted)
      return
    if (editor && activeDraft.current?.key === draftKey && JSON.stringify(editor.getJSON()) === JSON.stringify(submitted))
      editor.commands.clearContent()
    else
      void clearComposerDocument(draftKey, submitted).catch(() => {})
  }

  function quoteImage(file: string): void {
    if (!editor || !restored || busy)
      return
    const files = inlineReferences(editor)
    if (files.includes(file)) {
      editor.commands.focus()
      return
    }
    if (files.length >= imageReferenceLimit) {
      setError(`最多引用 ${imageReferenceLimit} 张图片。`)
      return
    }
    setError('')
    editor.chain().focus().setTextSelection(editor.state.selection.to).insertContent(referenceNode(file)).run()
  }

  const videoQuoteUnavailable = videoQuoteRestriction(mode, videoModel, busy || !restored, sourceVideos.length)

  function addSourceVideo(source: string): void {
    if (!editor || videoQuoteUnavailable)
      return
    if (!validVideoSource(source)) {
      setError('请输入有效的 HTTP(S) 视频链接。')
      return
    }
    setError('')
    editor.chain().focus().setTextSelection(editor.state.selection.to).insertContent(sourceVideoNode(source)).run()
  }

  async function addLocalFiles(files: File[]): Promise<void> {
    if (!files.length || !editor || upload.current || busy || !restored || (mode !== 'agent' && quoteUnavailable)) {
      return
    }
    const controller = new AbortController()
    upload.current = controller
    setUploading(true)
    setError('')
    try {
      await uploadReferences(editor, files, threadId, mode, controller, mode === 'video'
        ? maxVideoReferences
        : 0, imageReferenceLimit)
    }
    catch (cause) {
      if (!controller.signal.aborted) {
        setError(cause instanceof Error
          ? cause.message
          : '附件上传失败。')
      }
    }
    finally {
      if (upload.current === controller) {
        upload.current = null
        setUploading(false)
      }
    }
  }

  function currentGeneration(generationMode: 'image' | 'video'): GenerationDetails | undefined {
    const selected = generationMode === 'image'
      ? imageModel
      : selectedVideoModel
    if (!selected || !editor)
      return
    const content = generationPrompt(editor.getJSON())
    const model = selected.id
    const modelName = selected.name
    if (generationMode === 'video' && videoMode) {
      return {
        modelName,
        input: {
          mode: generationMode,
          ...content,
          model,
          provider: selected.provider,
          settings: videoSettings,
          videoMode,
          ...(sourceVideos.length && { sourceVideos }),
        },
      }
    }
    if (generationMode === 'image' && imageSettings) {
      return {
        modelName,
        input: {
          mode: generationMode,
          ...content,
          model,
          provider: selected.provider,
          settings: imageSettings,
        },
      }
    }
  }

  async function sendMedia(generation: GenerationDetails, clearDraft: boolean): Promise<void> {
    if (runs.current.get(threadId)?.pending)
      return
    const submittedDraft = editor?.getJSON()
    const { mode, prompt } = generation.input
    const signal = mediaLifecycle.current?.signal
    const revision = runs.current.get(threadId)?.revision ?? 0
    updateRun(threadId, {
      mode,
      pending: true,
      revision,
      generation,
    })
    setError('')
    try {
      const jobId = await requestMedia(threadId, generation.input)
      if (clearDraft && submittedDraft)
        await rememberGenerationDraft(threadId, jobId, draftKey, submittedDraft).catch(() => {})
      if (signal?.aborted)
        return
      rememberThread(threadId, prompt)
      publishThread(threadId)
      watchMediaJob(threadId, jobId, generation)
    }
    catch (cause) {
      if (signal?.aborted)
        return
      const job = signal && await requestMediaJob(threadId, signal).catch(() => null)
      if (signal?.aborted)
        return
      if (job && mediaJobPending(job.status)) {
        rememberThread(threadId, job.generation.input.prompt)
        publishThread(threadId)
        watchMediaJob(threadId, job.id, job.generation, job.status)
        return
      }
      updateRun(threadId, {
        mode,
        pending: false,
        revision,
        error: cause instanceof Error
          ? cause.message
          : '生成失败，请重试。',
        generation,
      })
    }
  }

  async function editGeneration({ input }: GenerationDetails): Promise<void> {
    if (!await changeMode(input.mode) || activeThread.current !== threadId)
      return
    setSelectedModels(items => ({
      ...items,
      [input.mode]: modelSelectionKey({ id: input.model, provider: input.provider }),
    }))
    if (input.mode === 'image')
      setImageSettings(input.settings)
    else
      setVideoSettings(input.settings)
    setPreferredVideoMode(input.mode === 'video'
      ? input.videoMode
      : undefined)
    editor?.commands.setContent(generationDocument(input))
    editor?.commands.focus('end')
  }

  async function retryGeneration(generation: GenerationDetails): Promise<void> {
    if (await changeMode(generation.input.mode) && activeThread.current === threadId)
      await sendMedia(generation, false)
  }

  function requestTitle(id: string, messageId: string): void {
    void requestAutomaticTitle(id, messageId).then((title) => {
      if (title !== undefined && !manualTitles.current.has(id)) {
        setThreads(items => items.map(item => item.id === id
          ? { ...item, title }
          : item))
      }
    }).catch(() => {})
  }

  async function sendAgent(): Promise<void> {
    if (!editor)
      return
    const submittedDraft = editor.getJSON()
    const { prompt: content, documentPositions, documentAttachments, ...attachments } = agentPrompt(submittedDraft)
    const revision = runs.current.get(threadId)?.revision ?? 0
    const run = { mode: 'agent', pending: true, revision } as const
    updateRun(threadId, run)
    rememberThread(threadId, content)
    setError('')
    let error: string | undefined
    try {
      // Keep the runtime transport but isolate message and run state per conversation.
      const sessionAgent: AbstractAgent = agent.clone()
      sessionAgent.threadId = threadId
      const context = older === null
        ? historyMessages
        : (await (await historyRequest('GET', threadId)).json() as ConversationHistory).messages
      sessionAgent.setMessages(context)
      const previousIds = new Set(context.map(message => message.id))
      const user = {
        id: crypto.randomUUID(),
        role: 'user',
        content,
        ...attachments,
        ...(documentAttachments.length > 0 && {
          documents: documentAttachments.map(document => document.id),
          documentPositions,
        }),
      } as const
      await historyRequest('POST', threadId, user)
      const input = draftDocument(submittedDraft)
      const history = inputHistory.current
      if (history?.threadId === threadId)
        history.entries = [...history.entries, input].slice(-composerInputLimit)
      void appendComposerInput(threadId, input).catch(() => {})
      publishThread(threadId)
      clearSubmittedDraft(submittedDraft)
      if (catalogs.agent && !context.some(message => message.role === 'user'))
        requestTitle(threadId, user.id)

      const submittedUser = { ...user, documentAttachments }
      sessionAgent.addMessage(submittedUser)
      updateRun(threadId, {
        ...run,
        messages: sessionAgent.messages.filter(message => !previousIds.has(message.id)),
      })
      const subscription = sessionAgent.subscribe({
        onMessagesChanged: ({ messages }) => updateRun(threadId, {
          ...(runs.current.get(threadId) ?? run),
          messages: messages.filter(message => !previousIds.has(message.id)),
        }),
        onCustomEvent: ({ event }) => {
          const { status, query } = event.value ?? {}
          if (event.name === 'read_web_page' && (status === 'started' || status === 'finished')) {
            updateRun(threadId, {
              ...(runs.current.get(threadId) ?? run),
              readingWebPage: status === 'started',
            })
            return
          }
          if (event.name !== 'web_search')
            return
          if (status !== 'finished' && (status !== 'started' || typeof query !== 'string'))
            return
          updateRun(threadId, {
            ...(runs.current.get(threadId) ?? run),
            searchQuery: status === 'started'
              ? query
              : undefined,
          })
        },
        onRunFailed: ({ error: cause }) => { error = cause.message },
        onRunErrorEvent: ({ event }) => { error = event.message },
      })
      try {
        await copilotkit.runAgent({
          agent: sessionAgent,
          forwardedProps: { modelId: model?.id },
        })
      }
      finally {
        subscription.unsubscribe()
        for (const message of sessionAgent.messages) {
          if (message.role === 'assistant' && message.content?.trim() && !previousIds.has(message.id))
            await historyRequest('POST', threadId, { id: message.id, role: 'assistant', content: message.content })
        }
      }
    }
    catch (cause) {
      error = cause instanceof Error
        ? cause.message
        : '生成失败，请重试。'
    }
    finally {
      updateRun(threadId, {
        mode: 'agent',
        pending: false,
        revision: revision + 1,
        error,
      })
    }
  }

  async function send(): Promise<void> {
    const content = editor && promptText(editor)
    if (!content || !restored || upload.current || operating.current || runs.current.get(threadId)?.pending)
      return
    if (mode !== 'video' && inlineSourceVideos(editor.getJSON()).length) {
      setError('请移除源视频，或切换到视频生成。')
      return
    }
    if (mode === 'agent') {
      if (agentSendError) {
        setError(agentSendError)
        return
      }
      await sendAgent()
    }
    else {
      if (!model) {
        setError('请选择可用的生成模型。')
        return
      }
      const restriction = mode === 'video' && videoMode && videoSubmitRestriction(videoMode, sourceVideos.length)
      if (restriction) {
        setError(restriction)
        return
      }
      const generation = currentGeneration(mode)
      if (generation)
        await sendMedia(generation, true)
    }
  }

  function closeArtifact(restoreFocus = true): void {
    setArtifactPreview(undefined)
    if (restoreFocus)
      requestAnimationFrame(() => artifactTrigger.current?.focus())
  }

  function writeThreadUrl(id: string, navigation: 'push' | 'replace'): void {
    const url = new URL(window.location.href)
    const state = { ...window.history.state }
    if (draftThreads.current.has(id)) {
      url.searchParams.delete('sessionId')
      state.draftThreadId = id
      state.draftMode = id === threadId
        ? draftMode
        : 'agent'
    }
    else {
      url.searchParams.set('sessionId', id)
      delete state.draftThreadId
      delete state.draftMode
    }
    if (navigation === 'push')
      window.history.pushState(state, '', url)
    else
      window.history.replaceState(state, '', url)
  }

  function publishThread(id: string): void {
    if (draftThreads.current.delete(id) && id === activeThread.current) {
      setIsDraftThread(false)
      writeThreadUrl(id, 'replace')
    }
  }

  function newThread(navigation: 'push' | 'replace' = 'push'): void {
    if (navigation === 'push' && operating.current)
      return
    const id = crypto.randomUUID()
    draftThreads.current.add(id)
    selectThread(id, navigation)
  }

  function selectThread(id: string, navigation: 'push' | 'replace' | 'pop' = 'push'): void {
    if (id === activeThread.current || (navigation === 'push' && operating.current))
      return
    if (navigation === 'push' && !sessionIdFromUrl() && !window.history.state?.draftThreadId)
      writeThreadUrl(activeThread.current, 'replace')
    upload.current?.abort()
    upload.current = null
    setUploading(false)
    closeArtifact(false)
    setError('')
    activeDraft.current = null
    inputHistory.current = null
    browsingInputs.current = null
    setRestoredDraftKey(undefined)
    setRestoredMediaThread(undefined)
    activeThread.current = id
    setSavedMode(null)
    setDraftMode(navigation === 'pop'
      ? historyDraftMode(id)
      : 'agent')
    editor?.commands.clearContent()
    if (navigation !== 'pop')
      writeThreadUrl(id, navigation)
    setRestoredHistory(undefined)
    setThreadId(id)
    setIsDraftThread(draftThreads.current.has(id))
  }

  const restoreNavigation = useEffectEvent(() => {
    const sessionId = sessionIdFromUrl()
    if (sessionId) {
      selectThread(sessionId, 'pop')
    }
    else {
      const id: string = window.history.state?.draftThreadId ?? crypto.randomUUID()
      draftThreads.current.add(id)
      selectThread(id, 'pop')
    }
  })

  useEffect(() => {
    window.addEventListener('popstate', restoreNavigation)
    return () => window.removeEventListener('popstate', restoreNavigation)
  }, [])

  async function renameThread(id: string, title: string): Promise<void> {
    const response = await historyRequest('PATCH', id, { title })
    const saved: { title: string } = await response.json()
    manualTitles.current.add(id)
    setThreads(items => items.map(item => item.id === id
      ? { ...item, title: saved.title }
      : item))
  }

  function forgetThread(id: string): void {
    if (id === activeThread.current)
      newThread('replace')
    draftThreads.current.delete(id)
    void deleteComposerDrafts(modeKeys.map(mode => `${id}:${mode}`)).catch(() => {})
    void deleteComposerInputs(id).catch(() => {})
    void forgetGenerationDraft(id).catch(() => {})
    manualTitles.current.delete(id)
    runs.current.delete(id)
    setConversationRuns(new Map(runs.current))
    removeThread(id)
  }

  async function deleteThread(id: string): Promise<void> {
    if (runs.current.get(id)?.pending)
      throw new Error('任务进行中，请在完成后删除对话。')
    try {
      await historyRequest('DELETE', id)
    }
    catch (cause) {
      // A failed first submission can leave a sidebar row without a saved conversation.
      if (!(cause instanceof HistoryError && cause.status === 404))
        throw cause
    }
    forgetThread(id)
  }

  return {
    title: conversationTitle,
    showStartLayout,
    sidebar: {
      threads,
      pageStatus,
      nextCursor,
      onLoadMore: loadMore,
      current: threadId,
      title: conversationTitle,
      busy: navigationBusy,
      running: conversationRuns,
      onSelect: selectThread,
      onRename: renameThread,
      onDelete: deleteThread,
      onNew: newThread,
    },
    timeline: {
      threadId,
      historyMessages,
      activeRun,
      generations,
      pagination: {
        older,
        olderStatus,
        firstItemIndex,
        loadOlder,
      },
      showingHistory,
      showStartLayout,
      inert: !!artifactPreview,
      disabled: busy || !restored,
      error,
      quoteUnavailable,
      onPreview(preview: ArtifactPreview, trigger: HTMLButtonElement) {
        artifactTrigger.current = trigger
        setArtifactPreview(preview)
      },
      quoteImage,
      quoteVideo: addSourceVideo,
      videoQuoteUnavailable,
      editGeneration,
      retryGeneration,
    },
    composer: {
      editor,
      mode,
      savedMode,
      restored,
      busy,
      hasText,
      inert: !!artifactPreview,
      error: error || (!visibleGeneration
        ? activeRun?.error
        : undefined),
      referenceCount: references.length,
      modelCatalog: availableModels,
      model,
      image: imageModel && imageSettings
        ? { capabilities: imageModel.capabilities, settings: imageSettings, onChange: setImageSettings }
        : undefined,
      video: {
        model: videoModel,
        settings: videoSettings,
        onChange: setVideoSettings,
        mode: videoMode,
        modes: videoModeOptions(videoModel, references.length, sourceVideos.length),
        selectMode: setPreferredVideoMode,
        maxImageReferences,
        maxVideoReferences,
        videoCount: sourceVideos.length,
      },
      changeMode,
      selectModel,
      addLocalFiles,
      send,
    },
    artifact: artifactPreview
      ? {
          preview: artifactPreview,
          onSelect: (index: number) => setArtifactPreview({ ...artifactPreview, index }),
          onClose: () => closeArtifact(),
        }
      : undefined,
  }
}
