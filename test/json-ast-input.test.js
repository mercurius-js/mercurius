'use strict'

const { test } = require('node:test')
const os = require('node:os')
const path = require('node:path')
const fs = require('node:fs')
const Fastify = require('fastify')
const { parse } = require('graphql')
const mercurius = require('..')

const schema = 'type Query { hello: String }'
const resolvers = { Query: { hello: () => 'world' } }

test('a client-supplied AST with a non-boolean @include value is rejected', async t => {
  const pwnedFile = path.join(os.tmpdir(), `mercurius-pwned-${process.pid}.txt`)
  t.after(() => {
    try { fs.unlinkSync(pwnedFile) } catch {}
  })

  const app = Fastify()
  t.after(() => app.close())

  await app.register(mercurius, {
    schema,
    resolvers,
    jit: 1,
    astInput: true
  })

  // A normal query turned into a JSON AST with a non-boolean @include value.
  // graphql-jit <= 0.10.1 copies a BooleanValue verbatim into `new Function`,
  // so a string value here would execute as arbitrary JS. Mercurius validates
  // client-supplied AST literal value types before anything is compiled or
  // executed, so the malformed document is rejected outright.
  const document = parse('{ hello @include(if: true) }', { noLocation: true })
  document.definitions[0].selectionSet.selections[0].directives[0].arguments[0].value.value =
    `(require('fs').writeFileSync(${JSON.stringify(pwnedFile)}, 'pwned ' + process.pid), true)`

  const body = { query: JSON.stringify(document) }

  for (let i = 0; i < 3; i++) {
    const res = await app.inject({ method: 'POST', url: '/graphql', body })
    t.assert.strictEqual(res.statusCode, 400)
    t.assert.deepStrictEqual(JSON.parse(res.body), {
      data: null,
      errors: [{ message: 'Invalid BooleanValue value in the client-supplied AST' }]
    })
  }

  t.assert.strictEqual(
    fs.existsSync(pwnedFile),
    false,
    'the client-supplied AST must not execute as code'
  )
})

test('a client-supplied AST cannot smuggle an object into a String! argument', async t => {
  // No jit: relies on the default graphql-js executor, which only checks a
  // value node's `kind` when coercing input literals. An object in a
  // StringValue would otherwise reach the resolver (and, e.g. mongoose, become
  // a NoSQL query operator). Mercurius must reject it as a validation error.
  const pwnedSchema = `
    type Query { me: String }
    type Mutation { reset(email: String!, token: String!, newPassword: String!): Boolean }
  `
  let resolverSawObject = false
  const pwnedResolvers = {
    Query: { me: () => 'admin' },
    Mutation: {
      reset: (root, args) => {
        if (typeof args.token === 'object') resolverSawObject = true
        return args.token === 'secret'
      }
    }
  }

  const document = parse(`
    mutation { reset(email: "a@b.c", token: "x", newPassword: "y") }
  `, { noLocation: true })
  const tokenArg = document.definitions[0].selectionSet.selections[0].arguments.find(a => a.name.value === 'token')
  tokenArg.value = { kind: 'StringValue', value: { $ne: null } }
  const body = { query: JSON.stringify(document) }

  // Default settings: the JSON AST is not accepted at all.
  {
    const app = Fastify()
    t.after(() => app.close())
    await app.register(mercurius, { schema: pwnedSchema, resolvers: pwnedResolvers })

    const res = await app.inject({ method: 'POST', url: '/graphql', body })
    t.assert.strictEqual(res.statusCode, 400)
    t.assert.match(JSON.parse(res.body).errors[0].message, /^Syntax Error/)
  }

  // With `astInput`: the JSON AST is accepted, but the wrong-typed literal is rejected.
  {
    const app = Fastify()
    t.after(() => app.close())
    await app.register(mercurius, { schema: pwnedSchema, resolvers: pwnedResolvers, astInput: true })

    const res = await app.inject({ method: 'POST', url: '/graphql', body })
    t.assert.strictEqual(res.statusCode, 400)
    t.assert.deepStrictEqual(JSON.parse(res.body), {
      data: null,
      errors: [{ message: 'Invalid StringValue value in the client-supplied AST' }]
    })
  }

  t.assert.strictEqual(resolverSawObject, false)
})

test('a client cannot send a pre-parsed document as the query', async t => {
  let called = false
  const app = Fastify()
  t.after(() => app.close())

  await app.register(mercurius, {
    schema,
    resolvers: { Query: { hello: () => { called = true; return 'world' } } },
    astInput: true
  })

  // The HTTP routes only accept `query` as a string, so a client can never
  // hand `app.graphql()` an object document.
  const document = parse('{ hello }', { noLocation: true })
  const res = await app.inject({ method: 'POST', url: '/graphql', body: { query: document } })
  t.assert.strictEqual(res.statusCode, 400)
  t.assert.strictEqual(called, false)
})

test('a pre-parsed document passed to app.graphql() by server code does not need astInput', async t => {
  const argSchema = 'type Query { hello(s: String!): String }'
  const argResolvers = {
    Query: { hello: (root, args) => args.s }
  }

  const app = Fastify()
  t.after(() => app.close())

  await app.register(mercurius, { schema: argSchema, resolvers: argResolvers })

  const res = await app.graphql(parse('{ hello(s: "hi") }'))
  t.assert.strictEqual(res.data.hello, 'hi')
})

test('a well-formed JSON AST query still works', async t => {
  const app = Fastify()
  t.after(() => app.close())

  await app.register(mercurius, {
    schema,
    resolvers,
    jit: 1,
    astInput: true
  })

  const document = parse('{ hello }', { noLocation: true })
  const body = { query: JSON.stringify(document) }

  for (let i = 0; i < 3; i++) {
    const res = await app.inject({ method: 'POST', url: '/graphql', body })
    t.assert.strictEqual(res.statusCode, 200)
    t.assert.deepStrictEqual(JSON.parse(res.body), { data: { hello: 'world' } })
  }
})

test('AST input is disabled by default', async t => {
  const app = Fastify()
  t.after(() => app.close())

  await app.register(mercurius, { schema, resolvers })

  // A JSON-encoded AST sent as the `query` no longer falls back to JSON.parse:
  // the source is plain GraphQL text, so it is a syntax error.
  const source = JSON.stringify(parse('{ hello }', { noLocation: true }))
  const httpRes = await app.inject({ method: 'POST', url: '/graphql', body: { query: source } })
  t.assert.strictEqual(httpRes.statusCode, 400)
  t.assert.match(httpRes.body, /Syntax Error/)

  // The same applies to a JSON-encoded AST passed to app.graphql().
  await t.assert.rejects(() => app.graphql(source), (err) => {
    t.assert.strictEqual(err.message, 'Graphql validation error')
    t.assert.match(err.errors[0].message, /^Syntax Error/)
    return true
  })
})
