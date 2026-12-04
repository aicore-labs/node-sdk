export { serve, DEFAULT_MAX_CONCURRENT } from './server.js'
export {
  ErrorCodes,
  ErrorMessages,
  JsonRpcError,
  errorMessage,
  invalidParams,
  isJsonRpcError,
} from './errors.js'
export type { ErrorCode } from './errors.js'
export { DEFAULT_MAX_FRAME_BYTES, NdjsonReader, createFrameWriter, encodeFrame } from './framing.js'
export { defineHandlers } from './handlers.js'
export { llmChat, llmModels, LLM_CHAT_METHOD, LLM_MODELS_METHOD } from './llm.js'
export type { HostRequest } from './llm.js'
export type { TypedHandler, TypedHandlers, TypedServeOptions } from './handlers.js'
export { SCHEMA_VERSION } from './schema.js'
export type { ExtensionSchema, MethodName, MethodsOf, SchemaOf, SchemaShape } from './schema.js'
export { decodeFrame, SERVICE_READY_METHOD, SUPPORTED_PROTOCOL } from './protocol.js'
export { createStdoutGuard } from './stdout.js'
export type { StdoutGuard, StdoutGuardOptions, WriteSink } from './stdout.js'
export type {
  ConsoleLike,
  Context,
  ExtensionEnv,
  ExtensionIdentity,
  Handler,
  HostCapabilities,
  HostIdentity,
  InitializeInfo,
  JsonRpcId,
  LLMChatRequest,
  LLMChatResult,
  LLMLimits,
  LLMMessage,
  LLMModel,
  LLMModels,
  LLMUsage,
  ProgressInput,
  Server,
  ServeOptions,
} from './types.js'
