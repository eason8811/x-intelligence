# Embedded screen-relay viewer

The HTML template and browser bundle in this directory are copied from
`screen-relay@0.1.3` (`dist/viewer/index.html` and `dist/viewer/viewer.js`),
matching the default Vercel Sandbox image tag
`vercel-labs/screen-relay/sandbox-desktop:0.1.3`. The viewer bundle has small
URL-base changes so the page can be served by the Web app while its HTTP and
WebSocket requests target the exact Sandbox origin, and removes its fragment
using a same-origin history URL. The associated Apache-2.0 license is included
as `SCREEN-RELAY-LICENSE`.

When upgrading screen-relay, compare both upstream assets, reapply the
URL-base and history-URL changes, and verify the embedded viewer against the
Sandbox image before deploying.
