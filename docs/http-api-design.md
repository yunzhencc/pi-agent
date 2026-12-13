# HTTP API 规范

## JSON 响应信封

普通 JSON 响应使用统一信封。`code` 和 `msg` 必填。`data`、`reason` 和 `details` 按响应类型和接口需要返回，均为顶层字段。

成功响应使用 `code: 0`，`reason` 可省略。

```ts
type ApiResponse<T = unknown> = {
  code: 0;
  msg: string;
  data?: T;
  reason?: string;
}
```

错误响应使用非零业务码，必须提供稳定、机器可读的 `reason`。`TCode` 由接口定义为有限的非零错误码联合类型。

```ts
type ApiErrorResponse<
  TCode extends number,
  TData = unknown,
  TDetails extends Record<string, unknown> = Record<string, unknown>,
> = {
  code: 0 extends TCode ? never : TCode;
  msg: string;
  data?: TData | null;
  reason: string;
  details?: TDetails;
}
```

`msg` 面向用户展示。客户端不应解析 `msg` 来分支处理。

## HTTP 状态与业务码

HTTP 状态和 `code` 都表达请求结果。成功响应的 `code` 固定为 `0`。错误响应的 `code` 必须非零，且 HTTP 状态也必须表达失败。

错误码默认等于 HTTP 状态。同一 HTTP 状态下需要区分多个业务错误时，使用 `HTTP 状态 × 100 + 序号`，例如 `40301`。每个接口应声明可能返回的 HTTP 状态及其对应错误码。

客户端根据 `code` 判断业务结果，同时保留 HTTP 状态、`reason` 和 `details` 处理错误。

## 数据字段

`data` 存在时承载接口数据。对象列表使用 `{ items: [...], ...分页字段 }`。没有业务数据时可省略 `data`。

错误响应的 `data` 可以省略或为 `null`。若接口需要返回额外的错误诊断信息，应使用顶层 `details`，其结构由接口定义。机器可读的错误原因使用顶层 `reason`。

## 无响应体与事件流

HTTP `204` 不包含响应体，因此不使用 JSON 信封。是否返回 `204` 由具体接口声明。需要返回 JSON 信封但没有业务数据时使用 HTTP `200`，并省略 `data`。

SSE 成功响应使用 `text/event-stream`，并遵循接口定义的事件协议。建连前发生错误时，返回统一 JSON 错误信封。

## 异步请求

使用 HTTP `202` 时，接口必须说明请求被受理的具体含义，以及客户端如何查询任务状态或接收后续事件。
