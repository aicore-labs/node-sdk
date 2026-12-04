/**
 * Shapes mirroring `agentstudio-ext types . --lang ts` output (typed-sdk.md §5):
 * interfaces (no index signature) narrowed per manifest entry.
 */

export interface EchoParams {
  value: string
}

export interface EchoResult {
  value: string
}

export interface WatchAddParams {
  url: string
}

export interface WatchAddResult {
  id: number
}

export interface DemoMethods {
  echo: { params: EchoParams; result: EchoResult }
  boom: { params: { reason: string }; result: null }
  'watch.add': { params: WatchAddParams; result: WatchAddResult }
}

export interface DemoEvents {
  'watch.changed': { at: number }
}

export interface DemoTools {
  hello: { args: { name: string }; result: { out: string } }
}

export interface DemoSettings {
  GREETING: string
}

export interface DemoExtensionSchema {
  methods: DemoMethods
  events: DemoEvents
  tools: DemoTools
  settings: DemoSettings
}
