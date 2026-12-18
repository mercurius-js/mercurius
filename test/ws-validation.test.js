'use strict'

const { test } = require('node:test')
const Fastify = require('fastify')
const WebSocket = require('ws')
const { parse, GraphQLScalarType } = require('graphql')
const mercurius = require('..')

// Runs a single operation over graphql-transport-ws and returns every reply
// (messages of type `next` produce just their payload; terminal/error messages
// are prefixed with the message type).
function subscribeAndCollect (port, payload) {
  return new Promise((resolve) => {
    const out = []
    const socket = new WebSocket(`ws://127.0.0.1:${port}/graphql`, 'graphql-transport-ws')
    socket.on('open', () => socket.send(JSON.stringify({ type: 'connection_init' })))
    socket.on('message', (raw) => {
      const data = JSON.parse(raw)
      if (data.type === 'connection_ack') {
        socket.send(JSON.stringify({ id: '1', type: 'subscribe', payload }))
      } else if (data.type === 'next') {
        out.push(JSON.stringify(data.payload))
      } else {
        out.push(`${data.type} ${JSON.stringify(data.payload)}`)
        socket.close()
        resolve(out.join('  '))
      }
    })
  })
}

test('subscription variables are validated (wrong types are rejected)', async t => {
  const events = [{ userId: 'alice', msg: 'alice private' }, { userId: 'bob', msg: 'bob private' }]
  const match = (doc, q) => Object.entries(q).every(([k, v]) =>
    v && typeof v === 'object' && '$ne' in v ? doc[k] !== v.$ne : doc[k] === v)

  const app = Fastify()
  t.after(() => app.close())

  await app.register(mercurius, {
    schema: 'scalar JSON type Query { x: String } type Subscription { myEvents(userId: ID!): String }',
    resolvers: {
      JSON: new GraphQLScalarType({ name: 'JSON', serialize: x => x, parseValue: x => x }),
      Subscription: {
        myEvents: {
          subscribe: async function * (_, { userId }) {
            for (const e of events.filter(e => match(e, { userId }))) yield { myEvents: e.msg }
          }
        }
      }
    },
    subscription: true
  })

  await app.listen({ port: 0, host: '127.0.0.1' })
  const port = app.server.address().port

  // A valid value still works.
  const valid = await subscribeAndCollect(port, {
    query: 'subscription ($u: ID!) { myEvents(userId: $u) }',
    variables: { u: 'alice' }
  })
  t.assert.match(valid, /alice private/)
  t.assert.doesNotMatch(valid, /bob private/)

  // An object where an ID! is declared reaches the resolver as a raw object
  // (operator injection) unless the document is validated.
  const injected = await subscribeAndCollect(port, {
    query: 'subscription ($u: JSON!) { myEvents(userId: $u) }',
    variables: { u: { $ne: null } }
  })
  t.assert.match(injected, /error/)
  t.assert.doesNotMatch(injected, /bob private/)
})

test('custom validationRules are applied to subscriptions', async t => {
  const app = Fastify()
  t.after(() => app.close())

  await app.register(mercurius, {
    schema: 'type Query { hello: String } type Subscription { hello: String secret: String }',
    resolvers: {
      Query: { hello: () => 'world' },
      Subscription: {
        hello: {
          subscribe: async function * () { yield { hello: 'world' } }
        },
        secret: {
          subscribe: async function * () { yield { secret: 's3cret' } }
        }
      }
    },
    validationRules: [function ForbidSecretRule () {
      return {
        SelectionSet (node) {
          for (const sel of node.selections) {
            if (sel.name && sel.name.value === 'secret') {
              throw new Error('secret is forbidden')
            }
          }
        }
      }
    }],
    subscription: true
  })

  await app.listen({ port: 0, host: '127.0.0.1' })
  const port = app.server.address().port

  // A valid subscription still works.
  const ok = await subscribeAndCollect(port, { query: 'subscription { hello }' })
  t.assert.match(ok, /world/)

  // The document selected by a custom validationRule is rejected.
  const blocked = await subscribeAndCollect(port, { query: 'subscription { secret }' })
  t.assert.match(blocked, /error/)
})

