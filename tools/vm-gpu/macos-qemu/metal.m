#import <Metal/Metal.h>
#include <pthread.h>
#include <CoreVideo/CoreVideo.h>
#include "encoder.h"

static id<MTLDevice> gpu;
static id<MTLCommandQueue> queue;
static id<MTLComputePipelineState> pipeline;

static void init_pipeline(void) {
    gpu = MTLCreateSystemDefaultDevice();
    NSError *error = nil;
    NSString *source =
        @"#include <metal_stdlib>\n"
         "using namespace metal;\n"
         "kernel void convert(texture2d<float, access::read> src [[texture(0)]],\n"
         "                    texture2d<float, access::write> y [[texture(1)]],\n"
         "                    texture2d<float, access::write> uv [[texture(2)]],\n"
         "                    uint2 p [[thread_position_in_grid]]) {\n"
         "    const float3 weights = float3(0.2126, 0.7152, 0.0722);\n"
         "    float3 c = 0;\n"
         "    for (uint i = 0; i < 4; ++i) {\n"
         "        uint2 q = 2 * p + uint2(i % 2, i / 2);\n"
         "        float3 rgb = src.read(q).rgb;\n"
         "        c += rgb;\n"
         "        y.write(float4((16 + 219 * dot(rgb, weights)) / 255), q);\n"
         "    }\n"
         "    c *= 0.25;\n"
         "    float2 chroma = (128 + 224 * (c.br - dot(c, weights)) / float2(1.8556, 1.5748)) / 255;\n"
         "    uv.write(float4(chroma, 0, 1), p);\n"
         "}";
    id<MTLLibrary> lib = [gpu newLibraryWithSource:source options:nil error:&error];
    if (!lib) {
        NSLog(@"%@", error);
        return;
    }
    pipeline = [gpu newComputePipelineStateWithFunction:[lib newFunctionWithName:@"convert"] error:&error];
    queue = [gpu newCommandQueue];
}

static id<MTLTexture> tex(CVPixelBufferRef b, MTLPixelFormat fmt, int plane, BOOL read) {
    IOSurfaceRef surf = CVPixelBufferGetIOSurface(b);
    MTLTextureDescriptor *d =
        [MTLTextureDescriptor texture2DDescriptorWithPixelFormat:fmt
                                                           width:CVPixelBufferGetWidth(b) >> plane
                                                          height:CVPixelBufferGetHeight(b) >> plane
                                                       mipmapped:NO];
    d.storageMode = MTLStorageModeShared;
    d.usage = read ? MTLTextureUsageShaderRead : MTLTextureUsageShaderWrite;
    return [gpu newTextureWithDescriptor:d iosurface:surf plane:plane];
}

int apv_convert(CVPixelBufferRef in, CVPixelBufferRef dst) {
    @autoreleasepool {
        static pthread_once_t once = PTHREAD_ONCE_INIT;
        pthread_once(&once, init_pipeline);
        if (!pipeline || !queue)
            return -1;
        if (!CVPixelBufferGetIOSurface(dst) || CVPixelBufferGetPlaneCount(dst) != 2)
            return -1;
        id<MTLTexture> rgba = tex(in, MTLPixelFormatBGRA8Unorm, 0, YES),
                       y = tex(dst, MTLPixelFormatR8Unorm, 0, NO),
                       uv = tex(dst, MTLPixelFormatRG8Unorm, 1, NO);
        if (!rgba || !y || !uv)
            return -1;
        id<MTLCommandBuffer> cmd = [queue commandBuffer];
        id<MTLComputeCommandEncoder> enc = [cmd computeCommandEncoder];
        if (!enc)
            return -1;
        [enc setComputePipelineState:pipeline];
        [enc setTexture:rgba atIndex:0];
        [enc setTexture:y atIndex:1];
        [enc setTexture:uv atIndex:2];
        [enc dispatchThreads:MTLSizeMake(uv.width, uv.height, 1)
            threadsPerThreadgroup:MTLSizeMake(16, 16, 1)];
        [enc endEncoding];
        [cmd commit];
        [cmd waitUntilCompleted];
        return cmd.status != MTLCommandBufferStatusCompleted;
    }
}

void apv_keep_awake(void) {
    @autoreleasepool {
        (void)CFBridgingRetain([NSProcessInfo.processInfo
            beginActivityWithOptions:NSActivityUserInitiatedAllowingIdleSystemSleep | NSActivityLatencyCritical
                              reason:@"runs a virtual machine"]);
    }
}
