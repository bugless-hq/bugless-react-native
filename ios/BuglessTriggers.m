#import <CoreMotion/CoreMotion.h>
#import <QuartzCore/QuartzCore.h>
#import <React/RCTBridgeModule.h>
#import <React/RCTEventEmitter.h>
#import <TargetConditionals.h>
#import <UIKit/UIKit.h>

static NSString *const TriggerEvent = @"BuglessTrigger";
static NSString *const ShakeMode = @"shake";
static NSString *const ScreenshotMode = @"screenshot";
#if TARGET_OS_SIMULATOR
static NSString *const SimulatedShake = @"ZeroBugsSimulatorShake";
#endif

@interface BuglessTriggers : RCTEventEmitter <RCTBridgeModule>
@property(nonatomic, strong) CMMotionManager *motion;
@property(nonatomic, strong) NSMutableDictionary<NSString *, NSString *> *subscriptions;
@property(nonatomic) BOOL aboveThreshold;
@property(nonatomic) BOOL watchingScreenshots;
#if TARGET_OS_SIMULATOR
@property(nonatomic) BOOL watchingSimulatorShake;
#endif
@property(nonatomic) CFTimeInterval lastPeak;
@property(nonatomic) NSUInteger motionGeneration;
@end

@implementation BuglessTriggers

RCT_EXPORT_MODULE(BuglessTriggers)

+ (BOOL)requiresMainQueueSetup
{
  return YES;
}

- (dispatch_queue_t)methodQueue
{
  return dispatch_get_main_queue();
}

- (instancetype)init
{
  if ((self = [super init])) {
    _subscriptions = [NSMutableDictionary new];
    _motion = [CMMotionManager new];
    _motion.accelerometerUpdateInterval = 0.04;
  }
  return self;
}

- (NSArray<NSString *> *)supportedEvents
{
  return @[ TriggerEvent ];
}

- (void)startObserving
{
  NSNotificationCenter *center = NSNotificationCenter.defaultCenter;
  [center addObserver:self selector:@selector(updateListeners)
                 name:UIApplicationDidBecomeActiveNotification object:nil];
  [center addObserver:self selector:@selector(pauseListeners)
                 name:UIApplicationWillResignActiveNotification object:nil];
}

- (void)stopObserving
{
  [NSNotificationCenter.defaultCenter removeObserver:self];
  [self.subscriptions removeAllObjects];
  [self pauseListeners];
}


#if TARGET_OS_SIMULATOR
- (BOOL)supportsSimulatorShake
{
  return [[NSBundle.mainBundle objectForInfoDictionaryKey:@"ZeroBugsSimulatorShakeRelay"] isEqual:@YES];
}

- (void)simulatorShake
{
  [self emitMode:ShakeMode];
}
#endif

- (NSString *)preferenceKey:(NSString *)mode
{
  // Keep the v0.1.0 key so upgrades retain the user’s preference.
  return [@"ZeroBugs.reportTrigger." stringByAppendingString:mode];
}

- (BOOL)isEnabled:(NSString *)mode
{
  return ![NSUserDefaults.standardUserDefaults objectForKey:[self preferenceKey:mode]] ||
      [NSUserDefaults.standardUserDefaults boolForKey:[self preferenceKey:mode]];
}

- (BOOL)supportsMode:(NSString *)mode
{
  if ([mode isEqualToString:ScreenshotMode]) return YES;
  if (![mode isEqualToString:ShakeMode]) return NO;
#if TARGET_OS_SIMULATOR
  return [self supportsSimulatorShake];
#else
  NSString *usage = [NSBundle.mainBundle objectForInfoDictionaryKey:@"NSMotionUsageDescription"];
  return [usage isKindOfClass:NSString.class] && usage.length > 0 && self.motion.isAccelerometerAvailable;
#endif
}

/// Supplies a per-upload UUID when the JavaScript host lacks Web Crypto.
RCT_EXPORT_METHOD(newSubmissionKey:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)
{
  resolve(NSUUID.UUID.UUIDString.lowercaseString);
}

RCT_EXPORT_METHOD(getPreference:(NSString *)mode
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(__unused RCTPromiseRejectBlock)reject)
{
  resolve(@{ @"supported" : @([self supportsMode:mode]), @"enabled" : @([self isEnabled:mode]) });
}

RCT_EXPORT_METHOD(setEnabled:(NSString *)mode enabled:(BOOL)enabled
                  resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject)
{
  if (![self supportsMode:mode]) {
    reject(@"unsupported_trigger", @"Report trigger is unavailable.", nil);
    return;
  }
  [NSUserDefaults.standardUserDefaults setBool:enabled forKey:[self preferenceKey:mode]];
  [self updateListeners];
  resolve(nil);
}

