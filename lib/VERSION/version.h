#ifndef VERSION_H
#define VERSION_H

// FPVGate Firmware Version
#define FPVGATE_VERSION "1.9.0"
#if defined(C5_TIMING_CORE_V1)
#define FPVGATE_VERSION_STAGE "alpha-5-diag-core1"
#elif defined(C5_TIMING_DIAGNOSTIC_NO_S3_EMA)
#define FPVGATE_VERSION_STAGE "alpha-5-ema-probe"
#else
#define FPVGATE_VERSION_STAGE "alpha-5"
#endif

// Build version string helper
#define FPVGATE_VERSION_STRING() \
    (String(FPVGATE_VERSION) + (strlen(FPVGATE_VERSION_STAGE) > 0 ? String("-") + String(FPVGATE_VERSION_STAGE) : String("")))

#endif // VERSION_H
