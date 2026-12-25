import type { StaticSecurityAnalysisResult } from '../../engines/securityPostureEngine';

export type AnalysisFindingSeverity = 'INFO' | 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
export type AnalysisFindingConfidence = 'LOW' | 'MEDIUM' | 'HIGH';
export type AnalysisFindingStatus = 'CONFIRMED' | 'POTENTIAL' | 'NOT_ENOUGH_DATA';

export interface AnalysisFindingEvidence {
  artifactId: string;
  path?: string;
  offset?: number;
  line?: number;
  symbol?: string;
  snippet?: string;
}

/**
 * Common Master Plan (P1-03) finding contract unifying static manifest, DEX,
 * ARSC, ELF, network, and coverage-gap diagnostics with explicit confidence
 * and limitations.
 */
export interface AnalysisFinding {
  id: string;
  ruleId: string;
  ruleVersion: string;
  parserVersion: string;
  category: string;
  title: string;
  severity: AnalysisFindingSeverity;
  confidence: AnalysisFindingConfidence;
  status: AnalysisFindingStatus;
  evidence: AnalysisFindingEvidence[];
  explanation: string;
  limitation?: string;
  remediation?: string;
}

export interface AnalysisCoverageSummary {
  totalFindings: number;
  confirmedCount: number;
  potentialCount: number;
  notEnoughDataCount: number;
  coverageCaveat: string;
}

/**
 * Converts StaticSecurityAnalysisResult findings and explicit missing-evidence
 * gaps into the unified AnalysisFinding schema so callers never confuse missing
 * artifacts with clean/safe results.
 */
export function fromSecurityFindings(
  analysis: StaticSecurityAnalysisResult,
  parserVersion = '1.0.0',
): AnalysisFinding[] {
  const mapped: AnalysisFinding[] = analysis.findings.map((f) => ({
    id: f.findingId,
    ruleId: f.ruleId,
    ruleVersion: f.ruleVersion,
    parserVersion,
    category: f.category,
    title: f.title,
    severity: f.severity,
    confidence: f.confidence === 'CONFIRMED_FACT' ? 'HIGH' : 'MEDIUM',
    status: f.confidence === 'CONFIRMED_FACT' ? 'CONFIRMED' : 'POTENTIAL',
    evidence: f.evidence.map((e) => ({
      artifactId: e.artifactPath,
      path: e.artifactPath,
      symbol: e.lineOrOffset ?? undefined,
      snippet: e.snippet,
    })),
    explanation: f.explanation,
    limitation: f.limitations,
    remediation: f.remediation,
  }));

  analysis.missingEvidence.forEach((gap, idx) => {
    mapped.push({
      id: `COV-GAP-${idx + 1}`,
      ruleId: 'COV-001',
      ruleVersion: '1.0',
      parserVersion,
      category: 'COVERAGE_GAP',
      title: 'Incomplete static evidence',
      severity: 'INFO',
      confidence: 'LOW',
      status: 'NOT_ENOUGH_DATA',
      evidence: [],
      explanation: gap,
      limitation: 'Absence of findings for skipped inputs does NOT indicate safety.',
    });
  });

  return mapped;
}

export function buildCoverageSummary(findings: AnalysisFinding[]): AnalysisCoverageSummary {
  let confirmedCount = 0;
  let potentialCount = 0;
  let notEnoughDataCount = 0;
  for (const f of findings) {
    if (f.status === 'CONFIRMED') confirmedCount++;
    else if (f.status === 'POTENTIAL') potentialCount++;
    else notEnoughDataCount++;
  }
  return {
    totalFindings: findings.length,
    confirmedCount,
    potentialCount,
    notEnoughDataCount,
    coverageCaveat:
      notEnoughDataCount > 0
        ? `${notEnoughDataCount} analysis input(s) were missing; zero findings on skipped inputs never proves safety.`
        : 'All listed static inputs were inspected within configured parser limits; dynamic runtime behavior remains unobserved.',
  };
}
