'use strict'

const { createReadStream } = require('node:fs')
const { dirname, join } = require('node:path')
const { parse, getOperationAST } = require('graphql')
const Static = require('@fastify/static')
const subscription = require('./subscription')
const { kRequestContext } = require('./symbols')
const sJSON = require('secure-json-parse')
const {
  defaultErrorFormatter,
  MER_ERR_GQL_PERSISTED_QUERY_NOT_FOUND,
  MER_ERR_GQL_PERSISTED_QUERY_NOT_SUPPORTED,
  MER_ERR_GQL_PERSISTED_QUERY_MISMATCH,
  MER_ERR_GQL_VALIDATION,
  toGraphQLError
} = require('./errors')
const { checkCSRFPrevention, normalizeCSRFConfig } = require('./csrf')

// The GraphiQL front-end assets are served locally when the optional
// graphiql, react and react-dom packages are installed, so the IDE also
// works during offline development. They are optional peer dependencies,
// so installs without them keep loading the assets from the CDN instead.
function packageAssetPath (pkg, file) {
  return join(dirname(require.resolve(`${pkg}/package.json`)), file)
}

function localGraphiqlAssets () {
  try {
    return [
      ['/graphiql/react.production.min.js', packageAssetPath('react', 'umd/react.production.min.js'), 'application/javascript; charset=utf-8'],
      ['/graphiql/react-dom.production.min.js', packageAssetPath('react-dom', 'umd/react-dom.production.min.js'), 'application/javascript; charset=utf-8'],
      ['/graphiql/graphiql.min.js', packageAssetPath('graphiql', 'graphiql.min.js'), 'application/javascript; charset=utf-8'],
      ['/graphiql/graphiql.min.css', packageAssetPath('graphiql', 'graphiql.min.css'), 'text/css; charset=utf-8']
    ]
  } catch {
    return null
  }
}

const responseProperties = {
  data: {
    type: ['object', 'null'],
    additionalProperties: true
  },
  errors: {
    type: 'array',
    items: {
      type: 'object',
      required: ['message'],
      properties: {
        message: { type: 'string' },
        locations: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              line: { type: 'integer' },
              column: { type: 'integer' }
            }
          }
        },
        path: {
          type: 'array',
          items: { type: ['string', 'integer'] }
        },
        extensions: {
          type: 'object',
          properties: {

            code: { type: 'string' }
          },
          additionalProperties: true
        }
      }
    }
  },
  extensions: {
    type: 'object',
    additionalProperties: true
  }
}

const requestProperties = {
  query: {
    type: 'string'
  },
  persisted: {
    type: 'boolean'
  },
  operationName: {
    type: ['string', 'null']
  }
}

const getSchema = {
  querystring: {
    type: 'object',
    properties: {
      ...requestProperties,
      variables: {
        type: 'string' // Stringified JSON
      },
      extensions: {
        type: 'string' // Stringified JSON
      }
    }
  },
  response: {
    '2xx': {
      type: 'object',
      properties: responseProperties
    }
  }
}

const postSchema = (allowBatchedQueries) => {
  let body = {
    type: 'object',
    properties: {
      ...requestProperties,
      variables: {
        type: ['object', 'null']
      },
      extensions: {
        type: 'object'
      }
    }
  }

  if (allowBatchedQueries) {
    body = {
      anyOf: [{
        ...body
      }, {
        type: 'array',
        items: {
          ...body
        }
      }]
    }
  }
  return {
    body,
    // JSON schema isn't allowing ['object', 'array'] on response.
    response: allowBatchedQueries
      ? {}
      : {
          '2xx': {
            type: 'object',
            properties: responseProperties
          }
        }
  }
}

function validationHandler (validationError) {
  if (validationError) {
    const err = new MER_ERR_GQL_VALIDATION()
    err.errors = [validationError]
    throw err
  }
}

