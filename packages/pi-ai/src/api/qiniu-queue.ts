import { QINIU_QUEUE_IMAGE_MODELS } from '../providers/qiniu.models.js'

export function queueEndpoint(baseUrl = QINIU_QUEUE_IMAGE_MODELS[0].baseUrl): URL {
  const endpoint = new URL(baseUrl)
  endpoint.pathname = endpoint.pathname.replace(/\/+$/, '').replace(/\/v1$/, '/queue')
  if (!endpoint.pathname || endpoint.pathname === '/')
    endpoint.pathname = '/queue'
  return endpoint
}
