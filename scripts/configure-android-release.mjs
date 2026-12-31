import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export function stripTrailingNewlines(value) {
  return String(value).replace(/[\r\n]+$/, '');
}

export function decodeKeystoreBase64(raw) {
  if (!raw || typeof raw !== 'string') {
    throw new Error('Missing ANDROID_KEYSTORE_BASE64 secret.');
  }
  if (raw.includes('-----BEGIN')) {
    throw new Error(
      'ANDROID_KEYSTORE_BASE64 appears to contain a PEM certificate/key instead of a base64-encoded .jks/.p12 keystore.',
    );
  }
  const cleaned = raw.replace(/\s+/g, '');
  if (cleaned.length === 0 || cleaned.length % 4 === 1 || !/^[A-Za-z0-9+/]+={0,2}$/.test(cleaned)) {
    throw new Error(
      'ANDROID_KEYSTORE_BASE64 contains invalid Base64 characters. Re-encode with "base64 -w 0 <keystore.jks>" (or PowerShell Convert.ToBase64String).',
    );
  }
  const bytes = Buffer.from(cleaned, 'base64');
  if (bytes.length < 256) {
    throw new Error('Decoded release keystore is unexpectedly small; check ANDROID_KEYSTORE_BASE64.');
  }
  return bytes;
}

export function detectKeystoreType(bytes) {
  if (!bytes || bytes.length < 4) return null;
  // JKS magic header: 0xFEEDFEED
  if (bytes[0] === 0xfe && bytes[1] === 0xed && bytes[2] === 0xfe && bytes[3] === 0xed) {
    return 'jks';
  }
  // PKCS12 is an ASN.1 DER SEQUENCE starting with tag 0x30
  if (bytes[0] === 0x30) {
    return 'pkcs12';
  }
  return null;
}

export function readAppVersion(repoRoot = process.cwd()) {
  const pkgPath = join(repoRoot, 'package.json');
  const secPath = join(repoRoot, 'src', 'core', 'security.ts');
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
  const versionName = String(pkg.version ?? '').trim();
  if (!/^\d+\.\d+\.\d+/.test(versionName)) {
    throw new Error(`Invalid package.json version: "${versionName}"`);
  }
  const secText = readFileSync(secPath, 'utf8');
  const codeMatch = /versionCode\s*:\s*(\d+)/.exec(secText);
  if (!codeMatch) {
    throw new Error('Could not locate versionCode in src/core/security.ts.');
  }
  return { versionName, versionCode: Number(codeMatch[1]) };
}

export function buildSigningGradleBlock(storeType) {
  const marker = '// REA_RELEASE_SIGNING_CONFIG';
  return `

${marker}
def reaStripTrailingNewlines = { String value ->
    if (value == null) return null
    while (value.endsWith("\\n") || value.endsWith("\\r")) {
        value = value.substring(0, value.length() - 1)
    }
    return value
}
def reaStoreFile = rootProject.file('app/release-key.jks')
def reaStorePassword = reaStripTrailingNewlines(System.getenv('ANDROID_KEYSTORE_PASSWORD'))
def reaKeyAlias = reaStripTrailingNewlines(System.getenv('ANDROID_KEY_ALIAS'))
def reaKeyPassword = reaStripTrailingNewlines(System.getenv('ANDROID_KEY_PASSWORD'))
if (!reaStoreFile.exists()) {
    throw new GradleException('Release keystore file is missing at android/app/release-key.jks.')
}
if (!reaStorePassword || !reaKeyAlias || !reaKeyPassword) {
    throw new GradleException('Release signing environment variables (ANDROID_KEYSTORE_PASSWORD, ANDROID_KEY_ALIAS, ANDROID_KEY_PASSWORD) are missing.')
}

android {
    signingConfigs {
        release {
            storeFile reaStoreFile
            storeType '${storeType}'
            storePassword reaStorePassword
            keyAlias reaKeyAlias
            keyPassword reaKeyPassword
            enableV1Signing = true
            enableV2Signing = true
            enableV3Signing = true
        }
    }
    buildTypes {
        release {
            signingConfig signingConfigs.release
            debuggable false
            minifyEnabled false
            shrinkResources false
        }
    }
}
`;
}

