'use strict'

const proxyquire = require('proxyquire')
const sinon = require('sinon')
const { test } = require('node:test')
const Fastify = require('fastify')
const WebSocket = require('ws')
const fastifyWebsocket = require('@fastify/websocket')
const { once } = require('node:events')
const { mercurius } = require('../index')

const schema = `
type User {
  name: String!
  password: String!
}

type Query {
  read: [User]
}
`

const resolvers = {
  Query: {
    read: async (_, obj) => {
      return [
        {
          name: 'foo',
          password: 'bar'
        }
      ]
    }
  }
}

test('call compileQuery with correct options if compilerOptions specified', async t => {
  const app = Fastify()
  t.after(() => app.close())

  const compileQueryStub = sinon.stub()

  const GQL = proxyquire('../index', {
    'graphql-jit': {
      compileQuery: compileQueryStub
    }
  })

  await app.register(GQL, {
    schema,
    resolvers,
    jit: 1,
    compilerOptions: {
      customJSONSerializer: true
    }
  })

  const queryStub = sinon.stub()

  compileQueryStub.returns({
    query: queryStub
  })

  queryStub.resolves({ errors: [] })

  const query = `{
    read {
      name
      password
    }
  }`

  // warm up the jit counter
  await app.inject({
    method: 'POST',
    headers: { 'content-type': 'application/json', super: 'false' },
    url: '/graphql',
    body: JSON.stringify({ query })
  })

  await app.inject({
    method: 'POST',
    headers: { 'content-type': 'application/json', super: 'false' },
    url: '/graphql',
    body: JSON.stringify({ query })
  })

  sinon.assert.calledOnceWithExactly(compileQueryStub, sinon.match.any, sinon.match.any, sinon.match.any, { customJSONSerializer: true })
})

test('adaptive jit validates minCount', async t => {
  const app = Fastify()
  t.after(() => app.close())

  app.register(mercurius, {
    jit: {
      minCount: '1'
    }
  })

  await t.assert.rejects(app.ready(), {
    message: 'Invalid options: jit.minCount must be a non-negative integer'
  })
})

test('adaptive jit validates eluThreshold', async t => {
  const app = Fastify()
  t.after(() => app.close())

  app.register(mercurius, {
    jit: {
      eluThreshold: 2
    }
  })

  await t.assert.rejects(app.ready(), {
    message: 'Invalid options: jit.eluThreshold must be a number between 0 and 1'
  })
})

test('invalid wsDefaultSubprotocol', async t => {
  const app = Fastify()
  t.after(() => app.close())

  app.register(mercurius, {
    subscription: {
      wsDefaultSubprotocol: 'invalid'
    }
  })

  await t.assert.rejects(app.ready(), {
    message: 'Invalid options: wsDefaultSubprotocol must be either graphql-ws or graphql-transport-ws'
  })
})

test('invalid queueHighWaterMark', async t => {
  const app = Fastify()
  t.after(() => app.close())

  app.register(mercurius, {
    subscription: {
      queueHighWaterMark: 'invalid'
    }
  })

  await t.assert.rejects(app.ready(), {
    message: 'Invalid options: queueHighWaterMark must be a positive number'
  })
})

test('invalid subscription maxPayload', async t => {
  for (const maxPayload of [0, -1, 1.5, '2048', 2147483648]) {
    const app = Fastify()
    t.after(() => app.close())
    app.register(mercurius, { subscription: { maxPayload } })
    await t.assert.rejects(app.ready(), {
      message: 'Invalid options: maxPayload must be an integer between 1 and 2147483647'
    })
  }
})

test('subscription maxPayload accepts a WebSocket message over the default size', async t => {
  const app = Fastify()
  t.after(() => app.close())
  app.register(mercurius, {
    schema: 'type Query { ok: Boolean }',
    subscription: { maxPayload: 2 * 1024 * 1024 }
  })
  await app.listen({ port: 0, host: '127.0.0.1' })

  const socket = new WebSocket(`ws://127.0.0.1:${app.server.address().port}/graphql`, 'graphql-transport-ws')
  t.after(() => socket.terminate())
  await once(socket, 'open')

  const response = once(socket, 'message')
  const id = 'x'.repeat(1024 * 1024 + 1)
  socket.send(JSON.stringify({ type: 'ping', id }))
  const [message] = await response
  t.assert.strictEqual(JSON.parse(message).id.length, id.length)
})

test('subscription maxPayload rejects a pre-registered WebSocket server', async t => {
  const app = Fastify()
  t.after(() => app.close())
  app.register(fastifyWebsocket, { options: { maxPayload: 2048 } })
  app.register(mercurius, {
    schema: 'type Query { ok: Boolean }',
    subscription: { maxPayload: 4096 }
  })

  await t.assert.rejects(app.ready(), {
    message: 'Invalid options: maxPayload must be configured on @fastify/websocket when it is registered before Mercurius'
  })
})

test('invalid queueHighWaterMark', async t => {
  const app = Fastify()
  t.after(() => app.close())

  app.register(mercurius, {
    subscription: {
      queueHighWaterMark: -1
    }
  })

  await t.assert.rejects(app.ready(), {
    message: 'Invalid options: queueHighWaterMark must be a positive number'
  })
})

test('invalid maxActiveOperationsPerConnection', async t => {
  const app = Fastify()
  t.after(() => app.close())

  app.register(mercurius, {
    subscription: {
      maxActiveOperationsPerConnection: 'invalid'
    }
  })

  await t.assert.rejects(app.ready(), {
    message: 'Invalid options: maxActiveOperationsPerConnection must be a positive integer or null'
  })
})

test('invalid maxActiveOperationsPerConnection', async t => {
  const app = Fastify()
  t.after(() => app.close())

  app.register(mercurius, {
    subscription: {
      maxActiveOperationsPerConnection: 0
    }
  })

  await t.assert.rejects(app.ready(), {
    message: 'Invalid options: maxActiveOperationsPerConnection must be a positive integer or null'
  })
})

test('invalid maxActiveOperationsPerConnection', async t => {
  const app = Fastify()
  t.after(() => app.close())

  app.register(mercurius, {
    subscription: {
      maxActiveOperationsPerConnection: -1
    }
  })

  await t.assert.rejects(app.ready(), {
    message: 'Invalid options: maxActiveOperationsPerConnection must be a positive integer or null'
  })
})
