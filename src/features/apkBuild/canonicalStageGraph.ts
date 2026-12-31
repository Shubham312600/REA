/**
 * Canonical Compiler Stage Graph (Audit Remediation Batch 6 / P1-02).
 *
 * Defines one authoritative acyclic DAG mapping REA client pipeline stages and
 * host worker stages with unique input/output contracts, explicit skip policies,
 * and non-overlapping relative artifact paths.
 *
 * Key invariant: `REBUILD_RESOURCES` and `PACKAGE_APK` are strictly distinct stages
 * with distinct output contracts (`compiled_resources_archive` vs `unsigned_apk`).
 */

import {
  HOST_REBUILD_STAGES,
  REBUILD_PIPELINE_STAGES,
  type BuildJobMode,
  type BuildTargetFormat,
  type HostRebuildStage,
  type RebuildStage,
} from './buildContracts';

export type StageArtifactContractKind =
  | 'validation_receipt'
  | 'staging_tree'
  | 'overlay_applied_receipt'
  | 'compiled_resources_archive'
  | 'assembled_dex'
  | 'unsigned_apk'
  | 'aligned_apk'
  | 'signed_apk'
  | 'verification_report'
  | 'diff_manifest_report';

export type StageSkipPolicy =
  | 'never'
  | 'when_no_resource_or_manifest_edits'
  | 'when_no_smali_edits'
  | 'when_cached_verified';

export interface CanonicalGraphNode {
  id: string;
  clientStage: RebuildStage;
  hostStage: HostRebuildStage | null;
  order: number;
  dependsOn: readonly string[];
  requiredInputs: readonly string[];
  emittedOutput: string;
  outputKind: StageArtifactContractKind;
  distinctReason: string;
  skipPolicy: StageSkipPolicy;
  resumable: boolean;
}

