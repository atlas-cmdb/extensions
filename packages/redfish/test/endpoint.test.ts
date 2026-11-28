import { describe, expect, it } from 'vitest';
import {
	hasRedfishEndpoint,
	normalizeRedfishEndpoint,
	parseRedfishEndpoints,
	RedfishDeviceError
} from '../server/endpoint.js';

describe('Redfish endpoints', () => {
	it('normalizes hostnames, schemes, and ports', () => {
		expect(normalizeRedfishEndpoint(' HTTPS://BMC.Example.com:8443/ ')).toBe(
			'bmc.example.com:8443'
		);
		expect(normalizeRedfishEndpoint('10.0.0.5')).toBe('10.0.0.5');
	});

	it('rejects paths and embedded credentials', () => {
		expect(() => normalizeRedfishEndpoint('bmc.example.com/redfish/v1')).toThrow(
			RedfishDeviceError
		);
		expect(() => normalizeRedfishEndpoint('http://bmc.example.com')).toThrow('must use HTTPS');
		expect(() => normalizeRedfishEndpoint('admin:secret@bmc.example.com')).toThrow(
			'Do not include credentials'
		);
	});

	it('reads both current arrays and legacy comma-separated settings', () => {
		expect(parseRedfishEndpoints(['10.0.0.5', 'bmc.example.com:8443'])).toEqual([
			'10.0.0.5',
			'bmc.example.com:8443'
		]);
		expect(parseRedfishEndpoints('10.0.0.5, bmc.example.com:8443')).toEqual([
			'10.0.0.5',
			'bmc.example.com:8443'
		]);
	});

	it('detects equivalent configured endpoints', () => {
		expect(hasRedfishEndpoint(['HTTPS://BMC.EXAMPLE.COM/'], 'bmc.example.com')).toBe(true);
	});
});
