'use strict'

const { test } = require('node:test')
const assert = require('node:assert')
const Fastify = require('fastify')
const split = require('split2')
const querystring = require('querystring')
const WebSocket = require('ws')
const { GraphQLError } = require('graphql')
const semver = require('semver')
const GQL = require('..')
const Snap = require('@matteo.collina/snap')
const snap = Snap(__filename)

test('POST route', async (t) => {
  const app = Fastify()
  const schema = `
    type Query {
      add(x: Int, y: Int): Int
    }
  `

  const resolvers = {
    add: async ({ x, y }) => x + y
  }

  app.register(GQL, {
    schema,
    resolvers
  })

  const query = '{ add(x: 2, y: 2) }'

  const res = await app.inject({
    method: 'POST',
    url: '/graphql',
    body: {
      query
    }
  })

  t.assert.equal(res.statusCode, 200)
  t.assert.deepEqual(JSON.parse(res.body), {
    data: {
      add: 4
    }
  })
})

test('POST route, no query error', async (t) => {
  const app = Fastify()
  const schema = `
    type Query {
      add(x: Int, y: Int): Int
    }
  `

  const resolvers = {
    add: async ({ x, y }) => x + y
  }

  app.register(GQL, {
    schema,
    resolvers
  })

  const res = await app.inject({
    method: 'POST',
    url: '/graphql',
    body: {}
  })

  t.assert.equal(res.statusCode, 400)
  t.assert.deepEqual(JSON.parse(res.body), {
    errors: [{ message: 'Unknown query' }],
    data: null
  })
})

test('POST route application/graphql', async (t) => {
  const app = Fastify()
  const schema = `
    type Query {
      add(x: Int, y: Int): Int
    }
  `

  const resolvers = {
    add: async ({ x, y }) => x + y
  }

  app.register(GQL, {
    schema,
    resolvers
  })

  const query = '{ add(x: 2, y: 2) }'

  const res = await app.inject({
    method: 'POST',
    headers: { 'content-type': 'application/graphql' },
    url: '/graphql',
    body: query
  })

  t.assert.equal(res.statusCode, 200)
  t.assert.deepEqual(JSON.parse(res.body), {
    data: {
      add: 4
    }
  })
})

test('custom route', async (t) => {
  const app = Fastify()
  const schema = `
    type Query {
      add(x: Int, y: Int): Int
    }
  `

  const resolvers = {
    add: async ({ x, y }) => x + y
  }

  app.register(GQL, {
    schema,
    resolvers,
    path: '/custom'
  })

  const query = '{ add(x: 2, y: 2) }'

  const res = await app.inject({
    method: 'POST',
    url: '/custom',
    body: {
      query
    }
  })

  t.assert.equal(res.statusCode, 200)
  t.assert.deepEqual(JSON.parse(res.body), {
    data: {
      add: 4
    }
  })
})

test('GET route', async (t) => {
  const app = Fastify()
  const schema = `
    type Query {
      add(x: Int, y: Int): Int
    }
  `

  const resolvers = {
    add: async ({ x, y }) => x + y
  }

  app.register(GQL, {
    schema,
    resolvers
  })

  const res = await app.inject({
    method: 'GET',
    url: '/graphql?query={add(x:2,y:2)}'
  })

  t.assert.deepEqual(JSON.parse(res.body), {
    data: {
      add: 4
    }
  })
})

test('GET route, no query error', async (t) => {
  const app = Fastify()
  const schema = `
    type Query {
      add(x: Int, y: Int): Int
    }
  `

  const resolvers = {
    add: async ({ x, y }) => x + y
  }

  app.register(GQL, {
    schema,
    resolvers
  })

  const res = await app.inject({
    method: 'GET',
    url: '/graphql'
  })

  t.assert.equal(res.statusCode, 400)
  t.assert.deepEqual(JSON.parse(res.body), {
    errors: [{ message: 'Unknown query' }],
    data: null
  })
})

test('GET route with variables', async (t) => {
  const app = Fastify()
  const schema = `
    type Query {
      add(x: Int, y: Int): Int
    }
  `

  const resolvers = {
    add: async ({ x, y }) => x + y
  }

  app.register(GQL, {
    schema,
    resolvers
  })

  const query = 'query ($x: Int!, $y: Int!) { add(x: $x, y: $y) }'
  const res = await app.inject({
    method: 'GET',
    url: `/graphql?query=${query}&variables=${JSON.stringify({ x: 2, y: 2 })}`
  })

  t.assert.deepEqual(JSON.parse(res.body), {
    data: {
      add: 4
    }
  })
})

test('GET route with bad JSON variables', async (t) => {
  const app = Fastify()
  const schema = `
    type Query {
      add(x: Int, y: Int): Int
    }
  `

  const resolvers = {
    add: async ({ x, y }) => x + y
  }

  app.register(GQL, {
    schema,
    resolvers
  })

  const query = 'query ($x: Int!, $y: Int!) { add(x: $x, y: $y) }'

  const res = await app.inject({
    method: 'GET',
    url: `/graphql?query=${query}&variables=notajson`
  })

  t.assert.equal(res.statusCode, 400)
})

test('GET route with missing variables', async (t) => {
  const app = Fastify()
  const schema = `
    type Query {
      add(x: Int, y: Int): Int
    }
  `

  const resolvers = {
    add: async ({ x, y }) => x + y
  }

  app.register(GQL, {
    schema,
    resolvers
  })

  const query = 'query ($x: Int!, $y: Int!) { add(x: $x, y: $y) }'

  const res = await app.inject({
    method: 'GET',
    url: `/graphql?query=${query}&variables=${JSON.stringify({ x: 5 })}`
  })

  t.assert.equal(res.statusCode, 400)
})

test('GET route with mistyped variables', async (t) => {
  const app = Fastify()
  const schema = `
    type Query {
      add(x: Int, y: Int): Int
    }
  `

  const resolvers = {
    add: async ({ x, y }) => x + y
  }

  app.register(GQL, {
    schema,
    resolvers
  })

  const query = 'query ($x: Int!, $y: Int!) { add(x: $x, y: $y) }'

  const res = await app.inject({
    method: 'GET',
    url: `/graphql?query=${query}&variables=${JSON.stringify({ x: 5, y: 'wrong data' })}`
  })

  t.assert.equal(res.statusCode, 400)
})

test('GET route with extensions', async (t) => {
  const app = Fastify()
  const schema = `
    type Query {
      add(x: Int, y: Int): Int
    }
  `

  const resolvers = {
    add: async ({ x, y }) => x + y
  }

  const persistedQueryProvider = GQL.persistedQueryDefaults.automatic()

  app.register(GQL, {
    schema,
    resolvers,
    persistedQueryProvider
  })

  const query = 'query ($x: Int!, $y: Int!) { add(x: $x, y: $y) }'
  const sha256Hash = persistedQueryProvider.getHashForQuery(query)
  persistedQueryProvider.saveQuery(sha256Hash, query)

  const res = await app.inject({
    method: 'GET',
    url: `/graphql?extensions=${JSON.stringify({
      persistedQuery: {
        version: 1,
        sha256Hash
      }
    })}&variables=${JSON.stringify({ x: 2, y: 2 })}`
  })

  t.assert.deepEqual(JSON.parse(res.body), {
    data: {
      add: 4
    }
  })
})

