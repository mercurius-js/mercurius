'use strict'

const fp = require('fastify-plugin')
const routes = require('./lib/routes')
const { compileQuery, isCompiledQuery } = require('graphql-jit')
const { Factory } = require('single-user-cache')
const {
  parse,
  buildSchema,
  getOperationAST,
  GraphQLObjectType,
  GraphQLScalarType,
  GraphQLEnumType,
  GraphQLInterfaceType,
  GraphQLUnionType,
  GraphQLSchema,
  extendSchema,
  validate,
  validateSchema,
  specifiedRules,
  execute,
  versionInfo,
  GraphQLError
} = require('graphql')
// `validateExecutionArgs` (graphql@17) replaces `buildExecutionContext`
// (graphql@16, removed in @17). Same params, same return shape (an array of
// `GraphQLError` on invalid variables), so this is a safe drop-in swap to
// support both major versions at once.
const {
  validateExecutionArgs,
  buildExecutionContext
} = require('graphql/execution/execute')
const validateArgs = validateExecutionArgs || buildExecutionContext

// Coerces variables as graphql-js does, returning its errors if any
function getVariableErrors (schema, document, rootValue, contextValue, variableValues, operationName) {
  const result = validateArgs({ schema, document, rootValue, contextValue, variableValues, operationName })
  return Array.isArray(result) ? result : undefined
}

const queryDepth = require('./lib/queryDepth')
const mq = require('mqemitter')
const { PubSub, withFilter } = require('./lib/subscriber')
const persistedQueryDefaults = require('./lib/persistedQueryDefaults')
const createAdaptiveJit = require('./lib/adaptive-jit')
const { jitCoercesVariablesAlike } = require('./lib/jit-coercion')
const QueryCache = require('./lib/query-cache')
const stringify = require('safe-stable-stringify')
const {
  ErrorWithProps,
  defaultErrorFormatter,
  addErrorsToExecutionResult,
  MER_ERR_GQL_INVALID_SCHEMA,
  MER_ERR_GQL_VALIDATION,
  MER_ERR_INVALID_OPTS,
  MER_ERR_METHOD_NOT_ALLOWED,
  MER_ERR_INVALID_MULTIPART_ACCEPT_HEADER,
  MER_ERR_DEFER_NOT_SUPPORTED
} = require('./lib/errors')
const { Hooks, assignLifeCycleHooksToContext, assignApplicationHooksToContext } = require('./lib/hooks')
const { assertClientAst } = require('./lib/assert-client-ast')
const { kLoaders, kFactory, kSubscriptionFactory, kHooks } = require('./lib/symbols')
const {
  preParsingHandler,
  preValidationHandler,
  preExecutionHandler,
  onResolutionHandler,
  onExtendSchemaHandler
} = require('./lib/handlers')
const { normalizeCSRFConfig } = require('./lib/csrf')
const { isValidServerProtocol } = require('./lib/subscription-protocol')
const {
  MULTIPART_CONTENT_TYPE,
  isDeferSupported,
  addDeferDirective,
  acceptsDeferMultipart,
  createMultipartStream,
  executeIncrementally
} = require('./lib/defer')

// Clones a GraphQL AST while keeping the read-only `loc` by reference
function cloneDocument (node) {
  if (typeof node !== 'object' || node === null) {
    return node
  }
  if (Array.isArray(node)) {
    return node.map(cloneDocument)
  }
  const copy = {}
  for (const key of Object.keys(node)) {
    copy[key] = key === 'loc' ? node.loc : cloneDocument(node[key])
  }
  return copy
}

// Default bound on the total length of the query strings held by each
// query cache. Parsed documents can be several hundred times larger than
// their source text, so the caches must be bounded by size as well as by
// number of entries.
const DEFAULT_CACHE_MAX_SIZE = 1024 * 1024

