# Bare React Native feedback example

This fixture uses a generated React Native 0.83.1 host app and the SDK tarball from this checkout. The example hardcodes a synthetic SDK token and redirects its submissions to the local mock. Use synthetic descriptions and addresses.

Use Node 24, npm, and the normal React Native toolchain for your target platform. For Android, use JDK 17, Android SDK and Build Tools 36, NDK 27.1.12297006, CMake 3.22.1, and an emulator. For iOS, use Xcode and CocoaPods.

From `sdks/react-native`:

```sh
SDK_DIR="$PWD"
FIXTURE_DIR="$(mktemp -d)"
npm ci
npm pack --pack-destination "$FIXTURE_DIR"

cd "$FIXTURE_DIR"
npx --yes @react-native-community/cli@20.0.2 init ZeroBugsFeedbackExample \
  --version 0.83.1 --skip-install --skip-git-init
cd ZeroBugsFeedbackExample
cp "$SDK_DIR/example/App.tsx" App.tsx
npm install ../zerobugs-react-native-0.1.0.tgz
```

In a second terminal, start the mock from `sdks/react-native`:

```sh
node example/mock-ingestion.mjs
```

Run the example app from the generated directory:

- iOS simulator. Run `bundle install`, then `cd ios && bundle exec pod install`. Return to the example app directory and run `npm run ios`.
- Android emulator. Start the emulator, then run `npm run android`. The template's debug build permits HTTP and the emulator reaches the mock at `10.0.2.2`.

If the generated Android host reports `JvmVendorSpec.IBM_SEMERU`, change the
Foojay resolver in the fixture's
`node_modules/@react-native/gradle-plugin/settings.gradle.kts` from `0.5.0` to
`1.0.0` before retrying. That combination built the React Native 0.83.1 fixture
with its Gradle 9 wrapper.

Tap **Send feedback**, select **Report an issue**, and enter
`Synthetic feedback`. Leave the email blank to submit anonymously, then tap
**Send**. The mock returns a synthetic receipt, and the SDK shows **Report
submitted**. Tap **Understood** to return to the host app. Enter
`Simulate rejection` in a new report to trigger the alert on the first attempt.
Tap **OK**, verify the draft remains, and tap **Send** again. Use a new synthetic
description beginning with `Simulate rejection`, or restart the mock, to
repeat a first-attempt failure. All fixture requests stay on loopback.

For an automated iOS check, open the generated workspace in Xcode. Add an iOS
UI Testing Bundle targeting `ZeroBugsFeedbackExample` and add
`ios/FeedbackUITests.swift` from this fixture. Start a fresh mock before
running the tests. The tests cover acknowledgment and dismissal, a failed
submission, draft and email retention, and retry.

The host's **Shake**, **Screenshot**, and **Manual** controls change its
trigger configuration. Each automatic mode's switch is saved separately.
Reopen with **Open feedback** to change a disabled mode. Rebuild the host
after installation for the native bridge. See the package README for platform
requirements.
