'use strict'

const { test } = require('node:test')
const Fastify = require('fastify')
const GQL = require('..')
const { GraphQLError, parse, versionInfo } = require('graphql')
const gql = require('graphql-tag')

const {
  GraphQLScalarType,
  GraphQLEnumType
} = require('graphql')
const { makeExecutableSchema } = require('@graphql-tools/schema')

test('basic GQL', async (t) => {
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

  // needed so that graphql is defined
  await app.ready()

  const query = '{ add(x: 2, y: 2) }'
  const res = await app.graphql(query)

  t.assert.deepEqual(res, {
    data: {
      add: 4
    }
  })
})

test('support context in resolver', async (t) => {
  const app = Fastify()
  const schema = `
    type Query {
      ctx: Int
    }
  `

  const resolvers = {
    ctx: async (_, ctx) => {
      t.assert.equal(ctx.app, app)
      return ctx.num
    }
  }

  app.register(GQL, {
    schema,
    resolvers
  })

  // needed so that graphql is defined
  await app.ready()

  const query = '{ ctx }'
  const res = await app.graphql(query, { num: 42 })

  t.assert.deepEqual(res, {
    data: {
      ctx: 42
    }
  })
})

test('variables', async (t) => {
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

  // needed so that graphql is defined
  await app.ready()

  const query = 'query ($x: Int!, $y: Int!) { add(x: $x, y: $y) }'
  const res = await app.graphql(query, null, {
    x: 2,
    y: 2
  })

  t.assert.deepEqual(res, {
    data: {
      add: 4
    }
  })
})

test('operationName', async (t) => {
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

  // needed so that graphql is defined
  await app.ready()

  const query = `
    query MyQuery ($x: Int!, $y: Int!) {
      add(x: $x, y: $y)
    }

    query Double ($x: Int!) {
      add(x: $x, y: $x)
    }
  `
  const res = await app.graphql(query, null, {
    x: 2,
    y: 1 // useless
  }, 'Double')

  t.assert.deepEqual(res, {
    data: {
      add: 4
    }
  })
})

test('replaceSchema with makeSchemaExecutable', async (t) => {
  const app = Fastify()

  app.register(GQL, {
    schema: makeExecutableSchema({
      typeDefs: `
      type Query {
        add(x: Int, y: Int): Int
      }
    `,
      resolvers: {
        Query: {
          add: async (_, { x, y }) => x + y
        }
      }
    })
  })

  app.register(async function (app) {
    app.graphql.replaceSchema(
      makeExecutableSchema({
        typeDefs: `
        type Query {
          add(x: Int, y: Int, z: Int): Int
        }
      `,
        resolvers: {
          Query: {
            add: async (_, { x, y, z }) => x + y + z
          }
        }
      })
    )
  })

  // needed so that graphql is defined
  await app.ready()

  const query = '{ add(x: 2, y: 2, z: 2) }'
  const res = await app.graphql(query)

  t.assert.deepEqual(res, {
    data: {
      add: 6
    }
  })
})

test('replaceSchema (clearing cache)', async (t) => {
  const app = Fastify()

  app.register(GQL, {
    schema: makeExecutableSchema({
      typeDefs: `
      type Query {
        add(x: Int, y: Int): Int
        subtract(x: Int, y: Int): Int
      }
    `,
      resolvers: {
        Query: {
          add: async (_, { x, y }) => x + y,
          subtract: async (_, { x, y }) => x - y
        }
      }
    })
  })

  // needed so that graphql is defined
  await app.ready()

  let query

  query = '{ subtract(x: 4, y: 2) }'
  const res = await app.graphql(query)

  t.assert.deepEqual(res, {
    data: {
      subtract: 2
    }
  })

  app.graphql.replaceSchema(
    makeExecutableSchema({
      typeDefs: `
      type Query {
        add(x: Int, y: Int): Int
      }
    `,
      resolvers: {
        Query: {
          add: async (_, { x, y }) => x + y
        }
      }
    })
  )

  query = '{ subtract(x: 4, y: 2) }'

  await t.assert.rejects(
    app.graphql(query),
    (err) => {
      t.assert.strictEqual(err.name, 'FastifyError')
      t.assert.strictEqual(err.code, 'MER_ERR_GQL_VALIDATION')
      t.assert.strictEqual(err.statusCode, 400)
      t.assert.strictEqual(err.message, 'Graphql validation error')
      t.assert.ok(Array.isArray(err.errors))
      t.assert.strictEqual(err.errors.length, 1)
      t.assert.match(err.errors[0].message, /Cannot query field "subtract" on type "Query"./)
      return true
    }
  )
})

