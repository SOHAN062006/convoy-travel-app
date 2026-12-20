import test from 'node:test';
import assert from 'node:assert/strict';
import { InMemoryTripRepository, signupTestUser, startTestServer } from './testHelpers.ts';

test('POST /api/trips creates a trip and assigns creator as owner', async () => {
  const srv = await startTestServer();
  try {
    const owner = await signupTestUser(srv.baseUrl, 'owner@example.com', 'Password123!', 'Owner');
    const res = await fetch(`${srv.baseUrl}/api/trips`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${owner.token}`,
      },
      body: JSON.stringify({ name: 'Big Sur Weekend', description: 'Three cars heading south' }),
    });

    assert.equal(res.status, 201);
    const body = (await res.json()) as {
      trip: { id: string; name: string; ownerId: string; joinCode: string; status: string };
    };
    assert.equal(body.trip.name, 'Big Sur Weekend');
    assert.equal(body.trip.ownerId, owner.user.id);
    assert.equal(body.trip.status, 'active');
    assert.equal(body.trip.joinCode.length, 8);

    const detailRes = await fetch(`${srv.baseUrl}/api/trips/${body.trip.id}`, {
      headers: { Authorization: `Bearer ${owner.token}` },
    });
    assert.equal(detailRes.status, 200);
    const detail = (await detailRes.json()) as {
      trip: { members: Array<{ userId: string; role: string }> };
    };
    assert.equal(detail.trip.members.length, 1);
    assert.equal(detail.trip.members[0].userId, owner.user.id);
    assert.equal(detail.trip.members[0].role, 'owner');
    assert.equal(srv.events[0]?.type, 'trip:created');
  } finally {
    await srv.close();
  }
});

test('POST /api/trips fails when unauthenticated or given invalid input', async () => {
  const srv = await startTestServer();
  try {
    const unauthRes = await fetch(`${srv.baseUrl}/api/trips`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Road Trip' }),
    });
    assert.equal(unauthRes.status, 401);

    const user = await signupTestUser(srv.baseUrl, 'badtrip@example.com');
    const badRes = await fetch(`${srv.baseUrl}/api/trips`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${user.token}`,
      },
      body: JSON.stringify({ name: '   ', ownerId: user.user.id }),
    });
    assert.equal(badRes.status, 400);
  } finally {
    await srv.close();
  }
});

test('POST /api/trips/join adds member case-insensitively and rejects duplicate or invalid join codes', async () => {
  const srv = await startTestServer();
  try {
    const owner = await signupTestUser(srv.baseUrl, 'lead@example.com');
    const member = await signupTestUser(srv.baseUrl, 'car2@example.com');

    const createRes = await fetch(`${srv.baseUrl}/api/trips`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${owner.token}`,
      },
      body: JSON.stringify({ name: 'Desert Run' }),
    });
    const { trip } = (await createRes.json()) as { trip: { id: string; joinCode: string } };

    // Happy path (lowercase + padded code normalized server-side)
    const joinRes = await fetch(`${srv.baseUrl}/api/trips/join`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${member.token}`,
      },
      body: JSON.stringify({ joinCode: `  ${trip.joinCode.toLowerCase()} ` }),
    });
    assert.equal(joinRes.status, 200);
    const joinBody = (await joinRes.json()) as {
      trip: { id: string };
      membership: { role: string };
    };
    assert.equal(joinBody.trip.id, trip.id);
    assert.equal(joinBody.membership.role, 'member');

    // Failure: duplicate join returns 409
    const dupRes = await fetch(`${srv.baseUrl}/api/trips/join`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${member.token}`,
      },
      body: JSON.stringify({ joinCode: trip.joinCode }),
    });
    assert.equal(dupRes.status, 409);

    // Failure: nonexistent code returns 404
    const missingRes = await fetch(`${srv.baseUrl}/api/trips/join`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${member.token}`,
      },
      body: JSON.stringify({ joinCode: 'ZZZZ9999' }),
    });
    assert.equal(missingRes.status, 404);
  } finally {
    await srv.close();
  }
});

