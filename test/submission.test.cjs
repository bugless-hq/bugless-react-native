const assert = require('node:assert/strict');
const {afterEach, beforeEach, mock, test} = require('node:test');

const Platform = {OS: 'ios'};
mock.module('react-native', {exports: {Platform, StyleSheet: {create: styles => styles, hairlineWidth: 1}}});
mock.module('react-native-safe-area-context', {exports: {}});

const {createBuglessClient, ReportSubmissionError} = require('../dist');
const nativeFormData = globalThis.FormData;
const token = 'fixture-project-token';

class RecordingFormData {
  entries = [];
  append(name, value) {
    this.entries.push([name, value]);
  }
}

beforeEach(() => {
  Platform.OS = 'ios';
  globalThis.FormData = RecordingFormData;
});

afterEach(() => {
  globalThis.FormData = nativeFormData;
});

test('uses the project SDK token and multipart fields for iOS and Android', async context => {
  const response = {reportId: '9007199254740993', message: 'Synthetic success'};
  const fetch = context.mock.method(globalThis, 'fetch', async () => Response.json(response, {status: 201}));
  const client = createBuglessClient(` ${token} `);
  const screenshot = {uri: 'file:///tmp/feedback.png', name: 'feedback.png', type: 'image/png'};
  const attachment = {uri: 'file:///tmp/notes.json', name: 'notes.json', type: 'application/json'};

  for (const platform of ['ios', 'android']) {
    Platform.OS = platform;
    const file = platform === 'android' ? {...attachment, uri: 'content://fixture/notes'} : attachment;
    const receipt = await client.submitReport({
      description: '  Synthetic feedback   ',
      type: 'suggestion',
      email: '  feedback@example.test  ',
      appVersion: ' 1.2.3 ',
      userAttributes: {handle: 'synthetic-user'},
      screenshots: [{...screenshot, sizeBytes: 100}, {...screenshot, sizeBytes: 100}],
      attachments: [{...file, sizeBytes: 10}],
      organization_id: 'ignored-test-value',
      projectId: 'ignored-test-value',
    });

    assert.deepEqual(receipt, {reportId: '9007199254740993'});
    const [url, request] = fetch.mock.calls.at(-1).arguments;
    assert.equal(url, 'https://zerobugs-api-production.up.railway.app/api/reports');
    assert.equal(request.method, 'POST');
    assert.equal(request.credentials, 'omit');
    assert.match(request.headers['Idempotency-Key'], /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
    assert.deepEqual(request.headers, {
      'Idempotency-Key': request.headers['Idempotency-Key'],
      'X-ZeroBugs-Project-Key': token,
      Accept: 'application/json',
    });
    assert.deepEqual(request.body.entries, [
      ['description', 'Synthetic feedback'],
      ['platform', platform],
      ['report_type', 'suggestion'],
      ['user_email', 'feedback@example.test'],
      ['app_version', '1.2.3'],
      ['user_attributes', '{"handle":"synthetic-user"}'],
      ['screenshots', screenshot],
      ['screenshots', screenshot],
      ['attachments', file],
    ]);
  }
});

test('validates a real multipart body with automatic framing for anonymous feedback', async context => {
  globalThis.FormData = nativeFormData;
  context.mock.method(globalThis, 'fetch', async (url, options) => {
    const request = new Request(url, options);
    assert.match(request.headers.get('content-type'), /^multipart\/form-data; boundary=/);
    assert.equal(request.headers.get('x-zerobugs-project-key'), token);
    const form = await request.formData();
    assert.deepEqual([...form.entries()], [
      ['description', 'Synthetic feedback'],
      ['platform', 'ios'],
      ['report_type', 'bug'],
    ]);
    return Response.json({reportId: '42'}, {status: 201});
  });

  assert.deepEqual(
    await createBuglessClient(token).submitReport({description: 'Synthetic feedback', email: '  '}),
    {reportId: '42'},
  );
});

test('rejects invalid configuration and report fields before sending', async context => {
  const fetch = context.mock.method(globalThis, 'fetch');
  for (const invalid of ['', '  ', 'line\nbreak', 'contains spaces']) {
    assert.throws(() => createBuglessClient(invalid), {code: 'invalid_configuration'});
  }

  const client = createBuglessClient(token);
  for (const report of [
    null,
    {description: '   '},
    {description: 'a'.repeat(2501)},
    {description: 'Synthetic feedback', email: 'invalid email'},
    {description: 'Synthetic feedback', appVersion: 'v'.repeat(51)},
    {description: 'Synthetic feedback', type: 'custom'},
  ]) {
    await assert.rejects(client.submitReport(report), ReportSubmissionError);
  }

  Platform.OS = 'web';
  await assert.rejects(client.submitReport({description: 'Synthetic feedback'}), {code: 'unsupported_platform'});
  assert.equal(fetch.mock.callCount(), 0);
});

test('rejects excessive or incompatible file parts before sending', async context => {
  const fetch = context.mock.method(globalThis, 'fetch');
  const client = createBuglessClient(token);
  const description = 'Synthetic feedback';
  const image = {uri: 'file:///tmp/fixture.png', name: 'fixture.png', type: 'image/png', sizeBytes: 100};
  const attachment = {uri: 'file:///tmp/notes.txt', name: 'notes.txt', type: 'text/plain', sizeBytes: 100};
  const largeImage = {...image, sizeBytes: 7 * 1024 * 1024};

  for (const [files, code] of [
    [{screenshots: Array(11).fill(image)}, 'payload_too_large'],
    [{attachments: Array(11).fill(attachment)}, 'payload_too_large'],
    [{screenshots: [{...image, uri: 'https://example.test/fixture.png'}]}, 'invalid_request'],
    [{screenshots: [{...image, uri: 'content://fixture/image'}]}, 'invalid_request'],
    [{screenshots: [{...image, name: 'fixture\n.png'}]}, 'invalid_request'],
    [{attachments: [{...attachment, type: 'image/png'}]}, 'unsupported_file_type'],
    [{screenshots: [{...image, sizeBytes: undefined}]}, 'invalid_request'],
    [{screenshots: [{...image, sizeBytes: 10 * 1024 * 1024}]}, 'payload_too_large'],
    [{screenshots: [largeImage, largeImage, largeImage]}, 'payload_too_large'],
  ]) {
    await assert.rejects(client.submitReport({description, ...files}), {code});
  }
  assert.equal(fetch.mock.callCount(), 0);
});

test('maps known errors and HTTP fallbacks without exposing server messages', async context => {
  const cases = [
    [400, null, 'invalid_request'],
    [403, 'project_key_invalid', 'project_key_invalid'],
    [403, 'tenant_suspended', 'tenant_suspended'],
    [404, '__proto__', 'request_rejected'],
    [413, null, 'payload_too_large'],
    [415, 'unsupported_file_type', 'unsupported_file_type'],
    [429, 'unknown_code', 'rate_limited'],
    [429, 'report_quota_exceeded', 'report_quota_exceeded'],
    [429, 'storage_quota_exceeded', 'storage_quota_exceeded'],
    [503, null, 'internal_error'],
  ];
  context.mock.method(globalThis, 'fetch', async () => {
    const [status, code] = cases.shift();
    return code === null
      ? new Response('synthetic proxy details', {status})
      : Response.json({code, error: 'synthetic server details'}, {status});
  });

  const client = createBuglessClient(token);
  while (cases.length > 0) {
    const [status, , code] = cases[0];
    await assert.rejects(client.submitReport({description: 'Synthetic feedback'}), error => {
      assert.ok(error instanceof ReportSubmissionError);
      assert.equal(error.code, code);
      assert.equal(error.status, status);
      assert.doesNotMatch(error.message, /synthetic|unknown_code|__proto__/);
      return true;
    });
  }
});

test('reports indeterminate delivery for a malformed receipt or network failure', async context => {
  const fetch = context.mock.method(globalThis, 'fetch', async () =>
    Response.json({reportId: 42}, {status: 201}),
  );
  const client = createBuglessClient(token);
  const report = {description: 'Synthetic feedback'};

  await assert.rejects(client.submitReport(report), {code: 'invalid_response', status: 201});
  fetch.mock.mockImplementation(async () => { throw new Error('synthetic transport details'); });
  await assert.rejects(client.submitReport(report), error => {
    assert.equal(error.code, 'network_error');
    assert.doesNotMatch(error.message, /synthetic/);
    return true;
  });
  assert.equal(fetch.mock.callCount(), 2);
});

test('aborts a slow request and reports a timeout without issuing a retry', async context => {
  context.mock.timers.enable({apis: ['setTimeout']});
  const started = Promise.withResolvers();
  const fetch = context.mock.method(globalThis, 'fetch', async (_url, {signal}) =>
    new Promise((_resolve, reject) => {
      started.resolve();
      signal.addEventListener('abort', () => reject(new Error('aborted')), {once: true});
    }),
  );
  const pending = createBuglessClient(token).submitReport({description: 'Synthetic feedback'});
  await started.promise;
  context.mock.timers.tick(60_000);

  await assert.rejects(pending, {code: 'timeout'});
  assert.equal(fetch.mock.callCount(), 1);
});

test('rejects out-of-range receipts and invalid keys, and accepts the maximum string ID', async context => {
  const client = createBuglessClient(token);
  const report = {description: 'Example feedback'};
  let reportId = '9223372036854775808';
  const send = context.mock.method(globalThis, 'fetch', async () => Response.json({reportId}, {status: 201}));
  await assert.rejects(client.submitReport(report, 'invalid'), {code: 'invalid_request'});
  assert.equal(send.mock.callCount(), 0);
  const key = crypto.randomUUID();
  await assert.rejects(client.submitReport(report, key), {code: 'invalid_response'});
  reportId = '9223372036854775807';
  assert.deepEqual(await client.submitReport(report, key), {reportId});
  assert.deepEqual(send.mock.calls.map(call => call.arguments[1].headers['Idempotency-Key']), [key, key]);
});
