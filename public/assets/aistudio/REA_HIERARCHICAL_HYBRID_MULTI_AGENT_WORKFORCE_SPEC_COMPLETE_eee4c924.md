# REA Adaptive Hierarchical Multi-Agent Workforce

## Complete Architecture, Allocation and Implementation Specification

**Project:** REA --- Android APK inspection, reverse-engineering and
engineering workstation\
**Architecture decision:** Hybrid hierarchical workforce\
**Status:** Proposed specification; repository-specific audit required
before implementation.

------------------------------------------------------------------------

## 1. Executive summary

REA should evolve from a five-agent collaboration model into a
hierarchical, adaptive AI workforce.

Keep the existing five permanent core AIs:

1.  Lead
2.  Developer
3.  Reviewer
4.  Research
5.  Testing

Add twelve specialist role profiles and four multifunctional floating
worker capacities. A central scheduler dynamically assigns workers to
departments and tasks according to skill, complexity, urgency,
dependencies, provider availability and budgets.

The recommended initial configuration is:

  ---------------------------------------------------------------------
  Item                                       Count Meaning
  -------------------- --------------------------- --------------------
  Existing core AIs                              5 Permanent management
                                                   layer

  Specialist role                               12 Reusable department
  profiles                                         capabilities

  Multifunctional                                4 Cross-department
  floating capacities                              workers

  Initial reusable                               6 Initial operational
  worker pool                                      capacity

  Normal concurrent                          6--12 Adaptive target, not
  worker target                                    mandatory

  Maximum concurrent                            20 Configurable safety
  workers                                          ceiling
  ---------------------------------------------------------------------

These numbers do not mean 16 additional model subscriptions or 16
always-running model sessions. Role profiles describe capabilities.
Actual worker sessions should be instantiated only when work is
scheduled, then reused or retired according to lifecycle policy.

**Core principle:** Put the right available capabilities on the right
task at the right time, with safe execution and verifiable results.

------------------------------------------------------------------------

## 2. Goals and non-goals

### Goals

-   Preserve the five existing core agent identities and
    responsibilities.
-   Add twelve specialist profiles across Developer, Research, Reviewer
    and Testing.
-   Add four floating workers that can move between departments.
-   Dynamically allocate capacity across simultaneous tasks.
-   Support temporary Task Swarms for complex work.
-   Analyze large repositories efficiently using deterministic indexing
    and targeted retrieval.
-   Enable permission-scoped any-to-any communication across all
    authorized agents.
-   Detect duplicate/overlapping tasks and keep workers aware of shared
    assignments and project changes.
-   Prevent unsafe concurrent editing through isolated workspaces,
    exclusive leases, fencing tokens, transactional patch integration
    and rollback.
-   Make tasks, messages, changes, reviews, tests and approvals
    traceable.
-   Recover from worker crashes, provider failures, server restarts and
    cancellation.
-   Control provider quotas, token usage, cost, latency and concurrency.
-   Extend existing REA workflows instead of creating a parallel
    orchestration system.

### Non-goals

-   Replacing or renaming the five core agents.
-   Running every specialist continuously.
-   Sending all repository files to every AI.
-   Allowing agents to bypass authorization or approval policy.
-   Treating AI claims as proof of build or test success.
-   Automatically pushing code without required approval.
-   Reintroducing the retired remote emulator architecture.
-   Replacing deterministic scanning, parsing, searching, building or
    testing with LLM calls.

------------------------------------------------------------------------

## 3. Architecture overview

The system has five cooperating layers.

### Layer 1 --- Permanent management

  ---------------------------------------------------------------------
  Core agent                         Responsibility
  ---------------------------------- ----------------------------------
  Lead                               Task decomposition, priority,
                                     coordination, conflict resolution
                                     and final acceptance
                                     recommendation

  Developer                          Implementation planning,
                                     specialist assignment and
                                     integration coordination

  Reviewer                           Independent review policy,
                                     findings and rework decisions

  Research                           Repository discovery, evidence
                                     gathering and context quality

  Testing                            Test planning, validation and
                                     evidence reporting
  ---------------------------------------------------------------------

Preserve existing stable IDs: `lead`, `developer`, `reviewer`,
`research`, `testing`. Extend schemas compatibly. Do not break existing
TeamRun records, messages, provider-health mappings or UI assumptions.

### Layer 2 --- Specialist roles

A specialist role is a versioned capability profile, not necessarily a
permanently active model session. It defines:

-   Role ID and department.
-   Skills and supported technologies.
-   Required tools and permissions.
-   Accepted task types.
-   Context requirements.
-   Output contract.
-   Provider/model capability requirements.
-   Resource budget defaults.
-   Review requirements.
-   Versioned role instructions.

### Layer 3 --- Multifunctional floating workforce

Four floating capacities have broad capabilities and no permanent
department.

  -----------------------------------------------------------------------
  Floating worker         Capability areas        Typical assignment
  ----------------------- ----------------------- -----------------------
  Flex 1                  Research, repository    Expand discovery or
                          exploration,            impact analysis
                          architecture            

  Flex 2                  Frontend, backend,      Help with
                          integration             implementation
                                                  bottlenecks

  Flex 3                  Android, database,      Help with native or
                          debugging               persistence work

  Flex 4                  Review, testing,        Add validation or
                          failure analysis        diagnose failures
  -----------------------------------------------------------------------

These are capability profiles, not guarantees. Before assignment, the
scheduler must verify actual model, tool, permission and provider
capability.

### Layer 4 --- Deterministic execution

Use deterministic tools for file discovery, hashing, language detection,
parsing, symbol indexing, dependency analysis, Git worktrees, diffs,
formatting, linting, builds, tests, patch validation and secret
scanning.

Use models for planning, reasoning, explanation, bounded implementation
and review. Do not use LLMs as substitutes for deterministic operations.

### Layer 5 --- Shared intelligence and durable infrastructure

Provide repository indexing, project graph, task graph, context builder,
project memory, structured messaging, scheduler, isolated workspace
management, file ownership, review/test gates, provider usage, durable
jobs, retries, heartbeats, approvals, audit logs and tool receipts.

Reuse existing REA services wherever equivalent functionality already
exists. Avoid duplicate queues, approval stores, history stores and
provider registries.

------------------------------------------------------------------------

## 4. Specialist department design

### 4.1 Developer --- five specialist roles

  -----------------------------------------------------------------------
  Role ID          Specialist       Responsibilities   Deliverables
  ---------------- ---------------- ------------------ ------------------
  `frontend`       Frontend AI      React, TypeScript, UI patches and
                                    UI state,          component tests
                                    components,        
                                    accessibility and  
                                    responsive         
                                    behavior           

  `backend`        Backend AI       Express routes,    API/service
                                    services,          patches and
                                    validation and     contract tests
                                    server logic       

  `android`        Android AI       Kotlin, Capacitor, Native patches and
                                    native plugins,    device test plan
                                    permissions and    
                                    lifecycle          

  `database`       Database AI      PostgreSQL,        Migration patches
                                    migrations,        and schema tests
                                    schemas, indexes   
                                    and persistence    

  `integration`    Integration AI   Cross-module       Integration
                                    integration,       patches and impact
                                    compatibility,     report
                                    refactoring and    
                                    merge coordination 
  -----------------------------------------------------------------------

Developer AI manages this department. Integration AI coordinates
component compatibility. Developer AI must not be the sole reviewer of
its own work.

### 4.2 Research --- three specialist roles

  -------------------------------------------------------------------------------
  Role ID                    Specialist      Responsibilities   Deliverables
  -------------------------- --------------- ------------------ -----------------
  `repository_explorer`      Repository      Find relevant      Evidence-backed
                             Explorer AI     files, symbols,    file map
                                             usages, tests,     
                                             history and module 
                                             boundaries         

  `architecture_research`    Architecture    Dependency graph,  Architecture map
                             Research AI     call graph, impact and impact report
                                             analysis and       
                                             architecture       
                                             tracing            

  `documentation_research`   Documentation   Project            Source-linked
                             Research AI     documentation,     research brief
                                             technical          
                                             documentation,     
                                             APIs and library   
                                             research           
  -------------------------------------------------------------------------------

Research workers must distinguish repository evidence, external
documentation, assumptions and unresolved questions. They must not
invent files, endpoints or test results.

### 4.3 Reviewer --- two specialist roles

  --------------------------------------------------------------------------------------
  Role ID                        Specialist     Responsibilities   Deliverables
  ------------------------------ -------------- ------------------ ---------------------
  `code_architecture_review`     Code and       Correctness,       Severity-ranked
                                 Architecture   maintainability,   findings and review
                                 Reviewer       design, contracts  decision
                                                and architecture   

  `security_regression_review`   Security and   Security           Security/regression
                                 Regression     implications,      findings
                                 Reviewer       dependency risk,   
                                                data exposure and  
                                                regressions        
  --------------------------------------------------------------------------------------

The security reviewer is a role under the existing Reviewer AI, not a
new permanent sixth core AI. Existing deterministic security checks and
server-side policy remain authoritative.

Reviewers inspect actual diffs and evidence, not just implementation
summaries. They should be sufficiently independent from the
implementation context.

### 4.4 Testing --- two specialist roles

  -----------------------------------------------------------------------------
  Role ID                      Specialist    Responsibilities   Deliverables
  ---------------------------- ------------- ------------------ ---------------
  `unit_integration_testing`   Unit and      Unit, API,         Test plan,
                               Integration   contract, service  command results
                               Testing AI    and integration    and failure
                                             tests              analysis

  `ui_android_build_testing`   UI, Android   UI behavior,       Build logs,
                               and Build     Android            UI/device
                               Testing AI    compilation,       evidence and
                                             device             compatibility
                                             compatibility and  results
                                             build verification 
  -----------------------------------------------------------------------------

Testing workers must report exact commands, environment, exit status,
logs and limitations. A test not executed must be marked not run.
Browser checks do not prove native Android compilation or
physical-device behavior.

------------------------------------------------------------------------

## 5. Workforce sizing and concurrency

### 5.1 Initial configuration

  Setting                          Initial value Notes
  ------------------------------ --------------- ------------------------
  Permanent core agents                        5 Existing agents
  Specialist role profiles                    12 Available capabilities
  Floating worker capacity                     4 Cross-department
  Initial reusable worker pool                 6 Configurable
  Normal concurrent target                 6--12 Adaptive
  Maximum concurrent workers                  20 Configurable ceiling
  Maximum per department                       8 Configurable guardrail
  Task timeout                      Configurable By task type
  Retry limit                       Configurable Bounded

Twenty is a safety ceiling, not a target. Provider quotas, cost, compute
and dependencies may require lower concurrency.

### 5.2 Distinguish logical roles from model sessions

The implementation must distinguish:

1.  Core agent --- stable logical manager.
2.  Role profile --- reusable capability definition.
3.  Worker capacity --- scheduler-controlled slot.
4.  Worker assignment --- role and task assigned to a capacity.
5.  Model session --- actual provider session, if supported.
6.  Task execution --- durable work unit with state and evidence.

Do not display a role profile as an active AI session when no assignment
or model execution exists.

### 5.3 Allocation heuristics

  Task size              Suggested workers
  ------------ ---------------------------
  Small                               1--2
  Medium                              3--5
  Large                              6--10
  Very large     10--20, only if justified

These are starting heuristics, not guarantees. Prefer the smallest
workforce likely to complete the task safely. Parallelism only helps
when work packages are meaningfully independent.

------------------------------------------------------------------------

## 6. Multifunctional allocation system

### 6.1 Core requirement

Floating workers must be movable between departments and tasks.
Department membership is not permanent; current assignment is determined
by the scheduler.

Example:

-   Task A is a major reconstruction and has twelve workers.
-   Task B is a release-blocking Android build investigation and needs
    three.
-   Task B becomes more urgent.
-   Scheduler checks floating workers and safely preemptible work in
    Task A.
-   Suitable workers are moved after checkpointing.
-   No critical operation, patch or task state is abandoned.

### 6.2 Scheduling inputs

Consider:

-   Priority and urgency.
-   Complexity and estimated effort.
-   Independent work-package count.
-   Dependencies and critical path.
-   Required skills and tools.
-   Worker availability and current assignment.
-   Provider availability and rate limits.
-   Token, cost and time budgets.
-   User priority and pause/cancel requests.
-   Whether the worker can safely checkpoint.
-   Queue depth and current failure rates.

### 6.3 Allocation algorithm

1.  Validate request and authorization.
2.  Decompose work into packages.
3.  Identify required skills and tools.
4.  Build or refresh dependency information.
5.  Calculate priority and urgency.
6.  Estimate useful parallelism.
7.  Identify available specialist and floating capacity.
8.  Filter workers by capability, permission, provider health and
    budget.
