import {useEffect, useLayoutEffect, useRef, useState} from 'react';
import type {ColorValue, ImageLoadEventData, NativeSyntheticEvent} from 'react-native';
import {
  AccessibilityInfo,
  ActivityIndicator,
  Alert,
  Image,
  Keyboard,
  KeyboardAvoidingView,
  LayoutAnimation,
  Modal,
  Platform,
  PlatformColor,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  useColorScheme,
  useWindowDimensions,
  View,
} from 'react-native';
import {SafeAreaProvider, useSafeAreaInsets} from 'react-native-safe-area-context';
import {reportCopy} from './report-copy';
import {FeedbackTrigger, useReportTrigger} from './report-triggers';
import {newSubmissionKey, ReportSubmissionError} from './submission';
import type {FeedbackReceipt, FeedbackReport, FeedbackType, BuglessClient} from './submission';
import {isLocalFeedbackFileURI, isValidReportEmail, maxDescriptionLength, maxEmailLength, maxFileBytes} from './validation';

/** Inputs for the Bugless feedback selector, form, and completion sheet. */
export interface BuglessReportSheetProps {
  /** Controls presentation. Set to false when onDismiss fires. */
  visible: boolean;
  /** A client configured with this project's SDK token. Keep the instance stable while the sheet is open. */
  client: BuglessClient;
  /** Display name used in the selector heading. */
  appName: string;
  /** Called when the user closes the sheet or acknowledges success. */
  onDismiss: () => void;
  /** Initial draft and approved local files, read when a new sheet opens. Capture any host screenshot before opening. */
  initialReport?: Partial<Omit<FeedbackReport, 'type'>>;
  /** Called with the receipt when the visible sheet transitions to success. */
  onSubmitted?: (receipt: FeedbackReceipt) => void;
  /** BCP 47 language tag for the UI. Defaults to the device locale, with English fallback. */
  locale?: string;
  /** Accent for Send, the completion icon, and Understood. Defaults to the system blue. */
  accentColor?: ColorValue;
  /** Client-side automatic trigger. Defaults to manual presentation. */
  trigger?: FeedbackTrigger;
  /** Open the sheet by setting visible to true when the SDK delivers an automatic event. */
  onTriggerOpen?: () => void;
}

/** Presents the Bugless report flow within the host app. */
export function BuglessReportSheet({
  visible, trigger = FeedbackTrigger.Manual, onTriggerOpen, ...props
}: BuglessReportSheetProps) {
  const presentation = useReportTrigger(trigger, visible, props.client, onTriggerOpen, props.onDismiss);
  const [reduceMotion, setReduceMotion] = useState(false);

  useEffect(() => {
    let active = true;
    AccessibilityInfo.isReduceMotionEnabled().then(enabled => {
      if (active) setReduceMotion(enabled);
    }).catch(() => {});
    const subscription = AccessibilityInfo.addEventListener('reduceMotionChanged', setReduceMotion);
    return () => {
      active = false;
      subscription.remove();
    };
  }, []);

  if (!presentation.visible) return null;

  return (
    <Modal
      animationType={reduceMotion ? 'none' : 'slide'}
      navigationBarTranslucent
      onRequestClose={props.onDismiss}
      presentationStyle="overFullScreen"
      statusBarTranslucent
      transparent
      visible
    >
      <SafeAreaProvider>
        <ReportFlow {...props} reduceMotion={reduceMotion} preference={presentation.preference} setTriggerEnabled={presentation.setEnabled} />
      </SafeAreaProvider>
    </Modal>
  );
}

const categories = ['bug', 'suggestion', 'question'] as const;
type Stage = 'selector' | 'form' | 'success';

