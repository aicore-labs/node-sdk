/**
 * Compile-time assertions for the typed handler facade. The bodies only run under `tsc`
 * (`tsconfig.test.json`); the single `it()` keeps the file a valid, no-op runtime test.
 */
import { describe, expect, expectTypeOf, it } from 'vitest'
import { defineHandlers } from '../handlers.js'
import type { TypedHandler, TypedHandlers } from '../handlers.js'
import type { ExtensionSchema, MethodName, MethodsOf, SchemaOf } from '../schema.js'
import { serve } from '../server.js'
import type { Context, Handler, Server } from '../types.js'
import type {
  DemoExtensionSchema,
  DemoSettings,
  EchoParams,
  EchoResult,
  WatchAddParams,
  WatchAddResult,
} from './typed-fixtures.js'

type DemoHandlers = TypedHandlers<DemoExtensionSchema>

function assertSchemaDerivation(): void {
  expectTypeOf<MethodName<DemoExtensionSchema>>().toEqualTypeOf<'echo' | 'boom' | 'watch.add'>()
  expectTypeOf<MethodsOf<DemoExtensionSchema>['echo']['params']>().toEqualTypeOf<EchoParams>()
  expectTypeOf<MethodsOf<DemoExtensionSchema>['watch.add']['result']>().toEqualTypeOf<WatchAddResult>()
  expectTypeOf<SchemaOf<DemoExtensionSchema>['settings']>().toEqualTypeOf<DemoSettings>()
  expectTypeOf<Parameters<DemoHandlers['echo']>>().toEqualTypeOf<[Context, EchoParams]>()
  expectTypeOf<ReturnType<DemoHandlers['echo']>>().toEqualTypeOf<EchoResult | Promise<EchoResult> | void>()
  expectTypeOf<TypedHandler<DemoExtensionSchema, 'watch.add'>>().toEqualTypeOf<DemoHandlers['watch.add']>()
  expectTypeOf<MethodName<ExtensionSchema>>().toEqualTypeOf<string>()
}

function assertDefineHandlers(): void {
  const handlers = defineHandlers<DemoExtensionSchema>({
    echo: (ctx, params) => {
      expectTypeOf(ctx).toEqualTypeOf<Context>()
      expectTypeOf(params).toEqualTypeOf<EchoParams>()
      return { value: params.value }
    },
    boom: () => {},
    'watch.add': async (_ctx, params) => {
      expectTypeOf(params).toEqualTypeOf<WatchAddParams>()
      return { id: params.url.length }
    },
  })
  expectTypeOf(handlers).toEqualTypeOf<Record<string, Handler>>()
  expectTypeOf(handlers.echo).toEqualTypeOf<Handler | undefined>()
  expectTypeOf(
    serve<DemoExtensionSchema>({
      handlers: {
        echo: (_ctx, params) => ({ value: params.value }),
        boom: () => null,
        'watch.add': (_ctx, params) => ({ id: params.url.length }),
      },
      maxConcurrent: 2,
    }),
  ).toEqualTypeOf<Server>()
}

function assertDefineThenServe(): void {
  expectTypeOf(
    serve({
      handlers: defineHandlers<DemoExtensionSchema>({
        echo: (_ctx, params) => ({ value: params.value }),
        boom: () => {},
        'watch.add': (_ctx, params) => ({ id: params.url.length }),
      }),
      maxConcurrent: 2,
    }),
  ).toEqualTypeOf<Server>()
}

function assertOpenSchema(): void {
  const handlers = defineHandlers<ExtensionSchema>({ 'any.method': (_ctx, params) => params })
  expectTypeOf(handlers).toEqualTypeOf<Record<string, Handler>>()
  expectTypeOf(
    serve<ExtensionSchema>({ handlers: { 'any.method': (_ctx, params) => params } }),
  ).toEqualTypeOf<Server>()
}

function assertRejections(): void {
  defineHandlers<DemoExtensionSchema>({
    echo: () => ({ value: '' }),
    boom: () => {},
    // @ts-expect-error an unknown method name is not part of the schema
    missing: () => undefined,
  })

  // @ts-expect-error every schema method needs a handler
  defineHandlers<DemoExtensionSchema>({ echo: () => ({ value: '' }) })

  serve<DemoExtensionSchema>({
    handlers: {
      echo: () => ({ value: '' }),
      boom: () => {},
      'watch.add': () => ({ id: 1 }),
      // @ts-expect-error the typed serve overload only accepts schema methods
      unknown: () => undefined,
    },
  })

  defineHandlers<DemoExtensionSchema>({
    // @ts-expect-error params must match the generated params type
    echo: (_ctx, params: { value: number }) => ({ value: String(params.value) }),
    boom: () => {},
    'watch.add': () => ({ id: 1 }),
  })

  defineHandlers<DemoExtensionSchema>({
    // @ts-expect-error the result must match the generated result type
    echo: () => ({ value: 42 }),
    boom: () => {},
    'watch.add': () => ({ id: 1 }),
  })

  serve<DemoExtensionSchema>({
    handlers: {
      // @ts-expect-error the typed serve overload rejects the same params mismatch
      echo: (_ctx, params: { value: number }) => ({ value: String(params.value) }),
      boom: () => {},
      'watch.add': () => ({ id: 1 }),
    },
  })
}

describe('typed handler type surface', () => {
  it('compiles the type-level assertions and keeps serve() untyped', () => {
    expectTypeOf(serve).toBeFunction()
    const assertions = [
      assertSchemaDerivation,
      assertDefineHandlers,
      assertDefineThenServe,
      assertOpenSchema,
      assertRejections,
    ]
    expect(assertions.every((assertion) => typeof assertion === 'function')).toBe(true)
  })
})
