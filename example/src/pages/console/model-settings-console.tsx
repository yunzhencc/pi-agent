import type { JSX } from 'react'
import type { FeatureModelSettings, ModelKind, ModelSetting, ModelSettings, ModelSettingsUpdate } from '@/shared/model/model-settings'
import { ActionIcon, Button, Checkbox, Select, Skeleton, Tabs } from '@mantine/core'
import { useEffect, useRef, useState } from 'react'
import { ComposerIcon } from '@/pages/studio/ui/composer-icon'
import { modelIdentityKey, modelKinds, modelProviderLabel } from '@/shared/model/model-settings'
import { ConsoleLayout } from './console-layout'
import { ConsoleSettingsRow, ConsoleSettingsTable } from './console-settings-table'
import qiniuLogo from './qiniu-color.svg'
import volcengineLogo from './volcengine-color.svg'

const labels = { image: '图片生成', video: '视频生成', text: '文本模型' } satisfies Record<ModelKind, string>
const settingsTabs = [...modelKinds, 'features'] as const
const cellClass = 'px-2 py-1 sm:px-4'
const automatic = 'automatic'
const featureRows = [
  {
    key: 'agent',
    label: 'Agent 对话',
    description: '新 Agent 会话默认选中的模型。',
    automaticLabel: '自动选择',
  },
  {
    key: 'title',
    label: '会话自动命名',
    description: '生成新会话标题。',
    automaticLabel: '跟随 Agent 默认模型',
  },
] as const

const channelLogos: Partial<Record<string, string>> = {
  'qiniu': qiniuLogo,
  'qiniu-queue': qiniuLogo,
  'qiniu-volcengine': qiniuLogo,
  'volcengine': volcengineLogo,
}

async function requestSettings(signal?: AbortSignal, update?: ModelSettingsUpdate): Promise<ModelSettings> {
  const response = await fetch('/api/model-settings', {
    signal,
    cache: 'no-store',
    ...(update && {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(update),
    }),
  })
  if (!response.ok) {
    const body = await response.json().catch(() => null)
    throw new Error(body?.error || '模型配置保存失败，已恢复原设置。')
  }
  return response.json()
}

