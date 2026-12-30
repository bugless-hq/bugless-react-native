const assert = require('node:assert/strict');
const {createServer} = require('node:http');
const {once} = require('node:events');
const {mock, test} = require('node:test');
const {createElement, useState} = require('react');
const {act, create} = require('react-test-renderer');

const alerts = [];
const appState = {currentState: 'active'};
const triggerPreferences = new Map();
const nativeSessions = new Map();
const eventCallbacks = new Set();
const nativeTriggers = {
  getPreference: async mode => ({supported: true, enabled: triggerPreferences.get(mode) ?? true}),
  setEnabled: async (mode, enabled) => { triggerPreferences.set(mode, enabled); },
  start: (mode, subscription) => nativeSessions.set(subscription, mode),
  stop: subscription => nativeSessions.delete(subscription),
};
class TriggerEmitter {
  addListener(name, callback) {
    assert.equal(name, 'BuglessTrigger');
    eventCallbacks.add(callback);
    return {remove: () => eventCallbacks.delete(callback)};
  }
}
function emitNative(mode) {
  for (const [subscription, registered] of [...nativeSessions]) {
    if (registered !== mode) continue;
    for (const callback of [...eventCallbacks]) callback({mode, subscription});
  }
}
const components = Object.fromEntries(
  ['ActivityIndicator', 'Image', 'KeyboardAvoidingView', 'Modal', 'Pressable', 'ScrollView', 'Switch', 'Text', 'TextInput', 'View']
    .map(name => [name, name]),
);
mock.module('react-native', {exports: {
  ...components,
  AccessibilityInfo: {
    isReduceMotionEnabled: async () => false,
    addEventListener: () => ({remove() {}}),
    sendAccessibilityEvent() {},
  },
  AppState: appState,
  NativeEventEmitter: TriggerEmitter,
  NativeModules: {BuglessTriggers: nativeTriggers},
  Alert: {alert: (...args) => alerts.push(args)},
  Keyboard: {dismiss() {}},
  LayoutAnimation: {configureNext() {}, Presets: {easeInEaseOut: {}}},
  Platform: {OS: 'ios', Version: '26.4'},
  PlatformColor: value => value,
  StyleSheet: {create: styles => styles, hairlineWidth: 1, absoluteFillObject: {}},
  useColorScheme: () => 'light',
  useWindowDimensions: () => ({width: 402, height: 874}),
}});
mock.module('react-native-safe-area-context', {exports: {
  SafeAreaProvider: 'SafeAreaProvider',
  useSafeAreaInsets: () => ({top: 62, right: 0, bottom: 34, left: 0}),
}});
const {createBuglessClient, FeedbackTrigger, BuglessReportSheet} = require('../dist');

test('switching projects dismisses the presentation and invalidates its stale Send action', async () => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const deliveries = [];
  const clientA = {submitReport: async report => { deliveries.push(['A', report]); return {reportId: '1'}; }};
  const clientB = {submitReport: async report => { deliveries.push(['B', report]); return {reportId: '2'}; }};
  let dismissals = 0;
  const common = {appName: 'Fixture', onDismiss: () => { dismissals++; }};
  const oldDraft = {description: 'Project A feedback', screenshots: [
    {uri: 'file:///synthetic-a.png', name: 'synthetic-a.png', type: 'image/png', sizeBytes: 128},
    {uri: 'https://example.test/remote.png', name: 'remote.png', type: 'image/png', sizeBytes: 128},
    {uri: 'file:///large.png', name: 'large.png', type: 'image/png', sizeBytes: 10 * 1024 * 1024},
  ]};
  let fixture;
  await act(async () => {
    fixture = create(createElement(BuglessReportSheet, {...common, client: clientA, visible: true, initialReport: oldDraft}));
  });
  await act(async () => fixture.root.findByProps({testID: 'report-type-bug'}).props.onPress());
  const previews = fixture.root.findAllByType('Image');
  assert.deepEqual(previews.map(preview => preview.props.source.uri), ['file:///synthetic-a.png']);
  const staleSend = fixture.root.findByProps({testID: 'report-send'}).props.onPress;

  await act(async () => {
    fixture.update(createElement(BuglessReportSheet, {...common, client: clientB, visible: true, initialReport: oldDraft}));
  });
  await act(async () => staleSend());
  assert.equal(dismissals, 1);
  assert.equal(fixture.root.findAllByProps({testID: 'report-send'}).length, 0);
  assert.deepEqual(deliveries, []);

  await act(async () => fixture.update(createElement(BuglessReportSheet, {...common, client: clientB, visible: false})));
  await act(async () => fixture.update(createElement(BuglessReportSheet, {
    ...common, client: clientB, visible: true, initialReport: {description: 'Project B feedback'},
  })));
  await act(async () => fixture.root.findByProps({testID: 'report-type-suggestion'}).props.onPress());
  await act(async () => fixture.root.findByProps({testID: 'report-send'}).props.onPress());
  assert.deepEqual(deliveries, [['B', {description: 'Project B feedback', email: '', type: 'suggestion'}]]);
  await act(async () => fixture.unmount());
  delete globalThis.IS_REACT_ACT_ENVIRONMENT;
});