function ReportFlow({
  client, appName, onDismiss, initialReport, onSubmitted, locale, accentColor, reduceMotion, preference, setTriggerEnabled,
}: Omit<BuglessReportSheetProps, 'visible' | 'trigger' | 'onTriggerOpen'> & {
  reduceMotion: boolean;
  preference: ReturnType<typeof useReportTrigger>['preference'];
  setTriggerEnabled: (enabled: boolean) => void;
}) {
  const insets = useSafeAreaInsets();
  const {height, width} = useWindowDimensions();
  const dark = useColorScheme() === 'dark';
  const ios = Platform.OS === 'ios';
  const floating = ios && Number.parseInt(String(Platform.Version), 10) >= 26;
  const {strings, rtl} = reportCopy(locale ?? Intl.DateTimeFormat().resolvedOptions().locale);
  const [openingClient] = useState(() => client);
  const [initial] = useState(() => initialReport && ({
    ...initialReport,
    ...(initialReport.userAttributes && {userAttributes: {...initialReport.userAttributes}}),
    ...(initialReport.screenshots && {screenshots: initialReport.screenshots.map(file => ({...file}))}),
    ...(initialReport.attachments && {attachments: initialReport.attachments.map(file => ({...file}))}),
  }));
  const pending = useRef<{key: string; started: number} | null>(null);
  const [stage, setStage] = useState<Stage>('selector');
  const [type, setType] = useState<FeedbackType>('bug');
  const [email, setEmail] = useState(() => initial?.email?.slice(0, maxEmailLength) ?? '');
  const [description, setDescription] = useState(() => initial?.description?.slice(0, maxDescriptionLength) ?? '');
  const [working, setWorking] = useState(false);
  const input = useRef<TextInput>(null);
  const successTitle = useRef<Text>(null);
  const active = useRef(true);
  const inFlight = useRef(false);
  const invalidated = useRef(false);
  const switchedProject = client !== openingClient;
  const canSubmit = !working && Boolean(description.trim()) && isValidReportEmail(email);

  const canvas = Platform.OS === 'ios' ? PlatformColor('systemBackground') : dark ? '#121212' : '#FFFFFF';
  const primary = Platform.OS === 'ios' ? PlatformColor('label') : dark ? '#FFFFFF' : '#101014';
  const secondary = Platform.OS === 'ios' ? PlatformColor('secondaryLabel') : dark ? '#BBBBBF' : '#616165';
  const placeholder = Platform.OS === 'ios' ? PlatformColor('placeholderText') : dark ? '#A1A1AA' : '#707077';
  const separator = Platform.OS === 'ios' ? PlatformColor('separator') : dark ? '#454549' : '#CBCDCD';
  const canvasCompact = floating ? (dark ? '#1D1D1F' : '#F2F2F2') : canvas;
  const option = floating ? (dark ? '#303033' : '#E5E5E5') : (dark ? '#252527' : '#F2F2F7');
  const control = floating ? (dark ? '#2D2D2E' : '#FFFFFF') : option;
  const disabledButton = floating ? (dark ? '#454549' : '#CECECF') : option;
  const accent = accentColor ?? (dark ? '#0A84FF' : '#007AFF');
  const onAccent = dark ? '#000000' : '#FFFFFF';
  const writingDirection = rtl ? 'rtl' : 'ltr';
  const textDirection = {writingDirection, textAlign: rtl ? 'right' as const : 'left' as const} as const;
  const triggerTitle = preference?.mode === FeedbackTrigger.Shake ? strings.shakeTitle : strings.screenshotTitle;
  const form = stage === 'form';
  const compact = !form;
  const previews = initial?.screenshots?.filter(file =>
    isLocalFeedbackFileURI(file.uri, Platform.OS) &&
    Number.isSafeInteger(file.sizeBytes) && file.sizeBytes > 0 && file.sizeBytes < maxFileBytes
  ) ?? [];

  useEffect(() => {
    active.current = !invalidated.current;
    return () => { active.current = false; };
  }, []);

  useLayoutEffect(() => {
    if (!switchedProject || invalidated.current) return;
    invalidated.current = true;
    active.current = false;
    Keyboard.dismiss();
    onDismiss();
  }, [switchedProject, onDismiss]);

  useEffect(() => {
    if (stage === 'form') {
      const timer = setTimeout(() => input.current?.focus(), reduceMotion ? 0 : 500);
      return () => clearTimeout(timer);
    }
    if (stage === 'success') {
      const timer = setTimeout(() => {
        if (successTitle.current) AccessibilityInfo.sendAccessibilityEvent(successTitle.current, 'focus');
      }, reduceMotion ? 0 : 250);
      return () => clearTimeout(timer);
    }
  }, [stage, reduceMotion]);

  function transition(next: Stage) {
    if (!reduceMotion && Platform.OS === 'ios') {
      LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
    }
    setStage(next);
  }

  function dismiss() {
    Keyboard.dismiss();
    onDismiss();
  }

  async function send() {
    if (!active.current || switchedProject || !canSubmit || inFlight.current) return;
    inFlight.current = true;
    setWorking(true);
    let receipt: FeedbackReceipt;
    try {
      if (!pending.current) {
        const key = await newSubmissionKey();
        if (!active.current) return;
        pending.current = {key, started: Date.now()};
      }
      if (Date.now() - pending.current.started >= 7 * 24 * 60 * 60 * 1000) {
        throw new ReportSubmissionError('request_rejected', 'The retry window closed. Check for the original report before sending another.');
      }
      receipt = await openingClient.submitReport({...initial, type, description, email}, pending.current.key);
    } catch (error) {
      if (!active.current) return;
      inFlight.current = false;
      setWorking(false);
      const message = error instanceof ReportSubmissionError
        ? error.status !== undefined
          ? strings.serverError.replace('%1$d', String(error.status)).replace('%2$@', () => error.message)
          : error.code === 'invalid_configuration' ? strings.notConfigured
          : error.code === 'invalid_response' ? strings.invalidResponse
          : error.message
        : strings.failureTitle;
      Alert.alert(strings.failureTitle, message, [{text: strings.ok, style: 'cancel'}]);
      return;
    }
    if (!active.current) return;
    inFlight.current = false;
    setWorking(false);
    Keyboard.dismiss();
    transition('success');
    onSubmitted?.(receipt);
  }

  if (switchedProject) return null;

  return (
    <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={styles.presentation}>
      <Pressable accessible={false} onPress={dismiss} style={[styles.backdrop, floating && styles.floatingBackdrop]} />
      <View
        accessibilityViewIsModal
        style={[
          styles.sheet,
          {
            backgroundColor: compact ? canvasCompact : canvas,
            marginTop: insets.top,
            paddingBottom: Math.max(0, insets.bottom - (compact && floating ? 8 : 0)),
          },
          floating && styles.roundedSheet,
          compact && floating && styles.floatingSheet,
          compact ? {maxHeight: height * 0.78} : styles.fill,
          width > 600 && styles.wideSheet,
        ]}
      >
        {stage === 'selector' && (
          <ScrollView bounces={false} contentContainerStyle={styles.selector} style={styles.compactScroll}>
            <Text accessibilityRole="header" style={[styles.selectorTitle, {color: primary}, textDirection]}>
              {strings.selectionTitle.replace(/%(?:1\$)?@/, () => appName)}
            </Text>
            <View style={styles.options}>
              {categories.map(category => (
                <Pressable
                  key={category}
                  accessibilityLabel={strings[category]}
                  accessibilityRole="button"
                  onPress={() => {
                    setType(category);
                    transition('form');
                  }}
                  style={({pressed}) => [
                    styles.option,
                    {backgroundColor: option, opacity: pressed ? 0.7 : 1},
                    rtl && styles.reverse,
                  ]}
                  testID={`report-type-${category}`}
                >
                  <Text style={[styles.optionLabel, {color: primary}, textDirection]}>{strings[category]}</Text>
                  <CategoryIcon category={category} canvas={canvas} />
                </Pressable>
              ))}
            </View>
            {preference && (
              <Pressable
                accessibilityRole="switch"
                accessibilityLabel={triggerTitle}
                accessibilityHint={strings.triggerSubtitle}
                accessibilityState={{checked: preference.enabled}}
                onPress={() => setTriggerEnabled(!preference.enabled)}
                style={[styles.triggerPreference, {borderTopColor: separator}, rtl && styles.reverse]}
                testID="report-trigger-enabled"
              >
                <View style={styles.triggerLabels}>
                  <Text style={[styles.triggerTitle, {color: primary}, textDirection]}>{triggerTitle}</Text>
                  <Text style={[styles.triggerSubtitle, {color: secondary}, textDirection]}>{strings.triggerSubtitle}</Text>
                </View>
                <View
                  pointerEvents="none"
                  accessibilityElementsHidden
                  importantForAccessibility="no-hide-descendants"
                >
                  <Switch trackColor={{true: accent}} value={preference.enabled} />
                </View>
              </Pressable>
            )}
          </ScrollView>
        )}
        {form && (
          <>
            <View style={[styles.toolbar, rtl && styles.reverse]}>
              <Pressable
                accessibilityLabel={strings.close}
                accessibilityRole="button"
                hitSlop={2}
                onPress={dismiss}
                style={({pressed}) => [styles.close, floating && styles.floatingControl, {backgroundColor: control, opacity: pressed ? 0.7 : 1}]}
                testID="report-close"
              >
                <View accessible={false} style={styles.closeMark}>
                  <View style={[styles.closeStroke, {backgroundColor: primary, transform: [{rotate: '45deg'}]}]} />
                  <View style={[styles.closeStroke, {backgroundColor: primary, transform: [{rotate: '-45deg'}]}]} />
                </View>
              </Pressable>
              <Text accessibilityRole="header" numberOfLines={2} style={[styles.navigationTitle, {color: primary}]}>
                {strings[type]}
              </Text>
              <Pressable
                accessibilityLabel={working ? strings.sending : strings.send}
                accessibilityRole="button"
                accessibilityState={{busy: working, disabled: !canSubmit}}
                disabled={!canSubmit}
                onPress={send}
                style={({pressed}) => [
                  styles.send, floating && styles.floatingControl, {backgroundColor: canSubmit || working ? accent : disabledButton, opacity: pressed ? 0.78 : 1},
                ]}
                testID="report-send"
              >
                {working
                  ? <ActivityIndicator color={onAccent} />
                  : <Text style={[styles.sendLabel, {color: canSubmit || floating ? onAccent : secondary}]}>{strings.send}</Text>}
              </Pressable>
            </View>
            <ScrollView
              contentContainerStyle={styles.form}
              keyboardDismissMode={ios ? 'interactive' : 'on-drag'}
              keyboardShouldPersistTaps="handled"
              showsVerticalScrollIndicator={false}
            >
              <View style={[styles.emailField, {borderBottomColor: separator}]}>
                <Text style={[styles.label, {color: secondary}, textDirection]}>{strings.emailLabel}</Text>
                <TextInput
                  accessibilityLabel={strings.emailHint}
                  autoCapitalize="none"
                  autoCorrect={false}
                  editable={!working}
                  keyboardType="email-address"
                  maxLength={maxEmailLength}
                  onChangeText={value => { pending.current = null; setEmail(value); }}
                  placeholder={strings.emailHint}
                  placeholderTextColor={placeholder}
                  selectionColor={accent}
                  style={[styles.input, styles.email, {color: primary}, textDirection]}
                  testID="report-email"
                  underlineColorAndroid="transparent"
                  textContentType="emailAddress"
                  value={email}
                />
              </View>
              <View style={styles.descriptionField}>
                <Text style={[styles.label, {color: secondary}, textDirection]}>{strings.descriptionLabel}</Text>
                <TextInput
                  ref={input}
                  accessibilityLabel={strings.descriptionLabel}
                  editable={!working}
                  maxLength={maxDescriptionLength}
                  multiline
                  onChangeText={value => { pending.current = null; setDescription(value); }}
                  placeholder={strings[`${type}Hint`]}
                  placeholderTextColor={placeholder}
                  selectionColor={accent}
                  style={[styles.input, styles.description, {color: primary}, textDirection]}
                  testID="report-description"
                  underlineColorAndroid="transparent"
                  value={description}
                />
              </View>
              {previews.length > 0 && (
                <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.previews}>
                  {previews.map((file, index) => (
                    <ScreenshotPreview key={`${file.uri}-${index}`} uri={file.uri} name={file.name} index={index} />
                  ))}
                </ScrollView>
              )}
            </ScrollView>
          </>
        )}
        {stage === 'success' && (
          <ScrollView bounces={false} contentContainerStyle={styles.success} style={styles.compactScroll}>
            <View accessible={false} style={[styles.completionIcon, {backgroundColor: accent}]}>
              <View style={[styles.check, {borderColor: onAccent}]} />
            </View>
            <Text ref={successTitle} accessibilityRole="header" style={[styles.successTitle, {color: primary}]}>
              {strings.successTitle}
            </Text>
            <Text style={[styles.successSubtitle, {color: secondary}]}>{strings.successSubtitle}</Text>
            <Pressable
              accessibilityRole="button"
              onPress={dismiss}
              style={({pressed}) => [styles.confirm, {backgroundColor: accent, opacity: pressed ? 0.78 : 1}]}
              testID="report-understood"
            >
              <Text style={[styles.confirmLabel, {color: onAccent}]}>{strings.understood}</Text>
            </Pressable>
          </ScrollView>
        )}
      </View>
    </KeyboardAvoidingView>
  );
}