test('replaceSchema (without cache)', async (t) => {
  const app = Fastify()

  app.register(GQL, {
    cache: false,
    schema: makeExecutableSchema({
      typeDefs: `
      type Query {
        add(x: Int, y: Int): Int
        subtract(x: Int, y: Int): Int
      }
    `,
      resolvers: {
        Query: {
          add: async (_, { x, y }) => x + y,
          subtract: async (_, { x, y }) => x - y
        }
      }
    })
  })

  // needed so that graphql is defined
  await app.ready()

  let query

  query = '{ subtract(x: 4, y: 2) }'
  const res = await app.graphql(query)

  t.assert.deepEqual(res, {
    data: {
      subtract: 2
    }
  })

  app.graphql.replaceSchema(
    makeExecutableSchema({
      typeDefs: `
      type Query {
        add(x: Int, y: Int): Int
      }
    `,
      resolvers: {
        Query: {
          add: async (_, { x, y }) => x + y
        }
      }
    })
  )

  query = '{ subtract(x: 4, y: 2) }'

  await t.assert.rejects(
    app.graphql(query),
    (err) => {
      t.assert.strictEqual(err.name, 'FastifyError')
      t.assert.strictEqual(err.code, 'MER_ERR_GQL_VALIDATION')
      t.assert.strictEqual(err.statusCode, 400)
      t.assert.strictEqual(err.message, 'Graphql validation error')
      t.assert.ok(Array.isArray(err.errors))
      t.assert.strictEqual(err.errors.length, 1)
      t.assert.match(
        err.errors[0].message,
        /Cannot query field "subtract" on type "Query"./
      )
      return true
    }
  )
})

test('replaceSchema with makeSchemaExecutable (schema should be provided)', async (t) => {
  const app = Fastify()

  app.register(GQL, {
    schema: makeExecutableSchema({
      typeDefs: `
      type Query {
        add(x: Int, y: Int): Int
      }
    `,
      resolvers: {
        Query: {
          add: async (_, { x, y }) => x + y
        }
      }
    })
  })

  app.register(async function (app) {
    app.graphql.replaceSchema()
  })

  await t.assert.rejects(
    app.ready(),
    (err) => {
      t.assert.strictEqual(err.message, 'Invalid options: Must provide valid Document AST')
      t.assert.strictEqual(err.name, 'FastifyError')
      return true
    }
  )
})

test('extendSchema and defineResolvers for query', async (t) => {
  const app = Fastify()
  const schema1 = `
    type Query {
      add(x: Int, y: Int): Int
    }
  `
  const schema2 = `
    extend type Query {
      subtract(x: Int, y: Int): Int
    }
  `

  const resolvers = {
    add: async ({ x, y }) => x + y
  }

  app.register(GQL, { schema: schema1 })

  app.register(async function (app) {
    app.graphql.extendSchema(schema2)
    app.graphql.defineResolvers(resolvers)
  })

  // needed so that graphql is defined
  await app.ready()

  const query = '{ add(x: 2, y: 2) }'
  const res = await app.graphql(query)

  t.assert.deepEqual(res, {
    data: {
      add: 4
    }
  })
})

test('extendSchema changes reflected in schema access', async (t) => {
  const app = Fastify()
  const schema1 = `
    type Query {
      add(x: Int, y: Int): Int
    }
  `
  const schema2 = `
    extend type Query {
      subtract(x: Int, y: Int): Int
    }
  `

  const resolvers = {
    add: async ({ x, y }) => x + y
  }

  app.register(GQL, { schema: schema1 })

  let beforeSchema
  app.register(async function (app) {
    beforeSchema = app.graphql.schema

    app.graphql.extendSchema(schema2)
    app.graphql.defineResolvers(resolvers)
  })

  // needed so that graphql is defined
  await app.ready()

  t.assert.notEqual(beforeSchema, app.graphql.schema)
})