export const CANONICAL_STAGE_GRAPH: readonly CanonicalGraphNode[] = [
  {
    id: 'validate_project',
    clientStage: 'VALIDATE_PROJECT',
    hostStage: null,
    order: 1,
    dependsOn: [],
    requiredInputs: ['project_id', 'source_apk_sha256'],
    emittedOutput: 'project_validation_receipt',
    outputKind: 'validation_receipt',
    distinctReason: 'Confirms project existence and immutable source APK digest before touching workspace files.',
    skipPolicy: 'never',
    resumable: true,
  },
  {
    id: 'validate_edits',
    clientStage: 'VALIDATE_EDITS',
    hostStage: null,
    order: 2,
    dependsOn: ['validate_project'],
    requiredInputs: ['working_copy_revisions', 'overlay_manifest'],
    emittedOutput: 'edit_validation_receipt',
    outputKind: 'validation_receipt',
    distinctReason: 'Blocks unsafe paths, stale META-INF signatures, secrets, and invalid syntax before staging.',
    skipPolicy: 'never',
    resumable: true,
  },
  {
    id: 'decode_and_stage',
    clientStage: 'RECONSTRUCT_STAGING',
    hostStage: 'DECODE_AND_STAGE',
    order: 3,
    dependsOn: ['validate_edits'],
    requiredInputs: ['input_apk_artifact'],
    emittedOutput: 'decoded_staging_tree',
    outputKind: 'staging_tree',
    distinctReason: 'Extracts the immutable base APK into an isolated staging directory via Apktool decode.',
    skipPolicy: 'when_cached_verified',
    resumable: true,
  },
  {
    id: 'apply_edits',
    clientStage: 'RECONSTRUCT_STAGING',
    hostStage: 'APPLY_EDITS',
    order: 4,
    dependsOn: ['decode_and_stage'],
    requiredInputs: ['decoded_staging_tree', 'overlay_bundle_artifact'],
    emittedOutput: 'patched_staging_tree_receipt',
    outputKind: 'overlay_applied_receipt',
    distinctReason: 'Atomically materializes verified overlay edits, deletions, and unknown-binary provenance.',
    skipPolicy: 'when_cached_verified',
    resumable: true,
  },
  {
    id: 'rebuild_resources',
    clientStage: 'COMPILE_RESOURCES',
    hostStage: 'REBUILD_RESOURCES',
    order: 5,
    dependsOn: ['apply_edits'],
    requiredInputs: ['patched_staging_tree_receipt', 'staging_res_dir'],
    emittedOutput: 'compiled_resources_flata',
    outputKind: 'compiled_resources_archive',
    distinctReason: 'Compiles Android XML/resource inputs into a flat binary resource archive (.flata) via aapt2 compile before APK packaging.',
    skipPolicy: 'when_no_resource_or_manifest_edits',
    resumable: true,
  },
  {
    id: 'assemble_dex',
    clientStage: 'ASSEMBLE_SMALI',
    hostStage: 'ASSEMBLE_DEX',
    order: 6,
    dependsOn: ['apply_edits'],
    requiredInputs: ['patched_staging_tree_receipt', 'staging_smali_dir'],
    emittedOutput: 'assembled_classes_dex',
    outputKind: 'assembled_dex',
    distinctReason: 'Assembles edited smali sources into verified Dalvik bytecode (.dex) independent of resource compilation.',
    skipPolicy: 'when_no_smali_edits',
    resumable: true,
  },
  {
    id: 'package_apk',
    clientStage: 'PACKAGE_APK',
    hostStage: 'PACKAGE_APK',
    order: 7,
    dependsOn: ['rebuild_resources', 'assemble_dex'],
    requiredInputs: ['patched_staging_tree_receipt', 'compiled_resources_flata', 'assembled_classes_dex'],
    emittedOutput: 'unsigned_apk_archive',
    outputKind: 'unsigned_apk',
    distinctReason: 'Links compiled resources, DEX bytecode, assets, and native libs into the final unsigned APK container (unsigned.apk).',
    skipPolicy: 'when_cached_verified',
    resumable: true,
  },
  {
    id: 'zipalign',
    clientStage: 'ALIGN_APK',
    hostStage: 'ZIPALIGN',
    order: 8,
    dependsOn: ['package_apk'],
    requiredInputs: ['unsigned_apk_archive'],
    emittedOutput: 'aligned_apk_archive',
    outputKind: 'aligned_apk',
    distinctReason: 'Aligns uncompressed entries on 4-byte boundaries and native .so libraries on 16 KiB boundaries before signing.',
    skipPolicy: 'when_cached_verified',
    resumable: true,
  },
  {
    id: 'sign_apk',
    clientStage: 'SIGN_APK',
    hostStage: 'SIGN_APK',
    order: 9,
    dependsOn: ['zipalign'],
    requiredInputs: ['aligned_apk_archive', 'server_signing_profile_ref'],
    emittedOutput: 'signed_apk_archive',
    outputKind: 'signed_apk',
    distinctReason: 'Applies fresh APK Signature Scheme v1/v2/v3 signing from custody-isolated credentials; never silently reused.',
    skipPolicy: 'never',
    resumable: false,
  },
  {
    id: 'verify_output',
    clientStage: 'VERIFY_OUTPUT',
    hostStage: 'VERIFY_OUTPUT',
    order: 10,
    dependsOn: ['sign_apk'],
    requiredInputs: ['signed_apk_archive'],
    emittedOutput: 'independent_verification_receipt',
    outputKind: 'verification_report',
    distinctReason: 'Independently verifies signature schemes, certificate digest, alignment, and structural integrity on emitted bytes.',
    skipPolicy: 'never',
    resumable: true,
  },
  {
    id: 'compare_and_report',
    clientStage: 'COMPARE_AND_REPORT',
    hostStage: null,
    order: 11,
    dependsOn: ['verify_output'],
    requiredInputs: ['independent_verification_receipt', 'source_apk_sha256'],
    emittedOutput: 'build_diff_and_manifest_report',
    outputKind: 'diff_manifest_report',
    distinctReason: 'Emits the reproducible build manifest and differential inventory report for user inspection or split-set gating.',
    skipPolicy: 'never',
    resumable: true,
  },
] as const;

