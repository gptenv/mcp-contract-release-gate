const CANONICAL_TOOL_LIMIT = 250;
const FREE_TOOL_LIMIT = 10;
const INPUT_LIMIT = 1_500_000;

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
  }
  return value;
}

export function stableJson(value) {
  return JSON.stringify(canonical(value));
}

function namesByName(value, key) {
  const list = Array.isArray(value) ? value : Array.isArray(value?.[key]) ? value[key] : [];
  const map = new Map();
  const duplicateNames = [];
  for (const item of list) {
    if (typeof item?.name !== 'string' || !item.name) continue;
    if (map.has(item.name)) duplicateNames.push(item.name);
    map.set(item.name, item);
  }
  return { map, duplicateNames };
}

function asSnapshot(value) {
  if (value?.result && typeof value.result === 'object') value = value.result;
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Each snapshot must be a JSON object.');
  const tools = namesByName(value.tools, 'tools');
  const resources = namesByName(value.resources, 'resources');
  const prompts = namesByName(value.prompts, 'prompts');
  return { raw: value, tools, resources, prompts };
}

function issue(list, code, severity, message, detail = {}) {
  list.push({ code, severity, message, ...detail });
}

function typeSet(schema) {
  if (!schema || typeof schema !== 'object') return null;
  const value = schema.type;
  if (typeof value === 'string') return new Set([value]);
  if (Array.isArray(value) && value.every(item => typeof item === 'string')) return new Set(value);
  return null;
}

function schemaInputCompatibility(oldSchema, newSchema, path, findings) {
  if (stableJson(oldSchema) === stableJson(newSchema)) return;
  if (!oldSchema || typeof oldSchema !== 'object' || !newSchema || typeof newSchema !== 'object') {
    issue(findings, 'input_schema_replaced', 'breaking', `Input schema changed at ${path}.`, { path });
    return;
  }
  const oldTypes = typeSet(oldSchema);
  const newTypes = typeSet(newSchema);
  if (oldTypes && newTypes) {
    const intersection = [...newTypes].filter(type => oldTypes.has(type));
    if (!intersection.length) issue(findings, 'input_type_incompatible', 'breaking', `Input type changed incompatibly at ${path}.`, { path });
    else if ([...newTypes].some(type => !oldTypes.has(type))) issue(findings, 'input_type_changed', 'review', `Input type changed at ${path}; validate old client values.`, { path });
    else if ([...oldTypes].some(type => !newTypes.has(type))) issue(findings, 'input_type_narrowed', 'breaking', `Input type narrowed at ${path}.`, { path });
  }
  if (Array.isArray(oldSchema.enum) && Array.isArray(newSchema.enum)) {
    const newValues = new Set(newSchema.enum.map(stableJson));
    if (oldSchema.enum.some(value => !newValues.has(stableJson(value)))) {
      issue(findings, 'input_enum_narrowed', 'breaking', `Input enum lost one or more old values at ${path}.`, { path });
    }
  } else if (!Array.isArray(oldSchema.enum) && Array.isArray(newSchema.enum)) {
    issue(findings, 'input_enum_added', 'breaking', `An input enum now restricts previously unrestricted values at ${path}.`, { path });
  }

  const oldRequired = new Set(Array.isArray(oldSchema.required) ? oldSchema.required : []);
  const newRequired = new Set(Array.isArray(newSchema.required) ? newSchema.required : []);
  for (const name of newRequired) {
    if (!oldRequired.has(name)) issue(findings, 'required_input_added', 'breaking', `Required input ${path}.properties.${name} was added.`, { path: `${path}.properties.${name}` });
  }
  const oldProperties = oldSchema.properties && typeof oldSchema.properties === 'object' ? oldSchema.properties : {};
  const newProperties = newSchema.properties && typeof newSchema.properties === 'object' ? newSchema.properties : {};
  for (const [name, oldProperty] of Object.entries(oldProperties)) {
    if (!(name in newProperties)) {
      if (newSchema.additionalProperties === false) {
        issue(findings, 'input_property_removed', 'breaking', `Input property ${path}.properties.${name} was removed.`, { path: `${path}.properties.${name}` });
      }
      continue;
    }
    schemaInputCompatibility(oldProperty, newProperties[name], `${path}.properties.${name}`, findings);
  }
  if (oldSchema.additionalProperties !== false && newSchema.additionalProperties === false) {
    issue(findings, 'additional_properties_disabled', 'breaking', `additionalProperties was disabled at ${path}.`, { path });
  }
  if (oldSchema.items && newSchema.items) schemaInputCompatibility(oldSchema.items, newSchema.items, `${path}.items`, findings);
  if (oldSchema.oneOf || newSchema.oneOf || oldSchema.anyOf || newSchema.anyOf || oldSchema.allOf || newSchema.allOf) {
    issue(findings, 'composed_schema_changed', 'review', `Composed input schema changed at ${path}; verify the JSON Schema 2020-12 semantics.`, { path });
  }
}

