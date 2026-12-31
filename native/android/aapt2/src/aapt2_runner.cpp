#include "aapt2_bridge.h"

#include <atomic>
#include <chrono>
#include <deque>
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

constexpr std::size_t kMaxCancelRegistryEntries = 512;

std::mutex g_cancel_mutex;
std::unordered_set<std::string> g_cancelled_ops;
std::deque<std::string> g_cancel_order;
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

bool HasZipMagic(const fs::path& file_path) {
  std::ifstream in(file_path, std::ios::binary);
  if (!in.is_open()) return false;
  char magic[4] = {0, 0, 0, 0};
  in.read(magic, 4);
  if (in.gcount() < 4) return false;
  return static_cast<unsigned char>(magic[0]) == 0x50 &&
         static_cast<unsigned char>(magic[1]) == 0x4b &&
         (static_cast<unsigned char>(magic[2]) == 0x03 ||
          static_cast<unsigned char>(magic[2]) == 0x05) &&
         (static_cast<unsigned char>(magic[3]) == 0x04 ||
          static_cast<unsigned char>(magic[3]) == 0x06);
}

bool ConsumeCancelled(const std::string& operation_id) {
  std::lock_guard<std::mutex> lock(g_cancel_mutex);
  auto it = g_cancelled_ops.find(operation_id);
  if (it == g_cancelled_ops.end()) return false;
  g_cancelled_ops.erase(it);
  return true;
}

