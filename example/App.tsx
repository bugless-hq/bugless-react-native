import {createZeroBugsClient, FeedbackTrigger, ZeroBugsReportSheet} from '@zerobugs/react-native';
import type {FeedbackReport} from '@zerobugs/react-native';
import {useState} from 'react';
import {Platform, Pressable, StyleSheet, Text, useColorScheme, View} from 'react-native';

const mockHost = Platform.OS === 'android' ? '10.0.2.2' : '127.0.0.1';
const nativeFetch = globalThis.fetch;

// The standalone fixture sends feedback only to the loopback mock.
globalThis.fetch = (input, init) => {
  if (typeof input !== 'string' || !input.startsWith('https://') ||
      !input.endsWith('/api/reports') || init?.method !== 'POST') {
    return Promise.reject(new Error('Unexpected fixture request'));
  }
  return nativeFetch(`http://${mockHost}:43861/api/reports`, init);
};

const feedback = createZeroBugsClient('synthetic-fixture-token');

interface ExampleProps {
  appName?: string;
  initialTrigger?: FeedbackTrigger;
  screenshot?: NonNullable<FeedbackReport['screenshots']>[number];
}

const modes = [
  [FeedbackTrigger.Shake, 'Shake'],
  [FeedbackTrigger.Screenshot, 'Screenshot'],
  [FeedbackTrigger.Manual, 'Manual'],
] as const;

export default function App({
  appName = 'ZeroBugs Demo', initialTrigger = FeedbackTrigger.Manual, screenshot,
}: ExampleProps) {
  const [visible, setVisible] = useState(false);
  const [trigger, setTrigger] = useState(initialTrigger);
  const dark = useColorScheme() === 'dark';

  return (
    <View style={[styles.host, {backgroundColor: dark ? '#000000' : '#FFFFFF'}]}>
      <Text style={[styles.title, {color: dark ? '#FFFFFF' : '#000000'}]}>{appName}</Text>
      <Pressable accessibilityRole="button" onPress={() => setVisible(true)} style={styles.open} testID="open-feedback">
        <Text style={styles.openLabel}>Open feedback</Text>
      </Pressable>
      <View accessibilityRole="radiogroup" style={styles.triggerModes}>
        {modes.map(([mode, label]) => (
          <Pressable
            key={mode}
            accessibilityRole="radio"
            accessibilityState={{checked: trigger === mode}}
            accessibilityLabel={label}
            onPress={() => setTrigger(mode)}
            testID={`configure-${mode}`}
            style={[styles.mode, trigger === mode && styles.selectedMode]}
          >
            <Text style={{color: trigger === mode || dark ? '#FFFFFF' : '#0054A1'}}>{label}</Text>
          </Pressable>
        ))}
      </View>
      <ZeroBugsReportSheet
        appName={appName}
        client={feedback}
        initialReport={{appVersion: '1.0.0', screenshots: screenshot ? [screenshot] : undefined}}
        onDismiss={() => setVisible(false)}
        onTriggerOpen={() => setVisible(true)}
        trigger={trigger}
        visible={visible}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  host: {flex: 1, justifyContent: 'center', alignItems: 'center', gap: 16},
  title: {fontSize: 34, fontWeight: '700'},
  open: {backgroundColor: '#329DFF', borderRadius: 18, paddingHorizontal: 18, paddingVertical: 8},
  openLabel: {color: '#FFFFFF', fontSize: 17},
  triggerModes: {flexDirection: 'row', gap: 8, flexWrap: 'wrap', justifyContent: 'center'},
  mode: {paddingHorizontal: 12, minHeight: 44, justifyContent: 'center', borderRadius: 24},
  selectedMode: {backgroundColor: '#0068C8'},
});
