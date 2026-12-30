<p>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/assets/bugless-lockup-white.svg">
    <img src=".github/assets/bugless-lockup-black.svg" alt="Bugless" width="240">
  </picture>
</p>

# Bugless for React Native

Submit feedback on bare React Native for iOS and Android using the Bugless report sheet or a host-designed form. The transport uses React Native's native networking. The sheet uses react-native-safe-area-context to respect device insets.

> The stricter receipt checks and retry keys described here are in the
> development branch. The installation instructions still pin v0.2.0, which
> predates these changes.

## Install

Install the versioned release tarball from your bare React Native app:

```sh
npm install https://github.com/bugless-hq/bugless-react-native/releases/download/v0.2.0/bugless-react-native-0.2.0.tgz
```

The package requires React Native 0.83 or later, React 19, and
`react-native-safe-area-context` 5.x. The example pins React Native 0.83.1.
Install or reinstall the iOS pods, then rebuild the app on your target platform
to load the native trigger adapter.

```sh
cd ios
bundle exec pod install
```

To build an install tarball from a source checkout, use Node 24 and npm:

```sh
npm ci
npm test
npm pack
```

## Upgrade from v0.1.0

Remove the previous package from your app with `npm uninstall @zerobugs/react-native`,
then install the v0.2.0 tarball above. Update imports to `@bugless/react-native`.

| v0.1.0 export | v0.2.0 export |
| --- | --- |
| `createZeroBugsClient` | `createBuglessClient` |
| `ZeroBugsClient` | `BuglessClient` |
| `ZeroBugsReportSheet` | `BuglessReportSheet` |
| `ZeroBugsReportSheetProps` | `BuglessReportSheetProps` |

Run CocoaPods install again and rebuild each host app to autolink the renamed
native adapter. Keep your existing project SDK token. Each trigger's saved
preference carries forward for the same installed app.

## Send feedback

Create a client with the project's **SDK token** from the Bugless dashboard. Call `submitReport` from the user's Send action and keep their form open if it fails.

```ts
import {createBuglessClient, ReportSubmissionError} from '@bugless/react-native';

const bugless = createBuglessClient(projectSdkToken);

async function onSendFeedback(description: string, email?: string) {
  try {
    const receipt = await bugless.submitReport({
      description,
      email,
      type: 'suggestion',
    });
    return {sent: true, reportId: receipt.reportId} as const;
  } catch (error) {
    if (error instanceof ReportSubmissionError) {
      return {sent: false, code: error.code, message: error.message} as const;
    }
    throw error;
  }
}
```

Only the description is required. Leave email blank to send anonymously. The SDK includes the current OS platform, and the host can supply `appVersion` and string-valued `userAttributes`. Provide the same project SDK token in both apps to send to a single Bugless project.

You can include files already selected and approved by the user. Use a readable `file:///` URI on either platform or a readable `content://` URI on Android. Include the actual `sizeBytes` from the picker or filesystem, and keep the file unchanged until submission completes. Use a file extension that matches the MIME type because iOS may infer its type from the file URL. Pass PNG, JPEG, HEIC, or HEIF in `screenshots`, and text or JSON in `attachments`. The SDK checks the file count, reported per-file size, and estimated multipart size before native networking reads the files. Remove sensitive information from files and custom attributes before passing them to the SDK. Host apps own file selection, permission handling, and any diagnostic collection.

`ReportSubmissionError` exposes a stable `code` and an optional HTTP `status`. For network errors, timeouts, or malformed receipts, delivery may already have succeeded. The client never automatically retries a report. While a request is pending, disable the Send action in the host UI.

See the [bare React Native example](example/README.md) for a feedback form and a synthetic loopback ingestion server. Expo Go and Expo development builds are outside the verified setup.

The client uses React Native's native fetch implementation. The fixed ingestion endpoint must accept submissions directly because that transport can follow HTTP redirects.

### Manual retries

