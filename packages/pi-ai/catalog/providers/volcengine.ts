import { imageModelsByApi } from '../define.ts'

const images = imageModelsByApi(
  'volcengine',
  'image-volcengine',
  'https://ark.cn-beijing.volces.com/api/v3/images/generations',
  {
    'doubao-seedream-5-5-261028': 'Seedream 5.5',
    'doubao-seedream-5-0-pro-260628': 'Seedream 5.0 Pro',
    'doubao-seedream-5-0-flash-260915': 'Seedream 5.0 Flash',
    'doubao-seedream-4-0-260415': 'Seedream 4.0',
  },
)

export default {
  ...images,
  'video-volcengine': {
    'doubao-seedance-2-5-260628': 'Seedance 2.5',
    'doubao-seedance-2-5-flash-261115': 'Seedance 2.5 Flash',
    'doubao-seedance-2-0-260128': 'Seedance 2.0',
    'doubao-seedance-2-0-fast-260128': 'Seedance 2.0 Fast',
    'doubao-seedance-2-0-mini-260615': 'Seedance 2.0 Mini',
  },
}
