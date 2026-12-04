import { ErrorCodes, describeError } from './errors.js'
import type { JsonRpcId } from './types.js'

export interface DecodedRequest {
  kind: 'request'
  id: JsonRpcId
  method: string
  params: unknown
}

export interface DecodedNotification {
  kind: 'notification'
  method: string
  params: unknown
}

export interface DecodedResponse {
  kind: 'response'
  id: JsonRpcId | null
  result?: unknown
  error?: { code?: number; message?: string; data?: unknown }
}

export interface DecodedInvalid {
  kind: 'invalid'
  code: number
  id?: JsonRpcId
  reason: string
}

export type DecodedFrame = DecodedRequest | DecodedNotification | DecodedResponse | DecodedInvalid

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readId(value: unknown): JsonRpcId | null | undefined {
  if (value === undefined || value === null) return null
  if (typeof value === 'string') return value
  if (typeof value === 'number' && Number.isFinite(value)) return value
  return undefined
}

export { isRecord, readId }

/**
 * Classify one NDJSON line as an as-ext v1 JSON-RPC frame without dispatching it.
 * Strict: a missing or wrong `jsonrpc` field is `-32600`, matching the conformance vectors.
 */
export function decodeFrame(line: string): DecodedFrame {
  let value: unknown
  try {
    value = JSON.parse(line)
  } catch (error) {
    return { kind: 'invalid', code: ErrorCodes.ParseError, reason: `invalid JSON: ${describeError(error)}` }
  }
  if (!isRecord(value)) {
    return { kind: 'invalid', code: ErrorCodes.InvalidRequest, reason: 'frame must be a JSON object' }
  }

  const rawId = readId(value.id)
  if (value.jsonrpc !== '2.0') {
    return {
      kind: 'invalid',
      code: ErrorCodes.InvalidRequest,
      id: rawId === null ? undefined : rawId,
      reason: 'jsonrpc must be "2.0"',
    }
  }

  if (!('method' in value)) {
    if (rawId === undefined) {
      return { kind: 'invalid', code: ErrorCodes.InvalidRequest, reason: 'response id must be a string, number or null' }
    }
    const errorRecord = isRecord(value.error) ? value.error : null
    if (errorRecord) {
      const code = typeof errorRecord.code === 'number' ? errorRecord.code : undefined
      const message = typeof errorRecord.message === 'string' ? errorRecord.message : undefined
      return {
        kind: 'response',
        id: rawId,
        error: {
          ...(code === undefined ? {} : { code }),
          ...(message === undefined ? {} : { message }),
          ...('data' in errorRecord ? { data: errorRecord.data } : {}),
        },
      }
    }
    return { kind: 'response', id: rawId, result: value.result }
  }

  const method = value.method
  if (typeof method !== 'string' || method === '') {
    return {
      kind: 'invalid',
      code: ErrorCodes.InvalidRequest,
      id: rawId === null ? undefined : rawId,
      reason: 'method must be a non-empty string',
    }
  }

  const params = 'params' in value ? value.params : undefined
  if (params !== undefined && params !== null && !isRecord(params) && !Array.isArray(params)) {
    return {
      kind: 'invalid',
      code: ErrorCodes.InvalidParams,
      id: rawId === null ? undefined : rawId,
      reason: 'params must be an object or array',
    }
  }

  if (rawId === undefined) {
    return { kind: 'invalid', code: ErrorCodes.InvalidRequest, reason: 'id must be a string, number or null' }
  }
  if (rawId === null) return { kind: 'notification', method, params }
  return { kind: 'request', id: rawId, method, params }
}