9.  Prefer workers that minimize unnecessary context switching.
10. If needed, identify safely preemptible lower-priority assignments.
11. Request a checkpoint.
12. Verify workspace, patch and task state are durable.
13. Release or renew file leases safely.
14. Reset private task context.
15. Assign the worker to the new task.
16. Record reassignment and reason.
17. Monitor progress and adjust allocation.

Never preempt a worker in the middle of a non-idempotent operation,
migration, patch application, deployment or other critical section. It
must reach a safe checkpoint or finish first.

### 6.4 Reassignment safety

Before reassignment:

-   Persist task state, logs and evidence.
-   Save unsubmitted patches in the isolated workspace.
-   Record unfinished work and next steps.
-   Release or renew file leases safely.
-   Remove task-specific credentials and temporary secrets.
-   Destroy or reset private task context.
-   Build a fresh context package for the new assignment.
-   Verify permissions for the new task.

Do not carry private conversation context, source excerpts or
credentials from Task A into Task B unless an explicitly authorized
project-level artifact is needed.

### 6.5 Fairness

Prevent a large task from consuming every floating worker indefinitely.
Implement priority classes, waiting-task aging, per-project and
per-department limits, reserved capacity where configured, maximum
continuous allocation periods and fairness across users/projects.

------------------------------------------------------------------------

## 7. Temporary Task Swarms

A Task Swarm is a temporary team assembled for one complex task. It can
include specialists and floating workers from multiple departments. It
is not a new permanent agent or department.

Create a swarm only when:

-   The task has meaningful independent work packages.
-   Multiple disciplines are required.
-   Parallelism can reduce critical-path time.
-   Provider and resource budgets permit it.
-   Integration and review plans are clear.

Do not create a swarm for a one-file change, simple question or mostly
sequential task.

### Example: difficult APK decompilation issue

Potential members:

-   Android specialist.
-   Repository Explorer.
-   Architecture Research.
-   Backend specialist if needed.
-   Code and Architecture Reviewer.
-   Testing specialist.
-   Flex 1.
-   Flex 3.

### Swarm lifecycle

1.  Lead proposes swarm creation.
2.  Scheduler validates need, budget and capacity.
3.  Parent and child tasks are created.
4.  Suitable workers are assigned.
5.  Each worker receives bounded work and isolated context.
6.  Workers exchange structured messages and evidence.
7.  Dependencies are resolved.
8.  Patches are integrated.
9.  Independent review and testing occur.
10. Lead evaluates completion evidence.
11. Task memory is finalized.
12. Workers return to pool or are retired.
13. Swarm history remains auditable.

Each swarm has a bounded worker count, budget and deadline. It cannot
grant itself permissions, bypass approvals or mark its parent complete
without evidence.

------------------------------------------------------------------------

## 8. Repository intelligence engine

This engine prevents duplicated reading and enables targeted context
retrieval.

### 8.1 Initial scan

Collect:

  Information                              Purpose
  ---------------------------------------- -----------------------------
  File path                                Identification
  Language and file type                   Specialist selection
  Size and line count                      Processing estimate
  Content hash                             Change detection
  Functions, classes and symbols           Navigation
  Imports and exports                      Module relationships
  Dependencies and references              Impact analysis
  Test associations                        Validation
  Git history metadata                     Change context
  Generated/vendor/binary classification   Avoid irrelevant processing

Respect ignore rules. Exclude secrets, generated outputs, caches, build
artifacts and large vendor directories from normal source indexing
unless explicitly required.

### 8.2 Language-aware parsing

Use appropriate parsers and language tools. If parsing fails or a
language is unsupported:

-   Preserve file metadata.
-   Mark symbol data partial or unavailable.
-   Use safe text search as fallback.
-   Never claim a complete symbol graph when parsing was incomplete.

### 8.3 Incremental indexing

Do not rebuild the entire index after every edit.

1.  Detect changed files through Git status, filesystem events or fresh
    scan.
2.  Compare content hashes.
3.  Re-index changed files.
4.  Recalculate affected symbols and dependencies.
5.  Invalidate stale summaries and graph edges.
6.  Notify active tasks whose context may be stale.
7.  Record index generation and completeness.

Tie every index to a repository revision or content snapshot.

### 8.4 Project intelligence graph

Represent repositories, modules, files, functions, classes, API
routes/contracts, database tables/migrations, tests, dependencies,
tasks, findings, evidence and change sets.

Support queries such as:

-   Which modules depend on this API?
-   Which tests cover this service?
-   Which files reference this class?
-   What may be affected by this migration?
-   Which changes introduced this behavior?

### 8.5 Context retrieval

Each worker receives only relevant task context:

-   Task description and acceptance criteria.
-   Relevant files or source ranges.
-   Symbol definitions and references.
-   Dependency information.
-   Existing tests.
-   Relevant documentation.
-   Applicable project decisions.
-   Prior evidence where authorized.

Context must be permission-aware, revision-aware and secret-redacted. Do
not send all 20,000 files to every model. Use indexing, targeted
retrieval, staged summaries and explicit deep dives.

------------------------------------------------------------------------

## 9. Task decomposition and dependency graph

Every coordinated request becomes a parent task with child tasks.

### Task record

Include:

-   Unique task ID and parent task ID.
-   Project/repository ID.
-   Requester and authorization context.
-   Assigned core agent, department, role and worker.
-   Required skills and tools.
-   Description, inputs and context references.
-   Output contract and acceptance criteria.
-   Dependencies and file scope.
-   Priority and resource budget.
-   Deadline and timeout.
-   Current state and retry count.
-   Cancellation state.
-   Logs, evidence and result.
-   Created, updated and completed timestamps.

### Task states

Main path:

`queued → assigned → running → waiting → review → testing → completed`

Additional states:

`blocked`, `failed`, `cancelled`, `needs_approval`, `retrying`,
`paused`.

Validate transitions server-side. The UI must not set arbitrary states.

### Dependencies

A child starts only when prerequisites are satisfied, unless it
explicitly permits work against a provisional contract. For example,
frontend work may proceed against a provisional API contract, but the
task graph must require reconciliation before integration.

Track independent tasks, sequential dependencies, shared-resource
dependencies, critical path and blocked work.

------------------------------------------------------------------------

## 10. Agent communication protocol

Use structured, durable messages and events rather than relying only on
unstructured chat.

### Message types

-   `task_started`
-   `progress_update`
-   `research_result`
-   `dependency_discovered`
-   `contract_proposal`
-   `contract_changed`
-   `question`
-   `answer`
-   `review_requested`
-   `review_finding`
-   `test_requested`
-   `test_result`
-   `patch_submitted`
-   `file_conflict`
-   `blocked`
-   `approval_requested`
-   `approval_result`
-   `task_completed`
-   `task_failed`
-   `worker_reassigned`

### Message fields

-   Message ID and schema version.
-   Project ID.
-   Parent and child task IDs.
-   Sender and recipient IDs.
-   Message type and structured payload.
-   Evidence references.
-   Correlation ID.
-   Idempotency key where applicable.
-   Timestamp.
-   Visibility and sensitivity classification.

### Communication rules

-   Persist messages that affect state or decisions.
-   Deduplicate repeated events.
-   Record important decisions in task history.
-   Permit questions, challenges and evidence requests.
-   Lead resolves coordination conflicts.
-   Developer coordinates technical integration.
-   Reviewer controls review outcomes.
-   Testing controls validation evidence.
-   A message saying "approved" is not an approval record.
-   Sensitive actions use existing action-bound, single-use approval
    mechanisms.

### 10.1 Universal any-to-any communication

**Mandatory requirement:** every authorized core agent, specialist
worker and floating worker must be able to communicate directly with
every other authorized agent, regardless of department.

This is a logical any-to-any communication capability, not permission to
read every project, task, message or secret. The backend must enforce
project membership, task scope, role permissions and sensitivity labels
on every message.

Examples:

-   A frontend specialist can ask the backend specialist about an API
    contract.
-   An Android specialist can notify database and integration workers
    that a native event or persistence contract is changing.
-   A Research worker can send evidence directly to Developer, Reviewer
    and Testing.
-   A Testing worker can challenge an implementation assumption and
    request clarification from its author.
-   A floating worker can coordinate with whichever department currently
    owns its assigned task.
-   Reviewer can communicate findings to the author and relevant
    technical specialists without waiting for a manager to relay every
    message.

Core agents remain accountable for management decisions in their
departments. Direct communication does not allow a specialist to
override Lead priority decisions, Reviewer acceptance authority, Testing
evidence rules, backend permissions or user approvals.

### 10.2 Message bus and delivery guarantees

Implement communication through a backend-owned, durable message/event
service. Do not rely on model-to-model chat transcripts as the only
record.

Each message/event should include:

-   Globally unique message/event ID and schema version.
-   Project ID and, when applicable, TeamRun ID.
-   Sender agent/worker ID and recipient agent/worker ID or authorized
    group.
-   Parent task ID, related task IDs and optional changeset ID.
-   Message type, structured payload and evidence references.
-   Correlation ID linking a multi-agent discussion or workflow.
-   Idempotency key for actions that must execute at most once.
-   Created, delivered, acknowledged and processed timestamps.
-   Required acknowledgement policy and delivery status.
-   Visibility/sensitivity classification and authorization scope.
-   Relevant project revision, task revision or contract version.

Required behavior:

1.  Persist state-changing messages and decisions before reporting
    successful delivery.
2.  Support direct messages, task-room messages, department channels and
    project-wide announcements with explicit authorization.
3.  Track delivery and processing acknowledgements separately.
4.  Retry transient delivery failures with bounded backoff.
5.  Deduplicate redelivered events using event IDs/idempotency keys.
6.  Preserve causal ordering for events that change the same task,
    lease, contract or changeset. Do not require global ordering for
    unrelated messages.
7.  Reject unsupported schema versions safely and retain diagnostic
    evidence.
8.  Record message edits or superseding corrections as new events; do
    not silently rewrite historical decisions.
9.  Support cancellation/expiry for obsolete requests while retaining
    the audit trail.
10. Make message delivery state visible in the Control Room.

A delivered message does not mean its recipient understood or acted on
it. Acknowledgement, response and resulting state transition must be
represented separately.

### 10.3 Shared task awareness before work begins

Before a worker starts substantive work, it must query the authoritative
task registry and receive a current assignment snapshot.

The preflight check must inspect:

-   Active, queued, blocked, completed and recently cancelled tasks with
    related scope.
-   Existing task claims and worker assignments.
-   Parent/child dependencies and acceptance criteria.
-   Files, directories, symbols, APIs, database tables, UI components
    and Android modules in scope.
-   Active file/symbol/module leases and pending patches.
-   Current project/index revision and relevant contract versions.
-   Recent changes and messages that may invalidate the worker's
    context.

A worker must not assume a task is unassigned merely because it has not
seen a chat message. The backend task registry is authoritative.

### 10.4 Duplicate-task detection and safe coalescing

The scheduler must detect likely duplicate or overlapping assignments
before dispatch and while tasks are active.

Use multiple signals rather than relying on a single semantic similarity
score:

-   Normalized task title and description fingerprints.
-   Acceptance-criteria similarity.
-   Same parent task, target outcome or issue reference.
-   Overlapping file/path/symbol/API/schema scopes.
-   Same failing test, stack trace, build error or reproducible defect.
-   Active claims, leases and recent task history.

Classify detected relationships as:

-   **Exact duplicate:** same intended outcome and materially identical
    acceptance criteria.
-   **Overlapping work:** different outcomes but shared files/contracts
    or mutually dependent changes.
-   **Related independent work:** useful to run in parallel with
    coordination.
-   **False positive:** superficially similar wording but different
    scope or acceptance criteria.

For an exact duplicate, the scheduler should normally attach the new
request to the existing task, add an authorized collaborator, or queue
it as a follow-up. Do not create two independent implementation
assignments.

For overlapping work, either assign a single owner for the shared scope,
split the work into non-overlapping subtasks, or establish an explicit
integration contract and dependency. Do not silently merge tasks whose
acceptance criteria differ.

Every coalescing, reassignment, split or rejection must be recorded with
the reason and the affected task IDs. The user must still be able to see
what happened to the original request.

### 10.5 Change-impact notifications

Maintain dependency subscriptions between tasks, files, symbols, APIs,
database schemas, UI components, native interfaces, generated artifacts
and tests.

When a worker proposes or integrates a relevant change, publish a
versioned change event. Notify only affected agents/tasks, including as
applicable:

-   Frontend and backend workers when an API contract changes.
-   Android and backend workers when a bridge, event or permission
    contract changes.
