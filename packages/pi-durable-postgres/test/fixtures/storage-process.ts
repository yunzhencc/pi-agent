import type { EntryId, EntryRecord, Seq, StorageWrite } from '@earendil-works/pi-durable'
import process from 'node:process'
import { BACKGROUND_CONTEXT as context } from '@earendil-works/chord/context'
import { ROOT_CONVERSATION_ID } from '@earendil-works/pi-durable'
import { openPostgresStorage } from '@yunzhen/pi-durable-postgres'
import pg from 'pg'

const pool = new pg.Pool({ connectionString: process.env.TEST_PROCESS_DATABASE_URL })
const namespace = 'multi-process'

process.on('message', async ({ key, action }: { key: string, action: 'initial' | 'continue' | 'inspect' | 'stop' }) => {
  try {
    if (action === 'stop') {
      await pool.end()
      process.disconnect?.()
      return
    }
    const storage = await openPostgresStorage({ pool, namespace, storageKey: key })
    try {
      const root = await storage.conversation(ROOT_CONVERSATION_ID, context)
      const readEntries = async (): Promise<Array<Pick<EntryRecord, 'id' | 'kind' | 'data'> & { seq: Seq }>> => {
        const { items } = await storage.scanEntries(
          { conversationId: ROOT_CONVERSATION_ID, order: 'ascending' },
          10,
          undefined,
          context,
        )
        return Promise.all(items.map(async ({ id, kind, data }) => ({
          id,
          kind,
          data,
          seq: (await storage.entry(id, context))!.commitSeq,
        })))
      }
      const before = root
        ? await readEntries()
        : []
      const receipts: number[][] = []
      let reservedId: number | undefined
      if (action !== 'inspect') {
        const batches: StorageWrite[][] = []
        const id = await storage.mintId<EntryId>()
        const entry = {
          id,
          conversationId: ROOT_CONVERSATION_ID,
          kind: 'note',
          data: key,
        }
        if (action === 'initial') {
          batches.push([
            {
              type: 'conversation',
              value: { id: ROOT_CONVERSATION_ID },
            },
            { type: 'entry', value: entry },
          ])
          const nextId = await storage.mintId<EntryId>()
          batches.push([
            {
              type: 'entry',
              value: { ...entry, id: nextId },
            },
          ])
        }
        else {
          batches.push([
            {
              type: 'entry',
              value: { ...entry, data: `${key}:continued` },
            },
          ])
        }
        const result = await storage.commit(batches, (index, seq) => receipts.push([index, seq]), context)
        if (result.kind !== 'stored')
          throw new Error('Commit unexpectedly refused')
        if (action === 'initial' && key === 'alpha')
          reservedId = await storage.mintId<EntryId>()
      }
      process.send?.({
        pid: process.pid,
        before,
        after: await readEntries(),
        receipts,
        reservedId,
      })
    }
    finally {
      await storage.close(context)
    }
  }
  catch (error) {
    process.send?.({
      error: error instanceof Error
        ? error.stack
        : String(error),
    })
    process.exitCode = 1
  }
})