function ScreenshotPreview({uri, name, index}: {uri: string; name: string; index: number}) {
  const [aspectRatio, setAspectRatio] = useState(9 / 19.5);

  function onLoad(event: NativeSyntheticEvent<ImageLoadEventData>) {
    const {width, height} = event.nativeEvent.source;
    if (width > 0 && height > 0) setAspectRatio(width / height);
  }

  return (
    <Image
      accessibilityLabel={name}
      accessibilityRole="image"
      onLoad={onLoad}
      resizeMode="contain"
      source={{uri}}
      style={[styles.preview, {height: Math.min(450, 200 / aspectRatio)}]}
      testID={`report-screenshot-${index}`}
    />
  );
}

function CategoryIcon({category, canvas}: {category: FeedbackType; canvas: ColorValue}) {
  return (
    <View accessible={false} accessibilityElementsHidden importantForAccessibility="no" style={styles.categoryIcon}>
      {category === 'bug' && (
        <>
          <View style={styles.warningTriangle} />
          <Text allowFontScaling={false} style={[styles.warningMark, {color: canvas}]}>!</Text>
        </>
      )}
      {category === 'suggestion' && (
        <>
          <View style={styles.bulb} />
          <View style={styles.bulbBase} />
        </>
      )}
      {category === 'question' && (
        <View style={styles.questionCircle}>
          <Text allowFontScaling={false} style={[styles.questionMark, {color: canvas}]}>?</Text>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  fill: {flex: 1},
  presentation: {flex: 1, justifyContent: 'flex-end'},
  backdrop: {...StyleSheet.absoluteFillObject, backgroundColor: 'rgba(0,0,0,0.34)'},
  floatingBackdrop: {backgroundColor: 'rgba(0,0,0,0.20)'},
  sheet: {alignSelf: 'center', width: '100%', borderTopLeftRadius: 34, borderTopRightRadius: 34, overflow: 'hidden'},
  wideSheet: {width: '92%', maxWidth: 580},
  roundedSheet: {borderRadius: 38, borderCurve: 'continuous'},
  floatingSheet: {width: '96%', marginBottom: 8},
  compactScroll: {flexGrow: 0},
  selector: {paddingTop: 24, paddingHorizontal: 20, paddingBottom: 32, gap: 28},
  selectorTitle: {fontSize: 20, fontWeight: '600', letterSpacing: -0.3},
  options: {gap: 8},
  triggerPreference: {borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 16, flexDirection: 'row', alignItems: 'center', gap: 12},
  triggerLabels: {flex: 1, gap: 2},
  triggerTitle: {fontSize: 17},
  triggerSubtitle: {fontSize: 13},
  option: {flexDirection: 'row', alignItems: 'center', paddingVertical: 16, paddingHorizontal: 24, borderRadius: 60, gap: 12},
  optionLabel: {fontSize: 17, fontWeight: '600', flex: 1},
  reverse: {flexDirection: 'row-reverse'},
  categoryIcon: {width: 28, height: 28, alignItems: 'center', justifyContent: 'center'},
  warningTriangle: {borderLeftWidth: 9, borderRightWidth: 9, borderBottomWidth: 16, borderColor: 'transparent', borderBottomColor: '#FF9500'},
  warningMark: {position: 'absolute', top: 9, fontSize: 10, fontWeight: '900'},
  bulb: {width: 12, height: 13, borderRadius: 8, backgroundColor: '#34C759'},
  bulbBase: {width: 6, height: 3, borderRadius: 2, marginTop: 1, backgroundColor: '#34C759'},
  questionCircle: {width: 16, height: 16, borderRadius: 8, backgroundColor: '#007AFF', alignItems: 'center', justifyContent: 'center'},
  questionMark: {fontSize: 11, fontWeight: '700'},
  toolbar: {minHeight: 56, paddingHorizontal: 16, paddingTop: 10, paddingBottom: 6, flexDirection: 'row', alignItems: 'center', gap: 8},
  close: {width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center'},
  floatingControl: {shadowColor: '#000000', shadowOpacity: 0.08, shadowRadius: 16, shadowOffset: {width: 0, height: 8}},
  closeMark: {width: 16, height: 16, alignItems: 'center', justifyContent: 'center'},
  closeStroke: {position: 'absolute', width: 15, height: 2, borderRadius: 1},
  navigationTitle: {fontSize: 17, fontWeight: '600', textAlign: 'center', flex: 1},
  send: {minWidth: 62, minHeight: 44, paddingHorizontal: 12, borderRadius: 22, alignItems: 'center', justifyContent: 'center'},
  sendLabel: {fontSize: 17, fontWeight: '600'},
  form: {padding: 20, gap: 20},
  emailField: {gap: 2, borderBottomWidth: StyleSheet.hairlineWidth},
  label: {fontSize: 15},
  input: {fontSize: 17, paddingHorizontal: 0, paddingTop: 0, paddingBottom: 0},
  email: {paddingBottom: 5},
  descriptionField: {gap: 2},
  description: {minHeight: 120, textAlignVertical: 'top'},
  previews: {gap: 8},
  preview: {width: 200, borderRadius: 8},
  success: {paddingHorizontal: 20, paddingTop: 24, paddingBottom: 16, alignItems: 'center', gap: 16},
  completionIcon: {width: 72, height: 72, borderRadius: 36, alignItems: 'center', justifyContent: 'center'},
  check: {width: 20, height: 34, borderRightWidth: 5, borderBottomWidth: 5, borderRadius: 2, transform: [{translateY: -3}, {rotate: '45deg'}]},
  successTitle: {fontSize: 22, fontWeight: '700', textAlign: 'center'},
  successSubtitle: {fontSize: 17, textAlign: 'center'},
  confirm: {alignItems: 'center', justifyContent: 'center', minHeight: 50, marginTop: 8, paddingHorizontal: 22, borderRadius: 30},
  confirmLabel: {fontSize: 17, fontWeight: '600', textAlign: 'center'},
});