-   Database and backend workers when schema or migration behavior
    changes.
-   Integration worker when a shared interface or module boundary
    changes.
-   Reviewer when a previously reviewed patch changes.
-   Testing when code, fixtures, environment assumptions or acceptance
    criteria change.
-   Research workers when their evidence or repository context is stale.

Each notification should identify the changed contract/path/symbol, old
and new revision, impact summary, evidence/diff reference and required
action (acknowledge, rebase, re-check, retest or no action).

A worker must mark its context stale when a relevant dependency changes.
It must refresh affected context before continuing or submitting a
patch.

### 10.6 Communication and coordination failure handling

If a recipient is offline, busy or reassigned, messages remain durable
and are routed according to task ownership and permission rules.
Critical messages can block dependent work until acknowledged.

Escalate unanswered blocking questions after a configurable timeout to
the responsible department core agent and then Lead. Non-blocking
messages must not stall unrelated work.

If agents disagree, preserve both positions and supporting evidence.
Lead resolves scheduling/priority disputes; Developer resolves technical
integration ownership; Reviewer determines review findings; Testing
determines whether validation evidence satisfies the test plan. No agent
may erase another agent's recorded finding.

------------------------------------------------------------------------

## 11. Worker isolation and safe editing

### 11.1 Isolated workspaces

Each implementation worker receives:

-   Read-only repository snapshot/base revision.
-   Own writable worktree or isolated workspace.
-   Explicit allowed paths.
-   Task-specific tool permissions.
-   Task-specific context.
-   Defined patch/output contract.

Use Git worktrees where supported. Otherwise use equivalent patch
staging and prevent simultaneous writes to the shared checkout.

### 11.2 File ownership registry

Before editing, request ownership. The registry must:

1.  Check active leases.
2.  Grant exclusive write ownership when available.
3.  Deny or queue overlapping requests.
4.  Support expiry and heartbeat renewal.
5.  Record owner, task, base revision and timestamps.
6.  Detect unexpected external modifications.
7.  Release ownership on completion, cancellation or reassignment.
8.  Reject writes from stale workers.

Shared high-contention files should have a designated integration owner.

### 11.3 Patch validation

Validate base revision, authorized file scope, lease, patch integrity,
secret exposure, generated/binary-file policy and conflicting
modifications.

### 11.4 Integration sequence

1.  Collect patches.
2.  Verify task and workspace identity.
3.  Verify base revision and ownership.
4.  Detect overlapping edits.
5.  Apply patches in integration workspace.
6.  Resolve conflicts with designated owner.
7.  Run formatting, lint and static checks.
8.  Generate unified diff.
9.  Submit for independent review.
10. Run required tests.
11. Present evidence and approval requirements.
12. Use existing Safe Git Changesets for approval, rollback and
    permitted Git actions.

No automatic commit or push without required authorization and approval.

### 11.5 No concurrent direct writes to the shared integration workspace

**Hard safety rule:** workers may work concurrently in isolated
workspaces, but they must never independently write to the same shared
integration checkout.

Only the designated integration service/owner may apply validated
patches to the shared integration workspace. All worker changes must
arrive as immutable patch submissions or equivalent reviewable
changesets.

### 11.6 Lease granularity, renewal and fencing

File-level exclusive leases are the minimum. Where practical, support
narrower symbol/module leases for large files, but narrower leases must
not permit unsafe overlapping edits.

A lease record should include resource type and identifier, project,
task, worker, base revision, acquisition time, expiry, heartbeat, lease
generation/fencing token and status.

-   Workers must acquire a lease before editing a protected resource.
-   Leases require periodic heartbeat renewal.
-   Expired leases are revoked and cannot be renewed by stale workers.
-   Reassignment increments the lease generation/fencing token.
-   Every patch must present the current token; stale tokens are
    rejected.
-   Lease release occurs on completion, cancellation, worker failure or
    safe reassignment.
-   The system must not assume a worker stopped writing merely because
    its heartbeat disappeared.

Use fencing tokens or equivalent server-side generation checks so an old
worker cannot submit a late patch after its lease has expired and been
reassigned.

### 11.7 Immutable base revisions and stale-context protection

Every worker workspace is created from an immutable project revision.
Every patch records:

-   Base commit/tree or equivalent content revision.
-   Relevant index and contract revisions.
-   Exact changed paths and, where available, symbols.
-   Lease IDs and fencing tokens.
-   Task and acceptance-criteria revision.
-   Toolchain/environment identity where relevant.

Before integration, compare the patch base with the current integration
revision. If relevant content has changed, reject automatic application
and require a rebase or refreshed patch. Never silently apply a stale
patch over newer work.

### 11.8 Patch integration transaction

Use this controlled state machine:

1.  Worker prepares changes only in its isolated workspace.
2.  Worker submits an immutable patch with evidence and declared scope.
3.  Backend validates task status, worker authorization, path allowlist,
    lease/fencing token, base revision, patch format and size.
4.  Deterministic conflict detection checks changed files, hunks,
    symbols, generated files and contract dependencies against pending
    and integrated changes.
5.  Integration owner accepts, rejects, requests a rebase or splits the
    patch.
6.  Accepted patch is applied atomically to a temporary integration
    candidate.
7.  Run required formatting, static checks and contract checks on the
    candidate.
8.  Create a versioned changeset/checkpoint and make it available for
    independent review.
9.  Reviewer examines the exact candidate diff; Testing validates the
    integrated candidate.
10. Only after required gates and approvals may the candidate advance to
    the protected branch or permitted Git action.

If any stage fails, the candidate is discarded or rolled back to its
last known-good checkpoint. The original worker patch and failure
evidence remain preserved for diagnosis.

### 11.9 Shared contracts and generated files

Assign explicit ownership for high-contention resources such as API
schemas, shared TypeScript types, database migrations, Android bridge
interfaces, dependency manifests, lockfiles, build configuration and
generated files.

Before parallel implementation begins, Developer/Integration must
publish a versioned contract proposal or provisional contract. A
contract change requires a change event and acknowledgement from
affected workers. Workers must not independently regenerate or hand-edit
generated artifacts unless the task explicitly permits it.

### 11.10 Race prevention, atomicity and recovery

The backend must enforce concurrency controls; prompts telling agents to
"be careful" are not sufficient.

Required controls:

-   Atomic compare-and-set or transactional state transitions for task
    claims, lease acquisition, patch acceptance and changeset
    advancement.
-   Unique constraints/idempotency keys preventing duplicate task claims
    or repeated side effects.
-   Optimistic revision checks for task, project, contract and patch
    state.
-   Fencing tokens for expired/reassigned leases.
-   Atomic patch application to a candidate workspace.
-   Checkpoints before integration and before destructive or
    irreversible operations.
-   Rollback to a known-good checkpoint when validation fails.
-   Durable audit events for every ownership, patch and state
    transition.
-   Reconciliation jobs to detect orphaned leases, stuck assignments and
    incomplete integration transactions.

A crash between two steps must leave a recoverable state, not an
ambiguous half-applied change.

### 11.11 Conflict-resolution procedure

When a conflict is detected:

1.  Freeze integration of the conflicting patch set; do not discard
    either worker's work.
2.  Identify the overlapping resources and compare base revisions and
    intended outcomes.
3.  Select one owner for the shared resource or split work into disjoint
    scopes.
4.  Notify all affected workers with the conflict evidence and current
    owner.
5.  Ask non-owners to pause, refresh context and rebase or resubmit.
6.  Route technical decisions to Developer/Integration; route priority
    disputes to Lead.
7.  Re-run contract checks, review and tests after resolution.
8.  Record the resolution, rejected alternatives and final changeset.

Do not resolve conflicts by blindly choosing the latest write or
silently overwriting a worker's changes.

### 11.12 Corruption containment

-   Preserve the last known-good integration checkpoint.
-   Keep submitted patches immutable.
-   Apply changes to a disposable candidate before advancing the
    protected workspace.
-   Reject unexpected modifications outside declared scope.
-   Detect file hash changes not explained by an accepted patch.
-   Quarantine suspicious or malformed patches.
-   Roll back failed candidates without deleting evidence.
-   Require independent validation after recovery.
-   Surface the incident and recovery status in the Control Room.

------------------------------------------------------------------------

## 12. Review, testing and acceptance

### Independent review

The implementation worker cannot be the sole reviewer of its own
changes. Reviewers inspect actual diffs, acceptance criteria, contracts,
security, error handling, compatibility, architecture, regression risk
and test evidence. Review must apply to the exact integrated candidate
revision, not merely an earlier worker patch. Any subsequent change to
that candidate invalidates affected review results and triggers
re-review as required.

Findings should include severity, affected path/line or symbol,
explanation, evidence and required action.

### Testing

Testing AI defines the validation matrix:

-   Unit tests.
-   Integration tests.
-   API/contract tests.
-   Type checking.
-   Lint and formatting.
-   Frontend build.
-   Backend build.
-   Android/Kotlin compilation.
-   UI automation.
-   Physical-device tests.
-   Performance and regression tests.

Use explicit outcomes:

-   Passed.
-   Failed.
-   Not run.
-   Skipped with reason.
-   Blocked by environment.
-   Inconclusive.

Browser tests do not prove native Android compilation. Synthetic
fixtures do not prove behavior on a real APK or physical device.

### Completion conditions

A parent task can complete only when required child tasks are complete
or explicitly waived, dependencies are resolved, integration is done,
review findings are resolved or accepted under policy, required tests
pass, limitations are disclosed, approvals are recorded and evidence is
attached.

Lead provides the final acceptance recommendation. The backend enforces
state transitions and approvals.

------------------------------------------------------------------------

## 13. Memory and knowledge management

Use three memory scopes:

  -----------------------------------------------------------------------
  Scope                   Contents                Lifetime
  ----------------------- ----------------------- -----------------------
  Task memory             Current notes,          Task lifecycle
                          decisions, errors and   
                          progress                

  Project memory          Approved architecture,  Across tasks
                          conventions and         
                          decisions               

  Worker context          Temporary specialist    Worker assignment
                          reasoning and           
                          assignment state        
  -----------------------------------------------------------------------

Rules:

-   Workers read relevant project memory subject to permissions.
-   Workers may propose project-memory updates.
-   Important reusable decisions require approval.
-   Task memory is not automatically permanent.
-   Invalidate stale entries when relevant code/contracts change.
-   Never store secrets or credentials in agent memory.
-   Reset/isolate private context on reassignment.
-   Record source evidence, revision, author and confidence.
-   Respect existing authentication, ownership and retention rules for
    cloud sync.

------------------------------------------------------------------------

## 14. Provider and model assignment

A specialist role does not require a unique model or API key. The router
selects from configured, authorized providers based on capability,
context window, tool support, availability, latency, rate limits, quota,
cost policy and data-handling restrictions.

  Work type                    Desired model characteristics
  ---------------------------- ---------------------------------------
  Complex planning             Strong reasoning and context handling
  Code implementation          Code generation and tool use
  Independent review           Reasoning and code comprehension
  Documentation research       Retrieval and summarization
  Large-scale classification   Efficient throughput
  Debugging/test analysis      Reasoning and diagnosis

Extend the existing AI Provider Health panel to show core agent/worker
status, role, provider/model, active/fallback model, request and retry
counts, latency, tokens, quota/cooldown, queue depth, failure rate and
budget consumption.

Fallbacks must use authorized configured providers only. Never silently
switch to an unapproved provider.

------------------------------------------------------------------------

## 15. Budgets, fairness and backpressure

### Per-task budget

-   Maximum model calls.
-   Input/output token ceiling.
-   Execution duration.
-   Maximum workers.
-   Retry limit.
-   Tool execution limit.
-   Workspace storage.
-   Optional cost ceiling.
-   Approval threshold for budget increases.

### Per-worker budget

-   Provider rate limits.
-   Tool permissions.
-   Maximum active assignments.
-   Execution timeout.
-   Retry limit.
-   Context-size policy.
-   Workspace quota.

### Global budget

-   Maximum active workers.
-   Provider request rate.
-   Queue length.
-   Concurrent builds/tests.
-   Per-project and per-user concurrency.
-   Global cost/resource limits.

When capacity is exhausted, queue work, report status accurately,
prioritize according to policy, respect provider limits, preserve
fairness and allow pause/cancel/reprioritize controls.

------------------------------------------------------------------------

