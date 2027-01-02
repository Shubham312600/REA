import {
  copyFileSync,
  existsSync,
  rmSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { createHash } from 'node:crypto';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const APP_PACKAGE = 'com.aistudio.apkinspector.vkmqtr';
export const PLUGIN_PACKAGE = `${APP_PACKAGE}.plugins`;
export const KOTLIN_VERSION = '2.1.20';

/**
 * Official RikkaApps/Shizuku-API Maven version (verify resolution in GitHub Actions CI).
 * Can be overridden safely via REA_SHIZUKU_API_VERSION (strict semver only).
 */
export const DEFAULT_SHIZUKU_API_VERSION = '13.1.5';
export const DEFAULT_APKSIG_VERSION = '8.7.3';
export const DEFAULT_SMALI_VERSION = '3.0.10';
export const DEFAULT_CREDENTIALS_VERSION = '1.3.0';
export const DEFAULT_GOOGLEID_VERSION = '1.1.1';
const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?$/;

function resolveSemverOverride(override, fallback, label) {
  if (!override || !String(override).trim()) return fallback;
  const clean = String(override).trim();
  if (!SEMVER_RE.test(clean)) {
    throw new Error(`Invalid ${label} version "${clean}". Expected strict semver (e.g. ${fallback}).`);
  }
  return clean;
}

export function resolveShizukuApiVersion(override = process.env.REA_SHIZUKU_API_VERSION) {
  return resolveSemverOverride(override, DEFAULT_SHIZUKU_API_VERSION, 'Shizuku API');
}

export function resolveApksigVersion(override = process.env.REA_APKSIG_VERSION) {
  return resolveSemverOverride(override, DEFAULT_APKSIG_VERSION, 'apksig');
}

export function resolveSmaliVersion(override = process.env.REA_SMALI_VERSION) {
  return resolveSemverOverride(override, DEFAULT_SMALI_VERSION, 'smali');
}

export const REA_PLUGIN_CLASSES = [
  'ReaCapabilitiesPlugin',
  'ReaDocumentPickerPlugin',
  'ReaWorkspacePlugin',
  'ReaPackageInstallerPlugin',
  'ReaInstalledAppsPlugin',
  'ReaDiagnosticsPlugin',
  'ReaApkBuilderPlugin',
  'ReaGoogleAuthPlugin',
];

export const OPTIONAL_LOCAL_EXECUTION_PLUGINS = [
  'ReaShizukuPlugin',
  'ReaScreenCapturePlugin',
];

export const FORBIDDEN_MANIFEST_PERMISSIONS = [
  'android.permission.QUERY_ALL_PACKAGES',
  'android.permission.READ_LOGS',
  'android.permission.MANAGE_EXTERNAL_STORAGE',
];

const GRADLE_MARKER = '// REA_KOTLIN_PLUGINS_CONFIG';
const SHIZUKU_DEPS_MARKER = '// REA_SHIZUKU_DEPENDENCIES';
const APK_BUILD_DEPS_MARKER = '// REA_APK_BUILD_DEPENDENCIES';
const APK_BUILD_PACKAGING_MARKER = '// REA_APK_BUILD_PACKAGING_EXCLUDES';
const GOOGLE_AUTH_DEPS_MARKER = '// REA_GOOGLE_AUTH_DEPENDENCIES';
const REGISTER_MARKER = '// REA_NATIVE_PLUGIN_REGISTRATION';
const MANIFEST_MARKER = '<!-- REA_LEAST_PRIVILEGE_DECLARATIONS -->';
const RECEIVER_MARKER = '<!-- REA_INSTALL_STATUS_RECEIVER -->';
const SHIZUKU_MANIFEST_MARKER = '<!-- REA_SHIZUKU_PROVIDER -->';
const SHIZUKU_QUERY_MARKER = '<!-- REA_SHIZUKU_QUERY -->';
const ACCESSIBILITY_MANIFEST_MARKER = '<!-- REA_ACCESSIBILITY_SERVICE -->';
const CAPTURE_MANIFEST_MARKER = '<!-- REA_SCREEN_CAPTURE_SERVICE -->';
const CAPTURE_PERMS_MARKER = '<!-- REA_SCREEN_CAPTURE_PERMISSIONS -->';
const OAUTH_DEEP_LINK_MARKER = '<!-- REA_OAUTH_DEEP_LINK -->';
const OAUTH_INTENT_MARKER = '// REA_OAUTH_DEEP_LINK_HANDLER';

export function detectJavaVersion(appGradleText, capacitorBuildGradleText = '') {
  const combined = `${appGradleText}\n${capacitorBuildGradleText}`;
  const match = /JavaVersion\.VERSION_(\d+)/.exec(combined);
  if (match && Number(match[1]) >= 17) {
    return match[1];
  }
  return '17';
}

export function stripGroovyComments(content = '') {
  return content
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/[^\n]*/g, '');
}

export function detectAgpMajorVersion(rootGradleText = '', gradleWrapperPropsText = '') {
  const classpathMatch = /com\.android\.tools\.build:gradle:(\d+)/.exec(rootGradleText);
  if (classpathMatch) {
    return Number(classpathMatch[1]);
  }
  const pluginDslMatch = /com\.android\.application['"]\s*(?:version\s*['"]|\s*\)\s*version\s*['"])(\d+)/.exec(rootGradleText);
  if (pluginDslMatch) {
    return Number(pluginDslMatch[1]);
  }
  if (/gradle-9\./.test(gradleWrapperPropsText)) {
    return 9;
  }
  return 8;
}

export function detectCompileSdkVersion(
  variablesGradleText = '',
  appGradleText = '',
  capacitorLibGradleText = '',
) {
  const cleanVars = stripGroovyComments(variablesGradleText);
  const varMatch = /(?:ext\.)?compileSdkVersion\s*(?:=\s*|\s+)['"]?(\d+)['"]?/.exec(cleanVars);
  if (varMatch) {
    return varMatch[1];
  }
  const cleanApp = stripGroovyComments(appGradleText);
  const appTernaryMatch = /compileSdk(?:Version)?\s*(?:=\s*|\s+)rootProject\.hasProperty\([^)]*\)\s*\?[^:\n]+:\s*(\d+)/.exec(cleanApp);
  if (appTernaryMatch) {
    return appTernaryMatch[1];
  }
  const appMatch = /\bcompileSdk(?:Version)?\s*(?:=\s*|\s+)(\d+)\b/.exec(cleanApp);
  if (appMatch) {
    return appMatch[1];
  }
  const cleanCapLib = stripGroovyComments(capacitorLibGradleText);
  const capLibMatch = /compileSdk(?:Version)?\s*(?:=\s*|\s+)rootProject\.hasProperty\([^)]*\)\s*\?[^:\n]+:\s*(\d+)/.exec(cleanCapLib)
    ?? /\bcompileSdk(?:Version)?\s*(?:=\s*|\s+)(\d+)\b/.exec(cleanCapLib);
  if (capLibMatch) {
    return capLibMatch[1];
  }
  return null;
}

export const MAX_STABLE_TARGET_SDK = 36;

