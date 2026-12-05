import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Form, Values, inbound, validateForm } from '../src/ui/protocol';

test('page navigation carries only a reviewed page and cannot submit administrative arguments', () => {
  assert.ok(inbound.safeParse({ type: 'ready' }).success);
  assert.ok(inbound.safeParse({ type: 'ready', page: 'Project' }).success);
  assert.ok(inbound.safeParse({ type: 'pageChanged', page: 'Project' }).success);
  assert.equal(inbound.safeParse({ type: 'pageChanged', page: 'Unknown' }).success, false);
  assert.equal(
    inbound.safeParse({ type: 'pageChanged', page: 'Project', root: '/arbitrary' }).success,
    false,
  );
  assert.equal(
    inbound.safeParse({ type: 'ready', page: 'Project', action: 'connect' }).success,
    false,
  );
});

const form: Form = {
  title: 'Connection',
  fields: [
    {
      key: 'provider',
      label: 'Provider',
      kind: 'choice',
      options: [
        { value: 'local', label: 'Localhost' },
        { value: 'named', label: 'Named tunnel' },
      ],
    },
    {
      key: 'domain',
      label: 'HTTPS hostname',
      kind: 'text',
      required: true,
      when: { key: 'provider', values: ['named'] },
    },
    {
      key: 'roots',
      label: 'Workspaces',
      kind: 'multi',
      required: true,
      options: [
        { value: 'one', label: 'One' },
        { value: 'two', label: 'Two' },
      ],
    },
    { key: 'port', label: 'Port', kind: 'number', min: 0, max: 65535 },
    { key: 'legacy', label: 'Legacy SSE', kind: 'checkbox' },
  ],
  initial: { provider: 'local', domain: '', roots: ['one'], port: 0, legacy: false },
  submit: 'Save',
};
test('sidebar validates conditional required fields and only authorized options', () => {
  assert.equal(validateForm(form, form.initial).provider, 'local');
  assert.throws(() => validateForm(form, { ...form.initial, provider: 'named' }), /HTTPS hostname/);
  assert.throws(
    () => validateForm(form, { ...form.initial, provider: 'named', domain: '  ' }),
    /HTTPS hostname/,
  );
  assert.equal(
    validateForm(form, { ...form.initial, provider: 'named', domain: 'https://example.com' })
      .domain,
    'https://example.com',
  );
  assert.throws(
    () => validateForm(form, { ...form.initial, roots: ['unlisted'] }),
    /Invalid Workspaces/,
  );
  assert.throws(
    () => validateForm(form, { ...form.initial, roots: ['one', 'one'] }),
    /Invalid Workspaces/,
  );
  assert.throws(
    () => validateForm(form, { ...form.initial, roots: [] }),
    /Choose or enter Workspaces/,
  );
});
test('sidebar rejects malformed fields and unsolicited actions', () => {
  for (const patch of [
    { port: -1 },
    { port: 65536 },
    { port: 1.5 },
    { legacy: 'true' },
    { provider: 'arbitrary' },
    { extra: 'not permitted' },
  ] as Values[])
    assert.throws(() => validateForm(form, { ...form.initial, ...patch }));
  assert.equal(inbound.safeParse({ type: 'action', action: 'connect' }).success, true);
  assert.equal(inbound.safeParse({ type: 'action', action: 'executeCommand' }).success, false);
  assert.equal(
    inbound.safeParse({ type: 'action', action: 'connect', args: ['arbitrary'] }).success,
    false,
  );
  assert.equal(
    inbound.safeParse({ type: 'submit', id: randomUUID(), values: form.initial }).success,
    true,
  );
  assert.equal(
    inbound.safeParse({ type: 'submit', id: 'bad', values: form.initial }).success,
    false,
  );
});
test('approval submissions have no editable authorization arguments', () => {
  const approval: Form = {
    title: 'Allow once?',
    detail: 'Exact operation details',
    fields: [],
    initial: {},
    submit: 'Allow once',
    danger: true,
  };
  assert.equal(Object.keys(validateForm(approval, {})).length, 0);
  assert.throws(
    () => validateForm(approval, { operation: 'different command' }),
    /Unknown form field/,
  );
});
test('hidden conditional fields skip validation and new actions are accepted', () => {
  const persistForm: Form = {
    title: 'Connect',
    fields: [
      {
        key: 'lifetime',
        label: 'Persistence',
        kind: 'choice',
        options: [
          { value: 'until-revoked', label: 'Until revoked' },
          { value: 'timed', label: 'Timed' },
        ],
      },
      {
        key: 'hours',
        label: 'Hours',
        kind: 'number',
        min: 1,
        max: 168,
        when: { key: 'lifetime', values: ['timed'] },
      },
    ],
    initial: { lifetime: 'until-revoked', hours: 8 },
    submit: 'Create',
  };
  const parsed = validateForm(persistForm, { lifetime: 'until-revoked', hours: '' });
  assert.equal(parsed.lifetime, 'until-revoked');
  assert.equal(parsed.hours, 8);
  assert.throws(() => validateForm(persistForm, { lifetime: 'timed', hours: '' }), /Invalid Hours/);
  assert.equal(inbound.safeParse({ type: 'action', action: 'revokeAll' }).success, true);
  assert.equal(inbound.safeParse({ type: 'action', action: 'copyEndpoint' }).success, true);
});

test('OAuth review requires an explicit comparison acknowledgement and rejects injected grants', () => {
  const form = {
    title: 'Authorize connection',
    kind: 'oauth-approval' as const,
    fields: [{ key: 'matches', label: 'Codes match', kind: 'checkbox' as const, required: true }],
    initial: { matches: false },
    submit: 'Authorize',
  };
  assert.throws(() => validateForm(form, { matches: false }), /Codes match/);
  assert.throws(() => validateForm(form, { matches: true, rules: 'allow' }), /Unknown form field/);
  assert.equal(validateForm(form, { matches: true }).matches, true);
});
test('credential copy protocol allows only known actions bound to a request ID', () => {
  const id = randomUUID();
  for (const key of ['endpoint', 'clientId', 'clientSecret'])
    assert.equal(inbound.safeParse({ type: 'copyForm', id, key }).success, true);
  for (const msg of [
    { type: 'copyForm', id: 'invalid', key: 'clientId' },
    { type: 'copyForm', id, key: 'arbitrary' },
    { type: 'copyForm', id, key: 'clientSecret', value: 'injected' },
    { type: 'copyForm', id, key: 'endpoint', path: 'injected' },
  ])
    assert.equal(inbound.safeParse(msg).success, false);
});