test('extendSchema and defineResolvers with mutation definition', async (t) => {
  const app = Fastify()
  const schema = `
    extend type Query {
      add(x: Int, y: Int): Int
    }
    extend type Mutation {
      sub(x: Int, y: Int): Int
    }
  `

  const resolvers = {
    add: async ({ x, y }) => x + y,
    sub: async ({ x, y }) => x - y
  }

  app.register(GQL, { defineMutation: true })

  app.register(async function (app) {
    app.graphql.extendSchema(schema)
    app.graphql.defineResolvers(resolvers)
  })

  // needed so that graphql is defined
  await app.ready()

  const mutation = 'mutation { sub(x: 2, y: 2) }'
  const res = await app.graphql(mutation)

  t.assert.deepEqual(res, {
    data: {
      sub: 0
    }
  })
})

test('extendSchema and defineResolvers throws without mutation definition', async (t) => {
  const app = Fastify()

  const schema1 = `
    type Query {
      multiply(x: Int, y: Int): Int
    }
  `

  const schema2 = `
    extend type Query {
      add(x: Int, y: Int): Int
    }

    type Mutation {
      sub(x: Int, y: Int): Int
    }
  `

  const resolvers = {
    add: async ({ x, y }) => x + y,
    sub: async ({ x, y }) => x - y
  }

  app.register(GQL, { schema: schema1 })

  app.register(async function (app) {
    app.graphql.extendSchema(schema2)
    app.graphql.defineResolvers(resolvers)
  })

  // needed so that graphql is defined
  await app.ready()

  const mutation = 'mutation { sub(x: 2, y: 2) }'

  try {
    await app.graphql(mutation)
  } catch (e) {
    t.assert.equal(e.errors[0] instanceof GraphQLError, true)
  }
})

test('keeps the schema extendable after defining subscription resolvers', async (t) => {
  const app = Fastify()
  t.after(() => app.close())

  const schema = `
    type Query {
      add(x: Int, y: Int): Int
    }

    type Subscription {
      onAdd: Int
    }
  `

  const resolvers = {
    Subscription: {
      onAdd: {
        subscribe: async (_, __, { pubsub }) => pubsub.subscribe('ADD')
      }
    }
  }

  app.register(GQL, {
    schema,
    resolvers,
    subscription: true
  })

  // needed so that graphql is defined
  await app.ready()

  // subscription fields must keep the `GraphQLField` prototype (see `defineResolvers`)
  t.assert.doesNotThrow(() => app.graphql.extendSchema(`
    extend type Query {
      subtract(x: Int, y: Int): Int
    }
  `))
})

test('basic GQL no cache', async (t) => {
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
    cache: false
  })

  // needed so that graphql is defined
  await app.ready()

  const query = '{ add(x: 2, y: 2) }'
  const res = await app.graphql(query)

  t.assert.deepEqual(res, {
    data: {
      add: 4
    }
  })
})

test('complex types', async (t) => {
  const app = Fastify()
  const schema = `
    type Person {
      name: String
      friends: [Person]
    }

    type Query {
      people: [Person]
    }
  `

  const resolvers = {
    Person: {
      friends: (root) => {
        if (root.name === 'matteo') {
          return [Promise.resolve({ name: 'marco' })]
        }
        if (root.name === 'marco') {
          return [Promise.resolve({ name: 'matteo' })]
        }
        return []
      }
    },
    Query: {
      people: (root) => {
        return [Promise.resolve({
          name: 'matteo'
        }), Promise.resolve({
          name: 'marco'
        })]
      }
    }
  }

  app.register(GQL, {
    schema,
    resolvers
  })

  // needed so that graphql is defined
  await app.ready()

  const query = '{ people { name, friends { name } } }'
  const res = await app.graphql(query)

  t.assert.deepEqual(res, {
    data: {
      people: [{
        name: 'matteo',
        friends: [{
          name: 'marco'
        }]
      }, {
        name: 'marco',
        friends: [{
          name: 'matteo'
        }]
      }]
    }
  })
})