function buildCache (opts) {
  let maxEntries = 1024
  if (Object.prototype.hasOwnProperty.call(opts, 'cache')) {
    const isBoolean = typeof opts.cache === 'boolean'
    const isNumber = typeof opts.cache === 'number'

    if (isBoolean && opts.cache === false) {
      // no cache
      return null
    } else if (isNumber) {
      if (!(opts.cache > 0)) {
        throw new MER_ERR_INVALID_OPTS('the cache option must be a number greater than 0')
      }
      // cache size as specified
      maxEntries = opts.cache
    } else if (!isBoolean) {
      throw new MER_ERR_INVALID_OPTS('Cache type is not supported')
    }
  }

  let maxSize = DEFAULT_CACHE_MAX_SIZE
  if (opts.cacheMaxSize !== undefined) {
    if (typeof opts.cacheMaxSize !== 'number' || !(opts.cacheMaxSize > 0)) {
      throw new MER_ERR_INVALID_OPTS('the cacheMaxSize option must be a number greater than 0')
    }
    maxSize = opts.cacheMaxSize
  }

  return new QueryCache({ maxEntries, maxSize })
}

// Validation errors reference AST nodes, and through their locations the
// whole token list of the document; until `stack` is read they also retain
// the validation context. Copy only what is needed to report them, so that
// caching the errors does not retain the parsed document.
function detachValidationErrors (errors) {
  const detached = new Array(errors.length)
  for (let i = 0; i < errors.length; i++) {
    const error = errors[i]
    const copy = versionInfo.major >= 17
      ? new GraphQLError(error.message, { path: error.path, extensions: error.extensions })
      : new GraphQLError(error.message, undefined, undefined, undefined, error.path, undefined, error.extensions)
    copy.locations = error.locations
    copy.stack = error.stack
    detached[i] = copy
  }
  return detached
}

function parseJitOptions (jit) {
  if (typeof jit === 'undefined') {
    return {
      minJit: 0,
      adaptiveJitOptions: null
    }
  }

  if (typeof jit === 'number') {
    return {
      minJit: jit,
      adaptiveJitOptions: null
    }
  }

  if (!jit || typeof jit !== 'object' || Array.isArray(jit)) {
    throw new MER_ERR_INVALID_OPTS('the jit option must be a number')
  }

  const adaptiveJitOptions = {
    minCount: jit.minCount ?? 3,
    eluThreshold: jit.eluThreshold ?? 0.8,
    maxCompilePerTick: jit.maxCompilePerTick ?? 1,
    maxQueueSize: jit.maxQueueSize ?? 100
  }

  if (!Number.isInteger(adaptiveJitOptions.minCount) || adaptiveJitOptions.minCount < 0) {
    throw new MER_ERR_INVALID_OPTS('jit.minCount must be a non-negative integer')
  }

  if (typeof adaptiveJitOptions.eluThreshold !== 'number' || Number.isNaN(adaptiveJitOptions.eluThreshold) || adaptiveJitOptions.eluThreshold < 0 || adaptiveJitOptions.eluThreshold > 1) {
    throw new MER_ERR_INVALID_OPTS('jit.eluThreshold must be a number between 0 and 1')
  }

  if (!Number.isInteger(adaptiveJitOptions.maxCompilePerTick) || adaptiveJitOptions.maxCompilePerTick <= 0) {
    throw new MER_ERR_INVALID_OPTS('jit.maxCompilePerTick must be a positive integer')
  }

  if (!Number.isInteger(adaptiveJitOptions.maxQueueSize) || adaptiveJitOptions.maxQueueSize <= 0) {
    throw new MER_ERR_INVALID_OPTS('jit.maxQueueSize must be a positive integer')
  }

  return {
    minJit: 0,
    adaptiveJitOptions
  }
}

