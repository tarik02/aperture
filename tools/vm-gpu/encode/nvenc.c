#include "encoder.h"
#include <nvEncodeAPI.h>
#include <stdlib.h>

typedef struct {
    Encoder encoder;
    void *session;
    uint32_t width, height;
    uint64_t index;
    NV_ENC_REGISTERED_PTR registered;
    NV_ENC_INPUT_PTR mapped;
    NV_ENC_OUTPUT_PTR output;
    bool locked;
} Nvenc;

static NV_ENCODE_API_FUNCTION_LIST api;
static bool loaded;

#define TRY(call)                                                            \
    do {                                                                     \
        NVENCSTATUS status_ = (call);                                        \
        if (status_ != NV_ENC_SUCCESS) {                                     \
            fprintf(stderr, "APG4 NVENC " #call " failed: %d\n", status_);   \
            return false;                                                    \
        }                                                                    \
    } while (0)

static BOOL CALLBACK load(PINIT_ONCE once, void *argument, void **context) {
    (void)once, (void)argument, (void)context;
    HMODULE library = LoadLibraryExW(L"nvEncodeAPI64.dll", NULL, LOAD_LIBRARY_SEARCH_SYSTEM32);
    typedef NVENCSTATUS(NVENCAPI * Create)(NV_ENCODE_API_FUNCTION_LIST *);
    Create create = library ? (Create)GetProcAddress(library, "NvEncodeAPICreateInstance") : NULL;
    api.version = NV_ENCODE_API_FUNCTION_LIST_VER;
    loaded = create && create(&api) == NV_ENC_SUCCESS;
    return TRUE;
}

// H.265 has the same type under another name.
static const NV_ENC_CONFIG_H264_VUI_PARAMETERS BT709 = {
    .videoSignalTypePresentFlag = 1,
    .videoFormat = NV_ENC_VUI_VIDEO_FORMAT_UNSPECIFIED,
    .colourDescriptionPresentFlag = 1,
    .colourPrimaries = NV_ENC_VUI_COLOR_PRIMARIES_BT709,
    .transferCharacteristics = NV_ENC_VUI_TRANSFER_CHARACTERISTIC_BT709,
    .colourMatrix = NV_ENC_VUI_MATRIX_COEFFS_BT709,
};

static void configure(NV_ENC_CONFIG *config, const Settings *settings) {
    config->gopLength = NVENC_INFINITE_GOPLENGTH;
    config->frameIntervalP = 1;
    NV_ENC_RC_PARAMS *rate = &config->rcParams;
    rate->enableLookahead = 0;
    rate->zeroReorderDelay = 1;
    if (settings->kbps) {
        rate->rateControlMode = NV_ENC_PARAMS_RC_CBR;
        rate->averageBitRate = rate->maxBitRate = settings->kbps * 1000;
        rate->vbvBufferSize = rate->averageBitRate / settings->fps;
    } else {
        rate->rateControlMode = NV_ENC_PARAMS_RC_CONSTQP;
        rate->constQP = (NV_ENC_QP){.qpIntra = 22, .qpInterP = 24, .qpInterB = 24};
    }
    if (settings->codec == H264) {
        NV_ENC_CONFIG_H264 *h264 = &config->encodeCodecConfig.h264Config;
        config->profileGUID = NV_ENC_H264_PROFILE_BASELINE_GUID;
        h264->idrPeriod = config->gopLength;
        h264->repeatSPSPPS = 1;
        h264->entropyCodingMode = NV_ENC_H264_ENTROPY_CODING_MODE_CAVLC;
        h264->h264VUIParameters = BT709;
        // A decoder that is not told that no frame is reordered keeps several back: Chrome's six.
        h264->h264VUIParameters.bitstreamRestrictionFlag = 1;
    } else {
        NV_ENC_CONFIG_HEVC *hevc = &config->encodeCodecConfig.hevcConfig;
        config->profileGUID = NV_ENC_HEVC_PROFILE_MAIN_GUID;
        hevc->idrPeriod = config->gopLength;
        hevc->repeatSPSPPS = 1;
        hevc->hevcVUIParameters = BT709;
    }
}

static bool start(Nvenc *nvenc, const Gpu *gpu, const Settings *settings, ID3D11Texture2D *input) {
    NV_ENC_OPEN_ENCODE_SESSION_EX_PARAMS open = {
        .version = NV_ENC_OPEN_ENCODE_SESSION_EX_PARAMS_VER,
        .apiVersion = NVENCAPI_VERSION,
        .device = gpu->device,
        .deviceType = NV_ENC_DEVICE_TYPE_DIRECTX,
    };
    TRY(api.nvEncOpenEncodeSessionEx(&open, &nvenc->session));
    NV_ENC_PRESET_CONFIG preset = {
        .version = NV_ENC_PRESET_CONFIG_VER,
        .presetCfg.version = NV_ENC_CONFIG_VER,
    };
    NV_ENC_INITIALIZE_PARAMS parameters = {
        .version = NV_ENC_INITIALIZE_PARAMS_VER,
        .encodeGUID = settings->codec == H265 ? NV_ENC_CODEC_HEVC_GUID : NV_ENC_CODEC_H264_GUID,
        .presetGUID = NV_ENC_PRESET_P1_GUID,
        .tuningInfo = NV_ENC_TUNING_INFO_ULTRA_LOW_LATENCY,
        .enablePTD = 1,
        .encodeWidth = settings->width,
        .encodeHeight = settings->height,
        .darWidth = settings->width,
        .darHeight = settings->height,
        .frameRateNum = settings->fps,
        .frameRateDen = 1,
        .encodeConfig = &preset.presetCfg,
    };
    TRY(api.nvEncGetEncodePresetConfigEx(nvenc->session, parameters.encodeGUID, parameters.presetGUID,
                                         parameters.tuningInfo, &preset));
    configure(&preset.presetCfg, settings);
    TRY(api.nvEncInitializeEncoder(nvenc->session, &parameters));
    NV_ENC_REGISTER_RESOURCE resource = {
        .version = NV_ENC_REGISTER_RESOURCE_VER,
        .width = settings->width,
        .height = settings->height,
        .resourceType = NV_ENC_INPUT_RESOURCE_TYPE_DIRECTX,
        .resourceToRegister = input,
        .bufferFormat = NV_ENC_BUFFER_FORMAT_ABGR,
        .bufferUsage = NV_ENC_INPUT_IMAGE,
    };
    TRY(api.nvEncRegisterResource(nvenc->session, &resource));
    nvenc->registered = resource.registeredResource;
    NV_ENC_CREATE_BITSTREAM_BUFFER output = {.version = NV_ENC_CREATE_BITSTREAM_BUFFER_VER};
    TRY(api.nvEncCreateBitstreamBuffer(nvenc->session, &output));
    nvenc->output = output.bitstreamBuffer;
    return true;
}

static bool encode(Encoder *encoder, bool keyframe, Packet *packet) {
    Nvenc *nvenc = (Nvenc *)encoder;
    if (nvenc->locked) {
        TRY(api.nvEncUnlockBitstream(nvenc->session, nvenc->output));
        nvenc->locked = false;
    }
    NV_ENC_MAP_INPUT_RESOURCE map = {
        .version = NV_ENC_MAP_INPUT_RESOURCE_VER,
        .registeredResource = nvenc->registered,
    };
    TRY(api.nvEncMapInputResource(nvenc->session, &map));
    nvenc->mapped = map.mappedResource;
    NV_ENC_PIC_PARAMS picture = {
        .version = NV_ENC_PIC_PARAMS_VER,
        .inputBuffer = nvenc->mapped,
        .bufferFmt = map.mappedBufferFmt,
        .inputWidth = nvenc->width,
        .inputHeight = nvenc->height,
        .inputTimeStamp = nvenc->index++,
        .pictureStruct = NV_ENC_PIC_STRUCT_FRAME,
        .outputBitstream = nvenc->output,
        .encodePicFlags = keyframe ? NV_ENC_PIC_FLAG_FORCEIDR | NV_ENC_PIC_FLAG_OUTPUT_SPSPPS : 0,
    };
    TRY(api.nvEncEncodePicture(nvenc->session, &picture));
    NV_ENC_LOCK_BITSTREAM lock = {
        .version = NV_ENC_LOCK_BITSTREAM_VER,
        .outputBitstream = nvenc->output,
    };
    TRY(api.nvEncLockBitstream(nvenc->session, &lock));
    nvenc->locked = true;
    TRY(api.nvEncUnmapInputResource(nvenc->session, nvenc->mapped));
    nvenc->mapped = NULL;
    *packet = (Packet){
        .data = lock.bitstreamBufferPtr,
        .length = lock.bitstreamSizeInBytes,
        .keyframe = lock.pictureType == NV_ENC_PIC_TYPE_IDR,
    };
    return true;
}

static void close_nvenc(Encoder *encoder) {
    Nvenc *nvenc = (Nvenc *)encoder;
    if (nvenc->locked)
        api.nvEncUnlockBitstream(nvenc->session, nvenc->output);
    if (nvenc->mapped)
        api.nvEncUnmapInputResource(nvenc->session, nvenc->mapped);
    if (nvenc->output)
        api.nvEncDestroyBitstreamBuffer(nvenc->session, nvenc->output);
    if (nvenc->registered)
        api.nvEncUnregisterResource(nvenc->session, nvenc->registered);
    if (nvenc->session)
        api.nvEncDestroyEncoder(nvenc->session);
    free(nvenc);
}

static const EncoderKind NVENC = {encode, close_nvenc};

Encoder *nvenc_open(const Gpu *gpu, const Settings *settings, ID3D11Texture2D *input) {
    static INIT_ONCE once = INIT_ONCE_STATIC_INIT;
    InitOnceExecuteOnce(&once, load, NULL, NULL);
    Nvenc *nvenc = loaded ? calloc(1, sizeof *nvenc) : NULL;
    if (!nvenc)
        return NULL;
    *nvenc = (Nvenc){
        .encoder = {&NVENC},
        .width = settings->width,
        .height = settings->height,
    };
    if (!start(nvenc, gpu, settings, input)) {
        close_nvenc(&nvenc->encoder);
        return NULL;
    }
    fprintf(stderr, "APG4 NVENC %s %ux%u %u fps %u kbps\n", codec_name(settings->codec), settings->width,
            settings->height, settings->fps, settings->kbps);
    return &nvenc->encoder;
}
