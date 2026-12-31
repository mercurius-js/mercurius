# Hooks

Hooks are registered with the `fastify.graphql.addHook` method and allow you to listen to specific events in the GraphQL request/response lifecycle. You have to register a hook before the event is triggered, otherwise the event is lost.

By using hooks you can interact directly with the GraphQL lifecycle of Mercurius. There are GraphQL Request and Subscription hooks:

- [GraphQL Request Hooks](#graphql-request-hooks)
  - [preParsing](#preparsing)
  - [preValidation](#prevalidation)
  - [preExecution](#preexecution)
  - [onResolution](#onresolution)
  - [Manage Errors from a request hook](#manage-errors-from-a-request-hook)
  - [Add errors to the GraphQL response from a hook](#add-errors-to-the-graphql-response-from-a-hook)
- [GraphQL Subscription Hooks](#graphql-subscription-hooks)
  - [preSubscriptionParsing](#presubscriptionparsing)
  - [preSubscriptionExecution](#presubscriptionexecution)
  - [onSubscriptionResolution](#onsubscriptionresolution)
  - [onSubscriptionEnd](#onsubscriptionend)
  - [onSubscriptionConnectionClose](#onsubscriptionconnectionclose)
  - [onSubscriptionConnectionError](#onsubscriptionconnectionerror)
  - [Manage Errors from a subscription hook](#manage-errors-from-a-subscription-hook)


**Notice:** these hooks are only supported with `async`/`await` or returning a `Promise`.

## GraphQL Request Hooks

It is pretty easy to understand where each hook is executed by looking at the [lifecycle page](/docs/lifecycle.md).<br>

There are five different hooks that you can use in a GraphQL Request *(in order of execution)*:

When registering hooks, you must wait for Mercurius to be registered in Fastify.

```js
await fastify.ready()
```

### preParsing

If you are using the `preParsing` hook, you can access the GraphQL query string before it is parsed. It receives the schema and context objects as other hooks.

For instance, you can register some tracing events:

```js
fastify.graphql.addHook('preParsing', async (schema, source, context) => {
  await registerTraceEvent()
})
```

### preValidation

By the time the `preValidation` hook triggers, the query string has been parsed into a GraphQL Document AST. The hook will not be triggered for cached queries, as they are not validated.

```js
fastify.graphql.addHook('preValidation', async (schema, document, context) => {
  await asyncMethod()
})
```

### preExecution

In the `preExecution` hook, you can modify the following items by returning them in the hook definition:
  - `document`
  - `schema`
  - `variables`
  - `errors`

Note that if you modify the `schema` or the `document` object, the [jit](./api/options.md#plugin-options) compilation will be disabled for the request.

```js
fastify.graphql.addHook('preExecution', async (schema, document, context, variables) => {
  const {
    modifiedSchema,
    modifiedDocument,
    modifiedVariables,
    errors
  } = await asyncMethod(document)

  return {
    schema: modifiedSchema, // ⚠️ changing the schema may break the query execution. Use it carefully.
    document: modifiedDocument,
    variables: modifiedVariables,
    errors
  }
})
```

### onResolution

The `onResolution` hooks run after the GraphQL query execution and you can access the result via the `execution` argument.

```js
fastify.graphql.addHook('onResolution', async (execution, context) => {
  await asyncMethod()
})
```

When the [`defer`](/docs/api/options.md#plugin-options) option is enabled and an operation uses `@defer`, the hooks run once for the initial result and once for each subsequent payload, before it is sent. Subsequent payloads have no top-level `data`: the deferred fragments are in `execution.incremental`. If a hook throws on a subsequent payload, that payload is not sent and the connection is closed, as the response has already started.

```js
fastify.graphql.addHook('onResolution', async (execution, context) => {
  if (execution.data) {
    await processData(execution.data)
  }
  for (const { data, path } of execution.incremental ?? []) {
    await processData(data, path)
  }
})
```

### Manage Errors from a request hook
If you get an error during the execution of your hook, you can just throw an error and Mercurius will automatically close the GraphQL request and send the appropriate errors to the user.`

```js
fastify.graphql.addHook('preParsing', async (schema, source, context) => {
  throw new Error('Some error')
})
```

### Add errors to the GraphQL response from a hook

The following hooks support adding errors to the GraphQL response. These are:

 - `preExecution`

```js
fastify.graphql.addHook('preExecution', async (schema, document, context) => {
  return {
    errors: [new Error('foo')]
  }
})
```

Note, the original query will still execute. Adding the above will result in the following response:

```json
{
  "data": {
    "foo": "bar"
  },
  "errors": [
    {
      "message": "foo"
    },
    {
      "message": "bar"
    }
  ]
}
```

## GraphQL Subscription Hooks

It is pretty easy to understand where each hook is executed by looking at the [lifecycle page](/docs/lifecycle.md).<br>

There are five different hooks that you can use in GraphQL Subscriptions *(in order of execution)*:

When registering hooks, you must make sure that subscriptions are enabled and you must wait for Mercurius to be registered in Fastify.

```js
await fastify.ready()
```

The headers the client sends in the `connection_init` payload are already merged into `context.request.headers` when these hooks run, so a hook can authenticate the subscription with them. They never override a header of the upgrade request.

These headers belong to the connection, not to a single operation. The payload of a `connectionInit` extension is passed only to `onConnect` and is not merged into the headers. To authenticate each operation, return the identity from `onConnect` and read it from `context`.

### preSubscriptionParsing

If you are using the `preSubscriptionParsing` hook, you can access the GraphQL subscription query string before it is parsed. It receives the schema and context objects as other hooks.

The `id` is the `message.id` sent by the client on the `start` message of the subscription.

For instance, you can register some tracing events:

```js
fastify.graphql.addHook('preSubscriptionParsing', async (schema, source, context, id) => {
  await registerTraceEvent()
})
```

### preSubscriptionExecution

The `id` is the `message.id` sent by the client on the `start` message of the subscription.

By the time the `preSubscriptionExecution` hook triggers, the subscription query string has been parsed into a GraphQL Document AST.

```js
fastify.graphql.addHook('preSubscriptionExecution', async (schema, document, context, id) => {
  await asyncMethod()
})
```

### onSubscriptionResolution

The `id` is the `message.id` sent by the client on the `start` message of the subscription.

```js
fastify.graphql.addHook('onSubscriptionResolution', async (execution, context, id) => {
  await asyncMethod()
})
```

### onSubscriptionEnd

This hook will be triggered when a subscription ends.
The `id` is the `message.id` sent by the client on the `stop` message.

```js
fastify.graphql.addHook('onSubscriptionEnd', async (context, id) => {
  await asyncMethod()
})
```

### onSubscriptionConnectionClose

This hook will be triggered when the subscription connection closes.

```js
fastify.graphql.addHook('onSubscriptionConnectionClose', async (context, code, reason) => {
  await asyncMethod()
})
```

### onSubscriptionConnectionError

This hook will be triggered when a subscription connection errors.

```js
fastify.graphql.addHook('onSubscriptionConnectionError', async (context, error) => {
  await asyncMethod()
})
```

### Manage Errors from a subscription hook

If you get an error during the execution of your subscription hook, you can just throw an error and Mercurius will send the appropriate errors to the user along the websocket.`

**Notice:** there are exceptions to this with the `onSubscriptionResolution` and `onSubscriptionEnd` hooks, which will close the subscription connection if an error occurs.

```js
fastify.graphql.addHook('preSubscriptionParsing', async (schema, source, context) => {
  throw new Error('Some error')
})
```

## GraphQL Application lifecycle Hooks

When registering hooks, you must wait for Mercurius to be registered in Fastify.

```js
await fastify.ready()
```

### onExtendSchema

This hook will be triggered when `extendSchema` is called. It receives the new schema and context object.

```js
app.graphql.addHook('onExtendSchema', async (schema, context) => {
  await asyncMethod()
})
```
