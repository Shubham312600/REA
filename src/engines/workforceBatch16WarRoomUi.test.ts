import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  filterWarRoomEvents,
  filterWarRoomTasks,
  formatRelativeAge,
  type WarRoomEventClient,
  type WarRoomTaskNodeClient,
} from '../features/ai/multiAgent/warRoomClient.ts';

describe('Batch 16 — War Room UI Part 1 Client Helpers (Panels 1–4)', () => {
  it('formats relative heartbeat/event timestamps honestly', () => {
    const now = Date.parse('2026-12-29T12:00:00.000Z');
    assert.equal(formatRelativeAge(null, now), 'Never');
    assert.equal(formatRelativeAge('not-a-date', now), 'Unknown');
    assert.equal(formatRelativeAge(new Date(now - 2_000).toISOString(), now), 'Just now');
    assert.equal(formatRelativeAge(new Date(now - 45_000).toISOString(), now), '45s ago');
    assert.equal(formatRelativeAge(new Date(now - 180_000).toISOString(), now), '3m ago');
    assert.equal(formatRelativeAge(new Date(now - 7_200_000).toISOString(), now), '2h ago');
  });

  it('filters live activity events by eventType and search query', () => {
    const events: WarRoomEventClient[] = [
      {
        eventId: 'evt_1',
        seq: 1,
        cursor: '1:evt_1',
        ownerId: 'owner-1',
        projectId: 'proj-1',
        runId: 'run-1',
        taskId: 't_auth',
        eventType: 'MISSION_CREATED',
        payload: { goal: 'Audit auth module' },
        deliveryStatus: 'published',
        createdAt: '2026-12-29T12:00:00.000Z',
      },
      {
        eventId: 'evt_2',
        seq: 2,
        cursor: '2:evt_2',
        ownerId: 'owner-1',
        projectId: 'proj-1',
        runId: 'run-1',
        taskId: 't_ui',
        eventType: 'TASK_UPDATED',
        payload: { summary: 'Layout polish complete' },
        deliveryStatus: 'published',
        createdAt: '2026-12-29T12:01:00.000Z',
      },
    ];

    assert.equal(filterWarRoomEvents(events, '', 'all').length, 2);
    assert.equal(filterWarRoomEvents(events, '', 'MISSION_CREATED').length, 1);
    assert.equal(filterWarRoomEvents(events, 'auth', 'all')[0]?.eventId, 'evt_1');
    assert.equal(filterWarRoomEvents(events, 'layout', 'TASK_UPDATED')[0]?.eventId, 'evt_2');
    assert.equal(filterWarRoomEvents(events, 'missing', 'all').length, 0);
  });

  it('filters task board entries by status and keyword', () => {
    const tasks: WarRoomTaskNodeClient[] = [
      {
        taskId: 't_1',
        runId: 'run-1',
        parentTaskId: null,
        title: 'Scan repository dependencies',
        assignedRoleId: 'repo_architect',
        status: 'RUNNING',
        dependsOn: [],
      },
      {
        taskId: 't_2',
        runId: 'run-1',
        parentTaskId: 't_1',
        title: 'Verify lease fencing tokens',
        assignedRoleId: 'qa_engineer',
        status: 'BLOCKED',
        dependsOn: ['t_1'],
      },
    ];

    assert.equal(filterWarRoomTasks(tasks, '', 'all').length, 2);
    assert.equal(filterWarRoomTasks(tasks, '', 'BLOCKED')[0]?.taskId, 't_2');
    assert.equal(filterWarRoomTasks(tasks, 'repo_architect', 'all')[0]?.taskId, 't_1');
    assert.equal(filterWarRoomTasks(tasks, 'fencing', 'RUNNING').length, 0);
  });
});
