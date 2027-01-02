// The hardware encoder that the adapter's driver brings to Windows, whoever made it.
#include "encoder.h"
#include <codecapi.h>
#include <icodecapi.h>
#include <mfapi.h>
#include <mferror.h>
#include <mfidl.h>
#include <mftransform.h>
#include <stdlib.h>

// Missing from MinGW's headers.
HRESULT WINAPI MFTEnum2(GUID category, UINT32 flags, const MFT_REGISTER_TYPE_INFO *input,
                        const MFT_REGISTER_TYPE_INFO *output, IMFAttributes *attributes,
                        IMFActivate ***found, UINT32 *count);
static const GUID ENUM_ADAPTER = {
    0x1d39518c, 0xe220, 0x4da8, {0xa0, 0x7f, 0xba, 0x17, 0x25, 0x52, 0xd6, 0xb1}};

static const GUID RATE_CONTROL = {STATIC_CODECAPI_AVEncCommonRateControlMode};
static const GUID MEAN_BITRATE = {STATIC_CODECAPI_AVEncCommonMeanBitRate};
static const GUID QUALITY = {STATIC_CODECAPI_AVEncCommonQuality};
static const GUID LOW_LATENCY = {STATIC_CODECAPI_AVLowLatencyMode};
static const GUID GROUP_LENGTH = {STATIC_CODECAPI_AVEncMPVGOPSize};
static const GUID B_FRAMES = {STATIC_CODECAPI_AVEncMPVDefaultBPictureCount};
static const GUID FORCE_KEYFRAME = {STATIC_CODECAPI_AVEncVideoForceKeyFrame};

// What Media Foundation calls a codec, and the profiles to ask for, best first.
typedef struct {
    const GUID *format;
    UINT32 profiles[2];
} Kind;

static const Kind KINDS[] = {
    [H264] = {&MFVideoFormat_H264, {eAVEncH264VProfile_ConstrainedBase, eAVEncH264VProfile_Base}},
    [H265] = {&MFVideoFormat_HEVC, {eAVEncH265VProfile_Main_420_8}},
};

enum {
    // The encoder may still hold the picture before the one it is given.
    PICTURES = 3,
    ANSWER_WITHIN_MS = 1000,
    BEST_QUALITY = 80,
};

typedef struct {
    ID3D11Texture2D *texture;
    ID3D11VideoProcessorOutputView *view;
} Picture;

typedef struct {
    Encoder encoder;
    Settings settings;
    IMFTransform *transform;
    IMFMediaEventGenerator *events;
    ICodecAPI *controls;
    IMFDXGIDeviceManager *manager;
    // How many frames it asked for, and how many it has done.
    unsigned wanted, done;
    LONGLONG index;
    // From RGBA to the NV12 it takes.
    ID3D11VideoDevice *device;
    ID3D11VideoContext *context;
    ID3D11VideoProcessorEnumerator *formats;
    ID3D11VideoProcessor *processor;
    ID3D11VideoProcessorInputView *input;
    Picture pictures[PICTURES];
    unsigned char *packet;
    uint32_t capacity;
} MediaFoundation;

static bool failed(const char *what, HRESULT status) {
    fprintf(stderr, "APG4 Media Foundation %s failed: %lx\n", what, (unsigned long)status);
    return false;
}

