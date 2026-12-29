/* global fetch:false caches:false self:false */

// main.js registers this worker with ?local=1 when the server serves the
// front-end assets locally, and without it when they load from the CDN.
const localAssets = new URL(self.location.href).searchParams.get('local') === '1'

const assetUrls = localAssets
  ? [
      './graphiql.min.css',
      './react.production.min.js',
      './react-dom.production.min.js',
      './graphiql.min.js'
    ]
  : [
      'https://unpkg.com/graphiql@3.8.3/graphiql.min.css',
      'https://unpkg.com/react@18.3.1/umd/react.production.min.js',
      'https://unpkg.com/react-dom@18.3.1/umd/react-dom.production.min.js',
      'https://unpkg.com/graphiql@3.8.3/graphiql.min.js'
    ]

self.addEventListener('install', function (e) {
  e.waitUntil(
    caches.open('graphiql-v3.8.3').then(function (cache) {
      return cache.addAll(['./main.js', ...assetUrls])
    })
  )
})

self.addEventListener('fetch', function (event) {
  console.log('loading', event.request.url)

  event.respondWith(
    caches.match(event.request).then(function (response) {
      return response || fetch(event.request)
    }, console.log)
  )
})
