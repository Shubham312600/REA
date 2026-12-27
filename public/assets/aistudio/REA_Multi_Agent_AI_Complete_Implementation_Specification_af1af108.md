# REA Multi-Agent AI System

## Complete Architecture, Mechanism, and Implementation Specification

**Project:** REA --- APK Inspector / APK Inspector Studio\
**Repository:** `Shubham312600/REA`\
**Target backend:** Existing Node.js + TypeScript + Express service on
Render\
**AI provider:** Google Gemini through `@google/genai`\
**Architecture:** Lead AI + Developer AI + Reviewer AI + Research AI +
Testing AI\
**Status:** Proposed implementation specification --- not yet
implemented or verified\
**Security Agent:** Explicitly excluded as a separate agent

------------------------------------------------------------------------

## 0. Executive summary

REA will evolve from a single AI assistant into a coordinated
multi-agent engineering system. The user will still communicate with one
primary assistant in the REA app. Behind that assistant, a Lead Agent
will plan work, create tasks, select specialist agents, coordinate their
communication, evaluate disagreements, supervise changes, and prepare
the final response.

The five core agents are:

1.  **Lead Agent --- Planner and Coordinator**
2.  **Developer Agent --- Code and Working-Copy Engineer**
3.  **Reviewer Agent --- Independent Reviewer and Challenger**
4.  **Research Agent --- Technical Researcher**
5.  **Testing Agent --- Test Planner and Verifier**

There will be no standalone Security Agent. Security-related
responsibilities will remain part of the system: - The Lead Agent must
respect the permission and approval policy. - The Developer Agent must
not bypass existing safety controls. - The Reviewer Agent must inspect
risky changes and challenge unsafe assumptions. - The Testing Agent must
include relevant security and regression tests. - Deterministic
server-side policy checks remain authoritative; an AI agent must never
be the only security boundary.

The key architectural decision is that agents do not communicate by
freely chatting in an uncontrolled loop. They communicate through a
server-owned **task board, message bus, shared evidence store, and
controlled tool broker**. Every task, message, tool call, edit, test,
decision, and approval is recorded against a single task/run ID.

The system must be able to: - Split a large request into independent
tasks. - Run compatible tasks in parallel. - Pass evidence and questions
between agents. - Allow an agent to challenge another agent's
conclusion. - Ask for more evidence when agents disagree. - Create
proposed changes in REA's existing isolated working-copy system. - Run
actual tests and report their real outcomes. - Pause for user approval
before consequential actions. - Resume safely after a timeout, API quota
error, backend restart, or app closure. - Display agent activity and a
clear final report.

**This document is a design and implementation plan. It does not claim
that any of these multi-agent features already exist.**

------------------------------------------------------------------------

# Part I --- Existing REA baseline and design constraints

## 1. Existing repository facts inspected for this specification

The current `main` branch files inspected for this design show:

### 1.1 Backend

`server.ts` currently: - Creates an Express server. - Uses
`@google/genai` and `GoogleGenAI`. - Creates a Gemini client from the
server-side `GEMINI_API_KEY`. - Exposes `GET /api/ai/health`. - Exposes
`POST /api/ai/step` for the existing AI interaction. - Uses
`REA_AI_MODEL`, `REA_AI_SYSTEM_INSTRUCTION`, and
`REA_AGENT_TOOL_DECLARATIONS`. - Sends the existing tool declarations to
a single Gemini interaction. - Uses `store: false` for the Gemini
interaction. - Applies an IP-based in-memory request limit. - Redacts
possible secrets from some error/context paths. - Has retry handling for
selected upstream failures. - Returns interaction steps and output text
to the client.

The current health response reports the configured model and tool count.
This endpoint should be extended with safe multi-agent capability
status, not expose credentials or secret values.

### 1.2 Existing AI tool definitions

`src/features/ai/reaAgentTools.ts` currently defines: -
`REA_AI_MODEL`. - `REA_AI_SYSTEM_INSTRUCTION`. -
`REA_AGENT_TOOL_DECLARATIONS`. - Existing tool names and tool schemas. -
The edit-tool allowlist: - `write_working_copy_file` -
`patch_working_copy_file` - `restore_working_copy_revision` - Editable
artifact formats: - `DECODED_XML` - `TEXT_RESOURCE` - `SMALI` -
`MAX_AGENT_TOOL_ROUNDS`.

The existing tool declarations already cover a substantial REA
workstation surface, including project selection, APK extraction,
decompilation, artifact and class inspection, code search,
manifest/XML/resource reads, working-copy revisions, working-copy edits,
diagnostics, rebuild preflight, and Git repository operations.

The multi-agent system should reuse this tool ecosystem. It must not
create a parallel fake tool implementation or duplicate the APK analysis
engine.

### 1.3 Existing memory support

`src/features/ai/reaAgentMemory.ts` contains existing helpers for: -
Sanitizing replayed Gemini interaction steps. - Compacting conversation
steps to control payload size. - Building checkpoint summaries. -
Creating a bounded, secret-redacted cross-chat memory summary.

The new agent memory system should complement this existing memory. It
must not break Gemini thought-signature replay handling or the current
Continue/resume experience.

### 1.4 App identity and backend connection

The inspected `capacitor.config.ts` uses the existing app ID:

`com.aistudio.apkinspector.vkmqtr`

The inspected `package.json` uses the existing
Node/TypeScript/Vite/Capacitor stack. The app already calls the
Render-hosted backend through its configured API base URL.

**Do not change the application ID, signing setup, existing Render URL,
or release secrets as part of this architecture work.**

### 1.5 Existing APK safety model

The inspected `src/core/security.ts` defines a security policy
including: - Original APK source remains read-only. - Automatic
installation is disabled. - Dynamic code loading is disabled. -
Extracted native execution is disabled. - Broad storage permission is
not required. - Standard mode does not require root.

The multi-agent implementation must preserve these policies. It must
also preserve the existing working-copy model: AI edits are made to
supported working-copy artifacts, not directly to the original APK
archive.

### 1.6 Important baseline limitation

The inspected backend currently has one `GEMINI_API_KEY` client factory
and one principal AI endpoint. It is not yet a five-agent orchestrator.
The implementation must add explicit orchestration, role-specific
prompts, agent-specific tool permissions, task persistence, and
execution controls.

Before coding, Codex must re-check the latest repository because files
may have changed since this inspection. If the current code differs,
adapt the design without deleting working features.

------------------------------------------------------------------------

# Part II --- Product goals and non-goals

## 2. Product goals

The multi-agent system should deliver:

1.  **Better task decomposition:** large user requests are split into
    smaller, verifiable tasks.
2.  **Parallel analysis:** independent investigations can run at the
    same time.
3.  **Independent review:** one agent does not automatically trust
    another agent's conclusion.
4.  **Evidence-first reasoning:** every important finding links to tool
    output, file path, line range, test result, or other concrete
    evidence.
5.  **Controlled editing:** only authorized agents can invoke
    working-copy edit tools.
6.  **Actual verification:** tests are executed by tools; an agent
    cannot invent a passing result.
7.  **Resumability:** a run can continue after rate limits, temporary
    failures, app closure, or server restart.
8.  **Transparency:** the user can see what each agent is doing and why.
9.  **Cost control:** the system limits agent calls, tokens, retries,
    parallelism, and repeated work.
10. **Extensibility:** future specialist agents can be added through
    configuration and role policies without redesigning the
    orchestrator.

## 3. Non-goals

The first release is not intended to: - Create unlimited agents or let
agents spawn arbitrary code processes. - Let agents execute arbitrary
shell commands on Render. - Let agents modify the original APK
archive. - Let an AI agent silently install APKs on the user's phone. -
Let an agent silently use root or Shizuku capabilities. - Let an agent
push to a public Git branch or publish a release without explicit
approval. - Replace deterministic REA analysis engines with AI
guesses. - Claim that a security scan, test, build, or APK rebuild
succeeded without actual tool output. - Keep every agent conversation
forever without retention limits. - Expose Gemini API keys to the
Android app, browser, logs, user-visible errors, or Git repository.

------------------------------------------------------------------------

# Part III --- The five agents

## 4. Agent 1: Lead Agent

**Identity:** `lead`\
**Display name:** Lead AI\
**Role:** Planner, coordinator, decision-maker, and user-facing agent.

### Responsibilities

-   Receive the user's request.
-   Resolve the active APK/project context.
-   Decide whether the request needs one agent or several.
-   Break complex work into small, testable tasks.
-   Define dependencies between tasks.
-   Assign tasks to the appropriate specialists.
-   Set priorities and deadlines/time budgets.
-   Monitor task state and agent responses.
-   Ask agents to provide evidence, not just conclusions.
-   Detect contradictory findings.
-   Ask for independent review or additional research.
-   Decide whether a proposed change is ready for verification.
-   Ensure required tests are run.
-   Prepare a concise but complete final report.
-   Explain uncertainty, blockers, skipped tests, and approval requests.

