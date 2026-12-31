#define COBJMACROS
#define WIN32_LEAN_AND_MEAN
#include <d3d11.h>
#include <nvEncodeAPI.h>
#include <stdio.h>

static struct {
    HMODULE library;
    NV_ENCODE_API_FUNCTION_LIST api;
    void *session;
    ID3D11Device *device;
    ID3D11DeviceContext *context;
    ID3D11Texture2D *texture;
    NV_ENC_REGISTERED_PTR registered;
    NV_ENC_INPUT_PTR mapped;
    NV_ENC_OUTPUT_PTR output;
    int locked;
    unsigned width, height;
    uint64_t index;
} enc;

void encoder_reset(void) {
    if (enc.locked) enc.api.nvEncUnlockBitstream(enc.session, enc.output);
    if (enc.mapped) enc.api.nvEncUnmapInputResource(enc.session, enc.mapped);
    if (enc.output) enc.api.nvEncDestroyBitstreamBuffer(enc.session, enc.output);
    if (enc.registered) enc.api.nvEncUnregisterResource(enc.session, enc.registered);
    if (enc.session) enc.api.nvEncDestroyEncoder(enc.session);
    if (enc.texture) ID3D11Texture2D_Release(enc.texture);
    if (enc.context) ID3D11DeviceContext_Release(enc.context);
    if (enc.device) ID3D11Device_Release(enc.device);
    if (enc.library) FreeLibrary(enc.library);
    memset(&enc, 0, sizeof enc);
}

static int failed(const char *operation, unsigned status) {
    fprintf(stderr, "NVENC %s failed: 0x%x\n", operation, status);
    encoder_reset();
    return -1;
}

#define NV(call) do { \
    NVENCSTATUS status = enc.api.call; \
    if (status != NV_ENC_SUCCESS) return failed(#call, status); \
} while (0)

static HRESULT nvidia_device(void) {
    IDXGIFactory1 *factory;
    HRESULT hr = CreateDXGIFactory1(&IID_IDXGIFactory1, (void **)&factory);
    if (FAILED(hr)) return hr;
    IDXGIAdapter1 *adapter;
    for (UINT i = 0; ; ++i) {
        hr = IDXGIFactory1_EnumAdapters1(factory, i, &adapter);
        if (FAILED(hr)) break;
        DXGI_ADAPTER_DESC1 desc;
        hr = IDXGIAdapter1_GetDesc1(adapter, &desc);
        if (SUCCEEDED(hr) && desc.VendorId == 0x10de && !(desc.Flags & DXGI_ADAPTER_FLAG_SOFTWARE)) {
            hr = D3D11CreateDevice((IDXGIAdapter *)adapter, D3D_DRIVER_TYPE_UNKNOWN, NULL, 0,
                                   NULL, 0, D3D11_SDK_VERSION, &enc.device, NULL, &enc.context);
            IDXGIAdapter1_Release(adapter);
            if (SUCCEEDED(hr)) break;
        } else {
            IDXGIAdapter1_Release(adapter);
        }
    }
    IDXGIFactory1_Release(factory);
    return hr;
}

