#import <Cocoa/Cocoa.h>
#import <ApplicationServices/ApplicationServices.h>
#import <AVFoundation/AVFoundation.h>
#import <CoreBluetooth/CoreBluetooth.h>
#import <CoreLocation/CoreLocation.h>

// Called by the actual LaunchAgent so TCC grants access to the same process that uses it.
// 0 = not requested, 1 = allowed, 2 = review in Settings, 3 = launch the target first.
int ao_permission(const char *key, bool ask) {
    @autoreleasepool {
        NSString *name = @(key);
        if ([name isEqual:@"camera"] || [name isEqual:@"microphone"]) {
            AVMediaType type = [name isEqual:@"camera"] ? AVMediaTypeVideo : AVMediaTypeAudio;
            AVAuthorizationStatus status = [AVCaptureDevice authorizationStatusForMediaType:type];
            if (ask && status == AVAuthorizationStatusNotDetermined) {
                dispatch_semaphore_t sem = dispatch_semaphore_create(0);
                [AVCaptureDevice requestAccessForMediaType:type completionHandler:^(BOOL granted){dispatch_semaphore_signal(sem);}];
                dispatch_semaphore_wait(sem, dispatch_time(DISPATCH_TIME_NOW, 60*NSEC_PER_SEC));
                status = [AVCaptureDevice authorizationStatusForMediaType:type];
            }
            return status == AVAuthorizationStatusAuthorized ? 1 : status == AVAuthorizationStatusNotDetermined ? 0 : 2;
        }
        if ([name isEqual:@"screen"]) return CGPreflightScreenCaptureAccess() || (ask && CGRequestScreenCaptureAccess()) ? 1 : 2;
        if ([name isEqual:@"accessibility"]) {
            NSDictionary *options = @{(__bridge NSString *)kAXTrustedCheckOptionPrompt: @(ask)};
            return AXIsProcessTrustedWithOptions((__bridge CFDictionaryRef)options) ? 1 : 2;
        }
        if ([name isEqual:@"bluetooth"]) {
            static CBCentralManager *manager;
            if (ask && CBManager.authorization == CBManagerAuthorizationNotDetermined) {
                static dispatch_once_t once;
                dispatch_once(&once, ^{manager = [[CBCentralManager alloc] initWithDelegate:nil queue:dispatch_queue_create("ao.bluetooth", DISPATCH_QUEUE_SERIAL) options:@{CBCentralManagerOptionShowPowerAlertKey:@NO}];});
            }
            return CBManager.authorization == CBManagerAuthorizationAllowedAlways ? 1 : CBManager.authorization == CBManagerAuthorizationNotDetermined ? 0 : 2;
        }
        if ([name isEqual:@"location"]) {
            CLLocationManager *manager = [CLLocationManager new];
            if (ask && manager.authorizationStatus == kCLAuthorizationStatusNotDetermined) {
                [manager requestWhenInUseAuthorization];
                NSDate *deadline = [NSDate dateWithTimeIntervalSinceNow:45];
                while (manager.authorizationStatus == kCLAuthorizationStatusNotDetermined && deadline.timeIntervalSinceNow > 0)
                    [NSRunLoop.currentRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.25]];
            }
            CLAuthorizationStatus s = manager.authorizationStatus;
            return s == kCLAuthorizationStatusAuthorizedAlways ? 1 : s == kCLAuthorizationStatusNotDetermined ? 0 : 2;
        }
        NSString *bundle = @{@"spotify":@"com.spotify.client", @"music":@"com.apple.Music", @"events":@"com.apple.systemevents", @"finder":@"com.apple.finder"}[name];
        if (bundle) {
            NSAppleEventDescriptor *target = [NSAppleEventDescriptor descriptorWithBundleIdentifier:bundle];
            OSStatus status = AEDeterminePermissionToAutomateTarget(target.aeDesc, typeWildCard, typeWildCard, ask);
            if (status == procNotFound) return 3;
            return status == noErr ? 1 : status == errAEEventWouldRequireUserConsent ? 0 : 2;
        }
        return 2;
    }
}
