-- 0019: teacher conversations, their keys and tool calls, kept in the record (RFC 11 §5.4, §5.6,
-- Figure 5.4, Table 5.7 row 1; flyingrobots/school#385).
--
-- A learner talks to a teacher about a whole lesson. Each turn is a question in 0017's tables,
-- stored with the ai-help exposure it counts as (0012) before any model is asked, and its reply
-- after. The teacher reaches School's tools with a key scoped to the conversation; the record keeps
-- only the key's SHA-256 and when it was issued and ended, and every tool call the teacher makes,
-- refused or not, under its turn.
--
-- What this adds:
--   * conversations.kind gains 'teacher', for which block_id is NULL (conversations_kind_block: NULL
--     exactly for 'teacher') and passage is optional (conversations_kind_passage: required for 'ask',
--     NULL for 'explain', either for 'teacher');
--   * teacher_keys: each key event of a teacher conversation, by the key's hash in lower-case hex
--     (teacher_keys_sha256): 'issued', then at most one of 'revoked' or 'expired'. A hash is issued
--     once, to one conversation (teacher_keys_issued), and ends once (teacher_keys_ended);
--   * teacher_tool_calls: each tool call, naming its turn (a question of a teacher conversation), with
--     its ordinal among the turn's calls (teacher_tool_calls_turn_ordinal), the tool, its arguments,
--     its status ('ok', 'refused', 'limit' or 'failed'), its result, the agent and how long it took;
--   * ask_teacher, record_tool_call, teacher_key_event, teacher_conversations: the only way in,
--     granted to school_app;
--   * ask, replaced only so that it never continues a teacher conversation, nor calls a teacher turn
--     resent under its id a duplicate: a teacher turn carries no block, and comes with a key;
--   * lesson_conversations, replaced only to leave teacher conversations out: they are read with
--     their tool calls by teacher_conversations, and have no block for the port's Conversation.
--
-- The tables are append-only like every record table, and take their seq from record_seq, so a
-- turn's exposure is before any answer the learner gives after it. ask_teacher serialises per
-- conversation, per turn and per key hash on advisory locks, and teacher_key_event per conversation
-- and per key hash, so both need READ COMMITTED (0005); so does record_tool_call, which reads back
-- what a concurrent caller committed. Disclosures, notes and the tool endpoint come later (RFC 11
-- Table 5.7, rows 2 and 3; §5.3).
--
-- Adding the checks scans the conversations and rewrites no row, so no row trigger fires: every
-- conversation 0017 and 0018 stored is 'ask' or 'explain' with its block, and keeps its passage rule.

ALTER TABLE school.conversations
  DROP CONSTRAINT conversations_kind,
  ADD CONSTRAINT conversations_kind CHECK (kind IN ('ask', 'explain', 'teacher')),
  DROP CONSTRAINT conversations_kind_passage,
  ADD CONSTRAINT conversations_kind_passage CHECK (CASE kind WHEN 'ask' THEN passage IS NOT NULL WHEN 'explain' THEN passage IS NULL ELSE true END),
  ALTER COLUMN block_id DROP NOT NULL,
  ADD CONSTRAINT conversations_kind_block CHECK ((block_id IS NULL) = (kind = 'teacher'));

CREATE TABLE school.teacher_keys (
  seq bigint PRIMARY KEY DEFAULT nextval('school.record_seq'),
  conversation_id uuid NOT NULL REFERENCES school.conversations (conversation_id),
  -- KeySha256 in server/core/model.ts: the key itself is never stored (RFC 11 Table 5.5).
  key_sha256 text NOT NULL CONSTRAINT teacher_keys_sha256 CHECK (key_sha256 ~ '^[0-9a-f]{64}$'),
  event text NOT NULL CONSTRAINT teacher_keys_event CHECK (event IN ('issued', 'revoked', 'expired')),
  at timestamptz NOT NULL CONSTRAINT teacher_keys_at CHECK (at >= '0001-01-01 00:00:00+00' AND at < '10000-01-01 00:00:00+00')
);
CREATE UNIQUE INDEX teacher_keys_issued ON school.teacher_keys (key_sha256) WHERE event = 'issued';
CREATE UNIQUE INDEX teacher_keys_ended ON school.teacher_keys (key_sha256) WHERE event <> 'issued';
CREATE INDEX teacher_keys_conversation ON school.teacher_keys (conversation_id, seq);

CREATE TABLE school.teacher_tool_calls (
  seq bigint PRIMARY KEY DEFAULT nextval('school.record_seq'),
  call_id uuid NOT NULL CONSTRAINT teacher_tool_calls_id UNIQUE,
  question_id uuid NOT NULL REFERENCES school.questions (question_id),
  ordinal integer NOT NULL CONSTRAINT teacher_tool_calls_ordinal CHECK (ordinal >= 1),
  -- TeacherTool and ToolCallStatus in server/core/model.ts (RFC 11 Table 5.3, §5.3).
  tool text NOT NULL CONSTRAINT teacher_tool_calls_tool
    CHECK (tool IN ('read_course', 'read_progress', 'read_notes', 'write_note', 'web_search', 'propose_lesson_change')),
  arguments jsonb NOT NULL CONSTRAINT teacher_tool_calls_arguments CHECK (jsonb_typeof(arguments) = 'object'),
  status text NOT NULL CONSTRAINT teacher_tool_calls_status CHECK (status IN ('ok', 'refused', 'limit', 'failed')),
  result jsonb NOT NULL CONSTRAINT teacher_tool_calls_result CHECK (jsonb_typeof(result) = 'object'),
  agent text CONSTRAINT teacher_tool_calls_agent CHECK (agent <> ''),
  -- bigint, as answers.ms and explanations.ms are: any ms the model accepts.
  ms bigint NOT NULL CONSTRAINT teacher_tool_calls_ms CHECK (ms >= 0),
  at timestamptz NOT NULL CONSTRAINT teacher_tool_calls_at CHECK (at >= '0001-01-01 00:00:00+00' AND at < '10000-01-01 00:00:00+00'),
  CONSTRAINT teacher_tool_calls_turn_ordinal UNIQUE (question_id, ordinal)
);

CREATE TRIGGER teacher_keys_append_only BEFORE UPDATE OR DELETE ON school.teacher_keys FOR EACH ROW EXECUTE FUNCTION school.refuse_change();
CREATE TRIGGER teacher_keys_no_truncate BEFORE TRUNCATE ON school.teacher_keys FOR EACH STATEMENT EXECUTE FUNCTION school.refuse_change();
CREATE TRIGGER teacher_tool_calls_append_only BEFORE UPDATE OR DELETE ON school.teacher_tool_calls FOR EACH ROW EXECUTE FUNCTION school.refuse_change();
CREATE TRIGGER teacher_tool_calls_no_truncate BEFORE TRUNCATE ON school.teacher_tool_calls FOR EACH STATEMENT EXECUTE FUNCTION school.refuse_change();

-- ask(conversation_id, question_id, encounter_id, block_id, passage, text, at) -> status
-- 0018's, word for word, but that a question id holding a teacher turn is a 'conflict', and a
-- conversation that is a teacher one is 'rejected': a teacher turn goes through ask_teacher.
CREATE OR REPLACE FUNCTION school.ask(p_conversation uuid, p_question uuid, p_encounter uuid, p_block text, p_passage text, p_text text,
                           p_at timestamptz) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = school, pg_temp AS $$
DECLARE
  e school.encounters%ROWTYPE;
  c school.conversations%ROWTYPE;
  q school.questions%ROWTYPE;
  v_exposure uuid;
  v_exposure_seq bigint;
  v_first boolean;
BEGIN
  PERFORM school.require_read_committed('school.ask');
  -- The conversation first, then the question: always this order, so two calls cannot deadlock.
  PERFORM pg_advisory_xact_lock(hashtextextended('school.conversations ' || coalesce(p_conversation::text, ''), 0));
  PERFORM pg_advisory_xact_lock(hashtextextended('school.questions ' || coalesce(p_question::text, ''), 0));

  SELECT * INTO q FROM school.questions x WHERE x.question_id = p_question;
  IF FOUND THEN
    SELECT * INTO c FROM school.conversations x WHERE x.conversation_id = q.conversation_id;
    v_first := q.seq = (SELECT min(x.seq) FROM school.questions x WHERE x.conversation_id = q.conversation_id);
    IF c.kind <> 'teacher' AND q.conversation_id = p_conversation AND q.encounter_id = p_encounter AND q.text = p_text
       AND (CASE WHEN v_first THEN c.block_id = p_block AND c.passage = p_passage
                 ELSE p_block IS NULL AND p_passage IS NULL END) THEN
      RETURN 'duplicate';
    END IF;
    RETURN 'conflict';
  END IF;

  SELECT * INTO e FROM school.encounters x WHERE x.id = p_encounter AND x.aid_tracking IS NOT NULL;
  IF NOT FOUND THEN RETURN 'rejected'; END IF;

  SELECT * INTO c FROM school.conversations x WHERE x.conversation_id = p_conversation;
  IF FOUND THEN
    IF c.kind = 'teacher' OR p_block IS NOT NULL OR p_passage IS NOT NULL OR c.course <> e.course OR c.lesson <> e.lesson THEN
      RETURN 'rejected';
    END IF;
  ELSE
    IF p_block IS NULL OR p_passage IS NULL
       OR NOT coalesce((SELECT school.has_passage_block(s.content, p_block) FROM school.snapshots s WHERE s.hash = e.snapshot_hash), false) THEN
      RETURN 'rejected';
    END IF;
    INSERT INTO school.conversations (conversation_id, course, lesson, block_id, kind, passage, at)
    VALUES (p_conversation, e.course, e.lesson, p_block, 'ask', p_passage, p_at);
  END IF;

  -- The exposure's id is the record's own: the question's id names the question, and the caller
  -- never sees or resends the exposure.
  v_exposure := gen_random_uuid();
  IF school.record_lesson_help(v_exposure, p_encounter, 'ai-help', p_at) <> 'stored' THEN
    RAISE EXCEPTION 'school.ask: the ai-help exposure for question % was not stored', p_question;
  END IF;
  SELECT x.seq INTO v_exposure_seq FROM school.exposures x WHERE x.exposure_id = v_exposure;

  INSERT INTO school.questions (question_id, conversation_id, encounter_id, text, exposure_seq, at)
  VALUES (p_question, p_conversation, p_encounter, p_text, v_exposure_seq, p_at);
  RETURN 'stored';
END
$$;

-- ask_teacher(conversation_id, question_id, encounter_id, passage, key_sha256, text, at) -> status
-- In one transaction: on the first turn opens the teacher conversation, about the encounter's
-- lesson with no block and the passage or none, and issues its key's hash; records the turn's
-- ai-help exposure through record_lesson_help (0012); and stores the turn. Answers:
--   'stored';
--   'duplicate': this question id already holds this turn (the same teacher conversation, encounter
--     and text, and for a conversation's first turn the same passage and key hash), whatever its at;
--   'conflict': it holds another turn, or a question or an explain request; the first stands and
--     nothing is stored;
--   'rejected', storing nothing: no such encounter, or its aid_tracking is NULL; or the conversation
--     is new and key_sha256 is NULL or already issued; or the conversation exists and is not a
--     teacher one, or passage or key_sha256 is given (they are the first turn's), or the encounter is
--     of another course or lesson than the conversation.
-- A malformed passage, key hash or text raises on the tables' constraints and stores nothing, its
-- conversation, key and exposure included. It takes ask's advisory locks in ask's order, then one
-- for the key hash, so a turn and a question under one id serialise, and so do two conversations
-- opened with one hash.
CREATE FUNCTION school.ask_teacher(p_conversation uuid, p_question uuid, p_encounter uuid, p_passage text, p_key_sha256 text, p_text text,
                                   p_at timestamptz) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = school, pg_temp AS $$
DECLARE
  e school.encounters%ROWTYPE;
  c school.conversations%ROWTYPE;
  q school.questions%ROWTYPE;
  v_exposure uuid;
  v_exposure_seq bigint;
BEGIN
  PERFORM school.require_read_committed('school.ask_teacher');
  -- The conversation first, then the turn, then the key: ask's order and keys, so none can deadlock.
  PERFORM pg_advisory_xact_lock(hashtextextended('school.conversations ' || coalesce(p_conversation::text, ''), 0));
  PERFORM pg_advisory_xact_lock(hashtextextended('school.questions ' || coalesce(p_question::text, ''), 0));

  SELECT * INTO q FROM school.questions x WHERE x.question_id = p_question;
  IF FOUND THEN
    SELECT * INTO c FROM school.conversations x WHERE x.conversation_id = q.conversation_id;
    IF c.kind = 'teacher' AND q.conversation_id = p_conversation AND q.encounter_id = p_encounter AND q.text = p_text
       AND (CASE WHEN q.seq = (SELECT min(x.seq) FROM school.questions x WHERE x.conversation_id = q.conversation_id)
                 THEN c.passage IS NOT DISTINCT FROM p_passage
                      AND p_key_sha256 = (SELECT k.key_sha256 FROM school.teacher_keys k
                                          WHERE k.conversation_id = c.conversation_id AND k.event = 'issued' ORDER BY k.seq LIMIT 1)
                 ELSE p_passage IS NULL AND p_key_sha256 IS NULL END) THEN
      RETURN 'duplicate';
    END IF;
    RETURN 'conflict';
  END IF;

  SELECT * INTO e FROM school.encounters x WHERE x.id = p_encounter AND x.aid_tracking IS NOT NULL;
  IF NOT FOUND THEN RETURN 'rejected'; END IF;

  SELECT * INTO c FROM school.conversations x WHERE x.conversation_id = p_conversation;
  IF FOUND THEN
    IF c.kind <> 'teacher' OR p_passage IS NOT NULL OR p_key_sha256 IS NOT NULL OR c.course <> e.course OR c.lesson <> e.lesson THEN
      RETURN 'rejected';
    END IF;
  ELSE
    IF p_key_sha256 IS NULL THEN RETURN 'rejected'; END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('school.teacher_keys ' || p_key_sha256, 0));
    IF EXISTS (SELECT 1 FROM school.teacher_keys k WHERE k.key_sha256 = p_key_sha256) THEN RETURN 'rejected'; END IF;
    INSERT INTO school.conversations (conversation_id, course, lesson, block_id, kind, passage, at)
    VALUES (p_conversation, e.course, e.lesson, NULL, 'teacher', p_passage, p_at);
    INSERT INTO school.teacher_keys (conversation_id, key_sha256, event, at) VALUES (p_conversation, p_key_sha256, 'issued', p_at);
  END IF;

  -- The exposure's id is the record's own, as for a question (0017).
  v_exposure := gen_random_uuid();
  IF school.record_lesson_help(v_exposure, p_encounter, 'ai-help', p_at) <> 'stored' THEN
    RAISE EXCEPTION 'school.ask_teacher: the ai-help exposure for turn % was not stored', p_question;
  END IF;
  SELECT x.seq INTO v_exposure_seq FROM school.exposures x WHERE x.exposure_id = v_exposure;

  INSERT INTO school.questions (question_id, conversation_id, encounter_id, text, exposure_seq, at)
  VALUES (p_question, p_conversation, p_encounter, p_text, v_exposure_seq, p_at);
  RETURN 'stored';
END
$$;

-- record_tool_call(call_id, question_id, ordinal, tool, arguments, status, result, agent, ms, at) -> status
-- Stores one tool call of a teacher turn, refused or not. Answers 'stored'; 'duplicate' (this call
-- id already holds this same call, whatever its at); 'conflict' (it holds another; the first
-- stands); or 'rejected', storing nothing: no such question, the question is not a turn of a teacher
-- conversation, or another call of the turn already has this ordinal. A malformed call raises on the
-- table's constraints and stores nothing.
CREATE FUNCTION school.record_tool_call(p_call uuid, p_question uuid, p_ordinal integer, p_tool text, p_arguments jsonb, p_status text,
                                        p_result jsonb, p_agent text, p_ms bigint, p_at timestamptz) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = school, pg_temp AS $$
DECLARE
  v_seq bigint;
  k school.teacher_tool_calls%ROWTYPE;
BEGIN
  PERFORM school.require_read_committed('school.record_tool_call');
  IF NOT EXISTS (SELECT 1 FROM school.questions q JOIN school.conversations c ON c.conversation_id = q.conversation_id
                 WHERE q.question_id = p_question AND c.kind = 'teacher') THEN
    RETURN 'rejected';
  END IF;
  INSERT INTO school.teacher_tool_calls AS x (call_id, question_id, ordinal, tool, arguments, status, result, agent, ms, at)
  VALUES (p_call, p_question, p_ordinal, p_tool, p_arguments, p_status, p_result, p_agent, p_ms, p_at)
  ON CONFLICT DO NOTHING
  RETURNING x.seq INTO v_seq;
  IF v_seq IS NOT NULL THEN RETURN 'stored'; END IF;
  -- A new statement, so under READ COMMITTED it sees the call that won: this id's, or another call
  -- holding the ordinal.
  SELECT * INTO k FROM school.teacher_tool_calls x WHERE x.call_id = p_call;
  IF NOT FOUND THEN RETURN 'rejected'; END IF;
  IF k.question_id = p_question AND k.ordinal = p_ordinal AND k.tool = p_tool AND k.arguments = p_arguments AND k.status = p_status
     AND k.result = p_result AND k.agent IS NOT DISTINCT FROM p_agent AND k.ms = p_ms THEN
    RETURN 'duplicate';
  END IF;
  RETURN 'conflict';
END
$$;

-- teacher_key_event(conversation_id, key_sha256, event, at) -> status
-- Stores one event of a teacher conversation's key, by its hash (RFC 11 Figure 5.2). Answers:
--   'stored';
--   'duplicate': the hash already has this event in this conversation, whatever its at (an issue
--     resent after the key ended included: it stores nothing, and the key stays ended);
--   'conflict': 'issued' of a hash issued to another conversation, or an end of a key that already
--     ended the other way;
--   'rejected', storing nothing: no such conversation, or it is not a teacher one; or 'revoked' or
--     'expired' of a hash never issued to it; or 'issued' while its last key has not ended (one key at a
--     time: a conversation continued after its key expired gets a new one, Table 5.5).
-- A malformed hash or event raises on the table's constraints and stores nothing. It takes
-- ask_teacher's advisory lock for the conversation, then one for the hash.
CREATE FUNCTION school.teacher_key_event(p_conversation uuid, p_key_sha256 text, p_event text, p_at timestamptz) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = school, pg_temp AS $$
DECLARE
  v_owner uuid;
  v_ended text;
BEGIN
  PERFORM school.require_read_committed('school.teacher_key_event');
  PERFORM pg_advisory_xact_lock(hashtextextended('school.conversations ' || coalesce(p_conversation::text, ''), 0));
  PERFORM pg_advisory_xact_lock(hashtextextended('school.teacher_keys ' || coalesce(p_key_sha256, ''), 0));

  IF NOT EXISTS (SELECT 1 FROM school.conversations c WHERE c.conversation_id = p_conversation AND c.kind = 'teacher') THEN
    RETURN 'rejected';
  END IF;
  SELECT k.conversation_id INTO v_owner FROM school.teacher_keys k WHERE k.key_sha256 = p_key_sha256 AND k.event = 'issued';

  IF p_event = 'issued' THEN
    IF v_owner IS NOT NULL THEN
      RETURN CASE WHEN v_owner = p_conversation THEN 'duplicate' ELSE 'conflict' END;
    END IF;
    -- One key at a time: every key issued to the conversation has ended.
    IF EXISTS (SELECT 1 FROM school.teacher_keys k WHERE k.conversation_id = p_conversation AND k.event = 'issued'
               AND NOT EXISTS (SELECT 1 FROM school.teacher_keys x WHERE x.key_sha256 = k.key_sha256 AND x.event <> 'issued')) THEN
      RETURN 'rejected';
    END IF;
  ELSE
    IF v_owner IS DISTINCT FROM p_conversation THEN RETURN 'rejected'; END IF;
    SELECT k.event INTO v_ended FROM school.teacher_keys k WHERE k.key_sha256 = p_key_sha256 AND k.event <> 'issued';
    IF FOUND THEN
      RETURN CASE WHEN v_ended = p_event THEN 'duplicate' ELSE 'conflict' END;
    END IF;
  END IF;

  INSERT INTO school.teacher_keys (conversation_id, key_sha256, event, at) VALUES (p_conversation, p_key_sha256, p_event, p_at);
  RETURN 'stored';
END
$$;

-- lesson_conversations(course, lesson) -> rows of (conversation), in seq order
-- 0018's, word for word, but that it leaves teacher conversations out (teacher_conversations reads them).
CREATE OR REPLACE FUNCTION school.lesson_conversations(p_course text, p_lesson text) RETURNS TABLE (conversation jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = school, pg_temp AS $$
  SELECT jsonb_build_object(
           'kind', c.kind, 'conversationId', c.conversation_id, 'blockId', c.block_id, 'passage', c.passage, 'seq', c.seq, 'at', school.iso(c.at),
           'questions', coalesce((
             SELECT jsonb_agg(jsonb_build_object(
                      'questionId', q.question_id, 'encounterId', q.encounter_id, 'text', q.text, 'pitch', q.pitch, 'mastery', q.mastery,
                      'seq', q.seq, 'exposureSeq', q.exposure_seq, 'at', school.iso(q.at),
                      'reply', (SELECT jsonb_build_object('status', r.status, 'text', r.text, 'sources', r.sources, 'agent', r.agent,
                                                          'model', r.model, 'usage', r.usage, 'error', r.error, 'seq', r.seq, 'at', school.iso(r.at))
                                FROM school.replies r WHERE r.question_id = q.question_id))
                    ORDER BY q.seq)
             FROM school.questions q WHERE q.conversation_id = c.conversation_id), '[]'::jsonb))
  FROM school.conversations c
  WHERE c.course = p_course AND c.lesson = p_lesson AND c.kind <> 'teacher'
  ORDER BY c.seq
$$;

-- teacher_conversations(course, lesson) -> rows of (conversation), in seq order
-- Each teacher conversation opened in an encounter of this course and lesson, as
-- {conversationId, passage, seq, at, turns}, passage null when none was selected; its turns in seq
-- order, each as {questionId, encounterId, text, seq, exposureSeq, at, calls, reply}; calls in seq
-- order, each as {callId, ordinal, tool, arguments, status, result, agent, ms, seq, at}; and reply
-- as lesson_conversations gives it, or null. Never a key or its hash.
CREATE FUNCTION school.teacher_conversations(p_course text, p_lesson text) RETURNS TABLE (conversation jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = school, pg_temp AS $$
  SELECT jsonb_build_object(
           'conversationId', c.conversation_id, 'passage', c.passage, 'seq', c.seq, 'at', school.iso(c.at),
           'turns', coalesce((
             SELECT jsonb_agg(jsonb_build_object(
                      'questionId', q.question_id, 'encounterId', q.encounter_id, 'text', q.text,
                      'seq', q.seq, 'exposureSeq', q.exposure_seq, 'at', school.iso(q.at),
                      'calls', coalesce((
                        SELECT jsonb_agg(jsonb_build_object(
                                 'callId', k.call_id, 'ordinal', k.ordinal, 'tool', k.tool, 'arguments', k.arguments, 'status', k.status,
                                 'result', k.result, 'agent', k.agent, 'ms', k.ms, 'seq', k.seq, 'at', school.iso(k.at))
                               ORDER BY k.seq)
                        FROM school.teacher_tool_calls k WHERE k.question_id = q.question_id), '[]'::jsonb),
                      'reply', (SELECT jsonb_build_object('status', r.status, 'text', r.text, 'sources', r.sources, 'agent', r.agent,
                                                          'model', r.model, 'usage', r.usage, 'error', r.error, 'seq', r.seq, 'at', school.iso(r.at))
                                FROM school.replies r WHERE r.question_id = q.question_id))
                    ORDER BY q.seq)
             FROM school.questions q WHERE q.conversation_id = c.conversation_id), '[]'::jsonb))
  FROM school.conversations c
  WHERE c.course = p_course AND c.lesson = p_lesson AND c.kind = 'teacher'
  ORDER BY c.seq
$$;

-- Privileges (RFC 3 §3.1): the new functions start revoked from PUBLIC (0001's default privileges)
-- and are granted by name. ask and lesson_conversations, replaced, keep 0017's grants.
GRANT EXECUTE ON FUNCTION school.ask_teacher(uuid, uuid, uuid, text, text, text, timestamptz) TO school_app;
GRANT EXECUTE ON FUNCTION school.record_tool_call(uuid, uuid, integer, text, jsonb, text, jsonb, text, bigint, timestamptz) TO school_app;
GRANT EXECUTE ON FUNCTION school.teacher_key_event(uuid, text, text, timestamptz) TO school_app;
GRANT EXECUTE ON FUNCTION school.teacher_conversations(text, text) TO school_app;
