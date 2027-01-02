cmake_minimum_required(VERSION 3.22.1)
project(rea_aapt2 LANGUAGES CXX)

# Reproducible Android NDK build for librea_aapt2.so.
# Pinned requirements:
#   - Android NDK r27c (27.2.12479018) or newer with 16 KB page-size linker support
#   - Explicitly supported ABIs only: arm64-v8a, armeabi-v7a, x86_64
#   - Never substitutes a host-side aapt2 executable.
#
# Supply REA_AAPT2_SOURCE_DIR pointing at a pinned AOSP platform/frameworks/base/tools/aapt2
# build (with protobuf, libandroidfw, libbase, libziparchive, expat, zlib static archives)
# to link real on-device AAPT2 compile/link operations.

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

set(REA_SUPPORTED_ABIS "arm64-v8a" "armeabi-v7a" "x86_64")
if(DEFINED ANDROID_ABI AND NOT ANDROID_ABI IN_LIST REA_SUPPORTED_ABIS)
  message(FATAL_ERROR "Unsupported ANDROID_ABI '${ANDROID_ABI}'. Supported ABIs: ${REA_SUPPORTED_ABIS}")
endif()

option(REA_ALLOW_STUB_BUILD "Allow building JNI boundary shell without AOSP AAPT2 archives (reports AAPT2_NOT_PACKAGED/AAPT2_COMPILE_FAILED honestly)." OFF)
set(REA_AAPT2_SOURCE_DIR "" CACHE PATH "Path to pinned AOSP AAPT2 headers and static libraries")
set(REA_AAPT2_REVISION "unset" CACHE STRING "Pinned AOSP AAPT2 source revision for provenance metadata")

if(NOT REA_AAPT2_SOURCE_DIR AND NOT REA_ALLOW_STUB_BUILD)
  message(FATAL_ERROR
    "REA_AAPT2_SOURCE_DIR is required to build real Android-native librea_aapt2.so. "
    "Do not rename or bundle a host executable. Supply a pinned AOSP AAPT2 Android static build "
    "or pass -DREA_ALLOW_STUB_BUILD=ON only for JNI boundary compilation checks."
  )
endif()

add_library(rea_aapt2 SHARED
  src/aapt2_diagnostics.cpp
  src/aapt2_runner.cpp
  src/aapt2_jni.cpp
)

target_include_directories(rea_aapt2 PRIVATE
  ${CMAKE_CURRENT_SOURCE_DIR}/include
)

# Android 15+ 16 KB ELF page-size alignment and strict hardening flags
target_compile_options(rea_aapt2 PRIVATE
  -Wall
  -Wextra
  -Werror=return-type
  -fvisibility=hidden
  -fstack-protector-strong
  -D_FORTIFY_SOURCE=2
  -DREA_AAPT2_ABI="${ANDROID_ABI}"
  -DREA_AAPT2_REVISION="${REA_AAPT2_REVISION}"
)

target_link_options(rea_aapt2 PRIVATE
  -Wl,-z,max-page-size=16384
  -Wl,-z,common-page-size=16384
  -Wl,-z,relro
  -Wl,-z,now
  -Wl,--no-undefined
)

find_library(LOG_LIB log)
find_library(ANDROID_LIB android)

target_link_libraries(rea_aapt2 PRIVATE
  ${LOG_LIB}
  ${ANDROID_LIB}
)

if(REA_AAPT2_SOURCE_DIR)
  if(NOT REA_AAPT2_REVISION OR REA_AAPT2_REVISION STREQUAL "unset")
    message(FATAL_ERROR
      "REA_AAPT2_REVISION must be set to a pinned AOSP commit or tag when linking REA_AAPT2_SOURCE_DIR."
    )
  endif()
  if(NOT EXISTS "${REA_AAPT2_SOURCE_DIR}/include/aapt2_embed.h")
    message(FATAL_ERROR
      "REA_AAPT2_SOURCE_DIR='${REA_AAPT2_SOURCE_DIR}' is missing required header include/aapt2_embed.h "
      "(referenced by src/aapt2_runner.cpp)."
    )
  endif()
  set(REA_AAPT2_LIB_DIR "${REA_AAPT2_SOURCE_DIR}/lib/${ANDROID_ABI}")
  if(NOT IS_DIRECTORY "${REA_AAPT2_LIB_DIR}")
    message(FATAL_ERROR
      "REA_AAPT2_SOURCE_DIR is missing prebuilt static library directory '${REA_AAPT2_LIB_DIR}'."
    )
  endif()
  set(REA_MISSING_ARCHIVES "")
  foreach(REA_REQ_LIB aapt2_embed androidfw base ziparchive protobuf-lite expat)
    if(NOT EXISTS "${REA_AAPT2_LIB_DIR}/lib${REA_REQ_LIB}.a")
      list(APPEND REA_MISSING_ARCHIVES "lib${REA_REQ_LIB}.a")
    endif()
  endforeach()
  if(REA_MISSING_ARCHIVES)
    message(FATAL_ERROR
      "Missing required AOSP AAPT2 static archives in '${REA_AAPT2_LIB_DIR}': ${REA_MISSING_ARCHIVES}"
    )
  endif()
  target_compile_definitions(rea_aapt2 PRIVATE REA_HAVE_AOSP_AAPT2=1)
  target_include_directories(rea_aapt2 PRIVATE "${REA_AAPT2_SOURCE_DIR}/include")
  target_link_directories(rea_aapt2 PRIVATE "${REA_AAPT2_LIB_DIR}")
  target_link_libraries(rea_aapt2 PRIVATE
    aapt2_embed
    androidfw
    base
    ziparchive
    protobuf-lite
    expat
    z
  )
endif()
