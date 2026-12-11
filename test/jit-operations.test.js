'use strict'

const { test } = require('node:test')
const Fastify = require('fastify')
const proxyquire = require('proxyquire')
const graphqlJit = require('graphql-jit')
const { GraphQLID } = require('graphql')

const schema = `
  type Query {
    balance: Int
  }
  type Mutation {
    drain(to: String): Int
  }
`

const doc = 'query Q { balance } mutation M($to: String) { drain(to: $to) }'

// Records which operation each compiled function was built for and which
// ones actually run, so the tests can tell the JIT path from `execute`.
function loadMercurius (compiled, ran) {
  return proxyquire('..', {
    'graphql-jit': {
      ...graphqlJit,
      compileQuery (schema, document, operationName, options) {
        compiled.push(operationName)
        const result = graphqlJit.compileQuery(schema, document, operationName, options)
        const query = result.query
        result.query = (...args) => {
          ran.push(operationName)
          return query(...args)
        }
        return result
      }
    },
    // Compile on the next tick whatever the test runner's event loop load
    './lib/adaptive-jit': proxyquire('../lib/adaptive-jit', {
      'node:perf_hooks': {
        performance: { eventLoopUtilization: () => ({ utilization: 0 }) }
      }
    })
  })
}

function buildApp (t, opts) {
  const compiled = []
  const ran = []
  const mercurius = loadMercurius(compiled, ran)

  const state = { balance: 100, drainedTo: [] }
  const resolvers = {
    Query: {
      balance: () => state.balance
    },
    Mutation: {
      drain: (_, { to }) => {
        state.drainedTo.push(to)
        state.balance = 0
        return state.balance
      }
    }
  }

  const app = Fastify()
  t.after(() => app.close())
  app.register(mercurius, { schema, resolvers, ...opts })

  const url = (operationName, variables) => '/graphql?' + new URLSearchParams({
    query: doc,
    operationName,
    ...(variables ? { variables: JSON.stringify(variables) } : {})
  })

  return { app, state, compiled, ran, url }
}

const nextTick = () => new Promise(resolve => setImmediate(resolve))

test('jit compiles each operation of a document separately', async t => {
  const { app, state, compiled, ran, url } = buildApp(t, { jit: 1 })

  for (let i = 0; i < 2; i++) {
    const res = await app.inject({ method: 'POST', url: '/graphql', body: { query: doc, operationName: 'M' } })
    t.assert.deepStrictEqual(res.json(), { data: { drain: 0 } })
  }
  t.assert.deepStrictEqual(compiled, ['M'])

  state.balance = 100
  state.drainedTo = []

  for (let i = 0; i < 2; i++) {
    const res = await app.inject({ method: 'GET', url: url('Q') })
    t.assert.equal(res.statusCode, 200)
    t.assert.deepStrictEqual(res.json(), { data: { balance: 100 } })
  }

  const res = await app.inject({ method: 'POST', url: '/graphql', body: { query: doc, operationName: 'Q' } })
  t.assert.deepStrictEqual(res.json(), { data: { balance: 100 } })

  t.assert.deepStrictEqual(state.drainedTo, [])
  t.assert.equal(state.balance, 100)
  t.assert.deepStrictEqual(compiled, ['M', 'Q'])
  t.assert.deepStrictEqual(ran, ['M', 'Q', 'Q', 'Q'])
})

test('jit: GET, HEAD and QUERY naming the query do not run a mutation compiled from the same document', async t => {
  const { app, state, url } = buildApp(t, { jit: 1 })

  for (let i = 0; i < 2; i++) {
    await app.inject({ method: 'POST', url: '/graphql', body: { query: doc, operationName: 'M', variables: { to: 'owner' } } })
  }

  state.balance = 100
  state.drainedTo = []

  const get = await app.inject({ method: 'GET', url: url('Q', { to: 'attacker' }) })
  t.assert.equal(get.statusCode, 200)
  t.assert.deepStrictEqual(get.json(), { data: { balance: 100 } })

  const head = await app.inject({ method: 'HEAD', url: url('Q', { to: 'attacker' }) })
  t.assert.equal(head.statusCode, 200)

  const query = await app.inject({
    method: 'QUERY',
    url: '/graphql',
    headers: { 'content-type': 'application/json' },
    payload: { query: doc, operationName: 'Q', variables: { to: 'attacker' } }
  })
  t.assert.equal(query.statusCode, 200)
  t.assert.deepStrictEqual(query.json(), { data: { balance: 100 } })

  t.assert.deepStrictEqual(state.drainedTo, [])
  t.assert.equal(state.balance, 100)

  const mutation = await app.inject({ method: 'GET', url: url('M') })
  t.assert.equal(mutation.statusCode, 405)
  t.assert.deepStrictEqual(state.drainedTo, [])
})