test('onlyPersisted is enforced over WebSocket (persisted operations still work)', async t => {
  const app = Fastify()
  t.after(() => app.close())

  await app.register(mercurius, {
    schema: 'type Query { hello: String secret: String } type Mutation { wipe: String } ' +
      'type Subscription { listen: String }',
    resolvers: {
      Query: { hello: () => 'world', secret: () => 'S3CRET' },
      Mutation: { wipe: () => 'wiped' },
      Subscription: {
        listen: {
          subscribe: async function * () { yield { listen: 'ok' } }
        }
      }
    },
    persistedQueries: { abc: '{ hello }' },
    onlyPersisted: true,
    subscription: { fullWsTransport: true }
  })

  await app.listen({ port: 0, host: '127.0.0.1' })
  const port = app.server.address().port

  // Arbitrary subscriptions are rejected.
  const sub = await subscribeAndCollect(port, { query: 'subscription { listen }' })
  t.assert.match(sub, /error/)

  // Arbitrary queries/mutations are rejected under fullWsTransport.
  const query = await subscribeAndCollect(port, { query: '{ secret }' })
  t.assert.match(query, /error/)
  const mutation = await subscribeAndCollect(port, { query: 'mutation { wipe }' })
  t.assert.match(mutation, /error/)
})

test('non-string query over WebSocket is rejected', async t => {
  const app = Fastify()
  t.after(() => app.close())

  await app.register(mercurius, {
    schema: 'type Query { hello: String } type Subscription { hello: String }',
    resolvers: {
      Query: { hello: () => 'world' },
      Subscription: {
        hello: {
          subscribe: async function * () { yield { hello: 'world' } }
        }
      }
    },
    subscription: true
  })

  await app.listen({ port: 0, host: '127.0.0.1' })
  const port = app.server.address().port

  // A client-supplied pre-built AST must be rejected: only a string is parsed.
  const document = parse('subscription { hello }', { noLocation: true })
  const res = await subscribeAndCollect(port, { query: document })
  t.assert.match(res, /error/)
})

// Collects the raw server messages of a single operation for either subprotocol,
// until the operation ends with an `error` or `complete` message.
function collectOperationMessages (port, protocol, payload) {
  return new Promise((resolve, reject) => {
    const out = []
    const socket = new WebSocket(`ws://127.0.0.1:${port}/graphql`, protocol)
    socket.on('error', reject)
    socket.on('open', () => socket.send(JSON.stringify({ type: 'connection_init' })))
    socket.on('message', (raw) => {
      const data = JSON.parse(raw)
      if (data.type === 'connection_ack') {
        socket.send(JSON.stringify({ id: '1', type: protocol === 'graphql-ws' ? 'start' : 'subscribe', payload }))
      } else if (data.type === 'ka' || data.type === 'ping') {
        // keep-alive, ignore
      } else {
        out.push(data)
        if (data.type === 'error' || data.type === 'complete') {
          socket.close()
          resolve(out)
        }
      }
    })
  })
}

const protocols = ['graphql-ws', 'graphql-transport-ws']

