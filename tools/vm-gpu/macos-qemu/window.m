// QEMU's only display here with OpenGL is a window of its own. It is needed to draw with and
// not to be seen: it never comes on screen, and the process is no application to the Dock.
#import <ApplicationServices/ApplicationServices.h>
#import <Cocoa/Cocoa.h>
#import <objc/runtime.h>

static OSStatus stay_in_background(const ProcessSerialNumber *process, ProcessApplicationTransformState to) {
    (void)process, (void)to;
    return noErr;
}

__attribute__((used, section("__DATA,__interpose"))) static const struct {
    const void *ours, *theirs;
} INTERPOSED = {(const void *)stay_in_background, (const void *)TransformProcessType};

static void replace(Class class, SEL selector, id block) {
    Method method = class_getInstanceMethod(class, selector);
    method_setImplementation(method, imp_implementationWithBlock(block));
}

__attribute__((constructor)) static void hide(void) {
    @autoreleasepool {
        void (^nothing)(id, id) = ^(id window, id sender) {
        };
        replace(NSWindow.class, @selector(makeKeyAndOrderFront:), nothing);
        replace(NSWindow.class, @selector(orderFront:), nothing);
        replace(NSWindow.class, @selector(toggleFullScreen:), nothing);
        replace(NSWindow.class, @selector(orderFrontRegardless), ^(id window) {
        });
        replace(NSWindow.class, @selector(orderWindow:relativeTo:),
                ^(id window, NSWindowOrderingMode place, NSInteger other) {
                });
        replace(NSApplication.class, @selector(setActivationPolicy:),
                ^BOOL(id application, NSApplicationActivationPolicy policy) {
                  return YES;
                });
        // macOS slows down a process that shows nothing.
        static id activity;
        activity = [NSProcessInfo.processInfo
            beginActivityWithOptions:NSActivityUserInitiatedAllowingIdleSystemSleep | NSActivityLatencyCritical
                              reason:@"runs a virtual machine"];
    }
}