test('GET route with bad JSON extensions', async (t) => {
  t.plan(2)
  const lines = split(JSON.parse)
  const app = Fastify({
    logger: {
      stream: lines
    }
  })
  const schema = `
    type Query {
      add(x: Int, y: Int): Int
    }
  `

  const resolvers = {
    add: async ({ x, y }) => x + y
  }

  const persistedQueryProvider = GQL.persistedQueryDefaults.automatic()

  app.register(GQL, {
    schema,
    resolvers,
    persistedQueryProvider
  })

  const res = await app.inject({
    method: 'GET',
    url: '/graphql?extensions=notajson'
  })

  t.assert.equal(res.statusCode, 400)
  if (semver.gte(process.version, '20.0.0')) {
    t.assert.deepEqual(res.json(),
      { data: null, errors: [{ message: 'Unexpected token \'o\', "notajson" is not valid JSON' }] }
    )
  } else {
    t.assert.deepEqual(res.json(),
      { data: null, errors: [{ message: 'Unexpected token o in JSON at position 1' }] }
    )
  }
})

test('POST route variables', async (t) => {
  const app = Fastify()
  const schema = `
    type Query {
      add(x: Int, y: Int): Int
    }
  `

  const resolvers = {
    add: async ({ x, y }) => x + y
  }

  app.register(GQL, {
    schema,
    resolvers
  })

  const query = 'query ($x: Int!, $y: Int!) { add(x: $x, y: $y) }'

  const res = await app.inject({
    method: 'POST',
    url: '/graphql',
    body: {
      query,
      variables: {
        x: 2,
        y: 2
      }
    }
  })

  t.assert.deepEqual(JSON.parse(res.body), {
    data: {
      add: 4
    }
  })
})

test('POST route operationName', async (t) => {
  const app = Fastify()
  const schema = `
    type Query {
      add(x: Int, y: Int): Int
    }
  `

  const resolvers = {
    add: async ({ x, y }) => x + y
  }

  app.register(GQL, {
    schema,
    resolvers
  })

  const query = `
    query MyQuery ($x: Int!, $y: Int!) {
      add(x: $x, y: $y)
    }

    query Double ($x: Int!) {
      add(x: $x, y: $x)
    }
  `

  const res = await app.inject({
    method: 'POST',
    url: '/graphql',
    body: {
      query,
      variables: {
        x: 2,
        y: 1
      },
      operationName: 'Double'
    }
  })

  t.assert.deepEqual(JSON.parse(res.body), {
    data: {
      add: 4
    }
  })
})

test('GET route variables', async (t) => {
  const app = Fastify()
  const schema = `
    type Query {
      add(x: Int, y: Int): Int
    }
  `

  const resolvers = {
    add: async ({ x, y }) => x + y
  }

  app.register(GQL, {
    schema,
    resolvers
  })

  const query = querystring.stringify({
    query: 'query ($x: Int!, $y: Int!) { add(x: $x, y: $y) }',
    variables: JSON.stringify({
      x: 2,
      y: 2
    })
  })

  const res = await app.inject({
    method: 'GET',
    url: '/graphql?' + query
  })

  t.assert.deepEqual(JSON.parse(res.body), {
    data: {
      add: 4
    }
  })
})

test('disable routes', async (t) => {
  const app = Fastify()
  const schema = `
    type Query {
      add(x: Int, y: Int): Int
    }
  `

  const resolvers = {
    add: async ({ x, y }) => x + y
  }

  app.register(GQL, {
    schema,
    resolvers,
    routes: false
  })

  const res = await app.inject({
    method: 'GET',
    url: '/graphql?query={add(x:2,y:2)}'
  })

  t.assert.deepEqual(res.statusCode, 404)
})

test('GET return 200 on resolver error', async (t) => {
  const app = Fastify()
  const schema = `
    type Query {
      add(x: Int, y: Int): Int
    }
  `

  const resolvers = {
    add: async ({ x, y }) => { throw new Error('this is a dummy error') }
  }

  app.register(GQL, {
    schema,
    resolvers
  })

  const res = await app.inject({
    method: 'GET',
    url: '/graphql?query={add(x:2,y:2)}'
  })

  t.assert.equal(res.statusCode, 200)
  await snap(JSON.stringify(JSON.parse(res.body), null, 2))
})

test('POST return 200 on resolver error', async (t) => {
  const app = Fastify()
  const schema = `
    type Query {
      add(x: Int, y: Int): Int
    }
  `

  const resolvers = {
    add: async ({ x, y }) => { throw new Error('this is a dummy error') }
  }

  app.register(GQL, {
    schema,
    resolvers
  })

  const query = '{add(x:2,y:2)}'
  const res = await app.inject({
    method: 'POST',
    url: '/graphql',
    body: {
      query
    }
  })

  t.assert.equal(res.statusCode, 200)
  await snap(JSON.stringify(JSON.parse(res.body), null, 2))
})

test('POST return 400 on error', async (t) => {
  const app = Fastify()
  const schema = `
    type Query {
      add(x: Int, y: Int): Int
    }
  `

  const resolvers = {
    add: async ({ x, y }) => x + y
  }

  app.register(GQL, {
    schema,
    resolvers
  })

  const query = '{ add(x: 2, y: 2)'

  const res = await app.inject({
    method: 'POST',
    url: '/graphql',
    body: {
      query
    }
  })

  t.assert.equal(res.statusCode, 400) // Bad Request
  await snap(JSON.stringify(JSON.parse(res.body), null, 2))
})

test('POST return 500 error handler provide custom context to custom async error formatter', async (t) => {
  t.plan(2)

  const app = Fastify()
  const schema = `
    type Query {
      add(x: Int, y: Int): Int
    }
  `

  const resolvers = {
    add: async ({ x, y }) => x + y
  }

  app.register(GQL, {
    schema,
    resolvers,
    errorHandler: true,
    context: async () => {
      return { topic: 'POINT_ADDED' }
    },
    errorFormatter: (_execution, context) => {
      t.assert.equal(context, { topic: 'POINT_ADDED' })
      return {
        statusCode: 500,
        response: {
          data: { add: null },
          errors: [{ message: 'Internal Server Error' }]
        }
      }
    }
  })

  // Invalid query
  const res = await app.inject({
    method: 'POST',
    url: '/graphql',
    body: { query: '{ add(x: 2, y: 2)' }
  })

  t.assert.equal(res.statusCode, 500)
})

test('mutation with POST', async (t) => {
  const app = Fastify()
  const schema = `
    type Mutation {
      setMessage(message: String): String
    }

    type Query {
      getMessage: String
    }
  `

  let msg = 'hello'
  const resolvers = {
    setMessage: async ({ message }) => {
      msg = message
      return message
    },
    async getMessage () { return msg }
  }

  app.register(GQL, {
    schema,
    resolvers
  })

  const query = 'mutation { setMessage(message: "hello world") }'

  const res = await app.inject({
    method: 'POST',
    url: '/graphql',
    body: {
      query
    }
  })

  t.assert.deepEqual(JSON.parse(res.body), {
    data: {
      setMessage: 'hello world'
    }
  })
  t.assert.equal(msg, 'hello world')
})

test('mutation with POST application/graphql', async (t) => {
  const app = Fastify()
  const schema = `
    type Mutation {
      setMessage(message: String): String
    }

    type Query {
      getMessage: String
    }
  `

  let msg = 'hello'
  const resolvers = {
    setMessage: async ({ message }) => {
      msg = message
      return message
    },
    async getMessage () { return msg }
  }

  app.register(GQL, {
    schema,
    resolvers
  })

  const query = 'mutation { setMessage(message: "hello world") }'

  const res = await app.inject({
    method: 'POST',
    headers: { 'content-type': 'application/graphql' },
    url: '/graphql',
    body: query
  })

  t.assert.deepEqual(JSON.parse(res.body), {
    data: {
      setMessage: 'hello world'
    }
  })
  t.assert.equal(msg, 'hello world')
})

