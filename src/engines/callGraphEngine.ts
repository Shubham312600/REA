import type {
  CallGraphEdge,
  CallGraphExportEnvelope,
  CallGraphFilterState,
  CallGraphLayoutResult,
  CallGraphModel,
  CallGraphNode,
  CallInvokeKind,
  DecompiledClassRecord,
  DecompiledMethodMetadata,
  DecompilerProjectData,
  GraphEvidenceType,
  InspectorProject,
  LayoutPoint,
  ResolutionConfidence,
  RuntimeActivityRow,
  RuntimeEvent,
  RuntimeGraphError,
  RuntimeGraphResult,
  StaticCallSiteMetadata,
  TimelineAggregationBucket,
} from '../core/models';
import { sanitizeRuntimeDetail } from '../core/logger';

const EXTERNAL_PREFIXES = [
  'Landroid/',
  'Landroidx/',
  'Ljava/',
  'Ljavax/',
  'Lkotlin/',
  'Lkotlinx/',
  'Ldalvik/',
  'Lcom/google/android/',
  'Lorg/json/',
  'Lorg/xml/',
  'Lorg/apache/',
  'android.',
  'androidx.',
  'java.',
  'javax.',
  'kotlin.',
  'kotlinx.',
  'dalvik.',
  'com.google.android.',
];

const REFLECTION_PATTERNS = [
  'Ljava/lang/reflect/',
  'java.lang.reflect.',
  'Class->forName',
  'Class.forName',
  'getDeclaredMethod',
  'getMethod(',
  'DexClassLoader',
  'PathClassLoader',
  'InMemoryDexClassLoader',
  'BaseDexClassLoader',
  'System->loadLibrary',
  'System.loadLibrary',
  'Runtime->load',
];

function isExternalSymbol(descOrFqn: string): boolean {
  return EXTERNAL_PREFIXES.some((p) => descOrFqn.startsWith(p));
}

function isReflectionOrDynamicRef(text: string): boolean {
  return REFLECTION_PATTERNS.some((p) => text.includes(p));
}

function fqnToDescriptor(fqn: string): string {
  const cleaned = fqn.trim();
  if (!cleaned) return '';
  if (cleaned.startsWith('L') && cleaned.endsWith(';')) return cleaned;
  return `L${cleaned.replace(/\./g, '/')};`;
}

