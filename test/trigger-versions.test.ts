import type { INode, INodeParameters } from 'n8n-workflow';
import { NodeHelpers } from 'n8n-workflow';
import { describe, expect, it } from 'vitest';

import { TerradiumApi } from '../credentials/TerradiumApi.credentials';
import { MANUAL_CREDENTIAL, TerradiumTrigger } from '../nodes/TerradiumTrigger/TerradiumTrigger.node';

const description = new TerradiumTrigger().description;

/** Resolves stored parameters the way n8n does when it loads a workflow, defaults included. */
function resolve(typeVersion: number, stored: INodeParameters): { node: INode; params: INodeParameters } {
	const node: INode = {
		id: 'n1',
		name: 'Terradium Trigger',
		type: '@terradium/n8n-nodes-terradium.terradiumTrigger',
		typeVersion,
		position: [0, 0],
		parameters: stored,
	};
	const params = NodeHelpers.getNodeParameters(description.properties, stored, true, false, node, description)!;
	return { node: { ...node, parameters: params }, params };
}

const credentialShown = (typeVersion: number, stored: INodeParameters) => {
	const { node, params } = resolve(typeVersion, stored);
	return NodeHelpers.displayParameter(params, description.credentials![0], node, description);
};

const fieldShown = (typeVersion: number, stored: INodeParameters, name: string) => {
	const { node, params } = resolve(typeVersion, stored);
	const prop = description.properties.find(
		(p) => p.name === name && NodeHelpers.displayParameter(params, p, node, description),
	);
	return prop !== undefined;
};

describe('Terradium Trigger versions', () => {
	it('defaults new nodes to 1.1 with the secret in the credential', () => {
		expect(description.defaultVersion).toBe(1.1);
		const { params } = resolve(1.1, {});
		expect(params.setupMode).toBe(MANUAL_CREDENTIAL);
		expect(credentialShown(1.1, {})).toBe(true);
		expect(fieldShown(1.1, {}, 'signingSecret')).toBe(false);
	});

	it('loads a version 1 workflow saved with default parameters as manual with its own field', () => {
		const { params } = resolve(1, { signingSecret: 'whsec_x' });
		expect(params.setupMode).toBe('manual');
		expect(params.signingSecret).toBe('whsec_x');
		expect(fieldShown(1, {}, 'signingSecret')).toBe(true);
		// No credential was asked of version 1 manual nodes, so none is required now.
		expect(credentialShown(1, {})).toBe(false);
	});

	it('still asks for the credential in automatic mode on both versions', () => {
		expect(credentialShown(1, { setupMode: 'automatic' })).toBe(true);
		expect(credentialShown(1.1, { setupMode: 'automatic' })).toBe(true);
	});

	it('adds an optional, masked Webhook Signing Secret to the credential', () => {
		const field = new TerradiumApi().properties.find((p) => p.name === 'webhookSigningSecret');
		expect(field?.typeOptions?.password).toBe(true);
		expect(field?.required).toBeFalsy();
		expect(field?.default).toBe('');
	});
});