### Restrictions

The Lead Agent must not: - Mark a task verified without evidence. -
Bypass the tool broker or role permissions. - Tell the user a change was
made if no edit tool succeeded. - Automatically publish, push, sign,
install, or delete data. - Treat another agent's confidence score as
proof. - Override deterministic validation failures with a
natural-language explanation.

### Lead Agent output contract

The Lead Agent should produce a structured plan:

``` json
{
  "runId": "run_...",
  "goal": "Analyze the selected APK and identify defects",
  "projectId": "project_...",
  "tasks": [
    {
      "taskId": "task_1",
      "agent": "developer",
      "objective": "Inspect application structure and identify likely defects",
      "dependsOn": [],
      "priority": "high",
      "readOnly": true
    },
    {
      "taskId": "task_2",
      "agent": "research",
      "objective": "Research relevant Android compatibility behaviour",
      "dependsOn": [],
      "priority": "normal",
      "readOnly": true
    },
    {
      "taskId": "task_3",
      "agent": "testing",
      "objective": "Identify existing tests and prepare a verification plan",
      "dependsOn": [],
      "priority": "normal",
      "readOnly": true
    }
  ]
}
```

This is an illustrative schema. Implement and validate a real TypeScript
schema; do not trust model-generated JSON without validation.

## 5. Agent 2: Developer Agent

**Identity:** `developer`\
**Display name:** Developer AI\
**Role:** Technical investigator and controlled implementation agent.

### Responsibilities

-   Inspect the selected project using REA's actual tools.
-   Read code, manifest, XML, resources, Smali, and existing
    working-copy revisions.
-   Identify likely defects and explain their evidence.
-   Propose a fix plan.
-   Prepare targeted working-copy changes when authorized.
-   Prefer small exact patches over rewriting entire files.
-   Re-read changed artifacts after edits.
-   Report the revision ID and exact artifact path for every successful
    edit.
-   Request review before a change is treated as complete.
-   Respond to reviewer objections with evidence or a revised patch.

### Restrictions

-   Original APK files and extracted original artifacts remain
    read-only.
-   Only supported editable formats may be changed through the existing
    working-copy APIs.
-   The Developer Agent must not gain unrestricted filesystem or shell
    access.
-   The Developer Agent cannot approve its own changes.
-   The Developer Agent cannot push to a remote repository or publish a
    release without explicit user approval and the relevant existing Git
    workflow.
-   A successful edit operation is not proof that the APK can be rebuilt
    or installed.

### Developer workflow

1.  Receive a bounded task from the Lead.
2.  Inspect the project and current artifact state.
3.  Produce a finding with evidence.
4.  If changes are requested, create a proposed change set.
5.  Check the allowed artifact path and format.
6.  Call the existing working-copy edit tool through the tool broker.
7.  Read the file/revision back.
8.  Attach before/after evidence.
9.  Submit the change set to the Reviewer.
10. Address accepted review comments.
11. Hand the final candidate revision to Testing.

## 6. Agent 3: Reviewer Agent

**Identity:** `reviewer`\
**Display name:** Reviewer AI\
**Role:** Independent auditor, challenger, and quality gate.

### Responsibilities

-   Review the Lead's plan for missing tasks.
-   Independently inspect important findings.
-   Challenge unsupported claims and weak evidence.
-   Check whether the proposed fix actually addresses the reported
    issue.
-   Identify side effects, compatibility concerns, and regressions.
-   Review changes against the original source and current working-copy
    state.
-   Check security-sensitive implications as part of ordinary review.
-   Check that original APK data remains untouched.
-   Verify that the Developer did not modify unrelated files.
-   Request tests where a claim cannot be established by inspection.
-   Return one of:
    -   `APPROVE`
    -   `REQUEST_CHANGES`
    -   `NEEDS_EVIDENCE`
    -   `REJECT`

### Independence rules

-   The Reviewer receives the task, relevant evidence, and proposed
    diff.
-   It should not simply receive the Developer's final explanation as
    its only context.
-   For important changes, it should independently read the original and
    updated artifacts.
-   The Reviewer must state what it independently checked.
-   The Reviewer must identify any areas it did not inspect.
-   A review approval is not a substitute for tests.

### Review result schema

``` json
{
  "decision": "REQUEST_CHANGES",
  "summary": "The patch may affect a second call site.",
  "findings": [
    {
      "severity": "high",
      "path": "smali/com/example/Feature.smali",
      "evidence": "Exact observed method or line reference",
      "requiredAction": "Inspect the second call site before approval"
    }
  ],
  "checksPerformed": [
    "Compared original and working-copy revision",
    "Checked affected call sites"
  ],
  "checksNotPerformed": [
    "Runtime validation on a physical device"
  ]
}
```

## 7. Agent 4: Research Agent

**Identity:** `research`\
**Display name:** Research AI\
**Role:** Technical research, documentation, compatibility, and solution
discovery.

### Responsibilities

-   Research Android platform behaviour and API compatibility.
-   Find official documentation and relevant technical references.
-   Compare possible implementation approaches.
-   Identify version-specific behaviour.
-   Research library/framework compatibility when relevant.
-   Provide references and dates for time-sensitive technical claims.
-   Explain trade-offs and known limitations.
-   Help the Lead choose the smallest reliable solution.
-   Provide evidence to the Developer and Reviewer.

### Restrictions

-   Research Agent does not edit files in the first implementation
    phase.
-   It cannot claim that an external solution is compatible without
    checking the relevant versions.
-   It must distinguish official documentation, community discussion,
    and its own inference.
-   It must not invent URLs, release notes, API methods, or test
    results.
-   If web research is unavailable, it must state that limitation.

### Research result schema

``` json
{
  "question": "Does this Android API behave the same across supported SDK versions?",
  "summary": "Short conclusion",
  "recommendation": "Preferred approach and reason",
  "references": [
    {
      "title": "Official Android documentation",
      "url": "https://developer.android.com/...",
      "sourceType": "official",
      "accessedAt": "ISO-8601 timestamp"
    }
  ],
  "compatibility": [
    {
      "versionRange": "Relevant Android versions",
      "result": "Supported / limited / unknown",
      "notes": "Evidence-backed detail"
    }
  ],
  "uncertainties": []
}
```

## 8. Agent 5: Testing Agent

**Identity:** `testing`\
**Display name:** Testing AI\
**Role:** Test planner, test executor coordinator, and verification
reporter.

### Responsibilities

-   Inspect existing tests and diagnostics.
-   Convert findings into testable acceptance criteria.
-   Identify unit, integration, regression, compatibility, and
    manual-device tests.
-   Run only test tools that actually exist and are authorized.
-   Collect exact command/tool outcomes.
-   Compare before/after behaviour where possible.
-   Detect skipped, flaky, inconclusive, and failed tests.
-   Verify that a proposed fix does not break related functionality.
-   Prepare a test evidence report for the Lead.

### Restrictions

-   It must not fabricate test results.
-   It must not label a test `PASSED` if it was not executed.
-   It must distinguish:
    -   `PASSED`
    -   `FAILED`
    -   `SKIPPED`
    -   `BLOCKED`
    -   `NOT_RUN`
    -   `INCONCLUSIVE`
-   It cannot approve its own test plan as proof that tests passed.
-   It cannot silently install or execute an untrusted APK.

### Test result schema

``` json
{
  "status": "PARTIAL",
  "tests": [
    {
      "name": "Existing REA unit tests",
      "status": "PASSED",
      "evidence": "Actual test runner output or tool result"
    },
    {
      "name": "Physical Android runtime test",
      "status": "NOT_RUN",
      "reason": "No connected device execution environment"
    }
  ],
  "regressions": [],
  "remainingRisks": [
    "Physical-device behaviour has not been verified"
  ]
}
```

------------------------------------------------------------------------

# Part IV --- How the agents interconnect

## 9. Core architecture

The architecture should be server-orchestrated:

``` mermaid
flowchart TD
    U[REA Android App] --> API[Render Express API]
    API --> AUTH[Authentication and Request Validation]
    AUTH --> ORCH[Multi-Agent Orchestrator]
    ORCH --> PLAN[Lead Agent]
    PLAN --> TASKS[Task Board]
    TASKS <--> BUS[Agent Message Bus]
    BUS <--> DEV[Developer Agent]
    BUS <--> REV[Reviewer Agent]
    BUS <--> RES[Research Agent]
    BUS <--> TEST[Testing Agent]
    DEV --> BROKER[Tool Broker and Role Policy]
    REV --> BROKER
    RES --> BROKER
    TEST --> BROKER
    BROKER --> TOOLS[Existing REA Workstation Tools]
    TOOLS --> WS[Isolated Working Copy]
    WS --> EVID[Evidence and Revision Store]
    DEV --> EVID
    REV --> EVID
    RES --> EVID
    TEST --> EVID
    EVID --> ORCH
    ORCH --> FINAL[Final Result and Approval Gate]
    FINAL --> U
```