function compareNamedSection(oldSection, newSection, section, key, findings) {
  for (const name of oldSection.map.keys()) {
    if (!newSection.map.has(name)) issue(findings, `${section}_removed`, 'breaking', `Existing ${section} ${name} was removed.`, { name });
  }
  for (const name of newSection.map.keys()) {
    if (!oldSection.map.has(name)) issue(findings, `${section}_added`, 'compatible', `New ${section} ${name} was added.`, { name });
  }
  if (oldSection.duplicateNames.length) issue(findings, `duplicate_${section}`, 'breaking', `Baseline contains duplicate ${section} names.`, { names: oldSection.duplicateNames });
  if (newSection.duplicateNames.length) issue(findings, `duplicate_${section}`, 'breaking', `Candidate contains duplicate ${section} names.`, { names: newSection.duplicateNames });
  for (const [name, before] of oldSection.map) {
    const after = newSection.map.get(name);
    if (!after) continue;
    for (const field of ['title', 'description']) {
      if (stableJson(before[field]) !== stableJson(after[field])) {
        issue(findings, `${section}_${field}_changed`, 'review', `The ${section} ${name} ${field} changed; this can change agent selection or interpretation.`, { name, field, before: before[field] ?? null, after: after[field] ?? null });
      }
    }
    if (stableJson(before.annotations) !== stableJson(after.annotations)) {
      issue(findings, `${section}_annotations_changed`, 'review', `The ${section} ${name} annotations changed; review its behavior and safety hints.`, { name });
    }
    if (section === 'tool') {
      schemaInputCompatibility(before.inputSchema, after.inputSchema, `tools.${name}.inputSchema`, findings);
      if (stableJson(before.outputSchema ?? null) !== stableJson(after.outputSchema ?? null)) {
        issue(findings, 'output_schema_changed', 'review', `Output schema changed for ${name}; strict clients may reject the new result shape.`, { name });
      }
    } else if (stableJson(before) !== stableJson(after)) {
      issue(findings, `${section}_definition_changed`, 'review', `The ${section} ${name} definition changed.`, { name });
    }
  }
}

function validateBounded(snapshot) {
  const serialized = JSON.stringify(snapshot);
  if (serialized.length > INPUT_LIMIT) throw new Error(`Each snapshot must be at most ${INPUT_LIMIT} JSON characters.`);
  let nodes = 0;
  const visit = (value, depth = 0) => {
    nodes++;
    if (nodes > 60_000 || depth > 48) throw new Error('Snapshot exceeds the supported JSON depth or node count.');
    if (value && typeof value === 'object') for (const child of Object.values(value)) visit(child, depth + 1);
  };
  visit(snapshot);
}

export function compareMcpContracts({ baseline, candidate, includeSnapshots = false, maxTools = CANONICAL_TOOL_LIMIT } = {}) {
  const before = asSnapshot(baseline);
  const after = asSnapshot(candidate);
  validateBounded(before.raw);
  validateBounded(after.raw);
  const max = Math.min(CANONICAL_TOOL_LIMIT, Number.isInteger(maxTools) ? maxTools : CANONICAL_TOOL_LIMIT);
  if (before.tools.map.size > max || after.tools.map.size > max) throw new Error(`This comparison accepts at most ${max} tools per snapshot.`);
  const findings = [];
  compareNamedSection(before.tools, after.tools, 'tool', 'tools', findings);
  compareNamedSection(before.resources, after.resources, 'resource', 'resources', findings);
  compareNamedSection(before.prompts, after.prompts, 'prompt', 'prompts', findings);

  const oldVersion = before.raw.protocolVersion ?? before.raw.protocol_version ?? null;
  const newVersion = after.raw.protocolVersion ?? after.raw.protocol_version ?? null;
  if (oldVersion !== newVersion) issue(findings, 'protocol_version_changed', 'review', 'MCP protocol version changed; validate transport and envelope behavior.', { before: oldVersion, after: newVersion });
  if (stableJson(before.raw.capabilities ?? {}) !== stableJson(after.raw.capabilities ?? {})) {
    issue(findings, 'server_capabilities_changed', 'review', 'Server capabilities changed; verify list subscriptions and client feature use.');
  }
  if (stableJson(before.raw.serverInfo ?? before.raw.server_info ?? {}) !== stableJson(after.raw.serverInfo ?? after.raw.server_info ?? {})) {
    issue(findings, 'server_identity_changed', 'review', 'Server identity or version metadata changed.');
  }

  const counts = findings.reduce((result, item) => {
    result[item.severity] = (result[item.severity] ?? 0) + 1;
    return result;
  }, { breaking: 0, review: 0, compatible: 0 });
  const status = counts.breaking ? 'breaking' : counts.review ? 'review' : 'compatible';
  const recommendation = status === 'breaking' ? 'major' : status === 'review' ? 'review' : 'minor-or-patch';
  const testPlan = findings.map(item => ({
    finding: item.code,
    step: item.name ? `Check existing clients that call ${item.name}.` : item.message,
    expected: item.severity === 'breaking' ? 'Preserve the old contract or publish a major-version migration.' : 'Confirm expected behavior and record approval before release.',
  }));
  return {
    schema: 'mcp-contract-release-gate-v1',
    status,
    recommendation,
    summary: {
      baselineTools: before.tools.map.size,
      candidateTools: after.tools.map.size,
      baselineResources: before.resources.map.size,
      candidateResources: after.resources.map.size,
      baselinePrompts: before.prompts.map.size,
      candidatePrompts: after.prompts.map.size,
      ...counts,
    },
    findings,
    testPlan,
    limits: { maxToolsPerSnapshot: max, maxSnapshotCharacters: INPUT_LIMIT },
    ...(includeSnapshots ? { baseline: before.raw, candidate: after.raw } : {}),
  };
}

export function previewMcpContractComparison(input) {
  return compareMcpContracts({ ...input, maxTools: FREE_TOOL_LIMIT });
}

export const CONTRACT_LIMITS = {
  freeMaxTools: FREE_TOOL_LIMIT,
  paidMaxTools: CANONICAL_TOOL_LIMIT,
  maxSnapshotCharacters: INPUT_LIMIT,
  paidPrice: '$0.10 USDC on Base',
};