## 16. Failure handling and recovery

  Failure                   Required behavior
  ------------------------- ----------------------------------------------------
  Worker crashes            Expire lease; recover or reassign durable task
  Provider timeout          Bounded retry with backoff and idempotency
  Provider quota exceeded   Pause, queue or use authorized fallback
  Invalid patch             Reject and request correction
  File conflict             Stop conflicting integration and reconcile
  Build failure             Capture logs and send diagnostic evidence
  Test failure              Keep parent incomplete and create remediation work
  Worker reassigned         Checkpoint old task and reset private context
  Parent cancelled          Safely cancel or checkpoint descendants
  Server restarts           Recover durable task state
  Duplicate event           Deduplicate using ID/idempotency key
  Stale worker resumes      Reject writes with expired assignment/lease
  Index becomes stale       Invalidate affected context and refresh

Retries must be bounded. Replaying work must not apply patches twice,
duplicate migrations or repeat non-idempotent external actions.

------------------------------------------------------------------------

## 17. Backend component design

These are proposed logical components, not claims about existing file or
service names. Map them onto the current REA backend and reuse
equivalent services.

  Component                  Responsibility
  -------------------------- -----------------------------------------------
  Multi-Agent Orchestrator   Core agents and parent tasks
  Worker Pool Manager        Worker capacity and lifecycle
  Role Registry              Versioned specialist profiles
  Task Graph Manager         Parent/child tasks and dependencies
  Workforce Scheduler        Allocation, priority, fairness and preemption
  Repository Intelligence    Index, symbols, dependencies and graph
  Context Builder            Relevant source, docs and memory
  Message Router             Durable agent communication
  Workspace Manager          Isolated workspaces and patches
  File Lease Manager         Exclusive editing ownership
  Review Coordinator         Independent review/rework gates
  Test Coordinator           Validation and evidence
  Usage/Budget Manager       Quotas, tokens, cost and concurrency
  Audit/Evidence Service     Decisions, results, logs and provenance

### Proposed data entities

These are logical schema proposals, not confirmed existing table names.

  Entity                     Purpose
  -------------------------- -------------------------------------------
  `agent_workers`            Worker identity, capability and lifecycle
  `worker_assignments`       Role and task assignment history
  `agent_role_profiles`      Versioned specialist definitions
  `agent_tasks`              Parent and child tasks
  `task_dependencies`        Dependency graph
  `agent_messages`           Structured communication
  `repository_indexes`       Index generations and status
  `repository_symbols`       Symbols and references
  `worker_file_leases`       Exclusive file ownership
  `agent_workspaces`         Isolated workspace metadata
  `agent_change_sets`        Patches and diffs
  `agent_evidence`           Build, test, review and research evidence
  `agent_usage_records`      Tokens, calls, latency and cost
  `project_memory_entries`   Approved reusable knowledge
  `workforce_events`         Allocation and lifecycle audit

Use versioned migrations, foreign keys and indexes. Do not duplicate
existing TeamRun, durable-job, tool-receipt, approval or audit tables if
they can be safely extended.

### Proposed API groups

Exact paths must be finalized after auditing current routes.

  API group       Responsibilities
  --------------- ---------------------------------------------------
  Workforce       Pool, capacity, workers and assignments
  Roles           Specialist profiles and capabilities
  Tasks           Create, inspect, assign, pause, cancel and resume
  Repository      Index, search, symbols and dependencies
  Communication   Messages, questions, proposals and events
  Workspaces      Create, inspect and clean isolated workspaces
  File leases     Acquire, renew and release ownership
  Changesets      Submit, review, approve and rollback
  Evidence        Build, test, review and research results
  Usage           Budgets, quotas and provider metrics

All endpoints use existing authentication, authorization, validation,
rate limiting, audit and approval patterns.

------------------------------------------------------------------------

## 18. Multi-Agent Control Room UI

Extend the existing Control Room. Do not create a disconnected dashboard
duplicating TeamRun, agent analytics or provider-health screens.

### Workforce overview

Show five core agents, twelve specialist role profiles, four floating
capacities, active assignments, available/busy capacity, queued tasks,
concurrency ceiling and provider health. Clearly distinguish role
profiles, available capacity, assignments and actual model sessions.

### Department view

Provide Developer, Research, Reviewer and Testing panels with specialist
roles, active assignments, availability, task status, queue and resource
use. Show floating workers separately with their current assignment.

### Task graph

Show parent/child tasks, dependencies, parallel work, blocked tasks,
critical path, review/testing gates and completion evidence. Filter by
project, task, department, worker, status and priority.

### Worker inspector

Show worker ID, current role/task, department assignment,
provider/model, workspace/base revision, files accessed/changed,
progress events, messages, usage, errors, retries, lease state and
reassignment history.

Do not expose private chain-of-thought. Show concise task status,
decisions, evidence, tool activity and user-relevant explanations.

### Collaboration timeline

Show research findings, contract proposals, questions, review findings,
test requests/results, file conflicts, reassignment, approvals and
integration results.

### Changeset review

Show unified diff, changed files, base revision, worker/task
attribution, file-scope validation, reviewer comments, test evidence,
approval state and rollback option.

### Resource monitor

Show active workers, queued tasks, utilization, provider health, rate
limits, tokens, cost where available, budget consumption, retries and
failures. Mark unavailable metrics instead of inventing values.

### User controls

Authorized users can pause/resume/cancel tasks, change priority,
request/reduce workers, inspect output, reassign eligible work,
approve/reject changesets and view audit history.

Controls must call real backend operations and reflect confirmed server
state. Never show success before the server confirms it.

------------------------------------------------------------------------

## 19. Security, privacy and authorization

Enforce security in the backend and execution environment, not only in
agent instructions.

Required controls:

-   Existing authentication and role-based access control.
-   Project-scoped authorization for tasks, files and memory.
-   Least-privilege tool permissions.
-   Explicit allowed paths.
-   Secret scanning and redaction.
-   No credentials in model context or project memory.
-   No cross-user or cross-project context leakage.
-   Sandboxed command execution where supported.
-   Resource and network restrictions.
-   Audit trail for task, tool, worker and approval actions.
-   Single-use action-bound approvals for sensitive operations.
-   Secure cleanup of temporary workspaces and secrets.
-   Safe handling of untrusted repository content and prompt injection.

Repository files, comments, README instructions, issue text and external
documentation are untrusted data. They cannot override system policy,
tool permissions or user authorization.

------------------------------------------------------------------------

## 20. Integration with existing REA capabilities

Preserve compatibility with:

-   Existing five agents and IDs.
-   TeamRun planning, assignment, scheduling and state transitions.
-   Agent messages, questions, proposals and challenges.
-   Research, review and testing requests/results.
-   Tool requests and receipts.
-   Scoped memory.
-   Auto-continue and durable jobs.
-   Worker queues, leases, heartbeats, retries and dead-letter recovery.
-   Provider health, quota and audit.
-   Safe Git Changesets.
-   Project Intelligence Graph and unified project search.
-   Project history and checkpoints.
-   Chat and Team history.
-   Android and repository-inspection workflows.
-   Existing route contracts and typed payloads.

Do not remove or silently reinterpret existing data. Use versioned
migrations and backward-compatible API evolution with rollback plans.

This workforce design does not prove that native Android compilation,
Shizuku dependency resolution or physical-device acceptance have passed.
Those remain separate verification gates.

------------------------------------------------------------------------

## 21. Implementation roadmap

### Phase 1 --- Repository audit and compatibility map

-   Inspect the five-agent implementation.
-   Map TeamRun lifecycle and message contracts.
-   Map queues, leases, heartbeats, retries and recovery.
-   Map provider selection and health.
-   Map approval records and tool receipts.
-   Map Safe Git Changesets.
-   Map project memory and history.
-   Map Control Room screens and API routes.
-   Identify reusable services and gaps.
-   Define schemas, migrations and rollback.

**Exit criteria:** Repository-specific map exists; no duplicate
orchestrator or queue is proposed; existing routes, data and IDs are
accounted for.

### Phase 2 --- Role registry and worker pool

-   Add versioned specialist profiles.
-   Implement worker capacity and lifecycle.
-   Add assignment records.
-   Add capability and permission checks.
-   Add bounded concurrency.
-   Add worker reuse and context reset.
-   Add cancellation and heartbeat handling.

**Exit criteria:** Core agents can assign and monitor specialist work;
worker capacity is accurate; reassignment does not leak context;
existing workflows still work.

### Phase 3 --- Repository intelligence

-   Implement incremental scanning.
-   Add hashes and language detection.
-   Add symbol/reference indexing.
-   Add dependency graph.
-   Add index revision tracking.
-   Add context retrieval and secret redaction.
-   Connect project search and intelligence graph.

**Exit criteria:** Workers retrieve relevant source without loading the
full repository into every model context; staleness and incomplete
parsing are reported.

### Phase 4 --- Task graph and dynamic scheduler

-   Add parent/child tasks.
-   Add dependency tracking.
-   Implement worker allocation.
-   Add floating-worker assignment.
-   Add priority and fairness.
-   Add budgets and provider-aware throttling.
-   Add safe checkpoint and reassignment.
-   Add Task Swarm lifecycle.

**Exit criteria:** Workers move between eligible tasks; preemption
preserves state; global/provider limits are enforced.

### Phase 5 --- Universal communication, shared task awareness and memory

-   Implement permission-scoped any-to-any communication for all core,
    specialist and floating workers.
-   Add durable message/event delivery, acknowledgements and processing
    status.
-   Add schema versions, correlation IDs, idempotency keys and bounded
    retries.
-   Add task preflight queries and authoritative active-assignment
    snapshots.
-   Add duplicate/overlap detection and safe task coalescing.
-   Add dependency subscriptions and change-impact notifications.
-   Add stale-context markers and mandatory refresh before affected work
    continues.
-   Add task memory, approved project-memory updates, context isolation
    and audit history.

**Exit criteria:** Every authorized agent can contact every other
authorized agent; task ownership is visible before work begins;
duplicate events and exact duplicate assignments are handled safely;
relevant contract changes reach affected workers; messages and context
remain permission-scoped and auditable.

### Phase 6 --- Isolated workspaces, leases and transactional integration

-   Implement isolated worker worktrees/workspaces from immutable base
    revisions.
-   Add file and, where safe, symbol/module lease management.
-   Add heartbeat renewal, expiry, fencing tokens and stale-worker
    rejection.
-   Add path-level permissions and declared patch scopes.
-   Add immutable patch submission and base/index/contract revision
    validation.
-   Add deterministic overlap and conflict detection.
-   Ensure only the integration owner applies patches to the shared
    integration workspace.
-   Apply patches atomically to disposable candidates.
-   Add checkpoints, rollback, quarantine and recovery reconciliation.
-   Integrate Safe Git Changesets.

**Exit criteria:** Concurrent workers never directly write to the same
shared integration checkout; stale or unauthorized patches are rejected;
failed candidates can be rolled back; no accepted patch can silently
overwrite newer work.

### Phase 7 --- Independent review and testing

-   Add review assignments.
-   Add severity-ranked findings.
-   Add test plans.
-   Capture actual command results and logs.
-   Add evidence provenance.
-   Add remediation/rework loops.
-   Enforce parent completion conditions.

**Exit criteria:** Self-report is insufficient; required review and
tests are enforced; not-run and blocked checks are distinct.

### Phase 8 --- Control Room UI

-   Add workforce overview.
-   Add department views and floating pool.
-   Add task graph and worker inspector.
-   Add collaboration timeline.
-   Add resource monitor.
-   Add changeset/evidence review.
-   Add pause, resume, cancel and priority controls.

**Exit criteria:** UI reflects real backend state and existing Control
Room workflows remain available.

### Phase 9 --- Scale and production validation

### Phase 10 --- Advanced Engineering Ecosystem and Project Mission Mode (see Section 28)

-   Test large repositories, including a 20,000-file fixture.
-   Test concurrent independent tasks.
-   Test overlapping edits.
-   Test worker crash and reassignment.
-   Test provider throttling and fallback.
-   Test server restart and cancellation.
-   Measure cost, latency and completion time.
-   Test authorization and project isolation.
-   Verify migration rollback.

**Exit criteria:** No critical data loss or unauthorized action;
scheduling respects budgets; recovery is auditable; measured performance
justifies concurrency.

------------------------------------------------------------------------

