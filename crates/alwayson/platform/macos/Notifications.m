// Notification Center needs a real app bundle. Keep notification content off the command line.
#import <Cocoa/Cocoa.h>
#import <UserNotifications/UserNotifications.h>

static void finish(const char *message, int status) {
    puts(message);
    fflush(stdout);
    exit(status);
}
int main(int argc, char **argv) {
    @autoreleasepool {
        if (argc != 2) return 1;
        NSString *op = @(argv[1]);
        [NSApplication sharedApplication];
        UNUserNotificationCenter *center = UNUserNotificationCenter.currentNotificationCenter;
        if ([op isEqual:@"status"]) {
            [center getNotificationSettingsWithCompletionHandler:^(UNNotificationSettings *settings) {
                switch (settings.authorizationStatus) {
                    case UNAuthorizationStatusAuthorized: finish("Allowed", 0); break;
                    case UNAuthorizationStatusNotDetermined: finish("Not requested", 0); break;
                    default: finish("Review in Settings", 0); break;
                }
            }];
        } else {
            NSData *input = [NSFileHandle.fileHandleWithStandardInput readDataToEndOfFile];
            NSDictionary *payload = [NSJSONSerialization JSONObjectWithData:input options:0 error:nil];
            [center requestAuthorizationWithOptions:UNAuthorizationOptionAlert | UNAuthorizationOptionSound
                completionHandler:^(BOOL allowed, NSError *error) {
                if (!allowed) finish("Allow AlwaysOn Notifications in System Settings → Notifications on the Mac.", 1);
                if ([op isEqual:@"request"]) finish("Allowed", 0);
                UNMutableNotificationContent *content = [UNMutableNotificationContent new];
                content.title = payload[@"title"] ?: @"AlwaysOn";
                content.body = payload[@"body"] ?: @"";
                content.sound = UNNotificationSound.defaultSound;
                UNNotificationRequest *request = [UNNotificationRequest requestWithIdentifier:NSUUID.UUID.UUIDString content:content trigger:nil];
                [center addNotificationRequest:request withCompletionHandler:^(NSError *e) {
                    if (e) finish(e.localizedDescription.UTF8String, 1);
                    finish("Submitted", 0);
                }];
            }];
        }
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 60 * NSEC_PER_SEC),dispatch_get_main_queue(), ^{finish("Mac notification permission timed out", 1);});
        [NSApp run];
    }
    return 0;
}
