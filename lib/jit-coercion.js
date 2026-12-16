'use strict'

const {
  GraphQLEnumType,
  specifiedScalarTypes,
  typeFromAST,
  getNamedType,
  isInputObjectType,
  isEnumType
} = require('graphql')

// graphql-jit inlines the input coercion of built-in scalars and enums, so it
// ignores a replaced `parseValue` or `coerceInputValue`. The originals are
// captured on load, as replacing them through resolvers changes graphql's
// shared instances.
const builtInScalars = new Map()
for (const type of specifiedScalarTypes) {
  builtInScalars.set(type.name, {
    parseValue: type.parseValue,
    coerceInputValue: type.coerceInputValue
  })
}

const enumProto = GraphQLEnumType.prototype

function isCoercedAlike (type, seen) {
  if (seen.has(type)) {
    return true
  }
  seen.add(type)

  if (isInputObjectType(type)) {
    for (const field of Object.values(type.getFields())) {
      if (!isCoercedAlike(getNamedType(field.type), seen)) {
        return false
      }
    }
    return true
  }

  if (isEnumType(type)) {
    return type.parseValue === enumProto.parseValue &&
      type.coerceInputValue === enumProto.coerceInputValue
  }

  const builtIn = builtInScalars.get(type.name)
  return builtIn === undefined || (
    type.parseValue === builtIn.parseValue &&
    type.coerceInputValue === builtIn.coerceInputValue
  )
}

// Whether a query compiled by graphql-jit gives resolvers the same variable
// values as graphql-js, for the values that graphql-js accepts
function jitCoercesVariablesAlike (schema, operation) {
  const definitions = operation.variableDefinitions
  if (definitions === undefined || definitions.length === 0) {
    return true
  }

  // the document was validated, so every variable type exists
  const seen = new Set()
  for (const definition of definitions) {
    if (!isCoercedAlike(getNamedType(typeFromAST(schema, definition.type)), seen)) {
      return false
    }
  }
  return true
}

module.exports = { jitCoercesVariablesAlike }
