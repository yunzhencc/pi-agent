import type { JSX } from 'react'
import { ActionIcon, Button, Drawer, Group, Modal, PasswordInput, Select, Skeleton, Stack, TextInput, Tooltip } from '@mantine/core'
import { useForm } from '@mantine/form'
import { useEffect, useState } from 'react'
import alibabaCloudLogo from './alibabacloud-color.svg'
import { ConsoleLayout } from './console-layout'
import qiniuLogo from './qiniu-color.svg'
import tencentCloudLogo from './tencentcloud-color.svg'
import volcengineLogo from './volcengine-color.svg'

const vendors = {
  tos: {
    title: '火山 TOS',
    color: '#78a5ff',
    logo: volcengineLogo,
    region: 'cn-beijing',
    endpoint: 'https://tos-s3-cn-beijing.volces.com',
    bucket: 'studio-media',
  },
  oss: {
    title: '阿里 OSS',
    color: '#ff985b',
    logo: alibabaCloudLogo,
    region: 'cn-hangzhou',
    endpoint: 'https://s3.oss-cn-hangzhou.aliyuncs.com',
    bucket: 'studio-media',
  },
  cos: {
    title: '腾讯 COS',
    color: '#79b5ff',
    logo: tencentCloudLogo,
    region: 'ap-guangzhou',
    endpoint: 'https://cos.ap-guangzhou.myqcloud.com',
    bucket: 'studio-media-1250000000',
  },
  kodo: {
    title: '七牛 Kodo',
    color: '#73d3e6',
    logo: qiniuLogo,
    region: 'cn-east-1',
    endpoint: 'https://s3.cn-east-1.qiniucs.com',
    bucket: 'S3 空间名',
  },
} as const

type Provider = keyof typeof vendors

interface StorageFields {
  provider: Provider
  name: string
  bucket: string
  region: string
  endpoint: string
}

type StorageFormValues = Omit<StorageFields, 'provider'> & {
  accessKeyId: string
  secretAccessKey: string
}

interface StorageItem extends StorageFields {
  hasCredentials: boolean
  status: 'untested' | 'passed' | 'failed'
  isDefault: boolean
  testMessage?: string
}

const providers = Object.keys(vendors) as Provider[]
const statusLabels = { untested: '未验证', passed: '连接正常', failed: '连接失败' }

async function requestStorage<T>(method: string, data?: object, provider?: Provider): Promise<T> {
  const query = provider
    ? `?provider=${provider}`
    : ''
  const response = await fetch(`/api/storage-configs${query}`, {
    method,
    ...(data && {
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    }),
  })
  const result = await response.json().catch(() => null)
  if (!response.ok || !result)
    throw new Error(result?.error ?? '无法访问对象存储配置。')
  return result
}

function StorageMark({ provider, compact = false }: { provider: Provider, compact?: boolean }): JSX.Element {
  const vendor = vendors[provider]
  return (
    <span
      aria-hidden="true"
      className={`grid shrink-0 place-items-center ${compact ? 'size-6 rounded-md' : 'size-9 rounded-lg'}`}
      style={{ backgroundColor: `color-mix(in srgb, ${vendor.color} 13%, transparent)` }}
    >
      <img src={vendor.logo} alt="" className={compact ? 'size-4' : 'size-6'} />
    </span>
  )
}

function CardActions({ item, busy, onEdit, onDelete, onTest }: {
  item: StorageItem
  busy: boolean
  onEdit: () => void
  onDelete: () => void
  onTest: () => void
}): JSX.Element {
  const actionClass = 'rounded-md! enabled:hover:bg-white/10!'
  return (
    <Group className="absolute top-2 right-2" gap={3} wrap="nowrap">
      <Tooltip label="编辑">
        <ActionIcon className={actionClass} variant="subtle" color="gray" size={25} disabled={busy} aria-label={`编辑 ${item.name}`} onClick={onEdit}>
          <svg aria-hidden="true" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7"><path d="m14 6 4 4M5 19l4-.7L20 7l-4-4L5.7 14.8Z" /></svg>
        </ActionIcon>
      </Tooltip>
      <Tooltip label="测试连接">
        <ActionIcon className={actionClass} variant="subtle" color="gray" size={25} disabled={busy} aria-label={`测试连接 ${item.name}`} onClick={onTest}>
          <svg aria-hidden="true" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
            <path d="M9 7h6v5a3 3 0 0 1-6 0V7Zm1-4v4m4-4v4m-2 8v6" />
          </svg>
        </ActionIcon>
      </Tooltip>
      <Tooltip label="删除">
        <ActionIcon className={actionClass} variant="subtle" color="gray" size={25} disabled={busy} aria-label={`删除 ${item.name}`} onClick={onDelete}>
          <svg aria-hidden="true" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
            <path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5m4-5v5" />
          </svg>
        </ActionIcon>
      </Tooltip>
    </Group>
  )
}