test('HTTP mutation with GET errors', async (t) => {
  const app = Fastify()
  const schema = `
    type Mutation {
      setMessage(message: String): String
    }
    type Query {
      getMessage: String
    }
  `

  const resolvers = {
    setMessage: async ({ message }) => t.fail('should never get called')
  }

  app.register(GQL, {
    schema,
    resolvers
  })

  const query = querystring.stringify({
    query: 'mutation { setMessage(message: "hello world") }'
  })

  const res = await app.inject({
    method: 'GET',
    url: '/graphql?' + query
  })

  t.assert.equal(res.statusCode, 405) // method not allowed
  await snap(JSON.stringify(JSON.parse(res.body), null, 2))
})

test('HTTP mutation with HEAD errors', async (t) => {
  const app = Fastify()
  const schema = `
    type Mutation {
      setMessage(message: String): String
    }
    type Query {
      getMessage: String
    }
  `

  let called = false
  const resolvers = {
    setMessage: async ({ message }) => { called = true }
  }

  app.register(GQL, {
    schema,
    resolvers
  })

  const query = querystring.stringify({
    query: 'mutation { setMessage(message: "hello world") }'
  })

  const res = await app.inject({
    method: 'HEAD',
    url: '/graphql?' + query
  })

  t.assert.equal(res.statusCode, 405) // method not allowed
  t.assert.equal(called, false)
})

test('HTTP mutation with HEAD errors when subscriptions are enabled', async (t) => {
  const app = Fastify()
  const schema = `
    type Mutation {
      setMessage(message: String): String
    }
    type Query {
      getMessage: String
    }
    type Subscription {
      onMessage: String
    }
  `

  let called = false
  const resolvers = {
    Mutation: {
      setMessage: async () => { called = true }
    }
  }

  app.register(GQL, {
    schema,
    resolvers,
    subscription: true
  })
  t.after(() => app.close())

  const query = querystring.stringify({
    query: 'mutation { setMessage(message: "hello world") }'
  })

  const res = await app.inject({
    method: 'HEAD',
    url: '/graphql?' + query
  })

  t.assert.equal(res.statusCode, 405) // method not allowed
  t.assert.equal(called, false)
})

test('HTTP query with HEAD is allowed', async (t) => {
  const app = Fastify()
  const schema = `
    type Query {
      add(x: Int, y: Int): Int
    }
  `

  const resolvers = {
    add: async ({ x, y }) => x + y
  }

  app.register(GQL, {
    schema,
    resolvers
  })

  const res = await app.inject({
    method: 'HEAD',
    url: '/graphql?query={add(x:2,y:2)}'
  })

  t.assert.equal(res.statusCode, 200)
  t.assert.equal(res.body, '')
})

test('websocket mutation with GET allowed', async (t) => {
  const app = Fastify()

  // Simulate fastify-websocket logic
  app.addHook('onRequest', (request, reply, done) => {
    request.ws = true
    done()
  })

  const schema = `
    type Mutation {
      setMessage(message: String): String
    }
    type Query {
      getMessage: String
    }
  `

  let msg = 'hello'
  const resolvers = {
    setMessage: async ({ message }) => {
      msg = message
      return message
    },
    async getMessage () {
      return msg
    }
  }

  app.register(GQL, {
    schema,
    resolvers
  })

  const query = querystring.stringify({
    query: 'mutation { setMessage(message: "hello world") }'
  })

  const res = await app.inject({
    headers: {
      connection: 'upgrade',
      upgrade: 'websocket'
    },
    method: 'GET',
    url: '/graphql?' + query
  })

  t.assert.deepEqual(JSON.parse(res.body), {
    data: {
      setMessage: 'hello world'
    }
  })
  t.assert.equal(msg, 'hello world')
})

test('POST should support null variables', async (t) => {
  const app = Fastify()
  const schema = `
    type Query {
      add(x: Int, y: Int): Int
    }
  `

  const resolvers = {
    add: async ({ x, y }) => x + y
  }

  app.register(GQL, {
    schema,
    resolvers
  })

  const query = '{ add(x: 2, y: 2) }'

  const res = await app.inject({
    method: 'POST',
    url: '/graphql',
    body: {
      query,
      variables: null
    }
  })

  t.assert.equal(res.statusCode, 200)
  t.assert.deepEqual(JSON.parse(res.body), {
    data: {
      add: 4
    }
  })
})

test('JIT', async (t) => {
  const app = Fastify()
  const schema = `
    type Query {
      add(x: Int, y: Int): Int
    }
  `

  const resolvers = {
    Query: {
      add: async (_, { x, y }) => x + y
    }
  }

  app.register(GQL, {
    schema,
    resolvers,
    jit: 1 // jit for the first operation
  })

  const query = '{ add(x: 2, y: 2) }'

  {
    const res = await app.inject({
      method: 'POST',
      url: '/graphql',
      body: {
        query
      }
    })

    t.assert.equal(res.statusCode, 200)
    t.assert.deepEqual(JSON.parse(res.body), {
      data: {
        add: 4
      }
    })
  }

  {
    const res = await app.inject({
      method: 'POST',
      url: '/graphql',
      body: {
        query
      }
    })

    t.assert.equal(res.statusCode, 200)
    t.assert.deepEqual(JSON.parse(res.body), {
      data: {
        add: 4
      }
    })
  }
})

test('error if there are functions defined in the root object', async (t) => {
  const app = Fastify()
  const schema = `
    type Query {
      add(x: Int, y: Int): Int
    }
  `

  const resolvers = {
    add: async ({ x, y }) => x + y
  }

  app.register(GQL, {
    schema,
    resolvers,
    jit: 1 // jit for the first operation
  })

  try {
    await app.ready()
  } catch (err) {
    t.assert.equal(err.message, 'jit is not possible if there are root functions')
  }
})

test('GET graphiql endpoint', async (t) => {
  const app = Fastify()
  const schema = `
    type Query {
      add(x: Int, y: Int): Int
    }
  `
  app.register(GQL, {
    ide: 'graphiql',
    schema
  })

  const res = await app.inject({
    method: 'GET',
    url: '/graphiql'
  })
  t.assert.equal(res.statusCode, 200)
})

test('GET graphiql endpoint with boolean', async (t) => {
  const app = Fastify()
  const schema = `
    type Query {
      add(x: Int, y: Int): Int
    }
  `
  app.register(GQL, {
    ide: true,
    schema
  })

  const res = await app.inject({
    method: 'GET',
    url: '/graphiql'
  })
  t.assert.equal(res.statusCode, 200)
})

test('Disable ide endpoint', async (t) => {
  const app = Fastify()
  const schema = `
    type Query {
      add(x: Int, y: Int): Int
    }
  `
  app.register(GQL, {
    ide: false,
    schema
  })

  const res = await app.inject({
    method: 'GET',
    url: '/graphiql'
  })
  t.assert.equal(res.statusCode, 404)
})

test('Disable ide endpoint by leaving empty', async (t) => {
  const app = Fastify()
  const schema = `
    type Query {
      add(x: Int, y: Int): Int
    }
  `
  app.register(GQL, { schema })

  const res = await app.inject({
    method: 'GET',
    url: '/graphiql'
  })
  t.assert.equal(res.statusCode, 404)
})