function ModelTable({ kind, models, saving, update }: {
  kind: ModelKind
  models: ModelSetting[]
  saving: boolean
  update: (models: ModelSetting[]) => void
}): JSX.Element {
  const dragged = useRef<number | null>(null)
  const [dropTarget, setDropTarget] = useState<number>()

  function clearDrag(): void {
    dragged.current = null
    setDropTarget(undefined)
  }

  function move(from: number, to: number): void {
    const model = models[from]
    if (saving || !model || from === to || !models[to])
      return
    const next = models.slice()
    next.splice(from, 1)
    next.splice(to, 0, model)
    update(next)
  }

  return (
    <div className="overflow-x-auto rounded-lg border border-white/9 bg-[#202020]">
      <table aria-label={`${labels[kind]}模型`} aria-busy={saving} className="w-full table-fixed border-collapse text-start">
        <colgroup>
          <col className="w-[76px] sm:w-[88px]" />
          <col />
          <col className="w-[29%] sm:w-[34%]" />
          <col className="w-[48px] sm:w-[16%]" />
        </colgroup>
        <thead className="bg-[#2b2b2b] text-xs text-[#a0a0a4]">
          <tr className="h-8">
            <th scope="col" className={`${cellClass} text-start font-normal`}>排序</th>
            <th scope="col" className={`${cellClass} text-start font-normal`}>模型</th>
            <th scope="col" className={`${cellClass} text-start font-normal`}>供应商</th>
            <th scope="col" className={`${cellClass} text-center font-normal`}>启用</th>
          </tr>
        </thead>
        <tbody>
          {models.map((model, index) => {
            const name = modelProviderLabel(model.provider)
            const logo = channelLogos[model.provider]
            const controlLabel = `${model.name}（${name}）`
            return (
              <tr
                key={modelIdentityKey(model)}
                className="h-9 border-t border-white/7 even:bg-[#292929] hover:bg-[#363636] focus-within:bg-[#363636] data-[drop=after]:shadow-[inset_0_-2px_#228be6] data-[drop=before]:shadow-[inset_0_2px_#228be6]"
                data-drop={dropTarget === index && dragged.current !== null
                  ? (dragged.current < index
                      ? 'after'
                      : 'before')
                  : undefined}
                onDragOver={(event) => {
                  if (saving || dragged.current === null || dragged.current === index)
                    return
                  event.preventDefault()
                  event.dataTransfer.dropEffect = 'move'
                  setDropTarget(index)
                }}
                onDragLeave={(event) => {
                  if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) {
                    setDropTarget(current => current === index
                      ? undefined
                      : current)
                  }
                }}
                onDrop={(event) => {
                  if (dragged.current === null)
                    return
                  event.preventDefault()
                  move(dragged.current, index)
                  clearDrag()
                }}
              >
                <td className={cellClass}>
                  <div className="flex items-center gap-0.5">
                    <span
                      draggable={!saving}
                      aria-hidden="true"
                      className="cursor-grab select-none px-0.5 text-lg leading-none text-[#959599] active:cursor-grabbing"
                      onDragStart={(event) => {
                        dragged.current = index
                        event.dataTransfer.setData('text/plain', String(index))
                        event.dataTransfer.effectAllowed = 'move'
                      }}
                      onDragEnd={clearDrag}
                    >
                      ⠿
                    </span>
                    <ActionIcon size="xs" variant="subtle" color="gray" aria-label={`上移 ${controlLabel}`} disabled={saving || index === 0} onClick={() => move(index, index - 1)}>↑</ActionIcon>
                    <ActionIcon size="xs" variant="subtle" color="gray" aria-label={`下移 ${controlLabel}`} disabled={saving || index === models.length - 1} onClick={() => move(index, index + 1)}>↓</ActionIcon>
                  </div>
                </td>
                <th scope="row" className={`${cellClass} text-start text-sm font-medium`}>
                  <div className="flex min-w-0 items-center gap-2 data-[disabled=true]:opacity-65" data-disabled={!model.enabled}>
                    <span className="grid size-5 shrink-0 place-items-center text-[#b7b7bd]"><ComposerIcon name={kind} /></span>
                    <span className="truncate" title={model.name}>{model.name}</span>
                    {model.acceptsImages && <span className="shrink-0 text-xs text-[#aaaab0]">支持图片</span>}
                  </div>
                </th>
                <td className={`${cellClass} text-sm text-[#aaaab0]`}>
                  <div className="flex min-w-0 items-center gap-2">
                    {logo && <img className="size-[18px] shrink-0 object-contain" src={logo} alt="" />}
                    <span className="truncate" title={name}>{name}</span>
                  </div>
                </td>
                <td className={cellClass}>
                  <div className="flex justify-center">
                    <Checkbox
                      size="xs"
                      checked={model.enabled}
                      disabled={saving}
                      aria-label={`启用 ${controlLabel}`}
                      onChange={event => update(models.map((item, i) => i === index
                        ? { ...item, enabled: event.currentTarget.checked }
                        : item))}
                    />
                  </div>
                </td>
              </tr>
            )
          })}
          {models.length === 0 && (
            <tr><td colSpan={4} className="border-t border-white/7 px-4 py-4 text-sm text-[#aaaab0]">当前没有可配置的模型</td></tr>
          )}
        </tbody>
      </table>
    </div>
  )
}