The sheet keeps a submission UUID until confirmation, editing or dismissal.
An unchanged retry sends the same fields and file references. Keep local
files readable and unchanged while the sheet is open. React Native reads
the URIs at upload time. The server checks the file content on each request.

For a custom form, call `await newSubmissionKey()` once and pass its result as
the second argument to `client.submitReport(report, key)` on each manual attempt.
Keep the same project and payload. Start a new key for edits or a separate
submission. After seven days, check for the original before starting another.
The SDK never retries automatically. Rebuild both native apps after this update
so hosts without Web Crypto can use the linked UUID generator.

## Present the feedback sheet

The exported `BuglessReportSheet` presents the category selector, report
form, and acknowledgment. Install `react-native-safe-area-context` 5.x in the
host app if it does not already have it and reinstall iOS pods before
building. Keep the client instance stable while the sheet is open. Switching
clients closes the current presentation so its draft and files stay scoped to
the original project.

```tsx
import {BuglessReportSheet, createBuglessClient} from '@bugless/react-native';
import {useState} from 'react';
import {Button} from 'react-native';

const feedback = createBuglessClient(projectSdkToken);

export function FeedbackButton() {
  const [visible, setVisible] = useState(false);
  return (
    <>
      <Button title="Send feedback" onPress={() => setVisible(true)} />
      <BuglessReportSheet
        appName="Your App"
        client={feedback}
        onDismiss={() => setVisible(false)}
        visible={visible}
      />
    </>
  );
}
```

To preview a host screenshot, capture or select a local image before setting
`visible` and pass it in `initialReport.screenshots` with its URI, filename,
MIME type, and byte length. The initial report also supports prefilled email
and description, app metadata, and approved text or JSON attachments. Files and
draft fields remain available after a failed send. The host owns screen capture
and any picker, upload consent, and permissions. See the trigger options
below to enable automatic opening.

The sheet uses the iOS SDK 0.3.2 translations, the device locale by default,
and the current system appearance. Set `locale` or `accentColor` to align with
your app. `onSubmitted` provides the report receipt when the success sheet is
shown. `onDismiss` closes the flow after Close or Understood.

## Automatic report triggers

Pass one `FeedbackTrigger` value to the sheet. `FeedbackTrigger.Manual` is
the default. `FeedbackTrigger.Shake` listens for a shake, and
`FeedbackTrigger.Screenshot` listens for the OS screenshot event. The
SDK keeps the per-mode on/off preference in app-local storage. The selector
displays one localized switch for the active, supported automatic mode.

```tsx
import {FeedbackTrigger, BuglessReportSheet} from '@bugless/react-native';

<BuglessReportSheet
  appName="Your App"
  client={feedback}
  visible={visible}
  trigger={FeedbackTrigger.Shake}
  onTriggerOpen={() => setVisible(true)}
  onDismiss={() => setVisible(false)}
/>
```

The same host button can open the sheet in every mode, including when the
automatic trigger is off. Mount the sheet while its host is active so it can
listen when hidden. The SDK pauses event intake in the background and while a
report sheet is open. One sheet can be presented at a time.

Rebuild the app after installing the package so React Native autolinks its
native adapter. On iOS, run the host app's CocoaPods install again. For
physical iOS shake detection, add a localized `NSMotionUsageDescription` to
the host's Info.plist, such as “Detect shakes to open the feedback sheet.”
An unavailable accelerometer or absent usage description makes that trigger
unavailable. The iOS Simulator lacks a physical accelerometer. iOS screenshot
mode observes the UIKit screenshot notification. Android hosts need compile SDK 34 or newer. Shake needs an
accelerometer. Screenshot mode needs Android 14 or newer and the merged
`android.permission.DETECT_SCREEN_CAPTURE` manifest permission. Earlier
Android versions still support manual reporting.

The screenshot trigger opens a report and supplies no image. An app can
still preview an approved local file through `initialReport.screenshots`.
Shake processing keeps no motion history. No trigger preferences, motion
samples, or screenshot pixels are sent as part of the trigger.
