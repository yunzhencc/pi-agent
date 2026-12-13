import type { JSX, ReactNode } from 'react'
import type { ImageCapabilities, ImageSettings } from '@/shared/model'
import { Button, Popover, ScrollArea } from '@mantine/core'
import { cn } from 'cn'
import { normalizeImageSettings } from '@/shared/model'
import { imageBackgroundLabels, imageGenerationModeLabels } from '../model/generation-presentation'
import { ComposerModeButton, ParameterChevron } from './composer-mode-button'

const fields = [
  { key: 'size', label: '分辨率' },
  { key: 'aspectRatio', label: '比例' },
] as const

function optionLabel(value: string | number): string {
  if (typeof value === 'number')
    return `${value} 张`
  return value === 'auto'
    ? '自动'
    : value
}

function RatioIcon({ ratio }: { ratio: string }): JSX.Element {
  if (ratio === 'auto' || ratio === 'adaptive')
    return <span className="inline-block h-3 w-3.5 box-border flex-none rounded-[3px] border border-dashed border-current" data-ratio-icon aria-hidden="true" />
  const [width, height] = ratio.split(':').map(Number)
  const max = Math.max(width, height)
  return (
    <span
      className="inline-block box-border flex-none rounded-[3px] border border-solid border-current"
      data-ratio-icon
      style={{
        width: Math.max(6, 14 * width / max),
        height: Math.max(6, 14 * height / max),
      }}
      aria-hidden="true"
    />
  )
}

export function ParameterChoices<Value extends string | number>({ label, values, selected, disabled, disabledValues, ratio = false, format, onChange }: {
  label: string
  values: readonly Value[]
  selected: Value | undefined
  disabled: boolean
  ratio?: boolean
  disabledValues?: readonly Value[]
  format: (value: Value) => string
  onChange: (value: Value) => void
}): JSX.Element {
  return (
    <section aria-label={label}>
      <div className="mb-2 px-1 py-[3px] text-[13px]/5 font-medium">{label}</div>
      <div className="image-parameter-options" data-ratio={ratio || undefined}>
        {values.map(value => (
          <Button
            key={value}
            type="button"
            variant="default"
            classNames={{
              root: cn(
                'border! border-solid! border-[#3c3c3c]! bg-[#1f1f1f]! px-1.5! text-[12px]! font-normal! text-[#f4f4f4]! tabular-nums',
                'enabled:hover:bg-[#303030]! aria-pressed:border-[#e7e7e7]! aria-pressed:bg-[#282828]! aria-pressed:text-[#fafafa]!',
                'focus-visible:outline-solid! focus-visible:outline-2! focus-visible:outline-offset-2! focus-visible:outline-[#e7e7e7]! disabled:opacity-100!',
                ratio ? 'h-16! rounded-[10px]!' : 'h-8! rounded-lg!',
              ),
              label: cn(ratio && 'flex-col justify-center gap-1'),
            }}
            aria-pressed={value === selected}
            disabled={disabled || values.length === 1 || disabledValues?.includes(value)}
            onClick={() => onChange(value)}
          >
            {ratio && (
              <span className="grid size-[18px] flex-none place-items-center" aria-hidden="true">
                <RatioIcon ratio={String(value)} />
              </span>
            )}
            <span>{format(value)}</span>
          </Button>
        ))}
      </div>
    </section>
  )
}

export function ParameterPopover({ label, summary, ratio, disabled, children }: {
  label: string
  summary: string
  ratio: string
  disabled: boolean
  children: ReactNode
}): JSX.Element {
  return (
    <Popover
      position="top-start"
      width="min(340px, calc(100vw - 24px))"
      offset={4}
      middlewares={{
        size: {
          padding: 8,
          apply({ availableHeight, elements }) {
            elements.floating.style.setProperty('--parameter-available-height', `${Math.max(0, availableHeight - 2)}px`)
          },
        },
      }}
      trapFocus
      shadow="md"
      radius="lg"
      withinPortal
    >
      <Popover.Target>
        <ComposerModeButton
          className="group/parameters min-w-0! shrink-0 px-[7px]! [&:is(:hover,[aria-expanded=true]):enabled]:bg-[#ffffff1a]! [&_[data-ratio-icon]]:scale-75 [@media(max-width:360px)]:text-xs! [@media(max-width:360px)]:[&_[data-ratio-icon]]:hidden"
          classNames={{ label: 'gap-1.5' }}
          disabled={disabled}
          aria-label={`${label} ${summary}`}
        >
          <RatioIcon ratio={ratio} />
          <span>{summary}</span>
          <ParameterChevron className="group-aria-expanded/parameters:translate-y-0.5 group-aria-expanded/parameters:rotate-[225deg]" />
        </ComposerModeButton>
      </Popover.Target>
      <Popover.Dropdown className="overflow-hidden rounded-[18px]! border-[#343434]! bg-[#1f1f1f]! p-0! text-[#f4f4f4]!" aria-label={label}>
        <ScrollArea.Autosize
          mah="var(--parameter-available-height, calc(100dvh - 16px))"
          type="hover"
          scrollbarSize={3}
          scrollbars="y"
          offsetScrollbars="present"
          overscrollBehavior="contain"
        >
          <div className="grid gap-3 px-[13px] py-3">{children}</div>
        </ScrollArea.Autosize>
      </Popover.Dropdown>
    </Popover>
  )
}

export function ImageParameters({ capabilities, settings, disabled, onChange }: {
  capabilities: ImageCapabilities
  settings: ImageSettings
  disabled: boolean
  onChange: (settings: ImageSettings) => void
}): JSX.Element {
  const summary = [
    settings.generationMode && imageGenerationModeLabels[settings.generationMode],
    ...[settings.aspectRatio, settings.size, settings.count].map(optionLabel),
  ].filter(Boolean).join(' · ')
  return (
    <ParameterPopover label="生图参数" summary={summary} ratio={settings.aspectRatio} disabled={disabled}>
      {capabilities.generationMode && (
        <ParameterChoices
          label="生成模式"
          values={capabilities.generationMode.values}
          selected={settings.generationMode}
          disabled={disabled}
          format={value => imageGenerationModeLabels[value]}
          onChange={generationMode => onChange(normalizeImageSettings(capabilities, { ...settings, generationMode }))}
        />
      )}
      {fields.map(({ key, label }) => (
        <ParameterChoices
          key={key}
          label={label}
          values={capabilities[key].values}
          selected={settings[key]}
          disabled={disabled}
          ratio={key === 'aspectRatio'}
          format={optionLabel}
          onChange={value => onChange({ ...settings, [key]: value })}
        />
      ))}
      {capabilities.background && (
        <ParameterChoices
          label="背景"
          values={capabilities.background.values}
          selected={settings.background ?? capabilities.background.defaultValue}
          disabled={disabled}
          format={value => imageBackgroundLabels[value]}
          onChange={background => onChange({ ...settings, background })}
        />
      )}
      <ParameterChoices
        label="生成数量"
        values={capabilities.count.values}
        selected={settings.count}
        disabledValues={settings.generationMode === 'series'
          ? [1]
          : undefined}
        disabled={disabled}
        format={optionLabel}
        onChange={count => onChange({ ...settings, count })}
      />
    </ParameterPopover>
  )
}