const mercurius = fp(async function (app, opts) {
  const lru = buildCache(opts)
  const lruErrors = buildCache(opts)

  if (lru && opts.validationRules && typeof opts.validationRules === 'function') {
    throw new MER_ERR_INVALID_OPTS('Using a function for the validationRules is incompatible with query caching')
  }

  const { minJit, adaptiveJitOptions } = parseJitOptions(opts.jit)
  const defer = opts.defer === true

  if (defer) {
    if (minJit > 0 || adaptiveJitOptions !== null) {
      throw new MER_ERR_INVALID_OPTS('the defer and jit options cannot be used together')
    }
    if (!isDeferSupported()) {
      throw new MER_ERR_INVALID_OPTS('the defer option requires graphql@17')
    }
  }
  const queryDepthLimit = opts.queryDepth
  const errorFormatter = typeof opts.errorFormatter === 'function' ? opts.errorFormatter : defaultErrorFormatter
  // Accepting a client-supplied GraphQL AST, sent as JSON in the `query`,
  // bypasses the grammar that normally guarantees every literal carries the
  // right JS type. It is off by default; opt-in users are responsible for
  // the documents their clients send.
  const astInput = opts.astInput === true

  // Configure CSRF prevention
  const csrfConfig = normalizeCSRFConfig(opts.csrfPrevention)

  opts.graphql = opts.graphql || {}
  const gqlParseOpts = opts.graphql.parseOptions || {}
  const gqlValidateOpts = opts.graphql.validateOptions || {}

  if (opts.persistedQueries) {
    if (opts.onlyPersisted) {
      opts.persistedQueryProvider = persistedQueryDefaults.preparedOnly(opts.persistedQueries)

      // Disable GraphiQL
      opts.graphiql = false
      opts.ide = false
    } else {
      opts.persistedQueryProvider = persistedQueryDefaults.prepared(opts.persistedQueries)
    }
  } else if (opts.onlyPersisted) {
    throw new MER_ERR_INVALID_OPTS('onlyPersisted is true but there are no persistedQueries')
  }

  if (opts.persistedQueryProvider) {
    if (opts.persistedQueryProvider.getHash) {
      if (!opts.persistedQueryProvider.getQueryFromHash) {
        throw new MER_ERR_INVALID_OPTS('persistedQueryProvider: getQueryFromHash is required when getHash is provided')
      }
    } else {
      throw new MER_ERR_INVALID_OPTS('persistedQueryProvider: getHash is required')
    }

    if (opts.persistedQueryProvider.getHashForQuery) {
      if (!opts.persistedQueryProvider.saveQuery) {
        throw new MER_ERR_INVALID_OPTS('persistedQueryProvider: saveQuery is required when getHashForQuery is provided')
      }
    }
  }

  const root = {}
  const subscriptionOpts = opts.subscription
  let emitter

  let subscriber
  let verifyClient
  let subscriptionContextFn
  let onConnect
  let onDisconnect
  let keepAlive
  let fullWsTransport
  let wsDefaultSubprotocol
  let queueHighWaterMark
  let maxActiveOperationsPerConnection
  let maxPayload

  if (typeof subscriptionOpts === 'object') {
    if (subscriptionOpts.pubsub) {
      subscriber = subscriptionOpts.pubsub
    } else {
      emitter = subscriptionOpts.emitter || mq()
      subscriber = new PubSub(emitter)
    }
    verifyClient = subscriptionOpts.verifyClient
    subscriptionContextFn = subscriptionOpts.context
    onConnect = subscriptionOpts.onConnect
    onDisconnect = subscriptionOpts.onDisconnect
    keepAlive = subscriptionOpts.keepAlive
    fullWsTransport = subscriptionOpts.fullWsTransport
    wsDefaultSubprotocol = subscriptionOpts.wsDefaultSubprotocol
    queueHighWaterMark = subscriptionOpts.queueHighWaterMark
    maxActiveOperationsPerConnection = subscriptionOpts.maxActiveOperationsPerConnection
    maxPayload = subscriptionOpts.maxPayload
  } else if (subscriptionOpts === true) {
    emitter = mq()
    subscriber = new PubSub(emitter)
  }

  if (subscriptionOpts) {
    fastifyGraphQl.pubsub = subscriber
  }

  let schema = opts.schema

  if (Array.isArray(schema)) {
    if (schema.some(s => typeof s !== 'string')) {
      throw new MER_ERR_INVALID_OPTS('when providing an array to the "schema" option, only string schemas are allowed')
    }

    schema = schema.join('\n')
  }

  if (typeof schema === 'string') {
    schema = buildSchema(schema)
  } else if (!opts.schema) {
    schema = new GraphQLSchema({
      query: new GraphQLObjectType({
        name: 'Query',
        fields: {}
      }),
      mutation: opts.defineMutation
        ? new GraphQLObjectType({
          name: 'Mutation',
          fields: {}
        })
        : undefined
    })
  }

  if (wsDefaultSubprotocol) {
    if (!isValidServerProtocol(wsDefaultSubprotocol)) {
      throw new MER_ERR_INVALID_OPTS('wsDefaultSubprotocol must be either graphql-ws or graphql-transport-ws')
    }
  }
  if (queueHighWaterMark) {
    if (typeof queueHighWaterMark !== 'number' || queueHighWaterMark <= 0) {
      throw new MER_ERR_INVALID_OPTS('queueHighWaterMark must be a positive number')
    }
  }
  if (maxActiveOperationsPerConnection !== undefined && maxActiveOperationsPerConnection !== null) {
    if (!Number.isInteger(maxActiveOperationsPerConnection) || maxActiveOperationsPerConnection <= 0) {
      throw new MER_ERR_INVALID_OPTS('maxActiveOperationsPerConnection must be a positive integer or null')
    }
  }
  // ws converts maxPayload to a signed 32-bit integer. Larger values can
  // wrap to zero or negative and silently disable its message-size check.
  if (maxPayload !== undefined && (!Number.isInteger(maxPayload) || maxPayload <= 0 || maxPayload > 0x7fffffff)) {
    throw new MER_ERR_INVALID_OPTS('maxPayload must be an integer between 1 and 2147483647')
  }

  fastifyGraphQl.schema = defer ? addDeferDirective(schema) : schema

  app.addHook('onReady', async function () {
    const schemaValidationErrors = validateSchema(fastifyGraphQl.schema)
    if (schemaValidationErrors.length === 1) {
      throw schemaValidationErrors[0]
    } else if (schemaValidationErrors.length > 1) {
      const err = new MER_ERR_GQL_INVALID_SCHEMA()
      err.errors = schemaValidationErrors
      throw err
    }
  })

  const graphqlCtx = Symbol('ctx')

  // Subscriptions received over WebSocket are executed without going through
  // fastifyGraphQl(), so they need the same validation as any other document.
  function validateDocument (document, source, variables, operationName) {
    let validationRules = []
    if (opts.validationRules) {
      validationRules = Array.isArray(opts.validationRules)
        ? opts.validationRules
        : opts.validationRules({ source, variables, operationName })
    }
    return validate(fastifyGraphQl.schema, document, [...specifiedRules, ...validationRules], gqlValidateOpts)
  }

  if (opts.routes !== false) {
    const optsIde = opts.graphiql || opts.ide
    app.register(routes, {
      errorHandler: opts.errorHandler,
      errorFormatter: opts.errorFormatter,
      ide: optsIde,
      prefix: opts.prefix,
      path: opts.path,
      context: opts.context,
      persistedQueryProvider: opts.persistedQueryProvider,
      allowBatchedQueries: opts.allowBatchedQueries,
      subscriber,
      verifyClient,
      onConnect,
      onDisconnect,
      entityResolversFactory: undefined,
      subscriptionContextFn,
      keepAlive,
      fullWsTransport,
      wsDefaultSubprotocol,
      queueHighWaterMark,
      maxActiveOperationsPerConnection,
      maxPayload,
      queryDepthLimit,
      validateDocument,
      additionalRouteOptions: opts.additionalRouteOptions,
      csrfConfig
    })
  }

  app.decorateReply(graphqlCtx, null)

  app.decorateReply('graphql', function (source, context, variables, operationName) {
    if (!context) {
      context = {}
    }

    context = Object.assign(context, { reply: this, app })
    if (app[kFactory]) {
      if (!opts.allowBatchedQueries || !this[kLoaders]) {
        this[kLoaders] = app[kFactory].create(context)
      }
    }

    return app.graphql(source, context, variables, operationName)
  })

  app.decorate('graphql', fastifyGraphQl)

  const adaptiveJit = adaptiveJitOptions !== null
    ? createAdaptiveJit({
      getSchema: () => fastifyGraphQl.schema,
      compileQuery,
      compilerOptions: opts.compilerOptions,
      ...adaptiveJitOptions
    })
    : null

  if (adaptiveJit) {
    app.addHook('onClose', async function () {
      adaptiveJit.clear()
    })
  }

  fastifyGraphQl.replaceSchema = function (s) {
    if (!s || typeof s !== 'object') {
      throw new MER_ERR_INVALID_OPTS('Must provide valid Document AST')
    }

    fastifyGraphQl.schema = defer ? addDeferDirective(s) : s

    if (lru) {
      lru.clear()
    }
    if (lruErrors) {
      lruErrors.clear()
    }
    if (adaptiveJit) {
      adaptiveJit.clear()
    }
  }

  fastifyGraphQl.extendSchema = fastifyGraphQl.extendSchema || function (s) {
    if (typeof s === 'string') {
      s = parse(s, gqlParseOpts)
    } else if (!s || typeof s !== 'object') {
      throw new MER_ERR_INVALID_OPTS('Must provide valid Document AST')
    }

    fastifyGraphQl.schema = extendSchema(fastifyGraphQl.schema, s)

    const context = assignApplicationHooksToContext({}, fastifyGraphQl[kHooks])

    if (context.onExtendSchema !== null) {
      return onExtendSchemaHandler({ schema: fastifyGraphQl.schema, context })
    }
  }

  fastifyGraphQl.defineResolvers = fastifyGraphQl.defineResolvers || function (resolvers) {
    const subscriptionTypeName = (schema.getSubscriptionType() || {}).name || 'Subscription'
    const subscriptionsActive = !!fastifyGraphQl.pubsub

    for (const name of Object.keys(resolvers)) {
      const type = fastifyGraphQl.schema.getType(name)

      if (typeof resolvers[name] === 'function') {
        root[name] = resolvers[name]
      } else if (type instanceof GraphQLObjectType) {
        const fields = type.getFields()
        const resolver = resolvers[name]
        if (resolver.isTypeOf) {
          type.isTypeOf = resolver.isTypeOf
          delete resolver.isTypeOf
        }
        for (const prop of Object.keys(resolver)) {
          if (subscriptionsActive && name === subscriptionTypeName) {
            // With GraphQL 17, `toConfig()` used by `extendSchema()` is part of the `GraphQLField` prototype
            fields[prop] = Object.setPrototypeOf({
              ...fields[prop],
              ...resolver[prop]
            }, Object.getPrototypeOf(fields[prop]))
          } else if (prop === '__resolveReference') {
            // TODO Investigate a way to remove this requirement
            // Required to integrate the gateway
            type.resolveReference = resolver[prop]
          } else if (fields[prop]) {
            fields[prop].resolve = resolver[prop]
          } else {
            throw new MER_ERR_INVALID_OPTS(`Cannot find field ${prop} of type ${type}`)
          }
        }
      } else if (type instanceof GraphQLScalarType || type instanceof GraphQLEnumType) {
        let resolver = resolvers[name]
        // GraphQL 17 creates aliases between legacy and new scalar coercion methods only
        // during construction, so fill any missing alias before applying the resolver
        if (versionInfo.major >= 17 && type instanceof GraphQLScalarType) {
          resolver = {
            ...resolver,
            serialize: resolver.serialize ?? resolver.coerceOutputValue ?? type.serialize,
            parseValue: resolver.parseValue ?? resolver.coerceInputValue ?? type.parseValue,
            coerceOutputValue: resolver.coerceOutputValue ?? resolver.serialize ?? type.coerceOutputValue,
            coerceInputValue: resolver.coerceInputValue ?? resolver.parseValue ?? type.coerceInputValue
          }
        }
        for (const prop of Object.keys(resolver)) {
          type[prop] = resolver[prop]
        }
      } else if (type instanceof GraphQLInterfaceType || type instanceof GraphQLUnionType) {
        const resolver = resolvers[name]
        type.resolveType = resolver.resolveType
      } else {
        throw new MER_ERR_INVALID_OPTS(`Cannot find type ${name}`)
      }
    }
  }

  let factory
  let subscriptionFactory

  fastifyGraphQl.defineLoaders = fastifyGraphQl.defineLoaders || function (loaders) {
    // set up the loaders factory
    if (!factory) {
      factory = new Factory()
      app.decorateReply(kLoaders)
      app.decorate(kFactory, factory)
    }

    if (!subscriptionFactory) {
      subscriptionFactory = new Factory()
      app.decorate(kSubscriptionFactory, subscriptionFactory)
    }

    function defineLoader (name, opts) {
      // async needed because of throw
      return async function (obj, params, ctx, info) {
        const { reply } = ctx
        if (!reply) {
          throw new MER_ERR_INVALID_OPTS('loaders only work via reply.graphql()')
        }

        const query = opts.cache === false ? { obj, params, info } : { obj, params }

        return reply[kLoaders][name](query)
      }
    }

    function serialize (query) {
      if (query.info) {
        return stringify({ obj: query.obj, params: query.params })
      }
      return query
    }

    const resolvers = {}
    for (const typeKey of Object.keys(loaders)) {
      const type = loaders[typeKey]
      resolvers[typeKey] = {}
      for (const prop of Object.keys(type)) {
        const name = typeKey + '-' + prop
        const toAssign = [{}, type[prop].opts || {}]
        if (opts.cache === false) {
          toAssign.push({
            cache: false
          })
        }
        const factoryOpts = Object.assign(...toAssign)
        resolvers[typeKey][prop] = defineLoader(name, factoryOpts)
        if (typeof type[prop] === 'function') {
          factory.add(name, factoryOpts, type[prop], serialize)
          subscriptionFactory.add(name, { cache: false }, type[prop], serialize)
        } else {
          factory.add(name, factoryOpts, type[prop].loader, serialize)
          subscriptionFactory.add(name, Object.assign({}, type[prop].opts, { cache: false }), type[prop].loader, serialize)
        }
      }
    }
    fastifyGraphQl.defineResolvers(resolvers)
  }

  fastifyGraphQl.transformSchema = function (schemaTransforms) {
    if (!Array.isArray(schemaTransforms)) {
      schemaTransforms = [schemaTransforms]
    }

    for (const transformFn of schemaTransforms) {
      fastifyGraphQl.replaceSchema(transformFn(fastifyGraphQl.schema))
    }
  }

  if (opts.resolvers) {
    fastifyGraphQl.defineResolvers(opts.resolvers)
  }

  if (opts.loaders) {
    fastifyGraphQl.defineLoaders(opts.loaders)
  }

  if (opts.schemaTransforms) {
    fastifyGraphQl.transformSchema(opts.schemaTransforms)
  }

  fastifyGraphQl[kHooks] = new Hooks()

  // Wrapper that we expose to the user for GraphQL hooks handling
  fastifyGraphQl.addHook = function (name, fn) {
    this[kHooks].add(name, fn)
  }

  async function fastifyGraphQl (source, context, variables, operationName) {
    if (!context) {
      context = {}
    }

    context = Object.assign(context, { app: this, errors: null })
    context = assignLifeCycleHooksToContext(context, fastifyGraphQl[kHooks])
    const reply = context.reply

    // Trigger preParsing hook
    if (context.preParsing !== null && typeof source === 'string') {
      await preParsingHandler({ schema: fastifyGraphQl.schema, source, context })
    }

    // Parse, with a little lru
    const cached = lru !== null && lru.get(source)
    let document = null
    if (!cached) {
      // We use two caches to avoid errors bust the good
      // cache. This is a protection against DoS attacks
      const cachedError = lruErrors !== null && lruErrors.get(source)

      if (cachedError) {
        // this query errored
        const err = new MER_ERR_GQL_VALIDATION()
        err.errors = cachedError.validationErrors
        throw err
      }

      let fromJsonAst = false
      try {
        // A non-string source is a pre-parsed document passed to
        // `app.graphql()` by server code: the HTTP routes and the WebSocket
        // transport only accept `query` as a string.
        document = typeof source === 'string'
          ? parse(source, gqlParseOpts)
          : cloneDocument(source)
      } catch (syntaxError) {
        try {
          // Do not try to JSON.parse maxToken exceeded validation errors
          // Match GraphQL 16 (`more that`) and GraphQL 17 (`more than`) maxTokens messages
          if (gqlParseOpts.maxTokens && (
            syntaxError.message === `Syntax Error: Document contains more that ${gqlParseOpts.maxTokens} tokens. Parsing aborted.` ||
            syntaxError.message === `Syntax Error: Document contains more than ${gqlParseOpts.maxTokens} tokens. Parsing aborted.`
          )) {
            throw syntaxError
          }

          // A JSON-encoded AST sent as the `query` is only accepted when the
          // `astInput` option is enabled
          if (!astInput) {
            throw syntaxError
          }

          // Try to parse the source as ast
          document = JSON.parse(source)
          fromJsonAst = true
        } catch {
          const err = new MER_ERR_GQL_VALIDATION()
          err.errors = [syntaxError]
          throw err
        }
      }

      // A document built by `parse()` is checked against the GraphQL grammar.
      // A JSON-encoded AST comes from the client and is not: graphql-js only
      // checks a literal's `kind`, not the JS type of its `value`, so e.g. an
      // object where a string is expected would reach the resolver. Validate
      // it now so it cannot smuggle a wrong-typed value into a resolver.
      if (fromJsonAst) {
        try {
          assertClientAst(document)
        } catch (astError) {
          const err = new MER_ERR_GQL_VALIDATION()
          err.errors = [astError]
          throw err
        }
      }

      // Trigger preValidation hook
      if (context.preValidation !== null) {
        await preValidationHandler({ schema: fastifyGraphQl.schema, document, context })
      }

      // Validate
      let validationRules = []
      if (opts.validationRules) {
        if (Array.isArray(opts.validationRules)) {
          validationRules = opts.validationRules
        } else {
          validationRules = opts.validationRules({ source, variables, operationName })
        }
      }
      const validationErrors = validate(fastifyGraphQl.schema, document, [...specifiedRules, ...validationRules], gqlValidateOpts)

      if (validationErrors.length > 0) {
        if (lruErrors) {
          lruErrors.set(source, { validationErrors: detachValidationErrors(validationErrors) })
        }
        const err = new MER_ERR_GQL_VALIDATION()
        err.errors = validationErrors
        throw err
      }

      if (typeof queryDepthLimit === 'number') {
        const queryDepthErrors = queryDepth(document.definitions, queryDepthLimit)

        if (queryDepthErrors.length > 0) {
          const err = new MER_ERR_GQL_VALIDATION()
          err.errors = queryDepthErrors
          throw err
        }
      }

      if (lru) {
        lru.set(source, { document, validationErrors, count: 1, jit: null })
      }
    } else {
      document = cached.document
    }

    // The operation this request runs. The GET/HEAD guard and the JIT cache
    // must both use it, so that the guard checks what is actually executed.
    const operationAST = getOperationAST(document, operationName)

    // HEAD is included because Fastify exposes a HEAD route for every GET route
    // by default, sharing the same handler
    const method = reply && reply.request.raw.method
    if ((method === 'GET' || method === 'HEAD') && !reply.request.ws) {
      // Refuse rather than guess when no operation matches
      if (operationAST === null) {
        const err = new MER_ERR_GQL_VALIDATION()
        err.errors = [new GraphQLError(operationName != null
          ? `Unknown operation named "${operationName}".`
          : 'Must provide operation name if query contains multiple operations.')]
        throw err
      }

      // let's validate we cannot do mutations here
      if (operationAST.operation !== 'query') {
        const err = new MER_ERR_METHOD_NOT_ALLOWED()
        err.errors = [new Error('Operation cannot be performed via a GET request')]
        throw err
      }
    }

    if (cached && adaptiveJit) {
      cached.count++
    }

    // Compiled functions are kept per operation, as a document can contain
    // several and each function runs only the one it was compiled for. Once
    // a document is hot, each of its operations is compiled on its first use.
    const shouldCompileJit = minJit > 0 && cached && cached.count++ >= minJit &&
      operationAST !== null && !(cached.jit !== null && cached.jit.has(operationAST))
    // Validate variables, also on the request that compiles the operation:
    // graphql-jit does not reject every value that graphql-js does
    if (variables !== undefined) {
      const errors = getVariableErrors(fastifyGraphQl.schema, document, root, context, variables, operationName)
      if (errors !== undefined) {
        const err = new MER_ERR_GQL_VALIDATION()
        err.errors = errors
        throw err
      }
    }

    // Trigger preExecution hook
    let modifiedSchema
    let modifiedDocument
    let modifiedVariables
    if (context.preExecution !== null) {
      ({ modifiedSchema, modifiedDocument, modifiedVariables } = await preExecutionHandler({
        schema: fastifyGraphQl.schema,
        document,
        context,
        variables
      }))
    }

    // can compile only when the schema and document are not modified;
    // otherwise a later request for this operation compiles it. An operation
    // whose variables graphql-jit would coerce differently is kept as null,
    // so that it always runs through `execute`.
    if (shouldCompileJit && !modifiedSchema && !modifiedDocument) {
      if (cached.jit === null) {
        cached.jit = new Map()
      }
      cached.jit.set(operationAST, jitCoercesVariablesAlike(fastifyGraphQl.schema, operationAST)
        ? compileQuery(fastifyGraphQl.schema, document, operationAST.name?.value, opts.compilerOptions)
        : null)
    }

    if (adaptiveJit && !modifiedSchema && !modifiedDocument) {
      adaptiveJit.maybeEnqueue(cached, document, operationAST)
    }

    const jit = cached && cached.jit !== null && !modifiedSchema && !modifiedDocument
      ? cached.jit.get(operationAST)
      : undefined
    if (jit != null && isCompiledQuery(jit)) {
      // graphql-jit coerces variables itself: check the ones a preExecution
      // hook replaced as `execute` would, and answer as it does
      if (modifiedVariables) {
        const errors = getVariableErrors(fastifyGraphQl.schema, document, root, context, modifiedVariables, operationName)
        if (errors !== undefined) {
          return maybeFormatErrors({ errors }, context)
        }
      }
      const execution = await jit.query(root, context, modifiedVariables || variables || {})
      return maybeFormatErrors(execution, context)
    }

    // graphql@17 refuses to run `execute` on a schema that contains @defer,
    // so every operation goes through the incremental executor when enabled.
    const execution = await (defer ? executeIncrementally : execute)({
      schema: modifiedSchema || fastifyGraphQl.schema,
      document: modifiedDocument || document,
      rootValue: root,
      contextValue: context,
      variableValues: modifiedVariables || variables,
      operationName
    })

    if (execution.initialResult) {
      return sendIncrementalResult(execution, context)
    }

    return maybeFormatErrors(execution, context)
  }

  async function sendIncrementalResult (execution, context) {
    const { reply } = context

    // Called through app.graphql() without an HTTP reply: hand back the
    // incremental results to the caller.
    if (!reply) {
      return processIncrementalResult(execution, context)
    }

    if (context.operationsCount !== undefined) {
      throw new MER_ERR_DEFER_NOT_SUPPORTED('in batched queries')
    }

    if (reply.request.ws) {
      throw new MER_ERR_DEFER_NOT_SUPPORTED('over WebSocket')
    }

    if (!acceptsDeferMultipart(reply.request.headers.accept)) {
      throw new MER_ERR_INVALID_MULTIPART_ACCEPT_HEADER()
    }

    const processed = await processIncrementalResult(execution, context)
    reply.header('content-type', MULTIPART_CONTENT_TYPE)
    return createMultipartStream(processed)
  }

  // Apply the error formatter and the onResolution hooks to every payload,
  // as maybeFormatErrors does for a regular response.
  async function processIncrementalResult ({ initialResult, subsequentResults }, context) {
    try {
      await maybeFormatErrors(initialResult, context)
    } catch (err) {
      // Nobody will consume the deferred payloads: stop producing them
      await subsequentResults.return()
      throw err
    }

    return {
      initialResult,
      subsequentResults: processSubsequentResults(subsequentResults, context)
    }
  }

  async function * processSubsequentResults (subsequentResults, context) {
    for await (const result of subsequentResults) {
      for (const item of result.incremental ?? []) {
        if (item.errors) {
          // The status code is ignored, as the headers were already sent
          const { response: { data, errors } } = errorFormatter(item, context)
          item.data = data
          item.errors = errors
        }
      }

      if (context.onResolution !== null) {
        await onResolutionHandler({ execution: result, context })
      }
      yield result
    }
  }

  async function maybeFormatErrors (execution, context) {
    execution = addErrorsToExecutionResult(execution, context.errors)

    if (execution.errors) {
      const { reply } = context
      const { statusCode, response: { data, errors } } = errorFormatter(execution, context)
      execution.data = data
      execution.errors = errors
      if (reply) {
        reply.code(statusCode)
      }
    }

    // Trigger onResolution hook
    if (context.onResolution !== null) {
      await onResolutionHandler({ execution, context })
    }
    return execution
  }
}, {
  name: 'mercurius',
  fastify: '5.x'
})

mercurius.ErrorWithProps = ErrorWithProps
mercurius.defaultErrorFormatter = defaultErrorFormatter
mercurius.persistedQueryDefaults = persistedQueryDefaults
mercurius.withFilter = withFilter

/**
 * These export configurations enable JS and TS developers
 * to consume mercurius in whatever way best suits their needs.
 * Some examples of supported import syntax includes:
 * - `const mercurius = require('mercurius')`
 * - `const { mercurius } = require('mercurius')`
 * - `import * as mercurius from 'mercurius'`
 * - `import { mercurius, TS_definition } from 'mercurius'`
 * - `import mercurius from 'mercurius'`
 * - `import mercurius, { TS_definition } from 'mercurius'`
 */
module.exports = mercurius
module.exports.mercurius = mercurius
module.exports.default = mercurius