static int initialize(unsigned width, unsigned height, unsigned fps, unsigned kbps) {
    enc.library = LoadLibraryExW(L"nvEncodeAPI64.dll", NULL, LOAD_LIBRARY_SEARCH_SYSTEM32);
    if (!enc.library) return failed("load system driver", GetLastError());
    typedef NVENCSTATUS (NVENCAPI *Create)(NV_ENCODE_API_FUNCTION_LIST *);
    Create create = (Create)GetProcAddress(enc.library, "NvEncodeAPICreateInstance");
    if (!create) return failed("driver entry point", GetLastError());
    enc.api.version = NV_ENCODE_API_FUNCTION_LIST_VER;
    NVENCSTATUS status = create(&enc.api);
    if (status != NV_ENC_SUCCESS) return failed("driver initialization", status);
    HRESULT hr = nvidia_device();
    if (FAILED(hr)) return failed("D3D11 device", hr);
    NV_ENC_OPEN_ENCODE_SESSION_EX_PARAMS open = {
        .version = NV_ENC_OPEN_ENCODE_SESSION_EX_PARAMS_VER, .apiVersion = NVENCAPI_VERSION,
        .device = enc.device, .deviceType = NV_ENC_DEVICE_TYPE_DIRECTX,
    };
    NV(nvEncOpenEncodeSessionEx(&open, &enc.session));
    NV_ENC_PRESET_CONFIG preset = {
        .version = NV_ENC_PRESET_CONFIG_VER, .presetCfg.version = NV_ENC_CONFIG_VER,
    };
    NV_ENC_INITIALIZE_PARAMS init = {
        .version = NV_ENC_INITIALIZE_PARAMS_VER,
        .encodeGUID = NV_ENC_CODEC_H264_GUID, .presetGUID = NV_ENC_PRESET_P1_GUID,
        .tuningInfo = NV_ENC_TUNING_INFO_ULTRA_LOW_LATENCY, .enablePTD = 1,
        .encodeWidth = width, .encodeHeight = height, .darWidth = width, .darHeight = height,
        .frameRateNum = fps, .frameRateDen = 1, .encodeConfig = &preset.presetCfg,
    };
    NV(nvEncGetEncodePresetConfigEx(enc.session, init.encodeGUID, init.presetGUID,
                                    init.tuningInfo, &preset));
    NV_ENC_CONFIG *config = init.encodeConfig;
    config->profileGUID = NV_ENC_H264_PROFILE_BASELINE_GUID;
    config->gopLength = NVENC_INFINITE_GOPLENGTH;
    config->frameIntervalP = 1;
    NV_ENC_RC_PARAMS *rate = &config->rcParams;
    rate->enableLookahead = 0;
    rate->zeroReorderDelay = 1;
    rate->rateControlMode = kbps ? NV_ENC_PARAMS_RC_CBR : NV_ENC_PARAMS_RC_CONSTQP;
    rate->averageBitRate = rate->maxBitRate = kbps * 1000;
    if (kbps) rate->vbvBufferSize = rate->averageBitRate / fps;
    else rate->constQP = (NV_ENC_QP){.qpIntra = 22, .qpInterP = 24, .qpInterB = 24};
    NV_ENC_CONFIG_H264 *h264 = &config->encodeCodecConfig.h264Config;
    h264->idrPeriod = config->gopLength;
    h264->repeatSPSPPS = 1;
    h264->entropyCodingMode = NV_ENC_H264_ENTROPY_CODING_MODE_CAVLC;
    h264->h264VUIParameters = (NV_ENC_CONFIG_H264_VUI_PARAMETERS){
        .videoSignalTypePresentFlag = 1, .videoFormat = NV_ENC_VUI_VIDEO_FORMAT_UNSPECIFIED,
        .colourDescriptionPresentFlag = 1, .colourPrimaries = NV_ENC_VUI_COLOR_PRIMARIES_BT709,
        .transferCharacteristics = NV_ENC_VUI_TRANSFER_CHARACTERISTIC_BT709,
        .colourMatrix = NV_ENC_VUI_MATRIX_COEFFS_BT709,
    };
    NV(nvEncInitializeEncoder(enc.session, &init));
    D3D11_TEXTURE2D_DESC desc = {
        .Width = width, .Height = height, .MipLevels = 1, .ArraySize = 1,
        .Format = DXGI_FORMAT_R8G8B8A8_UNORM, .SampleDesc.Count = 1,
        .Usage = D3D11_USAGE_DEFAULT, .BindFlags = D3D11_BIND_RENDER_TARGET,
    };
    hr = ID3D11Device_CreateTexture2D(enc.device, &desc, NULL, &enc.texture);
    if (FAILED(hr)) return failed("D3D11 texture", hr);
    NV_ENC_REGISTER_RESOURCE reg = {
        .version = NV_ENC_REGISTER_RESOURCE_VER, .width = width, .height = height,
        .resourceType = NV_ENC_INPUT_RESOURCE_TYPE_DIRECTX, .resourceToRegister = enc.texture,
        .bufferFormat = NV_ENC_BUFFER_FORMAT_ABGR, .bufferUsage = NV_ENC_INPUT_IMAGE,
    };
    NV(nvEncRegisterResource(enc.session, &reg));
    enc.registered = reg.registeredResource;
    NV_ENC_CREATE_BITSTREAM_BUFFER output = {.version = NV_ENC_CREATE_BITSTREAM_BUFFER_VER};
    NV(nvEncCreateBitstreamBuffer(enc.session, &output));
    enc.output = output.bitstreamBuffer;
    enc.width = width;
    enc.height = height;
    fprintf(stderr, "NVENC D3D11 H.264 %ux%u %u fps %u kbps\n", width, height, fps, kbps);
    return 0;
}

int encode_frame(const unsigned char *rgba, unsigned width, unsigned height,
                 unsigned fps, unsigned kbps, int force_idr,
                 const unsigned char **out, unsigned *out_len) {
    if (!rgba || !width || !height || ((width | height) & 1) || width > 4096 || height > 4096 ||
        !fps || fps > 240 || kbps > 1000000) return -1;
    if (!enc.session && initialize(width, height, fps, kbps)) return -1;
    if (width != enc.width || height != enc.height) return -1;
    if (enc.locked) {
        NV(nvEncUnlockBitstream(enc.session, enc.output));
        enc.locked = 0;
    }
    ID3D11DeviceContext_UpdateSubresource(enc.context, (ID3D11Resource *)enc.texture,
                                         0, NULL, rgba, width * 4, 0);
    NV_ENC_MAP_INPUT_RESOURCE map = {
        .version = NV_ENC_MAP_INPUT_RESOURCE_VER, .registeredResource = enc.registered,
    };
    NV(nvEncMapInputResource(enc.session, &map));
    enc.mapped = map.mappedResource;
    NV_ENC_PIC_PARAMS pic = {
        .version = NV_ENC_PIC_PARAMS_VER, .inputBuffer = enc.mapped, .bufferFmt = map.mappedBufferFmt,
        .inputWidth = width, .inputHeight = height, .inputTimeStamp = enc.index,
        .pictureStruct = NV_ENC_PIC_STRUCT_FRAME, .outputBitstream = enc.output,
    };
    if (!enc.index || force_idr) pic.encodePicFlags = NV_ENC_PIC_FLAG_FORCEIDR | NV_ENC_PIC_FLAG_OUTPUT_SPSPPS;
    NV(nvEncEncodePicture(enc.session, &pic));
    NV_ENC_LOCK_BITSTREAM lock = {.version = NV_ENC_LOCK_BITSTREAM_VER, .outputBitstream = enc.output};
    NV(nvEncLockBitstream(enc.session, &lock));
    enc.locked = 1;
    NV(nvEncUnmapInputResource(enc.session, enc.mapped));
    enc.mapped = NULL;
    ++enc.index;
    *out = lock.bitstreamBufferPtr;
    *out_len = lock.bitstreamSizeInBytes;
    return 0;
}
