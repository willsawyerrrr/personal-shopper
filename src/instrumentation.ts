/**
 * Exports traces and Pino logs to the OTLP endpoint in
 * `OTEL_EXPORTER_OTLP_ENDPOINT` (with `OTEL_EXPORTER_OTLP_HEADERS`); a no-op
 * that loads nothing when it is unset. Loaded with `node --import` so the
 * instrumentations patch `http` and `pino` before Fastify requires them.
 */
let shutdown = async (): Promise<void> => {}

/** Flushes and stops the exporters; safe to call when telemetry is off. */
export const shutdownTelemetry = (): Promise<void> => shutdown()

/**
 * Resource attributes identifying this process. On Fly, `host.id` is the
 * machine ID, which Grafana Application Observability uses to identify the host.
 */
export const resourceAttributes = (env: NodeJS.ProcessEnv): Record<string, string> => ({
  'service.namespace': 'personal-shopper',
  'service.name': 'server',
  'deployment.environment': env.FLY_APP_NAME ? 'production' : 'development',
  'deployment.environment.name': env.FLY_APP_NAME ? 'production' : 'development',
  ...(env.FLY_MACHINE_ID && { 'host.id': env.FLY_MACHINE_ID }),
  ...((env.SERVICE_VERSION || env.FLY_IMAGE_REF) && {
    'service.version': (env.SERVICE_VERSION || env.FLY_IMAGE_REF) as string,
  }),
})

/**
 * Attributes for an outgoing request's client span: `peer.service`, the host,
 * which names the dependency on Grafana's service map, and `server.address`.
 */
export const outgoingAttributes = (request: { origin: string }): Record<string, string> => {
  const { hostname } = new URL(request.origin)
  return { 'peer.service': hostname, 'server.address': hostname }
}

/**
 * An outgoing request's client span name, `<METHOD> <host>`: never the path or
 * query string, which would give span metrics a series per URL.
 */
export const outgoingSpanName = (request: { method: string; origin: string }): string =>
  `${request.method} ${new URL(request.origin).hostname}`

if (process.env.OTEL_EXPORTER_OTLP_ENDPOINT) {
  const [
    { context, logs, propagation, trace },
    { AsyncLocalStorageContextManager },
    { W3CTraceContextPropagator },
    { resourceFromAttributes },
    { BatchSpanProcessor, TracerProvider },
    { BatchLogRecordProcessor, LoggerProvider },
    { OTLPTraceExporter },
    { OTLPLogExporter },
    { registerInstrumentations },
    { HttpInstrumentation },
    { UndiciInstrumentation },
    { PinoInstrumentation },
    { FastifyOtelInstrumentation },
  ] = await Promise.all([
    import('@opentelemetry/api'),
    import('@opentelemetry/context-async-hooks'),
    import('@opentelemetry/core'),
    import('@opentelemetry/resources'),
    import('@opentelemetry/sdk-trace'),
    import('@opentelemetry/sdk-logs'),
    import('@opentelemetry/exporter-trace-otlp-proto'),
    import('@opentelemetry/exporter-logs-otlp-proto'),
    import('@opentelemetry/instrumentation'),
    import('@opentelemetry/instrumentation-http'),
    import('@opentelemetry/instrumentation-undici'),
    import('@opentelemetry/instrumentation-pino'),
    import('@fastify/otel'),
  ])
  const resource = resourceFromAttributes(resourceAttributes(process.env))
  const tracerProvider = new TracerProvider({
    resource,
    spanProcessors: [new BatchSpanProcessor({ exporter: new OTLPTraceExporter() })],
  })
  const loggerProvider = new LoggerProvider({
    resource,
    processors: [new BatchLogRecordProcessor({ exporter: new OTLPLogExporter() })],
  })
  context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable())
  propagation.setGlobalPropagator(new W3CTraceContextPropagator())
  trace.setGlobalTracerProvider(tracerProvider)
  logs.setGlobalLoggerProvider(loggerProvider)
  registerInstrumentations({
    instrumentations: [
      // Every outgoing call is `fetch`, traced by the undici instrumentation.
      new HttpInstrumentation({
        ignoreIncomingRequestHook: (request) => request.url === '/healthz',
        disableOutgoingRequestInstrumentation: true,
      }),
      new UndiciInstrumentation({
        startSpanHook: outgoingAttributes,
        requestHook: (span, request) => span.updateName(outgoingSpanName(request)),
      }),
      new PinoInstrumentation(),
      new FastifyOtelInstrumentation({ registerOnInitialization: true, ignorePaths: '/healthz' }),
    ],
  })
  shutdown = async () => {
    await Promise.all([tracerProvider.shutdown(), loggerProvider.shutdown()])
  }
}
