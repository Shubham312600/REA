import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  SUPPORTED_AAPT2_ABIS,
  stageAapt2JniLibs,
  verifyAapt2Elf16KbAlignment,
  verifyAapt2ElfAbi,
} from '../../scripts/inject-android-plugins.mjs';
import { APP_BUILD_INFO } from '../core/security.ts';

function buildMinimalElf(opts: {
  abi: 'arm64-v8a' | 'armeabi-v7a' | 'x86_64';
  eType?: number;
  ptLoadAlign?: number;
  loadSegmentCount?: number;
}): Uint8Array {
  const is64 = opts.abi !== 'armeabi-v7a';
  const machine = opts.abi === 'arm64-v8a' ? 183 : opts.abi === 'x86_64' ? 62 : 40;
  const eType = opts.eType ?? 3; // ET_DYN
  const align = opts.ptLoadAlign ?? 16384;
  const phnum = opts.loadSegmentCount ?? 1;
  const ehSize = is64 ? 64 : 52;
  const phentSize = is64 ? 56 : 32;
  const buf = new Uint8Array(ehSize + phnum * phentSize);
  const view = new DataView(buf.buffer);

  // ELF magic + EI_CLASS + EI_DATA (little-endian) + EI_VERSION
  buf.set([0x7f, 0x45, 0x4c, 0x46, is64 ? 2 : 1, 1, 1], 0);
  view.setUint16(16, eType, true);
  view.setUint16(18, machine, true);

  if (is64) {
    view.setBigUint64(32, BigInt(ehSize), true); // e_phoff
    view.setUint16(54, phentSize, true); // e_phentsize
    view.setUint16(56, phnum, true); // e_phnum
    for (let i = 0; i < phnum; i++) {
      const off = ehSize + i * phentSize;
      view.setUint32(off, 1, true); // PT_LOAD
      view.setBigUint64(off + 48, BigInt(align), true); // p_align
    }
  } else {
    view.setUint32(28, ehSize, true); // e_phoff
    view.setUint16(42, phentSize, true); // e_phentsize
    view.setUint16(44, phnum, true); // e_phnum
    for (let i = 0; i < phnum; i++) {
      const off = ehSize + i * phentSize;
      view.setUint32(off, 1, true); // PT_LOAD
      view.setUint32(off + 28, align, true); // p_align
    }
  }
  return buf;
}

function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function createFakeAapt2Bundle(
  bundleDir: string,
  opts: {
    mode: 'aosp' | 'stub-check';
    functionalBackendLinked: boolean;
    aapt2Revision?: string;
    ptLoadAlign?: number;
    tamperShaAbi?: string;
    omitAbi?: string;
  },
): void {
  const libraries: Array<Record<string, unknown>> = [];
  for (const abi of SUPPORTED_AAPT2_ABIS) {
    if (abi === opts.omitAbi) continue;
    const abiDir = path.join(bundleDir, abi);
    fs.mkdirSync(abiDir, { recursive: true });
    const bytes = buildMinimalElf({
      abi: abi as 'arm64-v8a' | 'armeabi-v7a' | 'x86_64',
      ptLoadAlign: opts.ptLoadAlign ?? 16384,
      loadSegmentCount: 2,
    });
    fs.writeFileSync(path.join(abiDir, 'librea_aapt2.so'), bytes);
    libraries.push({
      abi,
      relativePath: `${abi}/librea_aapt2.so`,
      byteSize: bytes.byteLength,
      sha256: abi === opts.tamperShaAbi ? '0'.repeat(64) : sha256(bytes),
      elfMachine: abi === 'arm64-v8a' ? 183 : abi === 'x86_64' ? 62 : 40,
      minPtLoadAlignBytes: opts.ptLoadAlign ?? 16384,
    });
  }
  fs.writeFileSync(
    path.join(bundleDir, 'build-manifest.json'),
    JSON.stringify(
      {
        schemaVersion: 1,
        mode: opts.mode,
        functionalBackendLinked: opts.functionalBackendLinked,
        aapt2Revision: opts.aapt2Revision ?? 'android-15.0.0_r1',
        minSdk: 24,
        supportedAbis: SUPPORTED_AAPT2_ABIS,
        libraries,
        androidJar: null,
      },
      null,
      2,
    ),
  );
}

