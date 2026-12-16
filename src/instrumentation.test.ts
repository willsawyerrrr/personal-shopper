import { describe, expect, it } from 'vitest'
import { resourceAttributes, shutdownTelemetry } from './instrumentation.ts'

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

describe('shutdownTelemetry', () => {
  it('resolves when no endpoint is configured', async () => {
    await expect(shutdownTelemetry()).resolves.toBeUndefined()
  })
})
