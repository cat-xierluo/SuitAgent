#import <Foundation/Foundation.h>
#import <UserNotifications/UserNotifications.h>
#import <dispatch/dispatch.h>
#include <stdlib.h>
#include <string.h>

// Every completion owns its box, even if the waiting caller times out.
@interface SANBox : NSObject
@property(nonatomic, strong) id value;
@property(nonatomic, strong) NSError *error;
@end
@implementation SANBox
@end

static NSString *const SANPrefix = @"suitagent.reminder.";
static BOOL SANWait(dispatch_semaphore_t sem, int seconds) {
    return dispatch_semaphore_wait(sem, dispatch_time(DISPATCH_TIME_NOW, (int64_t)seconds * NSEC_PER_SEC)) == 0;
}
static NSDictionary *SANError(NSString *message) { return @{ @"error": message }; }
static NSDictionary *SANState(NSString *state, NSString *reason) {
    return reason ? @{ @"state": state, @"reason": reason } : @{ @"state": state };
}
static NSDictionary *SANSettings(UNUserNotificationCenter *center, UNNotificationSettings **out) {
    dispatch_semaphore_t sem = dispatch_semaphore_create(0);
    SANBox *box = [SANBox new];
    [center getNotificationSettingsWithCompletionHandler:^(UNNotificationSettings *settings) {
        box.value = settings;
        dispatch_semaphore_signal(sem);
    }];
    if (!SANWait(sem, 15)) return SANError(@"notification settings timed out");
    if (!box.value) return SANError(@"notification settings unavailable");
    *out = box.value;
    return nil;
}
static NSDictionary *SANPending(UNUserNotificationCenter *center, NSArray<UNNotificationRequest *> **out) {
    dispatch_semaphore_t sem = dispatch_semaphore_create(0);
    SANBox *box = [SANBox new];
    [center getPendingNotificationRequestsWithCompletionHandler:^(NSArray<UNNotificationRequest *> *requests) {
        box.value = requests;
        dispatch_semaphore_signal(sem);
    }];
    if (!SANWait(sem, 15)) return SANError(@"pending notifications timed out; outcome may be unknown");
    if (!box.value) return SANError(@"pending notifications unavailable");
    *out = box.value;
    return nil;
}
static NSDictionary *SANRunWithCenter(UNUserNotificationCenter *center, NSString *op, NSString *identifier, int64_t unixSeconds) {
    if ([op isEqualToString:@"list"]) {
        NSArray<UNNotificationRequest *> *pending = nil;
        NSDictionary *failure = SANPending(center, &pending);
        if (failure) return failure;
        NSMutableArray *ids = [NSMutableArray array];
        for (UNNotificationRequest *request in pending) {
            if ([request.identifier hasPrefix:SANPrefix]) [ids addObject:[request.identifier substringFromIndex:SANPrefix.length]];
        }
        [ids sortUsingSelector:@selector(compare:)];
        return @{ @"ids": ids };
    }
    NSString *key = [SANPrefix stringByAppendingString:identifier];
    if ([op isEqualToString:@"cancel"]) {
        [center removePendingNotificationRequestsWithIdentifiers:@[key]];
        // Verify rather than claiming cancellation merely because a void API was invoked.
        NSArray<UNNotificationRequest *> *pending = nil;
        NSDictionary *failure = SANPending(center, &pending);
        if (failure) return failure;
        for (UNNotificationRequest *request in pending) {
            if ([request.identifier isEqualToString:key]) return SANError(@"cancellation not confirmed; reconcile pending notifications");
        }
        return @{ @"state": @"cancelled", @"id": identifier };
    }
    UNNotificationSettings *settings = nil;
    NSDictionary *failure = SANSettings(center, &settings);
    if (failure) return failure;
    if ([op isEqualToString:@"schedule"] && settings.authorizationStatus == UNAuthorizationStatusNotDetermined) {
        dispatch_semaphore_t sem = dispatch_semaphore_create(0);
        SANBox *box = [SANBox new];
        [center requestAuthorizationWithOptions:UNAuthorizationOptionAlert
                             completionHandler:^(BOOL granted, NSError *error) {
            box.value = @(granted); box.error = error; dispatch_semaphore_signal(sem);
        }];
        if (!SANWait(sem, 120)) return SANError(@"notification authorization timed out; no schedule was submitted");
        if (box.error) return SANError([NSString stringWithFormat:@"authorization failed: %@", box.error.localizedDescription]);
        if (![box.value boolValue]) return SANState(@"denied", @"authorization_denied");
        failure = SANSettings(center, &settings);
        if (failure) return failure;
    }
    if (settings.authorizationStatus == UNAuthorizationStatusNotDetermined) return SANState(@"unavailable", @"authorization_not_requested");
    if (settings.authorizationStatus == UNAuthorizationStatusDenied || settings.alertSetting == UNNotificationSettingDisabled)
        return SANState(@"denied", @"notifications_or_alerts_disabled");
    if (settings.authorizationStatus != UNAuthorizationStatusAuthorized)
        return SANState(@"unavailable", @"authorization_not_fully_granted");
    if (settings.alertSetting != UNNotificationSettingEnabled)
        return SANState(@"unavailable", @"alerts_not_supported");
    if ([op isEqualToString:@"status"]) return SANState(@"available", nil);
    if (![op isEqualToString:@"schedule"]) return SANError(@"unknown native notification operation");

    // UTC components pin the instant obtained from the caller's local wall time.
    NSCalendar *calendar = [[NSCalendar alloc] initWithCalendarIdentifier:NSCalendarIdentifierGregorian];
    calendar.timeZone = [NSTimeZone timeZoneForSecondsFromGMT:0];
    NSDate *date = [NSDate dateWithTimeIntervalSince1970:(NSTimeInterval)unixSeconds];
    if ([date timeIntervalSinceNow] <= 0) return SANError(@"at must still be in the future");
    NSDateComponents *components = [calendar components:(NSCalendarUnitYear | NSCalendarUnitMonth | NSCalendarUnitDay | NSCalendarUnitHour | NSCalendarUnitMinute | NSCalendarUnitSecond) fromDate:date];
    components.timeZone = calendar.timeZone;
    UNMutableNotificationContent *content = [UNMutableNotificationContent new];
    content.title = @"SuitAgent 提醒";
    content.body = @"您有一项待处理的提醒。";
    UNCalendarNotificationTrigger *trigger = [UNCalendarNotificationTrigger triggerWithDateMatchingComponents:components repeats:NO];
    UNNotificationRequest *request = [UNNotificationRequest requestWithIdentifier:key content:content trigger:trigger];
    dispatch_semaphore_t sem = dispatch_semaphore_create(0);
    SANBox *box = [SANBox new];
    [center addNotificationRequest:request withCompletionHandler:^(NSError *error) {
        box.error = error; dispatch_semaphore_signal(sem);
    }];
    if (!SANWait(sem, 15)) return SANError(@"schedule timed out; outcome unknown, reconcile pending notifications");
    if (box.error) return SANError([NSString stringWithFormat:@"schedule failed: %@", box.error.localizedDescription]);
    return @{ @"state": @"scheduled", @"id": identifier };
}