describe('Batch 9 — Native AAPT2 Build & Packaging Verification', () => {
  it('validates strict ELF shared-lib headers and 16 KiB PT_LOAD alignment for ELF32 and ELF64', () => {
    for (const abi of ['arm64-v8a', 'armeabi-v7a', 'x86_64'] as const) {
      const okElf = buildMinimalElf({ abi, eType: 3, ptLoadAlign: 16384, loadSegmentCount: 2 });
      assert.equal(verifyAapt2ElfAbi(okElf, abi, { strictSharedLib: true }).ok, true);
      const alignOk = verifyAapt2Elf16KbAlignment(okElf);
      assert.equal(alignOk.ok, true);
      if (alignOk.ok) {
        assert.equal(alignOk.minAlignmentBytes, 16384);
        assert.equal(alignOk.loadSegmentCount, 2);
      }
    }

    // Reject non-shared-object ELF (ET_EXEC = 2) in strict mode
    const execElf = buildMinimalElf({ abi: 'arm64-v8a', eType: 2, ptLoadAlign: 16384 });
    const execRes = verifyAapt2ElfAbi(execElf, 'arm64-v8a', { strictSharedLib: true });
    assert.equal(execRes.ok, false);
    if (!execRes.ok) assert.equal(execRes.code, 'AAPT2_LIBRARY_LOAD_FAILED');

    // Reject ELF class mismatch (32-bit binary labelled arm64-v8a)
    const arm32Elf = buildMinimalElf({ abi: 'armeabi-v7a', eType: 3, ptLoadAlign: 16384 });
    const classRes = verifyAapt2ElfAbi(arm32Elf, 'arm64-v8a', { strictSharedLib: true });
    assert.equal(classRes.ok, false);
    if (!classRes.ok) assert.equal(classRes.code, 'AAPT2_UNSUPPORTED_ABI');

    // Reject 4 KiB PT_LOAD alignment (< 16 KiB)
    const align4kElf = buildMinimalElf({ abi: 'arm64-v8a', eType: 3, ptLoadAlign: 4096 });
    const alignBad = verifyAapt2Elf16KbAlignment(align4kElf);
    assert.equal(alignBad.ok, false);
    if (!alignBad.ok) assert.equal(alignBad.code, 'AAPT2_ALIGNMENT_INVALID');

    // Reject zero PT_LOAD segments
    const noLoadElf = buildMinimalElf({ abi: 'x86_64', eType: 3, loadSegmentCount: 0 });
    assert.equal(verifyAapt2Elf16KbAlignment(noLoadElf).ok, false);
  });

  it('refuses stub-check, unpinned, missing-ABI, misaligned, and checksum-mismatched bundles in stageAapt2JniLibs', () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'rea-b9-stage-'));
    try {
      const repoDir = path.join(tmpRoot, 'repo');
      fs.mkdirSync(repoDir, { recursive: true });

      // 1. Refuse stub-check bundle by default
      const stubDir = path.join(tmpRoot, 'stub');
      createFakeAapt2Bundle(stubDir, { mode: 'stub-check', functionalBackendLinked: false });
      const stubRes = stageAapt2JniLibs(repoDir, stubDir);
      assert.equal(stubRes.ok, false);
      assert.equal(stubRes.code, 'AAPT2_BACKEND_NOT_LINKED');

      // 2. Refuse unpinned revision
      const unpinnedDir = path.join(tmpRoot, 'unpinned');
      createFakeAapt2Bundle(unpinnedDir, {
        mode: 'aosp',
        functionalBackendLinked: true,
        aapt2Revision: 'unset',
      });
      const unpinnedRes = stageAapt2JniLibs(repoDir, unpinnedDir);
      assert.equal(unpinnedRes.ok, false);
      assert.equal(unpinnedRes.code, 'AAPT2_REVISION_MISMATCH');

      // 3. Refuse missing ABI
      const missingAbiDir = path.join(tmpRoot, 'missing-abi');
      createFakeAapt2Bundle(missingAbiDir, {
        mode: 'aosp',
        functionalBackendLinked: true,
        omitAbi: 'x86_64',
      });
      const missingRes = stageAapt2JniLibs(repoDir, missingAbiDir);
      assert.equal(missingRes.ok, false);
      assert.equal(missingRes.code, 'AAPT2_NOT_PACKAGED');

      // 4. Refuse 4 KiB misaligned binary
      const misalignDir = path.join(tmpRoot, 'misaligned');
      createFakeAapt2Bundle(misalignDir, {
        mode: 'aosp',
        functionalBackendLinked: true,
        ptLoadAlign: 4096,
      });
      const misalignRes = stageAapt2JniLibs(repoDir, misalignDir);
      assert.equal(misalignRes.ok, false);
      assert.equal(misalignRes.code, 'AAPT2_ALIGNMENT_INVALID');

      // 5. Refuse tampered SHA-256
      const tamperDir = path.join(tmpRoot, 'tampered');
      createFakeAapt2Bundle(tamperDir, {
        mode: 'aosp',
        functionalBackendLinked: true,
        tamperShaAbi: 'armeabi-v7a',
      });
      const tamperRes = stageAapt2JniLibs(repoDir, tamperDir);
      assert.equal(tamperRes.ok, false);
      assert.equal(tamperRes.code, 'AAPT2_CHECKSUM_MISMATCH');

      // 6. Accept valid 3-ABI functional bundle and write into android/app/src/main/jniLibs/<abi>/
      const goodDir = path.join(tmpRoot, 'good');
      createFakeAapt2Bundle(goodDir, { mode: 'aosp', functionalBackendLinked: true });
      const goodRes = stageAapt2JniLibs(repoDir, goodDir);
      assert.equal(goodRes.ok, true);
      if (goodRes.ok) {
        assert.equal(goodRes.staged.length, 3);
        for (const abi of SUPPORTED_AAPT2_ABIS) {
          assert.equal(
            fs.existsSync(path.join(repoDir, 'android', 'app', 'src', 'main', 'jniLibs', abi, 'librea_aapt2.so')),
            true,
          );
        }
      }
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('validates CMake AOSP static-archive checks, build-aapt2-ndk.sh syntax, and workflow AOSP gate logic', () => {
    const cmake = fs.readFileSync(path.resolve('native/android/aapt2/CMakeLists.txt'), 'utf8');
    assert.match(cmake, /include\/aapt2_embed\.h/);
    assert.match(cmake, /REA_AAPT2_REVISION must be set/);
    for (const lib of ['aapt2_embed', 'androidfw', 'base', 'ziparchive', 'protobuf-lite', 'expat']) {
      assert.ok(cmake.includes(lib), `CMakeLists.txt must check archive ${lib}`);
    }

    const scriptPath = path.resolve('scripts/build-aapt2-ndk.sh');
    execFileSync('bash', ['-n', scriptPath]);
    const script = fs.readFileSync(scriptPath, 'utf8');
    assert.match(script, /pathToFileURL/);
    assert.match(script, /build-manifest\.json/);
    assert.match(script, /strictSharedLib:\s*true/);
    assert.match(script, /verifyAapt2Elf16KbAlignment/);

    // Verify workflow gate step fails closed on missing dir and unpinned revision
    const wf = fs.readFileSync(path.resolve('.github/workflows/aapt2-ndk-build.yml'), 'utf8');
    assert.match(wf, /sha256sum -c librea_aapt2\.sha256/);
    assert.match(wf, /build-manifest\.json/);
    const gateMatch = wf.match(
      /- name: Check external AOSP prebuilts gate\n[\s\S]*?run: \|\n([\s\S]*?)\n\n\s+- name:/,
    );
    assert.ok(gateMatch && gateMatch[1], 'Could not extract Check external AOSP prebuilts gate step');
    const gateScript = gateMatch[1]
      .split('\n')
      .map((l) => l.replace(/^ {10}/, ''))
      .join('\n');
    execFileSync('bash', ['-n', '-c', gateScript]);

    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'rea-b9-gate-'));
    try {
      const ghOut = path.join(tmpRoot, 'github_output');
      const existingDir = path.join(tmpRoot, 'aosp');
      fs.mkdirSync(existingDir);

      // Missing non-empty AOSP_DIR must fail even if STUB_CHECK=true
      fs.writeFileSync(ghOut, '');
      const badDirRes = spawnSync('bash', ['-e', '-o', 'pipefail', '-c', gateScript], {
        env: { ...process.env, AOSP_DIR: path.join(tmpRoot, 'nope'), AOSP_REV: 'r1', STUB_CHECK: 'true', GITHUB_OUTPUT: ghOut },
        encoding: 'utf8',
      });
      assert.notEqual(badDirRes.status, 0);
      assert.match(badDirRes.stderr, /does not exist or is not a directory/);

      // Existing AOSP_DIR with unset revision must fail
      fs.writeFileSync(ghOut, '');
      const unsetRevRes = spawnSync('bash', ['-e', '-o', 'pipefail', '-c', gateScript], {
        env: { ...process.env, AOSP_DIR: existingDir, AOSP_REV: 'unset', STUB_CHECK: 'false', GITHUB_OUTPUT: ghOut },
        encoding: 'utf8',
      });
      assert.notEqual(unsetRevRes.status, 0);
      assert.match(unsetRevRes.stderr, /pinned aapt2_revision/);

      // Existing AOSP_DIR with pinned revision emits mode=aosp
      fs.writeFileSync(ghOut, '');
      const okAospRes = spawnSync('bash', ['-e', '-o', 'pipefail', '-c', gateScript], {
        env: { ...process.env, AOSP_DIR: existingDir, AOSP_REV: 'android-15.0.0_r1', STUB_CHECK: 'false', GITHUB_OUTPUT: ghOut },
        encoding: 'utf8',
      });
      assert.equal(okAospRes.status, 0, okAospRes.stderr);
      assert.match(fs.readFileSync(ghOut, 'utf8'), /mode=aosp/);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('keeps package.json and APP_BUILD_INFO synchronized at >= 2.2.13 (290)', () => {
    const pkg = JSON.parse(fs.readFileSync(path.resolve('package.json'), 'utf8')) as { version: string };
    assert.equal(pkg.version, APP_BUILD_INFO.versionName);
    assert.ok(APP_BUILD_INFO.versionCode >= 290);
  });
});