export interface StageGraphValidationResult {
  ok: boolean;
  errors: string[];
  topologicalOrder: string[];
}

/**
 * Validates that the canonical stage graph is a complete, acyclic DAG with unique
 * output contracts (specifically preventing `REBUILD_RESOURCES` and `PACKAGE_APK`
 * from ever aliasing the same output artifact).
 */
export function validateCanonicalStageGraph(
  graph: readonly CanonicalGraphNode[] = CANONICAL_STAGE_GRAPH,
): StageGraphValidationResult {
  const errors: string[] = [];
  const byId = new Map<string, CanonicalGraphNode>();
  const hostCounts = new Map<HostRebuildStage, number>();
  const coveredClientStages = new Set<RebuildStage>();
  const hostOutputs = new Map<string, string>();

  for (const node of graph) {
    if (byId.has(node.id)) {
      errors.push(`Duplicate graph node id: ${node.id}`);
    }
    byId.set(node.id, node);
    coveredClientStages.add(node.clientStage);

    if (node.hostStage) {
      hostCounts.set(node.hostStage, (hostCounts.get(node.hostStage) ?? 0) + 1);
      const prevOwner = hostOutputs.get(node.emittedOutput);
      if (prevOwner) {
        errors.push(
          `Host stage output collision: ${node.hostStage} and ${prevOwner} both emit "${node.emittedOutput}".`,
        );
      } else {
        hostOutputs.set(node.emittedOutput, node.hostStage);
      }
    }
  }

  for (const stage of REBUILD_PIPELINE_STAGES) {
    if (!coveredClientStages.has(stage)) {
      errors.push(`Client pipeline stage missing from canonical graph: ${stage}`);
    }
  }
  for (const hostStage of HOST_REBUILD_STAGES) {
    const count = hostCounts.get(hostStage) ?? 0;
    if (count !== 1) {
      errors.push(`Host stage ${hostStage} must appear exactly once in canonical graph (found ${count}).`);
    }
  }

  const resNode = graph.find((n) => n.hostStage === 'REBUILD_RESOURCES');
  const pkgNode = graph.find((n) => n.hostStage === 'PACKAGE_APK');
  if (resNode && pkgNode) {
    if (resNode.outputKind === pkgNode.outputKind) {
      errors.push('REBUILD_RESOURCES and PACKAGE_APK must not share the same outputKind.');
    }
    if (resNode.emittedOutput === pkgNode.emittedOutput) {
      errors.push('REBUILD_RESOURCES and PACKAGE_APK must not share the same emittedOutput.');
    }
    if (!pkgNode.dependsOn.includes(resNode.id)) {
      errors.push('PACKAGE_APK must depend on REBUILD_RESOURCES in the canonical stage graph.');
    }
  }

  // Topological sort (Kahn's algorithm) to confirm DAG is acyclic and all dependencies exist.
  const inDegree = new Map<string, number>();
  const adjacency = new Map<string, string[]>();
  for (const node of graph) {
    inDegree.set(node.id, 0);
    adjacency.set(node.id, []);
  }
  for (const node of graph) {
    for (const dep of node.dependsOn) {
      if (!byId.has(dep)) {
        errors.push(`Node ${node.id} depends on unknown node "${dep}".`);
        continue;
      }
      adjacency.get(dep)!.push(node.id);
      inDegree.set(node.id, (inDegree.get(node.id) ?? 0) + 1);
    }
  }

  const queue: string[] = [];
  for (const [id, deg] of inDegree.entries()) {
    if (deg === 0) queue.push(id);
  }
  const topologicalOrder: string[] = [];
  while (queue.length > 0) {
    const curr = queue.shift()!;
    topologicalOrder.push(curr);
    for (const next of adjacency.get(curr) ?? []) {
      const nextDeg = (inDegree.get(next) ?? 0) - 1;
      inDegree.set(next, nextDeg);
      if (nextDeg === 0) queue.push(next);
    }
  }
  if (topologicalOrder.length !== byId.size) {
    errors.push('Canonical stage graph contains a dependency cycle.');
  }

  return {
    ok: errors.length === 0,
    errors,
    topologicalOrder,
  };
}

