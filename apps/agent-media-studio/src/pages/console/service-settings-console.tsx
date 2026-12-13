import type { JSX } from 'react'
import type { ServiceSettings, ServiceSettingsUpdate } from '@/shared/model/service-settings'
import { Button, Group, Select, Skeleton } from '@mantine/core'
import { Link } from '@tanstack/react-router'
import { useEffect, useRef, useState } from 'react'
import { isSearchProviderSelection, searchProviderDefinitions } from '@/shared/model/search-provider-config'
import { ConsoleLayout } from './console-layout'
import { ConsoleSettingsRow, ConsoleSettingsTable } from './console-settings-table'

const manageLink = 'text-xs text-[#74b8fa] no-underline hover:underline'
interface Feedback { kind: ServiceSettingsUpdate['kind'], message: string, error?: boolean }

async function requestSettings(options?: RequestInit): Promise<ServiceSettings> {
  const response = await fetch('/api/service-settings', { cache: 'no-store', ...options })
  const result = await response.json().catch(() => null)
  if (!response.ok || !result)
    throw new Error(result?.error ?? '无法读取或保存服务设置。')
  return result
}

function ServiceFeedback({ kind, feedback }: { kind: Feedback['kind'], feedback?: Feedback }): JSX.Element | null {
  if (feedback?.kind !== kind)
    return null

  return (
    <p
      role={feedback.error ? 'alert' : 'status'}
      className={`m-0 mt-1 text-xs ${feedback.error ? 'text-[#ffaaa7]' : 'text-[#aaaab0]'}`}
    >
      {feedback.message}
    </p>
  )
}

function ServicesTable({ settings, feedback, saving, save }: {
  settings: ServiceSettings
  feedback?: Feedback
  saving: boolean
  save: (update: ServiceSettingsUpdate) => void
}): JSX.Element {
  const searchOptions = settings.search.providers
    .filter(item => item.hasApiKey)
    .map(item => ({ value: item.provider, label: searchProviderDefinitions[item.provider].name }))
  const selectedSearchProvider = searchOptions.find(item => item.value === settings.search.selection)?.value ?? null
  const storageOptions = settings.storage.options.map(item => ({
    value: item.provider,
    label: `${item.name}（${item.bucket}）`,
  }))
  const automaticStorage = storageOptions.find(item => item.value === settings.storage.provider)
  let storagePlaceholder = '请选择默认对象存储'
  if (automaticStorage)
    storagePlaceholder = `自动使用 ${automaticStorage.label}`
  else if (storageOptions.length === 0)
    storagePlaceholder = '暂无已通过连接测试的存储'

  return (
    <ConsoleSettingsTable label="服务设置" columns={['服务', '用途', '当前配置']} saving={saving}>
      <ConsoleSettingsRow label="Agent 网页搜索" description="搜索公开网页并为 Agent 回答提供来源。">
        <Select
          aria-label="Agent 网页搜索"
          size="sm"
          value={selectedSearchProvider}
          data={searchOptions}
          placeholder="请选择搜索供应商"
          disabled={saving || searchOptions.length === 0}
          allowDeselect={false}
          onChange={(selection) => {
            if (isSearchProviderSelection(selection) && selection !== settings.search.selection)
              save({ kind: 'search', selection })
          }}
        />
        {searchOptions.length === 0 && (
          <Link className={manageLink} to="/console/search-providers">配置搜索供应商</Link>
        )}
        <ServiceFeedback kind="search" feedback={feedback} />
      </ConsoleSettingsRow>
      <ConsoleSettingsRow label="默认对象存储" description="保存新上传和新生成的文件。">
        <Select
          aria-label="默认对象存储"
          size="sm"
          value={settings.storage.defaultProvider}
          data={storageOptions}
          placeholder={storagePlaceholder}
          disabled={saving || storageOptions.length === 0}
          allowDeselect={false}
          onChange={(provider) => {
            if (provider && provider !== settings.storage.defaultProvider)
              save({ kind: 'storage', provider })
          }}
        />
        {storageOptions.length === 0 && <Link className={manageLink} to="/console">配置对象存储</Link>}
        <ServiceFeedback kind="storage" feedback={feedback} />
      </ConsoleSettingsRow>
    </ConsoleSettingsTable>
  )
}

export function ServiceSettingsConsole(): JSX.Element {
  const [settings, setSettings] = useState<ServiceSettings>()
  const [loadError, setLoadError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const [saving, setSaving] = useState(false)
  const [feedback, setFeedback] = useState<Feedback>()
  const pending = useRef(false)

  useEffect(() => {
    const controller = new AbortController()
    void requestSettings({ signal: controller.signal }).then((result) => {
      if (!controller.signal.aborted)
        setSettings(result)
    }).catch((error: Error) => {
      if (!controller.signal.aborted)
        setLoadError(error.message)
    })
    return () => controller.abort()
  }, [attempt])

  async function save(update: ServiceSettingsUpdate): Promise<void> {
    if (pending.current)
      return

    pending.current = true
    setSaving(true)
    setFeedback({ kind: update.kind, message: '正在保存…' })
    try {
      setSettings(await requestSettings({
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(update),
      }))
      setFeedback(undefined)
    }
    catch (error) {
      setFeedback({ kind: update.kind, message: (error as Error).message, error: true })
    }
    finally {
      pending.current = false
      setSaving(false)
    }
  }

  return (
    <ConsoleLayout section="services">
      <main className="min-w-0 px-3 py-7 sm:px-8 sm:py-9">
        <h1 className="m-0 mb-5 text-[23px] font-semibold">服务设置</h1>
        {loadError && (
          <Group gap="xs">
            <span role="alert" className="text-sm text-[#ffaaa7]">{loadError}</span>
            <Button
              size="compact-xs"
              variant="subtle"
              onClick={() => {
                setLoadError('')
                setAttempt(value => value + 1)
              }}
            >
              重试
            </Button>
          </Group>
        )}
        {!settings && !loadError && <Skeleton aria-label="正在加载服务设置" height={120} radius="md" />}
        {settings && <ServicesTable settings={settings} feedback={feedback} saving={saving} save={save} />}
      </main>
    </ConsoleLayout>
  )
}