const JAVA_VERIFY_SOURCE = `
import java.io.FileInputStream;
import java.io.IOException;
import java.security.Key;
import java.security.KeyStore;
import java.security.PrivateKey;
import java.security.UnrecoverableKeyException;
import java.util.Enumeration;

public class VerifyKeystore {
    private static String strip(String v) {
        if (v == null) return "";
        while (v.endsWith("\\n") || v.endsWith("\\r")) {
            v = v.substring(0, v.length() - 1);
        }
        return v;
    }

    public static void main(String[] args) throws Exception {
        String path = args[0];
        String storeType = args[1];
        String storePass = strip(System.getenv("ANDROID_KEYSTORE_PASSWORD"));
        String alias = strip(System.getenv("ANDROID_KEY_ALIAS"));
        String keyPass = strip(System.getenv("ANDROID_KEY_PASSWORD"));

        KeyStore ks = KeyStore.getInstance(storeType);
        try (FileInputStream fis = new FileInputStream(path)) {
            ks.load(fis, storePass.toCharArray());
        } catch (IOException e) {
            System.err.println("ERROR: ANDROID_KEYSTORE_PASSWORD failed to unlock the " + storeType.toUpperCase() + " keystore (wrong password or corrupt keystore).");
            System.exit(2);
            return;
        }

        if (!ks.containsAlias(alias)) {
            boolean caseMatch = false;
            int count = 0;
            Enumeration<String> aliases = ks.aliases();
            while (aliases.hasMoreElements()) {
                String a = aliases.nextElement();
                count++;
                if (a.equalsIgnoreCase(alias)) caseMatch = true;
            }
            if (caseMatch) {
                System.err.println("ERROR: ANDROID_KEY_ALIAS does not match exact casing of an existing alias in the keystore.");
            } else {
                System.err.println("ERROR: ANDROID_KEY_ALIAS was not found in the keystore (entries present: " + count + "). Check for typos or extra spaces.");
            }
            System.exit(3);
            return;
        }

        if (!ks.isKeyEntry(alias)) {
            System.err.println("ERROR: The entry for ANDROID_KEY_ALIAS is not a private key entry (it may be a trusted certificate only).");
            System.exit(4);
            return;
        }

        Key key = null;
        try {
            key = ks.getKey(alias, keyPass.toCharArray());
        } catch (UnrecoverableKeyException e) {
            String extra = "pkcs12".equalsIgnoreCase(storeType) && !storePass.equals(keyPass)
                ? " Note: PKCS12 keystores created by JDK 9+ normally require ANDROID_KEY_PASSWORD to match ANDROID_KEYSTORE_PASSWORD."
                : "";
            System.err.println("ERROR: ANDROID_KEY_PASSWORD could not decrypt the private key for ANDROID_KEY_ALIAS." + extra);
            System.exit(5);
            return;
        }

        if (!(key instanceof PrivateKey)) {
            String extra = "pkcs12".equalsIgnoreCase(storeType) && !storePass.equals(keyPass)
                ? " Note: PKCS12 keystores created by JDK 9+ normally require ANDROID_KEY_PASSWORD to match ANDROID_KEYSTORE_PASSWORD."
                : "";
            System.err.println("ERROR: KeyStore returned no readable PrivateKey for ANDROID_KEY_ALIAS." + extra);
            System.exit(6);
            return;
        }

        System.out.println("Verified " + storeType.toUpperCase() + " keystore contains readable PrivateKey for ANDROID_KEY_ALIAS (values not printed).");
    }
}
`;