test('makeSchemaExecutable', async (t) => {
  const app = Fastify()
  const typeDefs = `
    type Query {
      add(x: Int, y: Int): Int
    }
  `

  const resolvers = {
    Query: {
      add: async (_, { x, y }) => x + y
    }
  }

  const schema = makeExecutableSchema({ typeDefs, resolvers })
  app.register(GQL, {
    schema
  })

  // needed so that graphql is defined
  await app.ready()
  const query = '{ add(x: 2, y: 2) }'
  const res = await app.graphql(query)
  t.assert.deepEqual(res, {
    data: {
      add: 4
    }
  })
})

test('scalar should be supported', async (t) => {
  t.plan(2)

  const app = Fastify()
  const schema = `
    scalar Date

    type Query {
      add(x: Int, y: Int): Date
    }
  `

  const resolvers = {
    add: async ({ x, y }) => x + y,
    Date: new GraphQLScalarType({
      name: 'Date',
      description: 'Date custom scalar type',
      parseValue (value) {
        return value
      },
      serialize (value) {
        t.assert.equal(value, 4)
        return value
      },
      parseLiteral (ast) {
        // not called on this test
        return null
      }
    })
  }

  app.register(GQL, {
    schema,
    resolvers
  })

  // needed so that graphql is defined
  await app.ready()

  const query = '{ add(x: 2, y: 2) }'
  const res = await app.graphql(query)

  t.assert.deepEqual(res, {
    data: {
      add: 4
    }
  })
})

test('supports legacy scalar methods with GraphQL 17', async (t) => {
  const app = Fastify()
  const schema = `
    scalar Tagged

    type Query {
      echo(value: Tagged): Tagged
    }
  `

  const resolvers = {
    Query: {
      echo: async (_, { value }) => value
    },
    Tagged: {
      serialize: (value) => `serialize(${value})`,
      parseValue: (value) => `parseValue(${value})`
    }
  }

  app.register(GQL, {
    schema,
    resolvers
  })

  // needed so that graphql is defined
  await app.ready()

  t.assert.deepEqual(await app.graphql('query ($value: Tagged) { echo(value: $value) }', {}, { value: 'a' }), {
    data: {
      echo: 'serialize(parseValue(a))'
    }
  })
})

test('supports GraphQL 17 scalar methods with JIT', async (t) => {
  const app = Fastify()
  const schema = `
    scalar Tagged

    type Query {
      echo(value: Tagged): Tagged
    }
  `

  const resolvers = {
    Query: {
      echo: async (_, { value }) => value
    },
    Tagged: {
      coerceOutputValue: (value) => `coerceOutputValue(${value})`,
      coerceInputValue: (value) => `coerceInputValue(${value})`,
      coerceInputLiteral: (node) => `coerceInputLiteral(${node.value})`
    }
  }

  app.register(GQL, {
    schema,
    resolvers,
    jit: 1
  })

  // needed so that graphql is defined
  await app.ready()

  // GraphQL 16 does not know the GraphQL 17 coercion methods
  const cases = [
    {
      query: 'query ($value: Tagged) { echo(value: $value) }',
      variables: { value: 'a' },
      echo: versionInfo.major >= 17 ? 'coerceOutputValue(coerceInputValue(a))' : 'a'
    },
    {
      query: '{ echo(value: "a") }',
      echo: versionInfo.major >= 17 ? 'coerceOutputValue(coerceInputLiteral(a))' : 'a'
    }
  ]

  for (const { query, variables, echo } of cases) {
    // the second request compiles the query with graphql-jit
    for (let i = 0; i < 3; i++) {
      t.assert.deepEqual(await app.graphql(query, {}, variables), {
        data: {
          echo
        }
      })
    }
  }
})

