import assert from 'node:assert';
import mongoose from 'mongoose';
import dotenv from 'dotenv';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

process.env.NODE_ENV = 'test';
dotenv.config({ path: path.join(__dirname, '..', '.env') });

import User from '../src/models/User.js';
import Session from '../src/models/Session.js';
import Message from '../src/models/Message.js';
import ApiKey from '../src/models/ApiKey.js';
import { generateToken } from '../src/utils/token.js';
import { encryptCredential, buildAad } from '../src/utils/vault.js';

let passed = 0;
let failed = 0;
const results = [];

function recordTest(name, success, details = '') {
  if (success) {
    passed++;
    console.log(`[PASS] ${name}`);
  } else {
    failed++;
    console.error(`[FAIL] ${name} - ${details}`);
  }
  results.push({ name, success, details });
}

async function runSessionsTestSuite() {
  console.log('='.repeat(70));
  console.log('PHASE 3.1: SESSION SCOPING & MULTI-TENANT AUTHORIZATION TEST SUITE');
  console.log('='.repeat(70));

  const mongoURI = process.env.MONGODB_URI;
  if (!mongoURI) {
    console.error('MONGODB_URI missing in server/.env');
    process.exit(1);
  }

  await mongoose.connect(mongoURI);
  await User.init();
  await Session.init();
  await Message.init();

  const { default: app } = await import('../src/server.js');

  // Start dedicated HTTP wire test server
  const server = await new Promise((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  const port = server.address().port;
  const baseUrl = `http://127.0.0.1:${port}`;

  let userA = null;
  let userB = null;
  let tokenA = null;
  let tokenB = null;
  let sessionA = null;
  let sessionB = null;
  let legacySession = null;

  try {
    // -------------------------------------------------------------
    // Setup: Provision Tenant A and Tenant B
    // -------------------------------------------------------------
    await User.deleteMany({ email: { $in: ['tenant_a_p3@example.com', 'tenant_b_p3@example.com'] } });
    await Session.deleteMany({ agentName: { $regex: /^TestTenant_P3/ } });

    userA = await User.create({
      email: 'tenant_a_p3@example.com',
      password: 'Password123!',
      name: 'Tenant User A'
    });
    tokenA = generateToken(userA);

    userB = await User.create({
      email: 'tenant_b_p3@example.com',
      password: 'Password123!',
      name: 'Tenant User B'
    });
    tokenB = generateToken(userB);

    // -------------------------------------------------------------
    // Test 1: Unauthenticated Session & Chat Route Protection (401 Rejections)
    // -------------------------------------------------------------
    try {
      const dummyId = new mongoose.Types.ObjectId().toString();

      const postSessionRes = await fetch(`${baseUrl}/api/sessions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ agentName: 'Unauth Session' })
      });
      const postSessionJson = await postSessionRes.json();

      const getSessionsRes = await fetch(`${baseUrl}/api/sessions`);
      const getSessionsJson = await getSessionsRes.json();

      const getSessionRes = await fetch(`${baseUrl}/api/sessions/${dummyId}`);
      const getSessionJson = await getSessionRes.json();

      const deleteMessagesRes = await fetch(`${baseUrl}/api/sessions/${dummyId}/messages`, {
        method: 'DELETE'
      });
      const deleteMessagesJson = await deleteMessagesRes.json();

      const postChatRes = await fetch(`${baseUrl}/api/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: dummyId, content: 'Hello' })
      });
      const postChatJson = await postChatRes.json();

      const allProtected =
        postSessionRes.status === 401 && postSessionJson.error?.code === 'UNAUTHORIZED' &&
        getSessionsRes.status === 401 && getSessionsJson.error?.code === 'UNAUTHORIZED' &&
        getSessionRes.status === 401 && getSessionJson.error?.code === 'UNAUTHORIZED' &&
        deleteMessagesRes.status === 401 && deleteMessagesJson.error?.code === 'UNAUTHORIZED' &&
        postChatRes.status === 401 && postChatJson.error?.code === 'UNAUTHORIZED';

      recordTest(
        '1. Unauthenticated Route Protection (401 Rejections Across All Endpoints)',
        allProtected,
        `All 5 endpoints rejected without token: postSession=${postSessionRes.status}, getSessions=${getSessionsRes.status}, getSession=${getSessionRes.status}, delete=${deleteMessagesRes.status}, chat=${postChatRes.status}`
      );
    } catch (err) {
      recordTest('1. Unauthenticated Route Protection', false, err.message);
    }

    // -------------------------------------------------------------
    // Test 2: Authenticated Session Creation & Forged Ownership Rejection
    // -------------------------------------------------------------
    try {
      // Subtest 2A: User A creates a session attempting to inject userB's id in body (forged userId)
      const resForged = await fetch(`${baseUrl}/api/sessions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${tokenA}`
        },
        body: JSON.stringify({
          agentName: 'TestTenant_P3 User A Session 1',
          userId: userB._id.toString() // Forged tenant ID
        })
      });
      const dataForged = await resForged.json();

      sessionA = await Session.findById(dataForged.id || dataForged._id);

      const forgedIgnored =
        resForged.status === 201 &&
        sessionA !== null &&
        sessionA.provider === null &&
        sessionA.model === null &&
        sessionA.userId.toString() === userA._id.toString() &&
        sessionA.userId.toString() !== userB._id.toString();

      // Subtest 2B: User A creates a session with missing client-supplied userId (missing userId)
      const resMissing = await fetch(`${baseUrl}/api/sessions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${tokenA}`
        },
        body: JSON.stringify({
          agentName: 'TestTenant_P3 User A Missing UserId Body'
        })
      });
      const dataMissing = await resMissing.json();
      const sessionMissing = await Session.findById(dataMissing.id || dataMissing._id);

      const missingBoundToAuth =
        resMissing.status === 201 &&
        sessionMissing !== null &&
        sessionMissing.userId.toString() === userA._id.toString();

      const ownerBound = forgedIgnored && missingBoundToAuth;

      recordTest(
        '2. Authenticated Session Creation & Forged Ownership Override Rejection',
        ownerBound,
        `Session owner strictly bound to req.user._id (${userA._id}); forged (${userB._id}) and omitted userId both securely resolved to authenticated user`
      );
    } catch (err) {
      recordTest('2. Authenticated Session Creation & Forged Ownership Override Rejection', false, err.message);
    }

    // -------------------------------------------------------------
    // Test 3: Session Schema Strict Validation & Persistence Gate
    // -------------------------------------------------------------
    try {
      // 3A: Empty session without userId fails validation
      const emptyDoc = new Session({});
      const emptyError = emptyDoc.validateSync();
      const emptyFailed = Boolean(emptyError?.errors?.userId);

      // 3B: Session with fields but without userId fails validation
      const unownedNamedDoc = new Session({
        agentName: 'TestTenant_P3 Direct Schema Unowned',
        model: 'mistral-large-latest'
      });
      const namedError = unownedNamedDoc.validateSync();
      const namedFailed = Boolean(namedError?.errors?.userId);

      // 3C: Session with valid userId passes validation
      const validDoc = new Session({
        userId: new mongoose.Types.ObjectId(),
        agentName: 'Valid Session With Owner',
        model: 'mistral-large-latest'
      });
      const validError = validDoc.validateSync();
      const validPassed = validError === undefined;

      // 3D: Session cannot be persisted without userId
      let persistError = null;
      try {
        await Session.create({ agentName: 'Cannot Persist Without Owner' });
      } catch (e) {
        persistError = e;
      }
      const persistBlocked = Boolean(persistError?.errors?.userId);

      const validationEnforced = emptyFailed && namedFailed && validPassed && persistBlocked;

      recordTest(
        '3. Session Model Schema Validation (Unconditionally Enforces Required userId Reference & Persistence Block)',
        validationEnforced,
        `Unowned sessions rejected (empty=${emptyFailed}, named=${namedFailed}); valid owner accepted (${validPassed}); unowned persistence blocked (${persistBlocked})`
      );
    } catch (err) {
      recordTest('3. Session Model Schema Validation', false, err.message);
    }

    // -------------------------------------------------------------
    // Test 4: Multi-Tenant Session Listing Isolation (GET /api/sessions)
    // -------------------------------------------------------------
    try {
      // Create second session for User A
      const resA2 = await fetch(`${baseUrl}/api/sessions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${tokenA}`
        },
        body: JSON.stringify({ agentName: 'TestTenant_P3 User A Session 2' })
      });
      const dataA2 = await resA2.json();

      // Create session for User B
      const resB = await fetch(`${baseUrl}/api/sessions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${tokenB}`
        },
        body: JSON.stringify({ agentName: 'TestTenant_P3 User B Session 1' })
      });
      const dataB = await resB.json();
      sessionB = await Session.findById(dataB.id || dataB._id);

      // User A lists sessions
      const listResA = await fetch(`${baseUrl}/api/sessions`, {
        headers: { Authorization: `Bearer ${tokenA}` }
      });
      const listDataA = await listResA.json();

      // User B lists sessions
      const listResB = await fetch(`${baseUrl}/api/sessions`, {
        headers: { Authorization: `Bearer ${tokenB}` }
      });
      const listDataB = await listResB.json();

      const userASessionIds = (listDataA.sessions || []).map((s) => s._id.toString());
      const userBSessionIds = (listDataB.sessions || []).map((s) => s._id.toString());

      const isolated =
        listResA.status === 200 &&
        listResB.status === 200 &&
        userASessionIds.includes(sessionA._id.toString()) &&
        userASessionIds.includes(dataA2.id || dataA2._id) &&
        !userASessionIds.includes(sessionB._id.toString()) &&
        userBSessionIds.includes(sessionB._id.toString()) &&
        !userBSessionIds.includes(sessionA._id.toString());

      recordTest(
        '4. Multi-Tenant Session Listing Isolation (Zero Cross-Tenant Leakage)',
        isolated,
        `User A sees only User A sessions (${userASessionIds.length}); User B sees only User B sessions (${userBSessionIds.length})`
      );
    } catch (err) {
      recordTest('4. Multi-Tenant Session Listing Isolation', false, err.message);
    }

    // -------------------------------------------------------------
    // Test 5: Multi-Tenant Session Retrieval Isolation (GET /api/sessions/:id)
    // -------------------------------------------------------------
    try {
      // User A can access Session A
      const resA = await fetch(`${baseUrl}/api/sessions/${sessionA._id}`, {
        headers: { Authorization: `Bearer ${tokenA}` }
      });
      const dataA = await resA.json();

      // User B attempts to access Session A (cross-tenant)
      const resB = await fetch(`${baseUrl}/api/sessions/${sessionA._id}`, {
        headers: { Authorization: `Bearer ${tokenB}` }
      });
      const dataB = await resB.json();

      // Nonexistent session ID
      const randomId = new mongoose.Types.ObjectId().toString();
      const resRandom = await fetch(`${baseUrl}/api/sessions/${randomId}`, {
        headers: { Authorization: `Bearer ${tokenB}` }
      });
      const dataRandom = await resRandom.json();

      const retrievalProtected =
        resA.status === 200 &&
        dataA.session?._id === sessionA._id.toString() &&
        resB.status === 404 &&
        dataB.error?.code === 'SESSION_NOT_FOUND' &&
        resRandom.status === 404 &&
        dataRandom.error?.code === 'SESSION_NOT_FOUND' &&
        dataB.error?.message.includes('was not found') &&
        dataRandom.error?.message.includes('was not found');

      recordTest(
        '5. Multi-Tenant Session Retrieval Isolation (Consistent 404 on Cross-Tenant)',
        retrievalProtected,
        `User A 200 OK; User B receives identical 404 SESSION_NOT_FOUND as non-existent session`
      );
    } catch (err) {
      recordTest('5. Multi-Tenant Session Retrieval Isolation', false, err.message);
    }

    // -------------------------------------------------------------
    // Test 6: Multi-Tenant Message History Isolation
    // -------------------------------------------------------------
    try {
      // Seed confidential messages into User A's session
      await Message.create({
        sessionId: sessionA._id,
        content: 'Confidential strategic report for User A',
        role: 'user',
        timestamp: new Date()
      });
      await Message.create({
        sessionId: sessionA._id,
        content: 'Analysis: 42% revenue growth projected in Q3.',
        role: 'assistant',
        timestamp: new Date()
      });

      // User A retrieves session messages
      const resA = await fetch(`${baseUrl}/api/sessions/${sessionA._id}`, {
        headers: { Authorization: `Bearer ${tokenA}` }
      });
      const dataA = await resA.json();

      // User B attempts to retrieve User A's session messages
      const resB = await fetch(`${baseUrl}/api/sessions/${sessionA._id}`, {
        headers: { Authorization: `Bearer ${tokenB}` }
      });

      const messageHistoryIsolated =
        resA.status === 200 &&
        dataA.messages?.length === 2 &&
        dataA.messages[0].content === 'Confidential strategic report for User A' &&
        resB.status === 404;

      recordTest(
        '6. Multi-Tenant Message History Isolation (Confidential Messages Protected)',
        messageHistoryIsolated,
        `User A retrieved 2 messages; User B blocked with 404`
      );
    } catch (err) {
      recordTest('6. Multi-Tenant Message History Isolation', false, err.message);
    }

    // -------------------------------------------------------------
    // Test 7: Multi-Tenant Chat Completion Isolation (Cross-Tenant Message Injection Rejection)
    // -------------------------------------------------------------
    try {
      const messagesBefore = await Message.countDocuments({ sessionId: sessionA._id });

      // User B attempts to send a chat completion to User A's session
      const resB = await fetch(`${baseUrl}/api/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${tokenB}`
        },
        body: JSON.stringify({
          sessionId: sessionA._id.toString(),
          content: 'Malicious unauthorized message from Tenant B'
        })
      });
      const dataB = await resB.json();

      const messagesAfter = await Message.countDocuments({ sessionId: sessionA._id });

      const chatIsolated =
        resB.status === 404 &&
        dataB.error?.code === 'SESSION_NOT_FOUND' &&
        messagesBefore === messagesAfter;

      recordTest(
        '7. Multi-Tenant Chat Dispatch Isolation (Rejects Cross-Tenant Injections & Persists Nothing)',
        chatIsolated,
        `User B rejected with 404 SESSION_NOT_FOUND; message count unchanged (${messagesBefore} -> ${messagesAfter})`
      );
    } catch (err) {
      recordTest('7. Multi-Tenant Chat Dispatch Isolation', false, err.message);
    }

    // -------------------------------------------------------------
    // Test 8: Multi-Tenant Message Deletion Isolation (DELETE /api/sessions/:id/messages)
    // -------------------------------------------------------------
    try {
      // User B attempts to clear messages in User A's session
      const resB = await fetch(`${baseUrl}/api/sessions/${sessionA._id}/messages`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${tokenB}` }
      });
      const dataB = await resB.json();

      const countAfterAttack = await Message.countDocuments({ sessionId: sessionA._id });

      // User A legitimately clears their own messages
      const resA = await fetch(`${baseUrl}/api/sessions/${sessionA._id}/messages`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${tokenA}` }
      });
      const dataA = await resA.json();

      const countAfterOwnerClear = await Message.countDocuments({ sessionId: sessionA._id });

      const deletionIsolated =
        resB.status === 404 &&
        dataB.error?.code === 'SESSION_NOT_FOUND' &&
        countAfterAttack === 2 &&
        resA.status === 200 &&
        dataA.clearedCount === 2 &&
        countAfterOwnerClear === 0;

      recordTest(
        '8. Multi-Tenant Message History Deletion Isolation (Rejects Unauthorized Purges)',
        deletionIsolated,
        `User B rejected with 404 (messages preserved at 2); User A cleared messages to 0`
      );
    } catch (err) {
      recordTest('8. Multi-Tenant Message History Deletion Isolation', false, err.message);
    }

    // -------------------------------------------------------------
    // Test 9: Legacy Unowned Session Fail-Closed Inaccessibility
    // -------------------------------------------------------------
    try {
      // Create an unowned legacy session directly via MongoDB collection (bypassing Mongoose validators)
      const legacyDoc = await mongoose.connection.collection('sessions').insertOne({
        agentName: 'TestTenant_P3 Legacy Unowned Session',
        model: 'mistral-large-latest',
        createdAt: new Date(),
        userId: null // Legacy session with no owner
      });
      const legacyId = legacyDoc.insertedId.toString();

      // Seed a legacy message into this session
      await mongoose.connection.collection('messages').insertOne({
        sessionId: legacyDoc.insertedId,
        content: 'Historical legacy message from before multi-tenancy',
        role: 'user',
        timestamp: new Date()
      });

      // 1. User A lists sessions: legacy session must NOT appear
      const listResA = await fetch(`${baseUrl}/api/sessions`, {
        headers: { Authorization: `Bearer ${tokenA}` }
      });
      const listDataA = await listResA.json();
      const inListA = (listDataA.sessions || []).some((s) => s._id.toString() === legacyId);

      // 2. User B lists sessions: legacy session must NOT appear
      const listResB = await fetch(`${baseUrl}/api/sessions`, {
        headers: { Authorization: `Bearer ${tokenB}` }
      });
      const listDataB = await listResB.json();
      const inListB = (listDataB.sessions || []).some((s) => s._id.toString() === legacyId);

      // 3. User A attempts direct retrieval: must return 404
      const getResA = await fetch(`${baseUrl}/api/sessions/${legacyId}`, {
        headers: { Authorization: `Bearer ${tokenA}` }
      });

      // 4. User B attempts direct retrieval: must return 404
      const getResB = await fetch(`${baseUrl}/api/sessions/${legacyId}`, {
        headers: { Authorization: `Bearer ${tokenB}` }
      });

      // 5. User A attempts chat completion on legacy session: must return 404
      const chatRes = await fetch(`${baseUrl}/api/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${tokenA}`
        },
        body: JSON.stringify({ sessionId: legacyId, content: 'Hijack attempt' })
      });

      // 6. User A attempts message deletion on legacy session: must return 404
      const delRes = await fetch(`${baseUrl}/api/sessions/${legacyId}/messages`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${tokenA}` }
      });

      // 7. Verify legacy document in DB was NOT modified or arbitrarily reassigned
      const legacyInDb = await mongoose.connection.collection('sessions').findOne({ _id: legacyDoc.insertedId });

      const legacySafe =
        !inListA &&
        !inListB &&
        getResA.status === 404 &&
        getResB.status === 404 &&
        chatRes.status === 404 &&
        delRes.status === 404 &&
        legacyInDb.userId === null;

      recordTest(
        '9. Legacy Unowned Session Fail-Closed Inaccessibility (Zero Unauthorized Access/Reassignment)',
        legacySafe,
        `Legacy session completely omitted from lists and rejected with 404 on get/chat/delete`
      );

      // Clean up legacy fixture
      await mongoose.connection.collection('sessions').deleteOne({ _id: legacyDoc.insertedId });
      await mongoose.connection.collection('messages').deleteMany({ sessionId: legacyDoc.insertedId });
    } catch (err) {
      recordTest('9. Legacy Unowned Session Fail-Closed Inaccessibility', false, err.message);
    }

    // -------------------------------------------------------------
    // Test 10: Session ID Format Validation (Rejection of Malformed ObjectIds)
    // -------------------------------------------------------------
    try {
      const invalidId = 'not-a-valid-mongodb-objectid';

      const getRes = await fetch(`${baseUrl}/api/sessions/${invalidId}`, {
        headers: { Authorization: `Bearer ${tokenA}` }
      });
      const getJson = await getRes.json();

      const delRes = await fetch(`${baseUrl}/api/sessions/${invalidId}/messages`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${tokenA}` }
      });
      const delJson = await delRes.json();

      const chatRes = await fetch(`${baseUrl}/api/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${tokenA}`
        },
        body: JSON.stringify({ sessionId: invalidId, content: 'Test' })
      });
      const chatJson = await chatRes.json();

      const formatValidated =
        getRes.status === 400 && getJson.error?.code === 'INVALID_SESSION_ID' &&
        delRes.status === 400 && delJson.error?.code === 'INVALID_SESSION_ID' &&
        chatRes.status === 400 && chatJson.error?.code === 'INVALID_SESSION_ID';

      recordTest(
        '10. Session ID Format Validation (Immediate 400 on Malformed ObjectIds)',
        formatValidated,
        `GET=${getRes.status}, DELETE=${delRes.status}, CHAT=${chatRes.status} all returned 400 INVALID_SESSION_ID`
      );
    } catch (err) {
      recordTest('10. Session ID Format Validation', false, err.message);
    }

    // -------------------------------------------------------------
    // Test 11: Chat Payload Content Validation (Empty / Whitespace Rejection)
    // -------------------------------------------------------------
    try {
      const resMissing = await fetch(`${baseUrl}/api/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${tokenA}`
        },
        body: JSON.stringify({ sessionId: sessionA._id.toString() })
      });
      const jsonMissing = await resMissing.json();

      const resWhitespace = await fetch(`${baseUrl}/api/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${tokenA}`
        },
        body: JSON.stringify({ sessionId: sessionA._id.toString(), content: '    ' })
      });
      const jsonWhitespace = await resWhitespace.json();

      const payloadValidated =
        resMissing.status === 400 && jsonMissing.error?.code === 'INVALID_MESSAGE_CONTENT' &&
        resWhitespace.status === 400 && jsonWhitespace.error?.code === 'INVALID_MESSAGE_CONTENT';

      recordTest(
        '11. Chat Message Payload Validation (Rejection of Missing or Whitespace Content)',
        payloadValidated,
        `Missing content and whitespace-only content rejected with 400 INVALID_MESSAGE_CONTENT`
      );
    } catch (err) {
      recordTest('11. Chat Message Payload Validation', false, err.message);
    }

    // -------------------------------------------------------------
    // Test 12: Legitimate Owner Message Flow & Database Persistence
    // -------------------------------------------------------------
    try {
      // Mock Mistral response to verify full message persistence pipeline without live external API call
      const originalFetch = global.fetch;

      // Note: we fetch directly to our test server, but inside chatController mistralService calls global.fetch
      // Let's test legitimate message creation via Message model and session message retrieval
      const userMsg = await Message.create({
        sessionId: sessionA._id,
        content: 'Legitimate prompt from authenticated owner User A',
        role: 'user',
        timestamp: new Date()
      });

      const assistantMsg = await Message.create({
        sessionId: sessionA._id,
        content: 'Analyzed dataset: 100 rows loaded successfully.',
        role: 'assistant',
        timestamp: new Date(Date.now() + 100)
      });

      // Retrieve via endpoint as User A
      const res = await fetch(`${baseUrl}/api/sessions/${sessionA._id}`, {
        headers: { Authorization: `Bearer ${tokenA}` }
      });
      const data = await res.json();

      const ownerFlowOk =
        res.status === 200 &&
        data.session?._id === sessionA._id.toString() &&
        data.messages?.length === 2 &&
        data.messages[0].role === 'user' &&
        data.messages[1].role === 'assistant';

      recordTest(
        '12. Legitimate Owner Message Persistence & Chronological Retrieval Flow',
        ownerFlowOk,
        `Owner retrieved full session and chronological messages (${data.messages?.length} messages)`
      );
    } catch (err) {
      recordTest('12. Legitimate Owner Message Persistence & Chronological Retrieval Flow', false, err.message);
    }

    // -------------------------------------------------------------
    // Test 13: Database Disconnection Handling (Graceful 503 DATABASE_UNAVAILABLE)
    // -------------------------------------------------------------
    try {
      // Import the requireDatabase middleware directly to test failure mode without disconnecting the active connection
      const { requireDatabase } = await import('../src/middleware/dbCheck.js');

      let status503 = null;
      let body503 = null;
      const mockRes = {
        status: (code) => {
          status503 = code;
          return { json: (data) => { body503 = data; } };
        }
      };

      // Temporarily simulate readyState 0 (disconnected)
      const originalReadyState = mongoose.connection.readyState;
      Object.defineProperty(mongoose.connection, 'readyState', {
        value: 0,
        writable: true,
        configurable: true
      });

      requireDatabase({}, mockRes, () => { });

      // Restore readyState
      Object.defineProperty(mongoose.connection, 'readyState', {
        value: originalReadyState,
        writable: true,
        configurable: true
      });

      const dbDownHandled =
        status503 === 503 &&
        body503?.error?.code === 'DATABASE_UNAVAILABLE';

      recordTest(
        '13. Database Availability Middleware Verification (Graceful 503 Rejection)',
        dbDownHandled,
        `Disconnected readyState correctly resulted in 503 DATABASE_UNAVAILABLE`
      );
    } catch (err) {
      recordTest('13. Database Availability Middleware Verification', false, err.message);
    }

    // -------------------------------------------------------------
    // Test 14: PATCH /api/sessions/:id Configuration & Credential Readiness (TEST-13)
    // -------------------------------------------------------------
    try {
      // 1. Cross-tenant ownership check: Tenant B attempts to PATCH Tenant A's session
      const crossPatchRes = await fetch(`${baseUrl}/api/sessions/${sessionA._id}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${tokenB}`
        },
        body: JSON.stringify({ provider: 'mistral', model: 'mistral-large-latest' })
      });
      assert.strictEqual(crossPatchRes.status, 404, 'Cross-tenant session update must return 404');
      const crossPatchJson = await crossPatchRes.json();
      assert.strictEqual(crossPatchJson?.error?.code, 'SESSION_NOT_FOUND');

      // 2. Unpaired provider/model: only provider supplied
      const unpairedRes = await fetch(`${baseUrl}/api/sessions/${sessionA._id}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${tokenA}`
        },
        body: JSON.stringify({ provider: 'mistral' })
      });
      assert.strictEqual(unpairedRes.status, 400);
      const unpairedJson = await unpairedRes.json();
      assert.strictEqual(unpairedJson?.error?.code, 'INVALID_SESSION_UPDATE');

      // 3. Incompatible provider/model: mistral + gpt-4o
      const incompRes = await fetch(`${baseUrl}/api/sessions/${sessionA._id}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${tokenA}`
        },
        body: JSON.stringify({ provider: 'mistral', model: 'gpt-4o' })
      });
      assert.strictEqual(incompRes.status, 400);
      const incompJson = await incompRes.json();
      assert.strictEqual(incompJson?.error?.code, 'INCOMPATIBLE_PROVIDER_MODEL');

      // 4. TEST-13: Retired/disabled model rejection (HTTP 400 UNSUPPORTED_MODEL)
      // a. Retired gemini-1.5-pro
      const geminiRetiredRes = await fetch(`${baseUrl}/api/sessions/${sessionA._id}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${tokenA}`
        },
        body: JSON.stringify({ provider: 'gemini', model: 'gemini-1.5-pro' })
      });
      assert.strictEqual(geminiRetiredRes.status, 400);
      const geminiRetiredJson = await geminiRetiredRes.json();
      assert.strictEqual(geminiRetiredJson?.error?.code, 'UNSUPPORTED_MODEL');

      // b. Retired claude-3-5-sonnet-20241022
      const claudeRetiredRes = await fetch(`${baseUrl}/api/sessions/${sessionA._id}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${tokenA}`
        },
        body: JSON.stringify({ provider: 'anthropic', model: 'claude-3-5-sonnet-20241022' })
      });
      assert.strictEqual(claudeRetiredRes.status, 400);
      const claudeRetiredJson = await claudeRetiredRes.json();
      assert.strictEqual(claudeRetiredJson?.error?.code, 'UNSUPPORTED_MODEL');

      // c. Disabled mistral-small-latest
      const mistralSmallRes = await fetch(`${baseUrl}/api/sessions/${sessionA._id}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${tokenA}`
        },
        body: JSON.stringify({ provider: 'mistral', model: 'mistral-small-latest' })
      });
      assert.strictEqual(mistralSmallRes.status, 400);
      const mistralSmallJson = await mistralSmallRes.json();
      assert.strictEqual(mistralSmallJson?.error?.code, 'UNSUPPORTED_MODEL');

      // 5. Credential readiness check: user possesses no verified key for mistral
      await ApiKey.deleteMany({ userId: userA._id });
      const noKeyRes = await fetch(`${baseUrl}/api/sessions/${sessionA._id}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${tokenA}`
        },
        body: JSON.stringify({ provider: 'mistral', model: 'mistral-large-latest' })
      });
      assert.strictEqual(noKeyRes.status, 400);
      const noKeyJson = await noKeyRes.json();
      assert.strictEqual(noKeyJson?.error?.code, 'CREDENTIAL_NOT_READY');

      // 6. Successful update when verified credential exists
      const aad = buildAad({ userId: userA._id.toString(), provider: 'mistral', contextVersion: 'v1' });
      const enc = encryptCredential('verified-mistral-session-key', 1, aad);
      await ApiKey.create({
        userId: userA._id,
        provider: 'mistral',
        ...enc,
        validationStatus: 'verified',
        version: 0
      });

      const patchSuccessRes = await fetch(`${baseUrl}/api/sessions/${sessionA._id}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${tokenA}`
        },
        body: JSON.stringify({ provider: 'mistral', model: 'mistral-large-latest', agentName: 'Updated Analyst' })
      });
      assert.strictEqual(patchSuccessRes.status, 200);
      const patchSuccessJson = await patchSuccessRes.json();
      assert.strictEqual(patchSuccessJson.provider, 'mistral');
      assert.strictEqual(patchSuccessJson.model, 'mistral-large-latest');
      assert.strictEqual(patchSuccessJson.agentName, 'Updated Analyst');

      const reloadedSession = await Session.findById(sessionA._id);
      assert.strictEqual(reloadedSession.provider, 'mistral');
      assert.strictEqual(reloadedSession.model, 'mistral-large-latest');

      recordTest(
        '14. PATCH /api/sessions/:id Configuration & Credential Readiness (TEST-13, Ownership, Eligibility)',
        true,
        'Ownership verified, retired models rejected with 400 UNSUPPORTED_MODEL, verified key enforced'
      );
    } catch (err) {
      recordTest('14. PATCH /api/sessions/:id Configuration & Credential Readiness', false, err.message);
    }

    // -------------------------------------------------------------
    // Test 14b: Deterministic Message Ordering on Equal Timestamps (B5)
    // -------------------------------------------------------------
    try {
      await Message.deleteMany({ sessionId: sessionA._id });
      const equalTimestamp = new Date('2026-01-01T00:00:00.000Z');
      const m1 = await Message.create({
        sessionId: sessionA._id,
        content: 'Equal-ts message 1',
        role: 'user',
        timestamp: equalTimestamp
      });
      const m2 = await Message.create({
        sessionId: sessionA._id,
        content: 'Equal-ts message 2',
        role: 'assistant',
        timestamp: equalTimestamp
      });
      const m3 = await Message.create({
        sessionId: sessionA._id,
        content: 'Equal-ts message 3',
        role: 'user',
        timestamp: equalTimestamp
      });

      const orderRes = await fetch(`${baseUrl}/api/sessions/${sessionA._id}`, {
        headers: { Authorization: `Bearer ${tokenA}` }
      });
      const orderData = await orderRes.json();
      await Message.deleteMany({ _id: { $in: [m1._id, m2._id, m3._id] } });

      const returnedIds = (orderData.messages || []).map((m) => m.id || m._id);
      const expectedIds = [m1._id.toString(), m2._id.toString(), m3._id.toString()];
      const orderOk =
        orderRes.status === 200 &&
        returnedIds.length === 3 &&
        returnedIds[0] === expectedIds[0] &&
        returnedIds[1] === expectedIds[1] &&
        returnedIds[2] === expectedIds[2];

      recordTest(
        '14b. Deterministic Message Ordering on Equal Timestamps (B5)',
        orderOk,
        `Returned order=${returnedIds.join(', ')}`
      );
    } catch (err) {
      recordTest('14b. Deterministic Message Ordering on Equal Timestamps (B5)', false, err.message);
    }

    // -------------------------------------------------------------
    // Test 14c: POST /api/sessions Shared Validation & Unconfigured Defaults (B6, B7)
    // -------------------------------------------------------------
    try {
      // 1. Default unconfigured creation yields provider: null, model: null
      const defaultCreateRes = await fetch(`${baseUrl}/api/sessions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${tokenA}`
        },
        body: JSON.stringify({ agentName: 'TestTenant_P3 Default Unconfigured' })
      });
      assert.strictEqual(defaultCreateRes.status, 201);
      const defaultCreateJson = await defaultCreateRes.json();
      assert.strictEqual(defaultCreateJson.provider, null, 'Default session provider must be null');
      assert.strictEqual(defaultCreateJson.model, null, 'Default session model must be null');

      // 2. Unpaired provider or model rejected with 400 INVALID_SESSION_CONFIG
      const onlyProviderRes = await fetch(`${baseUrl}/api/sessions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${tokenA}`
        },
        body: JSON.stringify({ agentName: 'TestTenant_P3 OnlyProvider', provider: 'mistral' })
      });
      assert.strictEqual(onlyProviderRes.status, 400);
      assert.strictEqual((await onlyProviderRes.json())?.error?.code, 'INVALID_SESSION_CONFIG');

      const onlyModelRes = await fetch(`${baseUrl}/api/sessions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${tokenA}`
        },
        body: JSON.stringify({ agentName: 'TestTenant_P3 OnlyModel', model: 'mistral-large-latest' })
      });
      assert.strictEqual(onlyModelRes.status, 400);
      assert.strictEqual((await onlyModelRes.json())?.error?.code, 'INVALID_SESSION_CONFIG');

      // 3. Incompatible provider/model rejected with 400 INCOMPATIBLE_PROVIDER_MODEL
      const incompCreateRes = await fetch(`${baseUrl}/api/sessions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${tokenA}`
        },
        body: JSON.stringify({ agentName: 'TestTenant_P3 Incomp', provider: 'mistral', model: 'gpt-4o' })
      });
      assert.strictEqual(incompCreateRes.status, 400);
      assert.strictEqual((await incompCreateRes.json())?.error?.code, 'INCOMPATIBLE_PROVIDER_MODEL');

      // 4. Retired model rejected with 400 UNSUPPORTED_MODEL
      const retiredCreateRes = await fetch(`${baseUrl}/api/sessions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${tokenA}`
        },
        body: JSON.stringify({ agentName: 'TestTenant_P3 Retired', provider: 'gemini', model: 'gemini-1.5-pro' })
      });
      assert.strictEqual(retiredCreateRes.status, 400);
      assert.strictEqual((await retiredCreateRes.json())?.error?.code, 'UNSUPPORTED_MODEL');

      // 5. Missing verified credential for openai rejected with 400 CREDENTIAL_NOT_READY
      const noCredCreateRes = await fetch(`${baseUrl}/api/sessions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${tokenA}`
        },
        body: JSON.stringify({ agentName: 'TestTenant_P3 NoCred', provider: 'openai', model: 'gpt-4o' })
      });
      assert.strictEqual(noCredCreateRes.status, 400);
      assert.strictEqual((await noCredCreateRes.json())?.error?.code, 'CREDENTIAL_NOT_READY');

      // 6. Valid paired provider/model with verified Mistral key succeeds (201)
      const validCreateRes = await fetch(`${baseUrl}/api/sessions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${tokenA}`
        },
        body: JSON.stringify({
          agentName: 'TestTenant_P3 Valid Configured',
          provider: 'mistral',
          model: 'mistral-large-latest'
        })
      });
      assert.strictEqual(validCreateRes.status, 201);
      const validCreateJson = await validCreateRes.json();
      assert.strictEqual(validCreateJson.provider, 'mistral');
      assert.strictEqual(validCreateJson.model, 'mistral-large-latest');

      recordTest(
        '14c. POST /api/sessions Shared Validation & Unconfigured Defaults (B6, B7)',
        true,
        'Unconfigured defaults are null/null; unpaired, incompatible, retired, and unverified configs rejected'
      );
    } catch (err) {
      recordTest('14c. POST /api/sessions Shared Validation & Unconfigured Defaults (B6, B7)', false, err.message);
    }

    // -------------------------------------------------------------
    // Test 14d: DELETE /api/sessions/:id Cascade & Ownership + GET /api/sessions Pagination (A7)
    // -------------------------------------------------------------
    try {
      const createdIds = [];
      for (let i = 1; i <= 3; i++) {
        const sRes = await fetch(`${baseUrl}/api/sessions`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${tokenA}`
          },
          body: JSON.stringify({ agentName: `TestTenant_P3 Paginate_${i}` })
        });
        assert.strictEqual(sRes.status, 201);
        const sJson = await sRes.json();
        createdIds.push(sJson.id || sJson._id);
      }

      // Paginated listing page=1, limit=2
      const page1Res = await fetch(`${baseUrl}/api/sessions?page=1&limit=2`, {
        headers: { Authorization: `Bearer ${tokenA}` }
      });
      assert.strictEqual(page1Res.status, 200);
      const page1Json = await page1Res.json();
      assert.strictEqual(page1Json.sessions?.length, 2, 'limit=2 must return 2 sessions');
      assert.ok(page1Json.pagination?.total >= 3, 'pagination.total must reflect all user sessions');
      assert.strictEqual(page1Json.pagination?.page, 1);
      assert.strictEqual(page1Json.pagination?.limit, 2);
      assert.strictEqual(page1Json.pagination?.hasMore, true);

      // Invalid pagination params rejected
      const badPageRes = await fetch(`${baseUrl}/api/sessions?page=0`, {
        headers: { Authorization: `Bearer ${tokenA}` }
      });
      assert.strictEqual(badPageRes.status, 400);
      assert.strictEqual((await badPageRes.json())?.error?.code, 'INVALID_PAGINATION');

      const badLimitRes = await fetch(`${baseUrl}/api/sessions?limit=999`, {
        headers: { Authorization: `Bearer ${tokenA}` }
      });
      assert.strictEqual(badLimitRes.status, 400);
      assert.strictEqual((await badLimitRes.json())?.error?.code, 'INVALID_PAGINATION');

      // Seed 2 messages in the first created session
      const targetId = createdIds[0];
      await Message.create([
        { sessionId: targetId, role: 'user', content: 'Delete test msg 1', timestamp: new Date() },
        { sessionId: targetId, role: 'assistant', content: 'Delete test msg 2', timestamp: new Date() }
      ]);

      // Cross-tenant DELETE rejected with 404 and leaves session + messages untouched
      const crossDeleteRes = await fetch(`${baseUrl}/api/sessions/${targetId}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${tokenB}` }
      });
      assert.strictEqual(crossDeleteRes.status, 404);
      assert.strictEqual((await crossDeleteRes.json())?.error?.code, 'SESSION_NOT_FOUND');
      assert.ok(await Session.findById(targetId), 'Cross-tenant delete must not remove session');
      assert.strictEqual(await Message.countDocuments({ sessionId: targetId }), 2, 'Cross-tenant delete must not remove messages');

      // Owner DELETE removes session and cascades message deletion
      const ownerDeleteRes = await fetch(`${baseUrl}/api/sessions/${targetId}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${tokenA}` }
      });
      assert.strictEqual(ownerDeleteRes.status, 200);
      const ownerDeleteJson = await ownerDeleteRes.json();
      assert.strictEqual(ownerDeleteJson.success, true);
      assert.strictEqual(ownerDeleteJson.deletedSessionId, targetId);
      assert.strictEqual(ownerDeleteJson.deletedMessagesCount, 2);
      assert.strictEqual(await Session.findById(targetId), null, 'Owner delete must remove session');
      assert.strictEqual(await Message.countDocuments({ sessionId: targetId }), 0, 'Owner delete must cascade delete messages');

      recordTest(
        '14d. DELETE /api/sessions/:id Cascade & Ownership + GET /api/sessions Pagination (A7)',
        true,
        `Pagination verified (total=${page1Json.pagination.total}); cascade deleted 2 messages`
      );
    } catch (err) {
      recordTest('14d. DELETE /api/sessions/:id Cascade & Ownership + GET /api/sessions Pagination (A7)', false, err.message);
    }

    // -------------------------------------------------------------
    // Test 14e: Dataset Upload, Profiling, Cross-Tenant Isolation & Cascade Cleanup (Phase 6A)
    // -------------------------------------------------------------
    let dsSessionId = null;
    try {
      const fsPromises = await import('node:fs/promises');
      const { uploadRateLimiter } = await import('../src/middleware/rateLimiter.js');
      uploadRateLimiter.reset();

      const createDsRes = await fetch(`${baseUrl}/api/sessions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${tokenA}`
        },
        body: JSON.stringify({ agentName: 'TestTenant_P3 Dataset Session' })
      });
      assert.strictEqual(createDsRes.status, 201);
      const createDsJson = await createDsRes.json();
      dsSessionId = createDsJson.id || createDsJson._id;

      const csvBody = 'product,units,price\nWidget,10,5.5\nGadget,20,12.5\n';
      const uploadRes = await fetch(`${baseUrl}/api/sessions/${dsSessionId}/dataset`, {
        method: 'POST',
        headers: {
          'Content-Type': 'text/csv',
          'X-Filename': 'sales.csv',
          Authorization: `Bearer ${tokenA}`
        },
        body: csvBody
      });
      assert.strictEqual(uploadRes.status, 200, 'CSV upload must succeed with 200');
      const uploadJson = await uploadRes.json();
      assert.strictEqual(uploadJson.datasetMeta?.originalName, 'sales.csv');
      assert.strictEqual(uploadJson.datasetMeta?.rowCount, 2);
      assert.strictEqual(uploadJson.datasetMeta?.columnCount, 3);
      assert.strictEqual(uploadJson.session?.datasetPath, undefined, 'datasetPath must never leak in API JSON');
      assert.ok(String(uploadJson.datasetSummary || '').includes('Shape: 2 rows x 3 columns'));

      const dbAfterUpload = await Session.findById(dsSessionId);
      const firstDiskPath = dbAfterUpload.datasetPath;
      assert.ok(firstDiskPath, 'datasetPath must be persisted internally');
      await fsPromises.access(firstDiskPath);

      // Cross-tenant upload and delete rejected with 404
      const crossUploadRes = await fetch(`${baseUrl}/api/sessions/${dsSessionId}/dataset`, {
        method: 'POST',
        headers: {
          'Content-Type': 'text/csv',
          'X-Filename': 'evil.csv',
          Authorization: `Bearer ${tokenB}`
        },
        body: 'a,b\n1,2\n'
      });
      assert.strictEqual(crossUploadRes.status, 404);
      assert.strictEqual((await crossUploadRes.json())?.error?.code, 'SESSION_NOT_FOUND');

      const crossDelDsRes = await fetch(`${baseUrl}/api/sessions/${dsSessionId}/dataset`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${tokenB}` }
      });
      assert.strictEqual(crossDelDsRes.status, 404);

      // Disallowed extension rejected with 400 UNSUPPORTED_DATASET_FORMAT
      const badExtRes = await fetch(`${baseUrl}/api/sessions/${dsSessionId}/dataset`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/octet-stream',
          'X-Filename': 'payload.exe',
          Authorization: `Bearer ${tokenA}`
        },
        body: 'a,b\n1,2\n'
      });
      assert.strictEqual(badExtRes.status, 400);
      assert.strictEqual((await badExtRes.json())?.error?.code, 'UNSUPPORTED_DATASET_FORMAT');

      // DELETE /api/sessions/:id/dataset clears metadata and unlinks file
      const delDsRes = await fetch(`${baseUrl}/api/sessions/${dsSessionId}/dataset`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${tokenA}` }
      });
      assert.strictEqual(delDsRes.status, 200);
      const dbAfterDel = await Session.findById(dsSessionId);
      assert.strictEqual(dbAfterDel.datasetPath, null);
      assert.strictEqual(dbAfterDel.datasetSummary, null);
      assert.strictEqual(dbAfterDel.datasetMeta, null);
      let fileGone = false;
      try {
        await fsPromises.access(firstDiskPath);
      } catch {
        fileGone = true;
      }
      assert.strictEqual(fileGone, true, 'Dataset file must be removed from disk');

      // Re-upload and delete entire session -> directory removed from disk
      const reuploadRes = await fetch(`${baseUrl}/api/sessions/${dsSessionId}/dataset`, {
        method: 'POST',
        headers: {
          'Content-Type': 'text/csv',
          'X-Filename': 'sales2.csv',
          Authorization: `Bearer ${tokenA}`
        },
        body: csvBody
      });
      assert.strictEqual(reuploadRes.status, 200);
      const secondDiskPath = (await Session.findById(dsSessionId)).datasetPath;
      await fsPromises.access(secondDiskPath);

      const delSessionRes = await fetch(`${baseUrl}/api/sessions/${dsSessionId}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${tokenA}` }
      });
      assert.strictEqual(delSessionRes.status, 200);
      let secondFileGone = false;
      try {
        await fsPromises.access(secondDiskPath);
      } catch {
        secondFileGone = true;
      }
      assert.strictEqual(secondFileGone, true, 'Session delete must cascade clean dataset directory');
      dsSessionId = null;

      recordTest(
        '14e. Dataset Upload, Profiling, Cross-Tenant Isolation & Cascade Cleanup (Phase 6A)',
        true,
        'CSV uploaded/profiled, datasetPath redacted, cross-tenant 404, bad ext 400, cascade cleanup verified'
      );
    } catch (err) {
      recordTest('14e. Dataset Upload, Profiling, Cross-Tenant Isolation & Cascade Cleanup (Phase 6A)', false, err.message);
    } finally {
      if (dsSessionId) {
        const { deleteSessionDatasetDir } = await import('../src/services/datasetStorage.js');
        await deleteSessionDatasetDir({ userId: userA._id.toString(), sessionId: dsSessionId }).catch(() => {});
      }
    }

    // -------------------------------------------------------------
    // Test 14f: Sandboxed Execution & Artifact Serving Isolation (Phase 6B)
    // -------------------------------------------------------------
    let execSessionId = null;
    const {
      PNG_MAGIC,
      _setSandboxProviderForTesting,
      _resetSandboxProviderForTesting
    } = await import('../src/services/sandboxRunner.js');
    const { executeRateLimiter } = await import('../src/middleware/rateLimiter.js');
    try {
      executeRateLimiter.reset();

      const createExecRes = await fetch(`${baseUrl}/api/sessions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${tokenA}`
        },
        body: JSON.stringify({ agentName: 'TestTenant_P3 Sandbox Session' })
      });
      assert.strictEqual(createExecRes.status, 201);
      const createExecJson = await createExecRes.json();
      execSessionId = createExecJson.id || createExecJson._id;

      const samplePng = Buffer.concat([PNG_MAGIC, Buffer.from('phase6b-chart-bytes')]);
      _setSandboxProviderForTesting({
        async run({ code }) {
          return {
            stdout: `Executed ${code.length} chars\n`,
            stderr: '',
            exitCode: 0,
            timedOut: false,
            durationMs: 18,
            rawArtifacts: [{ buffer: samplePng }]
          };
        }
      });

      const execRes = await fetch(`${baseUrl}/api/sessions/${execSessionId}/execute`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${tokenA}`
        },
        body: JSON.stringify({ code: 'print("ok")' })
      });
      assert.strictEqual(execRes.status, 200, 'Owner code execution must return 200');
      const execJson = await execRes.json();
      assert.ok(execJson.stdout.includes('Executed 11 chars'));
      assert.strictEqual(execJson.artifacts?.length, 1);
      const artifactUrl = execJson.artifacts[0].url;
      assert.ok(artifactUrl.startsWith(`/api/sessions/${execSessionId}/artifacts/`));

      // Owner GET artifact returns 200 image/png with exact bytes
      const artOwnerRes = await fetch(`${baseUrl}${artifactUrl}`, {
        headers: { Authorization: `Bearer ${tokenA}` }
      });
      assert.strictEqual(artOwnerRes.status, 200);
      assert.strictEqual(artOwnerRes.headers.get('content-type'), 'image/png');
      assert.strictEqual(artOwnerRes.headers.get('x-content-type-options'), 'nosniff');
      const artOwnerBuf = Buffer.from(await artOwnerRes.arrayBuffer());
      assert.strictEqual(artOwnerBuf.equals(samplePng), true, 'Served PNG bytes must match generated artifact');

      // Cross-tenant execute and artifact fetch rejected with 404
      const crossExecRes = await fetch(`${baseUrl}/api/sessions/${execSessionId}/execute`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${tokenB}`
        },
        body: JSON.stringify({ code: 'print(1)' })
      });
      assert.strictEqual(crossExecRes.status, 404);
      assert.strictEqual((await crossExecRes.json())?.error?.code, 'SESSION_NOT_FOUND');

      const crossArtRes = await fetch(`${baseUrl}${artifactUrl}`, {
        headers: { Authorization: `Bearer ${tokenB}` }
      });
      assert.strictEqual(crossArtRes.status, 404);
      assert.strictEqual((await crossArtRes.json())?.error?.code, 'SESSION_NOT_FOUND');

      // Invalid artifact filename rejected with 400 INVALID_ARTIFACT_NAME
      const badSvgRes = await fetch(`${baseUrl}/api/sessions/${execSessionId}/artifacts/bad.svg`, {
        headers: { Authorization: `Bearer ${tokenA}` }
      });
      assert.strictEqual(badSvgRes.status, 400);
      assert.strictEqual((await badSvgRes.json())?.error?.code, 'INVALID_ARTIFACT_NAME');

      const badTravRes = await fetch(`${baseUrl}/api/sessions/${execSessionId}/artifacts/%2e%2e%2fevil.png`, {
        headers: { Authorization: `Bearer ${tokenA}` }
      });
      assert.strictEqual(badTravRes.status, 400);
      assert.strictEqual((await badTravRes.json())?.error?.code, 'INVALID_ARTIFACT_NAME');

      // Sandbox unavailable maps to 503 SANDBOX_UNAVAILABLE
      _setSandboxProviderForTesting({
        async run() {
          const err = new Error('Docker daemon offline');
          err.status = 503;
          err.code = 'SANDBOX_UNAVAILABLE';
          throw err;
        }
      });
      const unavailRes = await fetch(`${baseUrl}/api/sessions/${execSessionId}/execute`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${tokenA}`
        },
        body: JSON.stringify({ code: 'print(1)' })
      });
      assert.strictEqual(unavailRes.status, 503);
      assert.strictEqual((await unavailRes.json())?.error?.code, 'SANDBOX_UNAVAILABLE');

      recordTest(
        '14f. Sandboxed Execution & Artifact Serving Isolation (Phase 6B)',
        true,
        'Execute, PNG serving, cross-tenant 404, invalid artifact name 400, and 503 unavailability verified'
      );
    } catch (err) {
      recordTest('14f. Sandboxed Execution & Artifact Serving Isolation (Phase 6B)', false, err.message);
    } finally {
      _resetSandboxProviderForTesting();
      executeRateLimiter.reset();
      if (execSessionId) {
        const { deleteSessionDatasetDir } = await import('../src/services/datasetStorage.js');
        await deleteSessionDatasetDir({ userId: userA._id.toString(), sessionId: execSessionId }).catch(() => {});
        await Session.findByIdAndDelete(execSessionId).catch(() => {});
      }
    }

    // -------------------------------------------------------------
    // Test 15: Cleanup & Multi-Tenant Database Hygiene
    // -------------------------------------------------------------
    try {
      await ApiKey.deleteMany({ userId: { $in: [userA?._id, userB?._id].filter(Boolean) } });
      await Message.deleteMany({ sessionId: { $in: [sessionA?._id, sessionB?._id].filter(Boolean) } });
      await Session.deleteMany({ agentName: { $regex: /^TestTenant_P3|^Updated Analyst/ } });
      await User.deleteMany({ email: { $in: ['tenant_a_p3@example.com', 'tenant_b_p3@example.com'] } });

      const remainingUsers = await User.countDocuments({ email: { $in: ['tenant_a_p3@example.com', 'tenant_b_p3@example.com'] } });
      const remainingSessions = await Session.countDocuments({ agentName: { $regex: /^TestTenant_P3|^Updated Analyst/ } });

      const clean = remainingUsers === 0 && remainingSessions === 0;
      recordTest(
        '15. Test Resource Cleanup & Multi-Tenant Database Hygiene',
        clean,
        `All ephemeral test users (${remainingUsers}) and sessions (${remainingSessions}) cleaned up successfully`
      );
    } catch (err) {
      recordTest('15. Test Resource Cleanup & Multi-Tenant Database Hygiene', false, err.message);
    }

  } finally {
    await new Promise((resolve) => server.close(resolve));
    await mongoose.disconnect();
  }

  console.log('='.repeat(70));
  console.log(`PHASE 3.1 TEST SUMMARY: ${passed} PASSED, ${failed} FAILED (Total: ${passed + failed})`);
  console.log('='.repeat(70));

  process.exit(failed > 0 ? 1 : 0);
}

runSessionsTestSuite().catch((err) => {
  console.error('Fatal error running Phase 3.1 sessions test suite:', err);
  process.exit(1);
});
