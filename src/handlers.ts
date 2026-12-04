import type { MethodName, MethodsOf, SchemaShape } from './schema.js'
import type { Context, Handler, ServeOptions } from './types.js'

/**
 * Handler typed by a generated schema entry (typed-sdk.md §9.2). Arguments keep the untyped
 * `Handler` order `(ctx, params)`; `Context` itself stays untyped. Returning `void` still
 * produces `result: null` on the wire.
 */
export type TypedHandler<S extends SchemaShape, K extends MethodName<S>> = (
  ctx: Context,
  params: MethodsOf<S>[K]['params'],
) => MethodsOf<S>[K]['result'] | Promise<MethodsOf<S>[K]['result']> | void

/** Handler map that must declare exactly the methods of the schema. */
export type TypedHandlers<S extends SchemaShape> = {
  [K in MethodName<S>]: TypedHandler<S, K>
}

/** `ServeOptions` with `handlers` narrowed to the schema's methods. */
export type TypedServeOptions<S extends SchemaShape> = Omit<ServeOptions, 'handlers'> & {
  handlers: TypedHandlers<S>
}

/**
 * Type-level bridge from a schema-keyed handler map to the untyped `Handler` map.
 *
 * Nothing is validated at runtime: params still arrive as `unknown` and declared result
 * types are not checked. At runtime this is a single shallow copy — the handler functions
 * themselves are passed through untouched.
 */
export function defineHandlers<S extends SchemaShape>(handlers: TypedHandlers<S>): Record<string, Handler> {
  // The cast only bridges the generic signature; the handler functions are passed through.
  return { ...handlers } as unknown as Record<string, Handler>
}