test('POST /api/trips/:tripId/leave handles member leave, owner transfer, empty trip end, and non-member rejection', async () => {
  const srv = await startTestServer();
  try {
    const owner = await signupTestUser(srv.baseUrl, 'p1@example.com');
    const second = await signupTestUser(srv.baseUrl, 'p2@example.com');
    const outsider = await signupTestUser(srv.baseUrl, 'p3@example.com');

    const createRes = await fetch(`${srv.baseUrl}/api/trips`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${owner.token}`,
      },
      body: JSON.stringify({ name: 'Coast Loop' }),
    });
    const { trip } = (await createRes.json()) as { trip: { id: string; joinCode: string } };

    await fetch(`${srv.baseUrl}/api/trips/join`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${second.token}`,
      },
      body: JSON.stringify({ joinCode: trip.joinCode }),
    });

    // Outsider cannot view or leave trip
    const outsiderView = await fetch(`${srv.baseUrl}/api/trips/${trip.id}`, {
      headers: { Authorization: `Bearer ${outsider.token}` },
    });
    assert.equal(outsiderView.status, 404);

    const outsiderLeave = await fetch(`${srv.baseUrl}/api/trips/${trip.id}/leave`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${outsider.token}` },
    });
    assert.equal(outsiderLeave.status, 404);

    // Owner leaves -> second member promoted to owner
    const ownerLeave = await fetch(`${srv.baseUrl}/api/trips/${trip.id}/leave`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${owner.token}` },
    });
    assert.equal(ownerLeave.status, 200);
    const ownerLeaveBody = (await ownerLeave.json()) as {
      left: boolean;
      tripEnded: boolean;
      newOwnerId: string | null;
    };
    assert.equal(ownerLeaveBody.left, true);
    assert.equal(ownerLeaveBody.tripEnded, false);
    assert.equal(ownerLeaveBody.newOwnerId, second.user.id);

    // Last member leaves -> trip marked ended and cannot be joined again
    const lastLeave = await fetch(`${srv.baseUrl}/api/trips/${trip.id}/leave`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${second.token}` },
    });
    assert.equal(lastLeave.status, 200);
    const lastLeaveBody = (await lastLeave.json()) as { tripEnded: boolean };
    assert.equal(lastLeaveBody.tripEnded, true);

    const rejoinEnded = await fetch(`${srv.baseUrl}/api/trips/join`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${outsider.token}`,
      },
      body: JSON.stringify({ joinCode: trip.joinCode }),
    });
    assert.equal(rejoinEnded.status, 404);
  } finally {
    await srv.close();
  }
});

test('trips impose no hardcoded member cap', async () => {
  const srv = await startTestServer();
  try {
    const owner = await signupTestUser(srv.baseUrl, 'convoy-lead@example.com');
    const createRes = await fetch(`${srv.baseUrl}/api/trips`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${owner.token}`,
      },
      body: JSON.stringify({ name: 'Big Caravan' }),
    });
    const { trip } = (await createRes.json()) as { trip: { id: string; joinCode: string } };

    for (let i = 1; i <= 25; i += 1) {
      const driver = await signupTestUser(srv.baseUrl, `driver${i}@example.com`);
      const joinRes = await fetch(`${srv.baseUrl}/api/trips/join`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${driver.token}`,
        },
        body: JSON.stringify({ joinCode: trip.joinCode }),
      });
      assert.equal(joinRes.status, 200);
    }

    const detailRes = await fetch(`${srv.baseUrl}/api/trips/${trip.id}`, {
      headers: { Authorization: `Bearer ${owner.token}` },
    });
    const detail = (await detailRes.json()) as { trip: { members: unknown[] } };
    assert.equal(detail.trip.members.length, 26);
  } finally {
    await srv.close();
  }
});

test('centralized error handler sanitizes unexpected repository failures', async () => {
  const srv = await startTestServer();
  const failingTripRepo = new InMemoryTripRepository(srv.userRepo);
  failingTripRepo.listTripsForUser = async () => {
    throw new Error('SELECT password_hash FROM secret_internal_table failed');
  };

  const isolated = await startTestServer({
    userRepo: srv.userRepo,
    tripRepo: failingTripRepo,
  });

  try {
    const user = await signupTestUser(isolated.baseUrl, 'errtest@example.com');
    const res = await fetch(`${isolated.baseUrl}/api/trips`, {
      headers: { Authorization: `Bearer ${user.token}` },
    });
    assert.equal(res.status, 500);
    const body = (await res.json()) as { error: { code: string; message: string; requestId: string } };
    assert.equal(body.error.code, 'INTERNAL_ERROR');
    assert.ok(!body.error.message.includes('secret_internal_table'));
    assert.ok(body.error.requestId);
  } finally {
    await isolated.close();
    await srv.close();
  }
});