function verifyKeystoreWithJava(keystorePath, storeType, env) {
  const probe = spawnSync('java', ['-version'], { stdio: 'ignore' });
  if (probe.error || probe.status !== 0) {
    console.log('java not found on PATH; skipping pre-flight keystore unlock check.');
    return;
  }
  const tempDir = mkdtempSync(join(tmpdir(), 'rea-verify-ks-'));
  const sourcePath = join(tempDir, 'VerifyKeystore.java');
  try {
    writeFileSync(sourcePath, JAVA_VERIFY_SOURCE, { mode: 0o600 });
    const res = spawnSync('java', [sourcePath, keystorePath, storeType], {
      env,
      encoding: 'utf8',
    });
    if (res.stdout?.trim()) console.log(res.stdout.trim());
    if (res.stderr?.trim()) console.error(res.stderr.trim());
    if (res.status !== 0) {
      throw new Error(`Release keystore pre-flight verification failed (exit ${res.status}).`);
    }
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

export function main() {
  const repoRoot = process.cwd();
  const androidDir = join(repoRoot, 'android');
  const appDir = join(androidDir, 'app');
  const gradleFile = join(appDir, 'build.gradle');

  const required = [
    'ANDROID_KEYSTORE_BASE64',
    'ANDROID_KEYSTORE_PASSWORD',
    'ANDROID_KEY_ALIAS',
    'ANDROID_KEY_PASSWORD',
  ];

  for (const name of required) {
    if (!stripTrailingNewlines(process.env[name] ?? '')) {
      throw new Error(`Missing or empty required signing environment variable: ${name}`);
    }
  }

  if (!existsSync(gradleFile)) {
    throw new Error('Capacitor Android app build.gradle was not generated.');
  }

  // Warn (without revealing values) if accidental trailing newline or leading/trailing spaces exist
  for (const name of ['ANDROID_KEYSTORE_PASSWORD', 'ANDROID_KEY_ALIAS', 'ANDROID_KEY_PASSWORD']) {
    const raw = process.env[name];
    if (raw !== stripTrailingNewlines(raw)) {
      console.warn(`Warning: stripped trailing newline from ${name}.`);
    }
  }
  const aliasTrimCheck = stripTrailingNewlines(process.env.ANDROID_KEY_ALIAS);
  if (aliasTrimCheck !== aliasTrimCheck.trim()) {
    console.warn('Warning: ANDROID_KEY_ALIAS has leading or trailing whitespace. Double-check the secret value.');
  }

  const keystoreBytes = decodeKeystoreBase64(process.env.ANDROID_KEYSTORE_BASE64);
  const storeType = detectKeystoreType(keystoreBytes);
  if (!storeType) {
    throw new Error(
      'Decoded ANDROID_KEYSTORE_BASE64 is neither a JKS nor a PKCS12 keystore. Check that the correct .jks/.p12 file was encoded.',
    );
  }
  console.log(`Detected release keystore format: ${storeType.toUpperCase()} (${keystoreBytes.length} bytes).`);

  const keystorePath = join(appDir, 'release-key.jks');
  writeFileSync(keystorePath, keystoreBytes, { mode: 0o600 });

  // Remove any legacy keystore.properties file to avoid Properties escaping bugs or lingering plaintext secrets
  const legacyPropsPath = join(androidDir, 'keystore.properties');
  if (existsSync(legacyPropsPath)) {
    unlinkSync(legacyPropsPath);
  }

  // Pre-flight verify using the exact same JDK KeyStore API used by AGP/Gradle
  verifyKeystoreWithJava(keystorePath, storeType, {
    ...process.env,
    ANDROID_KEYSTORE_PASSWORD: stripTrailingNewlines(process.env.ANDROID_KEYSTORE_PASSWORD),
    ANDROID_KEY_ALIAS: stripTrailingNewlines(process.env.ANDROID_KEY_ALIAS),
    ANDROID_KEY_PASSWORD: stripTrailingNewlines(process.env.ANDROID_KEY_PASSWORD),
  });

  const { versionName, versionCode } = readAppVersion(repoRoot);
  let gradle = readFileSync(gradleFile, 'utf8');
  const versionCodePattern = /versionCode\s*(?:=\s*)?\d+/;
  const versionNamePattern = /versionName\s*(?:=\s*)?['"][^'"]+['"]/;

  if (!versionCodePattern.test(gradle) || !versionNamePattern.test(gradle)) {
    throw new Error('Could not safely locate versionCode/versionName in generated app/build.gradle.');
  }

  gradle = gradle
    .replace(versionCodePattern, `versionCode ${versionCode}`)
    .replace(versionNamePattern, `versionName '${versionName}'`);

  const marker = '// REA_RELEASE_SIGNING_CONFIG';
  const existingIdx = gradle.indexOf(marker);
  if (existingIdx !== -1) {
    gradle = gradle.slice(0, existingIdx).trimEnd();
  }
  gradle += buildSigningGradleBlock(storeType);

  writeFileSync(gradleFile, gradle);
  console.log(
    `Release signing configuration prepared for v${versionName} (versionCode ${versionCode}). Credentials read from env vars; secret values were not printed or written to keystore.properties.`,
  );
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  main();
}