export interface CanonicalPlanInput {
  mode: BuildJobMode;
  targetFormat: BuildTargetFormat;
  hasResourceEdits: boolean;
  hasManifestEdits: boolean;
  hasSmaliEdits: boolean;
  cachedNodeIds?: readonly string[];
}

export interface CanonicalPlannedStep {
  nodeId: string;
  clientStage: RebuildStage;
  hostStage: HostRebuildStage | null;
  action: 'run' | 'skip';
  reason: string;
  requiredInputs: readonly string[];
  expectedOutput: string;
  outputKind: StageArtifactContractKind;
}

/**
 * Computes the deterministic per-node execution plan and proven skip decisions
 * from the canonical compiler stage graph.
 */
export function planCanonicalExecution(input: CanonicalPlanInput): CanonicalPlannedStep[] {
  const cachedSet = new Set(input.cachedNodeIds ?? []);

  return CANONICAL_STAGE_GRAPH.map((node) => {
    let action: 'run' | 'skip' = 'run';
    let reason = `Required by canonical stage contract (${node.outputKind}).`;

    if (node.skipPolicy === 'when_no_resource_or_manifest_edits') {
      if (input.mode === 'incremental' && !input.hasResourceEdits && !input.hasManifestEdits) {
        action = 'skip';
        reason = 'Skipped: incremental build has no resource or AndroidManifest.xml edits.';
      }
    } else if (node.skipPolicy === 'when_no_smali_edits') {
      if (input.mode === 'incremental' && !input.hasSmaliEdits) {
        action = 'skip';
        reason = 'Skipped: incremental build has no smali/DEX edits.';
      }
    } else if (node.skipPolicy === 'when_cached_verified') {
      if (input.mode === 'incremental' && cachedSet.has(node.id)) {
        action = 'skip';
        reason = `Skipped: verified cached output available for ${node.emittedOutput}.`;
      }
    }

    if (input.targetFormat === 'split_apks' && (node.hostStage === 'SIGN_APK' || node.hostStage === 'VERIFY_OUTPUT')) {
      action = 'run';
      reason = 'Mandatory for split APK sets: every split must be signed with the same profile and consistency-verified.';
    }

    return {
      nodeId: node.id,
      clientStage: node.clientStage,
      hostStage: node.hostStage,
      action,
      reason,
      requiredInputs: node.requiredInputs,
      expectedOutput: node.emittedOutput,
      outputKind: node.outputKind,
    };
  });
}

export interface HostStageArtifactFlowPaths {
  stagingDirRelativePath: string;
  resDirRelativePath: string;
  smaliDirRelativePath: string;
  outputResourcesRelativePath: string;
  outputDexRelativePath: string;
  outputUnsignedApkRelativePath: string;
  outputAlignedApkRelativePath: string;
  outputSignedApkRelativePath: string;
  splitsDirRelativePath: string;
}

/**
 * Generates deterministic, non-overlapping relative artifact paths inside a
 * confined worker build directory so resource compilation and APK packaging
 * never share the same output file.
 */
export function resolveHostStageArtifactFlow(buildDirRelativePath: string): HostStageArtifactFlowPaths {
  const base = buildDirRelativePath.replace(/^\/+|\/+$/g, '') || 'builds/default';
  return {
    stagingDirRelativePath: `${base}/staging`,
    resDirRelativePath: `${base}/staging/res`,
    smaliDirRelativePath: `${base}/staging/smali`,
    outputResourcesRelativePath: `${base}/resources/compiled-resources.flata`,
    outputDexRelativePath: `${base}/dex/classes.dex`,
    outputUnsignedApkRelativePath: `${base}/unsigned/unsigned.apk`,
    outputAlignedApkRelativePath: `${base}/aligned/aligned.apk`,
    outputSignedApkRelativePath: `${base}/signed/signed.apk`,
    splitsDirRelativePath: `${base}/splits`,
  };
}