test('GET graphiql endpoint with prefix', async (t) => {
  const app = Fastify()
  const schema = `
    type Query {
      add(x: Int, y: Int): Int
    }
  `
  app.register(GQL, {
    ide: 'graphiql',
    prefix: '/test-prefix',
    schema
  })

  const res = await app.inject({
    method: 'GET',
    url: '/test-prefix/graphiql'
  })

  t.assert.equal(res.statusCode, 200)
})

test('GET graphiql endpoint with prefixed wrapper', async (t) => {
  const app = Fastify()
  const schema = `
    type Query {
      add(x: Int, y: Int): Int
    }
  `

  const resolvers = {
    add: async ({ x, y }) => x + y
  }

  app.register(async function (app, opts) {
    app.register(GQL, {
      schema,
      resolvers,
      ide: 'graphiql'
    })
  }, { prefix: '/test-wrapper-prefix' })

  const res = await app.inject({
    method: 'GET',
    url: '/test-wrapper-prefix/graphiql'
  })

  t.assert.equal(res.statusCode, 200)
})

test('GET graphql endpoint with prefix', async (t) => {
  const app = Fastify()
  const schema = `
    type Query {
      add(x: Int, y: Int): Int
    }
  `
  const resolvers = {
    add: async ({ x, y }) => x + y
  }

  app.register(GQL, {
    schema,
    resolvers,
    prefix: '/test-prefix'
  })

  const res = await app.inject({
    method: 'GET',
    url: '/test-prefix/graphql?query={add(x:2,y:2)}'
  })

  t.assert.equal(res.statusCode, 200)
})

test('GET graphql endpoint with prefixed wrapper', async (t) => {
  const app = Fastify()

  app.register(async function (app, opts) {
    const schema = `
    type Query {
      add(x: Int, y: Int): Int
    }
    `

    const resolvers = {
      add: async ({ x, y }) => x + y
    }

    app.register(GQL, {
      schema,
      resolvers
    })
  }, { prefix: '/test-wrapper-prefix' })

  const res = await app.inject({
    method: 'GET',
    url: '/test-wrapper-prefix/graphql?query={add(x:2,y:2)}'
  })

  t.assert.equal(res.statusCode, 200)
})

test('Custom error handler', async (t) => {
  const app = Fastify()
  const schema = `
    type Query {
      add(x: Int, y: Int): Int
    }
  `

  const resolvers = {
    add: async ({ x, y }) => t.fail('should never get called')
  }

  function errorHandler (error, req, reply) {
    app.log.error(error)
    reply.code(403)
    reply.send()
  }

  app.register(GQL, {
    schema,
    resolvers,
    errorHandler
  })

  // Invalid query, should throw 400 from fastify-gql but catched by user handler and set to 403
  const res = await app.inject({
    method: 'GET',
    url: '/graphql?query={add(x:"2",y:2)}'
  })

  t.assert.equal(res.statusCode, 403)
})

test('server should return 200 on graphql errors (if field can be null)', async (t) => {
  const app = Fastify()
  const schema = `
    type Query {
      hello: String
    }
  `

  app.register(GQL, {
    schema,
    resolvers: {
      Query: {
        hello: () => { throw new GraphQLError('Simple error') }
      }
    }
  })

  const query = `
    query {
      hello
    }
  `

  const response = await app.inject({
    method: 'POST',
    url: '/graphql',
    body: { query }
  })

  t.assert.equal(response.statusCode, 200)
  await snap(JSON.stringify(JSON.parse(response.body), null, 2))
})

test('server should return 200 on graphql errors (if field can not be null)', async (t) => {
  const app = Fastify()
  const schema = `
    type Query {
      hello: String!
    }
  `

  app.register(GQL, {
    schema,
    resolvers: {
      Query: {
        hello: () => { throw new GraphQLError('Simple error') }
      }
    }
  })

  const query = `
    query {
      hello
    }
  `

  const response = await app.inject({
    method: 'POST',
    url: '/graphql',
    body: { query }
  })

  t.assert.equal(response.statusCode, 200)
  await snap(JSON.stringify(JSON.parse(response.body), null, 2))
})

test('Error handler set to true should not change default behavior', async (t) => {
  const app = Fastify()
  const schema = `
    type Query {
      add(x: Int, y: Int): Int
    }
  `

  const resolvers = {
    add: async ({ x, y }) => t.fail('should never get called')
  }

  app.register(GQL, {
    schema,
    resolvers,
    errorHandler: true
  })

  // Invalid query
  const res = await app.inject({
    method: 'GET',
    url: '/graphql?query={add(x:"2",y:2)}'
  })

  const expectedResult = {
    errors: [{
      message: 'Int cannot represent non-integer value: "2"',
      locations: [{
        line: 1,
        column: 8
      }]
    }],
    data: null
  }

  t.assert.equal(res.statusCode, 400)
  t.assert.deepStrictEqual(JSON.parse(res.body), expectedResult)
})

test('Error handler set to false should pass error to higher handler', async (t) => {
  const app = Fastify()
  const schema = `
    type Query {
      add(x: Int, y: Int): Int
    }
  `

  const resolvers = {
    add: async ({ x, y }) => t.fail('should never get called')
  }

  app.register(GQL, {
    schema,
    resolvers,
    errorHandler: false
  })

  app.setErrorHandler((error, req, reply) => {
    app.log.error(error)
    reply.code(403)
    reply.send()
  })

  // Invalid query
  const res = await app.inject({
    method: 'GET',
    url: '/graphql?query={add(x:"2",y:2)}'
  })

  t.assert.equal(res.statusCode, 403)
})

test('route validation is catched and parsed to graphql error', async (t) => {
  const app = Fastify()
  const schema = `
    type Query {
      add(x: Int, y: Int): Int
    }
  `

  const resolvers = {
    add: async ({ x, y }) => x + y
  }

  app.register(GQL, {
    schema,
    resolvers
  })

  // Invalid query
  const res = await app.inject({
    method: 'POST',
    url: '/graphql'
  })

  const expectedResult = { errors: [{ message: 'body must be object' }], data: null }

  t.assert.equal(res.statusCode, 400)
  t.assert.deepStrictEqual(JSON.parse(res.body), expectedResult)
})

test('routes with custom context', async (t) => {
  const app = Fastify()

  const schema = `
    type Query {
      test: String
    }
  `

  const resolvers = {
    test: async (args, ctx) => {
      t.assert.strictEqual(typeof ctx, 'object')
      t.assert.strictEqual(typeof ctx.reply, 'object')
      t.assert.strictEqual(typeof ctx.app, 'object')
      t.assert.strictEqual(ctx.test, 'custom')
      return ctx.test
    }
  }

  app.register(GQL, {
    schema,
    resolvers,
    context: (request, reply) => {
      t.assert.strictEqual(typeof request, 'object')
      t.assert.strictEqual(typeof reply, 'object')
      return {
        test: 'custom'
      }
    }
  })

  const get = await app.inject({
    method: 'GET',
    url: '/graphql?query=query { test }'
  })

  t.assert.deepEqual(JSON.parse(get.body), {
    data: {
      test: 'custom'
    }
  })

  const post = await app.inject({
    method: 'POST',
    url: '/graphql',
    body: {
      query: 'query { test }'
    }
  })

  t.assert.deepEqual(JSON.parse(post.body), {
    data: {
      test: 'custom'
    }
  })
})