test('enum should be supported', async (t) => {
  const app = Fastify()
  const schema = `
    enum MyEnum {
      YES
      NO
    }

    type Query {
      add(x: Int, y: Int): MyEnum
    }
  `

  const resolvers = {
    add: async ({ x, y }) => x + y,
    MyEnum: new GraphQLEnumType({
      name: 'MyEnum',
      description: 'MyEnum custom scalar type',
      values: {
        YES: { value: 4 },
        NO: { value: 2 }
      }
    })
  }

  app.register(GQL, {
    schema,
    resolvers
  })

  // needed so that graphql is defined
  await app.ready()

  const query = '{ add(x: 2, y: 2) }'
  const res = await app.graphql(query)

  t.assert.deepEqual(res, {
    data: {
      add: 'YES'
    }
  })
})

test('interfaces should be supported with isTypeOf', async (t) => {
  const app = Fastify()
  const schema = `
    interface Geometry {
      type: String!
    }

    type Polygon implements Geometry {
      type: String!
      coordinates: String
    }

    type MultiPolygon implements Geometry {
      type: String!
      coordinates: Int
    }

    type Query {
      getGeometryPolygon: Geometry
      getGeometryMultiPolygon: Geometry
    }
  `

  const resolvers = {
    Query: {
      getGeometryPolygon: async () => {
        return {
          type: 'Polygon',
          coordinates: 'test'
        }
      },
      getGeometryMultiPolygon: async () => {
        return {
          type: 'MultiPolygon',
          coordinates: 1
        }
      }
    },
    Polygon: {
      isTypeOf (geometry) {
        return geometry.type === 'Polygon'
      }
    },
    MultiPolygon: {
      isTypeOf (geometry) {
        return geometry.type === 'MultiPolygon'
      }
    }
  }

  app.register(GQL, {
    schema,
    resolvers
  })

  // needed so that graphql is defined
  await app.ready()

  const queryPoly = `{
    getGeometryPolygon {
      type
      ... on Polygon {
        coordinates
      }
    }
  }`
  const resPoly = await app.graphql(queryPoly)

  t.assert.deepEqual(resPoly, {
    data: {
      getGeometryPolygon: {
        type: 'Polygon',
        coordinates: 'test'
      }
    }
  })

  const queryMultiPoly = `{
    getGeometryMultiPolygon {
      type
      ... on MultiPolygon {
        coordinates
      }
    }
  }`
  const resMultiPoly = await app.graphql(queryMultiPoly)

  t.assert.deepEqual(resMultiPoly, {
    data: {
      getGeometryMultiPolygon: {
        type: 'MultiPolygon',
        coordinates: 1
      }
    }
  })
})

test('interfaces should be supported with resolveType', async (t) => {
  const app = Fastify()
  const schema = `
    interface Geometry {
      type: String!
    }

    type Polygon implements Geometry {
      type: String!
      coordinates: String
    }

    type MultiPolygon implements Geometry {
      type: String!
      coordinates: Int
    }

    type Query {
      getGeometryPolygon: Geometry
      getGeometryMultiPolygon: Geometry
    }
  `

  const resolvers = {
    Query: {
      getGeometryPolygon: async () => {
        return {
          type: 'Polygon',
          coordinates: 'test'
        }
      },
      getGeometryMultiPolygon: async () => {
        return {
          type: 'MultiPolygon',
          coordinates: 1
        }
      }
    },
    Geometry: {
      resolveType (geometry) {
        return geometry.type
      }
    }
  }

  app.register(GQL, {
    schema,
    resolvers
  })

  // needed so that graphql is defined
  await app.ready()

  const queryPoly = `{
    getGeometryPolygon {
      type
      ... on Polygon {
        coordinates
      }
    }
  }`
  const resPoly = await app.graphql(queryPoly)

  t.assert.deepEqual(resPoly, {
    data: {
      getGeometryPolygon: {
        type: 'Polygon',
        coordinates: 'test'
      }
    }
  })

  const queryMultiPoly = `{
    getGeometryMultiPolygon {
      type
      ... on MultiPolygon {
        coordinates
      }
    }
  }`
  const resMultiPoly = await app.graphql(queryMultiPoly)

  t.assert.deepEqual(resMultiPoly, {
    data: {
      getGeometryMultiPolygon: {
        type: 'MultiPolygon',
        coordinates: 1
      }
    }
  })
})

