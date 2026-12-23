'use strict'

const WebSocket = require('ws')
const { on } = require('events')
const { subscribe, parse, print, getOperationAST } = require('graphql')
const { SubscriptionContext } = require('./subscriber')
const sJSON = require('secure-json-parse')
const {
  MER_ERR_GQL_VALIDATION,
  MER_ERR_GQL_SUBSCRIPTION_DUPLICATE_ID,
  MER_ERR_GQL_SUBSCRIPTION_FORBIDDEN,
  MER_ERR_GQL_SUBSCRIPTION_UNKNOWN_EXTENSION,
  MER_ERR_GQL_SUBSCRIPTION_INVALID_OPERATION
} = require('./errors')
const { preSubscriptionParsingHandler, onSubscriptionResolutionHandler, preSubscriptionExecutionHandler, onSubscriptionEndHandler, onSubscriptionConnectionCloseHandler, onSubscriptionConnectionErrorHandler } = require('./handlers')
const { kSubscriptionFactory, kLoaders } = require('./symbols')
const { getProtocolByName, GRAPHQL_TRANSPORT_WS_PROTOCOL_SIGNALS } = require('./subscription-protocol')
const { toGraphQLError } = require('./errors')
const queryDepth = require('./queryDepth')

// Bound both the pending WebSocket writes and the messages waiting for the
// connection's read loop. An incoming frame is limited to 1 MiB by default.
const MAX_BUFFERED_BYTES = 16 * 1024 * 1024
const MESSAGE_HIGH_WATER_MARK = 16
const MESSAGE_LOW_WATER_MARK = 8

