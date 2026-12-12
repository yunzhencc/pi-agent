import type { JSONContent } from '@tiptap/react'
import type { ImageSettings, VideoMode, VideoSettings } from '@/shared/model'
import { pendingAttachmentName } from './inline-reference'

export interface ComposerDraft {
  document?: JSONContent
  model?: string
  image?: Partial<ImageSettings>
  video?: Partial<VideoSettings>
  videoMode?: VideoMode
}

interface StoredDraft extends ComposerDraft {
  key: string
  updatedAt: number
}

interface StoredComposerInput {
  threadId: string
  document: JSONContent
}

interface SubmittedGenerationDraft {
  threadId: string
  key: string
  document: JSONContent
}

export const composerInputLimit = 50

const storeName = 'drafts'
const inputStoreName = 'inputs'
const submittedDraftStoreName = 'submittedGenerationDrafts'
const threadIndexName = 'threadId'
const retention = 30 * 24 * 60 * 60 * 1000
let database: Promise<IDBDatabase> | undefined

function openComposerDatabase(): Promise<IDBDatabase> {
  database ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('pi-ai-adapters-studio', 5)
    request.onupgradeneeded = (event) => {
      const db = request.result
      const store = db.objectStoreNames.contains(storeName)
        ? request.transaction!.objectStore(storeName)
        : db.createObjectStore(storeName, { keyPath: 'key' })
      if (!store.indexNames.contains('updatedAt'))
        store.createIndex('updatedAt', 'updatedAt')
      if (event.oldVersion > 0 && event.oldVersion < 3)
        migrateDraftModels(store)
      if (event.oldVersion < 4) {
        const inputs = db.createObjectStore(inputStoreName, { autoIncrement: true })
        inputs.createIndex(threadIndexName, 'threadId')
      }
      if (event.oldVersion < 5)
        db.createObjectStore(submittedDraftStoreName).createIndex(threadIndexName, 'threadId')
    }
    request.onsuccess = () => {
      const db = request.result
      db.onversionchange = () => {
        db.close()
        database = undefined
      }
      resolve(db)
    }
    request.onerror = () => reject(request.error)
  }).catch((error: unknown) => {
    database = undefined
    throw error
  })
  return database
}

function migrateDraftModels(store: IDBObjectStore): void {
  const oldPrefix = 'modelink-volcengine:'
  const request = store.openCursor()
  request.onsuccess = () => {
    const cursor = request.result
    if (!cursor)
      return
    const draft = cursor.value as StoredDraft
    if (typeof draft.model === 'string' && draft.model.startsWith(oldPrefix))
      cursor.update({ ...draft, model: `qiniu-volcengine:${draft.model.slice(oldPrefix.length)}` })
    cursor.continue()
  }
}

export function draftDocument(node: JSONContent): JSONContent {
  if (!node.content)
    return node
  return {
    ...node,
    content: node.content
      .filter(child => child.type !== pendingAttachmentName && !(child.type === 'text' && !child.text?.replaceAll('\u200B', '')))
      .map(draftDocument),
  }
}

export async function readComposerDraft(key: string): Promise<ComposerDraft | undefined> {
  const db = await openComposerDatabase()
  return new Promise((resolve, reject) => {
    const request = db.transaction(storeName).objectStore(storeName).get(key)
    request.onsuccess = () => {
      const draft = request.result as StoredDraft | undefined
      resolve(draft && Date.now() - draft.updatedAt < retention
        ? draft
        : undefined)
    }
    request.onerror = () => reject(request.error)
  })
}

async function updateStore(name: string, update: (store: IDBObjectStore) => void): Promise<void> {
  const db = await openComposerDatabase()
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(name, 'readwrite')
    transaction.oncomplete = () => resolve()
    transaction.onabort = () => reject(transaction.error)
    try {
      update(transaction.objectStore(name))
    }
    catch (error) {
      transaction.abort()
      reject(error)
    }
  })
}