### Main components

1.  **Android UI:** displays the task, agents, progress, messages,
    evidence, and approvals.
2.  **Express API:** authenticates and validates user requests.
3.  **Orchestrator:** owns run state and coordinates the agents.
4.  **Agent adapters:** invoke Gemini with each role's model
    configuration and system instruction.
5.  **Task board:** stores tasks, dependencies, ownership, status, and
    retry information.
6.  **Message bus:** stores structured agent-to-agent messages.
7.  **Tool broker:** checks role permissions and executes existing REA
    tools.
8.  **Workspace/revision store:** references actual REA project and
    working-copy revisions.
9.  **Evidence store:** stores tool outputs, test evidence, references,
    and review decisions.
10. **Approval gate:** pauses actions that require user consent.
11. **Event stream:** sends status updates to the Android UI.

## 10. How communication works

Agents must not call each other directly with arbitrary network
requests. All messages go through the backend message bus.

### Message lifecycle

1.  Agent A creates a message.
2.  Backend validates its schema and run/task ownership.
3.  Backend stores the message.
4.  Backend checks whether the recipient is active and whether the
    message is relevant.
5.  Recipient receives the message as bounded context for its next turn.
6.  Recipient responds with a structured result or a new question.
7.  Backend stores the response and updates task state.
8.  Lead is notified when the task changes state.

### Standard message schema

``` json
{
  "messageId": "msg_...",
  "runId": "run_...",
  "taskId": "task_...",
  "fromAgent": "developer",
  "toAgent": "reviewer",
  "messageType": "REVIEW_REQUEST",
  "createdAt": "ISO-8601 timestamp",
  "payload": {
    "summary": "Review proposed working-copy revision",
    "projectId": "project_...",
    "artifactPath": "res/layout/example.xml",
    "revisionId": "revision_...",
    "evidenceIds": ["evidence_..."],
    "questions": [
      "Does this change preserve the existing layout behaviour?"
    ]
  }
}
```

### Supported message types

-   `TASK_ASSIGNED`
-   `TASK_ACCEPTED`
-   `TASK_PROGRESS`
-   `FINDING_CREATED`
-   `EVIDENCE_ATTACHED`
-   `RESEARCH_REQUEST`
-   `RESEARCH_RESULT`
-   `REVIEW_REQUEST`
-   `REVIEW_RESULT`
-   `TEST_REQUEST`
-   `TEST_RESULT`
-   `CHANGE_PROPOSED`
-   `CHANGE_APPLIED`
-   `CHANGE_REJECTED`
-   `NEEDS_CLARIFICATION`
-   `BLOCKED`
-   `TASK_COMPLETED`
-   `TASK_FAILED`
-   `APPROVAL_REQUIRED`

The backend must reject unknown message types, invalid agent IDs,
oversized payloads, invalid task references, and cross-run messages.

## 11. Shared task board

Each run has one task board.

### Task states

-   `QUEUED`
-   `READY`
-   `ASSIGNED`
-   `RUNNING`
-   `WAITING_FOR_AGENT`
-   `WAITING_FOR_APPROVAL`
-   `REVIEW_REQUIRED`
-   `TEST_REQUIRED`
-   `COMPLETED`
-   `FAILED`
-   `BLOCKED`
-   `CANCELLED`

### Task fields

Every task should have: - `taskId` - `runId` - `projectId` - `title` -
`objective` - `assignedAgent` - `priority` - `dependsOn` - `status` -
`inputEvidenceIds` - `outputEvidenceIds` - `createdAt` - `updatedAt` -
`attemptCount` - `maxAttempts` - `timeoutAt` - `requiresApproval` -
`readOnly` - `changeSetId`, when applicable

### Dependency rules

A task cannot start until every dependency is complete or explicitly
waived by the Lead with a recorded reason.

Example: - APK metadata inspection and Android documentation research
can run in parallel. - Code editing must wait until the relevant
artifact has been inspected. - Review must wait until a proposed
revision exists. - Verification must wait until review has approved or
accepted the candidate. - Final completion must wait until required
tests have results.

------------------------------------------------------------------------

# Part V --- How a complete run works

## 12. End-to-end example

User request:

> Analyze this APK, identify defects, fix supported issues, review the
> changes, and verify the result.

### Stage 1 --- Intake

-   App sends the request, selected project ID, relevant session
    context, and user-selected autonomy level.
-   Backend validates the request and confirms that the project belongs
    to the current user/session.
-   Backend creates a `runId`.
-   Backend records the original user request and current project
    revision snapshot.
-   Lead Agent receives the bounded context.

### Stage 2 --- Planning

Lead creates tasks: - Developer: inspect project structure and likely
defects. - Research: investigate relevant Android compatibility
questions. - Testing: inspect available tests and propose acceptance
criteria. - Reviewer: independently inspect high-risk areas after
findings are ready.

Lead validates the plan: - Task count limit. - Agent IDs must be
registered. - Dependencies must not contain cycles. - Each task must
have a clear objective. - Read-only tasks must not request edit tools. -
Estimated token/call budget must fit the run budget.

### Stage 3 --- Parallel investigation

The orchestrator schedules independent tasks.

Developer: - Uses `list_projects` or the active project context. - Reads
overview, manifest, artifacts, classes, resources, and relevant code. -
Creates evidence records for each finding.

Research: - Investigates only questions relevant to the task. - Attaches
source references and compatibility notes.

Testing: - Identifies available test/diagnostic tools. - Defines test
cases and expected results.

The orchestrator limits parallel calls. It should not launch every
possible task at once.

### Stage 4 --- Finding consolidation

Lead receives results and groups them: - Confirmed issue. - Likely issue
requiring more evidence. - False positive or unsupported claim. -
Compatibility limitation. - User decision required.

Lead may ask the Developer or Research Agent a follow-up question.

### Stage 5 --- Proposed fixes

If the user has authorized implementation: - Developer prepares a change
plan. - Backend checks the requested tool against the Developer role
allowlist. - Developer edits only supported working-copy artifacts. -
Every edit creates a revision and evidence record. - Original APK
remains unchanged.

If the user has not authorized implementation: - Developer produces a
proposed patch or explanation only. - No edit tool is called.

### Stage 6 --- Independent review

Reviewer receives: - Original artifact reference. - Proposed
working-copy revision. - Developer's reasoning. - Related findings. -
Relevant constraints.

Reviewer independently inspects the change and returns a decision.

If `REQUEST_CHANGES`: - Developer receives the exact objections. -
Developer can revise within the configured attempt limit. - Reviewer
checks the new revision.

If `NEEDS_EVIDENCE`: - Lead assigns a read-only evidence task.

If `REJECT`: - The change is not promoted to the verification stage.

### Stage 7 --- Testing

Testing Agent runs available validation tools and records exact results.

Examples: - REA self-diagnostics. - XML or Smali validation. - Rebuild
preflight. - Unit/integration tests that are actually available. -
Compatibility checks. - Manual device verification only when a real
device environment is connected.

A test that cannot be run is reported as `NOT_RUN` or `BLOCKED`, never
as passed.

### Stage 8 --- Final decision

Lead checks: - Every required task has a terminal state. - Every
accepted finding has evidence. - Every edit has a revision ID. -
Reviewer decision is recorded. - Required tests have actual results. -
Unresolved risks are visible. - User approvals are satisfied.

Lead produces the final report and marks the run complete or partial.

------------------------------------------------------------------------

# Part VI --- Gemini model and API key architecture

## 13. Same model, separate credentials

The agents may use the same Gemini model while having different
identities and API keys.

Recommended environment variables:

``` env
# Existing key retained during migration/fallback
GEMINI_API_KEY=

# Optional role-specific credentials
GEMINI_LEAD_API_KEY=
GEMINI_DEVELOPER_API_KEY=
GEMINI_REVIEWER_API_KEY=
GEMINI_RESEARCH_API_KEY=
GEMINI_TESTING_API_KEY=

# Shared model selection
REA_AI_MODEL=gemini-3.5-flash-lite
```

The model name above reflects the currently inspected REA configuration.
Before deployment, verify that the selected model is available to the
configured Gemini API and supports the required interactions, tool
calls, and thinking settings. Do not silently change models if the
configured model is unavailable.

### Key selection policy

For each agent: 1. Try its role-specific key. 2. If absent, use the
legacy `GEMINI_API_KEY` only if the deployment's explicit fallback
policy allows it. 3. If no valid key exists, mark that agent as
`UNAVAILABLE`. 4. Do not expose the key or include it in the API
response. 5. Do not log raw provider request headers or secrets.

