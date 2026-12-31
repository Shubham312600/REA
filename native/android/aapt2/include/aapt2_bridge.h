#ifndef REA_AAPT2_BRIDGE_H
#define REA_AAPT2_BRIDGE_H

#include <cstdint>
#include <string>
#include <vector>

namespace rea::aapt2 {

// Stable machine-readable error codes matching the TypeScript/Kotlin contracts.
enum class ErrorCode {
  kNone,
  kNotPackaged,
  kUnsupportedAbi,
  kLibraryLoadFailed,
  kJniInitFailed,
  kBackendNotLinked,
  kRevisionMismatch,
  kCompileFailed,
  kLinkFailed,
  kInputInvalid,
  kOutputInvalid,
  kCancelled,
  kTimeout,
  kResourceLimit,
  kFrameworkJarInvalid,
  kFixtureMissing,
  kInternalError,
};

const char* ErrorCodeToString(ErrorCode code);

struct ResourceLimits {
  std::size_t max_input_files = 4096;
  std::uint64_t max_single_file_bytes = 32ULL * 1024ULL * 1024ULL;
  std::uint64_t max_total_input_bytes = 256ULL * 1024ULL * 1024ULL;
  std::uint64_t default_timeout_ms = 120000ULL;
  std::size_t max_diagnostics = 256;
  std::size_t max_diagnostic_length = 512;
  std::size_t max_jni_array_length = 4096;
  std::size_t max_response_json_bytes = 512ULL * 1024ULL;
  std::size_t max_cancel_registry_entries = 512;
};

struct DiagnosticsCollector {
  std::vector<std::string> entries;
  std::size_t max_entries = 256;
  std::size_t max_length = 512;

  void Add(const std::string& raw, const std::string& workspace_root);
};

struct OperationResult {
  bool success = false;
  std::string operation_id;
  std::string stage;
  ErrorCode error_code = ErrorCode::kNone;
  std::string message;
  std::vector<std::string> diagnostics;
  std::vector<std::string> output_files;
  std::uint64_t duration_ms = 0;
  std::string version;
  std::string abi;
  bool cancellation_requested = false;
};

struct CompileRequest {
  std::string workspace_root;
  std::string operation_id;
  std::vector<std::string> input_files;
  std::string resource_root;
  std::string output_directory;
  std::vector<std::string> include_directories;
  bool pseudo_localize = false;
  std::uint64_t timeout_ms = 120000ULL;
};

struct LinkRequest {
  std::string workspace_root;
  std::string operation_id;
  std::vector<std::string> compiled_resource_files;
  std::string manifest;
  std::vector<std::string> resource_directories;
  std::string assets_directory;
  std::string android_jar;
  std::string output_apk;
  std::int32_t package_id = 127;
  std::int32_t min_sdk = 23;
  std::int32_t target_sdk = 35;
  std::uint64_t timeout_ms = 120000ULL;
};

struct SelfTestResult {
  bool jni_initialized = false;
  bool compile_passed = false;
  bool link_passed = false;
  ErrorCode failure_code = ErrorCode::kNone;
  std::string version;
  std::string abi;
  std::string message;
  std::uint64_t duration_ms = 0;
};

bool Initialize();
std::string GetVersion();
std::string GetAbi();
bool RequestCancel(const std::string& operation_id);
OperationResult Compile(const CompileRequest& request, const ResourceLimits& limits = {});
OperationResult Link(const LinkRequest& request, const ResourceLimits& limits = {});
SelfTestResult RunSelfTest(const std::string& temp_workspace_root);

}  // namespace rea::aapt2

#endif  // REA_AAPT2_BRIDGE_H
