import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Writable } from 'node:stream'
import type { FastifyInstance } from 'fastify'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildApp } from './app.ts'
import { DEFAULT_LIMITS } from './config.ts'
import { CartStore } from './cart-store.ts'
import { itemIdFor, seedItems, signInClient, signInWeb, testConfig } from './testing/app.ts'
import { createTestDb } from './testing/db.ts'
import { FakeGoogle } from './testing/google.ts'
import type { CartClient, PriceLookup, TrolleyLookup } from './woolworths/client.ts'

describe('POST /cart/items', () => {
  let dir: string
  let db: Awaited<ReturnType<typeof createTestDb>>
  let google: FakeGoogle
  let app: FastifyInstance
  let output: string
  let addToCart: ReturnType<typeof vi.fn<CartClient['addToCart']>>
  let cartFor: ReturnType<
    typeof vi.fn<(email: string) => CartClient & TrolleyLookup & Partial<PriceLookup>>
  >
  let bearer: { authorization: string }

  const post = (payload: unknown, headers: Record<string, string> = bearer) =>
    app.inject({ method: 'POST', url: '/cart/items', payload: payload as object, headers })
  const lines = () =>
    output
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line) as Record<string, unknown>)

  beforeEach(async () => {
    output = ''
    dir = await mkdtemp(join(tmpdir(), 'personal-shopper-cart-'))
    db = await createTestDb()
    const config = testConfig(dir, { logLevel: 'info' })
    await seedItems(db.sql, 'milk:\n  stockcode: 123456\n  quantity: 2\n')
    google = await FakeGoogle.create()
    addToCart = vi.fn<CartClient['addToCart']>().mockResolvedValue(undefined)
    cartFor = vi.fn((_email: string) => ({ addToCart, trolley: () => Promise.resolve(new Map()) }))
    const logStream = new Writable({
      write(chunk: Buffer, _encoding, callback) {
        output += chunk.toString()
        callback()
      },
    })
    app = buildApp(config, {
      sql: db.sql,
      logStream,
      fetch: google.fetch,
      cart: cartFor,
    })
    bearer = { authorization: `Bearer ${await signInClient(app, google)}` }
    output = ''
  })

  afterEach(async () => {
    await rm(dir, { recursive: true })
    await db.close()
  })

  it('adds the item to the Personal Shopper cart without contacting Woolworths', async () => {
    const response = await post({ item: '  Milk ' })
    expect(response.statusCode).toBe(200)
    expect(response.json()).toEqual({ item: '  Milk ', stockcode: 123456, quantity: 2, count: 1 })
    expect(cartFor).not.toHaveBeenCalled()
    expect(await new CartStore(db.sql).list('me@example.com')).toEqual([
      { itemId: await itemIdFor(db.sql, 'milk'), count: 1 },
    ])
  })

  it('increments the count of an item already in the cart', async () => {
    await post({ item: 'milk' })
    expect((await post({ item: 'milk' })).json()).toMatchObject({ count: 2 })
  })

  it("reports the item's first candidate's stockcode and quantity", async () => {
    await seedItems(
      db.sql,
      'bars:\n  stockcode: 1\n  quantity: 1\n  alternatives:\n    - stockcode: 2\n      quantity: 4\n',
    )
    expect((await post({ item: 'bars' })).json()).toEqual({
      item: 'bars',
      stockcode: 1,
      quantity: 1,
      count: 1,
    })
  })

  it("adds to the signed-in user's own household's cart", async () => {
    await seedItems(db.sql, 'milk:\n  stockcode: 777\n  quantity: 4\n', 'you@example.com')
    const other = {
      authorization: `Bearer ${await signInClient(app, google, { overrides: { email: 'you@example.com' } })}`,
    }
    const response = await post({ item: 'milk' }, other)
    expect(response.json()).toEqual({ item: 'milk', stockcode: 777, quantity: 4, count: 1 })
    const store = new CartStore(db.sql)
    expect(await store.list('you@example.com')).toHaveLength(1)
    expect(await store.list('me@example.com')).toEqual([])
  })

  it("does not fall back to another user's items", async () => {
    const other = {
      authorization: `Bearer ${await signInClient(app, google, { overrides: { email: 'you@example.com' } })}`,
    }
    expect((await post({ item: 'milk' }, other)).statusCode).toBe(404)
    expect(addToCart).not.toHaveBeenCalled()
  })

  it('logs the request and the cart count without the token', async () => {
    await post({ item: 'milk' })
    expect(lines().find((line) => line.msg === 'added to cart')).toMatchObject({
      itemId: await itemIdFor(db.sql, 'milk'),
      count: 1,
    })
    expect(lines().find((line) => line.msg === 'request completed')).toMatchObject({
      'http.request.method': 'POST',
      'http.route': '/cart/items',
      'http.response.status_code': 200,
    })
    expect(output).not.toContain(bearer.authorization.slice('Bearer '.length))
  })

  it('answers an unmapped item with 404', async () => {
    const response = await post({ item: 'bread' })
    expect(response.statusCode).toBe(404)
    expect(response.json()).toEqual({ error: 'no mapping configured for "bread"' })
    expect(addToCart).not.toHaveBeenCalled()
  })

  it.each([undefined, {}, { item: '' }, { item: '   ' }, { item: 5 }])(
    'answers a missing or empty item (%j) with 400',
    async (payload) => {
      const response = await post(payload)
      expect(response.statusCode).toBe(400)
      expect(response.json()).toEqual({ error: 'item is required' })
      expect(addToCart).not.toHaveBeenCalled()
    },
  )

  it('rejects a missing token with 401 and logs the reason', async () => {
    const response = await post({ item: 'milk' }, {})
    expect(response.statusCode).toBe(401)
    expect(response.json()).toEqual({ error: 'unauthorized' })
    expect(lines().find((line) => line.msg === 'auth rejected')).toMatchObject({
      reason: 'missing_authorization',
      route: '/cart/items',
      method: 'POST',
    })
    expect(addToCart).not.toHaveBeenCalled()
  })

  it('rejects an invalid token with 401', async () => {
    const response = await post({ item: 'milk' }, { authorization: 'Bearer nope' })
    expect(response.statusCode).toBe(401)
    expect(lines().find((line) => line.msg === 'auth rejected')).toMatchObject({
      reason: 'invalid_token',
    })
    expect(output).not.toContain('Bearer nope')
  })

  it('rejects the web session cookie', async () => {
    const cookie = await signInWeb(app, google)
    const response = await post({ item: 'milk' }, { cookie })
    expect(response.statusCode).toBe(401)
    expect(addToCart).not.toHaveBeenCalled()
  })

  it('is rate limited', async () => {
    for (let i = 0; i < 30; i++) {
      await post({ item: 'milk' })
    }
    expect((await post({ item: 'milk' })).statusCode).toBe(429)
  })

  it('limits each user per minute, independently of the others and of their IP', async () => {
    const strict = buildApp(
      testConfig(dir, { limits: { ...DEFAULT_LIMITS, userRequestsPerMinute: 2 } }),
      { sql: db.sql, fetch: google.fetch, cart: cartFor },
    )
    const mine = { authorization: `Bearer ${await signInClient(strict, google)}` }
    const yours = {
      authorization: `Bearer ${await signInClient(strict, google, { overrides: { email: 'you@example.com' } })}`,
    }
    const send = (headers: Record<string, string>, remoteAddress: string) =>
      strict.inject({
        method: 'POST',
        url: '/cart/items',
        payload: { item: 'milk' },
        headers,
        remoteAddress,
      })
    expect((await send(mine, '1.1.1.1')).statusCode).toBe(200)
    expect((await send(mine, '2.2.2.2')).statusCode).toBe(200)
    const limited = await send(mine, '3.3.3.3')
    expect(limited.statusCode).toBe(429)
    expect(limited.json()).toEqual({ error: 'rate_limited' })
    expect(Number(limited.headers['retry-after'])).toBeGreaterThan(0)
    expect((await send(yours, '1.1.1.1')).statusCode).toBe(404)
    await strict.close()
  })
})
