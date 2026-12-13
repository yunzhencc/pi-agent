import type { JSX } from 'react'
import type { ModelProviderConnection, ModelProviderConnectionValues, ModelProviderId } from '@/shared/model/model-provider-config'
import { Button, Group, Modal, PasswordInput, Select, Skeleton, Stack, TextInput } from '@mantine/core'
import { useForm } from '@mantine/form'
import { notifications } from '@mantine/notifications'
import { useEffect, useState } from 'react'
import { modelProviderDefinitions } from '@/shared/model/model-provider-config'
import { ConsoleLayout } from './console-layout'
import qiniuLogo from './qiniu-color.svg'
import volcengineLogo from './volcengine-color.svg'

const providerLogos = { qiniu: qiniuLogo, volcengine: volcengineLogo }
const cardClass = 'grid aspect-video min-w-0 place-content-center justify-items-center rounded-xl border bg-[#232323] px-3 text-center text-[#f1f1f2]'

type FormValues = Omit<ModelProviderConnectionValues, 'provider'>

async function requestConfig<Result>(options?: RequestInit): Promise<Result> {
  const response = await fetch('/api/model-provider-config', options)
  const result = await response.json().catch(() => null)
  if (!response.ok || !result)
    throw new Error(result?.error ?? '无法访问供应商配置。')
  return result
}