function descriptorToShortClass(descOrFqn: string): string {
  const clean = descOrFqn.replace(/^L/, '').replace(/;$/, '').replace(/\//g, '.');
  const idx = clean.lastIndexOf('.');
  return idx >= 0 ? clean.slice(idx + 1) : clean;
}

function packageFromDescriptor(descOrFqn: string): string {
  const clean = descOrFqn.replace(/^L/, '').replace(/;$/, '').replace(/\//g, '.');
  const idx = clean.lastIndexOf('.');
  return idx >= 0 ? clean.slice(0, idx) : '(default)';
}

function parseSmaliCallSitesFallback(
  cls: DecompiledClassRecord,
  method: DecompiledMethodMetadata,
): StaticCallSiteMetadata[] {
  if (!cls.smaliCode || method.smaliLine === null) return [];
  const lines = cls.smaliCode.split(/\r?\n/);
  const startIdx = Math.max(0, method.smaliLine - 1);
  const sites: StaticCallSiteMetadata[] = [];

  for (let i = startIdx + 1; i < lines.length; i++) {
    const line = lines[i].trim();
    if (line.startsWith('.end method')) break;
    const match =
      /@([0-9a-fA-F]+):\s+(invoke-virtual|invoke-super|invoke-direct|invoke-static|invoke-interface)\s+(\S+)/.exec(
        line,
      );
    if (!match) continue;
    const pcOffset = parseInt(match[1], 16) || 0;
    const opcode = match[2];
    const targetRaw = match[3];
    const invokeKind: CallInvokeKind =
      opcode === 'invoke-virtual'
        ? 'INVOKE_VIRTUAL'
        : opcode === 'invoke-super'
          ? 'INVOKE_SUPER'
          : opcode === 'invoke-direct'
            ? 'INVOKE_DIRECT'
            : opcode === 'invoke-static'
              ? 'INVOKE_STATIC'
              : opcode === 'invoke-interface'
                ? 'INVOKE_INTERFACE'
                : 'UNKNOWN';

    const arrowIdx = targetRaw.indexOf('->');
    const classPart = arrowIdx >= 0 ? targetRaw.slice(0, arrowIdx) : '';
    const memberPart = arrowIdx >= 0 ? targetRaw.slice(arrowIdx + 2) : targetRaw;
    const methodName = memberPart.includes('(')
      ? memberPart.slice(0, memberPart.indexOf('('))
      : memberPart;
    const classDesc = fqnToDescriptor(classPart);

    sites.push({
      callSiteId: `${method.stableId}@${match[1]}`,
      pcOffset,
      invokeKind,
      targetClassDescriptor: classDesc,
      targetMethodName: methodName,
      targetDescriptor: targetRaw,
      targetDisplayName: `${classPart}.${methodName}`,
    });
  }
  return sites;
}

export interface StaticGraphBuildOptions {
  maxNodes?: number;
  includeExternalNodes?: boolean;
}

/**
 * Builds a static possible-call graph strictly from parsed DEX class/method/instruction metadata.
 * Preserves multidex origin, overloaded method descriptors, external/unresolved targets,
 * reflection/dynamic-loading/native boundaries, and project artifact provenance.
 */
export function buildStaticCallGraph(
  project: Pick<InspectorProject, 'id' | 'name' | 'packageNameHint' | 'latestExtractionVersion'>,
  decompilerData: DecompilerProjectData,
  options: StaticGraphBuildOptions = {},
): CallGraphModel {
  const includeExternal = options.includeExternalNodes !== false;
  const maxNodes = options.maxNodes ?? 2000;

  const nodesMap = new Map<string, CallGraphNode>();
  const edgesMap = new Map<string, CallGraphEdge>();

  // Index internal methods by EXACT descriptor (handles overloaded methods & multidex)
  const byExactDescriptor = new Map<string, CallGraphNode[]>();
  const byClassAndName = new Map<string, CallGraphNode[]>();
  const classByDescriptor = new Map<string, DecompiledClassRecord[]>();

  let hasReflectionOrDynamic = false;
  let hasNativeBoundary = false;
  let hasUnresolvedDispatch = false;
  let hasMultiDex = decompilerData.dexVersions.length > 1;
  const dexSet = new Set<string>();

  for (const cls of decompilerData.classes) {
    dexSet.add(cls.dexFileName);
    const list = classByDescriptor.get(cls.descriptor) ?? [];
    list.push(cls);
    classByDescriptor.set(cls.descriptor, list);

    for (const method of cls.methods) {
      if (nodesMap.size >= maxNodes) break;
      const isNative = method.accessFlags.includes('native');
      if (isNative) hasNativeBoundary = true;

      const nodeId = `static::${method.stableId}`;
      const shortClass = descriptorToShortClass(cls.effectiveDisplayName);
      const paramSummary = method.parameters.map((p) => descriptorToShortClass(p)).join(', ');
      const warnings: string[] = [];
      if (isNative) warnings.push('Native JNI boundary — native implementation not statically traced.');
      if (method.isSyntheticOrObfuscated) warnings.push('Synthetic or obfuscated symbol name.');

      const node: CallGraphNode = {
        id: nodeId,
        stableSymbolId: method.stableId,
        descriptor: method.descriptor,
        displayName: `${cls.effectiveDisplayName}.${method.displayName}(${paramSummary})`,
        shortLabel: `${shortClass}.${method.displayName}(${method.parameters.length > 0 ? paramSummary : ''})`,
        packageName: cls.packageName || '(default)',
        dexOrigin: cls.dexFileName,
        classId: cls.classId,
        methodId: method.stableId,
        smaliLine: method.smaliLine,
        javaLine: method.javaLine,
        status: isNative ? 'NATIVE_BOUNDARY' : 'INTERNAL_DEX',
        evidence: 'STATICALLY_INFERRED',
        isSampledOrIncomplete: isNative,
        isObfuscated: method.isSyntheticOrObfuscated || cls.isObfuscated,
        isNative,
        isReflectionOrDynamic: false,
        inDegree: 0,
        outDegree: 0,
        warnings,
      };
      nodesMap.set(nodeId, node);

      const exactList = byExactDescriptor.get(method.descriptor) ?? [];
      exactList.push(node);
      byExactDescriptor.set(method.descriptor, exactList);

      const fallbackKey = `${cls.descriptor}->${method.name}`;
      const nameList = byClassAndName.get(fallbackKey) ?? [];
      nameList.push(node);
      byClassAndName.set(fallbackKey, nameList);
    }
  }

  if (dexSet.size > 1) hasMultiDex = true;

  const ensureSyntheticTarget = (
    targetKey: string,
    descriptor: string,
    displayName: string,
    isExternal: boolean,
    isRefl: boolean,
    warning?: string,
  ): CallGraphNode | null => {
    const existing = nodesMap.get(targetKey);
    if (existing) return existing;
    if (nodesMap.size >= maxNodes) return null;

    const status = isExternal ? 'EXTERNAL_LIBRARY' : 'UNRESOLVED';
    const evidence: GraphEvidenceType = isExternal ? 'EXTERNAL' : 'UNRESOLVED';
    const arrowIdx = descriptor.indexOf('->');
    const rawClassPart = arrowIdx >= 0 ? descriptor.slice(0, arrowIdx) : displayName.split('.')[0];
    const rawMemberPart = arrowIdx >= 0 ? descriptor.slice(arrowIdx + 2) : displayName;
    const parenIdx = rawMemberPart.indexOf('(');
    const methodOnly = parenIdx >= 0 ? rawMemberPart.slice(0, parenIdx) : rawMemberPart;
    const rawParams =
      parenIdx >= 0 && rawMemberPart.includes(')')
        ? rawMemberPart.slice(parenIdx + 1, rawMemberPart.indexOf(')'))
        : '';
    const shortParams = rawParams
      ? rawParams
          .split(',')
          .map((p) => descriptorToShortClass(p.trim()))
          .filter(Boolean)
          .join(', ')
      : '';
    const shortClass = descriptorToShortClass(rawClassPart);
    const computedShortLabel = shortClass
      ? `${shortClass}.${methodOnly}(${shortParams})`
      : `${methodOnly}(${shortParams})`;

    const node: CallGraphNode = {
      id: targetKey,
      stableSymbolId: descriptor,
      descriptor,
      displayName,
      shortLabel: computedShortLabel,
      packageName: packageFromDescriptor(rawClassPart),
      dexOrigin: null,
      status,
      evidence,
      isSampledOrIncomplete: !isExternal,
      isReflectionOrDynamic: isRefl,
      inDegree: 0,
      outDegree: 0,
      warnings: warning ? [warning] : [],
    };
    nodesMap.set(targetKey, node);
    return node;
  };

  for (const cls of decompilerData.classes) {
    for (const method of cls.methods) {
      const sourceNode = nodesMap.get(`static::${method.stableId}`);
      if (!sourceNode) continue;

      const sites =
        method.callSites && method.callSites.length > 0
          ? method.callSites
          : parseSmaliCallSitesFallback(cls, method);

      for (const site of sites) {
        const refl = isReflectionOrDynamicRef(site.targetDescriptor) || isReflectionOrDynamicRef(site.targetDisplayName);
        if (refl) {
          hasReflectionOrDynamic = true;
          sourceNode.isReflectionOrDynamic = true;
          if (!sourceNode.warnings.some((w) => w.includes('Reflection'))) {
            sourceNode.warnings.push('Uses reflection or dynamic class loading; runtime targets cannot be fully resolved statically.');
          }
        }

        const targetClassDesc = site.targetClassDescriptor || fqnToDescriptor(site.targetDescriptor.split('->')[0]);
        let targetNode: CallGraphNode | null = null;
        let confidence: ResolutionConfidence = 'UNRESOLVED';
        let resolutionNote = 'Target not found in indexed DEX files';
        let edgeEvidence: GraphEvidenceType = 'UNRESOLVED';
        let isIncomplete = false;

        // 1) Exact descriptor match (handles overloads + multidex)
        const exactMatches = byExactDescriptor.get(site.targetDescriptor);
        if (exactMatches && exactMatches.length > 0) {
          targetNode = exactMatches[0];
          const isPoly = site.invokeKind === 'INVOKE_VIRTUAL' || site.invokeKind === 'INVOKE_INTERFACE';
          confidence = exactMatches.length === 1 ? (isPoly ? 'OVERLOAD_CANDIDATE' : 'EXACT') : 'OVERLOAD_CANDIDATE';
          resolutionNote = isPoly
            ? `Matched declared candidate (${site.invokeKind}); dynamic dispatch may resolve to a subtype.`
            : exactMatches.length > 1
              ? `Matched ${exactMatches.length} multidex candidate(s) with identical descriptor.`
              : `Exact descriptor resolution (${site.invokeKind}).`;
          edgeEvidence = 'STATICALLY_INFERRED';
          if (site.invokeKind === 'INVOKE_INTERFACE' || site.invokeKind === 'INVOKE_VIRTUAL') {
            isIncomplete = true;
          }
        } else {
          // 2) Class+method name match (fallback for cached pre-Part-11 Smali without proto signatures)
          const classMethodKey = `${targetClassDesc}->${site.targetMethodName}`;
          const nameMatches = byClassAndName.get(classMethodKey);
          if (nameMatches && nameMatches.length > 0) {
            targetNode = nameMatches[0];
            confidence = nameMatches.length > 1 ? 'OVERLOAD_CANDIDATE' : 'HEURISTIC';
            resolutionNote =
              nameMatches.length > 1
                ? `Ambiguous overload (${nameMatches.length} candidates for ${site.targetMethodName}). Re-decompile for exact signature.`
                : `Resolved by class and method name (${site.invokeKind}).`;
            edgeEvidence = 'STATICALLY_INFERRED';
            isIncomplete = nameMatches.length > 1;
            hasUnresolvedDispatch = hasUnresolvedDispatch || nameMatches.length > 1;
          } else {
            // 3) Superclass static lookup for inherited internal calls
            const isExt = isExternalSymbol(targetClassDesc) || isExternalSymbol(site.targetDescriptor);
            if (!isExt) {
              const clsRecords = classByDescriptor.get(cls.descriptor) ?? [];
              const superDesc = clsRecords[0]?.superClassDescriptor;
              if (superDesc) {
                const superKey = `${superDesc}->${site.targetMethodName}`;
                const superMatches = byClassAndName.get(superKey);
                if (superMatches && superMatches.length > 0) {
                  targetNode = superMatches[0];
                  confidence = 'HEURISTIC';
                  resolutionNote = `Resolved via declared superclass ${descriptorToShortClass(superDesc)}.`;
                  edgeEvidence = 'STATICALLY_INFERRED';
                  isIncomplete = true;
                }
              }
            }

            if (!targetNode) {
              if (isExt) {
                if (!includeExternal) continue;
                const extKey = `ext::${site.targetDescriptor}`;
                targetNode = ensureSyntheticTarget(
                  extKey,
                  site.targetDescriptor,
                  site.targetDisplayName,
                  true,
                  refl,
                  refl
                    ? 'Reflection / dynamic class loader API boundary.'
                    : 'External framework or library symbol outside APK DEX.',
                );
                confidence = 'EXACT';
                resolutionNote = 'External framework/library reference (not implemented in APK DEX).';
                edgeEvidence = 'EXTERNAL';
                isIncomplete = refl;
              } else {
                hasUnresolvedDispatch = true;
                const unresKey = `unres::${site.targetDescriptor}`;
                targetNode = ensureSyntheticTarget(
                  unresKey,
                  site.targetDescriptor,
                  site.targetDisplayName,
                  false,
                  refl,
                  'Unresolved target — may reside in an unindexed DEX class, native code, or dynamic module.',
                );
                confidence = 'UNRESOLVED';
                resolutionNote = 'Unresolved internal/unknown call target.';
                edgeEvidence = 'UNRESOLVED';
                isIncomplete = true;
              }
            }
          }
        }

        if (!targetNode) continue;

        const edgeKey = `${sourceNode.id}=>${targetNode.id}::${site.invokeKind}`;
        const existingEdge = edgesMap.get(edgeKey);
        if (existingEdge) {
          existingEdge.callCount += 1;
          if (isIncomplete) existingEdge.isIncomplete = true;
        } else {
          edgesMap.set(edgeKey, {
            id: edgeKey,
            sourceId: sourceNode.id,
            targetId: targetNode.id,
            callSiteId: site.callSiteId,
            invokeKind: site.invokeKind,
            targetResolution: resolutionNote,
            evidence: edgeEvidence,
            confidence,
            pcOffset: site.pcOffset,
            callCount: 1,
            isIncomplete,
          });
          sourceNode.outDegree += 1;
          targetNode.inDegree += 1;
        }
      }
    }
  }

  const limitations: string[] = [
    'Static call edges represent possible DEX call relationships — not proof a call executed at runtime.',
  ];
  if (hasMultiDex) {
    limitations.push(`Multidex project (${decompilerData.dexVersions.length} DEX files indexed).`);
  }
  if (hasReflectionOrDynamic) {
    limitations.push('Reflection or dynamic class loading detected; whole-program reachability is incomplete.');
  }
  if (hasNativeBoundary) {
    limitations.push('Native JNI methods detected; native-to-Java callbacks are not visible statically.');
  }
  if (hasUnresolvedDispatch) {
    limitations.push('Contains unresolved or ambiguous dispatch candidates (e.g., overloads or unindexed classes).');
  }
  if (nodesMap.size >= maxNodes) {
    limitations.push(`Static graph capped at ${maxNodes} nodes for browser memory safety.`);
  }

  const nodes = Array.from(nodesMap.values());
  const edges = Array.from(edgesMap.values());

  return {
    provenance: {
      layer: 'STATIC',
      projectId: project.id,
      projectName: project.name,
      packageName: project.packageNameHint,
      extractionVersion: decompilerData.job.extractionVersion,
      decompilerCacheKey: decompilerData.job.cacheKey,
      sessionId: null,
      providerId: decompilerData.job.providerId,
      generatedAtEpochMs: Date.now(),
      hasIncompleteReachability: hasReflectionOrDynamic || hasNativeBoundary || hasUnresolvedDispatch,
      limitations,
      totalDroppedEvents: 0,
      totalSampledEvents: 0,
      hasReliableParentChildCorrelation: false,
    },
    nodes,
    edges,
    totalRawNodeCount: nodes.length,
    totalRawEdgeCount: edges.length,
  };
}

/**
 * Deterministic chronological ordering for runtime traces:
 * 1) monotonicNanos ascending (within same session)
 * 2) wallClockEpochMs ascending
 * 3) sequenceNumber ascending (stable tie-breaker for equal timestamps)
 * 4) eventId lexicographical
 */
export function sortRuntimeEventsChronologically(events: RuntimeEvent[]): RuntimeEvent[] {
  return [...events].sort((a, b) => {
    if (a.sessionId === b.sessionId && a.monotonicNanos !== b.monotonicNanos) {
      return a.monotonicNanos - b.monotonicNanos;
    }
    if (a.wallClockEpochMs !== b.wallClockEpochMs) {
      return a.wallClockEpochMs - b.wallClockEpochMs;
    }
    if (a.sequenceNumber !== b.sequenceNumber) {
      return a.sequenceNumber - b.sequenceNumber;
    }
    return a.eventId.localeCompare(b.eventId);
  });
}

/**
 * Builds a runtime call graph ONLY when reliable parentEventId correlation is present.
 * Otherwise honestly returns mode = 'UNCORRELATED_SEQUENCE' with ZERO invented call edges.
 * Rejects mismatched projectId or sessionId strictly.
 */
export function buildRuntimeCallGraph(
  project: Pick<InspectorProject, 'id' | 'name' | 'packageNameHint' | 'latestExtractionVersion'>,
  events: RuntimeEvent[],
  expectedSessionId?: string | null,
): RuntimeGraphResult | RuntimeGraphError {
  if (events.length === 0) {
    return {
      ok: false,
      code: 'NO_EVENTS',
      message: 'No genuine runtime events have been recorded for this project yet.',
    };
  }

  const mismatchedProject = events.find((e) => e.projectId !== project.id);
  if (mismatchedProject) {
    return {
      ok: false,
      code: 'MISMATCHED_PROJECT',
      message: `Rejected runtime trace: event ${mismatchedProject.eventId} belongs to project "${mismatchedProject.projectId}", not "${project.id}".`,
    };
  }

  const scopedEvents = expectedSessionId
    ? events.filter((e) => e.sessionId === expectedSessionId)
    : events;

  if (expectedSessionId && scopedEvents.length === 0) {
    return {
      ok: false,
      code: 'MISMATCHED_SESSION',
      message: `No runtime events belong to session "${expectedSessionId}".`,
    };
  }

  // Reject combining different sessions unless no session filter was explicitly required
  const sessionIds = Array.from(new Set(scopedEvents.map((e) => e.sessionId)));
  if (expectedSessionId && sessionIds.some((id) => id !== expectedSessionId)) {
    return {
      ok: false,
      code: 'MISMATCHED_SESSION',
      message: `Rejected mixed-session trace data while inspecting session "${expectedSessionId}".`,
    };
  }

  const ordered = sortRuntimeEventsChronologically(scopedEvents);
  const byId = new Map<string, RuntimeEvent>();
  for (const ev of ordered) {
    byId.set(ev.eventId, ev);
  }

  const threads = Array.from(new Set(ordered.map((e) => e.threadName))).sort();
  const totalDropped = ordered.reduce((sum, e) => sum + Math.max(0, e.droppedSincePrevious || 0), 0);
  const totalSampled = ordered.filter((e) => e.provenance === 'SAMPLED').length;

  // Check for reliable parent-child correlation supplied by the provider
  let validCorrelationCount = 0;
  for (const ev of ordered) {
    if (ev.parentEventId && byId.has(ev.parentEventId) && ev.parentEventId !== ev.eventId) {
      validCorrelationCount += 1;
    }
  }
  const hasReliableCorrelation = validCorrelationCount > 0;

  const nodesMap = new Map<string, CallGraphNode>();
  const edgesMap = new Map<string, CallGraphEdge>();
  const activityMap = new Map<string, RuntimeActivityRow>();

  for (const ev of ordered) {
    const symbolKey = `${ev.classOrComponent}.${ev.methodOrAction}`;
    const nodeId = `runtime::${ev.sessionId}::${ev.classOrComponent}::${ev.methodOrAction}`;
    const isSampled = ev.provenance === 'SAMPLED' || ev.droppedSincePrevious > 0;
    const nodeEvidence: GraphEvidenceType = isSampled ? 'SAMPLED_INCOMPLETE' : 'RUNTIME_OBSERVED';

    const existingNode = nodesMap.get(nodeId);
    if (existingNode) {
      existingNode.observedCallCount = (existingNode.observedCallCount ?? 0) + 1;
      existingNode.totalDurationMicros =
        (existingNode.totalDurationMicros ?? 0) + (ev.durationMicros ?? 0);
      if (isSampled) {
        existingNode.isSampledOrIncomplete = true;
        existingNode.evidence = 'SAMPLED_INCOMPLETE';
      }
      if (existingNode.threadNames && !existingNode.threadNames.includes(ev.threadName)) {
        existingNode.threadNames.push(ev.threadName);
      }
    } else {
      const warnings: string[] = [];
      if (ev.provenance === 'SAMPLED') warnings.push('Includes sampled runtime events.');
      if (ev.droppedSincePrevious > 0) {
        warnings.push(`${ev.droppedSincePrevious} event(s) dropped before this record.`);
      }
      nodesMap.set(nodeId, {
        id: nodeId,
        stableSymbolId: `${ev.classOrComponent}::${ev.methodOrAction}`,
        descriptor: `${ev.classOrComponent}->${ev.methodOrAction}`,
        displayName: `${ev.classOrComponent}.${ev.methodOrAction}()`,
        shortLabel: `${descriptorToShortClass(ev.classOrComponent)}.${ev.methodOrAction}()`,
        packageName: packageFromDescriptor(ev.classOrComponent),
        dexOrigin: null,
        status: 'RUNTIME_COMPONENT',
        evidence: nodeEvidence,
        isSampledOrIncomplete: isSampled,
        inDegree: 0,
        outDegree: 0,
        observedCallCount: 1,
        totalDurationMicros: ev.durationMicros ?? 0,
        sessionId: ev.sessionId,
        threadNames: [ev.threadName],
        category: ev.category,
        warnings,
      });
    }

    const actKey = `${ev.threadName}::${symbolKey}::${ev.category}`;
    const existingAct = activityMap.get(actKey);
    if (existingAct) {
      existingAct.eventCount += 1;
      if (ev.provenance === 'SAMPLED') existingAct.sampledCount += 1;
      existingAct.droppedCount += Math.max(0, ev.droppedSincePrevious || 0);
      existingAct.totalDurationMicros += ev.durationMicros ?? 0;
      existingAct.firstMonotonicNanos = Math.min(existingAct.firstMonotonicNanos, ev.monotonicNanos);
      existingAct.lastMonotonicNanos = Math.max(existingAct.lastMonotonicNanos, ev.monotonicNanos);
      existingAct.firstWallClockMs = Math.min(existingAct.firstWallClockMs, ev.wallClockEpochMs);
      existingAct.lastWallClockMs = Math.max(existingAct.lastWallClockMs, ev.wallClockEpochMs);
      existingAct.eventIds.push(ev.eventId);
      if (isSampled) existingAct.evidence = 'SAMPLED_INCOMPLETE';
    } else {
      activityMap.set(actKey, {
        id: actKey,
        symbolKey,
        classOrComponent: ev.classOrComponent,
        methodOrAction: ev.methodOrAction,
        category: ev.category,
        threadName: ev.threadName,
        eventCount: 1,
        sampledCount: ev.provenance === 'SAMPLED' ? 1 : 0,
        droppedCount: Math.max(0, ev.droppedSincePrevious || 0),
        totalDurationMicros: ev.durationMicros ?? 0,
        firstMonotonicNanos: ev.monotonicNanos,
        lastMonotonicNanos: ev.monotonicNanos,
        firstWallClockMs: ev.wallClockEpochMs,
        lastWallClockMs: ev.wallClockEpochMs,
        eventIds: [ev.eventId],
        evidence: nodeEvidence,
      });
    }
  }

  // Strictly emit edges ONLY when reliable parentEventId correlation is present
  if (hasReliableCorrelation) {
    for (const ev of ordered) {
      if (!ev.parentEventId || ev.parentEventId === ev.eventId) continue;
      const parent = byId.get(ev.parentEventId);
      if (!parent || parent.sessionId !== ev.sessionId) continue;

      const srcId = `runtime::${parent.sessionId}::${parent.classOrComponent}::${parent.methodOrAction}`;
      const dstId = `runtime::${ev.sessionId}::${ev.classOrComponent}::${ev.methodOrAction}`;
      const edgeKey = `${srcId}=>${dstId}::${ev.threadName}`;
      const isIncomplete = ev.provenance === 'SAMPLED' || ev.droppedSincePrevious > 0;
      const existingEdge = edgesMap.get(edgeKey);
      if (existingEdge) {
        existingEdge.callCount += 1;
        existingEdge.durationMicros = (existingEdge.durationMicros ?? 0) + (ev.durationMicros ?? 0);
        existingEdge.eventIds?.push(ev.eventId);
        if (isIncomplete) {
          existingEdge.isIncomplete = true;
          existingEdge.evidence = 'SAMPLED_INCOMPLETE';
        }
      } else {
        edgesMap.set(edgeKey, {
          id: edgeKey,
          sourceId: srcId,
          targetId: dstId,
          callSiteId: `rt_corr::${parent.eventId}->${ev.eventId}`,
          invokeKind: 'RUNTIME_CORRELATED',
          targetResolution: `Observed parent/child correlation (${ev.threadName})`,
          evidence: isIncomplete ? 'SAMPLED_INCOMPLETE' : 'RUNTIME_OBSERVED',
          confidence: 'OBSERVED',
          callCount: 1,
          isIncomplete,
          sessionId: ev.sessionId,
          threadName: ev.threadName,
          durationMicros: ev.durationMicros ?? null,
          eventIds: [ev.eventId],
        });
        const srcNode = nodesMap.get(srcId);
        const dstNode = nodesMap.get(dstId);
        if (srcNode) srcNode.outDegree += 1;
        if (dstNode) dstNode.inDegree += 1;
      }
    }
  }

  const limitations: string[] = [];
  if (!hasReliableCorrelation) {
    limitations.push(
      'Provider supplied events without parent-child correlation; showing method activity/sequence view instead of inventing call edges.',
    );
  }
  if (totalDropped > 0) {
    limitations.push(`${totalDropped} runtime event(s) were dropped by the bounded collector queue.`);
  }
  if (totalSampled > 0) {
    limitations.push(`${totalSampled} event(s) were sampled and may omit intermediate calls.`);
  }
  if (sessionIds.length > 1) {
    limitations.push(`Viewing ${sessionIds.length} sessions together; filter to a single session for strict causal ordering.`);
  }

  const nodes = Array.from(nodesMap.values());
  const edges = Array.from(edgesMap.values());

  return {
    ok: true,
    mode: hasReliableCorrelation ? 'CORRELATED_CALL_GRAPH' : 'UNCORRELATED_SEQUENCE',
    graph: {
      provenance: {
        layer: 'RUNTIME',
        projectId: project.id,
        projectName: project.name,
        packageName: project.packageNameHint,
        extractionVersion: project.latestExtractionVersion || null,
        decompilerCacheKey: null,
        sessionId: sessionIds.length === 1 ? sessionIds[0] : expectedSessionId ?? null,
        providerId: ordered[0]?.providerId ?? null,
        generatedAtEpochMs: Date.now(),
        hasIncompleteReachability: totalDropped > 0 || totalSampled > 0 || !hasReliableCorrelation,
        limitations,
        totalDroppedEvents: totalDropped,
        totalSampledEvents: totalSampled,
        hasReliableParentChildCorrelation: hasReliableCorrelation,
      },
      nodes,
      edges,
      totalRawNodeCount: nodes.length,
      totalRawEdgeCount: edges.length,
    },
    activityRows: Array.from(activityMap.values()).sort((a, b) => b.eventCount - a.eventCount),
    orderedEvents: ordered,
    threads,
    sessionIds,
  };
}

/**
 * Explicit comparison mode: keeps static and runtime nodes/edges distinctly tagged
 * and never conflates layers without provenance labels.
 */
export function buildMergedComparisonGraph(
  staticGraph: CallGraphModel,
  runtimeGraph: CallGraphModel,
): CallGraphModel {
  return {
    provenance: {
      ...staticGraph.provenance,
      layer: 'COMPARISON',
      sessionId: runtimeGraph.provenance.sessionId,
      hasIncompleteReachability:
        staticGraph.provenance.hasIncompleteReachability ||
        runtimeGraph.provenance.hasIncompleteReachability,
      totalDroppedEvents: runtimeGraph.provenance.totalDroppedEvents,
      totalSampledEvents: runtimeGraph.provenance.totalSampledEvents,
      hasReliableParentChildCorrelation:
        runtimeGraph.provenance.hasReliableParentChildCorrelation,
      limitations: [
        'Explicit comparison view: Static possible calls (dashed violet) and Runtime observed events (solid emerald) remain separate layers.',
        ...staticGraph.provenance.limitations,
        ...runtimeGraph.provenance.limitations,
      ],
    },
    nodes: [...staticGraph.nodes, ...runtimeGraph.nodes],
    edges: [...staticGraph.edges, ...runtimeGraph.edges],
    totalRawNodeCount: staticGraph.nodes.length + runtimeGraph.nodes.length,
    totalRawEdgeCount: staticGraph.edges.length + runtimeGraph.edges.length,
  };
}

/**
 * Extracts a bounded k-hop neighborhood around seed node IDs to prevent rendering huge graphs at once.
 */
export function extractBoundedNeighborhood(
  graph: CallGraphModel,
  seedNodeIds: Set<string>,
  hops: number,
  maxVisibleNodes = 60,
): { nodes: CallGraphNode[]; edges: CallGraphEdge[]; hiddenNodeCount: number } {
  if (graph.nodes.length <= maxVisibleNodes && seedNodeIds.size === 0) {
    return { nodes: graph.nodes, edges: graph.edges, hiddenNodeCount: 0 };
  }

  const nodeById = new Map<string, CallGraphNode>();
  for (const n of graph.nodes) nodeById.set(n.id, n);

  const adj = new Map<string, Set<string>>();
  for (const e of graph.edges) {
    let s = adj.get(e.sourceId);
    if (!s) {
      s = new Set();
      adj.set(e.sourceId, s);
    }
    s.add(e.targetId);
    let t = adj.get(e.targetId);
    if (!t) {
      t = new Set();
      adj.set(e.targetId, t);
    }
    t.add(e.sourceId);
  }

  const visibleIds = new Set<string>();
  const frontier: string[] = [];

  if (seedNodeIds.size > 0) {
    for (const id of seedNodeIds) {
      if (nodeById.has(id) && !visibleIds.has(id)) {
        visibleIds.add(id);
        frontier.push(id);
      }
    }
    let current = frontier;
    for (let h = 0; h < hops && visibleIds.size < maxVisibleNodes && current.length > 0; h++) {
      const next: string[] = [];
      for (const id of current) {
        const neighbors = adj.get(id);
        if (!neighbors) continue;
        for (const nb of neighbors) {
          if (visibleIds.size >= maxVisibleNodes) break;
          if (!visibleIds.has(nb) && nodeById.has(nb)) {
            visibleIds.add(nb);
            next.push(nb);
          }
        }
      }
      current = next;
    }
  } else {
    // Pick highest-degree entry nodes deterministically
    const ranked = [...graph.nodes].sort((a, b) => {
      const da = a.inDegree + a.outDegree;
      const db = b.inDegree + b.outDegree;
      if (db !== da) return db - da;
      return a.stableSymbolId.localeCompare(b.stableSymbolId);
    });
    for (const n of ranked.slice(0, maxVisibleNodes)) {
      visibleIds.add(n.id);
    }
  }

  const nodes = graph.nodes.filter((n) => visibleIds.has(n.id));
  const edges = graph.edges.filter((e) => visibleIds.has(e.sourceId) && visibleIds.has(e.targetId));
  return {
    nodes,
    edges,
    hiddenNodeCount: Math.max(0, graph.nodes.length - nodes.length),
  };
}

/**
 * Deterministic layered DAG layout independent of any rendering library.
 * Same input nodes/edges always produce identical coordinates.
 */
export function computeDeterministicLayout(
  nodes: CallGraphNode[],
  edges: CallGraphEdge[],
  options: { nodeWidth?: number; nodeHeight?: number; hGap?: number; vGap?: number } = {},
): CallGraphLayoutResult {
  const nodeWidth = options.nodeWidth ?? 216;
  const nodeHeight = options.nodeHeight ?? 58;
  const hGap = options.hGap ?? 44;
  const vGap = options.vGap ?? 78;

  if (nodes.length === 0) {
    return { positions: {}, width: 800, height: 500, usedFallback: false };
  }

  const sortedIds = nodes.map((n) => n.id).sort();
  const idSet = new Set(sortedIds);
  const inEdges = new Map<string, string[]>();
  const outEdges = new Map<string, string[]>();

  for (const id of sortedIds) {
    inEdges.set(id, []);
    outEdges.set(id, []);
  }
  for (const e of edges) {
    if (!idSet.has(e.sourceId) || !idSet.has(e.targetId) || e.sourceId === e.targetId) continue;
    outEdges.get(e.sourceId)!.push(e.targetId);
    inEdges.get(e.targetId)!.push(e.sourceId);
  }

  // BFS longest-path layering with cycle guard
  const layerMap = new Map<string, number>();
  const roots = sortedIds.filter((id) => inEdges.get(id)!.length === 0);
  const queue = roots.length > 0 ? [...roots] : [sortedIds[0]];
  for (const r of queue) layerMap.set(r, 0);

  let visits = 0;
  const maxVisits = Math.max(sortedIds.length * 8, 256);
  let head = 0;
  while (head < queue.length && visits < maxVisits) {
    const u = queue[head++];
    visits++;
    const lu = layerMap.get(u) ?? 0;
    const nexts = outEdges.get(u) ?? [];
    for (const v of nexts) {
      const candidate = Math.min(lu + 1, 14);
      const prev = layerMap.get(v);
      if (prev === undefined || (candidate > prev && visits < maxVisits / 2)) {
        layerMap.set(v, candidate);
        queue.push(v);
      }
    }
  }

  let usedFallback = false;
  for (const id of sortedIds) {
    if (!layerMap.has(id)) {
      layerMap.set(id, 0);
      usedFallback = true;
    }
  }

  // Group into layers deterministically
  const layers = new Map<number, string[]>();
  for (const id of sortedIds) {
    const l = layerMap.get(id) ?? 0;
    const arr = layers.get(l) ?? [];
    arr.push(id);
    layers.set(l, arr);
  }

  // Wrap ultra-wide single layers into balanced columns for readability
  const maxPerRow = Math.max(4, Math.min(8, Math.ceil(Math.sqrt(sortedIds.length) * 1.4)));
  const finalRows: { ids: string[]; baseLayer: number }[] = [];
  const layerKeys = Array.from(layers.keys()).sort((a, b) => a - b);
  for (const lk of layerKeys) {
    const ids = layers.get(lk)!.sort();
    for (let i = 0; i < ids.length; i += maxPerRow) {
      finalRows.push({ ids: ids.slice(i, i + maxPerRow), baseLayer: lk });
    }
  }

  const maxRowLen = finalRows.reduce((m, r) => Math.max(m, r.ids.length), 1);
  const padX = 64;
  const padY = 64;
  const canvasWidth = Math.max(760, maxRowLen * (nodeWidth + hGap) - hGap + padX * 2);
  const canvasHeight = Math.max(440, finalRows.length * (nodeHeight + vGap) - vGap + padY * 2);

  const positions: Record<string, LayoutPoint> = {};
  finalRows.forEach((row, rowIdx) => {
    const rowWidth = row.ids.length * (nodeWidth + hGap) - hGap;
    const startX = Math.max(padX, (canvasWidth - rowWidth) / 2);
    const y = padY + rowIdx * (nodeHeight + vGap);
    row.ids.forEach((id, colIdx) => {
      positions[id] = {
        x: Math.round(startX + colIdx * (nodeWidth + hGap)),
        y: Math.round(y),
        layer: row.baseLayer,
      };
    });
  });

  return { positions, width: canvasWidth, height: canvasHeight, usedFallback };
}

export function filterTimelineEvents(
  events: RuntimeEvent[],
  filters: Pick<
    CallGraphFilterState,
    'search' | 'categoryFilter' | 'threadFilter' | 'sessionFilter' | 'symbolFilter' | 'timeRangeStartMs' | 'timeRangeEndMs'
  >,
): RuntimeEvent[] {
  const ordered = sortRuntimeEventsChronologically(events);
  const q = filters.search.trim().toLowerCase();
  const sym = filters.symbolFilter.trim().toLowerCase();

  return ordered.filter((ev) => {
    if (filters.categoryFilter !== 'ALL' && ev.category !== filters.categoryFilter) return false;
    if (filters.threadFilter && ev.threadName !== filters.threadFilter) return false;
    if (filters.sessionFilter && ev.sessionId !== filters.sessionFilter) return false;
    if (filters.timeRangeStartMs !== null && ev.wallClockEpochMs < filters.timeRangeStartMs) return false;
    if (filters.timeRangeEndMs !== null && ev.wallClockEpochMs > filters.timeRangeEndMs) return false;
    if (sym) {
      const target = `${ev.classOrComponent}.${ev.methodOrAction}`.toLowerCase();
      if (!target.includes(sym) && !ev.methodOrAction.toLowerCase().includes(sym)) return false;
    }
    if (q) {
      const hay = `${ev.classOrComponent} ${ev.methodOrAction} ${ev.sanitizedDetail} ${ev.exceptionType ?? ''} ${ev.threadName}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

/**
 * Aggregates large chronological traces into explicitly labelled buckets
 * while preserving the exact underlying event IDs. Never fabricates timestamps.
 */
export function aggregateTimelineBuckets(
  orderedEvents: RuntimeEvent[],
  bucketSize = 20,
): TimelineAggregationBucket[] {
  if (orderedEvents.length === 0) return [];
  const safeSize = Math.max(2, bucketSize);
  const buckets: TimelineAggregationBucket[] = [];

  for (let i = 0; i < orderedEvents.length; i += safeSize) {
    const slice = orderedEvents.slice(i, i + safeSize);
    const first = slice[0];
    const last = slice[slice.length - 1];
    const categories: TimelineAggregationBucket['categories'] = {};
    let droppedCount = 0;
    let sampledCount = 0;
    let errorCount = 0;
    let redactedCount = 0;

    for (const ev of slice) {
      categories[ev.category] = (categories[ev.category] ?? 0) + 1;
      droppedCount += Math.max(0, ev.droppedSincePrevious || 0);
      if (ev.provenance === 'SAMPLED') sampledCount += 1;
      if (ev.category === 'EXCEPTION') errorCount += 1;
      if (ev.diagnosticFlags.includes('PRIVACY_REDACTED')) redactedCount += 1;
    }

    buckets.push({
      id: `bucket_${i}_${first.sequenceNumber}_${last.sequenceNumber}`,
      label: `Aggregated #${first.sequenceNumber}–#${last.sequenceNumber} (${slice.length} events)`,
      startEpochMs: first.wallClockEpochMs,
      endEpochMs: last.wallClockEpochMs,
      startMonotonicNanos: first.monotonicNanos,
      endMonotonicNanos: last.monotonicNanos,
      eventCount: slice.length,
      droppedCount,
      sampledCount,
      errorCount,
      redactedCount,
      categories,
      eventIds: slice.map((e) => e.eventId),
    });
  }
  return buckets;
}

export function buildGraphExportEnvelope(
  graph: CallGraphModel,
  filters: Partial<CallGraphFilterState>,
): CallGraphExportEnvelope {
  const evidenceLabels = Array.from(
    new Set([
      ...graph.nodes.map((n) => n.evidence),
      ...graph.edges.map((e) => e.evidence),
    ]),
  );

  return {
    schemaVersion: '1.0',
    exportType: 'CALL_GRAPH',
    exportedAtEpochMs: Date.now(),
    projectIdentity: {
      projectId: graph.provenance.projectId,
      projectName: graph.provenance.projectName,
      packageName: graph.provenance.packageName,
      extractionVersion: graph.provenance.extractionVersion,
      decompilerCacheKey: graph.provenance.decompilerCacheKey,
    },
    sessionIdentity:
      graph.provenance.layer === 'RUNTIME' || graph.provenance.layer === 'COMPARISON'
        ? {
            sessionId: graph.provenance.sessionId,
            providerId: graph.provenance.providerId,
          }
        : null,
    evidenceLabels,
    filters,
    limitations: graph.provenance.limitations,
    redactionNotice: 'All symbol details and runtime strings are privacy-sanitized prior to export. No secrets are included by default.',
    payload: {
      layer: graph.provenance.layer,
      hasReliableParentChildCorrelation: graph.provenance.hasReliableParentChildCorrelation,
      totalDroppedEvents: graph.provenance.totalDroppedEvents,
      totalSampledEvents: graph.provenance.totalSampledEvents,
      nodes: graph.nodes.map((n) => ({
        ...n,
        displayName: sanitizeRuntimeDetail(n.displayName, 256).text,
      })),
      edges: graph.edges.map((e) => ({
        ...e,
        targetResolution: sanitizeRuntimeDetail(e.targetResolution, 256).text,
      })),
    },
  };
}

export function buildTimelineExportEnvelope(
  project: Pick<InspectorProject, 'id' | 'name' | 'packageNameHint' | 'latestExtractionVersion'>,
  events: RuntimeEvent[],
  filters: Partial<CallGraphFilterState>,
  limitations: string[],
): CallGraphExportEnvelope {
  const sessionIds = Array.from(new Set(events.map((e) => e.sessionId)));
  const evidenceLabels: GraphEvidenceType[] = [];
  if (events.some((e) => e.provenance === 'OBSERVED')) evidenceLabels.push('RUNTIME_OBSERVED');
  if (events.some((e) => e.provenance === 'SAMPLED' || e.droppedSincePrevious > 0)) {
    evidenceLabels.push('SAMPLED_INCOMPLETE');
  }

  return {
    schemaVersion: '1.0',
    exportType: 'RUNTIME_TIMELINE',
    exportedAtEpochMs: Date.now(),
    projectIdentity: {
      projectId: project.id,
      projectName: project.name,
      packageName: project.packageNameHint,
      extractionVersion: project.latestExtractionVersion || null,
      decompilerCacheKey: null,
    },
    sessionIdentity: {
      sessionId: sessionIds.length === 1 ? sessionIds[0] : null,
      providerId: events[0]?.providerId ?? null,
    },
    evidenceLabels,
    filters,
    limitations,
    redactionNotice: 'All event details pass through sanitizeRuntimeDetail() before export.',
    payload: events.map((ev) => ({
      ...ev,
      sanitizedDetail: sanitizeRuntimeDetail(ev.sanitizedDetail).text,
    })),
  };
}

function escapeXmlAttr(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function renderGraphSvgSnapshot(
  graph: CallGraphModel,
  nodes: CallGraphNode[],
  edges: CallGraphEdge[],
  layout: CallGraphLayoutResult,
): string {
  const nodeW = 216;
  const nodeH = 58;
  const titleY = 26;
  const headerH = 48;
  const totalH = layout.height + headerH;

  const evidenceColor = (ev: GraphEvidenceType) => {
    switch (ev) {
      case 'RUNTIME_OBSERVED':
        return '#34D399';
      case 'STATICALLY_INFERRED':
        return '#9D7BFF';
      case 'EXTERNAL':
        return '#60A5FA';
      case 'UNRESOLVED':
        return '#FBBF24';
      case 'SAMPLED_INCOMPLETE':
        return '#F59E0B';
      case 'AGGREGATED':
        return '#67E8F9';
    }
  };

  const edgeLines = edges
    .map((e) => {
      const p1 = layout.positions[e.sourceId];
      const p2 = layout.positions[e.targetId];
      if (!p1 || !p2) return '';
      const x1 = p1.x + nodeW / 2;
      const y1 = p1.y + nodeH + headerH;
      const x2 = p2.x + nodeW / 2;
      const y2 = p2.y + headerH;
      const color = evidenceColor(e.evidence);
      const dash =
        e.evidence === 'STATICALLY_INFERRED'
          ? ' stroke-dasharray="6,4"'
          : e.evidence === 'UNRESOLVED' || e.evidence === 'EXTERNAL'
            ? ' stroke-dasharray="2,4"'
            : '';
      const midY = (y1 + y2) / 2;
      return `<path d="M ${x1} ${y1} C ${x1} ${midY}, ${x2} ${midY}, ${x2} ${y2}" fill="none" stroke="${color}" stroke-width="1.6"${dash} opacity="0.85" />`;
    })
    .join('\n');

  const nodeBoxes = nodes
    .map((n) => {
      const p = layout.positions[n.id];
      if (!p) return '';
      const color = evidenceColor(n.evidence);
      const label = escapeXmlAttr(n.shortLabel.slice(0, 28));
      const badge = escapeXmlAttr(n.evidence.replace(/_/g, ' '));
      return `<g transform="translate(${p.x}, ${p.y + headerH})">
  <rect width="${nodeW}" height="${nodeH}" rx="10" fill="#131C31" stroke="${color}" stroke-width="1.5" />
  <text x="12" y="24" fill="#E6ECFF" font-family="monospace" font-size="11" font-weight="600">${label}</text>
  <text x="12" y="42" fill="${color}" font-family="monospace" font-size="9">${badge}</text>
</g>`;
    })
    .join('\n');

  const headerText = escapeXmlAttr(
    `${graph.provenance.projectName} • ${graph.provenance.layer} Call Graph • ${nodes.length} nodes / ${edges.length} edges`,
  );

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${layout.width}" height="${totalH}" viewBox="0 0 ${layout.width} ${totalH}">
  <rect width="100%" height="100%" fill="#0B1020" />
  <text x="20" y="${titleY}" fill="#E6ECFF" font-family="sans-serif" font-size="14" font-weight="700">${headerText}</text>
  ${edgeLines}
  ${nodeBoxes}
</svg>`;
}
