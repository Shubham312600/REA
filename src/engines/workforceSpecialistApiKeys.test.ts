import assert from 'node:assert/strict';
import fs from 'node:fs';
import { describe, it } from 'node:test';
import { SPECIALIST_ROLE_IDS } from '../features/ai/multiAgent/workforceContracts.ts';
import {
  SPECIALIST_ROLE_REGISTRY,
  validateSpecialistRegistryInvariants,
} from '../features/ai/multiAgent/specialistRegistry.ts';
import {
  InMemoryMultiAgentStore,
  MultiAgentOrchestrator,
  buildMultiAgentHealthPayload,
  getMultiAgentCredentialSummary,
  getSpecialistCredentialStatus,
  invokeAgentTurn,
} from '../../server/multiAgent/index.ts';

const EXPECTED_SPECIALIST_ENV_VARS = [
  'GEMINI_FRONTEND_API_KEY',
  'GEMINI_BACKEND_API_KEY',
  'GEMINI_ANDROID_API_KEY',
  'GEMINI_DATABASE_API_KEY',
  'GEMINI_INTEGRATION_API_KEY',
  'GEMINI_REPOSITORY_EXPLORER_API_KEY',
  'GEMINI_ARCHITECTURE_RESEARCH_API_KEY',
  'GEMINI_DOCUMENTATION_RESEARCH_API_KEY',
  'GEMINI_CODE_ARCHITECTURE_REVIEW_API_KEY',
  'GEMINI_SECURITY_REGRESSION_REVIEW_API_KEY',
  'GEMINI_UNIT_INTEGRATION_TESTING_API_KEY',
  'GEMINI_UI_ANDROID_BUILD_TESTING_API_KEY',
] as const;