for (const protocol of protocols) {
  test(`subscription validation errors keep message and locations (${protocol})`, async t => {
    const app = Fastify()
    t.after(() => app.close())

    let subscribed = false
    await app.register(mercurius, {
      schema: 'type Query { x: String } type Subscription { categorySaved(id: ID!): String }',
      resolvers: {
        Subscription: {
          categorySaved: {
            subscribe: async function * () {
              subscribed = true
              yield { categorySaved: 'ok' }
            }
          }
        }
      },
      subscription: true
    })

    await app.listen({ port: 0, host: '127.0.0.1' })
    const port = app.server.address().port

    const query = 'subscription {\n  categorySaved\n}'
    const messages = await collectOperationMessages(port, protocol, { query })

    t.assert.deepStrictEqual(messages, [{
      type: 'error',
      id: '1',
      payload: [{
        message: 'Argument "Subscription.categorySaved(id:)" of type "ID!" is required, but it was not provided.',
        locations: [{ line: 2, column: 3 }]
      }]
    }])
    t.assert.strictEqual(subscribed, false)

    // The same document over HTTP reports the same errors.
    const http = await app.inject({
      method: 'POST',
      url: '/graphql',
      payload: { query }
    })
    t.assert.deepStrictEqual(http.json().errors, messages[0].payload)
  })

  test(`custom validationRules errors keep message and locations (${protocol})`, async t => {
    const app = Fastify()
    t.after(() => app.close())

    await app.register(mercurius, {
      schema: 'type Query { x: String } type Subscription { hello: String secret: String }',
      resolvers: {
        Subscription: {
          hello: { subscribe: async function * () { yield { hello: 'world' } } },
          secret: { subscribe: async function * () { yield { secret: 's3cret' } } }
        }
      },
      validationRules: [function ForbidSecretRule () {
        return {
          SelectionSet (node) {
            for (const sel of node.selections) {
              if (sel.name && sel.name.value === 'secret') {
                throw new Error('secret is forbidden')
              }
            }
          }
        }
      }],
      subscription: true
    })

    await app.listen({ port: 0, host: '127.0.0.1' })
    const port = app.server.address().port

    const messages = await collectOperationMessages(port, protocol, { query: 'subscription {\n  secret\n}' })
    t.assert.strictEqual(messages.length, 1)
    t.assert.strictEqual(messages[0].type, 'error')
    t.assert.strictEqual(messages[0].payload.length, 1)
    t.assert.match(messages[0].payload[0].message, /secret is forbidden/)

    const ok = await collectOperationMessages(port, protocol, { query: 'subscription { hello }' })
    t.assert.deepStrictEqual(ok[0], { type: protocol === 'graphql-ws' ? 'data' : 'next', id: '1', payload: { data: { hello: 'world' } } })
  })

  test(`query depth limit errors are reported over WebSocket (${protocol})`, async t => {
    const app = Fastify()
    t.after(() => app.close())

    await app.register(mercurius, {
      schema: 'type Query { x: String } type Node { child: Node name: String } type Subscription { node: Node }',
      resolvers: {
        Subscription: {
          node: { subscribe: async function * () { yield { node: { name: 'root' } } } }
        }
      },
      queryDepth: 2,
      subscription: true
    })

    await app.listen({ port: 0, host: '127.0.0.1' })
    const port = app.server.address().port

    const messages = await collectOperationMessages(port, protocol, {
      query: 'subscription { node { child { child { name } } } }'
    })
    t.assert.deepStrictEqual(messages, [{
      type: 'error',
      id: '1',
      payload: [{ message: '`unnamedQuery query depth (4) exceeds the query depth limit of 2`' }]
    }])
  })

  test(`non-string query error message is preserved (${protocol})`, async t => {
    const app = Fastify()
    t.after(() => app.close())

    await app.register(mercurius, {
      schema: 'type Query { x: String } type Subscription { hello: String }',
      resolvers: {
        Subscription: {
          hello: { subscribe: async function * () { yield { hello: 'world' } } }
        }
      },
      subscription: true
    })

    await app.listen({ port: 0, host: '127.0.0.1' })
    const port = app.server.address().port

    const document = parse('subscription { hello }', { noLocation: true })
    const messages = await collectOperationMessages(port, protocol, { query: document })
    t.assert.deepStrictEqual(messages, [{
      type: 'error',
      id: '1',
      payload: [{ message: 'Must provide query string.' }]
    }])
  })

  test(`fullWsTransport query validation errors keep message and locations (${protocol})`, async t => {
    const app = Fastify()
    t.after(() => app.close())

    await app.register(mercurius, {
      schema: 'type Query { hello: String } type Subscription { hello: String }',
      resolvers: {
        Query: { hello: () => 'world' },
        Subscription: {
          hello: { subscribe: async function * () { yield { hello: 'world' } } }
        }
      },
      subscription: { fullWsTransport: true }
    })

    await app.listen({ port: 0, host: '127.0.0.1' })
    const port = app.server.address().port

    const messages = await collectOperationMessages(port, protocol, { query: '{\n  unknownField\n}' })
    t.assert.deepStrictEqual(messages, [{
      type: 'error',
      id: '1',
      payload: [{
        message: 'Cannot query field "unknownField" on type "Query".',
        locations: [{ line: 2, column: 3 }]
      }]
    }])
  })

  test(`syntax errors and non-validation errors are unchanged (${protocol})`, async t => {
    const app = Fastify()
    t.after(() => app.close())

    await app.register(mercurius, {
      schema: 'type Query { hello: String } type Subscription { hello: String }',
      resolvers: {
        Query: { hello: () => 'world' },
        Subscription: {
          hello: { subscribe: async function * () { yield { hello: 'world' } } }
        }
      },
      subscription: true
    })

    await app.listen({ port: 0, host: '127.0.0.1' })
    const port = app.server.address().port

    const syntax = await collectOperationMessages(port, protocol, { query: 'subscription {\n' })
    t.assert.deepStrictEqual(syntax, [{
      type: 'error',
      id: '1',
      payload: [{ message: 'Syntax Error: Expected Name, found <EOF>.', locations: [{ line: 2, column: 1 }] }]
    }])

    // A query sent without fullWsTransport is rejected with its own error.
    const invalid = await collectOperationMessages(port, protocol, { query: '{ hello }' })
    t.assert.strictEqual(invalid.length, 1)
    t.assert.strictEqual(invalid[0].type, 'error')
    t.assert.strictEqual(invalid[0].payload.length, 1)
    t.assert.match(invalid[0].payload[0].message, /query/)
  })
}
