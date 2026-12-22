# Discovery

Shared code of the discovery extensions, not an extension itself: `sync()` keeps the assets and relations of one
source in step with Atlas, `answerOf`/`agentJson` read APIs, `ui/Inventory.svelte` is the search page of software
and components, and `./fake` is an Atlas in memory for tests. It is bundled into the packages that use it.

A package that calls `sync()` declares the collections `seen` and `links`, both with the index `source`.
