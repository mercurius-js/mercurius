'use strict'

const { test } = require('node:test')
const {
  buildSchema,
  parse,
  getOperationAST,
  GraphQLSchema,
  GraphQLObjectType,
  GraphQLScalarType,
  GraphQLString
} = require('graphql')
const { jitCoercesVariablesAlike } = require('../lib/jit-coercion')

const operation = source => getOperationAST(parse(source))

test('jitCoercesVariablesAlike accepts untouched types and detects a replaced enum', t => {
  const schema = buildSchema(`
    scalar Date
    enum Role { ADMIN USER }
    input Tree { id: ID, role: Role, at: Date, children: [Tree!] }
    type Query { find(tree: Tree, n: Int): String }
  `)
  const tree = operation('query ($tree: Tree, $n: [Int!]!) { find(tree: $tree) }')

  t.assert.equal(jitCoercesVariablesAlike(schema, operation('{ find }')), true)
  t.assert.equal(jitCoercesVariablesAlike(schema, tree), true)

  schema.getType('Role').parseValue = value => value
  t.assert.equal(jitCoercesVariablesAlike(schema, tree), false)
  t.assert.equal(jitCoercesVariablesAlike(schema, operation('query ($n: Int) { find(n: $n) }')), true)
})

test('jitCoercesVariablesAlike detects a scalar standing in for a built-in one', t => {
  const ID = new GraphQLScalarType({ name: 'ID', parseValue: value => String(value) })
  const schema = new GraphQLSchema({
    query: new GraphQLObjectType({
      name: 'Query',
      fields: { find: { type: GraphQLString, args: { id: { type: ID } } } }
    })
  })

  t.assert.equal(jitCoercesVariablesAlike(schema, operation('query ($id: ID) { find(id: $id) }')), false)
})
