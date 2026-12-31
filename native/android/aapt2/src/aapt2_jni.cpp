#include <jni.h>

#include <string>
#include <vector>

#include "aapt2_bridge.h"

namespace {

std::string JStringToStd(JNIEnv* env, jstring jstr) {
  if (!jstr) return {};
  const char* chars = env->GetStringUTFChars(jstr, nullptr);
  if (!chars) return {};
  std::string out(chars);
  env->ReleaseStringUTFChars(jstr, chars);
  return out;
}

std::vector<std::string> JStringArrayToVec(JNIEnv* env, jobjectArray arr) {
  std::vector<std::string> out;
  if (!arr) return out;
  const jsize len = env->GetArrayLength(arr);
  out.reserve(static_cast<std::size_t>(len));
  for (jsize i = 0; i < len; ++i) {
    auto* elem = static_cast<jstring>(env->GetObjectArrayElement(arr, i));
    if (elem) {
      out.push_back(JStringToStd(env, elem));
      env->DeleteLocalRef(elem);
    }
  }
  return out;
}

std::string JsonEscape(const std::string& s) {
  std::string out;
  out.reserve(s.size() + 8);
  for (char c : s) {
    switch (c) {
      case '"': out += "\\\""; break;
      case '\\': out += "\\\\"; break;
      case '\b': out += "\\b"; break;
      case '\f': out += "\\f"; break;
      case '\n': out += "\\n"; break;
      case '\r': out += "\\r"; break;
      case '\t': out += "\\t"; break;
      default:
        if (static_cast<unsigned char>(c) < 0x20) {
          out += ' ';
        } else {
          out += c;
        }
        break;
    }
  }
  return out;
}

std::string StringVecToJson(const std::vector<std::string>& items) {
  std::string out = "[";
  for (std::size_t i = 0; i < items.size(); ++i) {
    if (i > 0) out += ',';
    out += '"';
    out += JsonEscape(items[i]);
    out += '"';
  }
  out += ']';
  return out;
}

std::string OperationResultToJson(const rea::aapt2::OperationResult& res) {
  std::string json = "{";
  json += "\"success\":" + std::string(res.success ? "true" : "false");
  json += ",\"operationId\":\"" + JsonEscape(res.operation_id) + "\"";
  json += ",\"stage\":\"" + JsonEscape(res.stage) + "\"";
  if (res.error_code != rea::aapt2::ErrorCode::kNone) {
    json += ",\"errorCode\":\"" + std::string(rea::aapt2::ErrorCodeToString(res.error_code)) + "\"";
  } else {
    json += ",\"errorCode\":null";
  }
  json += ",\"message\":\"" + JsonEscape(res.message) + "\"";
  json += ",\"diagnostics\":" + StringVecToJson(res.diagnostics);
  json += ",\"outputFiles\":" + StringVecToJson(res.output_files);
  json += ",\"durationMs\":" + std::to_string(res.duration_ms);
  json += ",\"version\":\"" + JsonEscape(res.version) + "\"";
  json += ",\"abi\":\"" + JsonEscape(res.abi) + "\"";
  json += "}";
  return json;
}

}  // namespace