test('routes with custom class-based context', async (t) => {
  const app = Fastify()

  const schema = `
    type Query {
      test: String
    }
  `

  class CustomContext {
    constructor () {
      this.test = 'custom'
    }

    method () {
      return this.test
    }
  }

  const resolvers = {
    test: async (args, ctx) => {
      t.assert.strictEqual(typeof ctx, 'object')
      t.assert.strictEqual(typeof ctx.reply, 'object')
      t.assert.strictEqual(typeof ctx.app, 'object')
      t.assert.strictEqual(typeof ctx.method, 'function')
      t.assert.equal(ctx.test, 'custom')
      t.assert.equal(ctx.method(), 'custom')
      t.assert.equal(ctx.constructor, CustomContext)
      return ctx.method()
    }
  }

  app.register(GQL, {
    schema,
    resolvers,
    context: (request, reply) => {
      t.assert.strictEqual(typeof request, 'object')
      t.assert.strictEqual(typeof reply, 'object')
      return new CustomContext()
    }
  })

  const get = await app.inject({
    method: 'GET',
    url: '/graphql?query=query { test }'
  })

  t.assert.deepEqual(JSON.parse(get.body), {
    data: {
      test: 'custom'
    }
  })

  const post = await app.inject({
    method: 'POST',
    url: '/graphql',
    body: {
      query: 'query { test }'
    }
  })

  t.assert.deepEqual(JSON.parse(post.body), {
    data: {
      test: 'custom'
    }
  })
})

test('connection is not allowed when verifyClient callback called with `false`', async (t) => {
  const app = Fastify()
  t.after(() => app.close())

  const schema = `
    type Query {
      add(x: Int, y: Int): Int
    }
  `

  const resolvers = {
    Query: {
      add: (_parent, { x, y }) => x + y
    }
  }

  app.register(GQL, {
    schema,
    resolvers,
    subscription: {
      verifyClient (info, next) {
        if (info.req.headers['x-custom-header'] === 'fastify is awesome !') {
          return next(true)
        }

        next(false)
      }
    }
  })

  await app.listen({ port: 0 })
  const url = 'ws://localhost:' + (app.server.address()).port + '/graphql'
  const ws = new WebSocket(url, 'graphql-ws', {
    headers: { 'x-custom-header': 'fastify is awesome !' }
  })
  const client = WebSocket.createWebSocketStream(ws, { encoding: 'utf8', objectMode: true })
  t.after(() => {
    client.end()
  })

  client.write(JSON.stringify({
    type: 'connection_init'
  }))

  const assertions = []
  {
    let resolve, reject
    assertions.push(new Promise((_resolve, _reject) => { resolve = _resolve; reject = _reject }))
    client.on('data', chunk => {
      try {
        assert.equal(chunk, JSON.stringify({ type: 'connection_ack' }))
        resolve()
      } catch (err) {
        reject(err)
      }
    })
  }

  const ws2 = new WebSocket(url, 'graphql-ws', {
    headers: { 'x-custom-header': 'other-value' }
  })
  const client2 = WebSocket.createWebSocketStream(ws2, { encoding: 'utf8', objectMode: true })
  t.after(client2.destroy.bind(client2))

  client2.setEncoding('utf8')
  client2.write(JSON.stringify({ type: 'connection_init' }))

  {
    let resolve, reject
    assertions.push(new Promise((_resolve, _reject) => { resolve = _resolve; reject = _reject }))
    client2.on('error', (err) => {
      try {
        assert.equal('Unexpected server response: 401', err.message)
        client2.end()
        resolve()
      } catch (err) {
        reject(err)
      }
    })
  }

  await Promise.all(assertions)
})

test('connection is not allowed when onConnect callback called with `false`', (t, done) => {
  t.plan(2)
  const app = Fastify()
  t.after(() => app.close())

  const schema = `
    type Query {
      add(x: Int, y: Int): Int
    }
  `

  const resolvers = {
    Query: {
      add: (parent, { x, y }) => x + y
    }
  }

  app.register(GQL, {
    schema,
    resolvers,
    subscription: {
      onConnect (data) {
        if (data.payload && data.payload.authorization === 'allow') {
          return true
        }
        return false
      }
    }
  })

  // Both clients must receive their reply before the test ends, regardless
  // of the order in which the server answers them.
  let pending = 2
  function finish () {
    if (--pending === 0) {
      done()
    }
  }

  app.listen({ port: 0 }, () => {
    const url = 'ws://localhost:' + (app.server.address()).port + '/graphql'
    const ws = new WebSocket(url, 'graphql-ws')
    const client = WebSocket.createWebSocketStream(ws, { encoding: 'utf8', objectMode: true })
    t.after(() => client.destroy())

    client.setEncoding('utf8')
    client.write(JSON.stringify({
      type: 'connection_init',
      payload: {
        authorization: 'allow'
      }
    }))
    client.on('data', chunk => {
      t.assert.equal(chunk, JSON.stringify({
        type: 'connection_ack'
      }))
      client.end()
      finish()
    })

    const ws2 = new WebSocket(url, 'graphql-ws')
    const client2 = WebSocket.createWebSocketStream(ws2, { encoding: 'utf8', objectMode: true })
    t.after(() => client2.destroy())

    client2.setEncoding('utf8')
    client2.write(JSON.stringify({
      type: 'connection_init'
    }))
    client2.on('data', chunk => {
      t.assert.equal(chunk, JSON.stringify({
        type: 'connection_error',
        payload: {
          message: 'Forbidden'
        }
      }))
      client2.end()
      finish()
    })
  })
})

test('connection is not allowed when onConnect callback throws', (t, done) => {
  t.plan(1)
  const app = Fastify()
  t.after(() => app.close())

  const schema = `
    type Query {
      add(x: Int, y: Int): Int
    }
  `

  const resolvers = {
    Query: {
      add: (parent, { x, y }) => x + y
    }
  }

  app.register(GQL, {
    schema,
    resolvers,
    subscription: {
      onConnect (data) {
        throw new Error('kaboom')
      }
    }
  })

  app.listen({ port: 0 }, () => {
    const url = 'ws://localhost:' + (app.server.address()).port + '/graphql'
    const ws = new WebSocket(url, 'graphql-ws')
    const client = WebSocket.createWebSocketStream(ws, { encoding: 'utf8', objectMode: true })
    t.after(() => client.destroy.bind(client))

    client.setEncoding('utf8')
    client.write(JSON.stringify({
      type: 'connection_init'
    }))
    client.on('data', chunk => {
      t.assert.equal(chunk, JSON.stringify({
        type: 'connection_error',
        payload: {
          message: 'Forbidden'
        }
      }))
      client.end()
      done()
    })
  })
})

test('onDisconnect is called with connection context when connection gets disconnected', (t, done) => {
  t.plan(1)
  const app = Fastify()
  t.after(() => app.close())

  const schema = `
    type Query {
      add(x: Int, y: Int): Int
    }
  `

  const resolvers = {
    Query: {
      add: (parent, { x, y }) => x + y
    }
  }

  app.register(GQL, {
    schema,
    resolvers,
    subscription: {
      onConnect (data) {
        return {
          test: 'custom'
        }
      },
      onDisconnect (context) {
        t.assert.equal(context.test, 'custom')
        done()
      }
    }
  })

  app.listen({ port: 0 }, () => {
    const url = 'ws://localhost:' + (app.server.address()).port + '/graphql'
    const ws = new WebSocket(url, 'graphql-ws')
    const client = WebSocket.createWebSocketStream(ws, { encoding: 'utf8', objectMode: true })
    t.after(() => client.destroy.bind(client))

    client.setEncoding('utf8')
    client.write(JSON.stringify({
      type: 'connection_init'
    }))
    client.on('data', data => {
      client.destroy()
    })
  })
})