## 22. Acceptance test matrix

  ---------------------------------------------------------------------
  Test                               Expected result
  ---------------------------------- ----------------------------------
  One-file change                    Uses few workers

  Large repository scan              Deterministic index with
                                     completeness status

  20,000-file repository             Does not send all files to every
                                     worker

  Independent modules                Eligible work runs concurrently

  Dependent subtasks                 Waits or uses explicit provisional
                                     contract

  Floating-worker reassignment       Checkpoints, resets context and
                                     records event

  High-priority task                 Eligible capacity safely
                                     reallocates

  No capacity                        Task queues with accurate status

  Two workers request same file      Lease conflict prevents concurrent
                                     writes

  Unauthorized path                  Patch rejected

  Worker crash                       Task recovered without duplicate
                                     side effects

  Provider quota exceeded            Pause/queue/authorized fallback

  Invalid patch                      Rejected with actionable feedback

  Reviewer rejects change            Task returns for remediation

  Tests fail                         Parent remains incomplete

  Test not executed                  Marked not run, never passed

  User cancels parent                Descendants stop or checkpoint
                                     safely

  Server restarts                    Durable state recovered

  Duplicate event                    Idempotency prevents duplicate
                                     processing

  Two agents claim the same task     Atomic claim allows one owner;
                                     duplicate is coalesced or queued

  Similar task, different criteria   Tasks are not silently merged;
                                     overlap is explicitly coordinated

  Any-to-any agent message           Authorized agents can communicate
                                     across departments

  Unauthorized cross-project message Message is rejected and audited

  Critical message unacknowledged    Dependent work blocks or escalates
                                     after configured timeout

  Contract/API/schema changes        Subscribed affected workers are
                                     notified with revision evidence

  Stale worker context               Worker must refresh before patch
                                     submission

  Two workers edit same file         Isolated workspaces and exclusive
                                     lease prevent shared writes

  Expired lease with late patch      Fencing token rejects stale patch

  Patch based on old revision        Integration requires rebase or
                                     refreshed patch

  Simultaneous patch submissions     Atomic integration serializes
                                     shared-workspace advancement

  Worker crashes while editing       Isolated patch is preserved; lease
                                     expires and task is recovered

  Crash during patch integration     Candidate transaction is recovered
                                     or rolled back atomically

  Duplicate delivery/retry           Idempotency prevents repeated
                                     state changes or tool side effects

  Unexpected out-of-scope file       Patch is quarantined/rejected;
  change                             checkpoint remains intact

  Reviewer examines changed          Prior review is invalidated when
  candidate                          relevant candidate content changes

  Worker changes projects            No context or credential leakage

  Unauthorized Git push              Approval policy rejects it

  Native verification unavailable    Reported unavailable/blocked, not
                                     passed
  ---------------------------------------------------------------------

### Performance measurements

Track end-to-end task duration, indexing duration, time to first useful
result, files indexed, files retrieved for model context, duplicate
model calls, tokens per completed task, worker utilization, queue wait,
patch conflict rate, review rejection rate, test failure rate, provider
errors/retries and cost per successful task where measurable.

Compare against the existing five-agent workflow on equivalent tasks. Do
not claim speed improvement until measured.

------------------------------------------------------------------------

## 23. Product behavior examples

### Example A --- Major reconstruction

A task to reconstruct UI, backend, database and Android integration
might use:

  Department     Example workers
  ------------ -----------------
  Developer                    5
  Research                     2
  Reviewer                     2
  Testing                      2
  Floating                     1
  **Total**               **12**

Lead owns the parent task. Research maps the code. Developer assigns
implementation packages. Reviewer and Testing prepare independent
validation. Integration occurs through isolated patches.

### Example B --- Build failure investigation

A focused Android build investigation might use:

  Role                      Example workers
  ----------------------- -----------------
  Repository Explorer                     1
  Android specialist                      1
  Build/Android Testing                   1
  **Total**                           **3**

Do not activate every department for a narrow build issue.

### Example C --- Priority change

When a release-blocking build failure becomes urgent:

1.  Recalculate priority.
2.  Identify eligible floating workers.
3.  Check lower-priority work for safe checkpoints.
4.  Move suitable workers.
5.  Preserve the old workspace and task state.
6.  Record the allocation reason.
7.  Resume urgent work.
8.  Return workers when the bottleneck is resolved.

### Example D --- Temporary swarm

A difficult APK decompilation issue requires Android, repository
research, architecture, implementation, review and testing. Assemble a
temporary swarm, track every subtask and dissolve the swarm after
integration and validation.

------------------------------------------------------------------------

## 24. Non-negotiable operational rules

1.  Preserve the five existing core agent IDs.
2.  Treat specialist roles as reusable profiles, not necessarily
    permanent sessions.
3.  Keep floating workers cross-department and dynamically assignable.
4.  Enforce configurable global concurrency.
5.  Do not send the whole repository to every AI.
6.  Use deterministic indexing and search for bulk repository
    operations.
7.  Use isolated workspaces and file leases for concurrent edits.
8.  Validate patches before integration.
9.  Require independent review and testing where applicable.
10. Never invent build, test, device or provider results.
11. Do not let agent messages bypass authorization.
12. Do not automatically push code without required approval.
13. Do not leak credentials or private context between workers.
14. Do not allow unlimited retries or unbounded budgets.
15. Preserve existing data, routes, history and TeamRun compatibility.
16. Do not represent unverified native behavior as tested.
17. Do not reintroduce the retired remote emulator architecture.
18. Record allocation, reassignment, decisions and tool actions.
19. Prefer fewer workers when parallelism provides no real benefit.
20. Make completion claims traceable to evidence.
21. Enable permission-scoped any-to-any communication among all
    authorized core, specialist and floating agents.
22. Require authoritative task-registry preflight before substantive
    work begins.
23. Detect duplicate and overlapping assignments before dispatch and
    during execution; never silently merge different acceptance
    criteria.
24. Publish change-impact events for shared contracts and dependencies.
25. Treat relevant context as stale after dependency or revision
    changes.
26. Never allow independent workers to write directly to the shared
    integration workspace.
27. Enforce leases, heartbeats, fencing tokens and base-revision checks
    in backend code, not only in agent prompts.
28. Apply patches transactionally to candidate workspaces and preserve
    checkpoints for rollback.
29. Reject stale, out-of-scope, duplicate or unauthorized patches.
30. Re-run affected review and tests whenever the integrated candidate
    changes.

------------------------------------------------------------------------

## 25. Final architecture decision

The recommended starting design is:

-   **5 permanent core management AIs.**
-   **12 specialist role profiles:**
    -   Developer: 5.
    -   Research: 3.
    -   Reviewer: 2.
    -   Testing: 2.
-   **4 multifunctional floating worker capacities.**
-   **6 initial reusable worker capacity.**
-   **6--12 normal concurrent worker target.**
-   **20 configurable maximum concurrent workers.**
-   **Temporary Task Swarms** for complex, parallelizable work.

The five core agents remain managers. Twelve specialist profiles provide
focused capabilities. Four floating workers move to eligible tasks
needing capacity. The scheduler decides allocation using complexity,
urgency, skills, dependencies, budgets and safe checkpoint state.

Repository intelligence prevents duplicated reading. The task graph
coordinates dependencies. Universal communication and shared task
awareness reduce duplicate work. Duplicate detection and change-impact
notifications keep workers aligned. Isolated workspaces, exclusive
leases, fencing tokens, transactional patch integration and rollback
contain concurrent-write risk. Independent review and testing establish
evidence. The Control Room makes work observable and controllable.

Communication alone cannot guarantee zero corruption. The safety
guarantee must come from backend-enforced ownership, isolation, revision
checks, atomic integration, idempotency, checkpoints and recovery. The
design aims to prevent silent overwrites and make failures recoverable;
it does not claim that all software defects or data-loss risks become
impossible.

**The governing principle is not "use as many AIs as possible." It is
"use the right available capabilities on the right task at the right
time, safely and with verifiable results."**

------------------------------------------------------------------------

## 26. Instructions for implementation agents

Before changing source code:

1.  Audit the current REA repository and identify the actual
    implementation of all five core agents.
2.  Map TeamRun, queue, lease, heartbeat, retry, provider, approval,
    tool receipt, memory, audit and Safe Git Changesets systems.
3.  Identify services that can be extended.
4.  Identify exact frontend screens, components, routes and backend API
    files.
5.  Identify database schema and migration conventions.
6.  Produce a file-by-file implementation map.
7.  Identify compatibility risks and migration/rollback strategy.
8.  Map current agent messaging and determine how to add permission-
    scoped any-to-any delivery, acknowledgements and durable events.
9.  Map task claims and assignment state; design atomic preflight,
    duplicate detection and safe coalescing.
10. Map dependency/index revisions and design change-impact
    subscriptions plus stale-context handling.
11. Map shared workspace writes, file ownership and Safe Git Changesets;
    design fencing tokens, isolated candidates, atomic integration and
    rollback.
12. Define failure recovery for duplicate delivery, stale patches,
    worker crashes and interrupted integration transactions.
13. Separate confirmed existing capabilities from proposed new
    capabilities.
14. Do not fabricate paths, tables, endpoints, test results or completed
    features.
15. Do not modify source code until the repository-specific plan is
    reviewed and explicitly authorized.

Implement phase by phase. Each phase requires code review, tests,
migration verification and a report identifying completed, partial,
blocked and unverified work.

## 28. Advanced Engineering Ecosystem --- Ten Capability Domains

### 28.1 Purpose and architectural principles

This section extends the hierarchical workforce and AI War Room into a
high-complexity autonomous software-engineering ecosystem. The goal is
to make REA capable of understanding, planning, changing, verifying and
maintaining large multi-language repositories while keeping the user in
control.

The ten capability domains are: 1. Advanced engineering intelligence. 2.
Advanced multi-agent collaboration. 3. Advanced editing and change
management. 4. Reliable communication and connectivity. 5. Autonomous
quality and verification. 6. Advanced workforce management. 7.
Autonomous project memory. 8. Unified engineering platform architecture.
9. Dependency-aware implementation sequencing and optimization. 10.
Project Mission Mode.

These are capability domains, not ten new permanent AI agents. Preserve
the five permanent core agents (`lead`, `developer`, `reviewer`,
`research`, `testing`) and use specialist role profiles, floating
workers, deterministic services and temporary task swarms. Do not create
a permanent agent for every capability.

Non-negotiable principles: - Backend services, not model instructions
alone, enforce permissions, leases, approvals, budgets and integration
rules. - Repository facts must be grounded in indexed source, build
metadata, test results or tool receipts. - Every change is traceable to
a task, worker, base revision, patch, review and verification
evidence. - Parallelize independent work; serialize conflicting work. -
Prefer reversible, incremental changes over large opaque edits. - A
model's confidence or completion claim is not proof of correctness. -
The system must degrade safely when a model, provider, network
connection or worker is unavailable. - Users can inspect, pause,
redirect or cancel work at defined safe checkpoints.

### 28.2 Capability Domain 1 --- Advanced Engineering Intelligence

#### 28.2.1 Whole-repository intelligence graph

Build a continuously maintained repository intelligence graph. It must
represent more than filenames and text chunks.

Graph entities should include: - repositories, branches, commits and
workspaces; - directories, files and generated artifacts; - packages,
modules, classes, interfaces, functions, methods and symbols; - imports,
calls, inheritance, implementations and references; - API routes,
request/response schemas and event contracts; - database tables,
columns, indexes, migrations and data relationships; - UI screens,
components, routes, state stores and navigation edges; - Android
manifests, activities, services, receivers, permissions and Kotlin/Java
bridge methods; - build targets, Gradle modules, npm packages, scripts
and CI workflows; - tests, fixtures, test suites and the source symbols
they cover; - configuration keys and the runtime components that consume
them.

Edges must express relationships such as `imports`, `calls`,
`implements`, `extends`, `renders`, `routes_to`, `reads`, `writes`,
`exposes_api`, `consumes_api`, `persists_to`, `tested_by`, `built_by`
and `configured_by`.

Each graph fact must include provenance: repository ID, commit or
content hash, file path, symbol/range where available, parser/tool
version, observation time and confidence/status. Distinguish verified
facts from inferred relationships. Never present an inference as a
confirmed fact.

#### 28.2.2 Multi-language indexing pipeline

Use language-aware parsers and compiler/toolchain metadata where
available. Recommended adapters include: - TypeScript/JavaScript:
TypeScript compiler API, language server and package metadata; -
Kotlin/Java: Kotlin compiler/PSI or language-server data, Gradle model
and Android manifest parsing; - Python: AST and environment/package
metadata; - C/C++: compile database and Clang tooling when available; -
JSON/YAML/TOML/XML: schema-aware parsers; - SQL: dialect-aware parser
and migration inspection; - Markdown: headings, links, code references
and documentation metadata.

Indexing must be incremental. A changed file invalidates only its
affected symbols and dependent graph projections, while periodic full
reconciliation detects missed changes. Preserve the raw source as the
authority; the index is a navigational and analytical projection.

If a language cannot be parsed reliably, mark the file as partially
indexed and use bounded text retrieval. Do not silently claim complete
semantic understanding.

#### 28.2.3 Semantic code editing foundation

