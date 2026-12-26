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
const RECEIVER_MARKER = '<!-- REA_INSTALL_STATUS_RECEIVER -->';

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

export function patchAppBuildGradle(content, javaVersion = '17', options = {}) {
  const agpMajor = typeof options.agpMajor === 'number' ? options.agpMajor : 8;
  const compileSdkVersion = options.compileSdkVersion ?? null;
  let updated = content;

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

  if (!updated.includes(RECEIVER_MARKER) && !updated.includes('ReaPackageInstallerReceiver')) {
    const appClosePattern = /(<\/application>)/;
    if (!appClosePattern.test(updated)) {
      throw new Error('Could not locate </application> closing tag in AndroidManifest.xml.');
    }
    const receiverBlock = `        ${RECEIVER_MARKER}
        <receiver
            android:name=".receivers.ReaPackageInstallerReceiver"
            android:exported="false" />
    `;
    updated = updated.replace(appClosePattern, `${receiverBlock}$1`);
  }

  return updated;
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
  const variablesGradle = existsSync(variablesGradlePath)
    ? readFileSync(variablesGradlePath, 'utf8')
    : '';
  const capLibGradle = existsSync(capLibGradlePath)
    ? readFileSync(capLibGradlePath, 'utf8')
    : '';
  const javaVersion = detectJavaVersion(appGradle, capGradle);
  const compileSdkVersion = detectCompileSdkVersion(variablesGradle, appGradle, capLibGradle);
  const patchedAppGradle = patchAppBuildGradle(appGradle, javaVersion, { agpMajor, compileSdkVersion });
  if (agpMajor >= 9 && !hasExplicitNumericCompileSdk(patchedAppGradle)) {
    throw new Error(
      'android/app/build.gradle is still missing an explicit numeric compileSdk for AGP 9+. Check android/variables.gradle.',
    );
  }
  writeFileSync(appGradlePath, patchedAppGradle);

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
    copiedReceivers: copiedReceivers.sort(),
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