test('union should be supported with resolveType', async (t) => {
  const app = Fastify()
  const schema = `
    union Geometry = Polygon | MultiPolygon

    type Polygon {
      type: String!
      coordinates: String
    }

    type MultiPolygon {
      type: String!
      coordinates: Int
    }

    type Query {
      getGeometryPolygon: Geometry
      getGeometryMultiPolygon: Geometry
    }
  `

  const resolvers = {
    Query: {
      getGeometryPolygon: async () => {
        return {
          type: 'Polygon',
          coordinates: 'test'
        }
      },
      getGeometryMultiPolygon: async () => {
        return {
          type: 'MultiPolygon',
          coordinates: 1
        }
      }
    },
    Geometry: {
      resolveType (geometry) {
        return geometry.type
      }
    }
  }

  app.register(GQL, {
    schema,
    resolvers
  })

  // needed so that graphql is defined
  await app.ready()

  const queryPoly = `{
    getGeometryPolygon {
      ... on Polygon {
        type
        coordinates
      }
    }
  }`
  const resPoly = await app.graphql(queryPoly)

  t.assert.deepEqual(resPoly, {
    data: {
      getGeometryPolygon: {
        type: 'Polygon',
        coordinates: 'test'
      }
    }
  })

  const queryMultiPoly = `{
    getGeometryMultiPolygon {
      ... on MultiPolygon {
        type
        coordinates
      }
    }
  }`
  const resMultiPoly = await app.graphql(queryMultiPoly)

  t.assert.deepEqual(resMultiPoly, {
    data: {
      getGeometryMultiPolygon: {
        type: 'MultiPolygon',
        coordinates: 1
      }
    }
  })
})

test('extended Schema is not string', async t => {
  const app = Fastify()

  const schema1 = `
  type Query {
    add(x: Int, y: Int): Int
  }
  `

  const schema2 = 666

  app.register(GQL, { schema: schema1 })
  app.register(async function (app) {
    app.graphql.extendSchema(schema2)
  })

  await t.assert.rejects(app.ready(), { message: 'Invalid options: Must provide valid Document AST' })
})

test('extended Schema is undefined', async t => {
  const app = Fastify()
  const schema = `
  type Query {
    add(x: Int, y: Int): Int
  }
  `
  app.register(GQL, { schema })
  app.register(async function (app) {
    app.graphql.extendSchema()
  })

  await t.assert.rejects(app.ready(), { message: 'Invalid options: Must provide valid Document AST' })
})

test('extended Schema is an object', async t => {
  const app = Fastify()

  const schema = `
  type Query {
    add(x: Int, y: Int): Int
  }
  `

  const schemaObject = {
    kind: 'Document',
    definitions: [
      {
        kind: 'ObjectTypeExtension',
        name: { kind: 'Name', value: 'Query' },
        interfaces: [],
        directives: [],
        fields: [{
          kind: 'FieldDefinition',
          name: {
            kind: 'Name',
            value: 'title'
          },
          arguments: [],
          type: {
            kind: 'NamedType',
            name: {
              kind: 'Name',
              value: 'String'
            }
          },
          directives: []
        }],
        loc: { start: 5, end: 61 }
      }
    ]
  }

  app.register(GQL, { schema })
  app.register(async function (app) {
    app.graphql.extendSchema(schemaObject)
  })

  await app.ready()
})

test('array of schemas contains a non-string schema', async t => {
  const app = Fastify()

  app.register(GQL, {
    schema: [makeExecutableSchema({
      typeDefs: `
          type Query {
            add(x: Int, y: Int): Int
          }
        `,
      resolvers: {
        Query: {
          add: async (_, { x, y }) => x + y
        }
      }
    })]
  })

  await t.assert.rejects(app.ready(), {
    message: 'Invalid options: when providing an array to the "schema" option, only string schemas are allowed'
  })
})