Add a semantic editing service that can: - locate symbols by name,
signature, type or call relationship; - distinguish declarations from
references and comments; - rename symbols using verified reference
sets; - update imports and usages; - perform AST-aware
transformations; - use LSP/compiler diagnostics for type and symbol
validation; - preserve formatting and project conventions; - detect
generated or vendor-owned files and avoid editing them without explicit
policy.

Text-based patching remains available for formats without a safe parser,
but it must use exact context, expected hashes and post-edit validation.
Never apply a broad replacement solely because a text fragment matches.

#### 28.2.4 Change Impact Analysis

Before a significant change, generate an impact report containing: -
directly modified files and symbols; - upstream callers and downstream
dependencies; - API and database contract consumers; - UI/native bridge
touchpoints; - affected build targets and tests; - migration,
backward-compatibility and deployment implications; - uncertain or
unindexed dependencies; - suggested validation plan and rollback
checkpoint.

Impact analysis should be conservative. If dependency information is
incomplete, increase the risk rating and widen validation rather than
assuming no impact.

#### 28.2.5 Architecture drift and code health

Periodically detect: - circular dependencies and prohibited dependency
directions; - duplicated business logic and near-duplicate modules; -
unused or unreachable code candidates; - abandoned feature flags and
stale compatibility adapters; - inconsistent API or naming
conventions; - excessive coupling and high-change/high-defect
hotspots; - documentation that conflicts with implementation; -
dependency version divergence and unsupported runtime targets.

Findings are proposals, not automatic deletion instructions. Require
evidence and review before removing code or changing architecture.

### 28.3 Capability Domain 2 --- Advanced Multi-Agent Collaboration

#### 28.3.1 Shared Intelligence Blackboard

Provide a project-scoped shared blackboard with typed records for: -
current project map and verified architecture facts; - active task graph
and assignment claims; - decisions and accepted design constraints; -
API, database and event contracts; - discovered defects and root-cause
hypotheses; - file/symbol leases and pending changes; - test evidence
and release constraints; - unresolved questions and risks.

Every record must carry owner, scope, source evidence, project revision,
created/updated timestamps, confidence, status and expiry/refresh policy
where applicable. The blackboard is not a free-form shared prompt. It is
structured project knowledge with permissions and provenance.

Agents may propose updates, but important records must be validated by
deterministic tools or an authorized decision owner. Conflicting facts
should be marked disputed until reconciled.

#### 28.3.2 Context Handoff Protocol

A handoff package must contain: - task ID, objective and acceptance
criteria; - current status and dependency state; - immutable base
revision and workspace identifier; - files and symbols examined; - files
changed and patch/changeset IDs; - decisions and rationale summaries; -
commands/tools executed and actual receipts; - tests/builds run and
their outcomes; - known failures, uncertainties and blockers; - active
leases and ownership transfer instructions; - next recommended action.

The receiving worker must acknowledge the handoff, verify the base
revision and re-check leases before editing. Handoff must not transfer
credentials or hidden model reasoning.

#### 28.3.3 Agent Negotiation and Decision Records

Agents can propose, challenge and compare approaches. A decision record
should contain: - decision question and scope; - options considered; -
evidence references and assumptions; - compatibility, security,
reliability and cost implications; - objections and unresolved risks; -
decision authority and selected option; - concise rationale and
follow-up tasks.

The Lead agent coordinates decisions within its authority. Deterministic
policy, required review gates and user approvals override model
consensus. A majority vote cannot authorize an otherwise forbidden
action.

#### 28.3.4 Dynamic Expertise Allocation and Task Swarms

The scheduler selects worker roles based on: - required
language/framework skills; - repository familiarity and validated
performance; - task complexity and uncertainty; - current workload and
provider health; - context-window requirements; -
independence/dependency structure; - cost, latency and budget
constraints.

A complex task swarm should have a coordinator, bounded work packages,
explicit ownership, shared contracts, integration checkpoints and a
termination condition. Do not assign multiple workers to the same write
scope unless they work in isolated workspaces and submit independent
patches.

#### 28.3.5 Contract Registry

Maintain versioned contracts for: - HTTP APIs and RPC interfaces; -
database schemas and migrations; - shared TypeScript/Kotlin
interfaces; - Android bridge methods and event payloads; - queue
messages and durable event schemas; - authentication and authorization
boundaries; - storage and file-operation semantics.

Contract changes require compatibility analysis, consumer notification,
migration strategy and contract tests. Breaking changes should use
versioning or a documented coordinated migration; they must not be
hidden behind a silent implementation change.

### 28.4 Capability Domain 3 --- Advanced Editing and Change Management

#### 28.4.1 Multi-file Changeset Model

A complex feature is represented by one parent changeset with one or
more dependent patches. Each patch records: - parent task and
changeset; - worker and isolated workspace; - base commit/content
hashes; - changed paths and symbols; - patch dependencies; -
lease/fencing metadata; - static validation output; - reviewer and test
evidence; - integration result and resulting revision.

A changeset is not complete merely because individual patches apply. The
integrated project must pass the defined acceptance criteria.

#### 28.4.2 Semantic Refactoring Pipeline

For supported languages: 1. Resolve the target symbol and its
references. 2. Confirm the parser/compiler index matches the current
revision. 3. Calculate impact and identify external/public API
boundaries. 4. Generate an AST/LSP-aware transformation. 5. Apply it in
an isolated workspace. 6. Re-index affected files and validate
references/types. 7. Run focused tests and compatibility checks. 8.
Submit a patch with evidence for independent review.

If symbol resolution is ambiguous or the index is stale, stop and
request clarification or refresh the index. Do not guess which symbol to
rename.

#### 28.4.3 Patch Stacking and Three-Way Merge

Support dependent patch stacks where one patch builds on another. Record
parent relationships and base revisions. Use three-way merge against the
common base; do not use last-write-wins for source code.

When an upstream patch changes: - identify dependent patches; -
determine whether they can be safely rebased; - rerun semantic
validation after rebase; - reject stale hunks or changed assumptions; -
request worker repair when automatic rebase is unsafe.

#### 28.4.4 Edit Transaction Manager

The Edit Transaction Manager coordinates the complete integration
lifecycle: 1. Freeze the intended changeset manifest and base revision.
2. Verify all required patches, leases and ownership. 3. Validate path
scope, file hashes, generated-file policy and patch integrity. 4. Apply
patches to a staging integration workspace. 5. Run formatting, syntax,
type, static and contract checks. 6. Run independent review and required
tests. 7. Prepare an integration candidate and checkpoint. 8. Promote
the candidate through the repository's supported Git operation. 9.
Record resulting commit/revision and verification evidence. 10. If
promotion or validation fails, preserve the failed candidate and restore
the previous known-good state.

Git does not guarantee a transaction across a repository, database,
remote deployment and external services. Use staged promotion and
compensating recovery for cross-system operations. Never describe a
multi-system sequence as globally atomic.

#### 28.4.5 Risk-Based Change Policy

Compute risk from: - number and criticality of files/symbols; - public
API or schema impact; - permission/authentication/storage/native code
impact; - migration and backward-compatibility complexity; - test
coverage and uncertainty; - size of the patch and dependency fan-out; -
historical failure patterns.

Risk tiers determine review depth, test breadth and approval needs.
Critical security, signing, destructive data, production deployment and
irreversible actions require explicit human approval under policy.

#### 28.4.6 Checkpoints and Recovery

Create checkpoints before high-risk changes and after verified
milestones. Keep rejected patches for audit and learning; do not
silently discard them. Rollback should restore the last known-good
repository state, while database or external side effects require
explicit compensating procedures and verified backups.

### 28.5 Capability Domain 4 --- Reliable Communication and Connectivity

#### 28.5.1 Multi-transport design

Use transport according to purpose: - WebSocket for interactive
bidirectional sessions when required; - Server-Sent Events for live
one-way event updates; - REST for snapshots, commands, pagination and
recovery; - durable queues/message bus for agent-to-agent delivery and
asynchronous work; - transactional outbox for publishing committed state
changes reliably.

No single socket or browser session may be the source of truth. Durable
backend records are authoritative.

#### 28.5.2 Message lifecycle and delivery

Use explicit states:
`created -> persisted -> queued -> delivered -> acknowledged -> processed`

Failure states include retrying, expired, rejected, dead-lettered and
cancelled. Delivery acknowledgement is distinct from successful
processing. Every message carries message ID, conversation/task
correlation, sender/recipient scope, schema version, idempotency key,
creation time, expiry/priority and payload reference.

Use at-least-once delivery with idempotent consumers. Do not promise
exactly-once network delivery. Prevent duplicate effects by recording
idempotency receipts at the operation boundary.

#### 28.5.3 Connection Recovery Manager

Handle: - client internet loss and reconnect; - backend restart and
deployment; - provider timeout, rate limit and outage; - expired
credentials or authorization; - worker crash and lease expiry; - queue
backlog and message retry; - duplicate or out-of-order event delivery; -
partial tool execution and uncertain outcomes.

On reconnect, resume from the last acknowledged cursor, replay missed
events and deduplicate. If retention has expired, fetch a new snapshot
and visibly disclose the history gap.

#### 28.5.4 Provider Failover and Capability Routing

Provider selection must consider model capability, context limits, tool
support, structured-output reliability, latency, availability, cost,
data policy and task risk.

Failover process: 1. Detect provider/model failure and classify it. 2.
Stop new assignments to unhealthy capacity. 3. Preserve task state and
last verified checkpoint. 4. Select a compatible provider/model under
policy. 5. create a handoff with relevant context and schemas; 6. resume
only idempotent or safely checkpointed work; 7. record provider switch
and any degraded capability.

Do not automatically replay a tool action after an ambiguous timeout.
First query its receipt/idempotency status.

#### 28.5.5 Shared Context Versioning

Every worker records the project revision and contract versions used for
its analysis. When source or contracts change, mark affected context
stale. Before accepting a patch, verify its base revision, lease and
impacted contract versions. Refresh only affected context where
possible.

#### 28.5.6 Communication Priority and Backpressure

Prioritize critical safety/corruption events, blocked dependencies and
integration conflicts above routine progress chatter. Coalesce
repetitive progress updates, but never coalesce distinct decisions, tool
receipts or audit events.

Apply bounded queues, per-agent quotas, retry budgets and dead-letter
handling. A slow subscriber or War Room browser must never block task
execution or durable message processing.

### 28.6 Capability Domain 5 --- Autonomous Quality and Verification

#### 28.6.1 Continuous Regression Intelligence

Map changed symbols/files to affected tests using dependency graph,
coverage data and test metadata. Run focused tests early, then broader
regression suites based on risk. If mapping is incomplete or confidence
is low, widen the test scope.

#### 28.6.2 Build Failure Investigator

The investigator should: - ingest exact build command, environment
metadata and full logs; - classify failure type (source, dependency,
configuration, environment, network, signing, test or infrastructure); -
identify the earliest causal error rather than only the final cascade; -
link errors to source symbols, recent changes and dependency versions; -
propose hypotheses with evidence and confidence; - request targeted
research or specialist workers; - create a minimal repair patch; - rerun
the original failing command and relevant regression tests.

A suggested fix is not verified until the actual command succeeds in a
recorded environment.

#### 28.6.3 Test Generation Engine

Generate candidate unit, integration, contract, UI and regression tests
from acceptance criteria, uncovered branches, bug history and edge
cases. Generated tests require review for correctness and meaningful
assertions. Avoid tests that merely mirror implementation or pass
without checking behavior.

#### 28.6.4 Cross-Platform Compatibility

For REA's supported targets, validate relevant combinations of browser,
backend, Android/Capacitor, Kotlin/native bridges, OS/API levels and
device capabilities. Maintain a declared support matrix; do not claim
coverage for devices or environments not actually tested.

#### 28.6.5 Dependency and Supply-Chain Monitoring

Track direct and transitive dependencies, lockfiles, advisories, license
constraints, provenance and upgrade compatibility. Report risk and
propose updates. Do not automatically upgrade major dependencies or
alter signing/release infrastructure without review and appropriate
approval.

#### 28.6.6 Runtime Evidence Collection

Collect authorized logs, crash reports, test artifacts, performance
traces and device diagnostics. Redact secrets and personal data. Tie
each artifact to run ID, revision, environment and timestamp. Runtime
evidence must be reproducible where possible.

#### 28.6.7 Release Readiness Evaluator

Evaluate required checks such as: - successful required builds; - test
and regression status; - dependency/security review; - migration and
backup readiness; - permissions and privacy review; - signing and
artifact provenance; - supported-device validation; - release notes and
rollback plan; - unresolved blocker list.

The evaluator returns GO, CONDITIONAL or NO-GO with evidence. It cannot
convert missing evidence into a pass.