function tryJSONParse (request, value) {
  try {
    return sJSON.parse(value)
  } catch (err) {
    const wrap = new MER_ERR_GQL_VALIDATION()
    err.code = wrap.code
    err.statusCode = wrap.statusCode
    throw err
  }
}

module.exports = async function (app, opts) {
  const errorFormatter = typeof opts.errorFormatter === 'function' ? opts.errorFormatter : defaultErrorFormatter
  const contextFn = opts.context

  if (typeof opts.errorHandler === 'function') {
    app.setErrorHandler(async (error, request, reply) => {
      const errorHandler = opts.errorHandler
      if (!request[kRequestContext]) {
        // Generate the context for this request
        if (contextFn) {
          request[kRequestContext] = await contextFn(request, reply)
          Object.assign(request[kRequestContext], { reply, app })
        } else {
          request[kRequestContext] = { reply, app }
        }
      }

      return errorHandler(error, request, reply)
    })
  } else if (opts.errorHandler === true || opts.errorHandler === undefined) {
    app.setErrorHandler(async (error, request, reply) => {
      if (!request[kRequestContext]) {
        // Generate the context for this request
        if (contextFn) {
          request[kRequestContext] = await contextFn(request, reply)
          Object.assign(request[kRequestContext], { reply, app })
        } else {
          request[kRequestContext] = { reply, app }
        }
      }

      const { statusCode, response } = errorFormatter(
        { errors: [toGraphQLError(error)] },
        request[kRequestContext]
      )
      return reply.code(statusCode).send(response)
    })
  }
  const { subscriptionContextFn } = opts

  app.decorateRequest(kRequestContext)

  const {
    path: graphqlPath = '/graphql',
    subscriber,
    verifyClient,
    onConnect,
    onDisconnect,
    entityResolversFactory,
    persistedQueryProvider,
    allowBatchedQueries,
    keepAlive,
    fullWsTransport,
    wsDefaultSubprotocol,
    queueHighWaterMark,
    maxActiveOperationsPerConnection,
    maxPayload,
    queryDepthLimit,
    validateDocument,
    additionalRouteOptions
  } = opts

  // Load the persisted query settings
  const {
    isPersistedQuery,
    isPersistedQueryRetry,
    getHash,
    getQueryFromHash,
    getHashForQuery,
    saveQuery,
    notFoundError,
    notSupportedError,
    mismatchError,
  } = persistedQueryProvider || {}

  const { onRequest: additionalOnRequest, ...normalizedRouteOptions } = additionalRouteOptions || {}
  if (normalizedRouteOptions.handler || normalizedRouteOptions.wsHandler) {
    normalizedRouteOptions.handler = undefined
    normalizedRouteOptions.wsHandler = undefined
  }

  const csrfConfig = normalizeCSRFConfig(opts.csrfConfig)

  // The CSRF check is an onRequest hook too: it must run alongside the
  // onRequest hooks passed via additionalRouteOptions, not replace them
  const onRequest = []
  if (csrfConfig) {
    onRequest.push(async function (request, reply) {
      checkCSRFPrevention(request, csrfConfig)
    })
  }
  if (additionalOnRequest) {
    onRequest.push(...[].concat(additionalOnRequest))
  }

  function containsMutation (request, query, operationName) {
    try {
      const operation = getOperationAST(parse(query), operationName || undefined)
      return !operation || operation.operation === 'mutation'
    } catch (err) {
      // The document could not be parsed, the error will be surfaced
      // during execution as it would have been for a POST request
      return false
    }
  }

  async function executeQuery (query, variables, operationName, request, reply) {
    // Validate a query is present
    if (!query) {
      return new MER_ERR_GQL_PERSISTED_QUERY_NOT_FOUND('Unknown query')
    }

    // RFC 10008 / graphql-over-http: the HTTP QUERY verb MUST NOT be used
    // for executing mutation operations, responding with 405 instead
    if (request.raw.method === 'QUERY' && containsMutation(request, query, operationName)) {
      return reply.code(405).send({
        errors: [{ message: 'QUERY requests must not be used for executing mutation operations' }]
      })
    }

    // Handle the query, throwing an error if required
    return reply.graphql(
      query,
      Object.assign(
        request[kRequestContext],
        { pubsub: subscriber, __currentQuery: query }
      ),
      variables,
      operationName
    )
  }

  function executeRegularQuery (body, request, reply) {
    const { query, operationName, variables } = body
    return executeQuery(query, variables, operationName, request, reply)
  }

  // Turns a request body (HTTP) or a subscribe payload (WebSocket) into the
  // query to run, enforcing the persisted query provider (e.g. onlyPersisted).
  async function resolvePersistedQuery (body) {
    let { query } = body

    // Verify if a query matches the persisted format
    if (isPersistedQuery(body)) {
      // This is a peristed query, so we use the hash in the request
      // to load the full query string.

      // Extract the hash from the request
      const hash = getHash && getHash(body)
      if (hash) {
        // Load the query for the provided hash
        query = await getQueryFromHash(hash)

        if (!query) {
          // Query has not been found, tell the client
          throw new MER_ERR_GQL_PERSISTED_QUERY_NOT_FOUND(notFoundError)
        }

        // The query has now been set to the full query string
      } else {
        // This client should stop sending persisted queries,
        // as we do not recognise them
        throw new MER_ERR_GQL_PERSISTED_QUERY_NOT_SUPPORTED(notSupportedError)
      }
    }

    // Verify hash before executing (if this is a persisted query retry)
    if (isPersistedQueryRetry && isPersistedQueryRetry(body) && query) {
      // Extract the hash from the request
      const hash = getHash && getHash(body)
      const hashForQuery = getHashForQuery && getHashForQuery(query)

      if (hash && hashForQuery !== hash) {
        // The calculated hash does not match the provided one, tell the client
        throw new MER_ERR_GQL_PERSISTED_QUERY_MISMATCH(mismatchError)
      }
    }

    return query
  }

  async function executePersistedQuery (body, request, reply) {
    const { operationName, variables } = body
    const query = await resolvePersistedQuery(body)

    // Execute the query
    const result = await executeQuery(query, variables, operationName, request, reply)

    // Only save queries which are not yet persisted and if this is a persisted query retry
    if (isPersistedQueryRetry && isPersistedQueryRetry(body) && query) {
      const hashForQuery = getHashForQuery && getHashForQuery(query)

      try {
        await saveQuery(hashForQuery, query)
      } catch (err) {
        request.log.warn({ err, hashForQuery, query }, 'Failed to persist query')
      }
    }

    // Return the result
    return result
  }

  const execute = persistedQueryProvider ? executePersistedQuery : executeRegularQuery

  const getOptions = {
    url: graphqlPath,
    method: 'GET',
    schema: getSchema,
    attachValidation: true,
    ...normalizedRouteOptions,
    // each route gets its own copy, as onRoute hooks may add to it
    onRequest: [...onRequest],
    handler: async function (request, reply) {
      // Generate the context for this request
      if (contextFn) {
        request[kRequestContext] = await contextFn(request, reply)
        Object.assign(request[kRequestContext], { reply, app })
      } else {
        request[kRequestContext] = { reply, app }
      }

      validationHandler(request.validationError)

      const { variables, extensions } = request.query

      return execute({
        ...request.query,
        // Parse variables and extensions from stringified JSON
        variables: variables && tryJSONParse(request, variables),
        extensions: extensions && tryJSONParse(request, extensions)
      }, request, reply)
    }
  }

  if (subscriber) {
    app.register(subscription, {
      getOptions,
      subscriber,
      verifyClient,
      onConnect,
      onDisconnect,
      entityResolversFactory,
      subscriptionContextFn,
      keepAlive,
      fullWsTransport,
      wsDefaultSubprotocol,
      queueHighWaterMark,
      maxActiveOperationsPerConnection,
      maxPayload,
      queryDepthLimit,
      errorFormatter,
      validateDocument,
      resolveQuery: persistedQueryProvider ? resolvePersistedQuery : null
    })
  } else {
    app.route(getOptions)
  }

  app.addContentTypeParser('application/graphql', { parseAs: 'string' }, function (req, payload, done) {
    done(null, { query: payload })
  })

  // Only register the QUERY method (RFC 10008) if the Fastify version
  // supports it (Fastify >= 5.11.0), otherwise skip it to keep the
  // plugin bootable on older versions
  const postMethods = ['POST']
  if (Array.isArray(app.supportedMethods) && app.supportedMethods.includes('QUERY')) {
    postMethods.push('QUERY')
  }

  app.route({
    method: postMethods,
    url: graphqlPath,
    schema: postSchema(allowBatchedQueries),
    attachValidation: true,
    ...normalizedRouteOptions,
    // each route gets its own copy, as onRoute hooks may add to it
    onRequest: [...onRequest],
    handler: async function (request, reply) {
    // Generate the context for this request
      if (contextFn) {
        request[kRequestContext] = await contextFn(request, reply)
        Object.assign(request[kRequestContext], { reply, app })
      } else {
        request[kRequestContext] = { reply, app }
      }

      validationHandler(request.validationError)

      if (allowBatchedQueries && Array.isArray(request.body)) {
      // Batched query
        const operationsCount = request.body.length

        Object.assign(request[kRequestContext], { operationsCount })

        return Promise.all(request.body.map(async (r, operationId) => {
        // Create individual reqs for multiple operations, otherwise reference the original req
          const operationReq = operationsCount > 1
            ? {
                ...request,
                [kRequestContext]: Object.create(request[kRequestContext])
              }
            : request

          Object.assign(operationReq[kRequestContext], { operationId })

          try {
            return await execute(r, operationReq, reply)
          } catch (e) {
            const { response } = errorFormatter({ errors: [toGraphQLError(e)] }, request[kRequestContext])
            return response
          }
        }))
      } else {
      // Regular query
        return execute(request.body, request, reply)
      }
    }
  })

  if (opts.ide) {
    app.register(Static, {
      root: join(__dirname, '../static'),
      wildcard: false,
      serve: false
    })

    if (opts.ide === true || opts.ide === 'graphiql' || (typeof opts.ide === 'object' && opts.ide !== null && opts.ide.enabled !== false)) {
      app.get('/graphiql', (req, reply) => {
        reply.sendFile('graphiql.html')
      })

      app.get('/graphiql/main.js', (req, reply) => {
        reply.sendFile('main.js')
      })

      app.get('/graphiql/sw.js', (req, reply) => {
        reply.sendFile('sw.js')
      })

      const graphiqlAssets = localGraphiqlAssets()
      if (graphiqlAssets !== null) {
        for (const [assetUrl, assetFile, assetType] of graphiqlAssets) {
          app.get(assetUrl, (req, reply) => {
            reply.header('Content-Type', assetType)
            return reply.send(createReadStream(assetFile))
          })
        }
      }

      app.get('/graphiql/config.js', (req, reply) => {
        const configRows = [
          `window.GRAPHQL_ENDPOINT = '${app.prefix}${graphqlPath}'`,
          `window.GRAPHIQL_LOCAL_ASSETS = ${graphiqlAssets !== null}`
        ]

        const plugins = []
        const idePlugins = opts.ide.plugins || []
        idePlugins.forEach(plugin => {
          if (plugin.name) {
            configRows.push(`window.GRAPHIQL_PLUGIN_${plugin.name.toUpperCase()} = ${JSON.stringify(plugin)}`)
            plugins.push(plugin.name)
          } else {
            app.log.warn('Graphiql plugin without a name defined')
          }
        })

        configRows.push(`window.GRAPHIQL_PLUGIN_LIST = ${JSON.stringify(plugins)}`)

        reply
          .header('Content-Type', 'application/javascript')
          .send(configRows.join(';\n'))
      })
    }
  }
}
