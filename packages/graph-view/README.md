# @everdreamsoft/sandra-graph-view

Embeddable graph browser for [Sandra](https://github.com/everdreamsoft/sandra) datagraphs — drop a `<sandra-graph>` element into **any** web page (plain HTML, React, Vue, a docs site, a portal…) and explore the graph: search to seed, click to inspect refs/storage/links, double-click to expand neighborhoods.

Framework-agnostic (no React), styles isolated in Shadow DOM, dark & light themes.

## Setup

The component talks to a running [`@everdreamsoft/sandra-ui`](../ui) bridge. Enable CORS for the embedding origin:

```bash
npx @everdreamsoft/sandra-ui --driver mysql --db mysql://user:pass@host/db --env myapp \
  --cors https://my-site.example        # or --cors '*'
```

## Declarative (custom element)

```html
<script type="module">
  import '@everdreamsoft/sandra-graph-view'; // auto-registers <sandra-graph>
</script>

<sandra-graph
  endpoint="http://127.0.0.1:4820"
  seed-search="Ada"
  theme="dark"
  style="height: 480px"
></sandra-graph>
```

Attributes: `endpoint` · `token` · `theme` (`dark`|`light`) · `seed-concept-id` · `seed-search` · `depth` (1-3) · `searchable="false"` · `inspector="false"`.

Events: `sandra-select` — `detail: { conceptId, entityId, label }` fired on node click.

A prebuilt IIFE bundle is shipped for script-tag usage: `dist/graph-view.global.js` (global `SandraGraphView`).

## Programmatic

```ts
import { createGraphView } from '@everdreamsoft/sandra-graph-view';

const view = createGraphView(document.getElementById('graph')!, {
  endpoint: 'http://127.0.0.1:4820',
  token: 'optional-bearer',
  theme: 'light',
  seedConceptId: 42,
  onSelect: (node) => console.log(node),
  // or bring your own transport (proxy, auth, SSR…):
  // fetcher: (path) => myFetch(path),
});

await view.expand(1234); // load a concept's neighborhood
view.clear();
view.relayout();
view.destroy();
```

## Demo

`demo/index.html` embeds two instances (dark seeded by search + light canvas-only) from a non-Sandra page — run the bridge with `--cors '*'` then open the file via any static server.

MIT © EverdreamSoft