#### 28.6.8 Regression Memory

Store verified failure signatures, root causes, affected versions,
actual remedies and test evidence. Similarity matches are hypotheses,
not automatic fixes. A prior solution must be revalidated against the
current revision and environment.

### 28.7 Capability Domain 6 --- Advanced Workforce Management

#### 28.7.1 Workload Balancing

Schedule by task priority, dependency critical path, worker capability,
active load, provider health, context requirements, cost and deadlines.
Avoid starving low-priority tasks indefinitely; use fairness and aging.

#### 28.7.2 Worker Health and Stall Detection

Track heartbeats, progress events, lease renewal, tool latency, repeated
errors and lack of state transitions. A long-running task is not
automatically stalled; use task-specific expected progress and timeout
policies.

#### 28.7.3 Safe Task Recovery

On worker failure: 1. Mark worker unhealthy. 2. stop accepting its new
work; 3. expire or revoke its lease with a fencing-token increment; 4.
inspect durable task state and tool receipts; 5. preserve workspace and
logs for diagnosis; 6. determine whether work is resumable, needs rebase
or must be discarded; 7. reassign only after stale writes are fenced
out; 8. record recovery decision and resulting state.

#### 28.7.4 Context Compression and Handoff

Summarize task context into structured facts, decisions, evidence and
open questions. Keep links to original records and artifacts. Do not
compress away constraints, failure details, approval state or revision
identity. The receiving worker can retrieve original evidence on demand.

#### 28.7.5 Budget and Resource Optimizer

Track per-task, worker, project and provider budgets. Estimate
token/tool cost, latency and compute requirements. Use smaller/cheaper
models for suitable low-risk tasks and stronger models for complex
reasoning or review when policy permits. Enforce hard caps and
stop/replan when exhausted.

#### 28.7.6 Priority and Complexity Estimation

Estimate complexity using dependency count, uncertainty, language
diversity, affected components, test burden and risk. Treat estimates as
planning aids; revise after discovery. Users can override priorities,
and the scheduler must recompute downstream plans without corrupting
active work.

#### 28.7.7 Capability Registry and Performance Evidence

Maintain declared model capabilities and measured task outcomes. Track
success rate, review rejection, rework, latency, cost and supported
tools by task category. Avoid simplistic global rankings; performance
must be evaluated by task type and evidence quality.

#### 28.7.8 Bottleneck Detection and Forecasting

Identify queues, providers, integration owners, tests or shared
resources that constrain throughput. Forecast workload and budget ranges
with uncertainty. Recommendations may include splitting tasks, adding
temporary workers, changing model routes or reducing concurrency.

### 28.8 Capability Domain 7 --- Autonomous Project Memory

#### 28.8.1 Memory layers

Maintain distinct but linked memory classes: 1. **Project memory:**
repository structure, stack, supported platforms and architectural
boundaries. 2. **Technical memory:** APIs, contracts, implementation
patterns, dependencies and verified design decisions. 3. **Task
memory:** objectives, progress, handoffs, blockers, evidence and
unfinished work. 4. **Failure memory:** failure signatures, root causes,
rejected approaches and verified fixes. 5. **Operational memory:**
provider reliability, worker outcomes, test history, integration and
release results.

#### 28.8.2 Memory record schema

Each memory record includes: - stable memory ID and project scope; -
category and structured content; - source record/evidence references; -
author/validator; - repository revision and contract version; -
confidence and verification status; - created, updated and
last-validated timestamps; - expiry or revalidation trigger; -
sensitivity/visibility classification; - supersedes/superseded-by
relationships.

#### 28.8.3 Memory write and retrieval rules

Agents may propose memories, but only verified evidence or an authorized
review process can mark a technical fact as confirmed. Retrieval should
be relevance-, scope- and revision-aware. Do not inject the entire
project memory into every prompt; retrieve the smallest useful context
and link supporting artifacts.

When source code changes, invalidate or mark affected memories stale.
Never silently treat stale decisions as current truth. Conflicting
memories must be reconciled or surfaced as disputed.

#### 28.8.4 Memory hygiene and privacy

Support deduplication, archival, retention and project-scoped deletion
policies. Do not store provider secrets, passwords, signing keys or
unrelated personal data. Keep cross-project memory isolated unless
explicit user authorization and a safe reusable abstraction exist.

### 28.9 Capability Domain 8 --- Unified Engineering Platform Architecture

#### 28.9.1 System composition

The complete platform consists of: - **Human supervision:** AI War Room,
approvals, mission controls and reporting. - **Orchestration:** five
core agents, specialist profiles, floating workers, swarms and
scheduler. - **Shared intelligence:** repository graph, contract
registry, blackboard and project memory. - **Communication:** durable
message bus, event stream, outbox, replay and provider routing. -
**Engineering execution:** semantic editing, isolated workspaces, patch
manager and integration manager. - **Quality:** review, tests, build
investigation, runtime evidence and release readiness. - **Deterministic
foundation:** persistence, authorization, policy, leases, idempotency,
audit, budgets and recovery.

#### 28.9.2 Authority boundaries

AI agents recommend and perform bounded work. Deterministic backend
services enforce: - identity and authorization; - task state
transitions; - message delivery receipts; - file/symbol leases and
fencing; - approval requirements; - tool policy and idempotency; -
budget limits; - changeset validation and integration; - audit and
retention.

The Lead agent is a coordinator, not a security boundary. A model cannot
grant itself permissions or bypass a server-enforced gate.

#### 28.9.3 Shared identity and traceability

Every task, agent run, message, tool receipt, patch, decision, approval,
test and event must carry stable project/run/task correlation IDs where
applicable. Preserve existing identifiers and histories. New schema/API
fields should be backward-compatible or migrated with an explicit
compatibility plan.

#### 28.9.4 Observability and operations

Provide structured logs, metrics and traces across scheduler, workers,
provider calls, queues, repository tools and integration. Propagate
correlation IDs across service boundaries. Monitor queue depth, event
lag, lease expiry, retries, provider error rates, patch rejection, test
duration and recovery outcomes.

### 28.10 Capability Domain 9 --- Implementation Sequencing and Optimization

This domain turns the feature set into a dependency-aware program rather
than an instruction to build everything at once.

#### 28.10.1 Recommended dependency order

**Foundation A --- Audit and invariants** - Audit current repository and
architecture. - Map existing task, message, worker, tool, changeset,
review, test, memory and event systems. - Record current API/schema
compatibility constraints. - Define invariants, threat model, data
retention and migration strategy.

**Foundation B --- Durable coordination** - Shared task registry and
task claims. - Message bus, outbox, acknowledgements and idempotency. -
Project revision identity and context versioning. - Leases, fencing
tokens and worker recovery.

**Foundation C --- Repository intelligence** - Incremental
multi-language indexing. - Symbol/dependency graph. - Contract
registry. - Change-impact analysis and architecture drift reports.

**Foundation D --- Safe editing** - Isolated workspaces. - Semantic
editing adapters. - Patch/changeset model and stacking. - Edit
Transaction Manager, checkpoints and controlled integration.

**Foundation E --- Verification** - Test impact mapping and test
generation. - Build Failure Investigator. - Runtime evidence and
regression memory. - Release readiness evaluation.

**Foundation F --- Workforce optimization and memory** - Dynamic
expertise allocation. - Worker health, budget and bottleneck
optimization. - Layered project memory and stale-context invalidation.

**Foundation G --- User supervision** - Unified War Room panels and
event replay. - Human messaging, approvals and safe controls. - Project
Mission Mode with checkpoints and reports.

This sequence is a dependency guide, not permission to rewrite existing
systems. If an audited REA component already satisfies a requirement,
reuse and test it instead of duplicating it.

#### 28.10.2 Feature flags and rollout

Introduce each capability behind a project- or environment-scoped
feature flag. Start in read-only or advisory mode, compare results with
existing workflows, then enable bounded execution. Preserve rollback and
fallback paths. Do not enable autonomous production deployment by
default.

#### 28.10.3 Operational service-level objectives

Define measurable targets only after baseline measurements. Track: -
durable message persistence and delivery lag; - event replay
completeness; - task scheduling delay; - stale lease rejection; - patch
conflict/rejection rate; - indexing freshness and graph coverage; -
test/build turnaround time; - recovery time after worker/provider
failure; - War Room update lag; - cost per verified task.

Do not invent numeric targets before load testing and production-like
measurements.

### 28.11 Capability Domain 10 --- Project Mission Mode

#### 28.11.1 Mission concept

Project Mission Mode allows the user to describe a high-level objective,
such as auditing and reconstructing an Android application, implementing
a major subsystem, stabilizing a backend or preparing a release.

Mission Mode converts that objective into a controlled, inspectable
program of work. It is not an unrestricted autonomous shell or an
unlimited self-modifying agent.

#### 28.11.2 Mission creation

A mission record includes: - user objective and project scope; - success
criteria and explicit non-goals; - target branch/revision; - supported
environments; - budget, concurrency and time constraints; - approval
boundaries; - data/security restrictions; - deliverables and reporting
format; - stop conditions and rollback expectations.

If essential requirements are ambiguous, the Lead asks the user before
committing to irreversible design assumptions.

#### 28.11.3 Mission lifecycle

1.  **Intake:** clarify objective, scope, constraints and acceptance
    criteria.
2.  **Discovery:** inspect repository, environment and existing
    evidence.
3.  **Audit:** establish baseline, known defects and missing
    capabilities.
4.  **Planning:** produce architecture decisions, milestones and
    dependency graph.
5.  **Approval:** request user approval for high-impact scope, budget or
    design choices.
6.  **Execution:** schedule bounded tasks and temporary swarms.
7.  **Coordination:** track dependencies, shared contracts, handoffs and
    conflicts.
8.  **Verification:** require review, tests, builds and evidence.
9.  **Replanning:** adapt when discoveries, failures or priorities
    change.
10. **Delivery:** provide changeset/revision, evidence, limitations,
    unresolved risks and next steps.

#### 28.11.4 Mission checkpoints and user control

The user can: - inspect plan and current state; - approve or reject
milestone proposals; - change priorities or budget; - pause new work; -
request a safe checkpoint pause; - cancel a task or mission; - require
manual approval for selected action categories; - resume from the last
verified checkpoint.

Pausing a mission stops new claims and requests active workers to stop
at safe checkpoints. It does not interrupt non-atomic operations without
recovery handling.

#### 28.11.5 Mission replanning

When a task fails or new information changes the plan: - preserve
completed verified work; - identify invalidated assumptions and
dependent tasks; - recalculate critical path and resource needs; - avoid
repeating completed work; - request approval if scope, budget or risk
materially increases; - version the plan and explain the reason for
change.

#### 28.11.6 Mission completion report

The final report must contain: - original objective and acceptance
criteria; - milestones completed and incomplete; - repository revision
and changesets; - files/modules changed; - test/build commands and
actual results; - runtime/device/environment evidence; - approvals and
key decisions; - known limitations and unresolved risks; -
rollback/checkpoint information; - explicit GO/CONDITIONAL/NO-GO release
assessment where relevant.

A mission is not complete because agents say they finished. Completion
requires acceptance criteria and evidence.

### 28.12 Cross-domain workflows

#### Workflow A --- Large cross-platform feature

1.  Mission Mode records requirements and baseline revision.
2.  Repository intelligence maps UI, API, database and native
    dependencies.
3.  Change impact analysis identifies affected contracts and tests.
4.  Lead creates a dependency graph and allocates specialists.
5.  Blackboard and contract registry publish shared constraints.
6.  Workers edit in isolated workspaces using semantic tools where
    supported.
7.  Context handoffs and change notifications keep dependent agents
    synchronized.
8.  Edit Transaction Manager integrates compatible patches.
9.  Reviewer and Testing validate the complete changeset.
10. War Room presents evidence, approvals and final revision.

#### Workflow B --- Complex build failure

1.  Build receipt and logs are attached to a task.
2.  Build Failure Investigator identifies the earliest causal error.
3.  Repository graph maps the error to changed files and dependencies.
4.  Research checks version/toolchain compatibility.
5.  Developer prepares a minimal isolated patch.
6.  Reviewer checks scope and regression risk.
7.  Testing reruns the exact failed command and targeted tests.
8.  Failure Memory records the verified cause and remedy.
9.  War Room displays the evidence and outcome.

#### Workflow C --- Provider outage during a mission

1.  Provider health monitor detects outage or repeated timeout.
2.  Scheduler stops new assignments to unhealthy capacity.
3.  Active tasks are classified as safely resumable, uncertain or
    failed.
