import type { Writable } from 'node:stream'
import rateLimit from '@fastify/rate-limit'
import Fastify, { LogController, type FastifyInstance } from 'fastify'
import { registerAdmin } from './admin.ts'
import { requestPath } from './auth.ts'
import { registerCart } from './cart.ts'
import { CartStore } from './cart-store.ts'
import type { AppConfig } from './config.ts'
import type { Sql } from './db.ts'
import { GoogleOAuth } from './google.ts'
import { HouseholdStore } from './households.ts'
import { ItemStore } from './items.ts'
import { registerLogin } from './login.ts'
import { registerPasskey, type PasskeyOptions } from './passkey.ts'
import { registerPickup } from './pickup.ts'
import { registerPrivacy } from './privacy.ts'
import { TokenStore } from './tokens.ts'
import type { CartClient, PriceLookup, ProductLookup, TrolleyLookup } from './woolworths/client.ts'
import type { PickupNotifier } from './woolworths/pickup.ts'

declare module 'fastify' {
  interface FastifyInstance {
    /** The store of bearer tokens and admin sessions, which also tells who the users are. */
    tokens: TokenStore
  }
}

const HEALTH_CHECK_PATH = '/healthz'

export interface AppOptions {
  /** The database holding users, tokens and each user's data. */
  sql: Sql
  /** Replaces stdout as the log destination (used by tests). */
  logStream?: Writable
  /** Replaces the global `fetch` for calls to Google (used by tests). */
  fetch?: typeof fetch
  /** Replaces the clock (used by tests). */
  now?: () => number
  /** Resolves a user's Woolworths cart; enables `POST /cart/checkout`, which does not exist without it. */
  cart?: (email: string) => CartClient & TrolleyLookup & Partial<PriceLookup>
  /** Enables `POST /pickup/en-route` and `POST /pickup/arrived`, which do not exist without it. */
  pickup?: PickupNotifier
  /** Resolves a user's product lookup for listing text; without it items are stored without one. */
  lookup?: (email: string) => ProductLookup
  /** Enables `/woolworths/passkey` and the admin page's passkey status; neither exists without it. */
  passkeys?: PasskeyOptions
}

export function buildApp(config: AppConfig, options: AppOptions): FastifyInstance {
  const now = options.now ?? Date.now
  const app = Fastify({
    logger: {
      level: config.logLevel,
      redact: ['req.headers.authorization', 'req.headers.cookie'],
      ...(options.logStream ? { stream: options.logStream } : {}),
    },
    // Replaced by the single `request completed` line below.
    logController: new LogController({ disableRequestLogging: true }),
    trustProxy: config.trustProxy,
  })

  const tokens = new TokenStore(options.sql, now, config.limits.maxTokensPerUser)
  const items = new ItemStore(options.sql)
  const cart = new CartStore(options.sql)
  const households = new HouseholdStore(options.sql, now, config.limits.maxInvitesPerHousehold)
  app.decorate('tokens', tokens)
  const google = new GoogleOAuth({
    clientId: config.googleClientId,
    clientSecret: config.googleClientSecret,
    redirectUri: `${config.publicBaseUrl}/auth/google/callback`,
    ...(options.fetch ? { fetch: options.fetch } : {}),
    now,
  })

  app.addHook('onResponse', async (request, reply) => {
    const status = reply.statusCode
    // Fly polls the health check constantly; keep it out of the default logs.
    const level =
      requestPath(request) === HEALTH_CHECK_PATH
        ? 'debug'
        : status >= 500
          ? 'error'
          : status >= 400
            ? 'warn'
            : 'info'
    request.log[level](
      {
        'http.request.method': request.method,
        ...(request.routeOptions.url && { 'http.route': request.routeOptions.url }),
        'http.response.status_code': status,
        duration_ms: Math.round(reply.elapsedTime),
      },
      'request completed',
    )
  })

  // Routes opt in via `config.rateLimit`; the app is internet-reachable, so
  // the sign-in and cart routes are throttled per client IP, and the
  // authenticated ones also per user.
  void app.register(rateLimit, { global: false })

  // Registered as plugins so they load after the rate limiter and pick up
  // its per-route config.
  void app.register(async (routes) => {
    routes.get('/healthz', async () => ({ status: 'ok' }))
  })

  void registerPrivacy(app)
  void registerLogin(app, { config, sql: options.sql, tokens, google, now })
  void registerAdmin(
    app,
    config,
    tokens,
    items,
    cart,
    households,
    { lookup: options.lookup, passkeys: options.passkeys, woolworths: options.cart },
    now,
  )
  void registerCart(app, config, tokens, items, cart, now)

  if (options.pickup) {
    void registerPickup(app, config, tokens, options.pickup, now)
  }

  if (options.passkeys) {
    void registerPasskey(app, tokens, options.passkeys)
  }

  return app
}
