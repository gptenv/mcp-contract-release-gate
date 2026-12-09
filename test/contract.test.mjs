import test from 'node:test';
import assert from 'node:assert/strict';
import { compareMcpContracts, previewMcpContractComparison } from '../contract.mjs';

const snap = schema => ({ protocolVersion: '2025-11-25', tools: [{ name: 'render', inputSchema: schema }], resources: [], prompts: [] });

test('required input additions are breaking and include a test plan', () => {
  const report = compareMcpContracts({ baseline: snap({ type: 'object', properties: { text: { type: 'string' } } }), candidate: snap({ type: 'object', properties: { text: { type: 'string' } }, required: ['text'] }) });
  assert.equal(report.status, 'breaking');
  assert.equal(report.findings[0].code, 'required_input_added');
  assert.equal(report.testPlan.length, 1);
});

test('disjoint input type replacement is breaking', () => {
  const report = compareMcpContracts({ baseline: snap({ type: 'object', properties: { value: { type: 'string' } } }), candidate: snap({ type: 'object', properties: { value: { type: 'number' } } }) });
  assert.equal(report.status, 'breaking');
  assert.ok(report.findings.some(item => item.code === 'input_type_incompatible'));
});

test('new optional tool is compatible', () => {
  const baseline = { tools: [], resources: [], prompts: [] };
  const candidate = { tools: [{ name: 'hello', inputSchema: { type: 'object' } }], resources: [], prompts: [] };
  assert.equal(compareMcpContracts({ baseline, candidate }).status, 'compatible');
});

test('free preview enforces ten tools', () => {
  const tools = Array.from({ length: 11 }, (_, i) => ({ name: `t${i}`, inputSchema: { type: 'object' } }));
  assert.throws(() => previewMcpContractComparison({ baseline: { tools }, candidate: { tools } }), /at most 10 tools/);
});
