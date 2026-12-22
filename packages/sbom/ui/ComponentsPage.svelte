<svelte:options customElement={{ tag: 'sbom-components-page' }} />

<script lang="ts">
	import type { AtlasContext } from '@atlas-cmdb/ui';
	import type { Found } from '@atlas-cmdb/discovery';
	import Inventory from '@atlas-cmdb/discovery/ui/Inventory.svelte';

	let { atlas, data }: { atlas?: AtlasContext; data?: Found } = $props();
</script>

<Inventory
	{atlas}
	{data}
	icon="box-seam"
	product="component"
	products="components"
	owners={data?.owners === 1 ? 'application' : 'applications'}
	empty="No SBOM has been imported yet. Open an application and add one on its Components tab, or let your build pipeline send it."
/>
