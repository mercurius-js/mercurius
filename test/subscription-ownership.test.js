'use strict'

const { test } = require('node:test')
const { setImmediate: immediate } = require('node:timers/promises')
const { makeExecutableSchema } = require('@graphql-tools/schema')
const WebSocket = require('ws')
const Connection = require('../lib/subscription-connection')
const { SubscriptionContext } = require('../lib/subscriber')

function deferred () {
  let release
  const promise = new Promise((resolve) => {
    release = resolve
  })
  return { promise, resolve: release }
}

// Real GraphQL subscription execution, with a controlled write boundary. Use
// handleMessage rather than calling the executor directly: starts run in the
// background, while a stop must finish before the next start is processed.
function fixture (t, { protocol = 'graphql-transport-ws', hooks, resolve, query, subscribe } = {}) {
  const frames = []
  const writes = []
  const listeners = new Set()
  const socket = {
    readyState: WebSocket.OPEN,
    protocol,
    on () {},
    close () {
      this.readyState = WebSocket.CLOSED
    },
    send (data, cb) {
      frames.push(JSON.parse(data))
      if (writes.length) writes.shift()(cb)
      else cb()
    }
  }
  const graphql = query || (() => ({ data: { n: 1 } }))
  graphql.schema = makeExecutableSchema({
    typeDefs: 'type Query { n: Int } type Subscription { n: Int }',
    resolvers: {
      Subscription: {
        n: {
          subscribe: subscribe || ((_, args, ctx) => ctx.pubsub.subscribe('numbers')),
          resolve: resolve || ((n) => n)
        }
      }
    }
  })
  const conn = new Connection(socket, {
    fastify: { graphql, log: { error () {} } },
    fullWsTransport: true,
    context: {
      preSubscriptionParsing: null,
      preSubscriptionExecution: null,
      onSubscriptionResolution: null,
      ...hooks
    },
    subscriber: {
      async subscribe (topic, queue) {
        listeners.add(queue)
        queue.close = [() => listeners.delete(queue)]
      }
    }
  })
  conn.isReady = true
  t.after(() => conn.close())
  const send = (m) => conn.handleMessage(JSON.stringify(m))
  const modern = protocol === 'graphql-transport-ws'
  return {
    conn,
    socket,
    frames,
    writes,
    listeners,
    start: (query = 'subscription { n }', id = 'one', extensions) =>
      send({ type: modern ? 'subscribe' : 'start', id, payload: { query }, extensions }),
    stop: () => send({ type: modern ? 'complete' : 'stop', id: 'one' }),
    publish: (n) => {
      for (const q of listeners) q.push(n)
    }
  }
}

for (const protocol of ['graphql-ws', 'graphql-transport-ws']) {
  for (const phase of ['resolve', 'resolution hook', 'throwing resolution hook']) {
    test(`${protocol}: ${phase} settling after stop cannot send to a reused ID`, async (t) => {
      const entered = deferred()
      const release = deferred()
      async function hold () {
        entered.resolve()
        await release.promise
      }
      const f = fixture(t, {
        protocol,
        resolve: async (n) => {
          if (n === 1 && phase === 'resolve') await hold()
          return n
        },
        hooks: {
          onSubscriptionResolution: [
            async (value) => {
              if (value.data.n === 1 && phase !== 'resolve') {
                await hold()
                if (phase === 'throwing resolution hook') throw Error('retired')
              }
            }
          ]
        }
      })
      await f.start()
      await immediate()
      f.publish(1)
      await entered.promise
      await f.stop()
      await f.start()
      await immediate()
      release.resolve()
      await immediate()
      f.publish(2)
      await immediate()
      t.assert.equal(f.socket.readyState, WebSocket.OPEN)
      const expected = protocol === 'graphql-ws' ? [{ id: 'one', type: 'complete', payload: null }] : []
      expected.push({ id: 'one', type: protocol === 'graphql-ws' ? 'data' : 'next', payload: { data: { n: 2 } } })
      t.assert.deepEqual(f.frames, expected)
      t.assert.equal(f.listeners.size, 1)
    })
  }
}

for (const phase of ['preSubscriptionParsing', 'preSubscriptionExecution']) {
  test(`stop during ${phase} cannot replace the new subscription's context`, async (t) => {
    const entered = deferred()
    const release = deferred()
    let calls = 0
    const f = fixture(t, {
      hooks: {
        [phase]: [
          async () => {
            if (++calls === 1) {
              entered.resolve()
              await release.promise
            }
          }
        ]
      }
    })
    await f.start()
    await entered.promise
    await f.stop()
    await f.start()
    await immediate()
    const replacement = f.conn.subscriptionContexts.get('one')
    release.resolve()
    await immediate()
    f.publish(2)
    await immediate()
    t.assert.equal(f.conn.subscriptionContexts.get('one'), replacement)
    t.assert.deepEqual(
      f.frames.map((m) => m.payload.data.n),
      [2]
    )
    await f.stop()
    t.assert.equal(f.listeners.size, 0)
  })
}