test('promise returned from onDisconnect resolves', (t, done) => {
  t.plan(1)

  const app = Fastify()
  t.after(() => app.close())

  const schema = `
    type Query {
      add(x: Int, y: Int): Int
    }
  `

  const resolvers = {
    Query: {
      add: (parent, { x, y }) => x + y
    }
  }

  app.register(GQL, {
    schema,
    resolvers,
    subscription: {
      onConnect (data) {
        return {
          test: 'custom'
        }
      },
      async onDisconnect (context) {
        t.assert.equal(context.test, 'custom')
        done()
      }
    }
  })

  app.listen({ port: 0 }, () => {
    const url = 'ws://localhost:' + (app.server.address()).port + '/graphql'
    const ws = new WebSocket(url, 'graphql-ws')
    const client = WebSocket.createWebSocketStream(ws, { encoding: 'utf8', objectMode: true })
    t.after(() => client.destroy.bind(client))

    client.setEncoding('utf8')
    client.write(JSON.stringify({
      type: 'connection_init'
    }))
    client.on('data', data => {
      client.destroy()
    })
  })
})

test('error thrown from onDisconnect is logged', (t, done) => {
  t.plan(1)

  const error = new Error('error')

  const app = Fastify()

  // override `app.log` to avoid polluting other tests
  app.log = Object.create(app.log)
  app.log.error = (e) => {
    t.assert.deepEqual(error, e)
    done()
  }

  t.after(() => app.close())

  const schema = `
    type Query {
      add(x: Int, y: Int): Int
    }
  `

  const resolvers = {
    Query: {
      add: (parent, { x, y }) => x + y
    }
  }

  app.register(GQL, {
    schema,
    resolvers,
    subscription: {
      onDisconnect () {
        throw error
      }
    }
  })

  app.listen({ port: 0 }, () => {
    const url = 'ws://localhost:' + (app.server.address()).port + '/graphql'
    const ws = new WebSocket(url, 'graphql-ws')
    const client = WebSocket.createWebSocketStream(ws, { encoding: 'utf8', objectMode: true })
    t.after(() => client.destroy.bind(client))

    client.setEncoding('utf8')
    client.write(JSON.stringify({
      type: 'connection_init'
    }))
    client.on('data', data => {
      client.destroy()
    })
  })
})

test('promise rejection from onDisconnect is logged', (t, done) => {
  t.plan(1)

  const error = new Error('error')

  const app = Fastify()

  // override `app.log` to avoid polluting other tests
  app.log = Object.create(app.log)
  app.log.error = (e) => {
    t.assert.deepEqual(error, e)
    done()
  }
  t.after(() => app.close())

  const schema = `
    type Query {
      add(x: Int, y: Int): Int
    }
  `

  const resolvers = {
    Query: {
      add: (parent, { x, y }) => x + y
    }
  }

  app.register(GQL, {
    schema,
    resolvers,
    subscription: {
      async onDisconnect () {
        throw error
      }
    }
  })

  app.listen({ port: 0 }, () => {
    const url = 'ws://localhost:' + (app.server.address()).port + '/graphql'
    const ws = new WebSocket(url, 'graphql-ws')
    const client = WebSocket.createWebSocketStream(ws, { encoding: 'utf8', objectMode: true })
    t.after(() => client.destroy.bind(client))

    client.setEncoding('utf8')
    client.write(JSON.stringify({
      type: 'connection_init'
    }))
    client.on('data', data => {
      client.destroy()
    })
  })
})

test('cached errors', async (t) => {
  const app = Fastify()

  const schema = `
    type Query {
      name: String
    }
  `

  app.register(GQL, {
    schema
  })

  const get = await app.inject({
    method: 'GET',
    url: '/graphql?query=query { test }'
  })

  t.assert.deepEqual(JSON.parse(get.body), {
    errors: [
      {
        message: 'Cannot query field "test" on type "Query".',
        locations: [
          {
            line: 1,
            column: 9
          }
        ]
      }
    ],
    data: null
  })

  const post = await app.inject({
    method: 'POST',
    url: '/graphql',
    body: {
      query: 'query { test }'
    }
  })

  t.assert.deepEqual(JSON.parse(post.body), {
    errors: [
      {
        message: 'Cannot query field "test" on type "Query".',
        locations: [
          {
            line: 1,
            column: 9
          }
        ]
      }
    ],
    data: null
  })
})

test('disable GET graphiql if ide is not "graphiql"', async (t) => {
  const app = Fastify()
  const schema = `
    type Query {
      add(x: Int, y: Int): Int
    }
  `
  app.register(GQL, {
    ide: 'not-graphiql',
    schema
  })

  const res = await app.inject({
    method: 'GET',
    url: '/graphiql'
  })
  t.assert.equal(res.statusCode, 404)
})

test('render graphiql if graphiql: true', async (t) => {
  const app = Fastify()
  const schema = `
    type Query {
      add(x: Int, y: Int): Int
    }
  `
  app.register(GQL, {
    graphiql: true,
    schema
  })

  const res = await app.inject({
    method: 'GET',
    url: '/graphiql'
  })
  t.assert.equal(res.statusCode, 200)
})

test('if ide is graphiql, always serve main.js and sw.js', async (t) => {
  const app = Fastify()
  const schema = `
    type Query {
      add(x: Int, y: Int): Int
    }
  `
  app.register(GQL, {
    ide: 'graphiql',
    schema
  })

  const res = await app.inject({
    method: 'GET',
    url: '/graphiql/main.js'
  })
  t.assert.equal(res.statusCode, 200)

  const res2 = await app.inject({
    method: 'GET',
    url: '/graphiql/sw.js'
  })
  t.assert.equal(res2.statusCode, 200)
})

test('if ide is graphiql, serve the front-end assets locally', async (t) => {
  const app = Fastify()
  const schema = `
    type Query {
      add(x: Int, y: Int): Int
    }
  `
  app.register(GQL, {
    ide: 'graphiql',
    schema
  })

  const main = await app.inject({
    method: 'GET',
    url: '/graphiql/main.js'
  })
  t.assert.equal(main.statusCode, 200)

  // The packages are installed here, so config.js must tell the page to
  // load the assets locally; without them it reports false and the page
  // falls back to the CDN URLs that main.js also carries.
  const config = await app.inject({
    method: 'GET',
    url: '/graphiql/config.js'
  })
  t.assert.equal(config.statusCode, 200)
  t.assert.ok(config.payload.includes('window.GRAPHIQL_LOCAL_ASSETS = true'))

  const contentTypes = {
    'react.production.min.js': 'application/javascript; charset=utf-8',
    'react-dom.production.min.js': 'application/javascript; charset=utf-8',
    'graphiql.min.js': 'application/javascript; charset=utf-8',
    'graphiql.min.css': 'text/css; charset=utf-8'
  }

  // Resolve the asset URLs the way the browser does: relative to
  // the page served at /graphiql, using the URLs written in main.js.
  for (const [file, contentType] of Object.entries(contentTypes)) {
    const escaped = file.replace(/\./g, '\\.')
    const match = main.payload.match(new RegExp(`'(\\./[^']*${escaped})'`))
    t.assert.ok(match, `main.js references ${file}`)
    const resolved = new URL(match[1], 'http://localhost/graphiql')
    const res = await app.inject({
      method: 'GET',
      url: resolved.pathname
    })
    t.assert.equal(res.statusCode, 200)
    t.assert.equal(res.headers['content-type'], contentType)
    t.assert.ok(res.payload.length > 1000)
  }

  const sw = await app.inject({
    method: 'GET',
    url: '/graphiql/sw.js'
  })
  t.assert.equal(sw.statusCode, 200)
  // The service worker carries both asset lists and picks one from the
  // ?local=1 flag main.js registers it with.
  t.assert.ok(sw.payload.includes('./graphiql.min.js'))
  t.assert.ok(sw.payload.includes('https://unpkg.com/graphiql@3.8.3/graphiql.min.js'))
})

