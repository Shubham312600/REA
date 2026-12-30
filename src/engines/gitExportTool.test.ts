import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  REA_AGENT_TOOL_DECLARATIONS,
  REA_AI_SYSTEM_INSTRUCTION,
} from '../features/ai/reaAgentTools';
import { executeReaTool, type ReaToolExecutionContext } from '../features/ai/reaToolExecutor';
import { formatExportChecklistMarkdown } from '../features/github/githubExportBuilder';

function createStubContext(): ReaToolExecutionContext {
  return {
    projects: [],
    selectedProjectId: null,
    logs: [],
    navigate: () => {},
    selectProject: () => {},
    recordActivity: () => {},
    appendLog: () => null,
    showSnackbar: () => {},
  };
}

describe('Batch 3: AI git_export_project_to_repo tool & checklist formatting', () => {
  it('registers git_export_project_to_repo alongside live REA tools and updates system instructions', () => {
    const names = new Set(REA_AGENT_TOOL_DECLARATIONS.map((t) => t.name));
    assert.ok(names.has('git_export_project_to_repo'));
    assert.equal(REA_AGENT_TOOL_DECLARATIONS.length, 48);

    assert.match(REA_AI_SYSTEM_INSTRUCTION, /git_export_project_to_repo/);
    assert.match(REA_AI_SYSTEM_INSTRUCTION, /checklistMarkdown/);
    assert.match(REA_AI_SYSTEM_INSTRUCTION, /NOT original Kotlin\/Java source/i);
  });

  it('formats an honest exported-vs-skipped Markdown checklist including commit link and overflow summary', () => {
    const skipped = Array.from({ length: 28 }, (_, i) => ({
      path: `assets/bin/item_${i}.bin`,
      reason: 'Binary asset',
    }));

    const md = formatExportChecklistMarkdown({
      checklist: [
        { label: 'Kotlin/Java original source', status: 'missing', detail: 'Not recoverable from DEX; reconstructed views exported.' },
        { label: 'DEX / Smali', status: 'present', detail: '12 Smali files exported.' },
        { label: 'Native libraries (.so)', status: 'summary_only', detail: '2 ELF metadata reports exported.' },
        { label: 'Unused section', status: 'not_applicable', detail: 'None in APK.' },
      ],
      exportedFileCount: 42,
      skippedFiles: skipped,
      targetLabel: 'gitlab:org/team/app@main',
      commitSha: 'abcdef1234567890',
      commitUrl: 'https://gitlab.com/org/team/app/-/commit/abcdef1234567890',
      totalChunks: 3,
    });

    assert.match(md, /### Repository Export Checklist/);
    assert.match(md, /gitlab:org\/team\/app@main/);
    assert.match(md, /\[`abcdef1`\]\(https:\/\/gitlab\.com\/org\/team\/app\/-\/commit\/abcdef1234567890\) \(3 chunks\)/);
    assert.match(md, /\*\*Files exported:\*\* 42/);
    assert.match(md, /\| Kotlin\/Java original source \| Missing \|/);
    assert.match(md, /\| DEX \/ Smali \| Present \|/);
    assert.match(md, /\| Native libraries \(\.so\) \| Summary\/Report Only \|/);
    assert.match(md, /\| Unused section \| N\/A \|/);
    assert.match(md, /\*\*Skipped \(28\):\*\*/);
    assert.match(md, /…and 3 more skipped item\(s\)\./);
  });

  it('validates missing project and missing target repository safely', async () => {
    const noProj = await executeReaTool(
      createStubContext(),
      'git_export_project_to_repo',
      { dryRun: true },
    );
    assert.equal(noProj.ok, false);
    assert.match(noProj.summary, /No project selected/i);

    const withProjCtx = createStubContext();
    withProjCtx.projects = [
      {
        id: 'proj_test_1',
        name: 'SampleApp.apk',
        appLabel: 'SampleApp',
        packageNameHint: 'com.example.sample',
        versionName: '1.0.0',
        versionCode: 1,
        importedAtEpochMs: Date.now(),
        lastOpenedAtEpochMs: Date.now(),
        validationStatus: 'VALID',
        analysisStatus: 'NOT_ANALYZED',
        fileMetadata: {
          originalFileName: 'SampleApp.apk',
          fileSizeBytes: 1024,
          sha256Hex: '0'.repeat(64),
          extension: 'apk',
          mimeType: 'application/vnd.android.package-archive',
        },
        warnings: [],
      },
    ];
    withProjCtx.selectedProjectId = 'proj_test_1';

    const noTarget = await executeReaTool(
      withProjCtx,
      'git_export_project_to_repo',
      { dryRun: false },
    );
    assert.equal(noTarget.ok, false);
    assert.match(noTarget.summary, /Missing target repository/i);
  });
});