test('Error in schema', async (t) => {
  const schema = `
    interface Event {
      Id: Int!
    }
    type CustomEvent implements Event {
      # Id needs to be specified here
      Name: String!
    }
    type Query {
      listEvent: [Event]
    }
  `

  const resolvers = {
    listEvent: async () => []
  }

  const app = Fastify()

  app.register(GQL, {
    schema,
    resolvers
  })
  await t.assert.rejects(app.ready(), {
    message: 'Interface field Event.Id expected but CustomEvent does not provide it.',
    name: 'GraphQLError'
  })
})

test('Multiple errors in schema', async (t) => {
  const schema = `
    interface Event {
      Id: Int!
    }
    type CustomEvent implements Event {
      # Id needs to be specified here
      Name: String!
    }
    type AnotherEvent implements Event {
      # Id needs to be specified here
      Name: String!
    }
    type Query {
      listEvent: [Event]
    }
  `

  const resolvers = {
    listEvent: async () => []
  }

  const app = Fastify()

  app.register(GQL, {
    schema,
    resolvers
  })
  await t.assert.rejects(
    async () => {
      await app.ready()
    },
    (err) => {
      t.assert.strictEqual(err.message, 'Invalid schema: check out the .errors property on the Error')
      t.assert.strictEqual(err.name, 'FastifyError')
      t.assert.ok(Array.isArray(err.errors))
      t.assert.strictEqual(err.errors.length, 2)
      t.assert.match(
        err.errors[0].message,
        /Interface field Event\.Id expected but CustomEvent does not provide it/
      )
      t.assert.match(
        err.errors[1].message,
        /Interface field Event\.Id expected but AnotherEvent does not provide it/
      )

      return true
    }
  )
})

test('defineResolvers should throw if field is not defined in schema', async (t) => {
  const app = Fastify()
  const schema = `
    type Query {
      add(x: Int, y: Int): Int
    }
  `

  const resolvers = {
    Query: {
      add: async ({ x, y }) => x + y,
      sub: async ({ x, y }) => x - y
    }
  }

  app.register(GQL, { schema })

  app.register(async function (app) {
    t.assert.throws(
      () => {
        app.graphql.defineResolvers(resolvers)
      },
      (err) => {
        t.assert.strictEqual(err.name, 'FastifyError')
        t.assert.strictEqual(err.message, 'Invalid options: Cannot find field sub of type Query')
        return true
      }
    )
  })

  // needed so that graphql is defined
  await app.ready()
})

test('support ast input', async (t) => {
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

  // needed so that graphql is defined
  await app.ready()

  const query = `{
    "kind": "Document",
    "definitions": [
      {
        "kind": "OperationDefinition",
        "operation": "query",
        "variableDefinitions": [],
        "directives": [],
        "selectionSet": {
          "kind": "SelectionSet",
          "selections": [
            {
              "kind": "Field",
              "name": {
                "kind": "Name",
                "value": "add"
              },
              "arguments": [
                {
                  "kind": "Argument",
                  "name": {
                    "kind": "Name",
                    "value": "x"
                  },
                  "value": {
                    "kind": "IntValue",
                    "value": "2"
                  }
                },
                {
                  "kind": "Argument",
                  "name": {
                    "kind": "Name",
                    "value": "y"
                  },
                  "value": {
                    "kind": "IntValue",
                    "value": "2"
                  }
                }
              ],
              "directives": []
            }
          ]
        }
      }
    ]
  }`
  const res = await app.graphql(query)

  t.assert.deepEqual(res, {
    data: {
      add: 4
    }
  })
})

test('support ast input from graphql parse()', async (t) => {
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

  // needed so that graphql is defined
  await app.ready()

  // documents returned by parse() reference the lexer tokens in `loc`,
  // which are circular (doubly linked list)
  const res = await app.graphql(parse('{ add(x: 2, y: 2) }'))

  t.assert.deepEqual(res, {
    data: {
      add: 4
    }
  })
})