test('if ide is graphiql with a prefix, the main.js asset URLs resolve under the prefix', async (t) => {
  const app = Fastify()
  const schema = `
    type Query {
      add(x: Int, y: Int): Int
    }
  `
  app.register(GQL, {
    ide: 'graphiql',
    schema,
    prefix: '/api'
  })

  const main = await app.inject({
    method: 'GET',
    url: '/api/graphiql/main.js'
  })
  t.assert.equal(main.statusCode, 200)

  const files = [
    'react.production.min.js',
    'react-dom.production.min.js',
    'graphiql.min.js',
    'graphiql.min.css'
  ]

  for (const file of files) {
    const escaped = file.replace(/\./g, '\\.')
    const match = main.payload.match(new RegExp(`'(\\./[^']*${escaped})'`))
    t.assert.ok(match, `main.js references ${file}`)
    const resolved = new URL(match[1], 'http://localhost/api/graphiql')
    const res = await app.inject({
      method: 'GET',
      url: resolved.pathname
    })
    t.assert.equal(res.statusCode, 200)
  }
})

test('if ide is graphiql, serve config.js with the correct endpoint', async (t) => {
  const app = Fastify()
  const schema = `
    type Query {
      add(x: Int, y: Int): Int
    }
  `
  app.register(GQL, {
    ide: 'graphiql',
    path: '/app/graphql',
    schema
  })

  const res = await app.inject({
    method: 'GET',
    url: '/graphiql/config.js'
  })
  t.assert.equal(res.statusCode, 200)
  t.assert.equal(res.headers['content-type'], 'application/javascript')
  await snap(res.body)
})

test('if ide is graphiql with a prefix, serve config.js with the correct endpoint', async (t) => {
  const app = Fastify()
  const schema = `
    type Query {
      add(x: Int, y: Int): Int
    }
  `
  app.register(GQL, {
    ide: 'graphiql',
    path: '/app/graphql',
    prefix: '/something',
    schema
  })

  const res = await app.inject({
    method: 'GET',
    url: '/something/graphiql/config.js'
  })
  t.assert.equal(res.statusCode, 200)
  t.assert.equal(res.headers['content-type'], 'application/javascript')
  t.assert.equal(res.body.toString(), 'window.GRAPHQL_ENDPOINT = \'/something/app/graphql\';\nwindow.GRAPHIQL_LOCAL_ASSETS = true;\nwindow.GRAPHIQL_PLUGIN_LIST = []')
})

test('if ide is graphiql with a prefix from a wrapping plugin, serve config.js with the correct endpoint', async (t) => {
  const app = Fastify()
  const schema = `
    type Query {
      add(x: Int, y: Int): Int
    }
  `

  app.register(async (app) => {
    app.register(GQL, {
      ide: 'graphiql',
      path: '/app/graphql',
      schema
    })
  }, { prefix: '/something' })

  const res = await app.inject({
    method: 'GET',
    url: '/something/graphiql/config.js'
  })
  t.assert.equal(res.statusCode, 200)
  t.assert.equal(res.headers['content-type'], 'application/javascript')
  t.assert.equal(res.body.toString(), 'window.GRAPHQL_ENDPOINT = \'/something/app/graphql\';\nwindow.GRAPHIQL_LOCAL_ASSETS = true;\nwindow.GRAPHIQL_PLUGIN_LIST = []')
})

test('if operationName is null, it should work fine', async (t) => {
  const app = Fastify()
  const schema = `
    type Query {
      add(x: Int, y: Int): Int
    }
  `

  const resolvers = {
    add: ({ x, y }) => x + y
  }

  app.register(GQL, {
    schema,
    resolvers
  })

  const operationName = null

  const query = 'query { add(x: 2, y: 3) }'

  const res = await app.inject({
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    url: '/graphql',
    body: JSON.stringify({
      query,
      operationName,
      variables: {}
    })
  })

  t.assert.equal(res.statusCode, 200)
  t.assert.deepEqual(JSON.parse(res.body), {
    data: {
      add: 5
    }
  })
})

test('GET graphiql endpoint with object and enabled', async (t) => {
  const app = Fastify()
  const schema = `
    type Query {
      add(x: Int, y: Int): Int
    }
  `
  app.register(GQL, {
    ide: {},
    schema
  })

  const res = await app.inject({
    method: 'GET',
    url: '/graphiql'
  })
  t.assert.equal(res.statusCode, 200)
})

test('disable GET graphiql endpoint with object if note enabled', async (t) => {
  const app = Fastify()
  const schema = `
    type Query {
      add(x: Int, y: Int): Int
    }
  `
  app.register(GQL, {
    ide: { enabled: false },
    schema
  })

  const res = await app.inject({
    method: 'GET',
    url: '/graphiql'
  })
  t.assert.equal(res.statusCode, 404)
})

test('if ide has plugin set, serve config.js with the correct endpoint', async (t) => {
  const app = Fastify()
  const schema = `
    type Query {
      add(x: Int, y: Int): Int
    }
  `
  app.register(GQL, {
    ide: {
      enabled: true,
      plugins: [
        {
          name: 'samplePlugin',
          props: { foo: 'bar' },
          umdUrl: '/graphiql/explain.js',
          fetcherWrapper: 'parsePlugin'
        }
      ]
    },
    path: '/app/graphql',
    prefix: '/something',
    schema
  })

  const res = await app.inject({
    method: 'GET',
    url: '/something/graphiql/config.js'
  })
  t.assert.equal(res.statusCode, 200)
  t.assert.equal(res.headers['content-type'], 'application/javascript')
  t.assert.equal(res.body.toString(), 'window.GRAPHQL_ENDPOINT = \'/something/app/graphql\';\n' +
    'window.GRAPHIQL_LOCAL_ASSETS = true;\n' +
          'window.GRAPHIQL_PLUGIN_SAMPLEPLUGIN = ' +
    '{"name":"samplePlugin","props":{"foo":"bar"},"umdUrl":"/graphiql/explain.js","fetcherWrapper":"parsePlugin"};\n' +
    'window.GRAPHIQL_PLUGIN_LIST = ["samplePlugin"]')
})

test('if ide has plugin set, serve config.js with the correct endpoint', async (t) => {
  const app = Fastify()
  const schema = `
    type Query {
      add(x: Int, y: Int): Int
    }
  `
  app.register(GQL, {
    ide: {
      enabled: true,
      plugins: [
        {
          props: { foo: 'bar' },
          umdUrl: '/graphiql/explain.js',
          fetcherWrapper: 'parsePlugin'
        }
      ]
    },
    path: '/app/graphql',
    prefix: '/something',
    schema
  })

  const res = await app.inject({
    method: 'GET',
    url: '/something/graphiql/config.js'
  })
  t.assert.equal(res.statusCode, 200)
  t.assert.equal(res.headers['content-type'], 'application/javascript')
  t.assert.equal(res.body.toString(), 'window.GRAPHQL_ENDPOINT = \'/something/app/graphql\';\n' +
    'window.GRAPHIQL_LOCAL_ASSETS = true;\n' +
    'window.GRAPHIQL_PLUGIN_LIST = []')
})