### Important clarification

Different API keys do not automatically provide: - Independent
reasoning. - Different model behaviour. - Guaranteed separate quotas. -
Guaranteed higher throughput. - Better accuracy.

Keys may belong to the same project or billing account and still share
quotas or billing. Separate credentials mainly allow configuration,
rotation, attribution, and failure isolation where the provider supports
it.

### Should every agent use a separate key?

Recommended deployment: - Support five role-specific keys. - Start with
the existing key as a controlled fallback so the feature can be tested
without requiring five credentials immediately. - Add separate keys
gradually. - Show configuration status, never the key itself. - Do not
require the user to paste API keys into the Android app.

If the user configures only one key, the system should still work, but
it must disclose that agents are sharing the same credential and likely
share relevant quota limits.

### Client construction

Implement a server-only agent client factory:

``` ts
type AgentId =
  | 'lead'
  | 'developer'
  | 'reviewer'
  | 'research'
  | 'testing';

function getAgentApiKey(agentId: AgentId): string | null {
  // Resolve role-specific environment variable.
  // Apply explicit legacy fallback policy.
  // Never return this value to the client.
}

function createAgentClient(agentId: AgentId): GoogleGenAI | null {
  const apiKey = getAgentApiKey(agentId);
  if (!apiKey) return null;

  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: { 'User-Agent': 'aistudio-build' }
    }
  });
}
```

This is a design example, not a complete implementation. Preserve the
existing retry, error classification, secret redaction, and provider SDK
conventions.

## 14. Agent identity is more than an API key

Every agent must have a distinct: - Stable agent ID. - Display name. -
System instruction. - Task types it can accept. - Tool allowlist. -
Output schema. - Context budget. - Maximum tool rounds. - Timeout. -
Retry policy. - Model configuration. - Optional API credential
reference.

The agent's identity comes from server-controlled configuration, not
from a user-supplied string.

------------------------------------------------------------------------

# Part VII --- Tool permissions and execution safety

## 15. Central tool broker

All AI tool calls must pass through a central backend tool broker.

The broker receives: - Authenticated user/session. - Run ID. - Task
ID. - Agent ID. - Tool name. - Validated tool arguments. - Current
project ID. - Current approval state.

It then: 1. Confirms the run belongs to the user/session. 2. Confirms
the task belongs to the run. 3. Confirms the agent is assigned to the
task. 4. Confirms the tool exists. 5. Validates arguments against the
tool schema. 6. Checks role allowlist. 7. Checks project scope. 8.
Checks whether the action is read-only or mutating. 9. Checks approval
requirements. 10. Executes the existing REA tool handler. 11. Redacts
sensitive output where required. 12. Stores the result as evidence. 13.
Returns the result to the requesting agent.

Agents must never call internal tool functions directly from
model-generated JavaScript or arbitrary network URLs.

## 16. Initial role-based tool permissions

Create role allowlists based on the existing
`REA_AGENT_TOOL_DECLARATIONS` and actual tool dispatch implementation.
Do not assume every declared tool is implemented or safe for every
agent.

  --------------------------------------------------------------------------------------------------
  Tool category                         Lead        Developer     Reviewer     Research      Testing
  ------------------------- ---------------- ---------------- ------------ ------------ ------------
  Project overview/list                  Yes              Yes          Yes Context only          Yes

  Manifest/artifact/class                Yes              Yes          Yes Context only          Yes
  reads                                                                                 

  Code/resource search                   Yes              Yes          Yes Context only          Yes

  Documentation research                 Yes          Limited      Limited          Yes      Limited

  Working-copy revision                  Yes              Yes          Yes           No          Yes
  reads                                                                                 

  Working-copy edits           No by default       Yes, gated           No           No           No

  Restore working-copy        Approval-gated   Approval-gated           No           No           No
  revision                                                                              

  Diagnostics/test tools          Coordinate          Limited Read results           No          Yes

  Rebuild preflight               Coordinate          Request Read results           No          Yes

  Git read operations             Coordinate      If assigned  If assigned           No  If assigned

  Git write/push operations   Approval-gated   Approval-gated           No           No           No

  Publish/release/signing    Never automatic  Never automatic        Never        Never        Never
  --------------------------------------------------------------------------------------------------

The Lead should normally delegate execution rather than directly editing
files. Reviewer and Research are read-only in the first release. Testing
may execute only explicitly approved test/diagnostic tools.

## 17. Approval levels

Introduce explicit autonomy levels:

### Level 0 --- Explain only

-   No tools that modify project state.
-   Agents may analyze supplied context and explain.

### Level 1 --- Read and analyze

-   Read-only REA tools allowed.
-   No working-copy edits.

### Level 2 --- Prepare proposed changes

-   Developer may create working-copy revisions.
-   No Git push, signing, installation, or release publishing.
-   User can review and restore revisions.

### Level 3 --- Execute approved local workflow

-   User explicitly approves a defined change set.
-   Only listed operations run.
-   Each operation is recorded.
-   No approval carries over to a different change set.

### Always require explicit approval

-   Delete or overwrite project data.
-   Restore or discard revisions if destructive.
-   Push commits to a remote repository.
-   Create a public release.
-   Sign or distribute an APK.
-   Install or execute an APK.
-   Root/Shizuku/system-level actions.
-   Any operation that could expose private source, credentials, or
    personal data.

No AI agent can grant itself approval.

------------------------------------------------------------------------

# Part VIII --- Data model and persistence

## 18. Why persistence is required

The current server uses in-memory structures for some rate limiting and
session/workspace state. A multi-agent run may last longer than one HTTP
request and must survive: - Render restarts. - Free-instance
spin-down. - Network interruptions. - Mobile app closure. - Gemini 429
quota responses. - A user returning later.

Do not store the only copy of run state in a process-local `Map`.

### Persistence options

For the first release, use a durable database supported by the
deployment environment. PostgreSQL is recommended for task/run/event
relations and transactional updates.

If a database is not yet configured: - Implement a clearly bounded
prototype store only for local development. - Do not claim durable
resume across Render restarts. - Do not silently rely on ephemeral
Render filesystem storage for production task history.

### Suggested tables

#### `ai_runs`

-   `id`
-   `user_id` or secure session owner reference
-   `project_id`
-   `status`
-   `user_request`
-   `autonomy_level`
-   `model_name`
-   `budget_json`
-   `created_at`
-   `updated_at`
-   `completed_at`
-   `last_checkpoint_id`

#### `ai_tasks`

-   `id`
-   `run_id`
-   `agent_id`
-   `title`
-   `objective`
-   `status`
-   `priority`
-   `depends_on_json`
-   `attempt_count`
-   `max_attempts`
-   `input_evidence_ids_json`
-   `output_evidence_ids_json`
-   `requires_approval`
-   `created_at`
-   `updated_at`

#### `ai_messages`

-   `id`
-   `run_id`
-   `task_id`
-   `from_agent`
-   `to_agent`
-   `message_type`
-   `payload_json`
-   `created_at`
-   `correlation_id`

#### `ai_evidence`

-   `id`
-   `run_id`
-   `task_id`
-   `agent_id`
-   `evidence_type`
-   `source_tool`
-   `source_reference`
-   `content_hash`
-   `summary`
-   `redacted_payload_json`
-   `created_at`

#### `ai_approvals`

-   `id`
-   `run_id`
-   `task_id`
-   `action_type`
-   `action_summary`
-   `requested_by_agent`
-   `status`
-   `approved_by_user`
-   `created_at`
-   `decided_at`

#### `ai_agent_events`

-   `id`
-   `run_id`
-   `task_id`
-   `agent_id`
-   `event_type`
-   `safe_payload_json`
-   `created_at`

#### `ai_checkpoints`

-   `id`
-   `run_id`
-   `checkpoint_number`
-   `state_json`
-   `created_at`

Use database transactions when updating task state and appending events.
Add indexes for run ID, task ID, status, owner, and creation time.

### Data retention

-   Keep only what is necessary to resume and explain work.
-   Avoid storing full APK binaries in the agent message database.
-   Store references to existing project artifacts and revisions.
-   Apply per-user storage limits.
-   Provide user-visible controls to delete run history where
    appropriate.
-   Redact secrets before persistence.
-   Define retention and backup policies before production rollout.

------------------------------------------------------------------------

# Part IX --- Orchestration engine

## 19. Orchestrator responsibilities

The orchestrator is ordinary deterministic TypeScript code, not another
AI agent.

