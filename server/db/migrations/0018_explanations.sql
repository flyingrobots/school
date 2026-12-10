-- 0018: explanations kept in the record (RFC 8 §4.5, Table 4.5; flyingrobots/school#248).
--
-- An Explain more request is RFC 6's ask path with a different prompt and no typed question: it is
-- kept in 0017's conversation tables, with the pitch it was written for and the mastery that chose
-- the pitch, and counts as one ai-help exposure for its encounter, stored before any model is asked.
--
-- What this adds:
--   * conversations.kind, 'ask' or 'explain': every conversation 0017 stored is 'ask', and each new
--     one names its kind (no lasting default: every column default in the record is record_seq's,
--     server/db/init.test.ts); passage NULL exactly for 'explain', since an explanation is anchored
--     to a block, not to selected words (conversations_kind_passage);
--   * questions.text NULL for an explain request, and questions.pitch and questions.mastery, set
--     exactly then (questions_request): a turn is a question with text, or a request with a pitch
--     and mastery, never both. That a request is the first turn of an explain conversation, and a
--     question never the first of one, spans two tables, so explain_more and ask keep it: explain_more
--     only opens a conversation, and ask opens only an ask one;
--   * ask, replaced only to name the kind 'ask' of a conversation it opens;
--   * explain_more: the only way in for a request, granted to school_app;
--   * lesson_conversations, replaced: it returns kind, and each turn's pitch and mastery;
--   * conversations_at, questions_at and replies_at: each new row's time is one the read can show,
--     from year 1 to year 9999 UTC. school.iso makes NULL of an infinite time and five digits of a year
--     after 9999, which the read refuses, and drops the era of a year before 1 (BC), so a row
--     with such a time would break or misdate its lesson's conversations for good. 0017's ask and
--     record_reply took them too, and its rows cannot be deleted, so the three are NOT VALID: a
--     record holding one still takes 0018, and that row reads as it did before.
-- record_reply is unchanged: a reply to a request is stored under its id as a reply to a question
-- is. ask's rules are unchanged, so it may follow an explanation up in its conversation (RFC 8
-- step 8), with no passage, as any later question.
--
-- The tables stay append-only (0017's triggers): adding a column with a constant default rewrites
-- no row and fires no row trigger, and dropping the default afterwards leaves the rows' value.

ALTER TABLE school.conversations
  ADD COLUMN kind text NOT NULL DEFAULT 'ask' CONSTRAINT conversations_kind CHECK (kind IN ('ask', 'explain')),
  ALTER COLUMN passage DROP NOT NULL,
  ADD CONSTRAINT conversations_kind_passage CHECK ((passage IS NULL) = (kind = 'explain'));
ALTER TABLE school.conversations ALTER COLUMN kind DROP DEFAULT;

-- A time the read shows as an ISO instant (school.iso; timestamp in server/core/model.ts).
ALTER TABLE school.conversations
  ADD CONSTRAINT conversations_at CHECK (at >= '0001-01-01 00:00:00+00' AND at < '10000-01-01 00:00:00+00') NOT VALID;
ALTER TABLE school.replies
  ADD CONSTRAINT replies_at CHECK (at >= '0001-01-01 00:00:00+00' AND at < '10000-01-01 00:00:00+00') NOT VALID;

-- Internal, for questions_mastery: true when `r` is a MasteryRollup as server/core/model.ts reads it:
-- an object with a string key, the counts quizzes, notStarted, settling, holding and faded as
-- non-negative safe integers, and strength null or a number from 0 to 1. Each CASE tests a value's
-- type before casting it, so no evaluation order can reach a cast of the wrong type. Not granted.
CREATE FUNCTION school.is_mastery_rollup(r jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = school, pg_temp
RETURN coalesce(jsonb_typeof(r) = 'object' AND jsonb_typeof(r -> 'key') = 'string'
  AND (SELECT bool_and(CASE WHEN jsonb_typeof(r -> k) = 'number'
                            THEN (r ->> k)::numeric BETWEEN 0 AND 9007199254740991 AND (r ->> k)::numeric = trunc((r ->> k)::numeric)
                            ELSE false END)
       FROM unnest(ARRAY['quizzes', 'notStarted', 'settling', 'holding', 'faded']) k)
  AND CASE jsonb_typeof(r -> 'strength') WHEN 'null' THEN true WHEN 'number' THEN (r ->> 'strength')::numeric BETWEEN 0 AND 1 ELSE false END,
  false);

-- Internal, for questions_mastery: true when `m` is an ExplainMastery as server/core/model.ts reads
-- it: three rollups, scope, lesson and course, and evidence, at most 10,000 distinct positive safe
-- integers. Every mastery the table takes reads back through the port, since one it could not parse
-- would break its lesson's conversations for good. Not granted.
CREATE FUNCTION school.is_explain_mastery(m jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = school, pg_temp
RETURN coalesce(jsonb_typeof(m) = 'object'
  AND school.is_mastery_rollup(m -> 'scope') AND school.is_mastery_rollup(m -> 'lesson') AND school.is_mastery_rollup(m -> 'course')
  AND CASE WHEN jsonb_typeof(m -> 'evidence') = 'array' THEN
        jsonb_array_length(m -> 'evidence') <= 10000
        AND (SELECT bool_and(CASE WHEN jsonb_typeof(x) = 'number' THEN x::text ~ '^[1-9][0-9]{0,15}$' AND x::text::numeric <= 9007199254740991 ELSE false END)
               AND count(DISTINCT x) = count(*)
             FROM jsonb_array_elements(m -> 'evidence') x) IS NOT FALSE
      ELSE false END,
  false);

ALTER TABLE school.questions
  ALTER COLUMN text DROP NOT NULL,
  -- Pitch in server/core/model.ts (RFC 8 Table 4.2).
  ADD COLUMN pitch text CONSTRAINT questions_pitch CHECK (pitch IN ('deeper', 'first', 'refresh', 'onward')),
  -- ExplainMastery in server/core/model.ts: the rollups of the scope, the lesson and the course, and
  -- the evidence seqs the scope's mastery cites.
  ADD COLUMN mastery jsonb CONSTRAINT questions_mastery CHECK (mastery IS NULL OR school.is_explain_mastery(mastery)),
  ADD CONSTRAINT questions_request CHECK ((text IS NULL) = (pitch IS NOT NULL) AND (pitch IS NULL) = (mastery IS NULL)),
  ADD CONSTRAINT questions_at CHECK (at >= '0001-01-01 00:00:00+00' AND at < '10000-01-01 00:00:00+00') NOT VALID;

-- ask(conversation_id, question_id, encounter_id, block_id, passage, text, at) -> status
-- 0017's, word for word, but that a conversation it opens is of kind 'ask'. A later question may
-- continue a conversation of either kind. An explain request under the question's id is a
-- 'conflict' (its text is NULL, so it holds another question).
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
    IF q.conversation_id = p_conversation AND q.encounter_id = p_encounter AND q.text = p_text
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
    IF p_block IS NOT NULL OR p_passage IS NOT NULL OR c.course <> e.course OR c.lesson <> e.lesson THEN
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

-- explain_more(conversation_id, request_id, encounter_id, block_id, pitch, mastery, at) -> status
-- In one transaction: opens a new explain conversation on the block, records the request's ai-help
-- exposure through record_lesson_help (0012), and stores the request as the conversation's first
-- turn, with no text. Answers:
--   'stored';
--   'duplicate': this request id already holds this request (the same conversation, encounter,
--     block, pitch and mastery), whatever its at;
--   'conflict': it holds another request, or a question; the first stands and nothing is stored;
--   'rejected', storing nothing: no such encounter, or its aid_tracking is NULL; block_id is NULL
--     or the encounter's snapshot has no such block (any block but the page itself, as for a
--     passage); the conversation id is already in the record (a request opens its conversation; a
--     follow-up is a question, through ask); or mastery's evidence holds anything but distinct
--     positive integers that are each a row of the encounter's course's evidence (as a decision
--     note's must be, 0004).
-- A malformed pitch or mastery (one the port's ExplainMastery could not read back) raises on the
-- tables' constraints and stores nothing, its exposure
-- and conversation included. It takes ask's advisory locks, in ask's order, so a request and a
-- question under one id serialise; so it needs READ COMMITTED (0005).
CREATE FUNCTION school.explain_more(p_conversation uuid, p_request uuid, p_encounter uuid, p_block text, p_pitch text, p_mastery jsonb,
                                    p_at timestamptz) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = school, pg_temp AS $$
DECLARE
  e school.encounters%ROWTYPE;
  c school.conversations%ROWTYPE;
  q school.questions%ROWTYPE;
  v_evidence jsonb := p_mastery -> 'evidence';
  v_exposure uuid;
  v_exposure_seq bigint;
BEGIN
  PERFORM school.require_read_committed('school.explain_more');
  -- The conversation first, then the request: ask's order and keys, so the two cannot deadlock.
  PERFORM pg_advisory_xact_lock(hashtextextended('school.conversations ' || coalesce(p_conversation::text, ''), 0));
  PERFORM pg_advisory_xact_lock(hashtextextended('school.questions ' || coalesce(p_request::text, ''), 0));

  SELECT * INTO q FROM school.questions x WHERE x.question_id = p_request;
  IF FOUND THEN
    SELECT * INTO c FROM school.conversations x WHERE x.conversation_id = q.conversation_id;
    -- A turn with no text is an explain request, and only ever its conversation's first.
    IF q.text IS NULL AND q.conversation_id = p_conversation AND q.encounter_id = p_encounter AND c.block_id = p_block
       AND q.pitch = p_pitch AND q.mastery = p_mastery THEN
      RETURN 'duplicate';
    END IF;
    RETURN 'conflict';
  END IF;

  SELECT * INTO e FROM school.encounters x WHERE x.id = p_encounter AND x.aid_tracking IS NOT NULL;
  IF NOT FOUND THEN RETURN 'rejected'; END IF;
  IF EXISTS (SELECT 1 FROM school.conversations x WHERE x.conversation_id = p_conversation) THEN RETURN 'rejected'; END IF;
  IF p_block IS NULL
     OR NOT coalesce((SELECT school.has_passage_block(s.content, p_block) FROM school.snapshots s WHERE s.hash = e.snapshot_hash), false) THEN
    RETURN 'rejected';
  END IF;
  -- The evidence, when it is an array (anything else raises on questions_mastery below): distinct
  -- positive integers, each a row of this course's evidence. A row that exists now has a smaller seq
  -- than the request will take, so the evidence always precedes the request.
  -- The CASE casts only an element already known to be one, so the order the conditions are
  -- evaluated in cannot matter.
  IF jsonb_typeof(v_evidence) = 'array' AND (
       EXISTS (SELECT 1 FROM jsonb_array_elements(v_evidence) x WHERE jsonb_typeof(x) <> 'number' OR x::text !~ '^[1-9][0-9]{0,17}$')
       OR (SELECT count(DISTINCT x) FROM jsonb_array_elements(v_evidence) x) <> jsonb_array_length(v_evidence)
       OR EXISTS (SELECT 1 FROM jsonb_array_elements(v_evidence) x
                  WHERE school.evidence_course(CASE WHEN jsonb_typeof(x) = 'number' AND x::text ~ '^[1-9][0-9]{0,17}$' THEN x::text::bigint END)
                        IS DISTINCT FROM e.course)) THEN
    RETURN 'rejected';
  END IF;

  INSERT INTO school.conversations (conversation_id, course, lesson, block_id, kind, passage, at)
  VALUES (p_conversation, e.course, e.lesson, p_block, 'explain', NULL, p_at);

  -- The exposure's id is the record's own, as for a question (0017).
  v_exposure := gen_random_uuid();
  IF school.record_lesson_help(v_exposure, p_encounter, 'ai-help', p_at) <> 'stored' THEN
    RAISE EXCEPTION 'school.explain_more: the ai-help exposure for request % was not stored', p_request;
  END IF;
  SELECT x.seq INTO v_exposure_seq FROM school.exposures x WHERE x.exposure_id = v_exposure;

  INSERT INTO school.questions (question_id, conversation_id, encounter_id, text, pitch, mastery, exposure_seq, at)
  VALUES (p_request, p_conversation, p_encounter, NULL, p_pitch, p_mastery, v_exposure_seq, p_at);
  RETURN 'stored';
END
$$;

-- lesson_conversations(course, lesson) -> rows of (conversation), in seq order
-- As 0017's, with each conversation's kind and each turn's pitch and mastery:
-- {kind, conversationId, blockId, passage, seq, at, questions}, passage null for an explain
-- conversation; each turn {questionId, encounterId, text, pitch, mastery, seq, exposureSeq, at,
-- reply}, text null and pitch and mastery set for an explain request, the reverse for a question.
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
  WHERE c.course = p_course AND c.lesson = p_lesson
  ORDER BY c.seq
$$;

-- Privileges (RFC 3 §3.1): explain_more starts revoked from PUBLIC (0001's default privileges) and
-- is granted by name. lesson_conversations, replaced, keeps 0017's grant.
GRANT EXECUTE ON FUNCTION school.explain_more(uuid, uuid, uuid, text, text, jsonb, timestamptz) TO school_app;