for (const cancel of [true, false]) {
  test(`subscribe rejection cleans up only the current ID (cancel=${cancel})`, async (t) => {
    const entered = deferred()
    const release = deferred()
    let calls = 0
    const f = fixture(t, {
      subscribe: async (_, args, ctx) => {
        const q = await ctx.pubsub.subscribe('numbers')
        if (++calls === 1) {
          entered.resolve()
          await release.promise
          throw Error('failed start')
        }
        return q
      }
    })
    await f.start()
    await entered.promise
    if (cancel) {
      await f.stop()
      await f.start()
      await immediate()
    }
    release.resolve()
    await immediate()
    t.assert.deepEqual(
      f.frames.map((m) => m.type),
      cancel ? [] : ['error']
    )
    t.assert.equal(f.listeners.size, cancel ? 1 : 0)
    if (!cancel) {
      await f.start()
      await immediate()
    }
    f.publish(2)
    await immediate()
    t.assert.equal(f.frames.at(-1).payload.data.n, 2)
  })
}

for (const phase of ['execute', 'write']) {
  test(`pending fullWsTransport query cannot complete a reused ID (${phase})`, async (t) => {
    const entered = deferred()
    const release = deferred()
    const f = fixture(t, {
      query: async () => {
        if (phase === 'execute') {
          entered.resolve()
          await release.promise
        }
        return { data: { n: 1 } }
      }
    })
    if (phase === 'write') {
      f.writes.push((cb) => {
        entered.resolve()
        release.promise.then(cb)
      })
    }
    await f.start('query { n }')
    await entered.promise
    await f.stop()
    await f.start()
    await immediate()
    release.resolve()
    await immediate()
    f.publish(2)
    await immediate()
    t.assert.deepEqual(
      f.frames.map((m) => [m.type, m.payload.data.n]),
      phase === 'write'
        ? [
            ['next', 1],
            ['next', 2]
          ]
        : [['next', 2]]
    )
  })
}

test('a rejected hook cannot send an error after its replacement has finished', async (t) => {
  const entered = deferred()
  const release = deferred()
  const f = fixture(t, {
    hooks: {
      preSubscriptionExecution: [
        async () => {
          entered.resolve()
          await release.promise
          throw Error('retired')
        }
      ]
    }
  })
  await f.start()
  await entered.promise
  await f.stop()
  await f.start('query { n }')
  await immediate()
  release.resolve()
  await immediate()
  t.assert.deepEqual(
    f.frames.map((m) => m.type),
    ['next', 'complete']
  )
})

test('legacy stop while complete is being written does not duplicate the terminal', async (t) => {
  const f = fixture(t, { protocol: 'graphql-ws', subscribe: async function * () {} })
  let stop
  f.writes.push((cb) => {
    stop = f.stop()
    cb()
  })
  await f.start()
  await immediate()
  await stop
  t.assert.deepEqual(
    f.frames.map((m) => m.type),
    ['complete']
  )
})

test('cancelling an operation during its connectionInit extension leaves its sibling alone', async (t) => {
  const gate = deferred()
  const ended = []
  const f = fixture(t, { hooks: { onSubscriptionEnd: [(context) => ended.push(context)] } })
  f.conn.onConnect = () => gate.promise
  await f.start(undefined, 'one', [{ type: 'connectionInit' }])
  await f.start(undefined, 'sibling')
  await immediate()
  await f.stop()
  await f.stop() // already retired; do not call the end hook with the sibling's context
  gate.resolve({ name: 'retired' })
  await immediate()
  f.publish(3)
  await immediate()
  t.assert.equal(ended.length, 2)
  t.assert.notEqual(ended[0], f.conn.resolverContext)
  t.assert.equal(ended[1], f.conn.context)
  t.assert.deepEqual(f.frames, [{ type: 'next', id: 'sibling', payload: { data: { n: 3 } } }])
  t.assert.equal(f.listeners.size, 1)
})

test('a failed terminal write closes the connection and releases its listeners', async (t) => {
  const f = fixture(t, { protocol: 'graphql-ws' })
  await f.start()
  await immediate()
  f.writes.push(cb => cb(Error('socket closed')))
  await f.stop()
  t.assert.equal(f.socket.readyState, WebSocket.CLOSED)
  t.assert.equal(f.listeners.size, 0)
})

test('closed contexts refuse new topics and remove even late, failed registrations', async (t) => {
  const gates = [deferred(), deferred()]
  const listeners = new Set()
  const sc = new SubscriptionContext({
    pubsub: {
      async subscribe (topic, queue) {
        await gates[topic].promise
        listeners.add(topic)
        queue.close ||= []
        queue.close.push(() => listeners.delete(topic))
        if (topic === 0) throw Error('register failed')
      }
    }
  })
  const result = sc.subscribe([0, 1])
  sc.close()
  await t.assert.rejects(sc.subscribe('late'), { code: 'MER_ERR_GQL_SUBSCRIPTION_CLOSED' })
  gates[0].resolve()
  await t.assert.rejects(result, /register failed/)
  gates[1].resolve()
  await immediate()
  t.assert.equal(listeners.size, 0)
})

test('frames handled after handleConnectionClose do not start subscriptions or leak listeners (#1318)', async (t) => {
  const f = fixture(t)
  f.conn.handleConnectionClose()
  await f.start(undefined, 'after-close')
  await immediate()
  t.assert.equal(f.conn.activeOperations.size, 0)
  t.assert.equal(f.listeners.size, 0)
})

test('subscribe behind a closing frame does not start or leak listeners (#1318)', async (t) => {
  const f = fixture(t)
  await f.conn.handleMessage(Buffer.from(JSON.stringify({ type: 'unknown_invalid_type' })), false)
  await f.start(undefined, 'behind-4400')
  await immediate()
  t.assert.equal(f.conn.activeOperations.size, 0)
  t.assert.equal(f.listeners.size, 0)
})