#define TRY(call)                          \
    do {                                   \
        HRESULT status_ = (call);          \
        if (FAILED(status_))               \
            return failed(#call, status_); \
    } while (0)

#define RELEASE(type, object) \
    do {                      \
        if (object)           \
            type##_Release(object); \
        (object) = NULL;      \
    } while (0)

static bool activate(MediaFoundation *mf, LUID adapter) {
    IMFAttributes *attributes;
    TRY(MFCreateAttributes(&attributes, 1));
    IMFAttributes_SetBlob(attributes, &ENUM_ADAPTER, (const UINT8 *)&adapter, sizeof adapter);
    MFT_REGISTER_TYPE_INFO output = {MFMediaType_Video, *KINDS[mf->settings.codec].format};
    IMFActivate **found = NULL;
    UINT32 count = 0;
    HRESULT status = MFTEnum2(MFT_CATEGORY_VIDEO_ENCODER, MFT_ENUM_FLAG_HARDWARE | MFT_ENUM_FLAG_SORTANDFILTER,
                              NULL, &output, attributes, &found, &count);
    IMFAttributes_Release(attributes);
    TRY(status);
    for (UINT32 i = 0; i < count; ++i) {
        if (!mf->transform)
            IMFActivate_ActivateObject(found[i], &IID_IMFTransform, (void **)&mf->transform);
        IMFActivate_Release(found[i]);
    }
    CoTaskMemFree(found);
    return mf->transform || failed("looking for a hardware encoder", MF_E_NOT_FOUND);
}

static bool unlock(MediaFoundation *mf, const Gpu *gpu) {
    IMFAttributes *attributes;
    TRY(IMFTransform_GetAttributes(mf->transform, &attributes));
    HRESULT status = IMFAttributes_SetUINT32(attributes, &MF_TRANSFORM_ASYNC_UNLOCK, TRUE);
    IMFAttributes_SetUINT32(attributes, &MF_LOW_LATENCY, TRUE);
    IMFAttributes_Release(attributes);
    TRY(status);
    UINT token;
    TRY(MFCreateDXGIDeviceManager(&token, &mf->manager));
    TRY(IMFDXGIDeviceManager_ResetDevice(mf->manager, (IUnknown *)gpu->device, token));
    TRY(IMFTransform_ProcessMessage(mf->transform, MFT_MESSAGE_SET_D3D_MANAGER, (ULONG_PTR)mf->manager));
    TRY(IMFTransform_QueryInterface(mf->transform, &IID_IMFMediaEventGenerator, (void **)&mf->events));
    TRY(IMFTransform_QueryInterface(mf->transform, &IID_ICodecAPI, (void **)&mf->controls));
    return true;
}

static bool control(MediaFoundation *mf, const GUID *what, UINT32 number) {
    VARIANT value = {.vt = VT_UI4, .ulVal = number};
    return SUCCEEDED(ICodecAPI_SetValue(mf->controls, what, &value));
}

static bool turn_on(MediaFoundation *mf, const GUID *what) {
    VARIANT value = {.vt = VT_BOOL, .boolVal = VARIANT_TRUE};
    return SUCCEEDED(ICodecAPI_SetValue(mf->controls, what, &value));
}

static uint32_t kbps(const Settings *settings) {
    return settings->kbps ? settings->kbps : best_kbps(settings);
}

static bool at_bitrate(MediaFoundation *mf) {
    return control(mf, &RATE_CONTROL, eAVEncCommonRateControlMode_CBR) &&
           control(mf, &MEAN_BITRATE, kbps(&mf->settings) * 1000);
}

static bool at_best(MediaFoundation *mf) {
    return control(mf, &RATE_CONTROL, eAVEncCommonRateControlMode_Quality) &&
           control(mf, &QUALITY, BEST_QUALITY);
}

static bool configure(MediaFoundation *mf) {
    // Drivers know different ones of these, and do without them as they are asked to here.
    turn_on(mf, &LOW_LATENCY);
    control(mf, &B_FRAMES, 0);
    control(mf, &GROUP_LENGTH, 0x7fffffff);
    bool rate = (!mf->settings.kbps && at_best(mf)) || at_bitrate(mf);
    return rate || failed("setting the rate", E_FAIL);
}

static IMFMediaType *make_type(const Settings *settings, const GUID *format) {
    IMFMediaType *type;
    if (FAILED(MFCreateMediaType(&type)))
        return NULL;
    IMFMediaType_SetGUID(type, &MF_MT_MAJOR_TYPE, &MFMediaType_Video);
    IMFMediaType_SetGUID(type, &MF_MT_SUBTYPE, format);
    IMFMediaType_SetUINT64(type, &MF_MT_FRAME_SIZE, (UINT64)settings->width << 32 | settings->height);
    IMFMediaType_SetUINT64(type, &MF_MT_FRAME_RATE, (UINT64)settings->fps << 32 | 1);
    IMFMediaType_SetUINT64(type, &MF_MT_PIXEL_ASPECT_RATIO, (UINT64)1 << 32 | 1);
    IMFMediaType_SetUINT32(type, &MF_MT_INTERLACE_MODE, MFVideoInterlace_Progressive);
    IMFMediaType_SetUINT32(type, &MF_MT_VIDEO_PRIMARIES, MFVideoPrimaries_BT709);
    IMFMediaType_SetUINT32(type, &MF_MT_TRANSFER_FUNCTION, MFVideoTransFunc_709);
    IMFMediaType_SetUINT32(type, &MF_MT_YUV_MATRIX, MFVideoTransferMatrix_BT709);
    IMFMediaType_SetUINT32(type, &MF_MT_VIDEO_NOMINAL_RANGE, MFNominalRange_16_235);
    return type;
}

static bool set_output(MediaFoundation *mf) {
    const Kind *kind = &KINDS[mf->settings.codec];
    IMFMediaType *type = make_type(&mf->settings, kind->format);
    if (!type)
        return false;
    IMFMediaType_SetUINT32(type, &MF_MT_AVG_BITRATE, kbps(&mf->settings) * 1000);
    HRESULT status = E_FAIL;
    for (unsigned i = 0; FAILED(status) && i < ARRAYSIZE(kind->profiles) && kind->profiles[i]; ++i) {
        IMFMediaType_SetUINT32(type, &MF_MT_MPEG2_PROFILE, kind->profiles[i]);
        status = IMFTransform_SetOutputType(mf->transform, 0, type, 0);
    }
    IMFMediaType_Release(type);
    TRY(status);
    return true;
}

static bool set_input(MediaFoundation *mf) {
    IMFMediaType *type = make_type(&mf->settings, &MFVideoFormat_NV12);
    if (!type)
        return false;
    HRESULT status = IMFTransform_SetInputType(mf->transform, 0, type, 0);
    IMFMediaType_Release(type);
    TRY(status);
    return true;
}

static bool make_picture(MediaFoundation *mf, const Gpu *gpu, Picture *picture) {
    D3D11_TEXTURE2D_DESC description = {
        .Width = mf->settings.width,
        .Height = mf->settings.height,
        .MipLevels = 1,
        .ArraySize = 1,
        .Format = DXGI_FORMAT_NV12,
        .SampleDesc.Count = 1,
        .BindFlags = D3D11_BIND_RENDER_TARGET | D3D11_BIND_VIDEO_ENCODER,
    };
    TRY(ID3D11Device_CreateTexture2D(gpu->device, &description, NULL, &picture->texture));
    D3D11_VIDEO_PROCESSOR_OUTPUT_VIEW_DESC view = {.ViewDimension = D3D11_VPOV_DIMENSION_TEXTURE2D};
    TRY(ID3D11VideoDevice_CreateVideoProcessorOutputView(mf->device, (ID3D11Resource *)picture->texture,
                                                         mf->formats, &view, &picture->view));
    return true;
}

static bool make_converter(MediaFoundation *mf, const Gpu *gpu, ID3D11Texture2D *input) {
    const Settings *settings = &mf->settings;
    TRY(ID3D11Device_QueryInterface(gpu->device, &IID_ID3D11VideoDevice, (void **)&mf->device));
    TRY(ID3D11DeviceContext_QueryInterface(gpu->context, &IID_ID3D11VideoContext, (void **)&mf->context));
    D3D11_VIDEO_PROCESSOR_CONTENT_DESC content = {
        .InputFrameFormat = D3D11_VIDEO_FRAME_FORMAT_PROGRESSIVE,
        .InputFrameRate = {settings->fps, 1},
        .InputWidth = settings->width,
        .InputHeight = settings->height,
        .OutputFrameRate = {settings->fps, 1},
        .OutputWidth = settings->width,
        .OutputHeight = settings->height,
        .Usage = D3D11_VIDEO_USAGE_OPTIMAL_SPEED,
    };
    TRY(ID3D11VideoDevice_CreateVideoProcessorEnumerator(mf->device, &content, &mf->formats));
    TRY(ID3D11VideoDevice_CreateVideoProcessor(mf->device, mf->formats, 0, &mf->processor));
    D3D11_VIDEO_PROCESSOR_INPUT_VIEW_DESC view = {.ViewDimension = D3D11_VPIV_DIMENSION_TEXTURE2D};
    TRY(ID3D11VideoDevice_CreateVideoProcessorInputView(mf->device, (ID3D11Resource *)input, mf->formats,
                                                        &view, &mf->input));
    for (unsigned i = 0; i < PICTURES; ++i)
        if (!make_picture(mf, gpu, &mf->pictures[i]))
            return false;
    D3D11_VIDEO_PROCESSOR_COLOR_SPACE full = {.RGB_Range = 0, .YCbCr_Matrix = 1, .Nominal_Range = 2};
    D3D11_VIDEO_PROCESSOR_COLOR_SPACE studio = {.RGB_Range = 1, .YCbCr_Matrix = 1, .Nominal_Range = 1};
    ID3D11VideoContext_VideoProcessorSetStreamColorSpace(mf->context, mf->processor, 0, &full);
    ID3D11VideoContext_VideoProcessorSetOutputColorSpace(mf->context, mf->processor, &studio);
    ID3D11VideoContext_VideoProcessorSetStreamAutoProcessingMode(mf->context, mf->processor, 0, FALSE);
    return true;
}

static bool start(MediaFoundation *mf, const Gpu *gpu, ID3D11Texture2D *input) {
    if (!activate(mf, gpu->adapter) || !unlock(mf, gpu) || !configure(mf) || !set_output(mf) ||
        !set_input(mf) || !make_converter(mf, gpu, input))
        return false;
    TRY(IMFTransform_ProcessMessage(mf->transform, MFT_MESSAGE_NOTIFY_BEGIN_STREAMING, 0));
    TRY(IMFTransform_ProcessMessage(mf->transform, MFT_MESSAGE_NOTIFY_START_OF_STREAM, 0));
    return true;
}

// Takes one of `count`, either of the two that the encoder's events count up.
static bool wait_for(MediaFoundation *mf, unsigned *count) {
    ULONGLONG deadline = GetTickCount64() + ANSWER_WITHIN_MS;
    while (!*count) {
        IMFMediaEvent *event;
        HRESULT status = IMFMediaEventGenerator_GetEvent(mf->events, MF_EVENT_FLAG_NO_WAIT, &event);
        if (status == MF_E_NO_EVENTS_AVAILABLE) {
            if (GetTickCount64() > deadline)
                return failed("waiting for the encoder", HRESULT_FROM_WIN32(ERROR_TIMEOUT));
            Sleep(1);
            continue;
        }
        TRY(status);
        MediaEventType type = MEUnknown;
        IMFMediaEvent_GetType(event, &type);
        IMFMediaEvent_Release(event);
        mf->wanted += type == METransformNeedInput;
        mf->done += type == METransformHaveOutput;
    }
    --*count;
    return true;
}

static bool submit(MediaFoundation *mf) {
    Picture *picture = &mf->pictures[mf->index % PICTURES];
    D3D11_VIDEO_PROCESSOR_STREAM stream = {.Enable = TRUE, .pInputSurface = mf->input};
    TRY(ID3D11VideoContext_VideoProcessorBlt(mf->context, mf->processor, picture->view, 0, 1, &stream));
    IMFMediaBuffer *buffer;
    TRY(MFCreateDXGISurfaceBuffer(&IID_ID3D11Texture2D, (IUnknown *)picture->texture, 0, FALSE, &buffer));
    IMFMediaBuffer_SetCurrentLength(buffer, mf->settings.width * mf->settings.height * 3 / 2);
    IMFSample *sample;
    HRESULT status = MFCreateSample(&sample);
    if (SUCCEEDED(status)) {
        LONGLONG duration = 10000000 / mf->settings.fps;
        IMFSample_AddBuffer(sample, buffer);
        IMFSample_SetSampleTime(sample, mf->index++ * duration);
        IMFSample_SetSampleDuration(sample, duration);
        status = IMFTransform_ProcessInput(mf->transform, 0, sample, 0);
        IMFSample_Release(sample);
    }
    IMFMediaBuffer_Release(buffer);
    TRY(status);
    return true;
}

static bool take_type(MediaFoundation *mf) {
    IMFMediaType *type;
    TRY(IMFTransform_GetOutputAvailableType(mf->transform, 0, 0, &type));
    HRESULT status = IMFTransform_SetOutputType(mf->transform, 0, type, 0);
    IMFMediaType_Release(type);
    TRY(status);
    return true;
}

static IMFSample *receive(MediaFoundation *mf) {
    for (;;) {
        if (!wait_for(mf, &mf->done))
            return NULL;
        MFT_OUTPUT_DATA_BUFFER output = {0};
        DWORD flags;
        HRESULT status = IMFTransform_ProcessOutput(mf->transform, 0, 1, &output, &flags);
        if (output.pEvents)
            IMFCollection_Release(output.pEvents);
        if (SUCCEEDED(status) && output.pSample)
            return output.pSample;
        if (status != MF_E_TRANSFORM_STREAM_CHANGE || !take_type(mf)) {
            failed("taking a frame", status);
            return NULL;
        }
    }
}

static bool reserve(MediaFoundation *mf, uint32_t size) {
    if (mf->capacity >= size)
        return true;
    unsigned char *packet = realloc(mf->packet, size);
    if (!packet)
        return false;
    mf->packet = packet;
    mf->capacity = size;
    return true;
}

static bool has_unit(Codec codec, const unsigned char *data, uint32_t length,
                     bool (*is_wanted)(Codec codec, unsigned char header)) {
    for (uint32_t i = 0; i + 3 < length; ++i)
        if (!data[i] && !data[i + 1] && data[i + 2] == 1 && is_wanted(codec, data[i + 3]))
            return true;
    return false;
}

// Some drivers leave the parameter sets to the type of the output.
static uint32_t parameter_sets(MediaFoundation *mf, unsigned char *sets, uint32_t size) {
    IMFMediaType *type;
    UINT32 length = 0;
    if (FAILED(IMFTransform_GetOutputCurrentType(mf->transform, 0, &type)))
        return 0;
    if (FAILED(IMFMediaType_GetBlob(type, &MF_MT_MPEG_SEQUENCE_HEADER, sets, size, &length)))
        length = 0;
    IMFMediaType_Release(type);
    return length;
}

static bool pack(MediaFoundation *mf, IMFMediaBuffer *buffer, Packet *packet) {
    Codec codec = mf->settings.codec;
    unsigned char sets[1024];
    BYTE *data;
    DWORD length;
    TRY(IMFMediaBuffer_Lock(buffer, &data, NULL, &length));
    bool keyframe = has_unit(codec, data, length, is_keyframe_unit);
    bool lacks_sets = keyframe && !has_unit(codec, data, length, is_first_set_unit);
    uint32_t before = lacks_sets ? parameter_sets(mf, sets, sizeof sets) : 0;
    bool ok = length && length <= LARGEST_FRAME - sizeof sets && reserve(mf, before + length);
    if (ok) {
        memcpy(mf->packet, sets, before);
        memcpy(mf->packet + before, data, length);
        *packet = (Packet){mf->packet, before + length, keyframe};
    }
    IMFMediaBuffer_Unlock(buffer);
    return ok;
}

static bool encode(Encoder *encoder, bool keyframe, Packet *packet) {
    MediaFoundation *mf = (MediaFoundation *)encoder;
    if (!wait_for(mf, &mf->wanted))
        return false;
    if (keyframe && !control(mf, &FORCE_KEYFRAME, 1))
        return failed("asking for a keyframe", E_FAIL);
    if (!submit(mf))
        return false;
    IMFSample *sample = receive(mf);
    if (!sample)
        return false;
    IMFMediaBuffer *buffer;
    bool ok = SUCCEEDED(IMFSample_ConvertToContiguousBuffer(sample, &buffer));
    if (ok) {
        ok = pack(mf, buffer, packet);
        IMFMediaBuffer_Release(buffer);
    }
    IMFSample_Release(sample);
    return ok;
}

static void close_media_foundation(Encoder *encoder) {
    MediaFoundation *mf = (MediaFoundation *)encoder;
    if (mf->transform) {
        IMFTransform_ProcessMessage(mf->transform, MFT_MESSAGE_NOTIFY_END_OF_STREAM, 0);
        IMFTransform_ProcessMessage(mf->transform, MFT_MESSAGE_COMMAND_FLUSH, 0);
    }
    RELEASE(ICodecAPI, mf->controls);
    RELEASE(IMFMediaEventGenerator, mf->events);
    IMFShutdown *shutdown;
    if (mf->transform &&
        SUCCEEDED(IMFTransform_QueryInterface(mf->transform, &IID_IMFShutdown, (void **)&shutdown))) {
        IMFShutdown_Shutdown(shutdown);
        IMFShutdown_Release(shutdown);
    }
    RELEASE(IMFTransform, mf->transform);
    RELEASE(IMFDXGIDeviceManager, mf->manager);
    for (unsigned i = 0; i < PICTURES; ++i) {
        RELEASE(ID3D11VideoProcessorOutputView, mf->pictures[i].view);
        RELEASE(ID3D11Texture2D, mf->pictures[i].texture);
    }
    RELEASE(ID3D11VideoProcessorInputView, mf->input);
    RELEASE(ID3D11VideoProcessor, mf->processor);
    RELEASE(ID3D11VideoProcessorEnumerator, mf->formats);
    RELEASE(ID3D11VideoContext, mf->context);
    RELEASE(ID3D11VideoDevice, mf->device);
    free(mf->packet);
    free(mf);
}

static const EncoderKind MEDIA_FOUNDATION = {encode, close_media_foundation};

Encoder *media_foundation_open(const Gpu *gpu, const Settings *settings, ID3D11Texture2D *input) {
    MediaFoundation *mf = calloc(1, sizeof *mf);
    if (!mf)
        return NULL;
    mf->encoder = (Encoder){&MEDIA_FOUNDATION};
    mf->settings = *settings;
    if (!start(mf, gpu, input)) {
        close_media_foundation(&mf->encoder);
        return NULL;
    }
    fprintf(stderr, "APG4 Media Foundation %s %ux%u %u fps %u kbps\n", codec_name(settings->codec),
            settings->width, settings->height, settings->fps, settings->kbps);
    return &mf->encoder;
}
