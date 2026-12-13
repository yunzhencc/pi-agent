import type { JSX } from 'react'
import type { VideoMode, VideoModelId, VideoSettings } from '@/shared/model'
import { Menu, Tooltip } from '@mantine/core'
import { videoCapabilities, videoModeLabels } from '@/shared/model'
import { ComposerIcon } from './composer-icon'
import { ComposerModeButton, ParameterChevron } from './composer-mode-button'
import { ParameterChoices, ParameterPopover } from './image-parameters'

const videoModeIcons = {
  'text': 'text',
  'reference': 'reference',
  'image': 'image',
  'start-end': 'frames',
  'image-reference': 'reference',
  'edit': 'edit',
  'extend': 'edit',
} as const satisfies Record<VideoMode, string>

export function VideoModeMenu({ disabled, activeMode, modes, onChange }: {
  disabled: boolean
  activeMode?: VideoMode
  modes: { mode: VideoMode, reason?: string, warning?: string }[]
  onChange: (mode: VideoMode) => void
}): JSX.Element {
  const label = activeMode ? videoModeLabels[activeMode] : '选择视频模式'
  return (
    <Menu position="top-start" width={160} offset={8}>
      <Menu.Target>
        <ComposerModeButton className="min-w-0! px-2!" classNames={{ label: 'gap-2' }} disabled={disabled} aria-label={`视频生成模式：${label}`}>
          {label}
          <ParameterChevron />
        </ComposerModeButton>
      </Menu.Target>
      <Menu.Dropdown aria-label="视频生成模式" className="rounded-xl! border-[#38393b]! bg-[#242526]! p-1!">
        <Menu.Label className="flex h-7 items-center px-2! py-0! text-xs! font-medium!">视频生成模式</Menu.Label>
        <Menu.RadioGroup value={activeMode ?? ''}>
          <div className="mt-0.5 flex flex-col gap-0.5">
            {modes.map(({ mode, reason, warning }) => (
              <Tooltip key={mode} label={reason ?? warning} disabled={!reason && !warning} position="right">
                <Menu.RadioItem
                  value={mode}
                  closeMenuOnClick={!reason}
                  styles={{
                    itemIndicator: { display: 'none' },
                  }}
                  className="h-8 rounded-lg! px-2! py-0! text-[13px]! text-[#eeede8]! data-[checked]:bg-white/8! [&[aria-disabled=true]]:bg-transparent! [&[aria-disabled=true]]:text-white/35!"
                  data-disabled={!!reason || undefined}
                  aria-disabled={!!reason}
                  onClick={(event) => {
                    if (reason)
                      event.preventDefault()
                    else
                      onChange(mode)
                  }}
                >
                  <span className="flex items-center gap-2">
                    <ComposerIcon name={videoModeIcons[mode]} size={18} />
                    {videoModeLabels[mode]}
                  </span>
                </Menu.RadioItem>
              </Tooltip>
            ))}
          </div>
        </Menu.RadioGroup>
      </Menu.Dropdown>
    </Menu>
  )
}

function ratioLabel(ratio: string): string {
  return ratio === 'adaptive'
    ? '自适应'
    : ratio
}

export function VideoParameters({ model, settings, disabled, onChange, mode }: {
  model: VideoModelId
  mode?: VideoMode
  settings: VideoSettings
  disabled: boolean
  onChange: (settings: VideoSettings) => void
}): JSX.Element {
  const capabilities = videoCapabilities(model)
  const editsVideo = mode === 'edit'
  const extendsVideo = mode === 'extend'
  const usesRatio = !editsVideo && !extendsVideo && mode !== 'image' && mode !== 'start-end'
  const summary = [
    usesRatio
      ? ratioLabel(settings.aspectRatio)
      : extendsVideo
        ? ratioLabel('adaptive')
        : undefined,
    settings.resolution,
    editsVideo
      ? undefined
      : `${settings.duration}s`,
    `${settings.count} 个`,
    settings.audio === undefined
      ? undefined
      : settings.audio ? '有声' : '无声',
  ].filter(Boolean).join(' · ')

  return (
    <ParameterPopover label="视频参数" summary={summary} ratio={extendsVideo ? 'adaptive' : settings.aspectRatio} disabled={disabled}>
      {usesRatio && <ParameterChoices label="比例" values={capabilities.ratios} selected={settings.aspectRatio} disabled={disabled} ratio format={ratioLabel} onChange={aspectRatio => onChange({ ...settings, aspectRatio })} />}
      {capabilities.resolutions.length > 0 && (
        <ParameterChoices label="清晰度" values={capabilities.resolutions} selected={settings.resolution} disabled={disabled} format={value => value} onChange={resolution => onChange({ ...settings, resolution })} />
      )}
      {!editsVideo && (capabilities.durations.length > 2
        ? (
            <label className="grid grid-cols-[1fr_auto] items-baseline gap-x-2">
              <span className="mb-2 px-1 py-[3px] text-[13px]/5 font-medium">视频时长</span>
              <output className="text-[12px] text-[#bbb]">
                {settings.duration}
                s
              </output>
              <input
                type="range"
                className="col-span-full m-0 w-full cursor-pointer accent-[#e7e7e7]"
                min={capabilities.durations[0]}
                max={capabilities.durations.at(-1)}
                value={settings.duration}
                disabled={disabled}
                aria-label="视频时长"
                aria-valuetext={`${settings.duration} 秒`}
                onChange={event => onChange({
                  ...settings,
                  duration: Number(event.currentTarget.value),
                })}
              />
            </label>
          )
        : <ParameterChoices label="视频时长" values={capabilities.durations} selected={settings.duration} disabled={disabled} format={value => `${value}s`} onChange={duration => onChange({ ...settings, duration })} />)}
      {capabilities.audio && (
        <ParameterChoices label="生成音频" values={['开启', '关闭']} selected={settings.audio ? '开启' : '关闭'} disabled={disabled} format={value => value} onChange={value => onChange({ ...settings, audio: value === '开启' })} />
      )}
      <ParameterChoices label="生成数量" values={capabilities.counts} selected={settings.count} disabled={disabled} format={value => `${value} 个`} onChange={count => onChange({ ...settings, count })} />
    </ParameterPopover>
  )
}