extern "C" {

JNIEXPORT jboolean JNICALL
Java_com_aistudio_apkinspector_vkmqtr_plugins_ReaAapt2Bridge_nativeInitialize(JNIEnv*, jclass) {
  try {
    return rea::aapt2::Initialize() ? JNI_TRUE : JNI_FALSE;
  } catch (...) {
    return JNI_FALSE;
  }
}

JNIEXPORT jstring JNICALL
Java_com_aistudio_apkinspector_vkmqtr_plugins_ReaAapt2Bridge_nativeGetVersion(JNIEnv* env, jclass) {
  try {
    return env->NewStringUTF(rea::aapt2::GetVersion().c_str());
  } catch (...) {
    return env->NewStringUTF("unknown");
  }
}

JNIEXPORT jboolean JNICALL
Java_com_aistudio_apkinspector_vkmqtr_plugins_ReaAapt2Bridge_nativeCancel(JNIEnv* env, jclass,
                                                                          jstring op_id) {
  try {
    return rea::aapt2::RequestCancel(JStringToStd(env, op_id)) ? JNI_TRUE : JNI_FALSE;
  } catch (...) {
    return JNI_FALSE;
  }
}

JNIEXPORT jstring JNICALL
Java_com_aistudio_apkinspector_vkmqtr_plugins_ReaAapt2Bridge_nativeCompile(
    JNIEnv* env, jclass, jstring workspace_root, jstring operation_id, jobjectArray input_files,
    jstring resource_root, jstring output_directory, jboolean pseudo_localize, jlong timeout_ms) {
  try {
    rea::aapt2::CompileRequest req;
    req.workspace_root = JStringToStd(env, workspace_root);
    req.operation_id = JStringToStd(env, operation_id);
    req.input_files = JStringArrayToVec(env, input_files);
    req.resource_root = JStringToStd(env, resource_root);
    req.output_directory = JStringToStd(env, output_directory);
    req.pseudo_localize = pseudo_localize == JNI_TRUE;
    req.timeout_ms = timeout_ms > 0 ? static_cast<std::uint64_t>(timeout_ms) : 120000ULL;
    const auto res = rea::aapt2::Compile(req);
    return env->NewStringUTF(OperationResultToJson(res).c_str());
  } catch (...) {
    rea::aapt2::OperationResult fail;
    fail.stage = "COMPILE";
    fail.error_code = rea::aapt2::ErrorCode::kInternalError;
    fail.message = "Unexpected native exception in AAPT2 compile.";
    return env->NewStringUTF(OperationResultToJson(fail).c_str());
  }
}

JNIEXPORT jstring JNICALL
Java_com_aistudio_apkinspector_vkmqtr_plugins_ReaAapt2Bridge_nativeLink(
    JNIEnv* env, jclass, jstring workspace_root, jstring operation_id,
    jobjectArray compiled_resource_files, jstring manifest, jstring android_jar,
    jstring output_apk, jint package_id, jint min_sdk, jint target_sdk, jlong timeout_ms) {
  try {
    rea::aapt2::LinkRequest req;
    req.workspace_root = JStringToStd(env, workspace_root);
    req.operation_id = JStringToStd(env, operation_id);
    req.compiled_resource_files = JStringArrayToVec(env, compiled_resource_files);
    req.manifest = JStringToStd(env, manifest);
    req.android_jar = JStringToStd(env, android_jar);
    req.output_apk = JStringToStd(env, output_apk);
    req.package_id = package_id;
    req.min_sdk = min_sdk;
    req.target_sdk = target_sdk;
    req.timeout_ms = timeout_ms > 0 ? static_cast<std::uint64_t>(timeout_ms) : 120000ULL;
    const auto res = rea::aapt2::Link(req);
    return env->NewStringUTF(OperationResultToJson(res).c_str());
  } catch (...) {
    rea::aapt2::OperationResult fail;
    fail.stage = "LINK";
    fail.error_code = rea::aapt2::ErrorCode::kInternalError;
    fail.message = "Unexpected native exception in AAPT2 link.";
    return env->NewStringUTF(OperationResultToJson(fail).c_str());
  }
}

JNIEXPORT jstring JNICALL
Java_com_aistudio_apkinspector_vkmqtr_plugins_ReaAapt2Bridge_nativeSelfTest(
    JNIEnv* env, jclass, jstring temp_workspace_root) {
  try {
    const auto st = rea::aapt2::RunSelfTest(JStringToStd(env, temp_workspace_root));
    std::string json = "{";
    json += "\"jniInitialized\":" + std::string(st.jni_initialized ? "true" : "false");
    json += ",\"compilePassed\":" + std::string(st.compile_passed ? "true" : "false");
    json += ",\"linkPassed\":" + std::string(st.link_passed ? "true" : "false");
    if (st.failure_code != rea::aapt2::ErrorCode::kNone) {
      json += ",\"failureCode\":\"" + std::string(rea::aapt2::ErrorCodeToString(st.failure_code)) + "\"";
    } else {
      json += ",\"failureCode\":null";
    }
    json += ",\"version\":\"" + JsonEscape(st.version) + "\"";
    json += ",\"abi\":\"" + JsonEscape(st.abi) + "\"";
    json += ",\"message\":\"" + JsonEscape(st.message) + "\"";
    json += "}";
    return env->NewStringUTF(json.c_str());
  } catch (...) {
    return env->NewStringUTF(
        "{\"jniInitialized\":false,\"compilePassed\":false,\"linkPassed\":false,"
        "\"failureCode\":\"AAPT2_INTERNAL_ERROR\",\"version\":null,\"abi\":null,"
        "\"message\":\"Unexpected native exception during AAPT2 self-test.\"}");
  }
}

}  // extern "C"
