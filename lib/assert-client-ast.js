'use strict'

const { GraphQLError } = require('graphql')

// A document built by `parse()` is guaranteed to conform to the GraphQL
// grammar, so every literal carries a value of the right JS type. A document
// that a client sends as a JSON-encoded AST is not: graphql-js only checks a
// value node's `kind` when coercing input values, not the type of `value`, so
// e.g. a `StringValue` whose `value` is an object would reach the resolver
// even though the schema asks for `String!`. Walk the AST once and reject any
// literal whose `value` has the wrong JS type so it can never become a NoSQL
// query operator.
function assertClientAst (node) {
  if (Array.isArray(node)) {
    for (const n of node) {
      assertClientAst(n)
    }
    return node
  }
  if (node === null || typeof node !== 'object') {
    return node
  }
  switch (node.kind) {
    case 'Name':
    case 'StringValue':
    case 'IntValue':
    case 'FloatValue':
    case 'EnumValue':
      if (typeof node.value !== 'string') {
        throw new GraphQLError(`Invalid ${node.kind} value in the client-supplied AST`, { nodes: node })
      }
      break
    case 'BooleanValue':
      if (typeof node.value !== 'boolean') {
        throw new GraphQLError('Invalid BooleanValue value in the client-supplied AST', { nodes: node })
      }
      break
  }
  for (const key in node) {
    if (key !== 'loc') {
      assertClientAst(node[key])
    }
  }
  return node
}

module.exports = { assertClientAst }