bool IsDeadlineExceeded(std::uint64_t started_ms, std::uint64_t timeout_ms) {
  if (timeout_ms == 0) return false;
  return (NowMs() - started_ms) >= timeout_ms;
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
                           std::uint64_t started_ms, DiagnosticsCollector* diag,
                           bool cancellation_requested = false) {
  OperationResult res;
  res.success = false;
  res.operation_id = op_id;
  res.stage = stage;
  res.error_code = code;
  res.message = message;
  res.duration_ms = NowMs() - started_ms;
  res.version = GetVersion();
  res.abi = GetAbi();
  res.cancellation_requested = cancellation_requested;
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
  if (g_cancelled_ops.find(operation_id) == g_cancelled_ops.end()) {
    while (g_cancel_order.size() >= kMaxCancelRegistryEntries) {
      g_cancelled_ops.erase(g_cancel_order.front());
      g_cancel_order.pop_front();
    }
    g_cancel_order.push_back(operation_id);
  }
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
  if (!request.resource_root.empty()) {
    fs::path res_root;
    if (!ResolveContained(ws_root, request.resource_root, &res_root)) {
      return FailResult(request.operation_id, "COMPILE", ErrorCode::kInputInvalid,
                        "resourceRoot escapes operation workspace.", started, &diag);
    }
  }
  for (const auto& inc_dir : request.include_directories) {
    fs::path resolved_inc;
    if (!ResolveContained(ws_root, inc_dir, &resolved_inc)) {
      return FailResult(request.operation_id, "COMPILE", ErrorCode::kInputInvalid,
                        "includeDirectories entry escapes operation workspace.", started, &diag);
    }
  }

  std::uint64_t total_bytes = 0;
  std::vector<fs::path> resolved_inputs;
  resolved_inputs.reserve(request.input_files.size());
  std::error_code ec;
  const std::uint64_t effective_timeout_ms =
      request.timeout_ms > 0 ? request.timeout_ms : limits.default_timeout_ms;

  for (const auto& raw_file : request.input_files) {
    if (ConsumeCancelled(request.operation_id)) {
      return FailResult(request.operation_id, "COMPILE", ErrorCode::kCancelled,
                        "Compile operation cancelled before execution.", started, &diag, true);
    }
    if (IsDeadlineExceeded(started, effective_timeout_ms)) {
      return FailResult(request.operation_id, "COMPILE", ErrorCode::kTimeout,
                        "Compile operation exceeded deadline during input validation.", started, &diag);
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
                      "Compile operation cancelled before native invocation.", started, &diag, true);
  }
  if (IsDeadlineExceeded(started, effective_timeout_ms)) {
    return FailResult(request.operation_id, "COMPILE", ErrorCode::kTimeout,
                      "Compile operation exceeded deadline before native invocation.", started, &diag);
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
  const bool post_cancel = ConsumeCancelled(request.operation_id);
  if (post_cancel) {
    return FailResult(request.operation_id, "COMPILE", ErrorCode::kCancelled,
                      "Cancellation was requested during compile; native call returned and outputs were discarded.",
                      started, &diag, true);
  }
  if (IsDeadlineExceeded(started, effective_timeout_ms)) {
    return FailResult(request.operation_id, "COMPILE", ErrorCode::kTimeout,
                      "Compile operation exceeded deadline; native call returned and outputs were discarded.",
                      started, &diag);
  }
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
    if (ec) {
      return FailResult(request.operation_id, "COMPILE", ErrorCode::kOutputInvalid,
                        "Failed enumerating compiled resource output directory.", started, &diag);
    }
    if (entry.is_regular_file(ec) && !ec && entry.path().extension() == ".flat" &&
        entry.file_size(ec) > 0 && !ec) {
      const fs::path rel = fs::relative(entry.path(), ws_root, ec);
      if (ec || rel.empty()) {
        return FailResult(request.operation_id, "COMPILE", ErrorCode::kOutputInvalid,
                          "Unable to compute workspace-relative path for compiled .flat output.",
                          started, &diag);
      }
      ok.output_files.push_back(rel.generic_string());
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
  return FailResult(request.operation_id, "COMPILE", ErrorCode::kBackendNotLinked,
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
    return FailResult(request.operation_id, "LINK", ErrorCode::kFrameworkJarInvalid,
                      "Invalid or missing android.jar framework archive inside workspace.", started,
                      &diag);
  }
  if (!HasZipMagic(android_jar_path)) {
    return FailResult(request.operation_id, "LINK", ErrorCode::kFrameworkJarInvalid,
                      "android.jar framework archive failed ZIP header validation.", started,
                      &diag);
  }
  if (!ResolveContained(ws_root, request.output_apk, &out_apk_path)) {
    return FailResult(request.operation_id, "LINK", ErrorCode::kInputInvalid,
                      "outputApk escapes operation workspace.", started, &diag);
  }
  if (!request.assets_directory.empty()) {
    fs::path assets_path;
    if (!ResolveContained(ws_root, request.assets_directory, &assets_path)) {
      return FailResult(request.operation_id, "LINK", ErrorCode::kInputInvalid,
                        "assetsDirectory escapes operation workspace.", started, &diag);
    }
  }
  for (const auto& res_dir : request.resource_directories) {
    fs::path resolved_res_dir;
    if (!ResolveContained(ws_root, res_dir, &resolved_res_dir)) {
      return FailResult(request.operation_id, "LINK", ErrorCode::kInputInvalid,
                        "resourceDirectories entry escapes operation workspace.", started, &diag);
    }
  }

  const std::uint64_t effective_timeout_ms =
      request.timeout_ms > 0 ? request.timeout_ms : limits.default_timeout_ms;
  std::vector<fs::path> compiled_paths;
  compiled_paths.reserve(request.compiled_resource_files.size());
  for (const auto& f : request.compiled_resource_files) {
    if (ConsumeCancelled(request.operation_id)) {
      return FailResult(request.operation_id, "LINK", ErrorCode::kCancelled,
                        "Link operation cancelled before execution.", started, &diag, true);
    }
    if (IsDeadlineExceeded(started, effective_timeout_ms)) {
      return FailResult(request.operation_id, "LINK", ErrorCode::kTimeout,
                        "Link operation exceeded deadline during input validation.", started, &diag);
    }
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
                      "Link operation cancelled before native invocation.", started, &diag, true);
  }
  if (IsDeadlineExceeded(started, effective_timeout_ms)) {
    return FailResult(request.operation_id, "LINK", ErrorCode::kTimeout,
                      "Link operation exceeded deadline before native invocation.", started, &diag);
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
  const bool post_cancel = ConsumeCancelled(request.operation_id);
  if (post_cancel) {
    return FailResult(request.operation_id, "LINK", ErrorCode::kCancelled,
                      "Cancellation was requested during link; native call returned and output was discarded.",
                      started, &diag, true);
  }
  if (IsDeadlineExceeded(started, effective_timeout_ms)) {
    return FailResult(request.operation_id, "LINK", ErrorCode::kTimeout,
                      "Link operation exceeded deadline; native call returned and output was discarded.",
                      started, &diag);
  }
  if (rc != 0) {
    return FailResult(request.operation_id, "LINK", ErrorCode::kLinkFailed,
                      "AAPT2 link failed. See diagnostics.", started, &diag);
  }

  if (!fs::is_regular_file(out_apk_path, ec) || fs::file_size(out_apk_path, ec) == 0 ||
      !HasZipMagic(out_apk_path)) {
    return FailResult(request.operation_id, "LINK", ErrorCode::kOutputInvalid,
                      "AAPT2 link produced a missing, empty, or non-ZIP resource archive.", started,
                      &diag);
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
  return FailResult(request.operation_id, "LINK", ErrorCode::kBackendNotLinked,
                    "AOSP AAPT2 native linker backend is not linked into librea_aapt2.so.",
                    started, &diag);
#endif
}

SelfTestResult RunSelfTest(const std::string& temp_workspace_root) {
  const std::uint64_t started = NowMs();
  SelfTestResult st;
  st.abi = GetAbi();
  st.version = GetVersion();
  st.jni_initialized = Initialize();
  if (!st.jni_initialized) {
    st.failure_code = ErrorCode::kJniInitFailed;
    st.message = "AAPT2 JNI initialization failed.";
    st.duration_ms = NowMs() - started;
    return st;
  }

#if !defined(REA_HAVE_AOSP_AAPT2)
  (void)temp_workspace_root;
  st.failure_code = ErrorCode::kBackendNotLinked;
  st.message = "Native JNI shell loaded, but AOSP AAPT2 static compiler backend is not linked.";
  st.duration_ms = NowMs() - started;
  return st;
#else
  std::error_code ec;
  const fs::path root(temp_workspace_root);
  if (root.empty() || !fs::is_directory(root, ec)) {
    st.failure_code = ErrorCode::kFixtureMissing;
    st.message = "Self-test workspace directory does not exist.";
    st.duration_ms = NowMs() - started;
    return st;
  }
  const fs::path run_dir = root / "rea_selftest_run";
  fs::create_directories(run_dir / "res/values", ec);
  if (ec) {
    st.failure_code = ErrorCode::kOutputInvalid;
    st.message = "Unable to create isolated AAPT2 self-test subdirectory.";
    st.duration_ms = NowMs() - started;
    return st;
  }
  std::ofstream xml(run_dir / "res/values/strings.xml");
  xml << "<?xml version=\"1.0\" encoding=\"utf-8\"?>"
      << "<resources><string name=\"rea_selftest\">ok</string></resources>\n";
  xml.close();

  CompileRequest creq;
  creq.workspace_root = run_dir.string();
  creq.operation_id = "rea-aapt2-selftest-compile";
  creq.input_files = {"res/values/strings.xml"};
  creq.resource_root = "res";
  creq.output_directory = "out";
  const OperationResult cres = Compile(creq);
  if (!cres.success) {
    st.failure_code = cres.error_code != ErrorCode::kNone ? cres.error_code : ErrorCode::kCompileFailed;
    st.message = "On-device AAPT2 compile self-test failed: " + cres.message;
    st.duration_ms = NowMs() - started;
    return st;
  }
  st.compile_passed = true;

  std::ofstream mf(run_dir / "AndroidManifest.xml");
  mf << "<?xml version=\"1.0\" encoding=\"utf-8\"?>"
     << "<manifest xmlns:android=\"http://schemas.android.com/apk/res/android\" "
     << "package=\"com.rea.selftest\" android:versionCode=\"1\" android:versionName=\"1.0\">"
     << "<application android:label=\"@string/rea_selftest\"/></manifest>\n";
  mf.close();

  // Linking requires a valid workspace android.jar fixture staged by the Kotlin caller.
  const fs::path staged_jar = root / "android.jar";
  if (!fs::is_regular_file(staged_jar, ec) || !HasZipMagic(staged_jar)) {
    st.failure_code = ErrorCode::kFixtureMissing;
    st.message = "Compile self-test passed; link self-test could not run because android.jar fixture is missing or invalid.";
    st.duration_ms = NowMs() - started;
    return st;
  }
  fs::copy_file(staged_jar, run_dir / "android.jar", fs::copy_options::overwrite_existing, ec);
  if (ec) {
    st.failure_code = ErrorCode::kFixtureMissing;
    st.message = "Unable to stage android.jar fixture into isolated self-test directory.";
    st.duration_ms = NowMs() - started;
    return st;
  }

  LinkRequest lreq;
  lreq.workspace_root = run_dir.string();
  lreq.operation_id = "rea-aapt2-selftest-link";
  lreq.compiled_resource_files = cres.output_files;
  lreq.manifest = "AndroidManifest.xml";
  lreq.android_jar = "android.jar";
  lreq.output_apk = "out/resources.ap_";
  const OperationResult lres = Link(lreq);
  if (!lres.success) {
    st.failure_code = lres.error_code != ErrorCode::kNone ? lres.error_code : ErrorCode::kLinkFailed;
    st.message = "On-device AAPT2 link self-test failed: " + lres.message;
    st.duration_ms = NowMs() - started;
    return st;
  }
  st.link_passed = true;
  st.message = "On-device AAPT2 compile and link self-tests passed.";
  st.duration_ms = NowMs() - started;
  return st;
#endif
}

}  // namespace rea::aapt2