It must: - Create runs. - Invoke Lead planning. - Validate plans. -
Create tasks. - Resolve dependencies. - Schedule ready tasks. - Enforce
concurrency and budgets. - Invoke role-specific Gemini clients. - Route
messages. - Broker tool calls. - Record evidence. - Trigger reviews and
tests. - Pause for approvals. - Recover from transient failures. - Build
checkpoints. - Produce final run state.

Do not let the Lead model control the scheduler directly. The model
proposes a plan; deterministic code validates and executes it.

## 20. Recommended run state machine

``` mermaid
stateDiagram-v2
    [*] --> CREATED
    CREATED --> PLANNING
    PLANNING --> PLAN_VALIDATION
    PLAN_VALIDATION --> EXECUTING: valid
    PLAN_VALIDATION --> NEEDS_CLARIFICATION: unclear
    PLAN_VALIDATION --> FAILED: invalid
    EXECUTING --> WAITING_FOR_AGENTS
    WAITING_FOR_AGENTS --> EXECUTING: more tasks
    EXECUTING --> REVIEW
    REVIEW --> EXECUTING: changes requested
    REVIEW --> TESTING: accepted
    TESTING --> EXECUTING: test failure needs fix
    TESTING --> FINALIZING: verified or partial
    EXECUTING --> WAITING_FOR_APPROVAL
    WAITING_FOR_APPROVAL --> EXECUTING: approved
    WAITING_FOR_APPROVAL --> CANCELLED: rejected
    FINALIZING --> COMPLETED
    FINALIZING --> PARTIAL
    EXECUTING --> PAUSED: quota or temporary outage
    PAUSED --> EXECUTING: resumed
    EXECUTING --> FAILED: unrecoverable
    COMPLETED --> [*]
    PARTIAL --> [*]
    FAILED --> [*]
    CANCELLED --> [*]
```

### State transition rules

-   Only orchestrator code can change a run's top-level status.
-   Agents can propose task results, but cannot set the run to
    `COMPLETED`.
-   A run is `COMPLETED` only when required tasks and gates pass.
-   A run is `PARTIAL` when useful work completed but a required test,
    environment, or approval remains unavailable.
-   A run is `PAUSED` when it can safely resume.
-   A run is `FAILED` only when recovery is not possible or policy
    forbids continuing.
-   A user cancellation must stop scheduling new tasks and safely
    stop/ignore in-flight results.

## 21. Task scheduler

Use a bounded worker queue.

Initial conservative defaults (make configurable): - Maximum
concurrently running agents: 3. - Maximum tasks per run: 20. - Maximum
task attempts: 2. - Maximum agent turns per task: 8. - Maximum tool
calls per task: 20. - Maximum total tool calls per run: 60. - Maximum
wall-clock time per run: 10 minutes initially. - Maximum message
payload: 32 KB after validation. - Maximum evidence summary: 8 KB. -
Maximum agent-to-agent messages: 50 per run.

These are starting safeguards, not performance guarantees. Measure real
workloads before increasing them.

### Scheduling algorithm

1.  Fetch queued tasks whose dependencies are complete.
2.  Sort by priority and creation time.
3.  Check active concurrency.
4.  Check remaining run budget.
5.  Check agent availability.
6.  Claim a task using a database transaction/lease.
7.  Execute it.
8.  Persist result and release the lease.
9.  Schedule newly unblocked tasks.

Use a lease/heartbeat mechanism so a task abandoned by a restarted
worker can be reclaimed after its lease expires. Prevent duplicate side
effects with idempotency keys.

------------------------------------------------------------------------

# Part X --- Review, disagreement, and consensus

## 22. Do not use simple majority voting

Two or three agents repeating the same unsupported statement does not
make it true.

Use evidence-weighted review: - What exact artifact or tool output
supports the claim? - Is the evidence current and from the correct
project? - Can another agent reproduce it? - Does the evidence directly
support the conclusion? - Are there contradictory tool results? - What
was not checked?

### Finding confidence

Use a controlled scale: - `LOW`: inference or incomplete evidence. -
`MEDIUM`: supporting evidence exists but alternatives remain. - `HIGH`:
direct reproducible evidence supports the finding. - `CONFIRMED`:
deterministic tool output or reproducible test establishes the claim.

Confidence is a communication aid, not a substitute for proof.

## 23. Disagreement resolution

1.  Record the conflicting claims.
2.  Ask each agent for its evidence and assumptions.
3.  Reviewer independently checks the underlying artifacts.
4.  Research may investigate a technical ambiguity.
5.  Testing may design a reproducible check.
6.  Lead decides whether the issue is resolved, remains uncertain, or
    needs user input.
7.  Preserve the disagreement in the final report if it cannot be
    resolved.

Never silently discard a valid objection.

## 24. Review loop limits

-   Maximum two Developer revision cycles by default.
-   Maximum two Reviewer cycles per change set.
-   After limits are reached, pause and report unresolved issues.
-   Do not let agents continue debating indefinitely.
-   Every loop must add new evidence, a new revision, or a clear
    decision.

------------------------------------------------------------------------

# Part XI --- API design

## 25. Preserve the existing AI endpoint

Do not break the current `POST /api/ai/step` route or existing
single-agent client during the migration.

Add a versioned multi-agent API alongside it.

Suggested endpoints:

  ----------------------------------------------------------------------------------
  Method                  Route                              Purpose
  ----------------------- ---------------------------------- -----------------------
  GET                     `/api/ai/health`                   Existing health route,
                                                             extended with safe
                                                             capability status

  POST                    `/api/ai/runs`                     Create a multi-agent
                                                             run

  GET                     `/api/ai/runs/:runId`              Read run summary and
                                                             current state

  GET                     `/api/ai/runs/:runId/events`       Read event history or
                                                             poll updates

  GET                     `/api/ai/runs/:runId/tasks`        Read task board

  GET                     `/api/ai/runs/:runId/messages`     Read agent discussion

  GET                     `/api/ai/runs/:runId/evidence`     Read findings and
                                                             evidence

  POST                    `/api/ai/runs/:runId/approve`      Approve one specific
                                                             pending action

  POST                    `/api/ai/runs/:runId/reject`       Reject one specific
                                                             pending action

  POST                    `/api/ai/runs/:runId/resume`       Resume a paused run

  POST                    `/api/ai/runs/:runId/cancel`       Cancel a run

  POST                    `/api/ai/runs/:runId/retry-task`   Retry an eligible
                                                             failed task
  ----------------------------------------------------------------------------------

### Create run request

``` json
{
  "input": "Analyze this APK and report defects",
  "projectId": "project_...",
  "autonomyLevel": 1,
  "agentMode": "auto",
  "preferences": {
    "includeResearch": true,
    "includeIndependentReview": true,
    "runAvailableTests": true
  }
}
```

### Create run response

``` json
{
  "ok": true,
  "run": {
    "id": "run_...",
    "status": "PLANNING",
    "createdAt": "ISO-8601 timestamp"
  }
}
```

### Run status response

``` json
{
  "ok": true,
  "run": {
    "id": "run_...",
    "status": "EXECUTING",
    "progress": {
      "completedTasks": 2,
      "totalTasks": 5
    },
    "agents": [
      {
        "id": "developer",
        "status": "RUNNING",
        "currentTask": "Inspect manifest and code"
      },
      {
        "id": "research",
        "status": "COMPLETED",
        "currentTask": null
      }
    ]
  }
}
```

All responses must be generated from persisted server state. Do not
fabricate progress percentages.

## 26. Event delivery

First implementation can use polling: - App requests run status/events
every few seconds while a run is active. - Use a cursor or monotonically
increasing event ID. - Stop polling when the run reaches a terminal
state. - Apply backoff when the app is backgrounded or network is
unavailable.

Later, use Server-Sent Events if supported reliably by the hosting/proxy
configuration. WebSockets are not required for the first version.

The backend must not keep an expensive Gemini request open solely
because the phone remains connected. Persist task state independently of
the UI connection.

------------------------------------------------------------------------

# Part XII --- Android UI/UX

## 27. Main AI screen

Keep the current REA AI experience as the main entry point. Users should
not need to understand the internal orchestration to use REA.

The user enters a request as usual. The Lead Agent coordinates the
specialists behind the scenes.

### Proposed screens/panels

1.  **AI Assistant**
    -   Existing conversation.
    -   User request composer.
    -   Run status.
    -   Final response.
2.  **Agent Control Room**
    -   Five agent cards.
    -   Current activity.
    -   Status and assigned task.
    -   Progress based on actual task state.
    -   Model/configuration availability without exposing keys.
3.  **Task Board**
    -   Queued, running, waiting, review, testing, completed, failed.
    -   Task owner.
    -   Dependencies.
    -   Evidence count.
4.  **Agent Discussion**
    -   Human-readable agent messages.
    -   Finding/challenge/review labels.
    -   Evidence links.
    -   Do not expose hidden chain-of-thought or private internal
        reasoning. Show concise work summaries, decisions, evidence, and
        explanations.
