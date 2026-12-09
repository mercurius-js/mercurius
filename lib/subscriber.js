'use strict'

const { MER_ERR_GQL_SUBSCRIPTION_CLOSED } = require('./errors')
const SubscriptionQueue = require('./subscription-queue')

class PubSub {
  constructor (emitter) {
    this.emitter = emitter
  }

  subscribe (topic, queue) {
    return new Promise((resolve, reject) => {
      // A message can be delivered after the subscription has closed:
      // emitters with asynchronous delivery (e.g. mqemitter-redis) may have
      // a message in flight when close() runs, and deliver it after
      // SubscriptionContext.close() has ended the queue with push(null).
      // Pushing after EOF emits an unhandled 'error' on the Readable and
      // crashes the process. The subscriber is gone — drop the message.
      // (`readableEnded` alone cannot guard this: it only becomes true once
      // 'end' has been emitted, which may be after the late delivery.)
      let unsubscribed = false
      function listener (value, cb) {
        if (unsubscribed || queue.destroyed || queue.readableEnded) {
          return cb()
        }
        queue.push(value.payload)
        cb()
      }

      const close = () => {
        unsubscribed = true
        this.emitter.removeListener(topic, listener)
      }

      this.emitter.on(topic, listener, (err) => {
        if (err) {
          return reject(err)
        }

        resolve()
      })
      if (!queue.close) queue.close = []
      queue.close.push(close)
    })
  }

  publish (event, callback) {
    this.emitter.emit(event, callback)
  }
}

// One context - and queue for each subscription
class SubscriptionContext {
  constructor ({ pubsub, fastify, queueHighWaterMark }) {
    this.fastify = fastify
    this.pubsub = pubsub
    this.queue = new SubscriptionQueue(queueHighWaterMark)
    // Defence in depth: an unhandled 'error' event on the queue kills the
    // whole process. Log it and move on — the subscription is dead anyway.
    this.queue.on('error', (err) => {
      this.fastify?.log?.error({ err }, 'subscription queue error (suppressed)')
    })
    this.closed = false
  }

  // `topics` param can be:
  // - string: subscribe to a single topic
  // - array: subscribe to multiple topics
  subscribe (topics, ...customArgs) {
    if (this.closed) return Promise.reject(new MER_ERR_GQL_SUBSCRIPTION_CLOSED())
    const register = async (topic) => {
      try {
        await this.pubsub.subscribe(topic, this.queue, ...customArgs)
      } finally {
        // A custom pubsub can install its cleanup after close(), even when
        // several topics settle independently or one of them rejects.
        if (this.closed) this._unsubscribe()
      }
    }
    const registered = typeof topics === 'string' ? register(topics) : Promise.all(topics.map(register))
    return registered.then(() => this.queue)
  }

  publish (event) {
    return new Promise((resolve, reject) => {
      this.pubsub.publish(event, (err) => {
        if (err) {
          return reject(err)
        }
        resolve()
      })
    }).catch(err => {
      this.fastify.log.error(err)
    })
  }

  close () {
    if (this.closed) {
      return false
    }
    this.closed = true
    this._unsubscribe()
    this.queue.push(null)
    return true
  }

  _unsubscribe () {
    const cleanup = this.queue.close
    delete this.queue.close
    if (Array.isArray(cleanup)) {
      for (const close of cleanup) close()
    } else if (typeof cleanup === 'function') {
      cleanup()
    }
  }
}

function withFilter (subscribeFn, filterFn) {
  return async function * (root, args, context, info) {
    const subscription = (await subscribeFn(root, args, context, info))[Symbol.asyncIterator]()

    const newAsyncIterator = {
      next: async () => {
        while (true) {
          const { value, done } = await subscription.next()
          if (done) {
            return { done: true }
          }
          try {
            if (await filterFn(value, args, context, info)) {
              return { value, done: false }
            }
          } catch (err) {
            context.app.log.error(err)
          }
        }
      },
      return: async () => {
        /* c8 ignore next 10 */
        if (typeof subscription.return === 'function') {
          return await subscription.return()
        }
        return { done: true }
      },
      [Symbol.asyncIterator] () {
        return this
      }
    }

    yield * newAsyncIterator
  }
}

module.exports = {
  PubSub,
  SubscriptionContext,
  withFilter
}
