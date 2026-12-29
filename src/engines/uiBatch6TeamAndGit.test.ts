import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

describe('UI Batch 6: Team AI Control Room, Provider Health & Safe Git Changesets', () => {
  it('upgrades ProviderHealthPanel with elevated surface, shimmer loading, and rotating chevron while preserving safety contracts', () => {
    const src = fs.readFileSync('src/components/ai/ProviderHealthPanel.tsx', 'utf8');
    assert.match(src, /rea-surface-card/);
    assert.match(src, /rea-shimmer/);
    assert.match(src, /rea-press/);
    assert.match(src, /rea-enter/);
    assert.match(src, /rotate-180/);
    assert.doesNotMatch(src, /animate-pulse/);
    assert.doesNotMatch(src, /localStorage|sessionStorage|dangerouslySetInnerHTML|innerHTML/);
    assert.match(src, /getProviderHealth/);
    assert.match(src, /quotaDisclosure/);
    assert.match(src, /tabular-nums/);
    assert.match(src, /hasLoadedRef/);
  });

  it('upgrades SafeGitChangesetsPanel with elevated card, animated expanders, and button polish while keeping https validation', () => {
    const src = fs.readFileSync('src/components/git/SafeGitChangesetsPanel.tsx', 'utf8');
    assert.match(src, /rea-surface-card/);
    assert.match(src, /rea-shimmer/);
    assert.match(src, /rea-enter/);
    assert.match(src, /rea-press/);
    assert.match(src, /rea-btn-primary/);
    assert.match(src, /rotate-180/);
    assert.match(src, /parsed\.protocol === 'https:'/);
    assert.match(src, /canTransitionGitWorkflow/);
    assert.doesNotMatch(src, /localStorage|sessionStorage|dangerouslySetInnerHTML|innerHTML/);
  });

  it('upgrades AgentLiveInspectorDrawer with GPU sheet/drawer entrance while preserving touch scrolling contracts', () => {
    const src = fs.readFileSync('src/components/ai/AgentLiveInspectorDrawer.tsx', 'utf8');
    assert.match(src, /createPortal/);
    assert.match(src, /rea-backdrop/);
    assert.match(src, /rea-sheet-enter/);
    assert.match(src, /rea-drawer-enter/);
    assert.match(src, /rea-surface-overlay/);
    assert.match(src, /rea-pop/);
    assert.match(src, /overscroll-contain/);
    assert.match(src, /touch-pan-y/);
    assert.match(src, /shrink-0 rounded-xl border overflow-hidden/);
    assert.doesNotMatch(src, /max-h-\[340px\] overflow-y-auto|dangerouslySetInnerHTML|window\.alert|window\.open/);
  });

  it('wires word-by-word reveal and Skip control into TeamLeadReportChat follow-up answers', () => {
    const src = fs.readFileSync('src/components/ai/TeamLeadReportChat.tsx', 'utf8');
    assert.match(src, /splitRevealTokens/);
    assert.match(src, /streaming=\{isRevealing\}/);
    assert.match(src, /aria-label="Show full Lead AI reply immediately"/);
    assert.match(src, /rea-surface-card/);
    assert.match(src, /rea-stagger/);
    assert.match(src, /rea-bubble-enter/);
    assert.match(src, /runReaAgentTurn/);
    assert.match(src, /buildLeadFollowUpContext/);
    assert.match(src, /Full AI Briefing/);
  });

  it('elevates MultiAgentControlRoom layout, launch panel, live agent grid, and inspector tabs', () => {
    const src = fs.readFileSync('src/components/ai/MultiAgentControlRoom.tsx', 'utf8');
    assert.match(src, /max-w-\[1040px\]/);
    assert.match(src, /rea-enter/);
    assert.match(src, /rea-surface-card/);
    assert.match(src, /rea-hero-surface/);
    assert.match(src, /rea-stagger/);
    assert.match(src, /rea-card-hover/);
    assert.match(src, /rea-btn-primary/);
    assert.match(src, /title="Live Provider Health"/);
    assert.match(src, /TeamLeadReportChat/);
    assert.match(src, /AgentLiveInspectorDrawer/);
  });
});