test('adaptive jit compiles each operation of a document separately', async t => {
  const { app, state, compiled, ran, url } = buildApp(t, { jit: { minCount: 1 } })

  for (let i = 0; i < 2; i++) {
    await app.inject({ method: 'POST', url: '/graphql', body: { query: doc, operationName: 'M', variables: { to: 'owner' } } })
  }
  await nextTick()
  t.assert.deepStrictEqual(compiled, ['M'])

  state.balance = 100
  state.drainedTo = []

  for (let i = 0; i < 2; i++) {
    const res = await app.inject({ method: 'GET', url: url('Q', { to: 'attacker' }) })
    t.assert.equal(res.statusCode, 200)
    t.assert.deepStrictEqual(res.json(), { data: { balance: 100 } })
    await nextTick()
  }

  const head = await app.inject({ method: 'HEAD', url: url('Q', { to: 'attacker' }) })
  t.assert.equal(head.statusCode, 200)

  t.assert.deepStrictEqual(state.drainedTo, [])
  t.assert.equal(state.balance, 100)
  t.assert.deepStrictEqual(compiled, ['M', 'Q'])
  t.assert.deepStrictEqual(ran, ['Q', 'Q'])

  const res = await app.inject({ method: 'POST', url: '/graphql', body: { query: doc, operationName: 'M', variables: { to: 'owner' } } })
  t.assert.deepStrictEqual(res.json(), { data: { drain: 0 } })
  t.assert.deepStrictEqual(state.drainedTo, ['owner'])
  t.assert.deepStrictEqual(ran, ['Q', 'Q', 'M'])
})

test('jit shares one compiled function whether or not the only operation is named', async t => {
  const { app, compiled, ran } = buildApp(t, { jit: 1 })
  const query = 'query Q { balance }'

  for (const operationName of [undefined, 'Q', undefined, 'Q']) {
    const res = await app.inject({ method: 'POST', url: '/graphql', body: { query, operationName } })
    t.assert.deepStrictEqual(res.json(), { data: { balance: 100 } })
  }

  t.assert.deepStrictEqual(compiled, ['Q'])
  t.assert.deepStrictEqual(ran, ['Q', 'Q', 'Q'])
})

test('jit does not run a compiled operation for an unknown operation name', async t => {
  for (const jit of [1, { minCount: 1 }]) {
    const { app, state, ran } = buildApp(t, { jit })
    const query = 'mutation M { drain }'

    for (let i = 0; i < 2; i++) {
      await app.inject({ method: 'POST', url: '/graphql', body: { query } })
    }
    await nextTick()
    state.balance = 100
    state.drainedTo = []
    const runs = ran.length

    for (const operationName of ['nope', '']) {
      const res = await app.inject({ method: 'POST', url: '/graphql', body: { query, operationName } })
      t.assert.deepStrictEqual(res.json(), {
        data: null,
        errors: [{ message: `Unknown operation named "${operationName}".` }]
      })
    }
    await nextTick()

    t.assert.equal(ran.length, runs)
    t.assert.deepStrictEqual(state.drainedTo, [])
    t.assert.equal(state.balance, 100)
  }
})

test('GET and HEAD reject a request that does not select an operation', async t => {
  const { app, state } = buildApp(t, {})

  const cases = [
    [{ query: doc }, 'Must provide operation name if query contains multiple operations.'],
    [{ query: doc, operationName: 'nope' }, 'Unknown operation named "nope".'],
    [{ query: '{ balance }', operationName: '' }, 'Unknown operation named "".']
  ]

  for (const [params, message] of cases) {
    const url = '/graphql?' + new URLSearchParams(params)

    const get = await app.inject({ method: 'GET', url })
    t.assert.equal(get.statusCode, 400)
    t.assert.deepStrictEqual(get.json(), { data: null, errors: [{ message }] })

    const head = await app.inject({ method: 'HEAD', url })
    t.assert.equal(head.statusCode, 400)
  }

  t.assert.deepStrictEqual(state.drainedTo, [])
})