test('GET graphql endpoint with invalid additionalRouteProp constraint', async (t) => {
  const app = Fastify()
  const schema = `
    type Query {
      add(x: Int, y: Int): Int
    }
  `
  app.register(GQL, {
    schema,
    additionalRouteOptions: {
      constraints: {
        host: 'auth.fastify.dev'
      }
    }
  })

  const res = await app.inject({
    method: 'GET',
    url: '/graphiql',
    headers: {
      Host: 'fail.fastify.dev'
    }
  })

  t.assert.equal(res.statusCode, 404)
})

test('GET graphql endpoint with valid additionalRouteProp constraint', async (t) => {
  const app = Fastify()
  const schema = `
    type Query {
      add(x: Int, y: Int): Int
    }
  `
  app.register(GQL, {
    schema,
    additionalRouteOptions: {
      constraints: {
        host: 'auth.fastify.dev'
      }
    }
  })

  const query = '{ add(x: 2, y: 2) }'

  const res = await app.inject({
    method: 'GET',
    url: '/graphql',
    headers: {
      Host: 'auth.fastify.dev',
      'Content-Type': 'text/plain'
    },
    query: {
      query
    }
  })

  t.assert.equal(res.statusCode, 200)
})

test('GET graphql endpoint, additionalRouteOptions should ignore custom handler', async (t) => {
  const app = Fastify()
  const schema = `
    type Query {
      add(x: Int, y: Int): Int
    }
  `

  let executed = false

  app.register(GQL, {
    schema,
    additionalRouteOptions: {
      // @ts-expect-error `handler` property is ignored in props
      handler (req, reply) {
        executed = true
      }
    }
  })

  const query = '{ add(x: 2, y: 2) }'

  const res = await app.inject({
    method: 'GET',
    url: '/graphql',
    headers: {
      'Content-Type': 'text/plain'
    },
    query: {
      query
    }
  })

  t.assert.equal(res.statusCode, 200)
  t.assert.ok(!executed)
})

test('additionalRouteOptions onRequest hook is run on the GET and POST routes', async (t) => {
  const app = Fastify()
  const schema = `
    type Query {
      add(x: Int, y: Int): Int
    }
  `

  const resolvers = {
    add: async ({ x, y }) => x + y
  }

  const methods = []

  app.register(GQL, {
    schema,
    resolvers,
    additionalRouteOptions: {
      async onRequest (request, reply) {
        methods.push(request.method)
        if (request.headers.authorization !== 'Bearer token') {
          return reply.code(401).send({ error: 'Unauthorized' })
        }
      }
    }
  })

  const query = '{ add(x: 2, y: 2) }'

  const getRejected = await app.inject({
    method: 'GET',
    url: '/graphql',
    query: { query }
  })
  t.assert.equal(getRejected.statusCode, 401)
  t.assert.deepEqual(JSON.parse(getRejected.body), { error: 'Unauthorized' })

  const postRejected = await app.inject({
    method: 'POST',
    url: '/graphql',
    body: { query }
  })
  t.assert.equal(postRejected.statusCode, 401)
  t.assert.deepEqual(JSON.parse(postRejected.body), { error: 'Unauthorized' })

  const getAllowed = await app.inject({
    method: 'GET',
    url: '/graphql',
    headers: { authorization: 'Bearer token' },
    query: { query }
  })
  t.assert.equal(getAllowed.statusCode, 200)
  t.assert.deepEqual(JSON.parse(getAllowed.body), { data: { add: 4 } })

  const postAllowed = await app.inject({
    method: 'POST',
    url: '/graphql',
    headers: { authorization: 'Bearer token' },
    body: { query }
  })
  t.assert.equal(postAllowed.statusCode, 200)
  t.assert.deepEqual(JSON.parse(postAllowed.body), { data: { add: 4 } })

  t.assert.deepEqual(methods, ['GET', 'POST', 'GET', 'POST'])
})

test('additionalRouteOptions onRequest hook is run on the QUERY route', { skip: !Fastify().supportedMethods?.includes('QUERY') && 'requires QUERY method support' }, async (t) => {
  const app = Fastify()
  const schema = `
    type Query {
      add(x: Int, y: Int): Int
    }
  `

  const resolvers = {
    add: async ({ x, y }) => x + y
  }

  let calls = 0

  app.register(GQL, {
    schema,
    resolvers,
    additionalRouteOptions: {
      async onRequest (request, reply) {
        calls++
        return reply.code(401).send({ error: 'Unauthorized' })
      }
    }
  })

  const res = await app.inject({
    method: 'QUERY',
    url: '/graphql',
    headers: { 'content-type': 'application/json' },
    payload: { query: '{ add(x: 2, y: 2) }' }
  })

  t.assert.equal(res.statusCode, 401)
  t.assert.deepEqual(JSON.parse(res.body), { error: 'Unauthorized' })
  t.assert.equal(calls, 1)
})

test('additionalRouteOptions onRequest accepts an array of hooks, run in order', async (t) => {
  const app = Fastify()
  const schema = `
    type Query {
      add(x: Int, y: Int): Int
    }
  `

  const resolvers = {
    add: async ({ x, y }) => x + y
  }

  const order = []

  app.register(GQL, {
    schema,
    resolvers,
    additionalRouteOptions: {
      onRequest: [
        async function (request, reply) {
          order.push('first')
        },
        async function (request, reply) {
          order.push('second')
          return reply.code(403).send({ error: 'Forbidden' })
        }
      ]
    }
  })

  const query = '{ add(x: 2, y: 2) }'

  const get = await app.inject({
    method: 'GET',
    url: '/graphql',
    query: { query }
  })
  t.assert.equal(get.statusCode, 403)

  const post = await app.inject({
    method: 'POST',
    url: '/graphql',
    body: { query }
  })
  t.assert.equal(post.statusCode, 403)

  t.assert.deepEqual(order, ['first', 'second', 'first', 'second'])
})

test('additionalRouteOptions onRequest hook is run on the subscription upgrade request', async (t) => {
  const app = Fastify()
  t.after(() => app.close())

  const schema = `
    type Query {
      add(x: Int, y: Int): Int
    }
  `

  const resolvers = {
    Query: {
      add: (_parent, { x, y }) => x + y
    }
  }

  let calls = 0

  app.register(GQL, {
    schema,
    resolvers,
    subscription: true,
    additionalRouteOptions: {
      async onRequest (request, reply) {
        calls++
        if (request.headers.authorization !== 'Bearer token') {
          return reply.code(401).send({ error: 'Unauthorized' })
        }
      }
    }
  })

  await app.listen({ port: 0 })
  const url = 'ws://localhost:' + (app.server.address()).port + '/graphql'

  const rejected = await new Promise((resolve, reject) => {
    const ws = new WebSocket(url, 'graphql-ws')
    ws.on('open', () => {
      ws.close()
      resolve(101)
    })
    ws.on('unexpected-response', (_req, res) => {
      res.resume()
      resolve(res.statusCode)
    })
    ws.on('error', reject)
  })
  t.assert.equal(rejected, 401)

  const allowed = await new Promise((resolve, reject) => {
    const ws = new WebSocket(url, 'graphql-ws', {
      headers: { authorization: 'Bearer token' }
    })
    ws.on('open', () => {
      ws.close()
      resolve(101)
    })
    ws.on('unexpected-response', (_req, res) => {
      res.resume()
      resolve(res.statusCode)
    })
    ws.on('error', reject)
  })
  t.assert.equal(allowed, 101)

  t.assert.equal(calls, 2)
})
