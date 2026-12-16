import { describe, expect, it } from 'vitest'
import {
  outgoingAttributes,
  outgoingSpanName,
  resourceAttributes,
  shutdownTelemetry,
} from './instrumentation.ts'

describe('resourceAttributes', () => {
  it('identifies a production machine by its ID and image version', () => {
    expect(
      resourceAttributes({
        FLY_APP_NAME: 'app',
        FLY_MACHINE_ID: '148ed193b95089',
        SERVICE_VERSION: 'abc123',
        FLY_IMAGE_REF: 'ref',
      }),
    ).toEqual({
      'service.namespace': 'personal-shopper',
      'service.name': 'server',
      'deployment.environment': 'production',
      'deployment.environment.name': 'production',
      'host.id': '148ed193b95089',
      'service.version': 'abc123',
    })
  })

  it('falls back to the Fly image ref', () => {
    expect(resourceAttributes({ FLY_APP_NAME: 'app', FLY_IMAGE_REF: 'ref' })).toMatchObject({
      'service.version': 'ref',
    })
  })

  it('marks other processes as development without a version', () => {
    expect(resourceAttributes({})).toEqual({
      'service.namespace': 'personal-shopper',
      'service.name': 'server',
      'deployment.environment': 'development',
      'deployment.environment.name': 'development',
    })
  })
})

describe('outgoingAttributes', () => {
  it('names the dependency by its host', () => {
    expect(outgoingAttributes({ origin: 'https://www.woolworths.com.au:443' })).toEqual({
      'peer.service': 'www.woolworths.com.au',
      'server.address': 'www.woolworths.com.au',
    })
  })
})

describe('outgoingSpanName', () => {
  it('names the span by method and host', () => {
    expect(outgoingSpanName({ method: 'GET', origin: 'https://www.woolworths.com.au:443' })).toBe(
      'GET www.woolworths.com.au',
    )
  })
})

describe('shutdownTelemetry', () => {
  it('resolves when no endpoint is configured', async () => {
    await expect(shutdownTelemetry()).resolves.toBeUndefined()
  })
})