test('jit checks the variables of the request that compiles an operation', async t => {
  const compiled = []
  const ran = []
  const seen = []

  const app = Fastify()
  t.after(() => app.close())
  app.register(loadMercurius(compiled, ran), {
    schema: `
      input Filter { name: String }
      type Query { search(filter: Filter!): String }
    `,
    resolvers: {
      Query: {
        search: (_, { filter }) => {
          seen.push(filter)
          return filter.name ?? 'all'
        }
      }
    },
    jit: 1
  })

  const query = 'query Search($filter: Filter!) { search(filter: $filter) }'
  const search = filter => app.inject({ method: 'POST', url: '/graphql', body: { query, variables: { filter } } })

  // graphql-jit 0.10 coerces a list given for an input object into an
  // empty object, which graphql-js rejects
  for (let i = 0; i < 3; i++) {
    const res = await search([])
    t.assert.equal(res.statusCode, 400)
  }
  t.assert.deepStrictEqual(seen, [])
  t.assert.deepStrictEqual(compiled, [])

  for (let i = 0; i < 2; i++) {
    const res = await search({ name: 'x' })
    t.assert.deepStrictEqual(res.json(), { data: { search: 'x' } })
  }
  t.assert.deepStrictEqual(seen, [{ name: 'x' }, { name: 'x' }])
  t.assert.deepStrictEqual(compiled, ['Search'])
  t.assert.deepStrictEqual(ran, ['Search', 'Search'])
})

test('jit checks variables replaced by a preExecution hook as execute does', async t => {
  const compiled = []
  const ran = []
  const seen = []

  const app = Fastify()
  t.after(() => app.close())
  app.register(loadMercurius(compiled, ran), {
    schema: `
      input Filter { name: String }
      type Query { search(filter: Filter!): String }
    `,
    resolvers: {
      Query: {
        search: (_, { filter }) => {
          seen.push(filter)
          return filter.name ?? 'all'
        }
      }
    },
    jit: 1
  })
  app.register(async app => {
    app.graphql.addHook('preExecution', async () => ({ variables: { filter: [] } }))
  })

  const query = 'query Search($filter: Filter!) { search(filter: $filter) }'
  const bodies = []
  for (let i = 0; i < 3; i++) {
    const res = await app.inject({ method: 'POST', url: '/graphql', body: { query, variables: { filter: { name: 'x' } } } })
    bodies.push(res.statusCode + ' ' + res.body)
  }

  t.assert.deepStrictEqual(seen, [])
  t.assert.deepStrictEqual(compiled, ['Search'])
  t.assert.deepStrictEqual(ran, [])
  // the first request runs `execute`, the others the compiled operation
  t.assert.equal(bodies[1], bodies[0])
  t.assert.equal(bodies[2], bodies[0])
})

test('jit leaves operations whose variables use a replaced built-in scalar to execute', async t => {
  for (const jit of [1, { minCount: 1 }]) {
    // the resolvers change graphql's shared ID scalar: put it back afterwards
    const saved = { ...GraphQLID }
    t.after(() => Object.assign(GraphQLID, saved))

    const compiled = []
    const ran = []
    const seen = []

    const app = Fastify()
    t.after(() => app.close())
    app.register(loadMercurius(compiled, ran), {
      schema: `
        input Ref { id: ID! }
        type Query { node(id: ID!): String, nodes(refs: [Ref!]!): String }
      `,
      resolvers: {
        // global ids: "User:1" -> "1", which graphql-jit would not call
        ID: { parseValue: v => v.replace(/^User:/, '') },
        Query: {
          node: (_, { id }) => {
            seen.push(id)
            return id
          },
          nodes: (_, { refs }) => {
            seen.push(refs.map(ref => ref.id).join())
            return 'ok'
          }
        }
      },
      jit
    })

    const requests = [
      { query: 'query Node($id: ID!) { node(id: $id) }', variables: { id: 'User:1' } },
      { query: 'query Nodes($refs: [Ref!]!) { nodes(refs: $refs) }', variables: { refs: [{ id: 'User:2' }] } },
      { query: 'query Literal { node(id: "3") }' }
    ]
    for (let i = 0; i < 3; i++) {
      for (const body of requests) {
        const res = await app.inject({ method: 'POST', url: '/graphql', body })
        t.assert.equal(res.statusCode, 200)
      }
      await nextTick()
    }

    t.assert.deepStrictEqual(seen, ['1', '2', '3', '1', '2', '3', '1', '2', '3'])
    // operations without such variables are still compiled
    t.assert.deepStrictEqual(compiled, ['Literal'])
    t.assert.ok(ran.length > 0)
    t.assert.ok(ran.every(name => name === 'Literal'))
  }
})