test('throws on invalid ast input', async (t) => {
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

  // needed so that graphql is defined
  await app.ready()

  // missing "kind": "Document",
  const query = `{
    "definitions": [
      {
        "kind": "OperationDefinition",
        "operation": "query",
        "variableDefinitions": [],
        "directives": [],
        "selectionSet": {
          "kind": "SelectionSet",
          "selections": [
            {
              "kind": "Field",
              "name": {
                "kind": "Name",
                "value": "add"
              },
              "arguments": [
                {
                  "kind": "Argument",
                  "name": {
                    "kind": "Name",
                    "value": "x"
                  },
                  "value": {
                    "kind": "IntValue",
                    "value": "2"
                  }
                },
                {
                  "kind": "Argument",
                  "name": {
                    "kind": "Name",
                    "value": "y"
                  },
                  "value": {
                    "kind": "IntValue",
                    "value": "2"
                  }
                }
              ],
              "directives": []
            }
          ]
        }
      }
    ]
  }`
  await t.assert.rejects(app.graphql(query), err => {
    t.assert.strictEqual(err.code, 'MER_ERR_GQL_VALIDATION')
    t.assert.strictEqual(err.statusCode, 400)
    t.assert.strictEqual(
      err.errors[0].message,
      'Invalid AST Node: { definitions: [[Object]] }.'
    )
    return true
  })
})

test('support ast input on external requests', async (t) => {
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

  // needed so that graphql is defined
  await app.ready()

  const query = `{
    "kind": "Document",
    "definitions": [
      {
        "kind": "OperationDefinition",
        "operation": "query",
        "variableDefinitions": [],
        "directives": [],
        "selectionSet": {
          "kind": "SelectionSet",
          "selections": [
            {
              "kind": "Field",
              "name": {
                "kind": "Name",
                "value": "add"
              },
              "arguments": [
                {
                  "kind": "Argument",
                  "name": {
                    "kind": "Name",
                    "value": "x"
                  },
                  "value": {
                    "kind": "IntValue",
                    "value": "2"
                  }
                },
                {
                  "kind": "Argument",
                  "name": {
                    "kind": "Name",
                    "value": "y"
                  },
                  "value": {
                    "kind": "IntValue",
                    "value": "2"
                  }
                }
              ],
              "directives": []
            }
          ]
        }
      }
    ]
  }`
  const res = await app.inject({
    method: 'POST',
    url: '/graphql',
    body: { query }
  })

  t.assert.deepEqual(JSON.parse(res.body), {
    data: {
      add: 4
    }
  })
})

test('defineResolvers should support __resolveReference', async (t) => {
  const app = Fastify()
  const schema = `
    type Query {
      me: User
    }
    type User {
      id: String
    }
  `
  const resolvers = {
    User: {
      __resolveReference: async () => ({ id: 1 })
    }
  }

  app.register(GQL, { schema })

  app.register(async function (app) {
    app.graphql.defineResolvers(resolvers)
    t.assert.ok('No errors occurred')
  })

  // needed so that graphql is defined
  await app.ready()
})

test('graphql-tag', async (t) => {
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

  // needed so that graphql is defined
  await app.ready()

  const query = gql`{ add(x: 2, y: 2) }`
  const res = await app.graphql(query)

  t.assert.deepEqual(res, {
    data: {
      add: 4
    }
  })
})

test('cloneDocument copies pre-parsed documents while preserving locations', async (t) => {
  const app = Fastify()
  const schema = `
    type Query {
      add(x: Int, y: Int): Int
    }
  `

  const resolvers = {
    add: async ({ x, y }) => x + y
  }

  app.register(GQL, { schema, resolvers })

  // needed so that graphql is defined
  await app.ready()

  // unlike graphql-tag, parse keeps the tokens in the locations
  const document = parse('{ add(x: 2, y: 2) }')
  t.assert.deepEqual(await app.graphql(document), { data: { add: 4 } })

  // the cached copy is not affected by later changes to the document
  document.definitions[0].selectionSet.selections[0].name.value = 'unknown'
  t.assert.deepEqual(await app.graphql(document), { data: { add: 4 } })

  // the copy keeps the locations
  await t.assert.rejects(app.graphql(parse('{\n  add(x: 2, y: 2)\n  unknown\n}')), (err) => {
    t.assert.deepStrictEqual(err.errors[0].locations, [{ line: 3, column: 3 }])
    return true
  })
})