test('retries a retained draft and screenshot after a loopback 403 and dismisses after 201', async context => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const originalFormData = globalThis.FormData;
  const originalFetch = globalThis.fetch;
  const image = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jVxkAAAAASUVORK5CYII=',
    'base64',
  );
  class FixtureFormData extends originalFormData {
    append(name, value) {
      if (typeof value === 'string') {
        return super.append(name, value);
      }
      assert.equal(value.uri, 'file:///synthetic.png');
      super.append(name, new Blob([image], {type: value.type}), value.name);
    }
  }
  globalThis.FormData = FixtureFormData;
  context.after(() => {
    globalThis.FormData = originalFormData;
    delete globalThis.IS_REACT_ACT_ENVIRONMENT;
  });

  const requests = [];
  const keys = [];
  const server = createServer(async (incoming, outgoing) => {
    try {
      const request = new Request('http://127.0.0.1/api/reports', {
        method: incoming.method, headers: incoming.headers, body: incoming, duplex: 'half',
      });
      const form = await request.formData();
      const screenshot = form.get('screenshots');
      keys.push(incoming.headers['idempotency-key']);
      requests.push({
        category: form.get('report_type'),
        description: form.get('description'),
        email: form.get('user_email'),
        keyMatches: incoming.headers['x-zerobugs-project-key'] === 'synthetic-loopback-token',
        filename: screenshot.name,
        mimeType: screenshot.type,
        screenshotBytes: Buffer.from(await screenshot.arrayBuffer()),
      });
      const failed = requests.length === 1;
      outgoing.writeHead(failed ? 403 : 201, {'Content-Type': 'application/json'});
      outgoing.end(JSON.stringify(failed ? {code: 'project_key_invalid'} : {reportId: '42'}));
    } catch {
      outgoing.writeHead(400).end();
    }
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  context.after(() => server.close());
  context.mock.method(globalThis, 'fetch', (_url, init) => {
    return originalFetch(`http://127.0.0.1:${server.address().port}/api/reports`, init);
  });

  let fixture;
  let receipt;
  let dismissed = false;
  const description = 'Synthetic issue';
  const email = 'feedback@example.test';
  await act(async () => {
    fixture = create(createElement(BuglessReportSheet, {
      appName: 'Fixture',
      client: createBuglessClient('synthetic-loopback-token'),
      initialReport: {
        screenshots: [{uri: 'file:///synthetic.png', name: 'synthetic.png', type: 'image/png', sizeBytes: image.length}],
      },
      locale: 'en',
      visible: true,
      onDismiss: () => { dismissed = true; },
      onSubmitted: result => { receipt = result; },
    }));
  });
  const propsFor = testID => fixture.root.findByProps({testID}).props;
  await act(async () => propsFor('report-type-question').onPress());
  await act(async () => {
    propsFor('report-description').onChangeText(description);
    propsFor('report-email').onChangeText(email);
  });
  await act(async () => propsFor('report-send').onPress());
  assert.equal(alerts.at(-1)[0], 'Couldn’t send the report');
  assert.equal(alerts.at(-1)[2][0].text, 'OK');
  assert.equal(propsFor('report-description').value, description);
  assert.equal(propsFor('report-email').value, email);
  assert.deepEqual(propsFor('report-screenshot-0').source, {uri: 'file:///synthetic.png'});

  await act(async () => propsFor('report-send').onPress());
  assert.deepEqual(receipt, {reportId: '42'});
  assert.match(keys[0], /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
  assert.equal(keys[0], keys[1]);
  assert.deepEqual(requests, Array(2).fill({
    category: 'question', description, email, keyMatches: true,
    filename: 'synthetic.png', mimeType: 'image/png', screenshotBytes: image,
  }));
  await act(async () => propsFor('report-understood').onPress());
  assert.equal(dismissed, true);
  await act(async () => fixture.unmount());
});

test('automatic modes isolate preferences and ignore disabled, stale, inactive, and duplicate events', async context => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  triggerPreferences.clear();
  const client = createBuglessClient('synthetic-trigger-fixture');
  let time = 10_000;
  let opens = 0;
  let show;
  let fixture;
  context.mock.method(Date, 'now', () => time);
  context.after(() => {
    delete globalThis.IS_REACT_ACT_ENVIRONMENT;
    appState.currentState = 'active';
  });

  function Host({mode}) {
    const [visible, setVisible] = useState(false);
    show = setVisible;
    return createElement(BuglessReportSheet, {
      appName: 'Fixture', client, locale: 'en', trigger: mode, visible,
      onDismiss: () => setVisible(false),
      onTriggerOpen: () => {
        opens++;
        setVisible(true);
      },
    });
  }

  const mode = value => createElement(Host, {mode: value});
  const toggle = () => fixture.root.findByProps({testID: 'report-trigger-enabled'}).props;
  await act(async () => { fixture = create(mode(FeedbackTrigger.Shake)); });
  assert.deepEqual([...nativeSessions.values()], ['shake']);
  const originalCallback = [...eventCallbacks][0];
  const originalSubscription = [...nativeSessions.keys()][0];

  appState.currentState = 'background';
  await act(async () => emitNative('shake'));
  assert.equal(opens, 0);
  appState.currentState = 'active';
  await act(async () => {
    emitNative('shake');
    emitNative('shake');
  });
  assert.equal(opens, 1);
  assert.equal(toggle().accessibilityLabel, 'Shake your phone to send feedback');
  assert.equal(toggle().accessibilityState.checked, true);

  await act(async () => toggle().onPress());
  await act(async () => show(false));
  time += 2_000;
  await act(async () => {
    emitNative('shake');
    originalCallback({mode: 'shake', subscription: originalSubscription});
  });
  assert.equal(opens, 1);
  assert.equal(triggerPreferences.get('shake'), false);

  await act(async () => fixture.update(mode(FeedbackTrigger.Screenshot)));
  await act(async () => emitNative('shake'));
  assert.equal(opens, 1);
  await act(async () => emitNative('screenshot'));
  assert.equal(opens, 2);
  assert.equal(toggle().accessibilityLabel, 'Take a screenshot to send feedback');
  assert.equal(toggle().accessibilityState.checked, true);
  await act(async () => toggle().onPress());
  await act(async () => show(false));
  await act(async () => fixture.unmount());
  assert.equal(nativeSessions.size, 0);

  await act(async () => { fixture = create(mode(FeedbackTrigger.Shake)); });
  await act(async () => show(true));
  assert.equal(toggle().accessibilityState.checked, false);
  await act(async () => toggle().onPress());
  await act(async () => show(false));
  time += 2_000;
  await act(async () => emitNative('shake'));
  assert.equal(opens, 3);

  await act(async () => show(false));
  await act(async () => fixture.update(mode(FeedbackTrigger.Manual)));
  time += 2_000;
  await act(async () => {
    emitNative('shake');
    emitNative('screenshot');
  });
  assert.equal(opens, 3);
  await act(async () => show(true));
  assert.equal(fixture.root.findAllByProps({testID: 'report-trigger-enabled'}).length, 0);
  assert.equal(fixture.root.findAllByProps({testID: 'report-type-bug'}).length, 1);
  assert.equal(triggerPreferences.get('screenshot'), false);
  await act(async () => fixture.unmount());
});

