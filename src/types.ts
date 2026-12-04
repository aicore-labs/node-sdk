import type { Readable, Writable } from 'node:stream'

export type JsonRpcId = string | number

export interface ExtensionIdentity {
  id: string
  version: string
}

export interface HostIdentity {
  name?: string
  version?: string
}

/** Host methods advertised in `initialize.params.capabilities`. */
export interface HostCapabilities {
  hostRequests?: string[]
}

/** Parsed `initialize` notification params. */
export interface InitializeInfo {
  protocol: number
  extension: ExtensionIdentity | null
  host: HostIdentity | null
  capabilities: HostCapabilities
}

/** Payload accepted by `ctx.progress`. */
export interface ProgressInput {
  /** 0-100; defaults to 0 when omitted. */
  percent?: number
  message?: string
  stage?: string
}

/** `AGENT_STUDIO_*` environment injected by the host (see as-ext-v1 §9). */
export interface ExtensionEnv {
  id?: string
  root?: string
  version?: string
  data?: string
  token?: string
}

/** Minimal console surface redirected to stderr while the server runs. */
export interface ConsoleLike {
  log: (...args: unknown[]) => void
  info: (...args: unknown[]) => void
  debug: (...args: unknown[]) => void
}

/** Safe model metadata returned by `host/llm.models`. */
export interface LLMModel {
  id: string
  name: string
  provider: string
  model: string
  contextWindow?: number
  tags: string[]
  health: string
}

/** Host-enforced LLM limits. */
export interface LLMLimits {
  maxMessages: number
  maxInputBytes: number
  maxOutputTokens: number
  timeoutMs: number
}

/** Result of `host/llm.models`. */
export interface LLMModels {
  granted: boolean
  default?: string
  models: LLMModel[]
  limits: LLMLimits
}

export interface LLMMessage {
  role: string
  content: string
}

export interface LLMUsage {
  promptTokens: number
  completionTokens: number
  totalTokens: number
}

export interface LLMChatRequest {
  model?: string
  messages: LLMMessage[]
  temperature?: number
  maxOutputTokens?: number
}

export interface LLMChatResult {
  model: string
  message: LLMMessage
  finishReason?: string
  usage?: LLMUsage
}

/** Per-request handler context. */
export interface Context {
  readonly id: JsonRpcId
  readonly method: string
  readonly signal: AbortSignal
  readonly extension: ExtensionIdentity | null
  readonly host: HostIdentity | null
  readonly env: ExtensionEnv
  /** Emit a `$/progress` notification for this request. No-op after the call settled. */
  progress(input: ProgressInput): void
  /** Emit `service.ready` with the loopback port the process actually bound. */
  reportService(port: number, path?: string): void
  /** Send a host request; only methods advertised by `initialize` are allowed. */
  request(method: string, params?: unknown, timeoutMs?: number): Promise<unknown>
  /** Models the host granted to this extension. */
  llmModels(timeoutMs?: number): Promise<LLMModels>
  /** Run one non-streaming chat through the host. */
  llmChat(request: LLMChatRequest, timeoutMs?: number): Promise<LLMChatResult>
}

export type Handler = (ctx: Context, params: unknown) => unknown | Promise<unknown>

export interface ServeOptions {
  /** Method table. Canonical `echo`/`fail`/`slow`/`progress` handlers are ordinary entries. */
  handlers: Record<string, Handler>
  /** Called once, on the first valid `initialize` notification. */
  onInitialize?: (info: InitializeInfo) => void | Promise<void>
  /** Called before the process exits because of `$/shutdown`. */
  onShutdown?: () => void | Promise<void>
  /** Defaults to 4 MiB (as-ext-v1 `frameBytes`). */
  maxFrameBytes?: number
  /** Defaults to 4. Extra concurrent requests fail with `-32004`. */
  maxConcurrent?: number
  /** Defaults to `process.stdin`. */
  input?: Readable
  /** Defaults to `process.stdout`. Protocol frames are the only content written here. */
  output?: Writable
  /** Defaults to `process.stderr`. Logs, warnings and redirected writes go here. */
  errorOutput?: Writable
  /** Defaults to `process.exit`. */
  exit?: (code: number) => void
  /** Defaults to `process.env`. */
  env?: Record<string, string | undefined>
  /** Test hook: console object to redirect. Defaults to the global console. */
  console?: ConsoleLike
}

export interface Server {
  /** Resolves once the server is listening on its input stream. */
  ready: Promise<void>
  /** Stop reading, abort in-flight work, restore stdout/console. Does not exit. */
  close(): Promise<void>
  /** Emit an arbitrary notification (bridge events declared in manifest). */
  notify(method: string, params?: unknown): void
  /** Emit `service.ready` for a loopback service; port is validated. */
  reportService(port: number, path?: string): void
  /** Send a host request; only methods advertised by `initialize` are allowed. */
  request(method: string, params?: unknown, timeoutMs?: number): Promise<unknown>
  /** Models the host granted to this extension. */
  llmModels(timeoutMs?: number): Promise<LLMModels>
  /** Run one non-streaming chat through the host. */
  llmChat(request: LLMChatRequest, timeoutMs?: number): Promise<LLMChatResult>
}
