import { describe, expect, it } from 'vitest';
import { readings, saveSystems, systemKey, systemPaths } from '../server/redfish.js';
import { fakeStore, systems } from './fake.js';

describe('Redfish discovery results', () => {
	it('saves discovered systems from a redfish.get result', async () => {
		const store = fakeStore();
		expect(await saveSystems(store.records('systems') as any, 'bmc-1', systems)).toEqual(['web-1 (R650)']);
		expect(store.rows('systems')[0]!.data).toMatchObject({
			endpoint: 'bmc-1',
			system_path: '/redfish/v1/Systems/1',
			chassis_path: '/redfish/v1/Chassis/1',
			serial: 'S1',
			asset_id: null
		});
		await expect(
			saveSystems(store.records('systems') as any, 'bmc-1', [{ path: '/redfish/v1/Systems', error: 'refused' }])
		).rejects.toThrow('refused');
	});

	it('keeps the add-on ids and existing asset links on re-discovery', async () => {
		const store = fakeStore();
		const records = store.records('systems') as any;
		await saveSystems(records, 'bmc-1', systems);
		const [record] = store.rows('systems');
		// the add-on's item id: md5 of endpoint and system path
		expect(record!.key).toBe(systemKey('bmc-1', '/redfish/v1/Systems/1'));
		expect(record!.key).toMatch(/^[0-9a-f]{32}$/);
		record!.data = { ...record!.data, asset_id: 'asset-1', asset_name: 'Web server 1' };
		await saveSystems(records, 'bmc-1', systems);
		expect(store.rows('systems')).toHaveLength(1);
		expect(store.rows('systems')[0]!.data).toMatchObject({ asset_id: 'asset-1', asset_name: 'Web server 1' });
	});
});

describe('Redfish readings', () => {
	const item = { id: 'i', data: { system_path: '/redfish/v1/Systems/1', chassis_path: '/redfish/v1/Chassis/1' } };

	it('reads power state, health, power draw and the hottest temperature', () => {
		const resources = new Map(
			[
				systems[1]!,
				{ path: '/redfish/v1/Chassis/1/Power', status: 200, body: { PowerControl: [{ PowerConsumedWatts: 312 }] } },
				{
					path: '/redfish/v1/Chassis/1/Thermal',
					status: 200,
					body: {
						Temperatures: [
							{ Name: 'Inlet', ReadingCelsius: 24 },
							{ Name: 'CPU1', ReadingCelsius: 91, UpperThresholdCritical: 90 },
							{ Name: 'Off', ReadingCelsius: null }
						]
					}
				}
			].map((resource) => [resource.path, resource])
		);
		expect(readings(item, resources)).toEqual([
			{ item_id: 'i', name: 'Power state', value: 'On', status: 'ok' },
			{ item_id: 'i', name: 'Health', value: 'OK', status: 'ok' },
			{ item_id: 'i', name: 'Power draw', value: 312, unit: 'W', status: 'ok' },
			{ item_id: 'i', name: 'Temperature (CPU1)', value: 91, unit: '°C', status: 'critical' }
		]);
		expect(systemPaths(item.data)).toEqual([
			'/redfish/v1/Systems/1',
			'/redfish/v1/Chassis/1/Power',
			'/redfish/v1/Chassis/1/Thermal'
		]);
	});

	it('reports a system without an answer as unreachable', () => {
		expect(readings({ id: 'i', data: { system_path: '/x', chassis_path: null } }, new Map())).toEqual([
			{ item_id: 'i', name: 'Status', value: 'unreachable', status: 'unknown' }
		]);
	});
});
