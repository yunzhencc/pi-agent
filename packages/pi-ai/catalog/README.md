# 模型目录

在 [providers](./providers) 下维护每个供应商的默认模型。七牛图片队列和七牛 Modelink 在同一个七牛配置文件里按 API 分组。

七牛聊天模型目前仅供目录查阅。[DeepSeek-V4.1-Flash-1017](https://modelink.ai/zh-CN/model-v2/deepseek/deepseek-v4.1-flash-1017?q=deepseek) 使用 Chat Completions。

七牛聊天模型的 `cost` 使用 Pi 的美元／百万 token 口径。以 2026-12-09 核对的人民币刊例价为基准，按 Modelink 公示价格反映的约 6.9 元／美元固定换算，用于费用估算。DeepSeek 采用高峰价，Pi 不按时段切换空闲价。Qwen 的 `cacheRead` 使用普通缓存输入价，Pi 的用量结构没有单独的显式缓存读取项。已核实的输入长度阶梯存入 `cost.tiers`，由 Pi 计算。 [七牛模型广场](https://www.qiniu.com/ai/models) · [七牛模型广场同源页面](https://www-2020-source.qiniu.com/ai/models) · [Modelink 美元刊例](https://modelink.ai/zh-CN/models)

Responses 组包括 [GPT-6.2-Sol](https://modelink.ai/zh-CN/model-v2/openai/gpt-6.2-sol) · [GPT-6.2-Astra](https://modelink.ai/zh-CN/model-v2/openai/gpt-6.2-astra?provider=openai) · [GPT-6.1-Sol](https://modelink.ai/zh-CN/model-v2/openai/gpt-6.1-sol?provider=openai) · [GPT-6.1-Terra](https://modelink.ai/zh-CN/model-v2/openai/gpt-6.1-terra?provider=openai)

Responses 组直接使用 Modelink 公示的美元费率。超过 272,000 输入 token 时使用长上下文价，`cacheWrite` 对应常规及 30 分钟缓存创建。Pi 的 Responses 用量不区分缓存创建时长，且 `calculateCost()` 不计按次收取的联网搜索费用。[Sol 价目表](https://modelink.ai/en-US/model-v2/openai/gpt-6.1-sol) · [Terra 价目表](https://modelink.ai/zh-CN/model-v2/openai/gpt-6.1-terra)

Modelink 的 12 小时缓存创建价（美元／百万 token）如下。

| 模型 | 标准 | 长上下文 |
| --- | ---: | ---: |
| [gpt-6.2-astra](https://modelink.ai/zh-CN/model-v2/openai/gpt-6.2-astra) | 20 | 40 |
| [gpt-6.2-sol](https://modelink.ai/zh-CN/model-v2/openai/gpt-6.2-sol) | 5 | 10 |
| [gpt-6-astra](https://modelink.ai/zh-CN/model-v2/openai/gpt-6-astra) | 25 | 50 |
| [gpt-6-luna](https://modelink.ai/zh-CN/model-v2/openai/gpt-6-luna) | 0.25 | 0.5 |
| [gpt-6-sol](https://modelink.ai/zh-CN/model-v2/openai/gpt-6-sol) | 5 | 10 |
| [gpt-6.1-sol](https://modelink.ai/en-US/model-v2/openai/gpt-6.1-sol) | 5 | 10 |
| [gpt-6.1-terra](https://modelink.ai/zh-CN/model-v2/openai/gpt-6.1-terra) | 2.5 | 5 |

GPT-6 Luna 的 Responses 路径见 Modelink 文档。Astra 和 Sol 暂按同一路径录入，待验证。[GPT-6-Astra](https://modelink.ai/zh-CN/model-v2/openai/gpt-6-astra?provider=openai) · [GPT-6-Luna](https://modelink.ai/zh-CN/model-v2/openai/gpt-6-luna?provider=openai) · [GPT-6-Sol](https://modelink.ai/zh-CN/model-v2/openai/gpt-6-sol?provider=openai)

运行 `pnpm run generate-models` 更新 `src/providers/data/<provider>.json` 和 `src/models.generated.ts`。适配器通过 `src/providers/<provider>.models.ts` 读取类型化模型数据。构建和类型检查会先生成目录。

## 图片生成费用

本包通过 `usage.cost.currency` 标明金额币种。缺省表示 USD，火山方舟的人民币刊例返回 CNY 原币金额。直接客户端返回的 `ImageGenerationResult` 包含该扩展类型，通过 Pi 调用时可用这个类型读取扩展字段。汇总费用时按币种分别累加。费用均为刊例估算，缺失用量或价档时省略 `usage`。

- Fal FLUX.2 按最终队列响应的计费单位和每单位 0.012 美元计算。 [Fal 定价](https://fal.ai/docs/documentation/model-apis/pricing) · [FLUX.2 定价](https://fal.ai/learn/tools/flux-image-generation-api)
- Modelink GPT Image 按文本输入、图片输入、图片输出 token 分类计费。 [用量对账](https://docs.modelink.ai/billing/usage-fields-and-reconciliation) · [GPT Image 刊例](https://docs.modelink.ai/models-capabilities/gpt-image-token-calculator)
- 火山方舟和 Modelink 火山格式按成功出图数和对应价档计算。 [火山方舟刊例](https://console.volcengine.com/ark/region%3Acn-beijing/docs/model-pricing) · [Modelink 刊例](https://modelink.ai/zh-CN/models)

火山方舟拆层客户端按返回的底图和每张图层尺寸分别计价，费用写入 `usage.cost`，供应商原始用量字段一并保留。尺寸或价档缺失时仅保留原始用量。