static NSDictionary *SANRun(NSString *op, NSString *identifier, int64_t unixSeconds) {
    // A CLI process must have the same application identity as the desktop process.
    if (![[NSBundle mainBundle] bundleIdentifier]) {
        if ([op isEqualToString:@"list"]) return SANError(@"notification application identity unavailable; pending list unknown");
        return SANState(@"unavailable", @"application_identity_missing");
    }
    if ([NSThread isMainThread]) {
        if ([op isEqualToString:@"list"]) return SANError(@"notification dispatch must run on a background thread");
        return SANState(@"unavailable", @"background_thread_required");
    }
    return SANRunWithCenter([UNUserNotificationCenter currentNotificationCenter], op, identifier, unixSeconds);
}

char *suitagent_notification(const char *op, const char *id, int64_t unixSeconds) {
    @autoreleasepool {
        NSDictionary *result;
        @try {
            result = SANRun([NSString stringWithUTF8String:op], [NSString stringWithUTF8String:id], unixSeconds);
        } @catch (NSException *exception) {
            result = SANError([NSString stringWithFormat:@"notification system unavailable: %@", exception.reason ?: @"unknown error"]);
        }
        NSData *data = [NSJSONSerialization dataWithJSONObject:result options:0 error:nil];
        return data ? strdup([[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding].UTF8String) : NULL;
    }
}
void suitagent_notification_free(char *result) { free(result); }
