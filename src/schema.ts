/**
 * Compile-time schema contract of the typed handler facade (`protocol/typed-sdk.md`
 * §5). Nothing here validates at runtime (§10); `SCHEMA_VERSION` is the only runtime value.
 */

export const SCHEMA_VERSION = 1

/** Open contract every generated schema narrows (§5). */
export interface ExtensionSchema {
  methods: Record<string, { params: unknown; result: unknown }>
  events: Record<string, unknown>
  tools: Record<string, { args: unknown; result: unknown }>
  settings: Record<string, unknown>
}

/**
 * Acceptance constraint for generated schemas. §5 generates `methods`/`events`/`tools`/
 * `settings` as interfaces, which have no implicit index signature, so the records are only
 * required to be objects here and {@link SchemaOf} narrows them. Empty records (`{}`) pass.
 */
export interface SchemaShape {
  methods: object
  events: object
  tools: object
  settings: object
}

type MethodEntry = ExtensionSchema['methods'][string]

type NormalizeMethod<M> = M extends { params: infer P; result: infer R } ? { params: P; result: R } : MethodEntry

/**
 * Normalizes a generated or hand-written schema into the open records the facade indexes, so
 * generic signatures can read `S['methods'][K]['params']` without widening the concrete types.
 * Entries that omit a field degrade to `unknown`, matching typed-sdk.md §1.
 */
export type SchemaOf<S extends SchemaShape = ExtensionSchema> = {
  methods: { [K in keyof S['methods']]: NormalizeMethod<S['methods'][K]> }
  events: { [K in keyof S['events']]: S['events'][K] }
  tools: { [K in keyof S['tools']]: S['tools'][K] }
  settings: { [K in keyof S['settings']]: S['settings'][K] }
}

/** `methods` after normalization; the open `Record<string, …>` for {@link ExtensionSchema}. */
export type MethodsOf<S extends SchemaShape = ExtensionSchema> = SchemaOf<S>['methods']

/** `keyof S['methods']` after normalization; `string` for the untyped {@link ExtensionSchema}. */
export type MethodName<S extends SchemaShape = ExtensionSchema> = Extract<keyof MethodsOf<S>, string>
