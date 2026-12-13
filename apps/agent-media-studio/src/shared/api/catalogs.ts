import type { ImageCapabilities, VideoModelId } from '../model'

export interface ModelSummary<Id extends string = string> {
  id: Id
  name: string
  provider?: string
}

interface ModelCatalog<Model extends ModelSummary> {
  provider: string
  defaultId?: Model['id']
  models: readonly Model[]
}

export type AgentCatalog = ModelCatalog<ModelSummary & { acceptsImages: boolean }>

export interface MediaCatalog<Model extends ModelSummary> {
  defaultId?: string
  models: readonly (Model & { provider: string })[]
}

export interface MediaCatalogs {
  image: MediaCatalog<ModelSummary & { capabilities: ImageCapabilities }>
  video: MediaCatalog<ModelSummary<VideoModelId>>
}

export interface StudioCatalogs extends MediaCatalogs {
  agent: AgentCatalog | null
}

export function modelSelectionKey(model: Pick<ModelSummary, 'id' | 'provider'>): string {
  return model.provider
    ? `${model.provider}:${model.id}`
    : model.id
}

export function findCatalogModel<Model extends ModelSummary>(models: readonly Model[], key?: string): Model | undefined {
  return models.find(model => modelSelectionKey(model) === key)
    ?? models.find(model => model.provider !== 'volcengine' && model.id === key)
}
