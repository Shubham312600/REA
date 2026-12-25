import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const APP_PACKAGE = 'com.aistudio.apkinspector.vkmqtr';
export const PLUGIN_PACKAGE = `${APP_PACKAGE}.plugins`;
export const KOTLIN_VERSION = '2.1.20';

export const REA_PLUGIN_CLASSES = [
  'ReaCapabilitiesPlugin',
  'ReaDocumentPickerPlugin',
  'ReaWorkspacePlugin',
  'ReaPackageInstallerPlugin',
  'ReaInstalledAppsPlugin',
  'ReaDiagnosticsPlugin',
];

const GRADLE_MARKER = '// REA_KOTLIN_PLUGINS_CONFIG';
const REGISTER_MARKER = '// REA_NATIVE_PLUGIN_REGISTRATION';
const MANIFEST_MARKER = '<!-- REA_LEAST_PRIVILEGE_DECLARATIONS -->';

export function detectJavaVersion(appGradleText, capacitorBuildGradleText = '') {
  const combined = `${appGradleText}\n${capacitorBuildGradleText}`;
  const match = /JavaVersion\.VERSION_(\d+)/.exec(combined);
  if (match && Number(match[1]) >= 17) {
    return match[1];
  }
  return '17';
}

export function patchRootBuildGradle(content) {
  if (content.includes(GRADLE_MARKER) || content.includes('kotlin-gradle-plugin')) {
    return content;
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

export function patchAppBuildGradle(content, javaVersion = '17') {
  let updated = content;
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

export function patchMainActivityJava(content) {
  if (content.includes(REGISTER_MARKER)) {
    return content;
  }
  const imports = REA_PLUGIN_CLASSES.map(
    (cls) => `import ${PLUGIN_PACKAGE}.${cls};`,
  ).join('\n');

  let updated = content;
  const packagePattern = /^(package\s+[^;]+;\s*)/m;
  if (!packagePattern.test(updated)) {
    throw new Error('Could not locate package declaration in MainActivity.java.');
  }
  updated = updated.replace(packagePattern, `$1\n${imports}\n`);

  const registerCalls = REA_PLUGIN_CLASSES.map(
    (cls) => `        registerPlugin(${cls}.class);`,
  ).join('\n');

  const classBodyPattern = /(public\s+class\s+MainActivity\s+extends\s+BridgeActivity\s*\{)/;
  if (!classBodyPattern.test(updated)) {
    throw new Error('Could not locate MainActivity extends BridgeActivity declaration.');
  }

  if (/super\.onCreate\s*\(\s*savedInstanceState\s*\)\s*;/.test(updated)) {
    updated = updated.replace(
      /(super\.onCreate\s*\(\s*savedInstanceState\s*\)\s*;)/,
      `        ${REGISTER_MARKER}\n${registerCalls}\n        $1`,
    );
  } else {
    updated = updated.replace(
      classBodyPattern,
      `$1\n    @Override\n    public void onCreate(android.os.Bundle savedInstanceState) {\n        ${REGISTER_MARKER}\n${registerCalls}\n        super.onCreate(savedInstanceState);\n    }\n`,
    );
  }
  return updated;
}

export function patchMainActivityKotlin(content) {
  if (content.includes(REGISTER_MARKER)) {
    return content;
  }
  const imports = REA_PLUGIN_CLASSES.map(
    (cls) => `import ${PLUGIN_PACKAGE}.${cls}`,
  ).join('\n');

  let updated = content;
  const packagePattern = /^(package\s+[^\n]+\n)/m;
  if (!packagePattern.test(updated)) {
    throw new Error('Could not locate package declaration in MainActivity.kt.');
  }
  updated = updated.replace(packagePattern, `$1\n${imports}\n`);

  const registerCalls = REA_PLUGIN_CLASSES.map(
    (cls) => `        registerPlugin(${cls}::class.java)`,
  ).join('\n');

  if (/super\.onCreate\s*\(\s*savedInstanceState\s*\)/.test(updated)) {
    updated = updated.replace(
      /(super\.onCreate\s*\(\s*savedInstanceState\s*\))/,
      `        ${REGISTER_MARKER}\n${registerCalls}\n        $1`,
    );
  } else {
    const classBodyPattern = /(class\s+MainActivity\s*:\s*BridgeActivity\(\)\s*\{)/;
    if (!classBodyPattern.test(updated)) {
      throw new Error('Could not locate MainActivity : BridgeActivity() declaration.');
    }
    updated = updated.replace(
      classBodyPattern,
      `$1\n    override fun onCreate(savedInstanceState: android.os.Bundle?) {\n        ${REGISTER_MARKER}\n${registerCalls}\n        super.onCreate(savedInstanceState)\n    }\n`,
    );
  }
  return updated;
}

export function patchAndroidManifest(content) {
  if (content.includes(MANIFEST_MARKER)) {
    return content;
  }
  const appTagPattern = /(<application\b)/;
  if (!appTagPattern.test(content)) {
    throw new Error('Could not locate <application> tag in AndroidManifest.xml.');
  }

  const additions = [
    `    ${MANIFEST_MARKER}`,
    content.includes('REQUEST_INSTALL_PACKAGES')
      ? null
      : `    <uses-permission android:name="android.permission.REQUEST_INSTALL_PACKAGES" />`,
    content.includes('<queries>')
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

  return content.replace(appTagPattern, `${additions}\n\n    $1`);
}

export function injectAndroidPlugins(repoRoot = process.cwd()) {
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

  // Root & app Gradle configuration for Kotlin plugins
  const rootGradlePath = join(androidDir, 'build.gradle');
  const appGradlePath = join(appDir, 'build.gradle');
  const capBuildGradlePath = join(appDir, 'capacitor.build.gradle');
  const rootGradle = readFileSync(rootGradlePath, 'utf8');
  writeFileSync(rootGradlePath, patchRootBuildGradle(rootGradle));

  const appGradle = readFileSync(appGradlePath, 'utf8');
  const capGradle = existsSync(capBuildGradlePath)
    ? readFileSync(capBuildGradlePath, 'utf8')
    : '';
  const javaVersion = detectJavaVersion(appGradle, capGradle);
  writeFileSync(appGradlePath, patchAppBuildGradle(appGradle, javaVersion));

  // Register plugins inside MainActivity
  const mainJavaPath = join(appDir, 'src', 'main', 'java', packagePath, 'MainActivity.java');
  const mainKtPath = join(appDir, 'src', 'main', 'java', packagePath, 'MainActivity.kt');
  if (existsSync(mainJavaPath)) {
    const content = readFileSync(mainJavaPath, 'utf8');
    writeFileSync(mainJavaPath, patchMainActivityJava(content));
  } else if (existsSync(mainKtPath)) {
    const content = readFileSync(mainKtPath, 'utf8');
    writeFileSync(mainKtPath, patchMainActivityKotlin(content));
  } else {
    throw new Error(`Could not locate MainActivity.java or MainActivity.kt under ${packagePath}.`);
  }

  // Least-privilege manifest declarations (no QUERY_ALL_PACKAGES, no MANAGE_EXTERNAL_STORAGE)
  const manifestPath = join(appDir, 'src', 'main', 'AndroidManifest.xml');
  if (!existsSync(manifestPath)) {
    throw new Error('Could not locate android/app/src/main/AndroidManifest.xml.');
  }
  const manifest = readFileSync(manifestPath, 'utf8');
  writeFileSync(manifestPath, patchAndroidManifest(manifest));

  return {
    copiedFiles: pluginFiles.sort(),
    javaVersion,
    destPluginsDir,
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const result = injectAndroidPlugins(process.cwd());
  console.log(
    `Injected ${result.copiedFiles.length} native Kotlin Capacitor plugins (jvmTarget=${result.javaVersion}): ${result.copiedFiles.join(', ')}`,
  );
}
