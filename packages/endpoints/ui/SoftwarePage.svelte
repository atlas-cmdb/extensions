<svelte:options customElement={{ tag: 'endpoints-software-page' }} />

<script lang="ts">
	import type { AtlasContext } from '@atlas-cmdb/ui';
	import type { Found } from '@atlas-cmdb/discovery';
	import Inventory from '@atlas-cmdb/discovery/ui/Inventory.svelte';

	let { atlas, data }: { atlas?: AtlasContext; data?: Found } = $props();
</script>

<Inventory
	{atlas}
	{data}
	icon="laptop"
	product="product"
	products="products"
	owners={data?.owners === 1 ? 'endpoint' : 'endpoints'}
	empty="No software has been collected yet. Connect Intune in the extension's settings or let osquery report, then run “Update endpoints and software”."
/>