export function ModelProvidersConsole(): JSX.Element {
  const [connections, setConnections] = useState<ModelProviderConnection[]>()
  const [attempt, setAttempt] = useState(0)
  const [loadError, setLoadError] = useState('')
  const [opened, setOpened] = useState(false)
  const [selected, setSelected] = useState<ModelProviderId | null>(null)
  const connection = connections?.find(item => item.provider === selected)
  const available = connections?.filter(item => !item.saved) ?? []
  const form = useForm<FormValues>({
    mode: 'uncontrolled',
    initialValues: { displayName: '', baseUrl: '', apiKey: '' },
    validate: {
      baseUrl: (value) => {
        const url = URL.parse(value.trim())
        return url?.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash
          ? null
          : '请输入有效的 HTTPS API 地址。'
      },
      apiKey: value => value.trim() || connection?.hasApiKey
        ? null
        : '请输入 API Key。',
    },
  })

  useEffect(() => {
    let active = true
    void requestConfig<{ connections: ModelProviderConnection[] }>().then((result) => {
      if (active)
        setConnections(result.connections)
    }).catch((error: Error) => {
      if (active)
        setLoadError(error.message)
    })
    return () => {
      active = false
    }
  }, [attempt])

  function open(item?: ModelProviderConnection): void {
    setSelected(item?.provider ?? null)
    form.setInitialValues({ displayName: item?.displayName ?? '', baseUrl: item?.baseUrl ?? '', apiKey: '' })
    form.reset()
    setOpened(true)
  }

  function close(): void {
    form.reset()
    setOpened(false)
  }

  async function save(values: FormValues): Promise<void> {
    if (!selected)
      return
    try {
      const { connection: saved } = await requestConfig<{ connection: ModelProviderConnection }>({
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...values, provider: selected } satisfies ModelProviderConnectionValues),
      })
      setConnections(items => items?.map(item => item.provider === saved.provider
        ? saved
        : item))
      close()
      notifications.show({
        message: '保存成功',
        role: 'status',
        autoClose: 3000,
        color: 'teal',
        icon: (
          <svg aria-hidden="true" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="m5 12 4 4L19 6" />
          </svg>
        ),
        withCloseButton: true,
        closeButtonProps: { 'aria-label': '关闭提示' },
        classNames: {
          root: 'mx-auto w-fit max-w-full rounded-lg! bg-[#2d2d2d]! px-4! py-2! before:hidden!',
          icon: 'size-5! shrink-0 me-2!',
          description: 'text-center text-white! wrap-anywhere',
        },
      })
    }
    catch (error) {
      form.setFieldError('submit', (error as Error).message)
    }
  }

  return (
    <ConsoleLayout section="providers">
      <main className="px-5 py-7 sm:px-8 sm:py-9">
        <h1 className="m-0 mb-6 text-[23px] font-semibold">模型供应商</h1>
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
          {!connections && !loadError && (
            <div role="status" className={`${cardClass} gap-2 border-white/6`}>
              <span className="sr-only">正在读取供应商配置…</span>
              <Skeleton aria-hidden="true" width={76} height={16} />
              <Skeleton aria-hidden="true" width={104} height={10} />
            </div>
          )}
          {available.length > 0 && (
            <button type="button" aria-haspopup="dialog" className={`${cardClass} cursor-pointer gap-1 border-dashed border-white/20 text-sm hover:bg-[#2d2d2d]`} onClick={() => open()}>
              <span aria-hidden="true" className="text-[26px] leading-none text-[#a7a7aa]">+</span>
              添加供应商
            </button>
          )}
          {connections?.filter(item => item.saved).map((item) => {
            const name = item.displayName || modelProviderDefinitions[item.provider].name
            return (
              <button key={item.provider} type="button" aria-haspopup="dialog" aria-label={`编辑 ${name}`} className={`${cardClass} cursor-pointer gap-1.5 border-white/6 hover:bg-[#2d2d2d]`} onClick={() => open(item)}>
                <span className="flex max-w-full items-center gap-2">
                  <img src={providerLogos[item.provider]} alt="" className="size-6 shrink-0 rounded-md bg-[#252d3b] p-1" />
                  <strong className="truncate text-sm">{name}</strong>
                </span>
                <span className="max-w-full truncate text-xs text-[#a5a5aa]">{item.baseUrl}</span>
                <span className="text-[11px] text-[#a5a5aa]">{item.hasApiKey ? '已配置' : '未配置'}</span>
              </button>
            )
          })}
        </div>
      </main>
      <Modal
        centered
        opened={opened}
        onClose={close}
        closeOnClickOutside={!form.submitting}
        closeOnEscape={!form.submitting}
        closeButtonProps={{ 'aria-label': '关闭', 'disabled': form.submitting }}
        title={connection?.saved ? '编辑供应商' : '添加供应商'}
      >
        <form noValidate onSubmit={form.onSubmit(save)}>
          <Stack gap="md" className="[&_label]:mb-1">
            <Select
              label="供应商"
              placeholder="请选择供应商"
              comboboxProps={{ withinPortal: false }}
              withAsterisk
              allowDeselect={false}
              data={(connection?.saved
                ? [connection]
                : available).map(item => ({
                value: item.provider,
                label: modelProviderDefinitions[item.provider].name,
              }))}
              value={selected}
              disabled={connection?.saved || form.submitting}
              onChange={(value) => {
                const item = available.find(item => item.provider === value)
                setSelected(item?.provider ?? null)
                form.setFieldValue('baseUrl', item?.baseUrl ?? '')
                form.setFieldValue('apiKey', '')
                form.clearFieldError('submit')
              }}
            />
            <TextInput label="显示名称（选填）" maxLength={80} placeholder="默认使用供应商名称" disabled={form.submitting} key={form.key('displayName')} {...form.getInputProps('displayName')} />
            {selected && (
              <>
                <TextInput label="API 地址" type="url" withAsterisk maxLength={500} disabled={form.submitting} key={form.key('baseUrl')} {...form.getInputProps('baseUrl')} />
                <PasswordInput
                  label="API Key"
                  autoComplete="new-password"
                  spellCheck={false}
                  withAsterisk={!connection?.hasApiKey}
                  placeholder={connection?.hasApiKey ? '已配置，留空保留现有 Key' : undefined}
                  visibilityToggleButtonProps={{ 'aria-label': '切换 API Key 可见性' }}
                  maxLength={4096}
                  disabled={form.submitting}
                  key={form.key('apiKey')}
                  {...form.getInputProps('apiKey')}
                />
              </>
            )}
            {form.errors.submit && <p role="alert" className="m-0 text-sm text-[#ffaaa7]">{form.errors.submit}</p>}
            <Group justify="flex-end">
              <Button type="button" variant="default" onClick={close} disabled={form.submitting}>取消</Button>
              <Button type="submit" disabled={!selected} loading={form.submitting}>保存</Button>
            </Group>
          </Stack>
        </form>
      </Modal>
    </ConsoleLayout>
  )
}