export function StorageConsole(): JSX.Element {
  const [items, setItems] = useState<StorageItem[]>([])
  const [ready, setReady] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [choosing, setChoosing] = useState(false)
  const [providerChoice, setProviderChoice] = useState<string | null>(null)
  const [draft, setDraft] = useState<StorageFields>()
  const [removal, setRemoval] = useState<StorageItem>()
  const [busy, setBusy] = useState(false)
  const [testing, setTesting] = useState<Provider>()
  const [error, setError] = useState('')
  const [formError, setFormError] = useState('')
  const loading = !ready && !error
  const available = providers.filter(provider => !items.some(item => item.provider === provider))
  const editing = items.find(item => item.provider === draft?.provider)
  const form = useForm<StorageFormValues>({
    mode: 'uncontrolled',
    initialValues: {
      name: '',
      bucket: '',
      region: '',
      endpoint: '',
      accessKeyId: '',
      secretAccessKey: '',
    },
    validate: {
      name: value => value.trim()
        ? null
        : '请输入配置名称',
      bucket: value => value.trim()
        ? null
        : '请输入存储桶名称',
      region: value => /^[a-z0-9-]{1,48}$/.test(value.trim())
        ? null
        : '请输入有效的地域，例如 cn-beijing',
      endpoint: (value) => {
        const url = URL.parse(value.trim())
        return url?.protocol === 'https:'
          ? null
          : '请输入有效的 HTTPS 服务地址'
      },
      accessKeyId: (value, values) => !value.trim() && (!editing?.hasCredentials || values.secretAccessKey.trim())
        ? '请输入访问密钥 ID'
        : null,
      secretAccessKey: (value, values) => !value.trim() && (!editing?.hasCredentials || values.accessKeyId.trim())
        ? '请输入访问密钥'
        : null,
    },
  })

  useEffect(() => {
    let active = true
    void requestStorage<{ items: StorageItem[] }>('GET').then((result) => {
      if (active) {
        setItems(result.items)
        setReady(true)
      }
    }).catch((cause: Error) => {
      if (active)
        setError(cause.message)
    })
    return () => {
      active = false
    }
  }, [attempt])

  function open(provider: Provider, item?: StorageItem): void {
    const vendor = vendors[provider]
    setFormError('')
    const next = item ?? {
      provider,
      name: vendor.title,
      bucket: '',
      region: vendor.region,
      endpoint: vendor.endpoint,
    }
    form.setInitialValues({
      name: next.name,
      bucket: next.bucket,
      region: next.region,
      endpoint: next.endpoint,
      accessKeyId: '',
      secretAccessKey: '',
    })
    form.reset()
    setDraft(next)
  }

  function closeForm(): void {
    form.reset()
    setDraft(undefined)
  }

  async function save(values: StorageFormValues): Promise<void> {
    if (!draft || busy)
      return
    setBusy(true)
    setFormError('')
    try {
      const { item } = await requestStorage<{ item: StorageItem }>('PUT', { provider: draft.provider, ...values })
      setItems(current => [
        ...current.filter(existing => existing.provider !== item.provider),
        item,
      ])
      closeForm()
    }
    catch (cause) {
      setFormError((cause as Error).message)
    }
    finally {
      setBusy(false)
    }
  }

  async function testConnection(provider: Provider): Promise<void> {
    setBusy(true)
    setError('')
    setTesting(provider)
    try {
      const { item } = await requestStorage<{ item: StorageItem }>('POST', { provider, action: 'test' })
      if (item.status === 'failed')
        setError(item.testMessage ?? '连接测试失败。')
      setItems(current => current.map(existing => existing.provider === item.provider
        ? item
        : existing))
    }
    catch (cause) {
      setError((cause as Error).message)
    }
    finally {
      setTesting(undefined)
      setBusy(false)
    }
  }

  async function remove(): Promise<void> {
    if (!removal || busy)
      return
    setBusy(true)
    setFormError('')
    try {
      await requestStorage('DELETE', undefined, removal.provider)
      setItems(current => current.filter(item => item.provider !== removal.provider))
      setRemoval(undefined)
    }
    catch (cause) {
      setFormError((cause as Error).message)
    }
    finally {
      setBusy(false)
    }
  }

  return (
    <ConsoleLayout section="storage">
      <main className="px-5 py-7 sm:px-8 sm:py-9">
        <h1 className="m-0 mb-6 text-[23px] font-semibold">对象存储</h1>
        {error && (
          <div role="alert" className="mb-4 text-sm text-[#ffaaa7]">
            {error}
            {!ready && (
              <Button
                size="compact-xs"
                variant="subtle"
                onClick={() => {
                  setError('')
                  setAttempt(value => value + 1)
                }}
              >
                重试
              </Button>
            )}
          </div>
        )}
        <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5">
          {!loading && (
            <button
              type="button"
              aria-haspopup="dialog"
              title={available.length ? undefined : '所有厂商均已接入'}
              disabled={busy || !available.length}
              onClick={() => {
                setProviderChoice(null)
                setChoosing(true)
              }}
              className="grid aspect-video w-full cursor-pointer place-content-center justify-items-center gap-1 rounded-xl border border-dashed border-white/20 bg-[#232323] text-sm text-[#e9e9eb] hover:bg-[#2d2d2d] disabled:cursor-default disabled:opacity-50"
            >
              <span className="text-[26px] leading-none text-[#a7a7aa]" aria-hidden="true">+</span>
              创建配置
            </button>
          )}
          {loading && (
            <>
              <span role="status" className="sr-only">正在读取配置…</span>
              {[
                'grid',
                'grid',
                'hidden md:grid',
                'hidden xl:grid',
                'hidden 2xl:grid',
              ].map((display, index) => (
                <div key={index} aria-hidden="true" className={`${display} aspect-video min-w-0 place-content-center justify-items-center gap-1.5 rounded-xl border border-white/6 bg-[#232323] px-2`}>
                  <div className="flex items-center gap-2">
                    <Skeleton width={24} height={24} radius="sm" />
                    <Skeleton width={44} height={14} />
                  </div>
                  <Skeleton width={112} height={10} />
                  <Skeleton width={40} height={9} />
                </div>
              ))}
            </>
          )}
          {items.map(item => (
            <article key={item.provider} className="relative min-w-0">
              <button
                type="button"
                className="grid aspect-video w-full cursor-pointer place-content-center justify-items-center gap-1 rounded-xl border border-white/6 bg-[#232323] px-2 text-center text-[#f1f1f2] hover:bg-[#2d2d2d] disabled:cursor-default"
                aria-label={`打开 ${item.name} 配置`}
                disabled={busy}
                onClick={() => open(item.provider, item)}
              >
                <span className="flex w-fit min-w-0 max-w-full items-center gap-2">
                  <StorageMark provider={item.provider} compact />
                  <strong className="min-w-0 truncate text-sm">{item.name}</strong>
                </span>
                <span className="max-w-full truncate text-xs text-[#a5a5aa]" title={item.bucket}>{item.bucket}</span>
                <span
                  title={item.testMessage}
                  className={`max-w-full truncate text-[11px] ${item.status === 'failed'
                    ? 'text-[#ffaaa7]'
                    : 'text-[#a5a5aa]'}`}
                >
                  {testing === item.provider
                    ? '测试中…'
                    : statusLabels[item.status]}
                  {item.isDefault && ' · 默认'}
                </span>
              </button>
              <CardActions
                item={item}
                busy={busy}
                onEdit={() => open(item.provider, item)}
                onDelete={() => {
                  setFormError('')
                  setRemoval(item)
                }}
                onTest={() => void testConnection(item.provider)}
              />
            </article>
          ))}
        </div>
      </main>
      <Modal opened={choosing} title="创建配置" centered onClose={() => setChoosing(false)}>
        <Stack gap="md">
          <Select
            aria-label="云厂商"
            placeholder={loading ? '正在读取配置…' : '请选择云厂商'}
            disabled={!ready}
            data={available.map(value => ({ value, label: vendors[value].title }))}
            value={providerChoice}
            onChange={setProviderChoice}
            leftSection={providerChoice && <StorageMark provider={providerChoice as Provider} compact />}
            renderOption={({ option }) => (
              <Group gap="xs" wrap="nowrap">
                <StorageMark provider={option.value as Provider} compact />
                {option.label}
              </Group>
            )}
          />
          <Group justify="flex-end">
            <Button variant="default" onClick={() => setChoosing(false)}>取消</Button>
            <Button
              color="gray"
              disabled={!ready || !providerChoice}
              onClick={() => {
                const provider = available.find(value => value === providerChoice)
                if (!provider)
                  return
                setChoosing(false)
                open(provider)
              }}
            >
              确认
            </Button>
          </Group>
        </Stack>
      </Modal>
      <Drawer
        opened={!!draft}
        position="right"
        size="min(440px, 100vw)"
        title={draft
          ? `配置${vendors[draft.provider].title}`
          : '配置对象存储'}
        onClose={() => {
          if (!busy)
            closeForm()
        }}
        classNames={{ content: 'bg-[#1d1d1f]!', header: 'bg-[#1d1d1f]!' }}
      >
        {draft && (
          <form noValidate onSubmit={form.onSubmit(save)}>
            <Stack gap="md" className="[&_label]:mb-1">
              <TextInput name="name" key={form.key('name')} {...form.getInputProps('name')} label="配置名称" withAsterisk />
              <TextInput name="bucket" key={form.key('bucket')} {...form.getInputProps('bucket')} label="存储桶名称" placeholder={vendors[draft.provider].bucket} withAsterisk />
              <TextInput name="region" key={form.key('region')} {...form.getInputProps('region')} label="地域" withAsterisk />
              <TextInput name="endpoint" key={form.key('endpoint')} {...form.getInputProps('endpoint')} label="S3 服务地址" type="url" withAsterisk />
              <TextInput
                name="accessKeyId"
                key={form.key('accessKeyId')}
                {...form.getInputProps('accessKeyId')}
                label={draft.provider === 'cos'
                  ? '访问密钥 ID（Secret ID）'
                  : '访问密钥 ID'}
                placeholder={editing?.hasCredentials ? '已配置，留空保留' : undefined}
                autoComplete="off"
                withAsterisk={!editing?.hasCredentials}
              />
              <PasswordInput name="secretAccessKey" key={form.key('secretAccessKey')} {...form.getInputProps('secretAccessKey')} label="访问密钥" placeholder={editing?.hasCredentials ? '已配置，留空保留' : undefined} autoComplete="new-password" withAsterisk={!editing?.hasCredentials} />
              {formError && <p role="alert" className="m-0 text-sm text-[#ffaaa7]">{formError}</p>}
              <Group justify="flex-end" mt="md">
                <Button type="button" variant="default" disabled={busy} onClick={closeForm}>取消</Button>
                <Button type="submit" color="gray" loading={busy}>保存配置</Button>
              </Group>
            </Stack>
          </form>
        )}
      </Drawer>
      <Modal
        opened={!!removal}
        title="删除配置"
        centered
        onClose={() => {
          if (!busy)
            setRemoval(undefined)
        }}
      >
        <p className="text-sm">
          删除「
          {removal?.name}
          」的存储配置？
        </p>
        {formError && <p role="alert" className="text-sm text-[#ffaaa7]">{formError}</p>}
        <Group justify="flex-end">
          <Button variant="default" disabled={busy} onClick={() => setRemoval(undefined)}>取消</Button>
          <Button color="red" loading={busy} onClick={() => void remove()}>删除</Button>
        </Group>
      </Modal>
    </ConsoleLayout>
  )
}
