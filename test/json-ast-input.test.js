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

test('a client-supplied AST cannot inject code into jit-compiled queries', async t => {
  const pwnedFile = path.join(os.tmpdir(), `mercurius-pwned-${process.pid}.txt`)
  t.after(() => {
    try { fs.unlinkSync(pwnedFile) } catch {}
  })

  const app = Fastify()
  t.after(() => app.close())

  await app.register(mercurius, {
    schema,
    resolvers,
    jit: 1
  })

  // A normal query turned into a JSON AST with a non-boolean @include value.
  // graphql-jit <= 0.10.1 copies a BooleanValue verbatim into `new Function`,
  // so a string value here would execute as arbitrary JS. graphql-jit 0.10.2
  // refuses to compile it and the query runs on the graphql-js executor.
  const document = parse('{ hello @include(if: true) }', { noLocation: true })
  document.definitions[0].selectionSet.selections[0].directives[0].arguments[0].value.value =
    `(require('fs').writeFileSync(${JSON.stringify(pwnedFile)}, 'pwned ' + process.pid), true)`

  const source = JSON.stringify(document)
  const body = { query: source }

  // jit: 1 compiles from the second execution, hence several requests
  for (let i = 0; i < 3; i++) {
    const res = await app.inject({ method: 'POST', url: '/graphql', body })
    t.assert.strictEqual(res.statusCode, 200)
    t.assert.deepStrictEqual(JSON.parse(res.body), { data: { hello: 'world' } })
  }

  t.assert.strictEqual(
    fs.existsSync(pwnedFile),
    false,
    'the client-supplied AST must not execute as code'
  )
})

test('a well-formed JSON AST query still works', async t => {
  const app = Fastify()
  t.after(() => app.close())

  await app.register(mercurius, {
    schema,
    resolvers,
    jit: 1
  })

  const document = parse('{ hello }', { noLocation: true })
  const body = { query: JSON.stringify(document) }

  for (let i = 0; i < 3; i++) {
    const res = await app.inject({ method: 'POST', url: '/graphql', body })
    t.assert.strictEqual(res.statusCode, 200)
    t.assert.deepStrictEqual(JSON.parse(res.body), { data: { hello: 'world' } })
  }
})