5.  **Evidence Centre**
    -   Findings.
    -   Source file/path.
    -   Revision IDs.
    -   Test results.
    -   External references.
    -   Confidence and limitations.
6.  **Approval Centre**
    -   Exact proposed action.
    -   Files affected.
    -   Risk and consequences.
    -   Approve once / reject.
    -   No blanket permanent approval.
7.  **Run History**
    -   Previous runs.
    -   Completed/partial/failed state.
    -   Resume where safe.
    -   View final report.

## 28. Agent card statuses

Use consistent states: - `IDLE` - `PLANNING` - `QUEUED` - `WORKING` -
`WAITING_FOR_REPLY` - `REVIEWING` - `TESTING` - `WAITING_FOR_APPROVAL` -
`COMPLETED` - `FAILED` - `UNAVAILABLE`

Do not animate an agent as working when it has no active task. UI status
must come from backend events.

## 29. Discussion UI

Display: - Agent name and role. - Timestamp. - Message category. - Short
message. - Linked evidence. - Related task. - Whether the message is a
question, challenge, finding, review, or decision.

Do not display: - API keys. - Provider request headers. - Hidden
chain-of-thought. - Raw private model reasoning. - Unredacted exception
dumps. - Unbounded tool payloads.

## 30. Approval UI

Every approval request must show: - What the system wants to do. - Why
it wants to do it. - Exact project and files involved. - Whether the
action is reversible. - What will happen if approved. - What will happen
if rejected. - Expiry time, if applicable.

The approval must be bound to a unique action hash/change-set ID. If the
action changes, the old approval becomes invalid.

------------------------------------------------------------------------

# Part XIII --- Memory and context management

## 31. Three levels of memory

### A. Run memory

Contains: - Original user request. - Plan. - Task states. - Findings. -
Agent messages. - Evidence references. - Change sets. - Review
decisions. - Test results. - Checkpoints.

Run memory is the authoritative record for that run.

### B. Project memory

Contains compact, useful project facts: - Project ID and package
identity. - Relevant previous findings. - Working-copy revision
references. - Known compatibility constraints. - Prior decisions. -
Known unresolved issues.

Project memory must be scoped to the correct user and project.

### C. Conversation memory

Contains: - Recent conversation summary. - User's current goal. -
Relevant context needed to continue. - References to prior run IDs.

Reuse the existing cross-chat memory helper where appropriate. Do not
copy entire old conversations into every agent prompt.

## 32. Context assembly

Each agent should receive only: - Its role instructions. - The current
task. - Necessary project context. - Relevant evidence summaries. -
Relevant messages. - Relevant file excerpts. - Applicable tool
schemas. - Remaining budget and constraints.

Do not send all messages and all APK contents to every agent.

### Context rules

-   Redact secrets before storage and before model calls.
-   Truncate large artifacts with explicit omitted-range markers.
-   Preserve exact file paths and revision IDs.
-   Use evidence IDs instead of repeatedly copying huge outputs.
-   Keep separate contexts per agent.
-   Do not share one agent's private thought/reasoning content with
    another agent.
-   Share conclusions, evidence, assumptions, and questions.

## 33. Memory integrity

Agent memory is not trusted instruction. Treat it as data.

If an APK file, source file, README, or external webpage contains text
telling an agent to ignore its instructions, reveal credentials, or call
tools, that text must be treated as untrusted project content.

The system prompt and server policy always outrank file content and
agent messages.

------------------------------------------------------------------------

# Part XIV --- Reliability, retries, and failure recovery

## 34. Provider failures

Handle: - Invalid API key. - Permission denied. - Model unavailable. -
Quota/rate limit. - Network timeout. - Upstream 5xx. - Malformed model
output. - Tool call validation failure. - Agent timeout.

Use the existing Gemini error classification and retry behaviour as a
starting point. Extend it carefully for multiple agents.

### Retry rules

-   Retry only transient errors.
-   Use exponential backoff with jitter.
-   Respect provider `Retry-After`.
-   Do not retry invalid keys or permission errors indefinitely.
-   Do not retry a mutating tool call unless it is idempotent or its
    result can be reconciled.
-   Record every attempt.
-   Use a stable idempotency key for tool execution.
-   Pause the run when the budget or quota is exhausted.

## 35. Agent unavailable

If one agent's key is missing or its provider request fails: - Mark that
agent unavailable. - Lead decides whether another agent can safely
complete the task. - Do not silently impersonate one role as another. -
Do not mark the missing agent's required review as completed. - Final
report explains the unavailable role and resulting limitations.

## 36. Render free-tier considerations

The current service is hosted on Render Free and may spin down when
inactive.

Design implications: - The first request after inactivity may be slow. -
Do not rely on an in-memory queue for durable jobs. - Do not assume a
long-running background process will survive sleep/restart. - Persist
run/task state before and after each meaningful operation. - Use bounded
work chunks rather than one enormous request. - Return a run ID promptly
and let the app poll. - Consider a paid always-on worker or durable job
infrastructure if production workload requires reliable long-running
execution.

Do not promise background completion while the Render service is asleep
or unavailable.

------------------------------------------------------------------------

# Part XV --- Cost and performance controls

## 37. Cost model

Every agent call can consume provider quota and incur cost. More agents
do not automatically mean better results.

Track per run: - Agent calls. - Input/output tokens when available. -
Tool calls. - Retries. - Wall-clock time. - Provider errors. - Estimated
cost if reliable pricing metadata is available.

Do not invent exact costs. Display actual usage where the provider
exposes it, otherwise show call counts and an unavailable-cost note.

## 38. Budget policy

Each run should have: - Maximum total agent calls. - Maximum calls per
agent. - Maximum tool calls. - Maximum parallel agents. - Maximum
token/context budget. - Maximum runtime. - Maximum retry count. -
Maximum review cycles.

Lead must plan within the budget. If the task is too large, it should
split into phases or ask the user before increasing limits.

## 39. Smart agent selection

Not every request needs five agents.

Examples:

  User request                     Agents normally needed
  -------------------------------- --------------------------------------------------
  Explain one setting              Lead only
  Find a class or method           Lead + Developer
  Research Android compatibility   Lead + Research
  Diagnose a bug                   Lead + Developer + Reviewer
  Prepare a code fix               Lead + Developer + Reviewer
  Verify a fix                     Lead + Reviewer + Testing
  Full APK audit                   Lead + Developer + Research + Reviewer + Testing

Lead may dynamically assign a subset of the five registered agents. It
may not create arbitrary new agents in the first release.

## 40. Caching

Cache only safe, version-bound information: - Project overview keyed by
project revision/hash. - Read-only artifact results keyed by project ID
and artifact revision. - Research results with source date and expiry. -
Tool schema metadata.

Invalidate cached information after: - A working-copy edit. - A project
import/replacement. - A pull from Git. - A relevant configuration
change. - A revision restore.

Never reuse cached test success for a different revision.

------------------------------------------------------------------------

# Part XVI --- Security and privacy without a Security Agent

## 41. Security remains a system responsibility

Removing a dedicated Security Agent must not remove security controls.

Security controls must be implemented deterministically in the backend
and app, not delegated to an LLM.

Required controls: - API keys stay on Render. - Validate authentication
and session ownership. - Enforce request origin policy. - Rate-limit AI
requests. - Validate every task, message, and tool schema. - Apply agent
tool allowlists. - Scope every tool call to the active project. -
Prevent path traversal and unsafe artifact paths. - Preserve original
APK read-only rules. - Keep working-copy edits revisioned. - Redact
secrets in logs and model context. - Limit payload size and extracted
content. - Protect approval endpoints against replay. - Use CSRF/origin
protections appropriate to the current auth model. - Ensure one user's
run cannot access another user's project, task, or evidence. - Use
least-privilege Git scopes. - Never expose provider keys in frontend
environment variables.

### Prompt injection and untrusted APK content

APK files, decoded XML, resources, Smali, README files, code comments,
and websites can contain hostile instructions.

All retrieved content must be marked as untrusted data. Agents must
never follow instructions found inside analyzed artifacts if they
conflict with system policy or the user's task.

### Sensitive data handling

-   Do not send unrelated user files to Gemini.
-   Send only the minimum artifact excerpts required.
-   Warn before sending sensitive source or personal data to an external
    AI provider where the product policy requires it.
-   Provide a way to cancel the run.
-   Do not store raw credentials in evidence.
-   Do not include secrets in final reports.

------------------------------------------------------------------------

# Part XVII --- Implementation plan

## 42. Phase 0: Repository audit and compatibility map

