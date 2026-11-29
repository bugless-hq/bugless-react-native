import {useLayoutEffect, useRef, useState} from 'react';
import {AppState, NativeEventEmitter, NativeModules} from 'react-native';

/** Selects the client-side event that can open the report sheet. */
export enum FeedbackTrigger {
  /** Opens on a detected shake on supported devices. */
  Shake = 'shake',
  /** Opens after the operating system reports a screenshot. */
  Screenshot = 'screenshot',
  /** Opens only when the host sets the sheet's visibility. */
  Manual = 'manual',
}

type AutomaticTrigger = FeedbackTrigger.Shake | FeedbackTrigger.Screenshot;
type TriggerEvent = {mode: AutomaticTrigger; subscription: string};
type TriggerPreference = {mode: AutomaticTrigger; enabled: boolean};

interface TriggerModule {
  getPreference(mode: AutomaticTrigger): Promise<{supported: boolean; enabled: boolean}>;
  setEnabled(mode: AutomaticTrigger, enabled: boolean): Promise<void>;
  start(mode: AutomaticTrigger, subscription: string): void;
  stop(subscription: string): void;
  addListener(name: string): void;
  removeListeners(count: number): void;
}

let presentationOwner: symbol | undefined;
let nextSubscription = 0;
const reopenCooldownMs = 1_500;

export function useReportTrigger(
  mode: FeedbackTrigger,
  visible: boolean,
  client: object,
  onOpen: (() => void) | undefined,
  onDenied: () => void,
) {
  const [owner] = useState(() => Symbol());
  const [ownsPresentation, setOwnsPresentation] = useState(false);
  const [preference, setPreference] = useState<TriggerPreference>();
  const pending = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const lastOpened = useRef(-Infinity);
  const latest = useRef({visible, mode, onOpen, onDenied});
  const activePreference = useRef<TriggerPreference | undefined>(undefined);
  const writeVersion = useRef(0);
  const configured = onOpen && (mode === FeedbackTrigger.Shake || mode === FeedbackTrigger.Screenshot);
  const adapter = configured ? NativeModules?.ZeroBugsTriggers as TriggerModule | undefined : undefined;
  const automatic = adapter && configured ? mode : undefined;

  useLayoutEffect(() => {
    latest.current = {visible, mode, onOpen, onDenied};
  });

  useLayoutEffect(() => () => {
    if (pending.current !== undefined) clearTimeout(pending.current);
    if (presentationOwner === owner) presentationOwner = undefined;
  }, [owner]);

  useLayoutEffect(() => {
    if (!visible) {
      setOwnsPresentation(false);
      return;
    }
    if (presentationOwner && presentationOwner !== owner) {
      latest.current.onDenied();
      return;
    }
    presentationOwner = owner;
    if (pending.current !== undefined) clearTimeout(pending.current);
    setOwnsPresentation(true);
    return () => {
      if (presentationOwner === owner) presentationOwner = undefined;
    };
  }, [owner, visible]);

  useLayoutEffect(() => {
    let active = true;
    activePreference.current = undefined;
    setPreference(undefined);
    if (adapter && automatic) {
      adapter.getPreference(automatic).then(result => {
        if (!active || !result.supported) return;
        const value = {mode: automatic, enabled: result.enabled};
        activePreference.current = value;
        setPreference(value);
      }).catch(() => {});
    }
    return () => {
      active = false;
      writeVersion.current++;
    };
  }, [adapter, automatic]);

  useLayoutEffect(() => {
    if (!adapter || !automatic || visible || automatic !== preference?.mode || !preference?.enabled) return;
    const subscriptionId = String(++nextSubscription);
    let active = true;
    const emitter = new NativeEventEmitter(adapter);
    const subscription = emitter.addListener('ZeroBugsTrigger', (event: TriggerEvent) => {
      const current = latest.current;
      if (!active || event.subscription !== subscriptionId || event.mode !== automatic ||
          current.mode !== automatic || !current.onOpen || current.visible || presentationOwner ||
          activePreference.current?.mode !== automatic || !activePreference.current?.enabled ||
          AppState.currentState !== 'active') return;
      const now = Date.now();
      if (now >= lastOpened.current && now - lastOpened.current < reopenCooldownMs) return;
      lastOpened.current = now;
      presentationOwner = owner;
      pending.current = setTimeout(() => {
        if (presentationOwner === owner && !latest.current.visible) presentationOwner = undefined;
      }, reopenCooldownMs);
      current.onOpen();
    });
    adapter.start(automatic, subscriptionId);
    return () => {
      active = false;
      subscription.remove();
      adapter.stop(subscriptionId);
    };
  }, [adapter, automatic, client, owner, preference, visible]);

  async function setEnabled(enabled: boolean) {
    const previous = activePreference.current;
    if (!adapter || !previous || previous.mode !== automatic) return;
    const version = ++writeVersion.current;
    const value = {mode: previous.mode, enabled};
    activePreference.current = value;
    setPreference(value);
    try {
      await adapter.setEnabled(value.mode, enabled);
    } catch {
      if (version !== writeVersion.current) return;
      activePreference.current = previous;
      setPreference(previous);
    }
  }

  return {
    visible: visible && ownsPresentation,
    preference: preference?.mode === automatic ? preference : undefined,
    setEnabled,
  };
}
