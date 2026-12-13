import type { JSX } from 'react'
import type { SearchProviderConnection } from '@/shared/model/search-provider-config'
import { Button, Group, Modal, PasswordInput, Skeleton, Stack } from '@mantine/core'
import { useEffect, useState } from 'react'
import { searchProviderDefinitions } from '@/shared/model/search-provider-config'
import { ConsoleLayout } from './console-layout'

async function requestProviders(options?: RequestInit): Promise<SearchProviderConnection[]> {
  const response = await fetch('/api/search-provider-config', options)
  const result = await response.json().catch(() => null)
  if (!response.ok || !result)
    throw new Error(result?.error ?? '无法读取或保存搜索供应商配置。')
  return result.providers
}

export function SearchProvidersConsole(): JSX.Element {
  const [providers, setProviders] = useState<SearchProviderConnection[]>()
  const [attempt, setAttempt] = useState(0)
  const [loadError, setLoadError] = useState('')
  const [selected, setSelected] = useState<SearchProviderConnection>()
  const [apiKey, setApiKey] = useState('')
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState('')

  useEffect(() => {
    const controller = new AbortController()
    void requestProviders({ signal: controller.signal }).then((result) => {
      if (!controller.signal.aborted)
        setProviders(result)
    }).catch((error: Error) => {
      if (!controller.signal.aborted)
        setLoadError(error.message)
    })
    return () => controller.abort()
  }, [attempt])

  function close(): void {
    setSelected(undefined)
    setApiKey('')
    setSaveError('')
  }

  async function save(): Promise<void> {
    if (!selected || saving)
      return
    setSaving(true)
    setSaveError('')
    try {
      setProviders(await requestProviders({
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ provider: selected.provider, apiKey }),
      }))
      close()
    }
    catch (error) {
      setSaveError((error as Error).message)
    }
    finally {
      setSaving(false)
    }
  }

  return (
    <ConsoleLayout section="search-providers">
      <main className="px-5 py-7 sm:px-8 sm:py-9">
        <h1 className="m-0 mb-6 text-[23px] font-semibold">搜索供应商</h1>
        {loadError && (
          <Group gap="xs" className="mb-4">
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
        <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5">
          {!providers && !loadError && <Skeleton className="aspect-video" aria-label="正在读取搜索供应商" />}
          {providers?.map((item) => {
            const name = searchProviderDefinitions[item.provider].name
            return (
              <button
                key={item.provider}
                type="button"
                aria-haspopup="dialog"
                aria-label={`${item.saved ? '编辑' : '配置'} ${name}`}
                className="grid aspect-video min-w-0 cursor-pointer place-content-center justify-items-center gap-1.5 rounded-xl border border-white/8 bg-[#232323] px-3 text-center text-[#f1f1f2] hover:bg-[#2d2d2d]"
                onClick={() => setSelected(item)}
              >
                <strong className="truncate text-sm">{name}</strong>
                <span className="text-xs text-[#aaaab0]">{item.hasApiKey ? '已配置' : '未配置'}</span>
              </button>
            )
          })}
        </div>
      </main>
      <Modal
        centered
        opened={Boolean(selected)}
        onClose={close}
        closeOnEscape={!saving}
        closeOnClickOutside={!saving}
        closeButtonProps={{ 'disabled': saving, 'aria-label': '关闭' }}
        title={selected
          ? `配置 ${searchProviderDefinitions[selected.provider].name}`
          : '配置搜索供应商'}
      >
        <form onSubmit={(event) => {
          event.preventDefault()
          void save()
        }}
        >
          <Stack>
            <PasswordInput
              label="搜索 API Key"
              autoComplete="new-password"
              spellCheck={false}
              maxLength={4096}
              required={!selected?.hasApiKey}
              placeholder={selected?.hasApiKey ? '已配置，留空保留现有 Key' : undefined}
              disabled={saving}
              value={apiKey}
              visibilityToggleButtonProps={{ 'aria-label': '切换 API Key 可见性' }}
              onChange={event => setApiKey(event.currentTarget.value)}
            />
            {saveError && <p role="alert" className="m-0 text-sm text-[#ffaaa7]">{saveError}</p>}
            <Group justify="flex-end">
              <Button variant="default" onClick={close} disabled={saving}>取消</Button>
              <Button type="submit" loading={saving} disabled={!selected?.hasApiKey && !apiKey.trim()}>保存</Button>
            </Group>
          </Stack>
        </form>
      </Modal>
    </ConsoleLayout>
  )
}