export function detectTargetSdkVersion(variablesGradleText = '', appGradleText = '') {
  const cleanVars = stripGroovyComments(variablesGradleText);
  const varMatch = /(?:ext\.)?targetSdkVersion\s*(?:=\s*|\s+)['"]?(\d+)['"]?/.exec(cleanVars);
  if (varMatch) {
    return varMatch[1];
  }
  const cleanApp = stripGroovyComments(appGradleText);
  const appMatch = /\btargetSdk(?:Version)?\s*(?:=\s*|\s+)(\d+)\b/.exec(cleanApp);
  if (appMatch) {
    return appMatch[1];
  }
  return null;
}

export function patchVariablesGradle(content = '', maxTargetSdk = MAX_STABLE_TARGET_SDK) {
  return content.replace(
    /((?:ext\.)?targetSdkVersion\s*(?:=\s*|\s+))['"]?(\d+)['"]?/g,
    (match, prefix, rawNum) => {
      const parsed = Number(rawNum);
      if (Number.isFinite(parsed) && parsed > maxTargetSdk) {
        return `${prefix}${maxTargetSdk}`;
      }
      return match;
    },
  );
}

export function sanitizeGradlePropertiesForAgp9(content = '') {
  return content
    .replace(/^\s*android\.sdk\.defaultTargetSdkToCompileSdkIfUnset\s*=\s*false\s*\r?\n?/gm, '')
    .replace(/^\s*android\.builtInKotlin\s*=\s*false\s*\r?\n?/gm, '')
    .replace(/^\s*android\.newDsl\s*=\s*false\s*\r?\n?/gm, '');
}

export function hasExplicitNumericCompileSdk(appGradleText = '') {
  const clean = stripGroovyComments(appGradleText);
  return /\bcompileSdk(?:Version)?\s*(?:=\s*|\s+)\d+\b/.test(clean);
}

export function patchRootBuildGradle(content, gradleWrapperPropsText = '') {
  if (content.includes(GRADLE_MARKER) || content.includes('kotlin-gradle-plugin')) {
    return content;
  }
  const agpMajor = detectAgpMajorVersion(content, gradleWrapperPropsText);
  if (agpMajor >= 9) {
    // AGP 9+ bundles Kotlin support natively; adding kotlin-gradle-plugin conflicts with it.
    return `${content.trimEnd()}\n\n${GRADLE_MARKER}: AGP ${agpMajor} provides built-in Kotlin support\n`;
  }
  const depsPattern = /(buildscript\s*\{[\s\S]*?dependencies\s*\{)/;
  if (!depsPattern.test(content)) {
    throw new Error('Could not locate buildscript.dependencies block in android/build.gradle.');
  }
  return content.replace(
    depsPattern,
    `$1\n        ${GRADLE_MARKER}\n        classpath "org.jetbrains.kotlin:kotlin-gradle-plugin:${KOTLIN_VERSION}"`,
  );
}

export const PROGUARD_MARKER = '// REA-PROGUARD-RULES-V1';
export const REA_PROGUARD_RULES = `${PROGUARD_MARKER}
# Capacitor core & annotated plugin methods
-keep @com.getcapacitor.annotation.CapacitorPlugin class * { *; }
-keepclassmembers class * {
    @com.getcapacitor.PluginMethod public *;
    @com.getcapacitor.annotation.ActivityCallback *;
    @com.getcapacitor.annotation.PermissionCallback *;
}
-keep class com.getcapacitor.** { *; }

# REA native plugins, receivers, services, and JNI AAPT2 bridge
-keep class com.aistudio.apkinspector.** { *; }
-keepclasseswithmembernames class * {
    native <methods>;
}

# Android build toolchain (apksig + smali/baksmali)
-keep class com.android.apksig.** { *; }
-keep class com.android.tools.smali.** { *; }
-dontwarn com.android.tools.smali.**
-dontwarn org.jf.**

# Shizuku IPC & UserService binders
-keep class rikka.shizuku.** { *; }
-keep class moe.shizuku.** { *; }
-keep interface rikka.shizuku.** { *; }

# AndroidX Credential Manager & Google Identity
-keep class androidx.credentials.** { *; }
-keep class com.google.android.libraries.identity.googleid.** { *; }
-dontwarn androidx.credentials.**
`;

export function patchProguardRules(content = '') {
  if (content.includes(PROGUARD_MARKER)) return content;
  const trimmed = content.trimEnd();
  return trimmed.length > 0 ? `${trimmed}\n\n${REA_PROGUARD_RULES}` : REA_PROGUARD_RULES;
}

export function patchAppBuildGradle(content, javaVersion = '17', options = {}) {
  const agpMajor = typeof options.agpMajor === 'number' ? options.agpMajor : 8;
  const compileSdkVersion = options.compileSdkVersion ?? null;
  const targetSdkVersion = options.targetSdkVersion ?? null;
  let updated = content;

  // Keep release minifyEnabled false by default until R8 rules are verified on physical Android 12-16 devices.
  // Set options.enableMinify = true (or REA_ENABLE_MINIFY=true) to test release shrinking with the injected ProGuard rules.
  const enableMinify =
    options.enableMinify !== undefined
      ? Boolean(options.enableMinify)
      : process.env.REA_ENABLE_MINIFY === 'true';
  if (!enableMinify) {
    updated = updated.replace(/(\brelease\s*\{[\s\S]*?\bminifyEnabled\s*(?:=\s*)?)true\b/, '$1false');
  }

  if (agpMajor >= 9) {
    // AGP 9+ includes built-in Kotlin; legacy kotlin-android plugin breaks the build.
    updated = updated.replace(/^\s*apply\s+plugin:\s*['"](?:kotlin-android|org\.jetbrains\.kotlin\.android)['"]\s*\r?\n/gm, '');

    if (compileSdkVersion) {
      const dynamicCompileSdkPattern = /\bcompileSdk(?:Version)?\s*(?:=\s*|\s+)(?:rootProject\.hasProperty\([^)]*\)\s*\?[^:\n]+:\s*\d+|rootProject\.ext\.compileSdkVersion|compileSdkVersion)\b/;
      if (dynamicCompileSdkPattern.test(updated)) {
        updated = updated.replace(dynamicCompileSdkPattern, `compileSdk = ${compileSdkVersion}`);
      } else if (!hasExplicitNumericCompileSdk(updated)) {
        const androidBlockPattern = /(\bandroid\s*\{)/;
        if (!androidBlockPattern.test(updated)) {
          throw new Error('Could not locate android block in android/app/build.gradle.');
        }
        updated = updated.replace(androidBlockPattern, `$1\n    compileSdk = ${compileSdkVersion}`);
      }
    }

    if (targetSdkVersion && !/\btargetSdk(?:Version)?\b/.test(stripGroovyComments(updated))) {
      const defaultConfigPattern = /(\bdefaultConfig\s*\{)/;
      if (defaultConfigPattern.test(updated)) {
        updated = updated.replace(defaultConfigPattern, `$1\n        targetSdk = ${targetSdkVersion}`);
      }
    }

    if (!updated.includes(GRADLE_MARKER)) {
      updated += `

${GRADLE_MARKER}
kotlin {
    compilerOptions {
        jvmTarget.set(org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_${javaVersion})
    }
}
`;
    }
    return updated;
  }

  // Legacy AGP 8.x path
  if (!updated.includes('kotlin-android') && !updated.includes('org.jetbrains.kotlin.android')) {
    const appPluginPattern = /(apply\s+plugin:\s*['"]com\.android\.application['"])/;
    if (!appPluginPattern.test(updated)) {
      throw new Error('Could not locate com.android.application plugin in android/app/build.gradle.');
    }
    updated = updated.replace(
      appPluginPattern,
      `$1\napply plugin: 'kotlin-android'`,
    );
  }

  if (!updated.includes(GRADLE_MARKER)) {
    updated += `

${GRADLE_MARKER}
android {
    kotlinOptions {
        jvmTarget = '${javaVersion}'
    }
}
`;
  }
  return updated;
}

export function patchAppShizukuDependencies(content, options = {}) {
  const version = resolveShizukuApiVersion(options.shizukuApiVersion);
  if (
    content.includes(SHIZUKU_DEPS_MARKER) ||
    content.includes('dev.rikka.shizuku:api')
  ) {
    return content;
  }
  const depsBlock = `
${SHIZUKU_DEPS_MARKER}
dependencies {
    implementation "dev.rikka.shizuku:api:${version}"
    implementation "dev.rikka.shizuku:provider:${version}"
}
`;
  return `${content.trimEnd()}\n${depsBlock}`;
}

export function resolveCredentialsVersion(override = process.env.REA_CREDENTIALS_VERSION) {
  return resolveSemverOverride(override, DEFAULT_CREDENTIALS_VERSION, 'AndroidX Credentials');
}

export function resolveGoogleIdVersion(override = process.env.REA_GOOGLEID_VERSION) {
  return resolveSemverOverride(override, DEFAULT_GOOGLEID_VERSION, 'Google ID');
}

export function patchAppGoogleAuthDependencies(content, options = {}) {
  const credentialsVersion = resolveCredentialsVersion(options.credentialsVersion);
  const googleIdVersion = resolveGoogleIdVersion(options.googleIdVersion);
  if (
    content.includes(GOOGLE_AUTH_DEPS_MARKER) ||
    content.includes('androidx.credentials:credentials')
  ) {
    return content;
  }
  const depsBlock = `
${GOOGLE_AUTH_DEPS_MARKER}
dependencies {
    implementation "androidx.credentials:credentials:${credentialsVersion}"
    implementation "androidx.credentials:credentials-play-services-auth:${credentialsVersion}"
    implementation "com.google.android.libraries.identity.googleid:googleid:${googleIdVersion}"
}
`;
  return `${content.trimEnd()}\n${depsBlock}`;
}

/**
 * Injects official Google Maven pure-JVM APK build dependencies (`apksig` and
 * `com.android.tools.smali:*`) plus duplicate META-INF resource exclusions so
 * `ReaApkBuilderPlugin` compiles and packages cleanly under AGP 8/9 & Java 17/21.
 * Note: Android-compatible native `librea_aapt2.so` (linked against pinned AOSP AAPT2
 * via `native/android/aapt2/CMakeLists.txt`) is NOT published on Google Maven and must
 * be built and placed per supported ABI under `jniLibs/<abi>/librea_aapt2.so`.
 */
export const SUPPORTED_AAPT2_ABIS = ['arm64-v8a', 'armeabi-v7a', 'x86_64'];

export function verifyAapt2ElfAbi(elfBytes, expectedAbi, options = {}) {
  const strictSharedLib = Boolean(options && options.strictSharedLib);
  const ABI_SPEC = {
    'arm64-v8a': { machine: 183, elfClass: 2 }, // EM_AARCH64, ELFCLASS64
    'armeabi-v7a': { machine: 40, elfClass: 1 }, // EM_ARM, ELFCLASS32
    'x86_64': { machine: 62, elfClass: 2 }, // EM_X86_64, ELFCLASS64
  };
  const spec = ABI_SPEC[expectedAbi];
  if (!spec) {
    return { ok: false, code: 'AAPT2_UNSUPPORTED_ABI', message: `Unsupported ABI: ${expectedAbi}` };
  }
  if (!elfBytes || elfBytes.length < 20) {
    return { ok: false, code: 'AAPT2_LIBRARY_LOAD_FAILED', message: 'Binary too short to be a valid ELF shared library.' };
  }
  if (
    elfBytes[0] !== 0x7f ||
    elfBytes[1] !== 0x45 ||
    elfBytes[2] !== 0x4c ||
    elfBytes[3] !== 0x46
  ) {
    return { ok: false, code: 'AAPT2_LIBRARY_LOAD_FAILED', message: 'Missing ELF magic header.' };
  }
  if (strictSharedLib) {
    const elfClass = elfBytes[4];
    const elfData = elfBytes[5];
    const elfType = elfBytes[16] | (elfBytes[17] << 8);
    if (elfData !== 1) {
      return { ok: false, code: 'AAPT2_LIBRARY_LOAD_FAILED', message: `Expected little-endian ELF (EI_DATA=1), got ${elfData}.` };
    }
    if (elfClass !== spec.elfClass) {
      return { ok: false, code: 'AAPT2_UNSUPPORTED_ABI', message: `ELF class (${elfClass}) does not match expected ${expectedAbi} class (${spec.elfClass}).` };
    }
    if (elfType !== 3) {
      return { ok: false, code: 'AAPT2_LIBRARY_LOAD_FAILED', message: `Expected ELF shared library (ET_DYN=3), got e_type=${elfType}.` };
    }
  }
  const machine = elfBytes[18] | (elfBytes[19] << 8);
  if (machine !== spec.machine) {
    return {
      ok: false,
      code: 'AAPT2_UNSUPPORTED_ABI',
      message: `ELF e_machine (${machine}) does not match expected ${expectedAbi} (${spec.machine}).`,
    };
  }
  return { ok: true, abi: expectedAbi, machine };
}

/**
 * Parses ELF32/ELF64 program headers and verifies every PT_LOAD segment is aligned
 * to at least 16 KiB (16384 bytes) for Android 15+ 16 KB page-size compatibility.
 */
export function verifyAapt2Elf16KbAlignment(elfBytes, minAlignBytes = 16384) {
  if (!elfBytes || elfBytes.length < 52) {
    return { ok: false, code: 'AAPT2_LIBRARY_LOAD_FAILED', message: 'ELF file too short to inspect program headers.' };
  }
  if (
    elfBytes[0] !== 0x7f ||
    elfBytes[1] !== 0x45 ||
    elfBytes[2] !== 0x4c ||
    elfBytes[3] !== 0x46
  ) {
    return { ok: false, code: 'AAPT2_LIBRARY_LOAD_FAILED', message: 'Missing ELF magic header.' };
  }
  const elfClass = elfBytes[4];
  const elfData = elfBytes[5];
  if (elfData !== 1) {
    return { ok: false, code: 'AAPT2_LIBRARY_LOAD_FAILED', message: `Unsupported ELF endianness (EI_DATA=${elfData}).` };
  }
  const view = new DataView(elfBytes.buffer, elfBytes.byteOffset, elfBytes.byteLength);
  let phoff;
  let phentsize;
  let phnum;
  if (elfClass === 2) {
    if (elfBytes.length < 64) {
      return { ok: false, code: 'AAPT2_LIBRARY_LOAD_FAILED', message: 'Truncated ELF64 header.' };
    }
    const phoffBig = view.getBigUint64(32, true);
    if (phoffBig > BigInt(Number.MAX_SAFE_INTEGER)) {
      return { ok: false, code: 'AAPT2_LIBRARY_LOAD_FAILED', message: 'Invalid ELF64 program header offset.' };
    }
    phoff = Number(phoffBig);
    phentsize = view.getUint16(54, true);
    phnum = view.getUint16(56, true);
  } else if (elfClass === 1) {
    phoff = view.getUint32(28, true);
    phentsize = view.getUint16(42, true);
    phnum = view.getUint16(44, true);
  } else {
    return { ok: false, code: 'AAPT2_LIBRARY_LOAD_FAILED', message: `Unsupported ELF class (${elfClass}).` };
  }

  if (phnum === 0 || phentsize === 0 || phoff + phnum * phentsize > elfBytes.length) {
    return { ok: false, code: 'AAPT2_LIBRARY_LOAD_FAILED', message: 'Invalid or truncated ELF program header table.' };
  }

  const alignments = [];
  for (let i = 0; i < phnum; i++) {
    const off = phoff + i * phentsize;
    const pType = view.getUint32(off, true);
    if (pType !== 1) continue; // PT_LOAD
    const pAlign = elfClass === 2 ? Number(view.getBigUint64(off + 48, true)) : view.getUint32(off + 28, true);
    alignments.push(pAlign);
    if (!Number.isFinite(pAlign) || pAlign < minAlignBytes) {
      return {
        ok: false,
        code: 'AAPT2_ALIGNMENT_INVALID',
        message: `PT_LOAD segment ${i} alignment (${pAlign}) is below required ${minAlignBytes} bytes (16 KiB).`,
      };
    }
  }
  if (alignments.length === 0) {
    return { ok: false, code: 'AAPT2_LIBRARY_LOAD_FAILED', message: 'No PT_LOAD segments found in ELF shared library.' };
  }
  return {
    ok: true,
    minAlignmentBytes: Math.min(...alignments),
    loadSegmentCount: alignments.length,
  };
}

/**
 * Validates and stages verified `librea_aapt2.so` artifacts into
 * `android/app/src/main/jniLibs/<abi>/librea_aapt2.so`.
 * Refuses stub-check bundles by default so an unlinked JNI shell can never
 * be packaged as a functional on-device resource compiler.
 */
export function stageAapt2JniLibs(repoRoot = process.cwd(), sourceJniDir, options = {}) {
  const allowStub = Boolean(options.allowStub);
  const requestedAbis = Array.isArray(options.abis) && options.abis.length > 0
    ? options.abis
    : SUPPORTED_AAPT2_ABIS;
  const invalidAbi = requestedAbis.find((abi) => !SUPPORTED_AAPT2_ABIS.includes(abi));
  if (invalidAbi) {
    return {
      ok: false,
      code: 'AAPT2_UNSUPPORTED_ABI',
      message: `Unsupported AAPT2 ABI requested for staging: ${String(invalidAbi)}`,
    };
  }
  const abis = [...new Set(requestedAbis)];

  // Remove only REA's generated AAPT2 library files before validating a new bundle.
  // This prevents a previous successful build from silently surviving a later
  // missing/corrupt bundle and being packaged as if it matched the current source.
  const destBase = join(repoRoot, 'android', 'app', 'src', 'main', 'jniLibs');
  for (const abi of abis) {
    rmSync(join(destBase, abi, 'librea_aapt2.so'), { force: true });
  }

  if (!sourceJniDir || !existsSync(sourceJniDir)) {
    return {
      ok: false,
      code: 'AAPT2_NOT_PACKAGED',
      message: `AAPT2 jniLibs directory not found: ${sourceJniDir || '(unset)'}`,
    };
  }

  const manifestPath = join(sourceJniDir, 'build-manifest.json');
  if (!existsSync(manifestPath)) {
    return {
      ok: false,
      code: 'AAPT2_MANIFEST_MISSING',
      message: 'Missing build-manifest.json provenance file in AAPT2 jniLibs directory.',
    };
  }

  let manifest;
  try {
    manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  } catch (error) {
    return {
      ok: false,
      code: 'AAPT2_MANIFEST_INVALID',
      message: `Could not parse build-manifest.json: ${error instanceof Error ? error.message : 'invalid JSON'}`,
    };
  }
  if (!manifest || typeof manifest !== 'object' || !Array.isArray(manifest.libraries)) {
    return {
      ok: false,
      code: 'AAPT2_MANIFEST_INVALID',
      message: 'AAPT2 build manifest must be an object with a libraries array.',
    };
  }
  const functionalBackendLinked = manifest.functionalBackendLinked === true && manifest.mode === 'aosp';
  if (!functionalBackendLinked && !allowStub) {
    return {
      ok: false,
      code: 'AAPT2_BACKEND_NOT_LINKED',
      message: `Refusing to stage non-functional AAPT2 bundle (mode=${manifest.mode || 'unknown'}).`,
    };
  }
  if (functionalBackendLinked && (!manifest.aapt2Revision || manifest.aapt2Revision === 'unset')) {
    return {
      ok: false,
      code: 'AAPT2_REVISION_MISMATCH',
      message: 'Functional AAPT2 bundle is missing a pinned aapt2Revision in build-manifest.json.',
    };
  }

  const byAbi = new Map();
  for (const entry of Array.isArray(manifest.libraries) ? manifest.libraries : []) {
    byAbi.set(entry.abi, entry);
  }

  const verified = [];
  for (const abi of abis) {
    const soPath = join(sourceJniDir, abi, 'librea_aapt2.so');
    if (!existsSync(soPath)) {
      return {
        ok: false,
        code: 'AAPT2_NOT_PACKAGED',
        message: `Missing librea_aapt2.so for required ABI ${abi}.`,
      };
    }
    const bytes = readFileSync(soPath);
    const abiRes = verifyAapt2ElfAbi(bytes, abi, { strictSharedLib: true });
    if (!abiRes.ok) return abiRes;
    const alignRes = verifyAapt2Elf16KbAlignment(bytes);
    if (!alignRes.ok) return alignRes;

    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const meta = byAbi.get(abi);
    if (!meta || meta.sha256 !== sha256) {
      return {
        ok: false,
        code: 'AAPT2_CHECKSUM_MISMATCH',
        message: `SHA-256 mismatch for ${abi}/librea_aapt2.so against build-manifest.json.`,
      };
    }
    verified.push({ abi, soPath, bytes, sha256, minAlignmentBytes: alignRes.minAlignmentBytes });
  }

  const staged = [];
  for (const item of verified) {
    const destDir = join(destBase, item.abi);
    mkdirSync(destDir, { recursive: true });
    const destPath = join(destDir, 'librea_aapt2.so');
    writeFileSync(destPath, item.bytes);
    staged.push({
      abi: item.abi,
      destPath,
      sha256: item.sha256,
      minAlignmentBytes: item.minAlignmentBytes,
    });
  }

  return {
    ok: true,
    mode: manifest.mode,
    functionalBackendLinked,
    aapt2Revision: manifest.aapt2Revision,
    staged,
  };
}
export function patchAppApkBuildDependencies(content, options = {}) {
  const apksigVersion = resolveApksigVersion(options.apksigVersion);
  const smaliVersion = resolveSmaliVersion(options.smaliVersion);
  let updated = content;

  if (
    !updated.includes(APK_BUILD_DEPS_MARKER) &&
    !updated.includes('com.android.tools.build:apksig')
  ) {
    const depsBlock = `
${APK_BUILD_DEPS_MARKER}
dependencies {
    implementation "com.android.tools.build:apksig:${apksigVersion}"
    implementation "com.android.tools.smali:smali:${smaliVersion}"
    implementation "com.android.tools.smali:smali-baksmali:${smaliVersion}"
    implementation "com.android.tools.smali:smali-dexlib2:${smaliVersion}"
}
`;
    updated = `${updated.trimEnd()}\n${depsBlock}`;
  }

  if (
    !updated.includes(APK_BUILD_PACKAGING_MARKER) &&
    !updated.includes('META-INF/INDEX.LIST')
  ) {
    const innerPackagingBlock = `    ${APK_BUILD_PACKAGING_MARKER}
    packaging {
        resources {
            excludes += [
                'META-INF/INDEX.LIST',
                'META-INF/DEPENDENCIES',
                'META-INF/LICENSE',
                'META-INF/LICENSE.txt',
                'META-INF/NOTICE',
                'META-INF/NOTICE.txt',
                'META-INF/versions/9/OSGI-INF/MANIFEST.MF'
            ]
        }
    }`;
    const androidBlockPattern = /(\bandroid\s*\{)/;
    if (androidBlockPattern.test(updated)) {
      updated = updated.replace(androidBlockPattern, `$1\n${innerPackagingBlock}`);
    } else {
      const packagingBlock = `
${APK_BUILD_PACKAGING_MARKER}
android {
    packaging {
        resources {
            excludes += [
                'META-INF/INDEX.LIST',
                'META-INF/DEPENDENCIES',
                'META-INF/LICENSE',
                'META-INF/LICENSE.txt',
                'META-INF/NOTICE',
                'META-INF/NOTICE.txt',
                'META-INF/versions/9/OSGI-INF/MANIFEST.MF'
            ]
        }
    }
}
`;
      updated = `${updated.trimEnd()}\n${packagingBlock}`;
    }
  }

  return updated;
}

export function patchMainActivityJava(content, pluginClasses = REA_PLUGIN_CLASSES) {
  if (content.includes(REGISTER_MARKER)) {
    return content;
  }
  const imports = pluginClasses.map(
    (cls) => `import ${PLUGIN_PACKAGE}.${cls};`,
  ).join('\n');

  let updated = content;
  const packagePattern = /^(package\s+[^;]+;\s*)/m;
  if (!packagePattern.test(updated)) {
    throw new Error('Could not locate package declaration in MainActivity.java.');
  }
  updated = updated.replace(packagePattern, `$1\n${imports}\n`);

  const registerCalls = pluginClasses.map(
    (cls) => `        registerPlugin(${cls}.class);`,
  ).join('\n');

  const classBodyPattern = /(public\s+class\s+MainActivity\s+extends\s+BridgeActivity\s*\{)/;
  if (!classBodyPattern.test(updated)) {
    throw new Error('Could not locate MainActivity extends BridgeActivity declaration.');
  }

  if (/super\.onCreate\s*\(\s*savedInstanceState\s*\)\s*;/.test(updated)) {
    updated = updated.replace(
      /(super\.onCreate\s*\(\s*savedInstanceState\s*\)\s*;)/,
      `        ${REGISTER_MARKER}\n${registerCalls}\n        $1\n        handleReaOAuthIntent(getIntent());`,
    );
  } else {
    updated = updated.replace(
      classBodyPattern,
      `$1\n    @Override\n    public void onCreate(android.os.Bundle savedInstanceState) {\n        ${REGISTER_MARKER}\n${registerCalls}\n        super.onCreate(savedInstanceState);\n        handleReaOAuthIntent(getIntent());\n    }\n`,
    );
  }

  if (!updated.includes(OAUTH_INTENT_MARKER)) {
    const javaOAuthHelper = `
    ${OAUTH_INTENT_MARKER}
    @Override
    public void onNewIntent(android.content.Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handleReaOAuthIntent(intent);
    }

    private void handleReaOAuthIntent(android.content.Intent intent) {
        if (intent == null) return;
        android.net.Uri data = intent.getData();
        if (data == null) return;
        if (!"apkinspector".equals(data.getScheme())
                || !"oauth".equals(data.getHost())
                || !"/callback".equals(data.getPath())) {
            return;
        }
        String handoff = data.getQueryParameter("handoff");
        String error = data.getQueryParameter("error");
        final String key;
        final String detailJs;
        if (handoff != null && handoff.matches("^[a-f0-9]{64}$")) {
            key = handoff;
            detailJs = "{handoff:'" + handoff + "'}";
        } else if (error != null && !error.isEmpty()) {
            key = "error:auth_failed";
            detailJs = "{error:'auth_failed'}";
        } else {
            return;
        }
        final String script = "(function(){if(window.__REA_LAST_OAUTH__==='"
                + key + "')return;window.__REA_LAST_OAUTH__='"
                + key + "';window.__REA_PENDING_OAUTH_HANDOFF__="
                + detailJs + ";window.dispatchEvent(new CustomEvent('rea:oauth-callback',{detail:"
                + detailJs + "}));})();";
        if (getBridge() != null && getBridge().getWebView() != null) {
            final android.webkit.WebView wv = getBridge().getWebView();
            wv.post(() -> {
                wv.evaluateJavascript(script, null);
                wv.postDelayed(() -> wv.evaluateJavascript(script, null), 1200L);
            });
        }
        intent.setData(null);
    }
`;
    const lastBrace = updated.lastIndexOf('}');
    if (lastBrace !== -1) {
      updated = `${updated.slice(0, lastBrace)}${javaOAuthHelper}}\n`;
    }
  }
  return updated;
}

export function patchMainActivityKotlin(content, pluginClasses = REA_PLUGIN_CLASSES) {
  if (content.includes(REGISTER_MARKER)) {
    return content;
  }
  const imports = pluginClasses.map(
    (cls) => `import ${PLUGIN_PACKAGE}.${cls}`,
  ).join('\n');

  let updated = content;
  const packagePattern = /^(package\s+[^\n]+\n)/m;
  if (!packagePattern.test(updated)) {
    throw new Error('Could not locate package declaration in MainActivity.kt.');
  }
  updated = updated.replace(packagePattern, `$1\n${imports}\n`);

  const registerCalls = pluginClasses.map(
    (cls) => `        registerPlugin(${cls}::class.java)`,
  ).join('\n');

  if (/super\.onCreate\s*\(\s*savedInstanceState\s*\)/.test(updated)) {
    updated = updated.replace(
      /(super\.onCreate\s*\(\s*savedInstanceState\s*\))/,
      `        ${REGISTER_MARKER}\n${registerCalls}\n        $1\n        handleReaOAuthIntent(intent)`,
    );
  } else {
    const classBodyPattern = /(class\s+MainActivity\s*:\s*BridgeActivity\(\)\s*\{)/;
    if (!classBodyPattern.test(updated)) {
      throw new Error('Could not locate MainActivity : BridgeActivity() declaration.');
    }
    updated = updated.replace(
      classBodyPattern,
      `$1\n    override fun onCreate(savedInstanceState: android.os.Bundle?) {\n        ${REGISTER_MARKER}\n${registerCalls}\n        super.onCreate(savedInstanceState)\n        handleReaOAuthIntent(intent)\n    }\n`,
    );
  }

  if (!updated.includes(OAUTH_INTENT_MARKER)) {
    const ktOAuthHelper = `
    ${OAUTH_INTENT_MARKER}
    override fun onNewIntent(intent: android.content.Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handleReaOAuthIntent(intent)
    }

    private fun handleReaOAuthIntent(intent: android.content.Intent?) {
        val data = intent?.data ?: return
        if (data.scheme != "apkinspector" || data.host != "oauth" || data.path != "/callback") {
            return
        }
        val handoff = data.getQueryParameter("handoff")
        val error = data.getQueryParameter("error")
        val key: String
        val detailJs: String
        if (handoff != null && Regex("^[a-f0-9]{64}$").matches(handoff)) {
            key = handoff
            detailJs = "{handoff:'$handoff'}"
        } else if (!error.isNullOrEmpty()) {
            key = "error:auth_failed"
            detailJs = "{error:'auth_failed'}"
        } else {
            return
        }
        val script = "(function(){if(window.__REA_LAST_OAUTH__==='$key')return;window.__REA_LAST_OAUTH__='$key';window.__REA_PENDING_OAUTH_HANDOFF__=$detailJs;window.dispatchEvent(new CustomEvent('rea:oauth-callback',{detail:$detailJs}));})();"
        val wv = bridge?.webView
        if (wv != null) {
            wv.post {
                wv.evaluateJavascript(script, null)
                wv.postDelayed({ wv.evaluateJavascript(script, null) }, 1200L)
            }
        }
        intent.data = null
    }
`;
    const lastBrace = updated.lastIndexOf('}');
    if (lastBrace !== -1) {
      updated = `${updated.slice(0, lastBrace)}${ktOAuthHelper}}\n`;
    }
  }
  return updated;
}

export function patchAndroidManifest(content, options = {}) {
  const enableShizuku = Boolean(options.enableShizuku);
  const enableAccessibility = Boolean(options.enableAccessibility);
  const enableScreenCapture = Boolean(options.enableScreenCapture);
  let updated = content;

  if (!updated.includes(MANIFEST_MARKER)) {
    const appTagPattern = /(<application\b)/;
    if (!appTagPattern.test(updated)) {
      throw new Error('Could not locate <application> tag in AndroidManifest.xml.');
    }

    const additions = [
      `    ${MANIFEST_MARKER}`,
      updated.includes('REQUEST_INSTALL_PACKAGES')
        ? null
        : `    <uses-permission android:name="android.permission.REQUEST_INSTALL_PACKAGES" />`,
      updated.includes('<queries>')
        ? null
        : `    <queries>
        <intent>
            <action android:name="android.intent.action.MAIN" />
            <category android:name="android.intent.category.LAUNCHER" />
        </intent>
    </queries>`,
    ]
      .filter(Boolean)
      .join('\n');

    updated = updated.replace(appTagPattern, `${additions}\n\n    $1`);
  }

  // Optional Shizuku package visibility query (avoids QUERY_ALL_PACKAGES on Android 11+)
  if (
    enableShizuku &&
    !updated.includes(SHIZUKU_QUERY_MARKER) &&
    !updated.includes('moe.shizuku.privileged.api')
  ) {
    if (updated.includes('</queries>')) {
      updated = updated.replace(
        /<\/queries>/,
        `        ${SHIZUKU_QUERY_MARKER}\n        <package android:name="moe.shizuku.privileged.api" />\n    </queries>`,
      );
    }
  }

  // Optional MediaProjection foreground-service permissions (API 28–34+)
  if (enableScreenCapture && !updated.includes(CAPTURE_PERMS_MARKER)) {
    const permLines = [
      `    ${CAPTURE_PERMS_MARKER}`,
      updated.includes('android.permission.FOREGROUND_SERVICE"')
        ? null
        : `    <uses-permission android:name="android.permission.FOREGROUND_SERVICE" />`,
      updated.includes('android.permission.FOREGROUND_SERVICE_MEDIA_PROJECTION')
        ? null
        : `    <uses-permission android:name="android.permission.FOREGROUND_SERVICE_MEDIA_PROJECTION" />`,
    ]
      .filter(Boolean)
      .join('\n');
    updated = updated.replace(/(<application\b)/, `${permLines}\n\n    $1`);
  }

  const appAdditions = [];
  if (!updated.includes(RECEIVER_MARKER) && !updated.includes('ReaPackageInstallerReceiver')) {
    appAdditions.push(`        ${RECEIVER_MARKER}
        <receiver
            android:name=".receivers.ReaPackageInstallerReceiver"
            android:exported="false" />`);
  }

  if (
    enableShizuku &&
    !updated.includes(SHIZUKU_MANIFEST_MARKER) &&
    !updated.includes('rikka.shizuku.ShizukuProvider')
  ) {
    appAdditions.push(`        ${SHIZUKU_MANIFEST_MARKER}
        <provider
            android:name="rikka.shizuku.ShizukuProvider"
            android:authorities="\${applicationId}.shizuku"
            android:multiprocess="false"
            android:enabled="true"
            android:exported="true"
            android:permission="android.permission.INTERACT_ACROSS_USERS_FULL" />`);
  }

  if (
    enableAccessibility &&
    !updated.includes(ACCESSIBILITY_MANIFEST_MARKER) &&
    !updated.includes('ReaAccessibilityService')
  ) {
    appAdditions.push(`        ${ACCESSIBILITY_MANIFEST_MARKER}
        <service
            android:name=".services.ReaAccessibilityService"
            android:exported="false"
            android:label="REA Local UI Test Assistant"
            android:permission="android.permission.BIND_ACCESSIBILITY_SERVICE">
            <intent-filter>
                <action android:name="android.accessibilityservice.AccessibilityService" />
            </intent-filter>
            <meta-data
                android:name="android.accessibilityservice"
                android:resource="@xml/rea_accessibility_service_config" />
        </service>`);
  }

  if (
    enableScreenCapture &&
    !updated.includes(CAPTURE_MANIFEST_MARKER) &&
    !updated.includes('ReaScreenCaptureService')
  ) {
    appAdditions.push(`        ${CAPTURE_MANIFEST_MARKER}
        <service
            android:name=".services.ReaScreenCaptureService"
            android:exported="false"
            android:foregroundServiceType="mediaProjection" />`);
  }

  if (appAdditions.length > 0) {
    const appClosePattern = /(<\/application>)/;
    if (!appClosePattern.test(updated)) {
      throw new Error('Could not locate </application> closing tag in AndroidManifest.xml.');
    }
    updated = updated.replace(appClosePattern, `${appAdditions.join('\n')}\n    $1`);
  }

  if (
    !updated.includes(OAUTH_DEEP_LINK_MARKER) &&
    !updated.includes('android:scheme="apkinspector"')
  ) {
    const mainActivityPattern = /(<activity\b[^>]*android:name="[^"]*\.MainActivity"[\s\S]*?)(<\/activity>)/;
    if (mainActivityPattern.test(updated)) {
      const deepLinkFilter = `            ${OAUTH_DEEP_LINK_MARKER}
            <intent-filter>
                <action android:name="android.intent.action.VIEW" />
                <category android:name="android.intent.category.DEFAULT" />
                <category android:name="android.intent.category.BROWSABLE" />
                <data
                    android:scheme="apkinspector"
                    android:host="oauth"
                    android:path="/callback" />
            </intent-filter>
        `;
      updated = updated.replace(mainActivityPattern, `$1${deepLinkFilter}$2`);
    }
  }

  return updated;
}

/** Validates that a manifest contains zero forbidden permissions and safe component export flags. */
export function validateInjectedManifestHygiene(manifestXml = '') {
  const errors = [];
  for (const perm of FORBIDDEN_MANIFEST_PERMISSIONS) {
    if (manifestXml.includes(perm)) {
      errors.push(`Forbidden broad permission found: ${perm}`);
    }
  }
  if (manifestXml.includes('ReaAccessibilityService')) {
    if (!manifestXml.includes('android.permission.BIND_ACCESSIBILITY_SERVICE')) {
      errors.push('ReaAccessibilityService must require BIND_ACCESSIBILITY_SERVICE.');
    }
    if (/ReaAccessibilityService[\s\S]{0,160}android:exported="true"/.test(manifestXml)) {
      errors.push('ReaAccessibilityService must set android:exported="false".');
    }
  }
  if (manifestXml.includes('ReaScreenCaptureService')) {
    if (!manifestXml.includes('android:foregroundServiceType="mediaProjection"')) {
      errors.push('ReaScreenCaptureService must declare foregroundServiceType="mediaProjection".');
    }
    if (/ReaScreenCaptureService[\s\S]{0,160}android:exported="true"/.test(manifestXml)) {
      errors.push('ReaScreenCaptureService must set android:exported="false".');
    }
  }
  if (manifestXml.includes('rikka.shizuku.ShizukuProvider')) {
    if (!manifestXml.includes('android.permission.INTERACT_ACROSS_USERS_FULL')) {
      errors.push('ShizukuProvider must require INTERACT_ACROSS_USERS_FULL.');
    }
  }
  return { valid: errors.length === 0, errors };
}

export function injectAndroidPlugins(repoRoot = process.cwd(), options = {}) {
  const sourceDir = join(repoRoot, 'native', 'android', 'plugins');
  const androidDir = join(repoRoot, 'android');
  const appDir = join(androidDir, 'app');

  if (!existsSync(sourceDir)) {
    throw new Error(`Missing native plugin source directory: ${sourceDir}`);
  }
  if (!existsSync(appDir)) {
    throw new Error('Generated android/app directory not found. Run "npx cap add android" first.');
  }

  const packagePath = APP_PACKAGE.split('.').join('/');
  const destPluginsDir = join(appDir, 'src', 'main', 'java', packagePath, 'plugins');
  mkdirSync(destPluginsDir, { recursive: true });

  const pluginFiles = readdirSync(sourceDir).filter((name) => name.endsWith('.kt'));
  if (pluginFiles.length === 0) {
    throw new Error('No Kotlin plugin files found under native/android/plugins.');
  }
  for (const file of pluginFiles) {
    copyFileSync(join(sourceDir, file), join(destPluginsDir, file));
  }
  const aapt2BridgeSrc = join(repoRoot, 'native', 'android', 'aapt2', 'kotlin', 'ReaAapt2Bridge.kt');
  if (pluginFiles.includes('ReaApkBuilderPlugin.kt') && existsSync(aapt2BridgeSrc)) {
    copyFileSync(aapt2BridgeSrc, join(destPluginsDir, 'ReaAapt2Bridge.kt'));
  }

  // Build dynamic registration list: always include core 6 + any staged optional Local Execution plugins
  const availableClassNames = new Set(pluginFiles.map((f) => f.replace(/\.kt$/, '')));
  const registeredClasses = [...REA_PLUGIN_CLASSES];
  for (const optCls of OPTIONAL_LOCAL_EXECUTION_PLUGINS) {
    if (availableClassNames.has(optCls) && !registeredClasses.includes(optCls)) {
      registeredClasses.push(optCls);
    }
  }
  const hasShizukuPlugin =
    Boolean(options.enableShizuku) || availableClassNames.has('ReaShizukuPlugin');

  // Optional non-exported native receivers (e.g. ReaPackageInstallerReceiver)
  const receiversSourceDir = join(repoRoot, 'native', 'android', 'receivers');
  const copiedReceivers = [];
  if (existsSync(receiversSourceDir)) {
    const receiverFiles = readdirSync(receiversSourceDir).filter((name) => name.endsWith('.kt'));
    if (receiverFiles.length > 0) {
      const destReceiversDir = join(appDir, 'src', 'main', 'java', packagePath, 'receivers');
      mkdirSync(destReceiversDir, { recursive: true });
      for (const file of receiverFiles) {
        copyFileSync(join(receiversSourceDir, file), join(destReceiversDir, file));
        copiedReceivers.push(file);
      }
    }
  }

  // Optional Local Execution native services (AccessibilityService, MediaProjection FGS)
  const servicesSourceDir = join(repoRoot, 'native', 'android', 'services');
  const copiedServices = [];
  if (existsSync(servicesSourceDir)) {
    const serviceFiles = readdirSync(servicesSourceDir).filter((name) => name.endsWith('.kt'));
    if (serviceFiles.length > 0) {
      const destServicesDir = join(appDir, 'src', 'main', 'java', packagePath, 'services');
      mkdirSync(destServicesDir, { recursive: true });
      for (const file of serviceFiles) {
        copyFileSync(join(servicesSourceDir, file), join(destServicesDir, file));
        copiedServices.push(file);
      }
    }
  }

  // Optional Android XML resources (e.g. rea_accessibility_service_config.xml)
  const resXmlSourceDir = join(repoRoot, 'native', 'android', 'res', 'xml');
  const copiedXmlResources = [];
  const resValuesSourceDir = join(repoRoot, 'native', 'android', 'res', 'values');
  const copiedValueResources = [];
  if (existsSync(resXmlSourceDir)) {
    const xmlFiles = readdirSync(resXmlSourceDir).filter((name) => name.endsWith('.xml'));
    if (xmlFiles.length > 0) {
      const destXmlDir = join(appDir, 'src', 'main', 'res', 'xml');
      mkdirSync(destXmlDir, { recursive: true });
      for (const file of xmlFiles) {
        copyFileSync(join(resXmlSourceDir, file), join(destXmlDir, file));
        copiedXmlResources.push(file);
      }
    }
  }

  // Copy app string resources required by injected native services (for example the
  // AccessibilityService description referenced from res/xml).
  if (existsSync(resValuesSourceDir)) {
    const valueFiles = readdirSync(resValuesSourceDir).filter((name) => name.endsWith('.xml'));
    if (valueFiles.length > 0) {
      const destValuesDir = join(appDir, 'src', 'main', 'res', 'values');
      mkdirSync(destValuesDir, { recursive: true });
      for (const file of valueFiles) {
        copyFileSync(join(resValuesSourceDir, file), join(destValuesDir, file));
        copiedValueResources.push(file);
      }
    }
  }

  const hasAccessibilityService =
    Boolean(options.enableAccessibility) ||
    copiedServices.includes('ReaAccessibilityService.kt');
  const hasScreenCaptureService =
    Boolean(options.enableScreenCapture) ||
    copiedServices.includes('ReaScreenCaptureService.kt');

  // Root & app Gradle configuration for Kotlin plugins
  const rootGradlePath = join(androidDir, 'build.gradle');
  const appGradlePath = join(appDir, 'build.gradle');
  const capBuildGradlePath = join(appDir, 'capacitor.build.gradle');
  const variablesGradlePath = join(androidDir, 'variables.gradle');
  const wrapperPropsPath = join(androidDir, 'gradle', 'wrapper', 'gradle-wrapper.properties');
  const gradlePropsPath = join(androidDir, 'gradle.properties');
  const capLibGradlePath = join(repoRoot, 'node_modules', '@capacitor', 'android', 'capacitor', 'build.gradle');

  const rootGradle = readFileSync(rootGradlePath, 'utf8');
  const wrapperProps = existsSync(wrapperPropsPath)
    ? readFileSync(wrapperPropsPath, 'utf8')
    : '';
  const agpMajor = detectAgpMajorVersion(rootGradle, wrapperProps);
  writeFileSync(rootGradlePath, patchRootBuildGradle(rootGradle, wrapperProps));

  if (agpMajor >= 9 && existsSync(gradlePropsPath)) {
    const rawProps = readFileSync(gradlePropsPath, 'utf8');
    const cleanProps = sanitizeGradlePropertiesForAgp9(rawProps);
    if (cleanProps !== rawProps) {
      writeFileSync(gradlePropsPath, cleanProps);
    }
  }

  const appGradle = readFileSync(appGradlePath, 'utf8');
  const capGradle = existsSync(capBuildGradlePath)
    ? readFileSync(capBuildGradlePath, 'utf8')
    : '';
  const rawVariablesGradle = existsSync(variablesGradlePath)
    ? readFileSync(variablesGradlePath, 'utf8')
    : '';
  const variablesGradle = rawVariablesGradle
    ? patchVariablesGradle(rawVariablesGradle, MAX_STABLE_TARGET_SDK)
    : '';
  if (rawVariablesGradle && variablesGradle !== rawVariablesGradle) {
    writeFileSync(variablesGradlePath, variablesGradle);
  }
  const capLibGradle = existsSync(capLibGradlePath)
    ? readFileSync(capLibGradlePath, 'utf8')
    : '';
  const javaVersion = detectJavaVersion(appGradle, capGradle);
  const compileSdkVersion = detectCompileSdkVersion(variablesGradle, appGradle, capLibGradle);
  const detectedTargetSdk = detectTargetSdkVersion(variablesGradle, appGradle);
  const targetSdkVersion =
    detectedTargetSdk !== null && Number(detectedTargetSdk) > MAX_STABLE_TARGET_SDK
      ? String(MAX_STABLE_TARGET_SDK)
      : detectedTargetSdk ??
        (compileSdkVersion !== null && Number(compileSdkVersion) > MAX_STABLE_TARGET_SDK
          ? String(MAX_STABLE_TARGET_SDK)
          : null);
  let patchedAppGradle = patchAppBuildGradle(appGradle, javaVersion, {
    agpMajor,
    compileSdkVersion,
    targetSdkVersion,
  });
  if (hasShizukuPlugin) {
    patchedAppGradle = patchAppShizukuDependencies(patchedAppGradle, {
      shizukuApiVersion: options.shizukuApiVersion,
    });
  }
  const hasApkBuilderPlugin = availableClassNames.has('ReaApkBuilderPlugin');
  const enableApkBuildDeps =
    options.enableApkBuildDeps !== undefined
      ? Boolean(options.enableApkBuildDeps)
      : hasApkBuilderPlugin && process.env.REA_ENABLE_APK_BUILD_DEPS !== 'false';
  const resolvedApksigVersion = enableApkBuildDeps
    ? resolveApksigVersion(options.apksigVersion)
    : null;
  const resolvedSmaliVersion = enableApkBuildDeps
    ? resolveSmaliVersion(options.smaliVersion)
    : null;
  if (enableApkBuildDeps) {
    patchedAppGradle = patchAppApkBuildDependencies(patchedAppGradle, {
      apksigVersion: resolvedApksigVersion,
      smaliVersion: resolvedSmaliVersion,
    });
  }
  const hasGoogleAuthPlugin = availableClassNames.has('ReaGoogleAuthPlugin');
  if (hasGoogleAuthPlugin) {
    patchedAppGradle = patchAppGoogleAuthDependencies(patchedAppGradle, {
      credentialsVersion: options.credentialsVersion,
      googleIdVersion: options.googleIdVersion,
    });
  }
  if (agpMajor >= 9 && !hasExplicitNumericCompileSdk(patchedAppGradle)) {
    throw new Error(
      'android/app/build.gradle is still missing an explicit numeric compileSdk for AGP 9+. Check android/variables.gradle.',
    );
  }
  writeFileSync(appGradlePath, patchedAppGradle);

  // Inject safe R8/ProGuard keep rules for Capacitor plugins, native services, JNI AAPT2 bridge,
  // apksig, smali/baksmali, Shizuku, and Google Credential Manager.
  const proguardPath = join(appDir, 'proguard-rules.pro');
  const existingProguard = existsSync(proguardPath) ? readFileSync(proguardPath, 'utf8') : '';
  writeFileSync(proguardPath, patchProguardRules(existingProguard));

  // Register plugins inside MainActivity
  const mainJavaPath = join(appDir, 'src', 'main', 'java', packagePath, 'MainActivity.java');
  const mainKtPath = join(appDir, 'src', 'main', 'java', packagePath, 'MainActivity.kt');
  if (existsSync(mainJavaPath)) {
    const content = readFileSync(mainJavaPath, 'utf8');
    writeFileSync(mainJavaPath, patchMainActivityJava(content, registeredClasses));
  } else if (existsSync(mainKtPath)) {
    const content = readFileSync(mainKtPath, 'utf8');
    writeFileSync(mainKtPath, patchMainActivityKotlin(content, registeredClasses));
  } else {
    throw new Error(`Could not locate MainActivity.java or MainActivity.kt under ${packagePath}.`);
  }

  // Least-privilege manifest declarations (no QUERY_ALL_PACKAGES, no READ_LOGS, no MANAGE_EXTERNAL_STORAGE)
  const manifestPath = join(appDir, 'src', 'main', 'AndroidManifest.xml');
  if (!existsSync(manifestPath)) {
    throw new Error('Could not locate android/app/src/main/AndroidManifest.xml.');
  }
  const manifest = readFileSync(manifestPath, 'utf8');
  const patchedManifest = patchAndroidManifest(manifest, {
    enableShizuku: hasShizukuPlugin,
    enableAccessibility: hasAccessibilityService,
    enableScreenCapture: hasScreenCaptureService,
  });
  const hygiene = validateInjectedManifestHygiene(patchedManifest);
  if (!hygiene.valid) {
    throw new Error(`Manifest hygiene validation failed: ${hygiene.errors.join(' | ')}`);
  }
  writeFileSync(manifestPath, patchedManifest);

  // Stage a previously built, provenance-verified on-device AAPT2 bundle when present.
  // A missing bundle is reported as unavailable; the injector must never label a JNI shell as functional.
  const aapt2SourceDir = join(repoRoot, 'dist', 'aapt2-jniLibs');
  const aapt2Stage = stageAapt2JniLibs(repoRoot, aapt2SourceDir);

  return {
    copiedFiles: pluginFiles.sort(),
    aapt2Stage,
    copiedReceivers: copiedReceivers.sort(),
    copiedServices: copiedServices.sort(),
    copiedXmlResources: copiedXmlResources.sort(),
    copiedValueResources: copiedValueResources.sort(),
    registeredClasses,
    shizukuEnabled: hasShizukuPlugin,
    apkBuildDepsEnabled: enableApkBuildDeps,
    apksigVersion: resolvedApksigVersion,
    smaliVersion: resolvedSmaliVersion,
    accessibilityEnabled: hasAccessibilityService,
    screenCaptureEnabled: hasScreenCaptureService,
    javaVersion,
    destPluginsDir,
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const result = injectAndroidPlugins(process.cwd());
  console.log(
    `Injected ${result.copiedFiles.length} native Kotlin Capacitor plugins (jvmTarget=${result.javaVersion}, shizuku=${result.shizukuEnabled}, accessibility=${result.accessibilityEnabled}, capture=${result.screenCaptureEnabled}): ${result.copiedFiles.join(', ')}`,
  );
  if (result.aapt2Stage?.ok) {
    console.log(`Staged verified AAPT2 JNI libraries for ${result.aapt2Stage.staged.length} ABI(s) (functionalBackendLinked=${result.aapt2Stage.functionalBackendLinked}, revision=${result.aapt2Stage.aapt2Revision}).`);
  } else {
    console.warn(`AAPT2 unavailable: ${result.aapt2Stage?.code || 'UNKNOWN'} — ${result.aapt2Stage?.message || 'No AAPT2 staging result.'}`);
  }
}
