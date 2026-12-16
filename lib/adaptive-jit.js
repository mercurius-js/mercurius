'use strict'

const { performance } = require('node:perf_hooks')
const { jitCoercesVariablesAlike } = require('./jit-coercion')

// Compiled functions are kept per operation in `cached.jit`, a Map keyed by
// the operation's node in the cached document, so that a document holding
// several operations never runs one compiled for another. An operation kept
// as null is not compiled: graphql-jit would coerce its variables
// differently, so it always runs through `execute`.
function getCompiled (cached, operation) {
  return cached.jit === null ? undefined : cached.jit.get(operation)
}

function setCompiled (cached, operation, compiled) {
  if (cached.jit === null) {
    cached.jit = new Map()
  }
  cached.jit.set(operation, compiled)
}

function createAdaptiveJit ({ getSchema, compileQuery, compilerOptions, minCount, eluThreshold, maxCompilePerTick, maxQueueSize }) {
  const queue = []
  let compiling = false
  let generation = 0
  let elu = performance.eventLoopUtilization()
  let immediateHandle = null
  let timeoutHandle = null

  function clearQueuedState (entry) {
    entry.cached.jitQueue.delete(entry.operation)
  }

  function insertEntry (entry) {
    let index = queue.findIndex((current) => current.cached.count < entry.cached.count)
    if (index === -1) {
      index = queue.length
    }

    queue.splice(index, 0, entry)
  }

  function rescheduleEntry (entry) {
    const index = queue.indexOf(entry)
    if (index !== -1) {
      queue.splice(index, 1)
    }

    insertEntry(entry)
  }

  function getELU () {
    const next = performance.eventLoopUtilization(elu)
    elu = performance.eventLoopUtilization()
    return next.utilization
  }

  function clearScheduledCompilation () {
    if (immediateHandle !== null) {
      clearImmediate(immediateHandle)
      immediateHandle = null
    }

    if (timeoutHandle !== null) {
      clearTimeout(timeoutHandle)
      timeoutHandle = null
    }
  }

  function scheduleImmediate (token) {
    if (immediateHandle !== null) {
      return
    }

    immediateHandle = setImmediate(() => {
      immediateHandle = null
      compileTick(token)
    })

    immediateHandle.unref && immediateHandle.unref()
  }

  function scheduleTimeout (token) {
    if (timeoutHandle !== null) {
      return
    }

    timeoutHandle = setTimeout(() => {
      timeoutHandle = null
      compileTick(token)
    }, 50)

    timeoutHandle.unref && timeoutHandle.unref()
  }

  function compileTick (token) {
    if (token !== generation) {
      return
    }

    if (queue.length === 0) {
      compiling = false
      return
    }

    if (getELU() >= eluThreshold) {
      scheduleTimeout(token)
      return
    }

    let compiled = 0
    while (queue.length > 0 && compiled < maxCompilePerTick) {
      const entry = queue.shift()
      const { cached, document, operation } = entry

      clearQueuedState(entry)

      if (getCompiled(cached, operation) !== undefined) {
        continue
      }

      const schema = getSchema()
      let result = null
      if (jitCoercesVariablesAlike(schema, operation)) {
        try {
          result = compileQuery(schema, document, operation.name?.value, compilerOptions)
        } catch (err) {
          result = err
        }
      }
      setCompiled(cached, operation, result)

      compiled++
    }

    if (queue.length > 0) {
      scheduleImmediate(token)
      return
    }

    compiling = false
  }

  function scheduleCompilation () {
    if (compiling || queue.length === 0) {
      return
    }

    compiling = true
    const token = generation
    scheduleImmediate(token)
  }

  function enqueue (cached, document, operation) {
    if (!cached.jitQueue) {
      cached.jitQueue = new Map()
    }

    const queued = cached.jitQueue.get(operation)
    if (queued) {
      rescheduleEntry(queued)
      return
    }

    const entry = { cached, document, operation }
    cached.jitQueue.set(operation, entry)
    insertEntry(entry)

    if (queue.length > maxQueueSize) {
      clearQueuedState(queue.pop())
    }

    scheduleCompilation()
  }

  // Once a document is hot, each of its operations is queued on first use
  function maybeEnqueue (cached, document, operation) {
    if (!cached || operation === null || cached.count < minCount || getCompiled(cached, operation) !== undefined) {
      return
    }

    enqueue(cached, document, operation)
  }

  function clear () {
    generation++
    compiling = false
    elu = performance.eventLoopUtilization()
    clearScheduledCompilation()

    while (queue.length > 0) {
      clearQueuedState(queue.shift())
    }
  }

  return {
    maybeEnqueue,
    clear
  }
}

module.exports = createAdaptiveJit