test('two automatic presenters share one presentation slot', async context => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  triggerPreferences.clear();
  context.after(() => delete globalThis.IS_REACT_ACT_ENVIRONMENT);
  const client = createBuglessClient('synthetic-shared-trigger');
  const opened = [];
  function Presenter({appName}) {
    const [visible, setVisible] = useState(false);
    return createElement(BuglessReportSheet, {
      appName, client, visible, trigger: FeedbackTrigger.Shake,
      onDismiss: () => setVisible(false),
      onTriggerOpen: () => {
        opened.push(appName);
        setVisible(true);
      },
    });
  }
  let fixture;
  await act(async () => {
    fixture = create(createElement('View', null,
      createElement(Presenter, {appName: 'First'}),
      createElement(Presenter, {appName: 'Second'}),
    ));
  });
  assert.equal(nativeSessions.size, 2);
  await act(async () => emitNative('shake'));
  assert.equal(opened.length, 1);
  assert.equal(fixture.root.findAllByType('Modal').length, 1);
  await act(async () => fixture.unmount());
  assert.equal(nativeSessions.size, 0);
});

test('edits start a new request, retries preserve context, and the native bridge can generate keys', async context => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const originalCrypto = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
  const generate = context.mock.fn(async () => require('node:crypto').randomUUID());
  nativeTriggers.newSubmissionKey = generate;
  Object.defineProperty(globalThis, 'crypto', {value: undefined, configurable: true});
  let fixture;
  context.after(async () => {
    Object.defineProperty(globalThis, 'crypto', originalCrypto);
    delete nativeTriggers.newSubmissionKey;
    await act(async () => fixture?.unmount());
    delete globalThis.IS_REACT_ACT_ENVIRONMENT;
  });
  const keys = [];
  const metadata = [];
  const client = {submitReport: async (report, key) => {
    keys.push(key);
    metadata.push(report.userAttributes.screen);
    throw new Error('No receipt');
  }};
  const userAttributes = {screen: 'original'};
  await act(async () => {
    fixture = create(createElement(BuglessReportSheet, {
      client, appName: 'Fixture', visible: true, locale: 'en', onDismiss() {},
      initialReport: {description: 'Unconfirmed', userAttributes},
    }));
  });
  const props = testID => fixture.root.findByProps({testID}).props;
  await act(async () => props('report-type-question').onPress());
  await act(async () => props('report-send').onPress());
  userAttributes.screen = 'changed';
  await act(async () => props('report-send').onPress());
  await act(async () => props('report-description').onChangeText('Edited'));
  await act(async () => props('report-send').onPress());
  assert.equal(generate.mock.callCount(), 2);
  assert.equal(keys[0], keys[1]);
  assert.notEqual(keys[1], keys[2]);
  assert.deepEqual(metadata, ['original', 'original', 'original']);
});