function FeatureModelTable({ settings, saving, update }: {
  settings: ModelSettings
  saving: boolean
  update: (features: FeatureModelSettings) => void
}): JSX.Element {
  const enabledModels = new Map(settings.text.filter(model => model.enabled).map(model => [
    modelIdentityKey(model),
    model,
  ]))
  const options = Array.from(enabledModels, ([value, model]) => ({ value, label: model.name }))

  return (
    <ConsoleSettingsTable label="功能模型" columns={['功能', '描述', '模型']} saving={saving}>
      {featureRows.map(({ key, label, description, automaticLabel }) => {
        const selected = settings.features[key]
        const value = selected
          ? modelIdentityKey(selected)
          : automatic
        const logo = selected && channelLogos[selected.provider]
        const unavailable = selected && !enabledModels.has(value)
        return (
          <ConsoleSettingsRow key={key} label={label} description={description}>
            <Select
              aria-label={label}
              size="sm"
              value={value}
              disabled={saving}
              searchable
              allowDeselect={false}
              nothingFoundMessage="没有匹配的模型"
              leftSection={logo && <img src={logo} alt="" className="size-4 object-contain" />}
              data={[
                { value: automatic, label: automaticLabel },
                ...options,
                ...(unavailable
                  ? [
                      { value, label: `${selected.modelId}（暂不可用）`, disabled: true },
                    ]
                  : []),
              ]}
              onChange={(value) => {
                if (value === automatic) {
                  update({ ...settings.features, [key]: null })
                  return
                }
                const model = value && enabledModels.get(value)
                if (model) {
                  const { provider, modelId } = model
                  update({
                    ...settings.features,
                    [key]: { provider, modelId },
                  })
                }
              }}
            />
          </ConsoleSettingsRow>
        )
      })}
    </ConsoleSettingsTable>
  )
}

export function ModelSettingsConsole(): JSX.Element {
  const [kind, setKind] = useState<(typeof settingsTabs)[number]>('image')
  const [settings, setSettings] = useState<ModelSettings>()
  const [loadError, setLoadError] = useState(false)
  const [saveError, setSaveError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const [saving, setSaving] = useState(false)
  const pending = useRef(false)

  useEffect(() => {
    const controller = new AbortController()
    void requestSettings(controller.signal).then((result) => {
      if (!controller.signal.aborted)
        setSettings(result)
    }).catch(() => {
      if (!controller.signal.aborted)
        setLoadError(true)
    })
    return () => controller.abort()
  }, [attempt])

  async function save(update: ModelSettingsUpdate, next: ModelSettings): Promise<void> {
    if (!settings || pending.current)
      return
    pending.current = true
    setSaving(true)
    setSaveError('')
    setSettings(next)
    try {
      setSettings(await requestSettings(undefined, update))
    }
    catch (error) {
      setSettings(settings)
      setSaveError(error instanceof Error
        ? error.message
        : '模型配置保存失败，已恢复原设置。')
    }
    finally {
      pending.current = false
      setSaving(false)
    }
  }

  const table = settings && (kind === 'features'
    ? (
        <FeatureModelTable
          settings={settings}
          saving={saving}
          update={features => save({ kind, features }, { ...settings, features })}
        />
      )
    : (
        <ModelTable
          key={kind}
          kind={kind}
          models={settings[kind]}
          saving={saving}
          update={models => save({
            kind,
            models: models.map(({ provider, modelId, enabled }) => ({ provider, modelId, enabled })),
          }, { ...settings, [kind]: models })}
        />
      ))

  return (
    <ConsoleLayout section="models">
      <main className="min-w-0 px-3 py-7 sm:px-8 sm:py-9">
        <h1 className="m-0 mb-5 text-[23px] font-semibold">模型配置</h1>
        <Tabs
          value={kind}
          onChange={value => setKind(settingsTabs.find(item => item === value) ?? 'image')}
        >
          <Tabs.List aria-label="模型类别" mb="md">
            {modelKinds.map(item => <Tabs.Tab key={item} value={item}>{labels[item]}</Tabs.Tab>)}
            <Tabs.Tab value="features">功能模型</Tabs.Tab>
          </Tabs.List>
          {saveError && <p role="alert" className="mb-3 text-sm text-[#ffaaa7]">{saveError}</p>}
          <Tabs.Panel value={kind} aria-busy={!settings && !loadError}>
            {settings
              ? table
              : loadError
                ? (
                    <div className="flex items-center gap-2">
                      <span role="alert" className="text-sm text-[#ffaaa7]">无法加载模型配置。</span>
                      <Button
                        size="compact-xs"
                        variant="subtle"
                        onClick={() => {
                          setLoadError(false)
                          setAttempt(value => value + 1)
                        }}
                      >
                        重试
                      </Button>
                    </div>
                  )
                : <Skeleton aria-label="正在加载模型配置" height={140} radius="md" />}
          </Tabs.Panel>
        </Tabs>
      </main>
    </ConsoleLayout>
  )
}
