import { ErrorCodes, JsonRpcError, errorMessage } from './errors.js'

/** as-ext-v1 `limits.frameBytes`. */
export const DEFAULT_MAX_FRAME_BYTES = 4 * 1024 * 1024

export interface FrameError {
  code: number
  message: string
  detail?: string
}

export interface NdjsonReaderOptions {
  maxFrameBytes?: number
  /** Called once per non-empty line, without the trailing newline. */
  onFrame(frame: string): void
  /** Non-fatal protocol problem; reading continues with the next line. */
  onError?(error: FrameError): void
  /** The stream is unusable (oversized frame); the reader stops immediately. */
  onFatal?(error: FrameError): void
}

/**
 * NDJSON reader for as-ext v1 framing rules:
 * - buffers partial lines at the byte level (UTF-8 sequences may span chunks),
 * - dispatches a trailing frame terminated by EOF instead of a newline,
 * - ignores empty lines,
 * - treats a frame larger than `maxFrameBytes` as a fatal stream error.
 */
export class NdjsonReader {
  readonly #maxFrameBytes: number
  readonly #options: NdjsonReaderOptions
  #parts: Buffer[] = []
  #size = 0
  #stopped = false

  constructor(options: NdjsonReaderOptions) {
    this.#options = options
    this.#maxFrameBytes = options.maxFrameBytes ?? DEFAULT_MAX_FRAME_BYTES
  }

  get stopped(): boolean {
    return this.#stopped
  }

  push(chunk: Buffer | Uint8Array | string): void {
    if (this.#stopped) return
    const buffer = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : Buffer.from(chunk)
    let start = 0
    while (start < buffer.length) {
      const newline = buffer.indexOf(0x0a, start)
      if (newline === -1) {
        this.#append(buffer.subarray(start))
        this.#enforceSize()
        return
      }
      this.#append(buffer.subarray(start, newline))
      if (!this.#emit(this.#take())) return
      start = newline + 1
    }
  }

  end(): void {
    if (this.#stopped) return
    if (this.#size > 0) {
      const frame = this.#take()
      if (frame.length > this.#maxFrameBytes) {
        this.#fatal()
        return
      }
      this.#dispatch(frame)
    }
    this.#stopped = true
  }

  #append(chunk: Buffer): void {
    if (chunk.length === 0) return
    this.#parts.push(chunk)
    this.#size += chunk.length
  }

  #take(): Buffer {
    const frame = this.#parts.length === 1 ? (this.#parts[0] as Buffer) : Buffer.concat(this.#parts, this.#size)
    this.#parts = []
    this.#size = 0
    return frame
  }

  #emit(frame: Buffer): boolean {
    if (frame.length > this.#maxFrameBytes) {
      this.#fatal()
      return false
    }
    this.#dispatch(frame)
    return true
  }

  #dispatch(frame: Buffer): void {
    let line = frame.toString('utf8')
    if (line.endsWith('\r')) line = line.slice(0, -1)
    if (line.trim() === '') return
    this.#options.onFrame(line)
  }

  #enforceSize(): void {
    if (this.#size > this.#maxFrameBytes) this.#fatal()
  }

  #fatal(): void {
    if (this.#stopped) return
    this.#stopped = true
    this.#parts = []
    this.#size = 0
    const detail = `frame exceeds ${this.#maxFrameBytes} bytes`
    this.#options.onFatal?.({ code: ErrorCodes.ResourceLimit, message: errorMessage(ErrorCodes.ResourceLimit), detail })
    this.#options.onError?.({ code: ErrorCodes.ResourceLimit, message: errorMessage(ErrorCodes.ResourceLimit), detail })
  }
}

/** Serialize one JSON-RPC frame as a single NDJSON line. Throws on non-JSON values. */
export function encodeFrame(frame: unknown): string {
  const json = JSON.stringify(frame)
  if (json === undefined) {
    throw new JsonRpcError(ErrorCodes.InternalError, 'frame is not JSON serializable')
  }
  return `${json}\n`
}

/** Writer that emits exactly one line per frame through `write`. */
export function createFrameWriter(write: (line: string) => void): (frame: unknown) => void {
  return (frame: unknown) => {
    write(encodeFrame(frame))
  }
}