module.exports = class SubscriptionConnection {
  constructor (socket, {
    subscriber,
    fastify,
    entityResolversFactory,
    context = {},
    onConnect,
    onDisconnect,
    resolveContext,
    keepAlive,
    fullWsTransport,
    wsDefaultSubprotocol,
    queueHighWaterMark,
    maxActiveOperationsPerConnection,
    queryDepthLimit,
    errorFormatter,
    validateDocument,
    resolveQuery
  }) {
    this.fastify = fastify
    this.socket = socket
    this.entityResolversFactory = entityResolversFactory
    this.subscriber = subscriber
    this.onConnect = onConnect
    this.onDisconnect = onDisconnect
    this.subscriptionContexts = new Map()
    this.subscriptionIters = new Map()
    // operation ids in use on this connection, reserved when the start
    // message arrives (before any await)
    this.activeOperations = new Map()
    this.context = context
    this.isReady = false
    this.resolveContext = resolveContext
    this.keepAlive = keepAlive
    this.keepAliveTimer = null
    this.fullWsTransport = fullWsTransport
    this.wsDefaultSubprotocol = wsDefaultSubprotocol
    this.queueHighWaterMark = queueHighWaterMark
    this.maxActiveOperationsPerConnection = maxActiveOperationsPerConnection
    this.queryDepthLimit = queryDepthLimit
    this.errorFormatter = errorFormatter
    this.validateDocument = validateDocument
    this.resolveQuery = resolveQuery
    this.headers = {}
    this.resolverContext = null

    this.protocolMessageTypes = getProtocolByName(socket.protocol, this.wsDefaultSubprotocol)
    // graphql-transport-ws closes the socket with a 4xxx code on a protocol violation
    this.isTransportWs = this.protocolMessageTypes === GRAPHQL_TRANSPORT_WS_PROTOCOL_SIGNALS
    this.connectionInitReceived = false
    this.closed = false
    this.socket.on('error', this.handleSocketConnectionError.bind(this))
    this.socket.on('close', this.handleSocketConnectionClose.bind(this))

    // We need a catch here because the socket might be closed before the connection is established
    // and we don't want to crash the server. Note that the errors are already
    // logged elsewhere @fastify/websocket so there is no need to log them again.
    this.handleConnection().catch(noop)
  }

  async handleConnection () {
    for await (const [message, isBinary] of on(this.socket, 'message', {
      close: ['close'],
      // Node 20.9 supports the original spelling; newer releases support both.
      highWatermark: MESSAGE_HIGH_WATER_MARK,
      lowWatermark: MESSAGE_LOW_WATER_MARK,
      highWaterMark: MESSAGE_HIGH_WATER_MARK,
      lowWaterMark: MESSAGE_LOW_WATER_MARK
    })) {
      try {
        await this.handleMessage(message, isBinary)
      } catch (err) {
        this.fastify.log.error(err)
        this.handleConnectionClose()
      }
      /* c8 ignore next 3 */
    }
  }

  async handleMessage (message, isBinary) {
    if (this.closed) return
    let data
    try {
      data = sJSON.parse(isBinary ? message : message.toString())
    } catch (e) {
      if (this.isTransportWs) {
        return this.handleConnectionClose(4400, 'Message must be a JSON string')
      }
      return this.sendError(new Error('Message must be a JSON string'), null)
    }

    const { id, type } = data
    switch (type) {
      case this.protocolMessageTypes.GQL_CONNECTION_INIT:
        if (this.isTransportWs) {
          if (this.connectionInitReceived) {
            return this.handleConnectionClose(4429, 'Too many initialisation requests')
          }
          // set before the awaits in handleConnectionInit, so a second init sent right after is caught too
          this.connectionInitReceived = true
        }
        await this.handleConnectionInit(data)
        break
      case this.protocolMessageTypes.GQL_CONNECTION_TERMINATE:
        this.handleConnectionClose()
        break
      case this.protocolMessageTypes.GQL_START: {
        if (this.isReady) {
          if (this.activeOperations.has(id)) {
            return this._rejectDuplicateOperation(id)
          }
          const max = this.maxActiveOperationsPerConnection
          if (max !== undefined && max !== null && this.activeOperations.size >= max) {
            return this.sendError(new Error('Maximum active operations per connection is ' + max + '.'), id)
          }
          const operation = {}
          this.activeOperations.set(id, operation)
          this.handleGQLStart(data, operation).catch((e) => {
            if (this.activeOperations.get(id) !== operation) return
            this.handleGQLComplete(id)
            this.sendError(e, id)
          })
        } else if (this.isTransportWs) {
          return this.handleConnectionClose(4401, 'Unauthorized')
        } else {
          await this.sendMessage(
            this.protocolMessageTypes.GQL_CONNECTION_ERROR,
            undefined,
            { message: 'Connection has not been established yet.' }
          )
          return this.handleConnectionClose()
        }
        break
      }
      case this.protocolMessageTypes.GQL_STOP:
        await this.handleGQLStop(data)
        break
      case this.protocolMessageTypes.GQL_CONNECTION_KEEP_ALIVE:
        // GQL_CONNECTION_KEEP_ALIVE_ACK is only defined in the graphql-ws protocol
        /* istanbul ignore next */
        if (this.protocolMessageTypes.GQL_CONNECTION_KEEP_ALIVE_ACK) {
          return this.sendMessage(
            this.protocolMessageTypes.GQL_CONNECTION_KEEP_ALIVE_ACK,
            id
          )
        }
        break
      default:
        // GQL_CONNECTION_KEEP_ALIVE_ACK is only defined in the graphql-ws protocol
        if (
          this.protocolMessageTypes.GQL_CONNECTION_KEEP_ALIVE_ACK &&
          type === this.protocolMessageTypes.GQL_CONNECTION_KEEP_ALIVE_ACK
        ) {
          break
        }

        if (this.isTransportWs) {
          return this.handleConnectionClose(4400, 'Invalid payload type')
        }
        return this.sendError(new Error('Invalid payload type'), id)
    }
  }

  async handleSocketConnectionClose (code, reason) {
    if (this.context.onSubscriptionConnectionClose) {
      try {
        await onSubscriptionConnectionCloseHandler({ context: this.resolverContext || this.context, code, reason })
        /* c8 ignore next 3 something wrong with coverage */
      } catch (error) {
        this.fastify.log.error(error)
      }
    }
    this.handleConnectionClose()
  }

  async handleSocketConnectionError (error) {
    if (this.context.onSubscriptionConnectionError) {
      try {
        await onSubscriptionConnectionErrorHandler({ context: this.resolverContext || this.context, error })
        /* c8 ignore next 3 something wrong with coverage */
      } catch (error) {
        this.fastify.log.error(error)
      }
    }
    this.handleConnectionClose()
  }

  async handleConnectionInit (data) {
    if (typeof this.resolveContext === 'function') {
      try {
        this.context = {
          ...this.context,
          ...(await this.resolveContext())
        }
      } catch (err) {
        this.fastify.log.error(err)
        // 1011: Internal Error
        this.socket.close(1011)
        return
      }
    }

    if (typeof this.onConnect === 'function') {
      let authorize = false
      try {
        authorize = await this.onConnect(data)
      } catch (e) {
        this.fastify.log.error(e)
      }
      if (!authorize) {
        await this.sendMessage(this.protocolMessageTypes.GQL_CONNECTION_ERROR, undefined, { message: 'Forbidden' })
        return this.handleConnectionClose()
      }

      // Merge context returned from onConnect
      if (typeof authorize === 'object') {
        this.context = {
          ...this.context,
          ...authorize
        }
      }
    }

    this.context._connectionInit = data.payload

    if (data.payload) {
      if (data.payload.headers) {
        this.headers = data.payload.headers
      } else {
        this.headers = data.payload
      }
    }

    await this.sendMessage(this.protocolMessageTypes.GQL_CONNECTION_ACK)

    if (this.keepAlive) {
      this.sendKeepAlive()

      if (this.keepAliveTimer) clearInterval(this.keepAliveTimer)
      /* c8 ignore next 3 */
      this.keepAliveTimer = setInterval(() => {
        this.sendKeepAlive()
      }, this.keepAlive)
    }

    this.isReady = true
  }

  async handleGQLStart (data, operation) {
    const { id, payload, extensions } = data
    const { variables, operationName } = payload
    let { query } = payload
    let context = { ...this.context }
    operation.context = context

    if (extensions && extensions instanceof Array) {
      for (const extension of extensions) {
        switch (extension.type) {
          case 'connectionInit': {
            const authorize = await this.handleConnectionInitExtension(extension)
            if (this.activeOperations.get(id) !== operation) return
            if (typeof authorize === 'object') {
              context = {
                ...context,
                ...authorize
              }
              operation.context = context
            }
            break
          }
          default:
            throw new MER_ERR_GQL_SUBSCRIPTION_UNKNOWN_EXTENSION(extension.type)
        }
      }
    }

    // Apply the persisted query provider (e.g. onlyPersisted) like the HTTP routes do.
    if (this.resolveQuery) {
      query = await this.resolveQuery(payload)
      if (this.activeOperations.get(id) !== operation) return
    }

    // The query comes from the client: accept only a string, like the HTTP
    // routes do, so that it is always parsed (and checked) by the grammar.
    if (typeof query !== 'string') {
      const err = new MER_ERR_GQL_VALIDATION()
      err.errors = [new Error('Must provide query string.')]
      throw err
    }

    const document = parse(query)

    if (!document) {
      throw new Error('Must provide document.')
    }

    const operationAST = getOperationAST(document, operationName)

    if (operationAST.operation === 'subscription') {
      await this._executeSubscription({
        document,
        query,
        context,
        variables,
        operationName,
        id,
        operation
      })
    } else if (
      this.fullWsTransport === true && (operationAST.operation === 'query' || operationAST.operation === 'mutation')) {
      await this._executeQueryOrMutation({
        query,
        context,
        variables,
        operationName,
        id,
        operation
      })
    } else {
      throw new MER_ERR_GQL_SUBSCRIPTION_INVALID_OPERATION(operationAST.operation)
    }
  }

  async _executeSubscription ({ document, query, context, variables, operationName, id, operation }) {
    const schema = this.fastify.graphql.schema
    this.resolverContext = context

    const sc = new SubscriptionContext({
      fastify: this.fastify,
      pubsub: this.subscriber,
      queueHighWaterMark: this.queueHighWaterMark
    })

    // Register before the first await so stop/close can always find this source.
    this.subscriptionContexts.set(id, sc)

    // Merge the connection_init headers before the subscription hooks run,
    // so a hook that authenticates the subscription can read them.
    for (const [key, value] of Object.entries(this.headers)) {
      // as a security mechanism, do not override existing headers
      if (context.request.headers[key] === undefined) {
        context.request.headers[key] = value
      }
    }

    // Trigger preSubscriptionParsing hook
    if (this.context.preSubscriptionParsing !== null && typeof schema !== 'undefined' && typeof query === 'string') {
      await preSubscriptionParsingHandler({ schema, source: query, context, id })
      if (this.activeOperations.get(id) !== operation) return
    }

    if (this.validateDocument) {
      const validationErrors = this.validateDocument(document, query, variables, operationName)
      if (validationErrors.length > 0) {
        const err = new MER_ERR_GQL_VALIDATION()
        err.errors = validationErrors
        throw err
      }
    }

    if (this.queryDepthLimit) {
      const queryDepthErrors = queryDepth(document.definitions, this.queryDepthLimit)

      if (queryDepthErrors.length > 0) {
        const err = new MER_ERR_GQL_VALIDATION()
        err.errors = queryDepthErrors
        throw err
      }
    }

    // Trigger preSubscriptionExecution hook
    if (this.context.preSubscriptionExecution !== null && typeof schema !== 'undefined') {
      await preSubscriptionExecutionHandler({ schema, document, context, id })
      if (this.activeOperations.get(id) !== operation) return
    }

    let subscriptionLoaders
    if (this.fastify[kSubscriptionFactory]) {
      subscriptionLoaders = this.fastify[kSubscriptionFactory]
    }

    const subIter = await subscribe({
      schema,
      document,
      rootValue: {},
      contextValue: {
        ...context,
        get __currentQuery () {
          return print(document)
        },
        id,
        pubsub: sc,
        lruGatewayResolvers: this.lruGatewayResolvers,
        reply: {
          request: context.request,
          [kLoaders]:
          subscriptionLoaders && subscriptionLoaders.create(context)
        }
      },
      variableValues: variables,
      operationName
    })

    // If the socket closed while we were awaiting subscribe(), clean up the
    // iterator immediately and exit. Otherwise the iterator would be orphaned
    // since handleConnectionClose() already ran before we could add it to the map.
    if (this.socket.readyState !== WebSocket.OPEN || this.activeOperations.get(id) !== operation) {
      if (subIter.return) await subIter.return()
      return
    }

    this.subscriptionIters.set(id, subIter)

    if (subIter.errors) {
      this.fastify.log.error(subIter.errors)
      throw subIter.errors[0]
    }

    for await (const value of subIter) {
      if (this.activeOperations.get(id) !== operation) return
      // Trigger onSubscriptionResolution hook
      if (this.context.onSubscriptionResolution !== null) {
        try {
          await onSubscriptionResolutionHandler({ execution: value, context, id })
        } catch (error) {
          if (this.activeOperations.get(id) !== operation) return
          this.fastify.log.error(error)
          return this.handleConnectionClose()
        }
        if (this.activeOperations.get(id) !== operation) return
      }

      const hasErrors = Array.isArray(value.errors) && value.errors.length > 0
      const response = hasErrors ? this.errorFormatter(value, this.context).response : value
      await this.sendMessage(this.protocolMessageTypes.GQL_DATA, id, response)
    }

    await this._finishOperation(id, operation)
  }

  async _finishOperation (id, operation) {
    if (this.activeOperations.get(id) !== operation) return
    const sent = this._sendComplete(id, this.subscriptionContexts.get(id))
    // Release before awaiting transport settlement. The peer may reuse the ID
    // as soon as it sees complete; late cleanup must never touch its successor.
    if (this.activeOperations.get(id) === operation) this.handleGQLComplete(id)
    await sent
  }

  async _executeQueryOrMutation ({ query, context, variables, operationName, id, operation }) {
    context.entityResolversFactory = this.entityResolversFactory

    const response = await this.fastify.graphql(
      query,
      context,
      variables,
      operationName
    )
    if (this.activeOperations.get(id) !== operation) return
    await this.sendMessage(this.protocolMessageTypes.GQL_DATA, id, response)
    await this._finishOperation(id, operation)
  }

  _rejectDuplicateOperation (id) {
    const err = new MER_ERR_GQL_SUBSCRIPTION_DUPLICATE_ID(id)
    if (this.isTransportWs) {
      return this.handleConnectionClose(4409, Buffer.byteLength(err.message) <= 123 ? err.message : 'Subscriber already exists')
    }
    err.extensions = { code: err.code }
    return this.sendError(err, id)
  }

  handleGQLComplete (id) {
    this.activeOperations.delete(id)
    const sc = this.subscriptionContexts.get(id)
    if (sc) {
      sc.close && sc.close()
      this.subscriptionContexts.delete(id)
    }
    const subIter = this.subscriptionIters.get(id)
    if (subIter) {
      subIter.return && subIter.return()
      this.subscriptionIters.delete(id)
    }
  }

  async handleGQLStop (data) {
    const operation = this.activeOperations.get(data.id)
    const sc = this.subscriptionContexts.get(data.id)
    this.handleGQLComplete(data.id)
    if (this.context.onSubscriptionEnd) {
      try {
        await onSubscriptionEndHandler({ context: operation?.context || this.context, id: data.id })
      } catch (error) {
        this.fastify.log.error(error)
        return this.handleConnectionClose()
      }
    }

    // Only the legacy protocol acknowledges stop. Never send a terminal from
    // the retired execution: even a replacement may already have finished.
    if (operation && !this.isTransportWs) await this._sendComplete(data.id, sc)
  }

  _sendComplete (id, sc) {
    // Claim the terminal before starting the write, not in its callback.
    if (sc) {
      if (sc.completionStarted) return
      sc.completionStarted = true
    }
    return this.sendMessage(this.protocolMessageTypes.GQL_COMPLETE, id, null)
  }

  handleConnectionClose (code, reason) {
    this.closed = true
    this.subscriptionContexts.forEach(sc => sc.close())
    this.subscriptionContexts.clear()
    this.subscriptionIters.forEach(subIter => subIter.return && subIter.return())
    this.subscriptionIters.clear()
    this.activeOperations.clear()
    this.socket.close(code, reason)

    if (this.keepAliveTimer) {
      clearInterval(this.keepAliveTimer)
      this.keepAliveTimer = null
    }

    if (typeof this.onDisconnect === 'function') {
      Promise.resolve()
        .then(() => this.onDisconnect(this.context))
        .catch((e) => { this.fastify.log.error(e) })
    }
  }

  async sendMessage (type, id, payload) {
    if (this.socket.readyState === WebSocket.CLOSING || this.socket.readyState === WebSocket.CLOSED) return

    try {
      const message = JSON.stringify({ type, id, payload })
      await new Promise((resolve, reject) => {
        this.socket.send(message, (err) => {
          if (err) {
            reject(err)
            return
          }
          resolve()
        })
        if (this.socket.bufferedAmount > MAX_BUFFERED_BYTES) {
          // A slow reader can otherwise make concurrent operations and control
          // replies retain output indefinitely. Terminate instead of queueing a
          // close frame behind the pending writes.
          this.socket.terminate()
        }
      })
    } catch (e) {
      this.handleConnectionClose()
    }
  }

  sendError (err, id) {
    // Validation errors (MER_ERR_GQL_VALIDATION) carry the actual GraphQL errors
    // in `err.errors`. Unwrap them like the default HTTP error formatter does,
    // so clients receive the original messages and locations.
    const errors = Array.isArray(err?.errors)
      ? err.errors.map(toGraphQLError)
      : [toGraphQLError(err)]
    // Graphql over websocket spec requires that errors are wrapped in an array
    return this.sendMessage(this.protocolMessageTypes.GQL_ERROR, id, errors)
  }

  async handleConnectionInitExtension (extension) {
    if (typeof this.onConnect === 'function') {
      let authorize = false
      try {
        authorize = await this.onConnect({
          type: this.protocolMessageTypes.GQL_CONNECTION_INIT,
          payload: extension.payload
        })
      } catch (e) {
        this.fastify.log.error(e)
      }
      if (!authorize) {
        throw new MER_ERR_GQL_SUBSCRIPTION_FORBIDDEN()
      }
      return authorize
    }

    return true
  }

  close () {
    this.handleConnectionClose()
  }

  sendKeepAlive () {
    this.sendMessage(this.protocolMessageTypes.GQL_CONNECTION_KEEP_ALIVE)
  }
}

function noop () {}
