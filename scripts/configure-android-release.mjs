import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const androidDir = join(process.cwd(), 'android');
const appDir = join(androidDir, 'app');
const gradleFile = join(appDir, 'build.gradle');

const required = [
  'ANDROID_KEYSTORE_BASE64',
  'ANDROID_KEYSTORE_PASSWORD',
  'ANDROID_KEY_ALIAS',
  'ANDROID_KEY_PASSWORD',
];

for (const name of required) {
  if (!process.env[name]) {
    throw new Error(`Missing required signing environment variable: ${name}`);
  }
}

if (!existsSync(gradleFile)) {
  throw new Error('Capacitor Android app build.gradle was not generated.');
}

const keystoreBytes = Buffer.from(process.env.ANDROID_KEYSTORE_BASE64, 'base64');
if (keystoreBytes.length < 256) {
  throw new Error('Decoded release keystore is unexpectedly small; check ANDROID_KEYSTORE_BASE64.');
}

const keystorePath = join(appDir, 'release-key.jks');
writeFileSync(keystorePath, keystoreBytes, { mode: 0o600 });

function escapeProperty(value) {
  return String(value)
    .replace(/\\/g, '\\\\')
    .replace(/\r/g, '\\r')
    .replace(/\n/g, '\\n');
}

const properties = [
  'storeFile=app/release-key.jks',
  `storePassword=${escapeProperty(process.env.ANDROID_KEYSTORE_PASSWORD)}`,
  `keyAlias=${escapeProperty(process.env.ANDROID_KEY_ALIAS)}`,
  `keyPassword=${escapeProperty(process.env.ANDROID_KEY_PASSWORD)}`,
].join('\n') + '\n';

writeFileSync(join(androidDir, 'keystore.properties'), properties, { mode: 0o600 });

let gradle = readFileSync(gradleFile, 'utf8');
const versionCodePattern = /versionCode\\s*(?:=\\s*)?\\d+/;
const versionNamePattern = /versionName\\s*(?:=\\s*)?['"][^'"]+['"]/;

if (!versionCodePattern.test(gradle) || !versionNamePattern.test(gradle)) {
  throw new Error('Could not safely locate versionCode/versionName in generated app/build.gradle.');
}

gradle = gradle
  .replace(versionCodePattern, 'versionCode 24')
  .replace(versionNamePattern, "versionName '1.21.0'");

const marker = '// REA_RELEASE_SIGNING_CONFIG';
if (!gradle.includes(marker)) {
  gradle += `

${marker}
def reaKeystorePropertiesFile = rootProject.file('keystore.properties')
if (!reaKeystorePropertiesFile.exists()) {
    throw new GradleException('Release keystore properties are missing.')
}
def reaKeystoreProperties = new Properties()
reaKeystoreProperties.load(new FileInputStream(reaKeystorePropertiesFile))

android {
    signingConfigs {
        release {
            storeFile rootProject.file(reaKeystoreProperties['storeFile'])
            storePassword reaKeystoreProperties['storePassword']
            keyAlias reaKeystoreProperties['keyAlias']
            keyPassword reaKeystoreProperties['keyPassword']
        }
    }
    buildTypes {
        release {
            signingConfig signingConfigs.release
        }
    }
}
`;
}

writeFileSync(gradleFile, gradle);
console.log('Release signing configuration prepared. Secret values were not printed.');