describe('Workforce 12 Specialist Helper API Keys', () => {
  it('defines unique GEMINI_<ROLE>_API_KEY env vars for all 12 specialist roles', () => {
    const check = validateSpecialistRegistryInvariants();
    assert.equal(check.ok, true, check.errors.join('; '));

    const configured = SPECIALIST_ROLE_IDS.map((id) => SPECIALIST_ROLE_REGISTRY[id].apiKeyEnvVar);
    assert.equal(configured.length, 12);
    assert.equal(new Set(configured).size, 12);
    assert.deepEqual([...configured].sort(), [...EXPECTED_SPECIALIST_ENV_VARS].sort());
  });

  it('resolves specialist -> parent core agent -> GEMINI_API_KEY -> missing cleanly without leaking secrets', () => {
    const secretSpec = 'AIzaSyFakeSpecialistSecret1234567890';
    const secretParent = 'AIzaSyFakeParentSecret1234567890';
    const secretShared = 'AIzaSyFakeSharedSecret1234567890';

    // 1. Dedicated specialist key wins
    const dedicated = getSpecialistCredentialStatus('frontend', {
      GEMINI_FRONTEND_API_KEY: secretSpec,
      GEMINI_DEVELOPER_API_KEY: secretParent,
      GEMINI_API_KEY: secretShared,
    });
    assert.equal(dedicated.available, true);
    assert.equal(dedicated.source, 'role_key');
    assert.equal(dedicated.envVarChecked, 'GEMINI_FRONTEND_API_KEY');
    assert.equal(dedicated.sharedQuotaDisclosure, null);
    assert.equal(JSON.stringify(dedicated).includes(secretSpec), false);

    // 2. Falls back to parent core agent key
    const parentFallback = getSpecialistCredentialStatus('backend', {
      GEMINI_DEVELOPER_API_KEY: secretParent,
      GEMINI_API_KEY: secretShared,
    });
    assert.equal(parentFallback.available, true);
    assert.equal(parentFallback.source, 'parent_role_key');
    assert.equal(parentFallback.fallbackEnvVarChecked, 'GEMINI_DEVELOPER_API_KEY');
    assert.match(parentFallback.sharedQuotaDisclosure ?? '', /GEMINI_DEVELOPER_API_KEY/);

    // 3. Falls back to shared GEMINI_API_KEY when allowed
    const sharedFallback = getSpecialistCredentialStatus('android', {
      GEMINI_API_KEY: secretShared,
    });
    assert.equal(sharedFallback.available, true);
    assert.equal(sharedFallback.source, 'shared_fallback');

    // 4. Reports missing when allowLegacyFallback is false and neither key is set
    const missingStrict = getSpecialistCredentialStatus(
      'android',
      { GEMINI_API_KEY: secretShared },
      false,
    );
    assert.equal(missingStrict.available, false);
    assert.equal(missingStrict.source, 'missing');
  });

  it('exposes secret-free status for all 12 helpers in credential summary and /api/ai/health payload', () => {
    const fakeKey = 'AIzaSyTopSecretHelperKey9999999999';
    const env: NodeJS.ProcessEnv = {
      GEMINI_FRONTEND_API_KEY: fakeKey,
      GEMINI_DEVELOPER_API_KEY: 'AIzaSyFakeDevKey1111111111',
    };
    const summary = getMultiAgentCredentialSummary(env);
    assert.equal(Object.keys(summary.specialists).length, 12);
    assert.equal(summary.allDedicatedSpecialistKeys, false);
    assert.equal(summary.specialistUsingFallback, true);
    assert.equal(summary.specialists.frontend.source, 'role_key');
    assert.equal(summary.specialists.backend.source, 'parent_role_key');

    const health = buildMultiAgentHealthPayload(
      new MultiAgentOrchestrator({ store: new InMemoryMultiAgentStore() }),
      env,
    );
    assert.equal(health.agentCount, 5);
    assert.equal(health.specialistCount, 12);
    assert.equal(health.specialists.length, 12);
    assert.equal(JSON.stringify(health).includes(fakeKey), false);

    // Confirm all 12 dedicated keys flip allDedicatedSpecialistKeys to true
    const fullEnv: NodeJS.ProcessEnv = {};
    for (const key of EXPECTED_SPECIALIST_ENV_VARS) {
      fullEnv[key] = 'AIzaSyFakeUnitTestKey0000000000';
    }
    const fullSummary = getMultiAgentCredentialSummary(fullEnv);
    assert.equal(fullSummary.allDedicatedSpecialistKeys, true);
    assert.equal(fullSummary.specialistUsingFallback, false);
  });

  it('rejects mismatched specialist/parent agent pairing and keeps specialist tool filtering strict', async () => {
    const mismatch = await invokeAgentTurn({
      agentId: 'research',
      specialistRoleId: 'frontend',
      inputText: 'test',
      env: {},
    });
    assert.equal(mismatch.ok, false);
    if (!mismatch.ok) {
      assert.equal(mismatch.error.status, 400);
    }

    const okTurn = await invokeAgentTurn({
      agentId: 'reviewer',
      specialistRoleId: 'security_regression_review',
      inputText: 'Review security posture',
      env: { GEMINI_SECURITY_REGRESSION_REVIEW_API_KEY: 'AIzaSyFakeSecKey0000000000' },
      clientFactory: () => ({
        interactions: {
          create: async () => ({ output_text: 'Review complete', steps: [] }) as never,
        },
      }),
    });
    assert.equal(okTurn.ok, true);
    if (okTurn.ok) {
      assert.equal(okTurn.credentialSource, 'role_key');
      // Read-only reviewer helper must never receive write tools
      assert.equal(okTurn.allowedToolsSent.includes('write_working_copy_file'), false);
      assert.equal(okTurn.allowedToolsSent.includes('git_write_cloned_file'), false);
    }
  });

  it('declares all 12 specialist key placeholders empty in .env.example and sync: false in render.yaml', () => {
    const envExample = fs.readFileSync('.env.example', 'utf8');
    const renderYaml = fs.readFileSync('render.yaml', 'utf8');
    const deployDoc = fs.readFileSync('docs/RENDER_BACKEND_DEPLOY.md', 'utf8');
    for (const key of EXPECTED_SPECIALIST_ENV_VARS) {
      assert.match(envExample, new RegExp(`^${key}=\\s*$`, 'm'), `${key} missing in .env.example`);
      assert.match(renderYaml, new RegExp(`key:\\s*${key}\\s*\\n\\s*sync:\\s*false`), `${key} missing in render.yaml`);
      assert.ok(deployDoc.includes(key), `${key} missing in docs/RENDER_BACKEND_DEPLOY.md`);
    }
  });
});
