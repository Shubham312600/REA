#include "aapt2_bridge.h"

namespace rea::aapt2 {

const char* ErrorCodeToString(ErrorCode code) {
  switch (code) {
    case ErrorCode::kNone:
      return "";
    case ErrorCode::kNotPackaged:
      return "AAPT2_NOT_PACKAGED";
    case ErrorCode::kUnsupportedAbi:
      return "AAPT2_UNSUPPORTED_ABI";
    case ErrorCode::kLibraryLoadFailed:
      return "AAPT2_LIBRARY_LOAD_FAILED";
    case ErrorCode::kJniInitFailed:
      return "AAPT2_JNI_INIT_FAILED";
    case ErrorCode::kBackendNotLinked:
      return "AAPT2_BACKEND_NOT_LINKED";
    case ErrorCode::kRevisionMismatch:
      return "AAPT2_REVISION_MISMATCH";
    case ErrorCode::kCompileFailed:
      return "AAPT2_COMPILE_FAILED";
    case ErrorCode::kLinkFailed:
      return "AAPT2_LINK_FAILED";
    case ErrorCode::kInputInvalid:
      return "AAPT2_INPUT_INVALID";
    case ErrorCode::kOutputInvalid:
      return "AAPT2_OUTPUT_INVALID";
    case ErrorCode::kCancelled:
      return "AAPT2_CANCELLED";
    case ErrorCode::kTimeout:
      return "AAPT2_TIMEOUT";
    case ErrorCode::kResourceLimit:
      return "AAPT2_RESOURCE_LIMIT";
    case ErrorCode::kFrameworkJarInvalid:
      return "AAPT2_FRAMEWORK_JAR_INVALID";
    case ErrorCode::kFixtureMissing:
      return "AAPT2_FIXTURE_MISSING";
    case ErrorCode::kInternalError:
    default:
      return "AAPT2_INTERNAL_ERROR";
  }
}

void DiagnosticsCollector::Add(const std::string& raw, const std::string& workspace_root) {
  if (entries.size() >= max_entries || raw.empty()) {
    return;
  }
  std::string sanitized = raw;
  // Redact absolute workspace prefix so diagnostics stay relative and leak-free.
  if (!workspace_root.empty()) {
    std::size_t pos = 0;
    while ((pos = sanitized.find(workspace_root, pos)) != std::string::npos) {
      sanitized.replace(pos, workspace_root.size(), "<workspace>");
      pos += 11;
    }
  }
  if (sanitized.size() > max_length) {
    sanitized.resize(max_length);
  }
  entries.push_back(std::move(sanitized));
}

}  // namespace rea::aapt2
