// Isolated in-process fake: this never calls UNUserNotificationCenter.current().
#import "../src/macos.m"

@interface FakeSettings : NSObject
@property UNAuthorizationStatus authorizationStatus;
@property UNNotificationSetting alertSetting;
@end
@implementation FakeSettings
@end
@interface FakeCenter : NSObject
@property(nonatomic, strong) FakeSettings *settings;
@property(nonatomic, strong) NSMutableArray<UNNotificationRequest *> *pending;
@property int prompts;
@property BOOL grants;
@property BOOL failAdd;
@end
@implementation FakeCenter
- (instancetype)init { if ((self = [super init])) { _settings=[FakeSettings new]; _pending=[NSMutableArray array]; _settings.alertSetting=UNNotificationSettingEnabled; _grants=YES; } return self; }
- (void)getNotificationSettingsWithCompletionHandler:(void (^)(UNNotificationSettings *))handler { handler((UNNotificationSettings *)(id)self.settings); }
- (void)getPendingNotificationRequestsWithCompletionHandler:(void (^)(NSArray<UNNotificationRequest *> *))handler { handler([self.pending copy]); }
- (void)requestAuthorizationWithOptions:(UNAuthorizationOptions)options completionHandler:(void (^)(BOOL, NSError *))handler {
    NSCAssert(options == UNAuthorizationOptionAlert, @"only request alert"); self.prompts++;
    self.settings.authorizationStatus = self.grants ? UNAuthorizationStatusAuthorized : UNAuthorizationStatusDenied;
    handler(self.grants, nil);
}
- (void)addNotificationRequest:(UNNotificationRequest *)request withCompletionHandler:(void (^)(NSError *))handler {
    if (self.failAdd) { handler([NSError errorWithDomain:@"fake" code:1 userInfo:nil]); return; }
    [self removePendingNotificationRequestsWithIdentifiers:@[request.identifier]]; [self.pending addObject:request]; handler(nil);
}
- (void)removePendingNotificationRequestsWithIdentifiers:(NSArray<NSString *> *)ids {
    NSIndexSet *indexes = [self.pending indexesOfObjectsPassingTest:^BOOL(UNNotificationRequest *item, NSUInteger idx, BOOL *stop) { return [ids containsObject:item.identifier]; }];
    [self.pending removeObjectsAtIndexes:indexes];
}
@end
static NSDictionary *call(FakeCenter *center, NSString *op, NSString *identifier, int64_t when) {
    return SANRunWithCenter((UNUserNotificationCenter *)(id)center, op, identifier, when);
}
int main(void) { @autoreleasepool {
    if ([[NSBundle mainBundle] bundleIdentifier] == nil) {
        NSCAssert([SANRun(@"status", @"", 0)[@"reason"] isEqual:@"application_identity_missing"], @"unbundled process must not access system center");
        NSCAssert(SANRun(@"list", @"", 0)[@"error"] != nil, @"unbundled list must not pretend empty");
    }
    FakeCenter *c = [FakeCenter new];
    int64_t future = (int64_t)[NSDate date].timeIntervalSince1970 + 7200;
    NSCAssert([call(c,@"status",@"",0)[@"reason"] isEqual:@"authorization_not_requested"], @"status reports no authorization");
    NSCAssert(c.prompts == 0, @"status must not prompt");
    NSCAssert([call(c,@"schedule",@"a",future)[@"state"] isEqual:@"scheduled"], @"schedule failed");
    NSCAssert(c.prompts == 1 && c.pending.count == 1, @"prompt and add once");
    NSCAssert([call(c,@"schedule",@"a",future+3600)[@"state"] isEqual:@"scheduled"], @"replace failed");
    NSCAssert(c.prompts == 1 && c.pending.count == 1, @"same id replaces");
    UNNotificationRequest *request = c.pending.firstObject;
    NSCAssert([request.content.body isEqual:@"您有一项待处理的提醒。"], @"generic lock-screen text");
    UNCalendarNotificationTrigger *trigger = (UNCalendarNotificationTrigger *)request.trigger;
    NSDate *actual = [trigger nextTriggerDate];
    NSCAssert(fabs(actual.timeIntervalSince1970 - (future+3600)) < 1, @"trigger instant must match supplied local-time conversion");
    NSCAssert([call(c,@"list",@"",0)[@"ids"] isEqual:@[@"a"]], @"list id");
    c.failAdd = YES;
    NSCAssert(call(c,@"schedule",@"a",future+7200)[@"error"] != nil, @"failure not reported");
    NSCAssert(c.pending.count == 1, @"failed replacement retained existing request");
    NSCAssert([call(c,@"cancel",@"a",0)[@"state"] isEqual:@"cancelled"] && c.pending.count == 0, @"cancel");
    FakeCenter *d = [FakeCenter new]; d.grants = NO;
    NSCAssert([call(d,@"schedule",@"a",future)[@"state"] isEqual:@"denied"] && d.pending.count == 0, @"deny");
    d.settings.authorizationStatus = UNAuthorizationStatusAuthorized; d.settings.alertSetting = UNNotificationSettingDisabled;
    NSCAssert([call(d,@"status",@"",0)[@"state"] isEqual:@"denied"], @"disabled alert");
    d.settings.alertSetting = UNNotificationSettingNotSupported;
    NSCAssert([call(d,@"status",@"",0)[@"reason"] isEqual:@"alerts_not_supported"], @"unsupported alerts");
    puts("native macOS adapter mock passed");
    return 0;
} }