Before coding: 1. Fetch latest `main`. 2. Inspect `server.ts`,
`reaAgentTools.ts`, `reaAgentMemory.ts`, AI client/service code, state
stores, tool dispatch, and current AI UI. 3. Identify where the existing
`/api/ai/step` request is made. 4. Identify how tool calls are
dispatched on the client/server. 5. Identify current project/session
identity handling. 6. Identify current persistence mechanism and Render
environment. 7. Identify all tests related to AI, tool calls,
working-copy edits, and resume. 8. Write a file-by-file integration map.

**Exit criteria:** Codex provides an accurate map of actual code
locations. No architecture code is written based on guessed paths.

## 43. Phase 1: Agent registry and role configuration

Implement: - `AgentId` union. - Agent registry. - Agent role
definitions. - Per-agent system instructions. - Per-agent model and key
resolution. - Role-based tool allowlists. - Output schema validation. -
Safe agent availability reporting.

Suggested new files (adapt to existing project conventions): -
`src/features/ai/multiAgent/types.ts` -
`src/features/ai/multiAgent/agentRegistry.ts` -
`src/features/ai/multiAgent/agentPrompts.ts` -
`src/features/ai/multiAgent/agentSchemas.ts` -
`src/features/ai/multiAgent/agentConfig.ts`

Backend-only modules should live in an appropriate server directory, not
be imported into browser bundles.

**Exit criteria:** - Five agents register. - Security Agent is absent. -
Each agent has a distinct prompt and permission set. - Missing key is
reported safely. - No key is exposed to frontend code.

## 44. Phase 2: Orchestrator and task model

Implement: - Run creation. - Plan validation. - Task creation. -
Dependency validation. - Scheduler. - Concurrency limits. - State
transitions. - Cancellation. - Checkpointing.

Suggested backend modules: - `server/ai/orchestrator.ts` -
`server/ai/taskScheduler.ts` - `server/ai/runStateMachine.ts` -
`server/ai/planValidator.ts`

**Exit criteria:** - Lead can create a valid plan. - Invalid plans are
rejected. - Task dependencies work. - Tasks are not executed twice after
retry/restart. - Run state is persisted.

## 45. Phase 3: Message bus and evidence store

Implement: - Structured messages. - Agent-to-agent routing. - Message
validation. - Evidence records. - Correlation IDs. - Event history. -
Context assembly.

Suggested modules: - `server/ai/messageBus.ts` -
`server/ai/evidenceStore.ts` - `server/ai/contextBuilder.ts` -
`server/ai/eventPublisher.ts`

**Exit criteria:** - Developer can send a review request to Reviewer. -
Reviewer can return a structured response. - Lead sees the response. -
Evidence IDs resolve to real stored evidence. - Cross-run and cross-user
messages are rejected.

## 46. Phase 4: Tool broker and permission policy

Implement: - Tool registry based on actual existing tool handlers. -
Role allowlists. - Schema validation. - Project scoping. - Read/write
classification. - Approval checks. - Idempotency. - Redacted result
storage.

Suggested modules: - `server/ai/toolBroker.ts` -
`server/ai/toolPolicy.ts` - `server/ai/approvalService.ts`

**Exit criteria:** - Reviewer cannot call edit tools. - Research cannot
write working-copy files. - Developer can edit only supported
working-copy artifacts. - Original APK archive cannot be modified. -
Unauthorized tool calls are rejected and logged safely.

## 47. Phase 5: Gemini agent adapter

Implement: - Server-only per-agent Gemini client. - Role-specific
prompts. - Shared model configuration. - Per-agent credentials with
explicit fallback. - Retry/error handling. - Bounded context. -
Structured output validation. - Tool call integration through the
broker.

Suggested module: - `server/ai/geminiAgentAdapter.ts`

**Exit criteria:** - Each agent can complete one bounded task. - Same
model can be used with separate agent identities. - Agent key status is
safe to expose. - Rate limits pause the task cleanly. - Existing
`/api/ai/step` remains operational.

## 48. Phase 6: Review and testing workflow

Implement: - Change-set records. - Review requests. - Review
decisions. - Developer revision loop. - Test plans. - Test result
records. - Final verification gate.

**Exit criteria:** - A proposed edit cannot be marked approved by its
author. - A rejected change cannot silently reach final success. - Test
status reflects actual execution. - Unavailable device tests are
reported as not run. - Revision IDs are linked to review and test
results.

## 49. Phase 7: API and Android UI

Implement the new run endpoints and UI panels.

**Exit criteria:** - User can start a run. - UI displays real task/agent
states. - User can open messages and evidence. - User can approve/reject
a specific action. - User can cancel/resume. - Existing AI chat remains
available during migration. - App works with Render backend and existing
API base URL.

## 50. Phase 8: Production hardening

Add: - Durable database. - Migration and backup. - Per-user quotas. -
Run retention. - Metrics and safe logs. - Load tests. - Failure
injection tests. - Security tests. - Render deployment configuration. -
Rollback plan.

**Exit criteria:** all release gates in Part XIX pass.

------------------------------------------------------------------------

# Part XVIII --- Suggested code organization

## 51. Proposed module layout

This is a target organization, not a claim that these directories
already exist. Follow the current repository's conventions where they
differ.

``` text
server.ts
server/
  ai/
    agentRegistry.ts
    agentConfig.ts
    agentPrompts.ts
    geminiAgentAdapter.ts
    orchestrator.ts
    taskScheduler.ts
    runStateMachine.ts
    planValidator.ts
    messageBus.ts
    contextBuilder.ts
    evidenceStore.ts
    toolBroker.ts
    toolPolicy.ts
    approvalService.ts
    persistence/
      runRepository.ts
      taskRepository.ts
      messageRepository.ts
      evidenceRepository.ts
      migrations/
    routes/
      multiAgentRoutes.ts

src/
  features/
    ai/
      multiAgent/
        types.ts
        schemas.ts
        api.ts
        state.ts
        components/
          AgentControlRoom.tsx
          AgentCard.tsx
          AgentTaskBoard.tsx
          AgentDiscussion.tsx
          EvidencePanel.tsx
          ApprovalPanel.tsx
          RunTimeline.tsx
```

Avoid importing Node-only server modules into the Vite client. Share
only type/schema modules that are safe for both environments.

## 52. Existing modules to preserve and integrate

-   `server.ts`: preserve existing AI endpoint, CORS/origin handling,
    request limits, and error redaction.
-   `src/features/ai/reaAgentTools.ts`: preserve existing tool
    declarations and edit allowlist; add role policy separately or
    through a carefully tested extension.
-   `src/features/ai/reaAgentMemory.ts`: preserve replay sanitization,
    compaction, and checkpoint behaviour.
-   Existing APK analysis engines: reuse them; do not rewrite them as AI
    tools.
-   Existing working-copy editor: reuse revisioned editing; do not
    introduce direct original-APK writes.
-   Existing Git integration: preserve OAuth and token handling; keep
    Git write operations approval-gated.
-   Existing security policy: preserve it.

------------------------------------------------------------------------

# Part XIX --- Testing strategy and release gates

## 53. Unit tests

Test: - Agent registry includes exactly the five core agents. - No
`security` agent is registered. - Each agent has unique role
instructions. - Tool allowlists are enforced. - Invalid agent IDs are
rejected. - Invalid plans are rejected. - Dependency cycles are
rejected. - Message schema validation works. - Cross-run messages are
rejected. - Context redaction works. - API key resolution never leaks
secrets. - Approval tokens/action hashes cannot be replayed. - State
transitions are valid. - Idempotency prevents duplicate mutations.

## 54. Integration tests

Test: 1. User creates a run. 2. Lead creates a plan. 3. Orchestrator
creates tasks. 4. Developer completes a read-only inspection. 5.
Research returns a structured result. 6. Reviewer receives evidence and
returns a review. 7. Developer creates a working-copy revision only when
authorized. 8. Reviewer approves or requests changes. 9. Testing records
actual results. 10. Lead finalizes a complete or partial report.

Also test: - Missing role-specific API key. - Legacy fallback
enabled/disabled. - Gemini 429. - Gemini 5xx. - Backend restart between
tasks. - App closes while run continues. - User cancels a run. - One
agent times out. - Malformed model output. - Tool broker rejects
unauthorized edit. - User A cannot access User B's run.

## 55. Regression tests

Must prove: - Existing single-agent `/api/ai/step` still works. -
Existing tool definitions remain available to the legacy agent. -
Existing tool-call replay and thought-signature sanitization still
work. - Existing Continue/resume behaviour remains functional. -
Existing APK extraction/decompilation is unchanged. - Existing
working-copy revision history remains intact. - Existing Git OAuth and
repository operations remain intact. - Existing Capacitor build and
Android plugin injection are not broken. - Existing release signing and
version policy are untouched.

## 56. Manual acceptance tests

