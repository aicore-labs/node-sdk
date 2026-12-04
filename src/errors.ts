/**
 * JSON-RPC 2.0 error codes and canonical messages for as-ext v1.
 *
 * The numeric values and message texts are copied verbatim from
 * `protocol/methods.json` (`errors`), which is the single source of truth.
 */

export const ErrorCodes = {
  ParseError: -32700,
  InvalidRequest: -32600,
  MethodNotFound: -32601,
  InvalidParams: -32602,
  InternalError: -32603,
  Timeout: -32001,
  Cancelled: -32002,
  ProcessUnavailable: -32003,
  ResourceLimit: -32004,
  UiNotOpen: -32005,
  /** `-32010` and below are extension business codes (`error.data` carries the reason). */
  BusinessErrorFloor: -32010,
} as const

export type ErrorCode = (typeof ErrorCodes)[keyof typeof ErrorCodes]

export const ErrorMessages: Readonly<Record<number, string>> = {
  [ErrorCodes.ParseError]: 'parse error',
  [ErrorCodes.InvalidRequest]: 'invalid request',
  [ErrorCodes.MethodNotFound]: 'method not found or unauthorized',
  [ErrorCodes.InvalidParams]: 'invalid params',
  [ErrorCodes.InternalError]: 'internal error',
  [ErrorCodes.Timeout]: 'timeout',
  [ErrorCodes.Cancelled]: 'cancelled',
  [ErrorCodes.ProcessUnavailable]: 'process unavailable',
  [ErrorCodes.ResourceLimit]: 'resource limit',
  [ErrorCodes.UiNotOpen]: 'ui not open',
  [ErrorCodes.BusinessErrorFloor]: 'business error floor',
}

export function errorMessage(code: number): string {
  return ErrorMessages[code] ?? ErrorMessages[ErrorCodes.InternalError] ?? 'internal error'
}

/** Error thrown by handlers (or the context helpers) to produce a JSON-RPC error response. */
export class JsonRpcError extends Error {
  readonly code: number
  readonly data: unknown

  constructor(code: number, message?: string, data?: unknown) {
    super(message ?? errorMessage(code))
    this.name = 'JsonRpcError'
    this.code = code
    this.data = data
  }
}

export function isJsonRpcError(value: unknown): value is JsonRpcError {
  return value instanceof JsonRpcError
}

/** Human-readable message for unknown thrown values; used only for stderr diagnostics. */
export function describeError(error: unknown): string {
  if (error instanceof Error) return error.message
  return String(error)
}

export function invalidParams(message?: string, data?: unknown): JsonRpcError {
  return new JsonRpcError(ErrorCodes.InvalidParams, message, data)
}