export function writeComposerDraft(key: string, draft: ComposerDraft): Promise<void> {
  return updateStore(storeName, (store) => {
    const updatedAt = Date.now()
    store.put({ ...draft, key, updatedAt } satisfies StoredDraft)
    let retained = 0
    const request = store.index('updatedAt').openKeyCursor(null, 'prev')
    request.onsuccess = () => {
      const cursor = request.result
      if (!cursor)
        return
      if (++retained > 100 || updatedAt - Number(cursor.key) >= retention)
        store.delete(cursor.primaryKey)
      cursor.continue()
    }
  })
}

export function clearComposerDocument(key: string, submitted: JSONContent): Promise<void> {
  return updateStore(storeName, (store) => {
    const request = store.get(key)
    request.onsuccess = () => {
      const draft = request.result as StoredDraft | undefined
      if (draft && JSON.stringify(draft.document) === JSON.stringify(draftDocument(submitted))) {
        store.put({
          ...draft,
          document: undefined,
          updatedAt: Date.now(),
        })
      }
    }
  })
}

export function deleteComposerDrafts(keys: string[]): Promise<void> {
  return updateStore(storeName, (store) => {
    for (const key of keys)
      store.delete(key)
  })
}

export function rememberGenerationDraft(threadId: string, jobId: string, key: string, document: JSONContent): Promise<void> {
  return updateStore(submittedDraftStoreName, (store) => {
    store.put({
      threadId,
      key,
      document: draftDocument(document),
    } satisfies SubmittedGenerationDraft, jobId)
  })
}

export function forgetGenerationDraft(threadId: string): Promise<void> {
  return updateStore(submittedDraftStoreName, (store) => {
    const request = store.index(threadIndexName).getAllKeys(threadId)
    request.onsuccess = () => {
      for (const key of request.result)
        store.delete(key)
    }
  })
}

export async function settleGenerationDraft(threadId: string, jobId: string, completed: boolean): Promise<SubmittedGenerationDraft | undefined> {
  const db = await openComposerDatabase()
  return new Promise((resolve, reject) => {
    const transaction = db.transaction([storeName, submittedDraftStoreName], 'readwrite')
    const submissions = transaction.objectStore(submittedDraftStoreName)
    const drafts = transaction.objectStore(storeName)
    let cleared: SubmittedGenerationDraft | undefined
    transaction.oncomplete = () => resolve(cleared)
    transaction.onabort = () => reject(transaction.error)
    const submission = submissions.get(jobId)
    submission.onsuccess = () => {
      const submitted = submission.result as SubmittedGenerationDraft | undefined
      if (submitted?.threadId !== threadId)
        return
      submissions.delete(jobId)
      if (!completed)
        return
      const request = drafts.get(submitted.key)
      request.onsuccess = () => {
        const draft = request.result as StoredDraft | undefined
        if (draft && JSON.stringify(draft.document) === JSON.stringify(submitted.document)) {
          cleared = submitted
          drafts.put({
            ...draft,
            document: undefined,
            updatedAt: Date.now(),
          })
        }
      }
    }
  })
}

export async function readComposerInputs(threadId: string): Promise<JSONContent[]> {
  const db = await openComposerDatabase()
  return new Promise((resolve, reject) => {
    const inputs = db.transaction(inputStoreName).objectStore(inputStoreName)
    const request = inputs.index(threadIndexName).getAll(threadId)
    request.onsuccess = () => resolve((request.result as StoredComposerInput[]).map(input => input.document))
    request.onerror = () => reject(request.error)
  })
}

export function appendComposerInput(threadId: string, document: JSONContent): Promise<void> {
  return updateStore(inputStoreName, (store) => {
    store.add({
      threadId,
      document: draftDocument(document),
    } satisfies StoredComposerInput)
    const request = store.index(threadIndexName).getAllKeys(threadId)
    request.onsuccess = () => {
      const keys = request.result
      for (const key of keys.slice(0, Math.max(0, keys.length - composerInputLimit)))
        store.delete(key)
    }
  })
}

export function deleteComposerInputs(threadId: string): Promise<void> {
  return updateStore(inputStoreName, (store) => {
    const request = store.index(threadIndexName).getAllKeys(threadId)
    request.onsuccess = () => {
      for (const key of request.result)
        store.delete(key)
    }
  })
}