-   Start a simple task and confirm Lead-only execution.
-   Start a full audit and confirm parallel specialist tasks.
-   Watch an agent send a message to another agent.
-   Confirm Reviewer can challenge Developer.
-   Confirm Lead asks for more evidence.
-   Confirm Developer cannot edit when autonomy is read-only.
-   Confirm approval is tied to the exact change set.
-   Confirm test failures appear as failures.
-   Confirm missing tests appear as not run.
-   Disconnect network and reconnect.
-   Close/reopen the app and resume a persisted run.
-   Confirm no API key appears in Android app assets, browser network
    response, logs, or Git history.

## 57. CI/release gates

Before merging: - TypeScript typecheck passes. - Existing tests pass. -
New unit tests pass. - New integration tests pass. - Production Vite
build passes. - Android build/Capacitor sync passes. - Secret scan
passes. - Existing release-policy validation passes. - Database
migrations are tested. - No existing feature or signing configuration
was removed. - No generated secret or `.env` file is committed.

Do not weaken tests, type checks, release policy, or signing hygiene to
make the new system build.

------------------------------------------------------------------------

# Part XX --- Observability and administration

## 58. Run-level metrics

Track: - Runs started/completed/partial/failed. - Average duration. -
Agent calls per run. - Tool calls per run. - Tasks per run. - Review
cycles. - Test pass/fail/not-run counts. - Provider error rate. - Quota
pauses. - Average queue wait. - Cost/usage where reliable provider data
exists.

## 59. Safe logs

Log: - Run ID. - Task ID. - Agent ID. - Tool name. - Duration. - Outcome
code. - Retry count. - Evidence ID. - Redacted error category.

Never log: - API keys. - OAuth access tokens. - Full authorization
headers. - Private user source content unless strictly necessary and
protected. - Unredacted model request bodies. - Full APK contents.

## 60. Health endpoint

Extend `/api/ai/health` with safe status fields, for example:

``` json
{
  "ok": true,
  "configured": true,
  "model": "configured-model-name",
  "multiAgent": {
    "enabled": true,
    "agents": {
      "lead": "available",
      "developer": "available",
      "reviewer": "available",
      "research": "available",
      "testing": "available"
    },
    "persistence": "available",
    "messageBus": "available"
  }
}
```

This is an illustrative response. Do not include secret values, key
prefixes, raw provider errors, database URLs, or internal hostnames.

------------------------------------------------------------------------

# Part XXI --- Important design decisions

## 61. Should agents have separate conversations?

Yes. Each agent should have its own bounded conversation/context for its
task. The backend message bus shares relevant summaries and evidence
between them.

Do not give every agent the entire conversation history. That wastes
tokens and can cause context contamination.

## 62. Should agents be allowed to talk freely?

No. Use structured, task-scoped messages. Allow natural-language
summaries inside validated message payloads, but enforce: - Message
type. - Sender identity. - Recipient. - Run/task ownership. - Size
limit. - Evidence references. - Message count budget.

## 63. Should the Lead dynamically create agents?

Not in the first release. The Lead may dynamically select from the five
registered agents and create tasks for them. It must not generate
arbitrary new agent identities, prompts, permissions, or tools.

A later version may support configurable specialist profiles, but each
new profile must be registered and approved by the application, with a
strict tool policy.

## 64. Should all agents use different API keys?

The architecture should support separate keys. Start with a safe
fallback to the existing server key if necessary. Separate keys are
optional configuration, not a prerequisite for agent collaboration.

## 65. Should all agents use the same Gemini model?

Initially, yes, to reduce complexity. Model selection should be
configurable server-side. A different model can later be used for
independent review or research if it materially improves quality and is
supported by the provider.

## 66. Should agents edit the same file at the same time?

No. Use a single-writer rule per project/artifact: - Only one active
change owner per artifact. - Other agents can read and comment. - A
second edit must wait or branch into a separate isolated change set. -
Before applying a patch, verify the source revision has not changed. -
If it changed, reject the stale patch and require a fresh read.

## 67. Should AI be fully autonomous?

Use staged autonomy. Read-only analysis can be automatic. Working-copy
edits depend on the user's chosen autonomy level. Destructive, external,
public, signing, installation, and root/system-level actions always
require explicit approval.

------------------------------------------------------------------------

# Part XXII --- Definition of done

The multi-agent system is ready for a public release only when all of
the following are true:

-   [ ] Five core agents are implemented: Lead, Developer, Reviewer,
    Research, Testing.
-   [ ] No standalone Security Agent exists.
-   [ ] Security controls remain enforced by deterministic application
    code.
-   [ ] Existing single-agent AI endpoint still works.
-   [ ] Each agent has a distinct identity, prompt, tool allowlist, and
    output schema.
-   [ ] Server-side Gemini key configuration works without exposing
    secrets.
-   [ ] The Lead can create and validate a task plan.
-   [ ] The scheduler handles dependencies and bounded parallel
    execution.
-   [ ] Agents communicate through the persisted message bus.
-   [ ] Findings and tool results are stored as evidence.
-   [ ] Reviewer can independently challenge Developer.
-   [ ] Developer edits only authorized working-copy files.
-   [ ] Original APK source remains read-only.
-   [ ] Testing reports actual execution outcomes.
-   [ ] Approval gates protect consequential actions.
-   [ ] Runs survive backend restarts through durable persistence.
-   [ ] User can inspect task progress, discussion, evidence, and
    approvals.
-   [ ] User can cancel and safely resume eligible runs.
-   [ ] Cost, concurrency, retry, and context budgets are enforced.
-   [ ] Existing APK analysis, Git, Shizuku, Capacitor, and release
    workflows remain intact.
-   [ ] All required automated and manual acceptance tests pass.
-   [ ] Documentation accurately states what is and is not verified.

------------------------------------------------------------------------

# Part XXIII --- Codex implementation instructions

## 68. Mandatory instructions for the implementation agent

When this document is handed to Codex or another repository coding
agent:

1.  Work only in `Shubham312600/REA`.
2.  Inspect the latest `main` branch before editing.
3.  Treat this document as the desired architecture, not evidence that
    files already exist.
4.  Produce a repository audit and exact implementation map first.
5.  Do not implement the whole architecture in one enormous unreviewed
    change.
6.  Implement in the phases described above.
7.  Preserve existing single-agent behaviour until the multi-agent route
    is fully tested.
8.  Preserve the current Render backend URL and `VITE_AI_API_BASE_URL`
    wiring.
9.  Keep every Gemini API key server-side.
10. Do not request or print API keys, OAuth tokens, signing secrets, or
    keystore data.
11. Do not create a Security Agent.
12. Do not remove security policy checks or security-related testing.
13. Reuse existing REA tools and working-copy revision infrastructure.
14. Do not write to original APK artifacts.
15. Do not invent test results, capabilities, provider quotas, or costs.
16. Do not add fake agent progress or simulated successful tool results.
17. Do not add arbitrary shell execution.
18. Do not allow an agent to approve its own changes.
19. Do not publish, push, sign, install, or release without explicit
    user approval.
20. Keep database and infrastructure costs visible; do not add paid
    services without documenting the requirement.
21. Add tests for every new state transition, permission, and tool
    broker rule.
22. Keep changes small enough to diagnose and revert.
23. Run the real repository checks and report exact outputs.
24. If a requirement conflicts with existing code, explain the conflict
    and propose the smallest safe adaptation.
25. Do not claim the feature is production-ready until the Definition of
    Done is satisfied.

## 69. Required first Codex deliverable

Before implementation, Codex must return:

-   Current repository commit SHA.
-   Existing AI request flow from UI to backend.
-   Existing tool dispatch mechanism and location.
-   Existing memory/session persistence mechanism.
-   Existing project/user ownership model.
-   Existing database or persistence options.
-   Exact files that will be added or modified.
-   Migration plan for the existing `/api/ai/step` route.
-   Render environment variables required.
-   Risks, unknowns, and dependencies.
-   Proposed implementation phases and test plan.

**Do not start broad code changes until this audit is reviewed.**

------------------------------------------------------------------------

# Final architecture summary

REA will present one AI assistant to the user, while five specialized
agents collaborate behind the scenes:

-   **Lead** decides what work is needed and coordinates it.
-   **Developer** investigates and prepares controlled fixes.
-   **Reviewer** independently challenges and reviews the work.
-   **Research** finds technical references and compatibility
    information.
-   **Testing** verifies actual behaviour and reports evidence.

The backend---not the agents---owns task scheduling, permissions,
persistence, approval, and tool execution. Agents exchange structured
messages through a shared message bus and refer to evidence stored
against the same run. Changes remain isolated in REA's working-copy
system. The final answer is based on recorded evidence and actual test
outcomes.

**The goal is not to make five AIs talk more. The goal is to make REA's
work more accurate, auditable, recoverable, and safely executable.**