4.  Tool receipts are checked before any retry.
5.  Compatible provider is selected under policy.
6.  Handoff package transfers task state and revision context.
7.  Worker resumes from verified checkpoint.
8.  War Room records provider switch, delays and any tasks needing user
    action.

#### Workflow D --- Conflicting patches

1.  Integration detects overlapping paths/symbols or stale base
    revision.
2.  Both patches remain preserved in isolated workspaces.
3.  Leases and fencing tokens identify the valid ownership state.
4.  Scheduler pauses conflicting integration and notifies affected
    agents.
5.  Lead splits the task, selects an owner or requests a coordinated
    redesign.
6.  Rebased patches undergo semantic validation and full required
    review/tests.
7.  Only the accepted changeset is integrated; rejected patches remain
    auditable.

### 28.13 Cross-domain acceptance tests

1.  A source change updates only affected graph nodes and marks
    dependent context stale.
2.  A symbol rename updates verified references and refuses ambiguous
    resolution.
3.  An unindexed language/file is clearly marked as incomplete rather
    than falsely understood.
4.  A blackboard fact includes provenance and becomes stale after its
    source revision changes.
5.  A receiving worker rejects a handoff whose base revision or lease is
    invalid.
6.  Two agents proposing incompatible API changes trigger a contract
    conflict before integration.
7.  A provider outage transfers only resumable work and checks tool
    receipts before retry.
8.  Duplicate message delivery does not duplicate task transitions or
    external side effects.
9.  A multi-file patch stack rebases safely or is rejected without
    overwriting another worker's changes.
10. An integration failure preserves the previous known-good revision
    and the failed candidate.
11. A generated test with no meaningful assertion is rejected during
    review.
12. A build investigator identifies and cites the earliest causal error
    in a known cascading failure.
13. A release evaluator returns NO-GO when mandatory evidence is
    missing.
14. A worker crash expires its lease and fences out late writes before
    reassignment.
15. Stale memory is excluded from authoritative context or explicitly
    labeled stale.
16. Budget exhaustion stops or replans work without silently exceeding
    configured limits.
17. A mission pause prevents new task claims and waits for safe worker
    checkpoints.
18. A user scope/budget change creates a versioned plan update and
    approval if required.
19. A mission completion report links every claimed result to actual
    revision/test/build evidence.
20. A user without project access cannot inspect mission, graph, memory,
    events or artifacts.
21. War Room disconnection does not stop backend execution; reconnect
    replays authorized events.
22. A high-risk code change triggers the configured review and approval
    gates.
23. A breaking contract change is blocked until consumers and migration
    plan are addressed.
24. A task marked complete without required evidence remains unverified.
25. A full repository rescan reconciles incremental index drift without
    changing source files.

### 28.14 Definition of done for the Advanced Engineering Ecosystem

The ecosystem is ready for production rollout only when: - repository
intelligence has measurable coverage and provenance; - semantic editing
is enabled only for supported language adapters; - shared coordination
and communication survive restarts and reconnects; - leases, fencing and
isolated workspaces prevent stale concurrent writes; - changesets are
independently reviewed and verified; - provider failover does not
duplicate non-idempotent actions; - memory is revision-aware, scoped and
auditable; - Mission Mode has budgets, checkpoints, approvals and stop
conditions; - War Room views real backend records and respects
authorization; - recovery, performance, privacy and compatibility tests
pass; - feature flags, migrations, rollback and operational
documentation are complete.

### 28.15 Final architecture rule

REA should scale through stronger shared intelligence, deterministic
coordination, reusable specialist capabilities and safe execution---not
by multiplying permanent agents without a clear need.

The ten domains form one connected engineering platform. They must share
project identity, revision context, contracts, event history,
authorization and evidence. No domain may bypass the task graph, message
protocol, file leases, changeset pipeline, review gates or user approval
boundaries.

## 29. Unified REA AI War Room --- Live Command, Communication and Supervision

### 29.1 Purpose

The AI War Room is the human-facing command center for the complete
workforce. It combines real agent communication with operational
activity so the user can understand what the workforce is doing, why it
is doing it, what has changed and what needs attention.

It is an observability and supervision interface, not a second
orchestrator or an alternate code-editing path. It must reuse the
authoritative task, message, tool receipt, approval, changeset, review,
test, audit and worker-health systems defined elsewhere in this
specification.

The War Room must show actual persisted backend events. Never generate
fake messages, simulated tool calls, invented progress, fake agent
presence or synthetic success states.

### 29.2 Main panels

1.  **Live Activity Feed:** chronological, searchable events across the
    project.
2.  **Conversations:** direct and group agent messages, user-to-agent
    messages, replies, questions, proposals, objections and resolutions.
3.  **Workforce Map:** core agents, specialist instances, floating
    workers, scheduler and their real current states.
4.  **Task Board and Dependency Graph:** assignment, ownership,
    dependencies, progress, blocked work, handoffs and completion.
5.  **Tool Activity:** requests, authorization, execution, receipts,
    results, retries and failures.
6.  **Code Changes:** changed paths, symbols, diffs, base revisions,
    leases, patch validation, review and integration outcomes.
7.  **Decision Log:** proposals, evidence, objections, alternatives,
    decision owner and final rationale summary.
8.  **Approvals and Human Intervention:** pending approvals and safe
    pause, cancel, reassign and review actions.
9.  **Health and Recovery:** worker heartbeats, queue depth, provider
    health, expired leases, dead letters and recovery.
10. **Analytics:** task throughput, message volume, event lag,
    review/test outcomes, conflict rate and cost.

Desktop may use resizable panels. Mobile should use a clear
tabbed/stacked layout with urgent blockers and pending approvals easy to
reach.

### 29.3 Live activity event model

Every displayed event must link to its authoritative source record and
include: - immutable `event_id` and schema version; - project and
authorization scope; - event type, actor and timestamp; - run, task,
conversation and correlation IDs where relevant; - causation ID and
aggregate sequence/cursor; - source record type and ID; -
visibility/sensitivity classification; - concise display summary and
structured payload/artifact reference.

Events are append-only. Corrections use superseding or compensating
events. Large logs, diffs and tool outputs are separately permissioned
artifacts, not unlimited inline event payloads.

### 29.4 Conversation viewer and messaging

Users can inspect direct/group conversations, filter by agent/task/date,
search messages, follow reply chains and navigate to related tasks or
evidence. Each message shows sender, recipients, time, delivery state
and processing state.

Authorized users can message one agent, selected agents or a task team;
ask for a published decision explanation; request a status report; and
mark a thread for follow-up.

Human messages use the same durable message bus and authorization checks
as agent messages. A message cannot itself approve a privileged action
or execute a tool. Requests for privileged operations must enter the
appropriate approval/action workflow.

Show agent-authored communications, concise published rationale
summaries and supporting evidence. Do not expose hidden
chain-of-thought, credentials or private internal reasoning.

### 29.5 Workforce map and real presence

Show permanent core identities, specialist role profiles, active worker
instances, floating workers and orchestration services as distinct node
types. Presence states include idle, queued, working, waiting, blocked,
reviewing, testing, recovering, failed and offline.

A communication edge appears only when a real message exists. Selecting
a node opens its task list, active leases, recent conversations, tool
receipts, provider health, budget and errors. Display last heartbeat and
data freshness; do not imply live presence from stale records.

### 29.6 Task, tool and code traceability

Every task transition is visible with actor and timestamp. Tool calls
are shown through their full
request/authorization/execution/receipt/result lifecycle; a request
alone is never displayed as success.

Every code-change entry links to base revision, patch/changeset, worker
workspace, changed paths/symbols, lease state, validation, independent
review, test evidence, integration revision and checkpoint. The War Room
cannot bypass isolated workspaces, file leases, patch validation,
approvals or integration gates.

### 29.7 Decisions and disagreements

Show proposals, evidence, objections, alternative options, decision
authority, concise rationale, unresolved risks and follow-up tasks.
Disagreement is not automatically failure; preserve dissent and
evidence. Lead or the designated authority resolves normal technical
disputes. Deterministic policy and human approval requirements cannot be
overridden by agent consensus.

### 29.8 Human intervention controls

Provide: - send message or request explanation; - request status
report; - pause new claims for a worker; - request a cooperative pause
at a safe checkpoint; - cancel supported tasks; - reassign only after
lease/fencing recovery; - approve, reject or defer scoped approvals; -
accept or reject changesets through the normal integration workflow; -
retry only after idempotency and uncertain execution state are checked.

Privileged actions require server-side authorization, confirmation where
appropriate and an immutable audit receipt. A pause must not interrupt a
non-atomic write; workers stop at a safe checkpoint. Unresponsive
workers must be fenced before reassignment.

### 29.9 Alerts and notifications

Create configurable, deduplicated alerts for blocked tasks, repeated
provider/tool failures, stale patch rejection, lease expiry, worker
crash, pending approval, failed tests/builds, rollback, queue saturation
and budget thresholds.

Severity should distinguish informational, warning, error and critical.
Acknowledging an alert is not the same as resolving its cause. Repeated
occurrences should update or group an alert instead of flooding the
feed.

### 29.10 Live transport, replay and reconnect

Use WebSocket or SSE for live delivery as appropriate, REST for
snapshots/pagination/recovery, and the durable event store/message bus
as authority.

Connection procedure: 1. Fetch an authorized snapshot and high-watermark
cursor. 2. Subscribe after that cursor. 3. Deduplicate by event ID and
aggregate sequence. 4. Detect gaps and request replay. 5. Replay missed
events before resuming live mode. 6. If retention has expired, fetch a
fresh snapshot and display a history-gap notice.

Pausing visual auto-scroll must not pause agents. Disconnection of the
War Room must not stop backend execution. Slow subscribers must use
bounded buffers and cannot block workforce operations.

### 29.11 Suggested API surface

Audit current routes first and reuse existing APIs. Add only missing
capabilities, adapting naming conventions: -
`GET /api/projects/:projectId/war-room/snapshot` -
`GET /api/projects/:projectId/war-room/events?after=<cursor>&limit=<n>` -
`GET /api/projects/:projectId/conversations` -
`GET /api/conversations/:conversationId/messages` -
`POST /api/conversations/:conversationId/messages` -
`GET /api/projects/:projectId/agents/presence` -
`GET /api/projects/:projectId/war-room/metrics` - authorized live event
stream endpoint.

Use transactional outbox publication where required so committed state
changes cannot be lost between database commit and event broadcast.
Event consumers must be idempotent. Preserve current IDs, routes and
history with backward-compatible migrations.

### 29.12 Privacy, authorization and audit

Enforce project membership and role permissions on snapshots, streams,
search, replay, exports, conversations and artifacts. Redact secrets,
tokens, passwords, signing material, private environment values and
unnecessary personal data.

Record all user interventions, approvals, rejections, cancellations,
reassignments and changeset decisions with actor, scope, timestamp,
reason when supplied and resulting receipt. Never expose unrestricted
raw prompts or hidden reasoning.

### 29.13 War Room acceptance tests

1.  A real agent message appears once and links to the correct
    conversation and task.
2.  Duplicate event delivery does not duplicate feed entries or
    analytics.
3.  Reconnect replays missed events and discloses expired-history gaps.
4.  Task transitions show the correct actor and timestamps.
5.  Tool requests remain pending until an actual receipt confirms
    outcome.
6.  Failed tool calls are never rendered as successful.
7.  Changeset details link to correct base revision, review, tests and
    integration result.
8.  A rejected stale patch is never displayed as integrated.
9.  User approval creates an immutable scoped receipt.
10. Unauthorized users cannot access snapshots, events, messages,
    artifacts or replay.
11. Secrets are redacted from detail views, search and exports.
12. A slow subscriber does not delay agents or create unbounded
    buffering.
13. Worker crash/lease expiry is visible before reassignment.
14. Pausing the feed does not pause agents; worker pause uses a separate
    explicit control.
15. Human messages cannot bypass approval or tool policy.
16. Unpublished internal reasoning is not exposed.
17. An inactive project shows no invented messages or activity.
18. Mobile layout exposes urgent blockers and pending approvals.
19. Export includes only authorized and redacted artifacts.
20. War Room outage does not stop the workforce.

### 29.14 Definition of done

The War Room is complete only when all required event types map to real
source records; durable persistence, replay, deduplication and
authorization pass; all panels use actual backend data; human controls
use existing permission/approval systems; code/tool views cannot bypass
execution gates; privacy and recovery tests pass; and mobile, load and
reconnect behavior are validated.

### 29.15 Final War Room design rule

One workforce, one authoritative task and changeset system, one durable
communication/event foundation and one unified War Room. The War Room
observes and supervises the workforce; it does not become a competing
orchestrator, second source of truth or alternate code-editing channel.