RCT_EXPORT_METHOD(start:(NSString *)mode subscription:(NSString *)subscription)
{
  if (![self supportsMode:mode]) return;
  self.subscriptions[subscription] = mode;
  [self updateListeners];
}

RCT_EXPORT_METHOD(stop:(NSString *)subscription)
{
  [self.subscriptions removeObjectForKey:subscription];
  [self updateListeners];
}

- (void)pauseListeners
{
  [self setWatching:NO forNotification:UIApplicationUserDidTakeScreenshotNotification
          selector:@selector(screenshot) currentlyWatching:self.watchingScreenshots];
  self.watchingScreenshots = NO;
#if TARGET_OS_SIMULATOR
  [self setWatching:NO forNotification:SimulatedShake
          selector:@selector(simulatorShake) currentlyWatching:self.watchingSimulatorShake];
  self.watchingSimulatorShake = NO;
#endif
  self.motionGeneration++;
  [self.motion stopAccelerometerUpdates];
  self.aboveThreshold = NO;
  self.lastPeak = 0;
}

- (void)setWatching:(BOOL)watch forNotification:(NSNotificationName)name
           selector:(SEL)selector currentlyWatching:(BOOL)watching
{
  if (watch == watching) return;
  NSNotificationCenter *center = NSNotificationCenter.defaultCenter;
  if (watch) {
    [center addObserver:self selector:selector name:name object:nil];
  } else {
    [center removeObserver:self name:name object:nil];
  }
}

- (void)updateListeners
{
  if (UIApplication.sharedApplication.applicationState != UIApplicationStateActive) {
    [self pauseListeners];
    return;
  }

  NSArray<NSString *> *modes = self.subscriptions.allValues;
  const BOOL wantsScreenshots = [modes containsObject:ScreenshotMode] && [self isEnabled:ScreenshotMode];
  [self setWatching:wantsScreenshots forNotification:UIApplicationUserDidTakeScreenshotNotification
          selector:@selector(screenshot) currentlyWatching:self.watchingScreenshots];
  self.watchingScreenshots = wantsScreenshots;

  const BOOL wantsShake = [modes containsObject:ShakeMode] && [self isEnabled:ShakeMode];
#if TARGET_OS_SIMULATOR
  const BOOL wantsRelay = wantsShake && [self supportsSimulatorShake];
  [self setWatching:wantsRelay forNotification:SimulatedShake
          selector:@selector(simulatorShake) currentlyWatching:self.watchingSimulatorShake];
  self.watchingSimulatorShake = wantsRelay;
#endif
  if (!wantsShake) {
    self.motionGeneration++;
    [self.motion stopAccelerometerUpdates];
    self.aboveThreshold = NO;
    self.lastPeak = 0;
    return;
  }
  if (!self.motion.accelerometerAvailable || self.motion.accelerometerActive) return;
  const NSUInteger generation = ++self.motionGeneration;
  __weak BuglessTriggers *weakSelf = self;
  [self.motion startAccelerometerUpdatesToQueue:NSOperationQueue.mainQueue
      withHandler:^(CMAccelerometerData *data, NSError *error) {
    BuglessTriggers *current = weakSelf;
    if (data && !error && current.motionGeneration == generation) {
      [current detectorSample:data.acceleration timestamp:data.timestamp];
    }
  }];
}

- (void)detectorSample:(CMAcceleration)sample timestamp:(CFTimeInterval)timestamp
{
  const double squared = sample.x * sample.x + sample.y * sample.y + sample.z * sample.z;
  if (squared < 2.25) {
    self.aboveThreshold = NO;
    return;
  }
  if (self.aboveThreshold || squared < 4.84) return;
  self.aboveThreshold = YES;
  const CFTimeInterval interval = timestamp - self.lastPeak;
  if (self.lastPeak > 0 && interval >= 0.07 && interval <= 0.6) {
    self.lastPeak = 0;
    [self emitMode:ShakeMode];
  } else if (self.lastPeak == 0 || interval >= 0.07) {
    self.lastPeak = timestamp;
  }
}

- (void)screenshot
{
  [self emitMode:ScreenshotMode];
}

- (void)emitMode:(NSString *)mode
{
  if (UIApplication.sharedApplication.applicationState != UIApplicationStateActive ||
      ![self isEnabled:mode]) return;
  [self.subscriptions enumerateKeysAndObjectsUsingBlock:^(NSString *key, NSString *value, BOOL *stop) {
    if ([value isEqualToString:mode]) {
      [self sendEventWithName:TriggerEvent body:@{ @"mode" : mode, @"subscription" : key }];
    }
  }];
}

@end
