#include "aapt2_bridge.h"

#include <atomic>
#include <chrono>
#include <filesystem>
#include <fstream>
#include <mutex>
#include <unordered_set>

#if defined(REA_HAVE_AOSP_AAPT2)
#include "aapt2_embed.h"
#endif

namespace rea::aapt2 {
namespace {

namespace fs = std::filesystem;

std::mutex g_cancel_mutex;
std::unordered_set<std::string> g_cancelled_ops;
std::atomic<bool> g_initialized{false};

#ifndef REA_AAPT2_ABI
#define REA_AAPT2_ABI "unknown"
#endif

#ifndef REA_AAPT2_REVISION
#define REA_AAPT2_REVISION "unlinked"
#endif

std::uint64_t NowMs() {
  return static_cast<std::uint64_t>(
      std::chrono::duration_cast<std::chrono::milliseconds>(
          std::chrono::steady_clock::now().time_since_epoch())
          .count());
}

bool ConsumeCancelled(const std::string& operation_id) {
  std::lock_guard<std::mutex> lock(g_cancel_mutex);
  auto it = g_cancelled_ops.find(operation_id);
  if (it == g_cancelled_ops.end()) return false;
  g_cancelled_ops.erase(it);
  return true;
}

bool IsSafeOperationId(const std::string& id) {
  if (id.empty() || id.size() > 96) return false;
  for (char c : id) {
    const bool ok = (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') ||
                    (c >= '0' && c <= '9') || c == '-' || c == '_' || c == '.';
    if (!ok) return false;
  }
  return id.find("..") == std::string::npos;
}

// Strict canonical containment check rejecting traversal and symlink escapes.
bool ResolveContained(const fs::path& workspace_root, const std::string& raw,
                      fs::path* out_path) {
  if (raw.empty() || raw.size() > 512) return false;
  if (raw.front() == '/' || raw.front() == '\\' || raw.find('\\') != std::string::npos) {
    return false;
  }
  if (raw.find('\0') != std::string::npos) return false;

  std::error_code ec;
  const fs::path canon_root = fs::weakly_canonical(workspace_root, ec);
  if (ec || canon_root.empty()) return false;

  const fs::path candidate = fs::weakly_canonical(canon_root / raw, ec);
  if (ec || candidate.empty()) return false;

  const std::string root_str = canon_root.string();
  const std::string cand_str = candidate.string();
  const std::string prefix = root_str.back() == '/' ? root_str : root_str + "/";
  if (cand_str.rfind(prefix, 0) != 0) return false;

  *out_path = candidate;
  return true;
}

OperationResult FailResult(const std::string& op_id, const std::string& stage,
                           ErrorCode code, const std::string& message,
                           std::uint64_t started_ms, DiagnosticsCollector* diag) {
  OperationResult res;
  res.success = false;
  res.operation_id = op_id;
  res.stage = stage;
  res.error_code = code;
  res.message = message;
  res.duration_ms = NowMs() - started_ms;
  res.version = GetVersion();
  res.abi = GetAbi();
  if (diag) res.diagnostics = diag->entries;
  return res;
}

}  // namespace

bool Initialize() {
#if defined(REA_HAVE_AOSP_AAPT2)
  g_initialized.store(aapt2_embed_init() == 0);
  return g_initialized.load();
#else
  g_initialized.store(true);
  return true;
#endif
}

std::string GetVersion() {
#if defined(REA_HAVE_AOSP_AAPT2)
  const char* ver = aapt2_embed_version();
  return ver ? std::string(ver) : std::string("aosp-aapt2-") + REA_AAPT2_REVISION;
#else
  return std::string("rea-aapt2-unlinked (") + REA_AAPT2_REVISION + ")";
#endif
}

std::string GetAbi() { return REA_AAPT2_ABI; }

bool RequestCancel(const std::string& operation_id) {
  if (!IsSafeOperationId(operation_id)) return false;
  std::lock_guard<std::mutex> lock(g_cancel_mutex);
  g_cancelled_ops.insert(operation_id);
  return true;
}

OperationResult Compile(const CompileRequest& request, const ResourceLimits& limits) {
  const std::uint64_t started = NowMs();
  DiagnosticsCollector diag;
  diag.max_entries = limits.max_diagnostics;
  diag.max_length = limits.max_diagnostic_length;

  if (!IsSafeOperationId(request.operation_id) || request.workspace_root.empty() ||
      request.input_files.empty() || request.output_directory.empty()) {
    return FailResult(request.operation_id, "COMPILE", ErrorCode::kInputInvalid,
                      "operationId, workspaceRoot, inputFiles, and outputDirectory are required.",
                      started, &diag);
  }
  if (request.input_files.size() > limits.max_input_files) {
    return FailResult(request.operation_id, "COMPILE", ErrorCode::kResourceLimit,
                      "Input file count exceeds configured resource limit.", started, &diag);
  }

  const fs::path ws_root(request.workspace_root);
  fs::path out_dir;
  if (!ResolveContained(ws_root, request.output_directory, &out_dir)) {
    return FailResult(request.operation_id, "COMPILE", ErrorCode::kInputInvalid,
                      "outputDirectory escapes operation workspace.", started, &diag);
  }

  std::uint64_t total_bytes = 0;
  std::vector<fs::path> resolved_inputs;
  resolved_inputs.reserve(request.input_files.size());
  std::error_code ec;

  for (const auto& raw_file : request.input_files) {
    if (ConsumeCancelled(request.operation_id)) {
      return FailResult(request.operation_id, "COMPILE", ErrorCode::kCancelled,
                        "Compile operation cancelled.", started, &diag);
    }
    fs::path resolved;
    if (!ResolveContained(ws_root, raw_file, &resolved) || !fs::is_regular_file(resolved, ec)) {
      return FailResult(request.operation_id, "COMPILE", ErrorCode::kInputInvalid,
                        "Invalid or missing input resource file inside workspace.", started, &diag);
    }
    const std::uint64_t sz = fs::file_size(resolved, ec);
    if (ec || sz > limits.max_single_file_bytes) {
      return FailResult(request.operation_id, "COMPILE", ErrorCode::kResourceLimit,
                        "Single resource file exceeds maximum allowed size.", started, &diag);
    }
    total_bytes += sz;
    if (total_bytes > limits.max_total_input_bytes) {
      return FailResult(request.operation_id, "COMPILE", ErrorCode::kResourceLimit,
                        "Total resource input bytes exceed maximum allowed size.", started, &diag);
    }
    resolved_inputs.push_back(std::move(resolved));
  }

  if (ConsumeCancelled(request.operation_id)) {
    return FailResult(request.operation_id, "COMPILE", ErrorCode::kCancelled,
                      "Compile operation cancelled.", started, &diag);
  }

  fs::create_directories(out_dir, ec);
  if (ec) {
    return FailResult(request.operation_id, "COMPILE", ErrorCode::kOutputInvalid,
                      "Unable to create compiled resource output directory.", started, &diag);
  }

#if defined(REA_HAVE_AOSP_AAPT2)
  std::vector<std::string> input_strs;
  input_strs.reserve(resolved_inputs.size());
  for (const auto& p : resolved_inputs) input_strs.push_back(p.string());

  std::vector<const char*> c_inputs;
  c_inputs.reserve(input_strs.size());
  for (const auto& s : input_strs) c_inputs.push_back(s.c_str());

  const std::string out_dir_str = out_dir.string();
  char err_buf[2048] = {0};
  const int rc = aapt2_embed_compile(c_inputs.data(), c_inputs.size(), out_dir_str.c_str(),
                                     request.pseudo_localize ? 1 : 0, err_buf, sizeof(err_buf));
  if (err_buf[0] != '\0') diag.Add(err_buf, request.workspace_root);
  if (rc != 0) {
    return FailResult(request.operation_id, "COMPILE", ErrorCode::kCompileFailed,
                      "AAPT2 compile failed. See diagnostics.", started, &diag);
  }

  OperationResult ok;
  ok.operation_id = request.operation_id;
  ok.stage = "COMPILE";
  ok.version = GetVersion();
  ok.abi = GetAbi();
  ok.diagnostics = diag.entries;
  for (const auto& entry : fs::recursive_directory_iterator(out_dir, ec)) {
    if (entry.is_regular_file(ec) && entry.path().extension() == ".flat" &&
        entry.file_size(ec) > 0) {
      ok.output_files.push_back(fs::relative(entry.path(), ws_root, ec).string());
    }
  }
  if (ok.output_files.empty()) {
    return FailResult(request.operation_id, "COMPILE", ErrorCode::kOutputInvalid,
                      "AAPT2 compile produced no non-empty .flat artifacts.", started, &diag);
  }
  ok.success = true;
  ok.message = "Compiled resource files into .flat artifacts.";
  ok.duration_ms = NowMs() - started;
  return ok;
#else
  diag.Add("librea_aapt2.so was compiled without REA_AAPT2_SOURCE_DIR (AOSP AAPT2 static libs).",
           request.workspace_root);
  return FailResult(request.operation_id, "COMPILE", ErrorCode::kNotPackaged,
                    "AOSP AAPT2 native compiler backend is not linked into librea_aapt2.so.",
                    started, &diag);
#endif
}

OperationResult Link(const LinkRequest& request, const ResourceLimits& limits) {
  const std::uint64_t started = NowMs();
  DiagnosticsCollector diag;
  diag.max_entries = limits.max_diagnostics;
  diag.max_length = limits.max_diagnostic_length;

  if (!IsSafeOperationId(request.operation_id) || request.workspace_root.empty() ||
      request.manifest.empty() || request.android_jar.empty() || request.output_apk.empty() ||
      request.compiled_resource_files.empty()) {
    return FailResult(request.operation_id, "LINK", ErrorCode::kInputInvalid,
                      "operationId, workspaceRoot, manifest, androidJar, compiledResourceFiles, and outputApk are required.",
                      started, &diag);
  }

  const fs::path ws_root(request.workspace_root);
  fs::path manifest_path;
  fs::path android_jar_path;
  fs::path out_apk_path;
  std::error_code ec;

  if (!ResolveContained(ws_root, request.manifest, &manifest_path) ||
      !fs::is_regular_file(manifest_path, ec)) {
    return FailResult(request.operation_id, "LINK", ErrorCode::kInputInvalid,
                      "Invalid or missing AndroidManifest.xml inside workspace.", started, &diag);
  }
  if (!ResolveContained(ws_root, request.android_jar, &android_jar_path) ||
      !fs::is_regular_file(android_jar_path, ec)) {
    return FailResult(request.operation_id, "LINK", ErrorCode::kInputInvalid,
                      "Invalid or missing android.jar framework archive inside workspace.", started,
                      &diag);
  }
  if (!ResolveContained(ws_root, request.output_apk, &out_apk_path)) {
    return FailResult(request.operation_id, "LINK", ErrorCode::kInputInvalid,
                      "outputApk escapes operation workspace.", started, &diag);
  }

  std::vector<fs::path> compiled_paths;
  compiled_paths.reserve(request.compiled_resource_files.size());
  for (const auto& f : request.compiled_resource_files) {
    fs::path p;
    if (!ResolveContained(ws_root, f, &p) || !fs::is_regular_file(p, ec)) {
      return FailResult(request.operation_id, "LINK", ErrorCode::kInputInvalid,
                        "Invalid or missing compiled .flat resource file inside workspace.",
                        started, &diag);
    }
    compiled_paths.push_back(std::move(p));
  }

  if (ConsumeCancelled(request.operation_id)) {
    return FailResult(request.operation_id, "LINK", ErrorCode::kCancelled,
                      "Link operation cancelled.", started, &diag);
  }

  fs::create_directories(out_apk_path.parent_path(), ec);
  if (ec) {
    return FailResult(request.operation_id, "LINK", ErrorCode::kOutputInvalid,
                      "Unable to create parent directory for linked resource APK.", started, &diag);
  }

#if defined(REA_HAVE_AOSP_AAPT2)
  std::vector<std::string> flat_strs;
  flat_strs.reserve(compiled_paths.size());
  for (const auto& p : compiled_paths) flat_strs.push_back(p.string());
  std::vector<const char*> c_flats;
  c_flats.reserve(flat_strs.size());
  for (const auto& s : flat_strs) c_flats.push_back(s.c_str());

  const std::string manifest_str = manifest_path.string();
  const std::string jar_str = android_jar_path.string();
  const std::string out_str = out_apk_path.string();
  char err_buf[2048] = {0};
  const int rc = aapt2_embed_link(
      c_flats.data(), c_flats.size(), manifest_str.c_str(), jar_str.c_str(),
      out_str.c_str(), request.package_id, request.min_sdk, request.target_sdk,
      err_buf, sizeof(err_buf));
  if (err_buf[0] != '\0') diag.Add(err_buf, request.workspace_root);
  if (rc != 0) {
    return FailResult(request.operation_id, "LINK", ErrorCode::kLinkFailed,
                      "AAPT2 link failed. See diagnostics.", started, &diag);
  }

  if (!fs::is_regular_file(out_apk_path, ec) || fs::file_size(out_apk_path, ec) == 0) {
    return FailResult(request.operation_id, "LINK", ErrorCode::kOutputInvalid,
                      "AAPT2 link produced a missing or empty resource archive.", started, &diag);
  }

  OperationResult ok;
  ok.success = true;
  ok.operation_id = request.operation_id;
  ok.stage = "LINK";
  ok.version = GetVersion();
  ok.abi = GetAbi();
  ok.message = "Linked compiled resources into resource package.";
  ok.output_files.push_back(request.output_apk);
  ok.diagnostics = diag.entries;
  ok.duration_ms = NowMs() - started;
  return ok;
#else
  diag.Add("librea_aapt2.so was compiled without REA_AAPT2_SOURCE_DIR (AOSP AAPT2 static libs).",
           request.workspace_root);
  return FailResult(request.operation_id, "LINK", ErrorCode::kNotPackaged,
                    "AOSP AAPT2 native linker backend is not linked into librea_aapt2.so.",
                    started, &diag);
#endif
}

SelfTestResult RunSelfTest(const std::string& temp_workspace_root) {
  SelfTestResult st;
  st.abi = GetAbi();
  st.version = GetVersion();
  st.jni_initialized = Initialize();
  if (!st.jni_initialized) {
    st.failure_code = ErrorCode::kJniInitFailed;
    st.message = "AAPT2 JNI initialization failed.";
    return st;
  }

#if !defined(REA_HAVE_AOSP_AAPT2)
  (void)temp_workspace_root;
  st.failure_code = ErrorCode::kNotPackaged;
  st.message = "Native JNI shell loaded, but AOSP AAPT2 static compiler backend is not packaged.";
  return st;
#else
  std::error_code ec;
  const fs::path root(temp_workspace_root);
  fs::create_directories(root / "res/values", ec);
  std::ofstream xml(root / "res/values/strings.xml");
  xml << "<?xml version=\"1.0\" encoding=\"utf-8\"?>"
      << "<resources><string name=\"rea_selftest\">ok</string></resources>\n";
  xml.close();

  CompileRequest creq;
  creq.workspace_root = root.string();
  creq.operation_id = "rea-aapt2-selftest-compile";
  creq.input_files = {"res/values/strings.xml"};
  creq.resource_root = "res";
  creq.output_directory = "out";
  const OperationResult cres = Compile(creq);
  if (!cres.success) {
    st.failure_code = ErrorCode::kCompileFailed;
    st.message = "On-device AAPT2 compile self-test failed: " + cres.message;
    return st;
  }
  st.compile_passed = true;

  std::ofstream mf(root / "AndroidManifest.xml");
  mf << "<?xml version=\"1.0\" encoding=\"utf-8\"?>"
     << "<manifest xmlns:android=\"http://schemas.android.com/apk/res/android\" "
     << "package=\"com.rea.selftest\" android:versionCode=\"1\" android:versionName=\"1.0\">"
     << "<application android:label=\"@string/rea_selftest\"/></manifest>\n";
  mf.close();

  // Linking requires a valid workspace android.jar provided by the Kotlin caller.
  if (!fs::is_regular_file(root / "android.jar", ec)) {
    st.failure_code = ErrorCode::kLinkFailed;
    st.message = "Compile self-test passed; link self-test skipped because android.jar fixture is missing.";
    return st;
  }

  LinkRequest lreq;
  lreq.workspace_root = root.string();
  lreq.operation_id = "rea-aapt2-selftest-link";
  lreq.compiled_resource_files = cres.output_files;
  lreq.manifest = "AndroidManifest.xml";
  lreq.android_jar = "android.jar";
  lreq.output_apk = "out/resources.ap_";
  const OperationResult lres = Link(lreq);
  if (!lres.success) {
    st.failure_code = ErrorCode::kLinkFailed;
    st.message = "On-device AAPT2 link self-test failed: " + lres.message;
    return st;
  }
  st.link_passed = true;
  st.message = "On-device AAPT2 compile and link self-tests passed.";
  return st;
#endif
}

}  // namespace rea::aapt2
