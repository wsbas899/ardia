#import <AppKit/AppKit.h>
#import <mach/mach_time.h>
#import <objc/runtime.h>
#import <stdio.h>
#import <sys/time.h>

static FILE *out;
static IMP original;
static int made;

static double host(void) {
  static mach_timebase_info_data_t base;
  if (!base.denom) mach_timebase_info(&base);
  return (double)mach_absolute_time() * base.numer / base.denom / 1e6;
}

static double wall(void) {
  struct timeval now;
  gettimeofday(&now, NULL);
  return now.tv_sec * 1000.0 + now.tv_usec / 1000.0;
}

static id made_glass(id self, SEL _cmd, NSRect frame) {
  double from = host(), at = wall();
  int number = ++made;
  id view = ((id(*)(id, SEL, NSRect))original)(self, _cmd, frame);
  double init = host() - from;
  CFRunLoopPerformBlock(CFRunLoopGetMain(), kCFRunLoopCommonModes, ^{
    fprintf(out, "%.3f glass %d %.0fx%.0f init %.3f until_turn_end %.3f\n", at, number, frame.size.width, frame.size.height, init, host() - from);
    fflush(out);
  });
  return view;
}

__attribute__((constructor)) static void start(void) {
  const char *path = getenv("W2_GLASS_LOG");
  const char *name = getprogname();
  if (!path || !name || strcmp(name, "ardia") != 0) return;
  Class glass = NSClassFromString(@"NSGlassEffectView");
  out = fopen(path, "a");
  if (!out) return;
  fprintf(out, "%.3f loaded glass_class %d\n", wall(), glass != Nil);
  fflush(out);
  if (!glass) return;
  SEL what = @selector(initWithFrame:);
  Method method = class_getInstanceMethod(glass, what);
  original = method_getImplementation(method);
  if (!class_addMethod(glass, what, (IMP)made_glass, method_getTypeEncoding(method))) method_setImplementation(method, (IMP)made_glass);
}
